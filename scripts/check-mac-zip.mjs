// Checks the packaged macOS apps and their zips (run after npm run package; also run by it):
// - the zip stores the framework symlinks as symlinks (zip -y) and keeps the executable bits
// - Info.plist names an executable that exists
// - the Mach-O code signatures: Electron's arm64 binaries ship ad-hoc "linker-signed"; each page hash must still match
//   (a binary edited after signing would be killed on Apple silicon). x64 Electron binaries ship unsigned.
// Usage: node scripts/check-mac-zip.mjs
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const APP = 'Krishnamurti Foundation.app';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };

function machoSig(buf) {
  if (buf.readUInt32LE(0) !== 0xfeedfacf) return { kind: 'not a thin 64-bit Mach-O' };
  const ncmds = buf.readUInt32LE(16); let off = 32; let cs = null;
  for (let i = 0; i < ncmds; i++) { const cmd = buf.readUInt32LE(off), sz = buf.readUInt32LE(off + 4); if (cmd === 0x1d) cs = [buf.readUInt32LE(off + 8), buf.readUInt32LE(off + 12)]; off += sz; }
  if (!cs) return { kind: 'unsigned' };
  const sb = buf.subarray(cs[0], cs[0] + cs[1]); const count = sb.readUInt32BE(8);
  for (let i = 0; i < count; i++) {
    const bo = sb.readUInt32BE(16 + 8 * i);
    if (sb.readUInt32BE(bo) !== 0xfade0c02) continue;
    const c = sb.subarray(bo);
    const flags = c.readUInt32BE(12), hashOff = c.readUInt32BE(16), nSpecial = c.readUInt32BE(24), nCode = c.readUInt32BE(28), codeLimit = c.readUInt32BE(32);
    const hsize = c[36], htype = c[37], page = 1 << c[39];
    let bad = 0;
    for (let p = 0; p < nCode; p++) {
      const h = createHash(htype === 2 ? 'sha256' : 'sha1').update(buf.subarray(p * page, Math.min((p + 1) * page, codeLimit))).digest().subarray(0, hsize);
      if (!h.equals(c.subarray(hashOff + p * hsize, hashOff + (p + 1) * hsize))) bad++;
    }
    let specials = 0; for (let s = 1; s <= nSpecial; s++) if (c.subarray(hashOff - s * hsize, hashOff - (s - 1) * hsize).some((b) => b)) specials++;
    return { kind: (flags & 2 ? 'ad-hoc' : 'signed') + (flags & 0x20000 ? ' linker-signed' : ''), pages: nCode, bad, specials };
  }
  return { kind: 'signature without code directory' };
}

const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const target = (platform, arch) => pkg.kft.targets.find((t) => t.platform === platform && t.arch === arch);
const zips = (await readdir(DIST)).filter((f) => f.endsWith('.zip')).sort();
for (const zip of zips.filter((f) => /-mac-/.test(f))) {
  const arch = /arm64/.test(zip) ? 'arm64' : 'x64';
  const t = target('darwin', arch);
  console.log(`\n${zip}`);
  const list = execFileSync('zipinfo', [join(DIST, zip)], { maxBuffer: 1 << 26 }).toString().split('\n');
  const links = list.filter((l) => l.startsWith('l'));
  ok(links.length >= 14 && links.some((l) => l.endsWith('Electron Framework.framework/Versions/Current')), `${links.length} symlinks stored as symlinks (Versions/Current, framework top-level links)`);
  const exe = (p) => list.find((l) => l.endsWith(p));
  for (const p of [`${APP}/Contents/MacOS/Krishnamurti Foundation`, 'Krishnamurti Foundation Helper.app/Contents/MacOS/Krishnamurti Foundation Helper', 'Krishnamurti Foundation Helper (Renderer).app/Contents/MacOS/Krishnamurti Foundation Helper (Renderer)', 'Krishnamurti Foundation Helper (GPU).app/Contents/MacOS/Krishnamurti Foundation Helper (GPU)', 'Krishnamurti Foundation Helper (Plugin).app/Contents/MacOS/Krishnamurti Foundation Helper (Plugin)', 'Versions/A/Electron Framework', 'Versions/A/Helpers/chrome_crashpad_handler', 'Versions/A/Resources/ShipIt'])
    ok(exe(p)?.startsWith('-rwx'), `executable bit kept: ${p.split('/').pop()}`);
  const appDir = join(DIST, `Krishnamurti Foundation-darwin-${arch}`, APP, 'Contents');
  const plist = await readFile(join(appDir, 'Info.plist'), 'utf8');
  const exeName = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  ok(exeName === 'Krishnamurti Foundation' && /CFBundleIdentifier<\/key>\s*<string>org\.kfoundation\.desktop</.test(plist), `Info.plist: executable "${exeName}", bundle id org.kfoundation.desktop, minimum macOS ${/LSMinimumSystemVersion<\/key>\s*<string>([^<]+)/.exec(plist)?.[1]}`);
  ok(/LSMinimumSystemVersion<\/key>\s*<string>([^<]+)/.exec(plist)?.[1] === t.minSystem, `LSMinimumSystemVersion ${t.minSystem} (package.json kft.targets)`);
  ok(/<key>NSQuitAlwaysKeepsWindows<\/key>\s*<false\/>/.test(plist), 'Info.plist disables macOS window restoration (NSQuitAlwaysKeepsWindows=false)');
  const fw = await readFile(join(appDir, 'Frameworks/Electron Framework.framework/Resources/Info.plist'), 'utf8');
  const ev = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fw)?.[1];
  ok(ev === t.electron, `Electron Framework version ${ev} (expected ${t.electron})`);
  const fwMin = /LSMinimumSystemVersion<\/key>\s*<string>([^<]+)/.exec(fw)?.[1];
  ok(!fwMin || Number(fwMin.split('.')[0]) * 100 + Number(fwMin.split('.')[1] || 0) <= Number(t.minSystem.split('.')[0]) * 100 + Number(t.minSystem.split('.')[1] || 0), `Electron Framework's own minimum macOS ${fwMin || '(none)'} is not above ${t.minSystem}`);
  ok(list.some((l) => l.endsWith(`${APP}/Contents/Resources/app/src/main/main.cjs`)) && list.some((l) => l.endsWith(`${APP}/Contents/Resources/app/app/data/read/bodies.pack`)) && !list.some((l) => /app\.asar$/.test(l)), 'Resources/app holds the staged app (main.cjs bundle, data) as plain files (no asar)');
  for (const rel of ['MacOS/Krishnamurti Foundation', 'Frameworks/Krishnamurti Foundation Helper.app/Contents/MacOS/Krishnamurti Foundation Helper', 'Frameworks/Electron Framework.framework/Versions/A/Electron Framework', 'Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib']) {
    const s = machoSig(await readFile(join(appDir, rel)));
    if (arch === 'arm64') ok(s.kind.startsWith('ad-hoc') && s.bad === 0, `signature ${rel.split('/').pop()}: ${s.kind}, ${s.pages} pages, ${s.bad} bad, binds Info.plist/resources: ${s.specials ? 'yes' : 'no'}`);
    else console.log(`info signature ${rel.split('/').pop()}: ${s.kind}`);
  }
  ok(!list.some((l) => /_CodeSignature\/CodeResources/.test(l)), 'no bundle-level signature (CodeResources) in the zip: the .app as a whole is unsigned; macOS needs "codesign --force --deep --sign -" on the Mac (see README)');
}
// Linux zips: executable, chrome-sandbox, Electron version file
for (const zip of zips.filter((f) => /-linux-/.test(f))) {
  const arch = /arm64/.test(zip) ? 'arm64' : 'x64';
  const t = target('linux', arch);
  console.log(`\n${zip}`);
  const list = execFileSync('zipinfo', [join(DIST, zip)], { maxBuffer: 1 << 26 }).toString().split('\n');
  const dir = `Krishnamurti Foundation-linux-${arch}`;
  ok(list.some((l) => l.startsWith('-rwx') && l.endsWith(`${dir}/krishnamurti-foundation`)), 'executable bit kept: krishnamurti-foundation');
  ok(list.some((l) => l.endsWith(`${dir}/chrome-sandbox`)), 'chrome-sandbox present (needs root:root 4755 after unzip, see deploy/linux)');
  ok(list.some((l) => l.endsWith(`${dir}/resources/app/package.json`)) && list.some((l) => l.endsWith(`${dir}/resources/app/app/data/read/bodies.pack`)), 'resources/app with the bundled data (no asar)');
  const v = (await readFile(join(DIST, dir, 'version'), 'utf8').catch(() => '')).trim();
  ok(v === t.electron, `Electron version ${v} (expected ${t.electron})`);
}
console.log(fail ? `\n${fail} check(s) failed` : '\nall checks passed');
process.exit(fail ? 1 : 0);
