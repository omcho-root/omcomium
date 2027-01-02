const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browserAPI', {
  newTab: (url) => ipcRenderer.invoke('new-tab', url),
  getTabs: () => ipcRenderer.invoke('get-tabs'),
  setTabLayout: (opts) => ipcRenderer.invoke('set-tab-layout', opts),
  setSidebarWidth: (w) => ipcRenderer.invoke('set-sidebar-width', w),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  onUpdateAvailable: (cb) => ipcRenderer.on('update-available', (e, data) => cb(data)),
  switchTab: (tabId) => ipcRenderer.invoke('switch-tab', tabId),
  closeTab: (tabId) => ipcRenderer.invoke('close-tab', tabId),
  navigate: (tabId, url) => ipcRenderer.invoke('navigate', { tabId, url }),
  goBack: (tabId) => ipcRenderer.invoke('go-back', tabId),
  goForward: (tabId) => ipcRenderer.invoke('go-forward', tabId),
  reload: (tabId) => ipcRenderer.invoke('reload', tabId),
  stop: (tabId) => ipcRenderer.invoke('stop', tabId),
  getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
  addBookmark: (url, title) => ipcRenderer.invoke('add-bookmark', { url, title }),
  removeBookmark: (url) => ipcRenderer.invoke('remove-bookmark', url),
  getHistory: () => ipcRenderer.invoke('get-history'),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  getCurrentUrl: (tabId) => ipcRenderer.invoke('get-current-url', tabId),
  removeHistoryItem: (url, time) => ipcRenderer.invoke('remove-history-item', { url, time }),

  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSearchEngine: (id) => ipcRenderer.invoke('set-search-engine', id),
  onSettingsChanged: (cb) => ipcRenderer.on('settings-changed', (e, data) => cb(data)),

  resetZoom: () => ipcRenderer.invoke('reset-zoom'),
  onTabZoom: (cb) => ipcRenderer.on('tab-zoom', (e, data) => cb(data)),
  onTabAudio: (cb) => ipcRenderer.on('tab-audio', (e, data) => cb(data)),
  toggleTabMute: (tabId) => ipcRenderer.invoke('toggle-tab-mute', tabId),
  showTabMenu: (info) => ipcRenderer.invoke('show-tab-menu', info),
  onTabMenuAction: (cb) => ipcRenderer.on('tab-menu-action', (e, data) => cb(data)),
  pageAction: (action) => ipcRenderer.invoke('page-action', action),

  onNavState: (cb) => ipcRenderer.on('nav-state', (e, data) => cb(data)),
  onTabCreated: (cb) => ipcRenderer.on('tab-created', (e, data) => cb(data)),
  onTabTitle: (cb) => ipcRenderer.on('tab-title', (e, data) => cb(data)),
  onTabFavicon: (cb) => ipcRenderer.on('tab-favicon', (e, data) => cb(data)),

  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  isIncognito: () => ipcRenderer.invoke('is-incognito'),
  openIncognitoWindow: () => ipcRenderer.invoke('open-incognito-window'),
  setPanelOpen: (isOpen) => ipcRenderer.invoke('set-panel-open', isOpen),

  hideDownloadPopup: () => ipcRenderer.invoke('hide-download-popup'),
  onOpenDownloadsPanel: (cb) => ipcRenderer.on('open-downloads-panel', () => cb()),
  getDownloads: () => ipcRenderer.invoke('get-downloads'),
  openDownload: (id) => ipcRenderer.invoke('open-download', id),
  showDownloadInFolder: (id) => ipcRenderer.invoke('show-download-in-folder', id),
  clearDownloads: () => ipcRenderer.invoke('clear-downloads'),
  onDownloadsUpdated: (cb) => ipcRenderer.on('downloads-updated', (e, data) => cb(data)),

  getDefaultBrowserStatus: () => ipcRenderer.invoke('get-default-browser-status'),
  setDefaultBrowser: () => ipcRenderer.invoke('set-default-browser'),

  onShortcut: (cb) => ipcRenderer.on('shortcut', (e, action) => cb(action)),

  setFindBarVisible: (isVisible) => ipcRenderer.invoke('set-find-bar-visible', isVisible),
  findInPage: (tabId, text, forward) => ipcRenderer.invoke('find-in-page', { tabId, text, forward }),
  stopFindInPage: (tabId) => ipcRenderer.invoke('stop-find-in-page', tabId),
  onFindResults: (cb) => ipcRenderer.on('find-results', (e, data) => cb(data)),

  getAdblockEnabled: () => ipcRenderer.invoke('get-adblock-enabled'),
  setAdblockEnabled: (enabled) => ipcRenderer.invoke('set-adblock-enabled', enabled),
  getBlockedCount: (tabId) => ipcRenderer.invoke('get-blocked-count', tabId),
  onBlockedCount: (cb) => ipcRenderer.on('blocked-count', (e, data) => cb(data))
});
