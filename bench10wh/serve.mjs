// serve.mjs <site folder> <port>: a built site, its hosted cars and circuits from this machine's own copies. This machine only (127.0.0.1)
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
const [dir, port] = process.argv.slice(2);
const content = process.env.CONTENT ?? "/Users/alpyalay/Documents/GitHub/librecorsa/public";
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2' };
const file = (p) => { try { const s = statSync(p); return s.isFile() ? s : null; } catch { return null; } };
createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.\/)+/, '');
  const tries = [join(dir, path), join(dir, path + '.html'), join(dir, path, 'index.html'), ...(/^\/(cars|tracks|lc26|gt3|audio|music|sky|surface)\//.test(path) ? [join(content, path)] : [])];
  const hit = tries.find(file);
  const head = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' };
  if (!hit) { res.writeHead(404, head).end(); return; }
  res.writeHead(200, { ...head, 'Content-Type': types[extname(hit)] ?? 'application/octet-stream', 'Content-Length': statSync(hit).size, 'X-File-Size': statSync(hit).size });
  createReadStream(hit).pipe(res);
}).listen(+port, '127.0.0.1', () => console.log('on', port, dir));
