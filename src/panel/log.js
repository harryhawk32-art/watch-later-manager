/**
 * DOM helpers, status bar, busy state, download helper, and panel log output.
 * @module panel/log
 */

import { buildIssueUrl } from '../shared/diagnostics.js';
import { t } from '../shared/i18n.js';
import { nowIso } from '../shared/playlist.js';
import { state } from './state.js';

/**
 * Get an element by ID.
 * @param {string} id
 * @returns {HTMLElement | null}
 */
export const $ = (id) => document.getElementById(id);

/**
 * Return an ISO timestamp formatted for filenames.
 * @returns {string}
 */
export const nowStamp = () => nowIso().replace(/[:.]/g, '-');

/**
 * Create a DOM element with attributes, event listeners, and children.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any> | null} [attrs]
 * @param {...(Node | string | null | undefined)} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function mk(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k === 'on') {
        for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      } else {
        /** @type {any} */ (el)[k] = v;
      }
    }
  }
  for (const c of children) {
    if (c) el.append(c);
  }
  return el;
}

/**
 * Trigger a browser download for a text or JSON payload.
 * @param {string} filename
 * @param {string} content
 * @param {string} mimeType
 */
export function download(filename, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = mk('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Append a timestamped line to the panel log area and console.
 * @param {string} msg
 */
export function log(msg) {
  const el = $('wlm-log');
  if (el) {
    el.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
    el.scrollTop = el.scrollHeight;
  }
  console.log('[WLM]', msg);
}

/**
 * Update the panel connection/error status banner.
 * @param {string} text
 * @param {'ok' | 'err' | ''} [kind]
 */
export function setStatus(text, kind) {
  const el = $('wlm-status-text');
  if (!el) return;
  el.textContent = text;
  const box = $('wlm-status');
  if (box) box.className = kind || '';
}

/**
 * Toggle busy state and disable/enable toolbar buttons accordingly.
 * @param {boolean} busy
 */
export function setBusy(busy) {
  state.busy = busy;
  for (const el of document.querySelectorAll('#wlm-tools .wlm-btn, #wlm-refresh')) {
    /** @type {HTMLButtonElement} */ (el).disabled = busy;
  }
}

/** @type {Readonly<Record<import('../shared/diagnostics.js').FailureCode, string>>} */
const FAILURE_I18N_KEYS = Object.freeze({
  API_SHAPE_CHANGED: 'failApiShapeChanged',
  API_REJECTED: 'failApiRejected',
  NOT_LOGGED_IN: 'failNotLoggedIn',
  NETWORK: 'failNetwork',
  UNKNOWN: 'failUnknown',
});

/**
 * Format a localized explanation message for a failure object.
 * @param {import('../shared/types.js').FailureInfo} failure
 * @returns {string}
 */
export function formatFailureMessage(failure) {
  const key = FAILURE_I18N_KEYS[failure.code] || 'failUnknown';
  const statusMatch = String(failure.detail || '').match(/\((\d{3})\)/);
  return t(key, { status: statusMatch ? statusMatch[1] : '?' });
}

/**
 * Open a pre-filled GitHub issue tab for a failure.
 * @param {import('../shared/types.js').FailureInfo} failure
 */
function openIssueTab(failure) {
  const version =
    typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function'
      ? chrome.runtime.getManifest().version
      : '';
  const browser = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const url = buildIssueUrl({ code: failure.code, version, browser, detail: failure.detail });
  if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
    void chrome.tabs.create({ url });
  }
}

/**
 * Render the diagnostic failure banner and optional report button.
 * @param {import('../shared/types.js').FailureInfo} failure
 */
export function renderFailure(failure) {
  const msg = formatFailureMessage(failure);
  setStatus(msg, 'err');
  const box = $('wlm-failure');
  if (!box) return;
  box.textContent = '';
  box.append(mk('span', { class: 'wlm-failure-msg', text: msg }));
  if (failure.code !== 'NOT_LOGGED_IN' && failure.code !== 'NETWORK') {
    box.append(
      mk('button', {
        type: 'button',
        class: 'wlm-btn wlm-btn-ghost wlm-failure-btn',
        text: t('reportIssueBtn'),
        on: { click: () => openIssueTab(failure) },
      }),
    );
  }
  box.hidden = false;
}

/**
 * Clear and hide the diagnostic failure banner.
 */
export function clearFailure() {
  const box = $('wlm-failure');
  if (!box) return;
  box.textContent = '';
  box.hidden = true;
}
