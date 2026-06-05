// Toggle sidebar on toolbar button click
browser.browserAction.onClicked.addListener(() => {
  browser.sidebarAction.toggle();
});

// Remove headers that block iframe embedding for ALL responses
browser.webRequest.onHeadersReceived.addListener(
  (details) => {
    const headers = details.responseHeaders.filter(h => {
      const name = h.name.toLowerCase();
      return name !== 'x-frame-options' &&
             name !== 'frame-options';
    });

    // Patch Content-Security-Policy: remove frame-ancestors directive
    for (const h of headers) {
      const name = h.name.toLowerCase();
      if (name === 'content-security-policy' || name === 'content-security-policy-report-only') {
        h.value = h.value
          .replace(/frame-ancestors[^;]*(;|$)/gi, '')
          .trim()
          .replace(/;$/, '');
      }
    }

    return { responseHeaders: headers };
  },
  { urls: ['<all_urls>'] },
  ['blocking', 'responseHeaders']
);
