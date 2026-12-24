// Unit tests for src/main/network.cjs (request allowlist) and src/main/config.cjs (settings precedence).
// Pure Node, no browser required. Run: node tests/network.mjs   (also part of tests/run.sh)
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { allowRequest } = require('../src/main/network.cjs');
const { loadConfig } = require('../src/main/config.cjs');
const lib = require('../src/shared/build-lib.cjs');

let fails = 0; let n = 0;
const ok = (name, cond, info = '') => { n++; if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? '  — ' + info : '')); };

const kioskOnly = { kiosk: true, dataHosts: null };
const kioskRefresh = { kiosk: true, dataHosts: lib.ALLOWED_HOSTS };
const windowed = { kiosk: false, dataHosts: null };

const reqCases = [
  ['app://kft/ mainFrame allowed', { url: 'app://kft/index.html', resourceType: 'mainFrame', webContentsId: 1 }, kioskOnly, true],
  ['app://other/ blocked', { url: 'app://other/index.html', resourceType: 'mainFrame', webContentsId: 1 }, kioskOnly, false],
  ['external mainFrame blocked (YouTube)', { url: 'https://www.youtube.com/watch?v=NNgOetb7g6c', resourceType: 'mainFrame', webContentsId: 1 }, kioskOnly, false],
  ['external mainFrame blocked (youtube-nocookie)', { url: 'https://www.youtube-nocookie.com/embed/NNgOetb7g6c', resourceType: 'mainFrame', webContentsId: 1 }, kioskOnly, false],
  ['youtube-nocookie embed subFrame allowed', { url: 'https://www.youtube-nocookie.com/embed/NNgOetb7g6c?autoplay=1&rel=0', resourceType: 'subFrame', webContentsId: 1 }, kioskOnly, true],
  ['youtube-nocookie watch subFrame blocked', { url: 'https://www.youtube-nocookie.com/watch?v=NNgOetb7g6c', resourceType: 'subFrame', webContentsId: 1 }, kioskOnly, false],
  ['youtube.com embed subFrame blocked', { url: 'https://www.youtube.com/embed/NNgOetb7g6c', resourceType: 'subFrame', webContentsId: 1 }, kioskOnly, false],
  ['Google login subFrame blocked', { url: 'https://accounts.google.com/ServiceLogin', resourceType: 'subFrame', webContentsId: 1 }, kioskOnly, false],
  ['data: subFrame blocked', { url: 'data:text/html,<h1>hi</h1>', resourceType: 'subFrame', webContentsId: 1 }, kioskOnly, false],
  ['data: image allowed', { url: 'data:image/png;base64,AA==', resourceType: 'image', webContentsId: 1 }, kioskOnly, true],
  ['ytimg thumbnail allowed', { url: 'https://i.ytimg.com/vi/NNgOetb7g6c/hqdefault.jpg', resourceType: 'image', webContentsId: 1 }, kioskOnly, true],
  ['googlevideo stream allowed', { url: 'https://rr1---sn-aigl6ned.googlevideo.com/videoplayback', resourceType: 'xhr', webContentsId: 1 }, kioskOnly, true],
  ['Podbean mcdn audio allowed', { url: 'https://mcdn.podbean.com/mf/web/abc/ep.mp3', resourceType: 'media', webContentsId: 1 }, kioskOnly, true],
  ['Podbean numbered server allowed', { url: 'https://s385.podbean.com/pb/xyz/ep.mp3', resourceType: 'media', webContentsId: 1 }, kioskOnly, true],
  ['Podbean arbitrary subdomain blocked', { url: 'https://www.podbean.com/', resourceType: 'xhr', webContentsId: 1 }, kioskOnly, false],
  ['plain http streaming blocked', { url: 'http://mcdn.podbean.com/mf/web/abc/ep.mp3', resourceType: 'media', webContentsId: 1 }, kioskOnly, false],
  ['arbitrary https host blocked', { url: 'https://example.com/script.js', resourceType: 'script', webContentsId: 1 }, kioskOnly, false],
  ['ads/logging host blocked', { url: 'https://googleads.g.doubleclick.net/pagead/id', resourceType: 'xhr', webContentsId: 1 }, kioskOnly, false],
  ['devtools blocked in kiosk', { url: 'devtools://devtools/bundled/inspector.html', resourceType: 'mainFrame', webContentsId: 1 }, kioskOnly, false],
  ['devtools allowed when windowed', { url: 'devtools://devtools/bundled/inspector.html', resourceType: 'mainFrame', webContentsId: 1 }, windowed, true],
  ['refresh host blocked from renderer even when refresh on', { url: 'https://kfoundation.org/wp-json/wp/v2/pages', resourceType: 'xhr', webContentsId: 1 }, kioskRefresh, false],
  ['refresh host allowed from main process when refresh on', { url: 'https://kfoundation.org/wp-json/wp/v2/pages', resourceType: 'other' }, kioskRefresh, true],
  ['refresh host blocked from main process when refresh off', { url: 'https://kfoundation.org/wp-json/wp/v2/pages', resourceType: 'other' }, kioskOnly, false],
  ['malformed URL rejected', { url: 'not a url', resourceType: 'xhr', webContentsId: 1 }, kioskOnly, false],
];

for (const [label, d, opts, want] of reqCases) {
  const got = allowRequest(d, opts);
  ok(`network: ${label}`, got === want, `got ${got}, want ${want}`);
}

const tmp = mkdtempSync(join(tmpdir(), 'kftcfg-'));
try {
  const def = loadConfig({ userData: tmp, argv: ['node', 'app'], env: {}, platform: 'darwin' });
  ok('config: defaults (kiosk true, refresh true, idleMinutes 20, hardwareAcceleration unset)', def.kiosk === true && def.refresh === true && def.idleMinutes === 20 && def.hardwareAcceleration === undefined);

  writeFileSync(join(tmp, 'config.json'), JSON.stringify({ kiosk: false, refresh: false, idleMinutes: 15, hardwareAcceleration: true }));
  const u = loadConfig({ userData: tmp, argv: ['node', 'app'], env: {}, platform: 'darwin' });
  ok('config: userData config.json overrides defaults incl. hardwareAcceleration', u.kiosk === false && u.refresh === false && u.idleMinutes === 15 && u.hardwareAcceleration === true);

  const cli = loadConfig({ userData: tmp, argv: ['node', 'app', '--kiosk', '--refresh', '--idle-minutes=30'], env: {}, platform: 'darwin' });
  ok('config: CLI flags override config.json', cli.kiosk === true && cli.refresh === true && cli.idleMinutes === 30);

  const env = loadConfig({ userData: tmp, argv: ['node', 'app'], env: { KFT_WINDOWED: '1' }, platform: 'darwin' });
  ok('config: KFT_WINDOWED=1 disables kiosk', env.kiosk === false);

  writeFileSync(join(tmp, 'config.json'), JSON.stringify({ idleMinutes: 0, hardwareAcceleration: 'yes' }));
  const bad = loadConfig({ userData: tmp, argv: ['node', 'app'], env: {}, platform: 'darwin' });
  ok('config: invalid idleMinutes and non-boolean hardwareAcceleration ignored', bad.idleMinutes === 20 && bad.hardwareAcceleration === undefined);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
