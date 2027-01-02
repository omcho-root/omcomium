# Omcomium Browser

A lightweight custom browser built with Electron (Chromium under the hood),
featuring tabs, bookmarks, history, downloads, right-click context menu with
Inspect, a centered address bar with search suggestions, dark mode, and a
custom new-tab page.

## Why you need to build this yourself

Electron apps package a full copy of Chromium (~150-200MB) plus your code into
a native installer. That build step needs to run on your own machine because
it downloads platform-specific Electron binaries. The good news: it's one
command once Node.js is installed.

## Requirements

- [Node.js](https://nodejs.org) 18 or newer (includes npm)

## Build steps (Windows)

1. Unzip this project anywhere, e.g. `C:\Users\you\mini-browser`
2. Open Command Prompt / PowerShell (not as Administrator) in that folder
3. Install dependencies:
   ```
   npm install
   ```
4. Build the Windows installer:
   ```
   npm run build
   ```
5. Find your app in the `dist` folder:
   - `Omcomium Browser Setup <version>.exe` — full installer (Start Menu shortcut, uninstaller)
   - `Omcomium Browser <version>.exe` (portable) — single-file, no install needed

Double-click either `.exe` to run it.

## Try it without building an installer first

```
npm install
npm start
```

## Features included

- Multiple tabs with live titles and real favicons
- Address bar (centered, Chrome/Brave-style): type a URL or search terms
  (defaults to Google search), with a live suggestions dropdown as you type
  (matching bookmarks, history, direct URLs, and a search fallback)
- Back / forward / reload (reload button becomes a **Stop** button while a
  page loads)
- Bookmarks (star icon in address bar) with a dropdown panel
- History with a dropdown panel and "Clear" option
- Downloads manager with live progress, click to open, right-click to reveal
  in folder
- Right-click context menu on pages: open link in new tab, copy/save
  link or image, search selected text, and **Inspect** (DevTools)
- Find in page (`Ctrl+F`) with match count and next/previous navigation
- Ad/tracker blocking (🛡 toolbar toggle, glows blue when active) — see below
- A genuine Incognito window (`Ctrl+Shift+N`, or Settings → Open Incognito
  Window) — see below
- A Settings panel (⚙) with a "Set as default browser" action
- Keyboard shortcuts — see below
- Tabs you can drag to reorder, pin, mute and duplicate (right-click a tab);
  `Ctrl+Shift+T` reopens the last closed tab
- Zoom (`Ctrl +`, `Ctrl -`, `Ctrl 0`, or Ctrl + mouse wheel), remembered per
  site, with a percentage badge in the address bar you can click to reset
- Choice of search engine (Google, DuckDuckGo, Bing, Brave Search) in Settings
- History search and per-entry removal
- Reader view, Print, Save page (HTML or single-file MHTML) and View source
- Dark theme throughout + custom gradient new-tab page with favicon quick
  links, editable via a "+ Add site" tile
- Bookmarks, history, and shortcuts persist across restarts (stored as JSON
  in your user data folder)

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+T` | New tab |
| `Ctrl+W` | Close current tab (closes the window if it's the last one) |
| `Ctrl+L` | Focus and select the address bar |
| `Ctrl+F` | Toggle find-in-page |
| `Ctrl+Shift+N` | Open (or focus) an Incognito window |
| `Ctrl+Tab` | Next tab |
| `Ctrl+Shift+Tab` | Previous tab |
| `Ctrl+R` | Reload |
| `Ctrl+Shift+T` | Reopen the last closed tab |
| `Ctrl +` / `Ctrl -` / `Ctrl 0` | Zoom in / out / reset (per site) |
| `Ctrl+P` | Print |
| `Ctrl+S` | Save page as… |
| `Ctrl+U` | View page source |
| `Ctrl+Shift+R` | Reader view (press again, or Esc, to leave) |
| `F12` / `Ctrl+Shift+I` | Developer tools |

These work everywhere — the toolbar, the address bar, and inside any loaded
page — since they're intercepted at the input level in `main.js` rather than
relying on a specific element having focus.

## Ad / tracker blocking

The 🛡 toolbar button blocks network requests to a curated list of known
ad-serving and analytics-only tracker domains (see `src/blocklist.js`). It
glows blue while active. A small badge shows how many requests were blocked
on the current page; click the shield to toggle blocking on/off (persists
across restarts).

This is **domain-level blocking, not a full EasyList-syntax filter engine**
— no cosmetic filters, no path-level rules, no regex. The list is
deliberately conservative: it skips domains that also carry real
user-facing functionality (social login SDKs, embeds) to avoid breaking
sites in hard-to-diagnose ways. Extending `src/blocklist.js` with more
domains is safe and immediate — no rebuild logic needed beyond restarting
the app.

## Incognito window

A genuinely separate browsing window, not just a visual mode:

- Its tabs use their own in-memory session (`partition: 'incognito'`,
  no `persist:` prefix) — cookies, cache, and local storage are never
  written to disk and vanish for good when the window closes.
- Pages visited there are never added to history (bookmarks and downloads
  are still shared with your normal browsing, matching how real browsers
  handle incognito).
- Its own purple-tinted theme, an "🕵 Incognito" pill in the tab bar, a
  distinct window title, and a reassurance banner on its new-tab page make
  it obvious at a glance which window you're in.
- Only one Incognito window at a time in this build — opening another one
  focuses the existing one instead of creating a second, matching how
  Chrome's incognito profile is shared across multiple incognito windows.

Open it from the Settings panel (⚙) or `Ctrl+Shift+N`.

## No auto-update system

This build intentionally has no update-checking or update-installing code.
New versions must be built and distributed manually — there's no "Updates"
button and nothing phones home to check for a newer release. If you want
that back later (e.g. via `electron-updater` + your own server or GitHub
Releases), it's a self-contained addition — just ask.

## Opening HTML and PDF files

Omcomium can open local `.html`/`.htm` and `.pdf` files directly — double-click
one (once you've set Omcomium as its handler, see below), or drag one onto
a running Omcomium window. PDFs render inline using Chromium's built-in
viewer rather than just downloading.

If Omcomium is already running when you open a file this way, it opens as
a new tab in that same window rather than launching a second, disconnected
copy of the app.

**Making Omcomium the default for these file types** works the same way as
the default-browser setting: Windows and Linux both require *you* to
confirm it — no app can silently claim a file type for itself, that's an
OS security boundary. After building and installing a version with this
update, right-click any `.html` or `.pdf` file → **Open with** → **Choose
another app** → pick Omcomium → check "Always use this app". Building the
installer registers Omcomium as a valid option; that manual step is what
actually makes it the default.

## Certificate warnings

Visiting a site with an invalid or expired certificate shows a dedicated
warning page — full control over this rather than depending on whatever
Electron's default behavior does. "Back to safety" is the clear primary
action; a "Proceed anyway" option exists under **Advanced** but is
deliberately small and de-emphasized, matching how real browsers present
it (a real, if risky, choice — not something to make look equivalent to
turning back). Exceptions only last for the current run of the app; they
reset the next time you launch it.

## Signing in with Google / Apple / Microsoft, etc.

Two separate things had to be fixed for this to work at all:

1. Electron's default browser identity gets flagged and blocked outright by
   Google's sign-in ("This browser or app may not be secure") — this app
   now presents as an ordinary desktop Chrome build instead, which is the
   standard fix other Electron apps use for the same problem.
2. Sign-in popups need to be genuine child windows, not tabs — they
   communicate back to the page that opened them via `window.opener` /
   `postMessage` / `window.close()`, and that link breaks if the popup is
   forced into a regular tab. Sized popups (the pattern virtually every
   OAuth flow uses) now open as real, minimal windows instead.

These popups are intentionally bare (no address bar, no tabs) since
they're meant to be short-lived sign-in windows, not part of your normal
browsing.

## Crash resilience

A single page misbehaving (a script crash, a page using too much memory)
now reloads just that one tab instead of being able to affect the rest of
the app. An unexpected error anywhere in the app's own backend code is
logged rather than silently taking the whole browser down.

## Known limitations / next steps

- No extensions support
- "Open link in new window" (for a normal link, not a sign-in popup) still
  opens as a new tab in the same window rather than a true separate window
- Default search engine isn't configurable from the UI yet (edit
  `loadUrlIntoView` in `main.js` directly)

## Project structure

```
mini-browser/
  package.json          <- app metadata + electron-builder config
  build/
    icon.ico              <- Windows installer/taskbar icon
    icon.png
  src/
    main.js              <- Electron main process: windows, tabs, IPC, storage, downloads
    preload.js            <- secure bridge between UI and main process
    preload-page.js        <- (intentionally empty) sandbox for loaded websites
    chrome/
      index.html           <- browser UI shell (tab bar, toolbar, address bar)
      renderer.js            <- UI logic
      newtab.html            <- custom new tab page
      assets/logo.png        <- app logo shown in address bar
```

## Customizing

- **Change the icon**: replace `build/icon.ico` (must include a 256x256
  frame or `electron-builder` will reject it) and `src/chrome/assets/logo.png`.
- **Change default search engine**: edit the Google URL in
  `src/main.js` (`loadUrlIntoView`) and `src/chrome/newtab.html`.
- **Add ad-blocking**: register a `session.webRequest.onBeforeRequest`
  filter in `main.js` against a filter list (e.g. EasyList) — ask and I'll
  wire it in.

## Limitations vs. Chrome/Brave

This is a solid personal browser foundation, not a Chrome/Brave replacement.
It does not (yet) include: extensions support, built-in ad/tracker blocking,
sync, a password manager, auto-updates, or Chromium's full security
sandboxing hardening. These are all addable incrementally.

## Update Manager

Open it from **Settings → Update Manager** (or type `omcomium://updates`). It looks like the
Windows 7 "Windows Update" screen: Check for updates, Change settings, View update history.

Omcomium never installs anything silently. It downloads the installer, checks its SHA-256
(when the feed gives one) and starts it only after you press **Install updates → Install now**.

**Publishing an update.** In *Change settings* set the update source to either

- the https address of a `latest.json` file (see `omcomium-website/latest.json`):
  `{ "version": "1.1.0", "notes": "What's new", "url": "https://…/Setup.exe", "size": 91234567, "sha256": "…" }`
  (leave `sha256` out if you don't have one; `size` is only used for display), or
- a GitHub repository written as `owner/repo`. Its latest release is used, and the
  `…Setup….exe` asset is downloaded.

Bump `"version"` in `package.json` for every release; Omcomium offers an update when the feed's
version is higher than the installed one.

The default update source is the GitHub repository `omcho-root/omcomium`. To publish a new version:

1. Raise `"version"` in `package.json`.
2. Run `.\scripts\release.ps1 "What changed"` (needs the GitHub CLI: `gh auth login` once).

Or build with `npm run build` and attach the `Setup` `.exe` to a new GitHub Release yourself.

## Extensions (beta)

Open **Settings → Extensions (beta)** (or type `omcomium://extensions`). Choose **Load unpacked
extension…** and pick a folder that contains a `manifest.json`. Extensions are copied into
Omcomium's data folder, run only in normal windows (never Incognito), and can be turned off or
removed on the same page. Electron supports only part of Chrome's extension APIs: content-script
and background-script extensions often work; declarativeNetRequest blockers, toolbar popups and
the Chrome Web Store do not.

## Packs (like Service Packs)

A **Pack** is a bigger milestone update ("Omcomium Pack 1", "Pack 2", …). Normal fixes stay plain
versions in between. To ship one, add `-Pack N`:

    .\scripts\release.ps1 "Pack 1: Extensions, Update Manager, new tab" -Pack 1

This sets `"omcomium": { "pack": N }` in `package.json`, names the GitHub release
"Omcomium Pack N (version)", and the Update Manager and About page show it.

## Download popup and a secret

- When a download starts, a Chrome-style popup appears under the toolbar with progress, **Open**, **Show in folder** and **Cancel**. It hides by itself after a few seconds (it stays while the mouse is over it); **Show all downloads** opens the full list.
- On the new-tab page, click the **Omcomium** logo (top-left) for a terminal with the logo spinning in ASCII. Press Esc to close.

## Side tabs
Click the layout button at the left of the tab strip (or Settings → Tab layout → Side tabs) to move tabs into a vertical sidebar like Firefox. Use the collapse button to shrink the sidebar to icons. Drag tabs to reorder them. Switch back to top tabs the same way.

## Installing on Linux
One-line install (Debian/Ubuntu use the .deb, other distros get the AppImage):

    curl -fsSL https://raw.githubusercontent.com/omcho-root/omcomium/main/scripts/install-linux.sh | bash

Add `--appimage` to force the AppImage. To publish Linux builds, run `./scripts/release-linux.sh "notes"` on Linux or WSL (Node 22+, `gh` logged in, project on the Linux filesystem) after publishing the Windows release. The Update Manager on Linux picks the .deb or the AppImage automatically.
