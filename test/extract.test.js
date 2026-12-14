import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { installDomStub } from './helpers/dom-stub.js';

const extractPath = path.join(process.cwd(), 'src/content/extract.js');
const code = fs.readFileSync(extractPath, 'utf8');

/**
 * Run extract.js in a vm context wired to the DOM stub window.
 * @param {any} ytcfg
 * @param {any} ytInitialData
 * @returns {{ posted: any[], win: any }}
 */
function runExtract(ytcfg, ytInitialData) {
  const dom = installDomStub('https://www.youtube.com/playlist?list=WL');
  const win = dom.win;
  win.ytcfg = ytcfg;
  win.ytInitialData = ytInitialData;
  const context = vm.createContext({
    window: win,
    document: dom.doc,
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  });
  vm.runInContext(code, context, { filename: 'src/content/extract.js' });
  return { posted: dom.postedMessages, win };
}

test('extract.js: lifts ytcfg via ytcfg.get, including LOGGED_IN', () => {
  /** @type {Record<string, unknown>} */
  const values = {
    INNERTUBE_API_KEY: 'api-key-1234567890',
    INNERTUBE_CLIENT_VERSION: '2.20260101.00.00',
    HL: 'ja',
    GL: 'JP',
    VISITOR_DATA: 'visitor-1',
    SESSION_INDEX: '1',
    LOGGED_IN: true,
  };
  const { posted } = runExtract({ get: (/** @type {string} */ k) => values[k] }, { marker: 1 });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].source, 'wlmx-extract');
  assert.equal(posted[0].payload.ytcfg.INNERTUBE_API_KEY, 'api-key-1234567890');
  assert.equal(posted[0].payload.ytcfg.LOGGED_IN, true);
  assert.deepEqual(posted[0].payload.ytInitialData, { marker: 1 });
});

test('extract.js: lifts ytcfg via ytcfg.data_ when get is unavailable', () => {
  const { posted } = runExtract(
    { data_: { INNERTUBE_API_KEY: 'api-key-abcdef', LOGGED_IN: false, SESSION_INDEX: '0' } },
    null,
  );
  assert.equal(posted[0].payload.ytcfg.INNERTUBE_API_KEY, 'api-key-abcdef');
  assert.equal(posted[0].payload.ytcfg.LOGGED_IN, false);
  assert.equal(posted[0].payload.ytcfg.SESSION_INDEX, '0');
});

test('extract.js: re-lifts on a wlmx-request message from the same window', () => {
  const { posted, win } = runExtract({ get: () => 'api-key-1234567890' }, null);
  assert.equal(posted.length, 1);
  win.dispatchMessage({ source: 'wlmx-request' });
  assert.equal(posted.length, 2);
  win.dispatchMessage({ source: 'unrelated' });
  assert.equal(posted.length, 2);
});
