// Simulates the app's startup refresh in Node (same build-lib + overlay writer the main process uses),
// writing into a temporary overlay directory. Usage: node tests/refresh-sim.mjs [sinceISO]
import { readFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import lib from '../src/shared/build-lib.cjs';
import wd from '../src/shared/write-data.cjs';
const { buildData, assertAllowed } = lib;
const { writeData } = wd;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OV = join(ROOT, 'cache', 'overlay-sim');
await rm(OV, { recursive: true, force: true }); await mkdir(OV, { recursive: true });
const prevIndex = JSON.parse(await readFile(join(ROOT, 'app/data/read-index.json'), 'utf8'));
const prevTopics = JSON.parse(await readFile(join(ROOT, 'app/data/topics.json'), 'utf8'));
const get = async (u) => { assertAllowed(u); try { const r = await fetch(u, { signal: AbortSignal.timeout(60000) }); if (r.status === 400) return '[]'; return r.ok ? r.text() : null; } catch { return null; } };
const io = { text: get, json: async (u) => { const t = await get(u); try { return t ? JSON.parse(t) : null; } catch { return null; } },
  listAll: async (b, f, since) => { let all = []; for (let p = 1; p < 60; p++) { const t = await get(`${b}?per_page=100&page=${p}&_fields=${f}&orderby=id&order=desc${since ? '&modified_after=' + encodeURIComponent(since) : ''}`); if (t == null) return p === 1 ? null : all; const a = JSON.parse(t); all = all.concat(a); if (a.length < 100) break; } return all; } };
const since = process.argv[2] || prevIndex.generatedAt.replace(/Z$/, '');
const out = await buildData(io, { mode: 'refresh', prev: { readIndex: prevIndex, topics: prevTopics.topics }, since });
await writeData(OV, out, { overlay: true, prevShardMap: Object.fromEntries(prevIndex.items.map((i) => [i.id, i.sh])) });
console.log('since', since, 'changed bodies', out.bodies.size, JSON.stringify(out.coverage.read), 'topics', out.coverage.topics.topics, 'warn', out.warn.length, 'flags', out.flags.length);
