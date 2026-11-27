(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  const ENGINE_FILES = ['i18n.js', 'engine-parser.js', 'engine-innertube.js', 'engine-delete.js', 'engine-controls.js', 'engine.js'];

  function log(msg) {
    const el = P.$('wlm-log');
    if (el) {
      el.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
      el.scrollTop = el.scrollHeight;
    }
    console.log('[WLM]', msg);
  }

  function setStatus(text, kind) {
    const el = P.$('wlm-status-text');
    if (!el) return;
    el.textContent = text;
    const box = P.$('wlm-status');
    if (box) box.className = kind || '';
  }

  function setBusy(busy) {
    P.state.busy = busy;
    for (const el of document.querySelectorAll('#wlm-tools .wlm-btn, #wlm-refresh')) el.disabled = busy;
  }

  async function findYoutubeTab() {
    const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (cur && cur.url && cur.url.startsWith('https://www.youtube.com')) return cur;
    const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    return (tabs && tabs[0]) || null;
  }

  async function injectEngine(tabId) {
    if (!chrome.scripting) return false;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ENGINE_FILES });
      await chrome.scripting.executeScript({ target: { tabId }, files: ['extract.js'], world: 'MAIN' });
      return true;
    } catch {
      return false;
    }
  }

  async function sendWithReinject(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      await injectEngine(tabId);
      return await chrome.tabs.sendMessage(tabId, message);
    }
  }

  async function send(req) {
    const tab = await findYoutubeTab();
    if (!tab) throw new Error(WLM.t('errNoYoutubeTabOpen'));
    // Resolve target playlist (read from tab only for listAll / ping)
    if (req.type === 'wlm-listAll' || req.type === 'wlm-ping') {
      if (P.settings.otherPlaylists) {
        try {
          const list = new URL(tab.url).searchParams.get('list');
          if (list) P.state.playlistId = list;
        } catch {
          /* ignore */
        }
      } else {
        P.state.playlistId = 'WL';
      }
    }
    const payload = { source: 'wlm', playlistId: P.state.playlistId, ...req };
    let res;
    try {
      res = await chrome.tabs.sendMessage(tab.id, payload);
    } catch {
      if (!(await injectEngine(tab.id))) {
        throw new Error(WLM.t('errEngineNoResponse'));
      }
      try {
        res = await chrome.tabs.sendMessage(tab.id, payload);
      } catch {
        // Right after extension reload, wait ~2s for the old engine to detect invalidated chrome APIs and self-destruct
        await WLM.sleep(2500);
        await injectEngine(tab.id);
        res = await chrome.tabs.sendMessage(tab.id, payload);
      }
    }
    if (!res || res.ok === false) throw new Error((res && res.error) || WLM.t('errEngineGeneric'));
    return res;
  }

  async function ping() {
    try {
      const res = await send({ type: 'wlm-ping' });
      if (res.keySource === 'fallback') log(WLM.t('logFallbackApiKey'));
      const pid = res.playlistId || P.state.playlistId || 'WL';
      if (res.isTarget) {
        setStatus(WLM.t('statusConnectedTarget', { name: pid === 'WL' ? WLM.t('playlistWatchLater') : pid }), 'ok');
      } else {
        setStatus(WLM.t('statusConnectedOther', { pid }), 'ok');
      }
      return true;
    } catch (err) {
      setStatus(err.message, 'err');
      return false;
    }
  }

  async function pingWithRetry(attempts = 3) {
    for (let i = 0; i < attempts; i += 1) {
      const ok = await ping();
      if (ok) return true;
      await WLM.sleep(600);
    }
    return false;
  }

  async function refresh(force) {
    if (P.state.busy) return;
    setBusy(true);
    log(WLM.t(force ? 'logScanStart' : 'logCacheRefreshing'));
    try {
      const res = await send({ type: 'wlm-listAll', throttleMs: P.settings.scanThrottleMs, quiet: !force });
      P.state.entries = res.result.entries;
      P.state.meta = res.result.metadata;
      P.state.sortState = res.result.sortState;
      P.state.scan = res.result.scan;
      P.saveCache();
      P.renderStats();
      P.renderChannelFilter();
      P.renderList();
      log(WLM.t('logRefreshDone', { count: res.result.entries.length, pages: res.result.scan.pagesFetched }));
      setStatus(WLM.t('statusConnected'), 'ok');
    } catch (err) {
      setStatus(err.message, 'err');
      log(WLM.t('logScanFailed', { message: err.message }));
    } finally {
      setBusy(false);
    }
  }

  // ---- Auto-refresh list when navigating to the target playlist page --------
  function isTargetPlaylistUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url);
      if (u.hostname !== 'www.youtube.com') return false;
      const list = u.searchParams.get('list');
      if (!list) return false;
      if (!P.settings.otherPlaylists) return list === 'WL';
      return true;
    } catch {
      return false;
    }
  }

  let navRefreshTimer = null;
  function scheduleNavRefresh() {
    if (P.state.busy) return;
    clearTimeout(navRefreshTimer);
    navRefreshTimer = setTimeout(() => refresh(true), 800);
  }

  Object.assign(P, {
    log,
    setStatus,
    setBusy,
    findYoutubeTab,
    injectEngine,
    sendWithReinject,
    send,
    ping,
    pingWithRetry,
    refresh,
    isTargetPlaylistUrl,
    scheduleNavRefresh,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = P;
  }
})();
