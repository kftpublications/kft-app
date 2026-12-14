// Packages the app for macOS (arm64 and x64, unsigned) into dist/, then zips each .app with symlinks preserved.
// Usage: node scripts/package.mjs [--zip-dir cache/electron]   (Electron zips are downloaded by @electron/packager
// unless a folder with electron-v<version>-darwin-<arch>.zip files is given; verify them against SHASUMS256.txt).
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { readFile, rm, stat } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(await readFile(join(ROOT, 'node_modules/electron/package.json'), 'utf8')).version;
const zi = process.argv.indexOf('--zip-dir');
const electronZipDir = zi > 0 ? join(ROOT, process.argv[zi + 1]) : undefined;
const KEEP = /^\/(app|src)(\/|$)|^\/package\.json$/;
const out = join(ROOT, 'dist');
for (const arch of ['arm64', 'x64']) {
  const [appDir] = await packager({
    dir: ROOT, out, platform: 'darwin', arch, electronVersion, electronZipDir,
    name: 'Krishnamurti Foundation', executableName: 'Krishnamurti Foundation', appBundleId: 'org.kfoundation.desktop',
    appVersion: pkg.version, buildVersion: pkg.version, appCategoryType: 'public.app-category.education',
    appCopyright: 'Krishnamurti Foundation Trust', icon: join(ROOT, 'build', 'icon.icns'),
    asar: true, prune: true, overwrite: true, derefSymlinks: true,
    ignore: (p) => p !== '' && !KEEP.test(p),
    extendInfo: { LSMinimumSystemVersion: '12.0', NSHumanReadableCopyright: 'Krishnamurti Foundation Trust' },
  });
  const zip = join(out, `Krishnamurti-Foundation-${pkg.version}-mac-${arch}.zip`);
  await rm(zip, { force: true });
  // -y keeps the framework symlinks (required for a working .app); -X drops extra file attributes
  execFileSync('zip', ['-q', '-y', '-r', '-X', zip, 'Krishnamurti Foundation.app'], { cwd: appDir });
  const s = await stat(zip);
  console.log(`${basename(zip)}  ${(s.size / 1048576).toFixed(1)} MB  (${appDir})`);
}
// verify symlinks, executable bits, Info.plist and the shipped Mach-O signatures
execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-mac-zip.mjs')], { stdio: 'inherit' });
