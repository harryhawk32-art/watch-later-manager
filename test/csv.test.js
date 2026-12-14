import test from 'node:test';
import assert from 'node:assert/strict';

import { filterEntries } from '../src/shared/playlist.js';
import {
  CSV_COLUMNS,
  escapeCsvCell,
  serializeCsv,
  parseCsvRows,
  extractVideoIdFromUrl,
  parseCsvImport,
  aggregateChannels,
} from '../src/shared/csv.js';

test('escapeCsvCell: quotes commas, quotes, and newlines', () => {
  assert.strictEqual(escapeCsvCell('plain'), 'plain');
  assert.strictEqual(escapeCsvCell(null), '');
  assert.strictEqual(escapeCsvCell(undefined), '');
  assert.strictEqual(escapeCsvCell('a,b'), '"a,b"');
  assert.strictEqual(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.strictEqual(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  assert.strictEqual(escapeCsvCell('line1\r\nline2'), '"line1\r\nline2"');
});

test('serializeCsv: outputs UTF-8 BOM, expected columns, and escaped values', () => {
  const entries = [
    {
      videoId: 'vid001',
      title: 'Hello, "World"\nPart 2',
      channelName: 'Chan, A',
      lengthText: '12:34',
      percentWatched: 45,
    },
    {
      videoId: 'vid002',
      title: 'Simple',
      channelName: 'Chan B',
      lengthText: '03:00',
      percentWatched: null,
    },
  ];
  const csv = serializeCsv(entries);
  assert.ok(csv.startsWith('\uFEFF'));
  const rows = parseCsvRows(csv);
  assert.deepStrictEqual(rows[0], CSV_COLUMNS);
  assert.deepStrictEqual(rows[1], [
    'vid001',
    'Hello, "World"\nPart 2',
    'Chan, A',
    '12:34',
    '45',
    'https://www.youtube.com/watch?v=vid001',
  ]);
  assert.deepStrictEqual(rows[2], [
    'vid002',
    'Simple',
    'Chan B',
    '03:00',
    '',
    'https://www.youtube.com/watch?v=vid002',
  ]);
});

test('extractVideoIdFromUrl: extracts v parameter from watch URLs', () => {
  assert.strictEqual(extractVideoIdFromUrl('https://www.youtube.com/watch?v=abc123XYZ'), 'abc123XYZ');
  assert.strictEqual(extractVideoIdFromUrl('https://www.youtube.com/watch?list=WL&v=def456&t=10s'), 'def456');
  assert.strictEqual(extractVideoIdFromUrl('?v=ghi789&feature=share'), 'ghi789');
  assert.strictEqual(extractVideoIdFromUrl('https://www.youtube.com/'), '');
  assert.strictEqual(extractVideoIdFromUrl(''), '');
});

test('parseCsvImport: reads videoId column or falls back to url column', () => {
  const csv = [
    '\uFEFFtitle,videoId,url',
    '"A, 1",vidA,https://www.youtube.com/watch?v=ignored',
    '"B",  ,https://www.youtube.com/watch?v=vidB&list=WL',
    '"Invalid",,https://www.youtube.com/feed/subscriptions',
    '',
  ].join('\r\n');

  const res = parseCsvImport(csv);
  assert.deepStrictEqual(res.videoIds, ['vidA', 'vidB']);
  assert.strictEqual(res.invalidCount, 1);
});

test('parseCsvImport: works with url column only', () => {
  const csv = 'url\nhttps://www.youtube.com/watch?v=onlyUrl1\nhttps://www.youtube.com/watch?v=onlyUrl2';
  const res = parseCsvImport(csv);
  assert.deepStrictEqual(res.videoIds, ['onlyUrl1', 'onlyUrl2']);
  assert.strictEqual(res.invalidCount, 0);
});

test('aggregateChannels: counts channels sorted by count desc then name asc', () => {
  const entries = [
    { videoId: '1', channelName: 'Beta' },
    { videoId: '2', channelName: 'Alpha' },
    { videoId: '3', channelName: 'Beta' },
    { videoId: '4', channelName: 'Gamma' },
    { videoId: '5', channelName: '' },
    { videoId: '6', channelName: 'Alpha' },
  ];
  assert.deepStrictEqual(aggregateChannels(entries), [
    { name: 'Alpha', count: 2 },
    { name: 'Beta', count: 2 },
    { name: 'Gamma', count: 1 },
  ]);
});

test('extractVideoIdFromUrl: malformed percent escape does not throw', () => {
  assert.strictEqual(extractVideoIdFromUrl('?v=%E0%A4%A'), '%E0%A4%A');
});

test('extractVideoIdFromUrl: supports youtu.be, shorts and embed paths', () => {
  assert.strictEqual(extractVideoIdFromUrl('https://youtu.be/abc123XYZ?t=10'), 'abc123XYZ');
  assert.strictEqual(extractVideoIdFromUrl('https://www.youtube.com/shorts/short001'), 'short001');
  assert.strictEqual(extractVideoIdFromUrl('https://www.youtube.com/embed/embed001'), 'embed001');
});

test('parseCsvRows: quote in the middle of an unquoted cell is literal', () => {
  assert.deepStrictEqual(parseCsvRows('a"b,c'), [['a"b', 'c']]);
  assert.deepStrictEqual(parseCsvRows('"a,b",c'), [['a,b', 'c']]);
});

test('parseCsvImport: a malformed URL row does not abort the whole import', () => {
  const res = parseCsvImport('url\nhttps://www.youtube.com/watch?v=good1\n?v=%E0%A4%A');
  assert.deepStrictEqual(res.videoIds, ['good1', '%E0%A4%A']);
});

test('serializeCsv: formula-leading title/channel are neutralized, videoId is untouched', () => {
  const rows = parseCsvRows(
    serializeCsv([
      { videoId: '-abc123', title: '=2+5+cmd', channelName: '@evil', lengthText: '1:00', percentWatched: 0 },
    ]),
  );
  assert.deepStrictEqual(rows[1], [
    '-abc123',
    "'=2+5+cmd",
    "'@evil",
    '1:00',
    '0',
    'https://www.youtube.com/watch?v=-abc123',
  ]);
});

test('filterEntries: channel filter combines with status and query filters', () => {
  const entries = [
    { videoId: '1', title: 'JS Basics', channelName: 'DevCh', percentWatched: 0, lengthText: '5:00' },
    { videoId: '2', title: 'JS Advanced', channelName: 'DevCh', percentWatched: 95, lengthText: '10:00' },
    { videoId: '3', title: 'JS News', channelName: 'NewsCh', percentWatched: 0, lengthText: '3:00' },
  ];
  assert.deepStrictEqual(
    filterEntries(entries, { filter: 'unwatched', channel: 'DevCh', query: 'js', maxLenMin: 0, autoDelPercent: 0 }).map(
      (e) => e.videoId,
    ),
    ['1'],
  );
  assert.deepStrictEqual(
    filterEntries(entries, { filter: 'all', channel: 'NewsCh', query: '', maxLenMin: 0, autoDelPercent: 0 }).map(
      (e) => e.videoId,
    ),
    ['3'],
  );
});
