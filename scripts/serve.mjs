// Tiny static server for testing the UI in a normal browser, and the local server for the kiosk web build.
// Usage: node scripts/serve.mjs [port] [folder, default app] [--base /some/path/] [--kiosk]
//   --base serves the folder under a sub-path (to check that the web build works from one), e.g.
//   node scripts/serve.mjs 5182 web --base /kft/test/   ->  http://127.0.0.1:5182/kft/test/
//   --kiosk: the locked-down web build for a kiosk browser (e.g. `npm run serve:kiosk` -> http://127.0.0.1:8080/):
//   adds X-Frame-Options/nosniff/Referrer-Policy headers. Always listens on 127.0.0.1 only (not reachable from the network).
//   On OS X 10.10 Yosemite use deploy/macos/yosemite/kft-kiosk-server.py instead (runs on the built-in Python 2.7).
// Byte ranges are supported (the reader fetches single texts from data/read/bodies.pack with Range requests).
import { createServer } from 'node:http';
import { stat, open } from 'node:fs/promises';
import { join, extname, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const bi = args.indexOf('--base');
const BASE = bi >= 0 ? ('/' + args.splice(bi, 2)[1].replace(/^\/+|\/+$/g, '') + '/').replace('//', '/') : '/';
const ki = args.indexOf('--kiosk');
const KIOSK = ki >= 0; if (KIOSK) args.splice(ki, 1);
const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'), args[1] || (KIOSK ? 'web' : 'app'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.gz': 'application/octet-stream', '.pack': 'application/octet-stream', '.txt': 'text/plain' };
const port = Number(args[0] || (KIOSK ? 8080 : 5180));
createServer(async (req, res) => {
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (BASE !== '/') { if (path + '/' === BASE) { res.writeHead(301, { location: BASE }); return res.end(); } if (!path.startsWith(BASE)) { res.writeHead(404); return res.end('not found'); } path = '/' + path.slice(BASE.length); }
  const p = normalize(path).replace(/^(\.\.[/\\])+/, '');
  let f = join(ROOT, p === '/' ? 'index.html' : p);
  if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  try {
    let st = await stat(f);
    if (st.isDirectory()) { f = join(f, 'index.html'); st = await stat(f); }
    const headers = { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache', 'accept-ranges': 'bytes' };
    if (KIOSK) Object.assign(headers, { 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' });
    let start = 0, end = st.size - 1, status = 200;
    const range = req.headers.range;
    if (range && /^bytes=\d*-\d*$/.test(range)) {
      const [s, e] = range.slice(6).split('-');
      start = s === '' ? Math.max(0, st.size - Number(e)) : Number(s);
      end = s === '' || e === '' ? st.size - 1 : Math.min(Number(e), st.size - 1);
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      status = 206; headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['content-length'] = String(end - start + 1);
    const fh = await open(f, 'r');
    try { const buf = Buffer.alloc(end - start + 1); if (buf.length) await fh.read(buf, 0, buf.length, start); res.writeHead(status, headers); res.end(req.method === 'HEAD' ? undefined : buf); } finally { await fh.close(); }
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`serving ${ROOT} on http://127.0.0.1:${port}${BASE}${KIOSK ? ' (kiosk)' : ''}`));
