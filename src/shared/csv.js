/**
 * Pure CSV serialization, import parsing, and channel aggregation helpers.
 * @module shared/csv
 */

/**
 * @typedef {import('./types.js').WatchLaterEntry} PlaylistEntry
 */

/**
 * @typedef {object} CsvImportResult
 * @property {string[]} videoIds
 * @property {number} invalidCount
 */

/**
 * @typedef {object} ChannelAggregate
 * @property {string} name
 * @property {number} count
 */

/** @type {readonly string[]} */
export const CSV_COLUMNS = ['videoId', 'title', 'channel', 'duration', 'percentWatched', 'url'];

/**
 * Escape a single CSV cell per RFC 4180.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Prefix a leading apostrophe to free-text values that spreadsheet apps treat as formulas.
 * @param {string} value
 * @returns {string}
 */
function guardCsvFormula(value) {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

/**
 * Format a playlist entry into one CSV row.
 * @param {PlaylistEntry} entry
 * @returns {string}
 */
function entryToCsvRow(entry) {
  const videoId = entry && entry.videoId ? String(entry.videoId) : '';
  const title = guardCsvFormula(entry && entry.title ? String(entry.title) : '');
  const channel = guardCsvFormula(entry && entry.channelName ? String(entry.channelName) : '');
  const duration = entry && entry.lengthText ? String(entry.lengthText) : '';
  const percentWatched =
    entry && entry.percentWatched !== null && entry.percentWatched !== undefined ? String(entry.percentWatched) : '';
  const url = videoId ? `https://www.youtube.com/watch?v=${videoId}` : '';
  return [videoId, title, channel, duration, percentWatched, url].map(escapeCsvCell).join(',');
}

/**
 * Serialize playlist entries into a UTF-8 BOM CSV string with CRLF line endings.
 * @param {PlaylistEntry[]} entries
 * @returns {string}
 */
export function serializeCsv(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const lines = [CSV_COLUMNS.join(',')];
  for (const entry of list) {
    lines.push(entryToCsvRow(entry));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

/**
 * Consume one character inside a quoted CSV cell.
 * @param {string} src
 * @param {number} index
 * @param {string} cell
 * @returns {{ cell: string, index: number, closed: boolean }}
 */
function consumeQuotedChar(src, index, cell) {
  const ch = src[index];
  if (ch !== '"') return { cell: cell + ch, index, closed: false };
  if (src[index + 1] === '"') return { cell: `${cell}"`, index: index + 1, closed: false };
  return { cell, index, closed: true };
}

/**
 * Parse raw CSV text into a 2D array of cells.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsvRows(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  if (!src) return [];
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      const consumed = consumeQuotedChar(src, i, cell);
      cell = consumed.cell;
      i = consumed.index;
      if (consumed.closed) inQuotes = false;
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (src[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes || cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/**
 * Extract a YouTube video ID from a watch URL string.
 * @param {string} urlStr
 * @returns {string}
 */
export function extractVideoIdFromUrl(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const v = u.searchParams.get('v');
    if (v) return v.trim();
    const segments = u.pathname.split('/').filter(Boolean);
    if (u.hostname === 'youtu.be' && segments[0]) return segments[0].trim();
    if ((segments[0] === 'shorts' || segments[0] === 'embed') && segments[1]) return segments[1].trim();
  } catch {
    /* fallback to regex for partial/non-standard URLs */
  }
  const m = raw.match(/(?:^|[?&])v=([^&#]+)/);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

/**
 * Parse an imported CSV document and extract video IDs.
 * @param {string} text
 * @returns {CsvImportResult}
 */
export function parseCsvImport(text) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    return { videoIds: [], invalidCount: 0 };
  }
  const header = rows[0].map((h) =>
    String(h || '')
      .trim()
      .toLowerCase(),
  );
  const vidIdx = header.indexOf('videoid');
  const urlIdx = header.indexOf('url');
  if (vidIdx === -1 && urlIdx === -1) {
    return { videoIds: [], invalidCount: rows.length - 1 };
  }

  const videoIds = [];
  let invalidCount = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || r.every((c) => String(c || '').trim() === '')) continue;
    let vid = vidIdx !== -1 ? String(r[vidIdx] || '').trim() : '';
    if (!vid && urlIdx !== -1) {
      vid = extractVideoIdFromUrl(r[urlIdx]);
    }
    if (vid) {
      videoIds.push(vid);
    } else {
      invalidCount += 1;
    }
  }

  return { videoIds, invalidCount };
}

/**
 * Aggregate playlist entries by channel name, sorted by descending count then name.
 * @param {PlaylistEntry[]} entries
 * @returns {ChannelAggregate[]}
 */
export function aggregateChannels(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const counts = new Map();
  for (const e of list) {
    const name = e && e.channelName ? String(e.channelName).trim() : '';
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
