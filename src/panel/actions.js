/**
 * Playlist refresh, single-item delete/undo, JSON/CSV export, audit export, and CSV import.
 * @module panel/actions
 */

import { parseCsvImport, serializeCsv } from '../shared/csv.js';
import { t } from '../shared/i18n.js';
import { MSG } from '../shared/messages.js';
import { CONFIG, buildExportPayload, nowIso, safeText, sleep } from '../shared/playlist.js';
import { send } from './bridge.js';
import { renderChannelFilter, renderList, renderStats } from './list.js';
import { $, clearFailure, download, log, mk, nowStamp, renderFailure, setBusy, setStatus } from './log.js';
import { handleActiveVideoDeleted } from './quickwatch.js';
import { filteredEntries, loadAudit, pushAudit, saveCache, settings, state } from './state.js';

/**
 * @typedef {import('../shared/types.js').WatchLaterEntry} PlaylistEntry
 * @typedef {import('../shared/types.js').DeleteResult} DeleteResult
 */

/** @type {PlaylistEntry | null} */
let undoState = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let undoTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let navRefreshTimer = null;

/**
 * Scan the active YouTube playlist and refresh local cache and UI.
 * @param {boolean} force
 */
export async function refresh(force) {
  if (state.busy) return;
  setBusy(true);
  log(t(force ? 'logScanStart' : 'logCacheRefreshing'));
  try {
    const res = await send({ type: MSG.LIST_ALL, throttleMs: settings.scanThrottleMs, quiet: !force });
    state.entries = res.result.entries;
    state.meta = res.result.metadata;
    state.sortState = res.result.sortState;
    saveCache();
    renderStats();
    renderChannelFilter();
    renderList();
    log(t('logRefreshDone', { count: res.result.entries.length, pages: res.result.scan.pagesFetched }));
    if (res.failure) {
      renderFailure(res.failure);
    } else {
      clearFailure();
      setStatus(t('statusConnected'), 'ok');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failure =
      err && typeof err === 'object' && 'failure' in err
        ? /** @type {{ failure?: import('../shared/types.js').FailureInfo }} */ (err).failure
        : null;
    if (failure) {
      renderFailure(failure);
    } else {
      clearFailure();
      setStatus(message, 'err');
    }
    log(t('logScanFailed', { message }));
  } finally {
    setBusy(false);
  }
}

/**
 * Debounce a playlist refresh triggered by YouTube tab navigation.
 */
export function scheduleNavRefresh() {
  if (state.busy) return;
  if (navRefreshTimer) clearTimeout(navRefreshTimer);
  navRefreshTimer = setTimeout(() => refresh(true), 800);
}

function hideUndoToast() {
  const toast = /** @type {HTMLElement | null} */ (document.querySelector('#wlm-undo'));
  if (toast) toast.hidden = true;
  undoState = null;
}

/**
 * @param {PlaylistEntry} entry
 */
function showUndoToast(entry) {
  undoState = { ...entry };
  const toast = /** @type {HTMLElement | null} */ (document.querySelector('#wlm-undo'));
  if (!toast) return;
  toast.textContent = '';
  toast.append(
    mk('span', { text: t('undoDeleted', { title: safeText(entry.title) || entry.videoId }) }),
    mk('button', { type: 'button', class: 'wlm-btn wlm-btn-primary', text: t('undoBtn'), on: { click: undoDelete } }),
  );
  toast.hidden = false;
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndoToast, 8000);
}

async function undoDelete() {
  if (!undoState) return;
  const e = undoState;
  hideUndoToast();
  try {
    await send({ type: MSG.ADD, videoId: e.videoId });
    // The re-added video is a new playlist occurrence, so the old setVideoId no longer applies.
    state.entries = [{ ...e, setVideoId: null }, ...state.entries.filter((x) => x.videoId !== e.videoId)];
    saveCache();
    renderStats();
    renderList();
    log(t('logUndoSuccess', { title: e.title }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(message, 'err');
    log(t('logUndoFailed', { title: e.title, message }));
  }
}

/**
 * @param {DeleteResult} res
 * @param {string} label
 */
function applyResults(res, label) {
  const removed = new Set(res.deleted.map((e) => e.videoId));
  if (res.deleted.length > 0) {
    state.entries = state.entries.filter((e) => !removed.has(e.videoId));
    for (const e of res.deleted) pushAudit(e, label);
    saveCache();
  }
  renderStats();
  renderList();
  const failSuffix = res.failed.length > 0 ? t('logApplyResultFailed', { failed: res.failed.length }) : '';
  log(`${t('logApplyResult', { label, deleted: res.deleted.length })}${failSuffix}`);
}

/**
 * Delete a single playlist entry and show an undo toast on success.
 * @param {PlaylistEntry} e
 */
export async function deleteOne(e) {
  if (state.busy || !(e.setVideoId || e.videoId)) return;
  setBusy(true);
  try {
    const res = await send({
      type: MSG.DELETE,
      entries: [e],
      opts: { batchSize: 1, throttleMs: 0, allowRescan: false },
    });
    applyResults(res.result, t('labelDelete'));
    if (res.result.deleted.length > 0) {
      showUndoToast(res.result.deleted[0]);
      await handleActiveVideoDeleted(e.videoId);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(message, 'err');
    log(t('logDeleteFailed', { title: e.title, message }));
  } finally {
    setBusy(false);
  }
}

/**
 * Export the current playlist snapshot as a JSON backup file.
 */
export function exportJson() {
  download(
    `watch-later-backup-${nowStamp()}.json`,
    JSON.stringify(
      buildExportPayload({ metadata: state.meta, sortState: state.sortState, entries: state.entries }),
      null,
      2,
    ),
    'application/json',
  );
  log(t('logExported', { count: state.entries.length }));
}

/**
 * Export all or filtered playlist entries as a CSV file.
 */
export function exportCsv() {
  const scope = /** @type {HTMLSelectElement | null} */ ($('wlm-csv-scope'))?.value === 'filtered' ? 'filtered' : 'all';
  const target = scope === 'filtered' ? filteredEntries() : state.entries;
  download(`watch-later-${scope}-${nowStamp()}.csv`, serializeCsv(target), 'text/csv;charset=utf-8');
  log(t('logCsvExported', { count: target.length }));
}

/**
 * Export the local deletion audit log as a JSON file.
 */
export function exportAudit() {
  const audit = loadAudit();
  download(
    `watch-later-audit-${nowStamp()}.json`,
    JSON.stringify({ version: CONFIG.VERSION, exportedAt: nowIso(), deletions: audit }, null, 2),
    'application/json',
  );
  log(t('logAuditExported', { count: audit.length }));
}

/**
 * Parse a selected CSV file and add missing video IDs to the playlist.
 * @param {File} file
 */
export async function handleCsvImportFile(file) {
  const statusEl = $('wlm-import-status');
  /** @param {string} text */
  const showImportStatus = (text) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.hidden = !text;
  };
  const { videoIds, invalidCount } = parseCsvImport(await file.text());
  const total = videoIds.length;
  if (total === 0 && invalidCount === 0) {
    const msg = t('importEmpty');
    showImportStatus(msg);
    log(msg);
    return;
  }
  const existingIds = new Set(state.entries.map((e) => e.videoId).filter(Boolean));
  let added = 0;
  let skipped = 0;
  let failed = invalidCount;

  setBusy(true);
  try {
    for (let i = 0; i < total; i += 1) {
      const videoId = videoIds[i];
      showImportStatus(t('importProgress', { done: i + 1, total }));
      if (existingIds.has(videoId)) {
        skipped += 1;
        continue;
      }
      try {
        await send({ type: MSG.ADD, videoId });
        existingIds.add(videoId);
        added += 1;
      } catch (err) {
        failed += 1;
        log(t('logImportFailed', { videoId, message: err instanceof Error ? err.message : String(err) }));
      }
      if (i + 1 < total && settings.throttleMs > 0) await sleep(settings.throttleMs);
    }
    const summary = t('importDone', { added, skipped, failed });
    showImportStatus(summary);
    log(summary);
  } finally {
    setBusy(false);
  }
  if (added > 0) await refresh(true);
}
