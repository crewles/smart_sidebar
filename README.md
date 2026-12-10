# Smart Sidebar — Web Panel & Side View for Firefox

Vivaldi-style web panels & Edge/Opera sidebar inside standard Firefox — open **any** website in the browser sidebar, including sites that normally block iframe embedding (**ChatGPT, Claude, Notion, Telegram, WhatsApp, Discord, GitHub, Railway, Vercel, Spotify**, and self-hosted tools).

Works out of the box on **Firefox 140+**, **LibreWolf**, and **Zen Browser** — no `userChrome.js` hacks required.

[![Get the Add-on on Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install-FF7139?style=for-the-badge&logo=firefox&logoColor=white)](https://addons.mozilla.org/firefox/addon/smart-sidebar/)
![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-FF7139?style=for-the-badge&logo=firefox&logoColor=white)
![Zero Telemetry](https://img.shields.io/badge/Telemetry-None-2e7d32?style=for-the-badge)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)

![Smart Sidebar Demo](assets/demo.gif)

## Why Smart Sidebar?

| Feature | Smart Sidebar | Firefox Native Sidebar | Legacy Side View | Single-site Sidebars |
| :--- | :---: | :---: | :---: | :---: |
| Pin **any** website (incl. CSP/XFO-blocked) | Yes (scoped) | No | Partial | Single site only |
| Keep-alive (no reload when switching) | **Yes** | N/A | No | Often reloads |
| Per-site Mobile View (isolated User-Agent) | **Yes** | No | Global leak | No |
| Protects normal tabs from clickjacking | **Yes** | Yes | Yes | Varies |
| Zero telemetry & local-only favicons | **Yes** | N/A | No | Varies |
| Material You themes & JSON backup | **Yes** | No | No | No |

## Features

- **Scoped iframe embedding** — bypasses `X-Frame-Options` and `Content-Security-Policy: frame-ancestors` *only* for requests originating from the Smart Sidebar panel (`tabId === -1` and extension ancestor chain), keeping normal browser tabs protected against clickjacking
- **Keep-alive multi-iframe rail** — switch between pinned sites without losing scroll position, SPA state, chat history, or drafts; unload inactive sites anytime from the context menu
- **Per-site Mobile View** — toggle mobile `User-Agent` spoofing strictly for selected sites inside the sidebar (never leaks mobile UA into regular tabs)
- **Zero-telemetry favicons** — uses the active tab icon or `${origin}/favicon.ico` with letter-avatar fallback (never leaks your visited URLs to Google or DuckDuckGo favicon APIs)
- **Material You UI** — System / Light / Dark modes with 5 dynamic color palettes (Indigo, Coral, Sage, Violet, Amber)
- **Fast workflow** — 1-click quick-start presets, add active tab (`⊕`), right-click any page or link (*"Open in Smart Sidebar"*), drag-and-drop reordering, undoable delete toast, JSON export/import, and `Alt+Shift+S` toggle shortcut

## How It Works

Firefox's `webRequest` API with `blocking` mode (see [background.js](background.js) and [utils.js](utils.js)) intercepts `sub_frame` HTTP responses whose ancestor chain traces back to the extension's sidebar panel (`tabId === -1` and extension origin), and modifies only:

- `X-Frame-Options` / `Frame-Options` — removed
- `Content-Security-Policy` / `Content-Security-Policy-Report-Only` — only the `frame-ancestors` directive is stripped while all other CSP directives remain intact

Normal browser tabs are never modified. For sites with **Mobile View** enabled, `webRequest.onBeforeSendHeaders` overrides `User-Agent` strictly within the sidebar context.

## Why These Permissions?

Smart Sidebar declares `data_collection_permissions: { required: ["none"] }` in [manifest.json](manifest.json) — **zero analytics, zero telemetry, zero external servers**. All data stays in `browser.storage.local`.

| Permission | Reason |
| :--- | :--- |
| `storage` | Save and restore your site list, order, theme, and active selection locally |
| `tabs` | Read active tab URL/title/icon for "Add current tab" and open sites in tabs |
| `contextMenus` | Add "Open in Smart Sidebar" to the right-click menu on pages and links |
| `webRequest` + `webRequestBlocking` | Strip frame-blocking headers and apply Mobile View strictly inside the sidebar |
| `<all_urls>` | Allow embedding any domain you choose to pin in the sidebar |

## Development & Testing

```bash
# Run unit tests
node --test tests/utils.test.js

# Lint extension package
npx web-ext lint

# Build .zip package for AMO
npx web-ext build --overwrite-dest
```

## Contributing

Pull requests are welcome. To suggest a feature or report a bug, open an issue on [GitHub](https://github.com/crewles/smart_sidebar/issues).
