(() => {
  'use strict';

  if (typeof require === 'function' && typeof module !== 'undefined') {
    require('./i18n.js');
    require('./engine-parser.js');
    require('./engine-innertube.js');
    require('./engine-delete.js');
    require('./engine-controls.js');
  }

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  function progLog(msg) {
    try {
      chrome.runtime.sendMessage({ source: 'wlm-progress', text: msg });
    } catch {
      /* ignore */
    }
  }

  function init() {
    // Prevent duplicate initialization on reinjection (injectEngine).
    // When extension reload invalidates chrome APIs, engineSelfDestruct clears the flag
    // so the next injection can initialize a fresh engine.
    if (typeof window !== 'undefined') {
      if (window.__wlmEngineLoaded) return;
      window.__wlmEngineLoaded = true;
    }
    if (typeof chrome !== 'undefined' && WLM.chromeContextAlive() && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
        if (!req || req.source !== 'wlm') return;
        (async () => {
          // Respond immediately to control bar and progress requests without waiting for ytcfg
          if (req.type === 'wlm-showControls') {
            WLM.setControlsRequested(true);
            WLM.renderControlsBar();
            WLM.setControlsStored(true);
            return { ok: true };
          }
          if (req.type === 'wlm-hideControls') {
            WLM.setControlsRequested(false);
            WLM.removeControlsBar();
            WLM.setControlsStored(false);
            return { ok: true };
          }
          if (req.type === 'wlm-setControlsEnabled') {
            // Update button enabled state; on first click, background fetches the queue.
            WLM.setControlsEnabled(!!req.enabled);
            return { ok: true };
          }
          if (req.type === 'wlm-navigationStarted') {
            WLM.showControlsStatus(WLM.t('navLoadingNext'));
            return { ok: true };
          }
          if (req.type === 'wlm-getProgress') {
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
            return {
              ok: true,
              result,
              // Report whether the control bar is currently rendered in the DOM
              ...WLM.getControlsState(),
            };
          }
          await WLM.ensureLifted();
          const keySource = WLM.getYtcfgValue('INNERTUBE_API_KEY') ? (WLM.isHtmlProvided() ? 'html' : 'page') : 'fallback';
          if (keySource !== 'page') {
            progLog(WLM.t(keySource === 'html' ? 'apiKeySourceHtml' : 'apiKeySourceFallback'));
          }
          const lifted = WLM.getLifted();
          switch (req.type) {
            case 'wlm-ping':
              return {
                ok: true,
                isTarget: WLM.isPlaylistTargetPage(req.playlistId || 'WL'),
                playlistId: req.playlistId || 'WL',
                ready: !!WLM.getYtcfgValue('INNERTUBE_API_KEY'),
                keySource,
                liftedYtcfg: !!(lifted && lifted.ytcfg),
                liftedInitialData: !!(lifted && lifted.ytInitialData),
                sessionIndex: WLM.getSessionIndex() ?? null,
              };
            case 'wlm-listAll': {
              const result = await WLM.fetchAllWatchLaterEntries({ throttleMs: req.throttleMs, quiet: !!req.quiet, playlistId: req.playlistId || 'WL', log: progLog });
              return { ok: true, result: { ...result, sessionIndex: WLM.getSessionIndex() ?? null } };
            }
            case 'wlm-delete': {
              const result = await WLM.deleteEntries(req.entries || [], { ...(req.opts || {}), playlistId: req.playlistId || 'WL', log: progLog });
              return { ok: true, result };
            }
            case 'wlm-add': {
              await WLM.addVideoToWatchLater(req.videoId, WLM.getClientContext(), req.playlistId || 'WL');
              return { ok: true, result: { videoId: req.videoId } };
            }
            case 'wlm-deleteOldestN': {
              const result = await WLM.deleteOldestN(req.n || 0, { ...(req.opts || {}), log: progLog });
              return { ok: true, result };
            }
            case 'wlm-setSort': {
              const order = Number(req.order);
              if (!Number.isFinite(order)) return { ok: false, error: WLM.t('errInvalidSortOrder') };
              // Poll until the sort change is reflected (YouTube may not apply it immediately)
              const sortState = await WLM.ensurePlaylistOrder(order, progLog, req.playlistId || 'WL');
              return { ok: true, result: { sortState } };
            }
            default:
              return { ok: false, error: WLM.t('errUnknownRequest', { type: req.type }) };
          }
        })().then(
          (res) => sendResponse(res),
          (err) => sendResponse({ ok: false, error: String(err?.message || err) })
        );
        return true;
      });
    }
    if (typeof chrome !== 'undefined' && WLM.chromeContextAlive()) WLM.restorePlaybackControls();
    if (typeof window !== 'undefined') {
      WLM.initControls();
      window.addEventListener('message', (ev) => {
        if (ev.source !== window) return;
        const d = ev.data;
        if (d && d.source === 'wlm-extract') WLM.setLifted(d.payload);
      });
      window.addEventListener('load', () => {
        window.postMessage({ source: 'wlm-request' }, '*');
      });
      window.addEventListener('yt-navigate-finish', () => {
        setTimeout(() => {
          window.postMessage({ source: 'wlm-request' }, '*');
          WLM.restorePlaybackControls();
        }, 300);
      });
    }
  }

  const Pure = {
    CONFIG: WLM.CONFIG,
    DEFAULT_SETTINGS: WLM.DEFAULT_SETTINGS,
    extractEntriesAndContinuation: WLM.extractEntriesAndContinuation,
    extractPlaylistMetadata: WLM.extractPlaylistMetadata,
    extractSortState: WLM.extractSortState,
    filterEntries: WLM.filterEntries,
    computeStats: WLM.computeStats,
    parseLenSec: WLM.parseLenSec,
    buildExportPayload: WLM.buildExportPayload,
    shouldRescan: WLM.shouldRescan,
    buildRemovalAction: WLM.buildRemovalAction,
    isPlaylistTargetPage: WLM.isPlaylistTargetPage,
    extractJsonFromScriptText: WLM.extractJsonFromScriptText,
    selectAuthSecrets: WLM.selectAuthSecrets,
    buildRequestHeaders: WLM.buildRequestHeaders,
    buildPlaylistBrowseBody: WLM.buildPlaylistBrowseBody,
    getSessionIndex: WLM.getSessionIndex,
    pickYtcfgValue: WLM.pickYtcfgValue,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Pure;
  } else {
    init();
  }
})();
