// Lifecycle tests for src/main/main.cjs (cold launch, kiosk entry, watchdog, staff exit, crash recovery) against a
// recording stand-in for Electron 11's API (tests/main-sim.cjs). The real-Mac behaviour still has to be checked on the
// Centre's Macs; this pins the order of calls and the recovery logic. Run: node tests/main-sim.mjs
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
let fails = 0; let n = 0;
const ok = (name, cond, info = '') => { n++; if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? '  — ' + info : '')); };
const run = (scenario, platform = 'darwin') => new Promise((res, rej) => execFile(process.execPath, [join(HERE, 'main-sim.cjs'), scenario, platform, mkdtempSync(join(tmpdir(), 'kftsim-'))], { timeout: 30000, maxBuffer: 1 << 24 }, (e, out, err) => { if (e) rej(new Error(scenario + ': ' + e.message + '\n' + err)); else res(JSON.parse(out)); }));
const ev = (r, name) => r.log.filter((x) => x.ev === name);
const first = (r, name, pred = () => true) => r.log.find((x) => x.ev === name && pred(x));
const names = ['cold', 'no-ready', 'watchdog-fail-once', 'watchdog-fail-always', 'second-instance', 'staff-exit-key', 'staff-exit-global', 'sigterm', 'blocked-keys', 'leave-full-screen', 'gpu-crash', 'renderer-gone', 'hw-override', 'refresh-blocked'];
const R = Object.fromEntries(await Promise.all(names.map(async (s) => [s, await run(s)])));
const L = { cold: await run('cold', 'linux'), staff: await run('staff-exit-key', 'linux') };

{ const r = R.cold; const w = first(r, 'new-window');
  ok('window options: no kiosk, no fullscreen (true or false) key', w && !w.data.keys.includes('kiosk') && !w.data.keys.includes('fullscreen'), w && w.data.keys.join(','));
  ok('window options: show:false, fullscreenable:true, primary display bounds', w.data.opts.show === false && w.data.opts.fullscreenable === true && w.data.opts.width === 1280 && w.data.opts.height === 800 && w.data.opts.x === 0 && w.data.opts.y === 0);
  ok('macOS Electron 11: hardware acceleration off before whenReady', first(r, 'disableHardwareAcceleration') && r.log.indexOf(first(r, 'disableHardwareAcceleration')) < r.log.indexOf(first(r, 'whenReady')));
  ok('app:// scheme privileged with corsEnabled', first(r, 'privileged').data[0].privileges.corsEnabled === true);
  const show = first(r, 'show'); const k = first(r, 'setKiosk', (x) => x.data === true);
  ok('window shown (and app focused with steal) before kiosk', show && k && show.t < k.t && first(r, 'app.focus', (x) => x.data && x.data.steal === true));
  ok('kiosk entered only after kft:ready (900 ms) and >= 350 ms after show', k.t >= 900 && k.t - show.t >= 350, `show ${show.t} ms, setKiosk ${k.t} ms`);
  ok('one setKiosk(true), watchdog ok, ends full screen and visible', ev(r, 'setKiosk').length === 1 && r.final.fs && r.final.visible && /watchdog attempt=0 .* ok/.test(r.startup));
  ok('startup.log has start, ready, window-created, did-finish-load, ready-to-show, kft:ready, show, setKiosk, enter-full-screen, watchdog', ['start', 'ready', 'window-created', 'did-finish-load', 'ready-to-show', 'kft:ready', 'show', 'setKiosk', 'enter-full-screen', 'watchdog'].every((e) => new RegExp('\\] ' + e + '\\b').test(r.startup)), r.startup.split('\n').length - 1 + ' lines');
  ok('old Saved Application State removed', r.savedState === false);
  ok('staff exit registered as a global shortcut (Cmd+Option+Shift+E)', ev(r, 'globalShortcut.register').some((x) => x.data === 'Command+Alt+Shift+E'));
}
{ const r = R['no-ready']; const k = first(r, 'setKiosk', (x) => x.data === true);
  ok('no kft:ready: window shown at ready-to-show, kiosk after the 6 s fallback', first(r, 'show').t < 500 && k && k.t >= 6000 && r.final.fs, `setKiosk ${k && k.t} ms`); }
{ const r = R['watchdog-fail-once']; const ks = ev(r, 'setKiosk');
  ok('watchdog: failed Space transition -> setKiosk(false), bounds reset, show, one retry that succeeds', ks.map((x) => x.data).join(',') === 'true,false,true' && first(r, 'setBounds') && r.final.fs && r.final.visible, ks.map((x) => x.data + '@' + x.t).join(' ')); }
{ const r = R['watchdog-fail-always']; const ks = ev(r, 'setKiosk');
  ok('watchdog: retry fails too -> kept a visible full-bounds window, no third attempt', ks.filter((x) => x.data === true).length === 2 && !r.final.kiosk && r.final.visible && /watchdog-fallback/.test(r.startup), ks.map((x) => x.data).join(',')); }
{ const r = R['second-instance'];
  ok('second instance: exit(0) at once, no window, no whenReady', ev(r, 'exit').length === 1 && ev(r, 'exit')[0].data === 0 && !first(r, 'new-window') && !first(r, 'whenReady')); }
for (const [s, r] of [['key (Option makes key "Œ", matched on code KeyE)', R['staff-exit-key']], ['global shortcut', R['staff-exit-global']], ['SIGTERM (launchctl stop)', R.sigterm]]) {
  const q = first(r, 'quit'); const u = first(r, 'globalShortcut.unregisterAll'); const kf = first(r, 'setKiosk', (x) => x.data === false);
  ok(`staff exit by ${s}: shortcuts unregistered, kiosk left, then quit`, q && u && kf && u.t <= q.t && kf.t <= q.t && (s.startsWith('key') ? first(r, 'prevented').data === true : true));
}
{ const b = first(R['blocked-keys'], 'blocked').data;
  ok('blocked keys matched on the physical key with Option held (Cmd+Opt+I "^", Cmd+Opt+F "ƒ"), Cmd+Q blocked, typing not blocked', b.devtoolsOption && b.fullscreenOption && b.quit && !b.plainLetter && !b.typingOption, JSON.stringify(b)); }
{ const r = R['leave-full-screen']; const sim = first(r, 'leave-sim'); const after = ev(r, 'setKiosk').filter((x) => x.t >= sim.t);
  ok('leave-full-screen: nothing synchronous; after ~350 ms setKiosk(false) then (150 ms) setKiosk(true); back in full screen', after.length >= 2 && after[0].data === false && after[0].t - sim.t >= 340 && after[1].data === true && after[1].t - after[0].t >= 140 && r.final.fs, after.map((x) => x.data + '@+' + (x.t - sim.t)).join(' ')); }
{ const r = R['gpu-crash'];
  ok('GPU crash (gpu-process-crashed + child-process-gone): one reload after 1 s', ev(r, 'reload').length === 1 && /gpu-process-crashed/.test(r.startup)); }
{ const r = R['renderer-gone'];
  ok('renderer crash: page reloaded once, logged', ev(r, 'reload').length === 1 && /render-process-gone/.test(r.startup)); }
ok('config "hardwareAcceleration": true keeps GPU rendering on', !first(R['hw-override'], 'disableHardwareAcceleration'));
{ const r = R['refresh-blocked']; const reqs = ev(r, 'net.request'); const states = ev(r, 'send').map((x) => x.data && x.data.state);
  ok('refresh preflight blocked at router: aborts after the 5 preflight requests (no full buildData fetch), fails silently', reqs.length === 5 && states.includes('checking') && states.includes('failed'), `requests=${reqs.length} states=${states.join(',')}`); }
{ const r = L.cold;
  ok('Linux: no disableHardwareAcceleration, no Saved State step, kiosk entered after show', !first(r, 'disableHardwareAcceleration') && first(r, 'show').t < first(r, 'setKiosk').t && r.final.fs);
  ok('Linux: staff exit Ctrl+Alt+Shift+E quits', !!first(L.staff, 'quit') && ev(r, 'globalShortcut.register').some((x) => x.data === 'Control+Alt+Shift+E')); }
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
