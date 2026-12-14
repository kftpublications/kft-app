// Curation data for the builder: facts looked up once (with their source and date) and normalisation tables.
// Nothing here is invented: every entry is either a lookup result or a mapping between spellings already in the data.
'use strict';

// YouTube oEmbed (https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=<id>&format=json), checked 14 Dec 2026,
// for the videos the review brief asked about: the 9 hidden archive videos, the 6 Urgency of Change uploads, the 25
// Topic videos missing from the catalogue and the 8 Real Revolution (4K) episodes.
//   ok: 1  -> public and embeddable (oEmbed 200 with title and channel)
//   ok: 0  -> 401 = embedding disabled, 403 = private, 200 without title/channel = not public yet (e.g. scheduled)
// The titles/channels below are YouTube's own oEmbed text; they are used only to tell Shorts (#shorts) and the channel.
const OEMBED_CHECKED = '2026-12-14';
const OEMBED = {
  "-IKq_n3zkD4": { ok: 1, title: "Freedom From Fear — The Real Revolution (4K) • Krishnamurti (Ep. 3/8)", author: "Krishnamurti Foundation Trust" },
  "0mZvblJFWjw": { ok: 0, note: "embedding disabled (401)" },
  "1wzcY6hd-S8": { ok: 0, note: "embedding disabled (401)" },
  "2_1e6nCBLTY": { ok: 0, note: "embedding disabled (401)" },
  "2d12_UG3kcw": { ok: 0, note: "embedding disabled (401)" },
  "3ig4YaAUEto": { ok: 1, title: "What is Love? — The Real Revolution (4K) • Krishnamurti (Ep. 5/8)", author: "Krishnamurti Foundation Trust" },
  "55XIM26-z7Q": { ok: 1, title: "Excellence and mediocrity | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "5DjqnOpCr1M": { ok: 1, title: "There must be security | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "5KnjH2nHo2Q": { ok: 1, title: "Do I realise that the world is me? | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "7U3bTvRQlpE": { ok: 1, title: "Life is not the ugly thing we have made it | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "At70SfGvc30": { ok: 1, title: "Knowledge is always incomplete | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "Do6Sy8whpy4": { ok: 1, title: "A psychological revolution is necessary | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "EubioHdYVOs": { ok: 1, title: "On Loneliness – Terence Stamp reading from Krishnamurti's Commentaries on Living", author: "Krishnamurti Foundation Trust" },
  "LZ4se_3eqo0": { ok: 1, title: "The Krishnamurti Podcast - Ep. 305 - Krishnamurti on Non-violence", author: "Krishnamurti Foundation Trust" },
  "MjFqtL_yVmU": { ok: 1, title: "Observing Ourselves — The Real Revolution (4K) • Krishnamurti (Ep. 2/8)", author: "Krishnamurti Foundation Trust" },
  "MonLpyDYyoI": { ok: 1, title: "Do you want to live a harmonious life? | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "My1eisRaHHM": { ok: 0, note: "oEmbed 200 without title/author (not public yet?)" },
  "NNgOetb7g6c": { ok: 1, title: "Where Are We Going? — The Real Revolution (4K) • Krishnamurti (Ep. 1/8)", author: "Krishnamurti Foundation Trust" },
  "PKOiS0McSss": { ok: 0, note: "embedding disabled (401)" },
  "Pu1Ol_waPhU": { ok: 1, title: "If I compare myself, I will be anxious | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "RRQgExLkYEk": { ok: 0, note: "embedding disabled (401)" },
  "TNiE3F-dBu8": { ok: 1, title: "Urgency of Change - The Krishnamurti Podcast - Ep. 306 - Krishnamurti on Totality", author: "Krishnamurti Foundation Trust" },
  "TfyXnyK6ty8": { ok: 1, title: "Find your talent and stick to it | Krishnamurti #shorts", author: "Krishnamurti Foundation Trust" },
  "UEDi_bqXxdo": { ok: 1, title: "The quality of doubt | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "V31SGhTBU8s": { ok: 1, title: "If thought is a material process, what are we? | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "WAzg__xO2BY": { ok: 1, title: "The great pain of dependence | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "YYZ3MrnHaMs": { ok: 1, title: "A state of communication | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "csoSC5jPwvo": { ok: 1, title: "Hold anxiety like a precious jewel | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "fsMFPC5dKRM": { ok: 1, title: "What love is not | Krishnamurti & Oliver Hunkin", author: "Krishnamurti Foundation Trust" },
  "fy2e7F7Tvag": { ok: 0, note: "embedding disabled (401)" },
  "gSTiyuOI_tw": { ok: 1, title: "An individual is completely whole, sane | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "gxKSSEwaagc": { ok: 1, title: "Meditation — The Real Revolution (4K) • Krishnamurti (Ep. 4/8)", author: "Krishnamurti Foundation Trust" },
  "j6X72KZUd7U": { ok: 0, note: "embedding disabled (401)" },
  "jF-MFYzdW48": { ok: 1, title: "Choiceless awareness of the past | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "jqxFbQ5FBB4": { ok: 1, title: "The End of Conflict — The Real Revolution (4K) • Krishnamurti (Ep. 8/8)", author: "Krishnamurti Foundation Trust" },
  "jrhnxJevusU": { ok: 1, title: "Living and Death — The Real Revolution (4K) • Krishnamurti (Ep. 7/8)", author: "Krishnamurti Foundation Trust" },
  "nn-X1PppB40": { ok: 1, title: "Face the fact of dependence | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "q6MFFszDNxM": { ok: 0, note: "oEmbed 200 without title/author (not public yet?)" },
  "qexPDjCw1I8": { ok: 0, note: "private/forbidden (403)" },
  "rUad9nOBEVE": { ok: 1, title: "Awakening intelligence is part of education | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "rVdF7xs4i4Q": { ok: 1, title: "Where knowledge becomes ignorance | Krishnamurti", author: "Krishnamurti Foundation Trust" },
  "tfgGV2y9Vzk": { ok: 1, title: "Joy vs Pleasure | Krishnamurti #shorts", author: "Krishnamurti Foundation Trust" },
  "vLqMrGJRgGk": { ok: 0, note: "embedding disabled (401)" },
  "wiDzumiZgcA": { ok: 0, note: "private/forbidden (403)" },
  "yOvYJr39Rzc": { ok: 1, title: "Meditation is not a system | J. Krishnamurti", author: "J. Krishnamurti - Official Channel" },
  "yR4Up47V2U8": { ok: 1, title: "Questioning — The Real Revolution (4K) • Krishnamurti (Ep. 6/8)", author: "Krishnamurti Foundation Trust" },
  "zIhRXVwQsiE": { ok: 1, title: "Urgency of Change - The Krishnamurti Podcast - Ep. 307 - Krishnamurti on Logic & Reason", author: "Krishnamurti Foundation Trust" },
  "zLsUagi9x4Q": { ok: 0, note: "oEmbed 200 without title/author (not public yet?)" },
};

// Place spellings: duplicates and typos in the archive data mapped to the spelling used most in the same data.
const PLACE_FIX = {
  'Madras (Chennai) (Chennai)': 'Madras (Chennai)',
  'Washington Dc': 'Washington, D.C.',
  'Ojai': 'Ojai, California',
  'San Diego': 'San Diego, California',
  'Malibu': 'Malibu, California',
};
const fixPlace = (p) => (p && Object.prototype.hasOwnProperty.call(PLACE_FIX, p) ? PLACE_FIX[p] : p);

// Caption language codes: regional or old codes for the same subtitle language, so filter chips are not split.
// sr (Serbian, Cyrillic) and sr-Latn (Serbian, Latin script) stay separate: they are different subtitle files.
const LANG_FIX = { 'en-GB': 'en', 'zh-CN': 'zh', 'nl-NL': 'nl', iw: 'he' };
const fixLangs = (cl) => { const out = []; for (const c of cl || []) { const n = LANG_FIX[c] || c; if (out.indexOf(n) < 0) out.push(n); } return out; };

module.exports = { OEMBED, OEMBED_CHECKED, PLACE_FIX, fixPlace, LANG_FIX, fixLangs };
