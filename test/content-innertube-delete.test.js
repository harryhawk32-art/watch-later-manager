import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomStub } from './helpers/dom-stub.js';

const dom = installDomStub('https://www.youtube.com/playlist?list=WL');

/** @type {(url: string, init?: any) => Promise<any>} */
let activeFetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' });

globalThis.fetch = (url, init) => activeFetch(String(url), init);
globalThis.setTimeout = /** @type {typeof setTimeout} */ (
  /** @type {unknown} */ (
    (/** @type {() => void} */ fn) => {
      Promise.resolve().then(fn);
      return 0;
    }
  )
);

const { ensureLifted, fetchAllWatchLaterEntries, getClientContext, getLiftedState, getSessionIndex, setLiftedPayload } =
  await import('../src/content/innertube.js');
const { deleteEntries, deleteOldestN } = await import('../src/content/delete.js');

/**
 * @param {string[]} videoIds
 * @param {string | null} [nextToken=null]
 * @param {Record<string, unknown>} [extra={}]
 */
function makeBrowseResponse(videoIds, nextToken = null, extra = {}) {
  /** @type {Array<Record<string, unknown>>} */
  const items = videoIds.map((id) => ({
    playlistVideoRenderer: {
      videoId: id,
      setVideoId: `set-${id}`,
      title: { simpleText: `Title ${id}` },
    },
  }));
  if (nextToken) {
    items.push({
      continuationItemRenderer: {
        continuationEndpoint: { continuationCommand: { token: nextToken } },
      },
    });
  }
  return {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    { itemSectionRenderer: { contents: [{ playlistVideoListRenderer: { contents: items } }] } },
                  ],
                },
              },
            },
          },
        ],
      },
    },
    ...extra,
  };
}

test('ensureLifted: returns immediately when ytcfg or ytInitialData is already set', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'already-here' } });
  let fetchCalled = false;
  activeFetch = async () => {
    fetchCalled = true;
    return { ok: false };
  };
  dom.postedMessages.length = 0;
  await ensureLifted(50);
  assert.equal(fetchCalled, false);
  assert.equal(dom.postedMessages.length, 0);
});

test('ensureLifted: populates ytcfg from page HTML when MAIN world does not reply', async () => {
  setLiftedPayload(/** @type {any} */ (null));
  dom.postedMessages.length = 0;
  activeFetch = async () => ({
    ok: true,
    text: async () =>
      '"INNERTUBE_API_KEY":"html-api-key-123456","INNERTUBE_CLIENT_VERSION":"2.20260101.00.00","VISITOR_DATA":"visitor-data-12345"',
  });
  await ensureLifted(0);
  const st = getLiftedState();
  assert.equal(st.hasYtcfg, true);
  assert.equal(st.htmlProvided, true);
  assert.equal(dom.postedMessages[0]?.source, 'wlmx-request');
});

test('fetchAllWatchLaterEntries: tracks continuation tokens, skips duplicate tokens, and handles empty pages', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123', INNERTUBE_CLIENT_VERSION: '2.0' } });
  /** @type {any[]} */
  const bodies = [];
  activeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (!body.continuation) {
      return {
        ok: true,
        json: async () => makeBrowseResponse(['v1', 'v2'], 'TOK_1'),
      };
    }
    if (body.continuation === 'TOK_1') {
      // Empty entries page that still points to TOK_2 and repeats TOK_1 (cyclic/duplicate token)
      return {
        ok: true,
        json: async () => ({
          onResponseReceivedActions: [
            {
              appendContinuationItemsAction: {
                continuationItems: [
                  { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'TOK_1' } } } },
                  { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'TOK_2' } } } },
                ],
              },
            },
          ],
        }),
      };
    }
    if (body.continuation === 'TOK_2') {
      return {
        ok: true,
        json: async () => ({
          onResponseReceivedActions: [
            {
              appendContinuationItemsAction: {
                continuationItems: [
                  {
                    playlistVideoRenderer: {
                      videoId: 'v3',
                      setVideoId: 'set-v3',
                      title: { simpleText: 'Title v3' },
                    },
                  },
                ],
              },
            },
          ],
        }),
      };
    }
    throw new Error('Unexpected continuation');
  };

  const logs = [];
  const res = await fetchAllWatchLaterEntries({ throttleMs: 0, log: (m) => logs.push(m) });
  assert.deepEqual(
    res.entries.map((e) => e.videoId),
    ['v1', 'v2', 'v3'],
  );
  assert.equal(res.scan.pagesFetched, 3);
  assert.equal(bodies.length, 3);
  assert.equal(logs.length, 3);
});

test('fetchAllWatchLaterEntries: retries transient HTTP error once and succeeds', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  let calls = 0;
  activeFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 503, text: async () => 'Service Unavailable' };
    }
    return { ok: true, json: async () => makeBrowseResponse(['v1']) };
  };
  const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: 0 });
  assert.equal(calls, 2);
  assert.equal(res.entries.length, 1);
});

test('fetchAllWatchLaterEntries: throws after retry exhaustion', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  let calls = 0;
  activeFetch = async () => {
    calls += 1;
    return { ok: false, status: 500, text: async () => 'Internal Error' };
  };
  await assert.rejects(() => fetchAllWatchLaterEntries({ quiet: true, throttleMs: 0 }), /500/);
  assert.equal(calls, 2);
});

test('deleteEntries: splits batches, deduplicates entries, records deleted items and logs progress', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  /** @type {any[]} */
  const batches = [];
  activeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    batches.push(body.actions);
    return { ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }) };
  };
  const logs = [];
  const entries = [
    { videoId: 'a', setVideoId: 'sa', title: 'A' },
    { videoId: 'a', setVideoId: 'sa', title: 'A-dup' },
    { videoId: 'b', setVideoId: 'sb', title: 'B' },
    { videoId: 'c', setVideoId: 'sc', title: 'C' },
    { videoId: '', setVideoId: '', title: 'Invalid' },
  ];
  const res = await deleteEntries(/** @type {any} */ (entries), {
    batchSize: 2,
    throttleMs: 0,
    retryDelayMs: 0,
    log: (m) => logs.push(m),
  });
  assert.equal(batches.length, 2);
  assert.equal(batches[0].length, 2);
  assert.equal(batches[1].length, 1);
  assert.deepEqual(
    res.deleted.map((e) => e.videoId),
    ['a', 'b', 'c'],
  );
  assert.equal(res.failed.length, 0);
  assert.equal(res.errors.length, 0);
  assert.equal(logs.length, 2);
});

test('deleteEntries: partial failure moves failing batch to failed after maxRetries and continues', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  activeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.actions.some((/** @type {{ setVideoId?: string }} */ a) => a.setVideoId === 'sa')) {
      return { ok: true, json: async () => ({ status: 'STATUS_FAILED' }) };
    }
    return { ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }) };
  };
  const res = await deleteEntries(
    /** @type {any} */ ([
      { videoId: 'a', setVideoId: 'sa', title: 'A' },
      { videoId: 'b', setVideoId: 'sb', title: 'B' },
    ]),
    { batchSize: 1, throttleMs: 0, retryDelayMs: 0, maxRetries: 2, allowRescan: false },
  );
  assert.deepEqual(
    res.failed.map((e) => e.videoId),
    ['a'],
  );
  assert.deepEqual(
    res.deleted.map((e) => e.videoId),
    ['b'],
  );
  assert.equal(res.errors.length, 2);
});

test('deleteEntries: 409 conflict triggers single rescan, drops missing entry as failed, and retries with fresh setVideoId', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  let editCalls = 0;
  activeFetch = async (url) => {
    if (url.includes('browse/edit_playlist')) {
      editCalls += 1;
      if (editCalls === 1) {
        return { ok: false, status: 409, text: async () => 'ABORTED' };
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
                                  contents: [
                                    {
                                      playlistVideoRenderer: {
                                        videoId: 'b',
                                        title: { simpleText: 'B' },
                                        menu: {
                                          menuRenderer: {
                                            items: [
                                              {
                                                menuServiceItemRenderer: {
                                                  serviceEndpoint: {
                                                    playlistEditEndpoint: {
                                                      actions: [
                                                        { action: 'ACTION_REMOVE_VIDEO', setVideoId: 'sb-fresh' },
                                                      ],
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
  const logs = [];
  const res = await deleteEntries(
    /** @type {any} */ ([
      { videoId: 'a', setVideoId: 'sa-stale', title: 'A' },
      { videoId: 'b', setVideoId: 'sb-stale', title: 'B' },
    ]),
    { batchSize: 2, throttleMs: 0, retryDelayMs: 0, maxRetries: 2, log: (m) => logs.push(m) },
  );
  assert.deepEqual(
    res.failed.map((e) => e.videoId),
    ['a'],
  );
  assert.deepEqual(
    res.deleted.map((e) => ({ videoId: e.videoId, setVideoId: e.setVideoId })),
    [{ videoId: 'b', setVideoId: 'sb-fresh' }],
  );
  assert.equal(editCalls, 2);
});

/**
 * Browse response with menu setVideoIds and a sort menu selecting `selectedOrder`.
 * @param {string[]} videoIds
 * @param {number} selectedOrder
 * @returns {Record<string, unknown>}
 */
function makeSortedBrowseResponse(videoIds, selectedOrder) {
  return {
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
                                      selected: selectedOrder === 2,
                                      serviceEndpoint: {
                                        playlistEditEndpoint: {
                                          actions: [
                                            { action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: 2 },
                                          ],
                                        },
                                      },
                                    },
                                    {
                                      title: 'Newest',
                                      selected: selectedOrder === 1,
                                      serviceEndpoint: {
                                        playlistEditEndpoint: {
                                          actions: [
                                            { action: 'ACTION_SET_PLAYLIST_VIDEO_ORDER', playlistVideoOrder: 1 },
                                          ],
                                        },
                                      },
                                    },
                                  ],
                                },
                              },
                              contents: videoIds.map((id) => ({
                                playlistVideoRenderer: {
                                  videoId: id,
                                  title: { simpleText: `Title ${id}` },
                                  menu: {
                                    menuRenderer: {
                                      items: [
                                        {
                                          menuServiceItemRenderer: {
                                            serviceEndpoint: {
                                              playlistEditEndpoint: {
                                                actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId: `set-${id}` }],
                                              },
                                            },
                                          },
                                        },
                                      ],
                                    },
                                  },
                                },
                              })),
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
  };
}

test('fetchAllWatchLaterEntries: scan.startedAt is captured before fetching', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  activeFetch = async () => {
    const start = Date.now();
    while (Date.now() - start < 5) {
      /* busy-wait so startedAt and finishedAt land in different milliseconds */
    }
    return { ok: true, json: async () => makeBrowseResponse(['v1']) };
  };
  const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: 0 });
  assert.ok(res.scan.startedAt < res.scan.finishedAt, `${res.scan.startedAt} should be before ${res.scan.finishedAt}`);
});

test('youtubeiRequest: malformed percent-escape in SAPISID cookie does not throw URIError', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  /** @type {any} */
  let seenAuth = null;
  activeFetch = async (_url, init) => {
    seenAuth = init.headers;
    return { ok: true, json: async () => makeBrowseResponse(['v1']) };
  };
  const originalCookie = dom.doc.cookie;
  dom.doc.cookie = 'SAPISID=%E0%A4%A';
  try {
    const res = await fetchAllWatchLaterEntries({ quiet: true, throttleMs: 0 });
    assert.equal(res.entries.length, 1);
    assert.match(seenAuth?.authorization || '', /SAPISIDHASH/);
  } finally {
    dom.doc.cookie = originalCookie;
  }
});

test('deleteOldestN: negative n deletes nothing', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  /** @type {any[]} */
  const editActions = [];
  let browseCount = 0;
  activeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('browse/edit_playlist')) {
      editActions.push(body.actions[0]);
      return { ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }) };
    }
    browseCount += 1;
    return { ok: true, json: async () => makeSortedBrowseResponse(['v1', 'v2', 'v3'], browseCount === 1 ? 1 : 2) };
  };
  const res = await deleteOldestN(-1, { scanThrottleMs: 0, throttleMs: 0 });
  assert.equal(res.deleted.length, 0);
  assert.equal(editActions.filter((a) => a.action === 'ACTION_REMOVE_VIDEO').length, 0);
});

test('deleteOldestN: original sort order is restored when the second scan fails', async () => {
  setLiftedPayload({ ytcfg: { INNERTUBE_API_KEY: 'key123' } });
  /** @type {any[]} */
  const editActions = [];
  let browseCount = 0;
  activeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('browse/edit_playlist')) {
      editActions.push(body.actions[0]);
      return { ok: true, json: async () => ({ status: 'STATUS_SUCCEEDED' }) };
    }
    browseCount += 1;
    if (browseCount === 1) return { ok: true, json: async () => makeSortedBrowseResponse(['v1'], 1) };
    if (browseCount === 2) return { ok: true, json: async () => makeSortedBrowseResponse(['v1'], 2) };
    return { ok: false, status: 500, text: async () => 'Boom' };
  };
  await assert.rejects(() => deleteOldestN(1, { scanThrottleMs: 0, throttleMs: 0 }), /500/);
  const orderEdits = editActions.filter((a) => a.action === 'ACTION_SET_PLAYLIST_VIDEO_ORDER');
  assert.deepEqual(
    orderEdits.map((a) => a.playlistVideoOrder),
    [2, 1],
  );
});

test('getClientContext/getSessionIndex: defaults and visitorData handling', () => {
  setLiftedPayload({
    ytcfg: { INNERTUBE_CLIENT_VERSION: '9.9', HL: 'en', GL: 'US', SESSION_INDEX: '3' },
  });
  assert.deepEqual(getClientContext(), {
    client: { clientName: 'WEB', clientVersion: '9.9', hl: 'en', gl: 'US' },
  });
  assert.strictEqual(getSessionIndex(), '3');

  setLiftedPayload({ ytcfg: { VISITOR_DATA: 'vd-1', SESSION_INDEX: '' } });
  assert.deepEqual(getClientContext(), {
    client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl: 'ja', gl: 'JP', visitorData: 'vd-1' },
  });
  assert.strictEqual(getSessionIndex(), undefined);
});
