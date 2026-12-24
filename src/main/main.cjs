// Krishnamurti Foundation desktop app: Electron main process.
// Runs on Electron 11.5 (Chromium 87, Node 12.18: the macOS build for the Centre's Macs, OS X 10.10 and later) and on
// Electron 45 (the Linux build). CommonJS only; Node 12 / Electron 11 APIs only (no protocol.handle, net.fetch,
// Readable.toWeb, AbortSignal.timeout, setWindowOpenHandler without a fallback, or node: imports).
// - Serves the UI from the app bundle over a private app://kft/ origin (registerBufferProtocol).
// - Data: bundled snapshot (app/data) with an optional refreshed overlay in userData/data written at startup.
// - YouTube embeds get an https Referer that names this app (embeds without one fail with error 153).
// - Centre kiosk mode by default (see config.cjs); no external links, no browser windows, a fixed network allowlist.
// - No analytics, no accounts, no remote code.
'use strict';
const { app, BrowserWindow, protocol, session, ipcMain, net, Menu, powerMonitor, globalShortcut, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { loadConfig } = require('./config.cjs');
const { allowRequest, EMBED_RE } = require('./network.cjs');
const lib = require('../shared/build-lib.cjs');
const { writeData } = require('../shared/write-data.cjs');

const { join, extname, normalize } = path;
const ROOT = join(__dirname, '..', '..');
const APP_DIR = join(ROOT, 'app');
const APP_ID = 'org.kfoundation.desktop';
const REFERER = 'https://' + APP_ID + '/';
app.setName('Krishnamurti Foundation');
const USER = app.getPath('userData');
const OVERLAY = join(USER, 'data');
const CONFIG = loadConfig({ userData: USER });
const KIOSK = CONFIG.kiosk;
const IS_MAC = process.platform === 'darwin';
let allowQuit = !KIOSK; // set by the staff exit shortcut or a system shutdown
// Chromium 87 (Electron 11) on older Macs can fail GPU compositing and show a black window: use software rendering
// there unless config.json sets "hardwareAcceleration": true.
const ELECTRON_MAJOR = Number(String(process.versions.electron || '0').split('.')[0]);
if (IS_MAC && ELECTRON_MAJOR <= 11 && CONFIG.hardwareAcceleration !== true) app.disableHardwareAcceleration();

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

// ---------- app://kft/ ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.gz': 'application/octet-stream', '.pack': 'application/octet-stream', '.txt': 'text/plain' };
const TEXT_TYPES = ['text/html', 'text/javascript', 'text/css', 'application/json', 'text/plain'];
const exists = (p) => fsp.access(p).then(() => true, () => false);
// Bundled files never change while the app runs: small ones are kept in memory after the first request.
// Overlay files (written by the refresh) are read fresh. Large packs are read by byte range only.
const MEM = new Map();
const MEM_MAX = 4 * 1048576;
function header(req, name) { const h = req.headers || {}; for (const k of Object.keys(h)) if (k.toLowerCase() === name) return String(h[k]); return ''; }
function respond(status, type, data, extra) {
  const r = { statusCode: status, mimeType: type || 'application/octet-stream', data, headers: Object.assign({ 'Accept-Ranges': 'bytes' }, extra || {}) };
  if (TEXT_TYPES.indexOf(r.mimeType) >= 0) r.charset = 'utf-8';
  return r;
}
async function readRange(file, start, end) {
  const fh = await fsp.open(file, 'r');
  try { const buf = Buffer.alloc(end - start + 1); if (buf.length) await fh.read(buf, 0, buf.length, start); return buf; } finally { await fh.close(); }
}
async function serveFile(file, req, bundled) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  const range = header(req, 'range');
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new Error('not a file');
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const se = range.slice(6).split('-');
    const start = se[0] === '' ? Math.max(0, st.size - Number(se[1])) : Number(se[0]);
    const end = se[0] === '' || se[1] === '' ? st.size - 1 : Math.min(Number(se[1]), st.size - 1);
    if (start > end || start >= st.size) return respond(416, type, Buffer.alloc(0), { 'Content-Range': 'bytes */' + st.size });
    return respond(206, type, await readRange(file, start, end), { 'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size, 'Content-Length': String(end - start + 1) });
  }
  let buf = bundled ? MEM.get(file) : null;
  if (!buf) { buf = await fsp.readFile(file); if (bundled && buf.length <= MEM_MAX) MEM.set(file, buf); }
  return respond(200, type, buf, { 'Content-Length': String(buf.length) });
}
async function handleApp(req) {
  let p;
  try {
    const url = new URL(req.url);
    if (url.host !== 'kft') return respond(404, 'text/plain', Buffer.from('not found'));
    p = normalize(decodeURIComponent(url.pathname)).replace(/\\/g, '/');
  } catch (e) { return respond(400, 'text/plain', Buffer.from('bad request')); }
  if (p.indexOf('..') >= 0) return respond(403, 'text/plain', Buffer.from('forbidden'));
  if (p === '/' || p === '') p = '/index.html';
  try {
    if (p.startsWith('/data/')) {
      const o = join(OVERLAY, p.slice(6));
      if (await exists(o)) return await serveFile(o, req, false);
    }
    return await serveFile(join(APP_DIR, p), req, true);
  } catch (e) { return respond(404, 'text/plain', Buffer.from('not found')); }
}
function registerProtocol() {
  protocol.registerBufferProtocol('app', (req, cb) => { handleApp(req).then(cb, () => cb(respond(500, 'text/plain', Buffer.from('error')))); });
}

// ---------- startup log ----------
// One line per lifecycle event in <userData>/startup.log, kept under ~50 KB (trimmed to the newest half when full).
// Nothing personal is written: event names, window state and error text only.
const LOG = join(USER, 'startup.log');
const LOG_MAX = 50 * 1024;
let logBytes = -1;
function slog(ev, extra) {
  try {
    if (logBytes < 0) { fs.mkdirSync(USER, { recursive: true }); try { logBytes = fs.statSync(LOG).size; } catch (e) { logBytes = 0; } }
    if (logBytes > LOG_MAX) {
      const keep = fs.readFileSync(LOG, 'utf8').slice(-Math.floor(LOG_MAX / 2));
      const tail = keep.slice(keep.indexOf('\n') + 1);
      fs.writeFileSync(LOG, tail); logBytes = Buffer.byteLength(tail);
    }
    const line = new Date().toISOString() + ' [' + process.pid + '] ' + ev + (extra !== undefined && extra !== '' ? ' ' + String(extra).replace(/\s+/g, ' ').slice(0, 300) : '') + '\n';
    fs.appendFileSync(LOG, line); logBytes += Buffer.byteLength(line);
  } catch (e) {}
}

// macOS Saved Application State can bring back a window in a broken full-screen Space on the next launch.
// The bundle also sets NSQuitAlwaysKeepsWindows=false; this removes any state an earlier build left behind.
function clearSavedState() {
  if (!IS_MAC) return;
  try {
    const p = join(app.getPath('home'), 'Library', 'Saved Application State', APP_ID + '.savedState');
    if (!fs.existsSync(p)) return;
    if (fs.rmSync) fs.rmSync(p, { recursive: true, force: true }); else fs.rmdirSync(p, { recursive: true });
    slog('saved-state-cleared');
  } catch (e) { slog('saved-state-clear-failed', e && e.message); }
}

// ---------- window ----------
let win = null;
const primaryBounds = () => screen.getPrimaryDisplay().bounds;
const alive = (w) => !!w && !w.isDestroyed();
function focusApp(w) {
  try { if (IS_MAC && typeof app.focus === 'function') app.focus({ steal: true }); } catch (e) {}
  try { if (alive(w)) w.focus(); } catch (e) {}
}
const winState = (w) => alive(w) ? 'visible=' + w.isVisible() + ' focused=' + w.isFocused() + ' fullscreen=' + w.isFullScreen() + ' kiosk=' + w.isKiosk() : 'destroyed';

// Centre kiosk: visitors cannot quit, close, hide or minimise the app. Staff leave with the escape shortcut
// (Cmd+Option+Shift+E on a Mac, Ctrl+Alt+Shift+E on Linux); a system shutdown/restart is always allowed.
// On macOS a window created with closable:false cancels app.quit() (NativeWindowMac::Close refuses it), so the
// staff exit first makes the window closable and leaves kiosk, then quits; app.exit() is the fallback if anything still holds.
function staffQuit() {
  if (allowQuit && staffQuit.done) return;
  staffQuit.done = true;
  allowQuit = true;
  slog('staff-exit');
  try { globalShortcut.unregisterAll(); } catch (e) {}
  try { if (alive(win)) { win.setClosable(true); if (win.isKiosk()) win.setKiosk(false); } } catch (e) {}
  app.quit();
  setTimeout(() => app.exit(0), 1500);
}
const STAFF_KEYS = IS_MAC ? ['Command+Alt+Shift+E', 'Command+Alt+Shift+Q'] : ['Control+Alt+Shift+E', 'Control+Alt+Shift+Q'];
// Matched on the physical key (input.code): with Option held, macOS reports input.key as 'Œ'/'´', never 'e'/'q'.
// E is the documented key. Q is kept only as a fallback: Cmd+Option+Shift+Q is macOS's own "Log Out" shortcut,
// which the kiosk's presentation options swallow on most Macs before the app sees it.
const isStaffQuit = (i) => i.type === 'keyDown' && i.shift && i.alt && (IS_MAC ? i.meta : i.control) && (i.code === 'KeyE' || i.code === 'KeyQ');
// shortcuts that would leave, hide, reload or inspect the app (blocked in kiosk mode). Letters are checked on the
// typed key and, with Option/Alt held on a Mac, also on the physical key (Option turns 'i' into '^', 'f' into 'ƒ', …).
function isBlockedKey(i) {
  if (i.type !== 'keyDown') return false;
  const keys = [String(i.key).toLowerCase()];
  const m = /^Key([A-Z])$/.exec(String(i.code || ''));
  if (m && IS_MAC && i.alt) keys.push(m[1].toLowerCase());
  const any = (list) => keys.some((k) => list.indexOf(k) >= 0);
  const mod = IS_MAC ? i.meta : i.control;
  if (any(['f11', 'f12', 'f5'])) return true;
  if (mod && any(['q', 'w', 'h', 'm', 'r', 'n', 't', 'o', 'p', 's', 'u', ','])) return true;
  if (mod && i.alt && any(['i', 'j', 'c', 'f', 'h', 'm', 'q', 'w', 'escape'])) return true; // DevTools, hide others, full screen, force quit
  if (mod && i.shift && any(['i', 'j', 'c', 'r', 'delete', 'backspace'])) return true;
  if (IS_MAC && i.meta && i.control && any(['f', 'q'])) return true; // leave full screen, lock screen
  if (!IS_MAC && i.alt && any(['f4', 'home'])) return true;
  return false;
}
// No other windows, no navigation away from app://kft/, frames only for the youtube-nocookie embed.
// Nothing is ever handed to a browser (no shell.openExternal anywhere in the app).
function lockNavigation(wc) {
  if (typeof wc.setWindowOpenHandler === 'function') wc.setWindowOpenHandler(() => ({ action: 'deny' })); // Electron 12+
  else wc.on('new-window', (e) => e.preventDefault()); // Electron 11
  wc.on('will-navigate', (e, url) => { if (!String(url).startsWith('app://kft/')) e.preventDefault(); });
  wc.on('will-redirect', (e, url, isInPlace, isMainFrame) => { if (isMainFrame && !String(url).startsWith('app://kft/')) e.preventDefault(); });
  // Electron 25+ only (the Linux build); on Electron 11 the webRequest allowlist blocks the same frame loads
  wc.on('will-frame-navigate', (e) => { const url = String(e.url || ''); if (e.isMainFrame ? !url.startsWith('app://kft/') : !(EMBED_RE.test(url) || url === 'about:blank' || url === 'about:srcdoc')) e.preventDefault(); });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  if (KIOSK) wc.on('context-menu', (e) => e.preventDefault());
}

// ---- crash / hang recovery (kiosk): reload the page, or recreate the window, with a capped back-off ----
const RECOVER_DELAYS = [1000, 3000, 10000, 30000, 60000];
let recoverTimes = [];
let recoverTimer = null;
let lastRecoverAt = 0;
function recover(reason, recreate) {
  slog('recover-request', reason + (recreate ? ' (recreate)' : ''));
  if (!KIOSK || allowQuit) return;
  const now = Date.now();
  if (now - lastRecoverAt < 1500) return; // one crash often raises two events (gpu-process-crashed + child-process-gone)
  lastRecoverAt = now;
  recoverTimes = recoverTimes.filter((t) => now - t < 10 * 60000);
  if (recoverTimes.length >= 6) {
    // six recoveries in ten minutes: stop the loop, try once more in five minutes
    slog('recover-capped', reason);
    clearTimeout(recoverTimer);
    recoverTimer = setTimeout(() => { recoverTimes = []; recover('capped-retry: ' + reason, true); }, 5 * 60000);
    return;
  }
  const delay = RECOVER_DELAYS[Math.min(recoverTimes.length, RECOVER_DELAYS.length - 1)];
  recoverTimes.push(now);
  clearTimeout(recoverTimer);
  recoverTimer = setTimeout(() => {
    if (allowQuit) return;
    const crashed = alive(win) && typeof win.webContents.isCrashed === 'function' && win.webContents.isCrashed();
    if (recreate || !alive(win)) { slog('recover', 'recreate window: ' + reason); recreateWindow(); }
    else { slog('recover', (crashed ? 'reload crashed page: ' : 'reload: ') + reason); win.webContents.reload(); }
  }, delay);
}
function recreateWindow() {
  const old = win;
  win = null;
  createWindow();
  if (alive(old)) { old._kftReplaced = true; try { old.destroy(); } catch (e) {} }
}

// ---- show, then kiosk, then check ----
// Electron 11 on macOS: a window created hidden with kiosk/fullscreen set, or with fullscreen:false (which also sets
// fullscreenable=false in native_window.cc and breaks setKiosk), can come up as a black full-screen Space. So the window
// is created normal-sized at the display bounds with fullscreenable:true and no kiosk/fullscreen option, shown when the
// page has painted (kft:ready from the renderer, ready-to-show, or a 6 s fallback), activated, and only then put into
// kiosk. A watchdog checks that the Space transition really happened (Electron 11.5 has no "failed to enter full
// screen" event) and recovers once; if that fails too the app stays a focused full-bounds window, never a black screen.
const READY_FALLBACK_MS = 6000;
const KIOSK_SETTLE_MS = 350;
const WATCHDOG_MS = 2500;
function enterKiosk(w, attempt) {
  if (!alive(w) || allowQuit || w._kftReplaced) return;
  w._kftKioskSettling = true;
  slog('setKiosk', 'true attempt=' + attempt);
  try { w.setKiosk(true); } catch (e) { slog('setKiosk-error', e && e.message); }
  clearTimeout(w._kftWatchdog);
  w._kftWatchdog = setTimeout(() => kioskWatchdog(w, attempt), WATCHDOG_MS);
}
function kioskWatchdog(w, attempt) {
  if (!alive(w) || allowQuit || w._kftReplaced) return;
  const ok = w.isVisible() && w.isFullScreen();
  slog('watchdog', 'attempt=' + attempt + ' ' + winState(w) + (ok ? ' ok' : ' FAILED'));
  if (ok) { w._kftKioskSettling = false; if (!w.isFocused()) focusApp(w); return; }
  w._kftKioskSettling = true; // leave-full-screen from the recovery below must not re-enter kiosk on its own
  try { if (w.isKiosk()) w.setKiosk(false); } catch (e) {}
  setTimeout(() => {
    if (!alive(w) || allowQuit || w._kftReplaced) return;
    try { w.setBounds(primaryBounds()); } catch (e) {}
    w.show(); focusApp(w);
    if (attempt < 1) { slog('watchdog-retry'); setTimeout(() => enterKiosk(w, attempt + 1), 150); }
    else { w._kftKioskFallback = true; slog('watchdog-fallback', 'kept a focused full-bounds window ' + winState(w)); }
  }, 300);
}

let readyHandler = null; // kft:ready from the current window's renderer
function createWindow() {
  const bounds = KIOSK ? primaryBounds() : null;
  // NB: no kiosk, fullscreen (true OR false) here; see above.
  const w = new BrowserWindow({
    ...(bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : { width: 1440, height: 900 }),
    minWidth: 1024, minHeight: 680, title: 'Krishnamurti Foundation', backgroundColor: '#ffffff',
    show: false, fullscreenable: true, autoHideMenuBar: KIOSK, closable: !KIOSK, minimizable: !KIOSK,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, enableRemoteModule: false, webSecurity: true, spellcheck: false, devTools: !KIOSK, backgroundThrottling: false },
  });
  win = w;
  slog('window-created', bounds ? 'kiosk bounds=' + bounds.width + 'x' + bounds.height + '@' + bounds.x + ',' + bounds.y : 'windowed');
  let shownAt = 0; let painted = false; let kioskQueued = false;
  const maybeKiosk = () => {
    if (!KIOSK || kioskQueued || !shownAt || !painted || !alive(w)) return;
    kioskQueued = true;
    setTimeout(() => enterKiosk(w, 0), Math.max(0, KIOSK_SETTLE_MS - (Date.now() - shownAt)) + 50);
  };
  const reveal = (why) => {
    if (!alive(w) || w._kftReplaced) return;
    if (!shownAt) { shownAt = Date.now(); w.show(); focusApp(w); slog('show', why); }
    maybeKiosk();
  };
  readyHandler = (sender) => {
    if (!alive(w) || sender !== w.webContents) return;
    slog('kft:ready', painted ? 'again' : '');
    if (!painted) { painted = true; reveal('kft:ready'); }
  };
  w.once('ready-to-show', () => { slog('ready-to-show'); reveal('ready-to-show'); });
  setTimeout(() => { if (!alive(w)) return; if (!painted) { painted = true; slog('ready-fallback', READY_FALLBACK_MS + ' ms'); } reveal('fallback'); }, READY_FALLBACK_MS);
  w.on('enter-full-screen', () => slog('enter-full-screen'));
  w.webContents.on('did-finish-load', () => slog('did-finish-load'));
  w.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame === false || code === -3) return; // a frame (YouTube) or an aborted load
    slog('did-fail-load', code + ' ' + desc);
    reveal('did-fail-load');
    recover('did-fail-load ' + code);
  });
  w.webContents.on('render-process-gone', (e, d) => { slog('render-process-gone', d && d.reason); reveal('render-process-gone'); recover('render-process-gone ' + (d && d.reason)); });
  w.webContents.on('crashed', () => { slog('renderer-crashed'); reveal('crashed'); recover('renderer-crashed'); }); // Electron 11
  w.on('unresponsive', () => {
    slog('unresponsive');
    clearTimeout(w._kftHang);
    w._kftHang = setTimeout(() => { if (alive(w) && !w._kftReplaced) recover('unresponsive for 15 s', true); }, 15000);
  });
  w.on('responsive', () => { if (w._kftHang) { clearTimeout(w._kftHang); w._kftHang = null; slog('responsive'); } });
  w.on('close', (e) => { if (!allowQuit && !w._kftReplaced) e.preventDefault(); });
  w.on('closed', () => { if (win === w) win = null; });
  if (KIOSK) {
    w.on('minimize', () => { w.restore(); focusApp(w); });
    // Never call setKiosk(true) synchronously here: it is a no-op while is_kiosk_ is still true, and it collides with the
    // Space exit animation on macOS 10.13+. Wait, check, then toggle kiosk off and on. Capped so it can never loop.
    w.on('leave-full-screen', () => {
      slog('leave-full-screen');
      if (allowQuit || w._kftKioskSettling || w._kftKioskFallback || w._kftReplaced) return;
      const now = Date.now();
      w._kftRekiosk = (w._kftRekiosk || []).filter((t) => now - t < 60000);
      if (w._kftRekiosk.length >= 5) { slog('rekiosk-capped'); return; }
      w._kftRekiosk.push(now);
      setTimeout(() => {
        if (allowQuit || !alive(w) || w.isFullScreen()) return;
        w._kftKioskSettling = true;
        try { w.setKiosk(false); } catch (e) {}
        setTimeout(() => { if (!allowQuit && alive(w) && !w.isFullScreen()) { focusApp(w); enterKiosk(w, 0); } }, 150);
      }, 350);
    });
    w.webContents.on('devtools-opened', () => w.webContents.closeDevTools());
  }
  w.webContents.on('before-input-event', (e, input) => {
    if (isStaffQuit(input)) { e.preventDefault(); staffQuit(); return; }
    if (KIOSK && isBlockedKey(input)) e.preventDefault();
  });
  w.loadURL('app://kft/index.html');
  w.webContents.once('did-finish-load', () => { if (CONFIG.refresh) setTimeout(refreshData, 1500); });
  return w;
}

function secureSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'fullscreen'));
  if (typeof ses.setPermissionCheckHandler === 'function') ses.setPermissionCheckHandler((wc, permission) => permission === 'fullscreen');
  // Allowlist: the app's own files and the YouTube embed / Podbean audio hosts. The startup refresh (main process only)
  // may also reach the library sources, and only when it is enabled.
  const opts = { kiosk: KIOSK, dataHosts: CONFIG.refresh ? lib.ALLOWED_HOSTS : null };
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => cb({ cancel: !allowRequest(d, opts) }));
  // YouTube's embedded player needs an https Referer; pages on app:// send none. Identify the app instead.
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/embed/*'] }, (d, cb) => {
    const hdr = d.requestHeaders;
    const ref = hdr.Referer || hdr.referer || '';
    if (!/^https:\/\//.test(ref)) { delete hdr.referer; hdr.Referer = REFERER; }
    cb({ requestHeaders: hdr });
  });
}

// ---------- IPC (fixed, small bridge; see preload.cjs) ----------
// No downloads: the Centre's shared Macs keep no podcast files (Saved and offline listening were removed).
ipcMain.handle('kft:config', () => ({ kiosk: KIOSK, idleMinutes: CONFIG.idleMinutes, refresh: CONFIG.refresh }));
ipcMain.handle('kft:version', () => app.getVersion());
// one-way: the renderer has drawn Home (two animation frames after the first route()); the window is shown and kiosk entered after this
ipcMain.on('kft:ready', (e) => { if (readyHandler) readyHandler(e.sender); });

// ---------- optional live refresh at startup (config "refresh") ----------
// HTTP GET through Electron's net module (Electron 11 has no net.fetch); follows redirects; resolves null on failure.
function httpGet(url, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let done = false; let timer = null; let req;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    try { lib.assertAllowed(url); req = net.request({ url, redirect: 'follow' }); } catch (e) { resolve(null); return; }
    req.setHeader('User-Agent', 'KFT-Desktop/' + app.getVersion());
    for (const k of Object.keys(opts.headers || {})) req.setHeader(k, opts.headers[k]);
    timer = setTimeout(() => { try { req.abort(); } catch (e) {} finish(null); }, opts.timeout || 60000);
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => finish({ status: res.statusCode, headers: res.headers || {}, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => finish(null));
    });
    req.on('error', () => finish(null));
    req.end();
  });
}
const hdr1 = (res, name) => { if (!res) return ''; const v = res.headers[name] || res.headers[name.toLowerCase()]; return Array.isArray(v) ? String(v[0]) : String(v || ''); };
const STATE = join(OVERLAY, 'refresh-state.json');
// Cheap check first: has anything changed since the last refresh? (published library ETag, RSS ETags, WordPress items
// modified since the last build). Returns the new state, or null when nothing changed.
async function changedSince(since) {
  let prev = {};
  try { prev = JSON.parse(await fsp.readFile(STATE, 'utf8')); } catch (e) {}
  const S = lib.SOURCES;
  const wp = (t) => S.wp + t + '?per_page=1&_fields=id' + (since ? '&modified_after=' + encodeURIComponent(since) : '');
  const urls = [S.pub + 'coverage.json', S.rss.uoc, S.rss.collection, wp('pages'), wp('kft_transcript')];
  const res = await Promise.all(urls.map((u) => httpGet(u, { timeout: 20000, headers: { 'Cache-Control': 'no-cache' } })));
  if (res.some((r) => !r || r.status >= 400)) throw new Error('preflight failed');
  const state = { pub: hdr1(res[0], 'ETag') || res[0].text.length, uoc: hdr1(res[1], 'ETag') || res[1].text.length, col: hdr1(res[2], 'ETag') || res[2].text.length };
  const wpChanged = Number(hdr1(res[3], 'X-WP-Total') || 1) > 0 || Number(hdr1(res[4], 'X-WP-Total') || 1) > 0;
  const same = since && !wpChanged && prev.pub === state.pub && prev.uoc === state.uoc && prev.col === state.col;
  return same ? null : state;
}
let refreshing = false;
async function refreshData() {
  if (refreshing || !win) return;
  if (typeof net.isOnline === 'function' && !net.isOnline()) { win.webContents.send('kft:data', { state: 'offline' }); return; }
  refreshing = true;
  win.webContents.send('kft:data', { state: 'checking' });
  try {
    const base = (await exists(join(OVERLAY, 'refresh-meta.json'))) ? OVERLAY : join(APP_DIR, 'data');
    const meta = JSON.parse(await fsp.readFile(join(base, 'refresh-meta.json'), 'utf8'));
    const prevCov = JSON.parse(await fsp.readFile(join(base, 'coverage.json'), 'utf8'));
    const prevTopics = JSON.parse(await fsp.readFile(join(base, 'topics.json'), 'utf8'));
    const since = String(meta.generatedAt || '').replace(/Z$/, '');
    const state = await changedSince(since);
    if (state === null) { win.webContents.send('kft:data', { state: 'current' }); return; }
    const get = async (url) => { const r = await httpGet(url); if (!r) return null; if (r.status === 400 && /[?&]page=/.test(url)) return '[]'; return r.status >= 200 && r.status < 300 ? r.text : null; };
    const io = {
      text: get,
      json: async (u) => { const t = await get(u); try { return t ? JSON.parse(t) : null; } catch (e) { return null; } },
      listAll: async (b, fields, s) => {
        const q = (p) => b + '?per_page=100&page=' + p + '&_fields=' + fields + '&orderby=id&order=desc' + (s ? '&modified_after=' + encodeURIComponent(s) : '');
        let all = []; for (let p = 1; p < 60; p++) { const t = await get(q(p)); if (t == null) return p === 1 ? null : all; let arr; try { arr = JSON.parse(t); } catch (e) { break; } all = all.concat(arr); if (arr.length < 100) break; }
        return all;
      },
    };
    const out = await lib.buildData(io, { mode: 'refresh', prev: { readIndex: meta, topics: prevTopics.topics }, since });
    // only accept a refresh whose core libraries arrived; otherwise keep what we have
    if (!out.catalog.videos.length || !out.shows.uoc.count || !out.shows.collection.count) throw new Error('incomplete refresh');
    await fsp.mkdir(OVERLAY, { recursive: true });
    await writeData(OVERLAY, out, { overlay: true, prevMeta: meta, prevTopics: prevTopics.topics });
    await fsp.writeFile(STATE, JSON.stringify(state));
    const c = out.coverage; const diff = [];
    const d = (n, a, b) => { if (b > a) diff.push('+' + (b - a) + ' ' + n); };
    d('videos', prevCov.videosTotal, c.videosTotal); d('podcast episodes', prevCov.listen.podcastEpisodes, c.listen.podcastEpisodes);
    d('transcripts', prevCov.read.transcripts, c.read.transcripts); d('articles', prevCov.read.articles, c.read.articles); d('book extracts', prevCov.read.extracts, c.read.extracts);
    if (win) win.webContents.send('kft:data', { state: 'updated', added: diff.join(', ') });
  } catch (e) {
    // a failed check (e.g. the sources are blocked at the router) is silent: the bundled copy is shown, no error badge
    if (win) win.webContents.send('kft:data', { state: 'failed' });
  } finally { refreshing = false; }
}

// A newer app build ships a newer snapshot: drop an older refresh overlay so it cannot shadow the bundle, and drop an
// overlay made against a different bundled text pack (its byte offsets would point into the wrong file).
async function dropStaleOverlay() {
  try {
    const o = JSON.parse(await fsp.readFile(join(OVERLAY, 'coverage.json'), 'utf8'));
    const b = JSON.parse(await fsp.readFile(join(APP_DIR, 'data', 'coverage.json'), 'utf8'));
    if (String(o.generatedAt) < String(b.generatedAt) || String(o.packId || '') !== String(b.packId || '')) await (fsp.rm ? fsp.rm(OVERLAY, { recursive: true, force: true }) : fsp.rmdir(OVERLAY, { recursive: true }));
  } catch (e) {}
}

slog('start', 'v' + app.getVersion() + ' electron ' + process.versions.electron + ' ' + process.platform + '/' + process.arch + (KIOSK ? ' kiosk' : ' windowed') + (IS_MAC && ELECTRON_MAJOR <= 11 && CONFIG.hardwareAcceleration !== true ? ' software-rendering' : ''));
// A second copy exits at once, before anything is registered, so it can never race into createWindow().
if (!app.requestSingleInstanceLock()) {
  allowQuit = true;
  slog('second-instance-exit');
  app.exit(0);
} else {
  app.on('second-instance', () => { slog('second-instance'); if (alive(win)) { if (win.isMinimized()) win.restore(); win.show(); focusApp(win); } });
  app.on('web-contents-created', (e, wc) => lockNavigation(wc));
  // GPU process crash (Electron 11 event, and child-process-gone on Electron 11.? / 12+): reload the page
  app.on('gpu-process-crashed', (e, killed) => { slog('gpu-process-crashed', killed ? 'killed' : ''); recover('gpu-process-crashed'); });
  app.on('child-process-gone', (e, d) => { slog('child-process-gone', d && (d.type + ' ' + d.reason)); if (d && d.type === 'GPU') recover('gpu ' + d.reason); });
  app.on('render-process-gone', (e, wc, d) => { slog('app render-process-gone', d && d.reason); });
  process.on('uncaughtException', (err) => { slog('uncaughtException', err && (err.stack || err.message)); });
  process.on('unhandledRejection', (err) => { slog('unhandledRejection', err && (err.stack || err.message || err)); });

  app.whenReady().then(async () => {
    slog('ready');
    await dropStaleOverlay();
    registerProtocol();
    secureSession();
    Menu.setApplicationMenu(appMenu());
    // system-wide hot key as well as the menu and before-input-event: works whatever has focus (the YouTube frame) and
    // even when the page hangs, since it is handled in the main process
    for (const k of STAFF_KEYS) { try { if (!globalShortcut.register(k, staffQuit)) slog('shortcut-not-registered', k); } catch (e) { slog('shortcut-error', k); } }
    app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (e) {} slog('will-quit'); });
    // a system shutdown/restart/log-out or admin launchctl stop must not be blocked by the kiosk
    powerMonitor.on('shutdown', () => { allowQuit = true; slog('shutdown'); });
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { slog('signal', sig); staffQuit(); });
    clearSavedState();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else if (alive(win)) { win.show(); focusApp(win); } });
  }).catch((e) => { slog('startup-error', e && (e.stack || e.message)); });
  app.on('before-quit', (e) => { if (!allowQuit) e.preventDefault(); });
  app.on('window-all-closed', () => { if (!IS_MAC || allowQuit) app.quit(); });
}

// Kiosk: only the staff exit and editing (copy/paste in the search field). No Quit, Close, Hide, Minimize, Reload or DevTools.
function appMenu() {
  const staff = { label: 'Staff exit', accelerator: IS_MAC ? 'Command+Alt+Shift+E' : 'Control+Alt+Shift+E', click: staffQuit };
  if (KIOSK) return IS_MAC ? Menu.buildFromTemplate([{ label: app.name, submenu: [staff] }, { role: 'editMenu' }]) : null;
  return Menu.buildFromTemplate([
    ...(IS_MAC ? [{ role: 'appMenu' }] : [{ label: 'File', submenu: [{ role: 'quit' }] }]), { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]);
}
