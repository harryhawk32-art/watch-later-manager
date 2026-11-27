(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  function filteredEntries() {
    return WLM.filterEntries(P.state.entries, P.settings);
  }

  function renderStats() {
    const el = P.$('wlm-stats');
    if (!el) return;
    const s = WLM.computeStats(P.state.entries, P.settings.autoDelPercent);
    el.textContent = WLM.t('statsSummary', s);
    updateCsvScopeLabels();
  }

  function updateCsvScopeLabels() {
    const sel = P.$('wlm-csv-scope');
    if (!sel) return;
    const allOpt = sel.querySelector('option[value="all"]');
    const filtOpt = sel.querySelector('option[value="filtered"]');
    if (allOpt) allOpt.textContent = WLM.t('csvScopeAll', { count: P.state.entries.length });
    if (filtOpt) filtOpt.textContent = WLM.t('csvScopeFiltered', { count: filteredEntries().length });
  }

  function renderChannelFilter() {
    const sel = P.$('wlm-channel');
    if (!sel) return;
    const channels = WLM.aggregateChannels ? WLM.aggregateChannels(P.state.entries) : [];
    const current = P.settings.channel || '';
    sel.textContent = '';

    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = WLM.t('channelFilterAll', { count: P.state.entries.length });
    sel.appendChild(allOpt);

    let hasCurrent = current === '';
    for (const ch of channels) {
      const opt = document.createElement('option');
      opt.value = ch.name;
      opt.textContent = WLM.t('channelFilterItem', { name: ch.name, count: ch.count });
      if (ch.name === current) hasCurrent = true;
      sel.appendChild(opt);
    }

    if (!hasCurrent && P.state.entries.length > 0) {
      P.settings.channel = '';
      P.saveSettings();
      sel.value = '';
    } else {
      sel.value = hasCurrent ? current : '';
    }
  }

  function updateSelCount() {
    const el = P.$('wlm-selcount');
    if (el) el.textContent = WLM.t('selectedCount', { count: P.state.selection.size });
  }

  function badgeFor(e) {
    const p = e.percentWatched;
    const threshold = P.settings.autoDelPercent > 0 ? P.settings.autoDelPercent / 100 : 0.9;
    if (!(e.setVideoId || e.videoId)) return { cls: 'wlm-b-nodelete', text: WLM.t('badgeCannotDelete') };
    if (p !== null && p >= threshold * 100) return { cls: 'wlm-b-watched', text: WLM.t('badgeWatched') };
    if (p !== null && p > 0) return { cls: 'wlm-b-partial', text: `${Math.round(p)}%` };
    return { cls: 'wlm-b-unwatched', text: WLM.t('badgeUnwatched') };
  }

  function buildRow(e, index) {
    const row = document.createElement('div');
    row.className = 'wlm-item';
    row.dataset.vid = e.videoId;
    if (P.qw.active && P.qw.queue[P.qw.index]?.videoId === e.videoId) row.classList.add('wlm-playing');

    const thumb = document.createElement('img');
    thumb.className = 'wlm-thumb';
    thumb.loading = 'lazy';
    if (e.thumbnailUrl) thumb.src = e.thumbnailUrl.replace(/^\/\//, 'https://');

    const main = document.createElement('div');
    main.className = 'wlm-main';

    const title = document.createElement('div');
    title.className = 'wlm-title';
    title.textContent = e.title || WLM.t('noTitle');
    title.title = e.title || '';

    const sub = document.createElement('div');
    sub.className = 'wlm-sub';
    const parts = [];
    if (e.channelName) parts.push(e.channelName);
    if (e.lengthText) parts.push(e.lengthText);
    if (e.publishedTimeText) parts.push(e.publishedTimeText);
    sub.textContent = parts.join(' · ');

    main.appendChild(title);
    main.appendChild(sub);

    const badge = badgeFor(e);
    const badgeEl = document.createElement('span');
    badgeEl.className = `wlm-badge ${badge.cls}`;
    badgeEl.textContent = badge.text;

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'wlm-btn wlm-btn-ghost';
    playBtn.textContent = WLM.t('btnPlay');
    playBtn.addEventListener('click', () => P.openQuickwatchAt(index));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'wlm-btn wlm-btn-danger-ghost';
    delBtn.textContent = WLM.t('btnDelete');
    delBtn.disabled = !(e.setVideoId || e.videoId);
    delBtn.addEventListener('click', () => {
      if (P.settings.dryRun) {
        P.log(WLM.t('logDryRunDelete', { title: e.title }));
        return;
      }
      P.deleteOne(e);
    });

    row.appendChild(thumb);
    row.appendChild(main);
    row.appendChild(badgeEl);
    row.appendChild(playBtn);
    row.appendChild(delBtn);
    return row;
  }

  function renderList() {
    const listEl = P.$('wlm-list');
    if (!listEl) return;
    listEl.textContent = '';
    const items = filteredEntries();
    updateCsvScopeLabels();
    const frag = document.createDocumentFragment();
    const CHUNK = 200;
    let i = 0;
    const step = () => {
      const end = Math.min(i + CHUNK, items.length);
      for (; i < end; i += 1) frag.appendChild(buildRow(items[i], i));
      listEl.appendChild(frag);
      if (i < items.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  Object.assign(P, {
    filteredEntries,
    renderStats,
    updateCsvScopeLabels,
    renderChannelFilter,
    updateSelCount,
    renderList,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = P;
  }
})();
