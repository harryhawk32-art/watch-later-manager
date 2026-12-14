/**
 * Shared playlist constants, filtering, statistics, and export helpers.
 * @module shared/playlist
 */

import { t } from './i18n.js';

/**
 * @typedef {import('./types.js').WatchLaterEntry} PlaylistEntry
 * @typedef {import('./types.js').WatchLaterSettings} WatchLaterSettings
 * @typedef {import('./types.js').FilterOptions} FilterOptions
 * @typedef {import('./types.js').PlaylistStats} PlaylistStats
 */

/**
 * @typedef {object} ExportPayload
 * @property {string} version
 * @property {string} exportedAt
 * @property {string} playlistId
 * @property {string} note
 * @property {Record<string, unknown> | null} metadata
 * @property {Record<string, unknown> | null} sortState
 * @property {Record<string, unknown> | null} scan
 * @property {PlaylistEntry[]} entries
 */

export const CONFIG = Object.freeze({
  WL_PARAMS: 'CAFAAQ%3D%3D',
  ORDER_OLDEST: 2,
  VERSION: '1.3.1',
});

/** @type {Readonly<WatchLaterSettings>} */
export const DEFAULT_SETTINGS = Object.freeze({
  batchSize: 10,
  throttleMs: 300,
  scanThrottleMs: 50,
  retryDelayMs: 800,
  maxRetries: 3,
  autoDelPercent: 0,
});

/**
 * Promise-based delay helper.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Return the current UTC timestamp in ISO-8601 format.
 * @returns {string}
 */
export const nowIso = () => new Date().toISOString();

/**
 * Clamp a numeric input to an integer within `[min, max]`, returning `fallback` if non-finite.
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const f = Math.floor(n);
  if (f < min) return min;
  if (f > max) return max;
  return f;
}

/**
 * Collapse whitespace and trim a stringish value.
 * @param {unknown} value
 * @returns {string}
 */
export function safeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract plain text from a YouTube text object (`simpleText`, `runs`, `content`, or `text`).
 * @param {unknown} value
 * @returns {string}
 */
export function pickTitle(value) {
  if (!value || typeof value !== 'object') return '';
  const obj = /** @type {Record<string, unknown>} */ (value);
  if (typeof obj.simpleText === 'string') return safeText(obj.simpleText);
  if (Array.isArray(obj.runs)) {
    return safeText(obj.runs.map((r) => (r && typeof r.text === 'string' ? r.text : '')).join(''));
  }
  if (typeof obj.content === 'string') return safeText(obj.content);
  if (typeof obj.text === 'string') return safeText(obj.text);
  return '';
}

/**
 * Parse a `MM:SS` or `H:MM:SS` duration string into seconds.
 * @param {unknown} text
 * @returns {number | null}
 */
export function parseLenSec(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2})$/);
  if (!m) return null;
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  if (seconds >= 60) return null;
  if (m[1] !== undefined && minutes >= 60) return null;
  return (Number(m[1] || 0) * 60 + minutes) * 60 + seconds;
}

/**
 * Filter playlist entries by watch status, channel, max length, and search query.
 * @param {PlaylistEntry[]} entries
 * @param {FilterOptions} f
 * @returns {PlaylistEntry[]}
 */
export function filterEntries(entries, f) {
  const maxLenSec = typeof f.maxLenMin === 'number' && f.maxLenMin > 0 ? f.maxLenMin * 60 : null;
  const threshold = typeof f.autoDelPercent === 'number' && f.autoDelPercent > 0 ? f.autoDelPercent / 100 : 0.9;
  const q = String(f.query || '')
    .trim()
    .toLowerCase();
  const channel = f.channel ? String(f.channel).trim() : '';
  return entries.filter((e) => {
    if (f.filter === 'unwatched') {
      const p = e.percentWatched;
      if (typeof p === 'number' && p > 0) return false;
    } else if (f.filter === 'watched') {
      if (!(typeof e.percentWatched === 'number' && e.percentWatched >= threshold * 100)) return false;
    }
    if (channel) {
      if ((e.channelName ? String(e.channelName).trim() : '') !== channel) return false;
    }
    if (maxLenSec !== null) {
      const s = parseLenSec(e.lengthText);
      if (s === null || s > maxLenSec) return false;
    }
    if (q) {
      if (!`${e.title} ${e.channelName}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });
}

/**
 * Compute total, unwatched, and watched counts for a list of entries.
 * @param {PlaylistEntry[]} entries
 * @param {number} [autoDelPercent=100]
 * @returns {PlaylistStats}
 */
export function computeStats(entries, autoDelPercent = 100) {
  const threshold = autoDelPercent > 0 ? autoDelPercent / 100 : 0.9;
  let unwatched = 0;
  let watched = 0;
  for (const e of entries) {
    const p = e.percentWatched;
    if (p === null || p === 0) unwatched += 1;
    else if (typeof p === 'number' && p >= threshold * 100) watched += 1;
  }
  return { total: entries.length, unwatched, watched };
}

/**
 * Build the JSON export payload for a scanned playlist snapshot.
 * @param {{ metadata?: Record<string, unknown> | null, sortState?: Record<string, unknown> | null, scan?: Record<string, unknown> | null, entries?: PlaylistEntry[] }} args
 * @returns {ExportPayload}
 */
export function buildExportPayload(args) {
  return {
    version: CONFIG.VERSION,
    exportedAt: nowIso(),
    playlistId: 'WL',
    note: t('exportNote'),
    metadata: args.metadata || null,
    sortState: args.sortState || null,
    scan: args.scan || null,
    entries: args.entries || [],
  };
}
