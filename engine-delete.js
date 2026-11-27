(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  async function deleteEntries(entries, opts = {}) {
    const batchSize = Math.max(1, WLM.clampInt(opts.batchSize, 10, 1, 50));
    const throttleMs = WLM.clampInt(opts.throttleMs, 300, 0, 60000);
    const retryDelayMs = WLM.clampInt(opts.retryDelayMs, 800, 0, 30000);
    const maxRetries = WLM.clampInt(opts.maxRetries, 3, 1, 10);
    const allowRescan = opts.allowRescan !== false;
    const context = opts.context || WLM.getClientContext();
    const playlistId = opts.playlistId || 'WL';
    const logMsg = opts.log || (() => {});
    const unique = [...new Map(entries.filter((e) => e.setVideoId || e.videoId).map((e) => [e.setVideoId || e.videoId, e])).values()];
    const deleted = [];
    const failed = [];
    const errors = [];
    let pool = unique.map((entry) => ({ entry, attempts: 0 }));
    let rescanned = false;

    while (pool.length > 0) {
      const batch = pool.slice(0, batchSize);
      try {
        await WLM.removeBatchApi(batch.map((b) => b.entry), context, playlistId);
        deleted.push(...batch.map((b) => b.entry));
        pool.splice(0, batch.length);
        logMsg(WLM.t('logDeleteProgress', { done: deleted.length, total: unique.length, title: deleted[deleted.length - 1].title }));
      } catch (err) {
        for (const b of batch) b.attempts += 1;
        errors.push({ message: String(err.message || err).slice(0, 300), status: err.status || null });
        if (WLM.shouldRescan(err) && allowRescan && !rescanned) {
          rescanned = true;
          logMsg(WLM.t('logRescanning'));
          try {
            const fresh = await WLM.fetchAllWatchLaterEntries({ quiet: true, playlistId });
            const byVideo = new Map(fresh.entries.map((e) => [e.videoId, e]));
            pool = pool.filter((b) => {
              const updated = byVideo.get(b.entry.videoId);
              if (!updated) { failed.push(b.entry); return false; }
              b.entry = updated;
              return true;
            });
          } catch (e2) {
            logMsg(WLM.t('logRescanFailed', { message: e2.message }));
          }
        } else if (batch.every((b) => b.attempts >= maxRetries)) {
          failed.push(...batch.map((b) => b.entry));
          pool.splice(0, batch.length);
          logMsg(WLM.t('logDeleteBatchFailed', { count: failed.length, message: String(err.message || err).slice(0, 120) }));
        }
      }
      if (pool.length > 0) await WLM.sleep(Math.max(throttleMs, batch.some((b) => b.attempts > 0) ? retryDelayMs : 0));
    }
    return { deleted, failed, errors };
  }

  async function deleteOldestN(n, opts = {}) {
    const scanThrottle = WLM.clampInt(opts.scanThrottleMs, 50, 0, 10000);
    const logMsg = opts.log || (() => {});
    logMsg(WLM.t('logDeleteOldestStart', { n }));
    const first = await WLM.fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
    const originalOrder = first.sortState?.selectedOrder ?? null;
    await WLM.ensurePlaylistOrder(WLM.CONFIG.ORDER_OLDEST, logMsg);
    const res = await WLM.fetchAllWatchLaterEntries({ quiet: true, throttleMs: scanThrottle, log: logMsg });
    const targets = res.entries.slice(0, n).filter((e) => e.setVideoId);
    const r = await deleteEntries(targets, {
      batchSize: WLM.clampInt(opts.batchSize, 10, 1, 50),
      throttleMs: WLM.clampInt(opts.throttleMs, 300, 0, 60000),
      retryDelayMs: 800,
      maxRetries: 3,
      allowRescan: true,
      log: logMsg,
    });
    if (originalOrder !== null && originalOrder !== WLM.CONFIG.ORDER_OLDEST) {
      try {
        await WLM.setPlaylistOrder(originalOrder, WLM.getClientContext());
        logMsg(WLM.t('logOrderRestored'));
      } catch (err) {
        logMsg(WLM.t('logOrderRestoreFailed', { message: err.message }));
      }
    }
    return r;
  }

  Object.assign(WLM, {
    deleteEntries,
    deleteOldestN,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WLM;
  }
})();
