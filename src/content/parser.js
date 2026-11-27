/**
 * Pure YouTube playlist response and DOM script parsers.
 * @module content/parser
 */

import { pickTitle, safeText } from '../shared/playlist.js';

/** @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry */
/** @typedef {{ entries: PlaylistEntry[], tokens: string[] }} ParsedPageResult */
/** @typedef {{ playlistId: string, title: string, description: string, stats: string[], reportedVideoCount: number | null }} PlaylistMetadata */
/** @typedef {{ title: string, selected: boolean, playlistVideoOrder: number | null }} SortMenuItem */
/** @typedef {{ title: string, selectedTitle: string, selectedOrder: number | null, items: SortMenuItem[] }} SortState */

/**
 * Check whether the current page URL is the target playlist page.
 * @param {string} playlistId
 * @returns {boolean}
 */
export function isPlaylistTargetPage(playlistId) {
  return location.pathname === '/playlist' && new URLSearchParams(location.search).get('list') === playlistId;
}

/**
 * Determine whether an InnerTube error warrants a playlist rescan before retrying.
 * @param {unknown} err
 * @returns {boolean}
 */
export function shouldRescan(err) {
  if (!err || typeof err !== 'object') return false;
  const e = /** @type {{ status?: unknown, message?: unknown, responseText?: unknown }} */ (err);
  const status = Number(e.status || 0);
  const text = `${e.message || ''}\n${e.responseText || ''}`;
  return status === 409 || /ABORTED|something went wrong/i.test(text);
}

/**
 * Depth-first search for the first object matching `predicate`.
 * @param {unknown} root
 * @param {(node: Record<string, any>) => boolean} predicate
 * @returns {Record<string, any> | null}
 */
export function findFirstObject(root, predicate) {
  const stack = [root];
  const seen = new Set();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    const rec = /** @type {Record<string, any>} */ (node);
    if (predicate(rec)) return rec;
    if (Array.isArray(rec)) {
      for (let i = rec.length - 1; i >= 0; i -= 1) stack.push(rec[i]);
    } else {
      for (const key of Object.keys(rec)) stack.push(rec[key]);
    }
  }
  return null;
}

function tokenFromContinuationItem(item) {
  return (
    item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
    item?.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token ||
    null
  );
}

function percentFromOverlays(r) {
  for (const ov of r?.thumbnailOverlays || []) {
    const pb = ov?.thumbnailOverlayProgressBarRenderer;
    if (pb && typeof pb.percent === 'number') return Math.max(0, Math.min(100, pb.percent));
    if (ov?.thumbnailOverlayTimeStatusRenderer?.style === 'WATCHED') return 100;
  }
  let found = null;
  (function walk(n) {
    if (!n || typeof n !== 'object' || found !== null) return;
    if (typeof n.percentDurationWatched === 'number') {
      found = Math.max(0, Math.min(100, n.percentDurationWatched));
      return;
    }
    for (const key of Object.keys(n)) walk(n[key]);
  })(r);
  return found;
}

function setVideoIdFromRenderer(r) {
  for (const item of r?.menu?.menuRenderer?.items || []) {
    const actions = item?.menuServiceItemRenderer?.serviceEndpoint?.playlistEditEndpoint?.actions;
    if (!Array.isArray(actions)) continue;
    for (const a of actions) {
      if (a?.action === 'ACTION_REMOVE_VIDEO' && typeof a.setVideoId === 'string' && a.setVideoId) {
        return a.setVideoId;
      }
    }
  }
  return null;
}

function entryFromLockup(node) {
  const out = {
    videoId: null,
    setVideoId: null,
    title: '',
    channelName: '',
    lengthText: '',
    publishedTimeText: '',
    percentWatched: null,
    thumbnailUrl: null,
  };
  const seen = new Set();
  (function walk(n) {
    if (!n || typeof n !== 'object' || seen.has(n)) return;
    seen.add(n);
    if (typeof n.videoId === 'string' && !out.videoId) out.videoId = n.videoId;
    if (typeof n.contentId === 'string' && !out.videoId) out.videoId = n.contentId;
    if (!out.setVideoId && n.action === 'ACTION_REMOVE_VIDEO' && typeof n.setVideoId === 'string' && n.setVideoId) {
      out.setVideoId = n.setVideoId;
    }
    if (!out.title && n.title) out.title = pickTitle(n.title);
    if (!out.channelName && n.shortBylineText && Array.isArray(n.shortBylineText.runs)) {
      out.channelName = safeText(n.shortBylineText.runs.map((x) => x?.text || '').join(''));
    }
    if (out.percentWatched === null) {
      if (typeof n.percentDurationWatched === 'number') {
        out.percentWatched = Math.max(0, Math.min(100, n.percentDurationWatched));
      } else if (typeof n.thumbnailOverlayProgressBarRenderer?.percent === 'number') {
        out.percentWatched = Math.max(0, Math.min(100, n.thumbnailOverlayProgressBarRenderer.percent));
      } else if (n.thumbnailOverlayTimeStatusRenderer?.style === 'WATCHED') {
        out.percentWatched = 100;
      }
    }
    const vals = Array.isArray(n) ? n : Object.values(n);
    for (const v of vals) walk(v);
  })(node);
  if (!out.videoId) return null;
  return { ...out, setVideoId: out.setVideoId || null, channelId: '' };
}

/**
 * Extract playlist entries and continuation tokens from a YouTube browse/initialData payload.
 * @param {unknown} json
 * @returns {ParsedPageResult}
 */
export function extractEntriesAndContinuation(json) {
  /** @type {PlaylistEntry[]} */
  const entries = [];
  /** @type {string[]} */
  const tokens = [];
  const seenTokens = new Set();
  const seenNodes = new Set();

  const pushToken = (token) => {
    if (typeof token !== 'string' || !token || seenTokens.has(token)) return;
    seenTokens.add(token);
    tokens.push(token);
  };

  const pushEntryFromRenderer = (r) => {
    if (!r || typeof r.videoId !== 'string') return;
    const thumbs = r.thumbnail?.thumbnails || [];
    entries.push({
      videoId: r.videoId,
      setVideoId: setVideoIdFromRenderer(r),
      title: pickTitle(r.title),
      channelName: safeText((r.shortBylineText?.runs || []).map((x) => x?.text || '').join('')),
      channelId:
        (r.shortBylineText?.runs || []).find((x) => x?.navigationEndpoint?.browseEndpoint?.browseId)?.navigationEndpoint
          ?.browseEndpoint?.browseId || '',
      publishedTimeText: pickTitle(r.publishedTimeText),
      lengthText:
        pickTitle(r.lengthText) ||
        pickTitle(
          (r.thumbnailOverlays || []).find((ov) => ov?.thumbnailOverlayTimeStatusRenderer)
            ?.thumbnailOverlayTimeStatusRenderer?.text,
        ),
      percentWatched: percentFromOverlays(r),
      thumbnailUrl: thumbs.length ? thumbs[thumbs.length - 1].url || null : null,
    });
  };

  const consume = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item?.playlistVideoRenderer) pushEntryFromRenderer(item.playlistVideoRenderer);
      else pushToken(tokenFromContinuationItem(item));
    }
  };

  (function visit(node) {
    if (!node || typeof node !== 'object' || seenNodes.has(node)) return;
    seenNodes.add(node);
    const rec = /** @type {Record<string, any>} */ (node);
    if (rec.playlistVideoListRenderer && typeof rec.playlistVideoListRenderer === 'object') {
      consume(rec.playlistVideoListRenderer.contents);
      pushToken(rec.playlistVideoListRenderer?.continuations?.[0]?.nextContinuationData?.continuation);
    }
    if (rec.appendContinuationItemsAction && typeof rec.appendContinuationItemsAction === 'object') {
      consume(rec.appendContinuationItemsAction.continuationItems);
    }
    if (rec.reloadContinuationItemsCommand && typeof rec.reloadContinuationItemsCommand === 'object') {
      consume(rec.reloadContinuationItemsCommand.continuationItems);
    }
    if (rec.lockupViewModel && typeof rec.lockupViewModel === 'object') {
      const e = entryFromLockup(rec.lockupViewModel);
      if (e) entries.push(e);
    }
    pushToken(rec?.nextContinuationData?.continuation);
    pushToken(rec?.continuationCommand?.token);
    const vals = Array.isArray(rec) ? rec : Object.values(rec);
    for (const v of vals) visit(v);
  })(json);

  return { entries, tokens };
}

/**
 * Extract a JSON object assigned to `varName` inside a `<script>` text block.
 * @param {string} text
 * @param {string} varName
 * @returns {Record<string, any> | null}
 */
export function extractJsonFromScriptText(text, varName) {
  const markers = [`var ${varName} = `, `window.${varName} = `, `self.${varName} = `, `${varName} = `];
  for (const marker of markers) {
    const i = text.indexOf(marker);
    if (i < 0) continue;
    const start = i + marker.length;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = start; j < text.length; j += 1) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, j + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

/**
 * Read `ytInitialData` from inline `<script>` elements in the current DOM.
 * @returns {Record<string, any> | null}
 */
export function readInitialDataFromDom() {
  if (typeof document === 'undefined') return null;
  let best = null;
  let bestSize = 0;
  for (const s of document.querySelectorAll('script')) {
    const t = s.textContent || '';
    if (t.indexOf('var ytInitialData = ') < 0) continue;
    const data = extractJsonFromScriptText(t, 'ytInitialData');
    if (data) {
      const size = JSON.stringify(data).length;
      if (size > bestSize) {
        best = data;
        bestSize = size;
      }
    }
  }
  return best;
}

/**
 * Extract playlist metadata (ID, title, description, stats, video count).
 * @param {unknown} json
 * @returns {PlaylistMetadata}
 */
export function extractPlaylistMetadata(json) {
  const rec = /** @type {Record<string, any>} */ (json || {});
  const metadataRenderer = rec?.metadata?.playlistMetadataRenderer || {};
  const primary =
    findFirstObject(json, (n) => n && typeof n.playlistSidebarPrimaryInfoRenderer === 'object')
      ?.playlistSidebarPrimaryInfoRenderer || {};
  const stats = (primary.stats || []).map((s) => pickTitle(s)).filter(Boolean);
  let reportedVideoCount = null;
  for (const stat of stats) {
    if (/video|\u52d5\u753b/i.test(stat)) {
      const digits = String(stat).replace(/[^\d]/g, '');
      if (digits) {
        reportedVideoCount = Number(digits);
        break;
      }
    }
  }
  return {
    playlistId: metadataRenderer.playlistId || 'WL',
    title: safeText(metadataRenderer.title || ''),
    description: safeText(metadataRenderer.description || ''),
    stats,
    reportedVideoCount,
  };
}

/**
 * Extract the playlist sort menu state from a browse response.
 * @param {unknown} json
 * @returns {SortState | null}
 */
export function extractSortState(json) {
  const node = findFirstObject(
    json,
    (n) =>
      n && typeof n.sortFilterSubMenuRenderer === 'object' && Array.isArray(n.sortFilterSubMenuRenderer.subMenuItems),
  );
  if (!node) return null;
  const subMenu = node.sortFilterSubMenuRenderer;
  const items = (subMenu.subMenuItems || []).map((item) => {
    const action = (item?.serviceEndpoint?.playlistEditEndpoint?.actions || []).find(
      (a) => a?.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER',
    );
    const parsed = Number(action?.playlistVideoOrder);
    return {
      title: safeText(item?.title || ''),
      selected: !!item?.selected,
      playlistVideoOrder: Number.isFinite(parsed) ? parsed : null,
    };
  });
  const selectedItem = items.find((item) => item.selected) || null;
  return {
    title: safeText(subMenu.title || ''),
    selectedTitle: selectedItem?.title || '',
    selectedOrder: selectedItem?.playlistVideoOrder ?? null,
    items,
  };
}

/**
 * Build the InnerTube edit action payload to remove a playlist entry.
 * @param {PlaylistEntry} entry
 * @returns {{ action: 'ACTION_REMOVE_VIDEO', setVideoId: string } | { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId: string }}
 */
export function buildRemovalAction(entry) {
  // videoId identifies a video; setVideoId identifies its playlist occurrence.
  return entry.setVideoId && entry.setVideoId !== entry.videoId
    ? { action: 'ACTION_REMOVE_VIDEO', setVideoId: entry.setVideoId }
    : { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId: entry.videoId };
}
