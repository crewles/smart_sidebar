'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const UTILS_CODE = fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8');
const SIDEBAR_CODE = fs.readFileSync(path.join(__dirname, '..', 'sidebar.js'), 'utf8');

function createDomEnvironment() {
  const byId = new Map();
  let activeElement = null;
  let rafSeq = 0;
  const rafQueue = new Map();
  const srcLog = [];

  function createClassList(el) {
    const set = new Set();
    return {
      add(...names) {
        for (const n of names) set.add(n);
      },
      remove(...names) {
        for (const n of names) set.delete(n);
      },
      contains(n) {
        return set.has(n);
      },
      toggle(n, force) {
        if (force === undefined) {
          if (set.has(n)) {
            set.delete(n);
            return false;
          }
          set.add(n);
          return true;
        }
        if (force) {
          set.add(n);
          return true;
        }
        set.delete(n);
        return false;
      }
    };
  }

  function matchesSimpleSelector(el, sel) {
    if (sel === '.rail-item') return el.classList.contains('rail-item');
    if (sel === '.rail-tab') return el.classList.contains('rail-tab');
    if (sel === '.ctx-item:not(:disabled)') return el.classList.contains('ctx-item') && !el.disabled;
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    return el.tagName === sel.toUpperCase();
  }

  function queryAll(root, sel) {
    const out = [];
    for (const child of root.children) {
      if (matchesSimpleSelector(child, sel)) out.push(child);
      out.push(...queryAll(child, sel));
    }
    return out;
  }

  function createElement(tagName, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    let _src = '';
    const el = {
      tagName: String(tagName).toUpperCase(),
      id,
      className: '',
      children: [],
      parentNode: null,
      style: {},
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      title: '',
      textContent: '',
      draggable: false,
      offsetWidth: 160,
      offsetHeight: 200,
      attributes: attrs,
      get classList() {
        return classListProxy;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      contains(target) {
        if (!target) return false;
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      appendChild(child) {
        if (child.parentNode && child.parentNode !== el) {
          child.parentNode._detach(child);
        } else if (child.parentNode === el) {
          el._detach(child);
        }
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) el.appendChild(n);
      },
      insertBefore(newNode, refNode) {
        if (newNode.parentNode) {
          newNode.parentNode._detach(newNode);
        }
        newNode.parentNode = el;
        if (!refNode) {
          el.children.push(newNode);
          return newNode;
        }
        const idx = el.children.indexOf(refNode);
        if (idx === -1) {
          el.children.push(newNode);
        } else {
          el.children.splice(idx, 0, newNode);
        }
        return newNode;
      },
      _detach(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
      },
      replaceChildren(...nodes) {
        for (const c of el.children) {
          if (activeElement && c.contains(activeElement)) {
            activeElement = null;
          }
          c.parentNode = null;
        }
        el.children = [];
        for (const n of nodes) el.appendChild(n);
      },
      remove() {
        if (activeElement && el.contains(activeElement)) {
          activeElement = null;
        }
        if (el.parentNode) el.parentNode._detach(el);
      },
      querySelector(sel) {
        return queryAll(el, sel)[0] || null;
      },
      querySelectorAll(sel) {
        return queryAll(el, sel);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatchEvent(type, eventObj = {}) {
        const evt = {
          type,
          target: el,
          preventDefault() {},
          stopPropagation() {},
          ...eventObj
        };
        const fns = listeners.get(type) || [];
        for (const fn of fns) {
          await fn(evt);
        }
      },
      click() {
        return el.dispatchEvent('click');
      },
      focus() {
        activeElement = el;
      }
    };

    const baseClassList = createClassList(el);
    const classListProxy = {
      add: (...n) => baseClassList.add(...n),
      remove: (...n) => baseClassList.remove(...n),
      contains: n => baseClassList.contains(n),
      toggle: (n, f) => baseClassList.toggle(n, f)
    };
    Object.defineProperty(el, 'className', {
      get() {
        return Array.from(el._classSet || []).join(' ');
      },
      set(val) {
        el._classSet = new Set(String(val).split(/\s+/).filter(Boolean));
      }
    });
    el.classList.add = (...names) => {
      if (!el._classSet) el._classSet = new Set();
      for (const n of names) el._classSet.add(n);
    };
    el.classList.remove = (...names) => {
      if (!el._classSet) el._classSet = new Set();
      for (const n of names) el._classSet.delete(n);
    };
    el.classList.contains = n => Boolean(el._classSet && el._classSet.has(n));
    el.classList.toggle = (n, force) => {
      if (!el._classSet) el._classSet = new Set();
      if (force === undefined) {
        if (el._classSet.has(n)) {
          el._classSet.delete(n);
          return false;
        }
        el._classSet.add(n);
        return true;
      }
      if (force) {
        el._classSet.add(n);
        return true;
      }
      el._classSet.delete(n);
      return false;
    };

    if (el.tagName === 'IFRAME') {
      Object.defineProperty(el, 'src', {
        get() {
          return _src;
        },
        set(val) {
          _src = String(val);
          srcLog.push({ element: el, url: _src });
        }
      });
    }

    if (id) byId.set(id, el);
    return el;
  }

  const ids = [
    ['div', 'rail'],
    ['div', 'frame-wrap'],
    ['div', 'empty'],
    ['span', 'url-text'],
    ['button', 'add-btn'],
    ['button', 'cur-btn'],
    ['button', 'mobile-btn'],
    ['button', 'reload-btn'],
    ['button', 'settings-btn'],
    ['button', 'home-btn'],
    ['button', 'open-tab-btn'],
    ['div', 'add-form'],
    ['input', 'inp-name'],
    ['input', 'inp-url'],
    ['input', 'inp-mobile'],
    ['div', 'form-error'],
    ['button', 'modal-confirm'],
    ['button', 'modal-cancel'],
    ['div', 'ctx-menu'],
    ['button', 'ctx-mobile'],
    ['span', 'ctx-mobile-label'],
    ['button', 'ctx-unload'],
    ['button', 'ctx-open'],
    ['button', 'ctx-open-tab'],
    ['button', 'ctx-copy-url'],
    ['button', 'ctx-reload'],
    ['button', 'ctx-edit'],
    ['button', 'ctx-remove'],
    ['span', 'form-title'],
    ['button', 'empty-add-btn'],
    ['button', 'empty-cur-btn'],
    ['div', 'toast'],
    ['span', 'toast-msg'],
    ['button', 'toast-undo']
  ];
  for (const [tag, id] of ids) createElement(tag, id);

  const docListeners = new Map();
  const winListeners = new Map();
  const documentElement = createElement('html');

  const document = {
    documentElement,
    getElementById: id => byId.get(id) || null,
    createElement: tag => createElement(tag),
    get activeElement() {
      return activeElement;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  const windowObj = {
    innerWidth: 400,
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };

  function requestAnimationFrame(fn) {
    const id = ++rafSeq;
    rafQueue.set(id, fn);
    return id;
  }

  function cancelAnimationFrame(id) {
    rafQueue.delete(id);
  }

  function flushAnimationFrames() {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, fn] of entries) {
      fn();
    }
  }

  return {
    byId,
    document,
    window: windowObj,
    srcLog,
    requestAnimationFrame,
    cancelAnimationFrame,
    flushAnimationFrames
  };
}

function createSidebarHarness(options = {}) {
  const dom = createDomEnvironment();
  const store = { ...(options.initialStorage || {}) };
  const timeline = [];
  const storageListeners = [];
  const storageDelayMs = options.storageDelayMs || 0;
  let storageSetHook = options.onStorageSet || null;

  const origIframeSrcPush = dom.srcLog.push.bind(dom.srcLog);
  dom.srcLog.push = item => {
    timeline.push({ type: 'iframeSrc', url: item.url, element: item.element });
    return origIframeSrcPush(item);
  };

  const delay = () => (storageDelayMs > 0 ? new Promise(r => setTimeout(r, storageDelayMs)) : Promise.resolve());

  const browser = {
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
          if (storageSetHook) {
            await storageSetHook(obj, store);
          }
          await delay();
        }
      },
      onChanged: {
        addListener(fn) {
          storageListeners.push(fn);
        }
      }
    },
    runtime: {
      async sendMessage(msg) {
        timeline.push({ type: 'sendMessage', msg: structuredClone(msg) });
        return { ok: true };
      },
      openOptionsPage() {}
    },
    tabs: {
      async query() {
        return options.activeTabs || [];
      },
      create() {}
    }
  };

  const sandbox = {
    globalThis: null,
    document: dom.document,
    window: dom.window,
    browser,
    navigator: { clipboard: { writeText: async () => {} } },
    requestAnimationFrame: dom.requestAnimationFrame,
    cancelAnimationFrame: dom.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    console,
    URL,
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
  vm.runInContext(SIDEBAR_CODE, sandbox, { filename: 'sidebar.js' });

  return {
    dom,
    store,
    timeline,
    browser,
    sandbox,
    setStorageHook(fn) {
      storageSetHook = fn;
    },
    emitExternalStorageChange(obj) {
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
  };
}

const flushMicrotasks = () => new Promise(r => setTimeout(r, 15));

test('adding a new Mobile View site syncs mobileHosts BEFORE iframe loads', async () => {
  const h = createSidebarHarness();
  await flushMicrotasks();
  h.timeline.length = 0;

  h.dom.byId.get('add-btn').click();
  h.dom.byId.get('inp-name').value = 'YouTube';
  h.dom.byId.get('inp-url').value = 'https://www.youtube.com/';
  h.dom.byId.get('inp-mobile').checked = true;
  await h.dom.byId.get('modal-confirm').click();
  await flushMicrotasks();

  const syncIdx = h.timeline.findIndex(e => e.type === 'sendMessage' && e.msg.type === 'syncMobileHosts');
  const srcIdx = h.timeline.findIndex(e => e.type === 'iframeSrc' && e.url === 'https://www.youtube.com/');

  assert.notEqual(syncIdx, -1, 'expected syncMobileHosts message to be sent');
  assert.notEqual(srcIdx, -1, 'expected iframe.src to be assigned');
  assert.ok(syncIdx < srcIdx, `expected syncMobileHosts (${syncIdx}) before iframe.src (${srcIdx})`);
});

test('editing an existing mobile site URL syncs mobileHosts BEFORE reload and updates iframe title', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        {
          id: 'site_1',
          name: 'Old Name',
          url: 'https://m.example.com/',
          faviconUrl: 'https://m.example.com/favicon.ico',
          mobile: true
        }
      ],
      activeId: 'site_1'
    }
  });
  await flushMicrotasks();
  h.timeline.length = 0;

  const frameBefore = h.dom.byId.get('frame-wrap').children[0];
  assert.equal(frameBefore.title, 'Old Name');

  // Edit via context menu
  await h.dom.byId.get('rail').children[0].dispatchEvent('contextmenu', { clientX: 10, clientY: 10 });
  h.dom.byId.get('ctx-edit').click();
  h.dom.byId.get('inp-name').value = 'New Name';
  h.dom.byId.get('inp-url').value = 'https://newmobile.example.org/';
  h.dom.byId.get('inp-mobile').checked = true;
  await h.dom.byId.get('modal-confirm').click();
  h.dom.flushAnimationFrames();
  await flushMicrotasks();

  assert.equal(frameBefore.title, 'New Name');
  const syncIdx = h.timeline.findIndex(e => e.type === 'sendMessage' && e.msg.type === 'syncMobileHosts');
  const reloadSrcIdx = h.timeline.findIndex(
    e => e.type === 'iframeSrc' && e.url === 'https://newmobile.example.org/'
  );
  assert.notEqual(syncIdx, -1, 'expected syncMobileHosts on URL change for mobile site');
  assert.notEqual(reloadSrcIdx, -1, 'expected iframe reload to new URL');
  assert.ok(syncIdx < reloadSrcIdx, 'expected syncMobileHosts before reloading iframe');
});

test('undoing deletion of a mobile site syncs mobileHosts BEFORE restoring iframe', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        {
          id: 'site_m',
          name: 'MobileSite',
          url: 'https://mobile.example.com/',
          faviconUrl: 'https://mobile.example.com/favicon.ico',
          mobile: true
        }
      ],
      activeId: 'site_m'
    }
  });
  await flushMicrotasks();

  // Remove via rail x button
  const railItem = h.dom.byId.get('rail').children[0];
  const removeBtn = railItem.children[1];
  removeBtn.click();
  await flushMicrotasks();

  h.timeline.length = 0;
  await h.dom.byId.get('toast-undo').click();
  await flushMicrotasks();

  const syncIdx = h.timeline.findIndex(e => e.type === 'sendMessage' && e.msg.type === 'syncMobileHosts');
  const srcIdx = h.timeline.findIndex(
    e => e.type === 'iframeSrc' && e.url === 'https://mobile.example.com/'
  );
  assert.notEqual(syncIdx, -1, 'expected syncMobileHosts on Undo');
  assert.notEqual(srcIdx, -1, 'expected iframe restored on Undo');
  assert.ok(syncIdx < srcIdx, 'expected syncMobileHosts before restoring iframe.src');
});

test('external storage.onChanged during inFlightSaves is reconciled after local save finishes', async () => {
  let injectExternal = true;
  const h = createSidebarHarness({
    storageDelayMs: 10,
    initialStorage: { sites: [], activeId: null }
  });
  await flushMicrotasks();

  h.setStorageHook(async () => {
    if (injectExternal) {
      injectExternal = false;
      // Simulate background context-menu adding site_ext while sidebar save is still in-flight
      h.emitExternalStorageChange({
        sites: [
          {
            id: 'site_ext',
            name: 'External',
            url: 'https://external.example/',
            faviconUrl: 'https://external.example/favicon.ico',
            mobile: false
          }
        ],
        activeId: 'site_ext'
      });
    }
  });

  h.dom.byId.get('add-btn').click();
  h.dom.byId.get('inp-name').value = 'Local';
  h.dom.byId.get('inp-url').value = 'https://local.example/';
  h.dom.byId.get('inp-mobile').checked = false;
  await h.dom.byId.get('modal-confirm').click();
  await new Promise(r => setTimeout(r, 50));

  // After local save finishes, sidebar must have reconciled with storage (showing External, not stale Local)
  const railNames = h.dom.byId.get('rail').children.map(item => item.children[0].children[1].textContent);
  assert.deepEqual(railNames, ['External']);
});

test('corrupt/null storage entries load and render without throwing', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        null,
        { id: 'bad', name: 'Bad', url: 'javascript:alert(1)' },
        { id: 'good', name: 'Good', url: 'https://good.example/' }
      ],
      activeId: 'good'
    }
  });
  await flushMicrotasks();

  assert.equal(h.dom.byId.get('rail').children.length, 1);
  assert.equal(h.dom.byId.get('url-text').textContent, 'https://good.example/');
});

test('keyed rail reconciliation preserves existing DOM nodes and focus on activate()', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        { id: 's1', name: 'One', url: 'https://one.example/', faviconUrl: 'https://one.example/favicon.ico', mobile: false },
        { id: 's2', name: 'Two', url: 'https://two.example/', faviconUrl: 'https://two.example/favicon.ico', mobile: false }
      ],
      activeId: 's1'
    }
  });
  await flushMicrotasks();

  const rail = h.dom.byId.get('rail');
  const secondItemBefore = rail.children[1];
  const secondTabBefore = secondItemBefore.children[0];
  const secondImgBefore = secondTabBefore.children[0].children[0];

  secondTabBefore.focus();
  await secondTabBefore.click();
  await flushMicrotasks();

  assert.equal(rail.children[1], secondItemBefore, 'rail-item node should be reused');
  assert.equal(rail.children[1].children[0], secondTabBefore, 'rail-tab button should be reused');
  assert.equal(rail.children[1].children[0].children[0].children[0], secondImgBefore, 'favicon img should not be recreated');
  assert.equal(h.dom.document.activeElement, secondTabBefore, 'keyboard focus must remain on activated tab');
});

test('reloadSite cancels pending rAF when triggered twice rapidly', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        { id: 's1', name: 'One', url: 'https://one.example/', faviconUrl: 'https://one.example/favicon.ico', mobile: false }
      ],
      activeId: 's1'
    }
  });
  await flushMicrotasks();
  h.dom.srcLog.length = 0;

  h.dom.byId.get('reload-btn').click();
  h.dom.byId.get('reload-btn').click();
  h.dom.flushAnimationFrames();

  const assignedTargetUrls = h.dom.srcLog.filter(e => e.url === 'https://one.example/');
  assert.equal(assignedTargetUrls.length, 1, 'should only assign target URL once after rapid double reload');
});

test('dragleave onto child element inside same rail-item does not clear drag-over', async () => {
  const h = createSidebarHarness({
    initialStorage: {
      sites: [
        { id: 's1', name: 'One', url: 'https://one.example/', faviconUrl: 'https://one.example/favicon.ico', mobile: false },
        { id: 's2', name: 'Two', url: 'https://two.example/', faviconUrl: 'https://two.example/favicon.ico', mobile: false }
      ],
      activeId: 's1'
    }
  });
  await flushMicrotasks();

  const rail = h.dom.byId.get('rail');
  const item1 = rail.children[0];
  const item2 = rail.children[1];
  const item2Child = item2.children[0];

  await item1.dispatchEvent('dragstart', {});
  await item2.dispatchEvent('dragover', {});
  assert.equal(item2.classList.contains('drag-over'), true);

  await item2.dispatchEvent('dragleave', { relatedTarget: item2Child });
  assert.equal(item2.classList.contains('drag-over'), true, 'drag-over should stay while pointer is inside child');

  await item2.dispatchEvent('dragleave', { relatedTarget: rail });
  assert.equal(item2.classList.contains('drag-over'), false, 'drag-over should clear when leaving rail-item');
});

test('sidebar applies initial and live Material You theme tokens and copies active URL on url-text click', async () => {
  let copiedUrl = null;
  const h = createSidebarHarness({
    initialStorage: {
      themeSeed: 'coral',
      themeMode: 'dark',
      sites: [
        { id: 's1', name: 'One', url: 'https://one.example/', faviconUrl: 'https://one.example/favicon.ico', mobile: false }
      ],
      activeId: 's1'
    }
  });
  h.sandbox.navigator.clipboard.writeText = async val => {
    copiedUrl = val;
  };
  await flushMicrotasks();

  assert.equal(h.dom.document.documentElement.getAttribute('data-theme-seed'), 'coral');
  assert.equal(h.dom.document.documentElement.getAttribute('data-theme-mode'), 'dark');

  h.emitExternalStorageChange({ themeSeed: 'sage', themeMode: 'light' });
  assert.equal(h.dom.document.documentElement.getAttribute('data-theme-seed'), 'sage');
  assert.equal(h.dom.document.documentElement.getAttribute('data-theme-mode'), 'light');

  await h.dom.byId.get('url-text').click();
  assert.equal(copiedUrl, 'https://one.example/');
  assert.equal(h.dom.byId.get('toast-msg').textContent, 'URL copied');
});
