(() => {
  'use strict';

  if (typeof require === 'function' && typeof module !== 'undefined') {
    require('./i18n.js');
    require('./engine-parser.js');
    require('./panel-csv.js');
  }

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  const CONFIG = {
    CACHE_KEY: 'wlm_cache_v1',
    AUDIT_KEY: 'wlm_audit_v1',
    SETTINGS_KEY: 'wlm_settings_v2',
    AUDIT_CAP: 5000,
    VERSION: '1.0.0',
  };

  const DEFAULT_SETTINGS = {
    batchSize: 10,
    throttleMs: 300,
    scanThrottleMs: 50,
    retryDelayMs: 800,
    maxRetries: 3,
    filter: 'all',
    channel: '',
    query: '',
    autoDelPercent: 0,
    alwaysRandom: false,
    otherPlaylists: false,
  };

  const ENGINE_FILES = ['i18n.js', 'engine-parser.js', 'engine.js'];

  const state = { entries: [], meta: null, sortState: null, busy: false, playlistId: 'WL' };
  const settings = { ...DEFAULT_SETTINGS };
  const qw = { queue: [], index: -1, active: false, doing: false, timer: null, tabId: null, playlistId: 'WL' };

  let undoState = null;
  let undoTimer = null;
  let navRefreshTimer = null;

  const $ = (id) => document.getElementById(id);
  const nowStamp = () => WLM.nowIso().replace(/[:.]/g, '-');

  function mk(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'text') el.textContent = v;
        else if (k === 'class') el.className = v;
        else if (k === 'on') {
          for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
        } else el[k] = v;
      }
    }
    for (const c of children) if (c) el.appendChild(c);
    return el;
  }

  // ---- Storage & download --------------------------------------------------
  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch { /* ignore */ }
  }

  function loadSettings() {
    const raw = readJson(CONFIG.SETTINGS_KEY, null);
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
    const loaded = { ...DEFAULT_SETTINGS, ...raw };
    if (!['all', 'unwatched', 'watched'].includes(loaded.filter)) loaded.filter = 'all';
    if (typeof loaded.channel !== 'string') loaded.channel = '';
    return loaded;
  }

  const saveSettings = () => writeJson(CONFIG.SETTINGS_KEY, settings);

  function loadCache() {
    const data = readJson(CONFIG.CACHE_KEY, null);
    return data && Array.isArray(data.entries) ? data : null;
  }

  const saveCache = () => writeJson(CONFIG.CACHE_KEY, {
    entries: state.entries,
    metadata: state.meta,
    sortState: state.sortState,
    savedAt: WLM.nowIso(),
  });

  function loadAudit() {
    const arr = readJson(CONFIG.AUDIT_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }

  const saveAudit = (arr) => writeJson(CONFIG.AUDIT_KEY, arr.slice(-CONFIG.AUDIT_CAP));

  function pushAudit(entry, action) {
    const audit = loadAudit();
    audit.push({ at: WLM.nowIso(), action, videoId: entry.videoId, setVideoId: entry.setVideoId, title: WLM.safeText(entry.title) });
    saveAudit(audit);
  }

  function download(filename, content, mimeType) {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const a = mk('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---- Status, logging & tab messaging -------------------------------------
  function log(msg) {
    const el = $('wlm-log');
    if (el) {
      el.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
      el.scrollTop = el.scrollHeight;
    }
    console.log('[WLM]', msg);
  }

  function setStatus(text, kind) {
    const el = $('wlm-status-text');
    if (!el) return;
    el.textContent = text;
    const box = $('wlm-status');
    if (box) box.className = kind || '';
  }

  function setBusy(busy) {
    state.busy = busy;
    for (const el of document.querySelectorAll('#wlm-tools .wlm-btn, #wlm-refresh')) el.disabled = busy;
  }

  async function findYoutubeTab() {
    const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (cur?.url?.startsWith('https://www.youtube.com')) return cur;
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

  async function sendToTab(tabId, payload, retryReload = false) {
    try {
      return await chrome.tabs.sendMessage(tabId, payload);
    } catch {
      if (!(await injectEngine(tabId))) {
        if (retryReload) throw new Error(WLM.t('errEngineNoResponse'));
        return null;
      }
      try {
        return await chrome.tabs.sendMessage(tabId, payload);
      } catch (err) {
        if (!retryReload) throw err;
        // Wait for old engine to detect invalidated chrome APIs and self-destruct after extension reload
        await WLM.sleep(2500);
        await injectEngine(tabId);
        return await chrome.tabs.sendMessage(tabId, payload);
      }
    }
  }

  async function send(req) {
    const tab = await findYoutubeTab();
    if (!tab) throw new Error(WLM.t('errNoYoutubeTabOpen'));
    if (req.type === 'wlm-listAll' || req.type === 'wlm-ping') {
      if (settings.otherPlaylists) {
        try {
          const list = new URL(tab.url).searchParams.get('list');
          if (list) state.playlistId = list;
        } catch { /* ignore */ }
      } else {
        state.playlistId = 'WL';
      }
    }
    const res = await sendToTab(tab.id, { source: 'wlm', playlistId: state.playlistId, ...req }, true);
    if (!res || res.ok === false) throw new Error(res?.error || WLM.t('errEngineGeneric'));
    return res;
  }

  async function ping() {
    try {
      const res = await send({ type: 'wlm-ping' });
      if (res.keySource === 'fallback') log(WLM.t('logFallbackApiKey'));
      const pid = res.playlistId || state.playlistId || 'WL';
      const name = pid === 'WL' ? WLM.t('playlistWatchLater') : pid;
      setStatus(WLM.t(res.isTarget ? 'statusConnectedTarget' : 'statusConnectedOther', { name, pid }), 'ok');
      return true;
    } catch (err) {
      setStatus(err.message, 'err');
      return false;
    }
  }

  async function pingWithRetry(attempts = 3) {
    for (let i = 0; i < attempts; i += 1) {
      if (await ping()) return true;
      await WLM.sleep(600);
    }
    return false;
  }

  async function refresh(force) {
    if (state.busy) return;
    setBusy(true);
    log(WLM.t(force ? 'logScanStart' : 'logCacheRefreshing'));
    try {
      const res = await send({ type: 'wlm-listAll', throttleMs: settings.scanThrottleMs, quiet: !force });
      state.entries = res.result.entries;
      state.meta = res.result.metadata;
      state.sortState = res.result.sortState;
      saveCache();
      renderStats();
      renderChannelFilter();
      renderList();
      log(WLM.t('logRefreshDone', { count: res.result.entries.length, pages: res.result.scan.pagesFetched }));
      setStatus(WLM.t('statusConnected'), 'ok');
    } catch (err) {
      setStatus(err.message, 'err');
      log(WLM.t('logScanFailed', { message: err.message }));
    } finally {
      setBusy(false);
    }
  }

  function isTargetPlaylistUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url);
      if (u.hostname !== 'www.youtube.com') return false;
      const list = u.searchParams.get('list');
      return !!list && (settings.otherPlaylists || list === 'WL');
    } catch {
      return false;
    }
  }

  function scheduleNavRefresh() {
    if (state.busy) return;
    clearTimeout(navRefreshTimer);
    navRefreshTimer = setTimeout(() => refresh(true), 800);
  }

  // ---- List, stats & channel filter ----------------------------------------
  const filteredEntries = () => WLM.filterEntries(state.entries, settings);

  function updateCsvScopeLabels() {
    const sel = $('wlm-csv-scope');
    if (!sel) return;
    const allOpt = sel.querySelector('option[value="all"]');
    const filtOpt = sel.querySelector('option[value="filtered"]');
    if (allOpt) allOpt.textContent = WLM.t('csvScopeAll', { count: state.entries.length });
    if (filtOpt) filtOpt.textContent = WLM.t('csvScopeFiltered', { count: filteredEntries().length });
  }

  function renderStats() {
    const el = $('wlm-stats');
    if (!el) return;
    el.textContent = WLM.t('statsSummary', WLM.computeStats(state.entries, settings.autoDelPercent));
    updateCsvScopeLabels();
  }

  function renderChannelFilter() {
    const sel = $('wlm-channel');
    if (!sel) return;
    const channels = WLM.aggregateChannels ? WLM.aggregateChannels(state.entries) : [];
    const current = settings.channel || '';
    sel.textContent = '';
    sel.appendChild(mk('option', { value: '', text: WLM.t('channelFilterAll', { count: state.entries.length }) }));

    let hasCurrent = current === '';
    for (const ch of channels) {
      sel.appendChild(mk('option', { value: ch.name, text: WLM.t('channelFilterItem', { name: ch.name, count: ch.count }) }));
      if (ch.name === current) hasCurrent = true;
    }
    if (!hasCurrent && state.entries.length > 0) {
      settings.channel = '';
      saveSettings();
      sel.value = '';
    } else {
      sel.value = hasCurrent ? current : '';
    }
  }

  function badgeFor(e) {
    const p = e.percentWatched;
    const threshold = settings.autoDelPercent > 0 ? settings.autoDelPercent / 100 : 0.9;
    if (!(e.setVideoId || e.videoId)) return { cls: 'wlm-b-nodelete', text: WLM.t('badgeCannotDelete') };
    if (p !== null && p >= threshold * 100) return { cls: 'wlm-b-watched', text: WLM.t('badgeWatched') };
    if (p !== null && p > 0) return { cls: 'wlm-b-partial', text: `${Math.round(p)}%` };
    return { cls: 'wlm-b-unwatched', text: WLM.t('badgeUnwatched') };
  }

  function buildRow(e, index) {
    const row = mk('div', { class: 'wlm-item' });
    row.dataset.vid = e.videoId;
    if (qw.active && qw.queue[qw.index]?.videoId === e.videoId) row.classList.add('wlm-playing');

    const thumb = mk('img', { class: 'wlm-thumb', loading: 'lazy' });
    if (e.thumbnailUrl) thumb.src = e.thumbnailUrl.replace(/^\/\//, 'https://');

    const subText = [e.channelName, e.lengthText, e.publishedTimeText].filter(Boolean).join(' · ');
    const main = mk('div', { class: 'wlm-main' },
      mk('div', { class: 'wlm-title', text: e.title || WLM.t('noTitle'), title: e.title || '' }),
      mk('div', { class: 'wlm-sub', text: subText })
    );
    const badge = badgeFor(e);
    row.append(
      thumb,
      main,
      mk('span', { class: `wlm-badge ${badge.cls}`, text: badge.text }),
      mk('button', { type: 'button', class: 'wlm-btn wlm-btn-ghost', text: WLM.t('btnPlay'), on: { click: () => openQuickwatchAt(index) } }),
      mk('button', { type: 'button', class: 'wlm-btn wlm-btn-danger-ghost', text: WLM.t('btnDelete'), disabled: !(e.setVideoId || e.videoId), on: { click: () => deleteOne(e) } })
    );
    return row;
  }

  function renderList() {
    const listEl = $('wlm-list');
    if (!listEl) return;
    listEl.textContent = '';
    const items = filteredEntries();
    updateCsvScopeLabels();
    const frag = document.createDocumentFragment();
    let i = 0;
    const step = () => {
      const end = Math.min(i + 200, items.length);
      for (; i < end; i += 1) frag.appendChild(buildRow(items[i], i));
      listEl.appendChild(frag);
      if (i < items.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---- Delete & undo -------------------------------------------------------
  function hideUndoToast() {
    const toast = $('wlm-undo');
    if (toast) toast.hidden = true;
    undoState = null;
  }

  function showUndoToast(entry) {
    undoState = { ...entry };
    const toast = $('wlm-undo');
    if (!toast) return;
    toast.textContent = '';
    toast.append(
      mk('span', { text: WLM.t('undoDeleted', { title: WLM.safeText(entry.title) || entry.videoId }) }),
      mk('button', { type: 'button', class: 'wlm-btn wlm-btn-primary', text: WLM.t('undoBtn'), on: { click: undoDelete } })
    );
    toast.hidden = false;
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndoToast, 8000);
  }

  async function undoDelete() {
    if (!undoState) return;
    const e = undoState;
    hideUndoToast();
    try {
      await send({ type: 'wlm-add', videoId: e.videoId });
      state.entries = [e, ...state.entries.filter((x) => x.videoId !== e.videoId)];
      saveCache();
      renderStats();
      renderList();
      log(WLM.t('logUndoSuccess', { title: e.title }));
    } catch (err) {
      setStatus(err.message, 'err');
      log(WLM.t('logUndoFailed', { title: e.title, message: err.message }));
    }
  }

  function applyResults(res, label) {
    const removed = new Set(res.deleted.map((e) => e.videoId));
    if (res.deleted.length > 0) {
      state.entries = state.entries.filter((e) => !removed.has(e.videoId));
      for (const e of res.deleted) pushAudit(e, label);
      saveCache();
    }
    renderStats();
    renderList();
    const failSuffix = res.failed.length > 0 ? WLM.t('logApplyResultFailed', { failed: res.failed.length }) : '';
    log(`${WLM.t('logApplyResult', { label, deleted: res.deleted.length })}${failSuffix}`);
  }

  async function deleteOne(e) {
    if (state.busy || !(e.setVideoId || e.videoId)) return;
    setBusy(true);
    try {
      const res = await send({ type: 'wlm-delete', entries: [e], opts: { batchSize: 1, throttleMs: 0, allowRescan: false } });
      applyResults(res.result, WLM.t('labelDelete'));
      if (res.result.deleted.length > 0) {
        showUndoToast(res.result.deleted[0]);
        if (qw.active && qw.queue[qw.index]?.videoId === e.videoId) {
          qw.index += 1;
          await qwLoad();
        }
      }
    } catch (err) {
      setStatus(err.message, 'err');
      log(WLM.t('logDeleteFailed', { title: e.title, message: err.message }));
    } finally {
      setBusy(false);
    }
  }

  // ---- Quick Watch ---------------------------------------------------------
  function setQuickwatchVisible(on) {
    const wrap = $('wlm-qw');
    if (wrap) wrap.hidden = !on;
    for (const id of ['wlm-mini-next', 'wlm-mini-random', 'wlm-mini-skip']) {
      const el = $(id);
      if (el) el.disabled = !on;
    }
  }

  function setQwHeader(titleText) {
    const titleEl = $('wlm-qw-title');
    if (titleEl) titleEl.textContent = titleText;
    const counter = $('wlm-qw-counter');
    if (counter) counter.textContent = `${qw.index + 1} / ${qw.queue.length}`;
  }

  function qwBar(ratio) {
    const fill = $('wlm-qw-progress-fill');
    if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
  }

  const qwCurrent = () => (qw.active ? qw.queue[qw.index] || null : null);

  function qwHighlight(retriesLeft = 24) {
    const cur = qwCurrent();
    if (!cur) return;
    let found = false;
    for (const row of document.querySelectorAll('#wlm-list .wlm-item')) {
      const match = row.dataset.vid === cur.videoId;
      row.classList.toggle('wlm-playing', match);
      if (match) found = true;
    }
    if (found) {
      document.querySelector(`#wlm-list .wlm-item[data-vid="${CSS.escape(cur.videoId)}"]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (retriesLeft > 0) setTimeout(() => qwHighlight(retriesLeft - 1), 150);
  }

  async function playbackRequest(command, extra = {}) {
    if (!qw.tabId) throw new Error(WLM.t('errNoYoutubeTab'));
    const res = await chrome.runtime.sendMessage({ source: 'wlm-playback-request', command, tabId: qw.tabId, ...extra });
    if (!res?.ok) throw new Error(res?.error || WLM.t('ctrlActionFailed'));
    return res;
  }

  function syncPlayback(session, tabId) {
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
    setQwHeader(qwCurrent()?.title || WLM.t('qwQueueDone'));
    renderStats();
    renderList();
    qwHighlight();
    if (qw.active && !qw.timer) qw.timer = setInterval(qwPoll, 1000);
    if (!qw.active && qw.timer) { clearInterval(qw.timer); qw.timer = null; }
  }

  async function playbackAction(action) {
    if (!qw.active || qw.doing) return;
    qw.doing = true;
    try {
      const res = await playbackRequest('action', { action });
      syncPlayback(res.session, qw.tabId);
      log(qw.active ? WLM.t('logPlaying', { title: qwCurrent()?.title }) : WLM.t('qwQueueDone'));
    } catch (err) {
      setStatus(err.message, 'err');
      log(err.message);
    } finally {
      qw.doing = false;
    }
  }

  async function uiShowControls() {
    if (!qw.tabId) return;
    try {
      await sendToTab(qw.tabId, { source: 'wlm', type: 'wlm-showControls' });
      await chrome.tabs.sendMessage(qw.tabId, { source: 'wlm', type: 'wlm-setControlsEnabled', enabled: !!qw.active });
    } catch { /* ignore */ }
  }

  async function qwPoll() {
    if (!qw.active || !qw.tabId) return;
    let res;
    try {
      res = await sendToTab(qw.tabId, { source: 'wlm', type: 'wlm-getProgress' });
    } catch { return; }
    if (!qw.active || !res?.ok) return;
    const r = res.result;
    uiShowControls();
    if (!r?.duration || !Number.isFinite(r.duration)) return;
    const cur = qwCurrent();
    if (cur && r.videoId && r.videoId !== cur.videoId) return;
    const ratio = Math.max(0, Math.min(1, r.currentTime / r.duration));
    qwBar(ratio);
    if (qw.doing) return;
    const threshold = settings.autoDelPercent > 0 ? settings.autoDelPercent / 100 : 0;
    const finished = r.ended === true || r.currentTime >= r.duration - 1;
    if (threshold >= 1 ? finished : threshold > 0 && ratio >= threshold) playbackAction('next');
  }

  async function qwLoad() {
    const e = qw.queue[qw.index];
    if (!e) {
      log(WLM.t('logQueueAllDone'));
      await closeQuickwatch();
      return;
    }
    setQwHeader(e.title || WLM.t('noTitle'));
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
    log(WLM.t('logPlaying', { title: e.title }));
  }

  async function closeQuickwatch(returnToPlaylist = true) {
    qw.active = false;
    if (qw.timer) { clearInterval(qw.timer); qw.timer = null; }
    if (qw.tabId) await playbackRequest('stop');
    setQuickwatchVisible(false);
    renderStats();
    renderList();
    log(WLM.t('logQwEnded'));
    const tabId = qw.tabId;
    qw.tabId = null;
    if (tabId && returnToPlaylist) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab?.url?.startsWith('https://www.youtube.com/')) {
          await chrome.tabs.update(tabId, { url: `https://www.youtube.com/playlist?list=${qw.playlistId || 'WL'}` });
        }
      } catch { /* ignore */ }
    }
  }

  function ensureVisibleInList(videoId) {
    if (WLM.filterEntries(state.entries, settings).some((x) => x.videoId === videoId)) return;
    settings.filter = 'all';
    settings.query = '';
    saveSettings();
    const queryEl = $('wlm-query');
    if (queryEl) queryEl.value = '';
    for (const c of document.querySelectorAll('.wlm-chip')) c.classList.toggle('active', c.dataset.filter === 'all');
    renderList();
  }

  function openQuickwatchRandom() {
    if (state.busy || qw.doing) return;
    const pool = state.entries.filter((e) => e.videoId);
    if (pool.length === 0) { log(WLM.t('logRandomNoTarget')); return; }
    const start = pool[Math.floor(Math.random() * pool.length)];
    log(WLM.t('logRandomPlay', { title: start.title }));
    try {
      ensureVisibleInList(start.videoId);
    } catch (err) {
      log(WLM.t('logRandomFilterFailed', { message: err.message }));
    }
    const queue = state.entries.filter((e) => e.videoId);
    const idx = queue.findIndex((x) => x.videoId === start.videoId);
    openQuickwatchWithQueue(queue, idx === -1 ? 0 : idx);
  }

  function openQuickwatchAt(i) {
    if (state.busy || qw.doing) return;
    const target = filteredEntries()[i];
    if (!target) return;
    const queue = filteredEntries().filter((e) => e.videoId);
    const start = queue.findIndex((e) => e.videoId === target.videoId);
    if (start === -1) { log(WLM.t('logCannotPlay')); return; }
    openQuickwatchWithQueue(queue, start);
  }

  async function openQuickwatchWithQueue(queue, startIndex) {
    qw.queue = queue;
    qw.index = startIndex;
    qw.active = true;
    qw.doing = true;
    qw.playlistId = state.playlistId || 'WL';
    const tab = await findYoutubeTab();
    if (!tab) {
      qw.active = false;
      log(WLM.t('errNoYoutubeTabOpen'));
      return;
    }
    qw.tabId = tab.id;
    setQuickwatchVisible(true);
    try {
      await qwLoad();
    } catch (err) {
      log(WLM.t('logStartPlayFailed', { message: err.message }));
      await closeQuickwatch(false);
      setStatus(err.message, 'err');
      return;
    }
    if (!qw.timer) qw.timer = setInterval(qwPoll, 1000);
  }

  // ---- CSV import & UI wiring ----------------------------------------------
  async function handleCsvImportFile(file) {
    const statusEl = $('wlm-import-status');
    const showImportStatus = (text) => {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.hidden = !text;
    };
    const { videoIds, invalidCount } = WLM.parseCsvImport(await file.text());
    const total = videoIds.length;
    if (total === 0 && invalidCount === 0) {
      const msg = WLM.t('importEmpty');
      showImportStatus(msg);
      log(msg);
      return;
    }
    const existingIds = new Set(state.entries.map((e) => e.videoId).filter(Boolean));
    let added = 0;
    let skipped = 0;
    let failed = invalidCount;

    setBusy(true);
    try {
      for (let i = 0; i < total; i += 1) {
        const videoId = videoIds[i];
        showImportStatus(WLM.t('importProgress', { done: i + 1, total }));
        if (existingIds.has(videoId)) { skipped += 1; continue; }
        try {
          await send({ type: 'wlm-add', videoId });
          existingIds.add(videoId);
          added += 1;
        } catch (err) {
          failed += 1;
          log(WLM.t('logImportFailed', { videoId, message: err.message }));
        }
        if (i + 1 < total && settings.throttleMs > 0) await WLM.sleep(settings.throttleMs);
      }
      const summary = WLM.t('importDone', { added, skipped, failed });
      showImportStatus(summary);
      log(summary);
    } finally {
      setBusy(false);
    }
    if (added > 0) await refresh(true);
  }

  function bindIntSetting(id, key, fallback, min, max, onUpdate) {
    const el = $(id);
    if (!el) return;
    el.value = String(settings[key]);
    el.addEventListener('change', (ev) => {
      settings[key] = WLM.clampInt(ev.target.value, fallback, min, max);
      if (onUpdate) onUpdate(ev.target);
      saveSettings();
    });
  }

  function wire() {
    $('wlm-refresh').addEventListener('click', () => refresh(true));
    const queryEl = $('wlm-query');
    queryEl.value = settings.query;
    queryEl.addEventListener('input', (ev) => {
      settings.query = ev.target.value;
      saveSettings();
      clearTimeout(settings.queryTimer);
      settings.queryTimer = setTimeout(renderList, 150);
    });
    for (const chip of document.querySelectorAll('.wlm-chip')) {
      chip.addEventListener('click', () => {
        settings.filter = chip.dataset.filter;
        saveSettings();
        for (const c of document.querySelectorAll('.wlm-chip')) c.classList.toggle('active', c === chip);
        renderList();
      });
    }
    $('wlm-channel')?.addEventListener('change', (ev) => {
      settings.channel = ev.target.value;
      saveSettings();
      renderList();
    });
    bindIntSetting('wlm-batch', 'batchSize', 10, 1, 50);
    bindIntSetting('wlm-throttle', 'throttleMs', 300, 0, 60000);
    bindIntSetting('wlm-retries', 'maxRetries', 3, 1, 10);
    bindIntSetting('wlm-autodel', 'autoDelPercent', 0, 0, 100, (input) => {
      input.value = String(settings.autoDelPercent);
      renderStats();
      renderList();
    });
    const arEl = $('wlm-alwaysrandom');
    arEl.checked = settings.alwaysRandom;
    arEl.addEventListener('change', (ev) => {
      settings.alwaysRandom = ev.target.checked;
      saveSettings();
      if (qw.active) playbackRequest('settings', { alwaysRandom: settings.alwaysRandom }).catch((err) => log(err.message));
    });
    const opEl = $('wlm-otherpl');
    opEl.checked = settings.otherPlaylists;
    opEl.addEventListener('change', (ev) => {
      settings.otherPlaylists = ev.target.checked;
      saveSettings();
      refresh(true);
    });
    $('wlm-export').addEventListener('click', () => {
      download(`watch-later-backup-${nowStamp()}.json`, JSON.stringify(WLM.buildExportPayload(state), null, 2), 'application/json');
      log(WLM.t('logExported', { count: state.entries.length }));
    });
    $('wlm-export-csv')?.addEventListener('click', () => {
      const scope = $('wlm-csv-scope')?.value === 'filtered' ? 'filtered' : 'all';
      const target = scope === 'filtered' ? filteredEntries() : state.entries;
      download(`watch-later-${scope}-${nowStamp()}.csv`, WLM.serializeCsv(target), 'text/csv;charset=utf-8');
      log(WLM.t('logCsvExported', { count: target.length }));
    });
    const importInput = $('wlm-import-csv-file');
    $('wlm-import-csv')?.addEventListener('click', () => { if (!state.busy && importInput) importInput.click(); });
    importInput?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (file && !state.busy) await handleCsvImportFile(file);
    });
    $('wlm-audit').addEventListener('click', () => {
      const audit = loadAudit();
      download(`watch-later-audit-${nowStamp()}.json`, JSON.stringify({ version: CONFIG.VERSION, exportedAt: WLM.nowIso(), deletions: audit }, null, 2), 'application/json');
      log(WLM.t('logAuditExported', { count: audit.length }));
    });
    $('wlm-randomplay').addEventListener('click', openQuickwatchRandom);
    $('wlm-mini-next').addEventListener('click', () => playbackAction('next'));
    $('wlm-mini-random').addEventListener('click', () => playbackAction('random'));
    $('wlm-mini-skip').addEventListener('click', () => playbackAction('skip'));
    $('wlm-qw-stop').addEventListener('click', () => closeQuickwatch(true));
    for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
      btn.addEventListener('click', () => globalThis.__wlmI18n?.setLang(btn.dataset.lang));
    }
  }

  function applyPanelI18n() {
    globalThis.__wlmI18n?.applyI18n(document);
    const lang = globalThis.__wlmI18n?.getLang() || 'en';
    for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
      btn.classList.toggle('active', btn.dataset.lang === lang);
    }
    renderStats();
    renderChannelFilter();
    renderList();
  }

  async function init() {
    if (globalThis.__wlmI18n?.initLang) await globalThis.__wlmI18n.initLang();
    Object.assign(settings, loadSettings());
    const cache = loadCache();
    if (cache) {
      state.entries = cache.entries;
      state.meta = cache.metadata || null;
      state.sortState = cache.sortState || null;
    }
    wire();
    applyPanelI18n();
    globalThis.__wlmI18n?.onLangChange(() => {
      applyPanelI18n();
      if (!state.busy) ping();
    });
    window.addEventListener('error', (ev) => setStatus(WLM.t('statusError', { message: ev.message }), 'err'));
    window.addEventListener('unhandledrejection', (ev) => setStatus(WLM.t('statusError', { message: ev.reason?.message || ev.reason || WLM.t('unhandledRejection') }), 'err'));
    log(WLM.t('logStartup', { version: chrome.runtime.getManifest().version }));
    const playbackTab = await findYoutubeTab();
    if (playbackTab) {
      qw.tabId = playbackTab.id;
      try {
        const res = await playbackRequest('get');
        if (res.session) syncPlayback(res.session, playbackTab.id);
      } catch (err) { log(err.message); }
    }
    pingWithRetry().then((ok) => { if (ok) refresh(false); });
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.status === 'complete' && isTargetPlaylistUrl(tab.url)) scheduleNavRefresh();
    });
    chrome.tabs.onActivated.addListener((info) => {
      chrome.tabs.get(info.tabId).then((tab) => {
        if (isTargetPlaylistUrl(tab.url)) scheduleNavRefresh();
      }).catch(() => {});
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.source === 'wlm-progress') log(msg.text);
      else if (msg.source === 'wlm-playback' && msg.tabId === qw.tabId) syncPlayback(msg.session, msg.tabId);
    });
  }

  const Pure = {
    CONFIG,
    DEFAULT_SETTINGS,
    filterEntries: WLM.filterEntries,
    computeStats: WLM.computeStats,
    parseLenSec: WLM.parseLenSec,
    buildExportPayload: WLM.buildExportPayload,
    serializeCsv: WLM.serializeCsv,
    parseCsvRows: WLM.parseCsvRows,
    parseCsvImport: WLM.parseCsvImport,
    extractVideoIdFromUrl: WLM.extractVideoIdFromUrl,
    aggregateChannels: WLM.aggregateChannels,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Pure;
  } else if (typeof document !== 'undefined') {
    init().catch((err) => setStatus(err.message, 'err'));
  }
})();
