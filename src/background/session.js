/**
 * Per-tab playback session storage, bootstrapping, verification, and deletion recovery.
 * @module background/session
 */

import { t } from '../shared/i18n.js';
import { MSG, sendRuntime } from '../shared/messages.js';
import { sleep } from '../shared/playlist.js';
import { engineRequest, readPoolCache, refreshPoolCache, writePoolCache } from './engine.js';

/**
 * @typedef {import('../shared/types.js').WatchLaterEntry} PlaylistEntry
 * @typedef {import('../shared/types.js').PlaybackSession} PlaybackSession
 */

/** @param {number} tabId */
const sessionKey = (tabId) => `wlmPlayback:${tabId}`;

/** @type {Set<number>} */
export const locks = new Set();

/**
 * Load the playback session for a tab from `chrome.storage.local`.
 * @param {number} tabId
 * @returns {Promise<PlaybackSession | null>}
 */
export async function getSession(tabId) {
  return /** @type {PlaybackSession | null} */ (
    (await chrome.storage.local.get(sessionKey(tabId)))[sessionKey(tabId)] || null
  );
}

/**
 * Persist a tab's playback session to `chrome.storage.local`.
 * @param {number} tabId
 * @param {PlaybackSession} session
 */
export async function saveSession(tabId, session) {
  await chrome.storage.local.set({ [sessionKey(tabId)]: session });
}

/**
 * Remove a tab's playback session from `chrome.storage.local`.
 * @param {number} tabId
 */
export async function removeSession(tabId) {
  await chrome.storage.local.remove(sessionKey(tabId)).catch(() => {});
}

/**
 * Broadcast updated playback session state to the side panel.
 * @param {number} tabId
 * @param {PlaybackSession} session
 */
export async function notify(tabId, session) {
  try {
    await sendRuntime({ source: MSG.PLAYBACK, tabId, session });
  } catch {
    /* Closing the panel must not stop playback. */
  }
}

/**
 * Resolve the active YouTube account session index when not already known.
 * @param {number} tabId
 * @param {string} playlistId
 * @param {number | string | null | undefined} existingIndex
 * @returns {Promise<number | string | null>}
 */
async function resolveSessionIndex(tabId, playlistId, existingIndex) {
  if (existingIndex !== undefined) return existingIndex;
  try {
    return (await engineRequest(tabId, { type: MSG.PING, playlistId })).sessionIndex ?? null;
  } catch {
    return null;
  }
}

/**
 * Load the playlist pool from cache when valid, or fetch and cache a fresh scan.
 * @param {number} tabId
 * @param {string} playlistId
 * @param {number | string | null} sessionIndex
 * @param {string | null} videoId
 * @returns {Promise<{ pool: PlaylistEntry[], sessionIndex: number | string | null, fromCache: boolean }>}
 */
async function loadPool(tabId, playlistId, sessionIndex, videoId) {
  const cached = await readPoolCache(playlistId, sessionIndex);
  const cachedPool = cached?.entries || null;
  const fromCache = !!cachedPool && (!videoId || cachedPool.some((entry) => entry.videoId === videoId));
  if (fromCache) {
    void refreshPoolCache(tabId, playlistId, sessionIndex); // Return cached list immediately, refresh in background.
    return { pool: cachedPool, sessionIndex, fromCache };
  }
  const response = await engineRequest(tabId, {
    type: MSG.LIST_ALL,
    playlistId,
    throttleMs: 0,
    quiet: true,
  });
  /** @type {PlaylistEntry[]} */
  const pool = response.result?.entries || [];
  const resolvedIndex = response.result?.sessionIndex ?? sessionIndex;
  await writePoolCache(playlistId, resolvedIndex, pool);
  return { pool, sessionIndex: resolvedIndex, fromCache };
}

/**
 * Pick the initial queue index for a bootstrapped playback session.
 * @param {PlaylistEntry[]} queue
 * @param {string | null} videoId
 * @param {string} action
 * @returns {number}
 */
function pickStartIndex(queue, videoId, action) {
  if (!queue.length) throw new Error(t('errQueueEmpty'));
  let index = videoId ? queue.findIndex((entry) => entry.videoId === videoId) : 0;
  if (index < 0) throw new Error(t('errVideoNotInList'));
  if (!videoId && action === 'random') index = Math.floor(Math.random() * queue.length);
  return index;
}

/**
 * Initialize a playback session from cache or a fresh playlist scan.
 * @param {number} tabId
 * @param {PlaybackSession | null} previous
 * @param {string | null} videoId
 * @param {string} action
 * @returns {Promise<PlaybackSession>}
 */
export async function bootstrapPlayback(tabId, previous, videoId, action) {
  const playlistId = previous?.playlistId || 'WL';
  const initialIndex = await resolveSessionIndex(tabId, playlistId, previous?.sessionIndex);
  const { pool, sessionIndex, fromCache } = await loadPool(tabId, playlistId, initialIndex, videoId);
  const queue = pool.filter((entry) => entry.videoId);
  const index = pickStartIndex(queue, videoId, action);
  /** @type {PlaybackSession} */
  const session = {
    active: true,
    queue,
    pool,
    index,
    playlistId,
    sessionIndex,
    fromCache,
    alwaysRandom: previous?.alwaysRandom || false,
    audit: previous?.audit || [],
    pending: false,
  };
  if (!videoId) {
    // Starting from a playlist/home page must never delete its first entry.
    session.navigationPending = `https://www.youtube.com/watch?v=${queue[index].videoId}`;
    session.next = { queue, index };
  }
  await saveSession(tabId, session);
  return session;
}

/**
 * Verify that the tab URL and player are still on the expected video before deletion.
 * @param {number} tabId
 * @param {PlaylistEntry} entry
 */
export async function assertCurrentVideo(tabId, entry) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || new URL(tab.url).searchParams.get('v') !== entry.videoId) throw new Error(t('errVideoChanged'));
  const progress = await engineRequest(tabId, { type: MSG.GET_PROGRESS });
  const playing = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => /** @type {any} */ (document.getElementById('movie_player'))?.getVideoData?.()?.video_id || null,
  });
  if (progress.result?.videoId !== entry.videoId || playing[0]?.result !== entry.videoId) {
    throw new Error(t('errWaitVideoLoad'));
  }
}

/**
 * Attempt a single verified deletion of `target` from `playlistId`.
 * @param {number} tabId
 * @param {string} playlistId
 * @param {PlaylistEntry} target
 */
async function attemptDelete(tabId, playlistId, target) {
  await assertCurrentVideo(tabId, target);
  const response = await engineRequest(tabId, {
    type: MSG.DELETE,
    playlistId,
    entries: [target],
    opts: { batchSize: 1, throttleMs: 0, maxRetries: 1, allowRescan: false },
  });
  if (!response.result?.deleted?.some((/** @type {PlaylistEntry} */ e) => e.videoId === target.videoId)) {
    throw new Error(response.result?.errors?.at(-1)?.message || t('errDeleteNoConfirm'));
  }
}

/**
 * Rescan the playlist and ensure the readback is complete enough to trust.
 * @param {number} tabId
 * @param {string} playlistId
 * @returns {Promise<PlaylistEntry[]>}
 */
async function rescanPlaylistSnapshot(tabId, playlistId) {
  const fresh = await engineRequest(tabId, {
    type: MSG.LIST_ALL,
    playlistId,
    throttleMs: 0,
    quiet: true,
  });
  const snapshot = fresh.result;
  if (
    !Array.isArray(snapshot?.entries) ||
    !(snapshot.scan?.pagesFetched >= 1) ||
    (!snapshot.entries.length && !snapshot.metadata?.title)
  ) {
    throw new Error(t('errRescanVerifyFailed'));
  }
  return snapshot.entries;
}

/**
 * Rescan after a failed deletion to confirm absence or retry with a fresh `setVideoId`.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {PlaylistEntry} entry
 * @returns {Promise<{ entry: PlaylistEntry, confirmedAbsent: boolean }>}
 */
async function recoverFromStaleEntry(tabId, session, entry) {
  const freshEntries = await rescanPlaylistSnapshot(tabId, session.playlistId);
  await assertCurrentVideo(tabId, entry);
  session.pool = freshEntries;
  const byVideo = new Map(freshEntries.map((e) => [e.videoId, e]));
  session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
  await saveSession(tabId, session);
  const matches = freshEntries.filter((e) => e.videoId === entry.videoId);
  if (!matches.length) return { entry, confirmedAbsent: true };
  const target = matches.find((e) => e.setVideoId && e.setVideoId === entry.setVideoId) || matches[0];
  if (matches.length > 1 && (!target.setVideoId || !matches.some((e) => e.setVideoId === entry.setVideoId))) {
    throw new Error(t('errDuplicateVideo'));
  }
  await sleep(500);
  await attemptDelete(tabId, session.playlistId, target);
  return { entry: target, confirmedAbsent: false };
}

/**
 * Delete the current video from the playlist, rescanning to verify/recover on failure.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {PlaylistEntry} entry
 * @returns {Promise<{ entry: PlaylistEntry, confirmedAbsent: boolean }>}
 */
export async function deleteWithRecovery(tabId, session, entry) {
  let failure;
  try {
    await attemptDelete(tabId, session.playlistId, entry);
    return { entry, confirmedAbsent: false };
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  // A request may have succeeded even when its response was lost. Read back first.
  try {
    return await recoverFromStaleEntry(tabId, session, entry);
  } catch (err) {
    throw new Error(
      t('errDeleteFailedRetry', { first: failure, recheck: err instanceof Error ? err.message : String(err) }),
      {
        cause: err,
      },
    );
  }
}
