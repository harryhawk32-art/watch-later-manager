import test from 'node:test';
import assert from 'node:assert/strict';

/** @type {any} */
let activeChrome = null;

globalThis.chrome = /** @type {any} */ ({
  tabs: {
    query: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.query(...args),
    sendMessage: (/** @type {unknown[]} */ ...args) => activeChrome.tabs.sendMessage(...args),
  },
  scripting: {
    executeScript: (/** @type {unknown[]} */ ...args) => activeChrome.scripting.executeScript(...args),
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

const { isTargetPlaylistUrl, send } = await import('../src/panel/bridge.js');
const { settings, state } = await import('../src/panel/state.js');
const { MSG } = await import('../src/shared/messages.js');

function resetState() {
  state.playlistId = 'WL';
  settings.otherPlaylists = false;
}

test('bridge.isTargetPlaylistUrl: WL always, other playlists only when otherPlaylists is enabled', () => {
  resetState();
  assert.equal(isTargetPlaylistUrl('https://www.youtube.com/playlist?list=WL'), true);
  assert.equal(isTargetPlaylistUrl('https://www.youtube.com/playlist?list=PL1'), false);
  assert.equal(isTargetPlaylistUrl('https://example.com/playlist?list=WL'), false);
  assert.equal(isTargetPlaylistUrl('https://www.youtube.com/watch?v=x'), false);
  assert.equal(isTargetPlaylistUrl(undefined), false);
  settings.otherPlaylists = true;
  assert.equal(isTargetPlaylistUrl('https://www.youtube.com/playlist?list=PL1'), true);
  settings.otherPlaylists = false;
});

test('bridge.send: sends message to active YouTube tab and returns response', async () => {
  resetState();
  /** @type {any[]} */
  const sent = [];
  activeChrome = {
    tabs: {
      /** @param {{ active?: boolean }} q */
      query: async (q) => (q.active ? [{ id: 10, url: 'https://www.youtube.com/playlist?list=WL' }] : []),
      /** @param {number} tabId @param {unknown} payload */
      sendMessage: async (tabId, payload) => {
        sent.push([tabId, payload]);
        return { ok: true, pong: true };
      },
    },
    scripting: { executeScript: async () => [] },
  };
  const res = await send({ type: MSG.PING });
  assert.deepEqual(res, { ok: true, pong: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 10);
  assert.equal(sent[0][1].source, MSG.SOURCE_WLM);
  assert.equal(sent[0][1].playlistId, 'WL');
});

test('bridge.send: falls back to any open YouTube tab when active tab is not YouTube', async () => {
  resetState();
  activeChrome = {
    tabs: {
      /** @param {{ active?: boolean }} q */
      query: async (q) =>
        q.active ? [{ id: 1, url: 'https://example.com' }] : [{ id: 22, url: 'https://www.youtube.com/watch?v=abc' }],
      /** @param {number} tabId */
      sendMessage: async (tabId) => ({ ok: true, tabId }),
    },
    scripting: { executeScript: async () => [] },
  };
  const res = await send({ type: MSG.PING });
  assert.equal(res.tabId, 22);
});

test('bridge.send: throws when no YouTube tab is open', async () => {
  resetState();
  activeChrome = {
    tabs: {
      query: async () => [],
      sendMessage: async () => ({ ok: true }),
    },
    scripting: { executeScript: async () => [] },
  };
  await assert.rejects(() => send({ type: MSG.PING }), /YouTube/);
});

test('bridge.send: updates state.playlistId from tab URL on PING/LIST_ALL when otherPlaylists is enabled', async () => {
  resetState();
  settings.otherPlaylists = true;
  /** @type {any[]} */
  const payloads = [];
  activeChrome = {
    tabs: {
      query: async () => [{ id: 5, url: 'https://www.youtube.com/playlist?list=PL12345' }],
      /** @param {number} _id @param {unknown} payload */
      sendMessage: async (_id, payload) => {
        payloads.push(payload);
        return { ok: true };
      },
    },
    scripting: { executeScript: async () => [] },
  };
  await send({ type: MSG.PING });
  assert.equal(state.playlistId, 'PL12345');
  assert.equal(payloads[0].playlistId, 'PL12345');

  settings.otherPlaylists = false;
  await send({ type: MSG.LIST_ALL });
  assert.equal(state.playlistId, 'WL');
  assert.equal(payloads[1].playlistId, 'WL');
});

test('bridge.send: reinjects content scripts on first sendMessage failure and succeeds', async () => {
  resetState();
  let attempts = 0;
  /** @type {any[]} */
  const executed = [];
  activeChrome = {
    tabs: {
      query: async () => [{ id: 9, url: 'https://www.youtube.com/playlist?list=WL' }],
      sendMessage: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('Receiving end does not exist');
        return { ok: true, recovered: true };
      },
    },
    scripting: {
      /** @param {unknown} req */
      executeScript: async (req) => {
        executed.push(req);
        return [];
      },
    },
  };
  const res = await send({ type: MSG.PING });
  assert.deepEqual(res, { ok: true, recovered: true });
  assert.equal(attempts, 2);
  assert.equal(executed.length, 2);
  assert.deepEqual(executed[0].files, ['src/content/content.bundle.js']);
  assert.deepEqual(executed[1].files, ['src/content/extract.js']);
  assert.equal(executed[1].world, 'MAIN');
});

test('bridge.send: throws errEngineNoResponse when reinjection fails', async () => {
  resetState();
  activeChrome = {
    tabs: {
      query: async () => [{ id: 9, url: 'https://www.youtube.com/playlist?list=WL' }],
      sendMessage: async () => {
        throw new Error('Receiving end does not exist');
      },
    },
    scripting: {
      executeScript: async () => {
        throw new Error('Cannot access contents of url');
      },
    },
  };
  await assert.rejects(() => send({ type: MSG.PING }), /YouTube/);
});

test('bridge.send: retries after reload wait when second sendMessage fails (timeout/invalidated)', async () => {
  resetState();
  let attempts = 0;
  let injectCalls = 0;
  activeChrome = {
    tabs: {
      query: async () => [{ id: 9, url: 'https://www.youtube.com/playlist?list=WL' }],
      sendMessage: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('Could not establish connection');
        return { ok: true, attempt: attempts };
      },
    },
    scripting: {
      executeScript: async () => {
        injectCalls += 1;
        return [];
      },
    },
  };
  const res = await send({ type: MSG.PING });
  assert.equal(res.attempt, 3);
  assert.equal(injectCalls, 4); // 2 files x 2 reinjections
});

test('bridge.send: throws response error or generic error when res.ok is false or empty', async () => {
  resetState();
  activeChrome = {
    tabs: {
      query: async () => [{ id: 9, url: 'https://www.youtube.com/playlist?list=WL' }],
      sendMessage: async () => ({ ok: false, error: 'Custom engine error' }),
    },
    scripting: { executeScript: async () => [] },
  };
  await assert.rejects(() => send({ type: MSG.PING }), /Custom engine error/);

  activeChrome.tabs.sendMessage = async () => null;
  await assert.rejects(() => send({ type: MSG.PING }), /YouTube|error/i);
});
