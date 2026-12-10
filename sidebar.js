'use strict';

const {
  normalizeUrl,
  extractHostname,
  sanitizeFaviconUrl,
  migrateSites,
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
let saveQueue = Promise.resolve();
let pendingStorageSync = false;

// Keep-alive LRU map of siteId -> HTMLIFrameElement
const frames = new Map();
const pendingReloads = new Map();
const railItems = new Map();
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
const ctxMobileLabel = document.getElementById('ctx-mobile-label');
const formTitle = document.getElementById('form-title');
const emptyAddBtn = document.getElementById('empty-add-btn');
const emptyCurBtn = document.getElementById('empty-cur-btn');
const presetChips = document.getElementById('preset-chips');
const toast = document.getElementById('toast');
const toastMsg = document.getElementById('toast-msg');
const toastUndo = document.getElementById('toast-undo');

// --- Material You Theme ---
function applyTheme(seed = 'indigo', mode = 'system') {
  if (!document.documentElement) return;
  document.documentElement.setAttribute('data-theme-seed', seed || 'indigo');
  document.documentElement.setAttribute('data-theme-mode', mode || 'system');
}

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
async function load() {
  try {
    const r = await browser.storage.local.get(['sites', 'activeId', 'themeSeed', 'themeMode']);
    applyTheme(r.themeSeed, r.themeMode);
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

function save() {
  const snapshot = {
    sites: sites.map(s => ({ ...s })),
    activeId
  };
  inFlightSaves++;
  const task = saveQueue.then(() => browser.storage.local.set(snapshot));
  saveQueue = task.catch(err => {
    console.error(err);
  });
  return saveQueue.finally(() => {
    inFlightSaves--;
    if (inFlightSaves === 0 && pendingStorageSync) {
      pendingStorageSync = false;
      syncFromStorage();
    }
  });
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
  urlText.classList.toggle('copyable', hasActive);
  urlText.title = hasActive ? `${activeSite.url} (click to copy)` : 'No site';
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
  const rafId = pendingReloads.get(id);
  if (rafId !== undefined) {
    cancelAnimationFrame(rafId);
    pendingReloads.delete(id);
  }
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
  const prevRaf = pendingReloads.get(id);
  if (prevRaf !== undefined) {
    cancelAnimationFrame(prevRaf);
    pendingReloads.delete(id);
  }
  f.src = 'about:blank';
  const rafId = requestAnimationFrame(() => {
    pendingReloads.delete(id);
    const current = sites.find(x => x.id === id);
    if (current && frames.get(id) === f) {
      f.src = current.url;
    }
  });
  pendingReloads.set(id, rafId);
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

  showToast(`Removed "${removedSite.name}"`, async () => {
    if (sites.some(x => x.id === removedSite.id)) return;
    const insertAt = Math.min(idx, sites.length);
    sites.splice(insertAt, 0, removedSite);
    if (removedSite.mobile) {
      await syncMobileHostsToBackground();
    }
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
  const mobileText = s.mobile ? 'Mobile view ✓' : 'Mobile view';
  if (ctxMobileLabel) {
    ctxMobileLabel.textContent = mobileText;
  } else {
    ctxMobile.textContent = mobileText;
  }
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

function createRailItem(siteId) {
  const el = document.createElement('div');
  el.className = 'rail-item';
  el.draggable = true;

  const tabBtn = document.createElement('button');
  tabBtn.type = 'button';
  tabBtn.className = 'rail-tab';
  tabBtn.setAttribute('role', 'tab');

  const iconWrap = document.createElement('span');
  const nameEl = document.createElement('span');
  nameEl.className = 'rail-name';
  tabBtn.append(iconWrap, nameEl);

  tabBtn.addEventListener('click', () => activate(siteId));

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'x';
  removeBtn.textContent = '×';
  removeBtn.title = 'Remove';
  removeBtn.addEventListener('click', e => {
    e.stopPropagation();
    removeSite(siteId);
  });

  el.append(tabBtn, removeBtn);
  el.addEventListener('contextmenu', e => showCtxMenu(e, siteId));

  // Drag-and-drop reordering
  el.addEventListener('dragstart', e => {
    draggedId = siteId;
    el.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', siteId);
    }
  });
  el.addEventListener('dragover', e => {
    if (!draggedId || draggedId === siteId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', e => {
    if (!el.contains(e.relatedTarget)) {
      el.classList.remove('drag-over');
    }
  });
  el.addEventListener('drop', e => {
    e.preventDefault();
    el.classList.remove('drag-over');
    if (!draggedId || draggedId === siteId) return;
    const fromIdx = sites.findIndex(item => item.id === draggedId);
    const toIdx = sites.findIndex(item => item.id === siteId);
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

  return {
    el,
    tabBtn,
    iconWrap,
    nameEl,
    mobileTag: null,
    removeBtn,
    renderedFaviconUrl: undefined,
    renderedFallbackChar: undefined
  };
}

function getOrCreateRailItem(site) {
  let entry = railItems.get(site.id);
  if (!entry) {
    entry = createRailItem(site.id);
    railItems.set(site.id, entry);
  }

  entry.el.classList.toggle('active', site.id === activeId);
  entry.el.classList.toggle('loaded', frames.has(site.id));
  entry.el.title = site.url;

  entry.tabBtn.setAttribute('aria-selected', String(site.id === activeId));
  entry.nameEl.textContent = site.name;
  entry.removeBtn.setAttribute('aria-label', `Remove ${site.name}`);

  const fallbackChar = (site.name || '?').trim().charAt(0) || '?';
  const usingFallback = !site.faviconUrl || failedFavicons.has(site.faviconUrl);
  const needsIconUpdate =
    entry.renderedFaviconUrl !== site.faviconUrl ||
    (usingFallback && entry.renderedFallbackChar !== fallbackChar);

  if (needsIconUpdate) {
    const nextIconWrap = createFaviconElement(site);
    entry.tabBtn.insertBefore(nextIconWrap, entry.nameEl);
    entry.iconWrap.remove();
    entry.iconWrap = nextIconWrap;
    entry.renderedFaviconUrl = site.faviconUrl;
    entry.renderedFallbackChar = fallbackChar;
  }

  if (site.mobile && !entry.mobileTag) {
    const mTag = document.createElement('span');
    mTag.className = 'rail-mobile-tag';
    mTag.title = 'Mobile view enabled';
    mTag.textContent = 'M';
    entry.tabBtn.appendChild(mTag);
    entry.mobileTag = mTag;
  } else if (!site.mobile && entry.mobileTag) {
    entry.mobileTag.remove();
    entry.mobileTag = null;
  }

  return entry.el;
}

function render() {
  const activeIds = new Set(sites.map(s => s.id));
  for (const [id, entry] of railItems) {
    if (!activeIds.has(id)) {
      entry.el.remove();
      railItems.delete(id);
    }
  }

  for (let i = 0; i < sites.length; i++) {
    const el = getOrCreateRailItem(sites[i]);
    if (rail.children[i] !== el) {
      rail.insertBefore(el, rail.children[i] || null);
    }
  }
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
    if (formTitle) formTitle.textContent = 'Edit site';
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
  if (formTitle) formTitle.textContent = 'Add site';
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
    const existingFrame = frames.get(s.id);
    if (existingFrame) {
      existingFrame.title = name;
    }
    closeForm();
    updateToolbarState();
    render();
    await save();
    if (mobileChanged || (urlChanged && s.mobile)) {
      await syncMobileHostsToBackground();
    }
    if ((urlChanged || mobileChanged) && frames.has(s.id)) {
      reloadSite(s.id);
    }
    return;
  }

  const id = generateId();
  const isMobile = inpMobile.checked;
  sites.push({
    id,
    name,
    url,
    faviconUrl: sanitizeFaviconUrl('', url),
    mobile: isMobile
  });
  closeForm();
  if (isMobile) {
    await syncMobileHostsToBackground();
  }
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
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const url = tab && normalizeUrl(tab.url);
    if (!url) {
      showToast('Cannot add this page.');
      return;
    }

    const existing = sites.find(s => (normalizeUrl(s.url) || s.url) === url);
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
  } catch (err) {
    console.error(err);
    showToast('Failed to add current tab.');
  }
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
  if (!activeId) return;
  reloadBtn.classList.remove('spinning');
  void reloadBtn.offsetWidth;
  reloadBtn.classList.add('spinning');
  setTimeout(() => reloadBtn.classList.remove('spinning'), 450);
  reloadSite(activeId);
});

if (emptyAddBtn) {
  emptyAddBtn.addEventListener('click', () => addBtn.click());
}

if (emptyCurBtn) {
  emptyCurBtn.addEventListener('click', () => curBtn.click());
}

if (presetChips) {
  presetChips.addEventListener('click', async e => {
    const btn = e.target && e.target.closest ? e.target.closest('.preset-chip') : null;
    if (!btn) return;
    const rawUrl = btn.dataset ? btn.dataset.url : '';
    const url = normalizeUrl(rawUrl);
    if (!url) return;

    const existing = sites.find(s => (normalizeUrl(s.url) || s.url) === url);
    if (existing) {
      activate(existing.id);
      return;
    }

    const name = (btn.dataset && btn.dataset.name) || extractHostname(url) || url;
    const isMobile = btn.dataset && btn.dataset.mobile === 'true';
    const id = generateId();
    sites.push({
      id,
      name,
      url,
      faviconUrl: sanitizeFaviconUrl('', url),
      mobile: isMobile
    });
    if (isMobile) {
      await syncMobileHostsToBackground();
    }
    activate(id);
  });
}

urlText.addEventListener('click', async () => {
  if (!activeId) return;
  const s = sites.find(x => x.id === activeId);
  if (!s) return;
  try {
    await navigator.clipboard.writeText(s.url);
    showToast('URL copied');
  } catch {
    showToast('Failed to copy URL');
  }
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
function applyStorageState(rawSites, rawActiveId) {
  const nextSites = rawSites !== undefined
    ? migrateSites(rawSites).migrated
    : sites;
  const nextActiveId = rawActiveId !== undefined
    ? (rawActiveId || null)
    : activeId;

  const sitesSame = JSON.stringify(nextSites) === JSON.stringify(sites);
  const activeSame = nextActiveId === activeId;
  if (sitesSame && activeSame) return;

  // Unload or reload frames for removed, URL-modified, or mobile-toggled sites
  const prevMap = new Map(sites.map(s => [s.id, s]));
  const nextMap = new Map(nextSites.map(s => [s.id, s]));
  const mobileChangedIds = [];
  for (const [id, frame] of frames) {
    const prev = prevMap.get(id);
    const next = nextMap.get(id);
    if (!next || (prev && prev.url !== next.url)) {
      destroyFrame(id);
    } else {
      if (frame.title !== next.name) {
        frame.title = next.name;
      }
      if (prev && Boolean(prev.mobile) !== Boolean(next.mobile)) {
        mobileChangedIds.push(id);
      }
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
}

async function syncFromStorage() {
  try {
    const r = await browser.storage.local.get(['sites', 'activeId']);
    if (inFlightSaves > 0) {
      pendingStorageSync = true;
      return;
    }
    applyStorageState(r.sites ?? [], r.activeId ?? null);
  } catch (err) {
    console.error(err);
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.themeSeed || changes.themeMode) {
    const nextSeed = changes.themeSeed ? changes.themeSeed.newValue : (document.documentElement && document.documentElement.getAttribute('data-theme-seed'));
    const nextMode = changes.themeMode ? changes.themeMode.newValue : (document.documentElement && document.documentElement.getAttribute('data-theme-mode'));
    applyTheme(nextSeed || 'indigo', nextMode || 'system');
  }
  if (!changes.sites && !changes.activeId) return;
  if (inFlightSaves > 0) {
    pendingStorageSync = true;
    return;
  }

  applyStorageState(
    changes.sites ? changes.sites.newValue : undefined,
    changes.activeId ? changes.activeId.newValue : undefined
  );
});

// --- Initial boot ---
(async () => {
  await load();
  updateToolbarState();
  render();
  if (activeId && sites.some(s => s.id === activeId)) {
    const activeSite = sites.find(s => s.id === activeId);
    if (activeSite && activeSite.mobile) {
      await syncMobileHostsToBackground();
    }
    activate(activeId, false);
  }
})();
