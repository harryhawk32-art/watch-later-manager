/**
 * Content-engine RPC, pool cache, tab navigation, and on-page controls helpers.
 * @module background/engine
 */

import { t } from '../shared/i18n.js';
import { MSG, sendToTab } from '../shared/messages.js';
import { sleep } from '../shared/playlist.js';

/**
 * @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry
 */

const ENGINE_FILES = ['src/content/content.bundle.js'];
const EXTRACT_FILES = ['src/content/extract.js'];

// Scan result cache to skip full scan on first click.
// Partitioned per account (sessionIndex) and expired when too old.
const POOL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let poolRefreshInFlight = false;

/**
 * @param {string} playlistId
 * @param {number | string | null | undefined} sessionIndex
 * @returns {string}
 */
const poolCacheKey = (playlistId, sessionIndex) => `wlmPoolCache:${playlistId}:${sessionIndex ?? 'anon'}`;

/**
 * Read a non-expired cached playlist entry pool from `chrome.storage.local`.
 * @param {string} playlistId
 * @param {number | string | null | undefined} sessionIndex
 * @returns {Promise<{ entries: PlaylistEntry[], savedAt: number } | null>}
 */
export async function readPoolCache(playlistId, sessionIndex) {
  try {
    const key = poolCacheKey(playlistId, sessionIndex);
    const cached = /** @type {{ entries?: PlaylistEntry[], savedAt?: number } | undefined} */ (
      (await chrome.storage.local.get(key))[key]
    );
    if (!cached || !Array.isArray(cached.entries) || !cached.entries.length) return null;
    if (Date.now() - (cached.savedAt || 0) > POOL_CACHE_TTL_MS) return null;
    return /** @type {{ entries: PlaylistEntry[], savedAt: number }} */ (cached);
  } catch {
    return null;
  }
}

/**
 * Write a playlist entry pool to `chrome.storage.local`.
 * @param {string} playlistId
 * @param {number | string | null | undefined} sessionIndex
 * @param {PlaylistEntry[]} entries
 */
export async function writePoolCache(playlistId, sessionIndex, entries) {
  if (!Array.isArray(entries) || !entries.length) return;
  try {
    await chrome.storage.local.set({
      [poolCacheKey(playlistId, sessionIndex)]: { entries, savedAt: Date.now() },
    });
  } catch {
    /* Non-fatal if cache write fails */
  }
}

/**
 * Refresh the cached playlist pool in the background without blocking playback.
 * @param {number} tabId
 * @param {string} playlistId
 * @param {number | string | null | undefined} sessionIndex
 */
export async function refreshPoolCache(tabId, playlistId, sessionIndex) {
  if (poolRefreshInFlight) return;
  poolRefreshInFlight = true;
  try {
    const response = await engineRequest(tabId, {
      type: MSG.LIST_ALL,
      playlistId,
      throttleMs: 0,
      quiet: true,
    });
    await writePoolCache(playlistId, response.result?.sessionIndex ?? sessionIndex, response.result?.entries || []);
  } catch {
    /* Will be fetched on next bootstrap */
  } finally {
    poolRefreshInFlight = false;
  }
}

/**
 * Send a request to a tab's content engine, reinjecting for non-delete requests if needed.
 * @param {number} tabId
 * @param {Record<string, unknown>} message
 * @returns {Promise<any>}
 */
export async function engineRequest(tabId, message) {
  let response;
  try {
    response = await sendToTab(tabId, { source: MSG.SOURCE_WLM, ...message });
  } catch (err) {
    // Never retry an uncertain deletion. Reinject only before read/control requests.
    if (message.type === MSG.DELETE) throw err;
    await chrome.scripting.executeScript({ target: { tabId }, files: ENGINE_FILES });
    await chrome.scripting.executeScript({ target: { tabId }, files: EXTRACT_FILES, world: 'MAIN' });
    response = await sendToTab(tabId, { source: MSG.SOURCE_WLM, ...message });
  }
  if (!response?.ok) throw new Error(response?.error || t('errYoutubeConnect'));
  return response;
}

/**
 * Check whether the target video is actively playing in the YouTube tab.
 * @param {number} tabId
 * @param {string} videoId
 * @returns {Promise<boolean>}
 */
async function playbackStarted(tabId, videoId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [videoId],
      func: function confirmYoutubePlayback(id) {
        const player = document.getElementById('movie_player');
        const video = document.querySelector('video');
        if (/** @type {any} */ (player)?.getVideoData?.()?.video_id !== id || !video) return false;
        if (video.paused) {
          // Do not await play(): its promise may stay pending while media loads.
          video.play().catch(() => {});
          return false;
        }
        return video.readyState >= 2 && /** @type {any} */ (player).getPlayerState?.() === 1;
      },
    });
    return results[0]?.result === true;
  } catch {
    return false; // A document can disappear while its replacement loads.
  }
}

/**
 * Poll until the target YouTube video is actively playing or attempts are exhausted.
 * @param {number} tabId
 * @param {string} videoId
 * @param {number} maxAttempts
 * @returns {Promise<boolean>}
 */
async function waitForPlayback(tabId, videoId, maxAttempts) {
  for (let i = 0; i < maxAttempts; i++) {
    if (await playbackStarted(tabId, videoId)) return true;
    await sleep(150);
  }
  return false;
}

/**
 * Attempt in-page SPA navigation by clicking a matching YouTube watch link.
 * @param {number} tabId
 * @param {string} videoId
 * @returns {Promise<boolean>}
 */
async function trySpaNavigation(tabId, videoId) {
  let clicked = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [videoId],
      func: function clickYoutubeLink(id) {
        // Use an existing YouTube endpoint with its real router data and handlers.
        const link = /** @type {HTMLAnchorElement | undefined} */ (
          Array.from(document.querySelectorAll('a.yt-simple-endpoint[href]')).find((a) => {
            const target = new URL(/** @type {HTMLAnchorElement} */ (a).href, location.href);
            return (
              target.origin === location.origin && target.pathname === '/watch' && target.searchParams.get('v') === id
            );
          })
        );
        if (!link) return false;
        link.click();
        return true;
      },
    });
    clicked = results[0]?.result === true;
  } catch {
    /* The current page may be loading; direct navigation still works. */
  }
  return clicked ? waitForPlayback(tabId, videoId, 4) : false;
}

/**
 * Fall back to direct tab navigation/reload and wait for playback to begin.
 * @param {number} tabId
 * @param {URL} destination
 * @param {string} videoId
 */
async function navigateDirectAndWait(tabId, destination, videoId) {
  destination.searchParams.set('autoplay', '1');
  const tab = await chrome.tabs.get(tabId);
  if (tab.url === destination.href) await chrome.tabs.reload(tabId);
  else await chrome.tabs.update(tabId, { url: destination.href });
  if (!(await waitForPlayback(tabId, videoId, 100))) {
    throw new Error(t('errPlaybackNotStarted'));
  }
}

/**
 * Navigate a YouTube tab to a watch URL and wait for playback to start.
 * @param {number} tabId
 * @param {string} url
 */
export async function navigateVideo(tabId, url) {
  const destination = new URL(url);
  const videoId = destination.searchParams.get('v');
  if (destination.origin !== 'https://www.youtube.com' || !videoId) throw new Error(t('errInvalidVideoUrl'));
  try {
    await sendToTab(tabId, { source: MSG.SOURCE_WLM, type: MSG.NAVIGATION_STARTED });
  } catch {
    /* Skip status indicator when engine is not yet responding */
  }
  if (await trySpaNavigation(tabId, videoId)) return;
  await navigateDirectAndWait(tabId, destination, videoId);
}

/**
 * Show and enable the persistent on-page controls bar on the given tab.
 * @param {number} tabId
 * @param {boolean} _active
 */
export async function showControls(tabId, _active) {
  try {
    await engineRequest(tabId, { type: MSG.SHOW_CONTROLS });
    await engineRequest(tabId, { type: MSG.SET_CONTROLS_ENABLED, enabled: true });
  } catch {
    /* A loading tab will restore its state when the engine starts. */
  }
}
