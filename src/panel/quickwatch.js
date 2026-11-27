/**
 * Quick Watch playback queue, progress polling, and mini-control synchronization.
 * @module panel/quickwatch
 */

import { t } from '../shared/i18n.js';
import { MSG, sendRuntime, sendToTab } from '../shared/messages.js';
import { filterEntries } from '../shared/playlist.js';
import { findYoutubeTab } from './bridge.js';
import { renderList, renderStats } from './list.js';
import { $, log, setStatus } from './log.js';
import { filteredEntries, loadAudit, qw, saveAudit, saveCache, saveSettings, settings, state } from './state.js';

/**
 * @typedef {import('../shared/types.js').WatchLaterEntry} PlaylistEntry
 * @typedef {import('../shared/types.js').PlaybackSession} PlaybackSession
 */

/**
 * Show or hide the Quick Watch panel and toggle mini backup controls.
 * @param {boolean} on
 */
function setQuickwatchVisible(on) {
  const wrap = $('wlm-qw');
  if (wrap) wrap.hidden = !on;
  for (const id of ['wlm-mini-next', 'wlm-mini-random', 'wlm-mini-skip']) {
    const el = /** @type {HTMLButtonElement | null} */ ($(id));
    if (el) el.disabled = !on;
  }
}

/**
 * Update the Quick Watch header title and queue counter.
 * @param {string} titleText
 */
function setQwHeader(titleText) {
  const titleEl = $('wlm-qw-title');
  if (titleEl) titleEl.textContent = titleText;
  const counter = $('wlm-qw-counter');
  if (counter) counter.textContent = `${qw.index + 1} / ${qw.queue.length}`;
}

/**
 * Update the Quick Watch progress bar fill width.
 * @param {number} ratio
 */
function qwBar(ratio) {
  const fill = $('wlm-qw-progress-fill');
  if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

/**
 * Return the currently playing Quick Watch entry, or null when inactive.
 * @returns {PlaylistEntry | null}
 */
export const qwCurrent = () => (qw.active ? qw.queue[qw.index] || null : null);

/**
 * Highlight the currently playing row in the list and scroll it into view.
 * @param {number} [retriesLeft=24]
 */
function qwHighlight(retriesLeft = 24) {
  const cur = qwCurrent();
  if (!cur) return;
  let found = false;
  for (const row of document.querySelectorAll('#wlm-list .wlm-item')) {
    const match = /** @type {HTMLElement} */ (row).dataset.vid === cur.videoId;
    row.classList.toggle('wlm-playing', match);
    if (match) found = true;
  }
  if (found) {
    document
      .querySelector(`#wlm-list .wlm-item[data-vid="${CSS.escape(cur.videoId)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (retriesLeft > 0) setTimeout(() => qwHighlight(retriesLeft - 1), 150);
}

/**
 * Send a playback control command to the background service worker.
 * @param {string} command
 * @param {Record<string, unknown>} [extra={}]
 * @returns {Promise<any>}
 */
export async function playbackRequest(command, extra = {}) {
  if (!qw.tabId) throw new Error(t('errNoYoutubeTab'));
  const res = await sendRuntime({ source: MSG.PLAYBACK_REQUEST, command, tabId: qw.tabId, ...extra });
  if (!res?.ok) throw new Error(res?.error || t('ctrlActionFailed'));
  return res;
}

/**
 * Synchronize panel Quick Watch state with a background playback session.
 * @param {PlaybackSession | null | undefined} session
 * @param {number} tabId
 */
export function syncPlayback(session, tabId) {
  if (!session) return;
  qw.tabId = tabId;
  qw.queue = session.queue;
  qw.index = session.index;
  qw.active = session.active;
  qw.playlistId = session.playlistId;
  state.entries = session.pool;
  saveCache();
  const audit = loadAudit();
  const known = new Set(audit.map((e) => `${e.at}:${e.videoId}`));
  for (const entry of session.audit || []) {
    if (!known.has(`${entry.at}:${entry.videoId}`)) audit.push(entry);
  }
  saveAudit(audit);
  setQuickwatchVisible(qw.active);
  setQwHeader(qwCurrent()?.title || t('qwQueueDone'));
  renderStats();
  renderList();
  qwHighlight();
  if (qw.active && !qw.timer) qw.timer = setInterval(qwPoll, 1000);
  if (!qw.active && qw.timer) {
    clearInterval(qw.timer);
    qw.timer = null;
  }
}

/**
 * Execute a Quick Watch playback action (`next`, `random`, or `skip`).
 * @param {'next' | 'random' | 'skip'} action
 */
export async function playbackAction(action) {
  if (!qw.active || qw.doing) return;
  qw.doing = true;
  try {
    const res = await playbackRequest('action', { action });
    if (qw.tabId !== null) syncPlayback(res.session, qw.tabId);
    log(qw.active ? t('logPlaying', { title: qwCurrent()?.title }) : t('qwQueueDone'));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(message, 'err');
    log(message);
  } finally {
    qw.doing = false;
  }
}

async function uiShowControls() {
  if (!qw.tabId) return;
  try {
    await sendToTab(qw.tabId, { source: MSG.SOURCE_WLM, type: MSG.SHOW_CONTROLS });
    await sendToTab(qw.tabId, { source: MSG.SOURCE_WLM, type: MSG.SET_CONTROLS_ENABLED, enabled: !!qw.active });
  } catch {
    /* ignore */
  }
}

/**
 * Determine whether the current video has reached the auto-delete progress threshold.
 * @param {{ ended?: boolean, currentTime: number, duration: number }} progress
 * @param {number} ratio
 * @returns {boolean}
 */
function shouldAutoAdvance(progress, ratio) {
  const threshold = settings.autoDelPercent > 0 ? settings.autoDelPercent / 100 : 0;
  if (threshold <= 0) return false;
  if (threshold >= 1) return progress.ended === true || progress.currentTime >= progress.duration - 1;
  return ratio >= threshold;
}

async function qwPoll() {
  if (!qw.active || !qw.tabId) return;
  let res;
  try {
    res = await sendToTab(qw.tabId, { source: MSG.SOURCE_WLM, type: MSG.GET_PROGRESS });
  } catch {
    return;
  }
  if (!qw.active || !res?.ok) return;
  const r = res.result;
  uiShowControls();
  if (!r?.duration || !Number.isFinite(r.duration)) return;
  const cur = qwCurrent();
  if (cur && r.videoId && r.videoId !== cur.videoId) return;
  const ratio = Math.max(0, Math.min(1, r.currentTime / r.duration));
  qwBar(ratio);
  if (!qw.doing && shouldAutoAdvance(r, ratio)) playbackAction('next');
}

async function qwLoad() {
  const e = qw.queue[qw.index];
  if (!e) {
    log(t('logQueueAllDone'));
    await closeQuickwatch();
    return;
  }
  setQwHeader(e.title || t('noTitle'));
  qwBar(0);
  await playbackRequest('start', {
    session: {
      queue: qw.queue,
      index: qw.index,
      pool: state.entries,
      playlistId: qw.playlistId,
      alwaysRandom: settings.alwaysRandom,
    },
  });
  await playbackRequest('navigate', { url: `https://www.youtube.com/watch?v=${e.videoId}` });
  await uiShowControls();
  qw.doing = false;
  qwHighlight();
  log(t('logPlaying', { title: e.title }));
}

/**
 * Advance Quick Watch when the currently playing video is deleted from the list.
 * @param {string} videoId
 */
export async function handleActiveVideoDeleted(videoId) {
  if (qw.active && qw.queue[qw.index]?.videoId === videoId) {
    qw.index += 1;
    await qwLoad();
  }
}

/**
 * Stop Quick Watch playback and optionally return the tab to the playlist page.
 * @param {boolean} [returnToPlaylist=true]
 */
export async function closeQuickwatch(returnToPlaylist = true) {
  qw.active = false;
  if (qw.timer) {
    clearInterval(qw.timer);
    qw.timer = null;
  }
  if (qw.tabId) await playbackRequest('stop');
  setQuickwatchVisible(false);
  renderStats();
  renderList();
  log(t('logQwEnded'));
  const tabId = qw.tabId;
  qw.tabId = null;
  if (tabId && returnToPlaylist) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.url?.startsWith('https://www.youtube.com/')) {
        await chrome.tabs.update(tabId, { url: `https://www.youtube.com/playlist?list=${qw.playlistId || 'WL'}` });
      }
    } catch {
      /* ignore */
    }
  }
}

/** @param {string} videoId */
function ensureVisibleInList(videoId) {
  if (filterEntries(state.entries, settings).some((x) => x.videoId === videoId)) return;
  settings.filter = 'all';
  settings.query = '';
  saveSettings();
  const queryEl = /** @type {HTMLInputElement | null} */ ($('wlm-query'));
  if (queryEl) queryEl.value = '';
  for (const c of document.querySelectorAll('.wlm-chip')) {
    c.classList.toggle('active', /** @type {HTMLElement} */ (c).dataset.filter === 'all');
  }
  renderList();
}

/**
 * Pick a random video from the full list and start Quick Watch playback.
 */
export function openQuickwatchRandom() {
  if (state.busy || qw.doing) return;
  const pool = state.entries.filter((e) => e.videoId);
  if (pool.length === 0) {
    log(t('logRandomNoTarget'));
    return;
  }
  const start = pool[Math.floor(Math.random() * pool.length)];
  log(t('logRandomPlay', { title: start.title }));
  try {
    ensureVisibleInList(start.videoId);
  } catch (err) {
    log(t('logRandomFilterFailed', { message: err instanceof Error ? err.message : String(err) }));
  }
  const queue = state.entries.filter((e) => e.videoId);
  const idx = queue.findIndex((x) => x.videoId === start.videoId);
  void openQuickwatchWithQueue(queue, idx === -1 ? 0 : idx);
}

/**
 * Start Quick Watch playback at the given index within the filtered list.
 * @param {number} i
 */
export function openQuickwatchAt(i) {
  if (state.busy || qw.doing) return;
  const target = filteredEntries()[i];
  if (!target) return;
  const queue = filteredEntries().filter((e) => e.videoId);
  const start = queue.findIndex((e) => e.videoId === target.videoId);
  if (start === -1) {
    log(t('logCannotPlay'));
    return;
  }
  void openQuickwatchWithQueue(queue, start);
}

/**
 * @param {PlaylistEntry[]} queue
 * @param {number} startIndex
 */
async function openQuickwatchWithQueue(queue, startIndex) {
  qw.queue = queue;
  qw.index = startIndex;
  qw.active = true;
  qw.doing = true;
  qw.playlistId = state.playlistId || 'WL';
  const tab = await findYoutubeTab();
  if (!tab || tab.id === undefined) {
    qw.active = false;
    log(t('errNoYoutubeTabOpen'));
    return;
  }
  qw.tabId = tab.id;
  setQuickwatchVisible(true);
  try {
    await qwLoad();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(t('logStartPlayFailed', { message }));
    await closeQuickwatch(false);
    setStatus(message, 'err');
    return;
  }
  if (!qw.timer) qw.timer = setInterval(qwPoll, 1000);
}
