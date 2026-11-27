(() => {
  'use strict';

  const WLM = (globalThis.__wlm = globalThis.__wlm || {});

  // ---- Control bar under the player (Next (Delete) / Random (Delete) / Skip) --
  // The side panel / background manages the queue; these buttons dispatch actions.
  // Use createElement + textContent only to comply with Trusted Types (CSP).
  let controlsBar = null;
  let controlsRequested = false;
  let controlsStored = null;
  let controlsWatchdog = null;
  let controlsObserver = null;
  let controlsObserverPending = false;
  let themeObserver = null;
  let controlsEnabled = false;

  // Check whether the extension context is still alive. Reloading the extension on
  // chrome://extensions causes prior page contexts to throw "Extension context invalidated".
  function chromeContextAlive() {
    try {
      return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
    } catch {
      return false;
    }
  }

  // Clean up an old engine whose chrome APIs were invalidated after extension reload.
  // Remove the bar, stop watchdog/observer, and clear the loaded flag so the next
  // reinjection can initialize a new engine cleanly.
  function engineSelfDestruct() {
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
      if (typeof window !== 'undefined') window.__wlmEngineLoaded = false;
    } catch {
      /* ignore */
    }
  }

  // Toggle controlsRequested. When ON, a 2s watchdog verifies the bar is present
  // and restores it if YouTube re-renders remove it.
  // While WLM is active, keep the bar rendered across all YouTube pages.
  function setControlsRequested(v) {
    controlsRequested = !!v;
    if (controlsRequested && !controlsWatchdog) {
      controlsWatchdog = setInterval(() => {
        if (!chromeContextAlive()) {
          engineSelfDestruct();
          return;
        }
        if (controlsRequested) renderControlsBar(3);
      }, 2000);
    } else if (!controlsRequested && controlsWatchdog) {
      clearInterval(controlsWatchdog);
      controlsWatchdog = null;
    }
  }

  // Restore the control bar immediately if YouTube DOM mutations remove it.
  // Background tabs throttle setInterval, so MutationObserver fills the gap.
  function startControlsObserver() {
    if (controlsObserver || typeof MutationObserver === 'undefined') return;
    const root = document.body || document.documentElement;
    if (!root) return;
    controlsObserver = new MutationObserver(() => {
      if (!chromeContextAlive()) {
        engineSelfDestruct();
        return;
      }
      if (!controlsRequested) return;
      if (controlsBar && controlsBar.isConnected) return;
      if (controlsObserverPending) return;
      controlsObserverPending = true;
      setTimeout(() => {
        controlsObserverPending = false;
        if (controlsRequested) renderControlsBar(3);
      }, 100);
    });
    controlsObserver.observe(root, { childList: true, subtree: true });
  }

  // Persist control bar visibility in storage so it restores after page reload
  function setControlsStored(active) {
    const v = !!active;
    if (controlsStored === v) return;
    controlsStored = v;
    try {
      chrome.storage.local.set({ wlmControls: v });
    } catch {
      /* ignore */
    }
  }

  function isYoutubeDarkTheme() {
    return typeof document !== 'undefined' && !!document.documentElement?.hasAttribute('dark');
  }

  function getControlsThemePalette() {
    if (isYoutubeDarkTheme()) {
      return {
        barBg: '#0f0f0f',
        barBorder: 'rgba(255,255,255,0.18)',
        barShadow: '0 2px 12px rgba(0,0,0,0.55)',
        nextBg: '#3ea6ff',
        nextColor: '#0f0f0f',
        randomBg: 'rgba(62,166,255,0.22)',
        randomColor: '#7cc1ff',
        skipBg: 'rgba(255,255,255,0.1)',
        skipColor: '#f1f1f1',
      };
    }
    return {
      barBg: '#ffffff',
      barBorder: 'rgba(0,0,0,0.14)',
      barShadow: '0 2px 12px rgba(0,0,0,0.14)',
      nextBg: '#065fd4',
      nextColor: '#ffffff',
      randomBg: 'rgba(6,95,212,0.12)',
      randomColor: '#065fd4',
      skipBg: 'rgba(0,0,0,0.06)',
      skipColor: '#0f0f0f',
    };
  }

  function applyControlsTheme() {
    if (!controlsBar) return;
    const p = getControlsThemePalette();
    controlsBar.style.background = p.barBg;
    controlsBar.style.border = `1px solid ${p.barBorder}`;
    controlsBar.style.boxShadow = p.barShadow;
    for (const btn of controlsBar.querySelectorAll('button')) {
      const act = btn.dataset.wlmAction;
      if (act === 'next') {
        btn.style.background = p.nextBg;
        btn.style.color = p.nextColor;
      } else if (act === 'random') {
        btn.style.background = p.randomBg;
        btn.style.color = p.randomColor;
      } else if (act === 'skip') {
        btn.style.background = p.skipBg;
        btn.style.color = p.skipColor;
      }
    }
  }

  function startThemeObserver() {
    if (themeObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.documentElement) return;
    themeObserver = new MutationObserver(() => {
      if (!chromeContextAlive()) {
        engineSelfDestruct();
        return;
      }
      applyControlsTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });
  }

  function controlsButton(labelKey, titleKey, style, action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.wlmLabelKey = labelKey;
    btn.dataset.wlmTitleKey = titleKey;
    btn.dataset.wlmAction = action;
    btn.textContent = WLM.t(labelKey);
    btn.title = WLM.t(titleKey);
    btn.style.cssText = style;
    btn.style.transition = 'transform .08s, opacity .12s';
    btn.addEventListener('pointerdown', () => { btn.style.transform = 'scale(0.96)'; });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      btn.addEventListener(ev, () => { btn.style.transform = ''; });
    }
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const bar = btn.parentElement;
      for (const button of bar.querySelectorAll('button')) {
        button.disabled = true;
        button.style.opacity = '0.55';
        button.style.cursor = 'progress';
      }
      showControlsStatus(WLM.t('ctrlProcessing'));
      try {
        const response = await chrome.runtime.sendMessage({ source: 'wlm-ui', action });
        if (!response?.ok) throw new Error(response?.error || WLM.t('ctrlActionFailed'));
        showControlsStatus(null);
        btn.title = WLM.t(titleKey);
      } catch (err) {
        showControlsStatus(null);
        btn.title = err.message;
        showControlsError(err.message);
      } finally { applyControlsEnabledState(); }
    });
    return btn;
  }

  function updateControlsLabels() {
    if (!controlsBar) return;
    for (const btn of controlsBar.querySelectorAll('button')) {
      if (btn.dataset.wlmLabelKey) btn.textContent = WLM.t(btn.dataset.wlmLabelKey);
      if (btn.dataset.wlmTitleKey) btn.title = WLM.t(btn.dataset.wlmTitleKey);
    }
    placeControlsBar();
  }

  function showControlsStatus(message) {
    if (!message) {
      document.getElementById('wlm-controls-status')?.remove();
      return;
    }
    let status = document.getElementById('wlm-controls-status');
    if (!status) {
      status = document.createElement('div');
      status.id = 'wlm-controls-status';
      status.style.cssText = 'position:fixed;top:50px;left:200px;z-index:2147483647;background:#1c2b3a;color:#fff;padding:8px 12px;border-radius:8px;font:13px sans-serif;';
      document.body.appendChild(status);
    }
    status.textContent = message;
  }

  function showControlsError(message) {
    let status = document.getElementById('wlm-controls-error');
    if (!status) {
      status = document.createElement('div');
      status.id = 'wlm-controls-error';
      status.style.cssText = 'position:fixed;top:50px;left:200px;z-index:2147483647;background:#301818;color:#fff;padding:8px 12px;border-radius:8px;font:13px sans-serif;';
      document.body.appendChild(status);
    }
    status.textContent = message;
    clearTimeout(status._hideTimer);
    status._hideTimer = setTimeout(() => status.remove(), 6000);
  }

  async function restorePlaybackControls() {
    try {
      const response = await chrome.runtime.sendMessage({ source: 'wlm-playback-request', command: 'get' });
      controlsEnabled = response?.ok === true;
      setControlsRequested(true);
      renderControlsBar();
      applyControlsEnabledState();
    } catch { /* Context invalidated; the refreshed extension will reinject. */ }
  }

  function controlsBarMarkup() {
    const bar = document.createElement('div');
    const p = getControlsThemePalette();
    const baseStyle = 'border:none;border-radius:16px;padding:5px 12px;font:500 12px Roboto,Arial,sans-serif;cursor:pointer;white-space:nowrap;';
    bar.appendChild(
      controlsButton('ctrlNextLabel', 'ctrlNextTitle', `background:${p.nextBg};color:${p.nextColor};${baseStyle}`, 'next')
    );
    bar.appendChild(
      controlsButton('ctrlRandomLabel', 'ctrlRandomTitle', `background:${p.randomBg};color:${p.randomColor};${baseStyle}`, 'random')
    );
    bar.appendChild(
      controlsButton('ctrlSkipLabel', 'ctrlSkipTitle', `background:${p.skipBg};color:${p.skipColor};${baseStyle}`, 'skip')
    );
    return bar;
  }

  function renderControlsBar() {
    if (!controlsRequested) return;
    // Recreate the bar if detached from the DOM after SPA navigation
    if (controlsBar && !controlsBar.isConnected) controlsBar = null;
    // Remove stale clones left behind by YouTube re-renders
    for (const el of document.querySelectorAll('#wlm-player-controls')) {
      if (el !== controlsBar) el.remove();
    }
    if (controlsBar) {
      applyControlsTheme();
      applyControlsEnabledState();
      placeControlsBar();
      return;
    }
    // Persistent bar: placed with position:fixed on body, independent of YouTube DOM structure
    const bar = controlsBarMarkup();
    bar.id = 'wlm-player-controls';
    bar.dataset.mode = 'fixed';
    bar.style.cssText =
      'position:fixed;display:flex;align-items:center;gap:8px;' +
      'border-radius:999px;padding:4px 6px;z-index:2147483000;';
    document.body.appendChild(bar);
    controlsBar = bar;
    applyControlsTheme();
    applyControlsEnabledState();
    placeControlsBar();
  }

  // Position near the left of the search bar, or at the header left on pages without one (e.g. /shorts),
  // without overlapping the YouTube logo.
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
      const r = search.getBoundingClientRect();
      left = r.left - barW - 10;
    }
    if (logo) {
      const lr = logo.getBoundingClientRect();
      const minLeft = lr.right + 12;
      if (left < minLeft) left = minLeft;
    }
    if (left < 8) left = 8;
    controlsBar.style.left = `${left}px`;
    controlsBar.style.top = `${top}px`;
    controlsBar.style.right = 'auto';
    controlsBar.style.bottom = 'auto';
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

  function removeControlsBar() {
    if (controlsBar) {
      controlsBar.remove();
      controlsBar = null;
    }
  }

  function setControlsEnabled(enabled) {
    controlsEnabled = !!enabled;
    applyControlsEnabledState();
  }

  function getControlsState() {
    return {
      controlsVisible: !!(controlsBar && controlsBar.isConnected),
      controlsMode: controlsBar ? controlsBar.dataset.mode : null,
    };
  }

  function initControls() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && controlsRequested) renderControlsBar(3);
      });
    }
    if (globalThis.__wlmI18n?.onLangChange) {
      globalThis.__wlmI18n.onLangChange(() => updateControlsLabels());
    }
    startControlsObserver();
    startThemeObserver();
  }

  Object.assign(WLM, {
    chromeContextAlive,
    setControlsRequested,
    setControlsStored,
    showControlsStatus,
    restorePlaybackControls,
    renderControlsBar,
    removeControlsBar,
    setControlsEnabled,
    getControlsState,
    initControls,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WLM;
  }
})();
