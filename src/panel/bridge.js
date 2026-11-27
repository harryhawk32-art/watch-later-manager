/**
 * Tab discovery, content-script injection, and messaging bridge to YouTube pages.
 * @module panel/bridge
 */

import { t } from '../shared/i18n.js';
import { MSG, sendToTab } from '../shared/messages.js';
import { sleep } from '../shared/playlist.js';
import { log, setStatus } from './log.js';
import { settings, state } from './state.js';

const ENGINE_FILES = ['src/content/content.bundle.js'];
const EXTRACT_FILES = ['src/content/extract.js'];

/**
 * Find the active YouTube tab in the current window, or fall back to any open YouTube tab.
 * @returns {Promise<chrome.tabs.Tab | null>}
 */
export async function findYoutubeTab() {
  const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (cur?.url?.startsWith('https://www.youtube.com')) return cur;
  const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
  return (tabs && tabs[0]) || null;
}

/**
 * Inject the content script loader and MAIN-world extractor into a YouTube tab.
 * @param {number} tabId
 * @returns {Promise<boolean>}
 */
async function injectEngine(tabId) {
  if (!chrome.scripting) return false;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ENGINE_FILES });
    await chrome.scripting.executeScript({ target: { tabId }, files: EXTRACT_FILES, world: 'MAIN' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Send a message to a tab, reinjecting the content script if it is not yet loaded.
 * @param {number} tabId
 * @param {Record<string, unknown>} payload
 * @param {boolean} [retryReload=false]
 * @returns {Promise<any>}
 */
async function sendTabWithReinject(tabId, payload, retryReload = false) {
  try {
    return await sendToTab(tabId, payload);
  } catch {
    if (!(await injectEngine(tabId))) {
      if (retryReload) throw new Error(t('errEngineNoResponse'));
      return null;
    }
    try {
      return await sendToTab(tabId, payload);
    } catch (err) {
      if (!retryReload) throw err;
      // Wait for old engine to detect invalidated chrome APIs and self-destruct after extension reload.
      await sleep(2500);
      await injectEngine(tabId);
      return await sendToTab(tabId, payload);
    }
  }
}

/**
 * Send a command to the active YouTube tab's content engine.
 * @param {Record<string, unknown>} req
 * @returns {Promise<any>}
 */
export async function send(req) {
  const tab = await findYoutubeTab();
  if (!tab || tab.id === undefined) throw new Error(t('errNoYoutubeTabOpen'));
  if (req.type === MSG.LIST_ALL || req.type === MSG.PING) {
    if (settings.otherPlaylists && tab.url) {
      try {
        const list = new URL(tab.url).searchParams.get('list');
        if (list) state.playlistId = list;
      } catch {
        /* ignore */
      }
    } else {
      state.playlistId = 'WL';
    }
  }
  const res = await sendTabWithReinject(tab.id, { source: MSG.SOURCE_WLM, playlistId: state.playlistId, ...req }, true);
  if (!res || res.ok === false) {
    const err = /** @type {Error & { failure?: import('../shared/types.js').FailureInfo }} */ (
      new Error(res?.error || t('errEngineGeneric'))
    );
    if (res?.failure) err.failure = res.failure;
    throw err;
  }
  return res;
}

/**
 * Ping the YouTube tab engine and update the status indicator.
 * @returns {Promise<boolean>}
 */
export async function ping() {
  try {
    const res = await send({ type: MSG.PING });
    if (res.keySource === 'fallback') log(t('logFallbackApiKey'));
    const pid = res.playlistId || state.playlistId || 'WL';
    const name = pid === 'WL' ? t('playlistWatchLater') : pid;
    setStatus(t(res.isTarget ? 'statusConnectedTarget' : 'statusConnectedOther', { name, pid }), 'ok');
    return true;
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), 'err');
    return false;
  }
}

/**
 * Ping the YouTube tab engine with retries during initial panel startup.
 * @param {number} [attempts=3]
 * @returns {Promise<boolean>}
 */
export async function pingWithRetry(attempts = 3) {
  for (let i = 0; i < attempts; i += 1) {
    if (await ping()) return true;
    await sleep(600);
  }
  return false;
}

/**
 * Check whether a URL points to a playlist eligible for auto-refresh.
 * @param {string | undefined} url
 * @returns {boolean}
 */
export function isTargetPlaylistUrl(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.hostname !== 'www.youtube.com') return false;
    const list = u.searchParams.get('list');
    return !!list && (settings.otherPlaylists || list === 'WL');
  } catch {
    return false;
  }
}
