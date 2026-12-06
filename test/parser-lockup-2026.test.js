import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

import { extractEntriesAndContinuation } from '../src/content/parser.js';
import { parseLenSec } from '../src/shared/playlist.js';

const lockupFixture = JSON.parse(fs.readFileSync(new URL('./fixtures/lockup-2026.json', import.meta.url), 'utf8'));

test('lockup-2026: チャンネル名・チャンネルID・公開日を抽出できる', () => {
  const { entries } = extractEntriesAndContinuation(lockupFixture);
  assert.strictEqual(entries.length, 3);
  assert.strictEqual(entries[0].videoId, 'VIDEO_ID_01');
  assert.strictEqual(entries[0].title, 'Example Video One');
  assert.strictEqual(entries[0].channelName, 'Example Channel One');
  assert.strictEqual(entries[0].channelId, 'UC_EXAMPLE_01');
  assert.strictEqual(entries[0].publishedTimeText, '2 days ago');
  assert.strictEqual(entries[2].channelName, 'Example Channel Three');
  assert.strictEqual(entries[2].channelId, '');
});

test('lockup-2026: 再生時間と最大解像度サムネイルを抽出できる', () => {
  const { entries } = extractEntriesAndContinuation(lockupFixture);
  assert.strictEqual(entries[0].lengthText, '12:34');
  assert.strictEqual(parseLenSec(entries[0].lengthText), 754);
  assert.strictEqual(entries[0].thumbnailUrl, 'https://i.ytimg.com/vi/VIDEO_ID_01/hqdefault.jpg?w=336');
  assert.strictEqual(entries[1].lengthText, '1:02:03');
  assert.strictEqual(parseLenSec(entries[1].lengthText), 3723);
  assert.strictEqual(entries[1].thumbnailUrl, 'https://i.ytimg.com/vi/VIDEO_ID_02/hqdefault.jpg?w=336');
});

test('lockup-2026: continuationItemViewModel から継続トークンを抽出できる', () => {
  const { tokens } = extractEntriesAndContinuation(lockupFixture);
  assert.deepStrictEqual(tokens, ['CONTINUATION_TOKEN_2026']);
});
