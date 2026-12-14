import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

import {
  extractEntriesAndContinuation,
  extractPlaylistMetadata,
  extractSortState,
  shouldRescan,
  buildRemovalAction,
  extractJsonFromScriptText,
} from '../src/content/parser.js';
import { CONFIG, filterEntries, computeStats, parseLenSec, buildExportPayload } from '../src/shared/playlist.js';
import { selectAuthSecrets, buildRequestHeaders, pickYtcfgValue } from '../src/content/innertube.js';

const browsePage = JSON.parse(fs.readFileSync(new URL('./fixtures/browse-page.json', import.meta.url), 'utf8'));
const continuation = JSON.parse(fs.readFileSync(new URL('./fixtures/continuation.json', import.meta.url), 'utf8'));

test('1ページ目からエントリ3件を正規化して抽出できる', () => {
  const { entries, tokens } = extractEntriesAndContinuation(browsePage);
  assert.strictEqual(entries.length, 3);
  assert.strictEqual(entries[0].videoId, 'vid-one');
  assert.strictEqual(entries[0].title, 'First Video');
  assert.strictEqual(entries[0].channelName, 'Channel One');
  assert.strictEqual(entries[0].setVideoId, 'set-abc');
  assert.strictEqual(entries[0].lengthText, '12:34');
  assert.strictEqual(entries[0].publishedTimeText, '2 years ago');
  assert.strictEqual(entries[0].percentWatched, 45);
  assert.ok(entries[0].thumbnailUrl?.includes('vid-one'));
  assert.strictEqual(entries[1].percentWatched, 100);
  assert.deepStrictEqual(tokens, ['TOKEN_1']);
});

test('継続ページからエントリを追加できる', () => {
  const { entries, tokens } = extractEntriesAndContinuation(continuation);
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].title, 'Fourth Video');
  assert.strictEqual(entries[0].setVideoId, 'set-4');
  assert.deepStrictEqual(tokens, ['TOKEN_2']);
});

test('プレイリストメタデータを抽出できる', () => {
  const meta = extractPlaylistMetadata(browsePage);
  assert.strictEqual(meta.playlistId, 'WL');
  assert.strictEqual(meta.title, '後で見る');
  assert.strictEqual(meta.reportedVideoCount, 600);
});

test('並び順の状態を抽出できる', () => {
  const sort = extractSortState(browsePage);
  assert.ok(sort);
  assert.strictEqual(sort.selectedOrder, 1);
  assert.strictEqual(sort.selectedTitle, '日付 (新しい順)');
  assert.strictEqual(sort.items.length, 2);
});

test('filterEntries: 未視聴フィルタ', () => {
  const all = [
    ...extractEntriesAndContinuation(browsePage).entries,
    ...extractEntriesAndContinuation(continuation).entries,
  ];
  const f = { maxLenMin: 0, autoDelPercent: 90, query: '', filter: /** @type {const} */ ('unwatched') };
  const got = filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-three', 'vid-four', 'vid-five']);
});

test('filterEntries: 視聴済みフィルタ (90%以上)', () => {
  const all = [
    ...extractEntriesAndContinuation(browsePage).entries,
    ...extractEntriesAndContinuation(continuation).entries,
  ];
  const f = { maxLenMin: 0, autoDelPercent: 90, query: '', filter: /** @type {const} */ ('watched') };
  const got = filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-two']);
});

test('filterEntries: 長さ上限', () => {
  const all = [
    ...extractEntriesAndContinuation(browsePage).entries,
    ...extractEntriesAndContinuation(continuation).entries,
  ];
  const f = { maxLenMin: 10, autoDelPercent: 90, query: '', filter: /** @type {const} */ ('all') };
  const got = filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-two', 'vid-three', 'vid-five']);
});

test('filterEntries: 検索クエリ', () => {
  const all = extractEntriesAndContinuation(continuation).entries;
  const f = { maxLenMin: 0, autoDelPercent: 90, query: 'fifth', filter: /** @type {const} */ ('all') };
  const got = filterEntries(all, f).map((e) => e.videoId);
  assert.deepStrictEqual(got, ['vid-five']);
});

test('computeStats', () => {
  const all = [
    ...extractEntriesAndContinuation(browsePage).entries,
    ...extractEntriesAndContinuation(continuation).entries,
  ];
  const stats = computeStats(all);
  assert.deepStrictEqual(stats, { total: 5, unwatched: 3, watched: 1 });
});

test('parseLenSec', () => {
  assert.strictEqual(parseLenSec('12:34'), 754);
  assert.strictEqual(parseLenSec('1:02:03'), 3723);
  assert.strictEqual(parseLenSec('0:05'), 5);
  assert.strictEqual(parseLenSec('abc'), null);
  assert.strictEqual(parseLenSec(null), null);
});

test('parseLenSec: rejects out-of-range minute/second components', () => {
  assert.strictEqual(parseLenSec('1:90'), null);
  assert.strictEqual(parseLenSec('12:60'), null);
  assert.strictEqual(parseLenSec('1:75:00'), null);
  assert.strictEqual(parseLenSec('75:20'), 4520);
});

test('CONFIG.VERSION matches manifest.json version', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.strictEqual(CONFIG.VERSION, manifest.version);
});

test('shouldRescan', () => {
  assert.strictEqual(shouldRescan({ status: 409 }), true);
  assert.strictEqual(shouldRescan({ message: 'youtubei browse failed: ABORTED' }), true);
  assert.strictEqual(shouldRescan({ status: 400 }), false);
  assert.strictEqual(shouldRescan(null), false);
});

test('buildExportPayload', () => {
  const entries = extractEntriesAndContinuation(browsePage).entries;
  const payload = buildExportPayload({
    entries,
    metadata: { playlistId: 'WL' },
    sortState: null,
    scan: { pagesFetched: 1 },
  });
  assert.strictEqual(payload.version, CONFIG.VERSION);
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
      menu: {
        menuRenderer: {
          items: [
            {
              menuServiceItemRenderer: {
                serviceEndpoint: {
                  playlistEditEndpoint: { actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId: 'set-lock' }] },
                },
              },
            },
          ],
        },
      },
    },
  };
  const { entries } = extractEntriesAndContinuation(node);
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
  const { entries } = extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].setVideoId, null);
  assert.strictEqual(buildRemovalAction(entries[0]).action, 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID');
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
  const { entries } = extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].setVideoId, null);
  assert.deepStrictEqual(buildRemovalAction(entries[0]), {
    action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID',
    videoId: 'vid-byid',
  });
});

test('extractJsonFromScriptText: script タグの内容から ytInitialData を取り出せる', () => {
  const t =
    'var ytcfg = {}; var ytInitialData = {"contents":[{"videoId":"abc123abc12"}],"note":"<\\/script>"}; var ytplayer = {};';
  const data = /** @type {{ contents: Array<{ videoId: string }>, note: string }} */ (
    extractJsonFromScriptText(t, 'ytInitialData')
  );
  assert.deepStrictEqual(data.contents[0].videoId, 'abc123abc12');
  assert.strictEqual(data.note, '</script>');
  assert.strictEqual(extractJsonFromScriptText('no marker here', 'ytInitialData'), null);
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
  const { entries } = extractEntriesAndContinuation(node);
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
  const { entries } = extractEntriesAndContinuation(node);
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].percentWatched, 62);
  assert.strictEqual(entries[0].setVideoId, 'set-percent');
});

test('削除要求は本物のプレイリスト内IDを使い、動画IDだけなら専用アクションにする', () => {
  assert.deepStrictEqual(buildRemovalAction({ videoId: 'video', setVideoId: 'playlist-entry' }), {
    action: 'ACTION_REMOVE_VIDEO',
    setVideoId: 'playlist-entry',
  });
  assert.deepStrictEqual(buildRemovalAction({ videoId: 'video', setVideoId: 'video' }), {
    action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID',
    videoId: 'video',
  });
});

test('selectAuthSecrets: SAPISID があれば従来どおり SAPISIDHASH のみ', () => {
  const got = selectAuthSecrets((name) => (name === 'SAPISID' ? 'sap' : ''));
  assert.deepStrictEqual(got, [{ label: 'SAPISIDHASH', secret: 'sap' }]);
});

test('selectAuthSecrets: SAPISID が無ければ 1P/3P を正しいラベルで使う', () => {
  const got = selectAuthSecrets((name) =>
    name === '__Secure-1PAPISID' ? 'one' : name === '__Secure-3PAPISID' ? 'three' : '',
  );
  assert.deepStrictEqual(got, [
    { label: 'SAPISID1PHASH', secret: 'one' },
    { label: 'SAPISID3PHASH', secret: 'three' },
  ]);
});

test('selectAuthSecrets: クッキーが無ければ空を返す', () => {
  assert.deepStrictEqual(
    selectAuthSecrets(() => ''),
    [],
  );
});

test('buildRequestHeaders: SESSION_INDEX があれば X-Goog-AuthUser を付ける', () => {
  const headers = buildRequestHeaders({
    origin: 'https://www.youtube.com',
    clientVersion: '2.test',
    auth: 'SAPISIDHASH 1_a',
    authUser: '1',
  });
  assert.strictEqual(headers['x-goog-authuser'], '1');
  assert.strictEqual(headers['x-origin'], 'https://www.youtube.com');
  assert.strictEqual(headers.authorization, 'SAPISIDHASH 1_a');
});

test('buildRequestHeaders: SESSION_INDEX が無ければヘッダを付けない (現状維持)', () => {
  const headers = buildRequestHeaders({
    origin: 'https://www.youtube.com',
    clientVersion: '2.test',
    auth: 'SAPISIDHASH 1_a',
    authUser: undefined,
  });
  assert.strictEqual('x-goog-authuser' in headers, false);
});

test('pickYtcfgValue: ytcfg の入れ子から値を読む', () => {
  assert.strictEqual(pickYtcfgValue({ ytcfg: { SESSION_INDEX: '1' } }, 'SESSION_INDEX'), '1');
  assert.strictEqual(pickYtcfgValue({ ytcfg: {} }, 'SESSION_INDEX'), undefined);
  assert.strictEqual(pickYtcfgValue({ ytcfg: undefined }, 'SESSION_INDEX'), undefined);
  assert.strictEqual(pickYtcfgValue(null, 'SESSION_INDEX'), undefined);
});
