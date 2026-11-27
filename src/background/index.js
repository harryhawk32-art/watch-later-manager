/**
 * Background service worker entry point: message routing, tab lifecycle, and side panel setup.
 * @module background/index
 */

import '../shared/i18n.js';
import { MSG } from '../shared/messages.js';
import { showControls } from './engine.js';
import { handlePlaybackMessage } from './quickwatch.js';
import { removeSession } from './session.js';

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.source !== MSG.UI && msg?.source !== MSG.PLAYBACK_REQUEST) return;
  handlePlaybackMessage(msg, sender).then(reply, (err) => {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') {
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.url?.startsWith('https://www.youtube.com/')) return showControls(tabId, true);
      })
      .catch(() => {});
  }
});

// Clean up playback session when a tab closes so reused tab IDs never inherit old queues.
chrome.tabs.onRemoved.addListener((tabId) => {
  void removeSession(tabId);
});

if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('[WLM] setPanelBehavior failed:', err));
} else {
  chrome.action.onClicked.addListener(() => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('src/panel/index.html') });
  });
}
