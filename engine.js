(() => {
  'use strict';

  if (typeof require === 'function' && typeof module !== 'undefined') {
    require('./i18n.js');
    require('./engine-parser.js');
  }

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  // ---- InnerTube client ----------------------------------------------------
  let lifted = null;
  let htmlProvided = false;

  // ytcfg is stored nested inside payload ({ ytcfg: {...} })
  function pickYtcfgValue(source, key) {
    const cfg = source && typeof source === 'object' ? source.ytcfg : null;
    return cfg && typeof cfg === 'object' ? cfg[key] : undefined;
  }

  const getYtcfgValue = (key) => pickYtcfgValue(lifted, key);

  // Multi-account support: omit X-Goog-AuthUser when SESSION_INDEX is unavailable
  function getSessionIndex() {
    const value = getYtcfgValue('SESSION_INDEX');
    return value === undefined || value === null || value === '' ? undefined : String(value);
  }

  function getPlaylistBrowseParamsFromInitialData(playlistId = 'WL') {
    const root = (lifted && lifted.ytInitialData) || (typeof WLM.readInitialDataFromDom === 'function' ? WLM.readInitialDataFromDom() : null);
    if (!root || typeof root !== 'object') return null;
    const targetBrowseId = `VL${playlistId}`;
    let found = null;
    const seen = new Set();
    (function visit(node) {
      if (found || !node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      const ep = node.browseEndpoint;
      if (ep?.browseId === targetBrowseId && typeof ep.params === 'string' && ep.params) {
        found = ep.params;
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
      } else {
        for (const key of Object.keys(node)) visit(node[key]);
      }
    })(root);
    return found;
  }

  async function fetchPageConfig() {
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      if (!res.ok) return null;
      const html = await res.text();
      const cfg = {};
      for (const k of ['INNERTUBE_API_KEY', 'INNERTUBE_CLIENT_VERSION', 'VISITOR_DATA']) {
        const m = html.match(new RegExp(`"${k}":"([^"]{10,})"`));
        if (m) cfg[k] = m[1];
      }
      return Object.keys(cfg).length > 0 ? cfg : null;
    } catch {
      return null;
    }
  }

  async function ensureLifted(timeoutMs = 2500) {
    if (lifted && (lifted.ytcfg || lifted.ytInitialData)) return;
    if (typeof window !== 'undefined') window.postMessage({ source: 'wlm-request' }, '*');
    const htmlPromise = typeof window !== 'undefined' ? fetchPageConfig() : Promise.resolve(null);
    const start = Date.now();
    await new Promise((resolve) => {
      const poll = () => {
        if ((lifted && (lifted.ytcfg || lifted.ytInitialData)) || Date.now() - start > timeoutMs) resolve();
        else setTimeout(poll, 100);
      };
      poll();
    });
    const cfg = await htmlPromise;
    if (cfg && !(lifted && lifted.ytcfg)) {
      lifted = lifted || {};
      lifted.ytcfg = { ...(lifted.ytcfg || {}), ...cfg };
      htmlProvided = true;
    }
  }

  function getClientContext() {
    const cv = getYtcfgValue('INNERTUBE_CLIENT_VERSION');
    const vd = getYtcfgValue('VISITOR_DATA');
    const client = {
      clientName: 'WEB',
      clientVersion: typeof cv === 'string' ? cv : '2.20260101.00.00',
      hl: getYtcfgValue('HL') || 'ja',
      gl: getYtcfgValue('GL') || 'JP',
    };
    if (typeof vd === 'string') client.visitorData = vd;
    return { client };
  }

  function getCookie(name) {
    const key = `${name}=`;
    for (const part of document.cookie.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(key)) return decodeURIComponent(trimmed.slice(key.length));
    }
    return '';
  }

  async function sha1Hex(input) {
    const buffer = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Use SAPISIDHASH only when SAPISID exists; otherwise use 1P/3P cookies
  function selectAuthSecrets(getCookieFn) {
    const sapisid = getCookieFn('SAPISID');
    if (sapisid) return [{ label: 'SAPISIDHASH', secret: sapisid }];
    const selections = [];
    for (const [cookie, label] of [['__Secure-1PAPISID', 'SAPISID1PHASH'], ['__Secure-3PAPISID', 'SAPISID3PHASH']]) {
      const secret = getCookieFn(cookie);
      if (secret) selections.push({ label, secret });
    }
    return selections;
  }

  async function buildAuthHeader(origin) {
    const selections = selectAuthSecrets(getCookie);
    if (selections.length === 0) throw new Error(WLM.t('errNoSapisid'));
    const now = Math.floor(Date.now() / 1000);
    const tokens = [];
    for (const sel of selections) {
      tokens.push(`${sel.label} ${now}_${await sha1Hex(`${now} ${sel.secret} ${origin}`)}`);
    }
    return tokens.join(' ');
  }

  function buildRequestHeaders({ origin, clientVersion, auth, authUser }) {
    const headers = {
      'content-type': 'application/json',
      'x-youtube-client-name': '1',
      'x-youtube-client-version': clientVersion,
      'x-origin': origin,
      authorization: auth,
    };
    if (authUser !== undefined && authUser !== null && authUser !== '') {
      headers['x-goog-authuser'] = String(authUser);
    }
    return headers;
  }

  async function youtubeiRequest(path, body, maxAttempts = 2) {
    const origin = location.origin;
    const rawKey = getYtcfgValue('INNERTUBE_API_KEY');
    const apiKey = typeof rawKey === 'string' ? rawKey : '';
    const auth = await buildAuthHeader(origin);
    const clientVersion = getYtcfgValue('INNERTUBE_CLIENT_VERSION') || '2.20260101.00.00';
    const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const res = await fetch(`${origin}/youtubei/v1/${path}?prettyPrint=false${keyParam}`, {
          method: 'POST',
          credentials: 'include',
          headers: buildRequestHeaders({ origin, clientVersion, auth, authUser: getSessionIndex() }),
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const txt = await res.text();
          const err = new Error(WLM.t('errYoutubeiFailed', { path, status: res.status, text: txt.slice(0, 300) }));
          err.status = res.status;
          err.responseText = txt;
          throw err;
        }
        return res.json();
      } catch (err) {
        lastErr = err;
        if (attempt + 1 < maxAttempts) await WLM.sleep(500);
      }
    }
    throw lastErr;
  }

  function buildPlaylistBrowseBody(context, playlistId = 'WL') {
    const body = { context, browseId: `VL${playlistId}` };
    const params = getPlaylistBrowseParamsFromInitialData(playlistId);
    if (params) body.params = params;
    return body;
  }

  async function fetchAllWatchLaterEntries(opts = {}) {
    const quiet = !!opts.quiet;
    const playlistId = opts.playlistId || 'WL';
    const throttleMs = WLM.clampInt(opts.throttleMs, 50, 0, 10000);
    const logMsg = opts.log || (() => {});
    const context = getClientContext();
    const entries = [];
    const seenKeys = new Set();
    const seenTokens = new Set();
    const pushUnique = (list) => {
      let added = 0;
      for (const e of list) {
        const key = e.setVideoId || e.videoId;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          entries.push(e);
          added += 1;
        }
      }
      return added;
    };

    const first = await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId));
    const p1 = WLM.extractEntriesAndContinuation(first);
    pushUnique(p1.entries);
    const tokenQueue = [...p1.tokens];
    let page = 1;
    if (!quiet) logMsg(WLM.t('logPage1', { count: p1.entries.length, tokens: tokenQueue.length }));

    while (tokenQueue.length > 0) {
      const token = tokenQueue.shift();
      if (seenTokens.has(token)) continue;
      seenTokens.add(token);
      const p = WLM.extractEntriesAndContinuation(await youtubeiRequest('browse', { context, continuation: token }));
      const added = pushUnique(p.entries);
      for (const t of p.tokens) {
        if (!seenTokens.has(t)) tokenQueue.push(t);
      }
      page += 1;
      if (!quiet) logMsg(WLM.t('logPageN', { page, count: p.entries.length, added }));
      if (throttleMs > 0 && tokenQueue.length > 0) await WLM.sleep(throttleMs);
    }

    return {
      entries,
      metadata: WLM.extractPlaylistMetadata(first),
      sortState: WLM.extractSortState(first),
      scan: { pagesFetched: page, startedAt: WLM.nowIso(), finishedAt: WLM.nowIso(), unique: entries.length },
    };
  }

  async function editPlaylist(actions, context, playlistId, errorKey, maxAttempts = 2) {
    const json = await youtubeiRequest('browse/edit_playlist', {
      context,
      playlistId,
      actions,
      ...(playlistId === 'WL' ? { params: WLM.CONFIG.WL_PARAMS } : {}),
    }, maxAttempts);
    const status = WLM.safeText(json?.status);
    if (status && status !== 'STATUS_SUCCEEDED') throw new Error(WLM.t(errorKey, { status }));
    return json;
  }

  async function ensurePlaylistOrder(order, logMsg, playlistId = 'WL') {
    const maxAttempts = 6;
    const context = getClientContext();
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const editJson = await editPlaylist([{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: order }], context, playlistId, 'errSortApiFailed');
      let st = WLM.extractSortState(editJson);
      if (st?.selectedOrder === order) return st;
      st = WLM.extractSortState(await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId)));
      if (st?.selectedOrder === order) return st;
      if (attempt < maxAttempts) {
        logMsg(`Checking sort order ${attempt}/${maxAttempts}...`);
        await WLM.sleep(350);
      }
    }
    throw new Error(WLM.t('errSortConfirmFailed', { order }));
  }

  // ---- Delete engine -------------------------------------------------------
  async function deleteEntries(entries, opts = {}) {
    const batchSize = Math.max(1, WLM.clampInt(opts.batchSize, 10, 1, 50));
    const throttleMs = WLM.clampInt(opts.throttleMs, 300, 0, 60000);
    const retryDelayMs = WLM.clampInt(opts.retryDelayMs, 800, 0, 30000);
    const maxRetries = WLM.clampInt(opts.maxRetries, 3, 1, 10);
    const allowRescan = opts.allowRescan !== false;
    const context = opts.context || getClientContext();
    const playlistId = opts.playlistId || 'WL';
    const logMsg = opts.log || (() => {});
    const unique = [...new Map(entries.filter((e) => e.setVideoId || e.videoId).map((e) => [e.setVideoId || e.videoId, e])).values()];
    const deleted = [];
    const failed = [];
    const errors = [];
    let pool = unique.map((entry) => ({ entry, attempts: 0 }));
    let rescanned = false;

    while (pool.length > 0) {
      const batch = pool.slice(0, batchSize);
      try {
        await editPlaylist(batch.map((b) => WLM.buildRemovalAction(b.entry)), context, playlistId, 'errRemoveApiFailed', 1);
        deleted.push(...batch.map((b) => b.entry));
        pool.splice(0, batch.length);
        logMsg(WLM.t('logDeleteProgress', { done: deleted.length, total: unique.length, title: deleted[deleted.length - 1].title }));
      } catch (err) {
        for (const b of batch) b.attempts += 1;
        errors.push({ message: String(err.message || err).slice(0, 300), status: err.status || null });
        if (WLM.shouldRescan(err) && allowRescan && !rescanned) {
          rescanned = true;
          logMsg(WLM.t('logRescanning'));
          try {
            const fresh = await fetchAllWatchLaterEntries({ quiet: true, playlistId });
            const byVideo = new Map(fresh.entries.map((e) => [e.videoId, e]));
            pool = pool.filter((b) => {
              const updated = byVideo.get(b.entry.videoId);
              if (!updated) { failed.push(b.entry); return false; }
              b.entry = updated;
              return true;
            });
          } catch (e2) {
            logMsg(WLM.t('logRescanFailed', { message: e2.message }));
          }
        } else if (batch.every((b) => b.attempts >= maxRetries)) {
          failed.push(...batch.map((b) => b.entry));
          pool.splice(0, batch.length);
          logMsg(WLM.t('logDeleteBatchFailed', { count: failed.length, message: String(err.message || err).slice(0, 120) }));
        }
      }
      if (pool.length > 0) await WLM.sleep(Math.max(throttleMs, batch.some((b) => b.attempts > 0) ? retryDelayMs : 0));
    }
    return { deleted, failed, errors };
  }

  async function deleteOldestN(n, opts = {}) {
    const scanThrottle = WLM.clampInt(opts.scanThrottleMs, 50, 0, 10000);
    const logMsg = opts.log || (() => {});
    logMsg(WLM.t('logDeleteOldestStart', { n }));
    const first = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
    const originalOrder = first.sortState?.selectedOrder ?? null;
    await ensurePlaylistOrder(WLM.CONFIG.ORDER_OLDEST, logMsg);
    const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
    const r = await deleteEntries(res.entries.slice(0, n).filter((e) => e.setVideoId), {
      batchSize: WLM.clampInt(opts.batchSize, 10, 1, 50),
      throttleMs: WLM.clampInt(opts.throttleMs, 300, 0, 60000),
      retryDelayMs: 800,
      maxRetries: 3,
      allowRescan: true,
      log: logMsg,
    });
    if (originalOrder !== null && originalOrder !== WLM.CONFIG.ORDER_OLDEST) {
      try {
        await editPlaylist([{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: originalOrder }], getClientContext(), 'WL', 'errSortApiFailed');
        logMsg(WLM.t('logOrderRestored'));
      } catch (err) {
        logMsg(WLM.t('logOrderRestoreFailed', { message: err.message }));
      }
    }
    return r;
  }

  // ---- Persistent on-page controls (Trusted Types safe) -------------------
  let controlsBar = null;
  let controlsRequested = false;
  let controlsWatchdog = null;
  let controlsObserver = null;
  let controlsObserverPending = false;
  let themeObserver = null;
  let controlsEnabled = false;

  const THEMES = {
    dark: {
      barBg: '#0f0f0f', barBorder: 'rgba(255,255,255,0.18)', barShadow: '0 2px 12px rgba(0,0,0,0.55)',
      next: ['#3ea6ff', '#0f0f0f'], random: ['rgba(62,166,255,0.22)', '#7cc1ff'], skip: ['rgba(255,255,255,0.1)', '#f1f1f1'],
    },
    light: {
      barBg: '#ffffff', barBorder: 'rgba(0,0,0,0.14)', barShadow: '0 2px 12px rgba(0,0,0,0.14)',
      next: ['#065fd4', '#ffffff'], random: ['rgba(6,95,212,0.12)', '#065fd4'], skip: ['rgba(0,0,0,0.06)', '#0f0f0f'],
    },
  };

  const BTN_SPECS = [
    ['next', 'ctrlNextLabel', 'ctrlNextTitle'],
    ['random', 'ctrlRandomLabel', 'ctrlRandomTitle'],
    ['skip', 'ctrlSkipLabel', 'ctrlSkipTitle'],
  ];

  function chromeContextAlive() {
    try {
      return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
    } catch {
      return false;
    }
  }

  function engineSelfDestruct() {
    try {
      if (controlsWatchdog) { clearInterval(controlsWatchdog); controlsWatchdog = null; }
      if (controlsObserver) { controlsObserver.disconnect(); controlsObserver = null; }
      if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
      if (controlsBar) { controlsBar.remove(); controlsBar = null; }
      controlsRequested = false;
      if (typeof window !== 'undefined') window.__wlmEngineLoaded = false;
    } catch { /* ignore */ }
  }

  function setControlsRequested(v) {
    controlsRequested = !!v;
    if (controlsRequested && !controlsWatchdog) {
      controlsWatchdog = setInterval(() => {
        if (!chromeContextAlive()) { engineSelfDestruct(); return; }
        if (controlsRequested) renderControlsBar();
      }, 2000);
    } else if (!controlsRequested && controlsWatchdog) {
      clearInterval(controlsWatchdog);
      controlsWatchdog = null;
    }
  }

  function getControlsTheme() {
    return THEMES[typeof document !== 'undefined' && document.documentElement?.hasAttribute('dark') ? 'dark' : 'light'];
  }

  function applyControlsTheme() {
    if (!controlsBar) return;
    const p = getControlsTheme();
    controlsBar.style.background = p.barBg;
    controlsBar.style.border = `1px solid ${p.barBorder}`;
    controlsBar.style.boxShadow = p.barShadow;
    for (const btn of controlsBar.querySelectorAll('button')) {
      const pair = p[btn.dataset.wlmAction];
      if (pair) { btn.style.background = pair[0]; btn.style.color = pair[1]; }
    }
  }

  function applyControlsEnabledState() {
    if (!controlsBar) return;
    for (const btn of controlsBar.querySelectorAll('button')) {
      btn.disabled = !controlsEnabled;
      btn.style.opacity = controlsEnabled ? '1' : '0.5';
      btn.style.cursor = controlsEnabled ? 'pointer' : 'default';
    }
    controlsBar.style.opacity = controlsEnabled ? '1' : '0.5';
  }

  function showToast(id, bg, message, autoHideMs = 0) {
    if (!message) {
      document.getElementById(id)?.remove();
      return;
    }
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.style.cssText = `position:fixed;top:50px;left:200px;z-index:2147483647;background:${bg};color:#fff;padding:8px 12px;border-radius:8px;font:13px sans-serif;`;
      document.body.appendChild(el);
    }
    el.textContent = message;
    if (autoHideMs > 0) {
      clearTimeout(el._hideTimer);
      el._hideTimer = setTimeout(() => el.remove(), autoHideMs);
    }
  }

  const showControlsStatus = (msg) => showToast('wlm-controls-status', '#1c2b3a', msg);

  function controlsButton(action, labelKey, titleKey, pair) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.wlmLabelKey = labelKey;
    btn.dataset.wlmTitleKey = titleKey;
    btn.dataset.wlmAction = action;
    btn.textContent = WLM.t(labelKey);
    btn.title = WLM.t(titleKey);
    btn.style.cssText = `background:${pair[0]};color:${pair[1]};border:none;border-radius:16px;padding:5px 12px;font:500 12px Roboto,Arial,sans-serif;cursor:pointer;white-space:nowrap;transition:transform .08s,opacity .12s;`;
    btn.addEventListener('pointerdown', () => { btn.style.transform = 'scale(0.96)'; });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      btn.addEventListener(ev, () => { btn.style.transform = ''; });
    }
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      for (const b of btn.parentElement.querySelectorAll('button')) {
        b.disabled = true;
        b.style.opacity = '0.55';
        b.style.cursor = 'progress';
      }
      showControlsStatus(WLM.t('ctrlProcessing'));
      try {
        const res = await chrome.runtime.sendMessage({ source: 'wlm-ui', action });
        if (!res?.ok) throw new Error(res?.error || WLM.t('ctrlActionFailed'));
        showControlsStatus(null);
        btn.title = WLM.t(titleKey);
      } catch (err) {
        showControlsStatus(null);
        btn.title = err.message;
        showToast('wlm-controls-error', '#301818', err.message, 6000);
      } finally { applyControlsEnabledState(); }
    });
    return btn;
  }

  function placeControlsBar() {
    if (!controlsBar) return;
    const search = document.querySelector('ytd-searchbox') || document.querySelector('#search') || document.querySelector('#masthead-container #center');
    const logo = document.querySelector('#logo') || document.querySelector('ytd-masthead #logo');
    const masthead = document.querySelector('#masthead-container') || document.querySelector('ytd-masthead');
    const barW = controlsBar.offsetWidth || 320;
    const barH = controlsBar.offsetHeight || 32;
    let left = 8;
    let top = 8;
    if (masthead) {
      const mr = masthead.getBoundingClientRect();
      top = mr.top + (mr.height - barH) / 2;
    }
    if (search && search.getBoundingClientRect().width > 0) {
      left = search.getBoundingClientRect().left - barW - 10;
    }
    if (logo) {
      left = Math.max(left, logo.getBoundingClientRect().right + 12);
    }
    controlsBar.style.left = `${Math.max(8, left)}px`;
    controlsBar.style.top = `${top}px`;
    controlsBar.style.right = 'auto';
    controlsBar.style.bottom = 'auto';
  }

  function renderControlsBar() {
    if (!controlsRequested) return;
    if (controlsBar && !controlsBar.isConnected) controlsBar = null;
    for (const el of document.querySelectorAll('#wlm-player-controls')) {
      if (el !== controlsBar) el.remove();
    }
    if (!controlsBar) {
      const bar = document.createElement('div');
      const p = getControlsTheme();
      for (const [act, lbl, ttl] of BTN_SPECS) bar.appendChild(controlsButton(act, lbl, ttl, p[act]));
      bar.id = 'wlm-player-controls';
      bar.style.cssText = 'position:fixed;display:flex;align-items:center;gap:8px;border-radius:999px;padding:4px 6px;z-index:2147483000;';
      document.body.appendChild(bar);
      controlsBar = bar;
    }
    applyControlsTheme();
    applyControlsEnabledState();
    placeControlsBar();
  }

  async function restorePlaybackControls() {
    try {
      const res = await chrome.runtime.sendMessage({ source: 'wlm-playback-request', command: 'get' });
      controlsEnabled = res?.ok === true;
      setControlsRequested(true);
      renderControlsBar();
    } catch { /* Context invalidated; reinjection will re-init. */ }
  }

  function initControls() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && controlsRequested) renderControlsBar();
      });
    }
    globalThis.__wlmI18n?.onLangChange?.(() => {
      if (!controlsBar) return;
      for (const btn of controlsBar.querySelectorAll('button')) {
        if (btn.dataset.wlmLabelKey) btn.textContent = WLM.t(btn.dataset.wlmLabelKey);
        if (btn.dataset.wlmTitleKey) btn.title = WLM.t(btn.dataset.wlmTitleKey);
      }
      placeControlsBar();
    });
    if (typeof MutationObserver !== 'undefined') {
      const root = document.body || document.documentElement;
      if (root) {
        controlsObserver = new MutationObserver(() => {
          if (!chromeContextAlive()) { engineSelfDestruct(); return; }
          if (!controlsRequested || (controlsBar && controlsBar.isConnected) || controlsObserverPending) return;
          controlsObserverPending = true;
          setTimeout(() => { controlsObserverPending = false; if (controlsRequested) renderControlsBar(); }, 100);
        });
        controlsObserver.observe(root, { childList: true, subtree: true });
      }
      if (document.documentElement) {
        themeObserver = new MutationObserver(() => {
          if (!chromeContextAlive()) { engineSelfDestruct(); return; }
          applyControlsTheme();
        });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });
      }
    }
  }

  // ---- Message handling & initialization -----------------------------------
  function progLog(msg) {
    try {
      chrome.runtime.sendMessage({ source: 'wlm-progress', text: msg });
    } catch { /* ignore */ }
  }

  function init() {
    if (typeof window !== 'undefined') {
      if (window.__wlmEngineLoaded) return;
      window.__wlmEngineLoaded = true;
    }
    if (typeof chrome !== 'undefined' && chromeContextAlive() && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
        if (!req || req.source !== 'wlm') return;
        (async () => {
          if (req.type === 'wlm-showControls') {
            setControlsRequested(true);
            renderControlsBar();
            return { ok: true };
          }
          if (req.type === 'wlm-hideControls') {
            setControlsRequested(false);
            if (controlsBar) { controlsBar.remove(); controlsBar = null; }
            return { ok: true };
          }
          if (req.type === 'wlm-setControlsEnabled') {
            controlsEnabled = !!req.enabled;
            applyControlsEnabledState();
            return { ok: true };
          }
          if (req.type === 'wlm-navigationStarted') {
            showControlsStatus(WLM.t('navLoadingNext'));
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
            } catch { /* ignore */ }
            return { ok: true, result, controlsVisible: !!(controlsBar && controlsBar.isConnected) };
          }
          await ensureLifted();
          const keySource = getYtcfgValue('INNERTUBE_API_KEY') ? (htmlProvided ? 'html' : 'page') : 'fallback';
          if (keySource !== 'page') {
            progLog(WLM.t(keySource === 'html' ? 'apiKeySourceHtml' : 'apiKeySourceFallback'));
          }
          const playlistId = req.playlistId || 'WL';
          switch (req.type) {
            case 'wlm-ping':
              return {
                ok: true,
                isTarget: WLM.isPlaylistTargetPage(playlistId),
                playlistId,
                ready: !!getYtcfgValue('INNERTUBE_API_KEY'),
                keySource,
                liftedYtcfg: !!(lifted && lifted.ytcfg),
                liftedInitialData: !!(lifted && lifted.ytInitialData),
                sessionIndex: getSessionIndex() ?? null,
              };
            case 'wlm-listAll': {
              const result = await fetchAllWatchLaterEntries({ throttleMs: req.throttleMs, quiet: !!req.quiet, playlistId, log: progLog });
              return { ok: true, result: { ...result, sessionIndex: getSessionIndex() ?? null } };
            }
            case 'wlm-delete': {
              const result = await deleteEntries(req.entries || [], { ...(req.opts || {}), playlistId, log: progLog });
              return { ok: true, result };
            }
            case 'wlm-add':
              await editPlaylist([{ action: 'ACTION_ADD_VIDEO', addedVideoId: req.videoId }], getClientContext(), playlistId, 'errAddApiFailed');
              return { ok: true, result: { videoId: req.videoId } };
            case 'wlm-deleteOldestN': {
              const result = await deleteOldestN(req.n || 0, { ...(req.opts || {}), log: progLog });
              return { ok: true, result };
            }
            case 'wlm-setSort': {
              const order = Number(req.order);
              if (!Number.isFinite(order)) return { ok: false, error: WLM.t('errInvalidSortOrder') };
              return { ok: true, result: { sortState: await ensurePlaylistOrder(order, progLog, playlistId) } };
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
    if (typeof chrome !== 'undefined' && chromeContextAlive()) restorePlaybackControls();
    if (typeof window !== 'undefined') {
      initControls();
      window.addEventListener('message', (ev) => {
        if (ev.source === window && ev.data?.source === 'wlm-extract' && ev.data.payload && typeof ev.data.payload === 'object') {
          lifted = ev.data.payload;
        }
      });
      window.addEventListener('load', () => window.postMessage({ source: 'wlm-request' }, '*'));
      window.addEventListener('yt-navigate-finish', () => {
        setTimeout(() => {
          window.postMessage({ source: 'wlm-request' }, '*');
          restorePlaybackControls();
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
    selectAuthSecrets,
    buildRequestHeaders,
    buildPlaylistBrowseBody,
    getSessionIndex,
    pickYtcfgValue,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Pure;
  } else {
    init();
  }
})();
