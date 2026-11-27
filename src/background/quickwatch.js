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
 * Execute a Quick Watch action (`next`, `random`, or `skip`) for a tab.
 * @param {number} tabId
 * @param {'next' | 'random' | 'skip'} action
 * @returns {Promise<{ ok: true, session: PlaybackSession }>}
 */
export async function playbackAction(tabId, action) {
  if (!['next', 'random', 'skip'].includes(action)) throw new Error(t('errUnknownAction'));
  if (locks.has(tabId)) throw new Error(t('errBusyWait'));
  locks.add(tabId);
  try {
    let session = await getSession(tabId);
    const tab = await chrome.tabs.get(tabId); // Fail before deleting when the tab is gone.
    const url = new URL(tab.url || '');
    if (url.origin !== 'https://www.youtube.com') throw new Error(t('errNotYoutubePage'));
    const videoId = url.pathname === '/watch' ? url.searchParams.get('v') : null;
    if (
      !session?.active ||
      session.pending ||
      (!session.navigationPending && videoId !== session.queue[session.index]?.videoId)
    ) {
      session = await bootstrapPlayback(tabId, session, videoId, action);
    }
    let current = session.queue[session.index];
    if (session.navigationPending && session.next) {
      await navigateVideo(tabId, session.navigationPending);
      session.queue = session.next.queue;
      session.index = session.next.index;
      delete session.next;
      session.navigationPending = null;
      await saveSession(tabId, session);
      await notify(tabId, session);
      return { ok: true, session };
    }
    if (action !== 'skip') {
      await assertCurrentVideo(tabId, current);
      if (session.fromCache) {
        // Cached setVideoId may be stale; refresh from live data once before deleting.
        const fresh = await engineRequest(tabId, {
          type: MSG.LIST_ALL,
          playlistId: session.playlistId,
          throttleMs: 0,
          quiet: true,
        });
        const snapshot = fresh.result;
        if (Array.isArray(snapshot?.entries) && snapshot.entries.length) {
          /** @type {WatchLaterEntry[]} */
          const freshEntries = snapshot.entries;
          const byVideo = new Map(freshEntries.map((e) => [e.videoId, e]));
          session.pool = freshEntries;
          session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
          session.sessionIndex = snapshot.sessionIndex ?? session.sessionIndex;
          current = session.queue[session.index] || current;
          await writePoolCache(session.playlistId, session.sessionIndex, snapshot.entries);
        }
        session.fromCache = false;
        await saveSession(tabId, session);
      }
      session.pending = true;
      await saveSession(tabId, session); // Guard against worker termination during a deletion.
      try {
        const outcome = await deleteWithRecovery(tabId, session, current);
        session.pool = session.pool.filter((e) => e.videoId !== current.videoId);
        await writePoolCache(session.playlistId, session.sessionIndex, session.pool);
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
      } catch (err) {
        session.pending = false;
        await saveSession(tabId, session);
        throw err;
      }
      session.pending = false;
    }
    const random = action === 'random' || session.alwaysRandom;
    let queue = session.queue;
    let index = session.index + 1;
    while (queue[index] && !session.pool.some((e) => e.videoId === queue[index].videoId)) index += 1;
    if (random) {
      const candidates = session.pool.filter((e) => e.videoId && e.videoId !== current.videoId);
      queue = session.pool.filter((e) => e.videoId);
      if (candidates.length) {
        const next = candidates[Math.floor(Math.random() * candidates.length)];
        index = queue.findIndex((e) => e.videoId === next.videoId);
      } else {
        index = queue.length;
      }
    }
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
    return { ok: true, session };
  } finally {
    locks.delete(tabId);
  }
}

/**
 * Handle an incoming UI or panel playback-request runtime message.
 * @param {any} msg
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, unknown>>}
 */
export async function handlePlaybackMessage(msg, sender) {
  const tabId = sender.tab?.id ?? msg.tabId;
  if (!Number.isInteger(tabId)) throw new Error(t('errNoYoutubeTab'));
  if (msg.source === MSG.UI || msg.command === 'action') return playbackAction(tabId, msg.action);
  if (msg.command === 'get') return { ok: true, session: await getSession(tabId) };
  if (msg.command === 'navigate') {
    await navigateVideo(tabId, msg.url);
    return { ok: true };
  }
  if (locks.has(tabId)) throw new Error(t('errBusy'));
  if (msg.command === 'start') {
    await chrome.tabs.get(tabId);
    const previous = await getSession(tabId);
    const session = { ...msg.session, active: true, pending: false, audit: previous?.audit || [] };
    await saveSession(tabId, session);
    await showControls(tabId, true);
    return { ok: true, session };
  }
  if (msg.command === 'stop') {
    const session = await getSession(tabId);
    if (session) {
      session.active = false;
      await saveSession(tabId, session);
    }
    await showControls(tabId, false);
    return { ok: true };
  }
  if (msg.command === 'settings') {
    const session = await getSession(tabId);
    if (session) {
      session.alwaysRandom = !!msg.alwaysRandom;
      await saveSession(tabId, session);
    }
    return { ok: true };
  }
  throw new Error(t('errUnknownAction'));
}
