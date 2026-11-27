'use strict';

if (typeof importScripts === 'function') importScripts('i18n.js');
const t = (key, params) => (globalThis.__wlmI18n ? globalThis.__wlmI18n.t(key, params) : key);

// The panel is disposable. Keep playback ownership in the worker and storage.
const sessionKey = (tabId) => `wlmPlayback:${tabId}`;
const locks = new Set();
async function getSession(tabId) {
  return (await chrome.storage.local.get(sessionKey(tabId)))[sessionKey(tabId)] || null;
}
async function saveSession(tabId, session) {
  await chrome.storage.local.set({ [sessionKey(tabId)]: session });
}
// Scan result cache to skip full scan on first click.
// Partitioned per account (sessionIndex) and expired when too old.
const POOL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let poolRefreshInFlight = false;
const poolCacheKey = (playlistId, sessionIndex) => `wlmPoolCache:${playlistId}:${sessionIndex ?? 'anon'}`;
async function readPoolCache(playlistId, sessionIndex) {
  try {
    const key = poolCacheKey(playlistId, sessionIndex);
    const cached = (await chrome.storage.local.get(key))[key];
    if (!cached || !Array.isArray(cached.entries) || !cached.entries.length) return null;
    if (Date.now() - (cached.savedAt || 0) > POOL_CACHE_TTL_MS) return null;
    return cached;
  } catch { return null; }
}
async function writePoolCache(playlistId, sessionIndex, entries) {
  if (!Array.isArray(entries) || !entries.length) return;
  try {
    await chrome.storage.local.set({ [poolCacheKey(playlistId, sessionIndex)]: { entries, savedAt: Date.now() } });
  } catch { /* Non-fatal if cache write fails */ }
}
async function refreshPoolCache(tabId, playlistId, sessionIndex) {
  if (poolRefreshInFlight) return;
  poolRefreshInFlight = true;
  try {
    const response = await engineRequest(tabId, { type: 'wlm-listAll', playlistId, throttleMs: 0, quiet: true });
    await writePoolCache(playlistId, response.result?.sessionIndex ?? sessionIndex, response.result?.entries || []);
  } catch { /* Will be fetched on next bootstrap */ }
  finally { poolRefreshInFlight = false; }
}
const ENGINE_FILES = ['i18n.js', 'engine-parser.js', 'engine-innertube.js', 'engine-delete.js', 'engine-controls.js', 'engine.js'];

async function engineRequest(tabId, message) {
  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, { source: 'wlm', ...message });
  } catch (err) {
    // Never retry an uncertain deletion. Reinject only before read/control requests.
    if (message.type === 'wlm-delete') throw err;
    await chrome.scripting.executeScript({ target: { tabId }, files: ENGINE_FILES });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['extract.js'], world: 'MAIN' });
    response = await chrome.tabs.sendMessage(tabId, { source: 'wlm', ...message });
  }
  if (!response?.ok) throw new Error(response?.error || t('errYoutubeConnect'));
  return response;
}
async function playbackStarted(tabId, videoId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [videoId],
      func: function confirmYoutubePlayback(id) {
        const player = document.getElementById('movie_player');
        const video = document.querySelector('video');
        if (player?.getVideoData?.()?.video_id !== id || !video) return false;
        if (video.paused) {
          // Do not await play(): its promise may stay pending while media loads.
          video.play().catch(() => {});
          return false;
        }
        return video.readyState >= 2 && player.getPlayerState?.() === 1;
      },
    });
    return results[0]?.result === true;
  } catch { return false; } // A document can disappear while its replacement loads.
}
async function navigateVideo(tabId, url) {
  const destination = new URL(url);
  const videoId = destination.searchParams.get('v');
  if (destination.origin !== 'https://www.youtube.com' || !videoId) throw new Error(t('errInvalidVideoUrl'));
  try {
    await chrome.tabs.sendMessage(tabId, { source: 'wlm', type: 'wlm-navigationStarted' });
  } catch { /* Skip status indicator when engine is not yet responding */ }
  let clicked = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [videoId],
      func: function clickYoutubeLink(id) {
        // Use an existing YouTube endpoint with its real router data and handlers.
        const link = Array.from(document.querySelectorAll('a.yt-simple-endpoint[href]')).find((a) => {
          const target = new URL(a.href, location.href);
          return target.origin === location.origin && target.pathname === '/watch' && target.searchParams.get('v') === id;
        });
        if (!link) return false;
        link.click();
        return true;
      },
    });
    clicked = results[0]?.result === true;
  } catch { /* The current page may be loading; direct navigation still works. */ }
  if (clicked) {
    for (let i = 0; i < 4; i++) {
      if (await playbackStarted(tabId, videoId)) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  destination.searchParams.set('autoplay', '1');
  const tab = await chrome.tabs.get(tabId);
  if (tab.url === destination.href) await chrome.tabs.reload(tabId);
  else await chrome.tabs.update(tabId, { url: destination.href });
  for (let i = 0; i < 100; i++) {
    if (await playbackStarted(tabId, videoId)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(t('errPlaybackNotStarted'));
}
async function showControls(tabId, active) {
  try {
    await engineRequest(tabId, { type: 'wlm-showControls' });
    await engineRequest(tabId, { type: 'wlm-setControlsEnabled', enabled: true });
  } catch { /* A loading tab will restore its state when the engine starts. */ }
}
async function notify(tabId, session) {
  try { await chrome.runtime.sendMessage({ source: 'wlm-playback', tabId, session }); }
  catch { /* Closing the panel must not stop playback. */ }
}
async function bootstrapPlayback(tabId, previous, videoId, action) {
  const playlistId = previous?.playlistId || 'WL';
  let sessionIndex = previous?.sessionIndex;
  if (sessionIndex === undefined) {
    try { sessionIndex = (await engineRequest(tabId, { type: 'wlm-ping', playlistId })).sessionIndex ?? null; }
    catch { sessionIndex = null; }
  }
  const cached = await readPoolCache(playlistId, sessionIndex);
  let pool = cached?.entries || null;
  const fromCache = !!pool && (!videoId || pool.some((entry) => entry.videoId === videoId));
  if (fromCache) {
    refreshPoolCache(tabId, playlistId, sessionIndex); // Return cached list immediately, refresh in background.
  } else {
    const response = await engineRequest(tabId, {
      type: 'wlm-listAll', playlistId, throttleMs: 0, quiet: true,
    });
    pool = response.result?.entries || [];
    sessionIndex = response.result?.sessionIndex ?? sessionIndex;
    await writePoolCache(playlistId, sessionIndex, pool);
  }
  const queue = pool.filter((entry) => entry.videoId);
  if (!queue.length) throw new Error(t('errQueueEmpty'));
  let index = videoId ? queue.findIndex((entry) => entry.videoId === videoId) : 0;
  if (index < 0) throw new Error(t('errVideoNotInList'));
  if (!videoId && action === 'random') index = Math.floor(Math.random() * queue.length);
  const session = {
    active: true, queue, pool, index, playlistId, sessionIndex, fromCache,
    alwaysRandom: previous?.alwaysRandom || false, audit: previous?.audit || [], pending: false,
  };
  if (!videoId) {
    // Starting from a playlist/home page must never delete its first entry.
    session.navigationPending = `https://www.youtube.com/watch?v=${queue[index].videoId}`;
    session.next = { queue, index };
  }
  await saveSession(tabId, session);
  return session;
}
async function assertCurrentVideo(tabId, entry) {
  const tab = await chrome.tabs.get(tabId);
  if (new URL(tab.url).searchParams.get('v') !== entry.videoId) throw new Error(t('errVideoChanged'));
  const progress = await engineRequest(tabId, { type: 'wlm-getProgress' });
  const playing = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN',
    func: () => document.getElementById('movie_player')?.getVideoData?.()?.video_id || null });
  if (progress.result?.videoId !== entry.videoId || playing[0]?.result !== entry.videoId) {
    throw new Error(t('errWaitVideoLoad'));
  }
}
async function deleteWithRecovery(tabId, session, entry) {
  const attempt = async (target) => {
    await assertCurrentVideo(tabId, target);
    const response = await engineRequest(tabId, {
      type: 'wlm-delete', playlistId: session.playlistId, entries: [target],
      opts: { batchSize: 1, throttleMs: 0, maxRetries: 1, allowRescan: false },
    });
    if (!response.result?.deleted?.some((e) => e.videoId === target.videoId)) {
      throw new Error(response.result?.errors?.at(-1)?.message || t('errDeleteNoConfirm'));
    }
  };
  let failure;
  try { await attempt(entry); return { entry, confirmedAbsent: false }; }
  catch (err) { failure = err.message; }
  // A request may have succeeded even when its response was lost. Read back first.
  try {
    const fresh = await engineRequest(tabId, {
      type: 'wlm-listAll', playlistId: session.playlistId, throttleMs: 0, quiet: true,
    });
    const snapshot = fresh.result;
    if (!Array.isArray(snapshot?.entries) || !(snapshot.scan?.pagesFetched >= 1) ||
        (!snapshot.entries.length && !snapshot.metadata?.title)) {
      throw new Error(t('errRescanVerifyFailed'));
    }
    await assertCurrentVideo(tabId, entry);
    session.pool = snapshot.entries;
    const byVideo = new Map(snapshot.entries.map((e) => [e.videoId, e]));
    session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
    await saveSession(tabId, session);
    const matches = snapshot.entries.filter((e) => e.videoId === entry.videoId);
    if (!matches.length) return { entry, confirmedAbsent: true };
    const target = matches.find((e) => e.setVideoId && e.setVideoId === entry.setVideoId) || matches[0];
    if (matches.length > 1 && (!target.setVideoId || !matches.some((e) => e.setVideoId === entry.setVideoId))) {
      throw new Error(t('errDuplicateVideo'));
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    await attempt(target);
    return { entry: target, confirmedAbsent: false };
  } catch (err) {
    throw new Error(t('errDeleteFailedRetry', { first: failure, recheck: err.message }));
  }
}
async function playbackAction(tabId, action) {
  if (!['next', 'random', 'skip'].includes(action)) throw new Error(t('errUnknownAction'));
  if (locks.has(tabId)) throw new Error(t('errBusyWait'));
  locks.add(tabId);
  try {
    let session = await getSession(tabId);
    const tab = await chrome.tabs.get(tabId); // Fail before deleting when the tab is gone.
    const url = new URL(tab.url);
    if (url.origin !== 'https://www.youtube.com') throw new Error(t('errNotYoutubePage'));
    const videoId = url.pathname === '/watch' ? url.searchParams.get('v') : null;
    if (!session?.active || session.pending || (!session.navigationPending && videoId !== session.queue[session.index]?.videoId)) {
      session = await bootstrapPlayback(tabId, session, videoId, action);
    }
    let current = session.queue[session.index];
    if (session.navigationPending) {
      await navigateVideo(tabId, session.navigationPending);
      session.queue = session.next.queue;
      session.index = session.next.index;
      delete session.next;
      session.navigationPending = null;
      await saveSession(tabId, session);
      await notify(tabId, session);
      return { ok: true, session };
    }
    if (action !== 'skip') {
      await assertCurrentVideo(tabId, current);
      if (session.fromCache) {
        // Cached setVideoId may be stale; refresh from live data once before deleting.
        const fresh = await engineRequest(tabId, {
          type: 'wlm-listAll', playlistId: session.playlistId, throttleMs: 0, quiet: true,
        });
        const snapshot = fresh.result;
        if (Array.isArray(snapshot?.entries) && snapshot.entries.length) {
          const byVideo = new Map(snapshot.entries.map((e) => [e.videoId, e]));
          session.pool = snapshot.entries;
          session.queue = session.queue.map((e) => byVideo.get(e.videoId) || e);
          session.sessionIndex = snapshot.sessionIndex ?? session.sessionIndex;
          current = session.queue[session.index] || current;
          await writePoolCache(session.playlistId, session.sessionIndex, snapshot.entries);
        }
        session.fromCache = false;
        await saveSession(tabId, session);
      }
      session.pending = true;
      await saveSession(tabId, session); // Guard against worker termination during a deletion.
      try {
        const outcome = await deleteWithRecovery(tabId, session, current);
        session.pool = session.pool.filter((e) => e.videoId !== current.videoId);
        await writePoolCache(session.playlistId, session.sessionIndex, session.pool);
        session.audit = [...(session.audit || []), {
          at: new Date().toISOString(), action: outcome.confirmedAbsent ? t('auditConfirmedAbsent') : t('auditQuickWatchDelete'),
          videoId: current.videoId, setVideoId: outcome.entry.setVideoId, title: current.title,
        }].slice(-5000);
      } catch (err) {
        session.pending = false;
        await saveSession(tabId, session);
        throw err;
      }
      session.pending = false;
    }
    const random = action === 'random' || session.alwaysRandom;
    let queue = session.queue;
    let index = session.index + 1;
    while (queue[index] && !session.pool.some((e) => e.videoId === queue[index].videoId)) index += 1;
    if (random) {
      const candidates = session.pool.filter((e) => e.videoId && e.videoId !== current.videoId);
      queue = session.pool.filter((e) => e.videoId);
      if (candidates.length) {
        const next = candidates[Math.floor(Math.random() * candidates.length)];
        index = queue.findIndex((e) => e.videoId === next.videoId);
      } else index = queue.length;
    }
    const next = queue[index];
    // Persist successful deletion even when navigating subsequently fails.
    session.navigationPending = next ? `https://www.youtube.com/watch?v=${next.videoId}` : null;
    if (next) session.next = { queue, index };
    if (!next) session.active = false;
    await saveSession(tabId, session);
    if (next) {
      try {
        await navigateVideo(tabId, session.navigationPending);
      } catch (err) {
        await notify(tabId, session);
        throw new Error(t('errTabNavigateFailed', { message: err.message }));
      }
      session.queue = queue;
      session.index = index;
      session.navigationPending = null;
      delete session.next;
      await saveSession(tabId, session);
    }
    await showControls(tabId, session.active);
    await notify(tabId, session);
    return { ok: true, session };
  } finally { locks.delete(tabId); }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.source !== 'wlm-ui' && msg?.source !== 'wlm-playback-request') return;
  const tabId = sender.tab?.id ?? msg.tabId;
  (async () => {
    if (!Number.isInteger(tabId)) throw new Error(t('errNoYoutubeTab'));
    if (msg.source === 'wlm-ui' || msg.command === 'action') return playbackAction(tabId, msg.action);
    if (msg.command === 'get') return { ok: true, session: await getSession(tabId) };
    if (msg.command === 'navigate') {
      await navigateVideo(tabId, msg.url);
      return { ok: true };
    }
    if (locks.has(tabId)) throw new Error(t('errBusy'));
    if (msg.command === 'start') {
      await chrome.tabs.get(tabId);
      const previous = await getSession(tabId);
      const session = { ...msg.session, active: true, pending: false, audit: previous?.audit || [] };
      await saveSession(tabId, session);
      await showControls(tabId, true);
      return { ok: true, session };
    }
    if (msg.command === 'stop') {
      const session = await getSession(tabId);
      if (session) { session.active = false; await saveSession(tabId, session); }
      await showControls(tabId, false);
      return { ok: true };
    }
    if (msg.command === 'settings') {
      const session = await getSession(tabId);
      if (session) { session.alwaysRandom = !!msg.alwaysRandom; await saveSession(tabId, session); }
      return { ok: true };
    }
    throw new Error(t('errUnknownAction'));
  })().then(reply, (err) => reply({ ok: false, error: err.message }));
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') chrome.tabs.get(tabId).then((tab) => {
    if (tab.url?.startsWith('https://www.youtube.com/')) return showControls(tabId, true);
  }).catch(() => {});
});

// Clean up playback session when a tab closes so reused tab IDs never inherit old queues
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.remove(sessionKey(tabId)).catch(() => {});
});

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('[WLM] setPanelBehavior failed:', err));
} else {
  chrome.action.onClicked.addListener(() => {
    chrome.tabs.create({ url: chrome.runtime.getURL('panel.html') });
  });
}
