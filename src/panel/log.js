/**
 * DOM helpers, status bar, busy state, download helper, and panel log output.
 * @module panel/log
 */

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
