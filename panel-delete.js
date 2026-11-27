(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});
  const P = (globalThis.__wlmPanel = globalThis.__wlmPanel || {});

  let undoState = null;
  let undoTimer = null;

  function showUndoToast(entry) {
    undoState = { ...entry };
    const toast = P.$('wlm-undo');
    if (!toast) return;
    toast.textContent = '';
    const label = document.createElement('span');
    label.textContent = WLM.t('undoDeleted', { title: WLM.safeText(entry.title) || entry.videoId });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wlm-btn wlm-btn-primary';
    btn.textContent = WLM.t('undoBtn');
    btn.addEventListener('click', () => undoDelete());
    toast.appendChild(label);
    toast.appendChild(btn);
    toast.hidden = false;
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndoToast, 8000);
  }

  function hideUndoToast() {
    const toast = P.$('wlm-undo');
    if (toast) toast.hidden = true;
    undoState = null;
  }

  async function undoDelete() {
    if (!undoState) return;
    const e = undoState;
    hideUndoToast();
    try {
      await P.send({ type: 'wlm-add', videoId: e.videoId });
      P.state.entries = [e, ...P.state.entries.filter((x) => x.videoId !== e.videoId)];
      P.saveCache();
      P.renderStats();
      P.renderList();
      P.log(WLM.t('logUndoSuccess', { title: e.title }));
    } catch (err) {
      P.setStatus(err.message, 'err');
      P.log(WLM.t('logUndoFailed', { title: e.title, message: err.message }));
    }
  }

  function confirmModal({ title, body, okLabel = WLM.t('modalExecute'), cancelLabel = WLM.t('modalCancel'), danger = false, onOk }) {
    const overlay = document.createElement('div');
    overlay.className = 'wlm-overlay';
    const modal = document.createElement('div');
    modal.className = 'wlm-modal';
    const titleEl = document.createElement('h3');
    titleEl.className = 'wlm-m-title';
    titleEl.textContent = title;
    const bodyEl = document.createElement('div');
    bodyEl.className = 'wlm-m-body';
    if (typeof body === 'string') bodyEl.textContent = body;
    else if (body instanceof Node) bodyEl.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'wlm-m-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'wlm-btn wlm-btn-ghost';
    cancelBtn.dataset.act = 'cancel';
    cancelBtn.textContent = cancelLabel;
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = `wlm-btn ${danger ? 'wlm-btn-danger' : 'wlm-btn-primary'}`;
    okBtn.dataset.act = 'ok';
    okBtn.textContent = okLabel;
    actions.append(cancelBtn, okBtn);
    modal.append(titleEl, bodyEl, actions);
    overlay.appendChild(modal);
    overlay.addEventListener('click', (ev) => {
      const act = ev.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'cancel') overlay.remove();
      else if (act === 'ok') {
        overlay.remove();
        onOk?.();
      }
    });
    document.body.appendChild(overlay);
    return overlay;
  }

  function deletable(targets) {
    return targets.filter((e) => e.setVideoId || e.videoId);
  }

  function deletePlanText(targets, label) {
    const box = document.createElement('div');
    const head = document.createElement('p');
    head.className = 'wlm-m-desc';
    head.textContent = WLM.t('deletePlanDesc', { label, count: targets.length });
    box.appendChild(head);
    const sample = targets.slice(0, 8);
    const ul = document.createElement('ul');
    ul.className = 'wlm-m-sample';
    for (const e of sample) {
      const li = document.createElement('li');
      li.textContent = `${e.title || e.videoId} (${e.channelName || WLM.t('unknownChannel')}${e.lengthText ? ` / ${e.lengthText}` : ''})`;
      ul.appendChild(li);
    }
    box.appendChild(ul);
    if (targets.length > sample.length) {
      const more = document.createElement('p');
      more.className = 'wlm-m-more';
      more.textContent = WLM.t('deletePlanMore', { count: targets.length - sample.length });
      box.appendChild(more);
    }
    if (targets.length === 0) {
      const none = document.createElement('p');
      none.className = 'wlm-m-none';
      none.textContent = WLM.t('deletePlanNone');
      box.appendChild(none);
    }
    return box;
  }

  function showDeleteConfirm(targets, label, executor, bodyOverride) {
    const list = deletable(targets);
    confirmModal({
      title: WLM.t('confirmTitle', { label }),
      body: bodyOverride || deletePlanText(list, label),
      okLabel: P.settings.dryRun ? WLM.t('modalPreview') : WLM.t('modalExecute'),
      danger: !P.settings.dryRun,
      onOk: () => {
        if (P.settings.dryRun) {
          P.log(WLM.t('logDryRunBatch', { label, count: list.length }));
          for (const e of list.slice(0, 5)) P.log(`  - ${e.title}`);
          if (list.length > 5) P.log(WLM.t('logDryRunMore', { count: list.length - 5 }));
          return;
        }
        executor(list, label);
      },
    });
  }

  function applyResults(res, label) {
    const removed = new Set(res.deleted.map((e) => e.videoId));
    if (res.deleted.length > 0) {
      P.state.entries = P.state.entries.filter((e) => !removed.has(e.videoId));
      for (const e of res.deleted) P.pushAudit(e, label);
      P.saveCache();
    }
    P.renderStats();
    P.renderList();
    const failSuffix = res.failed.length > 0 ? WLM.t('logApplyResultFailed', { failed: res.failed.length }) : '';
    P.log(`${WLM.t('logApplyResult', { label, deleted: res.deleted.length })}${failSuffix}`);
  }

  async function deleteOne(e) {
    if (P.state.busy || !(e.setVideoId || e.videoId)) return;
    P.setBusy(true);
    try {
      const res = await P.send({ type: 'wlm-delete', entries: [e], opts: { batchSize: 1, throttleMs: 0, allowRescan: false } });
      applyResults(res.result, WLM.t('labelDelete'));
      if (res.result.deleted.length > 0) {
        showUndoToast(res.result.deleted[0]);
        // Advance to next video if the currently playing video was deleted from its row
        if (P.qw.active && P.qw.queue[P.qw.index]?.videoId === e.videoId) {
          P.qw.index += 1;
          await P.qwLoad();
        }
      }
    } catch (err) {
      P.setStatus(err.message, 'err');
      P.log(WLM.t('logDeleteFailed', { title: e.title, message: err.message }));
    } finally {
      P.setBusy(false);
    }
  }

  async function runDelete(targets, label, opts = {}) {
    if (P.state.busy) return;
    if (!targets.length) {
      P.log(WLM.t('logNoTargets', { label }));
      return;
    }
    P.setBusy(true);
    P.log(WLM.t('logDeleteStart', { label, count: targets.length }));
    try {
      const res = await P.send({
        type: 'wlm-delete',
        entries: targets,
        opts: {
          batchSize: P.settings.batchSize,
          throttleMs: P.settings.throttleMs,
          retryDelayMs: P.settings.retryDelayMs,
          maxRetries: P.settings.maxRetries,
          allowRescan: true,
          ...opts,
        },
      });
      applyResults(res.result, label);
    } catch (err) {
      P.setStatus(err.message, 'err');
      P.log(WLM.t('logActionFailed', { label, message: err.message }));
    } finally {
      P.setBusy(false);
    }
  }

  async function runDeleteOldest(n) {
    if (P.state.busy) return;
    P.setBusy(true);
    P.log(WLM.t('logDeleteOldestRunning', { n }));
    const label = WLM.t('labelDeleteOldest', { n });
    try {
      const res = await P.send({
        type: 'wlm-deleteOldestN',
        n,
        opts: { batchSize: P.settings.batchSize, throttleMs: P.settings.throttleMs, scanThrottleMs: P.settings.scanThrottleMs },
      });
      applyResults(res.result, label);
    } catch (err) {
      P.setStatus(err.message, 'err');
      P.log(WLM.t('logActionFailed', { label, message: err.message }));
    } finally {
      P.setBusy(false);
    }
  }

  Object.assign(P, {
    showDeleteConfirm,
    deleteOne,
    runDelete,
    runDeleteOldest,
    applyResults,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = P;
  }
})();
