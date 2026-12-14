import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubElement, installDomStub } from './helpers/dom-stub.js';

const dom = installDomStub('https://www.youtube.com/playlist?list=WL');

/** @type {((req: any, sender: any, sendResponse: (res: any) => void) => boolean | void) | null} */
let contentListener = null;
/** @type {any[]} */
const runtimeMessages = [];
/** @type {(url: string, init?: any) => Promise<any>} */
let activeFetch = async () => ({ ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }), text: async () => '' });

globalThis.chrome = /** @type {any} */ ({
  runtime: {
    id: 'test-ext-id',
    onMessage: {
      /** @param {(req: any, sender: any, sendResponse: (res: any) => void) => boolean | void} fn */
      addListener(fn) {
        contentListener = fn;
      },
    },
    /** @param {unknown} msg */
    sendMessage: async (msg) => {
      runtimeMessages.push(msg);
      return { ok: false };
    },
  },
});

globalThis.fetch = (url, init) => activeFetch(String(url), init);
globalThis.setTimeout = /** @type {typeof setTimeout} */ (
  /** @type {unknown} */ (
    (/** @type {() => void} */ fn) => {
      Promise.resolve().then(fn);
      return 0;
    }
  )
);

await import('../src/content/main.js');
const { setLiftedPayload } = await import('../src/content/innertube.js');
const { hideControlsBar, isControlsVisible, renderControlsBar, setControlsRequested } =
  await import('../src/content/controls.js');
const { MSG } = await import('../src/shared/messages.js');

/**
 * @param {any} req
 * @returns {Promise<{ handled: boolean | undefined, response: any }>}
 */
function dispatchMessage(req) {
  return new Promise((resolve) => {
    if (!contentListener) throw new Error('contentListener not registered');
    let responded = false;
    const ret = contentListener(req, {}, (res) => {
      responded = true;
      resolve({ handled: Boolean(ret), response: res });
    });
    if (!ret) {
      queueMicrotask(() => {
        if (!responded) resolve({ handled: undefined, response: undefined });
      });
    }
  });
}

function setLiftedReady() {
  setLiftedPayload({
    ytcfg: {
      INNERTUBE_API_KEY: 'test-api-key',
      INNERTUBE_CLIENT_VERSION: '2.20260101.00.00',
      SESSION_INDEX: '2',
    },
    ytInitialData: {},
  });
}

test('handleMessage: ignores null or non-wlm source messages without responding', async () => {
  const r1 = await dispatchMessage(null);
  assert.equal(r1.handled, undefined);
  assert.equal(r1.response, undefined);

  const r2 = await dispatchMessage({ source: 'other', type: MSG.PING });
  assert.equal(r2.handled, undefined);
  assert.equal(r2.response, undefined);
});

test('handleMessage: SHOW_CONTROLS, SET_CONTROLS_ENABLED, NAVIGATION_STARTED, HIDE_CONTROLS', async () => {
  try {
    const show = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.SHOW_CONTROLS });
    assert.equal(show.handled, true);
    assert.deepEqual(show.response, { ok: true });
    assert.equal(isControlsVisible(), true);

    const enabled = await dispatchMessage({
      source: MSG.SOURCE_WLM,
      type: MSG.SET_CONTROLS_ENABLED,
      enabled: true,
    });
    assert.deepEqual(enabled.response, { ok: true });
    const bar = dom.doc.getElementById('wlm-player-controls');
    assert.ok(bar);
    assert.equal(bar.style.opacity, '1');

    const nav = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.NAVIGATION_STARTED });
    assert.deepEqual(nav.response, { ok: true });
    assert.ok(dom.doc.getElementById('wlm-controls-status'));

    const hide = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.HIDE_CONTROLS });
    assert.deepEqual(hide.response, { ok: true });
    assert.equal(isControlsVisible(), false);
  } finally {
    hideControlsBar();
  }
});

test('handleMessage: GET_PROGRESS returns null result when no video element exists, and video stats when present', async () => {
  dom.resetSelectors();
  dom.loc.setUrl('https://www.youtube.com/watch?v=vid-99');
  const empty = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.GET_PROGRESS });
  assert.deepEqual(empty.response, { ok: true, result: null, controlsVisible: false });

  dom.selectorMap.set('video', { currentTime: 12.5, duration: 100, ended: false, paused: true });
  const withVideo = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.GET_PROGRESS });
  assert.deepEqual(withVideo.response, {
    ok: true,
    result: {
      currentTime: 12.5,
      duration: 100,
      ended: false,
      paused: true,
      videoId: 'vid-99',
    },
    controlsVisible: false,
  });
});

test('handleMessage: PING returns target status, keySource, lifted flags, and sessionIndex', async () => {
  setLiftedReady();
  dom.loc.setUrl('https://www.youtube.com/playlist?list=WL');
  const res = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.PING });
  assert.deepEqual(res.response, {
    ok: true,
    isTarget: true,
    playlistId: 'WL',
    ready: true,
    keySource: 'page',
    liftedYtcfg: true,
    liftedInitialData: true,
    sessionIndex: '2',
  });
});

test('handleMessage: LIST_ALL, DELETE, ADD, DELETE_OLDEST_N, SET_SORT dispatch and return expected shapes', async () => {
  setLiftedReady();
  /** @type {unknown[]} */
  const setOrderValues = [];
  activeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('browse/edit_playlist')) {
      if (body.actions?.[0]?.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER') {
        setOrderValues.push(body.actions[0].playlistVideoOrder);
        return {
          ok: true,
          json: async () => ({
            status: 'STATUS_SUCCEEDED',
          }),
        };
      }
      return { ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }) };
    }
    return {
      ok: true,
      json: async () => ({
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [
              {
                tabRenderer: {
                  content: {
                    sectionListRenderer: {
                      contents: [
                        {
                          itemSectionRenderer: {
                            contents: [
                              {
                                playlistVideoListRenderer: {
                                  sortFilterMenu: {
                                    sortFilterSubMenuRenderer: {
                                      subMenuItems: [
                                        {
                                          title: 'Oldest',
                                          selected: true,
                                          serviceEndpoint: {
                                            playlistEditEndpoint: {
                                              actions: [
                                                { action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: 2 },
                                              ],
                                            },
                                          },
                                        },
                                      ],
                                    },
                                  },
                                  contents: [
                                    {
                                      playlistVideoRenderer: {
                                        videoId: 'v1',
                                        title: { simpleText: 'V1' },
                                        menu: {
                                          menuRenderer: {
                                            items: [
                                              {
                                                menuServiceItemRenderer: {
                                                  serviceEndpoint: {
                                                    playlistEditEndpoint: {
                                                      actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId: 's1' }],
                                                    },
                                                  },
                                                },
                                              },
                                            ],
                                          },
                                        },
                                      },
                                    },
                                  ],
                                },
                              },
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      }),
    };
  };

  const listRes = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.LIST_ALL, quiet: true, throttleMs: 0 });
  assert.equal(listRes.response.ok, true);
  assert.equal(listRes.response.result.entries.length, 1);
  assert.equal(listRes.response.result.sessionIndex, '2');

  const delRes = await dispatchMessage({
    source: MSG.SOURCE_WLM,
    type: MSG.DELETE,
    entries: [{ videoId: 'v1', setVideoId: 's1', title: 'V1' }],
    opts: { throttleMs: 0 },
  });
  assert.equal(delRes.response.ok, true);
  assert.equal(delRes.response.result.deleted.length, 1);

  const addRes = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.ADD, videoId: 'v2' });
  assert.deepEqual(addRes.response, { ok: true, result: { videoId: 'v2' } });

  const oldRes = await dispatchMessage({
    source: MSG.SOURCE_WLM,
    type: MSG.DELETE_OLDEST_N,
    n: 1,
    opts: { scanThrottleMs: 0, throttleMs: 0 },
  });
  assert.equal(oldRes.response.ok, true);
  assert.equal(oldRes.response.result.deleted.length, 1);

  const badSort = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.SET_SORT, order: 'not-a-number' });
  assert.equal(badSort.response.ok, false);
  assert.match(badSort.response.error, /sort|並び順/i);

  const floatSort = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.SET_SORT, order: 1.5 });
  assert.equal(floatSort.response.ok, false);
  assert.match(floatSort.response.error, /sort|並び順/i);
  assert.ok(!setOrderValues.includes(1.5), 'fractional sort order must not reach the API');

  const okSort = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.SET_SORT, order: 2 });
  assert.equal(okSort.response.ok, true);
  assert.equal(okSort.response.result.sortState.selectedOrder, 2);
});

test('handleMessage: unknown type and thrown errors return { ok: false, error }', async () => {
  setLiftedReady();
  const unknown = await dispatchMessage({ source: MSG.SOURCE_WLM, type: 'wlm-does-not-exist' });
  assert.equal(unknown.response.ok, false);
  assert.match(unknown.response.error, /wlm-does-not-exist/);

  activeFetch = async () => ({ ok: false, status: 500, text: async () => 'Boom' });
  const errRes = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.ADD, videoId: 'v2' });
  assert.equal(errRes.response.ok, false);
  assert.match(errRes.response.error, /500/);
});

test('placeControlsBar: falls back to (8, 8) when no masthead, search, or logo exists', () => {
  try {
    dom.resetSelectors();
    setControlsRequested(true);
    renderControlsBar();
    const bar = dom.doc.getElementById('wlm-player-controls');
    assert.ok(bar);
    assert.equal(bar.style.left, '8px');
    assert.equal(bar.style.top, '8px');
    assert.equal(bar.style.right, 'auto');
    assert.equal(bar.style.bottom, 'auto');
  } finally {
    hideControlsBar();
  }
});

test('placeControlsBar: centers vertically in masthead and places left of primary ytd-searchbox', () => {
  try {
    dom.resetSelectors();
    const masthead = createStubElement('div');
    masthead._rect = { top: 0, left: 0, right: 1200, bottom: 56, width: 1200, height: 56 };
    const search = createStubElement('ytd-searchbox');
    search._rect = { top: 8, left: 600, right: 900, bottom: 48, width: 300, height: 40 };
    const logo = createStubElement('div');
    logo._rect = { top: 10, left: 20, right: 140, bottom: 46, width: 120, height: 36 };

    dom.selectorMap.set('#masthead-container', masthead);
    dom.selectorMap.set('ytd-searchbox', search);
    dom.selectorMap.set('#logo', logo);

    setControlsRequested(true);
    renderControlsBar();
    const bar = dom.doc.getElementById('wlm-player-controls');
    // top = 0 + (56 - 32) / 2 = 12
    // left = max(600 - 320 - 10, 140 + 12) = max(270, 152) = 270
    assert.equal(bar.style.top, '12px');
    assert.equal(bar.style.left, '270px');
  } finally {
    hideControlsBar();
  }
});

test('placeControlsBar: uses fallback selectors (#masthead-container #center, ytd-masthead #logo, ytd-masthead) and clamps to logo right', () => {
  try {
    dom.resetSelectors();
    const masthead = createStubElement('ytd-masthead');
    masthead._rect = { top: 10, left: 0, right: 1000, bottom: 66, width: 1000, height: 56 };
    const center = createStubElement('div');
    center._rect = { top: 18, left: 400, right: 700, bottom: 58, width: 300, height: 40 };
    const logo = createStubElement('div');
    logo._rect = { top: 18, left: 20, right: 150, bottom: 54, width: 130, height: 36 };

    dom.selectorMap.set('ytd-masthead', masthead);
    dom.selectorMap.set('#masthead-container #center', center);
    dom.selectorMap.set('ytd-masthead #logo', logo);

    setControlsRequested(true);
    renderControlsBar();
    const bar = dom.doc.getElementById('wlm-player-controls');
    // top = 10 + (56 - 32) / 2 = 22
    // search left = 400 - 320 - 10 = 70, clamped to logo.right + 12 = 162
    assert.equal(bar.style.top, '22px');
    assert.equal(bar.style.left, '162px');
  } finally {
    hideControlsBar();
  }
});

test('placeControlsBar: ignores zero-width searchbox and clamps to minimum left 8px', () => {
  try {
    dom.resetSelectors();
    const search = createStubElement('div');
    search._rect = { top: 8, left: 500, right: 500, bottom: 48, width: 0, height: 40 };
    dom.selectorMap.set('#search', search);

    setControlsRequested(true);
    renderControlsBar();
    const bar = dom.doc.getElementById('wlm-player-controls');
    assert.equal(bar.style.left, '8px');
  } finally {
    hideControlsBar();
  }
});
