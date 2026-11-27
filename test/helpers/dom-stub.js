/**
 * Lightweight DOM, window, and document stubs for Node tests.
 */
import { URL } from 'node:url';

export function createStubElement(tag = 'div') {
  const listeners = new Map();
  const attributes = new Map();
  /** @type {any[]} */
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    type: '',
    textContent: '',
    title: '',
    className: '',
    disabled: false,
    href: '',
    download: '',
    scrollTop: 0,
    scrollHeight: 0,
    offsetWidth: 320,
    offsetHeight: 32,
    isConnected: false,
    parentElement: null,
    dataset: /** @type {Record<string, string>} */ ({}),
    style: /** @type {Record<string, string>} */ ({ cssText: '' }),
    _rect: { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 },
    getBoundingClientRect() {
      return { ...el._rect };
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    appendChild(child) {
      child.parentElement = el;
      child.isConnected = el.isConnected;
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') el.appendChild(n);
      }
    },
    remove() {
      el.isConnected = false;
      if (el.parentElement && Array.isArray(el.parentElement._children)) {
        const idx = el.parentElement._children.indexOf(el);
        if (idx >= 0) el.parentElement._children.splice(idx, 1);
      }
      el.parentElement = null;
    },
    click() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    querySelectorAll(selector) {
      if (selector === 'button') {
        return children.filter((c) => c.tagName === 'BUTTON');
      }
      if (selector.startsWith('#')) {
        const id = selector.slice(1);
        return children.filter((c) => c.id === id);
      }
      return [];
    },
    _children: children,
    _listeners: listeners,
  };
  return el;
}

export function installDomStub(initialUrl = 'https://www.youtube.com/watch?v=vid1') {
  const url = new URL(initialUrl);
  /** @type {Map<string, any>} */
  const selectorMap = new Map();
  /** @type {Map<string, any>} */
  const idMap = new Map();
  /** @type {Map<string, Function[]>} */
  const windowListeners = new Map();
  /** @type {any[]} */
  const postedMessages = [];

  const documentElement = createStubElement('html');
  documentElement.isConnected = true;
  const body = createStubElement('body');
  body.isConnected = true;

  const origAppendChild = body.appendChild.bind(body);
  body.appendChild = (child) => {
    const res = origAppendChild(child);
    if (child.id) idMap.set(child.id, child);
    return res;
  };

  const doc = {
    hidden: false,
    cookie: 'SAPISID=test-sapisid-secret',
    documentElement,
    body,
    createElement(tag) {
      return createStubElement(tag);
    },
    getElementById(id) {
      if (idMap.has(id)) {
        const el = idMap.get(id);
        if (el.isConnected) return el;
        idMap.delete(id);
      }
      return body._children.find((c) => c.id === id) || null;
    },
    querySelector(selector) {
      if (selectorMap.has(selector)) return selectorMap.get(selector);
      if (selector.startsWith('#')) return doc.getElementById(selector.slice(1));
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '#wlm-player-controls') {
        return body._children.filter((c) => c.id === 'wlm-player-controls');
      }
      return [];
    },
    addEventListener() {},
  };

  const win = {
    __wlmEngineLoaded: false,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    postMessage(data) {
      postedMessages.push(data);
    },
    dispatchMessage(data, source = win) {
      for (const fn of windowListeners.get('message') || []) {
        fn({ data, source });
      }
    },
  };

  const loc = {
    href: url.href,
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    setUrl(nextUrl) {
      const u = new URL(nextUrl);
      loc.href = u.href;
      loc.origin = u.origin;
      loc.pathname = u.pathname;
      loc.search = u.search;
    },
  };

  globalThis.document = /** @type {any} */ (doc);
  globalThis.window = /** @type {any} */ (win);
  globalThis.location = /** @type {any} */ (loc);
  globalThis.MutationObserver = /** @type {any} */ (
    class {
      observe() {}
      disconnect() {}
    }
  );

  return {
    doc,
    win,
    loc,
    selectorMap,
    postedMessages,
    resetSelectors() {
      selectorMap.clear();
    },
  };
}
