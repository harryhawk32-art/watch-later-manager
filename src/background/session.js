/**
 * Per-tab playback session storage, bootstrapping, verification, and deletion recovery.
 * @module background/session
 */

import { t } from '../shared/i18n.js';
import { MSG, sendRuntime } from '../shared/messages.js';
import { sleep } from '../shared/playlist.js';
import { engineRequest, readPoolCache, refreshPoolCache, writePoolCache } from './engine.js';

/**
 * @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry
 */

/**
 * @typedef {object} PlaybackSession
 * @property {boolean} active
 * @property {PlaylistEntry[]} queue
 * @property {PlaylistEntry[]} pool
 * @property {number} index
 * @property {string} playlistId
 * @property {number | string | null | undefined} [sessionIndex]
 * @property {boolean} [fromCache]
 * @property {boolean} [alwaysRandom]
 * @property {Array<Record<string, unknown>>} [audit]
 * @property {boolean} [pending]
 * @property {string | null} [navigationPending]
 * @property {{ queue: PlaylistEntry[], index: number }} [next]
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
 * Initialize a playback session from cache or a fresh playlist scan.
 * @param {number} tabId
 * @param {PlaybackSession | null} previous
 * @param {string | null} videoId
 * @param {string} action
 * @returns {Promise<PlaybackSession>}
 */
export async function bootstrapPlayback(tabId, previous, videoId, action) {
  const playlistId = previous?.playlistId || 'WL';
  let sessionIndex = previous?.sessionIndex;
  if (sessionIndex === undefined) {
    try {
      sessionIndex = (await engineRequest(tabId, { type: MSG.PING, playlistId })).sessionIndex ?? null;
    } catch {
      sessionIndex = null;
    }
  }
  const cached = await readPoolCache(playlistId, sessionIndex);
  let pool = cached?.entries || null;
  const fromCache = !!pool && (!videoId || pool.some((entry) => entry.videoId === videoId));
  if (fromCache) {
    void refreshPoolCache(tabId, playlistId, sessionIndex); // Return cached list immediately, refresh in background.
  } else {
    const response = await engineRequest(tabId, {
      type: MSG.LIST_ALL,
      playlistId,
      throttleMs: 0,
      quiet: true,
    });
    pool = response.result?.entries || [];
    sessionIndex = response.result?.sessionIndex ?? sessionIndex;
    await writePoolCache(playlistId, sessionIndex, pool);
  }
  const queue = pool.filter((entry) => entry.videoId);
  if (!queue.length) throw new Error(t('errQueueEmpty'));
  let index = videoId ? queue.findIndex((entry) => entry.videoId === videoId) : 0;
  if (index < 0) throw new Error(t('errVideoNotInList'));
  if (!videoId && action === 'random') index = Math.floor(Math.random() * queue.length);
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
 * Delete the current video from the playlist, rescanning to verify/recover on failure.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {PlaylistEntry} entry
 * @returns {Promise<{ entry: PlaylistEntry, confirmedAbsent: boolean }>}
 */
export async function deleteWithRecovery(tabId, session, entry) {
  const attempt = async (target) => {
    await assertCurrentVideo(tabId, target);
    const response = await engineRequest(tabId, {
      type: MSG.DELETE,
      playlistId: session.playlistId,
      entries: [target],
      opts: { batchSize: 1, throttleMs: 0, maxRetries: 1, allowRescan: false },
    });
    if (!response.result?.deleted?.some((e) => e.videoId === target.videoId)) {
      throw new Error(response.result?.errors?.at(-1)?.message || t('errDeleteNoConfirm'));
    }
  };
  let failure;
  try {
    await attempt(entry);
    return { entry, confirmedAbsent: false };
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  // A request may have succeeded even when its response was lost. Read back first.
  try {
    const fresh = await engineRequest(tabId, {
      type: MSG.LIST_ALL,
      playlistId: session.playlistId,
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
    await assertCurrentVideo(tabId, entry);
    session.pool = snapshot.entries;
    const byVideo = new Map(snapshot.entries.map((e) => [e.videoId, e]));
    session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
    await saveSession(tabId, session);
    const matches = snapshot.entries.filter((e) => e.videoId === entry.videoId);
    if (!matches.length) return { entry, confirmedAbsent: true };
    const target = matches.find((e) => e.setVideoId && e.setVideoId === entry.setVideoId) || matches[0];
    if (matches.length > 1 && (!target.setVideoId || !matches.some((e) => e.setVideoId === entry.setVideoId))) {
      throw new Error(t('errDuplicateVideo'));
    }
    await sleep(500);
    await attempt(target);
    return { entry: target, confirmedAbsent: false };
  } catch (err) {
    throw new Error(
      t('errDeleteFailedRetry', { first: failure, recheck: err instanceof Error ? err.message : String(err) }),
      {
        cause: err,
      },
    );
  }
}
