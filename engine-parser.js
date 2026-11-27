(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  const CONFIG = {
    WL_PARAMS: 'CAFAAQ%3D%3D',
    ORDER_OLDEST: 2,
    VERSION: '1.0.0',
  };

  const DEFAULT_SETTINGS = {
    batchSize: 10,
    throttleMs: 300,
    scanThrottleMs: 50,
    retryDelayMs: 800,
    maxRetries: 3,
    autoDelPercent: 0,
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowIso = () => new Date().toISOString();

  function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    const f = Math.floor(n);
    if (f < min) return min;
    if (f > max) return max;
    return f;
  }

  function safeText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function pickTitle(value) {
    if (!value || typeof value !== 'object') return '';
    if (typeof value.simpleText === 'string') return safeText(value.simpleText);
    if (Array.isArray(value.runs)) return safeText(value.runs.map((r) => r?.text || '').join(''));
    if (typeof value.content === 'string') return safeText(value.content);
    if (typeof value.text === 'string') return safeText(value.text);
    return '';
  }

  function parseLenSec(text) {
    if (typeof text !== 'string') return null;
    const m = text.trim().match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2})$/);
    if (!m) return null;
    return (Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3]);
  }

  function isPlaylistTargetPage(playlistId) {
    return location.pathname === '/playlist' && new URLSearchParams(location.search).get('list') === playlistId;
  }

  function shouldRescan(err) {
    if (!err) return false;
    const status = Number(err.status || 0);
    const text = `${err.message || ''}\n${err.responseText || ''}`;
    return status === 409 || /ABORTED|something went wrong/i.test(text);
  }

  function findFirstObject(root, predicate) {
    const stack = [root];
    const seen = new Set();
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (seen.has(node)) continue;
      seen.add(node);
      if (predicate(node)) return node;
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i -= 1) stack.push(node[i]);
      } else {
        for (const key of Object.keys(node)) stack.push(node[key]);
      }
    }
    return null;
  }

  function extractEntriesAndContinuation(json) {
    const entries = [];
    const tokens = [];
    const seenTokens = new Set();
    const seenNodes = new Set();

    function pushToken(token) {
      if (typeof token !== 'string' || !token || seenTokens.has(token)) return;
      seenTokens.add(token);
      tokens.push(token);
    }

    function tokenFromContinuationItem(item) {
      return (
        item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
        item?.continuationItemRenderer?.button?.buttonRenderer?.command?.continuationCommand?.token ||
        null
      );
    }

    function percentFromOverlays(r) {
      const overlays = r?.thumbnailOverlays || [];
      for (const ov of overlays) {
        const pb = ov?.thumbnailOverlayProgressBarRenderer;
        if (pb && typeof pb.percent === 'number') return Math.max(0, Math.min(100, pb.percent));
        const ts = ov?.thumbnailOverlayTimeStatusRenderer;
        if (ts && ts.style === 'WATCHED') return 100;
      }
      // Current shape: percentDurationWatched is playback progress (resume playback overlay)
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
      const menuItems = r?.menu?.menuRenderer?.items || [];
      for (const item of menuItems) {
        const actions = item?.menuServiceItemRenderer?.serviceEndpoint?.playlistEditEndpoint?.actions;
        if (!Array.isArray(actions)) continue;
        for (const a of actions) {
          if (a?.action === 'ACTION_REMOVE_VIDEO') {
            if (typeof a.setVideoId === 'string' && a.setVideoId) return a.setVideoId;
          }
        }
      }
      return null;
    }

    function pushEntryFromRenderer(r) {
      if (!r || typeof r.videoId !== 'string') return;
      const thumbs = r.thumbnail?.thumbnails || [];
      entries.push({
        videoId: r.videoId,
        setVideoId: setVideoIdFromRenderer(r),
        title: pickTitle(r.title),
        channelName: safeText((r.shortBylineText?.runs || []).map((x) => x?.text || '').join('')),
        channelId:
          (r.shortBylineText?.runs || [])
            .find((x) => x?.navigationEndpoint?.browseEndpoint?.browseId)
            ?.navigationEndpoint?.browseEndpoint?.browseId || '',
        publishedTimeText: pickTitle(r.publishedTimeText),
        lengthText:
          pickTitle(r.lengthText) ||
          pickTitle((r.thumbnailOverlays || []).find((ov) => ov?.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer?.text),
        percentWatched: percentFromOverlays(r),
        thumbnailUrl: thumbs.length ? thumbs[thumbs.length - 1].url || null : null,
      });
    }

    function entryFromLockup(node) {
      const out = { videoId: null, setVideoId: null, title: '', channelName: '', lengthText: '', publishedTimeText: '', percentWatched: null, thumbnailUrl: null };
      const seen = new Set();
      (function walk(n) {
        if (!n || typeof n !== 'object') return;
        if (seen.has(n)) return;
        seen.add(n);
        if (typeof n.videoId === 'string' && !out.videoId) out.videoId = n.videoId;
        // Current lockup shape uses contentId as the video ID
        if (typeof n.contentId === 'string' && !out.videoId) out.videoId = n.contentId;
        if (!out.setVideoId) {
          if (n.action === 'ACTION_REMOVE_VIDEO') {
            if (typeof n.setVideoId === 'string' && n.setVideoId) out.setVideoId = n.setVideoId;
          }
        }
        if (!out.title && n.title) out.title = pickTitle(n.title);
        if (!out.channelName && n.shortBylineText && Array.isArray(n.shortBylineText.runs)) {
          out.channelName = safeText(n.shortBylineText.runs.map((x) => x?.text || '').join(''));
        }
        if (out.percentWatched === null) {
          if (typeof n.percentDurationWatched === 'number') out.percentWatched = Math.max(0, Math.min(100, n.percentDurationWatched));
          else {
            const pb = n.thumbnailOverlayProgressBarRenderer;
            if (pb && typeof pb.percent === 'number') out.percentWatched = Math.max(0, Math.min(100, pb.percent));
            else if (n.thumbnailOverlayTimeStatusRenderer?.style === 'WATCHED') out.percentWatched = 100;
          }
        }
        if (Array.isArray(n)) {
          for (const item of n) walk(item);
        } else {
          for (const key of Object.keys(n)) walk(n[key]);
        }
      })(node);
      if (!out.videoId) return null;
      return {
        videoId: out.videoId,
        setVideoId: out.setVideoId || null,
        title: out.title,
        channelName: out.channelName,
        channelId: '',
        publishedTimeText: out.publishedTimeText,
        lengthText: out.lengthText,
        percentWatched: out.percentWatched,
        thumbnailUrl: out.thumbnailUrl,
      };
    }

    function consume(items) {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (item?.playlistVideoRenderer) {
          pushEntryFromRenderer(item.playlistVideoRenderer);
          continue;
        }
        const t = tokenFromContinuationItem(item);
        if (t) pushToken(t);
      }
    }

    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (seenNodes.has(node)) return;
      seenNodes.add(node);

      if (node.playlistVideoListRenderer && typeof node.playlistVideoListRenderer === 'object') {
        consume(node.playlistVideoListRenderer.contents);
        const token = node.playlistVideoListRenderer?.continuations?.[0]?.nextContinuationData?.continuation;
        pushToken(token);
      }

      if (node.appendContinuationItemsAction && typeof node.appendContinuationItemsAction === 'object') {
        consume(node.appendContinuationItemsAction.continuationItems);
      }

      if (node.reloadContinuationItemsCommand && typeof node.reloadContinuationItemsCommand === 'object') {
        consume(node.reloadContinuationItemsCommand.continuationItems);
      }

      if (node.lockupViewModel && typeof node.lockupViewModel === 'object') {
        const e = entryFromLockup(node.lockupViewModel);
        if (e) entries.push(e);
      }

      pushToken(node?.nextContinuationData?.continuation);
      pushToken(node?.continuationCommand?.token);

      if (Array.isArray(node)) {
        for (const item of node) visit(item);
      } else {
        for (const key of Object.keys(node)) visit(node[key]);
      }
    }

    visit(json);
    return { entries, tokens };
  }

  // Parse ytInitialData from <script> tags in the page.
  // Allows reading the latest DOM data without reloading the page.
  function extractJsonFromScriptText(t, varName) {
    const markers = [`var ${varName} = `, `window.${varName} = `, `self.${varName} = `, `${varName} = `];
    for (const marker of markers) {
      const i = t.indexOf(marker);
      if (i < 0) continue;
      const start = i + marker.length;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let j = start; j < t.length; j += 1) {
        const c = t[j];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
        } else if (c === '"') inStr = true;
        else if (c === '{') depth += 1;
        else if (c === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(t.slice(start, j + 1));
            } catch {
              break;
            }
          }
        }
      }
    }
    return null;
  }

  function readInitialDataFromDom() {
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

  function extractPlaylistMetadata(json) {
    const metadataRenderer = json?.metadata?.playlistMetadataRenderer || {};
    const primary = findFirstObject(json, (n) => n && typeof n.playlistSidebarPrimaryInfoRenderer === 'object')?.playlistSidebarPrimaryInfoRenderer || {};
    const stats = (primary.stats || []).map((s) => pickTitle(s)).filter(Boolean);
    let reportedVideoCount = null;
    for (const stat of stats) {
      if (/video|動画/i.test(stat)) { // i18n-ignore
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

  function extractSortState(json) {
    const node = findFirstObject(json, (n) => n && typeof n.sortFilterSubMenuRenderer === 'object' && Array.isArray(n.sortFilterSubMenuRenderer.subMenuItems));
    if (!node) return null;
    const subMenu = node.sortFilterSubMenuRenderer;
    const items = (subMenu.subMenuItems || []).map((item) => {
      const action = (item?.serviceEndpoint?.playlistEditEndpoint?.actions || []).find((a) => a?.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER');
      const raw = action?.playlistVideoOrder;
      const parsed = Number(raw);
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

  function buildRemovalAction(entry) {
    // videoId identifies a video; setVideoId identifies its playlist occurrence.
    // Older cached entries may contain the videoId in both fields.
    return entry.setVideoId && entry.setVideoId !== entry.videoId
      ? { action: 'ACTION_REMOVE_VIDEO', setVideoId: entry.setVideoId }
      : { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId: entry.videoId };
  }

  function filterEntries(entries, f) {
    const maxLenSec = f.maxLenMin > 0 ? f.maxLenMin * 60 : null;
    const threshold = f.autoDelPercent > 0 ? f.autoDelPercent / 100 : 0.9;
    const q = String(f.query || '').trim().toLowerCase();
    const channel = f.channel ? String(f.channel).trim() : '';
    return entries.filter((e) => {
      if (f.filter === 'unwatched') {
        const p = e.percentWatched;
        if (p !== null && p > 0) return false;
      } else if (f.filter === 'watched') {
        if (!(e.percentWatched !== null && e.percentWatched >= threshold * 100)) return false;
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

  function computeStats(entries, autoDelPercent = 100) {
    const threshold = autoDelPercent > 0 ? autoDelPercent / 100 : 0.9;
    let unwatched = 0;
    let watched = 0;
    for (const e of entries) {
      const p = e.percentWatched;
      if (p === null || p === 0) unwatched += 1;
      else if (p >= threshold * 100) watched += 1;
    }
    return { total: entries.length, unwatched, watched };
  }

  function buildExportPayload(args) {
    return {
      version: CONFIG.VERSION,
      exportedAt: nowIso(),
      playlistId: 'WL',
      note: WLM.t ? WLM.t('exportNote') : 'Pre-deletion inventory. Cannot be imported back to the playlist.',
      metadata: args.metadata || null,
      sortState: args.sortState || null,
      scan: args.scan || null,
      entries: args.entries || [],
    };
  }

  Object.assign(WLM, {
    CONFIG,
    DEFAULT_SETTINGS,
    sleep,
    nowIso,
    clampInt,
    safeText,
    pickTitle,
    parseLenSec,
    isPlaylistTargetPage,
    shouldRescan,
    findFirstObject,
    extractEntriesAndContinuation,
    extractJsonFromScriptText,
    readInitialDataFromDom,
    extractPlaylistMetadata,
    extractSortState,
    buildRemovalAction,
    filterEntries,
    computeStats,
    buildExportPayload,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WLM;
  }
})();
