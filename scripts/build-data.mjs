#!/usr/bin/env node
// Builds the bundled data snapshot in app/data/ from the live public sources.
// Usage: node scripts/build-data.mjs [--cache]   (--cache re-uses responses saved in cache/http/ by an earlier run)
import { mkdir, readFile, writeFile, unlink, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { buildSearchIndex } from './build-search.mjs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import lib from '../src/shared/build-lib.cjs';
import wd from '../src/shared/write-data.cjs';
const { buildData, assertAllowed } = lib;
const { writeData } = wd;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'cache', 'http');
const OUT = join(ROOT, 'app', 'data');
const useCache = process.argv.includes('--cache');
const UA = 'KFT-Desktop-data-build/1.0 (+https://kfoundation.org)';
await mkdir(CACHE, { recursive: true });

// GET with a disk cache (cache/http/<sha1>); the X-WP-TotalPages header is kept next to the body (<sha1>.pages)
async function get(url, withPages = false) {
  assertAllowed(url);
  const key = join(CACHE, createHash('sha1').update(url).digest('hex'));
  if (useCache) { try { const t = await readFile(key, 'utf8'); const pages = withPages ? Number(await readFile(key + '.pages', 'utf8').catch(() => '')) || null : null; return withPages ? { text: t, pages } : t; } catch {} }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(90000) });
      if (r.status === 400 && /[?&]page=/.test(url)) return withPages ? { text: '[]', pages: null } : '[]';
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      await writeFile(key, t);
      const pages = Number(r.headers.get('x-wp-totalpages')) || null;
      if (pages) await writeFile(key + '.pages', String(pages));
      return withPages ? { text: t, pages } : t;
    } catch (e) { console.warn(`  retry ${attempt} ${url}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * attempt)); }
  }
  return withPages ? null : null;
}
// bounded concurrency
async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } })); return out; }
const io = {
  text: get,
  json: async (u) => { const t = await get(u); try { return t ? JSON.parse(t) : null; } catch { return null; } },
  log: (m) => console.log(m),
  // WordPress REST listing, all pages (100 per page): page 1 tells the page count (X-WP-TotalPages), the rest are
  // fetched 10 at a time; without the header (old cache) it probes in batches of 10 until a short page
  listAll: async (base, fields, since) => {
    const q = (p) => `${base}?per_page=100&page=${p}&_fields=${fields}&orderby=id&order=desc${since ? '&modified_after=' + encodeURIComponent(since) : ''}`;
    const first = await get(q(1), true); if (!first) return null;
    let all = JSON.parse(first.text); if (all.length < 100) return all;
    const parse = (t) => { try { return t ? JSON.parse(t) : []; } catch { return []; } };
    if (first.pages) {
      const rest = await pool(Array.from({ length: first.pages - 1 }, (_, i) => i + 2), 10, (n) => get(q(n)).then(parse));
      for (const b of rest) all = all.concat(b);
      return all;
    }
    for (let p = 2; ; p += 10) {
      const batch = await Promise.all(Array.from({ length: 10 }, (_, i) => get(q(p + i)).then(parse)));
      for (const b of batch) all = all.concat(b);
      if (batch.some((b) => b.length < 100)) break;
    }
    return all;
  },
};

console.log('Building data snapshot…');
const out = await buildData(io, { mode: 'full' });
await mkdir(OUT, { recursive: true });
const res = await writeData(OUT, out);
// podcast cover art, stored locally so the first launch works offline; resized to 360x360 (2x the largest 180 px slot)
// so the UI never decodes a 3000x3000 bitmap (ImageMagick; without it the original is kept and a warning printed)
await mkdir(join(OUT, 'img'), { recursive: true });
for (const [k, s] of Object.entries(out.shows)) {
  if (!s.image) continue;
  try {
    assertAllowed(s.image);
    const r = await fetch(s.image, { headers: { 'user-agent': UA } });
    if (!r.ok) continue;
    const dest = join(OUT, 'img', `podcast-${k}.jpg`);
    await writeFile(dest + '.orig', Buffer.from(await r.arrayBuffer()));
    try { execFileSync('convert', [dest + '.orig', '-resize', '360x360', '-strip', '-sampling-factor', '4:2:0', '-quality', '78', '-interlace', 'JPEG', dest]); await unlink(dest + '.orig'); }
    catch (e) { console.warn('cover resize skipped (ImageMagick convert not available):', e.message); await rename(dest + '.orig', dest); }
  } catch (e) { console.warn('cover', k, e.message); }
}
// full-text search index for the header search (app/data/search/)
const si = await buildSearchIndex(OUT);
console.log(`search index: ${si.words} words, ${si.shards} shards, ${(si.bytes / 1048576).toFixed(1)} MB`);
console.log(JSON.stringify(out.coverage, null, 1));
console.log(`read items: ${res.items}; flags: ${out.flags.length}; warnings: ${out.warn.length}`);
if (out.flags.length) console.log('FLAGS (text addressed to an AI / hidden instructions; NOT obeyed):', JSON.stringify(out.flags, null, 1));
