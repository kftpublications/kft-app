// Runs src/main/main.cjs against a recording stand-in for the Electron API, one scenario per process.
// Used by tests/main-sim.mjs. Usage: node tests/main-sim.cjs <scenario> <platform> <tmpdir>
'use strict';
const EventEmitter = require('events');
const Module = require('module');
const path = require('path');
const fs = require('fs');
const [scenario, platform, tmp] = process.argv.slice(2);
Object.defineProperty(process, 'platform', { value: platform });
Object.defineProperty(process.versions, 'electron', { value: '11.5.0', enumerable: true });
process.argv = [process.argv[0], 'app'];
const T0 = Date.now();
const log = [];
const rec = (ev, data) => log.push({ t: Date.now() - T0, ev, data: data === undefined ? null : data });
const S = { fsFail: scenario === 'watchdog-fail-once' ? 1 : scenario === 'watchdog-fail-always' ? 99 : 0, noReady: scenario === 'no-ready' };
const windows = [];
const userData = path.join(tmp, 'userData');
const home = path.join(tmp, 'home');
fs.mkdirSync(userData, { recursive: true });
if (scenario === 'hw-override') fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ hardwareAcceleration: true }));
fs.mkdirSync(path.join(home, 'Library', 'Saved Application State', 'org.kfoundation.desktop.savedState'), { recursive: true });

class WebContents extends EventEmitter {
  constructor(w) { super(); this.w = w; this.crashed = false; }
  reload() { rec('reload'); }
  isCrashed() { return this.crashed; }
  closeDevTools() {}
  send(ch, arg) { rec('send', { ch, state: arg && arg.state }); }
  setWindowOpenHandler() {}
}
class BrowserWindow extends EventEmitter {
  constructor(opts) {
    super(); this.opts = opts; this.visible = false; this.focused = false; this.kiosk = false; this.fs = false; this.destroyed = false;
    this.webContents = new WebContents(this); windows.push(this); this.id = windows.length;
    rec('new-window', { id: this.id, opts: Object.assign({}, opts, { webPreferences: undefined }), keys: Object.keys(opts) });
    app.emit('web-contents-created', {}, this.webContents);
  }
  static getAllWindows() { return windows.filter((w) => !w.destroyed); }
  loadURL(u) {
    rec('loadURL', u);
    setTimeout(() => this.webContents.emit('did-finish-load'), 40);
    setTimeout(() => this.emit('ready-to-show'), 80);
    if (!S.noReady) setTimeout(() => ipcMain.emit('kft:ready', { sender: this.webContents }), 900);
  }
  show() { rec('show', this.id); this.visible = true; this.focused = true; }
  focus() { this.focused = true; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  isFullScreen() { return this.fs; }
  isKiosk() { return this.kiosk; }
  isMinimized() { return false; }
  isDestroyed() { return this.destroyed; }
  restore() {}
  setClosable(v) { rec('setClosable', v); }
  setBounds(b) { rec('setBounds', b); }
  destroy() { rec('destroy', this.id); this.destroyed = true; this.emit('closed'); }
  setKiosk(v) {
    rec('setKiosk', v); const was = this.fs; this.kiosk = v;
    if (v) {
      if (S.fsFail > 0) { S.fsFail--; return; } // the Space transition silently fails: kiosk flag set, never full screen
      setTimeout(() => { this.fs = true; this.emit('enter-full-screen'); }, 200);
    } else if (was) { this.fs = false; setTimeout(() => this.emit('leave-full-screen'), 50); }
  }
}
const app = new EventEmitter();
Object.assign(app, {
  name: 'Krishnamurti Foundation',
  setName(n) { this.name = n; },
  getPath(n) { return n === 'home' ? home : userData; },
  getVersion() { return '1.0.0'; },
  requestSingleInstanceLock() { return scenario !== 'second-instance'; },
  whenReady() { rec('whenReady'); return new Promise((r) => setTimeout(r, 10)); },
  disableHardwareAcceleration() { rec('disableHardwareAcceleration'); },
  focus(o) { rec('app.focus', o); },
  quit() { rec('quit'); },
  exit(c) { rec('exit', c); },
});
const ipcMain = new EventEmitter(); ipcMain.handle = () => {};
const shortcuts = {};
const electron = {
  app, BrowserWindow, ipcMain,
  protocol: { registerSchemesAsPrivileged: (s) => rec('privileged', s), registerBufferProtocol: () => {} },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {} } } },
  net: {
    isOnline: () => scenario === 'refresh-blocked',
    request: (o) => {
      rec('net.request', o && o.url);
      const r = new EventEmitter(); r.setHeader = () => {}; r.abort = () => {};
      r.end = () => setTimeout(() => r.emit('error', new Error('blocked')), 10);
      return r;
    },
  },
  Menu: { setApplicationMenu() {}, buildFromTemplate: (t) => t },
  powerMonitor: new EventEmitter(),
  globalShortcut: { register(k, fn) { shortcuts[k] = fn; rec('globalShortcut.register', k); return true; }, unregisterAll() { rec('globalShortcut.unregisterAll'); } },
  screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1280, height: 800 } }) },
};
const origLoad = Module._load;
Module._load = function (req, parent, isMain) { return req === 'electron' ? electron : origLoad.apply(this, arguments); };

const key = (o) => Object.assign({ type: 'keyDown', meta: false, control: false, alt: false, shift: false }, o);
function input(w, o) { let prevented = false; w.webContents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, key(o)); return prevented; }
const W = () => windows[windows.length - 1];
const at = (ms, fn) => setTimeout(fn, ms);
require(path.join(__dirname, '..', 'src', 'main', 'main.cjs'));

const mod = platform === 'darwin' ? { meta: true } : { control: true };
switch (scenario) {
  case 'staff-exit-key': at(2500, () => rec('prevented', input(W(), Object.assign({ alt: true, shift: true, key: 'Œ', code: 'KeyE' }, mod)))); break;
  case 'staff-exit-global': at(2500, () => shortcuts[platform === 'darwin' ? 'Command+Alt+Shift+E' : 'Control+Alt+Shift+E']()); break;
  case 'blocked-keys': at(1500, () => {
    rec('blocked', {
      devtoolsOption: input(W(), Object.assign({ alt: true, key: '^', code: 'KeyI' }, mod)),
      fullscreenOption: input(W(), Object.assign({ alt: true, key: 'ƒ', code: 'KeyF' }, mod)),
      quit: input(W(), Object.assign({ key: 'q', code: 'KeyQ' }, mod)),
      plainLetter: input(W(), { key: 'a', code: 'KeyA' }),
      typingOption: input(W(), { alt: true, key: 'é', code: 'KeyE' }),
    });
  }); break;
  case 'leave-full-screen': at(4500, () => { const w = W(); rec('leave-sim'); w.fs = false; w.emit('leave-full-screen'); }); break;
  case 'gpu-crash': at(4000, () => { app.emit('gpu-process-crashed', {}, false); app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' }); }); break;
  case 'renderer-gone': at(4000, () => { const w = W(); w.webContents.crashed = true; w.webContents.emit('render-process-gone', {}, { reason: 'crashed' }); }); break;
  case 'sigterm': at(2500, () => process.emit('SIGTERM')); break;
  default: break;
}
const END = { 'no-ready': 10500, 'watchdog-fail-always': 9000, 'watchdog-fail-once': 8000, 'leave-full-screen': 9000, 'gpu-crash': 6000, 'renderer-gone': 6000 }[scenario] || 5000;
setTimeout(() => {
  let startup = '';
  try { startup = fs.readFileSync(path.join(userData, 'startup.log'), 'utf8'); } catch (e) {}
  const savedState = fs.existsSync(path.join(home, 'Library', 'Saved Application State', 'org.kfoundation.desktop.savedState'));
  const w = W();
  process.stdout.write(JSON.stringify({ log, startup, savedState, final: w ? { visible: w.visible, fs: w.fs, kiosk: w.kiosk, destroyed: w.destroyed } : null, windows: windows.length }));
  origLoad('process').exit(0);
}, END);
