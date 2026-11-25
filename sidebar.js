'use strict';

const {
  normalizeUrl,
  extractHostname,
  isGoogleFaviconUrl,
  sanitizeFaviconUrl,
  generateId
} = globalThis.SmartSidebarUtils;

const MAX_ALIVE_FRAMES = 8;

let sites = [];
let activeId = null;
let ctxTargetId = null;
let editingId = null;
let draggedId = null;
let toastTimer = null;
let pendingUndo = null;
let inFlightSaves = 0;

// Keep-alive LRU map of siteId -> HTMLIFrameElement
const frames = new Map();
const failedFavicons = new Set();

const rail = document.getElementById('rail');
const frameWrap = document.getElementById('frame-wrap');
const empty = document.getElementById('empty');
const urlText = document.getElementById('url-text');
const addBtn = document.getElementById('add-btn');
const curBtn = document.getElementById('cur-btn');
const mobileBtn = document.getElementById('mobile-btn');
const reloadBtn = document.getElementById('reload-btn');
const settingsBtn = document.getElementById('settings-btn');
const homeBtn = document.getElementById('home-btn');
const openTabBtn = document.getElementById('open-tab-btn');
const form = document.getElementById('add-form');
const inpName = document.getElementById('inp-name');
const inpUrl = document.getElementById('inp-url');
const inpMobile = document.getElementById('inp-mobile');
const formError = document.getElementById('form-error');
const modalConfirm = document.getElementById('modal-confirm');
const modalCancel = document.getElementById('modal-cancel');
const ctxMenu = document.getElementById('ctx-menu');
const ctxMobile = document.getElementById('ctx-mobile');
const toast = document.getElementById('toast');
const toastMsg = document.getElementById('toast-msg');
const toastUndo = document.getElementById('toast-undo');

// --- Toast notifications ---
function hideToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.hidden = true;
  toastUndo.hidden = true;
  pendingUndo = null;
}

function showToast(message, undoHandler = null) {
  hideToast();
  toastMsg.textContent = message;
  if (typeof undoHandler === 'function') {
    pendingUndo = undoHandler;
    toastUndo.hidden = false;
  }
  toast.hidden = false;
  toastTimer = setTimeout(hideToast, undoHandler ? 5000 : 2800);
}

toastUndo.addEventListener('click', () => {
  const fn = pendingUndo;
  hideToast();
  if (typeof fn === 'function') fn();
});

// --- Storage helpers ---
function migrateSites(rawSites) {
  let changed = false;
  const migrated = (Array.isArray(rawSites) ? rawSites : []).map(s => {
    if (!s || typeof s !== 'object') return s;
    const next = { ...s };
    if (typeof next.faviconUrl !== 'string' || isGoogleFaviconUrl(next.faviconUrl)) {
      next.faviconUrl = sanitizeFaviconUrl(next.faviconUrl, next.url);
      changed = true;
    }
    if (typeof next.mobile !== 'boolean') {
      next.mobile = false;
      changed = true;
    }
    return next;
  });
  return { migrated, changed };
}

async function load() {
  try {
    const r = await browser.storage.local.get(['sites', 'activeId']);
    const { migrated, changed } = migrateSites(r.sites);
    sites = migrated;
    activeId = r.activeId || null;
    if (changed) {
      await save();
    }
  } catch (err) {
    console.error(err);
  }
}

async function save() {
  inFlightSaves++;
  try {
    await browser.storage.local.set({ sites, activeId });
  } catch (err) {
    console.error(err);
  } finally {
    inFlightSaves--;
  }
}

async function syncMobileHostsToBackground() {
  try {
    await browser.runtime.sendMessage({ type: 'syncMobileHosts', sites });
  } catch {
    // Background listener falls back to storage.onChanged
  }
}

// --- Frame & toolbar state ---
function updateToolbarState() {
  const activeSite = sites.find(s => s.id === activeId) || null;
  const hasActive = Boolean(activeSite);

  mobileBtn.disabled = !hasActive;
  reloadBtn.disabled = !hasActive;
  homeBtn.disabled = !hasActive;
  openTabBtn.disabled = !hasActive;

  const isMobile = Boolean(activeSite && activeSite.mobile);
  mobileBtn.classList.toggle('active', isMobile);
  mobileBtn.setAttribute('aria-pressed', String(isMobile));
  urlText.textContent = activeSite ? activeSite.url : 'No site';
}

function clearActiveView() {
  activeId = null;
  for (const f of frames.values()) {
    f.style.display = 'none';
  }
  empty.style.display = '';
  updateToolbarState();
}

function destroyFrame(id) {
  const f = frames.get(id);
  if (!f) return;
  f.src = 'about:blank';
  f.remove();
  frames.delete(id);
}

function reloadSite(id) {
  const s = sites.find(x => x.id === id);
  if (!s) return;
  const f = frames.get(id);
  if (!f) {
    activate(id);
    return;
  }
  f.src = 'about:blank';
  requestAnimationFrame(() => {
    if (frames.get(id) === f) {
      f.src = s.url;
    }
  });
}

function unloadSite(id) {
  destroyFrame(id);
  if (activeId === id) {
    clearActiveView();
    save();
  }
  render();
}

function activate(id, persist = true) {
  const s = sites.find(x => x.id === id);
  if (!s) {
    clearActiveView();
    render();
    return;
  }

  activeId = id;
  empty.style.display = 'none';

  for (const [fId, f] of frames.entries()) {
    f.style.display = fId === id ? 'block' : 'none';
  }

  let frame = frames.get(id);
  if (frame) {
    // Touch LRU order
    frames.delete(id);
    frames.set(id, frame);
  } else {
    frame = document.createElement('iframe');
    frame.className = 'site-frame';
    frame.title = s.name;
    frame.src = s.url;
    frameWrap.appendChild(frame);
    frames.set(id, frame);
  }
  frame.style.display = 'block';

  // Evict least-recently-used frames beyond cap
  while (frames.size > MAX_ALIVE_FRAMES) {
    let evicted = false;
    for (const candidateId of frames.keys()) {
      if (candidateId !== id) {
        destroyFrame(candidateId);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }

  updateToolbarState();
  if (persist) {
    save();
  }
  render();
}

function removeSite(id) {
  const idx = sites.findIndex(x => x.id === id);
  if (idx === -1) return;

  const removedSite = { ...sites[idx] };
  const wasActive = activeId === id;

  destroyFrame(id);
  sites.splice(idx, 1);

  if (wasActive) {
    clearActiveView();
  }

  save();
  render();

  showToast(`Removed "${removedSite.name}"`, () => {
    if (sites.some(x => x.id === removedSite.id)) return;
    const insertAt = Math.min(idx, sites.length);
    sites.splice(insertAt, 0, removedSite);
    if (wasActive) {
      activate(removedSite.id);
    } else {
      save();
      render();
    }
  });
}

// --- Context menu ---
function showCtxMenu(e, siteId) {
  e.preventDefault();
  e.stopPropagation();
  const s = sites.find(x => x.id === siteId);
  if (!s) return;

  ctxTargetId = siteId;
  ctxMobile.textContent = s.mobile ? 'Mobile view ✓' : 'Mobile view';
  document.getElementById('ctx-unload').disabled = !frames.has(siteId);

  ctxMenu.style.display = 'flex';
  const x = Math.max(4, Math.min(e.clientX, window.innerWidth - ctxMenu.offsetWidth - 4));
  const y = Math.max(4, Math.min(e.clientY, window.innerHeight - ctxMenu.offsetHeight - 4));
  ctxMenu.style.left = `${x}px`;
  ctxMenu.style.top = `${y}px`;

  const firstItem = ctxMenu.querySelector('.ctx-item:not(:disabled)');
  if (firstItem) firstItem.focus();
}

function hideCtxMenu() {
  ctxMenu.style.display = 'none';
  ctxTargetId = null;
}

document.addEventListener('click', hideCtxMenu);
window.addEventListener('blur', hideCtxMenu);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    hideCtxMenu();
    if (form.classList.contains('open')) {
      closeForm();
    }
  }
});

ctxMenu.addEventListener('keydown', e => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = Array.from(ctxMenu.querySelectorAll('.ctx-item:not(:disabled)'));
  if (!items.length) return;
  e.preventDefault();
  const idx = items.indexOf(document.activeElement);
  const delta = e.key === 'ArrowDown' ? 1 : -1;
  const nextIdx = idx === -1 ? 0 : (idx + delta + items.length) % items.length;
  items[nextIdx].focus();
});

document.getElementById('ctx-open').addEventListener('click', () => {
  if (ctxTargetId) activate(ctxTargetId);
});

document.getElementById('ctx-open-tab').addEventListener('click', () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (s) browser.tabs.create({ url: s.url });
});

document.getElementById('ctx-copy-url').addEventListener('click', async () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (!s) return;
  try {
    await navigator.clipboard.writeText(s.url);
    showToast('URL copied');
  } catch {
    showToast('Failed to copy URL');
  }
});

ctxMobile.addEventListener('click', async () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (!s) return;
  s.mobile = !s.mobile;
  updateToolbarState();
  render();
  await save();
  await syncMobileHostsToBackground();
  if (frames.has(s.id)) {
    reloadSite(s.id);
  }
});

document.getElementById('ctx-reload').addEventListener('click', () => {
  if (ctxTargetId) reloadSite(ctxTargetId);
});

document.getElementById('ctx-unload').addEventListener('click', () => {
  if (ctxTargetId) unloadSite(ctxTargetId);
});

document.getElementById('ctx-edit').addEventListener('click', () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (s) openForm(s);
});

document.getElementById('ctx-remove').addEventListener('click', () => {
  if (ctxTargetId) removeSite(ctxTargetId);
});

// --- Render rail ---
function createFaviconElement(site) {
  const wrap = document.createElement('span');
  const fallback = () => {
    const badge = document.createElement('span');
    badge.className = 'favicon-fallback';
    badge.textContent = (site.name || '?').trim().charAt(0) || '?';
    wrap.replaceChildren(badge);
  };

  if (!site.faviconUrl || failedFavicons.has(site.faviconUrl)) {
    fallback();
    return wrap;
  }

  const img = document.createElement('img');
  img.alt = '';
  img.src = site.faviconUrl;
  img.addEventListener(
    'error',
    () => {
      failedFavicons.add(site.faviconUrl);
      fallback();
    },
    { once: true }
  );
  wrap.appendChild(img);
  return wrap;
}

function render() {
  const items = [];

  for (const s of sites) {
    const el = document.createElement('div');
    el.className = 'rail-item';
    if (s.id === activeId) el.classList.add('active');
    if (frames.has(s.id)) el.classList.add('loaded');
    el.title = s.url;
    el.draggable = true;

    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'rail-tab';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.setAttribute('aria-selected', String(s.id === activeId));

    const iconWrap = createFaviconElement(s);

    const name = document.createElement('span');
    name.className = 'rail-name';
    name.textContent = s.name;

    tabBtn.append(iconWrap, name);

    if (s.mobile) {
      const mTag = document.createElement('span');
      mTag.className = 'rail-mobile-tag';
      mTag.title = 'Mobile view enabled';
      mTag.textContent = '📱';
      tabBtn.appendChild(mTag);
    }

    tabBtn.addEventListener('click', () => activate(s.id));

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'x';
    x.textContent = '×';
    x.title = 'Remove';
    x.setAttribute('aria-label', `Remove ${s.name}`);
    x.addEventListener('click', e => {
      e.stopPropagation();
      removeSite(s.id);
    });

    el.append(tabBtn, x);
    el.addEventListener('contextmenu', e => showCtxMenu(e, s.id));

    // Drag-and-drop reordering
    el.addEventListener('dragstart', e => {
      draggedId = s.id;
      el.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', s.id);
      }
    });
    el.addEventListener('dragover', e => {
      if (!draggedId || draggedId === s.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => {
      el.classList.remove('drag-over');
    });
    el.addEventListener('drop', e => {
      e.preventDefault();
      el.classList.remove('drag-over');
      if (!draggedId || draggedId === s.id) return;
      const fromIdx = sites.findIndex(item => item.id === draggedId);
      const toIdx = sites.findIndex(item => item.id === s.id);
      if (fromIdx === -1 || toIdx === -1) return;
      const [moved] = sites.splice(fromIdx, 1);
      sites.splice(toIdx, 0, moved);
      draggedId = null;
      save();
      render();
    });
    el.addEventListener('dragend', () => {
      draggedId = null;
      for (const node of rail.querySelectorAll('.rail-item')) {
        node.classList.remove('dragging', 'drag-over');
      }
    });

    items.push(el);
  }

  rail.replaceChildren(...items);
}

rail.addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const tabs = Array.from(rail.querySelectorAll('.rail-tab'));
  if (!tabs.length) return;
  const idx = tabs.indexOf(document.activeElement);
  if (idx === -1) return;
  e.preventDefault();
  const delta = e.key === 'ArrowRight' ? 1 : -1;
  const nextIdx = (idx + delta + tabs.length) % tabs.length;
  tabs[nextIdx].focus();
});

// --- Add / Edit form ---
function showFormError(msg) {
  formError.textContent = msg;
  formError.hidden = false;
}

function clearFormError() {
  formError.textContent = '';
  formError.hidden = true;
}

function closeForm() {
  editingId = null;
  form.classList.remove('open');
  clearFormError();
}

function openForm(site = null) {
  clearFormError();
  if (site) {
    editingId = site.id;
    inpName.value = site.name;
    inpUrl.value = site.url;
    inpMobile.checked = Boolean(site.mobile);
    modalConfirm.textContent = 'Update';
    form.classList.add('open');
    inpName.focus();
    return;
  }

  if (form.classList.contains('open') && editingId === null) {
    closeForm();
    return;
  }

  editingId = null;
  inpName.value = '';
  inpUrl.value = 'https://';
  inpMobile.checked = false;
  modalConfirm.textContent = 'Save';
  form.classList.add('open');
  inpName.focus();
}

addBtn.addEventListener('click', () => openForm(null));
modalCancel.addEventListener('click', closeForm);

modalConfirm.addEventListener('click', async () => {
  clearFormError();
  const name = inpName.value.trim();
  const url = normalizeUrl(inpUrl.value);

  if (!name) {
    showFormError('Please enter a site name.');
    inpName.focus();
    return;
  }
  if (!url) {
    showFormError('Please enter a valid http:// or https:// URL.');
    inpUrl.focus();
    return;
  }

  if (editingId) {
    const s = sites.find(x => x.id === editingId);
    if (!s) {
      closeForm();
      return;
    }
    const urlChanged = s.url !== url;
    const mobileChanged = Boolean(s.mobile) !== inpMobile.checked;
    s.name = name;
    s.url = url;
    s.mobile = inpMobile.checked;
    if (urlChanged) {
      s.faviconUrl = sanitizeFaviconUrl('', url);
    }
    closeForm();
    updateToolbarState();
    render();
    await save();
    if (mobileChanged) {
      await syncMobileHostsToBackground();
    }
    if ((urlChanged || mobileChanged) && frames.has(s.id)) {
      reloadSite(s.id);
    }
    return;
  }

  const id = generateId();
  sites.push({
    id,
    name,
    url,
    faviconUrl: sanitizeFaviconUrl('', url),
    mobile: inpMobile.checked
  });
  closeForm();
  activate(id);
});

inpName.addEventListener('keydown', e => {
  if (e.key === 'Enter') inpUrl.focus();
});
inpUrl.addEventListener('keydown', e => {
  if (e.key === 'Enter') modalConfirm.click();
});

// --- Header & bottom bar actions ---
curBtn.addEventListener('click', async () => {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const url = tab && normalizeUrl(tab.url);
  if (!url) {
    showToast('Cannot add this page.');
    return;
  }

  const existing = sites.find(s => s.url === url);
  if (existing) {
    activate(existing.id);
    return;
  }

  const hostname = extractHostname(url) || url;
  const name = (tab.title && tab.title.trim()) || hostname;
  const faviconUrl = sanitizeFaviconUrl(tab.favIconUrl, url);

  const id = generateId();
  sites.push({ id, name, url, faviconUrl, mobile: false });
  activate(id);
});

mobileBtn.addEventListener('click', async () => {
  if (!activeId) return;
  const s = sites.find(x => x.id === activeId);
  if (!s) return;
  s.mobile = !s.mobile;
  updateToolbarState();
  render();
  await save();
  await syncMobileHostsToBackground();
  reloadSite(s.id);
});

reloadBtn.addEventListener('click', () => {
  if (activeId) reloadSite(activeId);
});

settingsBtn.addEventListener('click', () => {
  browser.runtime.openOptionsPage();
});

homeBtn.addEventListener('click', () => {
  if (activeId) reloadSite(activeId);
});

openTabBtn.addEventListener('click', () => {
  if (!activeId) return;
  const s = sites.find(x => x.id === activeId);
  if (s) {
    browser.tabs.create({ url: s.url });
  }
});

// --- Live storage sync (from options page or background context menu) ---
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || (!changes.sites && !changes.activeId)) return;
  if (inFlightSaves > 0) return;

  const nextSites = changes.sites
    ? migrateSites(changes.sites.newValue).migrated
    : sites;
  const nextActiveId = changes.activeId
    ? (changes.activeId.newValue || null)
    : activeId;

  const sitesSame = JSON.stringify(nextSites) === JSON.stringify(sites);
  const activeSame = nextActiveId === activeId;
  if (sitesSame && activeSame) return;

  // Unload or reload frames for removed, URL-modified, or mobile-toggled sites
  const nextMap = new Map(nextSites.map(s => [s.id, s]));
  const mobileChangedIds = [];
  for (const [id] of frames) {
    const prev = sites.find(x => x.id === id);
    const next = nextMap.get(id);
    if (!next || (prev && prev.url !== next.url)) {
      destroyFrame(id);
    } else if (prev && Boolean(prev.mobile) !== Boolean(next.mobile)) {
      mobileChangedIds.push(id);
    }
  }

  sites = nextSites;

  if (nextActiveId && nextMap.has(nextActiveId)) {
    activate(nextActiveId, false);
  } else {
    clearActiveView();
    render();
  }

  for (const id of mobileChangedIds) {
    reloadSite(id);
  }
});

// --- Initial boot ---
(async () => {
  await load();
  updateToolbarState();
  render();
  if (activeId && sites.some(s => s.id === activeId)) {
    activate(activeId, false);
  }
})();
