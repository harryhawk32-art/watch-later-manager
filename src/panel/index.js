/**
 * Side panel entry point: initialization, DOM event wiring, and tab/runtime listeners.
 * @module panel/index
 */

import { applyI18n, getLang, initLang, onLangChange, setLang, t } from '../shared/i18n.js';
import { MSG } from '../shared/messages.js';
import { clampInt } from '../shared/playlist.js';
import {
  deleteOne,
  exportAudit,
  exportCsv,
  exportJson,
  handleCsvImportFile,
  refresh,
  scheduleNavRefresh,
} from './actions.js';
import { findYoutubeTab, isTargetPlaylistUrl, ping, pingWithRetry } from './bridge.js';
import { renderChannelFilter, renderList, renderStats, setListHandlers } from './list.js';
import { $, log, setStatus } from './log.js';
import {
  closeQuickwatch,
  openQuickwatchAt,
  openQuickwatchRandom,
  playbackAction,
  playbackRequest,
  syncPlayback,
} from './quickwatch.js';
import { loadCache, loadSettings, qw, saveSettings, settings, state } from './state.js';

/** @type {ReturnType<typeof setTimeout> | null} */
let queryTimer = null;

/**
 * Bind a numeric settings input to a clamped `settings` property.
 * @param {string} id
 * @param {'batchSize' | 'throttleMs' | 'maxRetries' | 'autoDelPercent'} key
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @param {(input: HTMLInputElement) => void} [onUpdate]
 */
function bindIntSetting(id, key, fallback, min, max, onUpdate) {
  const el = /** @type {HTMLInputElement | null} */ ($(id));
  if (!el) return;
  el.value = String(settings[key]);
  el.addEventListener('change', (ev) => {
    const input = /** @type {HTMLInputElement} */ (ev.target);
    settings[key] = clampInt(input.value, fallback, min, max);
    if (onUpdate) onUpdate(input);
    saveSettings();
  });
}

/**
 * Bind search input, status chips, channel dropdown, and numeric settings inputs.
 */
function wireFiltersAndSettings() {
  const queryEl = /** @type {HTMLInputElement | null} */ ($('wlm-query'));
  if (queryEl) {
    queryEl.value = settings.query;
    queryEl.addEventListener('input', (ev) => {
      settings.query = /** @type {HTMLInputElement} */ (ev.target).value;
      saveSettings();
      if (queryTimer) clearTimeout(queryTimer);
      queryTimer = setTimeout(renderList, 150);
    });
  }
  for (const chip of document.querySelectorAll('.wlm-chip')) {
    chip.addEventListener('click', () => {
      const el = /** @type {HTMLElement} */ (chip);
      settings.filter = /** @type {'all' | 'unwatched' | 'watched'} */ (el.dataset.filter || 'all');
      saveSettings();
      for (const c of document.querySelectorAll('.wlm-chip')) c.classList.toggle('active', c === chip);
      renderList();
    });
  }
  $('wlm-channel')?.addEventListener('change', (ev) => {
    settings.channel = /** @type {HTMLSelectElement} */ (ev.target).value;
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
}

/**
 * Bind checkbox toggles (`alwaysRandom` and `otherPlaylists`).
 */
function wireCheckboxes() {
  const arEl = /** @type {HTMLInputElement | null} */ ($('wlm-alwaysrandom'));
  if (arEl) {
    arEl.checked = settings.alwaysRandom;
    arEl.addEventListener('change', (ev) => {
      settings.alwaysRandom = /** @type {HTMLInputElement} */ (ev.target).checked;
      saveSettings();
      if (qw.active) {
        playbackRequest('settings', { alwaysRandom: settings.alwaysRandom }).catch((err) => log(err.message));
      }
    });
  }
  const opEl = /** @type {HTMLInputElement | null} */ ($('wlm-otherpl'));
  if (opEl) {
    opEl.checked = settings.otherPlaylists;
    opEl.addEventListener('change', (ev) => {
      settings.otherPlaylists = /** @type {HTMLInputElement} */ (ev.target).checked;
      saveSettings();
      void refresh(true);
    });
  }
}

/**
 * Bind export/import, Quick Watch playback, and language selector buttons.
 */
function wireActionsAndPlayback() {
  $('wlm-refresh')?.addEventListener('click', () => refresh(true));
  $('wlm-export')?.addEventListener('click', exportJson);
  $('wlm-export-csv')?.addEventListener('click', exportCsv);
  $('wlm-audit')?.addEventListener('click', exportAudit);
  const importInput = /** @type {HTMLInputElement | null} */ ($('wlm-import-csv-file'));
  $('wlm-import-csv')?.addEventListener('click', () => {
    if (!state.busy && importInput) importInput.click();
  });
  importInput?.addEventListener('change', async (ev) => {
    const input = /** @type {HTMLInputElement} */ (ev.target);
    const file = input.files?.[0];
    input.value = '';
    if (file && !state.busy) await handleCsvImportFile(file);
  });
  $('wlm-randomplay')?.addEventListener('click', openQuickwatchRandom);
  $('wlm-mini-next')?.addEventListener('click', () => playbackAction('next'));
  $('wlm-mini-random')?.addEventListener('click', () => playbackAction('random'));
  $('wlm-mini-skip')?.addEventListener('click', () => playbackAction('skip'));
  $('wlm-qw-stop')?.addEventListener('click', () => closeQuickwatch(true));
  for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
    btn.addEventListener('click', () => void setLang(/** @type {HTMLElement} */ (btn).dataset.lang));
  }
}

function wire() {
  setListHandlers({ onPlay: openQuickwatchAt, onDelete: deleteOne });
  wireFiltersAndSettings();
  wireCheckboxes();
  wireActionsAndPlayback();
}

function applyPanelI18n() {
  applyI18n(document);
  const lang = getLang() || 'en';
  for (const btn of document.querySelectorAll('.wlm-lang-btn')) {
    btn.classList.toggle('active', /** @type {HTMLElement} */ (btn).dataset.lang === lang);
  }
  renderStats();
  renderChannelFilter();
  renderList();
}

/**
 * Initialize panel state, UI bindings, background playback sync, and tab listeners.
 */
async function init() {
  await initLang();
  Object.assign(settings, loadSettings());
  const cache = loadCache();
  if (cache) {
    state.entries = cache.entries;
    state.meta = cache.metadata || null;
    state.sortState = cache.sortState || null;
  }
  wire();
  applyPanelI18n();
  onLangChange(() => {
    applyPanelI18n();
    if (!state.busy) void ping();
  });
  window.addEventListener('error', (ev) => setStatus(t('statusError', { message: ev.message }), 'err'));
  window.addEventListener('unhandledrejection', (ev) => {
    setStatus(t('statusError', { message: ev.reason?.message || ev.reason || t('unhandledRejection') }), 'err');
  });
  log(t('logStartup', { version: chrome.runtime.getManifest().version }));
  const playbackTab = await findYoutubeTab();
  if (playbackTab && playbackTab.id !== undefined) {
    qw.tabId = playbackTab.id;
    try {
      const res = await playbackRequest('get');
      if (res.session) syncPlayback(res.session, playbackTab.id);
    } catch (err) {
      log(err instanceof Error ? err.message : String(err));
    }
  }
  void pingWithRetry().then((ok) => {
    if (ok) void refresh(false);
  });
  chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
    if (info.status === 'complete' && isTargetPlaylistUrl(tab.url)) scheduleNavRefresh();
  });
  chrome.tabs.onActivated.addListener((info) => {
    chrome.tabs
      .get(info.tabId)
      .then((tab) => {
        if (isTargetPlaylistUrl(tab.url)) scheduleNavRefresh();
      })
      .catch(() => {});
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.source === MSG.PROGRESS) log(msg.text);
    else if (msg.source === MSG.PLAYBACK && msg.tabId === qw.tabId) syncPlayback(msg.session, msg.tabId);
  });
}

if (typeof document !== 'undefined') {
  init().catch((err) => setStatus(err instanceof Error ? err.message : String(err), 'err'));
}
