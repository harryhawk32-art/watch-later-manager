import test from 'node:test';
import assert from 'node:assert/strict';

/** @type {Map<string, string>} */
const store = new Map();
globalThis.localStorage = /** @type {any} */ ({
  getItem: (/** @type {string} */ k) => (store.has(k) ? store.get(k) : null),
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => void store.set(k, String(v)),
  removeItem: (/** @type {string} */ k) => void store.delete(k),
});

const { MSG, sendRuntime, sendToTab } = await import('../src/shared/messages.js');
const { onLangChange, setLang } = await import('../src/shared/i18n.js');
const { STORAGE_KEYS, loadAudit, loadCache, loadSettings, pushAudit, saveAudit } =
  await import('../src/panel/state.js');

test('messages: sendToTab/sendRuntime reject when chrome messaging is unavailable', async () => {
  await assert.rejects(() => sendToTab(1, { type: MSG.PING }), /unavailable/);
  await assert.rejects(() => sendRuntime({ type: MSG.PING }), /unavailable/);
  assert.equal(MSG.PAGE_EXTRACT, 'wlmx-extract');
  assert.equal(MSG.PAGE_REQUEST, 'wlmx-request');
});

test('i18n.onLangChange: unsubscribe stops notifications and throwing listeners are isolated', async () => {
  await setLang('en');
  let calls = 0;
  const unsubscribe = onLangChange(() => {
    calls += 1;
    throw new Error('listener boom');
  });
  await setLang('ja');
  assert.equal(calls, 1);
  unsubscribe();
  await setLang('en');
  assert.equal(calls, 1);
});

test('panel/state loadSettings: invalid filter/channel are coerced, defaults used for non-objects', () => {
  store.set(STORAGE_KEYS.SETTINGS_KEY, JSON.stringify({ filter: 'bogus', channel: 123, query: 'abc' }));
  const loaded = loadSettings();
  assert.equal(loaded.filter, 'all');
  assert.equal(loaded.channel, '');
  assert.equal(loaded.query, 'abc');

  store.set(STORAGE_KEYS.SETTINGS_KEY, '123');
  const defaults = loadSettings();
  assert.equal(defaults.filter, 'all');
  assert.equal(defaults.batchSize, 10);
});

test('panel/state loadCache: rejects snapshots whose entries is not an array', () => {
  store.set(STORAGE_KEYS.CACHE_KEY, JSON.stringify({ entries: 'nope' }));
  assert.equal(loadCache(), null);
  store.set(STORAGE_KEYS.CACHE_KEY, JSON.stringify({ entries: [{ videoId: 'v1' }], savedAt: 'x' }));
  assert.equal(loadCache()?.entries.length, 1);
});

test('panel/state pushAudit: keeps at most AUDIT_CAP entries, newest last', () => {
  const filler = Array.from({ length: STORAGE_KEYS.AUDIT_CAP }, (_, i) => ({
    at: '2026-01-01T00:00:00.000Z',
    action: 'old',
    videoId: `old-${i}`,
    setVideoId: null,
    title: `Old ${i}`,
  }));
  saveAudit(filler);
  pushAudit({ videoId: 'new-1', title: 'New', setVideoId: 's1' }, 'test-action');
  const audit = loadAudit();
  assert.equal(audit.length, STORAGE_KEYS.AUDIT_CAP);
  assert.equal(audit[audit.length - 1].videoId, 'new-1');
  assert.equal(audit[0].videoId, 'old-1');
});
