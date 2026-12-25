// night.mjs <circuit>: one ordinary visit to the live game; what drawing the circuit's night map costs, by kind of drawing, and the same strokes along a thinned line
import { chromium } from 'playwright-core';
const [circuit] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, locale: 'en-US' });
await ctx.addInitScript(() => {
  localStorage.setItem('bugesera.onboarded', '1');
  for (const P of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) { if (!P) continue; const g = P.prototype.getParameter; P.prototype.getParameter = function (p) { return p === 0x9246 ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' : g.call(this, p); }; }
  const P2 = window.Path2D; window.Path2D = class extends P2 { constructor(...a) { super(...a); this.pts = []; } moveTo(x, y) { this.pts.push(x, y); super.moveTo(x, y); } lineTo(x, y) { this.pts.push(x, y); super.lineTo(x, y); } closePath() { this.closed = true; super.closePath(); } };
  const C = CanvasRenderingContext2D.prototype, read = C.getImageData, rec = (window.__night = { ms: {}, n: {}, strokes: [], size: null });
  const cls = new WeakMap(), ids = new Map(); const flush = (c) => { const k = cls.get(c); if (!k) return; const t = performance.now(); read.call(c, 0, 0, 1, 1); rec.ms[k] = (rec.ms[k] ?? 0) + performance.now() - t; cls.delete(c); };
  for (const op of ['stroke', 'fillRect', 'drawImage']) { const f = C[op]; C[op] = function (...a) {
    if (this.canvas.width * this.canvas.height < 4e5 || !(this.canvas instanceof HTMLCanvasElement) || !this.getContextAttributes?.().willReadFrequently) return f.apply(this, a);
    if (cls.get(this) !== op) { flush(this); cls.set(this, op); } rec.n[op] = (rec.n[op] ?? 0) + 1;
    if (op === 'stroke' && a[0]?.pts) { if (!ids.has(this)) ids.set(this, ids.size); rec.size = [this.canvas.width, this.canvas.height]; rec.strokes.push({ c: ids.get(this), w: this.lineWidth, s: this.strokeStyle, j: this.lineJoin, k: this.lineCap, p: a[0].pts, z: !!a[0].closed }); }
    return f.apply(this, a); }; }
  C.getImageData = function (...a) { if (this.canvas.width * this.canvas.height < 4e5) return read.apply(this, a); flush(this); const t = performance.now(), r = read.apply(this, a); rec.ms.read = (rec.ms.read ?? 0) + performance.now() - t; rec.n.read = (rec.n.read ?? 0) + 1; return r; };
});
const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('ERROR', String(e).slice(0, 200)));
await page.goto(`https://librecorsa.org/play?track=${circuit}&perf=1`, { waitUntil: 'commit' });
let done = false; for (let i = 0; i < 200 && !done; i++) { await new Promise((r) => setTimeout(r, 1000)); done = await page.evaluate(() => performance.getEntriesByType('mark').some((m) => /circuit in: the session/.test(m.name))).catch(() => false); }
await new Promise((r) => setTimeout(r, 12000));
console.log(`${circuit}: circuit in ${done}`, JSON.stringify(await page.evaluate(() => { const { ms, n, size, strokes } = window.__night; return { size, n, ms: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v)])), strokes: strokes.map((s) => [s.c, +s.w.toFixed(1), s.p.length / 2, s.j, s.k]) }; })));
// the same strokes on a page of their own, nothing else running, along the line as it is and thinned
const night = await page.evaluate(() => ({ size: window.__night.size, strokes: window.__night.strokes }));
await page.close(); if (night.size) { const q = await (await browser.newContext()).newPage(); await q.goto('about:blank');
console.log(await q.evaluate(({ size: [w, h], strokes }) => {
  const thin = (p, tol) => { const n = p.length / 2, keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const todo = [[0, n - 1]]; while (todo.length) { const [a, b] = todo.pop(); let far = -1, best = tol; const ax = p[2 * a], ay = p[2 * a + 1], dx = p[2 * b] - ax, dy = p[2 * b + 1] - ay, l2 = dx * dx + dy * dy; for (let i = a + 1; i < b; i++) { const x = p[2 * i] - ax, y = p[2 * i + 1] - ay, t = l2 ? Math.max(0, Math.min(1, (x * dx + y * dy) / l2)) : 0, d = Math.hypot(x - t * dx, y - t * dy); if (d > best) { best = d; far = i; } } if (far > 0) { keep[far] = 1; todo.push([a, far], [far, b]); } } const o = []; for (let i = 0; i < n; i++) if (keep[i]) o.push(p[2 * i], p[2 * i + 1]); return o; };
  const run = (tol) => { const cs = [], t0 = performance.now(); let pts = 0; for (const s of strokes) { const c = (cs[s.c] ??= (() => { const e = document.createElement('canvas'); e.width = w; e.height = h; const x = e.getContext('2d', { willReadFrequently: true }); x.fillRect(0, 0, w, h); return x; })()); const p = tol ? thin(s.p, tol) : s.p; pts += p.length / 2; const path = new Path2D(); for (let i = 0; i < p.length; i += 2) i ? path.lineTo(p[i], p[i + 1]) : path.moveTo(p[i], p[i + 1]); if (s.z) path.closePath(); c.lineWidth = s.w; c.strokeStyle = s.s; c.lineJoin = s.j; c.lineCap = s.k; c.stroke(path); }
    const px = cs.map((c) => c.getImageData(0, 0, w, h).data); return { ms: performance.now() - t0, px, pts }; };
  run(0.05); const out = []; const base = run(0); out.push(`   as it is: ${base.ms.toFixed(0)} ms (again ${run(0).ms.toFixed(0)}), ${base.pts} points`);
  for (const tol of [0.005, 0.01, 0.02, 0.05, 0.1, 0.2]) { const r = run(tol); let most = 0, differ = 0, over1 = 0, sum = 0, all = 0; r.px.forEach((a, k) => { const b = base.px[k]; for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; const d = Math.abs(a[i] - b[i]); all++; sum += d; if (d) differ++; if (d > 1) over1++; if (d > most) most = d; } }); out.push(`   thinned to ${tol} px: ${r.ms.toFixed(0)} ms, ${r.pts} points, largest difference ${most}/255, ${(100 * differ / all).toFixed(3)} % differ, ${(100 * over1 / all).toFixed(4)} % by more than 1`); }
  return out.join('\n'); }, night)); }
await browser.close();
