(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  const CONFIG = {
    CACHE_KEY: 'wlm_cache_v1',
    AUDIT_KEY: 'wlm_audit_v1',
    SETTINGS_KEY: 'wlm_settings_v2',
    AUDIT_CAP: 5000,
    VERSION: '1.0.0',
  };

  const DEFAULT_SETTINGS = {
    dryRun: false,
    batchSize: 10,
    throttleMs: 300,
    scanThrottleMs: 50,
    retryDelayMs: 800,
    maxRetries: 3,
    lastN: 50,
    maxLenMin: 0,
    filter: 'all',
    channel: '',
    query: '',
    autoDelPercent: 0,
    alwaysRandom: false,
    otherPlaylists: false,
  };

  const state = {
    entries: [],
    meta: null,
    sortState: null,
    scan: null,
    selection: new Set(),
    busy: false,
    playlistId: 'WL',
  };

  const settings = { ...DEFAULT_SETTINGS };

  const $ = (id) => document.getElementById(id);

  function readStorageJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorageJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  }

  function loadSettings() {
    const raw = readStorageJson(CONFIG.SETTINGS_KEY, null);
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
    const loaded = { ...DEFAULT_SETTINGS, ...raw };
    if (!['all', 'unwatched', 'watched'].includes(loaded.filter)) loaded.filter = 'all';
    if (typeof loaded.channel !== 'string') loaded.channel = '';
    return loaded;
  }

  function saveSettings() {
    writeStorageJson(CONFIG.SETTINGS_KEY, settings);
  }

  function loadCache() {
    const data = readStorageJson(CONFIG.CACHE_KEY, null);
    return data && Array.isArray(data.entries) ? data : null;
  }

  function saveCache() {
    writeStorageJson(CONFIG.CACHE_KEY, {
      entries: state.entries,
      metadata: state.meta,
      sortState: state.sortState,
      savedAt: WLM.nowIso(),
    });
  }

  function loadAudit() {
    const arr = readStorageJson(CONFIG.AUDIT_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveAudit(arr) {
    writeStorageJson(CONFIG.AUDIT_KEY, arr.slice(-CONFIG.AUDIT_CAP));
  }

  function pushAudit(entry, action) {
    const audit = loadAudit();
    audit.push({
      at: WLM.nowIso(),
      action,
      videoId: entry.videoId,
      setVideoId: entry.setVideoId,
      title: WLM.safeText(entry.title),
    });
    saveAudit(audit);
  }

  function downloadBlob(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function downloadJson(filename, data) {
    downloadBlob(filename, JSON.stringify(data, null, 2), 'application/json');
  }

  function downloadCsv(filename, csvText) {
    downloadBlob(filename, csvText, 'text/csv;charset=utf-8');
  }

  Object.assign(P, {
    CONFIG,
    DEFAULT_SETTINGS,
    state,
    settings,
    $,
    loadSettings,
    saveSettings,
    loadCache,
    saveCache,
    loadAudit,
    saveAudit,
    pushAudit,
    downloadJson,
    downloadCsv,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = P;
  }
})();
