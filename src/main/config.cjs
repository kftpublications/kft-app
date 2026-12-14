// Settings for the desktop app (Electron main process). CommonJS for Electron 11 (Node 12) and Electron 45.
//
// Centre builds start in kiosk mode by default. Settings come from, later ones winning:
//   1. the defaults below
//   2. <userData>/config.json                     (per user, e.g. ~/Library/Application Support/Krishnamurti Foundation/config.json)
//   3. a machine-wide file only an administrator can write:
//        macOS  /Library/Application Support/Krishnamurti Foundation/config.json
//        Linux  /etc/krishnamurti-foundation/config.json
//   4. command-line flags: --windowed (no kiosk, DevTools allowed: for development), --kiosk, --no-refresh, --refresh,
//      --idle-minutes=N; or the environment variable KFT_WINDOWED=1.
// Example config.json: { "kiosk": true, "refresh": false, "idleMinutes": 20 }
// "hardwareAcceleration": true re-enables the GPU on macOS Electron 11 (off by default there: Chromium 87 black-screen compositing on old Macs).
'use strict';
const { readFileSync } = require('fs');
const { join } = require('path');

const DEFAULTS = Object.freeze({
  kiosk: true, // full-screen kiosk: no Dock/menu bar, no Cmd+Tab / Force Quit, no Quit/Close/Hide/Minimize, no DevTools
  refresh: true, // check kfoundation.org / Podbean / the published library at startup and add anything new
  idleMinutes: 20, // reset to Home for the next visitor after this many idle minutes (never while audio/video plays)
});

function readJson(file) {
  try { const o = JSON.parse(readFileSync(file, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; }
}
function pick(o) {
  const out = {};
  if (typeof o.kiosk === 'boolean') out.kiosk = o.kiosk;
  if (typeof o.refresh === 'boolean') out.refresh = o.refresh;
  if (typeof o.hardwareAcceleration === 'boolean') out.hardwareAcceleration = o.hardwareAcceleration;
  const n = Number(o.idleMinutes);
  if (Number.isFinite(n) && n >= 1 && n <= 24 * 60) out.idleMinutes = Math.round(n);
  return out;
}
function systemConfigPath(platform = process.platform) {
  return platform === 'darwin' ? '/Library/Application Support/Krishnamurti Foundation/config.json' : platform === 'linux' ? '/etc/krishnamurti-foundation/config.json' : null;
}
function loadConfig({ userData, argv = process.argv, env = process.env, platform = process.platform } = {}) {
  const cfg = { ...DEFAULTS };
  if (userData) Object.assign(cfg, pick(readJson(join(userData, 'config.json'))));
  const sys = systemConfigPath(platform);
  if (sys) Object.assign(cfg, pick(readJson(sys)));
  if (env.KFT_WINDOWED === '1') cfg.kiosk = false;
  for (const a of argv.slice(1)) {
    if (a === '--windowed' || a === '--dev') cfg.kiosk = false;
    else if (a === '--kiosk') cfg.kiosk = true;
    else if (a === '--no-refresh') cfg.refresh = false;
    else if (a === '--refresh') cfg.refresh = true;
    else if (a.startsWith('--idle-minutes=')) Object.assign(cfg, pick({ idleMinutes: a.split('=')[1] }));
  }
  return cfg;
}

module.exports = { DEFAULTS, loadConfig, systemConfigPath };
