import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { installDomStub } from './helpers/dom-stub.js';

const bundlePath = path.join(process.cwd(), 'src/content/content.bundle.js');

test('content.bundle.js: loads as a classic script in vm and registers onMessage listener once', () => {
  const code = fs.readFileSync(bundlePath, 'utf8');
  const dom = installDomStub('https://www.youtube.com/playlist?list=WL');
  let addListenerCalls = 0;

  const chromeStub = {
    runtime: {
      id: 'test-ext-id',
      onMessage: {
        addListener(/** @type {unknown} */ fn) {
          assert.equal(typeof fn, 'function');
          addListenerCalls += 1;
        },
      },
      sendMessage: async () => ({ ok: false }),
    },
  };

  const context = vm.createContext({
    chrome: chromeStub,
    window: dom.win,
    document: dom.doc,
    location: dom.loc,
    MutationObserver: globalThis.MutationObserver,
    URL,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
  });

  vm.runInContext(code, context, { filename: 'src/content/content.bundle.js' });
  assert.equal(addListenerCalls, 1);

  // Re-running the bundle in the same window should be a no-op via __wlmEngineLoaded.
  vm.runInContext(code, context, { filename: 'src/content/content.bundle.js' });
  assert.equal(addListenerCalls, 1);
});
