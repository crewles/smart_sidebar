'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const UTILS_CODE = fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8');
const OPTIONS_CODE = fs.readFileSync(path.join(__dirname, '..', 'options.js'), 'utf8');

function createOptionsHarness(options = {}) {
  const byId = new Map();
  const store = { ...(options.initialStorage || {}) };
  const storageListeners = [];
  const timeouts = [];
  const revokedUrls = [];
  let forceSetError = options.forceSetError || null;

  function createElement(tagName, id = '') {
    const listeners = new Map();
    const el = {
      tagName: String(tagName).toUpperCase(),
      id,
      children: [],
      parentNode: null,
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      href: '',
      download: '',
      files: [],
      classList: {
        _set: new Set(),
        add(...names) {
          for (const n of names) this._set.add(n);
        },
        remove(...names) {
          for (const n of names) this._set.delete(n);
        },
        contains(n) {
          return this._set.has(n);
        },
        toggle(n, force) {
          if (force === undefined) {
            if (this._set.has(n)) {
              this._set.delete(n);
              return false;
            }
            this._set.add(n);
            return true;
          }
          if (force) {
            this._set.add(n);
            return true;
          }
          this._set.delete(n);
          return false;
        }
      },
      set className(val) {
        this.classList._set = new Set(String(val).split(/\s+/).filter(Boolean));
      },
      get className() {
        return Array.from(this.classList._set).join(' ');
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) el.appendChild(n);
      },
      replaceChildren(...nodes) {
        el.children = [];
        for (const n of nodes) el.appendChild(n);
      },
      remove() {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx !== -1) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatchEvent(type, evt = {}) {
        const fns = listeners.get(type) || [];
        for (const fn of fns) {
          await fn({ type, target: el, preventDefault() {}, ...evt });
        }
      },
      click() {
        return el.dispatchEvent('click');
      }
    };
    if (id) byId.set(id, el);
    return el;
  }

  for (const [tag, id] of [
    ['div', 'site-list'],
    ['button', 'export-btn'],
    ['button', 'import-btn'],
    ['input', 'import-file'],
    ['button', 'clear-all'],
    ['div', 'status'],
    ['p', 'version']
  ]) {
    createElement(tag, id);
  }

  const body = createElement('body');

  const document = {
    body,
    getElementById: id => byId.get(id) || null,
    createElement: tag => createElement(tag)
  };

  const browser = {
    runtime: {
      getManifest: () => ({ version: '2.1.3' })
    },
    storage: {
      local: {
        async get(keys) {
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
          if (forceSetError) {
            throw forceSetError;
          }
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = {
              oldValue: structuredClone(store[k]),
              newValue: structuredClone(v)
            };
            store[k] = structuredClone(v);
          }
          for (const fn of storageListeners) {
            fn(changes, 'local');
          }
        }
      },
      onChanged: {
        addListener(fn) {
          storageListeners.push(fn);
        }
      }
    }
  };

  const CustomURL = class extends URL {};
  CustomURL.createObjectURL = () => 'blob:mock-1';
  CustomURL.revokeObjectURL = url => revokedUrls.push(url);

  const sandbox = {
    globalThis: null,
    document,
    browser,
    URL: CustomURL,
    Blob,
    setTimeout(fn, delay) {
      timeouts.push({ fn, delay });
      return timeouts.length;
    },
    clearTimeout() {},
    console,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    RegExp,
    Date,
    JSON,
    crypto: globalThis.crypto
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(UTILS_CODE, sandbox, { filename: 'utils.js' });
  vm.runInContext(OPTIONS_CODE, sandbox, { filename: 'options.js' });

  return {
    byId,
    store,
    timeouts,
    revokedUrls,
    setForceSetError(err) {
      forceSetError = err;
    }
  };
}

const flush = () => new Promise(r => setTimeout(r, 10));

test('options import treats mobile:"false" as false and deduplicates trailing-slash URL variants', async () => {
  const h = createOptionsHarness({
    initialStorage: {
      sites: [
        {
          id: 's1',
          name: 'Existing',
          url: 'https://example.com',
          faviconUrl: 'https://example.com/favicon.ico',
          mobile: false
        }
      ]
    }
  });
  await flush();

  const importFile = h.byId.get('import-file');
  const payload = JSON.stringify([
    { name: 'Duplicate', url: 'https://example.com/', mobile: true },
    { name: 'NewSite', url: 'https://new.example/', mobile: 'false' }
  ]);
  importFile.files = [
    {
      size: payload.length,
      text: async () => payload
    }
  ];
  await importFile.dispatchEvent('change');
  await flush();

  assert.equal(h.store.sites.length, 2);
  const imported = h.store.sites.find(s => s.url === 'https://new.example/');
  assert.ok(imported);
  assert.equal(imported.mobile, false);
  assert.match(h.byId.get('status').textContent, /Imported 1 site\(s\), skipped 1/);
});

test('options import reports storage failure distinctly from JSON parse error', async () => {
  const h = createOptionsHarness({
    initialStorage: { sites: [] },
    forceSetError: new Error('QuotaExceededError')
  });
  await flush();

  const importFile = h.byId.get('import-file');
  const payload = JSON.stringify([{ name: 'Site', url: 'https://site.example/' }]);
  importFile.files = [
    {
      size: payload.length,
      text: async () => payload
    }
  ];
  await importFile.dispatchEvent('change');
  await flush();

  const status = h.byId.get('status');
  assert.equal(status.classList.contains('error'), true);
  assert.notEqual(status.textContent, 'Failed to parse JSON backup file.');
  assert.match(status.textContent, /save|storage/i);
});

test('options renders and deletes cleanly when storage contains null/corrupt entries', async () => {
  const h = createOptionsHarness({
    initialStorage: {
      sites: [
        null,
        { id: 'bad', name: 'Bad', url: 'javascript:alert(1)' },
        { id: 'good', name: 'Good', url: 'https://good.example/' }
      ],
      activeId: 'good'
    }
  });
  await flush();

  const list = h.byId.get('site-list');
  assert.equal(list.children.length, 1);

  const deleteBtn = list.children[0].children[2];
  await deleteBtn.click();
  await flush();

  assert.equal(h.store.sites.length, 0);
  assert.equal(h.store.activeId, null);
});

test('options export revokes blob URL with safe delay (>= 10000ms)', async () => {
  const h = createOptionsHarness({
    initialStorage: {
      sites: [{ id: 's1', name: 'One', url: 'https://one.example/', mobile: false }]
    }
  });
  await flush();

  await h.byId.get('export-btn').click();
  await flush();

  const revokeTimer = h.timeouts.find(t => t.delay >= 10000);
  assert.ok(revokeTimer, `expected blob URL revocation delay >= 10000ms, got ${JSON.stringify(h.timeouts.map(t => t.delay))}`);
});
