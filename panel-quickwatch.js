(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  const qw = { queue: [], index: -1, active: false, doing: false, timer: null, tabId: null, playlistId: 'WL' };

  // Backup 3 buttons at the top of the panel when on-page buttons disappear.
  // Enabled only during Quick Watch.
  function setMiniControlsEnabled(on) {
    for (const id of ['wlm-mini-next', 'wlm-mini-random', 'wlm-mini-skip']) {
      const el = P.$(id);
      if (el) el.disabled = !on;
    }
  }

  function qwBar(ratio) {
    const fill = P.$('wlm-qw-progress-fill');
    if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
  }

  function qwCurrent() {
    return qw.active ? qw.queue[qw.index] || null : null;
  }

  function qwHighlight(retriesLeft = 24) {
    const cur = qwCurrent();
    if (!cur) return;
    let found = false;
    for (const row of document.querySelectorAll('#wlm-list .wlm-item')) {
      const match = row.dataset.vid === cur.videoId;
      row.classList.toggle('wlm-playing', match);
      if (match) found = true;
    }
    if (found) {
      const row = document.querySelector(`#wlm-list .wlm-item[data-vid="${CSS.escape(cur.videoId)}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
      return;
    }
    // Retry shortly if rows are still being rendered in chunks
    if (retriesLeft > 0) setTimeout(() => qwHighlight(retriesLeft - 1), 150);
  }

  async function playbackRequest(command, extra = {}) {
    if (!qw.tabId) throw new Error(WLM.t('errNoYoutubeTab'));
    const response = await chrome.runtime.sendMessage({ source: 'wlm-playback-request', command, tabId: qw.tabId, ...extra });
    if (!response?.ok) throw new Error(response?.error || WLM.t('ctrlActionFailed'));
    return response;
  }

  async function qwNavigate(url) {
    await playbackRequest('navigate', { url });
  }

  function syncPlayback(session, tabId) {
    if (!session) return;
    qw.tabId = tabId;
    qw.queue = session.queue;
    qw.index = session.index;
    qw.active = session.active;
    qw.playlistId = session.playlistId;
    P.state.entries = session.pool;
    P.saveCache();
    const audit = P.loadAudit();
    const known = new Set(audit.map((e) => `${e.at}:${e.videoId}`));
    for (const entry of session.audit || []) {
      if (!known.has(`${entry.at}:${entry.videoId}`)) audit.push(entry);
    }
    P.saveAudit(audit);
    const wrap = P.$('wlm-qw');
    if (wrap) wrap.hidden = !qw.active;
    setMiniControlsEnabled(qw.active);
    const title = P.$('wlm-qw-title');
    if (title) title.textContent = qwCurrent()?.title || WLM.t('qwQueueDone');
    const counter = P.$('wlm-qw-counter');
    if (counter) counter.textContent = `${qw.index + 1} / ${qw.queue.length}`;
    P.renderStats();
    P.renderList();
    qwHighlight();
    if (qw.active && !qw.timer) qw.timer = setInterval(qwPoll, 1000);
    if (!qw.active && qw.timer) { clearInterval(qw.timer); qw.timer = null; }
  }

  async function playbackAction(action) {
    if (!qw.active || qw.doing) return;
    qw.doing = true;
    try {
      const response = await playbackRequest('action', { action });
      syncPlayback(response.session, qw.tabId);
      P.log(qw.active ? WLM.t('logPlaying', { title: qwCurrent()?.title }) : WLM.t('qwQueueDone'));
    } catch (err) {
      P.setStatus(err.message, 'err');
      P.log(err.message);
    } finally {
      qw.doing = false;
    }
  }

  async function queryProgress() {
    if (!qw.tabId) return null;
    try {
      const res = await P.sendWithReinject(qw.tabId, { source: 'wlm', type: 'wlm-getProgress' });
      if (!res || !res.ok) return null;
      return { ...(res.result || {}), controlsVisible: !!res.controlsVisible, controlsMode: res.controlsMode };
    } catch {
      return null;
    }
  }

  // Show Next (Delete) / Skip bar below the player on the watch page,
  // and sync its enabled state (enabled only during Quick Watch).
  async function uiShowControls() {
    if (!qw.tabId) return;
    try {
      await P.sendWithReinject(qw.tabId, { source: 'wlm', type: 'wlm-showControls' });
      await chrome.tabs.sendMessage(qw.tabId, { source: 'wlm', type: 'wlm-setControlsEnabled', enabled: !!qw.active });
    } catch {
      /* ignore */
    }
  }

  function qwPoll() {
    if (!qw.active) return;
    queryProgress().then((r) => {
      if (!qw.active || !r) return;
      // Keep the bar rendered while WLM is open even if the page is not playing a list.
      if (r.controlsVisible === false) uiShowControls();
      uiShowControls();
      if (!r.duration || !Number.isFinite(r.duration)) return;
      const cur = qwCurrent();
      if (cur && r.videoId && r.videoId !== cur.videoId) {
        // Do not auto-delete while a different video (e.g. autoplay recommendation) is playing
        return;
      }
      const ratio = Math.max(0, Math.min(1, r.currentTime / r.duration));
      qwBar(ratio);
      if (qw.doing) return;
      const threshold = P.settings.autoDelPercent > 0 ? P.settings.autoDelPercent / 100 : 0;
      const finished = r.ended === true || r.currentTime >= r.duration - 1;
      const hit = threshold >= 1 ? finished : threshold > 0 && ratio >= threshold;
      if (hit) qwDone(true);
    });
  }

  async function qwLoad() {
    const e = qw.queue[qw.index];
    if (!e) {
      P.log(WLM.t('logQueueAllDone'));
      await closeQuickwatch();
      return;
    }
    const titleEl = P.$('wlm-qw-title');
    if (titleEl) titleEl.textContent = e.title || WLM.t('noTitle');
    const counter = P.$('wlm-qw-counter');
    if (counter) counter.textContent = `${qw.index + 1} / ${qw.queue.length}`;
    qwBar(0);
    await playbackRequest('start', {
      session: {
        queue: qw.queue,
        index: qw.index,
        pool: P.state.entries,
        playlistId: qw.playlistId,
        alwaysRandom: P.settings.alwaysRandom,
      },
    });
    await qwNavigate(`https://www.youtube.com/watch?v=${e.videoId}`);
    await uiShowControls();
    qw.doing = false;
    qwHighlight();
    P.log(WLM.t('logPlaying', { title: e.title }));
  }

  async function qwDone() { return playbackAction('next'); }
  async function qwSkip() { return playbackAction('skip'); }
  async function qwRandom() { return playbackAction('random'); }

  async function closeQuickwatch(returnToPlaylist = true) {
    qw.active = false;
    if (qw.timer) {
      clearInterval(qw.timer);
      qw.timer = null;
    }
    // Stop only the tab owned by this playback session.
    if (qw.tabId) await playbackRequest('stop');
    const wrap = P.$('wlm-qw');
    if (wrap) wrap.hidden = true;
    setMiniControlsEnabled(false);
    P.renderStats();
    P.renderList();
    P.log(WLM.t('logQwEnded'));
    const tabId = qw.tabId;
    qw.tabId = null;
    if (tabId && returnToPlaylist) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && tab.url && tab.url.startsWith('https://www.youtube.com/')) {
          await chrome.tabs.update(tabId, { url: `https://www.youtube.com/playlist?list=${qw.playlistId || 'WL'}` });
        }
      } catch {
        /* ignore */
      }
    }
  }

  // If the selected video is hidden by current filter/search, switch to "All"
  // so the right-hand list can follow along
  function ensureVisibleInList(videoId) {
    if (WLM.filterEntries(P.state.entries, P.settings).some((x) => x.videoId === videoId)) return;
    P.settings.filter = 'all';
    P.settings.query = '';
    P.saveSettings();
    const queryEl = P.$('wlm-query');
    if (queryEl) queryEl.value = '';
    for (const c of document.querySelectorAll('.wlm-chip')) c.classList.toggle('active', c.dataset.filter === 'all');
    P.renderList();
  }

  // Random play: pick one random video from the full list and start Quick Watch
  function openQuickwatchRandom() {
    if (P.state.busy || qw.doing) return;
    const pool = P.state.entries.filter((e) => e.videoId);
    if (pool.length === 0) {
      P.log(WLM.t('logRandomNoTarget'));
      return;
    }
    const start = pool[Math.floor(Math.random() * pool.length)];
    P.log(WLM.t('logRandomPlay', { title: start.title }));
    try {
      ensureVisibleInList(start.videoId);
    } catch (err) {
      P.log(WLM.t('logRandomFilterFailed', { message: err.message }));
    }
    const queue = P.state.entries.filter((e) => e.videoId);
    const idx = queue.findIndex((x) => x.videoId === start.videoId);
    openQuickwatchWithQueue(queue, idx === -1 ? 0 : idx);
  }

  function openQuickwatchAt(i) {
    if (P.state.busy || qw.doing) return;
    const filtered = P.filteredEntries();
    const target = filtered[i];
    if (!target) return;
    const queue = filtered.filter((e) => e.videoId);
    const start = queue.findIndex((e) => e.videoId === target.videoId);
    if (start === -1) {
      P.log(WLM.t('logCannotPlay'));
      return;
    }
    openQuickwatchWithQueue(queue, start);
  }

  async function openQuickwatchWithQueue(queue, startIndex) {
    qw.queue = queue;
    qw.index = startIndex;
    qw.active = true;
    qw.doing = true;
    qw.playlistId = P.state.playlistId || 'WL';
    const tab = await P.findYoutubeTab();
    if (!tab) {
      qw.active = false;
      P.log(WLM.t('errNoYoutubeTabOpen'));
      return;
    }
    qw.tabId = tab.id;
    const wrap = P.$('wlm-qw');
    if (wrap) wrap.hidden = false;
    setMiniControlsEnabled(true);
    try {
      await qwLoad();
    } catch (err) {
      P.log(WLM.t('logStartPlayFailed', { message: err.message }));
      await closeQuickwatch(false);
      P.setStatus(err.message, 'err');
      return;
    }
    if (!qw.timer) qw.timer = setInterval(qwPoll, 1000);
  }

  Object.assign(P, {
    qw,
    playbackRequest,
    syncPlayback,
    qwLoad,
    qwDone,
    qwSkip,
    qwRandom,
    closeQuickwatch,
    openQuickwatchRandom,
    openQuickwatchAt,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = P;
  }
})();
