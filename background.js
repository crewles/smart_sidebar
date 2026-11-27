'use strict';

const {
  isSidebarRequest,
  stripFrameBlockingHeaders,
  isMobileTarget,
  normalizeUrl,
  extractHostname,
  sanitizeFaviconUrl,
  generateId
} = globalThis.SmartSidebarUtils;

const EXT_ORIGIN = browser.runtime.getURL('');
const MOBILE_UA = 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0';
const MENU_ID = 'open-in-smart-sidebar';

let mobileHosts = new Set();
let menuSetupPromise = Promise.resolve();

function refreshMobileHosts(sites) {
  const next = new Set();
  if (Array.isArray(sites)) {
    for (const site of sites) {
      if (site && site.mobile === true && typeof site.url === 'string') {
        const host = extractHostname(site.url);
        if (host) {
          next.add(host);
        }
      }
    }
  }
  mobileHosts = next;
}

browser.storage.local
  .get('sites')
  .then(res => {
    refreshMobileHosts(res.sites);
  })
  .catch(console.error);

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sites) {
    refreshMobileHosts(changes.sites.newValue);
  }
});

browser.runtime.onMessage.addListener(msg => {
  if (msg && msg.type === 'syncMobileHosts') {
    refreshMobileHosts(msg.sites);
    return Promise.resolve({ ok: true });
  }
});

// Toggle sidebar on toolbar button click
browser.browserAction.onClicked.addListener(() => {
  browser.sidebarAction.toggle();
});

// Remove headers that block iframe embedding ONLY for requests inside the extension sidebar
browser.webRequest.onHeadersReceived.addListener(
  details => {
    if (!isSidebarRequest(details, EXT_ORIGIN)) {
      return {};
    }
    return {
      responseHeaders: stripFrameBlockingHeaders(details.responseHeaders || [])
    };
  },
  { urls: ['<all_urls>'], types: ['sub_frame', 'object'] },
  ['blocking', 'responseHeaders']
);

// Override User-Agent for sidebar sites configured with Mobile View
browser.webRequest.onBeforeSendHeaders.addListener(
  details => {
    if (
      mobileHosts.size === 0 ||
      !isSidebarRequest(details, EXT_ORIGIN) ||
      !isMobileTarget(details, mobileHosts)
    ) {
      return {};
    }

    const requestHeaders = Array.isArray(details.requestHeaders)
      ? details.requestHeaders.map(h => ({ ...h }))
      : [];

    let updated = false;
    for (const h of requestHeaders) {
      if (h.name && h.name.toLowerCase() === 'user-agent') {
        h.value = MOBILE_UA;
        updated = true;
        break;
      }
    }
    if (!updated) {
      requestHeaders.push({ name: 'User-Agent', value: MOBILE_UA });
    }

    return { requestHeaders };
  },
  {
    urls: ['<all_urls>'],
    types: ['sub_frame', 'xmlhttprequest', 'script', 'stylesheet', 'image', 'media', 'other']
  },
  ['blocking', 'requestHeaders']
);

// Context menu integration: "Open in Smart Sidebar"
function setupContextMenu() {
  menuSetupPromise = menuSetupPromise
    .then(() => browser.contextMenus.removeAll())
    .then(() =>
      browser.contextMenus.create({
        id: MENU_ID,
        title: 'Open in Smart Sidebar',
        contexts: ['page', 'link']
      })
    )
    .catch(console.error);
  return menuSetupPromise;
}

setupContextMenu();
browser.runtime.onInstalled.addListener(setupContextMenu);

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  // Must be called synchronously inside the click handler to preserve the user gesture
  browser.sidebarAction.open();

  const rawUrl = info.linkUrl || info.pageUrl;
  const url = normalizeUrl(rawUrl);
  if (!url) return;

  try {
    const res = await browser.storage.local.get('sites');
    const sites = Array.isArray(res.sites) ? res.sites : [];

    const existing = sites.find(s => s && s.url === url);
    if (existing) {
      await browser.storage.local.set({ activeId: existing.id });
      return;
    }

    const hostname = extractHostname(url) || url;
    const name = !info.linkUrl && tab && tab.title ? tab.title : hostname;
    const faviconUrl = sanitizeFaviconUrl(!info.linkUrl && tab ? tab.favIconUrl : '', url);

    const id = generateId();
    sites.push({ id, name, url, faviconUrl, mobile: false });
    await browser.storage.local.set({ sites, activeId: id });
  } catch (err) {
    console.error(err);
  }
});
