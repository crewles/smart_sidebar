'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const UTILS_CODE = fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8');
const BG_CODE = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

function createEventTarget() {
  const listeners = [];
  return {
    addListener(fn, filter, extraInfoSpec) {
      listeners.push({ fn, filter, extraInfoSpec });
    },
    listeners,
    async dispatch(...args) {
      let last;
      for (const entry of listeners) {
        last = await entry.fn(...args);
      }
      return last;
    },
    dispatchSync(...args) {
      let last;
      for (const entry of listeners) {
        last = entry.fn(...args);
      }
      return last;
    }
  };
}

function createBackgroundHarness(options = {}) {
  const extOrigin = options.extOrigin || 'moz-extension://1234-5678/';
  const store = { ...(options.initialStorage || {}) };
  const storageDelayMs = options.storageDelayMs || 0;

  const storageOnChanged = createEventTarget();
  const runtimeOnMessage = createEventTarget();
  const runtimeOnInstalled = createEventTarget();
  const browserActionOnClicked = createEventTarget();
  const contextMenusOnClicked = createEventTarget();
  const onBeforeRequest = createEventTarget();
  const onHeadersReceived = createEventTarget();
  const onBeforeSendHeaders = createEventTarget();
  const onCompleted = createEventTarget();
  const onErrorOccurred = createEventTarget();

  const calls = {
    sidebarOpen: 0,
    sidebarToggle: 0,
    menuCreated: [],
    menuRemoved: 0
  };

  const delay = () => (storageDelayMs > 0 ? new Promise(r => setTimeout(r, storageDelayMs)) : Promise.resolve());

  const browser = {
    runtime: {
      getURL: p => extOrigin + (p || ''),
      onMessage: runtimeOnMessage,
      onInstalled: runtimeOnInstalled
    },
    storage: {
      local: {
        async get(keys) {
          await delay();
          if (typeof keys === 'string') {
            return keys in store ? { [keys]: structuredClone(store[keys]) } : {};
          }
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) {
              if (k in store) out[k] = structuredClone(store[k]);
            }
            return out;
          }
          return structuredClone(store);
        },
        async set(obj) {
          await delay();
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = {
              oldValue: structuredClone(store[k]),
              newValue: structuredClone(v)
            };
            store[k] = structuredClone(v);
          }
          storageOnChanged.dispatchSync(changes, 'local');
        }
      },
      onChanged: storageOnChanged
    },
    browserAction: {
      onClicked: browserActionOnClicked
    },
    sidebarAction: {
      open() {
        calls.sidebarOpen++;
        return Promise.resolve();
      },
      toggle() {
        calls.sidebarToggle++;
        return Promise.resolve();
      }
    },
    contextMenus: {
      removeAll() {
        calls.menuRemoved++;
        return Promise.resolve();
      },
      create(item) {
        calls.menuCreated.push(item);
        return item.id;
      },
      onClicked: contextMenusOnClicked
    },
    webRequest: {
      onBeforeRequest,
      onHeadersReceived,
      onBeforeSendHeaders,
      onCompleted,
      onErrorOccurred
    }
  };

  const sandbox = {
    globalThis: null,
    browser,
    console,
    setTimeout,
    clearTimeout,
    URL,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    RegExp,
    Date,
    crypto: globalThis.crypto
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(UTILS_CODE, sandbox, { filename: 'utils.js' });
  vm.runInContext(BG_CODE, sandbox, { filename: 'background.js' });

  return {
    extOrigin,
    store,
    calls,
    browser,
    events: {
      onBeforeRequest,
      onHeadersReceived,
      onBeforeSendHeaders,
      onCompleted,
      onErrorOccurred,
      contextMenusOnClicked,
      runtimeOnMessage,
      storageOnChanged
    }
  };
}

test('background correlates SW navigation preload when sidebar URL contains #fragment', async () => {
  const h = createBackgroundHarness();
  await new Promise(r => setTimeout(r, 0));

  h.events.onBeforeRequest.dispatchSync({
    requestId: 'req-sub',
    url: 'https://mail.google.com/mail/u/0/#inbox',
    type: 'sub_frame',
    tabId: -1,
    frameId: 10,
    parentFrameId: 0,
    frameAncestors: [{ frameId: 0, url: `${h.extOrigin}sidebar.html` }]
  });

  // SW navigation preload drops #inbox
  h.events.onBeforeRequest.dispatchSync({
    requestId: 'req-sw',
    url: 'https://mail.google.com/mail/u/0/',
    type: 'sub_frame',
    tabId: -1,
    frameId: -1,
    parentFrameId: -1,
    documentUrl: 'https://mail.google.com/mail/u/0/'
  });

  const result = h.events.onHeadersReceived.dispatchSync({
    requestId: 'req-sw',
    url: 'https://mail.google.com/mail/u/0/',
    type: 'sub_frame',
    tabId: -1,
    frameId: -1,
    parentFrameId: -1,
    responseHeaders: [
      { name: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { name: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
      { name: 'Content-Type', value: 'text/html' }
    ]
  });

  assert.deepEqual(Array.from(result.responseHeaders), [{ name: 'Content-Type', value: 'text/html' }]);
});

test('background Mobile View applies to subdomains of www host and tracked SW requests, not normal tabs', async () => {
  const h = createBackgroundHarness();
  await new Promise(r => setTimeout(r, 0));

  // Initially empty mobileHosts -> returns {}
  const emptyRes = h.events.onBeforeSendHeaders.dispatchSync({
    requestId: 'r0',
    url: 'https://music.youtube.com/',
    type: 'sub_frame',
    tabId: -1,
    frameAncestors: [{ frameId: 0, url: `${h.extOrigin}sidebar.html` }],
    requestHeaders: [{ name: 'User-Agent', value: 'DesktopUA' }]
  });
  assert.deepEqual({ ...emptyRes }, {});

  // Sync www.youtube.com with mobile: true
  await h.events.runtimeOnMessage.dispatch({
    type: 'syncMobileHosts',
    sites: [{ id: 's1', name: 'YouTube', url: 'https://www.youtube.com/', mobile: true }]
  });

  // Subdomain music.youtube.com in sidebar gets mobile UA
  const subRes = h.events.onBeforeSendHeaders.dispatchSync({
    requestId: 'r1',
    url: 'https://music.youtube.com/',
    type: 'sub_frame',
    tabId: -1,
    frameAncestors: [{ frameId: 0, url: `${h.extOrigin}sidebar.html` }],
    requestHeaders: [{ name: 'User-Agent', value: 'DesktopUA' }]
  });
  assert.ok(subRes.requestHeaders.some(hdr => hdr.name === 'User-Agent' && /Android 14; Mobile/.test(hdr.value)));

  // Tracked SW request gets mobile UA
  h.events.onBeforeRequest.dispatchSync({
    requestId: 'r2-src',
    url: 'https://www.youtube.com/',
    type: 'sub_frame',
    tabId: -1,
    frameId: 5,
    parentFrameId: 0,
    frameAncestors: [{ frameId: 0, url: `${h.extOrigin}sidebar.html` }]
  });
  h.events.onBeforeRequest.dispatchSync({
    requestId: 'r2-sw',
    url: 'https://www.youtube.com/',
    type: 'other',
    tabId: -1,
    frameId: -1,
    parentFrameId: -1,
    documentUrl: 'https://www.youtube.com/sw.js'
  });
  const swRes = h.events.onBeforeSendHeaders.dispatchSync({
    requestId: 'r2-sw',
    url: 'https://www.youtube.com/',
    type: 'other',
    tabId: -1,
    frameId: -1,
    parentFrameId: -1,
    requestHeaders: [{ name: 'User-Agent', value: 'DesktopUA' }]
  });
  assert.ok(swRes.requestHeaders.some(hdr => hdr.name === 'User-Agent' && /Android 14; Mobile/.test(hdr.value)));

  // Normal tab (tabId: 1) must NEVER be touched
  assert.equal(h.events.onBeforeSendHeaders.listeners[0].filter.tabId, -1);
  const tabRes = h.events.onBeforeSendHeaders.dispatchSync({
    requestId: 'r3-tab',
    url: 'https://www.youtube.com/',
    type: 'sub_frame',
    tabId: 1,
    frameAncestors: [{ frameId: 0, url: 'https://www.youtube.com/' }],
    requestHeaders: [{ name: 'User-Agent', value: 'DesktopUA' }]
  });
  assert.deepEqual({ ...tabRes }, {});
});

test('contextMenus.onClicked opens sidebar synchronously, serializes concurrent clicks, normalizes URLs, and trims tab title', async () => {
  const h = createBackgroundHarness({
    storageDelayMs: 15,
    initialStorage: {
      sites: [
        {
          id: 'existing-1',
          name: 'Example',
          url: 'https://example.com',
          faviconUrl: 'https://example.com/favicon.ico',
          mobile: false
        }
      ],
      activeId: null
    }
  });
  await new Promise(r => setTimeout(r, 30));

  // Synchronous sidebarAction.open() check
  const p0 = h.events.contextMenusOnClicked.dispatch(
    { menuItemId: 'open-in-smart-sidebar', linkUrl: 'https://example.com' },
    { title: 'Ignored', favIconUrl: '' }
  );
  assert.equal(h.calls.sidebarOpen, 1);
  await p0;
  assert.equal(h.store.sites.length, 1);
  assert.equal(h.store.activeId, 'existing-1');

  // Concurrent clicks on two distinct links must NOT overwrite each other
  const p1 = h.events.contextMenusOnClicked.dispatch(
    { menuItemId: 'open-in-smart-sidebar', linkUrl: 'https://alpha.example/one' },
    {}
  );
  const p2 = h.events.contextMenusOnClicked.dispatch(
    { menuItemId: 'open-in-smart-sidebar', pageUrl: 'https://beta.example/two' },
    { title: '   ', favIconUrl: '' }
  );
  await Promise.all([p1, p2]);

  assert.equal(h.store.sites.length, 3);
  const alpha = h.store.sites.find(s => s.url === 'https://alpha.example/one');
  const beta = h.store.sites.find(s => s.url === 'https://beta.example/two');
  assert.ok(alpha);
  assert.ok(beta);
  // Whitespace-only tab.title falls back to hostname
  assert.equal(beta.name, 'beta.example');
});
