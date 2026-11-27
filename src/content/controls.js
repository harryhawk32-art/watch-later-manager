/**
 * Persistent on-page 3-button controls (Trusted Types safe) for YouTube pages.
 * @module content/controls
 */

import { onLangChange, t } from '../shared/i18n.js';
import { MSG, sendRuntime } from '../shared/messages.js';

/** @type {HTMLDivElement | null} */
let controlsBar = null;
let controlsRequested = false;
/** @type {ReturnType<typeof setInterval> | null} */
let controlsWatchdog = null;
/** @type {MutationObserver | null} */
let controlsObserver = null;
let controlsObserverPending = false;
/** @type {MutationObserver | null} */
let themeObserver = null;
let controlsEnabled = false;

const THEMES = {
  dark: {
    barBg: '#0f0f0f',
    barBorder: 'rgba(255,255,255,0.18)',
    barShadow: '0 2px 12px rgba(0,0,0,0.55)',
    next: ['#3ea6ff', '#0f0f0f'],
    random: ['rgba(62,166,255,0.22)', '#7cc1ff'],
    skip: ['rgba(255,255,255,0.1)', '#f1f1f1'],
  },
  light: {
    barBg: '#ffffff',
    barBorder: 'rgba(0,0,0,0.14)',
    barShadow: '0 2px 12px rgba(0,0,0,0.14)',
    next: ['#065fd4', '#ffffff'],
    random: ['rgba(6,95,212,0.12)', '#065fd4'],
    skip: ['rgba(0,0,0,0.06)', '#0f0f0f'],
  },
};

const BTN_SPECS = [
  ['next', 'ctrlNextLabel', 'ctrlNextTitle'],
  ['random', 'ctrlRandomLabel', 'ctrlRandomTitle'],
  ['skip', 'ctrlSkipLabel', 'ctrlSkipTitle'],
];

/**
 * Check whether the Chrome extension runtime context is still valid.
 * @returns {boolean}
 */
export function chromeContextAlive() {
  try {
    return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
  } catch {
    return false;
  }
}

/**
 * Tear down observers, timers, and DOM controls when the extension context is invalidated.
 */
export function engineSelfDestruct() {
  try {
    if (controlsWatchdog) {
      clearInterval(controlsWatchdog);
      controlsWatchdog = null;
    }
    if (controlsObserver) {
      controlsObserver.disconnect();
      controlsObserver = null;
    }
    if (themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
    }
    if (controlsBar) {
      controlsBar.remove();
      controlsBar = null;
    }
    controlsRequested = false;
    if (typeof window !== 'undefined') /** @type {any} */ (window).__wlmEngineLoaded = false;
  } catch {
    /* ignore */
  }
}

/**
 * Enable or disable the watchdog that keeps the controls bar mounted.
 * @param {boolean} v
 */
export function setControlsRequested(v) {
  controlsRequested = !!v;
  if (controlsRequested && !controlsWatchdog) {
    controlsWatchdog = setInterval(() => {
      if (!chromeContextAlive()) {
        engineSelfDestruct();
        return;
      }
      if (controlsRequested) renderControlsBar();
    }, 2000);
  } else if (!controlsRequested && controlsWatchdog) {
    clearInterval(controlsWatchdog);
    controlsWatchdog = null;
  }
}

/**
 * Set whether the on-page control buttons are interactive.
 * @param {boolean} enabled
 */
export function setControlsEnabled(enabled) {
  controlsEnabled = !!enabled;
  applyControlsEnabledState();
}

/**
 * Remove the on-page controls bar and stop its watchdog.
 */
export function hideControlsBar() {
  setControlsRequested(false);
  if (controlsBar) {
    controlsBar.remove();
    controlsBar = null;
  }
}

/**
 * Return whether the controls bar is currently connected to the DOM.
 * @returns {boolean}
 */
export function isControlsVisible() {
  return Boolean(controlsBar && controlsBar.isConnected);
}

function getControlsTheme() {
  return THEMES[typeof document !== 'undefined' && document.documentElement?.hasAttribute('dark') ? 'dark' : 'light'];
}

function applyControlsTheme() {
  if (!controlsBar) return;
  const p = getControlsTheme();
  controlsBar.style.background = p.barBg;
  controlsBar.style.border = `1px solid ${p.barBorder}`;
  controlsBar.style.boxShadow = p.barShadow;
  for (const btn of controlsBar.querySelectorAll('button')) {
    const pair = p[/** @type {keyof typeof p} */ (btn.dataset.wlmAction)];
    if (Array.isArray(pair)) {
      btn.style.background = pair[0];
      btn.style.color = pair[1];
    }
  }
}

function applyControlsEnabledState() {
  if (!controlsBar) return;
  for (const btn of controlsBar.querySelectorAll('button')) {
    btn.disabled = !controlsEnabled;
    btn.style.opacity = controlsEnabled ? '1' : '0.5';
    btn.style.cursor = controlsEnabled ? 'pointer' : 'default';
  }
  controlsBar.style.opacity = controlsEnabled ? '1' : '0.5';
}

/**
 * @param {string} id
 * @param {string} bg
 * @param {string | null} message
 * @param {number} [autoHideMs=0]
 */
function showToast(id, bg, message, autoHideMs = 0) {
  if (!message) {
    document.getElementById(id)?.remove();
    return;
  }
  let el = /** @type {(HTMLElement & { _hideTimer?: ReturnType<typeof setTimeout> }) | null} */ (
    document.getElementById(id)
  );
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.style.cssText = `position:fixed;top:50px;left:200px;z-index:2147483647;background:${bg};color:#fff;padding:8px 12px;border-radius:8px;font:13px sans-serif;`;
    document.body.appendChild(el);
  }
  el.textContent = message;
  if (autoHideMs > 0) {
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => el.remove(), autoHideMs);
  }
}

/**
 * Display or clear the transient controls status toast.
 * @param {string | null} msg
 */
export const showControlsStatus = (msg) => showToast('wlm-controls-status', '#1c2b3a', msg);

/**
 * @param {string} action
 * @param {string} labelKey
 * @param {string} titleKey
 * @param {string[]} pair
 * @returns {HTMLButtonElement}
 */
function controlsButton(action, labelKey, titleKey, pair) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.dataset.wlmLabelKey = labelKey;
  btn.dataset.wlmTitleKey = titleKey;
  btn.dataset.wlmAction = action;
  btn.textContent = t(labelKey);
  btn.title = t(titleKey);
  btn.style.cssText = `background:${pair[0]};color:${pair[1]};border:none;border-radius:16px;padding:5px 12px;font:500 12px Roboto,Arial,sans-serif;cursor:pointer;white-space:nowrap;transition:transform .08s,opacity .12s;`;
  btn.addEventListener('pointerdown', () => {
    btn.style.transform = 'scale(0.96)';
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
    btn.addEventListener(ev, () => {
      btn.style.transform = '';
    });
  }
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    if (btn.parentElement) {
      for (const b of btn.parentElement.querySelectorAll('button')) {
        b.disabled = true;
        b.style.opacity = '0.55';
        b.style.cursor = 'progress';
      }
    }
    showControlsStatus(t('ctrlProcessing'));
    try {
      const res = await sendRuntime({ source: MSG.UI, action });
      if (!res?.ok) throw new Error(res?.error || t('ctrlActionFailed'));
      showControlsStatus(null);
      btn.title = t(titleKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showControlsStatus(null);
      btn.title = msg;
      showToast('wlm-controls-error', '#301818', msg, 6000);
    } finally {
      applyControlsEnabledState();
    }
  });
  return btn;
}

function placeControlsBar() {
  if (!controlsBar) return;
  const search =
    document.querySelector('ytd-searchbox') ||
    document.querySelector('#search') ||
    document.querySelector('#masthead-container #center');
  const logo = document.querySelector('#logo') || document.querySelector('ytd-masthead #logo');
  const masthead = document.querySelector('#masthead-container') || document.querySelector('ytd-masthead');
  const barW = controlsBar.offsetWidth || 320;
  const barH = controlsBar.offsetHeight || 32;
  let left = 8;
  let top = 8;
  if (masthead) {
    const mr = masthead.getBoundingClientRect();
    top = mr.top + (mr.height - barH) / 2;
  }
  if (search && search.getBoundingClientRect().width > 0) {
    left = search.getBoundingClientRect().left - barW - 10;
  }
  if (logo) {
    left = Math.max(left, logo.getBoundingClientRect().right + 12);
  }
  controlsBar.style.left = `${Math.max(8, left)}px`;
  controlsBar.style.top = `${top}px`;
  controlsBar.style.right = 'auto';
  controlsBar.style.bottom = 'auto';
}

/**
 * Create or update the persistent 3-button controls bar in the YouTube header.
 */
export function renderControlsBar() {
  if (!controlsRequested) return;
  if (controlsBar && !controlsBar.isConnected) controlsBar = null;
  for (const el of document.querySelectorAll('#wlm-player-controls')) {
    if (el !== controlsBar) el.remove();
  }
  if (!controlsBar) {
    const bar = document.createElement('div');
    const p = getControlsTheme();
    for (const [act, lbl, ttl] of BTN_SPECS) {
      bar.appendChild(controlsButton(act, lbl, ttl, p[/** @type {'next' | 'random' | 'skip'} */ (act)]));
    }
    bar.id = 'wlm-player-controls';
    bar.style.cssText =
      'position:fixed;display:flex;align-items:center;gap:8px;border-radius:999px;padding:4px 6px;z-index:2147483000;';
    document.body.appendChild(bar);
    controlsBar = bar;
  }
  applyControlsTheme();
  applyControlsEnabledState();
  placeControlsBar();
}

/**
 * Query background playback state and restore the controls bar accordingly.
 * @returns {Promise<void>}
 */
export async function restorePlaybackControls() {
  try {
    const res = await sendRuntime({ source: MSG.PLAYBACK_REQUEST, command: 'get' });
    controlsEnabled = res?.ok === true;
    setControlsRequested(true);
    renderControlsBar();
  } catch {
    /* Context invalidated; reinjection will re-init. */
  }
}

/**
 * Register DOM observers and language listeners for the on-page controls bar.
 */
export function initControls() {
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && controlsRequested) renderControlsBar();
    });
  }
  onLangChange(() => {
    if (!controlsBar) return;
    for (const btn of controlsBar.querySelectorAll('button')) {
      if (btn.dataset.wlmLabelKey) btn.textContent = t(btn.dataset.wlmLabelKey);
      if (btn.dataset.wlmTitleKey) btn.title = t(btn.dataset.wlmTitleKey);
    }
    placeControlsBar();
  });
  if (typeof MutationObserver !== 'undefined') {
    const root = document.body || document.documentElement;
    if (root) {
      controlsObserver = new MutationObserver(() => {
        if (!chromeContextAlive()) {
          engineSelfDestruct();
          return;
        }
        if (!controlsRequested || (controlsBar && controlsBar.isConnected) || controlsObserverPending) return;
        controlsObserverPending = true;
        setTimeout(() => {
          controlsObserverPending = false;
          if (controlsRequested) renderControlsBar();
        }, 100);
      });
      controlsObserver.observe(root, { childList: true, subtree: true });
    }
    if (document.documentElement) {
      themeObserver = new MutationObserver(() => {
        if (!chromeContextAlive()) {
          engineSelfDestruct();
          return;
        }
        applyControlsTheme();
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });
    }
  }
}
