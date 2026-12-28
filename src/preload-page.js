// Intentionally minimal — real websites loaded in tabs get no privileged
// APIs. The one exception: our own internal new-tab page, which needs to
// read/write the user's quick-link shortcuts. We gate this strictly on the
// page being our own local file, so no remote site can ever reach it.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

if (location.protocol === 'file:' && location.pathname.endsWith('/newtab.html')) {
  contextBridge.exposeInMainWorld('omcomiumNewTab', {
    getShortcuts: () => ipcRenderer.invoke('get-shortcuts'),
    addShortcut: (name, url) => ipcRenderer.invoke('add-shortcut', { name, url }),
    removeShortcut: (id) => ipcRenderer.invoke('remove-shortcut', id),
    getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
    getHistory: () => ipcRenderer.invoke('get-history'),
    getSearchTemplate: () => ipcRenderer.invoke('get-search-template'),
    getAbout: () => ipcRenderer.invoke('get-about')
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/download-popup.html')) {
  contextBridge.exposeInMainWorld('omcomiumDownloads', {
    list: () => ipcRenderer.invoke('get-downloads'),
    onUpdate: (cb) => ipcRenderer.on('downloads-updated', (e, d) => cb(d)),
    open: (id) => ipcRenderer.invoke('open-download', id),
    showInFolder: (id) => ipcRenderer.invoke('show-download-in-folder', id),
    cancel: (id) => ipcRenderer.invoke('cancel-download', id),
    setSize: (h) => ipcRenderer.invoke('popup-size', h),
    setHover: (b) => ipcRenderer.invoke('popup-hover', b),
    close: () => ipcRenderer.invoke('popup-close'),
    showAll: () => ipcRenderer.invoke('popup-show-all')
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/cert-error.html')) {
  contextBridge.exposeInMainWorld('omcomiumCertError', {
    proceed: (tabId) => ipcRenderer.invoke('cert-error-proceed', tabId),
    goBack: (tabId) => ipcRenderer.invoke('cert-error-go-back', tabId)
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/net-error.html')) {
  contextBridge.exposeInMainWorld('omcomiumNetError', {
    retry: (tabId) => ipcRenderer.invoke('net-error-retry', tabId),
    goBack: (tabId) => ipcRenderer.invoke('cert-error-go-back', tabId)
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/updates.html')) {
  contextBridge.exposeInMainWorld('omcomiumUpdates', {
    getState: () => ipcRenderer.invoke('upd-get-state'),
    check: () => ipcRenderer.invoke('upd-check'),
    download: () => ipcRenderer.invoke('upd-download'),
    cancel: () => ipcRenderer.invoke('upd-cancel'),
    install: () => ipcRenderer.invoke('upd-install'),
    saveSettings: (s) => ipcRenderer.invoke('upd-save-settings', s),
    clearHistory: () => ipcRenderer.invoke('upd-clear-history'),
    onProgress: (cb) => ipcRenderer.on('upd-progress', (e, d) => cb(d))
  });
}

if (location.protocol === 'file:' && location.pathname.endsWith('/extensions.html')) {
  contextBridge.exposeInMainWorld('omcomiumExtensions', {
    list: () => ipcRenderer.invoke('ext-list'),
    add: () => ipcRenderer.invoke('ext-add'),
    toggle: (key) => ipcRenderer.invoke('ext-toggle', key),
    remove: (key) => ipcRenderer.invoke('ext-remove', key),
    open: (key, which) => ipcRenderer.invoke('ext-open', key, which)
  });
}

// Make the page-visible browser identity (navigator.userAgentData) agree with
// the User-Agent and sec-ch-ua headers set in main.js — see the comment on
// setupChromeIdentityFor there. Runs in the page's own world, before the
// page's scripts, and only for real websites (never our internal pages).
if (location.protocol === 'http:' || location.protocol === 'https:') {
  const full = process.versions.chrome;
  const major = full.split('.')[0];
  webFrame.executeJavaScript(`(() => {
    try {
      const brands = [
        { brand: 'Chromium', version: '${major}' },
        { brand: 'Google Chrome', version: '${major}' },
        { brand: 'Not.A/Brand', version: '24' }
      ];
      const fullList = [
        { brand: 'Chromium', version: '${full}' },
        { brand: 'Google Chrome', version: '${full}' },
        { brand: 'Not.A/Brand', version: '24.0.0.0' }
      ];
      const uad = navigator.userAgentData;
      if (uad) {
        const proto = Object.getPrototypeOf(uad);
        Object.defineProperty(proto, 'brands', { get() { return brands; }, configurable: true });
        const origHigh = proto.getHighEntropyValues;
        proto.getHighEntropyValues = function (hints) {
          return origHigh.call(this, hints).then((v) => {
            v.brands = brands;
            if ('fullVersionList' in v) v.fullVersionList = fullList;
            return v;
          });
        };
        proto.toJSON = function () { return { brands, mobile: false, platform: this.platform }; };
      }
      if (!window.chrome) window.chrome = {};
      const c = window.chrome;
      const t0 = Date.now() / 1000;
      if (!c.app) c.app = { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }, getDetails() { return null; }, getIsInstalled() { return false; }, runningState() { return 'cannot_run'; } };
      if (!c.loadTimes) c.loadTimes = function () { return { requestTime: t0, startLoadTime: t0, commitLoadTime: t0, finishDocumentLoadTime: 0, finishLoadTime: 0, firstPaintTime: 0, firstPaintAfterLoadTime: 0, navigationType: 'Other', wasFetchedViaSpdy: true, wasNpnNegotiated: true, npnNegotiatedProtocol: 'h2', wasAlternateProtocolAvailable: false, connectionInfo: 'h2' }; };
      if (!c.csi) c.csi = function () { return { startE: Math.round(t0 * 1000), onloadT: Date.now(), pageT: 1000, tran: 15 }; };
    } catch (e) {}
  })();`);
}
