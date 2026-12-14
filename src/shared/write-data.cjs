// Writes the output of buildData() into a data directory (bundled app/data or the app's userData overlay).
'use strict';
const { mkdir, writeFile, rename, readdir, unlink } = require('fs').promises;
const { gzipSync } = require('zlib');
const { join } = require('path');
const { shardBodies } = require('./build-lib.cjs');

async function atomic(path, buf) {
  const tmp = path + '.tmp-' + process.pid;
  await writeFile(tmp, buf);
  await rename(tmp, path);
}
const J = (o) => Buffer.from(JSON.stringify(o));

// full: write every shard. overlay: write only changed bodies into read/overlay.json.gz and point their index rows at it.
async function writeData(dir, out, { overlay = false, prevShardMap = null, prevOverlay = null } = {}) {
  await mkdir(join(dir, 'read'), { recursive: true });
  const { catalog, shows, topics, readIndex, bodies, coverage, flags, warn } = out;
  let map;
  if (!overlay) {
    const { shards, map: m } = shardBodies(readIndex, bodies);
    for (const f of await readdir(join(dir, 'read')).catch(() => [])) if (f.endsWith('.json.gz')) await unlink(join(dir, 'read', f));
    for (const [name, obj] of Object.entries(shards)) await atomic(join(dir, 'read', name + '.json.gz'), gzipSync(J(obj), { level: 9 }));
    map = m;
  } else {
    map = { ...(prevShardMap || {}) };
    const ov = { ...(prevOverlay || {}) };
    for (const [id, b] of bodies) { ov[id] = b; map[id] = 'overlay'; }
    await atomic(join(dir, 'read', 'overlay.json.gz'), gzipSync(J(ov), { level: 6 }));
  }
  for (const it of readIndex.items) it.sh = map[it.id] || null;
  readIndex.items = readIndex.items.filter((it) => it.sh);
  await atomic(join(dir, 'catalog.json'), J(catalog));
  await atomic(join(dir, 'podcasts.json'), J({ version: 1, generatedAt: catalog.generatedAt, shows }));
  if (topics) await atomic(join(dir, 'topics.json'), J(topics));
  await atomic(join(dir, 'read-index.json'), J(readIndex));
  await atomic(join(dir, 'coverage.json'), Buffer.from(JSON.stringify(coverage, null, 1)));
  await atomic(join(dir, 'build-report.json'), Buffer.from(JSON.stringify({ generatedAt: catalog.generatedAt, flags, warnings: warn }, null, 1)));
  return { shards: new Set(Object.values(map)).size };
}

module.exports = { writeData };
