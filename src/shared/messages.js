/**
 * Centralized message identifiers and Chrome messaging helpers.
 * @module shared/messages
 */

/**
 * All internal extension message types, sources, and page postMessage identifiers.
 * Note: `PAGE_EXTRACT` and `PAGE_REQUEST` mirror `PAGE_MSG` in `src/content/extract.js`
 * because MAIN-world classic scripts cannot import ES modules.
 */
export const MSG = Object.freeze({
  SOURCE_WLM: 'wlm',

  // Tab -> Content script request types
  LIST_ALL: 'wlm-listAll',
  PING: 'wlm-ping',
  DELETE: 'wlm-delete',
  ADD: 'wlm-add',
  DELETE_OLDEST_N: 'wlm-deleteOldestN',
  SET_SORT: 'wlm-setSort',
  SHOW_CONTROLS: 'wlm-showControls',
  HIDE_CONTROLS: 'wlm-hideControls',
  SET_CONTROLS_ENABLED: 'wlm-setControlsEnabled',
  NAVIGATION_STARTED: 'wlm-navigationStarted',
  GET_PROGRESS: 'wlm-getProgress',

  // Runtime message sources
  UI: 'wlm-ui',
  PLAYBACK_REQUEST: 'wlm-playback-request',
  PLAYBACK: 'wlm-playback',
  PROGRESS: 'wlm-progress',

  // Page window.postMessage sources (shared contract with extract.js)
  PAGE_EXTRACT: 'wlmx-extract',
  PAGE_REQUEST: 'wlmx-request',
});

/**
 * Send a message to a specific Chrome tab.
 * @param {number} tabId
 * @param {Record<string, unknown>} message
 * @returns {Promise<any>}
 */
export async function sendToTab(tabId, message) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    throw new Error('chrome.tabs.sendMessage is unavailable');
  }
  return chrome.tabs.sendMessage(tabId, message);
}

/**
 * Send a runtime message to the background worker or panel.
 * @param {Record<string, unknown>} message
 * @returns {Promise<any>}
 */
export async function sendRuntime(message) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('chrome.runtime.sendMessage is unavailable');
  }
  return chrome.runtime.sendMessage(message);
}
