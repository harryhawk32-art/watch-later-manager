(() => {
  'use strict';

  if (typeof require === 'function' && typeof module !== 'undefined') {
    require('./i18n.js');
    require('./engine-parser.js');
    require('./panel-csv.js');
    require('./panel-storage.js');
    require('./panel-bridge.js');
    require('./panel-list.js');
    require('./panel-delete.js');
    require('./panel-quickwatch.js');
  }

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  function bindIntSetting(id, key, fallback, min, max, onUpdate) {
    const el = P.$(id);
    if (!el) return;
    el.value = String(P.settings[key]);
    el.addEventListener('change', (ev) => {
      P.settings[key] = WLM.clampInt(ev.target.value, fallback, min, max);
      if (onUpdate) onUpdate(ev.target);
      P.saveSettings();
    });
  }

  function wire() {
    P.$('wlm-refresh').addEventListener('click', () => P.refresh(true));

    const queryEl = P.$('wlm-query');
    queryEl.value = P.settings.query;
    queryEl.addEventListener('input', (ev) => {
      P.settings.query = ev.target.value;
      P.saveSettings();
      clearTimeout(P.settings.queryTimer);
      P.settings.queryTimer = setTimeout(() => P.renderList(), 150);
    });

    for (const chip of document.querySelectorAll('.wlm-chip')) {
      chip.addEventListener('click', () => {
        P.settings.filter = chip.dataset.filter;
        P.saveSettings();
        for (const c of document.querySelectorAll('.wlm-chip')) c.classList.toggle('active', c === chip);
        P.renderList();
      });
    }

    const channelEl = P.$('wlm-channel');
    if (channelEl) {
      channelEl.addEventListener('change', (ev) => {
        P.settings.channel = ev.target.value;
        P.saveSettings();
        P.renderList();
      });
    }

    bindIntSetting('wlm-batch', 'batchSize', 10, 1, 50);
    bindIntSetting('wlm-throttle', 'throttleMs', 300, 0, 60000);
    bindIntSetting('wlm-retries', 'maxRetries', 3, 1, 10);
    bindIntSetting('wlm-autodel', 'autoDelPercent', 0, 0, 100, (input) => {
      input.value = String(P.settings.autoDelPercent);
      P.renderStats();
      P.renderList();
    });

    const arEl = P.$('wlm-alwaysrandom');
    arEl.checked = P.settings.alwaysRandom;
    arEl.addEventListener('change', (ev) => {
      P.settings.alwaysRandom = ev.target.checked;
      P.saveSettings();
      if (P.qw.active) P.playbackRequest('settings', { alwaysRandom: P.settings.alwaysRandom }).catch((err) => P.log(err.message));
    });

    const opEl = P.$('wlm-otherpl');
    opEl.checked = P.settings.otherPlaylists;
    opEl.addEventListener('change', (ev) => {
      P.settings.otherPlaylists = ev.target.checked;
      P.saveSettings();
      P.refresh(true);
    });

    P.$('wlm-export').addEventListener('click', () => {
      const stamp = WLM.nowIso().replace(/[:.]/g, '-');
      P.downloadJson(`watch-later-backup-${stamp}.json`, WLM.buildExportPayload(P.state));
      P.log(WLM.t('logExported', { count: P.state.entries.length }));
    });

    P.$('wlm-export-csv')?.addEventListener('click', () => {
      const scope = P.$('wlm-csv-scope')?.value === 'filtered' ? 'filtered' : 'all';
      const target = scope === 'filtered' ? P.filteredEntries() : P.state.entries;
      const stamp = WLM.nowIso().replace(/[:.]/g, '-');
      const suffix = scope === 'filtered' ? 'filtered' : 'all';
      P.downloadCsv(`watch-later-${suffix}-${stamp}.csv`, WLM.serializeCsv(target));
      P.log(WLM.t('logCsvExported', { count: target.length }));
    });

    const importInput = P.$('wlm-import-csv-file');
    P.$('wlm-import-csv')?.addEventListener('click', () => {
      if (P.state.busy || !importInput) return;
      importInput.click();
    });
    importInput?.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file || P.state.busy) return;
      await handleCsvImportFile(file);
    });

    P.$('wlm-audit').addEventListener('click', () => {
      const stamp = WLM.nowIso().replace(/[:.]/g, '-');
      P.downloadJson(`watch-later-audit-${stamp}.json`, { version: P.CONFIG.VERSION, exportedAt: WLM.nowIso(), deletions: P.loadAudit() });
      P.log(WLM.t('logAuditExported', { count: P.loadAudit().length }));
    });

    P.$('wlm-randomplay').addEventListener('click', P.openQuickwatchRandom);
    // Backup 3 buttons at the top of the panel when on-page buttons disappear
    P.$('wlm-mini-next').addEventListener('click', () => P.qwDone(false));
    P.$('wlm-mini-random').addEventListener('click', P.qwRandom);
    P.$('wlm-mini-skip').addEventListener('click', P.qwSkip);
    P.$('wlm-qw-stop').addEventListener('click', P.closeQuickwatch);

    for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
      btn.addEventListener('click', () => {
        globalThis.__wlmI18n?.setLang(btn.dataset.lang);
      });
    }
  }

  async function handleCsvImportFile(file) {
    const statusEl = P.$('wlm-import-status');
    const showImportStatus = (text) => {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.hidden = !text;
    };

    const text = await file.text();
    const { videoIds, invalidCount } = WLM.parseCsvImport(text);
    const total = videoIds.length;
    if (total === 0 && invalidCount === 0) {
      const msg = WLM.t('importEmpty');
      showImportStatus(msg);
      P.log(msg);
      return;
    }

    const existingIds = new Set(P.state.entries.map((e) => e.videoId).filter(Boolean));
    let added = 0;
    let skipped = 0;
    let failed = invalidCount;

    P.setBusy(true);
    try {
      for (let i = 0; i < total; i += 1) {
        const videoId = videoIds[i];
        showImportStatus(WLM.t('importProgress', { done: i + 1, total }));
        if (existingIds.has(videoId)) {
          skipped += 1;
          continue;
        }
        try {
          await P.send({ type: 'wlm-add', videoId });
          existingIds.add(videoId);
          added += 1;
        } catch (err) {
          failed += 1;
          P.log(WLM.t('logImportFailed', { videoId, message: err.message }));
        }
        if (i + 1 < total && P.settings.throttleMs > 0) {
          await WLM.sleep(P.settings.throttleMs);
        }
      }
      const summary = WLM.t('importDone', { added, skipped, failed });
      showImportStatus(summary);
      P.log(summary);
    } finally {
      P.setBusy(false);
    }

    if (added > 0) {
      await P.refresh(true);
    }
  }

  function updateLangButtons() {
    const lang = globalThis.__wlmI18n?.getLang() || 'en';
    for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
      btn.classList.toggle('active', btn.dataset.lang === lang);
    }
  }

  function applyPanelI18n() {
    globalThis.__wlmI18n?.applyI18n(document);
    updateLangButtons();
    P.renderStats();
    P.renderChannelFilter();
    P.renderList();
  }

  async function init() {
    if (globalThis.__wlmI18n?.initLang) await globalThis.__wlmI18n.initLang();
    Object.assign(P.settings, P.loadSettings());
    const cache = P.loadCache();
    if (cache) {
      P.state.entries = cache.entries;
      P.state.meta = cache.metadata || null;
      P.state.sortState = cache.sortState || null;
    }
    wire();
    applyPanelI18n();
    globalThis.__wlmI18n?.onLangChange(() => {
      applyPanelI18n();
      if (!P.state.busy) P.ping();
    });
    window.addEventListener('error', (ev) => P.setStatus(WLM.t('statusError', { message: ev.message }), 'err'));
    window.addEventListener('unhandledrejection', (ev) => P.setStatus(WLM.t('statusError', { message: ev.reason?.message || ev.reason || WLM.t('unhandledRejection') }), 'err'));
    P.log(WLM.t('logStartup', { version: chrome.runtime.getManifest().version }));
    // Reopening the panel restores playback instead of disabling page controls.
    const playbackTab = await P.findYoutubeTab();
    if (playbackTab) {
      P.qw.tabId = playbackTab.id;
      try {
        const response = await P.playbackRequest('get');
        if (response.session) P.syncPlayback(response.session, playbackTab.id);
      } catch (err) { P.log(err.message); }
    }
    P.pingWithRetry().then((ok) => {
      if (ok) P.refresh(false);
    });
    // Auto-refresh list when navigating or switching to a target playlist page (e.g. list=WL)
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.status === 'complete' && P.isTargetPlaylistUrl(tab.url)) P.scheduleNavRefresh();
    });
    chrome.tabs.onActivated.addListener((info) => {
      chrome.tabs
        .get(info.tabId)
        .then((tab) => {
          if (P.isTargetPlaylistUrl(tab.url)) P.scheduleNavRefresh();
        })
        .catch(() => {});
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.source === 'wlm-progress') P.log(msg.text);
      else if (msg.source === 'wlm-playback' && msg.tabId === P.qw.tabId) {
        P.syncPlayback(msg.session, msg.tabId);
      }
    });
  }

  const Pure = {
    CONFIG: P.CONFIG,
    DEFAULT_SETTINGS: P.DEFAULT_SETTINGS,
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
    init().catch((err) => P.setStatus(err.message, 'err'));
  }
})();
