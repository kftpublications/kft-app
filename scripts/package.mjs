// Packages the app into dist/ for the Centre's computers (unsigned), one zip per target:
//   mac x64    Electron 11.5.0 (Chromium 87, Node 12.18), LSMinimumSystemVersion 10.10 -> every video-room Mac (Intel, OS X 10.10 Yosemite and later)
//   mac arm64  Electron 11.5.0, same code (Apple silicon Macs; Electron 11 is the first release with arm64)
//   linux x64  Electron 45.7.0 (backup route; see deploy/linux/)
// The targets are listed in package.json "kft.targets". The code is first staged by scripts/stage.mjs: the renderer is
// lowered to chrome87 and the main process bundled for node12 (esbuild), so the same sources run on Electron 11 and 45.
// Usage: node scripts/package.mjs [--zip-dir cache] [--only mac-x64,linux-x64]
//   --zip-dir: folder holding electron11/ and electron45/ sub-folders (or the zips directly) with
//   electron-v<version>-<platform>-<arch>.zip; each zip is verified against the SHASUMS256.txt next to it.
//   Without it @electron/packager downloads the zips itself (and checks their checksums).
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { readFile, rm, stat, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageElectron } from './stage.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const zipRoot = arg('--zip-dir') ? join(ROOT, arg('--zip-dir')) : undefined;
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const out = join(ROOT, 'dist');
const STAGE = join(ROOT, 'build', 'stage');
await stageElectron(STAGE);
const exists = (p) => access(p).then(() => true, () => false);
const sha256 = (f) => new Promise((res, rej) => { const h = createHash('sha256'); createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });

// find (and checksum) a local Electron zip for a target; returns the folder for @electron/packager's electronZipDir
async function zipDirFor(t) {
  if (!zipRoot) return undefined;
  const name = `electron-v${t.electron}-${t.platform}-${t.arch}.zip`;
  for (const d of [join(zipRoot, 'electron' + t.electron.split('.')[0]), zipRoot]) {
    if (!(await exists(join(d, name)))) continue;
    const sums = await readFile(join(d, 'SHASUMS256.txt'), 'utf8').catch(() => '');
    const want = (sums.split('\n').find((l) => l.trim().endsWith(' *' + name) || l.trim().endsWith(' ' + name)) || '').split(' ')[0];
    const got = await sha256(join(d, name));
    if (!want || want !== got) throw new Error(`${name}: checksum ${want ? 'mismatch' : 'not listed in SHASUMS256.txt'}`);
    console.log(`using ${join(d, name)} (sha256 ok)`);
    return d;
  }
  throw new Error(`${name} not found under ${zipRoot}`);
}

const built = [];
for (const t of pkg.kft.targets) {
  const id = `${t.platform === 'darwin' ? 'mac' : t.platform}-${t.arch}`;
  if (only && !only.has(id)) continue;
  const mac = t.platform === 'darwin';
  const [appDir] = await packager({
    dir: STAGE, out, platform: t.platform, arch: t.arch, electronVersion: t.electron, electronZipDir: await zipDirFor(t),
    name: 'Krishnamurti Foundation', executableName: mac ? 'Krishnamurti Foundation' : 'krishnamurti-foundation', appBundleId: 'org.kfoundation.desktop',
    appVersion: pkg.version, buildVersion: pkg.version, appCategoryType: 'public.app-category.education',
    appCopyright: 'Krishnamurti Foundation Trust', icon: join(ROOT, 'build', mac ? 'icon.icns' : 'icon.png'),
    // no asar: the app files stay plain files in Resources/app, so the main process reads them (including byte ranges of
    // read/bodies.pack) with ordinary fs calls and never depends on Electron 11's asar fs patches
    asar: false, prune: false, overwrite: true, derefSymlinks: true,
    ...(mac ? { extendInfo: { LSMinimumSystemVersion: t.minSystem, NSHumanReadableCopyright: 'Krishnamurti Foundation Trust', NSQuitAlwaysKeepsWindows: false } } : {}),
  });
  const zip = join(out, `Krishnamurti-Foundation-${pkg.version}-${id}.zip`);
  await rm(zip, { force: true });
  // -y keeps symlinks (required for a working .app); -X drops extra file attributes
  if (mac) execFileSync('zip', ['-q', '-y', '-r', '-X', zip, 'Krishnamurti Foundation.app'], { cwd: appDir });
  else execFileSync('zip', ['-q', '-y', '-r', '-X', zip, basename(appDir)], { cwd: dirname(appDir) });
  const s = await stat(zip);
  console.log(`${basename(zip)}  ${(s.size / 1048576).toFixed(1)} MB  Electron ${t.electron}${mac ? `, LSMinimumSystemVersion ${t.minSystem}` : ''}  (${appDir})`);
  built.push(zip);
}
// verify symlinks, executable bits, Info.plist, Electron version and the shipped Mach-O signatures
if (built.length) execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-mac-zip.mjs')], { stdio: 'inherit' });
