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
      window.kft = {
        openExternal: async (u) => { calls.push(['openExternal', u]); },
        download: async (k, u) => { calls.push(['download', k, u]); return true; },
        removeDownload: async (k) => { calls.push(['removeDownload', k]); return true; },
        offlineUrl: async () => null,
        version: async () => '1.0.0',
        onDataUpdated: () => {},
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
      if (cs.display === 'none' || !el.offsetParent) continue;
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
// No decorative borders: cards, tiles, grids, rows, fields, buttons, rules and the sidebar divider have none.
async function borderCheck(page, label) {
  const r = await page.evaluate(() => {
    const bad = [];
    const sel = '.sidebar, .topbar, .search input, .page-head, .section-head, .tabs, .tabs a, .tile-grid, .tile, .featured-grid, .featured-grid a, .card, .card .thumb, .row, .btn, .chip, .icon-btn, .filters input, .filters select, .topic-index h3, .group > .label, details.passage, .reader header, .facts, .chapters li, .empty, .notice, .player, .prose blockquote, .az a, .nav a';
    for (const el of document.querySelectorAll(sel)) {
      if (el === document.activeElement) continue;
      const cs = getComputedStyle(el);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        if (parseFloat(cs['border' + side + 'Width']) > 0 && cs['border' + side + 'Style'] !== 'none' && cs['border' + side + 'Color'] !== 'rgba(0, 0, 0, 0)') { bad.push(`${el.tagName.toLowerCase()}.${el.className} ${side}`); break; }
      }
    }
    return [...new Set(bad)].slice(0, 6);
  });
  ok(`${label}: no decorative borders`, !r.length, r.join(' | '));
}
// WCAG AA text contrast on the new tinted surfaces (4.5:1 for normal text)
async function contrastCheck(page, label) {
  const r = await page.evaluate(() => {
    const rgb = (s) => (s.match(/[\d.]+/g) || []).map(Number);
    const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length && (c.length < 4 || c[3] > 0.5)) return c; } return [255, 255, 255]; };
    let worst = { ratio: 99, what: '' };
    for (const el of document.querySelectorAll('.tile h2, .tile .m, .featured-grid h3, .featured-grid .muted, .btn, .chip, .tabs a, .tabs .n, .nav a, .search input, .filters input, .filters select, .notice, .empty, .facts dd, .facts dt, .result-n, .row .m, .card .m, .side-foot p, .pl-sub, .pl-title, .icon-btn')) {
      if (!el.offsetParent || !el.textContent.trim() && !el.placeholder) continue;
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
  ok(`${tag} home has no daily quote / Instagram`, !(await page.content()).match(/instagram|daily passage|quote of the day/i));
  await layoutCheck(page, `${tag} home`); await borderCheck(page, `${tag} home`); await contrastCheck(page, `${tag} home`); await shot(page, `home-${tag}`);
  ok(`${tag} ${TARGET}: bridge ${TARGET === 'electron' ? 'present' : 'absent'}`, (await page.evaluate(() => !!window.kft)) === (TARGET === 'electron'));
  ok(`${tag} assets load from relative paths`, await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet], script[src], img[src]')].every((e) => !/^\//.test(e.getAttribute('href') || e.getAttribute('src'))) && document.fonts.check('16px "Source Serif 4 Variable"')));

  await go(page, '#/topics');
  ok(`${tag} topics count`, await page.locator('.topic-index a').count() === cov.topics.topics, `${await page.locator('.topic-index a').count()} vs ${cov.topics.topics}`);
  await layoutCheck(page, `${tag} topics`); await borderCheck(page, `${tag} topics`); await shot(page, `topics-${tag}`);
  await go(page, '#/topics/love');
  ok(`${tag} topic page (Love) has featured passages and items`, (await page.locator('details.passage').count()) >= 2 && (await page.locator('.group').count()) >= 3);
  await page.locator('details.passage summary').first().click();
  await layoutCheck(page, `${tag} topic`); await borderCheck(page, `${tag} topic`); if (full) await shot(page, `topic-love-${tag}`);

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
  const vid = decodeURIComponent(page.url().split('#/video/')[1]);
  await page.locator('.video-wrap .start').click();
  const src = await page.locator('.video-wrap iframe').getAttribute('src');
  ok(`${tag} YouTube embed URL`, src === `https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}?autoplay=1&rel=0&playsinline=1&modestbranding=1`, src);
  ok(`${tag} Open on YouTube link`, (await page.locator('a.btn', { hasText: 'Open on YouTube' }).getAttribute('href')) === `https://www.youtube.com/watch?v=${vid}`);
  await page.waitForTimeout(500);
  await layoutCheck(page, `${tag} video`); await borderCheck(page, `${tag} video`); if (full) await shot(page, `video-${tag}`);

  // listen
  await go(page, '#/listen');
  ok(`${tag} listen audio count`, num(await page.locator('.tabs a').nth(0).locator('.n').textContent()) === cov.listen.audioOnly);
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
  // player persists across navigation
  await go(page, '#/read');
  ok(`${tag} player persists across sections`, await page.locator('#player').isVisible() && !(await page.evaluate(() => document.getElementById('audio').paused)));
  await go(page, '#/listen/collection'); if (full) await shot(page, `listen-collection-${tag}`);
  const ep = pods.shows.collection.episodes[0];
  await go(page, '#/episode/' + ep.key); await layoutCheck(page, `${tag} episode`); if (full) await shot(page, `episode-${tag}`);
  // saving an episode: the desktop app downloads it through the bridge; the web build only keeps it in the list
  await page.locator('button.btn', { hasText: 'Save' }).first().click();
  await page.waitForTimeout(300);
  if (TARGET === 'electron') ok(`${tag} saving an episode asks the app to download it`, await page.evaluate((k) => window.__kftCalls.some((c) => c[0] === 'download' && c[1] === k), ep.key));
  else ok(`${tag} saving an episode works without the desktop bridge`, (await page.locator('#toast').textContent()).includes('stream when online') && (await page.evaluate(() => JSON.parse(localStorage.getItem('kft.saved.v1') || '[]').length)) === 1);
  await page.locator('button.btn', { hasText: 'Saved' }).first().click();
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

  // saved
  await go(page, '#/read/articles'); await page.locator('.row').first().click(); await page.waitForSelector('.prose p:not(.muted)');
  await page.locator('button.btn', { hasText: 'Save' }).first().click();
  await go(page, '#/saved');
  ok(`${tag} saved item listed`, (await page.locator('.row').count()) === 1);
  if (full) await shot(page, `saved-${tag}`);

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

  ok(`${tag} no console errors`, !errs.length, errs.slice(0, 5).join(' | '));
  await ctx.close();
}
await browser.close();
const failed = results.filter((r) => !r.pass);
await writeFile(join(ROOT, 'tests', `last-results-${TARGET}${process.env.VP ? '-' + process.env.VP : ''}.json`), JSON.stringify({ when: new Date().toISOString(), target: TARGET, base: BASE, passed: results.length - failed.length, failed: failed.length, results }, null, 1));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
