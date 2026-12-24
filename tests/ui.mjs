// UI tests in Playwright Chromium, for two targets:
//   TARGET=electron (default): the desktop UI in app/, with a stub of the Electron preload bridge (window.kft)
//   TARGET=web: the static web build in web/ (npm run web), served under a sub-path, no bridge, with its service worker
// Usage: tests/run.sh [viewport]  (starts the servers), or serve yourself and set BASE.
// Environment: PW (playwright module path), PW_CHROME (chromium executable), BASE, TARGET, VP.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = process.env.TARGET === 'web' ? 'web' : 'electron';
const BASE = process.env.BASE || (TARGET === 'web' ? 'http://127.0.0.1:5182/kft/web-test/' : 'http://127.0.0.1:5180/');
const PFX = TARGET === 'web' ? 'web-' : '';
const SHOTS = join(ROOT, 'shots');
await mkdir(SHOTS, { recursive: true });
const { chromium } = await import(pathToFileURL(process.env.PW || join(ROOT, 'node_modules/playwright/index.mjs')).href);
const cov = JSON.parse(await readFile(join(ROOT, 'app/data/coverage.json'), 'utf8'));
const pods = JSON.parse(await readFile(join(ROOT, 'app/data/podcasts.json'), 'utf8'));
const topicsData = JSON.parse(await readFile(join(ROOT, 'app/data/topics.json'), 'utf8')).topics;
const keyTopics = topicsData.filter((t) => t.featured);
const itemKey = (it) => (it.type === 'video' || it.type === 'audio' ? 'v:' : it.type === 'episode' ? 'e:' : 'r:') + (it.ref || it.url);
// expected related topics, from shared items only (same rule as the app)
function expectedRelated(t) {
  const mine = new Set(t.items.map(itemKey)); const n = [];
  for (const o of topicsData) if (o !== t) { const c = o.items.filter((i) => mine.has(itemKey(i))).length; if (c) n.push([o.name, new Set(o.items.map(itemKey)).size && [...new Set(o.items.map(itemKey))].filter((k) => mine.has(k)).length]); }
  return n.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en', { sensitivity: 'base' })).slice(0, 4).map((x) => x[0]);
}
const catalog = JSON.parse(await readFile(join(ROOT, 'app/data/catalog.json'), 'utf8'));
const readIdx = JSON.parse(await readFile(join(ROOT, 'app/data/read-index.json'), 'utf8'));
const vById = new Map(catalog.videos.map((v) => [v.id, v]));
const embedUrl = (id, origin) => `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(origin)}`;
const AUDIO_NOTICE = 'These recordings are on YouTube as audio with a still image. They play in the YouTube player and need a connection.';
// visible links to other sites (none are allowed anywhere in the app)
const externalLinks = (page) => page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((h) => !/^#/.test(h) && !/^(css|js|img|fonts|data)\//.test(h)));
// full-text search, computed here from the same index files and pack (expected results for the UI tests)
const { words: ftWords, norm: ftNorm } = await import(pathToFileURL(join(ROOT, 'scripts/build-search.mjs')).href);
const { gunzipSync } = await import('node:zlib');
const ftDocs = JSON.parse(await readFile(join(ROOT, 'app/data/search/docs.json'), 'utf8'));
const PACK = await readFile(join(ROOT, 'app/data/read/bodies.pack'));
const readById = new Map(readIdx.items.map((i) => [i.id, i]));
async function ftExpected(q) {
  const phrases = [...q.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const ws = [...new Set(ftWords(q.replace(/"/g, ' ')))];
  let acc = null;
  for (const w of ws) {
    let sh = {}; try { sh = JSON.parse(gunzipSync(await readFile(join(ROOT, 'app/data/search', w.slice(0, 2) + '.json.gz'))).toString()); } catch {}
    const l = sh[w] || []; const m = new Map(); for (let i = 0, d = 0; i < l.length; i += 2) { d += l[i]; m.set(d, l[i + 1]); }
    acc = acc ? new Map([...acc].filter(([d]) => m.has(d)).map(([d, c]) => [d, c + m.get(d)])) : m;
  }
  let ids = acc ? [...acc.keys()].map((d) => ftDocs[d]) : [];
  if (phrases.length) {
    const flat = (x) => ' ' + ftNorm(x).replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
    ids = ids.filter((id) => { const it = readById.get(id); const text = flat(JSON.parse(gunzipSync(PACK.subarray(it.o, it.o + it.l))).map((b) => b.x || '').join(' ')); return phrases.every((p) => text.includes(flat(p))); });
  }
  return { transcripts: ids.filter((id) => readById.get(id).kind === 'transcript').length, texts: ids.filter((id) => readById.get(id).kind !== 'transcript').length };
}
const WAV = await readFile(process.env.WAV || join(ROOT, 'tests/silence.wav')).catch(() => null);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROME || undefined, args: ['--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required'] });
const results = [];
const IMG = new Map();
const ok = (name, cond, info = '') => { results.push({ name, pass: !!cond, info: String(info) }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? '  — ' + info : '')); };

async function ctxFor(vp) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, serviceWorkers: 'allow' });
  if (TARGET === 'electron') {
    // stand-in for src/main/preload.cjs: records calls so the tests can check the desktop-only paths
    await ctx.addInitScript(() => {
      const calls = []; window.__kftCalls = calls;
      // the same functions src/main/preload.cjs exposes (no openExternal, no downloads)
      window.kft = {
        config: async () => { calls.push(['config']); return { kiosk: true, idleMinutes: 20, refresh: false }; },
        version: async () => '1.0.0',
        onDataUpdated: () => {},
        ready: () => { calls.push(['ready', performance.now()]); },
      };
    });
  }
  // deterministic stubs for third-party media (audio and the YouTube player)
  await ctx.route(/podbean\.com\/.*\.mp3/, (r) => (WAV ? r.fulfill({ status: 200, body: WAV, headers: { 'content-type': 'audio/wav', 'accept-ranges': 'bytes' } }) : r.continue()));
  // thumbnails: fetched by Node (the sandbox's headless browser cannot authenticate to the proxy), cached in memory
  await ctx.route(/^https:\/\/i\.ytimg\.com\//, async (r) => {
    const url = r.request().url();
    try {
      if (!IMG.has(url)) IMG.set(url, fetch(url).then(async (res) => ({ status: res.status, body: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || 'image/jpeg' })));
      const x = await IMG.get(url); await r.fulfill({ status: x.status, body: x.body, contentType: x.type });
    } catch { await r.abort(); }
  });
  await ctx.route(/youtube(-nocookie)?\.com\/embed\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>yt stub</title><body style="background:#111;color:#fff;font:20px sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">YouTube player (test stub)</body>' }));
  return ctx;
}
function watch(page, bag) {
  page.on('console', (m) => { if (m.type() === 'error' && !/i\.ytimg\.com|net::ERR_|Failed to load resource/.test(m.text())) bag.push('console: ' + m.text()); });
  page.on('pageerror', (e) => bag.push('pageerror: ' + e.message));
}
async function layoutCheck(page, label) {
  const r = await page.evaluate(() => {
    const over = document.documentElement.scrollWidth - window.innerWidth;
    const bad = [];
    for (const el of document.querySelectorAll('h1, h2, h3, .label, .btn, .tabs a, .nav a, .row .t, .tile .m, .page-head .count, .filters select')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || !el.offsetParent || el.closest('.visually-hidden')) continue;
      if (el.scrollWidth > el.clientWidth + 2 && cs.overflow !== 'visible' && !cs.webkitLineClamp) bad.push(el.className + ':' + el.textContent.slice(0, 40));
      const rect = el.getBoundingClientRect();
      if (rect.right > window.innerWidth + 1) bad.push('offscreen ' + el.tagName + ':' + el.textContent.slice(0, 40));
    }
    return { over, bad: bad.slice(0, 6) };
  });
  ok(`${label}: no horizontal overflow`, r.over <= 0, r.over);
  ok(`${label}: no clipped text`, !r.bad.length, r.bad.join(' | '));
}
const go = async (page, hash) => { await page.goto(BASE + hash); await page.waitForSelector('main h1', { timeout: 20000 }); await page.waitForTimeout(400); };
const shot = (page, name) => page.screenshot({ path: join(SHOTS, PFX + name + '.png') });
// No decorative borders: cards, tiles, grids, rows, fields, buttons and the sidebar divider have none.
// The one exception is the section hairline: a 1 px solid border-top on .section, .group and .topic-foot, no other side.
async function borderCheck(page, label) {
  const r = await page.evaluate(() => {
    const bad = []; let rules = 0;
    const HAIR = '.section, .group, .topic-foot';
    const sel = '.sidebar, .topbar, .search input, .page-head, .section-head, .tabs, .tabs a, .tile-grid, .tile, .featured-grid, .featured-grid a, .key-tile, .card, .card .thumb, .row, .btn, .chip, .icon-btn, .filters input, .filters select, .topic-index h3, .topic-index .letter, .group > .label, .group-title, details.passage, .passages, .kt-passage, .passage-title, .credit, .az-rail, .topic-pager a, .related, .theme-toggle, .reader header, .facts, .chapters li, .empty, .notice, .player, .prose blockquote, .az a, .nav a, ' + HAIR;
    for (const el of document.querySelectorAll(sel)) {
      if (el === document.activeElement) continue;
      const cs = getComputedStyle(el);
      const hair = el.matches(HAIR);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(cs['border' + side + 'Width']);
        if (!(w > 0 && cs['border' + side + 'Style'] !== 'none' && cs['border' + side + 'Color'] !== 'rgba(0, 0, 0, 0)')) continue;
        if (hair && side === 'Top' && w === 1 && cs.borderTopStyle === 'solid') { rules++; continue; }
        bad.push(`${el.tagName.toLowerCase()}.${el.className} ${side}`); break;
      }
    }
    return { bad: [...new Set(bad)].slice(0, 6), rules };
  });
  ok(`${label}: no decorative borders (1px section hairlines only)`, !r.bad.length, r.bad.join(' | ') + ` (${r.rules} hairlines)`);
  return r.rules;
}
// WCAG AA text contrast on the new tinted surfaces (4.5:1 for normal text)
async function contrastCheck(page, label) {
  const r = await page.evaluate(() => {
    const rgb = (s) => (s.match(/[\d.]+/g) || []).map(Number);
    const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length && (c.length < 4 || c[3] > 0.5)) return c; } return [255, 255, 255]; };
    let worst = { ratio: 99, what: '' };
    for (const el of document.querySelectorAll('h1, h2, .lede, .tile h2, .tile .m, .featured-grid h3, .featured-grid .muted, .key-tile .tile-quote, .key-tile .tile-meta, .btn, .chip, .tabs a, .tabs .n, .nav a, .search input, .filters input, .filters select, .notice, .empty, .facts dd, .facts dt, .result-n, .row .t, .row .m, .card .t, .card .m, .side-foot p, .side-foot a, .theme-toggle, .pl-sub, .pl-title, .icon-btn, .topic-index a, .topic-index .n, .topic-index h3, .az a:not(.off), .passage-title, .kt-passage .prose p, .credit, .group-title, .group-title .n, .topic-pager .label, .topic-pager .pg-name, .related a, .related .muted, .label, .page-head .count')) {
      if (!el.offsetParent || el.closest('.visually-hidden') || !el.textContent.trim() && !el.placeholder) continue;
      const fg = rgb(getComputedStyle(el).color), bg = bgOf(el);
      const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      if (ratio < worst.ratio) worst = { ratio: Math.round(ratio * 100) / 100, what: el.className || el.tagName };
    }
    return worst;
  });
  ok(`${label}: text contrast >= 4.5:1`, r.ratio >= 4.5, `lowest ${r.ratio} (${r.what})`);
}
const num = (s) => Number(String(s).replace(/[^\d]/g, ''));

const ALL_VP = [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }];
const VPS = process.env.VP ? ALL_VP.filter((v) => `${v.width}x${v.height}` === process.env.VP) : ALL_VP;
for (const vp of VPS) {
  const tag = `${vp.width}x${vp.height}`;
  const ctx = await ctxFor(vp);
  const page = await ctx.newPage();
  const errs = []; watch(page, errs);
  const full = vp.width === 1440; // full screenshot set at 1440x900

  await go(page, '#/home');
  ok(`${tag} home loads`, await page.locator('.tile').count() === 4);
  // no viewing history (shared Centre Macs): an old kft.recent.v1 left by earlier versions is cleared on startup
  await page.evaluate(() => localStorage.setItem('kft.recent.v1', JSON.stringify([{ type: 'topic', ref: 'love' }])));
  await page.reload(); await page.waitForSelector('main h1', { timeout: 20000 }); await page.waitForTimeout(400);
  ok(`${tag} old viewing history (kft.recent.v1) cleared on startup`, await page.evaluate(() => localStorage.getItem('kft.recent.v1') === null));
  {
    const r = await page.evaluate(() => { const vis = (e) => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 2 && b.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('.visually-hidden'); }; const txt = [...document.querySelectorAll('main *')].filter((e) => vis(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((e) => e.textContent.trim()); const h1s = [...document.querySelectorAll('main h1')]; const first = [...document.querySelector('main').children].find((e) => vis(e)); return { name: txt.some((t) => t === 'Krishnamurti Foundation'), lede: txt.some((t) => /Talks, dialogues, films, podcasts and writings of J\. Krishnamurti/.test(t)), pageHead: !!document.querySelector('main .page-head'), h1s: h1s.map((e) => [e.textContent, e.className]), first: first?.className, title: document.title }; });
    ok(`${tag} home: no visible "Krishnamurti Foundation" heading or lede`, !r.name && !r.lede && !r.pageHead, JSON.stringify(r));
    ok(`${tag} home: one visually hidden h1 "Home"`, r.h1s.length === 1 && r.h1s[0][0] === 'Home' && /visually-hidden/.test(r.h1s[0][1]), JSON.stringify(r.h1s));
    ok(`${tag} home starts with the section tiles`, r.first === 'tile-grid', r.first);
    ok(`${tag} home window title`, r.title === 'Home · Krishnamurti Foundation', r.title);
  }
  {
    const order = await page.evaluate(() => [...document.querySelector('main').children].filter((e) => !e.classList.contains('visually-hidden')).map((e) => e.classList.contains('tile-grid') ? 'tiles' : (e.querySelector('.section-head h2') || {}).textContent));
    ok(`${tag} home order: section tiles, Latest videos, Latest podcast episodes, Key Topics`, JSON.stringify(order.slice(0, 4)) === JSON.stringify(['tiles', 'Latest videos', 'Latest podcast episodes', 'Key Topics']), JSON.stringify(order));
  }
  ok(`${tag} home has no Continue section`, (await page.locator('main h2', { hasText: /^Continue$/ }).count()) === 0);
  ok(`${tag} home sections separated by 1px hairlines`, await page.evaluate(() => [...document.querySelectorAll('main .section')].every((e) => getComputedStyle(e).borderTopWidth === '1px' && getComputedStyle(e).borderTopStyle === 'solid')));
  ok(`${tag} home has no daily quote / Instagram`, !(await page.content()).match(/instagram|daily passage|quote of the day/i));
  await layoutCheck(page, `${tag} home`); await borderCheck(page, `${tag} home`); await contrastCheck(page, `${tag} home`); await shot(page, `home-${tag}`);
  if (TARGET === 'electron') { await page.waitForTimeout(300); const rd = await page.evaluate(() => ({ n: window.__kftCalls.filter((c) => c[0] === 'ready').length, at: (window.__kftCalls.find((c) => c[0] === 'ready') || [])[1], home: window.__homeAt })); ok(`${tag} renderer signals kft:ready once, after Home is drawn`, rd.n === 1 && rd.at >= rd.home, JSON.stringify(rd)); }
  ok(`${tag} ${TARGET}: bridge ${TARGET === 'electron' ? 'present' : 'absent'}`, (await page.evaluate(() => !!window.kft)) === (TARGET === 'electron'));
  ok(`${tag} assets load from relative paths`, await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet], script[src], img[src]')].every((e) => !/^\//.test(e.getAttribute('href') || e.getAttribute('src'))) && document.fonts.check('16px "Source Serif 4 Variable"')));

  await go(page, '#/topics');
  ok(`${tag} topics count`, await page.locator('.topic-index a:not([hidden])').count() === cov.topics.topics, `${await page.locator('.topic-index a:not([hidden])').count()} vs ${cov.topics.topics}`);
  await layoutCheck(page, `${tag} topics`); await borderCheck(page, `${tag} topics`); await contrastCheck(page, `${tag} topics`); await shot(page, `topics-${tag}`);
  // 1. Key Topic tiles: opening line of the first passage (real text, cut cleanly), quiet meta, white on black on hover/focus
  {
    const tiles = await page.locator('.key-tile').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('h3').textContent, q: e.querySelector('.tile-quote')?.textContent || '', qFont: getComputedStyle(e.querySelector('.tile-quote') || e).fontFamily, meta: getComputedStyle(e.querySelector('.tile-meta')).fontSize, h3: getComputedStyle(e.querySelector('h3')).fontSize })));
    ok(`${tag} key tiles: one per Key Topic`, tiles.length === keyTopics.length, `${tiles.length} vs ${keyTopics.length}`);
    const bad = [];
    for (const tl of tiles) {
      const t = keyTopics.find((k) => k.name === tl.name);
      const src = (t?.featured.flatMap((s) => s.blocks).find((b) => b.t === 'p')?.x || '').replace(/\s+/g, ' ').trim();
      const ell = tl.q.endsWith('…'); const body = ell ? tl.q.slice(0, -1) : tl.q;
      const clean = body.length >= 24 && src.startsWith(body) && (ell ? /^[\s,;:–—\-(‘“]/.test(src.slice(body.length)) || src.slice(body.length).length === 0 : /[.?!’”]$/.test(body) || body === src);
      if (!clean) bad.push(`${tl.name}: "${tl.q}"`);
    }
    ok(`${tag} key tiles show the real opening line, cut cleanly`, !bad.length, bad.slice(0, 3).join(' | '));
    ok(`${tag} key tile quote is serif, meta quieter`, tiles.every((x) => /Source Serif/.test(x.qFont) && parseFloat(x.meta) <= 13), JSON.stringify(tiles[0]));
    await page.locator('.key-tile').first().hover();
    const hov = await page.locator('.key-tile').first().evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e.querySelector('h3')).color, getComputedStyle(e.querySelector('.tile-quote')).color]);
    ok(`${tag} key tile turns white on black on hover`, hov[0] === 'rgb(0, 0, 0)' && hov[1] === 'rgb(255, 255, 255)' && hov[2] === 'rgb(255, 255, 255)', hov.join(' / '));
    await contrastCheck(page, `${tag} topics (tile hovered)`);
    await page.mouse.move(5, 5);
    await page.locator('.key-tile').nth(1).focus();
    const foc = await page.locator('.key-tile').nth(1).evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).outlineStyle]);
    ok(`${tag} key tile white on black on keyboard focus, outline kept`, foc[0] === 'rgb(0, 0, 0)' && foc[1] !== 'none', foc.join(' / '));
  }
  // 2. Index of Topics: sticky A–Z rail on the right with the filter, bigger letter heads
  {
    await page.locator('.index-sec').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 900));
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => { const rail = document.querySelector('.az-rail').getBoundingClientRect(); const idx = document.querySelector('.topic-index').getBoundingClientRect(); const cs = getComputedStyle(document.querySelector('.az-rail')); return { pos: cs.position, railLeft: rail.left, idxRight: idx.right, railTop: rail.top, railBottom: rail.bottom, vh: innerHeight, filterIn: !!document.querySelector('.az-rail input[type=search]'), letters: document.querySelectorAll('.az-rail .az a').length, head: parseFloat(getComputedStyle(document.querySelector('.topic-index h3')).fontSize) }; });
    ok(`${tag} index A–Z rail is sticky, right of the list, with the filter`, r.pos === 'sticky' && r.railLeft >= r.idxRight && r.filterIn && r.letters > 20, JSON.stringify(r));
    ok(`${tag} index rail stays in view while scrolling`, r.railTop >= 0 && r.railTop < 140 && r.railBottom <= r.vh, `${r.railTop}–${r.railBottom} of ${r.vh}`);
    ok(`${tag} index letter heads bigger (>= 36px)`, r.head >= 36, r.head);
    if (full) await shot(page, `topics-index-rail-${tag}`);
    await page.locator('.az-rail .az a', { hasText: /^M$/ }).click();
    const top = await page.evaluate(() => document.getElementById('L-M').getBoundingClientRect().top);
    ok(`${tag} rail letter jumps to its heading`, top >= 0 && top < 160, top);
    await page.locator('.az-rail input[type=search]').fill('love');
    await page.waitForTimeout(200);
    const fl = await page.evaluate(() => ({ n: document.querySelectorAll('.topic-index a:not([hidden])').length, off: document.querySelectorAll('.az a.off').length }));
    ok(`${tag} rail filter narrows the index and dims empty letters`, fl.n >= 1 && fl.n < 10 && fl.off > 15, JSON.stringify(fl));
    await page.locator('.az-rail input[type=search]').fill('');
    await page.waitForTimeout(200);
    ok(`${tag} rail filter cleared shows every topic again (nodes kept, only hidden)`, await page.evaluate(() => document.querySelectorAll('.topic-index a:not([hidden])').length) === cov.topics.topics);
  }
  await go(page, '#/topics/love');
  const love = topicsData.find((t) => t.id === 'love');
  // 3. passages as an open reading column, small-caps titles, credits linked to the store
  {
    const textSecs = love.featured.filter((s) => !s.blocks.some((b) => b.t === 'yt'));
    const r = await page.evaluate(() => { const col = document.querySelector('.passages'); const ch = document.createElement('span'); ch.textContent = '0'; ch.style.cssText = 'font-family:var(--serif);font-size:19px;position:absolute'; col.querySelector('.prose').append(ch); const chW = ch.getBoundingClientRect().width; ch.remove(); return { n: document.querySelectorAll('.kt-passage').length, details: document.querySelectorAll('main details').length, maxW: col.getBoundingClientRect().width, fontPx: parseFloat(getComputedStyle(col).fontSize), caps: getComputedStyle(document.querySelector('.passage-title')).fontVariantCaps, bg: getComputedStyle(document.querySelector('.kt-passage')).backgroundColor, titles: [...document.querySelectorAll('.kt-passage .passage-title')].map((e) => e.textContent), credits: [...document.querySelectorAll('.kt-passage .credit')].map((e) => [e.textContent, e.querySelector('a')?.getAttribute('href') || null]) }; });
    ok(`${tag} topic: passages in an open column (no grey box, no accordion)`, r.n === textSecs.length && r.details === 0 && r.bg === 'rgba(0, 0, 0, 0)', JSON.stringify({ n: r.n, d: r.details, bg: r.bg }));
    ok(`${tag} topic: reading column about 65ch`, r.maxW <= r.fontPx * 0.6 * 65 * 1.6 && r.maxW >= 400, `${Math.round(r.maxW)}px`);
    ok(`${tag} topic: passage titles are small-caps headings`, /small-caps/.test(r.caps) && JSON.stringify(r.titles) === JSON.stringify(textSecs.map((s) => s.title)), r.caps);
    const want = textSecs.flatMap((s) => s.blocks.filter((b) => b.t === 'src').map((b) => [b.x, null]));
    ok(`${tag} topic: book credits under passages, plain text (no links)`, JSON.stringify(r.credits) === JSON.stringify(want), JSON.stringify(r.credits));
    const ext = await page.evaluate(() => [...document.querySelectorAll('.passages a, .key-video a, .topic-foot a, .group-title a, .key-tile')].filter((a) => /^https?:/i.test(a.getAttribute('href') || '')).map((a) => a.getAttribute('href')));
    ok(`${tag} topic: no external links in the new parts (passages, key video, pager, related)`, !ext.length, ext.join(' '));
  }
  // 4. the Key Topic video from the data, embedded after the passages
  {
    const yt = love.featured.flatMap((s) => s.blocks).find((b) => b.t === 'yt');
    const order = await page.evaluate(() => { const p = document.querySelector('.passages'), v = document.querySelector('.key-video'); return !!(p && v && (p.compareDocumentPosition(v) & Node.DOCUMENT_POSITION_FOLLOWING)); });
    ok(`${tag} topic: Key Topic video after the passages`, order);
    ok(`${tag} topic: key video shows no poster photograph before play`, (await page.locator('.key-video img').count()) === 0);
    await page.locator('.key-video .video-wrap .start').click();
    const vsrc = await page.locator('.key-video .video-wrap iframe').getAttribute('src');
    ok(`${tag} topic: key video embeds via youtube-nocookie (enablejsapi, no modestbranding)`, vsrc === embedUrl(yt.id, new URL(BASE).origin), vsrc);
  }
  // 5. remaining items grouped by type with counts
  {
    const exp = [['videos', love.items.filter((i) => i.type === 'video').length], ['talks', love.items.filter((i) => i.type === 'audio' || i.type === 'episode').length], ['texts', love.items.filter((i) => i.type === 'read').length], ['links', love.items.filter((i) => i.type === 'link').length]].filter((x) => x[1]);
    const got = await page.evaluate(() => [...document.querySelectorAll('.group[data-group]:not(.key-video)')].map((g) => [g.dataset.group, Number(g.querySelector('.group-title .n').textContent), g.querySelectorAll('.card, .row').length]));
    ok(`${tag} topic: items grouped by type with counts`, JSON.stringify(got.map((g) => [g[0], g[1]])) === JSON.stringify(exp) && got.every((g) => g[1] === g[2]), JSON.stringify(got));
    const tc = topicsData.find((t) => t.items.some((i) => i.type === 'audio') && t.items.some((i) => i.type === 'episode'));
    await go(page, '#/topics/' + encodeURIComponent(tc.id));
    const n = await page.evaluate(() => Number(document.querySelector('.group[data-group=talks] .group-title .n')?.textContent));
    ok(`${tag} topic: "Talks and podcasts" holds audio + episodes`, n === tc.items.filter((i) => i.type === 'audio' || i.type === 'episode').length, `${tc.name}: ${n}`);
    const tl = topicsData.find((t) => t.items.some((i) => i.type === 'link'));
    if (tl) { await go(page, '#/topics/' + encodeURIComponent(tl.id)); ok(`${tag} topic: links group when the data has links`, Number(await page.locator('.group[data-group=links] .group-title .n').textContent()) === tl.items.filter((i) => i.type === 'link').length, tl.name); }
  }
  // 6. previous / next Key Topic and related topics (shared items only)
  {
    const sorted = keyTopics; // topics.json is alphabetical; the app keeps that order
    for (const kt of [sorted[0], sorted[Math.floor(sorted.length / 2)], sorted[sorted.length - 1]]) {
      await go(page, '#/topics/' + encodeURIComponent(kt.id));
      const i = sorted.indexOf(kt);
      const r = await page.evaluate(() => ({ prev: document.querySelector('.topic-pager a.prev .pg-name')?.textContent || null, next: document.querySelector('.topic-pager a.next .pg-name')?.textContent || null, rel: [...document.querySelectorAll('.related li a')].map((a) => a.textContent) }));
      ok(`${tag} topic ${kt.name}: previous / next Key Topic`, r.prev === (sorted[i - 1]?.name || null) && r.next === (sorted[i + 1]?.name || null), JSON.stringify(r));
      ok(`${tag} topic ${kt.name}: related topics from shared items only`, JSON.stringify(r.rel) === JSON.stringify(expectedRelated(kt)), JSON.stringify(r.rel) + ' vs ' + JSON.stringify(expectedRelated(kt)));
    }
    const lone = keyTopics.find((t) => expectedRelated(t).length);
    await go(page, '#/topics/' + encodeURIComponent(lone.id));
    ok(`${tag} topic ${lone.name}: related shown when items are shared`, (await page.locator('.related li').count()) === expectedRelated(lone).length && expectedRelated(lone).length <= 4);
    await go(page, '#/topics/' + encodeURIComponent(topicsData.find((t) => !t.featured).id));
    ok(`${tag} index-only topic: no Key Topic pager`, (await page.locator('.topic-pager').count()) === 0);
  }
  await go(page, '#/topics/love');
  await layoutCheck(page, `${tag} topic`);
  const hl = await borderCheck(page, `${tag} topic`);
  ok(`${tag} topic: sections separated by 1px hairlines`, hl >= 3, hl);
  await contrastCheck(page, `${tag} topic`);
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(150);
  if (full) await shot(page, `topic-love-${tag}`);
  // 8. dark mode: follows prefers-color-scheme, one toggle in the sidebar footer (no header toggle), kept in localStorage (kft.theme); contrast >= 4.5:1
  {
    const toggleContrast = () => page.evaluate(() => {
      const rgb = (s) => (s.match(/[\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const b = document.getElementById('theme-toggle');
      let bg = [255, 255, 255]; for (let e = b; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length && (c.length < 4 || c[3] > 0.5)) { bg = c; break; } }
      const L1 = lum(rgb(getComputedStyle(b).color)), L2 = lum(bg);
      return Math.round((Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05) * 100) / 100;
    });
    await go(page, '#/topics');
    const c = await page.evaluate(() => {
      const sb = document.getElementById('theme-toggle');
      return { corner: !!document.getElementById('theme-corner'), topbarButtons: document.querySelectorAll('header.topbar button').length, topbarSvgs: document.querySelectorAll('header.topbar svg').length,
        sidebarInFoot: !!sb?.closest('.sidebar .side-foot'), text: sb?.textContent.trim(), pressed: sb?.getAttribute('aria-pressed'), icon: sb ? getComputedStyle(sb, '::before').content : null };
    });
    ok(`${tag} no header theme toggle (#theme-corner absent); sidebar footer toggle "Dark mode" with its icon, not pressed in light`, !c.corner && c.topbarButtons === 0 && c.topbarSvgs === 0 && c.sidebarInFoot && c.text === 'Dark mode' && c.pressed === 'false' && c.icon === '"○"', JSON.stringify(c));
    const ic1 = await toggleContrast(); ok(`${tag} sidebar theme toggle contrast >= 4.5:1 (light)`, ic1 >= 4.5, ic1);
    if (full) { await page.mouse.move(5, 5); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(200); await shot(page, `theme-sidebar-only-${tag}`); }
    await go(page, '#/topics/love');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(100);
    const d = await page.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, pressed: document.getElementById('theme-toggle').getAttribute('aria-pressed') }));
    ok(`${tag} dark mode follows prefers-color-scheme (toggle pressed)`, d.bg === 'rgb(18, 18, 18)' && d.pressed === 'true', JSON.stringify(d));
    await contrastCheck(page, `${tag} topic (dark)`); await borderCheck(page, `${tag} topic (dark)`);
    await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(150);
    if (full) await shot(page, `topic-love-dark-${tag}`);
    for (const hsh of ['#/home', '#/topics', '#/watch/subtitles', '#/read/articles']) { await go(page, hsh); await contrastCheck(page, `${tag} ${hsh.slice(2)} (dark)`); }
    await go(page, '#/topics'); await page.locator('.key-tile').first().hover(); await contrastCheck(page, `${tag} topics tile hovered (dark)`); if (full) await shot(page, `topics-dark-${tag}`);
    await page.mouse.move(5, 5); await page.waitForTimeout(150);
    const ic2 = await toggleContrast(); ok(`${tag} sidebar theme toggle contrast >= 4.5:1 (dark)`, ic2 >= 4.5, ic2);
    await page.locator('#theme-toggle').click();
    const t1 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem('kft.theme'), bg: getComputedStyle(document.body).backgroundColor, pressed: document.getElementById('theme-toggle').getAttribute('aria-pressed') }));
    ok(`${tag} sidebar toggle switches to light, is stored, aria-pressed false`, t1.theme === 'light' && t1.stored === 'light' && t1.bg === 'rgb(255, 255, 255)' && t1.pressed === 'false', JSON.stringify(t1));
    await contrastCheck(page, `${tag} topics after toggle (light)`); await borderCheck(page, `${tag} topics after toggle (light)`);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('#theme-toggle').click();
    await page.reload(); await page.waitForSelector('main h1');
    const t2 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem('kft.theme'), bg: getComputedStyle(document.body).backgroundColor, pressed: document.getElementById('theme-toggle').getAttribute('aria-pressed'), corner: !!document.getElementById('theme-corner') }));
    ok(`${tag} sidebar toggle sets dark; choice survives a reload (localStorage), aria-pressed true`, t2.theme === 'dark' && t2.stored === 'dark' && t2.bg === 'rgb(18, 18, 18)' && t2.pressed === 'true' && !t2.corner, JSON.stringify(t2));
    await contrastCheck(page, `${tag} after reload (dark)`);
    await page.locator('#theme-toggle').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    ok(`${tag} sidebar toggle works from the keyboard`, await page.evaluate(() => document.documentElement.dataset.theme === 'light' && localStorage.getItem('kft.theme') === 'light' && document.getElementById('theme-toggle').getAttribute('aria-pressed') === 'false'));
    await page.locator('#theme-toggle').focus();
    ok(`${tag} sidebar toggle has a visible focus outline`, await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none'));
    await page.evaluate(() => localStorage.removeItem('kft.theme'));
    await page.reload(); await page.waitForSelector('main h1');
  }

  for (const [tab, key] of [['extracts', 'extracts'], ['full', 'full'], ['documentaries', 'documentaries'], ['subtitles', 'subtitled']]) {
    await go(page, '#/watch/' + tab);
    const n = num(await page.locator('.tabs a[aria-current="page"] .n').textContent());
    ok(`${tag} watch/${tab} count matches coverage`, n === cov.watch[key], `${n} vs ${cov.watch[key]}`);
    ok(`${tag} watch/${tab} shows cards`, (await page.locator('[data-grid] .card').count()) > 0);
    await layoutCheck(page, `${tag} watch/${tab}`); if (tab === 'extracts' || tab === 'subtitles') { await borderCheck(page, `${tag} watch/${tab}`); await contrastCheck(page, `${tag} watch/${tab}`); }
    if (full || tab === 'extracts') await shot(page, `watch-${tab}-${tag}`);
  }
  // filter + language chip
  await go(page, '#/watch/subtitles');
  await page.locator('.chips .chip').nth(2).click();
  const after = await page.locator('.result-n').textContent();
  ok(`${tag} subtitles language filter narrows list`, num(after.split(' of ')[0]) < cov.watch.subtitled, after);

  // video page: embed URL
  await go(page, '#/watch/full');
  await page.locator('[data-grid] .card').first().click();
  await page.waitForSelector('.video-wrap .start');
  {
    const g = await page.evaluate(() => {
      const spEl = document.querySelector('.video-wrap .start span');
      const w = document.querySelector('.video-wrap').getBoundingClientRect(), b = document.querySelector('.video-wrap .start').getBoundingClientRect(), sp = spEl.getBoundingClientRect();
      return { w: [w.left, w.top, w.width, w.height], b: [b.left, b.top, b.width, b.height], dx: (sp.left + sp.width / 2) - (w.left + w.width / 2), dy: (sp.top + sp.height / 2) - (w.top + w.height / 2), text: spEl.textContent, tri: parseFloat(getComputedStyle(spEl, '::before').borderLeftWidth) };
    });
    ok(`${tag} poster play button covers the whole video area`, g.b.every((v, i) => Math.abs(v - g.w[i]) <= 1), JSON.stringify(g));
    ok(`${tag} poster play label centred in the video (CSS triangle, no font glyph)`, Math.abs(g.dx) <= 1 && Math.abs(g.dy) <= 1 && !/▶/.test(g.text) && g.tri >= 8, JSON.stringify(g));
  }
  const vid = decodeURIComponent(page.url().split('#/video/')[1]);
  await page.locator('.video-wrap .start').click();
  const src = await page.locator('.video-wrap iframe').getAttribute('src');
  ok(`${tag} YouTube embed URL (youtube-nocookie, enablejsapi=1, no modestbranding)`, src === embedUrl(vid, new URL(BASE).origin), src);
  ok(`${tag} YouTube iframe allow has no picture-in-picture`, (await page.locator('.video-wrap iframe').getAttribute('allow')) === 'autoplay; encrypted-media; fullscreen');
  ok(`${tag} video page: no Open on YouTube / kfoundation.org buttons, no external links`, (await page.locator('a.btn', { hasText: /YouTube|kfoundation/ }).count()) === 0 && !(await externalLinks(page)).length, (await externalLinks(page)).join(' '));
  // the player returns to the poster when YouTube reports the end of the video (state 0) through postMessage
  {
    await page.evaluate(() => { const f = document.querySelector('.video-wrap iframe'); window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event: 'onStateChange', info: 1 }), origin: 'https://www.youtube-nocookie.com', source: f.contentWindow })); });
    ok(`${tag} video playing (state 1): player stays`, await page.locator('.video-wrap iframe').count() === 1);
    await page.evaluate(() => { const f = document.querySelector('.video-wrap iframe'); window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event: 'onStateChange', info: 0 }), origin: 'https://www.youtube-nocookie.com', source: f.contentWindow })); });
    ok(`${tag} video ended (state 0): back to the poster, no YouTube end screen`, (await page.locator('.video-wrap iframe').count()) === 0 && (await page.locator('.video-wrap .start').count()) === 1);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event: 'onStateChange', info: 0 }), origin: 'https://evil.example' })));
    ok(`${tag} messages from other origins are ignored`, (await page.locator('.video-wrap .start').count()) === 1);
    await page.locator('.video-wrap .start').click();
  }
  await page.waitForTimeout(500);
  await layoutCheck(page, `${tag} video`); await borderCheck(page, `${tag} video`); if (full) await shot(page, `video-${tag}`);

  // listen
  await go(page, '#/listen');
  ok(`${tag} listen audio count`, num(await page.locator('.tabs a').nth(0).locator('.n').textContent()) === cov.listen.audioOnly);
  ok(`${tag} listen: the "audio with a still image" notice is gone (no element, no gap)`, !(await page.content()).includes(AUDIO_NOTICE) && (await page.locator('main .notice').count()) === 0 && await page.evaluate(() => { const f = document.querySelector('main .filters'); const t = document.querySelector('main .tabs'); return !!f && !!t && t.nextElementSibling === f; }));
  {
    const sub = page.locator('main .filters select[aria-label="Subtitles"]');
    const n0 = num((await page.locator('.result-n').textContent()).split(' of ')[0]);
    await sub.selectOption('*'); await page.waitForTimeout(150);
    const n1 = num((await page.locator('.result-n').textContent()).split(' of ')[0]);
    const want = catalog.videos.filter((v) => !v.hidden && (v.fm === 'full-audio' || (v.k === 'audio' && v.kind !== 'extract')) && (v.cl || []).length).length;
    ok(`${tag} listen audio talks: subtitle filter (${want} subtitled audio talks)`, n1 === want && n1 < n0 && want > 400, `${n1} of ${n0}`);
    await sub.selectOption(''); await page.waitForTimeout(100);
  }
  ok(`${tag} listen UoC count`, num(await page.locator('.tabs a').nth(1).locator('.n').textContent()) === cov.listen.uoc);
  ok(`${tag} listen Collection count`, num(await page.locator('.tabs a').nth(2).locator('.n').textContent()) === cov.listen.collection);
  await layoutCheck(page, `${tag} listen`); await borderCheck(page, `${tag} listen`); await shot(page, `listen-audio-${tag}`);
  await go(page, '#/listen/uoc');
  ok(`${tag} UoC list renders all episodes (paged)`, num((await page.locator('.result-n').textContent()).split(' of ')[0]) === pods.shows.uoc.count);
  await page.locator('button', { hasText: 'Play latest episode' }).click();
  await page.waitForTimeout(1500);
  const a = await page.evaluate(() => { const el = document.getElementById('audio'); return { paused: el.paused, t: el.currentTime, src: el.src, err: el.error && el.error.code }; });
  ok(`${tag} audio plays in persistent player`, !a.paused && a.t > 0 && a.src === pods.shows.uoc.episodes[0].audio, JSON.stringify(a));
  ok(`${tag} player visible`, await page.locator('#player').isVisible());
  await layoutCheck(page, `${tag} listen/uoc`); await borderCheck(page, `${tag} listen/uoc`); await contrastCheck(page, `${tag} listen/uoc + player`); await shot(page, `listen-uoc-${tag}`);
  await page.emulateMedia({ colorScheme: 'dark' }); await contrastCheck(page, `${tag} listen/uoc + player (dark)`); await page.emulateMedia({ colorScheme: 'light' });
  // player persists across navigation
  await go(page, '#/read');
  ok(`${tag} player persists across sections`, await page.locator('#player').isVisible() && !(await page.evaluate(() => document.getElementById('audio').paused)));
  await go(page, '#/listen/collection'); if (full) await shot(page, `listen-collection-${tag}`);
  const ep = pods.shows.collection.episodes[0];
  await go(page, '#/episode/' + ep.key); await layoutCheck(page, `${tag} episode`); if (full) await shot(page, `episode-${tag}`);
  ok(`${tag} no Save button or Saved nav`, (await page.locator('button.btn', { hasText: 'Save' }).count()) === 0 && (await page.locator('a[href="#/saved"]').count()) === 0);
  {
    await page.locator('#pl-speed').click();
    await page.locator('button.play-ep').click();
    const sp = await page.evaluate(() => {
      const btn = document.querySelector('button.play-ep'), audio = document.getElementById('audio');
      return { text: btn.textContent, tri: parseFloat(getComputedStyle(btn, '::before').borderLeftWidth), rate: audio.playbackRate, label: document.getElementById('pl-speed').textContent };
    });
    ok(`${tag} episode play button uses CSS triangle and keeps chosen playback speed across episodes`, !/▶/.test(sp.text) && sp.tri >= 6 && sp.rate === 1.25 && sp.label === '1.25×', JSON.stringify(sp));
  }
  await page.evaluate(() => document.getElementById('pl-close').click());

  // read
  for (const [tab, key] of [['articles', 'articles'], ['transcripts', 'transcripts'], ['extracts', 'extracts'], ['quotes', 'quotes']]) {
    await go(page, '#/read/' + tab);
    const n = num(await page.locator('.tabs a[aria-current="page"] .n').textContent());
    ok(`${tag} read/${tab} count matches coverage`, n === cov.read[key], `${n} vs ${cov.read[key]}`);
    await layoutCheck(page, `${tag} read/${tab}`); if (tab === 'articles') await borderCheck(page, `${tag} read/${tab}`);
    if (full || tab === 'articles') await shot(page, `read-${tab}-${tag}`);
  }
  await go(page, '#/read/articles');
  await page.locator('.row').first().click();
  await page.waitForSelector('.prose p:not(.muted)', { timeout: 10000 });
  ok(`${tag} article body renders`, (await page.locator('.prose p').count()) > 3);
  await borderCheck(page, `${tag} article`);
  await layoutCheck(page, `${tag} article`); await shot(page, `read-article-${tag}`);
  await go(page, '#/read/p76451'); await page.waitForSelector('.prose p:not(.muted)');
  { const r = await page.evaluate(() => { const m = document.querySelector('main'); return { pua: /[\ue000-\uf8ff]/.test(m.textContent), emptyP: [...m.querySelectorAll('.prose p')].filter((p) => !p.textContent.trim()).length, hNotebook: [...m.querySelectorAll('.prose h2, .prose h3')].filter((e) => /Notebook/.test(e.textContent)).length }; });
    ok(`${tag} quotes page: no icon-font boxes, no empty paragraphs, book titles shown as sources`, !r.pua && r.emptyP === 0 && r.hNotebook === 0, JSON.stringify(r)); }
  await go(page, '#/read/transcripts');
  await page.locator('#main input[type=search]').fill('San Diego 1974');
  await page.waitForTimeout(400);
  await page.locator('.row').first().click();
  await page.waitForSelector('.prose p:not(.muted)', { timeout: 10000 });
  ok(`${tag} transcript body renders with speakers`, (await page.locator('.prose .sp').count()) > 0);
  ok(`${tag} transcript links to its video`, (await page.locator('a.btn.primary').count()) + (await page.locator('.reader details.passage').count()) > 0);
  await layoutCheck(page, `${tag} transcript`); await shot(page, `read-transcript-${tag}`);

  // search
  await page.locator('#q').fill('fear');
  await page.waitForTimeout(700);
  const groups = await page.locator('.search-group').count();
  const total = num(await page.locator('.page-head .count').textContent());
  ok(`${tag} search finds results across sections`, groups >= 4 && total > 50, `${groups} groups, ${total} results`);
  await layoutCheck(page, `${tag} search`); await borderCheck(page, `${tag} search`); if (full) await shot(page, `search-${tag}`);

  // no Continue section and no viewing history, after a topic, a video, an episode (played) and a text have been opened above
  {
    await go(page, '#/home');
    const r = await page.evaluate(() => ({ cont: [...document.querySelectorAll('main h2')].filter((e) => /continue/i.test(e.textContent)).length, recent: localStorage.getItem('kft.recent.v1'), keys: Object.keys(localStorage).filter((k) => /recent|history/i.test(k)), heads: [...document.querySelectorAll('main .section h2')].map((e) => e.textContent) }));
    ok(`${tag} home: no Continue heading after visiting a topic, video, episode and text`, r.cont === 0, JSON.stringify(r.heads));
    ok(`${tag} no viewing history written (kft.recent.v1 absent)`, r.recent === null && !r.keys.length, JSON.stringify(r));
    ok(`${tag} home sections in order: Latest videos, Latest podcast episodes, Key Topics, Articles`, JSON.stringify(r.heads) === JSON.stringify(['Latest videos', 'Latest podcast episodes', 'Key Topics', 'Articles']), JSON.stringify(r.heads));
    if (full) { await page.emulateMedia({ colorScheme: 'light' }); await page.evaluate(() => { localStorage.removeItem('kft.theme'); document.documentElement.dataset.theme = 'light'; document.getElementById('q').value = ''; window.scrollTo(0, 0); }); await page.waitForTimeout(200); await shot(page, `home-no-continue-${tag}`); }
  }

  // keyboard: "/" focuses search; Tab reaches nav with visible focus
  await go(page, '#/home');
  await page.keyboard.press('/');
  ok(`${tag} "/" focuses search`, await page.evaluate(() => document.activeElement.id === 'q'));
  await page.keyboard.press('Escape');
  await page.locator('.nav a').first().focus();
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  ok(`${tag} visible focus state`, outline !== 'none', outline);
  for (const sel of ['.tile', '#q', '.featured-grid a']) {
    await page.locator(sel).first().focus();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    const o = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return cs.outlineStyle + ' ' + cs.outlineWidth; });
    ok(`${tag} visible focus outline on ${sel}`, !o.startsWith('none') && parseFloat(o.split(' ')[1]) >= 2, o);
  }

  // offline: reload with network blocked except localhost, data still loads (bundled)
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await go(page, '#/read/transcripts');
  ok(`${tag} works offline (bundled data)`, (await page.locator('.row').count()) > 0);
  if (TARGET === 'web') {
    // fully offline (no network at all): the service worker serves the pages and data opened before
    await page.evaluate(() => navigator.serviceWorker.ready);
    await go(page, '#/read/articles'); await page.locator('.row').first().click(); await page.waitForSelector('.prose p:not(.muted)');
    await ctx.setOffline(true);
    await page.reload(); await page.waitForSelector('main h1', { timeout: 20000 });
    await go(page, '#/topics');
    ok(`${tag} web build works offline via its service worker`, (await page.locator('.topic-index a').count()) === cov.topics.topics);
    await ctx.setOffline(false);
  }

  // ---------- review brief: links, data fixes, sorting, kiosk session reset ----------
  await ctx.unroute(/^https?:\/\/(?!127\.0\.0\.1)/).catch(() => {});
  {
    // no external links on any kind of page; nothing asks the bridge to open a browser
    const bad = [];
    for (const hsh of ['#/home', '#/topics/love', '#/topics/' + encodeURIComponent(topicsData.find((t) => t.items.some((i) => i.type === 'link')).id), '#/watch/full', '#/video/' + catalog.videos.find((v) => v.kind === 'full' && !v.hidden).id, '#/listen/uoc', '#/episode/' + pods.shows.uoc.episodes[0].key, '#/read/transcripts', '#/read/' + readIdx.items.find((i) => i.kind === 'article').id, '#/about']) {
      await go(page, hsh); const ex = await externalLinks(page); if (ex.length) bad.push(hsh + ': ' + ex.slice(0, 2).join(' '));
    }
    ok(`${tag} zero external links across Home, Topic, Watch, Video, Listen, Episode, Read, About`, !bad.length, bad.join(' | '));
    const srcs = await Promise.all(['src/main/main.cjs', 'src/main/preload.cjs', 'app/js/app.js'].map((f) => readFile(join(ROOT, f), 'utf8')));
    ok(`${tag} no openExternal / shell / window.open in main, preload or renderer code`, srcs.every((x) => !/openExternal|shell\.|window\.open\(|data-external/.test(x.replace(/\/\/.*$/gm, ''))));
    if (TARGET === 'electron') ok(`${tag} bridge exposes no openExternal and no downloads`, await page.evaluate(() => !('openExternal' in window.kft) && !('download' in window.kft) && !window.__kftCalls.some((c) => c[0] === 'openExternal')));
    // Topic link items the app does not hold are plain rows (UoC 308–310 are not in the podcast feed yet)
    await go(page, '#/topics/' + encodeURIComponent(topicsData.find((t) => t.items.some((i) => i.type === 'link')).id));
    ok(`${tag} unresolved topic items are unlinked rows (no kfoundation.org link)`, (await page.locator('.group[data-group=links] .row.unlinked').count()) >= 1 && (await page.locator('.group[data-group=links] a').count()) === 0);
  }
  {
    // no "Video" fallback titles: every topic video is in the catalogue; pages that had missing videos show their titles
    const missing = topicsData.flatMap((t) => t.items.filter((i) => (i.type === 'video' || i.type === 'audio') && !vById.has(i.ref)));
    ok(`${tag} every Topic video/audio item is in catalog.json`, !missing.length, missing.slice(0, 3).map((i) => i.ref).join(' '));
    const hiddenLinked = topicsData.flatMap((t) => t.items.filter((i) => vById.get(i.ref)?.hidden));
    ok(`${tag} no hidden (unplayable) archive video on any Topic page`, !hiddenLinked.length, hiddenLinked.map((i) => i.ref).join(' '));
    for (const id of ['dependence', 'talent-and-skill']) {
      const t = topicsData.find((x) => x.id === id || x.name.toLowerCase().startsWith(id.split('-')[0])); if (!t) continue;
      await go(page, '#/topics/' + encodeURIComponent(t.id));
      const titles = await page.locator('main .card .t, main .row .t').allTextContents();
      ok(`${tag} topic ${t.name}: no "Video" placeholder titles`, titles.length > 0 && !titles.some((x) => x.trim() === 'Video'), titles.slice(0, 4).join(' | '));
    }
    await go(page, '#/video/rUad9nOBEVE');
    ok(`${tag} video added from the Topics index has its title`, (await page.locator('h1.video-title').textContent()) === 'Awakening Intelligence Is Part of Education');
  }
  {
    // Extracts hold no podcast uploads and no Real Revolution (4K); the 4K films are in Full-length and Documentaries
    const rr4k = catalog.videos.filter((v) => v.q4k).map((v) => v.id);
    const pod = catalog.videos.filter((v) => v.kind === 'podcast').map((v) => v.id);
    ok(`${tag} data: 8 Real Revolution (4K) films and 6 podcast uploads classified`, rr4k.length === 8 && pod.length === 6 && catalog.videos.filter((v) => v.q4k).every((v) => v.kind === 'full' && v.fm === 'full-video' && v.parts === 8 && v.alt && v.tr), JSON.stringify({ rr4k: rr4k.length, pod: pod.length }));
    await go(page, '#/watch/extracts');
    for (const q of ['Real Revolution', 'Krishnamurti Podcast']) { await page.locator('#main .filters input[type=search]').fill(q); await page.waitForTimeout(350); ok(`${tag} watch/extracts: no "${q}" items`, num((await page.locator('.result-n').textContent()).split(' of ')[0]) === 0); }
    await go(page, '#/watch/documentaries');
    ok(`${tag} watch tab named Documentaries/Films`, /^Documentaries\/Films/.test((await page.locator('nav.tabs a[aria-current=page]').textContent()).trim()));
    await page.locator('#main .filters input[type=search]').fill('Real Revolution'); await page.waitForTimeout(350);
    ok(`${tag} watch/documentaries: the 8 Real Revolution (4K) films`, num((await page.locator('.result-n').textContent()).split(' of ')[0]) === 8);
    await go(page, '#/video/' + rr4k[0]);
    const facts = await page.locator('.facts').textContent();
    ok(`${tag} 4K film page: series part, 4K, link to the original and the transcript`, /The Real Revolution, part \d of 8/.test(facts) && /4K/.test(facts) && (await page.locator('.label', { hasText: 'Original version' }).count()) === 1 && (await page.locator('a.btn.primary', { hasText: 'Read transcript' }).count()) === 1, facts.slice(0, 160));
    const comp = catalog.videos.find((v) => v.cmp);
    await go(page, '#/video/' + comp.id);
    const cf = await page.locator('.facts').textContent();
    ok(`${tag} 1997 compilation: "Released", not "Recorded", with its part number`, /Released/.test(cf) && !/Recorded/.test(cf) && /compilation of extracts/.test(cf), cf.slice(0, 160));
    const mirror = catalog.videos.find((v) => v.kind === 'podcast' && v.ep);
    await go(page, '#/video/' + mirror.id);
    ok(`${tag} podcast upload links to its episode in Listen`, (await page.locator('a.btn', { hasText: 'Podcast episode in Listen' }).getAttribute('href')) === '#/episode/' + mirror.ep);
  }
  {
    // clean places and caption languages
    const badPl = catalog.videos.filter((v) => /\(Chennai\) \(Chennai\)|^Washington Dc$|^(Ojai|San Diego|Malibu)$/.test(v.pl || '')).length + readIdx.items.filter((i) => /\(Chennai\) \(Chennai\)|^Washington Dc$|^(Ojai|San Diego|Malibu)$/.test(i.place || '')).length;
    const badCl = catalog.videos.filter((v) => (v.cl || []).some((c) => ['en-GB', 'zh-CN', 'nl-NL', 'iw'].includes(c)) || new Set(v.cl || []).size !== (v.cl || []).length).length;
    ok(`${tag} places normalised (no duplicate spellings)`, badPl === 0, badPl);
    ok(`${tag} caption languages normalised (en-GB→en, zh-CN→zh, nl-NL→nl, iw→he), no duplicates`, badCl === 0, badCl);
    await go(page, '#/watch/subtitles');
    const chips = await page.locator('.chips .chip').allTextContents();
    const names = chips.map((c) => c.replace(/\s*\([\d,]+\)$/, ''));
    ok(`${tag} subtitle chips: one per language`, new Set(names).size === names.length && !names.some((n) => /United Kingdom|China|Netherlands/.test(n)), names.slice(0, 8).join(', '));
  }
  {
    // Watch default sort: recording date (newest first); "Recently uploaded" exists; Home strip has no Shorts and has full talks
    await go(page, '#/watch/full');
    ok(`${tag} watch sort options: recording date by default, Recently uploaded available`, await page.evaluate(() => { const s = document.querySelector('main select[aria-label="Sort"]'); return s.value === 'new' && [...s.options].some((o) => o.value === 'up' && o.textContent === 'Recently uploaded'); }));
    const first = decodeURIComponent((await page.locator('[data-grid] .card').first().getAttribute('href')).split('/').pop());
    const fulls = catalog.videos.filter((v) => !v.hidden && v.kind === 'full' && v.fm !== 'full-audio' && !(v.k === 'audio') && !v.rel && v.r);
    const maxR = fulls.reduce((m, v) => (v.r > m ? v.r : m), '');
    ok(`${tag} watch/full page 1 starts with the newest recording, clean archive titles`, vById.get(first)?.r === maxR && !(await page.locator('[data-grid] .card .t').allTextContents()).slice(0, 60).some((t) => /^J\. Krishnamurti - |\.\.\.$/.test(t)), `${first} ${vById.get(first)?.r} vs ${maxR}`);
    await go(page, '#/home');
    const badges = await page.evaluate(() => [...[...document.querySelectorAll('main .section')].find((s) => /Latest videos/.test(s.querySelector('h2').textContent)).querySelectorAll('.card .badge')].map((b) => b.textContent));
    ok(`${tag} home latest videos: no Shorts, includes full-length talks or films`, badges.length === 8 && !badges.includes('Short') && badges.some((b) => /Full|Film/.test(b)), badges.join(', '));
  }
  {
    // Read > Transcripts: newest recording first by default; undated after all dated ones (by title)
    const tr = readIdx.items.filter((i) => i.kind === 'transcript');
    const dated = tr.filter((i) => i.rk > 0).length;
    ok(`${tag} transcripts dated from the source (rec / title date / archive): ${dated} dated, ${tr.length - dated} undated`, dated >= 3000 && tr.every((i) => !i.rec || /^\d{4}-\d{2}-\d{2}$/.test(i.rec)), `${dated} of ${tr.length}`);
    await go(page, '#/read/transcripts');
    ok(`${tag} transcripts default sort: newest recording first`, await page.evaluate(() => document.querySelector('main select[aria-label="Sort"]').value === 'new'));
    const ids = await page.locator('main .row').evaluateAll((els) => els.slice(0, 60).map((a) => decodeURIComponent(a.getAttribute('href').split('/').pop())));
    const rks = ids.map((id) => readIdx.items.find((i) => i.id === id).rk || 0);
    const want = tr.slice().sort((a, b) => (b.rk || 0) - (a.rk || 0)).slice(0, 60).map((i) => i.rk || 0);
    ok(`${tag} transcripts page 1 in descending recording date`, rks.every((k, i) => i === 0 || rks[i - 1] >= k) && rks[0] === want[0], rks.slice(0, 5).join(','));
    await page.locator('main select[aria-label="Sort"]').selectOption('old'); await page.waitForTimeout(200);
    const first = decodeURIComponent((await page.locator('main .row').first().getAttribute('href')).split('/').pop());
    ok(`${tag} transcripts oldest-first starts with the oldest recording`, readIdx.items.find((i) => i.id === first).rk === Math.min(...tr.filter((i) => i.rk).map((i) => i.rk)));
    const dups = Object.keys(readIdx.dupOf || {});
    ok(`${tag} duplicate transcript pages removed (${dups.length})`, dups.every((p) => !readIdx.items.some((i) => i.id === p)) && dups.every((p) => readIdx.items.some((i) => i.id === readIdx.dupOf[p])));
  }
  {
    // shared-computer reset: after 20 idle minutes with nothing playing the app returns to Home and clears the session
    // use a separate BrowserContext: Playwright's page.clock is shared across a context and would otherwise advance `page`'s idle timer
    const ctx2 = await ctxFor(vp);
    const p2 = await ctx2.newPage();
    await p2.clock.install();
    await p2.goto(BASE + '#/read/transcripts'); await p2.waitForSelector('main h1');
    await p2.locator('#q').fill('fear'); await p2.waitForTimeout(400);
    await p2.evaluate(() => { localStorage.setItem('kft.pos.test', '123'); document.getElementById('pl-speed').click(); });
    await p2.clock.runFor(10 * 60000);
    ok(`${tag} idle 10 min: no reset yet`, (await p2.evaluate(() => location.hash)).startsWith('#/search'));
    await p2.clock.runFor(11 * 60000);
    const r = await p2.evaluate(() => ({ hash: location.hash, q: document.getElementById('q').value, pos: localStorage.getItem('kft.pos.test'), player: document.getElementById('player').hidden, speed: document.getElementById('pl-speed').textContent, rate: document.getElementById('audio').playbackRate, h1: document.querySelector('main h1')?.textContent }));
    ok(`${tag} idle 21 min: back to Home, search cleared, kft.pos.* cleared, player & speed reset`, r.hash === '#/home' && r.q === '' && r.pos === null && r.player && r.speed === '1×' && r.rate === 1 && r.h1 === 'Home', JSON.stringify(r));
    // never while a video plays
    await p2.goto(BASE + '#/video/' + catalog.videos.find((v) => !v.hidden && v.kind === 'full').id); await p2.waitForSelector('.video-wrap .start');
    await p2.locator('.video-wrap .start').click();
    await p2.evaluate(() => { const f = document.querySelector('.video-wrap iframe'); window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ event: 'onStateChange', info: 1 }), origin: 'https://www.youtube-nocookie.com', source: f.contentWindow })); });
    await p2.clock.runFor(30 * 60000);
    ok(`${tag} no idle reset while a video plays`, (await p2.evaluate(() => location.hash)).startsWith('#/video/') && (await p2.locator('.video-wrap iframe').count()) === 1);
    await ctx2.close();
  }

  {
    // full-text search in the header search: "In transcripts" after the title results
    const ftGo = async (q) => { await page.goto(BASE + '#/search?q=' + encodeURIComponent(q)); await page.waitForSelector('main h1'); await page.waitForFunction(() => { const b = document.querySelector('[data-group=ft-transcripts]'); return b && !b.hasAttribute('aria-busy'); }, null, { timeout: 30000 }); await page.waitForTimeout(300); };
    const ftCount = async () => { const t = await page.locator('[data-group=ft-transcripts] .label').first().textContent().catch(() => ''); return /In transcripts · ([\d,]+)/.test(t) ? num(t.split('·')[1]) : 0; };
    await ftGo('conditioning');
    const e1 = await ftExpected('conditioning');
    const order = await page.evaluate(() => [...document.querySelectorAll('main .search-group')].map((g) => g.dataset.group));
    ok(`${tag} full text: one word ("conditioning") finds ${e1.transcripts} transcripts`, (await ftCount()) === e1.transcripts && e1.transcripts > 50, `${await ftCount()} vs ${e1.transcripts}`);
    ok(`${tag} full text: "In transcripts" comes after the title/place/topic groups`, order.indexOf('ft-transcripts') === order.filter((g) => !/^ft-/.test(g)).length, order.join(','));
    ok(`${tag} full text: at most 50 rows, then "Show more"`, (await page.locator('[data-group=ft-transcripts] .row.ft').count()) === 50 && await page.locator('[data-group=ft-transcripts] .load-more').isVisible());
    await page.waitForFunction(() => document.querySelectorAll('[data-group=ft-transcripts] .row.ft .snip mark').length >= 3, null, { timeout: 20000 });
    const r1 = await page.evaluate(() => { const r = document.querySelector('[data-group=ft-transcripts] .row.ft'); return { t: r.querySelector('.t').textContent, m: r.querySelector('.m').textContent, mark: r.querySelector('.snip mark')?.textContent, snip: r.querySelector('.snip').textContent, html: r.querySelector('.snip').innerHTML }; });
    ok(`${tag} full text: rows show title, recording date, match count and a snippet with the word marked`, r1.t.length > 3 && /\d{4}/.test(r1.m) && /match/.test(r1.m) && /^conditioning$/i.test(r1.mark || '') && r1.snip.length > 40 && !/<(?!\/?mark>)/.test(r1.html), JSON.stringify(r1).slice(0, 220));
    const counts = await page.locator('[data-group=ft-transcripts] .row.ft .m').evaluateAll((els) => els.map((e) => Number((/([\d,]+) match/.exec(e.textContent) || [0, '0'])[1].replace(/,/g, ''))));
    ok(`${tag} full text: ranked by match count`, counts.every((c, i) => i === 0 || counts[i - 1] >= c), counts.slice(0, 6).join(','));
    // clicking opens the transcript at the first match
    await page.locator('[data-group=ft-transcripts] .row.ft').first().click();
    await page.waitForSelector('.prose .hit mark', { timeout: 15000 });
    const hit = await page.evaluate(() => { const e = document.querySelector('.prose .hit'); const b = e.getBoundingClientRect(); return { top: b.top, vh: innerHeight, mark: e.querySelector('mark').textContent, sp: e.querySelector('.sp')?.textContent || '', first: [...document.querySelectorAll('.prose p, .prose li, .prose blockquote, .prose h3')].findIndex((x) => /conditioning/i.test(x.textContent)) === [...document.querySelectorAll('.prose p, .prose li, .prose blockquote, .prose h3')].indexOf(e) }; });
    ok(`${tag} full text: result opens the transcript scrolled to the first match, word marked, speaker label kept`, hit.top >= 0 && hit.top < hit.vh && /conditioning/i.test(hit.mark) && /^Questioner:\s*$/.test(hit.sp) && hit.first, JSON.stringify(hit));
    // two words = AND
    await ftGo('fear death');
    const e2 = await ftExpected('fear death');
    ok(`${tag} full text: two words AND ("fear death": ${e2.transcripts})`, (await ftCount()) === e2.transcripts && e2.transcripts < (await ftExpected('fear')).transcripts, `${await ftCount()} vs ${e2.transcripts}`);
    // quoted phrase, checked against the text
    await ftGo('"choiceless awareness"');
    const e3 = await ftExpected('"choiceless awareness"');
    const and3 = await ftExpected('choiceless awareness');
    ok(`${tag} full text: "quoted phrase" verified in the text (${e3.transcripts} of ${and3.transcripts} AND matches)`, (await ftCount()) === e3.transcripts && e3.transcripts > 0 && e3.transcripts <= and3.transcripts, `${await ftCount()} vs ${e3.transcripts}`);
    // diacritics folded
    await ftGo('méditation');
    const d1 = await ftCount();
    await ftGo('meditation');
    ok(`${tag} full text: diacritics folded ("méditation" = "meditation")`, d1 === (await ftCount()) && d1 > 0, `${d1} vs ${await ftCount()}`);
    // no result
    await ftGo('zzqxjvw');
    ok(`${tag} full text: no result shows the empty message, no rows`, (await page.locator('.row.ft').count()) === 0 && (await page.locator('main .empty').count()) >= 1);
  }

  ok(`${tag} no console errors`, !errs.length, errs.slice(0, 5).join(' | '));
  await ctx.close();
}
await browser.close();
const failed = results.filter((r) => !r.pass);
await writeFile(join(ROOT, 'tests', `last-results-${TARGET}${process.env.VP ? '-' + process.env.VP : ''}.json`), JSON.stringify({ when: new Date().toISOString(), target: TARGET, base: BASE, passed: results.length - failed.length, failed: failed.length, results }, null, 1));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
