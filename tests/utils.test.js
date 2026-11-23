'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeUrl,
  getDefaultFaviconUrl,
  stripFrameBlockingHeaders,
  isSidebarRequest,
  isMobileTarget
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

test('getDefaultFaviconUrl extracts origin/favicon.ico without leaking paths or query', () => {
  assert.equal(
    getDefaultFaviconUrl('https://app.example.com/secret/page?token=12345'),
    'https://app.example.com/favicon.ico'
  );
  assert.equal(getDefaultFaviconUrl('http://localhost:8080/dashboard'), 'http://localhost:8080/favicon.ico');
  assert.equal(getDefaultFaviconUrl('not a url'), '');
  assert.equal(getDefaultFaviconUrl('file:///tmp/test.html'), '');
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
      value: "frame-ancestors https://parent.example; report-uri /csp"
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

test('isMobileTarget matches request url or ancestor hostnames in mobileHosts set', () => {
  const hosts = new Set(['m.example.com', 'notion.so']);

  assert.equal(
    isMobileTarget({ url: 'https://notion.so/workspace', frameAncestors: [] }, hosts),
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
    isMobileTarget({ url: 'https://github.com/trending', frameAncestors: [] }, hosts),
    false
  );
  assert.equal(
    isMobileTarget({ url: 'https://notion.so/workspace', frameAncestors: [] }, new Set()),
    false
  );
});
