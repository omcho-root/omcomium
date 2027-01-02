const { app, BrowserWindow, BrowserView, ipcMain, session, Menu, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const AD_BLOCKLIST = require('./blocklist');
const { READER_SCRIPT } = require('./reader');

// A genuine bug anywhere in main-process code (a bad IPC payload, an
// unexpected null, etc.) should be logged and survived where possible,
// not silently take the whole app down with no trace of why.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception in main process:', err);
});

const userDataPath = app.getPath('userData');

// Some Windows setups deny Chromium's default cache folders ("Unable to move
// the cache: Access is denied"), which also breaks the GPU cache and makes
// rendering stutter. Keep the HTTP cache in a folder we create ourselves and
// skip the on-disk GPU shader cache (it only speeds up first start slightly).
try {
  const cacheDir = path.join(userDataPath, 'omcomium-cache');
  require('fs').mkdirSync(cacheDir, { recursive: true });
  app.commandLine.appendSwitch('disk-cache-dir', cacheDir);
} catch {}
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
const bookmarksFile = path.join(userDataPath, 'bookmarks.json');
const historyFile = path.join(userDataPath, 'history.json');
const shortcutsFile = path.join(userDataPath, 'shortcuts.json');
const adblockFile = path.join(userDataPath, 'adblock.json');
const settingsFile = path.join(userDataPath, 'settings.json');
const zoomFile = path.join(userDataPath, 'zoom.json');

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (e) { console.error('Failed reading', file, e); }
  return fallback;
}
function writeJson(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
  catch (e) { console.error('Failed writing', file, e); }
}

// ---- Search engine ----
const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' }
};
let settings = Object.assign({ searchEngine: 'google', verticalTabs: false, sidebarCollapsed: false }, readJson(settingsFile, {}));
if (!SEARCH_ENGINES[settings.searchEngine]) settings.searchEngine = 'google';
function searchTemplate() { return SEARCH_ENGINES[settings.searchEngine].url; }
function searchUrlFor(query) { return searchTemplate().replace('%s', () => encodeURIComponent(query)); }
function settingsPayload() {
  return {
    searchEngine: settings.searchEngine,
    searchTemplate: searchTemplate(),
    verticalTabs: !!settings.verticalTabs,
    sidebarCollapsed: !!settings.sidebarCollapsed,
    engines: Object.entries(SEARCH_ENGINES).map(([id, e]) => ({ id, name: e.name }))
  };
}

// ---- Zoom (remembered per site) ----
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
let zoomByHost = readJson(zoomFile, {});

// Our own pages (new tab, certificate warning) live under src/chrome.
function isInternalUrl(u) { return !u || /\/chrome\/(newtab|cert-error|net-error|updates|extensions)\.html/i.test(u) || u.startsWith('devtools:'); }
function hostKey(url) {
  try { const u = new URL(url); return (u.protocol === 'http:' || u.protocol === 'https:') ? u.hostname : null; }
  catch { return null; }
}

const DEFAULT_SHORTCUTS = [
  { id: 'default-google', name: 'Google', url: 'https://google.com' },
  { id: 'default-youtube', name: 'YouTube', url: 'https://youtube.com' },
  { id: 'default-github', name: 'GitHub', url: 'https://github.com' },
  { id: 'default-wikipedia', name: 'Wikipedia', url: 'https://wikipedia.org' }
];

// Shared across normal and incognito windows: bookmarks, shortcuts, and
// downloads are genuinely shared in real browsers too (incognito can still
// see/add bookmarks, and downloads still land on disk). History is the one
// thing that must NOT be shared — see the per-window Ctx below.
let bookmarks = readJson(bookmarksFile, []);
let history = readJson(historyFile, []);
let shortcuts = readJson(shortcutsFile, null);
if (shortcuts === null) {
  shortcuts = DEFAULT_SHORTCUTS;
  writeJson(shortcutsFile, shortcuts);
}

// downloads: array of { id, filename, url, savePath, state, receivedBytes, totalBytes }
// Intentionally in-memory only (never written to disk) — already resets on
// every app restart, incognito or not.
let downloads = [];
const downloadItems = new Map(); // id -> Electron DownloadItem (only while in progress)
function pushDownloadUpdate() {
  for (const ctx of allContexts()) {
    ctx.window?.webContents.send('downloads-updated', downloads);
    if (ctx.popupVisible && ctx.popupView && !ctx.popupView.webContents.isDestroyed()) {
      ctx.popupView.webContents.send('downloads-updated', downloads);
    }
  }
}

// ---- Download popup (like Chrome's bubble under the download button) ----
// A small BrowserView laid over the top-right of the page. It is its own
// view, so the page underneath keeps showing (unlike the side panels, which
// hide the page view while open).
const POPUP_W = 392;
function popupBounds(ctx) {
  const [w] = ctx.window.getContentSize();
  const h = Math.max(96, Math.min(Math.round(ctx.popupHeight), 430));
  return { x: Math.max(0, w - POPUP_W - 12), y: TOOLBAR_HEIGHT - 6, width: POPUP_W, height: h };
}
function ensurePopupView(ctx) {
  if (ctx.popupView && !ctx.popupView.webContents.isDestroyed()) return ctx.popupView;
  const v = new BrowserView({
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload-page.js') }
  });
  v.setBackgroundColor('#101728');
  v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  v.webContents.on('will-navigate', (e) => e.preventDefault());
  v.webContents.loadFile(path.join(__dirname, 'chrome', 'download-popup.html'));
  ctx.popupView = v;
  return v;
}
function bumpPopupTimer(ctx, ms) {
  clearTimeout(ctx.popupTimer);
  if (ctx.popupHover) return;
  ctx.popupTimer = setTimeout(() => hideDownloadPopup(ctx), ms);
}
function showDownloadPopup(ctx) {
  if (!ctx || !ctx.window || ctx.window.isDestroyed() || ctx.htmlFullscreen) return;
  const v = ensurePopupView(ctx);
  if (ctx.popupVisible) { try { ctx.window.removeBrowserView(v); } catch {} }
  ctx.window.addBrowserView(v); // added last = painted on top of the page
  ctx.popupVisible = true;
  v.setBounds(popupBounds(ctx));
  bumpPopupTimer(ctx, 7000);
}
function hideDownloadPopup(ctx) {
  clearTimeout(ctx.popupTimer);
  ctx.popupHover = false;
  if (ctx.popupVisible && ctx.window && !ctx.window.isDestroyed() && ctx.popupView) {
    try { ctx.window.removeBrowserView(ctx.popupView); } catch {}
  }
  ctx.popupVisible = false;
}
// setBrowserView() (used when switching tabs) drops every other view, so the
// popup has to be put back on top afterwards.
function keepPopupOnTop(ctx) {
  if (!ctx.popupVisible || !ctx.popupView || ctx.popupView.webContents.isDestroyed()) return;
  try { ctx.window.removeBrowserView(ctx.popupView); } catch {}
  ctx.window.addBrowserView(ctx.popupView);
  ctx.popupView.setBounds(popupBounds(ctx));
}
function layoutPopup(ctx) {
  if (ctx.popupVisible && ctx.popupView && !ctx.popupView.webContents.isDestroyed()) ctx.popupView.setBounds(popupBounds(ctx));
}

// ---- Ad / tracker blocking ----
const adblockSettings = readJson(adblockFile, { enabled: true });
let adblockEnabled = adblockSettings.enabled !== false;
const AD_BLOCKLIST_SET = new Set(AD_BLOCKLIST);

function isBlockedHost(hostname) {
  if (!hostname) return false;
  if (AD_BLOCKLIST_SET.has(hostname)) return true;
  // Also match subdomains: ad.doubleclick.net should match doubleclick.net
  const parts = hostname.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    if (AD_BLOCKLIST_SET.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

function setupAdBlockerFor(sess, ctx) {
  sess.webRequest.onBeforeRequest((details, callback) => {
    if (!adblockEnabled) return callback({ cancel: false });
    let hostname;
    try { hostname = new URL(details.url).hostname; } catch { return callback({ cancel: false }); }
    if (isBlockedHost(hostname)) {
      const tabId = ctx.webContentsIdToTab.get(details.webContentsId);
      if (tabId) {
        const count = (ctx.blockedCounts.get(tabId) || 0) + 1;
        ctx.blockedCounts.set(tabId, count);
        if (tabId === ctx.activeTabId) ctx.window?.webContents.send('blocked-count', { tabId, count });
      }
      return callback({ cancel: true });
    }
    callback({ cancel: false });
  });
}

const downloadSessions = new WeakSet();
function setupDownloadManagerFor(sess) {
  // Reopening Incognito reuses the same session object: only listen once, or
  // every download would be recorded (and popped up) twice, three times, ...
  if (downloadSessions.has(sess)) return;
  downloadSessions.add(sess);
  sess.on('will-download', (event, item) => {
    const id = `dl-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const entry = {
      id,
      filename: item.getFilename(),
      url: item.getURL(),
      savePath: item.getSavePath(),
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      bytesPerSecond: 0
    };
    downloads.unshift(entry);
    downloadItems.set(id, item);
    pushDownloadUpdate();
    // Which window should show the popup? Never store this on `entry`:
    // entries are sent over IPC and a window object can't be cloned.
    const wc = item.getWebContents && item.getWebContents();
    const dctx = (wc && allContexts().find(c => c.webContentsIdToTab.has(wc.id)))
      || allContexts().find(c => c.window && !c.window.isDestroyed() && c.window.isFocused())
      || mainCtx;
    showDownloadPopup(dctx);

    let lastBytes = 0;
    let lastTime = Date.now();

    item.on('updated', (e, state) => {
      const now = Date.now();
      const currentBytes = item.getReceivedBytes();
      const elapsedSec = (now - lastTime) / 1000;
      if (elapsedSec > 0.2) {
        entry.bytesPerSecond = Math.round((currentBytes - lastBytes) / elapsedSec);
        lastBytes = currentBytes;
        lastTime = now;
      }
      entry.receivedBytes = currentBytes;
      entry.totalBytes = item.getTotalBytes();
      entry.state = state;
      entry.savePath = item.getSavePath();
      pushDownloadUpdate();
    });
    item.once('done', (e, state) => {
      entry.state = state;
      entry.savePath = item.getSavePath();
      entry.bytesPerSecond = 0;
      downloadItems.delete(id);
      pushDownloadUpdate();
      if (dctx && dctx.popupVisible) bumpPopupTimer(dctx, 5000);
    });
  });
}

// ---- Per-window context ----
// Everything that used to be a module-level singleton (mainWindow, views,
// activeTabId, ...) now lives on one of these, so a normal window and a
// genuinely separate incognito window can each have their own tabs,
// sessions, and UI state without stepping on each other.
const TOOLBAR_HEIGHT = 84;
const FIND_BAR_HEIGHT = 48;

class Ctx {
  constructor(incognito) {
    this.incognito = incognito;
    this.window = null;
    this.views = new Map(); // tabId -> BrowserView
    this.webContentsIdToTab = new Map();
    this.blockedCounts = new Map();
    this.activeTabId = null;
    this.viewHiddenForPanel = false;
    this.findBarVisible = false;
    this.htmlFullscreen = false; // true while a page (e.g. a video player) is in HTML5 fullscreen
    this.sidebarWidth = 0;      // width of the vertical-tabs sidebar (0 = top tabs)
    this.popupView = null;      // Chrome-style download popup (a small overlay view)
    this.popupVisible = false;
    this.popupTimer = null;
    this.popupHover = false;
    this.popupHeight = 130;
    this.closedTabs = []; // URLs of recently closed tabs, newest last (for Ctrl+Shift+T)
    this.zoomByHost = {}; // incognito zoom levels live in memory only
  }
}

let mainCtx = null;
let incognitoCtx = null;
const contextsByWebContentsId = new Map(); // chrome UI webContents.id -> Ctx

// ---- Certificate errors ----
// Handled explicitly with our own warning page rather than relying on
// whatever Electron/Chromium's default behavior happens to do — this
// guarantees the warning always shows, and lets us wire up a real
// (deliberately de-emphasized) "proceed anyway" option the same way real
// browsers do. Exceptions are in-memory only and reset on every restart —
// the safer default, rather than trusting a bad cert forever.
const certExceptions = new Set(); // hostnames explicitly trusted for this run
const pendingCertRetry = new Map(); // tabId -> original URL that failed

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  event.preventDefault();
  let hostname = null;
  try { hostname = new URL(url).hostname; } catch {}
  callback(!!(hostname && certExceptions.has(hostname)));
});

function allContexts() {
  return [mainCtx, incognitoCtx].filter(Boolean);
}

function ctxFromEvent(e) {
  return contextsByWebContentsId.get(e.sender.id) || null;
}

// For IPC calls that originate from INSIDE a tab's own page (like the
// certificate-error warning page) rather than from the chrome window's UI
// — e.sender there is the tab's content process, not the browser window,
// so ctxFromEvent can't resolve it. We already know the exact tabId from
// the page itself, so just search both contexts for whichever one owns it.
function ctxAndViewForTab(tabId) {
  for (const ctx of allContexts()) {
    const view = ctx.views.get(tabId);
    if (view) return { ctx, view };
  }
  return { ctx: null, view: null };
}

function safeSend(ctx, channel, payload) {
  if (ctx && ctx.window && !ctx.window.isDestroyed()) {
    ctx.window.webContents.send(channel, payload);
  }
}

function sendZoom(ctx, tabId, factor) {
  safeSend(ctx, 'tab-zoom', { tabId, percent: Math.round(factor * 100) });
}

function applyStoredZoom(ctx, tabId, view) {
  const wc = view.webContents;
  if (wc.isDestroyed()) return;
  const key = hostKey(wc.getURL());
  const store = ctx.incognito ? ctx.zoomByHost : zoomByHost;
  const factor = (key && store[key]) || 1;
  wc.setZoomFactor(factor);
  sendZoom(ctx, tabId, factor);
}

// dir: 1 = zoom in, -1 = zoom out, 0 = reset to 100%
function changeZoom(ctx, dir) {
  const view = ctx.views.get(ctx.activeTabId);
  if (!view || view.webContents.isDestroyed()) return;
  const wc = view.webContents;
  let next = 1;
  if (dir !== 0) {
    const cur = wc.getZoomFactor();
    let idx = 0, bestDiff = Infinity;
    ZOOM_STEPS.forEach((step, i) => { const d = Math.abs(step - cur); if (d < bestDiff) { bestDiff = d; idx = i; } });
    next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + dir))];
  }
  wc.setZoomFactor(next);
  const key = hostKey(wc.getURL());
  if (key) {
    const store = ctx.incognito ? ctx.zoomByHost : zoomByHost;
    if (next === 1) delete store[key]; else store[key] = next;
    if (!ctx.incognito) writeJson(zoomFile, zoomByHost);
  }
  sendZoom(ctx, ctx.activeTabId, next);
}

function sendAudio(ctx, tabId, view) {
  if (view.webContents.isDestroyed()) return;
  safeSend(ctx, 'tab-audio', {
    tabId,
    audible: view.webContents.isCurrentlyAudible(),
    muted: view.webContents.isAudioMuted()
  });
}

function reopenClosedTab(ctx) {
  const url = ctx.closedTabs.pop();
  if (url) createTabAndSwitch(ctx, url);
}

async function savePageAs(ctx, wc) {
  const name = (wc.getTitle() || 'page').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'page';
  const result = await dialog.showSaveDialog(ctx.window, {
    defaultPath: path.join(app.getPath('downloads'), name + '.html'),
    filters: [
      { name: 'Web page, complete', extensions: ['html'] },
      { name: 'Single file (MHTML)', extensions: ['mhtml'] }
    ]
  });
  if (result.canceled || !result.filePath || wc.isDestroyed()) return;
  const type = /\.mhtml$/i.test(result.filePath) ? 'MHTML' : 'HTMLComplete';
  try { await wc.savePage(result.filePath, type); }
  catch (err) { console.error('Save page failed:', err); }
}

function runPageAction(ctx, action) {
  const view = ctx && ctx.views.get(ctx.activeTabId);
  if (!view || view.webContents.isDestroyed()) return;
  const wc = view.webContents;
  const url = wc.getURL();
  if (action === 'devtools') {
    if (view._dtView) { try { wc.closeDevTools(); } catch {} closeDevTools(ctx, view); }
    else openDevTools(ctx, view);
  } else if (action === 'print') {
    wc.print({ printBackground: true });
  } else if (action === 'save' && !isInternalUrl(url)) {
    savePageAs(ctx, wc);
  } else if (action === 'source' && /^https?:/i.test(url)) {
    createTabAndSwitch(ctx, 'view-source:' + url);
  } else if (action === 'reader' && !isInternalUrl(url)) {
    wc.executeJavaScript(READER_SCRIPT).catch(() => {});
  }
}

function setBoundsIfChanged(view, b) {
  const o = view._lastBounds;
  if (o && o.x === b.x && o.y === b.y && o.width === b.width && o.height === b.height) return;
  view._lastBounds = b;
  view.setBounds(b);
}

// ---- Developer tools docked on the RIGHT ----
// Electron can't dock DevTools beside a BrowserView by itself, so the
// DevTools are rendered into a second view that sits next to the page.
const DEVTOOLS_MIN_W = 340;
function applyBounds(view, b) {
  const dt = view._dtView;
  const live = dt && !dt.webContents.isDestroyed();
  if (live && b.width > 0) {
    const dtW = Math.max(160, Math.min(b.width - 200, Math.max(DEVTOOLS_MIN_W, Math.round(b.width * 0.42))));
    setBoundsIfChanged(view, { x: b.x, y: b.y, width: b.width - dtW, height: b.height });
    setBoundsIfChanged(dt, { x: b.x + b.width - dtW, y: b.y, width: dtW, height: b.height });
  } else {
    if (live) setBoundsIfChanged(dt, { x: 0, y: 0, width: 0, height: 0 });
    setBoundsIfChanged(view, b);
  }
}
function closeDevTools(ctx, view) {
  const dt = view._dtView;
  if (!dt) return;
  view._dtView = null;
  if (ctx.window && !ctx.window.isDestroyed()) { try { ctx.window.removeBrowserView(dt); } catch {} }
  if (!dt.webContents.isDestroyed()) dt.webContents.destroy();
  resizeActiveView(ctx);
}
function openDevTools(ctx, view, inspectAt) {
  const wc = view.webContents;
  if (wc.isDestroyed() || !ctx.window || ctx.window.isDestroyed()) return;
  if (!view._dtView) {
    const dt = new BrowserView({ webPreferences: { contextIsolation: true } });
    dt.setBackgroundColor('#1f1f23');
    view._dtView = dt;
    wc.setDevToolsWebContents(dt.webContents);
    wc.once('devtools-closed', () => closeDevTools(ctx, view));
    wc.openDevTools({ mode: 'detach' });
    if (ctx.views.get(ctx.activeTabId) === view) {
      ctx.window.addBrowserView(dt);
      resizeActiveView(ctx);
      keepPopupOnTop(ctx);
    }
  }
  if (inspectAt) wc.inspectElement(inspectAt.x, inspectAt.y);
}

function resizeActiveView(ctx) {
  if (!ctx || !ctx.activeTabId || !ctx.window || ctx.window.isDestroyed()) return;
  const view = ctx.views.get(ctx.activeTabId);
  if (!view) return;
  if (ctx.viewHiddenForPanel) {
    applyBounds(view, { x: 0, y: 0, width: 0, height: 0 });
    return;
  }
  const [w, h] = ctx.window.getContentSize();
  if (ctx.htmlFullscreen) {
    // Cover the entire window — the BrowserView already paints above our
    // own chrome UI, so expanding it to full size is enough to hide the
    // toolbar/tabs without needing to touch that DOM at all.
    applyBounds(view, { x: 0, y: 0, width: 0, height: 0 }); // hide DevTools while a video is fullscreen
    setBoundsIfChanged(view, { x: 0, y: 0, width: w, height: h });
    return;
  }
  const findOffset = ctx.findBarVisible ? FIND_BAR_HEIGHT : 0;
  const sw = Math.min(ctx.sidebarWidth || 0, Math.max(0, w - 200));
  applyBounds(view, { x: sw, y: TOOLBAR_HEIGHT + findOffset, width: w - sw, height: h - TOOLBAR_HEIGHT - findOffset });
}

function sendState(ctx) {
  if (!ctx || !ctx.window || ctx.window.isDestroyed()) return;
  const view = ctx.views.get(ctx.activeTabId);
  let url = view ? view.webContents.getURL() : '';
  if (/\/chrome\/(cert-error|net-error)\.html/i.test(url)) url = pendingCertRetry.get(ctx.activeTabId) || '';
  const canGoBack = view ? view.webContents.navigationHistory.canGoBack() : false;
  const canGoForward = view ? view.webContents.navigationHistory.canGoForward() : false;
  const loading = view ? view.webContents.isLoading() : false;
  safeSend(ctx, 'nav-state', { tabId: ctx.activeTabId, url, canGoBack, canGoForward, loading });
}

function attachShortcuts(webContents, ctx) {
  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      if (ctx.window && !ctx.window.isDestroyed()) ctx.window.setFullScreen(!ctx.window.isFullScreen());
      event.preventDefault();
      return;
    }
    if (input.key === 'F12') {
      runPageAction(ctx, 'devtools');
      event.preventDefault();
      return;
    }
    // Ctrl+Alt is how Windows reports AltGr, which many keyboard layouts (including
    // Bosnian and Croatian) use to type characters like { } [ ] — never treat it as a shortcut.
    if (!input.control || input.alt) return;
    const key = input.key.toLowerCase();
    const shift = input.shift;

    if (key === '=' || key === '+') {
      changeZoom(ctx, 1);
      event.preventDefault();
    } else if (key === '-' || key === '_') {
      changeZoom(ctx, -1);
      event.preventDefault();
    } else if (key === '0') {
      changeZoom(ctx, 0);
      event.preventDefault();
    } else if (key === 't' && shift) {
      reopenClosedTab(ctx);
      event.preventDefault();
    } else if (key === 'p' && !shift) {
      runPageAction(ctx, 'print');
      event.preventDefault();
    } else if (key === 's' && !shift) {
      runPageAction(ctx, 'save');
      event.preventDefault();
    } else if (key === 'u' && !shift) {
      runPageAction(ctx, 'source');
      event.preventDefault();
    } else if (key === 'i' && shift) {
      runPageAction(ctx, 'devtools');
      event.preventDefault();
    } else if (key === 'r' && shift) {
      runPageAction(ctx, 'reader');
      event.preventDefault();
    } else if (key === 't' && !shift) {
      safeSend(ctx, 'shortcut', 'new-tab');
      event.preventDefault();
    } else if (key === 'w' && !shift) {
      safeSend(ctx, 'shortcut', 'close-tab');
      event.preventDefault();
    } else if (key === 'l' && !shift) {
      safeSend(ctx, 'shortcut', 'focus-address-bar');
      event.preventDefault();
    } else if (key === 'f' && !shift) {
      safeSend(ctx, 'shortcut', 'toggle-find');
      event.preventDefault();
    } else if (key === 'n' && shift) {
      openIncognitoWindow();
      event.preventDefault();
    } else if (key === 'tab' && !shift) {
      safeSend(ctx, 'shortcut', 'next-tab');
      event.preventDefault();
    } else if (key === 'tab' && shift) {
      safeSend(ctx, 'shortcut', 'prev-tab');
      event.preventDefault();
    } else if (key === 'r' && !shift) {
      safeSend(ctx, 'shortcut', 'reload');
      event.preventDefault();
    }
  });
}

function createBrowserWindow(ctx) {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: ctx.incognito ? 'Omcomium Browser (Incognito)' : 'Omcomium Browser',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    backgroundColor: ctx.incognito ? '#0b0814' : '#080b14',
    autoHideMenuBar: true,
    // Brave-style: no separate Windows title bar. The tab strip is the title
    // bar, and the OS draws only the minimize/maximize/close buttons over it.
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#eef1fa',
      height: 40
    },
    show: false
  });
  // The default File/Edit/View menu bar isn't part of the design.
  win.removeMenu();
  win.setMenuBarVisibility(false);
  ctx.window = win;
  const winWebContentsId = win.webContents.id;
  contextsByWebContentsId.set(winWebContentsId, ctx);

  win.loadFile(path.join(__dirname, 'chrome', 'index.html'), ctx.incognito ? { search: 'incognito=1' } : undefined);
  // Open filling the whole screen. maximize() keeps the tab strip and the
  // window buttons; F11 switches to true full screen.
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.on('resize', () => { resizeActiveView(ctx); layoutPopup(ctx); });
  // setFullScreen(true) is a request to the OS window manager, not an
  // instant change — resizing immediately after requesting it can grab
  // the window's still-old (non-fullscreen) dimensions. These events fire
  // once the transition has actually completed, so the resize is correct.
  win.on('enter-full-screen', () => resizeActiveView(ctx));
  win.on('leave-full-screen', () => resizeActiveView(ctx));

  win.on('closed', () => {
    clearTimeout(ctx.popupTimer);
    for (const v of ctx.views.values()) { try { if (v._dtView && !v._dtView.webContents.isDestroyed()) v._dtView.webContents.destroy(); } catch {} }
    try { if (ctx.popupView && !ctx.popupView.webContents.isDestroyed()) ctx.popupView.webContents.destroy(); } catch {}
    for (const view of ctx.views.values()) {
      try {
        // By the time a window finishes closing, Electron may have already
        // torn down BrowserViews that belonged to it — destroying an
        // already-destroyed webContents throws, so check first.
        if (!view.webContents.isDestroyed()) view.webContents.destroy();
      } catch {}
    }
    contextsByWebContentsId.delete(winWebContentsId);
    if (ctx.incognito) {
      incognitoCtx = null;
      // The 'incognito' partition lives as long as the app does, so wipe it:
      // otherwise cookies and logins would reappear in the next Incognito window.
      const s = session.fromPartition('incognito');
      s.clearStorageData().catch(() => {});
      s.clearCache().catch(() => {});
      s.clearAuthCache().catch(() => {});
    }
  });

  attachShortcuts(win.webContents, ctx);
  return win;
}

function createTab(ctx, url = 'omcomium://newtab') {
  const tabId = `tab-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const view = new BrowserView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      plugins: true, // enables Chromium's built-in PDF viewer for .pdf files
      preload: path.join(__dirname, 'preload-page.js'),
      partition: ctx.incognito ? 'incognito' : undefined // no "persist:" prefix = in-memory only, wiped when the window closes
    }
  });
  // Paint dark (not white) until the page's first frame, so new tabs and
  // navigations don't flash white.
  view.setBackgroundColor(ctx.incognito ? '#0b0814' : '#080b14');
  view._favByOrigin = new Map();
  ctx.views.set(tabId, view);
  const webContentsId = view.webContents.id;
  view._omcomiumWebContentsId = webContentsId; // captured once, used for cleanup even after destruction
  ctx.webContentsIdToTab.set(webContentsId, tabId);
  ctx.blockedCounts.set(tabId, 0);
  attachShortcuts(view.webContents, ctx);

  view.webContents.on('did-navigate', (e, u) => {
    if (!ctx.incognito && u && !u.startsWith('data:') && !u.startsWith('omcomium://') && !u.startsWith('view-source:') && !u.startsWith('file:') && !isInternalUrl(u)) {
      history.unshift({ url: u, title: view.webContents.getTitle() || u, time: Date.now() });
      history = history.slice(0, 2000);
      writeJson(historyFile, history);
    }
    // Reloading a page does not always fire 'page-favicon-updated' again
    // (the icon is unchanged), so don't blank the tab icon: use our logo on
    // internal pages and the icon we already saw for this site otherwise.
    let fav = null;
    if (isInternalUrl(u)) fav = require('url').pathToFileURL(path.join(__dirname, 'chrome', 'assets', 'logo.png')).href;
    else { try { fav = view._favByOrigin.get(new URL(u).origin) || null; } catch {} }
    safeSend(ctx, 'tab-favicon', { tabId, favicon: fav });
    applyStoredZoom(ctx, tabId, view);
    ctx.blockedCounts.set(tabId, 0);
    safeSend(ctx, 'blocked-count', { tabId, count: 0 });
    sendState(ctx);
  });
  view.webContents.on('did-navigate-in-page', () => sendState(ctx));
  view.webContents.on('page-title-updated', (e, title) => {
    safeSend(ctx, 'tab-title', { tabId, title });
    if (!ctx.incognito && history[0] && history[0].url === view.webContents.getURL()) history[0].title = title;
  });
  view.webContents.on('page-favicon-updated', (e, favicons) => {
    if (favicons && favicons.length) {
      try { view._favByOrigin.set(new URL(view.webContents.getURL()).origin, favicons[0]); } catch {}
      safeSend(ctx, 'tab-favicon', { tabId, favicon: favicons[0] });
    }
  });
  view.webContents.on('found-in-page', (e, result) => {
    safeSend(ctx, 'find-results', {
      tabId,
      activeMatchOrdinal: result.activeMatchOrdinal,
      matches: result.matches
    });
  });
  // Ctrl + mouse wheel
  view.webContents.on('zoom-changed', (e, direction) => {
    if (ctx.activeTabId === tabId) changeZoom(ctx, direction === 'in' ? 1 : -1);
  });
  for (const ev of ['audio-state-changed', 'media-started-playing', 'media-paused']) {
    view.webContents.on(ev, () => sendAudio(ctx, tabId, view));
  }
  view.webContents.on('did-start-loading', () => sendState(ctx));
  view.webContents.on('did-stop-loading', () => sendState(ctx));
  view.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return; // don't replace the whole page over a failed subresource
    // -3 = navigation superseded/aborted (normal), -20 = blocked by our ad blocker
    if (errorCode === -3 || errorCode === -20 || errorCode === -27) return;
    if (!validatedURL || /^(file|devtools|view-source|data):/i.test(validatedURL)) return;
    let hostname = '';
    try { hostname = new URL(validatedURL).hostname; } catch {}
    const isCertError = (errorCode <= -200 && errorCode >= -220) || /CERT|SSL/i.test(errorDescription);
    if (isCertError) {
      pendingCertRetry.set(tabId, validatedURL);
      view.webContents.loadFile(path.join(__dirname, 'chrome', 'cert-error.html'), {
        query: { host: hostname, error: errorDescription, tabId }
      });
    } else {
      pendingCertRetry.set(tabId, validatedURL);
      view.webContents.loadFile(path.join(__dirname, 'chrome', 'net-error.html'), {
        query: { host: hostname, url: validatedURL, error: errorDescription, tabId }
      });
    }
  });
  view.webContents.on('render-process-gone', (event, details) => {
    // A single page crashing (or being killed for using too much memory,
    // reason 'oom') should never take down the rest of the app or other
    // tabs — reload just that one tab back to a working state.
    console.error(`Tab renderer gone (${details.reason}):`, view.webContents.getURL());
    if (!view.webContents.isDestroyed()) {
      try { view.webContents.reload(); } catch {}
    }
  });
  view.webContents.on('enter-html-full-screen', () => {
    ctx.htmlFullscreen = true;
    if (ctx.window && !ctx.window.isDestroyed()) ctx.window.setFullScreen(true);
    resizeActiveView(ctx);
  });
  view.webContents.on('leave-html-full-screen', () => {
    ctx.htmlFullscreen = false;
    if (ctx.window && !ctx.window.isDestroyed()) ctx.window.setFullScreen(false);
    resizeActiveView(ctx);
  });
  view.webContents.setWindowOpenHandler((details) => {
    // Sites open small, sized popups for OAuth sign-in (Google, Apple,
    // Microsoft, GitHub, etc.) and rely on window.opener / postMessage /
    // window.close() to tell the original page "login succeeded" once
    // that popup finishes. Forcing every window.open() into a plain tab
    // (what this used to do unconditionally) breaks that link entirely —
    // the sign-in page has no way to notify the page that opened it, so
    // it just shows an error even though the login itself worked.
    //
    // A window.open() call for a real popup always passes a "features"
    // string with explicit dimensions; a normal target="_blank" link does
    // not. That's a reliable enough signal to tell the two apart.
    const looksLikePopup = /width=\d|height=\d/i.test(details.features || '');
    if (looksLikePopup) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 500,
          height: 650,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            preload: path.join(__dirname, 'preload-page.js'),
            partition: ctx.incognito ? 'incognito' : undefined
          }
        }
      };
    }
    createTabAndSwitch(ctx, details.url);
    return { action: 'deny' };
  });

  view.webContents.on('context-menu', (event, params) => {
    const items = [];

    if (params.linkURL) {
      items.push({
        label: 'Open link in new tab',
        click: () => createTabAndSwitch(ctx, params.linkURL)
      });
      items.push({
        label: 'Open link in new window',
        click: () => {
          // Simplified: opens as a new tab in this window (a true separate
          // OS window for a plain link is a larger change — ask if wanted)
          createTabAndSwitch(ctx, params.linkURL);
        }
      });
      items.push({ type: 'separator' });
      items.push({
        label: 'Copy link address',
        click: () => clipboard.writeText(params.linkURL)
      });
      items.push({
        label: 'Save link as…',
        click: () => view.webContents.downloadURL(params.linkURL)
      });
      items.push({ type: 'separator' });
    }

    if (params.mediaType === 'image' && params.srcURL) {
      items.push({
        label: 'Open image in new tab',
        click: () => createTabAndSwitch(ctx, params.srcURL)
      });
      items.push({
        label: 'Save image as…',
        click: () => view.webContents.downloadURL(params.srcURL)
      });
      items.push({
        label: 'Copy image address',
        click: () => clipboard.writeText(params.srcURL)
      });
      items.push({ type: 'separator' });
    }

    if (params.selectionText) {
      items.push({ label: 'Copy', role: 'copy' });
      items.push({
        label: `Search ${SEARCH_ENGINES[settings.searchEngine].name} for "${params.selectionText.slice(0, 30)}${params.selectionText.length > 30 ? '…' : ''}"`,
        click: () => createTabAndSwitch(ctx, searchUrlFor(params.selectionText))
      });
      items.push({ type: 'separator' });
    }

    if (params.isEditable) {
      items.push({ label: 'Cut', role: 'cut' });
      items.push({ label: 'Copy', role: 'copy' });
      items.push({ label: 'Paste', role: 'paste' });
      items.push({ type: 'separator' });
    }

    items.push({ label: 'Back', enabled: view.webContents.navigationHistory.canGoBack(), click: () => view.webContents.navigationHistory.goBack() });
    items.push({ label: 'Forward', enabled: view.webContents.navigationHistory.canGoForward(), click: () => view.webContents.navigationHistory.goForward() });
    items.push({ label: 'Reload', click: () => view.webContents.reload() });
    items.push({ type: 'separator' });
    if (!isInternalUrl(view.webContents.getURL())) {
      items.push({ label: 'Reader view', click: () => runPageAction(ctx, 'reader') });
      items.push({ label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => runPageAction(ctx, 'print') });
      items.push({ label: 'Save page as…', accelerator: 'CmdOrCtrl+S', click: () => runPageAction(ctx, 'save') });
      if (/^https?:/i.test(view.webContents.getURL())) {
        items.push({ label: 'View page source', accelerator: 'CmdOrCtrl+U', click: () => runPageAction(ctx, 'source') });
      }
      items.push({ type: 'separator' });
    }
    items.push({ label: 'Inspect', click: () => openDevTools(ctx, view, { x: params.x, y: params.y }) });

    Menu.buildFromTemplate(items).popup({ window: ctx.window });
  });

  loadUrlIntoView(view, url, ctx);
  return tabId;
}

function loadUrlIntoView(view, url, ctx) {
  if (url === 'omcomium://extensions') {
    view.webContents.loadFile(path.join(__dirname, 'chrome', 'extensions.html'));
  } else if (url === 'omcomium://updates') {
    view.webContents.loadFile(path.join(__dirname, 'chrome', 'updates.html'));
  } else if (url === 'omcomium://newtab' || !url) {
    view.webContents.loadFile(path.join(__dirname, 'chrome', 'newtab.html'), ctx?.incognito ? { search: 'incognito=1' } : undefined);
  } else {
    let target = url;
    if (/^view-source:https?:\/\//i.test(target)) {
      view.webContents.loadURL(target);
      return;
    }
    if (!/^https?:\/\//i.test(target) && !/^[a-z]+:\/\//i.test(target)) {
      if (/^[\w-]+(\.[\w-]+)+.*$/.test(target)) {
        target = 'https://' + target;
      } else {
        target = searchUrlFor(target);
      }
    }
    view.webContents.loadURL(target);
  }
}

function createTabAndSwitch(ctx, url) {
  const tabId = createTab(ctx, url);
  switchTab(ctx, tabId);
  safeSend(ctx, 'tab-created', { tabId });
  return tabId;
}

function switchTab(ctx, tabId) {
  const view = ctx.views.get(tabId);
  if (!view || !ctx.window || ctx.window.isDestroyed()) return;
  if (ctx.htmlFullscreen) {
    ctx.htmlFullscreen = false;
    ctx.window.setFullScreen(false);
  }
  ctx.activeTabId = tabId;
  ctx.viewHiddenForPanel = false;
  ctx.window.setBrowserView(view);
  if (view._dtView && !view._dtView.webContents.isDestroyed()) ctx.window.addBrowserView(view._dtView);
  resizeActiveView(ctx);
  keepPopupOnTop(ctx);
  sendState(ctx);
  safeSend(ctx, 'blocked-count', { tabId, count: ctx.blockedCounts.get(tabId) || 0 });
  if (!view.webContents.isDestroyed()) sendZoom(ctx, tabId, view.webContents.getZoomFactor());
}

function closeTab(ctx, tabId) {
  const view = ctx.views.get(tabId);
  if (!view) return;
  if (!view.webContents.isDestroyed()) {
    const closedUrl = view.webContents.getURL();
    if (!isInternalUrl(closedUrl)) {
      ctx.closedTabs.push(closedUrl);
      if (ctx.closedTabs.length > 25) ctx.closedTabs.shift();
    }
  }
  if (ctx.activeTabId === tabId) {
    if (ctx.window && !ctx.window.isDestroyed()) {
      ctx.window.setBrowserView(null);
      if (ctx.htmlFullscreen) {
        ctx.htmlFullscreen = false;
        ctx.window.setFullScreen(false);
      }
    }
  }
  if (view._dtView) {
    try { ctx.window.removeBrowserView(view._dtView); } catch {}
    try { if (!view._dtView.webContents.isDestroyed()) view._dtView.webContents.destroy(); } catch {}
    view._dtView = null;
  }
  ctx.views.delete(tabId);
  ctx.webContentsIdToTab.delete(view._omcomiumWebContentsId);
  ctx.blockedCounts.delete(tabId);
  if (!view.webContents.isDestroyed()) view.webContents.destroy();
}

function openIncognitoWindow() {
  if (incognitoCtx && incognitoCtx.window && !incognitoCtx.window.isDestroyed()) {
    incognitoCtx.window.focus();
    return;
  }
  incognitoCtx = new Ctx(true);
  createBrowserWindow(incognitoCtx);
  // Fresh partition each time (in-memory, created on first use) — real
  // isolation, and it's gone for good once this window closes.
  setupDownloadManagerFor(session.fromPartition('incognito'));
  setupAdBlockerFor(session.fromPartition('incognito'), incognitoCtx);
  setupChromeIdentityFor(session.fromPartition('incognito'));
  const firstTab = createTab(incognitoCtx, 'omcomium://newtab');
  switchTab(incognitoCtx, firstTab);
  incognitoCtx.window.webContents.send('tab-created', { tabId: firstTab });
}

// Electron's default User-Agent string includes "Electron/x.y.z", which
// Google (and increasingly Apple, Microsoft, and others) detect and use to
// outright refuse sign-in ("This browser or app may not be secure") —
// not a bug in the sign-in flow itself, just an embedded-browser block.
// Presenting as an ordinary desktop Chrome build is the standard, widely
// used fix (the same thing Slack, Discord, and similar apps do) and
// applies to every session — normal and incognito — since both need it.
const CHROME_MAJOR = process.versions.chrome.split('.')[0];
const UA_PLATFORM = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
  : 'X11; Linux x86_64';
const CH_PLATFORM = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
app.userAgentFallback = `Mozilla/5.0 (${UA_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;

// The User-Agent string alone isn't enough: Chromium also sends "client hint"
// headers (sec-ch-ua) listing its brands, and a bare Electron build lists only
// "Chromium" — no "Google Chrome". Google's sign-in compares the two and
// rejects the mismatch ("This browser or app may not be secure"). Make the
// headers agree with the UA, in every session, normal and incognito.
function setupChromeIdentityFor(sess) {
  const brands = `"Chromium";v="${CHROME_MAJOR}", "Google Chrome";v="${CHROME_MAJOR}", "Not.A/Brand";v="24"`;
  const fullVersion = process.versions.chrome;
  const fullBrands = `"Chromium";v="${fullVersion}", "Google Chrome";v="${fullVersion}", "Not.A/Brand";v="24.0.0.0"`;
  sess.webRequest.onBeforeSendHeaders((details, callback) => {
    const h = details.requestHeaders;
    for (const k of Object.keys(h)) {
      const lk = k.toLowerCase();
      if (lk === 'sec-ch-ua' || lk === 'sec-ch-ua-full-version-list') delete h[k];
    }
    h['sec-ch-ua'] = brands;
    h['sec-ch-ua-full-version-list'] = fullBrands;
    h['sec-ch-ua-mobile'] = '?0';
    h['sec-ch-ua-platform'] = `"${CH_PLATFORM}"`;
    callback({ requestHeaders: h });
  });
}

// ---- Opening files from the OS (double-click, "Open with Omcomium", etc.) ----
// Windows and Linux pass the file path as a plain command-line argument —
// there's no special OS event for this the way macOS has 'open-file'.
function findFileArg(argv) {
  // Skip argv[0] (the exe itself) and, in dev mode, argv[1] (the "." that
  // tells Electron which app to load) — a real file path shows up after
  // those. Only treat it as something to open if it actually exists and
  // has an extension we know how to show.
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-') || arg === '.') continue;
    const ext = path.extname(arg).toLowerCase();
    if (['.html', '.htm', '.pdf'].includes(ext) && fs.existsSync(arg)) {
      return pathToFileURL(arg).href;
    }
  }
  return null;
}

if (process.platform === 'linux') { try { app.setDesktopName('omcomium.desktop'); } catch {} }
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // Another copy of Omcomium is already running — hand it whatever file
  // we were launched with (if any) via 'second-instance' below, and let
  // this second launch attempt quit immediately rather than opening a
  // separate, disconnected window.
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    const fileUrl = findFileArg(argv);
    if (mainCtx && mainCtx.window && !mainCtx.window.isDestroyed()) {
      mainCtx.window.focus();
      if (fileUrl) createTabAndSwitch(mainCtx, fileUrl);
    }
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  // Extensions (beta): normal windows only, never Incognito.
  const extensionsModule = require('./extensions');
  extensionsModule.register({
    openInTab: (sender, url) => {
      const ctx = allContexts().find(c => c.webContentsIdToTab.has(sender.id)) || mainCtx;
      createTabAndSwitch(ctx, url);
    }
  });
  extensionsModule.init({ userDataPath }).catch((e) => console.error('Extensions failed to start', e));
  mainCtx = new Ctx(false);
  createBrowserWindow(mainCtx);
  setupDownloadManagerFor(session.defaultSession);
  setupAdBlockerFor(session.defaultSession, mainCtx);
  setupChromeIdentityFor(session.defaultSession);
  const openedFileUrl = findFileArg(process.argv);
  const firstTab = createTab(mainCtx, openedFileUrl || 'omcomium://newtab');
  switchTab(mainCtx, firstTab);
  mainCtx.window.webContents.send('tab-created', { tabId: firstTab });
  require('./updater').init({
    userDataPath,
    onAvailable: (info) => { for (const c of allContexts()) safeSend(c, 'update-available', { version: info.version }); }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC handlers ----
// Every handler resolves which window (normal vs. incognito) made the call
// via ctxFromEvent(e) — this is what lets the exact same renderer.js code
// run correctly in both windows without knowing which one it's in.
ipcMain.handle('new-tab', (e, url) => {
  const ctx = ctxFromEvent(e);
  return ctx ? createTabAndSwitch(ctx, url) : null;
});
ipcMain.handle('switch-tab', (e, tabId) => {
  const ctx = ctxFromEvent(e);
  if (ctx) switchTab(ctx, tabId);
});
ipcMain.handle('close-tab', (e, tabId) => {
  const ctx = ctxFromEvent(e);
  if (!ctx) return [];
  closeTab(ctx, tabId);
  const remaining = Array.from(ctx.views.keys());
  if (remaining.length === 0 && ctx.window && !ctx.window.isDestroyed()) {
    ctx.window.close();
  }
  return remaining;
});
ipcMain.handle('navigate', (e, { tabId, url }) => {
  const ctx = ctxFromEvent(e);
  const view = ctx?.views.get(tabId);
  if (view) loadUrlIntoView(view, url, ctx);
});
ipcMain.handle('go-back', (e, tabId) => ctxFromEvent(e)?.views.get(tabId)?.webContents.navigationHistory.goBack());
ipcMain.handle('go-forward', (e, tabId) => ctxFromEvent(e)?.views.get(tabId)?.webContents.navigationHistory.goForward());
ipcMain.handle('reload', (e, tabId) => ctxFromEvent(e)?.views.get(tabId)?.webContents.reload());
ipcMain.handle('stop', (e, tabId) => ctxFromEvent(e)?.views.get(tabId)?.webContents.stop());
ipcMain.handle('get-bookmarks', () => bookmarks);
ipcMain.handle('add-bookmark', (e, { url, title }) => {
  if (!bookmarks.find(b => b.url === url)) {
    bookmarks.unshift({ url, title: title || url, time: Date.now() });
    writeJson(bookmarksFile, bookmarks);
  }
  return bookmarks;
});
ipcMain.handle('remove-bookmark', (e, url) => {
  bookmarks = bookmarks.filter(b => b.url !== url);
  writeJson(bookmarksFile, bookmarks);
  return bookmarks;
});
const isRealHistoryUrl = (h) => h && h.url && !/^file:/i.test(h.url) && !isInternalUrl(h.url);
ipcMain.handle('get-history', (e) => {
  // Older versions saved internal pages (new tab, error pages) here; hide them.
  history = history.filter(isRealHistoryUrl);
  // Incognito windows still see pre-existing history for address-bar
  // suggestions (matches real browsers) but never contribute new entries
  // to it — see the did-navigate handler in createTab.
  return history;
});
ipcMain.handle('clear-history', () => {
  history = [];
  writeJson(historyFile, history);
  return history;
});
ipcMain.handle('remove-history-item', (e, { url, time }) => {
  history = history.filter(h => !(h.url === url && h.time === time));
  writeJson(historyFile, history);
  return history;
});
ipcMain.handle('get-settings', () => settingsPayload());
ipcMain.handle('get-search-template', () => searchTemplate());
ipcMain.handle('set-search-engine', (e, id) => {
  if (!SEARCH_ENGINES[id]) return settingsPayload();
  settings.searchEngine = id;
  writeJson(settingsFile, settings);
  for (const c of allContexts()) safeSend(c, 'settings-changed', settingsPayload());
  return settingsPayload();
});
ipcMain.handle('set-tab-layout', (e, opts) => {
  if (opts && typeof opts.vertical === 'boolean') settings.verticalTabs = opts.vertical;
  if (opts && typeof opts.collapsed === 'boolean') settings.sidebarCollapsed = opts.collapsed;
  writeJson(settingsFile, settings);
  for (const c of allContexts()) safeSend(c, 'settings-changed', settingsPayload());
  return settingsPayload();
});
ipcMain.handle('set-sidebar-width', (e, w) => {
  const ctx = ctxFromEvent(e);
  if (!ctx) return;
  ctx.sidebarWidth = Math.max(0, Math.min(400, Number(w) || 0));
  resizeActiveView(ctx);
});
ipcMain.handle('reset-zoom', (e) => { const ctx = ctxFromEvent(e); if (ctx) changeZoom(ctx, 0); });
ipcMain.handle('page-action', (e, action) => runPageAction(ctxFromEvent(e), action));
ipcMain.handle('toggle-tab-mute', (e, tabId) => {
  const ctx = ctxFromEvent(e);
  const view = ctx?.views.get(tabId);
  if (!view || view.webContents.isDestroyed()) return;
  view.webContents.setAudioMuted(!view.webContents.isAudioMuted());
  sendAudio(ctx, tabId, view);
});
ipcMain.handle('show-tab-menu', (e, { tabId, pinned, canCloseOthers, canCloseRight }) => {
  const ctx = ctxFromEvent(e);
  const view = ctx?.views.get(tabId);
  if (!view || view.webContents.isDestroyed()) return;
  const wc = view.webContents;
  const send = (action) => safeSend(ctx, 'tab-menu-action', { action, tabId });
  const url = wc.getURL();
  Menu.buildFromTemplate([
    { label: 'New tab', click: () => createTabAndSwitch(ctx, 'omcomium://newtab') },
    { type: 'separator' },
    { label: 'Reload', click: () => { if (!wc.isDestroyed()) wc.reload(); } },
    { label: 'Duplicate', click: () => createTabAndSwitch(ctx, isInternalUrl(url) ? 'omcomium://newtab' : url) },
    { label: pinned ? 'Unpin tab' : 'Pin tab', click: () => send('toggle-pin') },
    { label: wc.isAudioMuted() ? 'Unmute site' : 'Mute site', click: () => {
        if (wc.isDestroyed()) return;
        wc.setAudioMuted(!wc.isAudioMuted());
        sendAudio(ctx, tabId, view);
    } },
    { type: 'separator' },
    { label: 'Close tab', click: () => send('close') },
    { label: 'Close other tabs', enabled: !!canCloseOthers, click: () => send('close-others') },
    { label: 'Close tabs to the right', enabled: !!canCloseRight, click: () => send('close-right') },
    { type: 'separator' },
    { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', enabled: ctx.closedTabs.length > 0, click: () => reopenClosedTab(ctx) }
  ]).popup({ window: ctx.window });
});
ipcMain.handle('get-current-url', (e, tabId) => ctxFromEvent(e)?.views.get(tabId)?.webContents.getURL());
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('is-incognito', (e) => !!ctxFromEvent(e)?.incognito);
ipcMain.handle('open-incognito-window', () => openIncognitoWindow());
ipcMain.handle('set-panel-open', (e, isOpen) => {
  const ctx = ctxFromEvent(e);
  if (!ctx) return;
  isOpen = !!isOpen;
  if (ctx.viewHiddenForPanel === isOpen) return; // nothing changed: don't resize (it flashes)
  ctx.viewHiddenForPanel = isOpen;
  resizeActiveView(ctx);
});
ipcMain.handle('set-find-bar-visible', (e, isVisible) => {
  const ctx = ctxFromEvent(e);
  if (!ctx) return;
  ctx.findBarVisible = isVisible;
  resizeActiveView(ctx);
  if (!isVisible) {
    ctx.views.get(ctx.activeTabId)?.webContents.stopFindInPage('clearSelection');
  }
});
ipcMain.handle('find-in-page', (e, { tabId, text, forward }) => {
  const ctx = ctxFromEvent(e);
  const view = ctx?.views.get(tabId);
  if (!view || !text) return;
  view.webContents.findInPage(text, { forward: forward !== false, findNext: false });
});
ipcMain.handle('stop-find-in-page', (e, tabId) => {
  ctxFromEvent(e)?.views.get(tabId)?.webContents.stopFindInPage('clearSelection');
});
ipcMain.handle('get-downloads', () => downloads);
ipcMain.handle('cancel-download', (e, id) => { const it = downloadItems.get(id); if (it) it.cancel(); });
const popupCtxFor = (e) => allContexts().find(c => c.popupView && !c.popupView.webContents.isDestroyed() && c.popupView.webContents.id === e.sender.id);
ipcMain.handle('popup-size', (e, h) => {
  const ctx = popupCtxFor(e); if (!ctx) return;
  ctx.popupHeight = Number(h) || ctx.popupHeight;
  layoutPopup(ctx);
});
ipcMain.handle('popup-hover', (e, hovering) => {
  const ctx = popupCtxFor(e); if (!ctx) return;
  ctx.popupHover = !!hovering;
  if (hovering) clearTimeout(ctx.popupTimer); else bumpPopupTimer(ctx, 3000);
});
ipcMain.handle('popup-close', (e) => { const ctx = popupCtxFor(e); if (ctx) hideDownloadPopup(ctx); });
ipcMain.handle('popup-show-all', (e) => {
  const ctx = popupCtxFor(e); if (!ctx) return;
  hideDownloadPopup(ctx);
  safeSend(ctx, 'open-downloads-panel');
});
ipcMain.handle('hide-download-popup', (e) => { const ctx = ctxFromEvent(e); if (ctx && ctx.popupVisible) hideDownloadPopup(ctx); });
ipcMain.handle('get-about', () => {
  let pack = 0;
  try { pack = Number(require('../package.json').omcomium.pack) || 0; } catch {}
  return { version: app.getVersion(), pack, chrome: process.versions.chrome, electron: process.versions.electron, platform: process.platform };
});
ipcMain.handle('get-shortcuts', () => shortcuts);
ipcMain.handle('add-shortcut', (e, { name, url }) => {
  let target = url.trim();
  if (!/^https?:\/\//i.test(target)) target = 'https://' + target;
  const id = `sc-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  shortcuts.push({ id, name: name.trim() || target, url: target });
  writeJson(shortcutsFile, shortcuts);
  return shortcuts;
});
ipcMain.handle('remove-shortcut', (e, id) => {
  shortcuts = shortcuts.filter(s => s.id !== id);
  writeJson(shortcutsFile, shortcuts);
  return shortcuts;
});
ipcMain.handle('open-download', (e, id) => {
  const d = downloads.find(x => x.id === id);
  if (d && d.savePath) shell.openPath(d.savePath);
});
ipcMain.handle('show-download-in-folder', (e, id) => {
  const d = downloads.find(x => x.id === id);
  if (d && d.savePath) shell.showItemInFolder(d.savePath);
});
ipcMain.handle('clear-downloads', () => {
  downloads = downloads.filter(d => d.state === 'progressing');
  return downloads;
});

// ---- Default browser ----
// Windows and modern Linux desktop environments both require the user to
// confirm a default-app change themselves — no app can silently seize that
// setting (this is an OS security boundary, not a limitation we can code
// around). What we *can* do: register Omcomium as a valid candidate (done
// at install time via the "protocols" entry in package.json's build
// config) and then jump the user straight to the right settings screen so
// confirming takes one click instead of a manual hunt through menus.
ipcMain.handle('get-default-browser-status', () => {
  try {
    const isHttp = app.isDefaultProtocolClient('http');
    const isHttps = app.isDefaultProtocolClient('https');
    return { isDefault: isHttp && isHttps };
  } catch {
    return { isDefault: false };
  }
});

ipcMain.handle('set-default-browser', async () => {
  try {
    app.setAsDefaultProtocolClient('http');
    app.setAsDefaultProtocolClient('https');
  } catch (err) {
    console.error('setAsDefaultProtocolClient failed:', err);
  }

  if (process.platform === 'win32') {
    shell.openExternal('ms-settings:defaultapps');
    return { platform: 'win32', instructions: 'Select Omcomium Browser under "Web browser" in the Settings window that just opened.' };
  }

  if (process.platform === 'linux') {
    return new Promise((resolve) => {
      execFile('xdg-settings', ['set', 'default-web-browser', 'omcomium-browser.desktop'], (err) => {
        if (err) {
          resolve({ platform: 'linux', success: false, instructions: 'Could not set automatically. Try running this in a terminal: xdg-settings set default-web-browser omcomium-browser.desktop' });
        } else {
          resolve({ platform: 'linux', success: true, instructions: 'Omcomium is now set as your default browser.' });
        }
      });
    });
  }

  return { platform: process.platform, instructions: 'Default browser switching is not supported on this platform yet.' };
});

// ---- Ad / tracker blocking controls ----
ipcMain.handle('get-adblock-enabled', () => ({ enabled: adblockEnabled }));
ipcMain.handle('set-adblock-enabled', (e, enabled) => {
  adblockEnabled = !!enabled;
  writeJson(adblockFile, { enabled: adblockEnabled });
  return { enabled: adblockEnabled };
});
ipcMain.handle('get-blocked-count', (e, tabId) => ctxFromEvent(e)?.blockedCounts.get(tabId) || 0);

ipcMain.handle('cert-error-proceed', (e, tabId) => {
  const { ctx, view } = ctxAndViewForTab(tabId);
  const url = pendingCertRetry.get(tabId);
  if (!view || !url) return;
  try {
    certExceptions.add(new URL(url).hostname);
  } catch {}
  pendingCertRetry.delete(tabId);
  loadUrlIntoView(view, url, ctx);
});
ipcMain.handle('net-error-retry', (e, tabId) => {
  const { ctx, view } = ctxAndViewForTab(tabId);
  const url = pendingCertRetry.get(tabId);
  if (!view || !url) return;
  pendingCertRetry.delete(tabId);
  loadUrlIntoView(view, url, ctx);
});
ipcMain.handle('get-tabs', (e) => {
  const ctx = ctxFromEvent(e);
  if (!ctx) return { tabs: [], activeTabId: null };
  return {
    activeTabId: ctx.activeTabId,
    tabs: Array.from(ctx.views.entries()).map(([id, v]) => ({
      id, title: v.webContents.isDestroyed() ? 'New Tab' : (v.webContents.getTitle() || 'New Tab')
    }))
  };
});
ipcMain.handle('cert-error-go-back', (e, tabId) => {
  const { ctx, view } = ctxAndViewForTab(tabId);
  pendingCertRetry.delete(tabId);
  if (!view) return;
  if (view.webContents.navigationHistory.canGoBack()) view.webContents.navigationHistory.goBack();
  else loadUrlIntoView(view, 'omcomium://newtab', ctx);
});
