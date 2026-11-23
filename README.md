# Smart Sidebar

A Firefox extension that lets you open any website in the browser sidebar — including sites that normally block iframe embedding (like Railway, Vercel, Notion, etc.).

[![Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install-orange?logo=firefox)](https://addons.mozilla.org/firefox/addon/smart-sidebar/)
![Firefox](https://img.shields.io/badge/Firefox-142%2B-FF7139?logo=firefox)
![Manifest V2](https://img.shields.io/badge/Manifest-V2-blue)
![License](https://img.shields.io/badge/license-MIT-green)

## Features

- **Scoped iframe embedding** — bypasses `X-Frame-Options` and `Content-Security-Policy: frame-ancestors` *only* for requests originating from the Smart Sidebar panel, keeping normal browser tabs protected against clickjacking
- **Keep-alive multi-iframe rail** — switching between saved sites preserves scroll position, SPA state, and drafts; unload inactive sites anytime from the context menu
- **Mobile View per site** — toggle mobile `User-Agent` spoofing for sites that fit better in a narrow sidebar
- **Zero-telemetry favicons** — uses the active tab icon or `${origin}/favicon.ico` with letter-avatar fallback (never sends visited URLs to external favicon services)
- **Quick-add & context menu** — add the active tab (`⊕`), right-click any page or link (*"Open in Smart Sidebar"*), or press `Alt+Shift+S` to toggle the sidebar
- **Full management & backup** — inline Add/Edit with URL validation, drag-and-drop reordering, undoable delete toast, Light & Dark theme (`prefers-color-scheme`), and JSON Export/Import in Settings

## How It Works

Firefox's `webRequest` API with `blocking` mode intercepts `sub_frame` HTTP responses whose ancestor chain traces back to the extension's sidebar panel (`tabId === -1` and extension origin), and strips:

- `X-Frame-Options` / `Frame-Options` — removed
- `Content-Security-Policy` / `Content-Security-Policy-Report-Only` — only the `frame-ancestors` directive is stripped while other CSP directives remain intact

Normal browser tabs are never modified. For sites with **Mobile View** enabled, `webRequest.onBeforeSendHeaders` overrides `User-Agent` only within the sidebar context.

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Save and restore your site list, order, and active selection |
| `tabs` | Read active tab URL/title/icon for "Add current tab" and open sites in tabs |
| `contextMenus` | Add "Open in Smart Sidebar" to the right-click menu on pages and links |
| `webRequest` + `webRequestBlocking` | Strip frame-blocking headers and apply Mobile View inside the sidebar |
| `<all_urls>` | Allow embedding any domain in the sidebar |

## Development & Testing

```bash
# Run unit tests
node --test tests/utils.test.js

# Lint extension package
npx web-ext lint --ignore-files tests/** README.md LICENSE .gitignore

# Build .zip package for AMO
npx web-ext build --overwrite-dest --ignore-files tests/** README.md LICENSE .gitignore
```

## Contributing

Pull requests are welcome. To suggest a feature or report a bug, open an issue.
