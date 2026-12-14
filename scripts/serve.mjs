// Tiny static server for testing the UI in a normal browser.
// Usage: node scripts/serve.mjs [port] [folder, default app] [--base /some/path/]
//   --base serves the folder under a sub-path (to check that the web build works from one), e.g.
//   node scripts/serve.mjs 5182 web --base /kft/test/   ->  http://127.0.0.1:5182/kft/test/
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const bi = args.indexOf('--base');
const BASE = bi >= 0 ? ('/' + args.splice(bi, 2)[1].replace(/^\/+|\/+$/g, '') + '/').replace('//', '/') : '/';
const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'), args[1] || 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.gz': 'application/octet-stream', '.txt': 'text/plain' };
const port = Number(args[0] || 5180);
createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (BASE !== '/') { if (path + '/' === BASE) { res.writeHead(301, { location: BASE }); return res.end(); } if (!path.startsWith(BASE)) { res.writeHead(404); return res.end('not found'); } path = '/' + path.slice(BASE.length); }
  const p = normalize(path).replace(/^(\.\.[/\\])+/, '');
  let f = join(ROOT, p === '/' ? 'index.html' : p);
  if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  try { if ((await stat(f)).isDirectory()) f = join(f, 'index.html'); const b = await readFile(f); res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(b); }
  catch { res.writeHead(404); res.end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`serving ${ROOT} on http://127.0.0.1:${port}${BASE}`));
