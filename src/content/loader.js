/**
 * Classic content script loader that dynamically imports the ES module entry point.
 */
(async () => {
  await import(chrome.runtime.getURL('src/content/main.js'));
})();
