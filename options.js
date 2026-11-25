'use strict';

const {
  normalizeUrl,
  extractHostname,
  isGoogleFaviconUrl,
  sanitizeFaviconUrl,
  generateId
} = globalThis.SmartSidebarUtils;

const MAX_IMPORT_BYTES = 1024 * 1024;

const list = document.getElementById('site-list');
const exportBtn = document.getElementById('export-btn');
const importBtn = document.getElementById('import-btn');
const importFile = document.getElementById('import-file');
const clearAllBtn = document.getElementById('clear-all');
const statusEl = document.getElementById('status');
const versionEl = document.getElementById('version');

const failedFavicons = new Set();

let statusTimer = null;
let clearConfirmTimer = null;
let clearConfirmArmed = false;
let renderSeq = 0;

versionEl.textContent = `v${browser.runtime.getManifest().version}`;

function showStatus(msg, isError = false) {
  if (statusTimer) clearTimeout(statusTimer);
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', isError);
  statusEl.hidden = false;
  statusTimer = setTimeout(() => {
    statusEl.hidden = true;
  }, 4000);
}

function resetClearConfirm() {
  clearConfirmArmed = false;
  if (clearConfirmTimer) {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
  clearAllBtn.textContent = 'Delete all sites';
  clearAllBtn.classList.remove('confirming');
}

function createFaviconElement(site) {
  const wrap = document.createElement('span');
  const fallback = () => {
    const badge = document.createElement('span');
    badge.className = 'favicon-fallback';
    badge.textContent = (site.name || '?').trim().charAt(0) || '?';
    wrap.replaceChildren(badge);
  };

  const faviconUrl =
    !site.faviconUrl || isGoogleFaviconUrl(site.faviconUrl)
      ? sanitizeFaviconUrl('', site.url)
      : sanitizeFaviconUrl(site.faviconUrl, site.url);

  if (!faviconUrl || failedFavicons.has(faviconUrl)) {
    fallback();
    return wrap;
  }

  const img = document.createElement('img');
  img.alt = '';
  img.src = faviconUrl;
  img.addEventListener(
    'error',
    () => {
      failedFavicons.add(faviconUrl);
      fallback();
    },
    { once: true }
  );
  wrap.appendChild(img);
  return wrap;
}

async function render() {
  const seq = ++renderSeq;
  try {
    const { sites = [] } = await browser.storage.local.get('sites');
    if (seq !== renderSeq) return;

    const safeSites = Array.isArray(sites) ? sites : [];

    exportBtn.disabled = safeSites.length === 0;
    clearAllBtn.disabled = safeSites.length === 0;
    if (safeSites.length === 0) resetClearConfirm();

    if (!safeSites.length) {
      const p = document.createElement('p');
      p.className = 'empty-msg';
      p.textContent = 'No saved sites.';
      list.replaceChildren(p);
      return;
    }

    const rows = [];
    for (const s of safeSites) {
      const row = document.createElement('div');
      row.className = 'row';

      const iconWrap = createFaviconElement(s);

      const info = document.createElement('div');
      info.className = 'info';

      const nameLine = document.createElement('div');
      nameLine.className = 'name-line';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = s.name;
      nameLine.appendChild(nameSpan);

      if (s.mobile) {
        const badge = document.createElement('span');
        badge.className = 'mobile-badge';
        badge.textContent = 'Mobile';
        nameLine.appendChild(badge);
      }

      const urlDiv = document.createElement('div');
      urlDiv.className = 'url';
      urlDiv.textContent = s.url;

      info.append(nameLine, urlDiv);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Delete';
      btn.addEventListener('click', async () => {
        const res = await browser.storage.local.get(['sites', 'activeId']);
        const currentSites = Array.isArray(res.sites) ? res.sites : [];
        const newSites = currentSites.filter(x => x.id !== s.id);
        await browser.storage.local.set({
          sites: newSites,
          activeId: res.activeId === s.id ? null : res.activeId
        });
        showStatus(`Deleted "${s.name}".`);
      });

      row.append(iconWrap, info, btn);
      rows.push(row);
    }

    list.replaceChildren(...rows);
  } catch (err) {
    console.error(err);
  }
}

clearAllBtn.addEventListener('click', async () => {
  if (!clearConfirmArmed) {
    clearConfirmArmed = true;
    clearAllBtn.textContent = 'Click again to confirm';
    clearAllBtn.classList.add('confirming');
    clearConfirmTimer = setTimeout(resetClearConfirm, 4000);
    return;
  }

  resetClearConfirm();
  await browser.storage.local.set({ sites: [], activeId: null });
  showStatus('All saved sites deleted.');
});

exportBtn.addEventListener('click', async () => {
  const { sites = [] } = await browser.storage.local.get('sites');
  const payload = JSON.stringify(sites, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const blobUrl = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = 'smart-sidebar-backup.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

  showStatus(`Exported ${sites.length} site(s).`);
});

importBtn.addEventListener('click', () => {
  importFile.value = '';
  importFile.click();
});

importFile.addEventListener('change', async () => {
  const file = importFile.files && importFile.files[0];
  if (!file) return;

  if (file.size > MAX_IMPORT_BYTES) {
    showStatus('Backup file is too large (max 1 MB).', true);
    return;
  }

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      showStatus('Invalid backup file: expected a JSON array.', true);
      return;
    }

    const res = await browser.storage.local.get('sites');
    const existing = Array.isArray(res.sites) ? res.sites : [];
    const seenUrls = new Set(existing.map(s => s && s.url).filter(Boolean));

    let added = 0;
    let skipped = 0;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') {
        skipped++;
        continue;
      }
      const url = normalizeUrl(item.url);
      if (!url) {
        skipped++;
        continue;
      }
      if (seenUrls.has(url)) {
        skipped++;
        continue;
      }

      const hostname = extractHostname(url) || url;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : hostname;
      const faviconUrl = sanitizeFaviconUrl(item.faviconUrl, url);

      existing.push({
        id: generateId(),
        name,
        url,
        faviconUrl,
        mobile: Boolean(item.mobile)
      });
      seenUrls.add(url);
      added++;
    }

    if (added > 0) {
      await browser.storage.local.set({ sites: existing });
    }
    showStatus(`Imported ${added} site(s)${skipped ? `, skipped ${skipped}` : ''}.`);
  } catch {
    showStatus('Failed to parse JSON backup file.', true);
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sites) {
    render();
  }
});

render();
