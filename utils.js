(function (root) {
  'use strict';

  const EXPLICIT_NON_HTTP_SCHEMES =
    /^(javascript|data|file|about|chrome|moz-extension|view-source|mailto|tel|blob|vbscript|ftp):/i;
  const HOST_WITH_PORT = /^[a-zA-Z0-9.-]+:\d+(?:[/?#]|$)/;
  const GENERIC_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
  const GOOGLE_FAVICON_RE =
    /^https?:\/\/(?:www\.)?(?:google\.com\/s2\/favicons|t\d+\.gstatic\.com\/faviconV2)/i;
  const SAFE_DATA_IMAGE_RE =
    /^data:image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/i;
  const MAX_DATA_FAVICON_LENGTH = 32768;

  function normalizeUrl(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    let candidate = trimmed;
    if (!trimmed.includes('://')) {
      if (EXPLICIT_NON_HTTP_SCHEMES.test(trimmed)) {
        return null;
      }
      if (GENERIC_SCHEME.test(trimmed) && !HOST_WITH_PORT.test(trimmed)) {
        return null;
      }
      candidate = 'https://' + trimmed;
    }

    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (!parsed.hostname) {
        return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }

  function extractHostname(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    try {
      return new URL(rawUrl).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  function getDefaultFaviconUrl(siteUrl) {
    if (typeof siteUrl !== 'string' || !siteUrl) return '';
    try {
      const parsed = new URL(siteUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return '';
      }
      return `${parsed.origin}/favicon.ico`;
    } catch {
      return '';
    }
  }

  function isGoogleFaviconUrl(url) {
    return typeof url === 'string' && GOOGLE_FAVICON_RE.test(url.trim());
  }

  function sanitizeFaviconUrl(rawFaviconUrl, siteUrl) {
    const fallback = getDefaultFaviconUrl(siteUrl);
    if (typeof rawFaviconUrl !== 'string') return fallback;
    const trimmed = rawFaviconUrl.trim();
    if (!trimmed || isGoogleFaviconUrl(trimmed)) return fallback;

    if (SAFE_DATA_IMAGE_RE.test(trimmed) && trimmed.length <= MAX_DATA_FAVICON_LENGTH) {
      return trimmed;
    }

    try {
      const parsedFav = new URL(trimmed);
      const parsedSite = new URL(siteUrl);
      if (
        (parsedFav.protocol === 'http:' || parsedFav.protocol === 'https:') &&
        parsedFav.origin === parsedSite.origin
      ) {
        return parsedFav.href;
      }
    } catch {
      return fallback;
    }

    return fallback;
  }

  const CSP_HEADER_NAMES = new Set([
    'content-security-policy',
    'content-security-policy-report-only'
  ]);
  const FRAME_ANCESTORS_TEST_RE = /(?:^|;)\s*frame-ancestors(?=\s|;|$)/i;
  const FRAME_ANCESTORS_DIRECTIVE_RE = /(?:^|;)\s*frame-ancestors(?=\s|;|$)[^;]*/gi;

  function decodeHeaderValue(header) {
    if (typeof header.value === 'string') {
      return header.value;
    }
    const bytes = header.binaryValue;
    if (Array.isArray(bytes) || ArrayBuffer.isView(bytes)) {
      const view = ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : bytes;
      let out = '';
      for (let i = 0; i < view.length; i++) {
        out += String.fromCharCode(view[i]);
      }
      return out;
    }
    return null;
  }

  function stripFrameAncestorsFromPolicy(policy) {
    return policy
      .replace(FRAME_ANCESTORS_DIRECTIVE_RE, '')
      .replace(/^\s*(?:;\s*)+/, '')
      .replace(/(?:\s*;)+\s*$/, '')
      .trim();
  }

  function stripFrameBlockingHeaders(responseHeaders) {
    if (!Array.isArray(responseHeaders)) return [];

    // Firefox's HeaderChanger.getMap() keeps only the last header per lowercase name
    // and skips setResponseHeader() when a returned header's value matches that last
    // original value. Coalescing CSP headers into a single entry (with a semantically
    // identical value tweak if it equals lastOrigValue) guarantees frame-ancestors is cleared.
    const cspGroups = new Map();

    for (const h of responseHeaders) {
      if (!h || typeof h.name !== 'string') continue;
      const lowerName = h.name.toLowerCase();
      if (!CSP_HEADER_NAMES.has(lowerName)) continue;

      let group = cspGroups.get(lowerName);
      if (!group) {
        group = {
          name: h.name,
          rawHeaders: [],
          decodableCount: 0,
          lastOrigValue: null,
          cleanedPolicies: [],
          changed: false
        };
        cspGroups.set(lowerName, group);
      }
      group.rawHeaders.push(h);

      const decoded = decodeHeaderValue(h);
      if (decoded === null) continue;

      group.decodableCount++;
      group.lastOrigValue = decoded;

      let keptInHeader = 0;
      const policies = decoded.split(/[,\r\n]+/);
      for (const rawPolicy of policies) {
        const trimmedRaw = rawPolicy.trim();
        if (!trimmedRaw) continue;

        if (FRAME_ANCESTORS_TEST_RE.test(trimmedRaw)) {
          group.changed = true;
          const cleaned = stripFrameAncestorsFromPolicy(trimmedRaw);
          if (cleaned) {
            group.cleanedPolicies.push(cleaned);
            keptInHeader++;
          }
        } else if (trimmedRaw.replace(/;/g, '').trim() !== '') {
          group.cleanedPolicies.push(trimmedRaw);
          keptInHeader++;
        } else {
          group.changed = true;
        }
      }

      if (decoded.trim() !== '' && keptInHeader === 0) {
        group.changed = true;
      }
    }

    const out = [];
    const emittedCsp = new Set();

    for (const h of responseHeaders) {
      if (!h || typeof h.name !== 'string') continue;
      const lowerName = h.name.toLowerCase();

      if (lowerName === 'x-frame-options' || lowerName === 'frame-options') {
        continue;
      }

      if (CSP_HEADER_NAMES.has(lowerName)) {
        if (emittedCsp.has(lowerName)) continue;
        emittedCsp.add(lowerName);

        const group = cspGroups.get(lowerName);
        if (group.decodableCount === 0) {
          out.push(...group.rawHeaders);
          continue;
        }
        if (group.rawHeaders.length === 1 && !group.changed) {
          out.push(group.rawHeaders[0]);
          continue;
        }
        if (group.cleanedPolicies.length === 0) {
          continue;
        }

        let combined = group.cleanedPolicies.join(', ');
        if (combined === group.lastOrigValue) {
          combined = /;\s*$/.test(combined) ? combined.replace(/;\s*$/, '') : `${combined};`;
        }
        out.push({ name: group.name, value: combined });
        continue;
      }

      out.push(h);
    }

    return out;
  }

  function isSidebarRequest(details, extensionOrigin) {
    if (!details || details.tabId !== -1 || typeof extensionOrigin !== 'string' || !extensionOrigin) {
      return false;
    }
    const prefix = extensionOrigin.endsWith('/') ? extensionOrigin : `${extensionOrigin}/`;
    if (Array.isArray(details.frameAncestors) && details.frameAncestors.length > 0) {
      for (let i = details.frameAncestors.length - 1; i >= 0; i--) {
        const ancestor = details.frameAncestors[i];
        const url = ancestor && typeof ancestor.url === 'string' ? ancestor.url : '';
        if (!url) {
          return false;
        }
        if (url.startsWith(prefix)) {
          return true;
        }
        // Firefox sidebar panels can wrap sidebar.html inside chrome:// chrome documents
        if (url.startsWith('chrome://')) {
          continue;
        }
        return false;
      }
      return false;
    }
    if (typeof details.documentUrl === 'string' && details.documentUrl) {
      return details.documentUrl.startsWith(prefix);
    }
    return typeof details.originUrl === 'string' && details.originUrl.startsWith(prefix);
  }

  const WORKER_TRACKED_TYPES = new Set(['sub_frame', 'object', 'xmlhttprequest', 'other']);

  function stripUrlFragment(url) {
    if (typeof url !== 'string') return '';
    const hashIdx = url.indexOf('#');
    return hashIdx === -1 ? url : url.slice(0, hashIdx);
  }

  /**
   * Returns true for tab-less (-1) worker/preload requests lacking frameAncestors
   * and not initiated directly by an extension document.
   */
  function isOrphanedWorkerRequest(details) {
    if (!details || details.tabId !== -1) return false;
    if (details.frameId !== -1 || details.parentFrameId !== -1) return false;
    if (Array.isArray(details.frameAncestors) && details.frameAncestors.length > 0) {
      return false;
    }
    if (typeof details.requestId !== 'string' || !details.requestId) return false;
    if (typeof details.url !== 'string' || !details.url) return false;
    if (!WORKER_TRACKED_TYPES.has(details.type)) return false;
    if (typeof details.documentUrl === 'string' && details.documentUrl.startsWith('moz-extension://')) {
      return false;
    }
    if (typeof details.originUrl === 'string' && details.originUrl.startsWith('moz-extension://')) {
      return false;
    }
    return true;
  }

  /**
   * Correlates Service Worker navigation preload / fetch requests with pending
   * sidebar sub_frame/object navigations that were intercepted by a Service Worker.
   */
  function createSidebarWorkerTracker(options = {}) {
    const pendingTtlMs = typeof options.pendingTtlMs === 'number' ? options.pendingTtlMs : 5000;
    const trackedTtlMs = typeof options.trackedTtlMs === 'number' ? options.trackedTtlMs : 30000;
    const maxEntries = typeof options.maxEntries === 'number' ? options.maxEntries : 200;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();

    const pendingBySourceReqId = new Map();
    const trackedWorkerReqIds = new Map();

    function prune(currentTime) {
      for (const [key, entry] of pendingBySourceReqId) {
        if (entry.expiresAt <= currentTime) {
          pendingBySourceReqId.delete(key);
        }
      }
      for (const [key, expiresAt] of trackedWorkerReqIds) {
        if (expiresAt <= currentTime) {
          trackedWorkerReqIds.delete(key);
        }
      }
    }

    function setBounded(map, key, value) {
      if (!map.has(key) && map.size >= maxEntries) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) {
          map.delete(oldestKey);
        }
      }
      map.set(key, value);
    }

    function recordBeforeRequest(details, extensionOrigin) {
      const currentTime = now();
      prune(currentTime);

      if (
        !details ||
        typeof details.requestId !== 'string' ||
        !details.requestId ||
        typeof details.url !== 'string' ||
        !details.url
      ) {
        return 'ignored';
      }

      if (
        (details.type === 'sub_frame' || details.type === 'object') &&
        isSidebarRequest(details, extensionOrigin)
      ) {
        setBounded(pendingBySourceReqId, details.requestId, {
          url: stripUrlFragment(details.url),
          expiresAt: currentTime + pendingTtlMs
        });
        return 'pending';
      }

      if (isOrphanedWorkerRequest(details)) {
        if (trackedWorkerReqIds.has(details.requestId)) {
          trackedWorkerReqIds.set(details.requestId, currentTime + trackedTtlMs);
          return 'tracked';
        }
        const targetUrl = stripUrlFragment(details.url);
        for (const entry of pendingBySourceReqId.values()) {
          if (entry.expiresAt > currentTime && entry.url === targetUrl) {
            setBounded(trackedWorkerReqIds, details.requestId, currentTime + trackedTtlMs);
            return 'tracked';
          }
        }
      }

      return 'ignored';
    }

    function markDirectRequest(requestId) {
      if (typeof requestId === 'string' && requestId) {
        pendingBySourceReqId.delete(requestId);
      }
    }

    function isTrackedWorkerRequest(requestId) {
      if (typeof requestId !== 'string' || !requestId) return false;
      const expiresAt = trackedWorkerReqIds.get(requestId);
      if (typeof expiresAt !== 'number') return false;
      if (expiresAt <= now()) {
        trackedWorkerReqIds.delete(requestId);
        return false;
      }
      return true;
    }

    function clearRequest(requestId) {
      if (typeof requestId === 'string' && requestId) {
        pendingBySourceReqId.delete(requestId);
        trackedWorkerReqIds.delete(requestId);
      }
    }

    return {
      recordBeforeRequest,
      markDirectRequest,
      isTrackedWorkerRequest,
      clearRequest
    };
  }

  function normalizeBaseHost(host) {
    const stripped = host.replace(/^(?:www|m|mobile)\./, '');
    return stripped.includes('.') ? stripped : host;
  }

  function hostMatchesMobile(host, mobileHosts) {
    if (!host) return false;
    if (mobileHosts.has(host)) return true;
    const candidateBase = normalizeBaseHost(host);
    for (const mobileHost of mobileHosts) {
      const mobileBase = normalizeBaseHost(mobileHost);
      if (
        host === mobileBase ||
        candidateBase === mobileBase ||
        host.endsWith(`.${mobileHost}`) ||
        host.endsWith(`.${mobileBase}`)
      ) {
        return true;
      }
    }
    return false;
  }

  function isMobileTarget(details, mobileHosts) {
    if (!details || !(mobileHosts instanceof Set) || mobileHosts.size === 0) {
      return false;
    }
    const reqHost = extractHostname(details.url);
    if (hostMatchesMobile(reqHost, mobileHosts)) {
      return true;
    }
    if (Array.isArray(details.frameAncestors)) {
      for (const ancestor of details.frameAncestors) {
        const ancestorHost = extractHostname(ancestor && ancestor.url);
        if (hostMatchesMobile(ancestorHost, mobileHosts)) {
          return true;
        }
      }
    }
    return false;
  }

  function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'site_' + crypto.randomUUID();
    }
    return 'site_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  }

  /**
   * Normalizes and repairs persisted site records, dropping corrupt/unsafe entries
   * and returning whether storage should be re-persisted.
   */
  function migrateSites(rawSites) {
    if (rawSites === undefined || rawSites === null) {
      return { migrated: [], changed: false };
    }
    if (!Array.isArray(rawSites)) {
      return { migrated: [], changed: true };
    }

    let changed = false;
    const migrated = [];
    const seenIds = new Set();

    for (const s of rawSites) {
      if (!s || typeof s !== 'object') {
        changed = true;
        continue;
      }

      const url = normalizeUrl(s.url);
      if (!url) {
        changed = true;
        continue;
      }

      let id = typeof s.id === 'string' && s.id ? s.id : '';
      if (!id || seenIds.has(id)) {
        id = generateId();
        changed = true;
      }
      seenIds.add(id);

      const trimmedName = typeof s.name === 'string' ? s.name.trim() : '';
      const name = trimmedName || extractHostname(url) || url;
      const faviconUrl = sanitizeFaviconUrl(s.faviconUrl, url);
      const mobile = typeof s.mobile === 'boolean' ? s.mobile : false;

      if (
        s.url !== url ||
        s.name !== name ||
        s.faviconUrl !== faviconUrl ||
        s.mobile !== mobile
      ) {
        changed = true;
      }

      migrated.push({ id, name, url, faviconUrl, mobile });
    }

    return { migrated, changed };
  }

  const SmartSidebarUtils = {
    normalizeUrl,
    extractHostname,
    getDefaultFaviconUrl,
    isGoogleFaviconUrl,
    sanitizeFaviconUrl,
    stripFrameBlockingHeaders,
    isSidebarRequest,
    isOrphanedWorkerRequest,
    createSidebarWorkerTracker,
    isMobileTarget,
    migrateSites,
    generateId
  };

  root.SmartSidebarUtils = SmartSidebarUtils;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SmartSidebarUtils;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
