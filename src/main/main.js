// Krishnamurti Foundation desktop app: Electron main process.
// - Serves the UI from the app bundle over a private app://kft/ origin.
// - Data: bundled snapshot (app/data) with a refreshed overlay in userData/data written at startup when online.
// - YouTube embeds get an https Referer that names this app (embeds without one fail with error 153).
// - No analytics, no accounts, no remote code. Only allow-listed public hosts are fetched.
import { app, BrowserWindow, protocol, session, shell, ipcMain, net, Menu } from 'electron';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stat, mkdir, writeFile, rename, unlink, readFile, access, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { buildData, assertAllowed } from '../shared/build-lib.mjs';
import { writeData } from '../shared/write-data.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const APP_DIR = join(ROOT, 'app');
const APP_ID = 'org.kfoundation.desktop';
const REFERER = `https://${APP_ID}/`;
app.setName('Krishnamurti Foundation');
const USER = app.getPath('userData');
const OVERLAY = join(USER, 'data');
const OFFLINE = join(USER, 'offline');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.gz': 'application/octet-stream', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8' };
const exists = (p) => access(p).then(() => true, () => false);

async function serveFile(file, req) {
  const st = await stat(file);
  const type = TYPES[extname(file)] || 'application/octet-stream';
  const range = req.headers.get('range');
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    let [s, e] = range.slice(6).split('-');
    let start = s === '' ? Math.max(0, st.size - Number(e)) : Number(s);
    let end = s === '' || e === '' ? st.size - 1 : Math.min(Number(e), st.size - 1);
    if (start > end || start >= st.size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${st.size}` } });
    return new Response(Readable.toWeb(createReadStream(file, { start, end })), { status: 206, headers: { 'content-type': type, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes' } });
  }
  return new Response(Readable.toWeb(createReadStream(file)), { status: 200, headers: { 'content-type': type, 'content-length': String(st.size), 'accept-ranges': 'bytes', 'cache-control': 'no-cache' } });
}

function registerProtocol() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    if (url.host !== 'kft') return new Response('not found', { status: 404 });
    let p = normalize(decodeURIComponent(url.pathname)).replace(/\\/g, '/');
    if (p.includes('..')) return new Response('forbidden', { status: 403 });
    if (p === '/' || p === '') p = '/index.html';
    try {
      if (p.startsWith('/offline/')) {
        const key = p.slice(9).replace(/\.mp3$/, '');
        if (!/^[\w-]+$/.test(key)) return new Response('bad', { status: 400 });
        return await serveFile(join(OFFLINE, key + '.mp3'), req);
      }
      if (p.startsWith('/data/')) {
        const o = join(OVERLAY, p.slice(6));
        if (await exists(o)) return await serveFile(o, req);
      }
      return await serveFile(join(APP_DIR, p), req);
    } catch { return new Response('not found', { status: 404 }); }
  });
}

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 680, title: 'Krishnamurti Foundation', backgroundColor: '#ffffff', show: false,
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  // Show the window when the page is ready, and in any case after a few seconds or if the page fails to load,
  // so a slow or failed load can never leave the app running with no visible window.
  const reveal = () => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-fail-load', reveal);
  win.webContents.once('render-process-gone', reveal);
  setTimeout(reveal, 4000);
  win.on('closed', () => { win = null; });
  win.loadURL('app://kft/index.html');
  // links never open inside the app window: https links go to the default browser
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://kft/')) { e.preventDefault(); openExternal(url); } });
  win.webContents.once('did-finish-load', () => { setTimeout(refreshData, 1500); });
}
function openExternal(url) { try { const u = new URL(url); if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') shell.openExternal(u.href); } catch {} }

function secureSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'fullscreen'));
  ses.setPermissionCheckHandler((wc, permission) => permission === 'fullscreen');
  // YouTube's embedded player needs an https Referer; pages on app:// send none. Identify the app instead.
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.youtube.com/embed/*'] }, (d, cb) => {
    const hdr = d.requestHeaders;
    const ref = hdr.Referer || hdr.referer || '';
    if (!/^https:\/\//.test(ref)) { delete hdr.referer; hdr.Referer = REFERER; }
    cb({ requestHeaders: hdr });
  });
}

// ---------- IPC ----------
ipcMain.handle('kft:openExternal', (e, url) => { openExternal(String(url)); });
ipcMain.handle('kft:offlineUrl', async (e, key) => (/^[\w-]+$/.test(key) && (await exists(join(OFFLINE, key + '.mp3'))) ? `app://kft/offline/${key}.mp3` : null));
ipcMain.handle('kft:download', async (e, key, url) => {
  if (!/^[\w-]+$/.test(String(key))) return false;
  try { assertAllowed(url); } catch { return false; }
  await mkdir(OFFLINE, { recursive: true });
  const tmp = join(OFFLINE, key + '.part');
  try {
    const r = await net.fetch(url);
    if (!r.ok) return false;
    await writeFile(tmp, Buffer.from(await r.arrayBuffer()));
    await rename(tmp, join(OFFLINE, key + '.mp3'));
    return true;
  } catch { try { await unlink(tmp); } catch {} return false; }
});
ipcMain.handle('kft:removeDownload', async (e, key) => { if (/^[\w-]+$/.test(String(key))) { try { await unlink(join(OFFLINE, key + '.mp3')); } catch {} } return true; });
ipcMain.handle('kft:version', () => app.getVersion());

// ---------- live refresh at startup ----------
let refreshing = false;
async function refreshData() {
  if (refreshing || !win) return;
  if (!net.isOnline()) { win.webContents.send('kft:data', { state: 'offline' }); return; }
  refreshing = true;
  win.webContents.send('kft:data', { state: 'checking' });
  try {
    const base = (await exists(join(OVERLAY, 'read-index.json'))) ? OVERLAY : join(APP_DIR, 'data');
    const prevIndex = JSON.parse(await readFile(join(base, 'read-index.json'), 'utf8'));
    const prevCov = JSON.parse(await readFile(join(base, 'coverage.json'), 'utf8'));
    const prevTopics = JSON.parse(await readFile(join(base, 'topics.json'), 'utf8'));
    let prevOverlay = null;
    try { prevOverlay = JSON.parse(gunzipSync(await readFile(join(OVERLAY, 'read', 'overlay.json.gz'))).toString('utf8')); } catch {}
    const get = async (url) => {
      assertAllowed(url);
      try { const r = await net.fetch(url, { headers: { 'user-agent': `KFT-Desktop/${app.getVersion()}` }, signal: AbortSignal.timeout(60000) }); if (r.status === 400 && /[?&]page=/.test(url)) return '[]'; return r.ok ? await r.text() : null; } catch { return null; }
    };
    const io = {
      text: get,
      json: async (u) => { const t = await get(u); try { return t ? JSON.parse(t) : null; } catch { return null; } },
      listAll: async (b, fields, since) => {
        const q = (p) => `${b}?per_page=100&page=${p}&_fields=${fields}&orderby=id&order=desc${since ? '&modified_after=' + encodeURIComponent(since) : ''}`;
        let all = []; for (let p = 1; p < 60; p++) { const t = await get(q(p)); if (t == null) return p === 1 ? null : all; let arr; try { arr = JSON.parse(t); } catch { break; } all = all.concat(arr); if (arr.length < 100) break; }
        return all;
      },
    };
    const since = (prevIndex.generatedAt || '').replace(/Z$/, '');
    const out = await buildData(io, { mode: 'refresh', prev: { readIndex: prevIndex, topics: prevTopics.topics }, since });
    // only accept a refresh whose core libraries arrived; otherwise keep what we have
    if (!out.catalog.videos.length || !out.shows.uoc.count || !out.shows.collection.count) throw new Error('incomplete refresh');
    const prevShardMap = Object.fromEntries(prevIndex.items.map((i) => [i.id, i.sh]));
    await mkdir(OVERLAY, { recursive: true });
    await writeData(OVERLAY, out, { overlay: true, prevShardMap, prevOverlay });
    const c = out.coverage; const diff = [];
    const d = (n, a, b) => { if (b > a) diff.push(`+${b - a} ${n}`); };
    d('videos', prevCov.videosTotal, c.videosTotal); d('podcast episodes', prevCov.listen.podcastEpisodes, c.listen.podcastEpisodes);
    d('transcripts', prevCov.read.transcripts, c.read.transcripts); d('articles', prevCov.read.articles, c.read.articles); d('book extracts', prevCov.read.extracts, c.read.extracts);
    win?.webContents.send('kft:data', { state: 'updated', added: diff.join(', ') });
  } catch (e) {
    win?.webContents.send('kft:data', { state: 'failed', error: String(e.message || e) });
  } finally { refreshing = false; }
}

// A newer app build ships a newer snapshot: drop an older refresh overlay so it cannot shadow the bundle.
async function dropStaleOverlay() {
  try {
    const o = JSON.parse(await readFile(join(OVERLAY, 'coverage.json'), 'utf8'));
    const b = JSON.parse(await readFile(join(APP_DIR, 'data', 'coverage.json'), 'utf8'));
    if (String(o.generatedAt) < String(b.generatedAt)) await rm(OVERLAY, { recursive: true, force: true });
  } catch {}
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(async () => {
  await dropStaleOverlay();
  registerProtocol();
  secureSession();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('web-contents-created', (e, wc) => { wc.on('will-attach-webview', (ev) => ev.preventDefault()); });
