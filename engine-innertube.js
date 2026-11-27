(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  let lifted = null;
  let htmlProvided = false;

  function setLifted(data) {
    if (data && typeof data === 'object') lifted = data;
  }

  function getLifted() {
    return lifted;
  }

  function isHtmlProvided() {
    return htmlProvided;
  }

  function getPlaylistBrowseParamsFromInitialData(playlistId = 'WL') {
    // If lifted is missing (lift failed), parse directly from <script> tags in the page
    const root = (lifted && lifted.ytInitialData) || (typeof WLM.readInitialDataFromDom === 'function' ? WLM.readInitialDataFromDom() : null);
    if (!root || typeof root !== 'object') return null;
    const targetBrowseId = `VL${playlistId}`;
    let found = null;
    const seen = new Set();
    (function visit(node) {
      if (found || !node || typeof node !== 'object') return;
      if (seen.has(node)) return;
      seen.add(node);
      const endpoint = node?.browseEndpoint;
      if (endpoint?.browseId === targetBrowseId && typeof endpoint?.params === 'string' && endpoint.params) {
        found = endpoint.params;
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
      } else {
        for (const key of Object.keys(node)) visit(node[key]);
      }
    })(root);
    return found;
  }

  // ytcfg is stored nested inside payload ({ ytcfg: {...} }), so read from there.
  function pickYtcfgValue(source, key) {
    const cfg = source && typeof source === 'object' ? source.ytcfg : null;
    return cfg && typeof cfg === 'object' ? cfg[key] : undefined;
  }

  function getYtcfgValue(key) {
    return pickYtcfgValue(lifted, key);
  }

  // Multi-account support: specify which account's Watch Later to operate on.
  // Returns undefined when unavailable so X-Goog-AuthUser is omitted (default behavior).
  function getSessionIndex() {
    const value = getYtcfgValue('SESSION_INDEX');
    if (value === undefined || value === null || value === '') return undefined;
    return String(value);
  }

  function getApiKey() {
    const key = getYtcfgValue('INNERTUBE_API_KEY');
    if (key && typeof key === 'string') return key;
    return '';
  }

  async function fetchPageConfig() {
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      if (!res.ok) return null;
      const html = await res.text();
      const cfg = {};
      const key = html.match(/"INNERTUBE_API_KEY":"([^"]{10,})"/);
      if (key) cfg.INNERTUBE_API_KEY = key[1];
      const cv = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]{10,})"/);
      if (cv) cfg.INNERTUBE_CLIENT_VERSION = cv[1];
      const vd = html.match(/"VISITOR_DATA":"([^"]{10,})"/);
      if (vd) cfg.VISITOR_DATA = vd[1];
      return Object.keys(cfg).length > 0 ? cfg : null;
    } catch {
      return null;
    }
  }

  async function ensureLifted(timeoutMs = 2500) {
    if (lifted && (lifted.ytcfg || lifted.ytInitialData)) return;
    if (typeof window !== 'undefined') window.postMessage({ source: 'wlm-request' }, '*');
    const htmlPromise = typeof window !== 'undefined' ? fetchPageConfig() : Promise.resolve(null);
    const start = Date.now();
    await new Promise((resolve) => {
      const poll = () => {
        if ((lifted && (lifted.ytcfg || lifted.ytInitialData)) || Date.now() - start > timeoutMs) resolve();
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

  function getClientContext() {
    const ctx = {
      client: {
        clientName: 'WEB',
        clientVersion: typeof getYtcfgValue('INNERTUBE_CLIENT_VERSION') === 'string' ? getYtcfgValue('INNERTUBE_CLIENT_VERSION') : '2.20260101.00.00',
        hl: getYtcfgValue('HL') || 'ja',
        gl: getYtcfgValue('GL') || 'JP',
      },
    };
    if (typeof getYtcfgValue('VISITOR_DATA') === 'string') ctx.client.visitorData = getYtcfgValue('VISITOR_DATA');
    return ctx;
  }

  function getCookie(name) {
    const parts = document.cookie.split(';').map((x) => x.trim());
    const key = `${name}=`;
    for (const part of parts) {
      if (part.startsWith(key)) return decodeURIComponent(part.slice(key.length));
    }
    return '';
  }

  async function sha1Hex(input) {
    const data = new TextEncoder().encode(input);
    const buffer = await crypto.subtle.digest('SHA-1', data);
    return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Use SAPISIDHASH only when SAPISID exists; otherwise use 1P/3P cookies
  // with their corresponding labels (SAPISID1PHASH / SAPISID3PHASH).
  function selectAuthSecrets(getCookieFn) {
    const sapisid = getCookieFn('SAPISID');
    if (sapisid) return [{ label: 'SAPISIDHASH', secret: sapisid }];
    const selections = [];
    const one = getCookieFn('__Secure-1PAPISID');
    if (one) selections.push({ label: 'SAPISID1PHASH', secret: one });
    const three = getCookieFn('__Secure-3PAPISID');
    if (three) selections.push({ label: 'SAPISID3PHASH', secret: three });
    return selections;
  }

  async function buildAuthHeader(origin) {
    const selections = selectAuthSecrets(getCookie);
    if (selections.length === 0) throw new Error(WLM.t('errNoSapisid'));
    const now = Math.floor(Date.now() / 1000);
    const tokens = [];
    for (const sel of selections) {
      const hash = await sha1Hex(`${now} ${sel.secret} ${origin}`);
      tokens.push(`${sel.label} ${now}_${hash}`);
    }
    return tokens.join(' ');
  }

  function buildRequestHeaders({ origin, clientVersion, auth, authUser }) {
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

  async function youtubeiRequest(path, body, maxAttempts = 2) {
    const origin = location.origin;
    const apiKey = getApiKey();
    const auth = await buildAuthHeader(origin);
    const clientVersion = getYtcfgValue('INNERTUBE_CLIENT_VERSION') || '2.20260101.00.00';
    const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const res = await fetch(`${origin}/youtubei/v1/${path}?prettyPrint=false${keyParam}`, {
          method: 'POST',
          credentials: 'include',
          headers: buildRequestHeaders({
            origin,
            clientVersion,
            auth,
            authUser: getSessionIndex(),
          }),
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const txt = await res.text();
          const err = new Error(WLM.t('errYoutubeiFailed', { path, status: res.status, text: txt.slice(0, 300) }));
          err.status = res.status;
          err.responseText = txt;
          throw err;
        }
        return res.json();
      } catch (err) {
        lastErr = err;
        if (attempt + 1 < maxAttempts) await WLM.sleep(500);
      }
    }
    throw lastErr;
  }

  function buildPlaylistBrowseBody(context, playlistId = 'WL') {
    const body = { context, browseId: `VL${playlistId}` };
    const params = getPlaylistBrowseParamsFromInitialData(playlistId);
    if (params) body.params = params;
    return body;
  }

  async function fetchAllWatchLaterEntries(opts = {}) {
    const quiet = !!opts.quiet;
    const playlistId = opts.playlistId || 'WL';
    const throttleMs = WLM.clampInt(opts.throttleMs, 50, 0, 10000);
    const logMsg = opts.log || (() => {});
    const context = getClientContext();
    const entries = [];
    const seenKeys = new Set();
    const seenTokens = new Set();
    let page = 0;

    const first = await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId));
    const p1 = WLM.extractEntriesAndContinuation(first);
    const firstMeta = WLM.extractPlaylistMetadata(first);
    const firstSort = WLM.extractSortState(first);
    for (const e of p1.entries) {
      const key = e.setVideoId || e.videoId;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        entries.push(e);
      }
    }
    const tokenQueue = [...p1.tokens];
    page = 1;
    if (!quiet) logMsg(WLM.t('logPage1', { count: p1.entries.length, tokens: tokenQueue.length }));

    while (tokenQueue.length > 0) {
      const token = tokenQueue.shift();
      if (seenTokens.has(token)) continue;
      seenTokens.add(token);
      const json = await youtubeiRequest('browse', { context, continuation: token });
      const p = WLM.extractEntriesAndContinuation(json);
      let added = 0;
      for (const e of p.entries) {
        const key = e.setVideoId || e.videoId;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          entries.push(e);
          added += 1;
        }
      }
      for (const t of p.tokens) {
        if (!seenTokens.has(t)) tokenQueue.push(t);
      }
      page += 1;
      if (!quiet) logMsg(WLM.t('logPageN', { page, count: p.entries.length, added }));
      if (throttleMs > 0 && tokenQueue.length > 0) await WLM.sleep(throttleMs);
    }

    return {
      entries,
      metadata: firstMeta,
      sortState: firstSort,
      scan: { pagesFetched: page, startedAt: WLM.nowIso(), finishedAt: WLM.nowIso(), unique: entries.length },
    };
  }

  async function removeBatchApi(batchEntries, context, playlistId = 'WL') {
    const actions = batchEntries.map(WLM.buildRemovalAction);
    const json = await youtubeiRequest('browse/edit_playlist', {
      context,
      playlistId,
      actions,
      ...(playlistId === 'WL' ? { params: WLM.CONFIG.WL_PARAMS } : {}),
    }, 1);
    const status = WLM.safeText(json?.status);
    if (status && status !== 'STATUS_SUCCEEDED') throw new Error(WLM.t('errRemoveApiFailed', { status }));
    return json;
  }

  async function addVideoToWatchLater(videoId, context, playlistId = 'WL') {
    const json = await youtubeiRequest('browse/edit_playlist', {
      context,
      playlistId,
      actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: videoId }],
      ...(playlistId === 'WL' ? { params: WLM.CONFIG.WL_PARAMS } : {}),
    });
    const status = WLM.safeText(json?.status);
    if (status && status !== 'STATUS_SUCCEEDED') throw new Error(WLM.t('errAddApiFailed', { status }));
    return json;
  }

  async function setPlaylistOrder(order, context, playlistId = 'WL') {
    const json = await youtubeiRequest('browse/edit_playlist', {
      context,
      playlistId,
      actions: [{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: order }],
      ...(playlistId === 'WL' ? { params: WLM.CONFIG.WL_PARAMS } : {}),
    });
    const status = WLM.safeText(json?.status);
    if (status && status !== 'STATUS_SUCCEEDED') throw new Error(WLM.t('errSortApiFailed', { status }));
    return json;
  }

  async function ensurePlaylistOrder(order, logMsg, playlistId = 'WL') {
    const maxAttempts = 6;
    const pollMs = 350;
    const context = getClientContext();
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const editJson = await setPlaylistOrder(order, context, playlistId);
      let st = WLM.extractSortState(editJson);
      if (st?.selectedOrder === order) return st;
      const browseJson = await youtubeiRequest('browse', buildPlaylistBrowseBody(context, playlistId));
      st = WLM.extractSortState(browseJson);
      if (st?.selectedOrder === order) return st;
      if (attempt < maxAttempts) {
        logMsg(`Checking sort order ${attempt}/${maxAttempts}...`);
        await WLM.sleep(pollMs);
      }
    }
    throw new Error(WLM.t('errSortConfirmFailed', { order }));
  }

  Object.assign(WLM, {
    setLifted,
    getLifted,
    isHtmlProvided,
    pickYtcfgValue,
    getYtcfgValue,
    getSessionIndex,
    ensureLifted,
    getClientContext,
    selectAuthSecrets,
    buildRequestHeaders,
    buildPlaylistBrowseBody,
    fetchAllWatchLaterEntries,
    removeBatchApi,
    addVideoToWatchLater,
    setPlaylistOrder,
    ensurePlaylistOrder,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WLM;
  }
})();
