import test from 'node:test';
import assert from 'node:assert/strict';
import { createStubElement, installDomStub } from './helpers/dom-stub.js';

const dom = installDomStub('https://www.youtube.com/playlist?list=WL');

/** @type {((req: any, sender: any, sendResponse: (res: any) => void) => boolean | void) | null} */
let contentListener = null;
/** @type {(url: string, init?: any) => Promise<any>} */
let activeFetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' });
/** @type {any[]} */
const createdTabs = [];

globalThis.chrome = /** @type {any} */ ({
  runtime: {
    id: 'test-ext-id',
    getManifest: () => ({ version: '1.3.0' }),
    onMessage: {
      /** @param {(req: any, sender: any, sendResponse: (res: any) => void) => boolean | void} fn */
      addListener(fn) {
        contentListener = fn;
      },
    },
    sendMessage: async () => ({ ok: false }),
  },
  tabs: {
    /** @param {{ url: string }} opts */
    create: async (opts) => {
      createdTabs.push(opts);
      return { id: 99, url: opts.url };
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

const { classifyFailure, buildIssueUrl } = await import('../src/shared/diagnostics.js');
const { setLang } = await import('../src/shared/i18n.js');
await import('../src/content/main.js');
const { setLiftedPayload } = await import('../src/content/innertube.js');
const { MSG } = await import('../src/shared/messages.js');
const { renderFailure, clearFailure } = await import('../src/panel/log.js');
const { hideControlsBar } = await import('../src/content/controls.js');

// The content script starts a watchdog interval on import; stop it so the test process can exit.
test.after(() => {
  hideControlsBar();
});

/**
 * @param {any} req
 * @returns {Promise<any>}
 */
function dispatchMessage(req) {
  return new Promise((resolve) => {
    if (!contentListener) throw new Error('contentListener not registered');
    contentListener(req, {}, (res) => resolve(res));
  });
}

function setupPanelDom() {
  dom.doc.body._children.length = 0;
  const statusBox = createStubElement('div');
  statusBox.id = 'wlm-status';
  const statusText = createStubElement('span');
  statusText.id = 'wlm-status-text';
  statusBox.appendChild(statusText);
  const failureBox = createStubElement('div');
  failureBox.id = 'wlm-failure';
  failureBox.hidden = true;
  dom.doc.body.appendChild(statusBox);
  dom.doc.body.appendChild(failureBox);
  return { statusBox, statusText, failureBox };
}

test('classifyFailure: prioritizes NOT_LOGGED_IN for 401 and loggedIn=false', () => {
  assert.equal(classifyFailure({ httpStatus: 401, ytcfgOk: false }), 'NOT_LOGGED_IN');
  assert.equal(classifyFailure({ loggedIn: false, httpStatus: 500 }), 'NOT_LOGGED_IN');
});

test('classifyFailure: classifies HTTP >= 400 (except 401) as API_REJECTED', () => {
  assert.equal(classifyFailure({ httpStatus: 400 }), 'API_REJECTED');
  assert.equal(classifyFailure({ httpStatus: 403 }), 'API_REJECTED');
  assert.equal(classifyFailure({ httpStatus: 500 }), 'API_REJECTED');
});

test('classifyFailure: classifies TypeError fetch/network errors as NETWORK', () => {
  assert.equal(classifyFailure({ error: new TypeError('Failed to fetch') }), 'NETWORK');
  assert.equal(classifyFailure({ error: new TypeError('NetworkError when attempting to fetch') }), 'NETWORK');
  assert.equal(classifyFailure({ error: new Error('Failed to fetch') }), 'UNKNOWN');
});

test('classifyFailure: classifies ytcfgOk=false, 0-of-N parsed, and shape errors as API_SHAPE_CHANGED', () => {
  assert.equal(classifyFailure({ ytcfgOk: false }), 'API_SHAPE_CHANGED');
  assert.equal(classifyFailure({ parsedCount: 0, expectedCount: 12 }), 'API_SHAPE_CHANGED');
  assert.equal(classifyFailure({ parsedCount: 0, expectedCount: 0 }), 'UNKNOWN');
  assert.equal(classifyFailure({ error: new Error('想定した構造が見つからない') }), 'API_SHAPE_CHANGED');
  assert.equal(classifyFailure({ error: new Error('Unexpected response structure') }), 'API_SHAPE_CHANGED');
  assert.equal(classifyFailure({ error: new SyntaxError('Unexpected token < in JSON') }), 'API_SHAPE_CHANGED');
  assert.equal(classifyFailure({}), 'UNKNOWN');
});

test('buildIssueUrl: redacts PII, extracts Chrome/xxx, caps detail at 300 and URL at 2000', () => {
  const rawDetail = [
    'Failed on https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL',
    'user=alice@example.com',
    'video=dQw4w9WgXcQ',
    'setVideoId=AbCdEf1234567890',
    'title="My Private Video Title"',
    "other='Secret Single Quoted'",
    'extra '.repeat(120),
  ].join(' ');

  const url = buildIssueUrl({
    code: 'API_SHAPE_CHANGED',
    version: '1.3.0',
    browser: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.6778.86 Safari/537.36',
    detail: rawDetail,
  });

  assert.ok(url.startsWith('https://github.com/harryhawk32-art/watch-later-manager/issues/new?'));
  assert.ok(url.length <= 2000);

  const parsed = new URL(url);
  const body = parsed.searchParams.get('body') || '';
  assert.match(body, /Code: API_SHAPE_CHANGED/);
  assert.match(body, /Version: 1\.3\.0/);
  assert.match(body, /Browser: Chrome\/131\.0\.6778\.86/);
  assert.doesNotMatch(body, /Windows NT/);
  assert.doesNotMatch(body, /https?:\/\//);
  assert.doesNotMatch(body, /alice@example\.com/);
  assert.doesNotMatch(body, /dQw4w9WgXcQ/);
  assert.doesNotMatch(body, /AbCdEf1234567890/);
  assert.doesNotMatch(body, /My Private Video Title/);
  assert.doesNotMatch(body, /Secret Single Quoted/);

  const detailLine = body.split('\n').find((l) => l.startsWith('Detail: ')) || '';
  assert.ok(detailLine.slice('Detail: '.length).length <= 300);

  const hugeUrl = buildIssueUrl({
    code: 'UNKNOWN',
    version: '1.3.0',
    browser: 'Chrome/131.0.0.0',
    detail: 'x '.repeat(2000),
  });
  assert.ok(hugeUrl.length <= 2000);
});

test('content LIST_ALL: attaches failure on HTTP error, missing SAPISID, and 0-of-N parsed', async () => {
  dom.doc.cookie = 'SAPISID=test-sapisid-secret';
  setLiftedPayload({
    ytcfg: { INNERTUBE_API_KEY: 'test-key', INNERTUBE_CLIENT_VERSION: '2.20260101.00.00' },
    ytInitialData: {},
  });

  activeFetch = async () => ({ ok: false, status: 403, text: async () => 'Forbidden' });
  const rejected = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.LIST_ALL, quiet: true, throttleMs: 0 });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /403/);
  assert.equal(rejected.failure.code, 'API_REJECTED');

  activeFetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const netErr = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.LIST_ALL, quiet: true, throttleMs: 0 });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.failure.code, 'NETWORK');

  dom.doc.cookie = '';
  const noAuth = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.LIST_ALL, quiet: true, throttleMs: 0 });
  assert.equal(noAuth.ok, false);
  assert.equal(noAuth.failure.code, 'NOT_LOGGED_IN');

  dom.doc.cookie = 'SAPISID=test-sapisid-secret';
  activeFetch = async () => ({
    ok: true,
    json: async () => ({
      sidebar: {
        playlistSidebarRenderer: {
          items: [{ playlistSidebarPrimaryInfoRenderer: { stats: [{ runs: [{ text: '15 videos' }] }] } }],
        },
      },
    }),
  });
  const emptyShape = await dispatchMessage({ source: MSG.SOURCE_WLM, type: MSG.LIST_ALL, quiet: true, throttleMs: 0 });
  assert.equal(emptyShape.ok, true);
  assert.equal(emptyShape.result.entries.length, 0);
  assert.equal(emptyShape.failure.code, 'API_SHAPE_CHANGED');
});

test('panel renderFailure: shows explanation and report button for API_SHAPE_CHANGED/API_REJECTED, hides button for NOT_LOGGED_IN/NETWORK', async () => {
  await setLang('en');
  let { failureBox } = setupPanelDom();
  createdTabs.length = 0;

  renderFailure({ code: 'API_SHAPE_CHANGED', detail: 'parsed 0 of 10 expected' });
  assert.equal(failureBox.hidden, false);
  assert.equal(failureBox._children.length, 2);
  assert.match(failureBox._children[0].textContent, /Watch Later works/);
  const reportBtn = failureBox._children[1];
  assert.equal(reportBtn.textContent, 'Report issue');
  assert.equal(createdTabs.length, 0);
  for (const fn of reportBtn._listeners.get('click') || []) fn();
  assert.equal(createdTabs.length, 1);
  assert.ok(createdTabs[0].url.startsWith('https://github.com/harryhawk32-art/watch-later-manager/issues/new?'));

  ({ failureBox } = setupPanelDom());
  renderFailure({ code: 'API_REJECTED', detail: 'youtubei browse failed (403): Forbidden' });
  assert.equal(failureBox.hidden, false);
  assert.match(failureBox._children[0].textContent, /HTTP 403/);
  assert.equal(failureBox._children.length, 2);

  ({ failureBox } = setupPanelDom());
  renderFailure({ code: 'NOT_LOGGED_IN', detail: 'no cookie' });
  assert.equal(failureBox._children.length, 1);
  assert.match(failureBox._children[0].textContent, /signed in/i);

  ({ failureBox } = setupPanelDom());
  renderFailure({ code: 'NETWORK', detail: 'Failed to fetch' });
  assert.equal(failureBox._children.length, 1);
  assert.match(failureBox._children[0].textContent, /network/i);

  clearFailure();
  assert.equal(failureBox.hidden, true);
});
