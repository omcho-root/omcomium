// Update Manager (main process).
//
// Omcomium checks a feed you control, downloads the installer it points to,
// verifies it, and launches it. Nothing is installed silently: the person
// always clicks "Install updates", and the installer asks before replacing
// the running app.
//
// The feed is either
//   - a web address of a small JSON file:
//       { "version": "1.1.0", "notes": "What's new", "url": "https://…/Setup.exe",
//         "size": 91234567, "sha256": "…optional…" }
//   - or a GitHub repository written as  owner/repo  (its latest release is used).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, ipcMain, net, shell } = require('electron');

const APP_PACK = (() => { try { return Number(require('../package.json').omcomium.pack) || 0; } catch { return 0; } })();
const ALLOWED_EXT = ['.exe', '.appimage', '.deb'];
let stateFile;
let state = { updateUrl: 'omcho-root/omcomium', autoCheck: true, lastChecked: null, installing: null, history: [] };
let pending = null;      // info of an available update
let downloaded = null;   // { file, version }
let abortCtl = null;

function load() {
  try { Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf-8'))); } catch {}
  if (!Array.isArray(state.history)) state.history = [];
}
function save() {
  try { fs.writeFileSync(stateFile, JSON.stringify(state, null, 2)); } catch (e) { console.error('updates.json', e); }
}
function log(name, status, version) {
  state.history.unshift({ name, status, version: version || null, time: Date.now() });
  state.history = state.history.slice(0, 100);
  save();
}

function cmp(a, b) {
  const pa = String(a).replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const label = (i) => i.pack ? `Omcomium Pack ${i.pack}` : `Omcomium ${i.version}`;
function fail(code, message) { const e = new Error(message); e.code = code; return e; }

async function fetchText(url, accept) {
  let res;
  try {
    res = await net.fetch(url, { headers: { 'User-Agent': 'Omcomium-Update-Manager', Accept: accept || '*/*', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
  } catch (e) {
    throw fail('UNREACHABLE', `Couldn't reach the update server (${String(e.message || e).replace(/^net::/, '')}).`);
  }
  if (!res.ok) throw fail('HTTP_' + res.status, `The update server answered with an error (HTTP ${res.status}).`);
  return res.text();
}

async function readFeed() {
  const src = (state.updateUrl || '').trim();
  if (!src) throw fail('NO_SOURCE', 'No update source has been set.');
  const isRepo = /^[\w.-]+\/[\w.-]+$/.test(src);
  const feedUrl = isRepo ? `https://api.github.com/repos/${src}/releases/latest` : src;
  const where = isRepo ? `GitHub repository "${src}"` : `"${src}"`;
  if (!/^https:\/\//i.test(feedUrl)) throw fail('INSECURE', 'The update source must start with https://.');
  let data;
  try { data = JSON.parse(await fetchText(feedUrl, isRepo ? 'application/vnd.github+json' : 'application/json')); }
  catch (e) { if (e.code) throw e; throw fail('BAD_FEED', 'The update source did not return valid data.'); }

  let info;
  if (isRepo) {
    const assets = data.assets || [];
    let asset;
    if (process.platform === 'win32') {
      asset = assets.find(a => /setup.*\.exe$/i.test(a.name)) || assets.find(a => /\.exe$/i.test(a.name));
    } else if (process.platform === 'linux') {
      // Running from an AppImage? Update with an AppImage. Installed from the
      // .deb? Update with the .deb. Fall back to whichever exists.
      const deb = assets.find(a => /\.deb$/i.test(a.name));
      const img = assets.find(a => /\.appimage$/i.test(a.name));
      asset = process.env.APPIMAGE ? (img || deb) : (deb || img);
    }
    info = {
      version: String(data.tag_name || '').replace(/^v/i, ''),
      pack: Number((/Pack\s*(\d+)/i.exec(`${data.name || ''} ${data.tag_name || ''}`) || [])[1]) || 0,
      notes: data.body || '',
      url: asset && asset.browser_download_url,
      size: asset && asset.size,
      date: data.published_at
    };
  } else {
    info = { version: String(data.version || '').replace(/^v/i, ''), notes: data.notes || '', url: data.url, size: data.size, sha256: data.sha256, date: data.date, pack: Number(data.pack) || 0 };
    if (info.url) { try { info.url = new URL(info.url, feedUrl).href; } catch { info.url = null; } }
  }
  if (!/^\d+(\.\d+)*/.test(info.version)) {
    const hint = data && data.message ? ` It said: "${String(data.message).slice(0, 120)}".` : isRepo ? ' Make sure the repository has a published release with a tag like v1.0.1.' : ' The file needs a "version" field such as "1.0.1".';
    throw fail('BAD_FEED', `Couldn't find a version number in ${where}.${hint}`);
  }
  return info;
}

async function check() {
  const info = await readFeed();
  state.lastChecked = Date.now();
  save();
  const available = cmp(info.version, app.getVersion()) > 0;
  if (available) {
    if (!pending || pending.version !== info.version) downloaded = null;
    pending = info;
  } else { pending = null; downloaded = null; }
  return { available, info: available ? info : null };
}

async function download(sender) {
  if (!pending) throw fail('NOTHING', 'There is no update to download.');
  const info = pending;
  if (!info.url) throw fail('NO_FILE', `Version ${info.version} has no installer for this computer.`);
  if (!/^https:\/\//i.test(info.url)) throw fail('INSECURE', 'The installer address must start with https://.');
  let name = path.basename(new URL(info.url).pathname);
  try { name = decodeURIComponent(name); } catch {}
  name = name.replace(/[^\w.\- ]/g, '_');
  if (!ALLOWED_EXT.includes(path.extname(name).toLowerCase())) throw fail('BAD_FILE', 'The update file type is not supported.');

  const dir = path.join(app.getPath('temp'), 'omcomium-update');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  const partial = target + '.part';
  abortCtl = new AbortController();
  const hash = crypto.createHash('sha256');
  let received = 0;
  try {
    let res;
    try { res = await net.fetch(info.url, { signal: abortCtl.signal, headers: { 'User-Agent': 'Omcomium-Update-Manager' } }); }
    catch (e) { if (abortCtl.signal.aborted) throw fail('CANCELLED', 'Download stopped.'); throw fail('UNREACHABLE', `Couldn't download the update (${String(e.message || e).replace(/^net::/, '')}).`); }
    if (!res.ok) throw fail('HTTP_' + res.status, `The download failed (HTTP ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || info.size || 0;
    const out = fs.createWriteStream(partial);
    const reader = res.body.getReader();
    let last = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        if (!out.write(value)) await new Promise(r => out.once('drain', r));
        received += value.length;
        const now = Date.now();
        if (now - last > 120 && sender && !sender.isDestroyed()) {
          last = now;
          sender.send('upd-progress', { received, total });
        }
      }
    } finally {
      await new Promise(r => out.end(r));
    }
    if (info.sha256 && hash.digest('hex').toLowerCase() !== String(info.sha256).toLowerCase()) {
      throw fail('BAD_HASH', 'The downloaded file did not match its checksum, so it was discarded.');
    }
    fs.renameSync(partial, target);
    downloaded = { file: target, version: info.version };
    log(label(info), 'Downloaded', info.version);
    if (sender && !sender.isDestroyed()) sender.send('upd-progress', { received, total: total || received });
    return { file: target };
  } catch (e) {
    try { fs.unlinkSync(partial); } catch {}
    if (e.code !== 'CANCELLED') log(label(info), 'Failed', info.version);
    throw e;
  } finally { abortCtl = null; }
}

async function install() {
  if (!downloaded || !fs.existsSync(downloaded.file)) throw fail('NOTHING', 'The update file is no longer available. Download it again.');
  state.installing = downloaded.version;
  log(label(pending && pending.version === downloaded.version ? pending : { version: downloaded.version }), 'Installer started', downloaded.version);
  if (process.platform === 'win32' && downloaded.file.toLowerCase().endsWith('.exe')) {
    const err = await shell.openPath(downloaded.file);
    if (err) throw fail('LAUNCH', `Couldn't start the installer: ${err}`);
    setTimeout(() => app.quit(), 600);
    return { quitting: true };
  }
  if (process.platform === 'linux') {
    const f = downloaded.file;
    if (f.toLowerCase().endsWith('.deb')) {
      // Opens the system's package installer (Software / GDebi) on the .deb.
      const err = await shell.openPath(f);
      if (err) { shell.showItemInFolder(f); return { quitting: false, folder: true }; }
      return { quitting: false, opened: true };
    }
    try { fs.chmodSync(f, 0o755); } catch {}   // AppImages must be executable
    const target = process.env.APPIMAGE;
    if (target && f.toLowerCase().endsWith('.appimage')) {
      // Replace the AppImage we are running from, then start the new one.
      try {
        const tmp = target + '.new';
        fs.copyFileSync(f, tmp);
        fs.chmodSync(tmp, 0o755);
        fs.renameSync(tmp, target);   // safe while the old one is running
        const { spawn } = require('child_process');
        const child = spawn(target, ['--no-sandbox'], { detached: true, stdio: 'ignore' });
        child.unref();
        setTimeout(() => app.quit(), 600);
        return { quitting: true };
      } catch (e) {
        throw fail('LAUNCH', `Couldn't replace the AppImage: ${e.message}`);
      }
    }
  }
  shell.showItemInFolder(downloaded.file);
  return { quitting: false, folder: true };
}

function fromUpdatesPage(e) {
  const u = e.sender.getURL();
  return u.startsWith('file:') && /\/chrome\/updates\.html/i.test(u);
}
function guard(fn) {
  return async (e, ...args) => {
    if (!fromUpdatesPage(e)) throw new Error('Not allowed');
    return fn(e, ...args);
  };
}
function plain(e) { return { code: e.code || 'ERROR', message: e.message || String(e) }; }

function init({ userDataPath, onAvailable }) {
  stateFile = path.join(userDataPath, 'updates.json');
  load();
  // A version we launched an installer for is now running: record success.
  if (state.installing) {
    if (cmp(app.getVersion(), state.installing) >= 0) log(`Omcomium ${state.installing}`, 'Successfully installed', state.installing);
    state.installing = null;
    save();
  }

  ipcMain.handle('upd-get-state', guard(() => ({
    currentVersion: app.getVersion(),
    currentPack: APP_PACK,
    versions: { chrome: process.versions.chrome, electron: process.versions.electron, node: process.versions.node },
    platform: process.platform,
    updateUrl: state.updateUrl,
    autoCheck: state.autoCheck,
    lastChecked: state.lastChecked,
    lastInstalled: (state.history.find(h => h.status === 'Successfully installed') || {}).time || null,
    history: state.history,
    pending,
    downloaded: !!(downloaded && pending && downloaded.version === pending.version)
  })));
  ipcMain.handle('upd-check', guard(async () => {
    try { return { ok: true, ...(await check()) }; } catch (e) { return { ok: false, error: plain(e) }; }
  }));
  ipcMain.handle('upd-download', guard(async (e) => {
    try { return { ok: true, ...(await download(e.sender)) }; } catch (err) { return { ok: false, error: plain(err) }; }
  }));
  ipcMain.handle('upd-cancel', guard(() => { if (abortCtl) abortCtl.abort(); }));
  ipcMain.handle('upd-install', guard(async () => {
    try { return { ok: true, ...(await install()) }; } catch (e) { return { ok: false, error: plain(e) }; }
  }));
  ipcMain.handle('upd-save-settings', guard((e, s) => {
    state.autoCheck = !!(s && s.autoCheck);
    state.updateUrl = String((s && s.updateUrl) || '').trim().slice(0, 500);
    pending = null; downloaded = null;
    save();
    return { ok: true };
  }));
  ipcMain.handle('upd-clear-history', guard(() => { state.history = []; save(); return { ok: true }; }));

  // Used by the browser toolbar (not the updates page) to show a badge.
  ipcMain.handle('get-update-status', () => ({ available: !!pending, version: pending ? pending.version : null }));

  // Quiet check shortly after start-up.
  setTimeout(async () => {
    if (!state.autoCheck || !state.updateUrl) return;
    try {
      const r = await check();
      if (r.available && onAvailable) onAvailable(r.info);
    } catch {}
  }, 8000);
}

module.exports = { init };
