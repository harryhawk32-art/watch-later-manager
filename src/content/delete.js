/**
 * Playlist entry deletion engine with batching, retries, and rescan recovery.
 * @module content/delete
 */

import { t } from '../shared/i18n.js';
import { CONFIG, clampInt, sleep } from '../shared/playlist.js';
import { editPlaylist, ensurePlaylistOrder, fetchAllWatchLaterEntries, getClientContext } from './innertube.js';
import { buildRemovalAction, shouldRescan } from './parser.js';

/**
 * @typedef {import('../shared/csv.js').PlaylistEntry} PlaylistEntry
 */

/**
 * @typedef {object} DeleteResult
 * @property {PlaylistEntry[]} deleted
 * @property {PlaylistEntry[]} failed
 * @property {{ message: string, status: number | null }[]} errors
 */

/**
 * @typedef {{ entry: PlaylistEntry, attempts: number }} PoolItem
 * @typedef {{ message: string, status: number | null }} DeleteErrorRecord
 */

/**
 * Filter entries with an identifier and deduplicate by `setVideoId || videoId`.
 * @param {PlaylistEntry[]} entries
 * @returns {PlaylistEntry[]}
 */
function deduplicateEntries(entries) {
  return [
    ...new Map(entries.filter((e) => e.setVideoId || e.videoId).map((e) => [e.setVideoId || e.videoId, e])).values(),
  ];
}

/**
 * Slice the next batch of items from the deletion pool.
 * @param {PoolItem[]} pool
 * @param {number} batchSize
 * @returns {PoolItem[]}
 */
function buildRemovalBatch(pool, batchSize) {
  return pool.slice(0, batchSize);
}

/**
 * Execute a single batch removal call against InnerTube `edit_playlist`.
 * @param {PoolItem[]} batch
 * @param {Record<string, unknown>} context
 * @param {string} playlistId
 * @returns {Promise<void>}
 */
async function executeRemovalBatch(batch, context, playlistId) {
  await editPlaylist(
    batch.map((b) => buildRemovalAction(b.entry)),
    context,
    playlistId,
    'errRemoveApiFailed',
    1,
  );
}

/**
 * Record successfully deleted items for undo/audit and emit a progress log.
 * @param {PlaylistEntry[]} deleted
 * @param {PoolItem[]} pool
 * @param {PoolItem[]} batch
 * @param {number} total
 * @param {(msg: string) => void} logMsg
 */
function recordDeletedBatch(deleted, pool, batch, total, logMsg) {
  deleted.push(...batch.map((b) => b.entry));
  pool.splice(0, batch.length);
  logMsg(
    t('logDeleteProgress', {
      done: deleted.length,
      total,
      title: deleted[deleted.length - 1].title,
    }),
  );
}

/**
 * Rescan the playlist to refresh `setVideoId` values and drop missing entries as failed.
 * @param {PoolItem[]} pool
 * @param {string} playlistId
 * @param {PlaylistEntry[]} failed
 * @param {(msg: string) => void} logMsg
 * @returns {Promise<PoolItem[]>}
 */
async function rescanPool(pool, playlistId, failed, logMsg) {
  logMsg(t('logRescanning'));
  try {
    const fresh = await fetchAllWatchLaterEntries({ quiet: true, playlistId });
    const byVideo = new Map(fresh.entries.map((e) => [e.videoId, e]));
    return pool.filter((b) => {
      const updated = byVideo.get(b.entry.videoId);
      if (!updated) {
        failed.push(b.entry);
        return false;
      }
      b.entry = updated;
      return true;
    });
  } catch (e2) {
    const err2 = /** @type {{ message?: string }} */ (e2 || {});
    logMsg(t('logRescanFailed', { message: err2.message || String(e2) }));
    return pool;
  }
}

/**
 * Record an error attempt on every item in the batch and append to `errors`.
 * @param {PoolItem[]} batch
 * @param {DeleteErrorRecord[]} errors
 * @param {unknown} err
 * @returns {string}
 */
function recordErrorAttempt(batch, errors, err) {
  const eObj = /** @type {{ message?: unknown, status?: number }} */ (err || {});
  const message = String(eObj.message || err);
  for (const b of batch) b.attempts += 1;
  errors.push({ message: message.slice(0, 300), status: eObj.status || null });
  return message;
}

/**
 * Move an exhausted batch to `failed` and log the failure.
 * @param {PoolItem[]} batch
 * @param {PoolItem[]} pool
 * @param {PlaylistEntry[]} failed
 * @param {string} message
 * @param {number} maxRetries
 * @param {(msg: string) => void} logMsg
 */
function retireFailedBatch(batch, pool, failed, message, maxRetries, logMsg) {
  if (!batch.every((b) => b.attempts >= maxRetries)) return;
  failed.push(...batch.map((b) => b.entry));
  pool.splice(0, batch.length);
  logMsg(t('logDeleteBatchFailed', { count: failed.length, message: message.slice(0, 120) }));
}

/**
 * Delete a list of playlist entries in batches with retry and optional rescan on conflict.
 * @param {PlaylistEntry[]} entries
 * @param {{ batchSize?: number, throttleMs?: number, retryDelayMs?: number, maxRetries?: number, allowRescan?: boolean, context?: Record<string, unknown>, playlistId?: string, log?: (msg: string) => void }} [opts]
 * @returns {Promise<DeleteResult>}
 */
export async function deleteEntries(entries, opts = {}) {
  const batchSize = Math.max(1, clampInt(opts.batchSize, 10, 1, 50));
  const throttleMs = clampInt(opts.throttleMs, 300, 0, 60000);
  const retryDelayMs = clampInt(opts.retryDelayMs, 800, 0, 30000);
  const maxRetries = clampInt(opts.maxRetries, 3, 1, 10);
  const allowRescan = opts.allowRescan !== false;
  const context = opts.context || getClientContext();
  const playlistId = opts.playlistId || 'WL';
  const logMsg = opts.log || (() => {});
  const unique = deduplicateEntries(entries);
  /** @type {PlaylistEntry[]} */
  const deleted = [];
  /** @type {PlaylistEntry[]} */
  const failed = [];
  /** @type {DeleteErrorRecord[]} */
  const errors = [];
  let pool = unique.map((entry) => ({ entry, attempts: 0 }));
  let rescanned = false;

  while (pool.length > 0) {
    const batch = buildRemovalBatch(pool, batchSize);
    try {
      await executeRemovalBatch(batch, context, playlistId);
      recordDeletedBatch(deleted, pool, batch, unique.length, logMsg);
    } catch (err) {
      const message = recordErrorAttempt(batch, errors, err);
      if (shouldRescan(err) && allowRescan && !rescanned) {
        rescanned = true;
        pool = await rescanPool(pool, playlistId, failed, logMsg);
      } else {
        retireFailedBatch(batch, pool, failed, message, maxRetries, logMsg);
      }
    }
    if (pool.length > 0) await sleep(Math.max(throttleMs, batch.some((b) => b.attempts > 0) ? retryDelayMs : 0));
  }
  return { deleted, failed, errors };
}

/**
 * Sort Watch Later by oldest, delete the first `n` entries, and restore the original sort order.
 * @param {number} n
 * @param {{ scanThrottleMs?: number, batchSize?: number, throttleMs?: number, log?: (msg: string) => void }} [opts]
 * @returns {Promise<DeleteResult>}
 */
export async function deleteOldestN(n, opts = {}) {
  const scanThrottle = clampInt(opts.scanThrottleMs, 50, 0, 10000);
  const count = Math.max(0, Math.floor(Number(n) || 0));
  const logMsg = opts.log || (() => {});
  logMsg(t('logDeleteOldestStart', { n: count }));
  const first = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
  const originalOrder = first.sortState?.selectedOrder ?? null;
  /** @type {DeleteResult} */
  let r;
  try {
    await ensurePlaylistOrder(CONFIG.ORDER_OLDEST, logMsg);
    const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
    r = await deleteEntries(
      res.entries.slice(0, count).filter((e) => e.setVideoId),
      {
        batchSize: clampInt(opts.batchSize, 10, 1, 50),
        throttleMs: clampInt(opts.throttleMs, 300, 0, 60000),
        retryDelayMs: 800,
        maxRetries: 3,
        allowRescan: true,
        log: logMsg,
      },
    );
  } finally {
    if (originalOrder !== null && originalOrder !== CONFIG.ORDER_OLDEST) {
      try {
        await editPlaylist(
          [{ action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: originalOrder }],
          getClientContext(),
          'WL',
          'errSortApiFailed',
        );
        logMsg(t('logOrderRestored'));
      } catch (err) {
        const errObj = /** @type {{ message?: string }} */ (err || {});
        logMsg(t('logOrderRestoreFailed', { message: errObj.message || String(err) }));
      }
    }
  }
  return r;
}
