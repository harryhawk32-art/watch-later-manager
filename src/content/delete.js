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
  const unique = [
    ...new Map(entries.filter((e) => e.setVideoId || e.videoId).map((e) => [e.setVideoId || e.videoId, e])).values(),
  ];
  /** @type {PlaylistEntry[]} */
  const deleted = [];
  /** @type {PlaylistEntry[]} */
  const failed = [];
  /** @type {{ message: string, status: number | null }[]} */
  const errors = [];
  let pool = unique.map((entry) => ({ entry, attempts: 0 }));
  let rescanned = false;

  while (pool.length > 0) {
    const batch = pool.slice(0, batchSize);
    try {
      await editPlaylist(
        batch.map((b) => buildRemovalAction(b.entry)),
        context,
        playlistId,
        'errRemoveApiFailed',
        1,
      );
      deleted.push(...batch.map((b) => b.entry));
      pool.splice(0, batch.length);
      logMsg(
        t('logDeleteProgress', {
          done: deleted.length,
          total: unique.length,
          title: deleted[deleted.length - 1].title,
        }),
      );
    } catch (err) {
      const eObj = /** @type {{ message?: unknown, status?: number }} */ (err || {});
      for (const b of batch) b.attempts += 1;
      errors.push({ message: String(eObj.message || err).slice(0, 300), status: eObj.status || null });
      if (shouldRescan(err) && allowRescan && !rescanned) {
        rescanned = true;
        logMsg(t('logRescanning'));
        try {
          const fresh = await fetchAllWatchLaterEntries({ quiet: true, playlistId });
          const byVideo = new Map(fresh.entries.map((e) => [e.videoId, e]));
          pool = pool.filter((b) => {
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
        }
      } else if (batch.every((b) => b.attempts >= maxRetries)) {
        failed.push(...batch.map((b) => b.entry));
        pool.splice(0, batch.length);
        logMsg(t('logDeleteBatchFailed', { count: failed.length, message: String(eObj.message || err).slice(0, 120) }));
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
  const logMsg = opts.log || (() => {});
  logMsg(t('logDeleteOldestStart', { n }));
  const first = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
  const originalOrder = first.sortState?.selectedOrder ?? null;
  await ensurePlaylistOrder(CONFIG.ORDER_OLDEST, logMsg);
  const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
  const r = await deleteEntries(
    res.entries.slice(0, n).filter((e) => e.setVideoId),
    {
      batchSize: clampInt(opts.batchSize, 10, 1, 50),
      throttleMs: clampInt(opts.throttleMs, 300, 0, 60000),
      retryDelayMs: 800,
      maxRetries: 3,
      allowRescan: true,
      log: logMsg,
    },
  );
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
  return r;
}
