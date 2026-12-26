/**
 * Zero-dependency static server for Next.js `output: "export"` (`out/`).
 * Next.js 16's `next start` refuses `output: "export"` builds; this serves `out/` with
 * COOP/COEP headers matching next.config.ts and resolves clean routes like `/f1-career` -> `out/f1-career.html`.
 */
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const OUT_DIR = join(ROOT, 'out');

function parsePort(argv) {
  let port = Number.parseInt(process.env.PORT ?? '3000', 10);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '-p' || arg === '--port') && argv[i + 1]) {
      port = Number.parseInt(argv[i + 1], 10);
      i++;
    } else if (arg.startsWith('--port=')) {
      port = Number.parseInt(arg.slice('--port='.length), 10);
    }
  }
  return Number.isFinite(port) && port > 0 ? port : 3000;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function resolveFile(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0] || '/');
  const safeRel = normalize(clean).replace(/^(\.\.[/\\])+/, '');
  const candidate = join(OUT_DIR, safeRel);
  if (!candidate.startsWith(OUT_DIR)) return null;

  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  const htmlCandidate = candidate.endsWith('/')
    ? join(candidate, 'index.html')
    : `${candidate}.html`;
  if (existsSync(htmlCandidate) && statSync(htmlCandidate).isFile()) return htmlCandidate;
  const indexCandidate = join(candidate, 'index.html');
  if (existsSync(indexCandidate) && statSync(indexCandidate).isFile()) return indexCandidate;
  return null;
}

const port = parsePort(process.argv.slice(2));
const server = http.createServer((req, res) => {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveFile(req.url ?? '/');
  if (!filePath) {
    const notFound = join(OUT_DIR, '404.html');
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    if (method === 'HEAD' || !existsSync(notFound)) {
      res.end();
    } else {
      res.end(readFileSync(notFound));
    }
    return;
  }

  const ext = extname(filePath).toLowerCase();
  const contentType = MIME[ext] ?? 'application/octet-stream';
  const stat = statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'credentialless',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(readFileSync(filePath));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`LibreCorsa static export serving out/ on http://localhost:${port}`);
});
