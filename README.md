# Smart Sidebar

A Firefox extension that lets you open any website in the browser sidebar — including sites that normally block iframe embedding (like Railway, Vercel, Notion, etc.).

[![Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install-orange?logo=firefox)](https://addons.mozilla.org/firefox/addon/smart-sidebar/)
![Firefox](https://img.shields.io/badge/Firefox-91%2B-FF7139?logo=firefox)
![Manifest V2](https://img.shields.io/badge/Manifest-V2-blue)
![License](https://img.shields.io/badge/license-MIT-green)


## Features

- **Open any site** in the sidebar — bypasses `X-Frame-Options` and `Content-Security-Policy: frame-ancestors` restrictions
- **Quick-add current tab** with one click (⊕ Current button)
- **Saved sites rail** — all your sites are saved and persist across sessions
- **Right-click context menu** on any saved site:
  - Open in sidebar
  - Open in new tab
  - Rename
  - Remove
- **Favicons** loaded automatically
- **Reload** button to refresh the current site
- **Settings page** to manage and delete saved sites

## How It Works

Firefox's `webRequest` API with `blocking` mode intercepts every HTTP response before the browser processes it. The background script removes two types of headers that prevent embedding:

- `X-Frame-Options` — fully removed
- `Content-Security-Policy` — the `frame-ancestors` directive is stripped out

This happens globally so any site loaded in the sidebar iframe can render normally.

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Save and restore your site list |
| `tabs` | Read current tab URL/title for "⊕ Current" button |
| `activeTab` | Access the active tab |
| `webRequest` + `webRequestBlocking` | Intercept and modify response headers |
| `<all_urls>` | Apply header stripping to all domains |

## Contributing

Pull requests are welcome. To suggest a feature or report a bug, open an issue.
