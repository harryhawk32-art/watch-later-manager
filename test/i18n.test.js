import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as i18n from '../src/shared/i18n.js';

test('i18n.js: en and ja dictionaries have identical key sets', () => {
  const enKeys = Object.keys(i18n.MESSAGES.en).sort();
  const jaKeys = Object.keys(i18n.MESSAGES.ja).sort();
  assert.deepStrictEqual(enKeys, jaKeys);
  assert.ok(enKeys.length > 0);
});

test('i18n.js: every message value is a non-empty string with matching placeholders', () => {
  /** @param {string} s */
  const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const key of Object.keys(i18n.MESSAGES.en)) {
    const enVal = i18n.MESSAGES.en[key];
    const jaVal = i18n.MESSAGES.ja[key];
    assert.strictEqual(typeof enVal, 'string', `en.${key} must be string`);
    assert.strictEqual(typeof jaVal, 'string', `ja.${key} must be string`);
    assert.ok(enVal.length > 0, `en.${key} must be non-empty`);
    assert.ok(jaVal.length > 0, `ja.${key} must be non-empty`);
    assert.deepStrictEqual(placeholders(enVal), placeholders(jaVal), `placeholders mismatch for ${key}`);
  }
});

test('i18n.js: t(key, params) interpolates parameters and switches languages', async () => {
  await i18n.setLang('en');
  assert.strictEqual(i18n.getLang(), 'en');
  assert.strictEqual(i18n.t('logRefreshDone', { count: 12, pages: 2 }), 'Updated: 12 items (2 pages)');
  await i18n.setLang('ja');
  assert.strictEqual(i18n.getLang(), 'ja');
  assert.strictEqual(i18n.t('logRefreshDone', { count: 12, pages: 2 }), '更新完了: 12件 (2ページ)');
  await i18n.setLang('en');
});

test('_locales/en and _locales/ja messages.json have identical keys', () => {
  const en = JSON.parse(fs.readFileSync(new URL('../_locales/en/messages.json', import.meta.url), 'utf8'));
  const ja = JSON.parse(fs.readFileSync(new URL('../_locales/ja/messages.json', import.meta.url), 'utf8'));
  assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(ja).sort());
  for (const k of Object.keys(en)) {
    assert.ok(typeof en[k].message === 'string' && en[k].message.length > 0);
    assert.ok(typeof ja[k].message === 'string' && ja[k].message.length > 0);
  }
});
