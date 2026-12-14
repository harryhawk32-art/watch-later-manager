/**
 * Playlist statistics, channel filter dropdown, and chunked video list rendering.
 * @module panel/list
 */

import { aggregateChannels } from '../shared/csv.js';
import { t } from '../shared/i18n.js';
import { computeStats } from '../shared/playlist.js';
import { $, mk } from './log.js';
import { filteredEntries, qw, saveSettings, settings, state } from './state.js';

/**
 * @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry
 */

/** @type {{ onPlay: (index: number) => void, onDelete: (entry: PlaylistEntry) => void }} */
let listHandlers = { onPlay: () => {}, onDelete: () => {} };

/** @type {number} */
let renderGeneration = 0;

/**
 * Register row action callbacks for Play and Delete buttons.
 * @param {{ onPlay: (index: number) => void, onDelete: (entry: PlaylistEntry) => void }} handlers
 */
export function setListHandlers(handlers) {
  listHandlers = handlers;
}

/**
 * Update the CSV export scope dropdown option counts.
 */
export function updateCsvScopeLabels() {
  const sel = $('wlm-csv-scope');
  if (!sel) return;
  const allOpt = sel.querySelector('option[value="all"]');
  const filtOpt = sel.querySelector('option[value="filtered"]');
  if (allOpt) allOpt.textContent = t('csvScopeAll', { count: state.entries.length });
  if (filtOpt) filtOpt.textContent = t('csvScopeFiltered', { count: filteredEntries().length });
}

/**
 * Render the summary statistics header.
 */
export function renderStats() {
  const el = $('wlm-stats');
  if (!el) return;
  el.textContent = t('statsSummary', computeStats(state.entries, settings.autoDelPercent));
  updateCsvScopeLabels();
}

/**
 * Populate the channel filter select box from current playlist entries.
 */
export function renderChannelFilter() {
  const sel = /** @type {HTMLSelectElement | null} */ ($('wlm-channel'));
  if (!sel) return;
  const channels = aggregateChannels(state.entries);
  const current = settings.channel || '';
  sel.textContent = '';
  sel.appendChild(mk('option', { value: '', text: t('channelFilterAll', { count: state.entries.length }) }));

  let hasCurrent = current === '';
  for (const ch of channels) {
    sel.appendChild(mk('option', { value: ch.name, text: t('channelFilterItem', { name: ch.name, count: ch.count }) }));
    if (ch.name === current) hasCurrent = true;
  }
  if (!hasCurrent && state.entries.length > 0) {
    settings.channel = '';
    saveSettings();
    sel.value = '';
  } else {
    sel.value = hasCurrent ? current : '';
  }
}

/**
 * Determine watch-progress badge class and label for an entry.
 * @param {PlaylistEntry} e
 * @returns {{ cls: string, text: string }}
 */
function badgeFor(e) {
  const p = e.percentWatched;
  const threshold = settings.autoDelPercent > 0 ? settings.autoDelPercent / 100 : 0.9;
  if (!(e.setVideoId || e.videoId)) return { cls: 'wlm-b-nodelete', text: t('badgeCannotDelete') };
  if (p !== null && p !== undefined && p >= threshold * 100) return { cls: 'wlm-b-watched', text: t('badgeWatched') };
  if (p !== null && p !== undefined && p > 0) return { cls: 'wlm-b-partial', text: `${Math.round(p)}%` };
  return { cls: 'wlm-b-unwatched', text: t('badgeUnwatched') };
}

/**
 * Build a single playlist item DOM row.
 * @param {PlaylistEntry} e
 * @param {number} index
 * @returns {HTMLDivElement}
 */
function buildRow(e, index) {
  const row = mk('div', { class: 'wlm-item' });
  row.dataset.vid = e.videoId;
  if (qw.active && qw.queue[qw.index]?.videoId === e.videoId) row.classList.add('wlm-playing');

  const thumb = mk('img', { class: 'wlm-thumb', loading: 'lazy' });
  if (e.thumbnailUrl) thumb.src = e.thumbnailUrl.replace(/^\/\//, 'https://');

  const subText = [e.channelName, e.lengthText, e.publishedTimeText].filter(Boolean).join(' · ');
  const main = mk(
    'div',
    { class: 'wlm-main' },
    mk('div', { class: 'wlm-title', text: e.title || t('noTitle'), title: e.title || '' }),
    mk('div', { class: 'wlm-sub', text: subText }),
  );
  const badge = badgeFor(e);
  row.append(
    thumb,
    main,
    mk('span', { class: `wlm-badge ${badge.cls}`, text: badge.text }),
    mk('button', {
      type: 'button',
      class: 'wlm-btn wlm-btn-ghost',
      text: t('btnPlay'),
      on: { click: () => listHandlers.onPlay(index) },
    }),
    mk('button', {
      type: 'button',
      class: 'wlm-btn wlm-btn-danger-ghost',
      text: t('btnDelete'),
      disabled: !(e.setVideoId || e.videoId),
      on: { click: () => listHandlers.onDelete(e) },
    }),
  );
  return row;
}

/**
 * Render the filtered playlist rows in 200-item animation-frame batches.
 */
export function renderList() {
  const listEl = $('wlm-list');
  if (!listEl) return;
  listEl.textContent = '';
  const items = filteredEntries();
  updateCsvScopeLabels();
  const frag = document.createDocumentFragment();
  const generation = ++renderGeneration;
  let i = 0;
  const step = () => {
    if (generation !== renderGeneration) return;
    const end = Math.min(i + 200, items.length);
    for (; i < end; i += 1) frag.appendChild(buildRow(items[i], i));
    listEl.appendChild(frag);
    if (i < items.length) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
