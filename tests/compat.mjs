// Compatibility guard for the old engines the Centre's Macs run: Electron 11.5 = Chromium 87 (renderer) and Node 12.18
// on V8 8.7 (main process). Run: node tests/compat.mjs   (also part of tests/run.sh)
// 1. Syntax: every renderer/main/preload source parses as ES2021 (Chromium 87 / V8 8.7 level): no top-level await,
//    class fields/static blocks, #x in obj, … Main-process files must be CommonJS (Electron 11 cannot load ES modules).
// 2. esbuild can lower every source to chrome87 / node12 (what scripts/stage.mjs does for the packaged app).
// 3. No APIs newer than Chromium 87 / Node 12 / Electron 11 (APIs are not polyfilled), and no CSS newer than Chromium 87.
// 4. The staged main-process bundle (node12) contains no optional chaining / nullish operators.
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { transform } from 'esbuild';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const ok = (name, cond, info = '') => { results.push({ name, pass: !!cond, info: String(info) }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? '  — ' + info : '')); };
const ls = async (d, ext) => (await readdir(join(ROOT, d))).filter((f) => f.endsWith(ext)).map((f) => join(ROOT, d, f));

const renderer = [...await ls('app/js', '.js')];
const main = [...await ls('src/main', '.cjs'), ...await ls('src/shared', '.cjs')];
const css = [...await ls('app/css', '.css'), join(ROOT, 'app/fonts/fonts.css')];

// code without comments and string/template contents, so the API checks only see code
function codeOnly(src, sourceType) {
  const ast = acorn.parse(src, { ecmaVersion: 2021, sourceType, allowHashBang: true, onComment: [] });
  const cut = [];
  acorn.parse(src, { ecmaVersion: 2021, sourceType, onComment: (block, text, start, end) => cut.push([start, end]) });
  (function walk(n) { if (!n || typeof n.type !== 'string') return; if (n.type === 'Literal' && typeof n.value === 'string') cut.push([n.start + 1, n.end - 1]); if (n.type === 'TemplateElement') cut.push([n.start, n.end]); for (const k of Object.keys(n)) { const v = n[k]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v); } })(ast);
  const a = src.split('');
  for (const [s, e] of cut) for (let i = s; i < e; i++) if (a[i] !== '\n') a[i] = ' ';
  return a.join('');
}

const JS_BANNED = [
  [/\.at\(\s*-?\d/, 'Array/String .at() (Chromium 92)'], [/\bObject\.hasOwn\b/, 'Object.hasOwn (Chromium 93)'], [/\bstructuredClone\b/, 'structuredClone (Chromium 98)'],
  [/\.findLast(Index)?\(/, 'findLast (Chromium 97)'], [/\.(toSorted|toReversed|toSpliced)\(/, 'change-array-by-copy (Chromium 110)'], [/\b(Object|Map)\.groupBy\b/, 'groupBy (Chromium 117)'],
  [/\bPromise\.withResolvers\b/, 'Promise.withResolvers (Chromium 119)'], [/\bArray\.fromAsync\b/, 'Array.fromAsync (Chromium 121)'], [/\bAbortSignal\.(timeout|any)\b/, 'AbortSignal.timeout/any (Chromium 103 / Node 17)'],
  [/\bnew Error\([^)]*\{\s*cause\b/, 'Error cause (Chromium 93)'], [/\.hasIndices\b|\/[a-z]*d[a-z]*\.exec/, 'RegExp d flag (Chromium 90)'],
];
const RENDERER_BANNED = [[/\bopenExternal\b|data-external|window\.open\(/, 'external links / opening a browser'], [/\binert\b/, 'inert attribute (Chromium 102)'], [/\bfetchpriority\b/, 'fetchpriority (Chromium 101)'], [/\bnavigator\.userActivation\b/, 'userActivation (Chromium 72 ok but avoid)'], [/\bshowPicker\b/, 'showPicker (Chromium 99)'], [/\bscrollend\b/, 'scrollend (Chromium 114)']];
const MAIN_BANNED = [
  [/\bprotocol\.handle\b/, 'protocol.handle (Electron 25)'], [/\bnet\.fetch\b/, 'net.fetch (Electron 28)'], [/\bReadable\.toWeb\b/, 'Readable.toWeb (Node 17)'], [/(^|[^.\w])fetch\(/, 'global fetch (Node 18)'],
  [/require\(\s*['"]node:/, 'node: imports (Node 14.18)'], [/require\(\s*['"]fs\/promises['"]/, "require('fs/promises') (Node 14)"], [/\bAbortController\b/, 'AbortController (Node 15)'], [/\bstructuredClone\b/, 'structuredClone (Node 17)'],
  [/\butilityProcess\b|\bsafeStorage\b|\bwebFrameMain\b/, 'Electron 12+ main-process modules'], [/\bshell\.openExternal\b|\bopenExternal\b/, 'openExternal (the app never opens a browser)'],
  [/\.setWindowOpenHandler\(/, 'setWindowOpenHandler without a typeof check (Electron 12)'],
];
const CSS_BANNED = [
  [/:has\(/, ':has() (Chromium 105)'], [/:is\(|:where\(/, ':is()/:where() (Chromium 88)'], [/\baspect-ratio\s*:/, 'aspect-ratio (Chromium 88)'], [/(^|[;{\s])inset\s*:/, 'inset (Chromium 87, avoided)'],
  [/\d+(dvh|svh|lvh|dvw|svw|lvw)\b/, 'dynamic viewport units (Chromium 108)'], [/@container\b|\bcontainer-type\s*:/, 'container queries (Chromium 105)'], [/@layer\b/, '@layer (Chromium 99)'],
  [/color-mix\(/, 'color-mix() (Chromium 111)'], [/accent-color\s*:/, 'accent-color (Chromium 93)'], [/overflow(-x|-y)?\s*:\s*clip/, 'overflow: clip (Chromium 90)'], [/text-wrap\s*:/, 'text-wrap (Chromium 114)'],
  [/scrollbar-gutter\s*:/, 'scrollbar-gutter (Chromium 94)'], [/(^|[;{\s])(translate|rotate|scale)\s*:/, 'individual transform properties (Chromium 104)'], [/:focus-within\s*\(|:user-(in)?valid/, ':user-valid (Chromium 119)'],
];
const JS_SRC = new Map();
for (const f of [...renderer, ...main, join(ROOT, 'src/main/preload.cjs')]) JS_SRC.set(f, await readFile(f, 'utf8'));

for (const f of renderer) {
  const name = relative(ROOT, f); const src = JS_SRC.get(f);
  let code = null;
  try { code = codeOnly(src, name.endsWith('app.js') ? 'module' : 'script'); ok(`${name}: ES2021 syntax (no top-level await, class fields, …)`, true); } catch (e) { ok(`${name}: ES2021 syntax`, false, e.message); continue; }
  const hits = [...JS_BANNED, ...RENDERER_BANNED].filter(([re]) => re.test(code)).map(([, m]) => m);
  ok(`${name}: no APIs newer than Chromium 87`, !hits.length, hits.join(', '));
  try { await transform(src, { loader: 'js', target: 'chrome87', format: name.endsWith('app.js') ? 'esm' : undefined }); ok(`${name}: esbuild lowers to chrome87`, true); } catch (e) { ok(`${name}: esbuild lowers to chrome87`, false, e.message.split('\n')[0]); }
}
for (const f of [...main, join(ROOT, 'src/main/preload.cjs')]) {
  const name = relative(ROOT, f); const src = JS_SRC.get(f);
  let code = null;
  try { code = codeOnly(src, 'script'); ok(`${name}: CommonJS, ES2021 syntax (Electron 11 loads no ES modules)`, !/^\s*(import|export)\s/m.test(code)); } catch (e) { ok(`${name}: CommonJS script syntax`, false, e.message); continue; }
  const banned = name.endsWith('preload.cjs') ? [...JS_BANNED, ...MAIN_BANNED.filter(([, m]) => /openExternal|node:/.test(m))] : [...JS_BANNED, ...MAIN_BANNED];
  const hits = banned.filter(([re]) => re.test(code)).map(([, m]) => m);
  // setWindowOpenHandler is allowed only behind a typeof check (Electron 11 has the new-window event instead)
  const swoh = /\.setWindowOpenHandler\(/.test(code) && !/typeof\s+\w+\.setWindowOpenHandler\s*===\s*'function'/.test(src);
  ok(`${name}: no APIs newer than Node 12 / Electron 11`, !hits.filter((m) => !/setWindowOpenHandler/.test(m) || swoh).length, hits.join(', '));
  try { await transform(src, { loader: 'js', target: name.endsWith('preload.cjs') ? 'chrome87' : 'node12', format: 'cjs' }); ok(`${name}: esbuild lowers to ${name.endsWith('preload.cjs') ? 'chrome87' : 'node12'}`, true); } catch (e) { ok(`${name}: esbuild lowers`, false, e.message.split('\n')[0]); }
}
for (const f of css) {
  const name = relative(ROOT, f);
  const src = (await readFile(f, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|'[^']*'/g, '""');
  const hits = CSS_BANNED.filter(([re]) => re.test(src)).map(([, m]) => m);
  ok(`${name}: no CSS newer than Chromium 87`, !hits.length, hits.join(', '));
  ok(`${name}: no CSS nesting (Chromium 112)`, !/&/.test(src));
}
// the staged main-process bundle really targets node12
{
  const { build } = await import('esbuild');
  const r = await build({ entryPoints: [join(ROOT, 'src/main/main.cjs')], bundle: true, platform: 'node', format: 'cjs', target: 'node12', external: ['electron'], write: false, logLevel: 'silent' });
  const out = r.outputFiles[0].text;
  let code = ''; try { code = codeOnly(out, 'script'); } catch (e) { code = out; }
  ok('staged main bundle (node12): parses as ES2019, no ?. / ?? / ??= / ||=', (() => { try { acorn.parse(out, { ecmaVersion: 2019, sourceType: 'script' }); return true; } catch { return false; } })() && !/\?\.[a-zA-Z_$[(]|\?\?|\|\|=|&&=/.test(code));
}
const failed = results.filter((r) => !r.pass);
console.log(`\ncompat: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
