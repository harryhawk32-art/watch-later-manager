/**
 * Quick Watch playback actions and runtime message handling for the service worker.
 * @module background/quickwatch
 */

import { t } from '../shared/i18n.js';
import { MSG } from '../shared/messages.js';
import { engineRequest, navigateVideo, showControls, writePoolCache } from './engine.js';
import {
  assertCurrentVideo,
  bootstrapPlayback,
  deleteWithRecovery,
  getSession,
  locks,
  notify,
  saveSession,
} from './session.js';

/**
 * @typedef {import('../shared/types.js').PlaybackSession} PlaybackSession
 * @typedef {import('../shared/types.js').WatchLaterEntry} WatchLaterEntry
 */

/**
 * Validate the tab URL and ensure an active, synchronized playback session exists.
 * @param {number} tabId
 * @param {'next' | 'random' | 'skip'} action
 * @returns {Promise<PlaybackSession>}
 */
async function ensureTabAndSession(tabId, action) {
  const session = await getSession(tabId);
  const tab = await chrome.tabs.get(tabId); // Fail before deleting when the tab is gone.
  /** @type {URL} */
  let url;
  try {
    url = new URL(tab.url || '');
  } catch {
    throw new Error(t('errNotYoutubePage'));
  }
  if (url.origin !== 'https://www.youtube.com') throw new Error(t('errNotYoutubePage'));
  const videoId = url.pathname === '/watch' ? url.searchParams.get('v') : null;
  if (
    !session?.active ||
    session.pending ||
    (!session.navigationPending && videoId !== session.queue[session.index]?.videoId)
  ) {
    return bootstrapPlayback(tabId, session, videoId, action);
  }
  return session;
}

/**
 * Complete an interrupted navigation if one was already staged in `session.next`.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @returns {Promise<boolean>}
 */
async function resumePendingNavigation(tabId, session) {
  if (!session.navigationPending || !session.next) return false;
  await navigateVideo(tabId, session.navigationPending);
  session.queue = session.next.queue;
  session.index = session.next.index;
  delete session.next;
  session.navigationPending = null;
  await saveSession(tabId, session);
  await notify(tabId, session);
  return true;
}

/**
 * Refresh cached pool entries once before deleting so `setVideoId` values are current.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @returns {Promise<WatchLaterEntry>}
 */
async function refreshCachedPoolBeforeDelete(tabId, session, current) {
  // Cached setVideoId may be stale; refresh from live data once before deleting.
  const fresh = await engineRequest(tabId, {
    type: MSG.LIST_ALL,
    playlistId: session.playlistId,
    throttleMs: 0,
    quiet: true,
  });
  const snapshot = fresh.result;
  let updatedCurrent = current;
  if (Array.isArray(snapshot?.entries) && snapshot.entries.length) {
    /** @type {WatchLaterEntry[]} */
    const freshEntries = snapshot.entries;
    const byVideo = new Map(freshEntries.map((e) => [e.videoId, e]));
    session.pool = freshEntries;
    session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
    session.sessionIndex = snapshot.sessionIndex ?? session.sessionIndex;
    updatedCurrent = session.queue[session.index] || current;
    await writePoolCache(session.playlistId, session.sessionIndex, snapshot.entries);
  }
  session.fromCache = false;
  await saveSession(tabId, session);
  return updatedCurrent;
}

/**
 * Append a deletion entry to the session audit log (capped at 5000 entries).
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @param {{ entry: WatchLaterEntry, confirmedAbsent: boolean }} outcome
 */
function appendDeleteAudit(session, current, outcome) {
  session.audit = [
    ...(session.audit || []),
    {
      at: new Date().toISOString(),
      action: outcome.confirmedAbsent ? t('auditConfirmedAbsent') : t('auditQuickWatchDelete'),
      videoId: current.videoId,
      setVideoId: outcome.entry.setVideoId,
      title: current.title,
    },
  ].slice(-5000);
}

/**
 * Verify the active video, delete it with recovery, update pool cache, and record audit.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @returns {Promise<WatchLaterEntry>}
 */
async function deleteCurrentEntry(tabId, session, current) {
  await assertCurrentVideo(tabId, current);
  const activeEntry = session.fromCache ? await refreshCachedPoolBeforeDelete(tabId, session, current) : current;
  session.pending = true;
  await saveSession(tabId, session); // Guard against worker termination during a deletion.
  try {
    const outcome = await deleteWithRecovery(tabId, session, activeEntry);
    session.pool = session.pool.filter((e) => e.videoId !== activeEntry.videoId);
    await writePoolCache(session.playlistId, session.sessionIndex, session.pool);
    appendDeleteAudit(session, activeEntry, outcome);
  } catch (err) {
    session.pending = false;
    await saveSession(tabId, session);
    throw err;
  }
  session.pending = false;
  return activeEntry;
}

/**
 * Compute the next queue and index in sequential or random order.
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @param {boolean} random
 * @returns {{ queue: WatchLaterEntry[], index: number }}
 */
function pickNextQueuePosition(session, current, random) {
  if (random) {
    const candidates = session.pool.filter((e) => e.videoId && e.videoId !== current.videoId);
    const queue = session.pool.filter((e) => e.videoId);
    if (!candidates.length) return { queue, index: queue.length };
    const next = candidates[Math.floor(Math.random() * candidates.length)];
    return { queue, index: queue.findIndex((e) => e.videoId === next.videoId) };
  }
  const queue = session.queue;
  let index = session.index + 1;
  while (queue[index] && !session.pool.some((e) => e.videoId === queue[index].videoId)) index += 1;
  return { queue, index };
}

/**
 * Delete the current entry and advance to the next video (or random when enabled).
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @returns {Promise<{ queue: WatchLaterEntry[], index: number }>}
 */
async function executeNextAction(tabId, session, current) {
  const activeEntry = await deleteCurrentEntry(tabId, session, current);
  return pickNextQueuePosition(session, activeEntry, !!session.alwaysRandom);
}

/**
 * Delete the current entry and pick a random remaining video.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @returns {Promise<{ queue: WatchLaterEntry[], index: number }>}
 */
async function executeRandomAction(tabId, session, current) {
  const activeEntry = await deleteCurrentEntry(tabId, session, current);
  return pickNextQueuePosition(session, activeEntry, true);
}

/**
 * Advance without deleting the current entry.
 * @param {number} _tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry} current
 * @returns {Promise<{ queue: WatchLaterEntry[], index: number }>}
 */
async function executeSkipAction(_tabId, session, current) {
  return pickNextQueuePosition(session, current, !!session.alwaysRandom);
}

/** @type {Readonly<Record<string, (tabId: number, session: PlaybackSession, current: WatchLaterEntry) => Promise<{ queue: WatchLaterEntry[], index: number }>>>} */
const ACTION_HANDLERS = Object.freeze({
  next: executeNextAction,
  random: executeRandomAction,
  skip: executeSkipAction,
});

/**
 * Persist the staged next target, navigate if present, and broadcast the result.
 * @param {number} tabId
 * @param {PlaybackSession} session
 * @param {WatchLaterEntry[]} queue
 * @param {number} index
 */
async function advanceAndRecord(tabId, session, queue, index) {
  const next = queue[index];
  // Persist successful deletion even when navigating subsequently fails.
  session.navigationPending = next ? `https://www.youtube.com/watch?v=${next.videoId}` : null;
  if (next) session.next = { queue, index };
  if (!next) session.active = false;
  await saveSession(tabId, session);
  if (next && session.navigationPending) {
    try {
      await navigateVideo(tabId, session.navigationPending);
    } catch (err) {
      await notify(tabId, session);
      throw new Error(t('errTabNavigateFailed', { message: err instanceof Error ? err.message : String(err) }), {
        cause: err,
      });
    }
    session.queue = queue;
    session.index = index;
    session.navigationPending = null;
    delete session.next;
    await saveSession(tabId, session);
  }
  await showControls(tabId, session.active);
  await notify(tabId, session);
}

/**
 * Execute a Quick Watch action (`next`, `random`, or `skip`) for a tab.
 * @param {number} tabId
 * @param {'next' | 'random' | 'skip'} action
 * @returns {Promise<{ ok: true, session: PlaybackSession }>}
 */
export async function playbackAction(tabId, action) {
  const handler = Object.hasOwn(ACTION_HANDLERS, action) ? ACTION_HANDLERS[action] : null;
  if (!handler) throw new Error(t('errUnknownAction'));
  if (locks.has(tabId)) throw new Error(t('errBusyWait'));
  locks.add(tabId);
  try {
    const session = await ensureTabAndSession(tabId, action);
    if (await resumePendingNavigation(tabId, session)) return { ok: true, session };
    const current = session.queue[session.index];
    const { queue, index } = await handler(tabId, session, current);
    await advanceAndRecord(tabId, session, queue, index);
    return { ok: true, session };
  } finally {
    locks.delete(tabId);
  }
}

/**
 * Wrap a command handler to reject when a playback action lock is held for the tab.
 * @param {(tabId: number, msg: any) => Promise<Record<string, unknown>>} handler
 * @returns {(tabId: number, msg: any) => Promise<Record<string, unknown>>}
 */
function requireUnlocked(handler) {
  return async (tabId, msg) => {
    if (locks.has(tabId)) throw new Error(t('errBusy'));
    return handler(tabId, msg);
  };
}

/**
 * Start a new playback session on a tab and enable on-page controls.
 * @param {number} tabId
 * @param {any} msg
 * @returns {Promise<Record<string, unknown>>}
 */
async function handleStartCommand(tabId, msg) {
  await chrome.tabs.get(tabId);
  const previous = await getSession(tabId);
  const session = { ...msg.session, active: true, pending: false, audit: previous?.audit || [] };
  await saveSession(tabId, session);
  await showControls(tabId, true);
  return { ok: true, session };
}

/**
 * Deactivate the tab's playback session and hide on-page controls.
 * @param {number} tabId
 * @returns {Promise<Record<string, unknown>>}
 */
async function handleStopCommand(tabId) {
  const session = await getSession(tabId);
  if (session) {
    session.active = false;
    await saveSession(tabId, session);
  }
  await showControls(tabId, false);
  return { ok: true };
}

/**
 * Update playback settings (`alwaysRandom`) for the tab's active session.
 * @param {number} tabId
 * @param {any} msg
 * @returns {Promise<Record<string, unknown>>}
 */
async function handleSettingsCommand(tabId, msg) {
  const session = await getSession(tabId);
  if (session) {
    session.alwaysRandom = !!msg.alwaysRandom;
    await saveSession(tabId, session);
  }
  return { ok: true };
}

/** @type {Readonly<Record<string, (tabId: number, msg: any) => Promise<Record<string, unknown>>>>} */
const MESSAGE_HANDLERS = Object.freeze({
  [MSG.UI]: (tabId, msg) => playbackAction(tabId, msg.action),
  action: (tabId, msg) => playbackAction(tabId, msg.action),
  get: async (tabId) => ({ ok: true, session: await getSession(tabId) }),
  navigate: async (tabId, msg) => {
    await navigateVideo(tabId, msg.url);
    return { ok: true };
  },
  start: requireUnlocked(handleStartCommand),
  stop: requireUnlocked(handleStopCommand),
  settings: requireUnlocked(handleSettingsCommand),
});

/**
 * Handle an incoming UI or panel playback-request runtime message.
 * @param {any} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, unknown>>}
 */
export async function handlePlaybackMessage(msg, sender) {
  const tabId = sender.tab?.id ?? msg.tabId;
  if (!Number.isInteger(tabId)) throw new Error(t('errNoYoutubeTab'));
  const key = msg.source === MSG.UI ? MSG.UI : msg.command;
  const handler = typeof key === 'string' && Object.hasOwn(MESSAGE_HANDLERS, key) ? MESSAGE_HANDLERS[key] : null;
  if (!handler) throw new Error(t('errUnknownAction'));
  return handler(tabId, msg);
}
