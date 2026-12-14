#!/usr/bin/env node
// Builds the bundled data snapshot in app/data/ from the live public sources.
// Usage: node scripts/build-data.mjs [--cache]   (--cache re-uses responses saved in cache/http/ by an earlier run)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

async function get(url) {
  assertAllowed(url);
  const key = join(CACHE, createHash('sha1').update(url).digest('hex'));
  if (useCache) { try { return await readFile(key, 'utf8'); } catch {} }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(90000) });
      if (r.status === 400 && /[?&]page=/.test(url)) return '[]';
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const t = await r.text();
      await writeFile(key, t);
      return t;
    } catch (e) { console.warn(`  retry ${attempt} ${url}: ${e.message}`); await new Promise((r) => setTimeout(r, 1500 * attempt)); }
  }
  return null;
}
const io = {
  text: get,
  json: async (u) => { const t = await get(u); try { return t ? JSON.parse(t) : null; } catch { return null; } },
  log: (m) => console.log(m),
  // WordPress REST listing, all pages (100 per page), 4 requests at a time
  listAll: async (base, fields, since) => {
    const q = (p) => `${base}?per_page=100&page=${p}&_fields=${fields}&orderby=id&order=desc${since ? '&modified_after=' + encodeURIComponent(since) : ''}`;
    const first = await get(q(1)); if (!first) return null;
    let all = JSON.parse(first); if (all.length < 100) return all;
    for (let p = 2; ; p += 4) {
      const batch = await Promise.all([p, p + 1, p + 2, p + 3].map((n) => get(q(n)).then((t) => { try { return t ? JSON.parse(t) : []; } catch { return []; } })));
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
// podcast cover art, stored locally so the first launch works offline
await mkdir(join(OUT, 'img'), { recursive: true });
for (const [k, s] of Object.entries(out.shows)) {
  if (!s.image) continue;
  try { assertAllowed(s.image); const r = await fetch(s.image, { headers: { 'user-agent': UA } }); if (r.ok) await writeFile(join(OUT, 'img', `podcast-${k}.jpg`), Buffer.from(await r.arrayBuffer())); } catch (e) { console.warn('cover', k, e.message); }
}
console.log(JSON.stringify(out.coverage, null, 1));
console.log(`shards: ${res.shards}; flags: ${out.flags.length}; warnings: ${out.warn.length}`);
if (out.flags.length) console.log('FLAGS (text addressed to an AI / hidden instructions; NOT obeyed):', JSON.stringify(out.flags, null, 1));
