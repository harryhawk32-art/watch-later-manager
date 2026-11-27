'use strict';

const test = require('node:test');
const assert = require('node:assert');

const Pure = require('../engine.js');
const browsePage = require('./fixtures/browse-page.json');
const continuation = require('./fixtures/continuation.json');

test('1ページ目からエントリ3件を正規化して抽出できる', () => {
  const { entries, tokens } = Pure.extractEntriesAndContinuation(browsePage);
  assert.strictEqual(entries.length, 3);
  assert.strictEqual(entries[0].videoId, 'vid-one');
  assert.strictEqual(entries[0].title, 'First Video');
  assert.strictEqual(entries[0].channelName, 'Channel One');
  assert.strictEqual(entries[0].setVideoId, 'set-abc');
  assert.strictEqual(entries[0].lengthText, '12:34');
  assert.strictEqual(entries[0].publishedTimeText, '2 years ago');
  assert.strictEqual(entries[0].percentWatched, 45);
  assert.ok(entries[0].thumbnailUrl.includes('vid-one'));
  assert.strictEqual(entries[1].percentWatched, 100);
  assert.deepStrictEqual(tokens, ['TOKEN_1']);
});

test('継続ページからエントリを追加できる', () => {
  const { entries, tokens } = Pure.extractEntriesAndContinuation(continuation);
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].title, 'Fourth Video');
  assert.strictEqual(entries[0].setVideoId, 'set-4');
  assert.deepStrictEqual(tokens, ['TOKEN_2']);
});

test('プレイリストメタデータを抽出できる', () => {
  const meta = Pure.extractPlaylistMetadata(browsePage);
  assert.strictEqual(meta.playlistId, 'WL');
  assert.strictEqual(meta.title, '後で見る');
  assert.strictEqual(meta.reportedVideoCount, 600);
});

test('並び順の状態を抽出できる', () => {
  const sort = Pure.extractSortState(browsePage);
  assert.strictEqual(sort.selectedOrder, 1);
  assert.strictEqual(sort.selectedTitle, '日付 (新しい順)');
  assert.strictEqual(sort.items.length, 2);
});

test('filterEntries: 未視聴フィルタ', () => {
  const all = [...Pure.extractEntriesAndContinuation(browsePage).entries, ...Pure.extractEntriesAndContinuation(continuation).entries];
  const f = { maxLenMin: 0, autoDelPercent: 90, query: '', filter: 'unwatched' };
  const got = Pure.filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-three', 'vid-four', 'vid-five']);
});

test('filterEntries: 視聴済みフィルタ (90%以上)', () => {
  const all = [...Pure.extractEntriesAndContinuation(browsePage).entries, ...Pure.extractEntriesAndContinuation(continuation).entries];
  const f = { maxLenMin: 0, autoDelPercent: 90, query: '', filter: 'watched' };
  const got = Pure.filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-two']);
});

test('filterEntries: 長さ上限', () => {
  const all = [...Pure.extractEntriesAndContinuation(browsePage).entries, ...Pure.extractEntriesAndContinuation(continuation).entries];
  const f = { maxLenMin: 10, autoDelPercent: 90, query: '', filter: 'all' };
  const got = Pure.filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-two', 'vid-three', 'vid-five']);
});

test('filterEntries: 検索クエリ', () => {
  const all = Pure.extractEntriesAndContinuation(continuation).entries;
  const f = { maxLenMin: 0, autoDelPercent: 90, query: 'fifth', filter: 'all' };
  const got = Pure.filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-five']);
});

test('computeStats', () => {
  const all = [...Pure.extractEntriesAndContinuation(browsePage).entries, ...Pure.extractEntriesAndContinuation(continuation).entries];
  const stats = Pure.computeStats(all);
  assert.deepStrictEqual(stats, { total: 5, unwatched: 3, watched: 1 });
});

test('parseLenSec', () => {
  assert.strictEqual(Pure.parseLenSec('12:34'), 754);
  assert.strictEqual(Pure.parseLenSec('1:02:03'), 3723);
  assert.strictEqual(Pure.parseLenSec('0:05'), 5);
  assert.strictEqual(Pure.parseLenSec('abc'), null);
  assert.strictEqual(Pure.parseLenSec(null), null);
});

test('shouldRescan', () => {
  assert.strictEqual(Pure.shouldRescan({ status: 409 }), true);
  assert.strictEqual(Pure.shouldRescan({ message: 'youtubei browse failed: ABORTED' }), true);
  assert.strictEqual(Pure.shouldRescan({ status: 400 }), false);
  assert.strictEqual(Pure.shouldRescan(null), false);
});

test('buildExportPayload', () => {
  const entries = Pure.extractEntriesAndContinuation(browsePage).entries;
  const payload = Pure.buildExportPayload({ entries, metadata: { playlistId: 'WL' }, sortState: null, scan: { pagesFetched: 1 } });
  assert.strictEqual(payload.version, Pure.CONFIG.VERSION);
  assert.strictEqual(payload.playlistId, 'WL');
  assert.strictEqual(payload.entries.length, 3);
  assert.ok(typeof payload.exportedAt === 'string');
});

test('lockupViewModel から最低限のエントリを抽出できる', () => {
  const node = {
    lockupViewModel: {
      videoId: 'vid-lock',
      metadata: { title: { content: 'Lockup Title' } },
      contentImage: {},
      menu: { menuRenderer: { items: [{ menuServiceItemRenderer: { serviceEndpoint: { playlistEditEndpoint: { actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId: 'set-lock' }] } } } }] } },
    },
  };
  const { entries } = Pure.extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].videoId, 'vid-lock');
  assert.strictEqual(entries[0].setVideoId, 'set-lock');
});

test('lockup 形状で ACTION_REMOVE_VIDEO が videoId しか持たない場合も削除可能として抽出できる', () => {
  const node = {
    lockupViewModel: {
      videoId: 'vid-fallback',
      metadata: { title: { content: 'Fallback Video' } },
      menu: {
        menuRenderer: {
          items: [
            {
              menuServiceItemRenderer: {
                serviceEndpoint: {
                  playlistEditEndpoint: {
                    playlistId: 'WL',
                    actions: [{ action: 'ACTION_REMOVE_VIDEO', videoId: 'vid-fallback' }],
                  },
                },
              },
            },
          ],
        },
      },
    },
  };
  const { entries } = Pure.extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].setVideoId, null);
  assert.strictEqual(Pure.buildRemovalAction(entries[0]).action, 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID');
});

test('動画ID指定の削除をプレイリスト内IDと混同しない', () => {
  const node = {
    playlistVideoListRenderer: {
      contents: [
        {
          playlistVideoRenderer: {
            videoId: 'vid-byid',
            title: { simpleText: 'By Id Video' },
            menu: {
              menuRenderer: {
                items: [
                  {
                    menuServiceItemRenderer: {
                      serviceEndpoint: {
                        playlistEditEndpoint: {
                          playlistId: 'WL',
                          actions: [{ action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId: 'vid-byid' }],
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
  };
  const { entries } = Pure.extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].setVideoId, null);
  assert.deepStrictEqual(Pure.buildRemovalAction(entries[0]), {action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId: 'vid-byid'});
});

test('extractJsonFromScriptText: script タグの内容から ytInitialData を取り出せる', () => {
  const t = 'var ytcfg = {}; var ytInitialData = {"contents":[{"videoId":"abc123abc12"}],"note":"<\\/script>"}; var ytplayer = {};';
  const data = Pure.extractJsonFromScriptText(t, 'ytInitialData');
  assert.deepStrictEqual(data.contents[0].videoId, 'abc123abc12');
  assert.strictEqual(data.note, '</script>');
  assert.strictEqual(Pure.extractJsonFromScriptText('no marker here', 'ytInitialData'), null);
});

test('lockup 形状の contentId から動画IDを抽出できる (現行形状)', () => {
  const node = {
    lockupViewModel: {
      contentId: 'vid-content-id',
      metadata: { lockupMetadataViewModel: { title: { content: 'Content Id Video' } } },
      thumbnailOverlays: [
        {
          thumbnailOverlayResumePlaybackRenderer: {
            percentDurationWatched: 37,
          },
        },
      ],
    },
  };
  const { entries } = Pure.extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].videoId, 'vid-content-id');
  assert.strictEqual(entries[0].title, 'Content Id Video');
  assert.strictEqual(entries[0].percentWatched, 37);
});

test('percentDurationWatched から視聴率を抽出できる (現行形状)', () => {
  const node = {
    playlistVideoListRenderer: {
      contents: [
        {
          playlistVideoRenderer: {
            videoId: 'vid-percent',
            title: { simpleText: 'Percent Video' },
            thumbnailOverlays: [
              {
                thumbnailOverlayResumePlaybackRenderer: {
                  percentDurationWatched: 62,
                },
              },
            ],
            menu: {
              menuRenderer: {
                items: [
                  {
                    menuServiceItemRenderer: {
                      serviceEndpoint: {
                        playlistEditEndpoint: {
                          playlistId: 'WL',
                          actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId: 'set-percent' }],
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
  };
  const { entries } = Pure.extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].percentWatched, 62);
  assert.strictEqual(entries[0].setVideoId, 'set-percent');
});

test('削除要求は本物のプレイリスト内IDを使い、動画IDだけなら専用アクションにする', () => {
  assert.deepStrictEqual(Pure.buildRemovalAction({videoId:'video', setVideoId:'playlist-entry'}), {action:'ACTION_REMOVE_VIDEO', setVideoId:'playlist-entry'});
  assert.deepStrictEqual(Pure.buildRemovalAction({videoId:'video', setVideoId:'video'}), {action:'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', videoId:'video'});
});

test('selectAuthSecrets: SAPISID があれば従来どおり SAPISIDHASH のみ', () => {
  const got = Pure.selectAuthSecrets((name) => (name === 'SAPISID' ? 'sap' : ''));
  assert.deepStrictEqual(got, [{ label: 'SAPISIDHASH', secret: 'sap' }]);
});

test('selectAuthSecrets: SAPISID が無ければ 1P/3P を正しいラベルで使う', () => {
  const got = Pure.selectAuthSecrets((name) => (
    name === '__Secure-1PAPISID' ? 'one' : name === '__Secure-3PAPISID' ? 'three' : ''
  ));
  assert.deepStrictEqual(got, [
    { label: 'SAPISID1PHASH', secret: 'one' },
    { label: 'SAPISID3PHASH', secret: 'three' },
  ]);
});

test('selectAuthSecrets: クッキーが無ければ空を返す', () => {
  assert.deepStrictEqual(Pure.selectAuthSecrets(() => ''), []);
});

test('buildRequestHeaders: SESSION_INDEX があれば X-Goog-AuthUser を付ける', () => {
  const headers = Pure.buildRequestHeaders({ origin: 'https://www.youtube.com', clientVersion: '2.test', auth: 'SAPISIDHASH 1_a', authUser: '1' });
  assert.strictEqual(headers['x-goog-authuser'], '1');
  assert.strictEqual(headers['x-origin'], 'https://www.youtube.com');
  assert.strictEqual(headers.authorization, 'SAPISIDHASH 1_a');
});

test('buildRequestHeaders: SESSION_INDEX が無ければヘッダを付けない (現状維持)', () => {
  const headers = Pure.buildRequestHeaders({ origin: 'https://www.youtube.com', clientVersion: '2.test', auth: 'SAPISIDHASH 1_a', authUser: undefined });
  assert.strictEqual('x-goog-authuser' in headers, false);
});

test('pickYtcfgValue: ytcfg の入れ子から値を読む', () => {
  assert.strictEqual(Pure.pickYtcfgValue({ ytcfg: { SESSION_INDEX: '1' } }, 'SESSION_INDEX'), '1');
  assert.strictEqual(Pure.pickYtcfgValue({ ytcfg: {} }, 'SESSION_INDEX'), undefined);
  assert.strictEqual(Pure.pickYtcfgValue({ SESSION_INDEX: '0' }, 'SESSION_INDEX'), undefined);
  assert.strictEqual(Pure.pickYtcfgValue(null, 'SESSION_INDEX'), undefined);
});
