// Build step shared by `npm run package` and `npm run web`: copies the UI and lowers its code for old engines.
// - Renderer (app/js/*.js, app/css/*.css): esbuild, target chrome87 (Electron 11's Chromium 87). Syntax newer than
//   Chromium 87 is lowered; what esbuild cannot lower (top-level await, …) fails the build.
// - Main process (src/main/main.cjs with config/network/shared libraries): one esbuild bundle, target node12
//   (Electron 11's Node 12.18), external "electron". Preload: target chrome87 (it runs in the sandboxed renderer).
// APIs are not polyfilled: tests/compat.mjs guards against post-Chromium-87 / post-Node-12 APIs in the sources.
import { build, transform } from 'esbuild';
import { cp, rm, readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TARGET_RENDERER = 'chrome87';
export const TARGET_MAIN = 'node12';

// copy app/ to out and transpile its JS and CSS in place
export async function stageApp(out) {
  await rm(out, { recursive: true, force: true });
  await cp(join(ROOT, 'app'), out, { recursive: true });
  for (const f of await readdir(join(out, 'js'))) if (f.endsWith('.js')) {
    const src = await readFile(join(out, 'js', f), 'utf8');
    const r = await transform(src, { loader: 'js', target: TARGET_RENDERER, format: f === 'app.js' ? 'esm' : undefined, legalComments: 'inline', charset: 'utf8' });
    await writeFile(join(out, 'js', f), r.code);
  }
  for (const f of await readdir(join(out, 'css'))) if (f.endsWith('.css')) {
    const src = await readFile(join(out, 'css', f), 'utf8');
    const r = await transform(src, { loader: 'css', target: TARGET_RENDERER, charset: 'utf8' });
    await writeFile(join(out, 'css', f), r.code);
  }
}

// the main process and preload, for the packaged app
export async function stageMain(outDir) {
  await mkdir(join(outDir, 'src', 'main'), { recursive: true });
  await build({ entryPoints: [join(ROOT, 'src/main/main.cjs')], bundle: true, platform: 'node', format: 'cjs', target: TARGET_MAIN, external: ['electron'], outfile: join(outDir, 'src/main/main.cjs'), logLevel: 'error', charset: 'utf8' });
  const pre = await readFile(join(ROOT, 'src/main/preload.cjs'), 'utf8');
  await writeFile(join(outDir, 'src/main/preload.cjs'), (await transform(pre, { loader: 'js', target: TARGET_RENDERER, format: 'cjs' })).code);
}

// a complete app folder for @electron/packager
export async function stageElectron(outDir) {
  await rm(outDir, { recursive: true, force: true });
  await stageApp(join(outDir, 'app'));
  await stageMain(outDir);
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  const slim = { name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, main: 'src/main/main.cjs', private: true, license: pkg.license, author: pkg.author };
  await writeFile(join(outDir, 'package.json'), JSON.stringify(slim, null, 2) + '\n');
}
