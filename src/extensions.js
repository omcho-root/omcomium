// Extensions (beta, main process).
//
// Electron can load unpacked Chrome extensions, but only a subset of the
// chrome.* APIs exists (content scripts and many background scripts work;
// declarativeNetRequest, most toolbar-popup flows and the Web Store do not).
// So this is deliberately "Load unpacked": the person picks a folder that
// contains a manifest.json. The folder is copied into Omcomium's own data
// folder so it keeps working if the original is moved or deleted.
// Extensions run only in normal windows, never in Incognito.
const fs = require('fs');
const path = require('path');
const { app, ipcMain, dialog, session } = require('electron');

let listFile, storeDir;
let items = []; // { dir, enabled, id? }

function load() { try { items = JSON.parse(fs.readFileSync(listFile, 'utf-8')); } catch { items = []; } if (!Array.isArray(items)) items = []; }
function save() { try { fs.writeFileSync(listFile, JSON.stringify(items, null, 2)); } catch (e) { console.error('extensions.json', e); } }
const sess = () => session.defaultSession;

function readManifest(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8'));
  if (!m || !m.name || !m.version) throw new Error('manifest.json needs a "name" and a "version".');
  return m;
}
function localized(dir, text) {
  const m = /^__MSG_(.+)__$/.exec(text || '');
  if (!m) return text;
  try {
    const mm = JSON.parse(fs.readFileSync(path.join(dir, '_locales', 'en', 'messages.json'), 'utf-8'));
    const key = Object.keys(mm).find(k => k.toLowerCase() === m[1].toLowerCase());
    return key ? mm[key].message : text;
  } catch { return text; }
}

async function enable(it) {
  const ext = await sess().extensions.loadExtension(it.dir, { allowFileAccess: false });
  it.id = ext.id;
  return ext;
}

function describe(it) {
  let manifest = {}, ok = true;
  try { manifest = readManifest(it.dir); } catch { ok = false; }
  const live = it.id && sess().extensions.getExtension(it.id);
  const popup = manifest.action?.default_popup || manifest.browser_action?.default_popup || null;
  const options = manifest.options_page || manifest.options_ui?.page || null;
  return {
    key: path.basename(it.dir),
    name: localized(it.dir, manifest.name) || path.basename(it.dir),
    version: manifest.version || '',
    description: localized(it.dir, manifest.description) || '',
    mv: manifest.manifest_version || null,
    enabled: !!it.enabled,
    running: !!live,
    id: live ? live.id : null,
    popup, options, broken: !ok,
    error: it.error || null
  };
}

async function init({ userDataPath }) {
  listFile = path.join(userDataPath, 'extensions.json');
  storeDir = path.join(userDataPath, 'extensions');
  fs.mkdirSync(storeDir, { recursive: true });
  load();
  for (const it of items) {
    if (!it.enabled) continue;
    try { await enable(it); } catch (e) { it.error = String(e.message || e); }
  }
}

function fromPage(e) { const u = e.sender.getURL(); return u.startsWith('file:') && /\/chrome\/extensions\.html/i.test(u); }
function guard(fn) { return async (e, ...a) => { if (!fromPage(e)) throw new Error('Not allowed'); return fn(e, ...a); }; }
const byKey = (k) => items.find(i => path.basename(i.dir) === k);

function register({ openInTab }) {
  ipcMain.handle('ext-list', guard(() => items.map(describe)));

  ipcMain.handle('ext-add', guard(async (e) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender) || require('electron').BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, { title: 'Choose an unpacked extension folder (the one with manifest.json)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
    const src = r.filePaths[0];
    let m;
    try { m = readManifest(src); } catch (err) {
      return { ok: false, message: fs.existsSync(path.join(src, 'manifest.json')) ? String(err.message) : 'That folder has no manifest.json. Pick the folder that contains it (not a .crx or .zip file).' };
    }
    const slug = String(m.name).replace(/[^\w.-]+/g, '_').slice(0, 40) + '-' + Date.now().toString(36);
    const dir = path.join(storeDir, slug);
    try { fs.cpSync(src, dir, { recursive: true }); } catch (err) { return { ok: false, message: 'Could not copy the extension: ' + err.message }; }
    const it = { dir, enabled: true };
    items.push(it);
    try { await enable(it); } catch (err) {
      items.pop(); fs.rmSync(dir, { recursive: true, force: true });
      return { ok: false, message: "Omcomium couldn't load it: " + String(err.message || err) };
    }
    save();
    return { ok: true };
  }));

  ipcMain.handle('ext-toggle', guard(async (e, key) => {
    const it = byKey(key); if (!it) return { ok: false };
    it.error = null;
    if (it.enabled) {
      it.enabled = false;
      if (it.id) { try { sess().extensions.removeExtension(it.id); } catch {} }
    } else {
      try { await enable(it); it.enabled = true; } catch (err) { it.error = String(err.message || err); save(); return { ok: false, message: it.error }; }
    }
    save();
    return { ok: true };
  }));

  ipcMain.handle('ext-remove', guard(async (e, key) => {
    const it = byKey(key); if (!it) return { ok: false };
    if (it.id) { try { sess().extensions.removeExtension(it.id); } catch {} }
    items = items.filter(i => i !== it);
    try { if (path.dirname(it.dir) === storeDir) fs.rmSync(it.dir, { recursive: true, force: true }); } catch {}
    save();
    return { ok: true };
  }));

  // Open the extension's own page (options or popup) in a normal tab.
  ipcMain.handle('ext-open', guard((e, key, which) => {
    const it = byKey(key); if (!it || !it.id) return { ok: false };
    const d = describe(it);
    const rel = which === 'options' ? d.options : d.popup;
    if (!rel) return { ok: false };
    openInTab(e.sender, `chrome-extension://${it.id}/${String(rel).replace(/^\/+/, '')}`);
    return { ok: true };
  }));
}

module.exports = { init, register };
