/**
 * Panel state, localStorage persistence, audit log, and filtered entry selectors.
 * @module panel/state
 */

import { DEFAULT_SETTINGS, filterEntries, nowIso, safeText } from '../shared/playlist.js';

/**
 * @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry
 * @typedef {import('../shared/playlist.js').WatchLaterSettings} WatchLaterSettings
 */

/**
 * @typedef {WatchLaterSettings & {
 *   filter: 'all' | 'unwatched' | 'watched',
 *   channel: string,
 *   query: string,
 *   alwaysRandom: boolean,
 *   otherPlaylists: boolean,
 * }} PanelSettings
 */

/**
 * @typedef {object} PanelState
 * @property {PlaylistEntry[]} entries
 * @property {Record<string, unknown> | null} meta
 * @property {Record<string, unknown> | null} sortState
 * @property {boolean} busy
 * @property {string} playlistId
 */

/**
 * @typedef {object} QuickWatchState
 * @property {PlaylistEntry[]} queue
 * @property {number} index
 * @property {boolean} active
 * @property {boolean} doing
 * @property {ReturnType<typeof setInterval> | null} timer
 * @property {number | null} tabId
 * @property {string} playlistId
 */

/**
 * @typedef {object} AuditEntry
 * @property {string} at
 * @property {string} action
 * @property {string} videoId
 * @property {string | null | undefined} [setVideoId]
 * @property {string} title
 */

export const STORAGE_KEYS = Object.freeze({
  CACHE_KEY: 'wlm_cache_v1',
  AUDIT_KEY: 'wlm_audit_v1',
  SETTINGS_KEY: 'wlm_settings_v2',
  AUDIT_CAP: 5000,
});

/** @type {Readonly<PanelSettings>} */
export const PANEL_DEFAULT_SETTINGS = Object.freeze({
  ...DEFAULT_SETTINGS,
  filter: 'all',
  channel: '',
  query: '',
  alwaysRandom: false,
  otherPlaylists: false,
});

/** @type {PanelState} */
export const state = {
  entries: [],
  meta: null,
  sortState: null,
  busy: false,
  playlistId: 'WL',
};

/** @type {PanelSettings} */
export const settings = { ...PANEL_DEFAULT_SETTINGS };

/** @type {QuickWatchState} */
export const qw = {
  queue: [],
  index: -1,
  active: false,
  doing: false,
  timer: null,
  tabId: null,
  playlistId: 'WL',
};

/**
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {T}
 */
function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 */
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

/**
 * Load persisted panel settings from `localStorage`.
 * @returns {PanelSettings}
 */
export function loadSettings() {
  const raw = readJson(STORAGE_KEYS.SETTINGS_KEY, null);
  if (!raw || typeof raw !== 'object') return { ...PANEL_DEFAULT_SETTINGS };
  const loaded = { ...PANEL_DEFAULT_SETTINGS, ...raw };
  if (!['all', 'unwatched', 'watched'].includes(loaded.filter)) loaded.filter = 'all';
  if (typeof loaded.channel !== 'string') loaded.channel = '';
  return loaded;
}

/**
 * Persist current panel settings to `localStorage`.
 */
export function saveSettings() {
  writeJson(STORAGE_KEYS.SETTINGS_KEY, settings);
}

/**
 * Load cached playlist snapshot from `localStorage`.
 * @returns {{ entries: PlaylistEntry[], metadata?: Record<string, unknown> | null, sortState?: Record<string, unknown> | null, savedAt?: string } | null}
 */
export function loadCache() {
  const data = readJson(STORAGE_KEYS.CACHE_KEY, null);
  return data && Array.isArray(data.entries) ? data : null;
}

/**
 * Persist current playlist snapshot to `localStorage`.
 */
export function saveCache() {
  writeJson(STORAGE_KEYS.CACHE_KEY, {
    entries: state.entries,
    metadata: state.meta,
    sortState: state.sortState,
    savedAt: nowIso(),
  });
}

/**
 * Load deletion audit log entries from `localStorage`.
 * @returns {AuditEntry[]}
 */
export function loadAudit() {
  const arr = readJson(STORAGE_KEYS.AUDIT_KEY, []);
  return Array.isArray(arr) ? arr : [];
}

/**
 * Persist deletion audit log entries (capped at `STORAGE_KEYS.AUDIT_CAP`).
 * @param {AuditEntry[]} arr
 */
export function saveAudit(arr) {
  writeJson(STORAGE_KEYS.AUDIT_KEY, arr.slice(-STORAGE_KEYS.AUDIT_CAP));
}

/**
 * Append a deletion record to the audit log.
 * @param {PlaylistEntry} entry
 * @param {string} action
 */
export function pushAudit(entry, action) {
  const audit = loadAudit();
  audit.push({
    at: nowIso(),
    action,
    videoId: entry.videoId,
    setVideoId: entry.setVideoId,
    title: safeText(entry.title),
  });
  saveAudit(audit);
}

/**
 * Return playlist entries matching the active filter, channel, and search query.
 * @returns {PlaylistEntry[]}
 */
export function filteredEntries() {
  return filterEntries(state.entries, settings);
}
