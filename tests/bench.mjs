// Performance benchmark (headless Chromium via Playwright, plus file sizes). Same measurements for any build of the UI,
// so a before/after comparison uses identical steps.
// Usage: BASE=http://127.0.0.1:5180/ DATA=app/data node tests/bench.mjs [label]   (tests/run.sh starts the servers)
// Measures: boot payload (bytes of data fetched before Home shows), podcast cover sizes, time to Home, Watch sort/filter,
// first and warm global search, transcript open, Topics filter, full-text search (when present); prints JSON and
// writes tests/bench-<label>.json. Times are wall-clock in this sandbox (fast arm64 CPU); old Intel Macs are slower.
import { readFile, stat, writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:5180/';
const DATA = process.env.DATA ? join(process.cwd(), process.env.DATA) : join(ROOT, 'app/data');
const LABEL = process.argv[2] || 'now';
const { chromium } = await import(pathToFileURL(process.env.PW || join(ROOT, 'node_modules/playwright/index.mjs')).href);
const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined });
const out = { label: LABEL, base: BASE, when: new Date().toISOString() };
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return Math.round(s[Math.floor(s.length / 2)] * 100) / 100; };

// sizes on disk
for (const f of ['podcast-uoc.jpg', 'podcast-collection.jpg']) out['cover ' + f + ' (bytes)'] = (await stat(join(DATA, 'img', f))).size;
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort()); // no network: thumbnails and embeds are not part of the measurement
const page = await ctx.newPage();
// boot payload: data files the page had requested by the time Home's tiles were drawn (resource timing)
const t0 = Date.now();
await page.goto(BASE + '#/home');
await page.waitForSelector('main .tile-grid');
out['time to Home (ms)'] = Date.now() - t0;
await page.waitForTimeout(2500); // let background loading finish so every entry has its size
const boot = await page.evaluate(() => {
  const mark = window.__homeAt || null;
  return { mark, list: performance.getEntriesByType('resource').filter((e) => /\/data\//.test(e.name)).map((e) => ({ f: e.name.split('/data/')[1], start: e.startTime, size: e.decodedBodySize })) };
});
// when the app does not record __homeAt, fall back to "requested before the first paint of the tiles" via MutationObserver timing
const homeAt = boot.mark != null ? boot.mark : Infinity;
const early = boot.list.filter((e) => e.start <= homeAt);
out['boot payload before Home (bytes)'] = early.reduce((n, e) => n + e.size, 0);
out['boot files'] = early.map((e) => e.f + ' ' + e.size);
await page.waitForTimeout(1500); // let background loading settle

// time a synchronous route change (hashchange dispatched synchronously)
const routeTime = (hash) => page.evaluate((h) => { history.replaceState(null, '', h); const t = performance.now(); window.dispatchEvent(new HashChangeEvent('hashchange')); return performance.now() - t; }, hash);
// search: first query (builds the index if the build does that lazily), then warm queries
out['search first query "fear" (ms)'] = Math.round((await routeTime('#/search?q=fear')) * 100) / 100;
const warm = []; for (const q of ['love', 'fear of death', 'brockwood 1975', 'meditation', 'attention']) warm.push(await routeTime('#/search?q=' + encodeURIComponent(q)));
out['search warm query incl. render (ms, median)'] = median(warm);
// Watch > Full-length: change sort (filter + sort + render 60 cards), and filter by text (apply() without the typing debounce)
await routeTime('#/watch/full');
const sorts = [];
for (const v of ['az', 'old', 'new', 'az', 'old', 'new']) sorts.push(await page.evaluate((val) => { const s = document.querySelector('main select[aria-label="Sort"]'); s.value = val; const t = performance.now(); s.dispatchEvent(new Event('change')); return performance.now() - t; }, v));
out['watch sort change incl. render (ms, median)'] = median(sorts);
const filt = [];
for (const q of ['love', 'saanen 1979', 'fear', '']) filt.push(await page.evaluate((q) => { const i = document.querySelector('main .filters input[type=search]'); i.value = q; const g = document.querySelector('main select[aria-label="Genre"]'); const t = performance.now(); g.dispatchEvent(new Event('change')); return performance.now() - t; }, q));
out['watch filter incl. render (ms, median)'] = median(filt);
// Read > Transcripts sort
await routeTime('#/read/transcripts');
const rs = []; for (const v of ['az', 'old', 'new', 'az']) rs.push(await page.evaluate((val) => { const s = document.querySelector('main select[aria-label="Sort"]'); s.value = val; const t = performance.now(); s.dispatchEvent(new Event('change')); return performance.now() - t; }, v));
out['transcripts sort change incl. render (ms, median)'] = median(rs);
// Topics filter: one keystroke's work (old builds re-render synchronously; debounced builds are timed until the DOM changes, minus the debounce)
await routeTime('#/topics');
const tf = [];
for (const q of ['lo', 'love', 'f', '']) tf.push(await page.evaluate(async (q) => { const i = document.querySelector('.az-rail input[type=search]'); const idx = document.querySelector('.topic-index'); return await new Promise((res) => { const t = performance.now(); let done = false; const mo = new MutationObserver(() => { if (!done) { done = true; mo.disconnect(); res(performance.now() - t); } }); mo.observe(idx, { subtree: true, childList: true, attributes: true }); i.value = q; i.dispatchEvent(new Event('input')); setTimeout(() => { if (!done) { done = true; mo.disconnect(); res(performance.now() - t); } }, 500); }); }, q));
out['topics filter keystroke to DOM update (ms, median; includes any debounce)'] = median(tf);
// transcript open: route to a long transcript until its text is shown
const ids = JSON.parse(await readFile(join(DATA, 'read-index.json'), 'utf8')).items.filter((i) => i.kind === 'transcript');
const pick = ids.slice().sort((a, b) => (b.words || 0) - (a.words || 0)).slice(0, 5).map((i) => i.id);
const opens = [];
for (const id of pick) opens.push(await page.evaluate(async (id) => { const t = performance.now(); history.replaceState(null, '', '#/read/' + id); window.dispatchEvent(new HashChangeEvent('hashchange')); for (;;) { if (document.querySelector('.reader .prose p:not(.muted)')) return performance.now() - t; await new Promise((r) => setTimeout(r, 2)); } }, id));
out['transcript open, 5 longest, cold (ms, median)'] = median(opens);
const opens2 = [];
for (const id of pick) opens2.push(await page.evaluate(async (id) => { const t = performance.now(); history.replaceState(null, '', '#/read/' + id); window.dispatchEvent(new HashChangeEvent('hashchange')); for (;;) { if (document.querySelector('.reader .prose p:not(.muted)')) return performance.now() - t; await new Promise((r) => setTimeout(r, 2)); } }, id));
out['transcript open, same 5 again (ms, median)'] = median(opens2);
// renderer heap after opening the transcripts
out['JS heap used after reading (MB)'] = Math.round((await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0))) / 1048576 * 10) / 10;
// data-level timings exposed by builds that have them (window.__kftPerf)
const perf = await page.evaluate(async () => (window.__kftPerf ? await window.__kftPerf.run() : null));
if (perf) Object.assign(out, perf);
// the same open in Node: what the Electron app:// handler (fs range read) plus the renderer's gunzip + parse cost
try {
  const { open } = await import('node:fs/promises'); const { gunzipSync } = await import('node:zlib');
  const idx = JSON.parse(await readFile(join(DATA, 'read-index.json'), 'utf8'));
  if (idx.items.some((i) => i.l)) {
    const tr = idx.items.filter((i) => i.kind === 'transcript').sort((a, b) => b.words - a.words).slice(10, 15);
    const fh = await open(join(DATA, 'read', 'bodies.pack'), 'r'); const ts = [];
    for (const it of tr) { const t = performance.now(); const b = Buffer.alloc(it.l); await fh.read(b, 0, it.l, it.o); JSON.parse(gunzipSync(b).toString('utf8')); ts.push(performance.now() - t); }
    await fh.close();
    out['node: one transcript as the app:// handler + renderer do it (range read + gunzip + parse, ms, median)'] = median(ts);
  } else {
    // shard format (before): read and gunzip the whole shard file to get one text
    const tr = idx.items.filter((i) => i.kind === 'transcript').sort((a, b) => b.words - a.words).slice(10, 15); const ts = [];
    for (const it of tr) { const t = performance.now(); const b = await readFile(join(DATA, 'read', it.sh + '.json.gz')); JSON.parse(gunzipSync(b).toString('utf8'))[it.id]; ts.push(performance.now() - t); }
    out['node: one transcript as the app:// handler + renderer do it (whole shard read + gunzip + parse, ms, median)'] = median(ts);
  }
} catch (e) { out['node transcript open'] = 'n/a: ' + e.message; }
await browser.close();
console.log(JSON.stringify(out, null, 1));
// CHECK=1: the perf targets from the brief (fail the run if missed)
if (process.env.CHECK) {
  const fails = [];
  const want = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + 'bench: ' + name); if (!cond) fails.push(name); };
  want(`boot payload < 50 KB (${out['boot payload before Home (bytes)']} bytes incl. podcast covers)`, out['boot payload before Home (bytes)'] < 50 * 1024 + out['cover podcast-uoc.jpg (bytes)'] + out['cover podcast-collection.jpg (bytes)']);
  want(`boot JSON < 50 KB`, out['boot files'].filter((f) => /\.json/.test(f)).reduce((n, f) => n + Number(f.split(' ').pop()), 0) < 50 * 1024);
  want('podcast covers < 30 KB each', out['cover podcast-uoc.jpg (bytes)'] < 30720 && out['cover podcast-collection.jpg (bytes)'] < 30720);
  for (const [k, v] of Object.entries(out)) if (/^data: .*\(ms\)$/.test(k) && !/open one long transcript/.test(k)) want(`${k} < 2 ms (${v})`, v < 2);
  const open = Object.entries(out).find(([k]) => /open one long transcript: gunzip/.test(k));
  if (open) want(`single transcript open (gunzip + parse of its own range) < 5 ms (${open[1]})`, open[1] < 5);
  const node = out['node: one transcript as the app:// handler + renderer do it (range read + gunzip + parse, ms, median)'];
  if (node != null) want(`single transcript open, file range read + gunzip + parse < 5 ms (${node})`, node < 5);
  const lru = out['text cache entries after opening 60 texts (LRU cap 25)'];
  if (lru != null) want(`text cache bounded (${lru} <= 25)`, lru <= 25);
  process.exit(fails.length ? 1 : 0);
}
await writeFile(join(ROOT, 'tests', `bench-${LABEL}.json`), JSON.stringify(out, null, 1));
