/**
 * InnerTube API client, ytcfg extraction, authentication headers, and browse/edit calls.
 * @module content/innertube
 */

import { t } from '../shared/i18n.js';
import { MSG } from '../shared/messages.js';
import { CONFIG, clampInt, nowIso, safeText, sleep } from '../shared/playlist.js';
import {
  extractEntriesAndContinuation,
  extractPlaylistMetadata,
  extractSortState,
  readInitialDataFromDom,
} from './parser.js';

/** @typedef {import('../shared/types.js').LiftedPayload} LiftedPayload */
/** @typedef {{ label: string, secret: string }} AuthSecret */

/** @type {LiftedPayload | null} */
let lifted = null;
let htmlProvided = false;

/** @param {LiftedPayload} payload */
export function setLiftedPayload(payload) {
  lifted = payload;
}

/** @returns {{ hasYtcfg: boolean, hasInitialData: boolean, htmlProvided: boolean }} */
export function getLiftedState() {
  return {
    hasYtcfg: Boolean(lifted && lifted.ytcfg),
    hasInitialData: Boolean(lifted && lifted.ytInitialData),
    htmlProvided,
  };
}

/**
 * Read a key from a lifted payload's `ytcfg` object.
 * @param {LiftedPayload | null | undefined} source
 * @param {string} key
 * @returns {unknown}
 */
export function pickYtcfgValue(source, key) {
  const cfg = source && typeof source === 'object' ? source.ytcfg : null;
  return cfg && typeof cfg === 'object' ? /** @type {Record<string, unknown>} */ (cfg)[key] : undefined;
}

/** @param {string} key @returns {unknown} */
export const getYtcfgValue = (key) => pickYtcfgValue(lifted, key);

/** @returns {string | undefined} */
export function getSessionIndex() {
  const value = getYtcfgValue('SESSION_INDEX');
  return value === undefined || value === null || value === '' ? undefined : String(value);
}

/**
 * Read expected playlist video count from lifted or DOM `ytInitialData`, if available.
 * @returns {number | null}
 */
export function getExpectedCountFromPage() {
  const root = (lifted && lifted.ytInitialData) || readInitialDataFromDom();
  if (!root || typeof root !== 'object') return null;
  return extractPlaylistMetadata(root).reportedVideoCount;
}

/**
 * Find `browseEndpoint.params` for a playlist inside lifted or DOM `ytInitialData`.
 * @param {string} [playlistId='WL']
 * @returns {string | null}
 */
export function getPlaylistBrowseParamsFromInitialData(playlistId = 'WL') {
  const root = (lifted && lifted.ytInitialData) || readInitialDataFromDom();
  if (!root || typeof root !== 'object') return null;
  const targetBrowseId = `VL${playlistId}`;
  let found = null;
  const seen = new Set();
  (function visit(node) {
    if (found || !node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const rec = /** @type {Record<string, any>} */ (node);
    const ep = rec.browseEndpoint;
    if (ep?.browseId === targetBrowseId && typeof ep.params === 'string' && ep.params) {
      found = ep.params;
      return;
    }
    const vals = Array.isArray(rec) ? rec : Object.values(rec);
    for (const v of vals) visit(v);
  })(root);
  return found;
}

async function fetchPageConfig() {
  try {
    const res = await fetch(location.href, { credentials: 'include' });
    if (!res.ok) return null;
    const html = await res.text();
    /** @type {Record<string, string>} */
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

/**
 * Ensure `ytcfg` or `ytInitialData` is available, requesting from MAIN world or fetching page HTML.
 * @param {number} [timeoutMs=2500]
 * @returns {Promise<void>}
 */
export async function ensureLifted(timeoutMs = 2500) {
  if (lifted && (lifted.ytcfg || lifted.ytInitialData)) return;
  if (typeof window !== 'undefined') window.postMessage({ source: MSG.PAGE_REQUEST }, '*');
  const htmlPromise = typeof window !== 'undefined' ? fetchPageConfig() : Promise.resolve(null);
  const start = Date.now();
  await new Promise((resolve) => {
    const poll = () => {
      if ((lifted && (lifted.ytcfg || lifted.ytInitialData)) || Date.now() - start > timeoutMs) resolve(undefined);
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

/** @returns {{ client: Record<string, unknown> }} */
export function getClientContext() {
  const cv = getYtcfgValue('INNERTUBE_CLIENT_VERSION');
  const vd = getYtcfgValue('VISITOR_DATA');
  /** @type {Record<string, unknown>} */
  const client = {
    clientName: 'WEB',
    clientVersion: typeof cv === 'string' ? cv : '2.20260101.00.00',
    hl: getYtcfgValue('HL') || 'ja',
    gl: getYtcfgValue('GL') || 'JP',
  };
  if (typeof vd === 'string') client.visitorData = vd;
  return { client };
}

/** @param {string} name @returns {string} */
function getCookie(name) {
  const key = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(key)) {
      const raw = trimmed.slice(key.length);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return '';
}

/** @param {string} input @returns {Promise<string>} */
async function sha1Hex(input) {
  const buffer = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Select SAPISID auth secrets; prefer `SAPISID`, otherwise fall back to 1P/3P cookies.
 * @param {(name: string) => string} getCookieFn
 * @returns {AuthSecret[]}
 */
export function selectAuthSecrets(getCookieFn) {
  const sapisid = getCookieFn('SAPISID');
  if (sapisid) return [{ label: 'SAPISIDHASH', secret: sapisid }];
  /** @type {AuthSecret[]} */
  const selections = [];
  for (const [cookie, label] of [
    ['__Secure-1PAPISID', 'SAPISID1PHASH'],
    ['__Secure-3PAPISID', 'SAPISID3PHASH'],
  ]) {
    const secret = getCookieFn(cookie);
    if (secret) selections.push({ label, secret });
  }
  return selections;
}

/** @param {string} origin @returns {Promise<string>} */
async function buildAuthHeader(origin) {
  const selections = selectAuthSecrets(getCookie);
  if (selections.length === 0) {
    const err = /** @type {Error & { loggedIn?: boolean }} */ (new Error(t('errNoSapisid')));
    err.loggedIn = false;
    throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  const tokens = [];
  for (const sel of selections) {
    tokens.push(`${sel.label} ${now}_${await sha1Hex(`${now} ${sel.secret} ${origin}`)}`);
  }
  return tokens.join(' ');
}

/**
 * Build HTTP headers for an InnerTube POST request.
 * @param {{ origin: string, clientVersion: string, auth: string, authUser?: string | null }} params
 * @returns {Record<string, string>}
 */
export function buildRequestHeaders({ origin, clientVersion, auth, authUser }) {
  /** @type {Record<string, string>} */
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

/**
 * Execute an authenticated InnerTube POST request with retry.
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {number} [maxAttempts=2]
 * @returns {Promise<any>}
 */
export async function youtubeiRequest(path, body, maxAttempts = 2) {
  const origin = location.origin;
  const rawKey = getYtcfgValue('INNERTUBE_API_KEY');
  const apiKey = typeof rawKey === 'string' ? rawKey : '';
  const auth = await buildAuthHeader(origin);
  const clientVersion = String(getYtcfgValue('INNERTUBE_CLIENT_VERSION') || '2.20260101.00.00');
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
        const err = /** @type {Error & { status?: number, responseText?: string }} */ (
          new Error(t('errYoutubeiFailed', { path, status: res.status, text: txt.slice(0, 300) }))
        );
        err.status = res.status;
        err.responseText = txt;
        throw err;
      }
      return res.json();
    } catch (err) {
      lastErr = err;
      if (attempt + 1 < maxAttempts) await sleep(500);
    }
  }
  throw lastErr;
}

/** @param {Record<string, unknown>} context @param {string} [playlistId='WL'] @returns {Record<string, unknown>} */
export function buildPlaylistBrowseBody(context, playlistId = 'WL') {
  /** @type {Record<string, unknown>} */
  const body = { context, browseId: `VL${playlistId}` };
  const params = getPlaylistBrowseParamsFromInitialData(playlistId);
  if (params) body.params = params;
  return body;
}

/**
 * Fetch all pages of a YouTube playlist via InnerTube browse + continuation tokens.
 * @param {{ quiet?: boolean, playlistId?: string, throttleMs?: number, log?: (msg: string) => void }} [opts]
 * @returns {Promise<{ entries: import('../shared/csv.js').PlaylistEntry[], metadata: import('./parser.js').PlaylistMetadata, sortState: import('./parser.js').SortState | null, scan: { pagesFetched: number, startedAt: string, finishedAt: string, unique: number } }>}
 */
export async function fetchAllWatchLaterEntries(opts = {}) {
  const quiet = !!opts.quiet;
  const playlistId = opts.playlistId || 'WL';
  const throttleMs = clampInt(opts.throttleMs, 50, 0, 10000);
  const logMsg = opts.log || (() => {});
  const context = getClientContext();
  /** @type {import('../shared/csv.js').PlaylistEntry[]} */
  const entries = [];
  const seenKeys = new Set();
  const seenTokens = new Set();
  /** @param {import('../shared/types.js').WatchLaterEntry[]} list */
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

  const startedAt = nowIso();
  const first = await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId));
  const p1 = extractEntriesAndContinuation(first);
  pushUnique(p1.entries);
  const tokenQueue = [...p1.tokens];
  let page = 1;
  if (!quiet) logMsg(t('logPage1', { count: p1.entries.length, tokens: tokenQueue.length }));

  while (tokenQueue.length > 0) {
    const token = tokenQueue.shift();
    if (!token || seenTokens.has(token)) continue;
    seenTokens.add(token);
    const p = extractEntriesAndContinuation(await youtubeiRequest('browse', { context, continuation: token }));
    const added = pushUnique(p.entries);
    for (const tok of p.tokens) {
      if (!seenTokens.has(tok)) tokenQueue.push(tok);
    }
    page += 1;
    if (!quiet) logMsg(t('logPageN', { page, count: p.entries.length, added }));
    if (throttleMs > 0 && tokenQueue.length > 0) await sleep(throttleMs);
  }

  return {
    entries,
    metadata: extractPlaylistMetadata(first),
    sortState: extractSortState(first),
    scan: { pagesFetched: page, startedAt, finishedAt: nowIso(), unique: entries.length },
  };
}

/** @param {Record<string, unknown>[]} actions @param {Record<string, unknown>} context @param {string} playlistId @param {string} errorKey @param {number} [maxAttempts=2] @returns {Promise<any>} */
export async function editPlaylist(actions, context, playlistId, errorKey, maxAttempts = 2) {
  const body = { context, playlistId, actions, ...(playlistId === 'WL' ? { params: CONFIG.WL_PARAMS } : {}) };
  const json = await youtubeiRequest('browse/edit_playlist', body, maxAttempts);
  const status = safeText(json?.status);
  if (status && status !== 'STATUS_SUCCEEDED') throw new Error(t(errorKey, { status }));
  return json;
}

/** @param {number} order @param {(msg: string) => void} logMsg @param {string} [playlistId='WL'] @returns {Promise<import('./parser.js').SortState>} */
export async function ensurePlaylistOrder(order, logMsg, playlistId = 'WL') {
  const maxAttempts = 6;
  const context = getClientContext();
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const editJson = await editPlaylist(
      [{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: order }],
      context,
      playlistId,
      'errSortApiFailed',
    );
    let st = extractSortState(editJson);
    if (st?.selectedOrder === order) return st;
    st = extractSortState(await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId)));
    if (st?.selectedOrder === order) return st;
    if (attempt < maxAttempts) {
      logMsg(`Checking sort order ${attempt}/${maxAttempts}...`);
      await sleep(350);
    }
  }
  throw new Error(t('errSortConfirmFailed', { order }));
}
