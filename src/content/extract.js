/**
 * MAIN-world extractor that reads `ytcfg` and `ytInitialData` from the page context.
 * Cannot use ES module imports; `PAGE_MSG` mirrors `MSG.PAGE_*` in `src/shared/messages.js`.
 */
(() => {
  'use strict';

  const PAGE_MSG = Object.freeze({
    EXTRACT: 'wlmx-extract',
    REQUEST: 'wlmx-request',
  });

  /** @type {Window & { ytcfg?: any, ytInitialData?: any }} */
  const win = window;

  /**
   * Read YouTube's `ytcfg` configuration from `window.ytcfg` or inline HTML fallback.
   * @returns {Record<string, unknown> | null}
   */
  function readYtcfg() {
    let cfg = null;
    try {
      if (win.ytcfg && typeof win.ytcfg.get === 'function') {
        cfg = {
          INNERTUBE_API_KEY: win.ytcfg.get('INNERTUBE_API_KEY'),
          INNERTUBE_CLIENT_VERSION: win.ytcfg.get('INNERTUBE_CLIENT_VERSION'),
          HL: win.ytcfg.get('HL'),
          GL: win.ytcfg.get('GL'),
          VISITOR_DATA: win.ytcfg.get('VISITOR_DATA'),
          SESSION_INDEX: win.ytcfg.get('SESSION_INDEX'),
          DELEGATED_SESSION_ID: win.ytcfg.get('DELEGATED_SESSION_ID'),
          LOGGED_IN: win.ytcfg.get('LOGGED_IN'),
        };
      } else if (win.ytcfg && win.ytcfg.data_ && typeof win.ytcfg.data_ === 'object') {
        const d = win.ytcfg.data_;
        cfg = {
          INNERTUBE_API_KEY: d.INNERTUBE_API_KEY,
          INNERTUBE_CLIENT_VERSION: d.INNERTUBE_CLIENT_VERSION,
          HL: d.HL,
          GL: d.GL,
          VISITOR_DATA: d.VISITOR_DATA,
          SESSION_INDEX: d.SESSION_INDEX,
          DELEGATED_SESSION_ID: d.DELEGATED_SESSION_ID,
          LOGGED_IN: d.LOGGED_IN,
        };
      }
    } catch {
      cfg = null;
    }
    if (!cfg || !cfg.INNERTUBE_API_KEY) {
      try {
        const html = document.documentElement ? document.documentElement.innerHTML : '';
        const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]{10,})"/);
        if (keyMatch) {
          cfg = cfg || {};
          cfg.INNERTUBE_API_KEY = keyMatch[1];
          const cvMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]{10,})"/);
          if (cvMatch) cfg.INNERTUBE_CLIENT_VERSION = cvMatch[1];
        }
      } catch {
        /* ignore */
      }
    }
    return cfg;
  }

  /**
   * Post current `ytcfg` and `ytInitialData` to the isolated content script.
   */
  function lift() {
    const payload = { ytcfg: readYtcfg(), ytInitialData: null };
    try {
      payload.ytInitialData = win.ytInitialData || null;
    } catch {
      /* ignore */
    }
    window.postMessage({ source: PAGE_MSG.EXTRACT, payload }, '*');
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    if (ev.data && ev.data.source === PAGE_MSG.REQUEST) lift();
  });

  lift();
  window.addEventListener('load', lift);
  document.addEventListener('DOMContentLoaded', lift);
  window.addEventListener('yt-navigate-finish', () => setTimeout(lift, 300));

  // Poll periodically because YouTube initializes ytcfg / ytInitialData asynchronously
  // (lifting before initialization misses the API key and falls back to the default key)
  let pollCount = 0;
  const pollTimer = setInterval(() => {
    pollCount += 1;
    lift();
    if (pollCount >= 20) clearInterval(pollTimer);
  }, 500);
})();
