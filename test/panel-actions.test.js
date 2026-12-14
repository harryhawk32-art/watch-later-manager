import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubElement, installDomStub } from './helpers/dom-stub.js';

const dom = installDomStub('https://www.youtube.com/playlist?list=WL');

/** @type {any} */
let activeChrome = null;
/** @type {Array<() => void>} */
const rafQueue = [];

globalThis.chrome = /** @type {any} */ ({
  tabs: {
    query: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.query(...args),
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.sendMessage(...args),
  },
  scripting: {
    executeScript: async () => [],
  },
});
globalThis.setTimeout = /** @type {typeof setTimeout} */ (/** @type {unknown} */ (() => rafQueue.length + 1));
globalThis.clearTimeout = () => {};
globalThis.requestAnimationFrame = /** @type {typeof requestAnimationFrame} */ (
  /** @type {unknown} */ (/** @type {() => void} */ cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  }
);
// Model DocumentFragment child-moving semantics on top of the stub elements.
dom.doc.createDocumentFragment = () => {
  const frag = createStubElement('div');
  frag._isFragment = true;
  const originalAppendChild = frag.appendChild.bind(frag);
  frag.appendChild = (/** @type {any} */ child) => originalAppendChild(child);
  return frag;
};

/** @param {any} el */
function modelFragmentAppend(el) {
  const original = el.appendChild.bind(el);
  el.appendChild = (/** @type {any} */ child) => {
    if (child && child._isFragment) {
      for (const c of [...child._children]) original(c);
      child._children.length = 0;
      child.parentElement = el;
      return child;
    }
    return original(child);
  };
}

const listEl = createStubElement('div');
listEl.id = 'wlm-list';
modelFragmentAppend(listEl);
dom.doc.body.appendChild(listEl);

const undoEl = createStubElement('div');
undoEl.id = 'wlm-undo';
undoEl.hidden = true;
dom.doc.body.appendChild(undoEl);

const { deleteOne, exportJson } = await import('../src/panel/actions.js');
const { renderList } = await import('../src/panel/list.js');
const { state } = await import('../src/panel/state.js');

/** @param {Record<string, any>} [overrides] */
function stubChrome(overrides = {}) {
  /** @type {any[]} */
  const sent = [];
  activeChrome = {
    tabs: {
      query: async (/** @type {any} */ q) =>
        q?.active ? [{ id: 9, url: 'https://www.youtube.com/playlist?list=WL' }] : [],
      /** @param {number} _id @param {any} payload */
      sendMessage: async (_id, payload) => {
        sent.push(payload);
        if (payload.type === 'wlm-delete') {
          return { ok: true, result: { deleted: payload.entries, failed: [], errors: [] } };
        }
        return { ok: true, result: { videoId: payload.videoId } };
      },
    },
    scripting: { executeScript: async () => [] },
  };
  Object.assign(activeChrome.tabs, overrides);
  return { sent };
}

function flushOneFrame() {
  const cb = rafQueue.shift();
  if (cb) cb();
}

function flushAllFrames() {
  while (rafQueue.length > 0) flushOneFrame();
}

test('exportJson: backup payload carries playlist metadata and sort state', async () => {
  state.entries = [{ videoId: 'v1', setVideoId: 's1', title: 'A' }];
  state.meta = { title: 'Watch Later', playlistId: 'WL' };
  state.sortState = { selectedOrder: 2 };
  /** @type {any} */
  let capturedBlob = null;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (/** @type {any} */ blob) => {
    capturedBlob = blob;
    return 'blob:mock';
  };
  URL.revokeObjectURL = () => {};
  try {
    exportJson();
    const payload = JSON.parse(await capturedBlob.text());
    assert.equal(payload.metadata.title, 'Watch Later');
    assert.equal(payload.sortState.selectedOrder, 2);
    assert.equal(payload.entries.length, 1);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test('undoDelete: reinserted entry does not keep the stale setVideoId', async () => {
  const { sent } = stubChrome();
  const entry = { videoId: 'v1', setVideoId: 's1', title: 'A' };
  state.entries = [entry];
  state.busy = false;
  await deleteOne(/** @type {any} */ (entry));
  assert.equal(state.entries.length, 0);
  assert.equal(undoEl.hidden, false);
  const undoButton = undoEl._children[1];
  const click = undoButton._listeners.get('click')[0];
  await click();
  assert.equal(sent.filter((m) => m.type === 'wlm-add').length, 1);
  assert.equal(state.entries[0].videoId, 'v1');
  assert.ok(!state.entries[0].setVideoId, 'stale setVideoId must be cleared on undo reinsert');
});

test('renderList: a superseded chunked render does not append stale rows', () => {
  rafQueue.length = 0; // drop frames queued by earlier tests
  const make = (/** @type {string} */ prefix, /** @type {number} */ count) =>
    Array.from({ length: count }, (_, i) => ({
      videoId: `${prefix}-${i + 1}`,
      setVideoId: `s-${prefix}-${i + 1}`,
      title: `${prefix} ${i + 1}`,
      channelName: 'Ch',
      lengthText: '1:00',
      percentWatched: 0,
    }));
  state.entries = /** @type {any} */ (make('old', 250));
  renderList();
  flushOneFrame(); // first 200 old rows appended, remainder queued
  assert.equal(listEl._children.length, 200);

  state.entries = /** @type {any} */ (make('new', 3));
  listEl._children.length = 0; // stand-in for the DOM clear in textContent = ''
  renderList();
  flushAllFrames();

  /** @type {any[]} */
  const renderedRows = listEl._children;
  assert.deepEqual(
    renderedRows.map((c) => c.dataset.vid),
    ['new-1', 'new-2', 'new-3'],
  );
});
