'use strict';

const {
  isSidebarRequest,
  createSidebarWorkerTracker,
  stripFrameBlockingHeaders,
  isMobileTarget,
  normalizeUrl,
  extractHostname,
  sanitizeFaviconUrl,
  migrateSites,
  generateId
} = globalThis.SmartSidebarUtils;

const EXT_ORIGIN = browser.runtime.getURL('');
const MOBILE_UA = 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0';
const MENU_ID = 'open-in-smart-sidebar';

const workerTracker = createSidebarWorkerTracker();
let mobileHosts = new Set();
let menuSetupPromise = Promise.resolve();
let contextMenuQueue = Promise.resolve();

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

// Correlate sidebar navigations that may be intercepted by a Service Worker
browser.webRequest.onBeforeRequest.addListener(
  details => {
    workerTracker.recordBeforeRequest(details, EXT_ORIGIN);
    return {};
  },
  {
    urls: ['<all_urls>'],
    types: ['sub_frame', 'object', 'xmlhttprequest', 'other'],
    tabId: -1
  },
  ['blocking']
);

// Remove headers that block iframe embedding ONLY for requests inside the extension sidebar
browser.webRequest.onHeadersReceived.addListener(
  details => {
    const isDirectFrame =
      (details.type === 'sub_frame' || details.type === 'object') &&
      isSidebarRequest(details, EXT_ORIGIN);
    const isTrackedWorker = workerTracker.isTrackedWorkerRequest(details.requestId);
    if (!isDirectFrame && !isTrackedWorker) {
      return {};
    }
    return {
      responseHeaders: stripFrameBlockingHeaders(details.responseHeaders || [])
    };
  },
  {
    urls: ['<all_urls>'],
    types: ['sub_frame', 'object', 'xmlhttprequest', 'other'],
    tabId: -1
  },
  ['blocking', 'responseHeaders']
);

// Override User-Agent for sidebar sites configured with Mobile View
browser.webRequest.onBeforeSendHeaders.addListener(
  details => {
    if (details.type === 'sub_frame' || details.type === 'object') {
      workerTracker.markDirectRequest(details.requestId);
    }

    if (mobileHosts.size === 0) {
      return {};
    }

    const isSidebar =
      isSidebarRequest(details, EXT_ORIGIN) ||
      workerTracker.isTrackedWorkerRequest(details.requestId);
    if (!isSidebar || !isMobileTarget(details, mobileHosts)) {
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
    types: ['sub_frame', 'object', 'xmlhttprequest', 'script', 'stylesheet', 'image', 'media', 'other'],
    tabId: -1
  },
  ['blocking', 'requestHeaders']
);

function handleWorkerCleanup(details) {
  workerTracker.clearRequest(details.requestId);
}

browser.webRequest.onCompleted.addListener(handleWorkerCleanup, {
  urls: ['<all_urls>'],
  types: ['sub_frame', 'object', 'xmlhttprequest', 'other'],
  tabId: -1
});

browser.webRequest.onErrorOccurred.addListener(handleWorkerCleanup, {
  urls: ['<all_urls>'],
  types: ['sub_frame', 'object', 'xmlhttprequest', 'other'],
  tabId: -1
});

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

browser.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  // Must be called synchronously inside the click handler to preserve the user gesture
  browser.sidebarAction.open();

  const rawUrl = info.linkUrl || info.pageUrl;
  const url = normalizeUrl(rawUrl);
  if (!url) return;

  const task = contextMenuQueue.then(async () => {
    const res = await browser.storage.local.get('sites');
    const sites = migrateSites(res.sites).migrated;

    const existing = sites.find(s => (normalizeUrl(s.url) || s.url) === url);
    if (existing) {
      await browser.storage.local.set({ activeId: existing.id });
      return;
    }

    const hostname = extractHostname(url) || url;
    const tabTitle = !info.linkUrl && tab && typeof tab.title === 'string' ? tab.title.trim() : '';
    const name = tabTitle || hostname;
    const faviconUrl = sanitizeFaviconUrl(!info.linkUrl && tab ? tab.favIconUrl : '', url);

    const id = generateId();
    sites.push({ id, name, url, faviconUrl, mobile: false });
    await browser.storage.local.set({ sites, activeId: id });
  });

  contextMenuQueue = task.catch(err => {
    console.error(err);
  });
  return contextMenuQueue;
});
