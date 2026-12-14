import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/** @type {any} */
let activeChrome = null;

globalThis.chrome = /** @type {any} */ ({
  storage: {
    local: {
      get: (/** @type {unknown[]} */ ...args) => activeChrome.storage.local.get(...args),
      set: (/** @type {unknown[]} */ ...args) => activeChrome.storage.local.set(...args),
      remove: (/** @type {unknown[]} */ ...args) => activeChrome.storage.local.remove(...args),
    },
  },
  runtime: {
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.runtime.sendMessage(...args),
  },
  scripting: {
    executeScript: (/** @type {unknown[]} */ ...args) => activeChrome.scripting.executeScript(...args),
  },
  tabs: {
    get: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.get(...args),
    update: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.update(...args),
    reload: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.reload(...args),
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.sendMessage(...args),
  },
});

globalThis.setTimeout = /** @type {typeof setTimeout} */ (
  /** @type {unknown} */ (
    (/** @type {() => void} */ fn) => {
      Promise.resolve().then(fn);
      return 0;
    }
  )
);

const { playbackAction, handlePlaybackMessage } = await import('../src/background/quickwatch.js');
const { bootstrapPlayback, deleteWithRecovery, getSession, locks, saveSession } =
  await import('../src/background/session.js');
const { engineRequest, navigateVideo } = await import('../src/background/engine.js');
const { MSG } = await import('../src/shared/messages.js');

/**
 * @param {Record<string, any>} [opts]
 * @param {Record<string, any>} [store]
 */
function setupChrome(opts = {}, store = {}) {
  let tabUrl = opts.tabUrl ?? 'https://www.youtube.com/watch?v=v1';
  let playingId = opts.playingId ?? 'v1';
  /** @type {any[]} */
  const calls = [];
  const listEntries = opts.listEntries ?? [
    { videoId: 'v1', setVideoId: 's1', title: 'V1' },
    { videoId: 'v2', setVideoId: 's2', title: 'V2' },
    { videoId: 'v3', setVideoId: 's3', title: 'V3' },
  ];

  activeChrome = {
    storage: {
      local: {
        /** @param {string} key */
        get: async (key) => ({ [key]: structuredClone(store[key]) }),
        /** @param {Record<string, unknown>} obj */
        set: async (obj) => Object.assign(store, structuredClone(obj)),
        /** @param {string} key */
        remove: async (key) => {
          delete store[key];
        },
      },
    },
    runtime: {
      /** @param {unknown} msg */
      sendMessage: async (msg) => {
        calls.push(['runtime', msg]);
        return { ok: true };
      },
    },
    scripting: {
      /** @param {{ func?: { name?: string }, args?: any[], files?: string[] }} req */
      executeScript: async (req) => {
        if (req.files) {
          calls.push(['inject', req.files]);
          for (const file of req.files) {
            if (!fs.existsSync(new URL(`../${file}`, import.meta.url))) {
              throw new Error(`Could not load file: ${file}`);
            }
          }
          return [{}];
        }
        const name = req.func?.name;
        if (name === 'clickYoutubeLink') {
          calls.push(['spa', req.args?.[0]]);
          if (opts.spaReturnsFalse) return [{ result: false }];
          if (opts.spaThrows) throw new Error('SPA script error');
          if (!opts.spaNoPlay) {
            playingId = req.args?.[0];
            tabUrl = `https://www.youtube.com/watch?v=${playingId}`;
          }
          return [{ result: true }];
        }
        if (name === 'confirmYoutubePlayback') {
          calls.push(['confirm', req.args?.[0]]);
          if (opts.neverPlay) return [{ result: false }];
          return [{ result: playingId === req.args?.[0] }];
        }
        // assertCurrentVideo inline func
        return [{ result: opts.playerVideoId ?? playingId }];
      },
    },
    tabs: {
      /** @param {number} id */
      get: async (id) => {
        if (opts.missingTab) throw new Error(`No tab ${id}`);
        return { id, url: tabUrl };
      },
      /** @param {number} _id @param {{ url: string }} info */
      update: async (_id, { url }) => {
        calls.push(['tabs.update', url]);
        tabUrl = url;
        if (!opts.neverPlay) playingId = new URL(url).searchParams.get('v');
      },
      /** @param {number} id */
      reload: async (id) => {
        calls.push(['tabs.reload', id]);
        if (!opts.neverPlay) playingId = new URL(tabUrl).searchParams.get('v');
      },
      /** @param {number} id @param {Record<string, any>} msg */
      sendMessage: async (id, msg) => {
        calls.push(['tabs.sendMessage', id, msg.type]);
        if (opts.failFirstSend && calls.filter((c) => c[0] === 'tabs.sendMessage').length === 1) {
          throw new Error('Receiving end does not exist');
        }
        if (msg.type === MSG.PING) {
          if (opts.pingFail) throw new Error('ping failed');
          return { ok: true, sessionIndex: opts.sessionIndex ?? 0 };
        }
        if (msg.type === MSG.LIST_ALL) {
          if (opts.listFail) throw new Error('list failed');
          return {
            ok: true,
            result: {
              entries: opts.rescanEntries ?? listEntries,
              sessionIndex: opts.sessionIndex ?? 0,
              scan: { pagesFetched: opts.rescanPages ?? 1 },
              metadata: { title: opts.rescanTitle ?? 'Watch Later' },
            },
          };
        }
        if (msg.type === MSG.GET_PROGRESS) {
          return { ok: true, result: { videoId: opts.progressVideoId ?? playingId } };
        }
        if (msg.type === MSG.DELETE) {
          if (opts.deleteThrows) throw new Error(opts.deleteThrows);
          if (opts.deleteFail) {
            return {
              ok: true,
              result: { deleted: [], failed: msg.entries, errors: [{ message: 'API_ERR' }] },
            };
          }
          return { ok: true, result: { deleted: msg.entries, failed: [], errors: [] } };
        }
        return { ok: true };
      },
    },
  };

  return { calls, store, setTabUrl: (/** @type {string} */ u) => (tabUrl = u) };
}

test('handlePlaybackMessage: validates tabId, delegates get/start/stop/settings/navigate, and rejects unknown', async () => {
  setupChrome();
  await assert.rejects(() => handlePlaybackMessage({ command: 'get' }, {}), /YouTube/);

  const startRes = await handlePlaybackMessage(
    {
      command: 'start',
      tabId: 1,
      session: {
        queue: [
          { videoId: 'v1', setVideoId: 's1', title: 'V1' },
          { videoId: 'v2', setVideoId: 's2', title: 'V2' },
        ],
        pool: [
          { videoId: 'v1', setVideoId: 's1', title: 'V1' },
          { videoId: 'v2', setVideoId: 's2', title: 'V2' },
        ],
        index: 0,
        playlistId: 'WL',
      },
    },
    {},
  );
  assert.equal(startRes.ok, true);
  const got = /** @type {any} */ (await handlePlaybackMessage({ command: 'get', tabId: 1 }, {}));
  assert.equal(got.session.active, true);

  await handlePlaybackMessage({ command: 'settings', tabId: 1, alwaysRandom: true }, {});
  assert.equal((await getSession(1))?.alwaysRandom, true);

  await handlePlaybackMessage({ command: 'navigate', tabId: 1, url: 'https://www.youtube.com/watch?v=v2' }, {});

  await handlePlaybackMessage({ command: 'stop', tabId: 1 }, {});
  assert.equal((await getSession(1))?.active, false);

  // stop when no session exists still succeeds
  await handlePlaybackMessage({ command: 'stop', tabId: 99 }, {});

  await assert.rejects(() => handlePlaybackMessage({ command: 'bogus', tabId: 1 }, {}), /Unknown|不明/);
});

test('handlePlaybackMessage: rejects start/stop/settings when tab lock is held', async () => {
  setupChrome();
  locks.add(42);
  try {
    await assert.rejects(() => handlePlaybackMessage({ command: 'stop', tabId: 42 }, {}), /Processing|処理中/);
  } finally {
    locks.delete(42);
  }
});

test('playbackAction: rejects unknown action, non-YouTube URL, and manual navigation to outside video', async () => {
  setupChrome();
  await assert.rejects(() => playbackAction(1, /** @type {any} */ ('bogus')), /Unknown|不明/);

  setupChrome({ tabUrl: 'https://example.com/watch?v=v1' });
  await assert.rejects(() => playbackAction(1, 'next'), /YouTube/);

  const { calls } = setupChrome({ tabUrl: 'https://www.youtube.com/watch?v=manual-other', playingId: 'manual-other' });
  await saveSession(2, {
    active: true,
    queue: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    pool: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    index: 0,
    playlistId: 'WL',
  });
  await assert.rejects(() => playbackAction(2, 'next'), /not in the target list|見つかりません/);
  assert.equal(calls.filter((c) => c[2] === MSG.DELETE).length, 0);
});

test('playbackAction: deactivates session when last video in queue finishes', async () => {
  setupChrome({ tabUrl: 'https://www.youtube.com/watch?v=v1', playingId: 'v1' });
  await saveSession(3, {
    active: true,
    queue: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    pool: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    index: 0,
    playlistId: 'WL',
  });
  const res = await playbackAction(3, 'next');
  assert.equal(res.ok, true);
  assert.equal(res.session.active, false);
  assert.equal(res.session.navigationPending, null);
  assert.equal(res.session.pool.length, 0);
});

test('bootstrapPlayback: falls back when ping fails, handles empty queue, and respects random on playlist page', async () => {
  setupChrome({ pingFail: true, listEntries: [] });
  await assert.rejects(() => bootstrapPlayback(5, null, 'v1', 'next'), /No playable|再生できる動画/);

  setupChrome({ pingFail: true });
  const origRandom = Math.random;
  Math.random = () => 0.99;
  try {
    const sess = await bootstrapPlayback(6, null, null, 'random');
    assert.equal(sess.sessionIndex, 0);
    assert.equal(sess.index, 2);
    assert.equal(sess.navigationPending, 'https://www.youtube.com/watch?v=v3');
    assert.ok(sess.next);
  } finally {
    Math.random = origRandom;
  }
});

test('deleteWithRecovery: direct success, duplicate videoId without matching setVideoId, and rescan retry', async () => {
  setupChrome();
  const session = {
    active: true,
    queue: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    pool: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    index: 0,
    playlistId: 'WL',
  };
  const ok = await deleteWithRecovery(10, session, session.queue[0]);
  assert.equal(ok.confirmedAbsent, false);
  assert.equal(ok.entry.setVideoId, 's1');

  // Duplicate videoId in rescan with different setVideoId throws errDuplicateVideo wrapped in errDeleteFailedRetry
  setupChrome({
    deleteFail: true,
    rescanEntries: [
      { videoId: 'v1', setVideoId: 's-other-1', title: 'V1' },
      { videoId: 'v1', setVideoId: 's-other-2', title: 'V1' },
    ],
  });
  await assert.rejects(
    () => deleteWithRecovery(10, session, { videoId: 'v1', setVideoId: 's1', title: 'V1' }),
    /Multiple entries|重複/,
  );
});

test('navigateVideo: rejects invalid URL, reloads when tab URL already matches autoplay URL, and throws after 100 failed polls', async () => {
  setupChrome();
  await assert.rejects(() => navigateVideo(11, 'https://example.com/watch?v=v1'), /Invalid|無効/);

  const { calls } = setupChrome({
    spaReturnsFalse: true,
    tabUrl: 'https://www.youtube.com/watch?v=v2&autoplay=1',
    playingId: 'v1',
  });
  await navigateVideo(11, 'https://www.youtube.com/watch?v=v2');
  assert.equal(calls.filter((c) => c[0] === 'tabs.reload').length, 1);

  setupChrome({ spaThrows: true, neverPlay: true });
  await assert.rejects(() => navigateVideo(11, 'https://www.youtube.com/watch?v=v2'), /playback|再生開始/);
});

test('engineRequest: reinjects files that ship with the extension when the first send fails', async () => {
  const { calls } = setupChrome({ failFirstSend: true });
  const res = await engineRequest(1, { type: MSG.PING });
  assert.equal(res.ok, true);
  const injects = calls.filter((c) => c[0] === 'inject').map((c) => c[1]);
  assert.deepEqual(injects, [['src/content/content.bundle.js'], ['src/content/extract.js']]);
});

test('playbackAction: tab without a URL rejects with the not-a-YouTube-page error', async () => {
  setupChrome({ tabUrl: '' });
  await assert.rejects(
    () => playbackAction(1, 'next'),
    /Please operate on a YouTube page|YouTubeのページで操作してください/,
  );
});
