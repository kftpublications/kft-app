// Krishnamurti Foundation desktop app (renderer). Vanilla JS, no third-party code.
// All feed/site text is inserted with textContent (never innerHTML), so it is always escaped.

const $ = (s, el = document) => el.querySelector(s);
const bridge = window.kft || null; // Electron preload bridge (absent when the UI runs in a plain browser)
const WEB_BUILD = document.documentElement.dataset.build === 'web'; // set by scripts/build-web.mjs in web/index.html
const WHERE = bridge ? 'on this Mac' : 'in this browser';

// ---------- DOM helper ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const frag = (...kids) => { const f = document.createDocumentFragment(); for (const k of kids.flat(Infinity)) if (k) f.append(k); return f; };

// ---------- formatting ----------
const ymd = (s) => (String(s || '').match(/\d{4}-\d{2}-\d{2}/) || [null])[0];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fmtDate(s, short) { const d = ymd(s); if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); if (m === 1 && dd === 1) return String(y); return `${dd} ${short ? MONTHS[m - 1].slice(0, 3) : MONTHS[m - 1]} ${y}`; }
const fmtDur = (sec) => { if (!sec && sec !== 0) return ''; sec = Math.round(sec); const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };
const fmtMins = (sec) => (sec ? (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : `${Math.round(sec / 60)} min`) : '');
const nf = new Intl.NumberFormat('en-GB');
const langName = (() => { let dn = null; try { dn = new Intl.DisplayNames(['en'], { type: 'language' }); } catch {} return (c) => { try { return (dn && dn.of(c)) || c; } catch { return c; } }; })();
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'");
const thumb = (id, q = 'mqdefault') => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${q}.jpg`;

// ---------- data ----------
const D = { catalog: null, podcasts: null, topics: null, read: null, coverage: null, shardCache: new Map() };
const IDX = {};
async function getJSON(path) { const r = await fetch(path, { cache: 'no-cache' }); if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); }
async function loadAll() {
  const [catalog, podcasts, topics, read, coverage] = await Promise.all(['data/catalog.json', 'data/podcasts.json', 'data/topics.json', 'data/read-index.json', 'data/coverage.json'].map(getJSON));
  Object.assign(D, { catalog, podcasts, topics, read, coverage });
  D.shardCache.clear();
  buildIndexes();
}
// Sorting and filtering work on keys computed once per data load: integer YYYYMMDD dates, one ASCII-folded text per
// item, a single cached collator, and canonical orders sorted once per list (filtering keeps their order).
const COLL = new Intl.Collator('en', { sensitivity: 'base' });
const ymdInt = (s) => { const m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? Number(m[1] + m[2] + m[3]) : 0; };
const toks = (q) => norm(q).split(/\s+/).filter(Boolean);
const hasAll = (hay, ts) => { for (let i = 0; i < ts.length; i++) if (hay.indexOf(ts[i]) < 0) return false; return true; };
function buildIndexes() {
  const g = D.catalog.genres || {};
  for (const v of D.catalog.videos) { v._r = v.rel ? 0 : ymdInt(v.r); // a post-1986 release year is not a recording date
    v._d = ymdInt(v.d); v._hay = norm(`${v.t} ${v.pl || ''} ${ymd(v.r) || ''} ${ymd(v.d) || ''}`); }
  IDX.video = new Map(D.catalog.videos.map((v) => [v.id, v]));
  IDX.genreName = (v) => (v.g || []).map((x) => g[x]).filter(Boolean);
  IDX.isAudioOnly = (v) => !v.hidden && (v.fm === 'full-audio' || (v.k === 'audio' && v.kind !== 'extract'));
  IDX.isFull = (v) => !v.hidden && v.kind === 'full' && !IDX.isAudioOnly(v);
  IDX.isDoc = (v) => !v.hidden && v.fm === 'full-video' && (v.g || []).some((x) => /^film$/i.test(g[x] || ''));
  IDX.isSub = (v) => !v.hidden && Array.isArray(v.cl) && v.cl.length > 0 && !IDX.isAudioOnly(v);
  // Watch extracts: archive "Video extract" items and YouTube Shorts; not podcast uploads (they are in Listen) or
  // Topic videos the archive has no format for
  IDX.isExtract = (v) => !v.hidden && (v.kind === 'extract' || v.kind === 'short');
  const vids = D.catalog.videos.filter((v) => !v.hidden);
  IDX.watch = {
    extracts: vids.filter(IDX.isExtract),
    full: vids.filter(IDX.isFull),
    documentaries: vids.filter(IDX.isDoc),
    subtitles: vids.filter(IDX.isSub),
  };
  IDX.audioOnly = vids.filter(IDX.isAudioOnly);
  IDX.episode = new Map();
  for (const s of Object.values(D.podcasts.shows)) for (const e of s.episodes) { e._hay = norm(`${e.t} ${e.theme || ''} ${e.series || ''} ${e.place || ''} ${e.year || ''}`); IDX.episode.set(e.key, e); }
  for (const i of D.read.items) i._hay = norm(`${i.title} ${i.source || ''} ${i.place || ''} ${ymd(i.rec) || ''} ${i.slug || ''}`);
  IDX.readItem = new Map(D.read.items.map((i) => [i.id, i]));
  IDX.readBySlug = new Map(D.read.items.map((i) => [i.slug, i]));
  const byKind = {};
  for (const i of D.read.items) (byKind[i.kind] = byKind[i.kind] || []).push(i);
  IDX.readKind = (k) => byKind[k] || [];
  IDX.topic = new Map(D.topics.topics.map((t) => [t.id, t]));
  IDX.topicsByRef = new Map();
  for (const t of D.topics.topics) { t._n = norm(t.name); for (const it of t.items) { const k = (it.type === 'video' || it.type === 'audio' ? 'v:' : it.type === 'episode' ? 'e:' : 'r:') + (it.ref || it.url); if (!IDX.topicsByRef.has(k)) IDX.topicsByRef.set(k, []); IDX.topicsByRef.get(k).push(t); } }
  IDX.orders = new Map();
  IDX.search = null; // built when idle (or on first search)
}
// canonical orders of a list, sorted once and cached: new = newest recording first (undated last, newest upload first),
// old = oldest recording first, up = most recently uploaded to YouTube first, az = title
const VIDEO_SORTS = {
  new: (a, b) => (b._r - a._r) || (b._d - a._d),
  old: (a, b) => ((a._r || 99999999) - (b._r || 99999999)) || (b._d - a._d),
  up: (a, b) => (b._d - a._d) || (b._r - a._r),
  az: (a, b) => COLL.compare(a.t, b.t),
};
// transcripts: recording date newest first (rk = YYYYMMDD from the data; undated after all dated ones, by title)
const READ_SORTS = {
  new: (a, b) => ((b.rk || 0) - (a.rk || 0)) || COLL.compare(a.title, b.title),
  old: (a, b) => ((a.rk || 99999999) - (b.rk || 99999999)) || COLL.compare(a.title, b.title),
  az: (a, b) => COLL.compare(a.title, b.title),
};
function ordered(list, key, sorts) {
  let m = IDX.orders.get(list);
  if (!m) { m = {}; IDX.orders.set(list, m); }
  if (!m[key]) m[key] = sorts[key] ? list.slice().sort(sorts[key]) : list;
  return m[key];
}

async function readBody(item) {
  if (!item?.sh) return null;
  if (!D.shardCache.has(item.sh)) D.shardCache.set(item.sh, (async () => {
    const r = await fetch(`data/read/${item.sh}.json.gz`);
    if (!r.ok) throw new Error('shard ' + item.sh);
    const ds = r.body.pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(ds).text());
  })());
  const shard = await D.shardCache.get(item.sh);
  return shard[item.id] || null;
}

// No viewing history is kept (shared Centre Macs); clear the old one (kft.recent.v1) left by earlier versions.
try { localStorage.removeItem('kft.recent.v1'); } catch {}

// ---------- toast ----------
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3800); }

// ---------- cards ----------
function videoMeta(v) { return [v.pl, fmtDate(v.r, true) || fmtDate(v.d, true)].filter(Boolean).join(' · '); }
function videoBadge(v) { return v.kind === 'short' ? 'Short' : IDX.isAudioOnly(v) ? 'Audio' : v.q4k ? 'Film · 4K' : IDX.isDoc(v) ? 'Film' : v.aud ? 'Audio extract' : v.kind === 'extract' ? 'Extract' : v.kind === 'full' ? 'Full' : v.kind === 'podcast' ? 'Podcast' : null; }
function thumbEl(id, alt = '', label = '') {
  const wrap = h('div', { class: 'thumb' });
  const img = h('img', { src: thumb(id), alt, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => { wrap.classList.add('ph'); img.remove(); wrap.prepend(h('span', { class: 'ph-text', text: 'Image needs a connection' })); }, { once: true });
  wrap.append(img);
  if (label) wrap.append(h('span', { class: 'badge', text: label }));
  return wrap;
}
function videoCard(v) {
  return h('a', { class: 'card', href: `#/video/${encodeURIComponent(v.id)}` }, thumbEl(v.id, '', videoBadge(v)), h('div', { class: 't', text: v.t }), h('div', { class: 'm', text: videoMeta(v) }));
}
function showArt(show) { return `data/img/podcast-${show}.jpg`; }
function episodeRow(e) {
  const show = D.podcasts.shows[e.show];
  return h('a', { class: 'row', href: `#/episode/${encodeURIComponent(e.key)}` },
    h('img', { class: 'art', src: showArt(e.show), alt: '', loading: 'lazy' }),
    h('div', null, h('div', { class: 't', text: e.t }), h('div', { class: 'm', text: [show.key === 'uoc' ? 'Urgency of Change' : 'The Krishnamurti Collection', e.n ? 'Ep. ' + e.n : '', fmtDate(e.date, true)].filter(Boolean).join(' · ') })),
    h('div', { class: 'side tnum', text: fmtMins(e.dur) }));
}
function audioRow(v) {
  return h('a', { class: 'row', href: `#/video/${encodeURIComponent(v.id)}` },
    h('img', { class: 'art', src: thumb(v.id, 'default'), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.removeAttribute('src'); } }),
    h('div', null, h('div', { class: 't', text: v.t }), h('div', { class: 'm', text: [IDX.genreName(v).join(', '), videoMeta(v)].filter(Boolean).join(' · ') })),
    h('div', { class: 'side', text: 'YouTube audio' }));
}
const KIND_LABEL = { article: 'Article', transcript: 'Transcript', extract: 'Book extract', quotes: 'Quotes' };
function readRow(it) {
  const meta = [it.source, it.place, fmtDate(it.rec, true) || '', it.words ? `${Math.max(1, Math.round(it.words / 230))} min read` : ''].filter(Boolean).join(' · ');
  return h('a', { class: 'row noart', href: `#/read/${encodeURIComponent(it.id)}` },
    h('div', null, h('div', { class: 't' }, h('span', { class: 'kind', text: KIND_LABEL[it.kind] || it.kind }), it.title), h('div', { class: 'm', text: meta })),
    h('div', { class: 'side' }));
}

// ---------- paged list with filters ----------
function pagedList(container, items, render, { page = 60, gridClass = 'grid' } = {}) {
  const grid = h('div', { class: gridClass, 'data-grid': '' });
  const more = h('button', { class: 'btn load-more' });
  let shown = 0;
  function step() {
    const next = items.slice(shown, shown + page);
    grid.append(...next.map(render));
    shown += next.length;
    more.hidden = shown >= items.length;
    more.textContent = `Show more (${nf.format(items.length - shown)} left)`;
  }
  more.addEventListener('click', () => { const first = shown; step(); const el = grid.children[first]; if (el) el.focus(); });
  container.append(grid, more);
  if (!items.length) grid.replaceWith(h('div', { class: 'empty', text: 'Nothing matches these filters.' }));
  step();
}
function filterBar({ placeholder, onChange, selects = [], countEl }) {
  const input = h('input', { type: 'search', placeholder, 'aria-label': placeholder });
  const bar = h('div', { class: 'filters' }, input, ...selects.map((s) => h('label', null, h('span', { class: 'visually-hidden', text: s.label }), s.el)), countEl);
  let t; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(onChange, 150); });
  for (const s of selects) s.el.addEventListener('change', onChange);
  return { bar, input };
}
function select(label, options, value) {
  const el = h('select', { 'aria-label': label }, ...options.map(([v, t]) => h('option', { value: v, selected: v === value ? true : null, text: t })));
  return { label, el };
}
// filter a pre-sorted list by the words typed (pre-normalised _hay), keeping its order
const filterHay = (list, q, extra) => { const ts = toks(q); if (!ts.length && !extra) return list; return list.filter((x) => (!extra || extra(x)) && hasAll(x._hay, ts)); };

// ---------- views ----------
const view = {};
function head(title, count, lede) {
  return h('div', { class: 'page-head' }, h('div', null, h('h1', { text: title }), lede ? h('p', { class: 'lede muted', text: lede }) : null), count != null ? h('div', { class: 'count', text: count }) : null);
}
function sectionHead(title, href, linkText = 'See all') { return h('div', { class: 'section-head' }, h('h2', { text: title }), href ? h('a', { class: 'more', href, text: linkText }) : null); }

// Home "Latest videos": newest YouTube uploads, without vertical Shorts, at most 4 of one kind (extract / full) and
// 2 of one series, so full talks and films are not crowded out
function homeVideos(n = 8) {
  const pool = ordered([...IDX.watch.extracts, ...IDX.watch.full].filter((v) => v._d && v.kind !== 'short'), 'up', VIDEO_SORTS);
  const out = []; const perKind = {}; const perSer = {};
  for (const v of pool) {
    const k = v.kind; if ((perKind[k] || 0) >= n / 2) continue;
    if (v.ser && (perSer[v.ser] || 0) >= 2) continue;
    perKind[k] = (perKind[k] || 0) + 1; if (v.ser) perSer[v.ser] = (perSer[v.ser] || 0) + 1;
    out.push(v); if (out.length >= n) break;
  }
  return out;
}
view.home = () => {
  const c = D.coverage;
  const latestVideos = homeVideos();
  const latestEps = [...D.podcasts.shows.uoc.episodes.slice(0, 3), ...D.podcasts.shows.collection.episodes.slice(0, 3)].sort((a, b) => String(ymd(b.date)).localeCompare(String(ymd(a.date))));
  const featured = D.topics.topics.filter((t) => t.featured);
  const tiles = h('div', { class: 'tile-grid' },
    tile('#/topics', 'Topics', `${nf.format(c.topics.topics)} topics · ${nf.format(c.topics.items)} items`),
    tile('#/watch', 'Watch', `${nf.format(c.watch.extracts)} extracts · ${nf.format(c.watch.full)} full-length · ${nf.format(c.watch.documentaries)} films`),
    tile('#/listen', 'Listen', `${nf.format(c.listen.audioOnly)} audio talks · ${nf.format(c.listen.podcastEpisodes)} podcast episodes`),
    tile('#/read', 'Read', `${nf.format(c.read.articles)} articles · ${nf.format(c.read.transcripts)} transcripts · ${nf.format(c.read.extracts)} book extracts`));
  return frag(
    h('h1', { class: 'visually-hidden', text: 'Home' }), // no visible heading block: Home starts with the section tiles; the h1 keeps one heading and the title "Home · Krishnamurti Foundation"
    tiles,
    h('section', { class: 'section' }, sectionHead('Latest videos', '#/watch'), h('div', { class: 'grid', 'data-grid': '' }, latestVideos.map(videoCard))),
    h('section', { class: 'section' }, sectionHead('Latest podcast episodes', '#/listen'), h('div', { class: 'grid rows' }, latestEps.map(episodeRow))),
    h('section', { class: 'section' }, sectionHead('Key Topics', '#/topics', 'All topics'), h('div', { class: 'featured-grid' }, featured.map((t) => h('a', { href: `#/topics/${encodeURIComponent(t.id)}` }, h('h3', { text: t.name }), h('div', { class: 'm small muted', text: `${t.items.length} items` }))))),
    h('section', { class: 'section' }, sectionHead('Articles', '#/read/articles'), h('div', { class: 'grid rows' }, IDX.readKind('article').slice(0, 6).map(readRow))),
  );
  function tile(href, t, m) { return h('a', { class: 'tile', href }, h('h2', { text: t }), h('div', { class: 'm', text: m })); }
};

function resolveRef(r) {
  if (r.type === 'video') { const v = IDX.video.get(r.ref); return v && { title: v.t, row: () => (IDX.isAudioOnly(v) ? audioRow(v) : h('a', { class: 'row', href: `#/video/${encodeURIComponent(v.id)}` }, h('img', { class: 'art', src: thumb(v.id, 'default'), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.removeAttribute('src'); } }), h('div', null, h('div', { class: 't', text: v.t }), h('div', { class: 'm', text: ['Video', videoMeta(v)].filter(Boolean).join(' · ') })), h('div', { class: 'side' }))) }; }
  if (r.type === 'episode') { const e = IDX.episode.get(r.ref); return e && { title: e.t, row: () => episodeRow(e) }; }
  if (r.type === 'read') { const it = IDX.readItem.get(r.ref); return it && { title: it.title, row: () => readRow(it) }; }
  if (r.type === 'topic') { const t = IDX.topic.get(r.ref); return t && { title: t.name, row: () => h('a', { class: 'row noart', href: `#/topics/${encodeURIComponent(t.id)}` }, h('div', null, h('div', { class: 't' }, h('span', { class: 'kind', text: 'Topic' }), t.name), h('div', { class: 'm', text: `${t.items.length} items` })), h('div')) }; }
  return null;
}

// Topics
// Opening line of a Key Topic's first text passage, cut cleanly: the first sentence if short enough, else whole words + "…".
function clipText(x, max = 120) {
  const s = String(x || '').replace(/\s+/g, ' ').trim();
  const m = /^(.{24,}?[.?!’”])(?=\s|$)/.exec(s);
  if (m && m[1].length <= max) return m[1];
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > 40 ? cut.slice(0, sp) : s.slice(0, max)).replace(/[\s,;:–—\-(‘“]+$/, '') + '…';
}
function openingLine(t) {
  for (const s of t.featured || []) { const p = s.blocks.find((b) => b.t === 'p' && b.x); if (p) return clipText(p.x); }
  return '';
}
const keyTopics = () => D.topics.topics.filter((t) => t.featured);
const topicHref = (t) => `#/topics/${encodeURIComponent(t.id)}`;
view.topics = () => {
  const ts = D.topics.topics;
  const featured = keyTopics();
  const letters = {};
  for (const t of ts) { const L = (norm(t.name).replace(/[^a-z0-9]/g, '')[0] || '#').toUpperCase(); (letters[L] ||= []).push(t); }
  for (const L in letters) { for (const t of letters[L]) t._k = t._n.replace(/[^a-z0-9 ]/g, ''); letters[L].sort((a, b) => a._k.localeCompare(b._k)); }
  const keys = Object.keys(letters).sort();
  const filter = h('input', { type: 'search', placeholder: 'Filter topics', 'aria-label': 'Filter topics' });
  const idx = h('div', { class: 'topic-index' });
  const az = h('nav', { class: 'az', 'aria-label': 'Jump to letter' }, keys.map((L) => h('a', { href: '#L-' + L, 'data-jump': 'L-' + L, text: L })));
  // all topic links are built once; the filter only hides/shows them (no rebuilding of ~250 nodes per keystroke)
  const groups = keys.map((L) => { const links = letters[L].map((t) => { const a = h('a', { href: topicHref(t) }, t.name, h('span', { class: 'n', text: String(t.items.length) })); a._t = t; return a; }); const el = h('div', { class: 'letter', id: 'L-' + L }, h('h3', { text: L }), links); idx.append(el); return { L, el, links }; });
  const none = h('div', { class: 'empty', text: 'No topic matches.', hidden: true });
  idx.append(none);
  function renderIdx() {
    const ts = toks(filter.value); const shown = new Set();
    for (const g of groups) { let n = 0; for (const a of g.links) { const on = hasAll(a._t._n, ts); a.hidden = !on; if (on) n++; } g.el.hidden = !n; if (n) shown.add(g.L); }
    for (const a of az.children) { const on = shown.has(a.textContent); a.classList.toggle('off', !on); if (on) a.removeAttribute('aria-disabled'); else a.setAttribute('aria-disabled', 'true'); }
    none.hidden = shown.size > 0;
  }
  let ft; filter.addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(renderIdx, 60); });
  renderIdx();
  return frag(
    head('Topics', `${nf.format(ts.length)} topics · ${nf.format(D.coverage.topics.items)} items`, 'The Key Topics and the Index of Topics from kfoundation.org, with their videos, audios, podcasts, texts, articles and quotes.'),
    h('section', null, h('div', { class: 'label', style: 'margin-bottom:12px', text: 'Key Topics' }), h('div', { class: 'featured-grid key-grid' }, featured.map((t) => {
      const line = openingLine(t);
      return h('a', { class: 'key-tile', href: topicHref(t) }, h('h3', { text: t.name }), line ? h('p', { class: 'tile-quote', text: line }) : null, h('div', { class: 'tile-meta', text: `${t.featured.filter((s) => !s.blocks.some((b) => b.t === 'yt')).length} passages · ${t.items.length} items` }));
    }))),
    h('section', { class: 'section index-sec' }, sectionHead('Index of Topics', null), h('div', { class: 'index-layout' }, idx, h('aside', { class: 'az-rail', 'aria-label': 'Filter and jump to letter' }, h('div', { class: 'filters' }, filter), az))),
  );
};
// remaining topic items, grouped by type
const TOPIC_GROUPS = [
  ['videos', 'Videos', (i) => i.type === 'video'],
  ['talks', 'Talks and podcasts', (i) => i.type === 'audio' || i.type === 'episode'],
  ['texts', 'Texts', (i) => i.type === 'read'],
  ['links', 'Links', (i) => i.type === 'link'],
];
const itemKey = (it) => (it.type === 'video' || it.type === 'audio' ? 'v:' : it.type === 'episode' ? 'e:' : 'r:') + (it.ref || it.url);
// Related topics: other index topics that list the same items on kfoundation.org (at least one shared item), most shared first.
function relatedTopics(t, max = 4) {
  const n = new Map();
  for (const it of t.items) for (const o of IDX.topicsByRef.get(itemKey(it)) || []) if (o !== t) n.set(o, (n.get(o) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || COLL.compare(a[0].name, b[0].name)).slice(0, max);
}
// Book credit under a passage: plain text only (the app has no external links).
const credit = (b) => h('p', { class: 'credit', text: b.x });
function keyPassage(s) {
  const body = h('div', { class: 'prose' });
  let run = [];
  const flush = () => { if (run.length) body.append(renderBlocks(run)); run = []; };
  const credits = [];
  for (const b of s.blocks) { if (b.t === 'src') { flush(); credits.push(credit(b)); } else run.push(b); }
  flush();
  return h('article', { class: 'kt-passage' }, h('h3', { class: 'passage-title', text: s.title }), body, credits);
}
view.topic = (id) => {
  const t = IDX.topic.get(id);
  if (!t) return notFound();
  const out = [head(t.name, `${t.items.length} items`)];
  if (t.featured) {
    const isMedia = (s) => s.blocks.some((b) => b.t === 'yt');
    out.push(h('section', { class: 'passages', 'aria-label': 'Key Topic passages' }, h('p', { class: 'label', text: 'Key Topic' }), t.featured.filter((s) => !isMedia(s)).map(keyPassage)));
    for (const s of t.featured.filter(isMedia)) {
      const yt = s.blocks.find((b) => b.t === 'yt');
      const v = IDX.video.get(yt.id);
      const kind = /^audio:/i.test(s.title) ? 'Audio' : 'Video';
      const title = s.title.replace(/^(video|audio):\s*/i, '') || v?.t || kind;
      out.push(h('section', { class: 'group key-video', 'data-group': 'key-video' },
        h('h2', { class: 'group-title', text: kind }),
        h('h3', { class: 'passage-title', text: title }),
        videoEmbed(yt.id, v?.t || title, 'inline'),
        h('p', { class: 'small' }, h('a', { href: `#/video/${encodeURIComponent(yt.id)}`, text: v ? 'Details and transcript' : 'Video page' }))));
    }
  }
  for (const [key, name, test] of TOPIC_GROUPS) {
    const items = t.items.filter(test);
    if (!items.length) continue;
    const g = h('section', { class: 'group', 'data-group': key }, h('h2', { class: 'group-title' }, name, h('span', { class: 'n', text: nf.format(items.length) })));
    if (key === 'videos') g.append(h('div', { class: 'grid', 'data-grid': '' }, items.map((i) => videoCard(IDX.video.get(i.ref) || { id: i.ref, t: i.title, kind: 'unknown' }))));
    else g.append(h('div', { class: 'grid rows' }, items.map(topicItemRow)));
    out.push(g);
  }
  if (t.featured) {
    const ks = keyTopics(); const i = ks.indexOf(t);
    const prev = ks[i - 1], next = ks[i + 1];
    const rel = relatedTopics(t);
    out.push(h('footer', { class: 'topic-foot' },
      h('nav', { class: 'topic-pager', 'aria-label': 'Key Topics' },
        prev ? h('a', { class: 'prev', rel: 'prev', href: topicHref(prev) }, h('span', { class: 'label', text: '← Previous Key Topic' }), h('span', { class: 'pg-name', text: prev.name })) : h('span'),
        next ? h('a', { class: 'next', rel: 'next', href: topicHref(next) }, h('span', { class: 'label', text: 'Next Key Topic →' }), h('span', { class: 'pg-name', text: next.name })) : h('span')),
      rel.length ? h('div', { class: 'related' }, h('h2', { class: 'group-title', text: 'Related topics' }), h('ul', null, rel.map(([o, n]) => h('li', null, h('a', { href: topicHref(o), text: o.name }), h('span', { class: 'small muted', text: ` · ${n} shared item${n === 1 ? '' : 's'}` }))))) : null));
  }
  return frag(out);
};
function topicItemRow(i) {
  if (i.type === 'episode') { const e = IDX.episode.get(i.ref); if (e) return episodeRow(e); }
  if (i.type === 'audio' || i.type === 'video') { const v = IDX.video.get(i.ref); if (v) return audioRow(v); return h('a', { class: 'row noart', href: `#/video/${encodeURIComponent(i.ref)}` }, h('div', null, h('div', { class: 't', text: i.title }), h('div', { class: 'm', text: 'YouTube' })), h('div')); }
  if (i.type === 'read') { const it = IDX.readItem.get(i.ref); if (it) return readRow(it); }
  // an item the Topics index lists but the app does not hold (yet): shown as plain text, never as a link to another site
  return h('div', { class: 'row noart unlinked' }, h('div', null, h('div', { class: 't' }, h('span', { class: 'kind', text: i.label || 'Item' }), i.title), h('div', { class: 'm', text: i.note || 'Not in the app yet' })), h('div'));
}

// Watch
const WATCH_TABS = [['extracts', 'Extracts'], ['full', 'Full-length videos'], ['documentaries', 'Documentaries'], ['subtitles', 'Subtitles']];
const WATCH_LEDE = {
  extracts: 'Short extracts from talks and dialogues, as labelled “Video extract” on kfoundation.org, plus YouTube Shorts.',
  full: 'Complete talks, discussions, dialogues and seminars, as labelled “Full video” on kfoundation.org.',
  documentaries: 'Full-length films from the kfoundation.org archive genre “Film”: documentaries, historical footage and filmed series.',
  subtitles: 'Videos with subtitles, using the caption languages that kfoundation.org lists on each media page.',
};
view.watch = (tab = 'extracts', params) => {
  if (!IDX.watch[tab]) tab = 'extracts';
  const all = IDX.watch[tab];
  const genres = [...new Set(all.flatMap((v) => IDX.genreName(v)))].sort();
  const sortSel = select('Sort', [['new', 'Newest recordings first'], ['old', 'Oldest recordings first'], ['up', 'Recently uploaded'], ['az', 'Title A–Z']], params.get('sort') || 'new');
  const genreSel = select('Genre', [['', 'All genres'], ...genres.map((g) => [g, g])], params.get('genre') || '');
  const countEl = h('span', { class: 'result-n' });
  const list = h('div');
  let lang = params.get('lang') || '';
  const langs = tab === 'subtitles' ? countLangs(all) : null;
  const chips = langs ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Subtitle language' }, h('button', { class: 'chip', 'aria-pressed': lang ? 'false' : 'true', 'data-lang': '', text: `Any language (${nf.format(all.length)})` }), langs.map(([c, n]) => h('button', { class: 'chip', 'aria-pressed': lang === c ? 'true' : 'false', 'data-lang': c, text: `${langName(c)} (${nf.format(n)})` }))) : null;
  if (chips) chips.addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (!b) return; lang = b.dataset.lang; for (const c of chips.children) c.setAttribute('aria-pressed', c === b ? 'true' : 'false'); apply(); });
  const fb = filterBar({ placeholder: 'Filter by title, place or year', onChange: apply, selects: [genreSel, sortSel], countEl });
  function apply() {
    const q = fb.input.value, g = genreSel.el.value, s = sortSel.el.value;
    const items = filterHay(ordered(all, s, VIDEO_SORTS), q, g || lang ? (v) => (!g || IDX.genreName(v).indexOf(g) >= 0) && (!lang || (v.cl || []).indexOf(lang) >= 0) : null);
    countEl.textContent = `${nf.format(items.length)} of ${nf.format(all.length)}`;
    list.replaceChildren();
    pagedList(list, items, (v) => (tab === 'subtitles' ? subtitledCard(v) : videoCard(v)), { page: 60 });
  }
  apply();
  return frag(head('Watch', `${nf.format(all.length)} ${WATCH_TABS.find((t) => t[0] === tab)[1].toLowerCase()}`, WATCH_LEDE[tab]), tabs('watch', WATCH_TABS, tab, (k) => IDX.watch[k].length), fb.bar, chips, list);
};
function countLangs(vs) { const m = new Map(); for (const v of vs) for (const c of v.cl || []) m.set(c, (m.get(c) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1] || langName(a[0]).localeCompare(langName(b[0]))); }
function subtitledCard(v) { const c = videoCard(v); const langs = (v.cl || []).map(langName); c.append(h('div', { class: 'm', text: `Subtitles: ${langs.slice(0, 5).join(', ')}${langs.length > 5 ? ` +${langs.length - 5} more` : ''}` })); return c; }
function tabs(base, list, current, countOf) {
  return h('nav', { class: 'tabs', 'aria-label': 'Sub-sections' }, list.map(([k, t]) => h('a', { href: `#/${base}/${k}`, 'aria-current': k === current ? 'page' : null }, t, countOf ? h('span', { class: 'n', text: nf.format(countOf(k)) }) : null)));
}

view.video = (id) => {
  const v = IDX.video.get(id) || null;
  const title = v ? v.t : topicTitle(id) || 'Video';
  const wrap = videoEmbed(id, title);
  const facts = h('dl', { class: 'facts' });
  const fact = (k, val) => { if (val) facts.append(h('dt', { text: k }), h('dd', null, val)); };
  if (v) {
    fact('Format', v.aud ? 'Audio extract (no moving images)' : v.kind === 'podcast' ? 'Urgency of Change podcast episode (YouTube upload)' : v.kind === 'topic' ? 'Video listed in the Topics index' : ({ extract: 'Video extract', 'full-video': 'Full video', 'full-audio': 'Full audio (no moving images)' }[v.fm] || (v.kind === 'short' ? 'YouTube Short' : v.kind === 'full' ? 'Full length' : v.kind === 'extract' ? 'Extract' : '')) + (v.q4k ? ', 4K restoration' : ''));
    fact('Series', v.ser ? `${v.ser}, part ${v.part} of ${v.parts}` : v.cmp ? `Part ${v.part} of a ${v.parts}-part compilation of extracts` : '');
    fact('Genre', IDX.genreName(v).join(', '));
    fact('Place', v.pl);
    // a year after 1986 is a compilation's release year (Krishnamurti died in 1986); films carry the year they were filmed
    fact(v.rel ? 'Released' : IDX.isDoc(v) && /-01-01$/.test(v.r || '') ? 'Filmed' : 'Recorded', fmtDate(v.r, 'full'));
    fact('Published on YouTube', fmtDate(v.d, 'full'));
    fact('Channel', { kft: 'Krishnamurti Foundation Trust', official: 'J. Krishnamurti – Official Channel' }[v.ch] || '');
    fact('Subtitles', (v.cl || []).map(langName).join(', '));
  }
  const acts = h('div', { class: 'actions' });
  const tr = v?.tr && IDX.readBySlug.get(v.tr);
  if (tr) acts.append(h('a', { class: 'btn primary', href: `#/read/${encodeURIComponent(tr.id)}`, text: 'Read transcript' }));
  const ep = v?.ep && IDX.episode.get(v.ep);
  if (ep) acts.append(h('a', { class: 'btn', href: `#/episode/${encodeURIComponent(ep.key)}`, text: 'Podcast episode in Listen' }));
  const full = v?.f && IDX.video.get(v.f);
  const side = h('div', null, facts);
  if (full) side.append(h('div', { class: 'section' }, h('div', { class: 'label', style: 'margin-bottom:8px', text: 'From the full video' }), videoCard(full)));
  const alt = v?.alt && IDX.video.get(v.alt);
  if (alt) side.append(h('div', { class: 'section' }, h('div', { class: 'label', style: 'margin-bottom:8px', text: alt.q4k ? 'Also in 4K' : 'Original version' }), videoCard(alt)));
  const topics = IDX.topicsByRef.get('v:' + id) || [];
  if (topics.length) side.append(h('div', { class: 'section' }, h('div', { class: 'label', style: 'margin-bottom:6px', text: 'Topics' }), topics.map((t) => h('div', null, h('a', { href: `#/topics/${encodeURIComponent(t.id)}`, text: t.name })))));
  return frag(
    h('p', { class: 'kicker label', text: v && IDX.isAudioOnly(v) ? 'Listen · YouTube audio' : 'Watch' }),
    h('h1', { class: 'video-title', text: title }),
    wrap,
    h('div', { class: 'detail' }, h('div', null, acts, h('p', { class: 'small muted', text: 'Video plays in YouTube’s embedded player and needs an internet connection. YouTube’s Terms of Service apply.' })), side),
  );
};
// title of a video the library does not hold, from the Topics index entry that links to it
function topicTitle(id) { for (const t of IDX.topicsByRef.get('v:' + id) || []) for (const i of t.items) if (i.ref === id && i.title) return i.title; return ''; }
// Click-to-play YouTube embed (poster first; the youtube-nocookie iframe loads only when asked).
// inline (Key Topic pages): no poster image, only the play button, so the page carries no photograph until the video is played.
// The player is driven only through its postMessage interface (enablejsapi=1, no YouTube script is loaded): when a video
// ends it returns to the poster, so YouTube's end-screen suggestions never stay on screen.
const YT_ORIGIN = 'https://www.youtube-nocookie.com';
let ytNow = null; // { wrap, iframe, id, title, extra, timer }
function videoEmbed(id, title, extra) {
  const wrap = h('div', { class: 'video-wrap' + (extra ? ' ' + extra : '') });
  posterInto(wrap, id, title, extra);
  return wrap;
}
function posterInto(wrap, id, title, extra) {
  const start = h('button', { class: 'start', 'aria-label': `Play ${title}` }, h('span', { text: '▶  Play video' }));
  const kids = [];
  if (extra !== 'inline') kids.push(h('img', { class: 'poster', src: thumb(id, 'hqdefault'), alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }));
  kids.push(start);
  wrap.replaceChildren(...kids);
  start.addEventListener('click', () => playVideo(wrap, id, title, extra));
  return start;
}
const embedSrc = (id) => `${YT_ORIGIN}/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&playsinline=1&enablejsapi=1` + (/^https?:$/.test(location.protocol) ? `&origin=${encodeURIComponent(location.origin)}` : '');
function playVideo(wrap, id, title, extra) {
  if (!navigator.onLine) { wrap.append(h('div', { class: 'offline', text: 'You are offline. Videos play from YouTube, so they need an internet connection.' })); return; }
  pauseAudio();
  stopVideo();
  const f = h('iframe', { src: embedSrc(id), title: `YouTube video: ${title}`, allow: 'autoplay; encrypted-media; fullscreen', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' });
  wrap.replaceChildren(f);
  const cur = { wrap, iframe: f, id, title, extra, timer: null, tries: 0 };
  ytNow = cur; YT.known = false; YT.playing = false;
  // ask the player for its state events (the same handshake YouTube's iframe API uses), until it answers
  const hello = () => { if (ytNow !== cur || !f.isConnected || ++cur.tries > 40) { clearInterval(cur.timer); return; } try { f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), YT_ORIGIN); } catch {} };
  f.addEventListener('load', () => { hello(); clearInterval(cur.timer); cur.timer = setInterval(hello, 250); });
  f.focus();
}
function stopVideo() { if (ytNow) { clearInterval(ytNow.timer); ytNow = null; } YT.known = false; YT.playing = false; }
window.addEventListener('message', (e) => {
  const cur = ytNow;
  if (!cur || e.origin !== YT_ORIGIN || e.source !== cur.iframe.contentWindow) return;
  let d = e.data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
  if (!d || typeof d !== 'object' || typeof d.event !== 'string') return;
  clearInterval(cur.timer); // the player answered
  let state = null;
  if (d.event === 'onStateChange' && typeof d.info === 'number') state = d.info;
  else if ((d.event === 'infoDelivery' || d.event === 'initialDelivery') && d.info && typeof d.info.playerState === 'number') state = d.info.playerState;
  if (state == null) return;
  YT.known = true; YT.playing = state === 1 || state === 3; // playing or buffering
  if (state === 0 && cur.wrap.isConnected) { stopVideo(); const btn = posterInto(cur.wrap, cur.id, cur.title, cur.extra); btn.focus({ preventScroll: true }); } // ended: back to the poster
});

// Listen
const LISTEN_TABS = [['audio', 'Audio talks'], ['uoc', 'Urgency of Change'], ['collection', 'The Krishnamurti Collection']];
view.listen = (tab = 'audio', params) => {
  if (!LISTEN_TABS.some((t) => t[0] === tab)) tab = 'audio';
  const countOf = (k) => (k === 'audio' ? IDX.audioOnly.length : D.podcasts.shows[k].count);
  const countEl = h('span', { class: 'result-n' });
  const list = h('div');
  const out = [head('Listen', `${nf.format(IDX.audioOnly.length)} audio talks · ${nf.format(D.coverage.listen.podcastEpisodes)} podcast episodes`, 'Audio-only recordings on YouTube (labelled “Full audio” on kfoundation.org) and both Krishnamurti Foundation podcasts.'), tabs('listen', LISTEN_TABS, tab, countOf)];
  if (tab === 'audio') {
    const genres = [...new Set(IDX.audioOnly.flatMap((v) => IDX.genreName(v)))].sort();
    const genreSel = select('Genre', [['', 'All genres'], ...genres.map((g) => [g, g])], '');
    const sortSel = select('Sort', [['old', 'Oldest recordings first'], ['new', 'Newest recordings first'], ['az', 'Title A–Z']], 'new');
    // subtitles of the audio talks (caption languages on their kfoundation.org media pages)
    const subLangs = countLangs(IDX.audioOnly);
    const subSel = select('Subtitles', [['', 'Any subtitles'], ['*', `With subtitles (${nf.format(IDX.audioOnly.filter((v) => (v.cl || []).length).length)})`], ...subLangs.map(([c, n]) => [c, `Subtitles: ${langName(c)} (${nf.format(n)})`])], '');
    const fb = filterBar({ placeholder: 'Filter by title, place or year', onChange: apply, selects: [genreSel, subSel, sortSel], countEl });
    function apply() {
      const g = genreSel.el.value, sub = subSel.el.value;
      const items = filterHay(ordered(IDX.audioOnly, sortSel.el.value, VIDEO_SORTS), fb.input.value, g || sub ? (v) => (!g || IDX.genreName(v).indexOf(g) >= 0) && (!sub || (sub === '*' ? (v.cl || []).length > 0 : (v.cl || []).indexOf(sub) >= 0)) : null);
      countEl.textContent = `${nf.format(items.length)} of ${nf.format(IDX.audioOnly.length)}`;
      list.replaceChildren(); pagedList(list, items, audioRow, { page: 50, gridClass: 'grid rows' });
    }
    apply();
    out.push(fb.bar, list);
  } else {
    const show = D.podcasts.shows[tab];
    const playLatest = h('button', { class: 'btn primary', text: 'Play latest episode', onclick: () => playEpisode(show.episodes[0]) });
    out.push(h('div', { class: 'show-head' }, h('img', { src: showArt(tab), alt: '' }), h('div', null, h('h2', { text: show.title }), h('p', { class: 'muted', text: `${nf.format(show.count)} episodes` }), h('div', { class: 'actions' }, playLatest))));
    const opts = [['', 'All episodes']];
    if (tab === 'collection') for (const s of show.series) opts.push([s.id, `${s.name} (${s.parts})`]);
    const seriesSel = select('Series', opts, '');
    const sortSel = select('Sort', [['new', 'Newest first'], ['old', 'Oldest first']], 'new');
    const fb = filterBar({ placeholder: 'Filter episodes', onChange: apply, selects: tab === 'collection' ? [seriesSel, sortSel] : [sortSel], countEl });
    function apply() {
      let items = filterHay(show.episodes, fb.input.value);
      if (seriesSel.el.value) { const s = show.series.find((x) => x.id === seriesSel.el.value); const keys = new Set(s.episodes); items = items.filter((e) => keys.has(e.key)); items.sort((a, b) => s.episodes.indexOf(a.key) - s.episodes.indexOf(b.key)); }
      else if (sortSel.el.value === 'old') items = items.slice().reverse();
      countEl.textContent = `${nf.format(items.length)} of ${nf.format(show.count)}`;
      list.replaceChildren(); pagedList(list, items, episodeRow, { page: 50, gridClass: 'grid rows' });
    }
    apply();
    out.push(fb.bar, list);
  }
  return frag(out);
};
view.episode = (key) => {
  const e = IDX.episode.get(key);
  if (!e) return notFound();
  const show = D.podcasts.shows[e.show];
  const desc = h('div', { class: 'desc' }, String(e.desc || '').split(/\n\s*\n/).filter(Boolean).map((p) => h('p', { text: p })));
  const ch = (e.chapters || []).length ? h('section', { class: 'section' }, h('div', { class: 'label', style: 'margin-bottom:6px', text: 'Chapters' }), h('ol', { class: 'chapters' }, e.chapters.map((c) => h('li', null, h('button', { disabled: c.s == null ? true : null, onclick: () => { playEpisode(e, c.s); } }, h('span', { class: 'ct', text: c.s != null ? fmtDur(c.s) : '' }), h('span', null, h('strong', { text: c.t }), c.src ? h('div', { class: 'small muted', text: c.src }) : null)))))) : null;
  const topics = IDX.topicsByRef.get('e:' + key) || [];
  return frag(
    h('p', { class: 'kicker label', text: show.title }),
    h('div', { class: 'show-head' }, h('img', { src: showArt(e.show), alt: '' }), h('div', null,
      h('h1', { text: e.t }),
      h('p', { class: 'muted', text: [e.n ? 'Episode ' + e.n : '', fmtDate(e.date, 'full'), fmtMins(e.dur)].filter(Boolean).join(' · ') }),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', text: '▶ Play', onclick: () => playEpisode(e) })))),
    h('div', { class: 'detail' }, h('div', null, desc, ch), h('div', null, topics.length ? h('div', null, h('div', { class: 'label', style: 'margin-bottom:6px', text: 'Topics' }), topics.map((t) => h('div', null, h('a', { href: `#/topics/${encodeURIComponent(t.id)}`, text: t.name })))) : null)),
  );
};

// Read
const READ_TABS = [['articles', 'Articles', 'article'], ['transcripts', 'Transcripts', 'transcript'], ['extracts', 'Book extracts', 'extract'], ['quotes', 'Quotes', 'quotes']];
view.read = (tab = 'articles', params) => {
  const def = READ_TABS.find((t) => t[0] === tab) || READ_TABS[0];
  tab = def[0];
  const all = IDX.readKind(def[2]);
  const countEl = h('span', { class: 'result-n' });
  const list = h('div');
  const sortOpts = tab === 'transcripts' ? [['new', 'Newest recordings first'], ['old', 'Oldest recordings first'], ['az', 'Title A–Z']] : [['site', 'As on kfoundation.org'], ['az', 'Title A–Z']];
  const sortSel = select('Sort', sortOpts, sortOpts[0][0]);
  const fb = filterBar({ placeholder: tab === 'transcripts' ? 'Filter by title, place or year' : 'Filter by title or book', onChange: apply, selects: [sortSel], countEl });
  function apply() {
    const items = filterHay(ordered(all, sortSel.el.value, READ_SORTS), fb.input.value);
    countEl.textContent = `${nf.format(items.length)} of ${nf.format(all.length)}`;
    list.replaceChildren(); pagedList(list, items, readRow, { page: 60, gridClass: 'grid rows' });
  }
  apply();
  const c = D.coverage.read;
  return frag(head('Read', `${nf.format(c.articles)} articles · ${nf.format(c.transcripts)} transcripts · ${nf.format(c.extracts)} book extracts · ${nf.format(c.quotes)} quote collections`, 'Articles, transcripts, book extracts and quotes from kfoundation.org. All of it is stored in the app and readable offline.'), tabs('read', READ_TABS, tab, (k) => IDX.readKind(READ_TABS.find((t) => t[0] === k)[2]).length), fb.bar, list);
};
view.reader = (id) => {
  const it = IDX.readItem.get(id);
  if (!it) return notFound();
  const body = h('div', { class: 'prose', style: `--reader-size:${localStorage.getItem('kft.readerSize') || 20}px` }, h('p', { class: 'muted', text: 'Loading…' }));
  readBody(it).then((blocks) => { body.replaceChildren(blocks ? renderBlocks(blocks, it.kind === 'transcript') : h('p', { text: 'This text could not be loaded.' })); }).catch(() => body.replaceChildren(h('p', { text: 'This text could not be loaded.' })));
  const size = (d) => { const n = Math.min(28, Math.max(15, (Number(localStorage.getItem('kft.readerSize')) || 20) + d)); localStorage.setItem('kft.readerSize', n); body.style.setProperty('--reader-size', n + 'px'); };
  const meta = [it.source, it.place, fmtDate(it.rec, 'full'), it.words ? `${nf.format(it.words)} words` : ''].filter(Boolean).join(' · ');
  const acts = h('div', { class: 'actions' }, h('span', { class: 'reader-tools' }, h('button', { class: 'icon-btn', 'aria-label': 'Smaller text', onclick: () => size(-1), text: 'A−' }), h('button', { class: 'icon-btn', 'aria-label': 'Larger text', onclick: () => size(1), text: 'A+' })));
  const vids = (it.v || []).map((x) => IDX.video.get(x)).filter(Boolean);
  const fulls = vids.filter((v) => v.kind !== 'extract' && v.kind !== 'short');
  const extracts = vids.filter((v) => v.kind === 'extract' || v.kind === 'short');
  const main = fulls.find((v) => !IDX.isAudioOnly(v)) || fulls[0];
  if (main) acts.append(h('a', { class: 'btn primary', href: `#/video/${encodeURIComponent(main.id)}`, text: IDX.isAudioOnly(main) ? 'Listen to the recording' : 'Watch the full video' }));
  const more = [...fulls.filter((v) => v !== main), ...extracts];
  const extractBox = more.length ? h('details', { class: 'passage' }, h('summary', null, h('span', { class: 'label', text: `${extracts.length && more.length === extracts.length ? 'Video extracts from this recording' : 'More videos of this recording'} · ${more.length}` })), h('div', { class: 'passage-body' }, h('div', { class: 'grid', 'data-grid': '' }, more.map(videoCard)))) : null;
  const topics = IDX.topicsByRef.get('r:' + id) || [];
  return h('article', { class: 'reader' },
    h('header', null, h('p', { class: 'kicker label', text: KIND_LABEL[it.kind] }), h('h1', { text: it.title }), meta ? h('p', { class: 'muted', text: meta }) : null, acts,
      topics.length ? h('p', { class: 'small' }, 'Topics: ', topics.map((t, i) => [i ? ', ' : '', h('a', { href: `#/topics/${encodeURIComponent(t.id)}`, text: t.name })])) : null, extractBox),
    body);
};
function renderBlocks(blocks, transcript) {
  const out = []; let list = null;
  for (const b of blocks) {
    if (b.t !== 'li') list = null;
    if (b.t === 'yt') { const v = IDX.video.get(b.id); out.push(h('div', { class: 'grid', style: 'margin:1em 0' }, videoCard(v || { id: b.id, t: topicTitle(b.id) || 'Video', kind: 'unknown' }))); continue; }
    if (b.t === 'h') out.push(h('h3', { text: b.x }));
    else if (b.t === 'q') out.push(h('blockquote', { text: b.x }));
    else if (b.t === 'src') out.push(h('p', { class: 'src', text: b.x }));
    else if (b.t === 'meta') out.push(h('p', { class: 'meta', text: b.x }));
    else if (b.t === 'li') { if (!list) { list = h('ul'); out.push(list); } list.append(h('li', { text: b.x })); }
    else {
      const m = transcript && /^([A-Z][\w.’' -]{0,28}|[A-Z]{1,4}):\s+(.*)$/.exec(b.x);
      out.push(m ? h('p', null, h('span', { class: 'sp', text: m[1] + ': ' }), m[2]) : h('p', { text: b.x }));
    }
  }
  return frag(out);
}


// Search
function buildSearch() {
  const docs = [];
  for (const v of D.catalog.videos) if (!v.hidden) docs.push({ type: IDX.isAudioOnly(v) ? 'audio' : 'video', ref: v.id, title: v.t, hay: norm(`${v.t} ${v.pl || ''} ${ymd(v.r) || ''} ${IDX.genreName(v).join(' ')} ${v.kind === 'short' ? 'short' : ''}`) });
  for (const e of IDX.episode.values()) docs.push({ type: 'episode', ref: e.key, title: e.t, hay: norm(`${e.t} ${e.theme || ''} ${e.series || ''} ${e.place || ''} ${e.year || ''} ${(e.chapters || []).map((c) => c.t + ' ' + c.src).join(' ')}`) });
  for (const i of D.read.items) docs.push({ type: 'read', ref: i.id, title: i.title, hay: norm(`${i.title} ${i.source || ''} ${i.place || ''} ${ymd(i.rec) || ''} ${KIND_LABEL[i.kind]}`) });
  for (const t of D.topics.topics) docs.push({ type: 'topic', ref: t.id, title: t.name, hay: norm(t.name) });
  IDX.search = docs;
}
view.search = (q) => {
  if (!IDX.search) buildSearch();
  const toks = norm(q).split(/\s+/).filter(Boolean);
  const res = toks.length ? IDX.search.filter((d) => toks.every((t) => d.hay.includes(t))) : [];
  const score = (d) => { const t = norm(d.title); return (t === norm(q) ? 0 : t.startsWith(norm(q)) ? 1 : toks.every((x) => t.includes(x)) ? 2 : 3); };
  res.sort((a, b) => score(a) - score(b));
  const groups = [['topic', 'Topics'], ['video', 'Videos'], ['audio', 'Audio talks'], ['episode', 'Podcast episodes'], ['read', 'Articles, transcripts and texts']];
  const out = [head(q ? `Search: “${q}”` : 'Search', `${nf.format(res.length)} results`, 'Searches titles, places, years, genres, podcast chapters, books and topics across the whole app.')];
  if (q && !res.length) out.push(h('div', { class: 'empty', text: 'No results. Try fewer or different words.' }));
  for (const [type, name] of groups) {
    const g = res.filter((d) => d.type === type);
    if (!g.length) continue;
    const box = h('section', { class: 'search-group group' }, h('span', { class: 'label', text: `${name} · ${nf.format(g.length)}` }));
    const listEl = h('div');
    box.append(listEl);
    if (type === 'video') pagedList(listEl, g.map((d) => IDX.video.get(d.ref)), videoCard, { page: 12 });
    else pagedList(listEl, g, (d) => resolveRef({ type: type === 'audio' ? 'video' : type, ref: d.ref }).row(), { page: 10, gridClass: 'grid rows' });
    out.push(box);
  }
  return frag(out);
};

view.about = () => {
  const c = D.coverage;
  return h('div', { class: 'reader' }, h('h1', { text: 'About this app' }),
    h('div', { class: 'desc' },
      h('p', { text: (bridge ? 'A desktop app' : 'The web test version of the desktop app') + ' for the Krishnamurti Centre. Everything in it comes from public sources: kfoundation.org (topics, articles, transcripts, book extracts, quotes and the media archive), the Krishnamurti Foundation Trust and J. Krishnamurti Official YouTube channels, and the Urgency of Change and Krishnamurti Collection podcasts.' }),
      h('p', { text: `This copy holds data built ${fmtDate(c.generatedAt, 'full')}.` + (bridge ? ' If the startup check is switched on and the sources can be reached, the app adds anything new at startup.' : ' The web version shows this snapshot; it is updated when the site is rebuilt.') }),
      h('p', { text: `There are no accounts, analytics or ads. Reading size and listening position stay ${WHERE}.` }),
      h('p', { text: 'Videos play in YouTube’s embedded player; YouTube’s Terms of Service apply. Podcast audio streams from Podbean. The app opens no other websites. Fonts: Source Serif 4, Inter and Archivo Narrow, under the SIL Open Font License.' })),
    h('dl', { class: 'facts' }, ...Object.entries({ Topics: `${c.topics.topics} topics, ${c.topics.items} items`, Watch: `${c.watch.extracts} extracts, ${c.watch.full} full-length, ${c.watch.documentaries} documentaries, ${c.watch.subtitled} with subtitles`, Listen: `${c.listen.audioOnly} audio talks, ${c.listen.uoc} + ${c.listen.collection} podcast episodes`, Read: `${c.read.articles} articles, ${c.read.transcripts} transcripts, ${c.read.extracts} book extracts, ${c.read.quotes} quote collections` }).flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])));
};
function notFound() { return frag(head('Not found'), h('div', { class: 'empty', text: 'This item is not in the library. It may have been removed from the source.' })); }

// ---------- router ----------
let lastRoute = '';
const scrollMem = new Map();
function route() {
  const raw = location.hash.replace(/^#\/?/, '') || 'home';
  const [path, qs] = raw.split('?');
  const parts = path.split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const params = new URLSearchParams(qs || '');
  scrollMem.set(lastRoute, window.scrollY);
  const main = $('#main');
  let node; let nav = parts[0];
  try {
    switch (parts[0]) {
      case 'home': node = view.home(); break;
      case 'topics': node = parts[1] ? view.topic(parts[1]) : view.topics(); break;
      case 'watch': node = view.watch(parts[1], params); break;
      case 'video': node = view.video(parts[1]); { const v = IDX.video.get(parts[1]); nav = v && IDX.isAudioOnly(v) ? 'listen' : 'watch'; } break;
      case 'listen': node = view.listen(parts[1], params); break;
      case 'episode': node = view.episode(parts[1]); nav = 'listen'; break;
      case 'read': node = parts[1] && IDX.readItem.has(parts[1]) ? view.reader(parts[1]) : view.read(parts[1], params); break;
      case 'search': node = view.search(params.get('q') || ''); nav = ''; break;
      case 'about': node = view.about(); nav = ''; break;
      default: node = notFound();
    }
  } catch (e) { console.error(e); node = frag(head('Something went wrong'), h('div', { class: 'empty', text: String(e.message || e) })); }
  main.replaceChildren(node);
  if (ytNow && !ytNow.wrap.isConnected) stopVideo();
  for (const a of document.querySelectorAll('[data-nav]')) a.toggleAttribute('aria-current', false), a.dataset.nav === nav && a.setAttribute('aria-current', 'page');
  const h1 = main.querySelector('h1');
  document.title = (h1 ? h1.textContent + ' · ' : '') + 'Krishnamurti Foundation';
  window.scrollTo(0, scrollMem.get(raw) || 0);
  if (lastRoute) main.focus({ preventScroll: true });
  lastRoute = raw;
}

// ---------- audio player ----------
const audio = $('#audio');
const P = { ep: null };
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75];
function playEpisode(e, at) {
  const player = $('#player');
  if (P.ep?.key !== e.key) {
    P.ep = e;
    const src = String(e.audio || '');
    if (!src.startsWith('https://')) { P.ep = null; return toast('This episode has no playable audio.'); }
    audio.src = src;
    $('#pl-title').textContent = e.t;
    $('#pl-sub').textContent = D.podcasts.shows[e.show].title;
    $('#pl-art').src = showArt(e.show);
    const pos = Number(localStorage.getItem('kft.pos.' + e.key) || 0);
    if (at == null && pos > 10) audio.currentTime = pos;
    if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: e.t, artist: 'J. Krishnamurti', album: D.podcasts.shows[e.show].title }); } catch {} }
  }
  if (at != null) audio.currentTime = at;
  player.hidden = false;
  document.documentElement.style.setProperty('--player-h', '84px');
  audio.play().catch((err) => { if (!navigator.onLine) toast('You are offline. Podcast episodes need a connection.'); else toast('The audio could not start: ' + err.message); });
}
function pauseAudio() { if (!audio.paused) audio.pause(); }
$('#pl-play').addEventListener('click', () => (audio.paused ? audio.play().catch(() => {}) : audio.pause()));
$('#pl-back').addEventListener('click', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
$('#pl-fwd').addEventListener('click', () => { audio.currentTime = Math.min(audio.duration || 1e9, audio.currentTime + 30); });
$('#pl-speed').addEventListener('click', () => { const i = (SPEEDS.indexOf(audio.playbackRate) + 1) % SPEEDS.length; audio.playbackRate = SPEEDS[i]; $('#pl-speed').textContent = SPEEDS[i] + '×'; });
$('#pl-close').addEventListener('click', () => { audio.pause(); $('#player').hidden = true; document.documentElement.style.setProperty('--player-h', '0px'); });
const range = $('#pl-range');
let seeking = false;
range.addEventListener('input', () => { seeking = true; $('#pl-cur').textContent = fmtDur((range.value / 1000) * (audio.duration || 0)); });
range.addEventListener('change', () => { if (audio.duration) audio.currentTime = (range.value / 1000) * audio.duration; seeking = false; });
audio.addEventListener('play', () => { $('#pl-play').textContent = '❚❚'; $('#pl-play').setAttribute('aria-label', 'Pause'); });
audio.addEventListener('pause', () => { $('#pl-play').textContent = '▶'; $('#pl-play').setAttribute('aria-label', 'Play'); });
audio.addEventListener('loadedmetadata', () => { $('#pl-dur').textContent = fmtDur(audio.duration); });
let lastSave = 0;
audio.addEventListener('timeupdate', () => {
  if (!seeking && audio.duration) { range.value = Math.round((audio.currentTime / audio.duration) * 1000); $('#pl-cur').textContent = fmtDur(audio.currentTime); range.setAttribute('aria-valuetext', `${fmtDur(audio.currentTime)} of ${fmtDur(audio.duration)}`); }
  if (P.ep && Date.now() - lastSave > 5000) { lastSave = Date.now(); localStorage.setItem('kft.pos.' + P.ep.key, Math.floor(audio.currentTime)); }
});
audio.addEventListener('ended', () => { if (P.ep) localStorage.removeItem('kft.pos.' + P.ep.key); });
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('seekbackward', () => { audio.currentTime -= 15; });
    navigator.mediaSession.setActionHandler('seekforward', () => { audio.currentTime += 30; });
  } catch {}
}

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
  if (e.key === 'Escape' && typing) { document.activeElement.blur(); return; }
  if (!typing && e.key === ' ' && !$('#player').hidden && (document.activeElement === document.body || document.activeElement === $('#main'))) { e.preventDefault(); audio.paused ? audio.play() : audio.pause(); return; }
  // arrow keys move between cards in a grid
  if (!typing && ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
    const card = document.activeElement?.closest?.('[data-grid] > *');
    if (!card) return;
    const grid = card.parentElement; const items = [...grid.children]; const i = items.indexOf(card);
    const cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
    const j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowDown' ? i + cols : i - cols;
    if (items[j]) { e.preventDefault(); items[j].focus(); }
  }
});
$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#q').value.trim(); location.hash = '#/search?q=' + encodeURIComponent(q); });
let searchT;
$('#q').addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(() => { const q = $('#q').value.trim(); if (q.length >= 2) history.replaceState(null, '', '#/search?q=' + encodeURIComponent(q)), route(); }, 250); });
// letter jump links; any non-app link is inert
document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  if (a.dataset.jump) { e.preventDefault(); const el = document.getElementById(a.dataset.jump); if (el) { el.scrollIntoView({ block: 'start' }); el.querySelector('a')?.focus({ preventScroll: true }); } return; }
  // the app has no links to other sites; anything that is not an in-app link does nothing (never opens a browser)
  const href = a.getAttribute('href') || '';
  if (!/^#/.test(href)) e.preventDefault();
});

// ---------- light / dark ----------
// Follows the system setting (prefers-color-scheme) until the toggle is used; the choice is kept in localStorage.
const darkMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const themeNow = () => document.documentElement.dataset.theme || (darkMQ?.matches ? 'dark' : 'light');
function syncThemeToggle() { const b = $('#theme-toggle'); if (!b) return; const dark = themeNow() === 'dark'; b.setAttribute('aria-pressed', dark ? 'true' : 'false');  }
$('#theme-toggle')?.addEventListener('click', () => { const next = themeNow() === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next; try { localStorage.setItem('kft.theme', next); } catch {} syncThemeToggle(); });
darkMQ?.addEventListener?.('change', syncThemeToggle);
syncThemeToggle();

// ---------- shared-computer session reset ----------
// The Centre's Macs are shared: after a period with no input (default 20 minutes; config "idleMinutes"), and never while
// audio or a video is playing, the app returns to Home and forgets this visitor's session: the open player, the search
// text, listening positions (kft.pos.*) and remembered scroll positions.
const IDLE = { minutes: 20, last: Date.now(), timer: null };
const YT = { playing: false, known: false }; // state of the on-screen YouTube player, from its postMessage events
function noteInput() { IDLE.last = Date.now(); }
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focusin']) document.addEventListener(ev, noteInput, { capture: true, passive: true });
function mediaBusy() {
  if (!audio.paused && !audio.ended) return true;
  if (!document.querySelector('.video-wrap iframe')) return false;
  return YT.known ? YT.playing : 'unknown';
}
function closePlayer() {
  audio.pause(); audio.removeAttribute('src'); try { audio.load(); } catch {}
  P.ep = null; $('#player').hidden = true; document.documentElement.style.setProperty('--player-h', '0px');
}
function resetSession() {
  closePlayer();
  YT.playing = false; YT.known = false;
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('kft.pos.')) localStorage.removeItem(k); } catch {}
  const q = $('#q'); q.value = ''; clearTimeout(searchT);
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  scrollMem.clear();
  if (location.hash !== '#/home') { history.replaceState(null, '', '#/home'); }
  lastRoute = '';
  route(); // re-renders Home, which also removes any open video player
  window.scrollTo(0, 0);
  IDLE.last = Date.now();
}
function idleCheck() {
  const idle = Date.now() - IDLE.last;
  if (idle < IDLE.minutes * 60000) return;
  const busy = mediaBusy();
  // a video whose state we cannot read (no player messages) counts as playing for up to 3 hours
  if (busy === true || (busy === 'unknown' && idle < 3 * 3600000)) return;
  resetSession();
}
async function startIdle() {
  try { const c = bridge?.config ? await bridge.config() : null; if (c && Number(c.idleMinutes) > 0) IDLE.minutes = Number(c.idleMinutes); } catch {}
  IDLE.timer = setInterval(idleCheck, 15000);
}

// ---------- start ----------
async function start() {
  try { await loadAll(); }
  catch (e) { $('#main').replaceChildren(h('div', { class: 'empty', text: 'The library could not be loaded: ' + e.message })); return; }
  updateStatus();
  window.addEventListener('hashchange', route);
  route();
  startIdle();
  if (bridge?.onDataUpdated) bridge.onDataUpdated(async (info) => {
    if (info?.state !== 'updated') { updateStatus(info); return; }
    const before = D.coverage.generatedAt;
    try { await loadAll(); } catch { return; }
    updateStatus(info);
    if (D.coverage.generatedAt !== before && !/^(video|episode|read\/)/.test(lastRoute)) route();
    if (info.added) toast(`Library updated from the live sources: ${info.added}.`);
  });
}
// Web build only: a small service worker keeps the pages and the library data that were opened available offline.
if (WEB_BUILD && !bridge && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {}); });
}
function updateStatus(info) {
  const s = $('#data-status');
  s.textContent = (WEB_BUILD ? 'Web test version · ' : '') + `Library: ${fmtDate(D.coverage.generatedAt, 'full')}` + (info?.state === 'checking' ? ' · checking for updates…' : info?.state === 'offline' || !navigator.onLine ? ' · offline' : info?.state === 'updated' || info?.state === 'current' ? ' · up to date' : '');
}
window.addEventListener('online', () => updateStatus());
window.addEventListener('offline', () => updateStatus({ state: 'offline' }));
start();
