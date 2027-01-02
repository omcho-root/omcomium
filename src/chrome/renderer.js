const tabsEl = document.getElementById('tabs');
// Only tell the main process when the panel state really changes: each call
// resizes the page view, and doing that on every keystroke makes it flash.
const _setPanelOpen = window.browserAPI.setPanelOpen.bind(window.browserAPI);
let _panelOpenSent = null;
window.browserAPI.setPanelOpen = (open) => {
  open = !!open;
  if (_panelOpenSent === open) return Promise.resolve();
  _panelOpenSent = open;
  return _setPanelOpen(open);
};
const urlInput = document.getElementById('url-input');
const backBtn = document.getElementById('back');
const forwardBtn = document.getElementById('forward');
const reloadBtn = document.getElementById('reload');
const bookmarkBtn = document.getElementById('bookmark-btn');
const panel = document.getElementById('panel');
const bookmarksToggle = document.getElementById('bookmarks-toggle');
const historyToggle = document.getElementById('history-toggle');
const newTabBtn = document.getElementById('new-tab');
const downloadsToggle = document.getElementById('downloads-toggle');
const suggestionsEl = document.getElementById('suggestions');
const adblockToggle = document.getElementById('adblock-toggle');
const adblockBadge = document.getElementById('adblock-badge');
const findBar = document.getElementById('find-bar');
const findInput = document.getElementById('find-input');
const findCount = document.getElementById('find-count');
const zoomChip = document.getElementById('zoom-chip');

const IS_INCOGNITO = new URLSearchParams(location.search).get('incognito') === '1';
if (IS_INCOGNITO) document.body.classList.add('incognito');

let tabs = []; // { id, title, favicon }
let activeTabId = null;
let currentBookmarks = [];
let isLoading = false;
let currentDownloads = [];
let currentSettings = { searchEngine: 'google', searchTemplate: 'https://www.google.com/search?q=%s', engines: [] };
const SEARCH_HOSTS = [['google.', 'Google'], ['duckduckgo.com', 'DuckDuckGo'], ['bing.com', 'Bing'], ['search.brave.com', 'Brave Search']];

function searchUrl(query) { return currentSettings.searchTemplate.replace('%s', () => encodeURIComponent(query)); }

function formatBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatSpeed(bytesPerSecond) {
  if (!bytesPerSecond || bytesPerSecond <= 0) return '';
  return formatBytes(bytesPerSecond) + '/s';
}

const GLOBE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.6 3.4 5.4 3.4 8.5s-1 5.9-3.4 8.5c-2.4-2.6-3.4-5.4-3.4-8.5s1-5.9 3.4-8.5z"/></svg>';
const AUDIO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>';
const MUTED_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';

let dragState = null;      // set while a tab is being dragged
let renderDeferred = false; // a render was requested mid-drag

// The tab strip is updated in place (keyed by tab id) instead of being rebuilt.
// Rebuilding made every tab replay its entrance animation on each title,
// favicon or loading update, which looked like constant flicker.
const tabEls = new Map();
let lastScrolledTab = null;

function faviconHtml(tab) {
  return tab.favicon
    ? `<img class="tab-favicon" src="${escapeHtml(tab.favicon)}" onerror="this.style.display='none'" />`
    : `<span class="tab-favicon tab-favicon-fallback">${GLOBE_SVG}</span>`;
}

function buildTabEl(tab) {
  const el = document.createElement('div');
  el.className = 'tab enter';
  el.dataset.id = tab.id;
  el.innerHTML = `<span class="tab-icon-slot"></span><span class="tab-title"></span><span class="tab-close">✕</span>`;
  el.addEventListener('animationend', (e) => { if (e.animationName === 'tab-in') el.classList.remove('enter'); });
  el.addEventListener('pointerdown', (e) => onTabPointerDown(e, tab.id, el));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); openTabMenu(tab.id); });
  el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTabAnimated(tab.id); } });
  const closeEl = el.querySelector('.tab-close');
  closeEl.addEventListener('pointerdown', (e) => e.stopPropagation());
  closeEl.onclick = (e) => { e.stopPropagation(); closeTabAnimated(tab.id); };
  return el;
}

function patchTabEl(el, tab) {
  el.classList.toggle('active', tab.id === activeTabId);
  el.classList.toggle('pinned', !!tab.pinned);
  const title = tab.title || 'New Tab';
  if (el._title !== title) {
    el._title = title;
    el.title = title;
    el.querySelector('.tab-title').textContent = title;
  }
  const favKey = tab.favicon || '';
  if (el._fav !== favKey) {
    el._fav = favKey;
    const tpl = document.createElement('template');
    tpl.innerHTML = faviconHtml(tab);
    el.firstElementChild.replaceWith(tpl.content.firstElementChild); // the icon is always the first child
  }
  const audioKey = (tab.audible ? 'a' : '') + (tab.muted ? 'm' : '');
  if (el._audio !== audioKey) {
    el._audio = audioKey;
    const old = el.querySelector('.tab-audio');
    if (old) old.remove();
    if (audioKey) {
      const a = document.createElement('span');
      a.className = 'tab-audio' + (tab.muted ? ' muted' : '');
      a.title = tab.muted ? 'Unmute site' : 'Mute site';
      a.innerHTML = tab.muted ? MUTED_SVG : AUDIO_SVG;
      a.addEventListener('pointerdown', (e) => e.stopPropagation());
      a.onclick = (e) => { e.stopPropagation(); window.browserAPI.toggleTabMute(tab.id); };
      el.insertBefore(a, el.querySelector('.tab-close'));
    }
  }
}

function renderTabs() {
  if (dragState) { renderDeferred = true; return; }
  const seen = new Set();
  let prev = null;
  tabs.forEach(tab => {
    let el = tabEls.get(tab.id);
    if (!el) { el = buildTabEl(tab); tabEls.set(tab.id, el); }
    patchTabEl(el, tab);
    seen.add(tab.id);
    const expected = prev ? prev.nextElementSibling : tabsEl.firstElementChild;
    if (el !== expected) tabsEl.insertBefore(el, expected);
    prev = el;
  });
  for (const [id, el] of Array.from(tabEls)) {
    if (!seen.has(id)) { el.remove(); tabEls.delete(id); }
  }
  if (lastScrolledTab !== activeTabId) {
    lastScrolledTab = activeTabId;
    const activeEl = tabEls.get(activeTabId);
    if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
}

function escapeHtml(s) {
  return (s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function switchTab(tabId) {
  activeTabId = tabId;
  await window.browserAPI.switchTab(tabId);
  renderTabs();
}

// Switch without rebuilding the tab strip — used on mouse-down so a drag that
// starts on the same press isn't interrupted by a re-render.
function activateTabFast(tabId) {
  activeTabId = tabId;
  tabsEl.querySelectorAll('.tab').forEach(el => el.classList.toggle('active', el.dataset.id === tabId));
  window.browserAPI.switchTab(tabId);
}

function closeTabAnimated(tabId) {
  const el = tabsEl.querySelector(`.tab[data-id="${tabId}"]`);
  if (el) el.classList.add('closing');
  setTimeout(() => closeTab(tabId), el ? 110 : 0);
}

async function closeTab(tabId) {
  const idx = tabs.findIndex(t => t.id === tabId);
  const wasActive = activeTabId === tabId;
  const remaining = await window.browserAPI.closeTab(tabId);
  tabs = tabs.filter(t => t.id !== tabId);
  if (remaining.length === 0) {
    // Last tab closed — the main process closes the window itself.
    // Nothing left to render in the renderer.
    return;
  }
  if (wasActive) {
    // Like other browsers: the tab that slides into the closed tab's place
    // (to its right), or the one to its left if it was the last.
    const next = tabs[idx] || tabs[idx - 1] || tabs[tabs.length - 1];
    if (next) { await switchTab(next.id); return; }
  }
  renderTabs();
}

async function closeMany(ids, keepId) {
  for (const id of ids) await window.browserAPI.closeTab(id);
  tabs = tabs.filter(t => !ids.includes(t.id));
  if (!tabs.find(t => t.id === activeTabId)) await switchTab(keepId);
  else renderTabs();
}

function togglePin(tabId) {
  const i = tabs.findIndex(t => t.id === tabId);
  if (i < 0) return;
  const [tab] = tabs.splice(i, 1);
  tab.pinned = !tab.pinned;
  const pinnedCount = tabs.filter(t => t.pinned).length;
  tabs.splice(pinnedCount, 0, tab); // end of the pinned group / start of the rest
  renderTabs();
}

function openTabMenu(tabId) {
  const i = tabs.findIndex(t => t.id === tabId);
  if (i < 0) return;
  window.browserAPI.showTabMenu({
    tabId,
    pinned: !!tabs[i].pinned,
    canCloseOthers: tabs.some(t => t.id !== tabId && !t.pinned),
    canCloseRight: tabs.slice(i + 1).some(t => !t.pinned)
  });
}

window.browserAPI.onTabMenuAction(({ action, tabId }) => {
  const i = tabs.findIndex(t => t.id === tabId);
  if (i < 0) return;
  if (action === 'toggle-pin') togglePin(tabId);
  else if (action === 'close') closeTabAnimated(tabId);
  else if (action === 'close-others') closeMany(tabs.filter(t => t.id !== tabId && !t.pinned).map(t => t.id), tabId);
  else if (action === 'close-right') closeMany(tabs.slice(i + 1).filter(t => !t.pinned).map(t => t.id), tabId);
});

window.browserAPI.onTabAudio(({ tabId, audible, muted }) => {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab || (tab.audible === audible && tab.muted === muted)) return;
  tab.audible = audible;
  tab.muted = muted;
  renderTabs();
});

// ---- Drag to reorder ----
function onTabPointerDown(e, tabId, el) {
  if (e.button !== 0) return;
  if (tabId !== activeTabId) activateTabFast(tabId);
  const vert = document.body.classList.contains('vtabs');
  const startX = vert ? e.clientY : e.clientX;   // 'X' = position along the tab strip's axis
  let started = false;
  try { el.setPointerCapture(e.pointerId); } catch {}

  const onMove = (ev) => {
    if (!started) {
      if (Math.abs((vert ? ev.clientY : ev.clientX) - startX) < 6) return;
      started = true;
      beginTabDrag(tabId, el, startX, vert);
    }
    updateTabDrag(vert ? ev.clientY : ev.clientX);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (started) endTabDrag();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function beginTabDrag(tabId, el, startX, vert) {
  const els = Array.from(tabsEl.querySelectorAll('.tab'));
  const rects = els.map(x => x.getBoundingClientRect());
  const fromIdx = els.indexOf(el);
  dragState = { tabId, el, els, rects, fromIdx, toIdx: fromIdx, startX, vert, slot: vert ? rects[fromIdx].height + 3 : rects[fromIdx].width + 4 };
  el.classList.add('dragging');
  tabsEl.classList.add('is-dragging');
}

function updateTabDrag(clientPos) {
  const d = dragState;
  if (!d) return;
  const P = d.vert ? 'top' : 'left', S = d.vert ? 'height' : 'width', T = d.vert ? 'translateY' : 'translateX';
  const pinnedCount = tabs.filter(t => t.pinned).length;
  const isPinned = !!tabs[d.fromIdx].pinned;
  const minIdx = isPinned ? 0 : pinnedCount;
  const maxIdx = isPinned ? pinnedCount - 1 : tabs.length - 1;
  const base = d.rects[d.fromIdx];
  let dx = clientPos - d.startX;
  dx = Math.max(d.rects[minIdx][P] - base[P], Math.min(d.rects[maxIdx][P] - base[P], dx));
  d.el.style.transform = `${T}(${dx}px)`;

  const center = base[P] + base[S] / 2 + dx;
  let to = d.fromIdx;
  for (let i = minIdx; i <= maxIdx; i++) {
    const mid = d.rects[i][P] + d.rects[i][S] / 2;
    if (i < d.fromIdx && center < mid) to = Math.min(to, i);
    if (i > d.fromIdx && center > mid) to = Math.max(to, i);
  }
  d.toIdx = to;
  d.els.forEach((x, i) => {
    if (i === d.fromIdx) return;
    let shift = 0;
    if (d.fromIdx < to && i > d.fromIdx && i <= to) shift = -d.slot;
    else if (d.fromIdx > to && i >= to && i < d.fromIdx) shift = d.slot;
    x.style.transform = shift ? `${T}(${shift}px)` : '';
  });
}

function endTabDrag() {
  const d = dragState;
  dragState = null;
  tabsEl.classList.remove('is-dragging');
  // Tabs are reused between renders now, so undo the drag's inline offsets.
  if (d) d.els.forEach(x => { x.style.transform = ''; x.classList.remove('dragging'); });
  if (d && d.toIdx !== d.fromIdx) {
    const [moved] = tabs.splice(d.fromIdx, 1);
    tabs.splice(d.toIdx, 0, moved);
  }
  renderDeferred = false;
  renderTabs();
}

async function newTab(url) {
  // Defensive: whatever called this, make sure nothing is still forcing
  // the BrowserView to zero size (a leftover open panel or suggestions
  // dropdown), or the new tab will render invisible/"stuck".
  hidePanel();
  closeSuggestions();
  window.browserAPI.setPanelOpen(false);

  const tabId = await window.browserAPI.newTab(url || 'omcomium://newtab');
  // Ensure the renderer's own state reflects the switch immediately —
  // don't rely solely on the async 'tab-created' event arriving first.
  if (tabId && !tabs.find(t => t.id === tabId)) {
    tabs.push({ id: tabId, title: 'New Tab', favicon: null });
  }
  activeTabId = tabId;
  renderTabs();
  return tabId;
}

newTabBtn.onclick = () => newTab();

function cycleTab(direction) {
  if (tabs.length < 2) return;
  const idx = tabs.findIndex(t => t.id === activeTabId);
  if (idx === -1) return;
  const nextIdx = (idx + direction + tabs.length) % tabs.length;
  switchTab(tabs[nextIdx].id);
}

// ---- Find in page ----
let findBarOpen = false;

function toggleFindBar(forceOpen) {
  const shouldOpen = forceOpen !== undefined ? forceOpen : !findBarOpen;
  if (shouldOpen === findBarOpen) {
    if (shouldOpen) findInput.focus();
    return;
  }
  findBarOpen = shouldOpen;
  findBar.classList.toggle('show', findBarOpen);
  window.browserAPI.setFindBarVisible(findBarOpen);
  if (findBarOpen) {
    if (isPanelOpen()) hidePanel();
    findInput.value = '';
    findCount.textContent = '';
    findInput.focus();
  } else {
    window.browserAPI.stopFindInPage(activeTabId);
  }
}

findInput.addEventListener('input', () => {
  const text = findInput.value;
  if (!text) {
    window.browserAPI.stopFindInPage(activeTabId);
    findCount.textContent = '';
    return;
  }
  window.browserAPI.findInPage(activeTabId, text, true);
});

findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    window.browserAPI.findInPage(activeTabId, findInput.value, !e.shiftKey);
  } else if (e.key === 'Escape') {
    toggleFindBar(false);
  }
});

document.getElementById('find-prev').onclick = () => window.browserAPI.findInPage(activeTabId, findInput.value, false);
document.getElementById('find-next').onclick = () => window.browserAPI.findInPage(activeTabId, findInput.value, true);
document.getElementById('find-close').onclick = () => toggleFindBar(false);

window.browserAPI.onFindResults(({ tabId, activeMatchOrdinal, matches }) => {
  if (tabId !== activeTabId) return;
  findCount.textContent = matches > 0 ? `${activeMatchOrdinal}/${matches}` : (findInput.value ? '0/0' : '');
});

// ---- Keyboard shortcuts (dispatched from main process) ----
window.browserAPI.onShortcut((action) => {
  if (action === 'new-tab') {
    newTab();
  } else if (action === 'close-tab') {
    if (activeTabId) closeTab(activeTabId);
  } else if (action === 'focus-address-bar') {
    urlInput.focus();
    urlInput.select();
  } else if (action === 'toggle-find') {
    toggleFindBar();
  } else if (action === 'next-tab') {
    cycleTab(1);
  } else if (action === 'prev-tab') {
    cycleTab(-1);
  } else if (action === 'reload') {
    if (isLoading) window.browserAPI.stop(activeTabId);
    else window.browserAPI.reload(activeTabId);
  }
});

// ---- Ad / tracker blocking ----
function updateAdblockBadge(count) {
  if (count > 0) {
    adblockBadge.textContent = count > 99 ? '99+' : String(count);
    adblockBadge.classList.add('show');
  } else {
    adblockBadge.classList.remove('show');
  }
}

adblockToggle.onclick = async () => {
  const current = await window.browserAPI.getAdblockEnabled();
  const result = await window.browserAPI.setAdblockEnabled(!current.enabled);
  adblockToggle.classList.toggle('disabled', !result.enabled);
  adblockToggle.title = result.enabled ? 'Tracker blocking: On' : 'Tracker blocking: Off (click to enable)';
};

window.browserAPI.getAdblockEnabled().then(({ enabled }) => {
  adblockToggle.classList.toggle('disabled', !enabled);
  adblockToggle.title = enabled ? 'Tracker blocking: On' : 'Tracker blocking: Off (click to enable)';
});

window.browserAPI.onBlockedCount(({ tabId, count }) => {
  if (tabId !== activeTabId) return;
  updateAdblockBadge(count);
});

// ---- Search / address suggestions dropdown ----
let suggestions = [];
let highlightedIndex = -1;
let allHistory = [];
let allBookmarksForSuggest = [];

async function refreshSuggestSources() {
  allHistory = await window.browserAPI.getHistory();
  allBookmarksForSuggest = await window.browserAPI.getBookmarks();
}
refreshSuggestSources();

function buildSuggestions(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results = [];
  const seen = new Set();

  // Bookmarks first
  for (const b of allBookmarksForSuggest) {
    if (results.length >= 3) break;
    if ((b.title && b.title.toLowerCase().includes(q)) || b.url.toLowerCase().includes(q)) {
      if (!seen.has(b.url)) {
        results.push({ type: 'bookmark', title: b.title, url: b.url });
        seen.add(b.url);
      }
    }
  }

  // History matches
  for (const h of allHistory) {
    if (results.length >= 6) break;
    if ((h.title && h.title.toLowerCase().includes(q)) || h.url.toLowerCase().includes(q)) {
      if (!seen.has(h.url)) {
        results.push({ type: 'history', title: h.title, url: h.url });
        seen.add(h.url);
      }
    }
  }

  // Direct URL / domain guess
  const looksLikeUrl = /^https?:\/\//i.test(query) || /^[\w-]+(\.[\w-]+)+/.test(query);
  if (looksLikeUrl) {
    const target = /^https?:\/\//i.test(query) ? query : 'https://' + query;
    results.unshift({ type: 'url', title: query, url: target });
  }

  // Search fallback — always last
  results.push({ type: 'search', title: query, url: searchUrl(query) });

  return results.slice(0, 7);
}

function prettyLabel(item) {
  // Google search result URLs are long and ugly raw — show the actual
  // query instead, the way real browsers display search history.
  try {
    const u = new URL(item.url);
    const q = u.searchParams.get('q');
    const known = SEARCH_HOSTS.find(([host]) => u.hostname.includes(host));
    if (known && q && (u.pathname === '/search' || u.pathname === '/')) {
      return { title: `${q} — ${known[1]} Search`, sub: '' };
    }
  } catch {}
  return { title: item.title || item.url, sub: item.url };
}

const ICONS = {
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-3.6L6 20V5a1 1 0 0 1 1-1z"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  url: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.6 3.4 5.4 3.4 8.5s-1 5.9-3.4 8.5c-2.4-2.6-3.4-5.4-3.4-8.5s1-5.9 3.4-8.5z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>'
};
function iconFor(type) {
  return ICONS[type] || ICONS.search;
}

function renderSuggestions() {
  if (suggestions.length === 0) {
    suggestionsEl.classList.remove('show');
    suggestionsEl.innerHTML = '';
    suggestionsEl._html = '';
    window.browserAPI.setPanelOpen(isPanelOpen());
    return;
  }
  const itemsHtml = suggestions.map((s, i) => {
    if (s.type === 'search') {
      return `<div class="suggestion-item${i === highlightedIndex ? ' highlighted' : ''}" data-index="${i}">
        <span class="suggestion-icon">${iconFor(s.type)}</span>
        <span class="suggestion-text">${escapeHtml(`Search for "${s.title}"`)}</span>
      </div>`;
    }
    const label = prettyLabel(s);
    return `<div class="suggestion-item${i === highlightedIndex ? ' highlighted' : ''}" data-index="${i}">
      <span class="suggestion-icon">${iconFor(s.type)}</span>
      <span class="suggestion-text">${escapeHtml(label.title)}</span>
      ${label.sub ? `<span class="suggestion-sub">${escapeHtml(label.sub)}</span>` : ''}
    </div>`;
  }).join('');
  const html = `<div class="suggestions-header"><span class="suggestions-close" id="suggestions-close" title="Close">✕</span></div>${itemsHtml}`;
  if (suggestionsEl._html !== html) {
    suggestionsEl._html = html;
    suggestionsEl.innerHTML = html;
    document.getElementById('suggestions-close').onclick = (e) => {
      e.stopPropagation();
      closeSuggestions();
    };
    suggestionsEl.querySelectorAll('.suggestion-item').forEach(item => {
      item.onclick = () => selectSuggestion(parseInt(item.dataset.index));
    });
  }
  suggestionsEl.classList.add('show');
  // The tab content is a native BrowserView that paints above all DOM, so
  // it must be told to shrink to zero size while suggestions are visible,
  // or they render invisibly underneath it.
  window.browserAPI.setPanelOpen(true);
}

function selectSuggestion(index) {
  const s = suggestions[index];
  if (!s) return;
  urlInput.value = s.url;
  window.browserAPI.navigate(activeTabId, s.url);
  closeSuggestions();
  hidePanel();
}

function closeSuggestions() {
  suggestions = [];
  highlightedIndex = -1;
  suggestionsEl.classList.remove('show');
  suggestionsEl.innerHTML = '';
  suggestionsEl._html = '';
  window.browserAPI.setPanelOpen(isPanelOpen());
}

urlInput.addEventListener('input', () => {
  const val = urlInput.value;
  if (!val.trim()) { closeSuggestions(); return; }
  suggestions = buildSuggestions(val);
  highlightedIndex = -1;
  renderSuggestions();
});

urlInput.addEventListener('focus', () => {
  refreshSuggestSources();
  if (urlInput.value.trim()) {
    suggestions = buildSuggestions(urlInput.value);
    renderSuggestions();
  }
});

urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    if (suggestions.length === 0) return;
    e.preventDefault();
    highlightedIndex = Math.min(highlightedIndex + 1, suggestions.length - 1);
    renderSuggestions();
  } else if (e.key === 'ArrowUp') {
    if (suggestions.length === 0) return;
    e.preventDefault();
    highlightedIndex = Math.max(highlightedIndex - 1, -1);
    renderSuggestions();
  } else if (e.key === 'Enter') {
    if (highlightedIndex >= 0 && suggestions[highlightedIndex]) {
      selectSuggestion(highlightedIndex);
    } else {
      window.browserAPI.navigate(activeTabId, urlInput.value.trim());
      closeSuggestions();
      hidePanel();
    }
  } else if (e.key === 'Escape') {
    closeSuggestions();
  }
});

document.addEventListener('click', (e) => {
  if (!suggestionsEl.contains(e.target) && e.target !== urlInput) {
    closeSuggestions();
  }
});

backBtn.onclick = () => window.browserAPI.goBack(activeTabId);
forwardBtn.onclick = () => window.browserAPI.goForward(activeTabId);
reloadBtn.onclick = () => {
  if (isLoading) window.browserAPI.stop(activeTabId);
  else window.browserAPI.reload(activeTabId);
};

bookmarkBtn.onclick = async () => {
  const url = urlInput.value.trim();
  if (!url || url.startsWith('omcomium://')) return;
  const isBookmarked = currentBookmarks.find(b => b.url === url);
  if (isBookmarked) {
    currentBookmarks = await window.browserAPI.removeBookmark(url);
  } else {
    const tab = tabs.find(t => t.id === activeTabId);
    currentBookmarks = await window.browserAPI.addBookmark(url, tab?.title);
  }
  updateBookmarkStar(url);
};

function updateBookmarkStar(url) {
  const isBookmarked = currentBookmarks.find(b => b.url === url);
  bookmarkBtn.textContent = isBookmarked ? '★' : '☆';
  bookmarkBtn.classList.toggle('active', !!isBookmarked);
}

// ---- Panel open/close ----
// The tab content is a native BrowserView that paints above all DOM in
// this window, so whenever a dropdown panel is open we tell the main
// process to shrink the BrowserView to zero size — otherwise the panel
// renders underneath it and looks unclickable / invisible.
function showPanel(html, wireUp) {
  panel.innerHTML = html;
  if (wireUp) wireUp();
  panel.classList.add('show');
  window.browserAPI.setPanelOpen(true);
}

function hidePanel() {
  panel.classList.remove('show');
  window.browserAPI.setPanelOpen(suggestionsEl.classList.contains('show'));
}

function isPanelOpen() { return panel.classList.contains('show'); }

bookmarksToggle.onclick = async () => {
  if (findBarOpen) toggleFindBar(false);
  if (isPanelOpen() && panel.dataset.kind === 'bookmarks') { hidePanel(); return; }
  currentBookmarks = await window.browserAPI.getBookmarks();
  panel.dataset.kind = 'bookmarks';
  renderBookmarksPanel();
  panel.classList.add('show');
  window.browserAPI.setPanelOpen(true);
};

function renderBookmarksPanel() {
  if (panel.dataset.kind !== 'bookmarks') return;
  const html = `<div class="panel-header"><span>Bookmarks</span></div>` +
    (currentBookmarks.length === 0 ? '<div class="panel-item panel-item-url">No bookmarks yet</div>' :
    currentBookmarks.map(b => `
      <div class="panel-item panel-item-row" data-url="${escapeHtml(b.url)}">
        <div class="panel-item-text">
          <div class="panel-item-title">${escapeHtml(b.title)}</div>
          <div class="panel-item-url">${escapeHtml(b.url)}</div>
        </div>
        <span class="panel-item-remove" title="Remove bookmark">✕</span>
      </div>`).join(''));
  panel.innerHTML = html;
  panel.querySelectorAll('.panel-item[data-url]').forEach(item => {
    item.querySelector('.panel-item-text').onclick = () => {
      window.browserAPI.navigate(activeTabId, item.dataset.url);
      hidePanel();
    };
    item.querySelector('.panel-item-remove').onclick = async (e) => {
      e.stopPropagation();
      currentBookmarks = await window.browserAPI.removeBookmark(item.dataset.url);
      updateBookmarkStar(urlInput.value.trim());
      renderBookmarksPanel();
    };
  });
}

let historyCache = [];
let historyQuery = '';

historyToggle.onclick = async () => {
  if (findBarOpen) toggleFindBar(false);
  if (isPanelOpen() && panel.dataset.kind === 'history') { hidePanel(); return; }
  historyCache = await window.browserAPI.getHistory();
  historyQuery = '';
  panel.dataset.kind = 'history';
  renderHistoryPanel();
  panel.classList.add('show');
  window.browserAPI.setPanelOpen(true);
  setTimeout(() => { const box = document.getElementById('history-search'); if (box) box.focus(); }, 40);
};

function renderHistoryPanel() {
  if (panel.dataset.kind !== 'history') return;
  panel.innerHTML = `<div class="panel-header"><span>History</span><span class="clear-link" id="clear-history">Clear all</span></div>
    <div class="panel-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>
      <input id="history-search" placeholder="Search history" autocomplete="off" spellcheck="false" value="${escapeHtml(historyQuery)}" /></div>
    <div id="history-list"></div>`;
  const box = document.getElementById('history-search');
  box.addEventListener('input', () => { historyQuery = box.value; renderHistoryList(); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePanel(); });
  document.getElementById('clear-history').onclick = async () => {
    await window.browserAPI.clearHistory();
    historyCache = [];
    renderHistoryPanel();
  };
  renderHistoryList();
}

function renderHistoryList() {
  const list = document.getElementById('history-list');
  if (!list) return;
  const q = historyQuery.trim().toLowerCase();
  const matches = q
    ? historyCache.filter(h => (h.title || '').toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
    : historyCache;
  if (matches.length === 0) {
    list.innerHTML = `<div class="panel-item panel-item-url">${q ? 'No history matches “' + escapeHtml(historyQuery.trim()) + '”' : 'No history yet'}</div>`;
    return;
  }
  list.innerHTML = matches.slice(0, q ? 200 : 100).map((h, i) => {
    const label = prettyLabel(h);
    return `<div class="panel-item panel-item-row" data-i="${i}">
      <div class="panel-item-text">
        <div class="panel-item-title">${escapeHtml(label.title)}</div>
        ${label.sub ? `<div class="panel-item-url">${escapeHtml(label.sub)}</div>` : ''}
      </div>
      <span class="panel-item-remove" title="Remove from history">✕</span>
    </div>`;
  }).join('');
  const shown = matches.slice(0, q ? 200 : 100);
  list.querySelectorAll('.panel-item[data-i]').forEach(item => {
    const entry = shown[parseInt(item.dataset.i)];
    item.querySelector('.panel-item-text').onclick = () => {
      window.browserAPI.navigate(activeTabId, entry.url);
      hidePanel();
    };
    item.querySelector('.panel-item-remove').onclick = async (e) => {
      e.stopPropagation();
      historyCache = await window.browserAPI.removeHistoryItem(entry.url, entry.time);
      renderHistoryList();
    };
  });
}

downloadsToggle.onclick = async () => {
  if (findBarOpen) toggleFindBar(false);
  if (isPanelOpen() && panel.dataset.kind === 'downloads') { hidePanel(); return; }
  currentDownloads = await window.browserAPI.getDownloads();
  panel.dataset.kind = 'downloads';
  renderDownloadsPanel();
  panel.classList.add('show');
  window.browserAPI.setPanelOpen(true);
};

const settingsToggle = document.getElementById('settings-toggle');
let defaultBrowserStatus = null;

settingsToggle.onclick = async () => {
  if (findBarOpen) toggleFindBar(false);
  if (isPanelOpen() && panel.dataset.kind === 'settings') { hidePanel(); return; }
  panel.dataset.kind = 'settings';
  defaultBrowserStatus = await window.browserAPI.getDefaultBrowserStatus();
  currentSettings = await window.browserAPI.getSettings();
  renderSettingsPanel();
  panel.classList.add('show');
  window.browserAPI.setPanelOpen(true);
};

function renderSettingsPanel() {
  if (panel.dataset.kind !== 'settings') return;
  const isDefault = defaultBrowserStatus?.isDefault;
  const statusText = isDefault
    ? 'Omcomium is your default browser.'
    : "Omcomium isn't your default browser yet.";

  const incognitoSection = IS_INCOGNITO
    ? `<div class="settings-status is-default">You're in an Incognito window. Pages you visit here won't be saved to history once this window closes.</div>`
    : `<div class="settings-status">Browse without saving history to this device.</div>
       <button class="settings-btn" id="open-incognito-btn">Open Incognito Window</button>`;

  const engineChips = (currentSettings.engines || []).map(en =>
    `<button class="engine-chip${en.id === currentSettings.searchEngine ? ' active' : ''}" data-engine="${escapeHtml(en.id)}">${escapeHtml(en.name)}</button>`).join('');

  panel.innerHTML = `<div class="panel-header"><span>Settings</span></div>
    <div class="settings-section">
      <div class="settings-label">Search engine</div>
      <div class="engine-row">${engineChips}</div>
    </div>
    <div class="settings-section">
      <div class="settings-label">Tab layout</div>
      <div class="engine-row">
        <button class="engine-chip${currentSettings.verticalTabs ? '' : ' active'}" data-layout="top">Top tabs</button>
        <button class="engine-chip${currentSettings.verticalTabs ? ' active' : ''}" data-layout="side">Side tabs</button>
      </div>
    </div>
    <div class="settings-section">
      <div class="settings-label">This page</div>
      <div class="tool-grid">
        <button class="tool-btn" data-action="reader">Reader view <kbd>Ctrl+Shift+R</kbd></button>
        <button class="tool-btn" data-action="print">Print <kbd>Ctrl+P</kbd></button>
        <button class="tool-btn" data-action="save">Save page <kbd>Ctrl+S</kbd></button>
        <button class="tool-btn" data-action="source">View source <kbd>Ctrl+U</kbd></button>
      </div>
      <div class="settings-hint">Zoom with Ctrl +, Ctrl − and Ctrl 0. Reopen a closed tab with Ctrl+Shift+T.</div>
    </div>
    <div class="settings-section">
      <div class="settings-status${isDefault ? ' is-default' : ''}" id="default-browser-status">${escapeHtml(statusText)}</div>
      <button class="settings-btn" id="set-default-btn"${isDefault ? ' disabled' : ''}>${isDefault ? 'Already default' : 'Set as default browser'}</button>
    </div>
    <div class="settings-section">
      ${incognitoSection}
    </div>
    <div class="settings-section">
      <div class="settings-status${updateVersion ? ' has-update' : ''}">${updateVersion ? 'Version ' + escapeHtml(updateVersion) + ' is available.' : 'Check for new versions of Omcomium.'}</div>
      <button class="settings-btn" id="open-updates-btn">Update Manager</button>
    </div>
    <div class="settings-section">
      <div class="settings-status">${IS_INCOGNITO ? 'Extensions are off in Incognito windows.' : 'Add Chrome extensions (experimental).'}</div>
      <button class="settings-btn" id="open-extensions-btn">Extensions (beta)</button>
    </div>`;
  panel.querySelectorAll('.engine-chip[data-engine]').forEach(chip => {
    chip.onclick = () => window.browserAPI.setSearchEngine(chip.dataset.engine);
  });
  panel.querySelectorAll('.engine-chip[data-layout]').forEach(chip => {
    chip.onclick = () => window.browserAPI.setTabLayout({ vertical: chip.dataset.layout === 'side' });
  });
  panel.querySelectorAll('.tool-btn').forEach(btn => {
    btn.onclick = () => {
      hidePanel(); // gives the page its space back before the action runs
      setTimeout(() => window.browserAPI.pageAction(btn.dataset.action), 80);
    };
  });
  const btn = document.getElementById('set-default-btn');
  if (btn && !isDefault) {
    btn.onclick = async () => {
      btn.disabled = true;
      btn.textContent = 'Opening settings…';
      const result = await window.browserAPI.setDefaultBrowser();
      const statusEl = document.getElementById('default-browser-status');
      if (statusEl && result?.instructions) statusEl.textContent = result.instructions;
      // Re-check shortly after — OS-level changes may need a moment,
      // and on some Linux setups the change is applied immediately.
      setTimeout(async () => {
        defaultBrowserStatus = await window.browserAPI.getDefaultBrowserStatus();
        renderSettingsPanel();
      }, 1500);
    };
  }
  const updatesBtn = document.getElementById('open-updates-btn');
  if (updatesBtn) updatesBtn.onclick = () => { hidePanel(); newTab('omcomium://updates'); };
  const extBtn = document.getElementById('open-extensions-btn');
  if (extBtn) extBtn.onclick = () => { hidePanel(); newTab('omcomium://extensions'); };
  const incognitoBtn = document.getElementById('open-incognito-btn');
  if (incognitoBtn) {
    incognitoBtn.onclick = () => window.browserAPI.openIncognitoWindow();
  }
}

function renderDownloadsPanel() {
  if (panel.dataset.kind !== 'downloads') return;
  const body = currentDownloads.length === 0
    ? '<div class="panel-item panel-item-url">No downloads yet</div>'
    : currentDownloads.map(d => {
        let status, barHtml = '';
        if (d.state === 'progressing') {
          const pct = d.totalBytes ? Math.round((d.receivedBytes / d.totalBytes) * 100) : 0;
          const speed = formatSpeed(d.bytesPerSecond);
          status = `${pct}%${speed ? ' — ' + speed : ''} — ${formatBytes(d.receivedBytes)}${d.totalBytes ? ' / ' + formatBytes(d.totalBytes) : ''}`;
          barHtml = `<div class="download-bar"><div class="download-bar-fill" style="width:${pct}%"></div></div>`;
        } else if (d.state === 'completed') {
          status = `Done — ${formatBytes(d.receivedBytes)}`;
        } else {
          status = 'Cancelled / failed';
        }
        return `<div class="panel-item" data-id="${escapeHtml(d.id)}">
          <div class="panel-item-title">${escapeHtml(d.filename)}</div>
          <div class="panel-item-url">${escapeHtml(status)}</div>
          ${barHtml}
        </div>`;
      }).join('');
  panel.innerHTML = `<div class="panel-header"><span>Downloads</span><span class="clear-link" id="clear-downloads">Clear completed</span></div>${body}`;
  panel.querySelectorAll('.panel-item[data-id]').forEach(item => {
    item.onclick = () => window.browserAPI.openDownload(item.dataset.id);
    item.oncontextmenu = (e) => { e.preventDefault(); window.browserAPI.showDownloadInFolder(item.dataset.id); };
  });
  const clearBtn = document.getElementById('clear-downloads');
  if (clearBtn) clearBtn.onclick = async () => { currentDownloads = await window.browserAPI.clearDownloads(); renderDownloadsPanel(); };
}

document.addEventListener('click', (e) => {
  // Toolbar buttons now contain SVG children, so match by ancestry, not identity.
  if (!panel.contains(e.target) && !e.target.closest('#bookmarks-toggle, #history-toggle, #downloads-toggle, #settings-toggle')) {
    if (isPanelOpen()) hidePanel();
  }
});

// IPC listeners
window.browserAPI.onNavState(({ tabId, url, canGoBack, canGoForward, loading }) => {
  if (tabId !== activeTabId) return;
  // The Incognito new-tab page is loaded as newtab.html?incognito=1, so look at the path only.
  const pathOnly = (url || '').split(/[?#]/)[0];
  const isInternalNewTab = !url || /\/chrome\/(newtab|updates|extensions|download-popup)\.html$/i.test(pathOnly) || url.startsWith('omcomium://');
  if (document.activeElement !== urlInput) {
    urlInput.value = isInternalNewTab ? '' : url;
  }
  backBtn.disabled = !canGoBack;
  forwardBtn.disabled = !canGoForward;
  isLoading = loading;
  reloadBtn.textContent = loading ? '✕' : '⟳';
  reloadBtn.title = loading ? 'Stop' : 'Reload';
  updateBookmarkStar(isInternalNewTab ? '' : url);
  if (!loading) refreshSuggestSources();
});

window.browserAPI.onTabCreated(({ tabId }) => {
  if (!tabs.find(t => t.id === tabId)) {
    tabs.push({ id: tabId, title: 'New Tab', favicon: null });
  }
  activeTabId = tabId;
  renderTabs();
});

window.browserAPI.onTabTitle(({ tabId, title }) => {
  const tab = tabs.find(t => t.id === tabId);
  if (tab) { tab.title = title; renderTabs(); }
});

window.browserAPI.onTabFavicon(({ tabId, favicon }) => {
  const tab = tabs.find(t => t.id === tabId);
  if (tab) { tab.favicon = favicon; renderTabs(); }
});

window.browserAPI.onDownloadsUpdated((data) => {
  currentDownloads = data;
  const inProgress = data.some(d => d.state === 'progressing');
  downloadsToggle.classList.toggle('has-activity', inProgress);
  if (isPanelOpen() && panel.dataset.kind === 'downloads') renderDownloadsPanel();
});

window.browserAPI.getBookmarks().then(b => currentBookmarks = b);

// ---- Zoom indicator ----
window.browserAPI.onTabZoom(({ tabId, percent }) => {
  if (tabId !== activeTabId) return;
  zoomChip.textContent = percent + '%';
  zoomChip.classList.toggle('show', percent !== 100);
});
zoomChip.onclick = () => window.browserAPI.resetZoom();

window.browserAPI.getSettings().then(v => { currentSettings = v; });
window.browserAPI.onSettingsChanged(v => {
  currentSettings = v;
  if (isPanelOpen() && panel.dataset.kind === 'settings') renderSettingsPanel();
});

// Pull the tabs that already exist. The main process creates the first tab
// before this script has loaded, so its 'tab-created' event can be missed.
window.browserAPI.getTabs().then(({ tabs: existing, activeTabId: active }) => {
  for (const t of existing || []) {
    if (!tabs.find(x => x.id === t.id)) tabs.push({ id: t.id, title: t.title, favicon: null });
  }
  if (active) activeTabId = active;
  else if (!activeTabId && tabs.length) activeTabId = tabs[0].id;
  renderTabs();
});

// ---- Update badge ----
let updateVersion = null;
function showUpdateBadge(v) {
  updateVersion = v;
  document.getElementById('settings-toggle').classList.toggle('has-update', !!v);
  if (isPanelOpen() && panel.dataset.kind === 'settings') renderSettingsPanel();
}
window.browserAPI.getUpdateStatus().then(r => { if (r && r.available) showUpdateBadge(r.version); });
window.browserAPI.onUpdateAvailable(({ version }) => showUpdateBadge(version));

// ---- Download popup helpers ----
// The popup is a separate overlay view; any click in the browser chrome dismisses it.
document.addEventListener('pointerdown', () => window.browserAPI.hideDownloadPopup());
window.browserAPI.onOpenDownloadsPanel(() => downloadsToggle.click());

// ---- Side tabs (vertical layout) ----
const tabbarEl = document.getElementById('tabbar');
const sideHost = document.getElementById('side-host');
let lastSidebarW = null;
function applyTabLayout() {
  const vertical = !!currentSettings.verticalTabs;
  const collapsed = vertical && !!currentSettings.sidebarCollapsed;
  document.body.classList.toggle('vtabs', vertical);
  document.body.classList.toggle('side-collapsed', collapsed);
  // The same tab strip element is moved, so tabs keep their state while switching.
  if (vertical && tabsEl.parentElement !== sideHost) sideHost.appendChild(tabsEl);
  else if (!vertical && tabsEl.parentElement !== tabbarEl) tabbarEl.insertBefore(tabsEl, newTabBtn);
  const w = vertical ? (collapsed ? 52 : 232) : 0;
  if (w !== lastSidebarW) { lastSidebarW = w; window.browserAPI.setSidebarWidth(w); }
  const activeEl = tabsEl.querySelector('.tab.active');
  if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
document.getElementById('layout-toggle').onclick = () => window.browserAPI.setTabLayout({ vertical: !currentSettings.verticalTabs });
document.getElementById('side-new').onclick = () => newTab();
document.getElementById('side-collapse').onclick = () => window.browserAPI.setTabLayout({ collapsed: !currentSettings.sidebarCollapsed });
window.browserAPI.getSettings().then(v => { currentSettings = v; applyTabLayout(); });
window.browserAPI.onSettingsChanged(v => { currentSettings = v; applyTabLayout(); });
