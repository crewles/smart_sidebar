let sites = [];
let activeId = null;
let ctxTargetId = null;

const rail = document.getElementById('rail');
const frame = document.getElementById('site-frame');
const empty = document.getElementById('empty');
const urlBar = document.getElementById('url-bar');
const addBtn = document.getElementById('add-btn');
const curBtn = document.getElementById('cur-btn');
const reloadBtn = document.getElementById('reload-btn');
const settingsBtn = document.getElementById('settings-btn');
const form = document.getElementById('add-form');
const inpName = document.getElementById('inp-name');
const inpUrl = document.getElementById('inp-url');
const ctxMenu = document.getElementById('ctx-menu');

function favicon(url) {
  return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(url)}`;
}

async function load() {
  const r = await browser.storage.local.get(['sites', 'activeId']);
  sites = r.sites || [];
  activeId = r.activeId || null;
}
async function save() {
  await browser.storage.local.set({ sites, activeId });
}

// --- Context menu ---
function showCtxMenu(e, siteId) {
  e.preventDefault();
  e.stopPropagation();
  ctxTargetId = siteId;
  ctxMenu.style.display = 'block';
  // Position within sidebar viewport
  const x = Math.min(e.clientX, window.innerWidth - ctxMenu.offsetWidth - 4);
  const y = Math.min(e.clientY, window.innerHeight - ctxMenu.offsetHeight - 4);
  ctxMenu.style.left = x + 'px';
  ctxMenu.style.top = y + 'px';
}
function hideCtxMenu() {
  ctxMenu.style.display = 'none';
  ctxTargetId = null;
}

document.addEventListener('click', hideCtxMenu);
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideCtxMenu(); });

document.getElementById('ctx-open').addEventListener('click', () => {
  if (ctxTargetId) activate(ctxTargetId);
});

document.getElementById('ctx-open-tab').addEventListener('click', () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (s) browser.tabs.create({ url: s.url });
});

document.getElementById('ctx-rename').addEventListener('click', () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (!s) return;
  const newName = prompt('Rename "' + s.name + '":', s.name);
  if (newName && newName.trim()) {
    s.name = newName.trim();
    save(); render();
  }
});

document.getElementById('ctx-remove').addEventListener('click', () => {
  const s = sites.find(x => x.id === ctxTargetId);
  if (!s) return;
  if (!confirm('Remove "' + s.name + '"?')) return;
  sites = sites.filter(x => x.id !== s.id);
  if (activeId === s.id) {
    activeId = null;
    frame.style.display = 'none';
    empty.style.display = '';
    urlBar.textContent = 'No site';
  }
  save(); render();
});

// --- Render ---
function render() {
  rail.innerHTML = '';
  sites.forEach(s => {
    const el = document.createElement('div');
    el.className = 'rail-item' + (s.id === activeId ? ' active' : '');

    const img = document.createElement('img');
    img.src = s.faviconUrl;
    img.onerror = () => img.style.visibility = 'hidden';

    const name = document.createElement('span');
    name.textContent = s.name;

    const x = document.createElement('span');
    x.className = 'x';
    x.textContent = '×';
    x.title = 'Remove';
    x.addEventListener('click', e => {
      e.stopPropagation();
      if (!confirm('Remove ' + s.name + '?')) return;
      sites = sites.filter(i => i.id !== s.id);
      if (activeId === s.id) {
        activeId = null;
        frame.style.display = 'none';
        empty.style.display = '';
        urlBar.textContent = 'No site';
      }
      save(); render();
    });

    el.append(img, name, x);

    // LMB — activate
    el.addEventListener('click', () => activate(s.id));

    // RMB — context menu
    el.addEventListener('contextmenu', e => showCtxMenu(e, s.id));

    rail.appendChild(el);
  });
}

function activate(id) {
  const s = sites.find(x => x.id === id);
  if (!s) return;
  activeId = id;
  save(); render();
  empty.style.display = 'none';
  frame.style.display = 'block';
  frame.src = s.url;
  urlBar.textContent = s.url;
}

// --- Add form ---
addBtn.addEventListener('click', () => {
  form.classList.toggle('open');
  inpName.value = '';
  inpUrl.value = 'https://';
  inpName.focus();
});
document.getElementById('modal-cancel').addEventListener('click', () => form.classList.remove('open'));
document.getElementById('modal-confirm').addEventListener('click', () => {
  const name = inpName.value.trim();
  const url = inpUrl.value.trim();
  if (!name || !url) return;
  const id = 'site_' + Date.now();
  sites.push({ id, name, url, faviconUrl: favicon(url) });
  save(); render();
  form.classList.remove('open');
  activate(id);
});
inpUrl.addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('modal-confirm').click(); });
inpName.addEventListener('keydown', e => { if (e.key === 'Enter') inpUrl.focus(); });

// --- Open current tab ---
curBtn.addEventListener('click', async () => {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab || !tab.url || tab.url.startsWith('about:') || tab.url.startsWith('moz-extension:')) {
    alert('Cannot add this page.');
    return;
  }
  const name = tab.title || new URL(tab.url).hostname;
  const url = tab.url;
  // Check if already added
  const existing = sites.find(s => s.url === url);
  if (existing) { activate(existing.id); return; }
  const id = 'site_' + Date.now();
  sites.push({ id, name, url, faviconUrl: favicon(url) });
  save(); render();
  activate(id);
});

reloadBtn.addEventListener('click', () => { if (activeId) frame.src = frame.src; });
settingsBtn.addEventListener('click', () => browser.runtime.openOptionsPage());

(async () => {
  await load();
  render();
  if (activeId && sites.find(s => s.id === activeId)) activate(activeId);
})();
