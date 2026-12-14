'use strict';
// Krishnamurti Foundation desktop app: data builder.
// Shared by scripts/build-data.mjs (bundled snapshot) and the app's main process (live refresh at startup).
// All site text is treated as data: it is reduced to plain-text blocks here and always escaped / set via
// textContent in the UI. Nothing is invented: every item comes from a public source listed in SOURCES.

const { OEMBED, fixPlace, fixLangs } = require('./curation.cjs');

const SOURCES = {
  pub: 'https://kftpublications.github.io/kft-app/data/',
  wp: 'https://kfoundation.org/wp-json/wp/v2/',
  site: 'https://kfoundation.org/',
  rss: {
    uoc: 'https://feed.podbean.com/krishnamurti/feed.xml',
    collection: 'https://feed.podbean.com/krishnamurticollection/feed.xml',
  },
};

// Only these hosts may ever be fetched by the builder or the app's refresh.
const ALLOWED_HOSTS = new Set([
  'kfoundation.org', 'www.kfoundation.org', 'krishnamurticentre.org.uk', 'www.krishnamurticentre.org.uk',
  'kftpublications.github.io', 'feed.podbean.com', 'pbcdn1.podbean.com', 'mcdn.podbean.com',
]);
function assertAllowed(url) {
  const h = new URL(url).hostname;
  if (!ALLOWED_HOSTS.has(h)) throw new Error('Host not allowed: ' + h);
}

// ---------- text helpers ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', bull: '•', copy: '©', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ouml: 'ö', uuml: 'ü', auml: 'ä', ccedil: 'ç', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', shy: '' };
function decode(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return ''; } }
    return Object.prototype.hasOwnProperty.call(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : m;
  });
}
const clean = (s) => decode(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim();

// Words that suggest text addressed to an AI agent / hidden instructions. Matches are reported, never obeyed.
const FLAG_RE = /(ignore (all |any )?(previous|prior|above) instructions|as an ai\b|ai assistant|language model|system prompt|you are an? (ai|ai agent|ai assistant|large language model)\b|send (this|the) data to|disregard (your|the) instructions)/i;
function scanFlags(where, text, flags) {
  const m = FLAG_RE.exec(text);
  if (m) flags.push({ where, match: m[0], context: text.slice(Math.max(0, m.index - 120), m.index + 160) });
}

// HTML (or Divi shortcode content) -> plain-text blocks [{t:'p'|'h'|'q'|'li'|'src', x}] (+ {t:'yt', id}).
function htmlToBlocks(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|form|button|select)\b[\s\S]*?<\/\1>/gi, ' ');
  // drop elements hidden by inline style (never shown on the site either)
  s = s.replace(/<(\w+)[^>]*style="[^"]*display:\s*none[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<iframe[^>]*src="[^"]*(?:youtube(?:-nocookie)?\.com\/embed\/|youtu\.be\/)([\w-]{11})[^"]*"[^>]*>[\s\S]*?<\/iframe>/gi, '\n\u0001Y$1\u0002\n');
  s = s.replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ');
  // Divi / WP shortcodes (attributes may contain encoded quotes)
  s = s.replace(/\[\/?et_pb_[^\]]*\]/g, '\n').replace(/\[\/?(?:caption|embed|audio|video|gallery|vc_[a-z_]+)[^\]]*\]/g, '\n');
  s = s.replace(/<h([1-6])\b[^>]*>/gi, '\n\u0001H\u0002').replace(/<\/h[1-6]>/gi, '\n');
  s = s.replace(/<p\b[^>]*text-align:\s*right[^>]*>/gi, '\n\u0001S\u0002');
  s = s.replace(/<blockquote\b[^>]*>/gi, '\n\u0001Q[\u0002\n').replace(/<\/blockquote>/gi, '\n\u0001Q]\u0002\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n\u0001L\u0002');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(p|div|section|article|ul|ol|li|tr|table|figure|figcaption|header|footer)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decode(s);
  const out = []; let inQ = false;
  for (let line of s.split('\n')) {
    let t = 'p';
    const m = /^\s*\u0001(H|S|L|Q\[|Q\]|Y[\w-]{11})\u0002/.exec(line);
    if (m) {
      line = line.slice(m[0].length);
      if (m[1] === 'Q[') { inQ = true; continue; }
      if (m[1] === 'Q]') { inQ = false; continue; }
      if (m[1][0] === 'Y') { out.push({ t: 'yt', id: m[1].slice(1) }); continue; }
      t = m[1] === 'H' ? 'h' : m[1] === 'S' ? 'src' : 'li';
    }
    const x = line.replace(/[\u0001\u0002]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      // icon-font glyphs (Divi share buttons: Facebook, X, email) are private-use characters that show as empty boxes
      .replace(/[\ue000-\uf8ff]/g, '').replace(/\s+/g, ' ').trim();
    if (!x || /^[\s\-–—·•|]*$/.test(x)) continue;
    out.push({ t: inQ && t === 'p' ? 'q' : t, x });
  }
  // remove site chrome that can sneak into page content
  return out.filter((b) => !(b.x && /^(Purchase · Read|Purchase|Read|Share|Tweet|Back to top|→)$/i.test(b.x)));
}

// Page clean-up: drop the site-wide "Who Was Krishnamurti?" trailer, mark attributions and bylines,
// and drop a short quote that the site repeats in full right after it.
function tidyBlocks(blocks) {
  let out = blocks.slice();
  const cut = out.findIndex((b, i) => i > 2 && b.x && /^(Who Was Krishnamurti\?)$/.test(b.x));
  if (cut > 0) out = out.slice(0, cut);
  out = out.map((b) => {
    if (!b.x) return b;
    if ((b.t === 'h' || b.t === 'p') && /^Krishnamurti,\s/.test(b.x) && b.x.length < 110) return { t: 'src', x: b.x };
    if (/^Curated by\b/i.test(b.x) || /^\d+-minute read$/i.test(b.x)) return { t: 'meta', x: b.x };
    if (b.t === 'h' && /^From (Krishnamurti’s Book|KRISHNAMURTI’S)\b/.test(b.x)) return { t: 'meta', x: b.x };
    return b;
  });
  const res = [];
  for (let i = 0; i < out.length; i++) {
    const b = out[i];
    if (b.t === 'p' && b.x && b.x.length >= 30) {
      const next = out.slice(i + 1, i + 4).find((n) => n.t === 'p' || n.t === 'q');
      if (next && next.x && next.x !== b.x && next.x.startsWith(b.x.replace(/[.…]+$/, ''))) continue;
      if (next && next.x === b.x) continue;
    }
    res.push(b);
  }
  return res;
}
const isoNow = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}Z`; };
const isoOf = (d) => { if (isNaN(d)) return null; const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00Z`; };

function stripPageTitle(raw) {
  const t = clean(raw);
  const m = /^Krishnamurti:\s*(.+?)\s*[·•]\s*(From:.*|Transcript of.*)$/i.exec(t);
  if (m) return { title: m[1], source: m[2].replace(/^From:\s*/i, '') };
  const m2 = /^(.+?)\s*[·•]\s*(From:.*)$/i.exec(t);
  if (m2) return { title: m2[1].replace(/^Krishnamurti:\s*/i, ''), source: m2[2].replace(/^From:\s*/i, '') };
  return { title: t.replace(/^Krishnamurti:\s*/i, ''), source: '' };
}

const slugKey = (u) => { try { return decodeURIComponent(String(u).trim().replace(/[#?].*$/, '').replace(/\/+$/, '').split('/').pop()).toLowerCase().normalize('NFC'); } catch { return String(u).toLowerCase(); } };
const ytId = (u) => (/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([\w-]{11})/.exec(u) || [])[1] || null;

// ---------- site page parsers ----------
function parseToggles(html) {
  // Divi toggles: <div id? class="... et_pb_toggle ..."><h3 class="et_pb_toggle_title">T</h3><div class="et_pb_toggle_content ...">C</div></div>
  const out = [];
  const re = /<div(?:\s+id="([^"]*)")?\s+class="[^"]*\bet_pb_toggle\b[^"]*"[^>]*>\s*<h[1-6] class="et_pb_toggle_title">([\s\S]*?)<\/h[1-6]>\s*<div class="et_pb_toggle_content[^"]*">([\s\S]*?)<\/div>\s*<\/div>/g;
  let m;
  while ((m = re.exec(html))) out.push({ anchor: m[1] || null, title: clean(m[2]), html: m[3], index: m.index });
  return out;
}

function parseTopicsPage(html) {
  const body = html.slice(html.indexOf('<body'));
  const idxPos = body.search(/<h2[^>]*>\s*Index of Topics\s*<\/h2>/);
  const keyPos = Math.max(0, body.search(/<h1[^>]*>\s*Key Topics\s*<\/h1>/));
  // Key topics: h2 headings between Key Topics and Index of Topics, each followed by toggles.
  const keySeg = body.slice(keyPos, idxPos);
  const h2s = [...keySeg.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => ({ name: clean(m[1]), index: m.index })).filter((h) => h.name && !/^Key Topics$/i.test(h.name));
  const keyToggles = parseToggles(keySeg);
  const key = h2s.map((h, i) => {
    const end = i + 1 < h2s.length ? h2s[i + 1].index : Infinity;
    const sections = keyToggles.filter((t) => t.index > h.index && t.index < end).map((t) => ({ title: t.title, blocks: htmlToBlocks(t.html) }));
    return { name: h.name, sections };
  }).filter((k) => k.sections.length);
  // Index of topics
  const idxSeg = body.slice(idxPos);
  const topics = parseToggles(idxSeg).map((t) => {
    const links = [];
    for (const m of t.html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const inner = m[2];
      const lab = /<span[^>]*>([\s\S]*?)<\/span>/.exec(inner);
      const label = lab ? clean(lab[1]).replace(/:$/, '').toUpperCase() : '';
      const text = clean(inner.replace(/<span[^>]*>[\s\S]*?<\/span>/, '')).replace(/^→\s*/, '');
      links.push({ label, href: decode(m[1]).trim(), text });
    }
    return { anchor: t.anchor, name: t.title, links };
  });
  return { key, topics };
}

function parseArticlesPage(html) {
  // the article cards sit in #main-content; the site footer starts at its first <h4>
  const start = Math.max(html.indexOf('id="main-content"'), 0);
  const end = html.indexOf('<h4', start);
  const body = html.slice(start, end > 0 ? end : undefined);
  const seen = new Set(); const out = [];
  for (const m of body.matchAll(/<a\b[^>]*href="(https:\/\/kfoundation\.org\/[^"#?]+)"/g)) {
    const k = slugKey(m[1]);
    if (!seen.has(k)) { seen.add(k); out.push(k); }
  }
  return out;
}

function parseQuotesPage(html) {
  const out = [];
  const re = /<div id="([a-z0-9-]+-quotes)" class="et_pb_module/g;
  const ids = [...html.matchAll(re)].map((m) => ({ anchor: m[1], index: m.index }));
  for (let i = 0; i < ids.length; i++) {
    const seg = html.slice(ids[i].index, i + 1 < ids.length ? ids[i + 1].index : html.indexOf('id="main-footer"', ids[i].index));
    // the next section can start with the social module; cut there too
    const segCut = seg.split(/<div id="social"/)[0];
    let blocks = htmlToBlocks(segCut);
    const name = (blocks.find((b) => b.t === 'h') || {}).x || ids[i].anchor.replace(/-quotes$/, '');
    blocks = blocks.slice(blocks.findIndex((b) => b.t === 'h') + 1);
    // each quote appears twice on the site (short + "More" expansion): keep the full text only
    const res = []; let pending = null;
    for (const b of blocks) {
      if (b.t === 'h' && /^More$/i.test(b.x)) { if (pending) { res.push(...pending.head); pending.more = true; } continue; }
      if (b.t === 'h') { if (pending && !pending.more) res.push(...pending.head, ...pending.short); pending = { head: [b], short: [], more: false }; continue; }
      if (!pending) { res.push(b); continue; }
      if (pending.more) {
        if (/^Krishnamurti,/.test(b.x)) continue;
        res.push(b);
      } else {
        if (/^Krishnamurti,/.test(b.x)) { pending.head.push({ t: 'src', x: b.x.replace(/\s*\|.*$/, '') }); continue; }
        pending.short.push(b);
      }
    }
    if (pending && !pending.more) res.push(...pending.head, ...pending.short);
    // put each source line after its quote text
    const fixed = []; let src = null;
    for (const b of res) {
      if (b.t === 'h') { if (src) fixed.push(src); src = null; fixed.push(b); continue; }
      if (b.t === 'src') { src = b; continue; }
      fixed.push(b);
    }
    if (src) fixed.push(src);
    out.push({ anchor: ids[i].anchor, name, blocks: fixed });
  }
  return out;
}

// ---------- RSS ----------
function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const tag = (n) => { const r = new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>').exec(it); return r ? r[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1') : ''; };
    const enc = /<enclosure[^>]*url="([^"]+)"/.exec(it);
    const dur = tag('itunes:duration');
    let durationSec = null;
    if (dur) { const p = dur.trim().split(':').map(Number); durationSec = p.reduce((a, b) => a * 60 + b, 0) || null; }
    const pd = new Date(clean(tag('pubDate')));
    items.push({ guid: clean(tag('guid')), title: clean(tag('title')), link: clean(tag('link')), date: isoOf(pd), audioUrl: enc ? decode(enc[1]) : null, durationSec, episode: Number(clean(tag('itunes:episode'))) || null, season: Number(clean(tag('itunes:season'))) || null, description: htmlToBlocks(tag('description') || tag('content:encoded')).map((b) => b.x).filter(Boolean).join('\n\n') });
  }
  return items;
}

// ---------- main build ----------
// io: { text(url) -> string|null, json(url) -> obj|null, log(msg) }
// prev: previous output (for incremental refresh): { catalog, readIndex, meta }
async function buildData(io, { mode = 'full', prev = null, since = null } = {}) {
  const flags = [];
  const warn = []; const log = io.log || (() => {});
  const now = isoNow();

  // 1. Published library data (already built nightly from kfoundation.org archive + YouTube RSS + Podbean RSS)
  const pub = {};
  for (const f of ['videos/kft/index.json', 'videos/official/index.json', 'videos/other/index.json', 'archive/index.json', 'podcasts/uoc.json', 'podcasts/collection.json', 'coverage.json']) {
    pub[f] = await io.json(SOURCES.pub + f);
    if (!pub[f]) warn.push('missing ' + f);
  }
  const archive = pub['archive/index.json'] || { rows: [], genres: {}, audiences: {} };
  const genres = archive.genres || {};
  const audiences = archive.audiences || {};
  const byYt = new Map();
  for (const r of archive.rows) if (r.y && !byYt.has(r.y)) byYt.set(r.y, r);
  const trToArchive = new Map();
  for (const r of archive.rows) if (r.tr) { if (!trToArchive.has(r.tr)) trToArchive.set(r.tr, []); trToArchive.get(r.tr).push(r); }

  // 2. Videos (Watch + audio-only for Listen)
  const videos = []; const seenV = new Set();
  for (const ch of ['kft', 'official', 'other']) {
    const idx = pub[`videos/${ch}/index.json`];
    for (const r of idx?.rows || []) {
      if (seenV.has(r.id)) continue; seenV.add(r.id);
      const a = byYt.get(r.id);
      // the archive's own title (clean, complete) wins over the YouTube upload title ("J. Krishnamurti - … - …", often cut with "...")
      const v = { id: r.id, t: clean((a && a.t) || r.t), ch, kind: r.kind || 'unknown' };
      if (r.d) v.d = r.d;
      if (r.k) v.k = r.k;
      if (r.fm || a?.fm) v.fm = r.fm || a.fm;
      if (r.sh) v.sh = 1;
      if (r.f) v.f = r.f;
      if (r.pl || a?.pl) v.pl = fixPlace(clean(r.pl || a.pl));
      if (r.y) v.y = r.y;
      if (r.r || a?.r) v.r = r.r || a.r;
      if (r.s) v.s = r.s;
      if (a) { v.ar = a.id; if (a.s) v.as = a.s; if (a.g?.length) v.g = a.g; if (a.a?.length) v.au = a.a; if (a.cl?.length) v.cl = fixLangs(a.cl); if (a.tr) v.tr = a.tr; }
      videos.push(v);
    }
  }
  // archive items whose YouTube video is in neither channel index
  for (const a of archive.rows) {
    if (!a.y || seenV.has(a.y)) continue; seenV.add(a.y);
    const v = { id: a.y, t: clean(a.t), ch: a.ch || 'other', kind: a.fm === 'extract' ? 'extract' : a.fm ? 'full' : 'unknown', fm: a.fm, ar: a.id, as: a.s };
    if (a.r) v.r = a.r; if (a.pl) v.pl = fixPlace(clean(a.pl)); if (a.g?.length) v.g = a.g; if (a.a?.length) v.au = a.a; if (a.cl?.length) v.cl = fixLangs(a.cl); if (a.tr) v.tr = a.tr; if (a.h) v.hidden = 1;
    videos.push(v);
  }
  const vById = new Map(videos.map((v) => [v.id, v]));
  const filmGenre = Number(Object.keys(genres).find((k) => /^film$/i.test(genres[k]))) || null;
  const extractsGenre = Number(Object.keys(genres).find((k) => /^extracts$/i.test(genres[k]))) || null;
  // Urgency of Change episodes uploaded to YouTube (podcast mirrors): not Watch extracts; linked to the episode in Listen
  for (const v of videos) {
    const m = /^(?:Urgency of Change - )?The Krishnamurti Podcast - Ep\. (\d+)\b/.exec(v.t);
    if (m || v.k === 'podcast') { v.kind = 'podcast'; if (m) v.pod = Number(m[1]); }
  }
  // The Real Revolution (4K): the eight 2025 uploads of the 1966 film series, listed as extracts by the channel feed.
  // They are full-length films: same series as the archive's "1. Where are we going?" … "8. The end of conflict" (Film, 1966).
  const rrOld = new Map();
  for (const v of videos) { const m = /^(\d)\. /.exec(v.t); if (m && v.fm === 'full-video' && filmGenre && (v.g || []).indexOf(filmGenre) >= 0 && String(v.r || '').slice(0, 4) === '1966') rrOld.set(Number(m[1]), v); }
  for (const v of videos) {
    const m = /—\s*The Real Revolution \(4K\).*\(Ep\. (\d)\/8\)/.exec(v.t);
    if (!m) continue;
    const n = Number(m[1]); const old = rrOld.get(n);
    v.kind = 'full'; v.fm = 'full-video'; v.q4k = 1; v.ser = 'The Real Revolution'; v.part = n; v.parts = 8;
    if (filmGenre) v.g = [filmGenre];
    if (old) { v.alt = old.id; old.alt = v.id; if (old.r) v.r = old.r; if (old.pl) v.pl = old.pl; }
  }
  for (const [n, old] of rrOld) { old.ser = 'The Real Revolution'; old.part = n; old.parts = 8; }
  // compilations released after 1986 (Krishnamurti died in February 1986): the year is the release year, not a recording
  // date. The 1997 series is numbered 1–12 in its titles.
  const comp97 = videos.filter((v) => extractsGenre && (v.g || []).indexOf(extractsGenre) >= 0 && v.fm === 'full-video' && /^\d+\. /.test(v.t) && String(v.r || '').slice(0, 4) === '1997');
  for (const v of videos) if (Number(String(v.r || '').slice(0, 4)) > 1986) v.rel = 1;
  for (const v of comp97) { v.part = Number(/^(\d+)\./.exec(v.t)[1]); v.parts = comp97.length; v.cmp = 1; }
  // audio extracts: "(Audio)" in the archive title
  for (const v of videos) if (v.kind === 'extract' && /\(Audio\)\s*$/.test(v.t)) v.aud = 1;

  // 3. Podcasts: published JSON, plus any newer RSS items
  const shows = {};
  for (const [key, file] of [['uoc', 'podcasts/uoc.json'], ['collection', 'podcasts/collection.json']]) {
    const p = pub[file];
    const eps = (p?.episodes || []).map((e) => ({ key: e.key, show: key, n: e.number, t: clean(e.title), date: e.date, dur: e.durationSec, audio: e.audioUrl, link: e.link, desc: e.description || '', theme: e.theme || undefined, series: e.series || undefined, part: e.part, parts: e.parts, place: fixPlace(e.place) || undefined, year: e.year || undefined, chapters: (e.chapters || []).map((c) => ({ s: c.start, t: clean(c.title), src: clean(c.source || '') })) }));
    const rssXml = await io.text(SOURCES.rss[key]);
    let added = 0;
    if (rssXml) {
      const have = new Set((p?.episodes || []).map((e) => e.id));
      const haveAudio = new Set(eps.map((e) => e.audio));
      const rss = parseRss(rssXml);
      const maxN = Math.max(0, ...eps.map((e) => e.n || 0));
      const fresh = rss.filter((r) => r.audioUrl && !have.has(r.guid) && !haveAudio.has(r.audioUrl));
      // newest first in feed; number them after the current maximum in date order
      fresh.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      fresh.forEach((r, i) => { eps.push({ key: (key === 'uoc' ? 'u' : 'c') + 'r' + (maxN + i + 1), show: key, n: maxN + i + 1, t: r.title, date: r.date, dur: r.durationSec, audio: r.audioUrl, link: r.link, desc: r.description, rss: 1 }); added++; });
    } else warn.push('rss unavailable: ' + key);
    eps.sort((a, b) => (b.n || 0) - (a.n || 0));
    shows[key] = { key, title: clean(p?.show?.title || ''), link: p?.show?.link || '', image: p?.show?.image || '', count: eps.length, rssAdded: added, episodes: eps, series: (p?.series || []).map((s) => ({ id: s.id, name: clean(s.name), parts: s.parts, episodes: s.episodes, place: s.place, year: s.year })) };
    for (const e of eps) scanFlags(`podcast ${e.key}`, e.t + ' ' + e.desc, flags);
  }
  const uocByN = new Map(shows.uoc.episodes.map((e) => [e.n, e.key]));
  for (const v of videos) if (v.pod && uocByN.has(v.pod)) v.ep = uocByN.get(v.pod);

  // 4. kfoundation.org pages + transcripts (REST)
  const pages = await io.listAll(SOURCES.wp + 'pages', 'id,slug,title,link,date,modified,content', mode === 'refresh' ? since : null);
  const trans = await io.listAll(SOURCES.wp + 'kft_transcript', 'id,slug,title,link,date,modified,content', mode === 'refresh' ? since : null);
  const topicsHtml = await io.text(SOURCES.site + 'topics/');
  const articlesHtml = await io.text(SOURCES.site + 'articles/');
  const quotesHtml = await io.text(SOURCES.site + 'quotes/');
  for (const [n, h] of [['topics', topicsHtml], ['articles', articlesHtml], ['quotes', quotesHtml]]) if (h) scanFlags('page ' + n, clean(h.slice(h.indexOf('<body'))), flags);

  // Read index (keyed by id) and bodies
  const read = new Map(prev?.readIndex ? prev.readIndex.items.map((i) => [i.id, i]) : []);
  const bodies = new Map(); // id -> blocks (only new/changed in refresh mode)
  const pageBySlug = new Map();
  for (const it of read.values()) if (it.slug && it.id[0] === 'p') pageBySlug.set(it.slug, it);
  const articleSlugs = new Set(articlesHtml ? parseArticlesPage(articlesHtml) : (prev?.readIndex?.articleSlugs || []));

  for (const p of pages || []) {
    const slug = slugKey(p.slug);
    const raw = p.content?.rendered || '';
    const { title, source } = stripPageTitle(p.title?.rendered || '');
    const it = { id: 'p' + p.id, slug, url: p.link, title, source, date: (p.date || '').slice(0, 10), modified: p.modified };
    pageBySlug.set(slug, it);
    it._raw = raw;
  }
  const pagesSeen = [...pageBySlug.values()];
  // classify pages
  const isTranscriptPage = (it) => /^Transcript of/i.test(it.source) || /-transcript$/.test(it.slug);
  const isExtract = (it) => !!it.source && !isTranscriptPage(it);
  const topicData = topicsHtml ? parseTopicsPage(topicsHtml) : null;
  const topicLinkedSlugs = new Map(); // slug -> label
  for (const t of topicData?.topics || []) for (const l of t.links) if (/kfoundation\.org/.test(l.href)) topicLinkedSlugs.set(slugKey(l.href), l.label);

  const classify = (it) => {
    if (/^urgency-of-change-podcast-episode/.test(it.slug)) return null; // the podcast episode itself is in Listen
    if (articleSlugs.has(it.slug) || topicLinkedSlugs.get(it.slug) === 'ARTICLE') return 'article';
    if (/^15-quotes-on-./.test(it.slug)) return 'quotes';
    if (isTranscriptPage(it)) return 'transcript';
    if (isExtract(it) || topicLinkedSlugs.get(it.slug) === 'TEXT') return 'extract';
    return null;
  };
  for (const it of pageBySlug.values()) {
    if (!it._raw && !it.kind) continue;
    const kind = it.kind || classify(it);
    if (!kind) { delete it._raw; continue; }
    if (it._raw !== undefined) {
      let blocks = tidyBlocks(htmlToBlocks(it._raw));
      delete it._raw;
      // drop a leading heading identical to the title
      if (blocks[0]?.t === 'h' && blocks[0].x.replace(/^Krishnamurti:\s*/i, '') === it.title) blocks.shift();
      // on the 15-quotes pages a book title set as a heading (Krishnamurti’s Notebook) is the quote's source line, like "Krishnamurti, …"
      if (kind === 'quotes') blocks = blocks.map((b) => (b.t === 'h' && b.x && b.x.length < 110 ? { t: 'src', x: b.x } : b));
      if (!blocks.some((b) => b.t !== 'h' && b.x && b.x.length > 40)) { warn.push('empty page body: ' + it.slug); continue; }
      it.kind = kind; it.words = blocks.reduce((n, b) => n + (b.x ? b.x.split(' ').length : 0), 0);
      bodies.set(it.id, blocks);
      scanFlags('page ' + it.slug, blocks.map((b) => b.x || '').join(' '), flags);
      read.set(it.id, it);
    }
  }
  for (const t of trans || []) {
    const slug = slugKey(t.slug);
    const blocks = htmlToBlocks(t.content?.rendered || '');
    if (!blocks.length) { warn.push('empty transcript: ' + slug); continue; }
    const arch = trToArchive.get(slug) || [];
    const a0 = arch.find((a) => a.fm !== 'extract') || arch[0];
    const it = { id: 't' + t.id, slug, url: t.link, title: clean(t.title?.rendered || ''), source: '', kind: 'transcript', date: (t.date || '').slice(0, 10), modified: t.modified, words: blocks.reduce((n, b) => n + (b.x ? b.x.split(' ').length : 0), 0) };
    if (a0) { if (a0.r) it.rec = a0.r; if (a0.pl) it.place = fixPlace(clean(a0.pl)); if (a0.g?.length) it.g = a0.g; }
    const vids = arch.filter((a) => a.y).map((a) => a.y);
    if (vids.length) it.v = [...new Set(vids)];
    bodies.set(it.id, blocks);
    scanFlags('transcript ' + slug, blocks.map((b) => b.x || '').join(' '), flags);
    read.set(it.id, it);
  }
  // quote sections from /quotes
  if (quotesHtml) {
    for (const q of parseQuotesPage(quotesHtml)) {
      if (!q.blocks.length) continue;
      const it = { id: 'q-' + q.anchor, slug: 'quotes#' + q.anchor, url: SOURCES.site + 'quotes/#' + q.anchor, title: 'Quotes on ' + q.name, source: 'Quotes by Krishnamurti', kind: 'quotes', words: q.blocks.reduce((n, b) => n + (b.x ? b.x.split(' ').length : 0), 0) };
      bodies.set(it.id, q.blocks); read.set(it.id, it);
    }
  }
  // Transcript pages (p…) on kfoundation.org that duplicate a kft_transcript (t…) entry: same text. Found in a full build
  // from the bodies (identical opening, or most of the first 400 words shared and the same year); kept in the index as
  // dupOf so refreshes keep them out. Topic links to a duplicate page open the transcript entry instead.
  const dupOf = Object.assign({}, (prev && prev.readIndex && prev.readIndex.dupOf) || {});
  if (mode === 'full') Object.assign(dupOf, findDuplicatePages([...read.values()], bodies));
  for (const pid of Object.keys(dupOf)) { if (read.has(pid) && read.has(dupOf[pid])) { read.delete(pid); bodies.delete(pid); } }
  // The Real Revolution transcripts belong to the 1966 films (both versions)
  for (const v of videos) {
    if (v.ser !== 'The Real Revolution' || !v.part) continue;
    const it = [...read.values()].find((i) => i.slug === 'the-real-revolution-part-' + v.part);
    if (!it) continue;
    v.tr = it.slug;
    it.v = [...new Set([...(it.v || []), v.id])];
    if (!it.rec && v.r && !v.q4k) { it.rec = v.r; it.recFrom = 'archive'; if (v.pl && !it.place) it.place = v.pl; }
  }
  // Recording dates for transcripts without one, only from the source's own text: the date (or year) printed in the
  // kfoundation.org title, its "Transcript of …" source line, or its slug. Never guessed.
  for (const it of read.values()) {
    if (it.kind !== 'transcript') continue;
    if (!it.rec) { const d = dateFromText(it.title) || dateFromText(it.source) || dateFromText(String(it.slug || '').replace(/-/g, ' ')); if (d) { it.rec = d.iso; it.recFrom = 'title'; if (d.yearOnly) it.recY = 1; } }
    it.rk = recKey(it);
  }
  const readById = read;
  const slugToRead = new Map(); for (const it of read.values()) slugToRead.set(it.slug, it);
  for (const pid of Object.keys(dupOf)) { const t = read.get(dupOf[pid]); const slug = (prev && prev.readIndex && (prev.readIndex.dupSlugs || {})[pid]) || null; if (t && slug) slugToRead.set(slug, t); }
  const dupSlugs = {};
  for (const it of pagesSeen) if (dupOf[it.id]) { dupSlugs[it.id] = it.slug; if (read.get(dupOf[it.id])) slugToRead.set(it.slug, read.get(dupOf[it.id])); }

  // 5. Topics
  let topics = prev?.topics || null;
  const dropped = []; const addedFromTopics = [];
  if (topicData) {
    const unresolved = [];
    const keyByName = new Map(topicData.key.map((k) => [k.name.toLowerCase(), k]));
    topics = topicData.topics.map((t) => {
      const items = [];
      for (const l of t.links) {
        const y = ytId(l.href);
        if (y) {
          let v = vById.get(y);
          const oe = OEMBED[y];
          // never show a dead embed: hidden archive videos and videos YouTube reports as not embeddable/private are left out
          if ((v && v.hidden) || (oe && !oe.ok)) { dropped.push({ topic: t.name, ref: y, title: l.text, why: v && v.hidden ? 'hidden in the archive' + (oe ? '; ' + oe.note : '') : oe.note }); continue; }
          if (!v) {
            // a Topic video missing from the library: added with the Topics index title (YouTube oEmbed confirms it plays)
            v = { id: y, t: l.text, ch: oe && /^J\. Krishnamurti - Official/.test(oe.author) ? 'official' : oe && /Krishnamurti Foundation Trust/.test(oe.author) ? 'kft' : 'other', kind: oe && /#shorts/i.test(oe.title) ? 'short' : 'topic', src: 'topics' };
            if (oe && /#shorts/i.test(oe.title)) v.sh = 1;
            videos.push(v); vById.set(y, v); addedFromTopics.push(y);
          }
          // the archive's format decides audio vs video: "Full audio" talks are audio even if the topic says VIDEO;
          // extracts the Topics index labels AUDIO are audio extracts
          const audio = v.fm === 'full-audio' || l.label === 'AUDIO';
          if (audio && v.fm !== 'full-audio' && v.kind !== 'full') v.aud = 1;
          items.push({ type: audio ? 'audio' : 'video', ref: y, label: audio ? 'AUDIO' : 'VIDEO', title: v.t || l.text });
          continue;
        }
        const href = l.href;
        const ep = /urgency-of-change-podcast-episode-(\d+)/.exec(href);
        if (ep && uocByN.has(Number(ep[1]))) { items.push({ type: 'episode', ref: uocByN.get(Number(ep[1])), label: 'PODCAST', title: l.text }); continue; }
        if (ep) {
          // an episode not (yet) in the podcast feed: its YouTube upload if public, otherwise a plain row (no link to another site)
          const n = Number(ep[1]);
          const mirror = videos.find((v) => v.pod === n && !v.hidden);
          if (mirror && OEMBED[mirror.id] && OEMBED[mirror.id].ok) { items.push({ type: 'video', ref: mirror.id, label: 'PODCAST', title: l.text }); continue; }
          unresolved.push({ topic: t.name, label: l.label, href, text: l.text });
          items.push({ type: 'link', label: 'PODCAST', title: l.text, note: `Urgency of Change episode ${n} is not in the podcast feed yet` });
          continue;
        }
        const qa = /kfoundation\.org\/quotes\/?#([a-z0-9-]+)/.exec(href);
        if (qa) {
          const id = readById.has('q-' + qa[1]) ? 'q-' + qa[1] : readById.has('q-' + qa[1] + '-quotes') ? 'q-' + qa[1] + '-quotes' : null;
          if (id) { items.push({ type: 'read', ref: id, label: 'QUOTES', title: l.text }); continue; }
        }
        const r = slugToRead.get(slugKey(href));
        if (r) { items.push({ type: 'read', ref: r.id, label: l.label || r.kind.toUpperCase(), title: l.text || r.title }); continue; }
        unresolved.push({ topic: t.name, label: l.label, href, text: l.text });
        items.push({ type: 'link', label: l.label, title: l.text });
      }
      const key = keyByName.get(t.name.toLowerCase());
      const out = { id: t.anchor || slugKey(t.name), name: t.name, items };
      if (key) out.featured = key.sections;
      return out;
    });
    // key topics not present in the index (should not happen) are kept as their own topic
    for (const k of topicData.key) if (!topics.some((t) => t.name.toLowerCase() === k.name.toLowerCase())) topics.push({ id: slugKey(k.name), name: k.name, items: [], featured: k.sections });
    topics.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    topics.unresolved = unresolved;
    topics.dropped = dropped;
    for (const t of topics) for (const s of t.featured || []) scanFlags('topic ' + t.name, s.blocks.map((b) => b.x || '').join(' '), flags);
  }

  // 6. Coverage
  const watch = {
    extracts: videos.filter((v) => isWatchExtract(v)).length,
    shorts: videos.filter((v) => v.kind === 'short' && !v.hidden).length,
    full: videos.filter((v) => isFullVideo(v)).length,
    documentaries: videos.filter((v) => isDocumentary(v, genres)).length,
    subtitled: videos.filter((v) => isSubtitled(v)).length,
    subtitledOtherLanguages: videos.filter((v) => isSubtitled(v) && v.cl.some((c) => !/^en/.test(c))).length,
  };
  const items = [...read.values()];
  const coverage = {
    version: 1, generatedAt: now,
    topics: topics ? { topics: topics.length, featured: topics.filter((t) => t.featured).length, items: topics.reduce((n, t) => n + t.items.length, 0), itemsByType: countBy(topics.flatMap((t) => t.items), (i) => i.type), unresolvedLinks: (topics.unresolved || []).length, droppedDeadVideos: (topics.dropped || []).length, videosAddedFromTopics: addedFromTopics.length } : null,
    watch,
    listen: { audioOnly: videos.filter((v) => isAudioOnly(v)).length, uoc: shows.uoc.count, collection: shows.collection.count, podcastEpisodes: shows.uoc.count + shows.collection.count, rssAddedSinceSnapshot: shows.uoc.rssAdded + shows.collection.rssAdded },
    read: { articles: items.filter((i) => i.kind === 'article').length, transcripts: items.filter((i) => i.kind === 'transcript').length, extracts: items.filter((i) => i.kind === 'extract').length, quotes: items.filter((i) => i.kind === 'quotes').length, total: items.length },
    videosTotal: videos.length,
    archive: pub['coverage.json']?.archive || null,
    flags: flags.length,
    warnings: warn.length,
  };
  const catalog = { version: 1, generatedAt: now, genres, audiences, videos };
  const readIndex = { version: 1, generatedAt: now, articleSlugs: [...articleSlugs], dupOf, dupSlugs, items };
  return { catalog, shows, topics: topics ? { version: 1, generatedAt: now, topics, unresolved: topics.unresolved || [], dropped: topics.dropped || [], addedFromTopics } : null, readIndex, bodies, coverage, flags, warn };
}

function isWatchExtract(v) { return !v.hidden && (v.kind === 'extract' || v.kind === 'short'); }
function isAudioOnly(v) { return !v.hidden && (v.fm === 'full-audio' || (v.k === 'audio' && v.kind !== 'extract')); }
function isFullVideo(v) { return !v.hidden && v.kind === 'full' && !isAudioOnly(v); }
function isDocumentary(v, genres) { return !v.hidden && v.fm === 'full-video' && (v.g || []).some((g) => /^film$/i.test(genres[g] || '')); }
function isSubtitled(v) { return !v.hidden && Array.isArray(v.cl) && v.cl.length > 0 && !isAudioOnly(v); }
const MONTH = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
// a recording date printed in a title: "4 January 1986" (or "January 4, 1986"), else a year 1920–1986 ("Ojai 1940")
function dateFromText(s) {
  s = String(s || '');
  let m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(19[2-8]\d)\b/i.exec(s);
  if (m) return { iso: `${m[3]}-${String(MONTH[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}` };
  m = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(19[2-8]\d)\b/i.exec(s);
  if (m) return { iso: `${m[3]}-${String(MONTH[m[1].toLowerCase()]).padStart(2, '0')}-${m[2].padStart(2, '0')}` };
  m = /\b(19[2-8]\d)\b/.exec(s);
  if (m) return { iso: `${m[1]}-01-01`, yearOnly: true };
  return null;
}
// integer sort key YYYYMMDD (year-only dates: YYYY0000, after the dated talks of that year when newest first); 0 = no date
function recKey(it) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(it.rec || '')); if (!m) return 0; return it.recY ? Number(m[1]) * 10000 : Number(m[1] + m[2] + m[3]); }
// p… transcript pages whose text is a kft_transcript (t…) entry's text. Returns { pId: tId }.
function findDuplicatePages(items, bodies) {
  const words = (id) => (bodies.get(id) || []).filter((b) => b.x).map((b) => b.x).join(' ').toLowerCase().replace(/[^a-z]+/g, ' ').split(' ').filter(Boolean).slice(0, 400);
  const tr = items.filter((i) => i.kind === 'transcript');
  const shingles = new Map();
  const yearOf = (i) => (dateFromText(i.title) || dateFromText(i.source) || dateFromText(String(i.slug || '').replace(/-/g, ' ')) || { iso: String(i.rec || '') }).iso.slice(0, 4);
  for (const t of tr) { if (t.id[0] !== 't') continue; const w = words(t.id); for (let i = 0; i + 12 <= w.length; i++) { const k = w.slice(i, i + 12).join(' '); if (!shingles.has(k)) shingles.set(k, t.id); } }
  const out = {};
  for (const p of tr) {
    if (p.id[0] !== 'p') continue;
    const w = words(p.id); const c = new Map();
    for (let i = 0; i + 12 <= w.length; i++) { const t = shingles.get(w.slice(i, i + 12).join(' ')); if (t) c.set(t, (c.get(t) || 0) + 1); }
    let best = null; for (const [t, n] of c) if (!best || n > best[1]) best = [t, n];
    if (!best || best[1] < 230) continue;
    const t = items.find((i) => i.id === best[0]);
    if (t && yearOf(p) === String(t.rec || '').slice(0, 4)) out[p.id] = t.id;
  }
  return out;
}
function countBy(arr, f) { const o = {}; for (const x of arr) { const k = f(x); o[k] = (o[k] || 0) + 1; } return o; }

// Shard read bodies by kind, ~N items per shard. Returns { shards: {name: {id: blocks}}, map: {id: name} }
function shardBodies(readIndex, bodies, per = 120) {
  const shards = {}; const map = {};
  const byKind = {};
  for (const it of readIndex.items) { if (!bodies.has(it.id)) continue; (byKind[it.kind] ||= []).push(it.id); }
  for (const [kind, ids] of Object.entries(byKind)) {
    for (let i = 0; i < ids.length; i += per) {
      const name = `${kind}-${String(i / per + 1).padStart(3, '0')}`;
      shards[name] = {};
      for (const id of ids.slice(i, i + per)) { shards[name][id] = bodies.get(id); map[id] = name; }
    }
  }
  return { shards, map };
}

module.exports = { isWatchExtract, dateFromText, recKey, findDuplicatePages, SOURCES, ALLOWED_HOSTS, assertAllowed, decode, clean, scanFlags, htmlToBlocks, tidyBlocks, isoNow, stripPageTitle, parseToggles, parseTopicsPage, parseArticlesPage, parseQuotesPage, parseRss, buildData, isAudioOnly, isFullVideo, isDocumentary, isSubtitled, shardBodies };
