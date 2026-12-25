// spill.mjs <circuit> <as-is|kept>: one ordinary visit to the live game; what the night map's glow (a small canvas drawn up into a big one) costs, with the small canvas as it is or kept in memory
import { chromium } from 'playwright-core';
const [circuit, how] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: (process.env.CHROME_ARGS ?? '--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --mute-audio --autoplay-policy=no-user-gesture-required').split(' ') });
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, locale: 'en-US' });
await ctx.addInitScript((kept) => {
  localStorage.setItem('bugesera.onboarded', '1');
  if (kept !== 'gpu') for (const P of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) { if (!P) continue; const g = P.prototype.getParameter; P.prototype.getParameter = function (p) { return p === 0x9246 ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' : g.call(this, p); }; }
  const C = CanvasRenderingContext2D.prototype, read = C.getImageData, get = HTMLCanvasElement.prototype.getContext, w = (window.__spill = { draws: [], reads: [], long: [] });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) w.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ entryTypes: ['longtask'] });
  const small = (c) => c.width * c.height > 6e4 && c.width * c.height < 4e5 && Math.max(c.width, c.height) === 512;
  HTMLCanvasElement.prototype.getContext = function (type, o) { return kept === 'kept' && type === '2d' && !o && small(this) ? get.call(this, type, { willReadFrequently: true }) : get.call(this, type, o); };
  const put = C.putImageData; C.putImageData = function (d, ...a) { if (small(this.canvas) && !w.image) w.image = d; return put.call(this, d, ...a); };
  C.getImageData = function (...a) { const big = this.canvas.width * this.canvas.height > 1e6, t = performance.now(), r = read.apply(this, a); if (big) w.reads.push([Math.round(t), Math.round(performance.now() - t)]); return r; };
}, how);
const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('ERROR', String(e).slice(0, 200)));
await page.goto(`https://librecorsa.org/play?track=${circuit}&perf=1`, { waitUntil: 'commit' });
let done = false; for (let i = 0; i < 200 && !done; i++) { await new Promise((r) => setTimeout(r, 1000)); done = await page.evaluate(() => performance.getEntriesByType('mark').some((m) => /circuit in: the session/.test(m.name))).catch(() => false); }
await new Promise((r) => setTimeout(r, 12000));
console.log(`${circuit} ${how}: circuit in ${done}`, JSON.stringify(await page.evaluate(() => { const { reads, long, image } = window.__spill, at = reads[0]?.[0]; return { mapReads: reads, taskWithIt: long.find(([t, d]) => at >= t && at <= t + d), glow: image && [image.width, image.height] }; })));
// the same glow drawn up both ways, pixel by pixel, and timed with the card idle
console.log(await page.evaluate(() => { const im = window.__spill.image; if (!im) return '   no glow'; const W = im.width * 4, H = im.height * 4; const up = (opts) => { const s = document.createElement('canvas'); s.width = im.width; s.height = im.height; s.getContext('2d', opts).putImageData(im, 0, 0); const b = document.createElement('canvas'); b.width = W; b.height = H; const x = b.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#000'; x.fillRect(0, 0, W, H); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; const t = performance.now(); x.drawImage(s, 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data; return [d, performance.now() - t]; };
  const [a, ta] = up({ desynchronized: false }), [b, tb] = up({ willReadFrequently: true }); let differ = 0, most = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) differ++; if (d > most) most = d; } return `   drawn up afterwards: as it is ${ta.toFixed(0)} ms, kept in memory ${tb.toFixed(0)} ms, ${differ} of ${a.length} values differ, by at most ${most}`; }));
await browser.close();
