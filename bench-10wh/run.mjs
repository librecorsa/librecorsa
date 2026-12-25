import { createServer } from 'node:http'; import { readFileSync, existsSync } from 'node:fs'; import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/old/')('playwright-core');
const TYPE = { js: 'text/javascript', wasm: 'application/wasm', html: 'text/html', json: 'application/json' };
const srv = createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]), f = p === '/' ? null : 'site' + p; r.setHeader('Cross-Origin-Opener-Policy', 'same-origin'); r.setHeader('Cross-Origin-Embedder-Policy', 'require-corp'); if (!f) { r.setHeader('content-type', 'text/html'); return r.end('<title>b</title>'); } if (!existsSync(f)) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', TYPE[f.split('.').pop()] ?? 'application/octet-stream'); r.end(readFileSync(f)); }).listen(8123);
const b = await chromium.launch({ channel: 'chrome', headless: true }); let bad = 0;
const jobs = JSON.parse(process.argv[2]);
for (const job of jobs) for (let rep = 0; rep < 3; rep++) {
  const page = await b.newPage(); await page.goto('http://localhost:8123/');
  const cdp = await page.context().newCDPSession(page); void cdp;
  const r = await page.evaluate((j) => new Promise((ok) => { const w = new Worker('/worker.js', { type: 'module' }); w.onmessage = (e) => ok(e.data); w.onerror = (e) => ok({ error: e.message }); w.postMessage(j); }), job);
  console.log(`${job.dir} ${job.mode}${job.mode === 'mt' ? job.threads : ''} ${job.cars} cars${job.batch ? ' batch' : ''}:`, r.error ?? Object.entries(r.ms).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(' | '), r.hashes?.join(' ') ?? ''); if (r.error) bad = 1;
  await page.close();
}
await b.close(); srv.close(); process.exit(bad);
