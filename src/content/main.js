/**
 * Content script entry point: message routing and module initialization.
 * @module content/main
 */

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
 * @param {import('../shared/types.js').TabMessage} req
 * @returns {Promise<import('../shared/types.js').MessageResponse>}
 */
async function handleMessage(req) {
  if (req.type === MSG.SHOW_CONTROLS) {
    setControlsRequested(true);
    renderControlsBar();
    return { ok: true };
  }
  if (req.type === MSG.HIDE_CONTROLS) {
    hideControlsBar();
    return { ok: true };
  }
  if (req.type === MSG.SET_CONTROLS_ENABLED) {
    setControlsEnabled(!!req.enabled);
    return { ok: true };
  }
  if (req.type === MSG.NAVIGATION_STARTED) {
    showControlsStatus(t('navLoadingNext'));
    return { ok: true };
  }
  if (req.type === MSG.GET_PROGRESS) {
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

  await ensureLifted();
  const liftedState = getLiftedState();
  const keySource = getYtcfgValue('INNERTUBE_API_KEY') ? (liftedState.htmlProvided ? 'html' : 'page') : 'fallback';
  if (keySource !== 'page') {
    progLog(t(keySource === 'html' ? 'apiKeySourceHtml' : 'apiKeySourceFallback'));
  }
  const playlistId = req.playlistId || 'WL';

  switch (req.type) {
    case MSG.PING:
      return {
        ok: true,
        isTarget: isPlaylistTargetPage(playlistId),
        playlistId,
        ready: !!getYtcfgValue('INNERTUBE_API_KEY'),
        keySource,
        liftedYtcfg: liftedState.hasYtcfg,
        liftedInitialData: liftedState.hasInitialData,
        sessionIndex: getSessionIndex() ?? null,
      };
    case MSG.LIST_ALL: {
      const result = await fetchAllWatchLaterEntries({
        throttleMs: req.throttleMs,
        quiet: !!req.quiet,
        playlistId,
        log: progLog,
      });
      return { ok: true, result: { ...result, sessionIndex: getSessionIndex() ?? null } };
    }
    case MSG.DELETE: {
      const result = await deleteEntries(req.entries || [], { ...(req.opts || {}), playlistId, log: progLog });
      return { ok: true, result };
    }
    case MSG.ADD:
      await editPlaylist(
        [{ action: 'ACTION_ADD_VIDEO', addedVideoId: req.videoId }],
        getClientContext(),
        playlistId,
        'errAddApiFailed',
      );
      return { ok: true, result: { videoId: req.videoId } };
    case MSG.DELETE_OLDEST_N: {
      const result = await deleteOldestN(req.n || 0, { ...(req.opts || {}), log: progLog });
      return { ok: true, result };
    }
    case MSG.SET_SORT: {
      const order = Number(req.order);
      if (!Number.isFinite(order)) return { ok: false, error: t('errInvalidSortOrder') };
      return { ok: true, result: { sortState: await ensurePlaylistOrder(order, progLog, playlistId) } };
    }
    default:
      return { ok: false, error: t('errUnknownRequest', { type: req.type }) };
  }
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
