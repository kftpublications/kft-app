// Full-text search index for the header search: transcripts, articles and book extracts (their full text in
// read/bodies.pack). Built at data-build time; the UI loads only the shards a query needs.
// Usage: node scripts/build-search.mjs [data dir, default app/data]   (also run by scripts/build-data.mjs)
//
// app/data/search/
//   docs.json            [id, …] the indexed read items in index order (a posting refers to a position here)
//   <p>.json.gz          one shard per word prefix p (first two characters, a–z / 0–9):
//                        { word: [docDelta, count, docDelta, count, …] }  (doc positions delta-encoded, count = occurrences)
// Words: lower case, diacritics folded (NFD, marks removed), split on anything that is not a–z/0–9, at least 2
// characters, common English stop words dropped. app/js/app.js tokenises queries the same way (ftWords / STOP).
import { readFile, writeFile, mkdir, rm, stat, readdir } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STOP = new Set('a an and are as at be but by for from had has have he her his i if in into is it its me my no not of on or our she so than that the their them then there these they this those to was we were what when where which who will with you your all any been being can could did do does just more most must one only other over same should some such too up very would also about after again against am because before both each few further here how itself let ll nor off once out own re s t ve while why yours'.split(' '));
export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'");
export const words = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));
export const prefixOf = (w) => w.slice(0, 2);

export async function buildSearchIndex(dataDir) {
  const index = JSON.parse(await readFile(join(dataDir, 'read-index.json'), 'utf8'));
  const pack = await readFile(join(dataDir, 'read', 'bodies.pack'));
  const docs = index.items.filter((i) => (i.kind === 'transcript' || i.kind === 'article' || i.kind === 'extract') && i.l && !i.pk);
  const post = new Map(); // word -> [docPos, count, …]
  docs.forEach((it, pos) => {
    const blocks = JSON.parse(gunzipSync(pack.subarray(it.o, it.o + it.l)).toString('utf8'));
    const counts = new Map();
    for (const b of blocks) if (b.x) for (const w of words(b.x)) counts.set(w, (counts.get(w) || 0) + 1);
    for (const [w, c] of counts) { let p = post.get(w); if (!p) { p = []; post.set(w, p); } p.push(pos, c); }
  });
  const out = join(dataDir, 'search');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'docs.json'), JSON.stringify(docs.map((d) => d.id)));
  const shards = new Map();
  for (const [w, p] of post) {
    const enc = []; let last = 0;
    for (let i = 0; i < p.length; i += 2) { enc.push(p[i] - last, p[i + 1]); last = p[i]; }
    const k = prefixOf(w); let s = shards.get(k); if (!s) { s = {}; shards.set(k, s); } s[w] = enc;
  }
  let bytes = 0;
  for (const [k, s] of shards) { const b = gzipSync(Buffer.from(JSON.stringify(s)), { level: 9 }); bytes += b.length; await writeFile(join(out, k + '.json.gz'), b); }
  bytes += (await stat(join(out, 'docs.json'))).size;
  return { docs: docs.length, words: post.size, shards: shards.size, bytes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data');
  const r = await buildSearchIndex(dir);
  console.log(JSON.stringify(r));
}
