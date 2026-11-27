(() => {
  'use strict';

  function readYtcfg() {
    let cfg = null;
    try {
      if (window.ytcfg && typeof window.ytcfg.get === 'function') {
        cfg = {
          INNERTUBE_API_KEY: window.ytcfg.get('INNERTUBE_API_KEY'),
          INNERTUBE_CLIENT_VERSION: window.ytcfg.get('INNERTUBE_CLIENT_VERSION'),
          HL: window.ytcfg.get('HL'),
          GL: window.ytcfg.get('GL'),
          VISITOR_DATA: window.ytcfg.get('VISITOR_DATA'),
          SESSION_INDEX: window.ytcfg.get('SESSION_INDEX'),
          DELEGATED_SESSION_ID: window.ytcfg.get('DELEGATED_SESSION_ID'),
        };
      } else if (window.ytcfg && window.ytcfg.data_ && typeof window.ytcfg.data_ === 'object') {
        const d = window.ytcfg.data_;
        cfg = {
          INNERTUBE_API_KEY: d.INNERTUBE_API_KEY,
          INNERTUBE_CLIENT_VERSION: d.INNERTUBE_CLIENT_VERSION,
          HL: d.HL,
          GL: d.GL,
          VISITOR_DATA: d.VISITOR_DATA,
          SESSION_INDEX: d.SESSION_INDEX,
          DELEGATED_SESSION_ID: d.DELEGATED_SESSION_ID,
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

  function lift() {
    const payload = { ytcfg: readYtcfg(), ytInitialData: null };
    try {
      payload.ytInitialData = window.ytInitialData || null;
    } catch {
      /* ignore */
    }
    window.postMessage({ source: 'wlm-extract', payload }, '*');
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    if (ev.data && ev.data.source === 'wlm-request') lift();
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
