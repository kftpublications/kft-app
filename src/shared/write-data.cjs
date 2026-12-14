// Writes the output of buildData() into a data directory (bundled app/data or the app's userData overlay).
// CommonJS, Node 12 APIs only (also runs in Electron 11's main process for the optional startup refresh).
//
// Files (renderer indexes are compact; everything the UI never reads lives elsewhere):
//   home-boot.json      what Home needs to draw (coverage, Key Topics, latest videos/episodes, articles): ~10–20 KB
//   catalog.json        videos; places dictionary-encoded (places[], v.pl = index); transcript link as read id (v.tr)
//   podcasts.json       episodes without descriptions; descriptions in ep/<show>-NNN.json (25 per file), loaded on the episode page
//   topics.json         topics
//   read-index.json     read items without url/modified/date/g; o/l = byte offset/length of the item's gzipped body in
//                       read/bodies.pack (pk: 1 = read/overlay.pack, written by a refresh)
//   refresh-meta.json   the full read index (url, modified, date, slug …) for the refresh only; never loaded by the UI
//   read/bodies.pack    every body gzipped separately and concatenated (read one item with a byte-range request)
'use strict';
const { mkdir, writeFile, rename, readdir, unlink, readFile } = require('fs').promises;
const zlib = require('zlib');
const { join } = require('path');
const crypto = require('crypto');

async function atomic(path, buf) {
  const tmp = path + '.tmp-' + process.pid;
  await writeFile(tmp, buf);
  await rename(tmp, path);
}
const J = (o) => Buffer.from(JSON.stringify(o));
const gzip = (buf) => new Promise((res, rej) => zlib.gzip(buf, { level: 6 }, (e, b) => (e ? rej(e) : res(b))));
// run fn over items with bounded concurrency (async zlib work runs on the libuv thread pool)
async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }
const ymdInt = (s) => { const m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? Number(m[1] + m[2] + m[3]) : 0; };

// Home (same rules as the renderer's view.home / homeVideos in app/js/app.js)
function homeBoot(catalog, shows, topics, readItems, coverage) {
  const g = catalog.genres || {};
  const isAudioOnly = (v) => !v.hidden && (v.fm === 'full-audio' || (v.k === 'audio' && v.kind !== 'extract'));
  const isFull = (v) => !v.hidden && v.kind === 'full' && !isAudioOnly(v);
  const isExtract = (v) => !v.hidden && (v.kind === 'extract' || v.kind === 'short');
  const isDoc = (v) => !v.hidden && v.fm === 'full-video' && (v.g || []).some((x) => /^film$/i.test(g[x] || ''));
  const pool = catalog.videos.filter((v) => (isExtract(v) || isFull(v)) && ymdInt(v.d) && v.kind !== 'short')
    .sort((a, b) => (ymdInt(b.d) - ymdInt(a.d)) || ((b.rel ? 0 : ymdInt(b.r)) - (a.rel ? 0 : ymdInt(a.r))));
  const vids = []; const perKind = {}; const perSer = {};
  for (const v of pool) {
    if ((perKind[v.kind] || 0) >= 4) continue;
    if (v.ser && (perSer[v.ser] || 0) >= 2) continue;
    perKind[v.kind] = (perKind[v.kind] || 0) + 1; if (v.ser) perSer[v.ser] = (perSer[v.ser] || 0) + 1;
    vids.push(Object.assign({}, v, { _doc: isDoc(v) ? 1 : 0, _audio: isAudioOnly(v) ? 1 : 0 })); if (vids.length >= 8) break;
  }
  const epFields = (e) => ({ key: e.key, show: e.show, n: e.n, t: e.t, date: e.date, dur: e.dur });
  const eps = [...shows.uoc.episodes.slice(0, 3), ...shows.collection.episodes.slice(0, 3)].map(epFields);
  const featured = topics ? topics.topics.filter((t) => t.featured).map((t) => ({ id: t.id, name: t.name, n: t.items.length })) : [];
  const articles = readItems.filter((i) => i.kind === 'article').slice(0, 6).map((i) => ({ id: i.id, kind: i.kind, title: i.title, source: i.source, place: i.place, rec: i.rec, words: i.words }));
  return { version: 1, generatedAt: coverage.generatedAt, coverage, featured, videos: vids, episodes: eps, articles };
}

// full: write bodies.pack. overlay (refresh): keep the bundled pack, write changed bodies (plus earlier overlay bodies) to overlay.pack.
async function writeData(dir, out, opts) {
  opts = opts || {};
  const overlay = !!opts.overlay; const prevMeta = opts.prevMeta || null;
  await mkdir(join(dir, 'read'), { recursive: true });
  await mkdir(join(dir, 'ep'), { recursive: true });
  const { catalog, shows, topics, readIndex, bodies, coverage, flags, warn } = out;
  const items = readIndex.items;
  if (!overlay) {
    const withBody = items.filter((it) => bodies.has(it.id));
    const gz = await pool(withBody, 12, (it) => gzip(J(bodies.get(it.id))));
    let off = 0; const parts = [];
    withBody.forEach((it, k) => { it.o = off; it.l = gz[k].length; off += gz[k].length; parts.push(gz[k]); });
    const pack = Buffer.concat(parts);
    await atomic(join(dir, 'read', 'bodies.pack'), pack);
    coverage.packId = crypto.createHash('sha1').update(pack).digest('hex').slice(0, 12);
    for (const f of await readdir(join(dir, 'read')).catch(() => [])) if (/\.json\.gz$|^overlay\.pack$/.test(f)) await unlink(join(dir, 'read', f));
  } else {
    const prev = new Map(((prevMeta && prevMeta.items) || []).map((i) => [i.id, i]));
    let oldOverlay = null;
    try { oldOverlay = await readFile(join(dir, 'read', 'overlay.pack')); } catch (e) {}
    const parts = []; let off = 0;
    for (const it of items) {
      const p = prev.get(it.id);
      let buf = null;
      if (bodies.has(it.id)) buf = await gzip(J(bodies.get(it.id)));
      else if (p && p.pk && oldOverlay) buf = oldOverlay.slice(p.o, p.o + p.l);
      if (buf) { it.pk = 1; it.o = off; it.l = buf.length; off += buf.length; parts.push(buf); }
      else if (p && p.l) { it.o = p.o; it.l = p.l; delete it.pk; }
    }
    await atomic(join(dir, 'read', 'overlay.pack'), Buffer.concat(parts));
    coverage.packId = (prevMeta && prevMeta.packId) || coverage.packId;
  }
  readIndex.items = items.filter((it) => it.l);
  readIndex.packId = coverage.packId;
  const byId = new Map(readIndex.items.map((i) => [i.id, i]));
  const bySlug = new Map(readIndex.items.map((i) => [i.slug, i]));
  // refresh-only metadata: the full index
  await atomic(join(dir, 'refresh-meta.json'), J(readIndex));
  // compact renderer read index
  const KEEP = ['id', 'slug', 'title', 'source', 'kind', 'words', 'rec', 'recY', 'rk', 'place', 'v', 'o', 'l', 'pk'];
  const compactItems = readIndex.items.map((it) => { const o = {}; for (const k of KEEP) if (it[k] != null && it[k] !== '') o[k] = it[k]; return o; });
  await atomic(join(dir, 'read-index.json'), J({ version: 2, generatedAt: readIndex.generatedAt, packId: readIndex.packId, items: compactItems }));
  // compact catalogue: drop archive ids/slugs, YouTube year and audiences (unused by the UI), places as a dictionary,
  // transcript link as the read item id
  const places = []; const placeIdx = new Map();
  const vids = catalog.videos.map((v) => {
    const o = Object.assign({}, v);
    delete o.as; delete o.ar; delete o.y; delete o.au;
    if (o.pl) { if (!placeIdx.has(o.pl)) { placeIdx.set(o.pl, places.length); places.push(o.pl); } o.pl = placeIdx.get(o.pl); }
    if (o.tr) { const r = bySlug.get(o.tr); if (r) o.tr = r.id; else delete o.tr; }
    return o;
  });
  await atomic(join(dir, 'catalog.json'), J({ version: 2, generatedAt: catalog.generatedAt, genres: catalog.genres, places, videos: vids }));
  // podcasts without descriptions; descriptions in small shards
  const slim = {};
  for (const [k, s] of Object.entries(shows)) {
    const eps = s.episodes.map((e, i) => { const o = Object.assign({}, e); delete o.desc; delete o.link; o.ds = `${k}-${String(Math.floor(i / 25) + 1).padStart(3, '0')}`; return o; });
    slim[k] = Object.assign({}, s, { episodes: eps });
    const shards = {};
    s.episodes.forEach((e, i) => { const n = eps[i].ds; (shards[n] = shards[n] || {})[e.key] = e.desc || ''; });
    for (const [n, obj] of Object.entries(shards)) await atomic(join(dir, 'ep', n + '.json'), J(obj));
  }
  await atomic(join(dir, 'podcasts.json'), J({ version: 2, generatedAt: catalog.generatedAt, shows: slim }));
  if (topics) await atomic(join(dir, 'topics.json'), J(topics));
  await atomic(join(dir, 'home-boot.json'), J(homeBoot(catalog, shows, topics || (opts.prevTopics ? { topics: opts.prevTopics } : null), readIndex.items, coverage)));
  await atomic(join(dir, 'coverage.json'), Buffer.from(JSON.stringify(coverage, null, 1)));
  await atomic(join(dir, 'build-report.json'), Buffer.from(JSON.stringify({ generatedAt: catalog.generatedAt, flags, warnings: warn }, null, 1)));
  return { items: readIndex.items.length, packBytes: null };
}

module.exports = { writeData, homeBoot };
