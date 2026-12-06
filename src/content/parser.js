/**
 * Pure YouTube playlist response and DOM script parsers.
 * @module content/parser
 */

import { pickTitle, safeText } from '../shared/playlist.js';

/** @typedef {import('../shared/types.js').WatchLaterEntry} PlaylistEntry */
/** @typedef {import('../shared/types.js').PlaylistMetadata} PlaylistMetadata */
/** @typedef {import('../shared/types.js').SortMenuItem} SortMenuItem */
/** @typedef {import('../shared/types.js').SortState} SortState */
/** @typedef {{ entries: PlaylistEntry[], tokens: string[] }} ParsedPageResult */
/** @typedef {{ text?: string, navigationEndpoint?: { browseEndpoint?: { browseId?: string } } }} YtTextRun */
/** @typedef {{ thumbnailOverlayProgressBarRenderer?: { percent?: number }, thumbnailOverlayTimeStatusRenderer?: { style?: string, text?: unknown } }} YtOverlay */
/** @typedef {Record<string, unknown>} YtNode */
/** @typedef {{ videoId: string | null, setVideoId: string | null, title: string, channelName: string, channelId: string, lengthText: string, publishedTimeText: string, percentWatched: number | null, thumbnailUrl: string | null }} LockupAccumulator */
/** @typedef {{ metadataRows?: Array<{ metadataParts?: Array<{ text?: { content?: string, commandRuns?: Array<{ onTap?: { innertubeCommand?: { browseEndpoint?: { browseId?: string } } } }> } }> }> }} LockupContentMetadata */
/** @typedef {{ image?: { sources?: Array<{ url?: string }> }, overlays?: Array<{ thumbnailBottomOverlayViewModel?: { badges?: Array<{ thumbnailBadgeViewModel?: { text?: string } }> } }> }} LockupThumbnailViewModel */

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
 * @param {(node: YtNode) => boolean} predicate
 * @returns {YtNode | null}
 */
export function findFirstObject(root, predicate) {
  const stack = [root];
  const seen = new Set();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    const rec = /** @type {YtNode} */ (node);
    if (predicate(rec)) return rec;
    if (Array.isArray(rec)) {
      for (let i = rec.length - 1; i >= 0; i -= 1) stack.push(rec[i]);
    } else {
      for (const key of Object.keys(rec)) stack.push(rec[key]);
    }
  }
  return null;
}

/**
 * @param {unknown} item
 * @returns {string | null}
 */
function tokenFromContinuationItem(item) {
  const r =
    /** @type {{ continuationItemRenderer?: { continuationEndpoint?: { continuationCommand?: { token?: string } }, button?: { buttonRenderer?: { command?: { continuationCommand?: { token?: string } } } } }, continuationItemViewModel?: { continuationCommand?: { innertubeCommand?: { continuationCommand?: { token?: string } } } } } | null | undefined} */ (
      item
    );
  return (
    r?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
    r?.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token ||
    r?.continuationItemViewModel?.continuationCommand?.innertubeCommand?.continuationCommand?.token ||
    null
  );
}

/**
 * @param {{ thumbnailOverlays?: YtOverlay[] } & YtNode} r
 * @returns {number | null}
 */
function percentFromOverlays(r) {
  for (const ov of r?.thumbnailOverlays || []) {
    const pb = ov?.thumbnailOverlayProgressBarRenderer;
    if (pb && typeof pb.percent === 'number') return Math.max(0, Math.min(100, pb.percent));
    if (ov?.thumbnailOverlayTimeStatusRenderer?.style === 'WATCHED') return 100;
  }
  /** @type {number | null} */
  let found = null;
  /** @param {unknown} n */
  function walk(n) {
    if (!n || typeof n !== 'object' || found !== null) return;
    const rec = /** @type {YtNode} */ (n);
    if (typeof rec.percentDurationWatched === 'number') {
      found = Math.max(0, Math.min(100, rec.percentDurationWatched));
      return;
    }
    for (const key of Object.keys(rec)) walk(rec[key]);
  }
  walk(r);
  return found;
}

/**
 * @param {{ menu?: { menuRenderer?: { items?: Array<{ menuServiceItemRenderer?: { serviceEndpoint?: { playlistEditEndpoint?: { actions?: Array<{ action?: string, setVideoId?: string }> } } } }> } } }} r
 * @returns {string | null}
 */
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

/**
 * Populate watched-percentage fields on a lockup accumulator if not yet set.
 * @param {YtNode} rec
 * @param {{ percentWatched: number | null }} out
 */
function applyLockupPercentWatched(rec, out) {
  if (out.percentWatched !== null) return;
  const pb = /** @type {{ percent?: unknown } | undefined} */ (rec.thumbnailOverlayProgressBarRenderer);
  const ts = /** @type {{ style?: unknown } | undefined} */ (rec.thumbnailOverlayTimeStatusRenderer);
  if (typeof rec.percentDurationWatched === 'number') {
    out.percentWatched = Math.max(0, Math.min(100, rec.percentDurationWatched));
  } else if (typeof pb?.percent === 'number') {
    out.percentWatched = Math.max(0, Math.min(100, pb.percent));
  } else if (ts?.style === 'WATCHED') {
    out.percentWatched = 100;
  }
}

/**
 * Extract channel browseId from lockup metadata text commandRuns.
 * @param {{ commandRuns?: Array<{ onTap?: { innertubeCommand?: { browseEndpoint?: { browseId?: string } } } }> } | undefined} chText
 * @returns {string}
 */
function pickLockupChannelId(chText) {
  const runs = chText?.commandRuns;
  if (!Array.isArray(runs) || !runs.length) return '';
  const ep = runs[0]?.onTap?.innertubeCommand?.browseEndpoint;
  return typeof ep?.browseId === 'string' ? ep.browseId : '';
}

/**
 * Populate channel, channelId, and published time from a lockup contentMetadataViewModel.
 * @param {LockupContentMetadata} meta
 * @param {LockupAccumulator} out
 */
function applyLockupMetadata(meta, out) {
  const rows = meta?.metadataRows;
  if (!Array.isArray(rows)) return;
  const chText = rows[0]?.metadataParts?.[0]?.text;
  if (!out.channelName && chText?.content) out.channelName = safeText(chText.content);
  if (!out.channelId) out.channelId = pickLockupChannelId(chText);
  const pubPart = rows[1]?.metadataParts?.[1];
  if (!out.publishedTimeText && pubPart?.text?.content) out.publishedTimeText = safeText(pubPart.text.content);
}

/**
 * Extract the first duration badge text from lockup thumbnail overlays.
 * @param {LockupThumbnailViewModel['overlays']} overlays
 * @returns {string}
 */
function pickLockupBadgeText(overlays) {
  if (!Array.isArray(overlays)) return '';
  for (const ov of overlays) {
    const badges = ov?.thumbnailBottomOverlayViewModel?.badges;
    if (!Array.isArray(badges)) continue;
    for (const b of badges) {
      const text = b?.thumbnailBadgeViewModel?.text;
      if (typeof text === 'string' && text) return safeText(text);
    }
  }
  return '';
}

/**
 * Populate thumbnailUrl and lengthText from a lockup thumbnailViewModel.
 * @param {LockupThumbnailViewModel} tvm
 * @param {LockupAccumulator} out
 */
function applyLockupThumbnail(tvm, out) {
  const sources = tvm?.image?.sources;
  if (!out.thumbnailUrl && Array.isArray(sources) && sources.length > 0) {
    const lastUrl = sources[sources.length - 1]?.url;
    if (typeof lastUrl === 'string' && lastUrl) out.thumbnailUrl = lastUrl;
  }
  if (!out.lengthText) out.lengthText = pickLockupBadgeText(tvm?.overlays);
}

/**
 * Populate lockup entry fields from a visited object node.
 * @param {YtNode} rec
 * @param {LockupAccumulator} out
 */
function applyLockupNodeFields(rec, out) {
  if (typeof rec.videoId === 'string' && !out.videoId) out.videoId = rec.videoId;
  if (typeof rec.contentId === 'string' && !out.videoId) out.videoId = rec.contentId;
  if (!out.setVideoId && rec.action === 'ACTION_REMOVE_VIDEO' && typeof rec.setVideoId === 'string' && rec.setVideoId) {
    out.setVideoId = rec.setVideoId;
  }
  if (!out.title && rec.title) out.title = pickTitle(rec.title);
  const byline = /** @type {{ runs?: YtTextRun[] } | undefined} */ (rec.shortBylineText);
  if (!out.channelName && byline && Array.isArray(byline.runs)) {
    out.channelName = safeText(byline.runs.map((x) => x?.text || '').join(''));
  }
  if (rec.contentMetadataViewModel && typeof rec.contentMetadataViewModel === 'object') {
    applyLockupMetadata(/** @type {LockupContentMetadata} */ (rec.contentMetadataViewModel), out);
  }
  if (rec.thumbnailViewModel && typeof rec.thumbnailViewModel === 'object') {
    applyLockupThumbnail(/** @type {LockupThumbnailViewModel} */ (rec.thumbnailViewModel), out);
  }
  applyLockupPercentWatched(rec, out);
}

/**
 * @param {unknown} node
 * @returns {PlaylistEntry | null}
 */
function entryFromLockup(node) {
  /** @type {LockupAccumulator} */
  const out = {
    videoId: null,
    setVideoId: null,
    title: '',
    channelName: '',
    channelId: '',
    lengthText: '',
    publishedTimeText: '',
    percentWatched: null,
    thumbnailUrl: null,
  };
  const seen = new Set();
  /** @param {unknown} n */
  (function walk(n) {
    if (!n || typeof n !== 'object' || seen.has(n)) return;
    seen.add(n);
    const rec = /** @type {YtNode} */ (n);
    applyLockupNodeFields(rec, out);
    const vals = Array.isArray(rec) ? rec : Object.values(rec);
    for (const v of vals) walk(v);
  })(node);
  if (!out.videoId) return null;
  return { ...out, videoId: out.videoId, setVideoId: out.setVideoId || null };
}

/**
 * Build a normalized `PlaylistEntry` from a `playlistVideoRenderer` object.
 * @param {unknown} raw
 * @returns {PlaylistEntry | null}
 */
function entryFromRenderer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r =
    /** @type {{ videoId?: unknown, title?: unknown, shortBylineText?: { runs?: YtTextRun[] }, publishedTimeText?: unknown, lengthText?: unknown, thumbnailOverlays?: YtOverlay[], thumbnail?: { thumbnails?: Array<{ url?: string }> }, menu?: { menuRenderer?: { items?: Array<{ menuServiceItemRenderer?: { serviceEndpoint?: { playlistEditEndpoint?: { actions?: Array<{ action?: string, setVideoId?: string }> } } } }> } } } & YtNode} */ (
      raw
    );
  if (typeof r.videoId !== 'string') return null;
  const thumbs = r.thumbnail?.thumbnails || [];
  return {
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
  };
}

/**
 * Process playlist list/continuation/lockup container fields on a visited JSON node.
 * @param {Record<string, any>} rec
 * @param {PlaylistEntry[]} entries
 * @param {(items: unknown) => void} consume
 * @param {(token: unknown) => void} pushToken
 */
function visitPlaylistContainers(rec, entries, consume, pushToken) {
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

  /** @param {unknown} token */
  const pushToken = (token) => {
    if (typeof token !== 'string' || !token || seenTokens.has(token)) return;
    seenTokens.add(token);
    tokens.push(token);
  };

  /** @param {unknown} items */
  const consume = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item && typeof item === 'object' && 'playlistVideoRenderer' in item && item.playlistVideoRenderer) {
        const e = entryFromRenderer(item.playlistVideoRenderer);
        if (e) entries.push(e);
      } else pushToken(tokenFromContinuationItem(item));
    }
  };

  /** @param {unknown} node */
  (function visit(node) {
    if (!node || typeof node !== 'object' || seenNodes.has(node)) return;
    seenNodes.add(node);
    const rec = /** @type {Record<string, any>} */ (node);
    visitPlaylistContainers(rec, entries, consume, pushToken);
    const vals = Array.isArray(rec) ? rec : Object.values(rec);
    for (const v of vals) visit(v);
  })(json);

  return { entries, tokens };
}

/**
 * Extract a JSON object assigned to `varName` inside a `<script>` text block.
 * @param {string} text
 * @param {string} varName
 * @returns {YtNode | null}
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
 * @returns {YtNode | null}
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
  const rec =
    /** @type {{ metadata?: { playlistMetadataRenderer?: { playlistId?: string, title?: string, description?: string } } }} */ (
      json || {}
    );
  const metadataRenderer = rec?.metadata?.playlistMetadataRenderer || {};
  const primary = /** @type {{ stats?: unknown[] }} */ (
    findFirstObject(json, (n) => n && typeof n.playlistSidebarPrimaryInfoRenderer === 'object')
      ?.playlistSidebarPrimaryInfoRenderer || {}
  );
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
      n &&
      typeof n.sortFilterSubMenuRenderer === 'object' &&
      n.sortFilterSubMenuRenderer !== null &&
      Array.isArray(/** @type {{ subMenuItems?: unknown }} */ (n.sortFilterSubMenuRenderer).subMenuItems),
  );
  if (!node) return null;
  const subMenu =
    /** @type {{ title?: string, subMenuItems?: Array<{ title?: string, selected?: boolean, serviceEndpoint?: { playlistEditEndpoint?: { actions?: Array<{ action?: string, playlistVideoOrder?: unknown }> } } }> }} */ (
      node.sortFilterSubMenuRenderer
    );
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
