/**
 * Content script entry point: message routing and module initialization.
 * @module content/main
 */

import { classifyFailure } from '../shared/diagnostics.js';
import { t } from '../shared/i18n.js';
import { MSG, sendRuntime } from '../shared/messages.js';
import {
  chromeContextAlive,
  hideControlsBar,
  initControls,
  isControlsVisible,
  renderControlsBar,
  restorePlaybackControls,
  setControlsEnabled,
  setControlsRequested,
  showControlsStatus,
} from './controls.js';
import { deleteEntries, deleteOldestN } from './delete.js';
import {
  editPlaylist,
  ensureLifted,
  ensurePlaylistOrder,
  fetchAllWatchLaterEntries,
  getClientContext,
  getExpectedCountFromPage,
  getLiftedState,
  getSessionIndex,
  getYtcfgValue,
  setLiftedPayload,
} from './innertube.js';
import { isPlaylistTargetPage } from './parser.js';

/** @param {string} msg */
function progLog(msg) {
  try {
    void sendRuntime({ source: MSG.PROGRESS, text: msg });
  } catch {
    /* ignore */
  }
}

/**
 * @typedef {{ liftedState: ReturnType<typeof getLiftedState>, keySource: 'html' | 'page' | 'fallback', playlistId: string }} LiftedMessageContext
 * @typedef {(req: import('../shared/types.js').TabMessage, ctx: LiftedMessageContext) => Promise<import('../shared/types.js').MessageResponse>} LiftedHandler
 * @typedef {(req: import('../shared/types.js').TabMessage) => import('../shared/types.js').MessageResponse} ImmediateHandler
 */

/** @returns {import('../shared/types.js').MessageResponse} */
function handleShowControls() {
  setControlsRequested(true);
  renderControlsBar();
  return { ok: true };
}

/** @returns {import('../shared/types.js').MessageResponse} */
function handleHideControls() {
  hideControlsBar();
  return { ok: true };
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @returns {import('../shared/types.js').MessageResponse}
 */
function handleSetControlsEnabled(req) {
  setControlsEnabled(!!req.enabled);
  return { ok: true };
}

/** @returns {import('../shared/types.js').MessageResponse} */
function handleNavigationStarted() {
  showControlsStatus(t('navLoadingNext'));
  return { ok: true };
}

/** @returns {import('../shared/types.js').MessageResponse} */
function handleGetProgress() {
  let result = null;
  try {
    const v = document.querySelector('video');
    if (v) {
      result = {
        currentTime: v.currentTime || 0,
        duration: Number.isFinite(v.duration) ? v.duration : null,
        ended: !!v.ended,
        paused: !!v.paused,
        videoId: new URLSearchParams(location.search).get('v') || null,
      };
    }
  } catch {
    /* ignore */
  }
  return { ok: true, result, controlsVisible: isControlsVisible() };
}

/**
 * Ensure page `ytcfg`/`ytInitialData` is lifted and resolve API key source and playlist ID.
 * @param {import('../shared/types.js').TabMessage} req
 * @returns {Promise<LiftedMessageContext>}
 */
async function prepareLiftedContext(req) {
  await ensureLifted();
  const liftedState = getLiftedState();
  const keySource = getYtcfgValue('INNERTUBE_API_KEY') ? (liftedState.htmlProvided ? 'html' : 'page') : 'fallback';
  if (keySource !== 'page') {
    progLog(t(keySource === 'html' ? 'apiKeySourceHtml' : 'apiKeySourceFallback'));
  }
  return { liftedState, keySource, playlistId: req.playlistId || 'WL' };
}

/**
 * @param {import('../shared/types.js').TabMessage} _req
 * @param {LiftedMessageContext} ctx
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handlePing(_req, ctx) {
  return {
    ok: true,
    isTarget: isPlaylistTargetPage(ctx.playlistId),
    playlistId: ctx.playlistId,
    ready: !!getYtcfgValue('INNERTUBE_API_KEY'),
    keySource: ctx.keySource,
    liftedYtcfg: ctx.liftedState.hasYtcfg,
    liftedInitialData: ctx.liftedState.hasInitialData,
    sessionIndex: getSessionIndex() ?? null,
  };
}

/**
 * @param {unknown} err
 * @param {boolean} ytcfgOk
 * @returns {import('../shared/types.js').MessageResponse}
 */
function buildListFailureResponse(err, ytcfgOk) {
  const e = /** @type {{ status?: unknown, loggedIn?: unknown, message?: unknown } | null} */ (
    err && typeof err === 'object' ? err : null
  );
  const httpStatus = typeof e?.status === 'number' ? e.status : undefined;
  const loggedIn = e?.loggedIn === false || getYtcfgValue('LOGGED_IN') === false ? false : undefined;
  const expectedCount = getExpectedCountFromPage() ?? undefined;
  const code = classifyFailure({ httpStatus, error: err, ytcfgOk, loggedIn, expectedCount });
  const message = String(e?.message || err);
  return { ok: false, error: message, failure: { code, detail: message } };
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @param {LiftedMessageContext} ctx
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleListAll(req, ctx) {
  const ytcfgOk = Boolean(ctx.liftedState.hasYtcfg && getYtcfgValue('INNERTUBE_API_KEY'));
  try {
    const result = await fetchAllWatchLaterEntries({
      throttleMs: req.throttleMs,
      quiet: !!req.quiet,
      playlistId: ctx.playlistId,
      log: progLog,
    });
    const expectedCount = result.metadata?.reportedVideoCount ?? undefined;
    const base = { ok: true, result: { ...result, sessionIndex: getSessionIndex() ?? null } };
    if (result.entries.length === 0 && typeof expectedCount === 'number' && expectedCount > 0) {
      const code = classifyFailure({ ytcfgOk, parsedCount: 0, expectedCount });
      return { ...base, failure: { code, detail: `parsed 0 of ${expectedCount} expected` } };
    }
    return base;
  } catch (err) {
    return buildListFailureResponse(err, ytcfgOk);
  }
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @param {LiftedMessageContext} ctx
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleDelete(req, ctx) {
  const result = await deleteEntries(req.entries || [], {
    ...(req.opts || {}),
    playlistId: ctx.playlistId,
    log: progLog,
  });
  return { ok: true, result };
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @param {LiftedMessageContext} ctx
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleAdd(req, ctx) {
  await editPlaylist(
    [{ action: 'ACTION_ADD_VIDEO', addedVideoId: req.videoId }],
    getClientContext(),
    ctx.playlistId,
    'errAddApiFailed',
  );
  return { ok: true, result: { videoId: req.videoId } };
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleDeleteOldestN(req) {
  const result = await deleteOldestN(req.n || 0, { ...(req.opts || {}), log: progLog });
  return { ok: true, result };
}

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @param {LiftedMessageContext} ctx
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleSetSort(req, ctx) {
  const order = Number(req.order);
  if (!Number.isFinite(order) || !Number.isInteger(order)) return { ok: false, error: t('errInvalidSortOrder') };
  return { ok: true, result: { sortState: await ensurePlaylistOrder(order, progLog, ctx.playlistId) } };
}

/** @type {ReadonlySet<string>} */
const IMMEDIATE_MESSAGE_TYPES = new Set([
  MSG.SHOW_CONTROLS,
  MSG.HIDE_CONTROLS,
  MSG.SET_CONTROLS_ENABLED,
  MSG.NAVIGATION_STARTED,
  MSG.GET_PROGRESS,
]);

/** @type {Readonly<Record<string, ImmediateHandler | LiftedHandler>>} */
const MESSAGE_HANDLERS = Object.freeze({
  [MSG.SHOW_CONTROLS]: handleShowControls,
  [MSG.HIDE_CONTROLS]: handleHideControls,
  [MSG.SET_CONTROLS_ENABLED]: handleSetControlsEnabled,
  [MSG.NAVIGATION_STARTED]: handleNavigationStarted,
  [MSG.GET_PROGRESS]: handleGetProgress,
  [MSG.PING]: handlePing,
  [MSG.LIST_ALL]: handleListAll,
  [MSG.DELETE]: handleDelete,
  [MSG.ADD]: handleAdd,
  [MSG.DELETE_OLDEST_N]: handleDeleteOldestN,
  [MSG.SET_SORT]: handleSetSort,
});

/**
 * @param {import('../shared/types.js').TabMessage} req
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleMessage(req) {
  const type = req.type;
  const handler = typeof type === 'string' && Object.hasOwn(MESSAGE_HANDLERS, type) ? MESSAGE_HANDLERS[type] : null;
  if (handler && IMMEDIATE_MESSAGE_TYPES.has(type)) {
    return /** @type {ImmediateHandler} */ (handler)(req);
  }
  const ctx = await prepareLiftedContext(req);
  if (!handler) return { ok: false, error: t('errUnknownRequest', { type }) };
  return /** @type {LiftedHandler} */ (handler)(req, ctx);
}

/**
 * Initialize content script listeners, controls, and page bridge.
 */
export function init() {
  if (typeof window !== 'undefined') {
    if (/** @type {any} */ (window).__wlmEngineLoaded) return;
    /** @type {any} */ (window).__wlmEngineLoaded = true;
  }
  if (typeof chrome !== 'undefined' && chromeContextAlive() && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
      if (!req || req.source !== MSG.SOURCE_WLM) return;
      handleMessage(req).then(
        (res) => sendResponse(res),
        (err) => sendResponse({ ok: false, error: String(err?.message || err) }),
      );
      return true;
    });
  }
  if (typeof chrome !== 'undefined' && chromeContextAlive()) {
    void restorePlaybackControls();
  }
  if (typeof window !== 'undefined') {
    initControls();
    window.addEventListener('message', (ev) => {
      if (
        ev.source === window &&
        ev.data?.source === MSG.PAGE_EXTRACT &&
        ev.data.payload &&
        typeof ev.data.payload === 'object'
      ) {
        setLiftedPayload(ev.data.payload);
      }
    });
    window.addEventListener('load', () => window.postMessage({ source: MSG.PAGE_REQUEST }, '*'));
    window.addEventListener('yt-navigate-finish', () => {
      setTimeout(() => {
        window.postMessage({ source: MSG.PAGE_REQUEST }, '*');
        void restorePlaybackControls();
      }, 300);
    });
  }
}

init();
