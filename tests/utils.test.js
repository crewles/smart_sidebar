'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeUrl,
  extractHostname,
  getDefaultFaviconUrl,
  isGoogleFaviconUrl,
  sanitizeFaviconUrl,
  stripFrameBlockingHeaders,
  isSidebarRequest,
  isMobileTarget,
  generateId
} = require('../utils.js');

test('normalizeUrl normalizes valid URLs and prepends https://', () => {
  assert.equal(normalizeUrl('notion.so'), 'https://notion.so/');
  assert.equal(normalizeUrl('  example.com/docs?q=1  '), 'https://example.com/docs?q=1');
  assert.equal(normalizeUrl('http://localhost:3000/app'), 'http://localhost:3000/app');
  assert.equal(normalizeUrl('localhost:3000'), 'https://localhost:3000/');
  assert.equal(normalizeUrl('https://railway.app'), 'https://railway.app/');
});

test('normalizeUrl rejects empty and unsafe non-http(s) schemes', () => {
  assert.equal(normalizeUrl(''), null);
  assert.equal(normalizeUrl('   '), null);
  assert.equal(normalizeUrl(null), null);
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('javascript:123'), null);
  assert.equal(normalizeUrl('data:text/html,<h1>hi</h1>'), null);
  assert.equal(normalizeUrl('file:///etc/passwd'), null);
  assert.equal(normalizeUrl('about:config'), null);
  assert.equal(normalizeUrl('chrome://settings'), null);
  assert.equal(normalizeUrl('moz-extension://uuid/sidebar.html'), null);
  assert.equal(normalizeUrl('view-source:https://example.com'), null);
  assert.equal(normalizeUrl('ftp://example.com/file'), null);
});

test('extractHostname returns lowercase hostname or empty string', () => {
  assert.equal(extractHostname('https://App.Example.com/path'), 'app.example.com');
  assert.equal(extractHostname('invalid'), '');
  assert.equal(extractHostname(''), '');
});

test('getDefaultFaviconUrl extracts origin/favicon.ico without leaking paths or query', () => {
  assert.equal(
    getDefaultFaviconUrl('https://app.example.com/secret/page?token=12345'),
    'https://app.example.com/favicon.ico'
  );
  assert.equal(getDefaultFaviconUrl('http://localhost:8080/dashboard'), 'http://localhost:8080/favicon.ico');
  assert.equal(getDefaultFaviconUrl('not a url'), '');
  assert.equal(getDefaultFaviconUrl('file:///tmp/test.html'), '');
});

test('isGoogleFaviconUrl detects Google S2 and gstatic favicon URLs', () => {
  assert.equal(isGoogleFaviconUrl('https://www.google.com/s2/favicons?domain=example.com'), true);
  assert.equal(isGoogleFaviconUrl('http://google.com/s2/favicons?sz=64'), true);
  assert.equal(isGoogleFaviconUrl('https://t2.gstatic.com/faviconV2?url=https://example.com'), true);
  assert.equal(isGoogleFaviconUrl('https://example.com/favicon.ico'), false);
});

test('sanitizeFaviconUrl allows same-origin icons and safe image data URIs, rejects others', () => {
  const site = 'https://app.example.com/dashboard';
  assert.equal(
    sanitizeFaviconUrl('https://app.example.com/assets/icon.png', site),
    'https://app.example.com/assets/icon.png'
  );
  const validDataPng = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(sanitizeFaviconUrl(validDataPng, site), validDataPng);

  // Rejects Google S2, cross-origin tracking URLs, and unsafe data/javascript URIs
  assert.equal(
    sanitizeFaviconUrl('http://google.com/s2/favicons?domain=app.example.com', site),
    'https://app.example.com/favicon.ico'
  );
  assert.equal(
    sanitizeFaviconUrl('https://tracker.evil.com/pixel.png', site),
    'https://app.example.com/favicon.ico'
  );
  assert.equal(
    sanitizeFaviconUrl('data:text/html;base64,PHNjcmlwdD4=', site),
    'https://app.example.com/favicon.ico'
  );
  assert.equal(
    sanitizeFaviconUrl(`data:image/png;base64,${'A'.repeat(40000)}`, site),
    'https://app.example.com/favicon.ico'
  );
});

test('stripFrameBlockingHeaders removes X-Frame-Options and strips only frame-ancestors from CSP', () => {
  const input = [
    { name: 'Content-Type', value: 'text/html' },
    { name: 'X-Frame-Options', value: 'DENY' },
    { name: 'frame-options', value: 'SAMEORIGIN' },
    {
      name: 'Content-Security-Policy',
      value: "default-src 'self'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline'"
    },
    {
      name: 'Content-Security-Policy-Report-Only',
      value: 'frame-ancestors https://parent.example; report-uri /csp'
    },
    {
      name: 'content-security-policy',
      value: "frame-ancestors 'self';"
    }
  ];

  const output = stripFrameBlockingHeaders(input);
  assert.deepEqual(output, [
    { name: 'Content-Type', value: 'text/html' },
    {
      name: 'Content-Security-Policy',
      value: "default-src 'self'; script-src 'self' 'unsafe-inline'"
    },
    {
      name: 'Content-Security-Policy-Report-Only',
      value: 'report-uri /csp'
    }
  ]);
});

test('stripFrameBlockingHeaders preserves multi-policy CSP and non-frame-ancestors directives', () => {
  const input = [
    {
      name: 'Content-Security-Policy',
      value: "default-src 'self'; frame-ancestors 'none', script-src 'self'; frame-ancestors-custom 'none'"
    },
    {
      name: 'Content-Security-Policy',
      value: "frame-ancestors 'none', default-src 'https:'"
    }
  ];

  const output = stripFrameBlockingHeaders(input);
  assert.deepEqual(output, [
    {
      name: 'Content-Security-Policy',
      value: "default-src 'self', script-src 'self'; frame-ancestors-custom 'none'"
    },
    {
      name: 'Content-Security-Policy',
      value: "default-src 'https:'"
    }
  ]);
});

test('stripFrameBlockingHeaders handles missing header values safely', () => {
  const input = [
    { name: 'Content-Security-Policy', value: undefined },
    { name: 'X-Frame-Options', value: 'SAMEORIGIN' },
    { name: 'Server', value: 'nginx' }
  ];
  const output = stripFrameBlockingHeaders(input);
  assert.deepEqual(output, [
    { name: 'Content-Security-Policy', value: undefined },
    { name: 'Server', value: 'nginx' }
  ]);
});

test('isSidebarRequest matches only tabId === -1 with extension origin ancestor/document', () => {
  const extOrigin = 'moz-extension://1234-5678/';

  // Valid nested sub_frame inside sidebar
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [
          { url: 'https://inner.example.com/', frameId: 1 },
          { url: 'moz-extension://1234-5678/sidebar.html', frameId: 0 }
        ]
      },
      extOrigin
    ),
    true
  );

  // Valid direct sub_frame when frameAncestors is empty and documentUrl is sidebar
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [],
        documentUrl: 'moz-extension://1234-5678/sidebar.html'
      },
      extOrigin
    ),
    true
  );

  // Origin without trailing slash must not match prefix-colliding origins
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [],
        documentUrl: 'moz-extension://1234-5678-evil/sidebar.html'
      },
      'moz-extension://1234-5678'
    ),
    false
  );
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [],
        documentUrl: 'moz-extension://1234-5678/sidebar.html'
      },
      'moz-extension://1234-5678'
    ),
    true
  );

  // Regular browser tab must NEVER match
  assert.equal(
    isSidebarRequest(
      {
        tabId: 42,
        frameAncestors: [{ url: 'moz-extension://1234-5678/sidebar.html', frameId: 0 }]
      },
      extOrigin
    ),
    false
  );

  // Another extension or web page must NEVER match
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [{ url: 'https://evil.example.com/', frameId: 0 }]
      },
      extOrigin
    ),
    false
  );
  assert.equal(
    isSidebarRequest(
      {
        tabId: -1,
        frameAncestors: [],
        documentUrl: 'moz-extension://other-ext/panel.html'
      },
      extOrigin
    ),
    false
  );
});

test('isMobileTarget matches request url, subdomains, www/m redirects, or ancestor hostnames', () => {
  const hosts = new Set(['m.example.com', 'notion.so', 'reddit.com']);

  assert.equal(
    isMobileTarget({ url: 'https://notion.so/workspace', frameAncestors: [] }, hosts),
    true
  );
  assert.equal(
    isMobileTarget({ url: 'https://www.reddit.com/r/firefox', frameAncestors: [] }, hosts),
    true
  );
  assert.equal(
    isMobileTarget({ url: 'https://example.com/article', frameAncestors: [] }, hosts),
    true
  );
  assert.equal(
    isMobileTarget({ url: 'https://sub.notion.so/page', frameAncestors: [] }, hosts),
    true
  );
  assert.equal(
    isMobileTarget(
      {
        url: 'https://cdn.other.com/app.js',
        frameAncestors: [
          { url: 'https://notion.so/workspace' },
          { url: 'moz-extension://1234/sidebar.html' }
        ]
      },
      hosts
    ),
    true
  );
  assert.equal(
    isMobileTarget({ url: 'https://not-notion.so/', frameAncestors: [] }, hosts),
    false
  );
  assert.equal(
    isMobileTarget({ url: 'https://github.com/trending', frameAncestors: [] }, hosts),
    false
  );
  assert.equal(
    isMobileTarget({ url: 'https://notion.so/workspace', frameAncestors: [] }, new Set()),
    false
  );
});

test('generateId produces unique non-empty site_ IDs', () => {
  const id1 = generateId();
  const id2 = generateId();
  assert.match(id1, /^site_/);
  assert.match(id2, /^site_/);
  assert.notEqual(id1, id2);
});
