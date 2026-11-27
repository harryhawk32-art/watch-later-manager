import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

/** @type {((msg: any, sender: any, reply: (res: any) => void) => boolean | void) | null} */
let messageListener = null;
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
    onMessage: {
      addListener: (/** @type {(msg: any, sender: any, reply: (res: any) => void) => boolean | void} */ fn) => {
        messageListener = fn;
      },
    },
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.runtime.sendMessage(...args),
    getURL: (/** @type {string} */ p) => `chrome-extension://test/${p}`,
  },
  sidePanel: {
    setPanelBehavior: async () => {},
  },
  action: {
    onClicked: { addListener: () => {} },
  },
  scripting: {
    executeScript: (/** @type {unknown[]} */ ...args) => activeChrome.scripting.executeScript(...args),
  },
  tabs: {
    onUpdated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
    get: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.get(...args),
    update: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.update(...args),
    reload: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.reload(...args),
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.sendMessage(...args),
    create: async () => ({}),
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

await import('../src/background/index.js');

/**
 * @param {Record<string, any>} [options]
 * @param {Record<string, any>} [store]
 */
function harness(options = {}, store = {}) {
  let video = options.video || 'a';
  let exists = true;
  let tabUrl = options.page || `https://www.youtube.com/watch?v=${video}`;
  let playingVideo = options.playing || video;
  /** @type {Record<string, Function>} */
  const functions = {};
  /** @type {Array<any[]>} */
  const calls = [];
  /** @type {Array<any[]>} */
  const deletionRequests = [];
  const entries = (options.initialIds || ['a', 'b', 'c']).map((/** @type {string} */ videoId) => ({
    videoId,
    setVideoId: videoId,
    title: videoId,
  }));
  let liveEntries = structuredClone(entries);

  activeChrome = {
    storage: {
      local: {
        /** @param {string} key */
        get: async (key) => ({ [key]: structuredClone(store[key]) }),
        /** @param {Record<string, unknown>} value */
        set: async (value) => Object.assign(store, structuredClone(value)),
        /** @param {string} key */
        remove: async (key) => {
          delete store[key];
        },
      },
    },
    runtime: {
      sendMessage: async () => {
        throw new Error('Panel is closed');
      },
    },
    scripting: {
      /** @param {{ func: Function, args?: any[] }} request */
      executeScript: async (request) => {
        functions[request.func?.name] = request.func;
        if (request.func?.name === 'clickYoutubeLink') {
          calls.push(['spa', request.args?.[0]]);
          if (options.navigationFail) throw new Error('Navigation failed');
          if (options.spaFail) return [{ result: false }];
          video = request.args?.[0];
          tabUrl = `https://www.youtube.com/watch?v=${video}`;
          if (!options.urlOnly) playingVideo = video;
          return [{ result: true }];
        }
        if (request.func?.name === 'confirmYoutubePlayback') {
          calls.push(['confirm', request.args?.[0]]);
          return [{ result: !options.neverPlay && playingVideo === request.args?.[0] }];
        }
        return [{ result: playingVideo }];
      },
    },
    tabs: {
      /** @param {number} id */
      get: async (id) => {
        if (!exists) throw new Error('No tab with id: 7');
        return { id, url: tabUrl };
      },
      /** @param {number} id @param {{ url: string }} info */
      update: async (id, { url }) => {
        calls.push(['reload', url]);
        if (options.navigationFail) throw new Error('No tab with id: 7');
        tabUrl = url;
        video = new URL(url).searchParams.get('v');
        if (!options.neverPlay) playingVideo = video;
      },
      reload: async () => {
        calls.push(['reload-current']);
        if (!options.neverPlay) playingVideo = video;
      },
      /** @param {number} id @param {Record<string, any>} message */
      sendMessage: async (id, message) => {
        calls.push([message.type, id]);
        if (message.type === 'wlm-listAll') {
          if (options.scanFail) throw new Error('リスト取得HTTP 503');
          let snapshot = options.entries || liveEntries;
          if (options.recoveredEntries && deletionRequests.length) snapshot = options.recoveredEntries;
          if (options.refreshIds && deletionRequests.length) {
            snapshot = snapshot.map((/** @type {Record<string, unknown>} */ e) => ({
              ...e,
              setVideoId: `${e.setVideoId}-fresh`,
            }));
          }
          return {
            ok: true,
            result: {
              entries: snapshot,
              scan: { pagesFetched: options.invalidSnapshot ? 0 : 1 },
              metadata: { title: options.invalidSnapshot ? '' : 'Watch Later' },
            },
          };
        }
        if (message.type === 'wlm-getProgress') return { ok: true, result: { videoId: video } };
        if (message.type === 'wlm-delete') {
          deletionRequests.push(structuredClone(message.entries));
          if (options.waitDelete) await options.waitDelete;
          const fail =
            options.deleteFail ||
            (options.failFirst && deletionRequests.length === 1) ||
            options.failDeleteAt === deletionRequests.length;
          if (options.transportLost && deletionRequests.length === 1) {
            throw new Error('削除応答の接続が切れました');
          }
          if (!fail) {
            liveEntries = liveEntries.filter(
              (/** @type {{ videoId: string }} */ e) =>
                !message.entries.some((/** @type {{ videoId: string }} */ removed) => removed.videoId === e.videoId),
            );
          }
          return {
            ok: true,
            result: {
              deleted: fail ? [] : message.entries,
              failed: fail ? message.entries : [],
              errors: fail ? [{ message: '削除 API 失敗 status=STATUS_FAILED' }] : [],
            },
          };
        }
        return { ok: true };
      },
    },
  };

  /**
   * @param {Record<string, any>} data
   * @param {Record<string, any>} [sender]
   * @returns {Promise<any>}
   */
  function message(data, sender = {}) {
    return new Promise((resolve) => {
      if (!messageListener) throw new Error('messageListener not registered');
      messageListener(data, sender, resolve);
    });
  }

  return {
    calls,
    store,
    options,
    functions,
    deletionRequests,
    closeTab: () => {
      exists = false;
    },
    start: () =>
      message({
        source: 'wlm-playback-request',
        command: 'start',
        tabId: 7,
        session: { queue: entries, pool: entries, index: 0, playlistId: 'WL', alwaysRandom: false },
      }),
    /** @param {string} action */
    action: (action, id = 7) => message({ source: 'wlm-ui', action }, { tab: { id } }),
    get: () => message({ source: 'wlm-playback-request', command: 'get', tabId: 7 }),
  };
}

test('panel closed: delete, advance by SPA, persist audit and resume after worker restart', async () => {
  const h = harness();
  await h.start();
  const result = await h.action('next');
  assert.equal(result.ok, true);
  assert.equal(result.session.queue[result.session.index].videoId, 'b');
  assert.deepEqual(
    Array.from(result.session.pool, (e) => e.videoId),
    ['b', 'c'],
  );
  assert.equal(result.session.audit.length, 1);
  assert.equal(h.calls.filter((c) => c[0] === 'reload').length, 0);
  const restarted = harness({ video: 'b' }, h.store);
  const next = await restarted.action('skip');
  assert.equal(next.ok, true);
  assert.equal(next.session.queue[next.session.index].videoId, 'c');
  assert.equal(restarted.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
});

test('missing tab: reject before deletion or navigation', async () => {
  const h = harness();
  await h.start();
  h.closeTab();
  assert.equal((await h.action('next')).ok, false);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
});

test('different video or unfinished player: never delete the old queue entry', async () => {
  for (const options of [{ video: 'different' }, { playing: 'different' }]) {
    const h = harness(options);
    await h.start();
    assert.equal((await h.action('next')).ok, false);
    assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
  }
});

test('failed deletion: next and random both stay on the current video', async () => {
  for (const action of ['next', 'random']) {
    const h = harness({ deleteFail: true });
    await h.start();
    assert.equal((await h.action(action)).ok, false);
    assert.equal((await h.get()).session.index, 0);
    assert.equal(h.calls.filter((c) => c[0] === 'spa').length, 0);
  }
});

test('rapid double click: only one deletion is sent', async () => {
  /** @type {() => void} */
  let release = () => {};
  const h = harness({
    waitDelete: new Promise((resolve) => {
      release = () => resolve(undefined);
    }),
  });
  await h.start();
  const first = h.action('next');
  assert.equal((await h.action('next')).ok, false);
  release();
  assert.equal((await first).ok, true);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 1);
});

test('navigation failure: saved deletion is not sent twice on retry', async () => {
  const h = harness({ navigationFail: true });
  await h.start();
  assert.equal((await h.action('next')).ok, false);
  assert.equal((await h.get()).session.audit.length, 1);
  h.options.navigationFail = false;
  const retry = await h.action('next');
  assert.equal(retry.ok, true);
  assert.equal(retry.session.queue[retry.session.index].videoId, 'b');
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 1);
});

test('another tab bootstraps its own session without advancing the first tab', async () => {
  const h = harness();
  await h.start();
  assert.equal((await h.action('next', 8)).ok, true);
  assert.equal((await h.get()).session.index, 0);
  assert.equal(h.store['wlmPlayback:8'].index, 1);
  assert.ok(h.calls.some((c) => c[0] === 'wlm-delete' && c[1] === 8));
});

test('SPA rejection falls back to normal navigation', async () => {
  const h = harness({ spaFail: true });
  await h.start();
  assert.equal((await h.action('skip')).ok, true);
  assert.equal(h.calls.filter((c) => c[0] === 'reload').length, 1);
});

test('interrupted deletion: refetch membership before any repeat deletion', async () => {
  const h = harness();
  await h.start();
  h.store['wlmPlayback:7'].pending = true;
  const restarted = harness({ entries: [{ videoId: 'b', setVideoId: 'b' }] }, h.store);
  assert.equal((await restarted.action('next')).ok, false);
  assert.ok(restarted.calls.some((c) => c[0] === 'wlm-listAll'));
  assert.equal(restarted.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
});

test('URL changes without a player change: fall back and confirm real playback', async () => {
  const h = harness({ urlOnly: true });
  await h.start();
  const result = await h.action('skip');
  assert.equal(result.ok, true);
  assert.equal(h.calls.filter((c) => c[0] === 'reload').length, 1);
  assert.match(h.calls.find((c) => c[0] === 'reload')?.[1], /autoplay=1/);
});

test('player never starts: report failure and keep navigation pending', async () => {
  const h = harness({ neverPlay: true });
  await h.start();
  const result = await h.action('skip');
  assert.equal(result.ok, false);
  assert.match(result.error, /Could not confirm video playback started/);
  assert.ok((await h.get()).session.navigationPending);
  assert.equal((await h.get()).session.index, 0);
});

test('actual playback predicate rejects URL-only changes, buffering and paused media', async () => {
  const h = harness();
  await h.start();
  await h.action('skip');
  const predicate = h.functions.confirmYoutubePlayback;
  const video = { paused: false, readyState: 4, play: () => Promise.resolve() };
  let playing = 'a';
  let playerState = 1;
  const context = {
    document: {
      getElementById: () => ({ getVideoData: () => ({ video_id: playing }), getPlayerState: () => playerState }),
      querySelector: () => video,
    },
  };
  const check = () => vm.runInNewContext(`(${predicate.toString()})('b')`, context);
  assert.equal(check(), false);
  playing = 'b';
  video.readyState = 1;
  assert.equal(check(), false);
  video.readyState = 4;
  video.paused = true;
  assert.equal(check(), false);
  video.paused = false;
  playerState = 3;
  assert.equal(check(), false);
  playerState = 1;
  assert.equal(check(), true);
});

test('never opened panel: first next click fetches WL and removes only the playing member', async () => {
  const h = harness();
  const first = await h.action('next');
  assert.equal(first.ok, true);
  assert.equal(first.session.queue[first.session.index].videoId, 'b');
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-listAll').length, 1);
  assert.equal((await h.action('skip')).ok, true);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-listAll').length, 1);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 1);
});

test('playlist page: first left button starts playback without deleting any video', async () => {
  for (const action of ['next', 'random', 'skip']) {
    const h = harness({ page: 'https://www.youtube.com/playlist?list=WL' });
    const result = await h.action(action);
    assert.equal(result.ok, true);
    assert.equal(result.session.active, true);
    assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
  }
});

test('never opened panel: video outside WL is refused without deletion', async () => {
  const h = harness({ video: 'outside' });
  const result = await h.action('random');
  assert.equal(result.ok, false);
  assert.match(result.error, /not in the target list/);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-delete').length, 0);
});

test('never opened panel: empty WL shows an error without navigation or deletion', async () => {
  const h = harness({ entries: [] });
  const result = await h.action('next');
  assert.equal(result.ok, false);
  assert.match(result.error, /No playable videos in the list/);
  assert.equal(h.calls.filter((c) => ['spa', 'reload', 'wlm-delete'].includes(c[0])).length, 0);
});

test('stale removal ID: refetch the same playlist and retry using the fresh ID', async () => {
  const h = harness({ failFirst: true, refreshIds: true });
  await h.start();
  const result = await h.action('next');
  assert.equal(result.ok, true);
  assert.equal(h.deletionRequests.length, 2);
  assert.equal(h.deletionRequests[1][0].setVideoId, 'a-fresh');
  assert.equal(result.session.queue[result.session.index].setVideoId, 'b-fresh');
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-listAll').length, 1);
});

test('lost delete response: confirmed absence advances without deleting twice', async () => {
  const h = harness({
    transportLost: true,
    recoveredEntries: [
      { videoId: 'b', setVideoId: 'b' },
      { videoId: 'c', setVideoId: 'c' },
    ],
  });
  await h.start();
  const result = await h.action('next');
  assert.equal(result.ok, true);
  assert.equal(h.deletionRequests.length, 1);
  assert.equal(result.session.audit[0].action, 'Confirmed absent on rescan');
  assert.equal(result.session.queue[result.session.index].videoId, 'b');
});

test('failed recovery: keep current video and expose the actual API reason', async () => {
  const h = harness({ deleteFail: true });
  await h.start();
  const result = await h.action('random');
  assert.equal(result.ok, false);
  assert.match(result.error, /STATUS_FAILED/);
  assert.equal(h.deletionRequests.length, 2);
  assert.equal((await h.get()).session.index, 0);
  assert.equal(h.calls.filter((c) => c[0] === 'spa').length, 0);
});

test('incomplete readback is not treated as successful deletion', async () => {
  const h = harness({ failFirst: true, recoveredEntries: [], invalidSnapshot: true });
  await h.start();
  const result = await h.action('next');
  assert.equal(result.ok, false);
  assert.equal(h.deletionRequests.length, 1);
  assert.equal((await h.get()).session.audit.length, 0);
});

test('eight consecutive videos recover a sixth deletion failure and continue', async () => {
  const h = harness({
    initialIds: Array.from({ length: 10 }, (_, i) => `v${i}`),
    video: 'v0',
    failDeleteAt: 6,
    refreshIds: true,
  });
  await h.start();
  for (let i = 0; i < 8; i++) assert.equal((await h.action('next')).ok, true);
  assert.equal(h.deletionRequests.length, 9);
  assert.equal((await h.get()).session.audit.length, 8);
  assert.equal(h.calls.filter((c) => c[0] === 'wlm-listAll').length, 1);
});

test('scan cache: bootstrap uses a fresh cached list instead of scanning', async () => {
  const store = {
    'wlmPoolCache:WL:anon': {
      savedAt: Date.now(),
      entries: [
        { videoId: 'a', setVideoId: 'a', title: 'a' },
        { videoId: 'b', setVideoId: 'b', title: 'b' },
      ],
    },
  };
  const h = harness({ scanFail: true }, store);
  const result = await h.action('skip');
  assert.equal(result.ok, true);
  assert.equal(result.session.queue[result.session.index].videoId, 'b');
});

test('scan cache: a cached session rescans and repairs a stale setVideoId before deleting', async () => {
  const store = {
    'wlmPoolCache:WL:anon': {
      savedAt: Date.now(),
      entries: [
        { videoId: 'a', setVideoId: 'STALE', title: 'a' },
        { videoId: 'b', setVideoId: 'b', title: 'b' },
        { videoId: 'c', setVideoId: 'c', title: 'c' },
      ],
    },
  };
  const h = harness({ initialIds: ['a', 'b', 'c'] }, store);
  const result = await h.action('next');
  assert.equal(result.ok, true);
  assert.equal(h.deletionRequests.length, 1);
  assert.equal(h.deletionRequests[0][0].setVideoId, 'a');
});
