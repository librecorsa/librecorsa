// load.mjs <circuit>: one ordinary visit to the live game straight to the circuit; what its loading spends its time on
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
const [circuit] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, locale: 'en-US' });
await ctx.addInitScript(() => {
  localStorage.setItem('bugesera.onboarded', '1');
  // (a runner has no graphics card: the page is told it has a usual one, or it would load as for a computer without)
  for (const P of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) { if (!P) continue; const g = P.prototype.getParameter; P.prototype.getParameter = function (p) { return p === 0x9246 ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' : g.call(this, p); }; }
});
const page = await ctx.newPage(); const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
page.on('console', (m) => { const t = m.text(); if (!/multiple-of-four/.test(t)) console.log(at(), m.type(), t.slice(0, 260)); });
page.on('pageerror', (e) => console.log(at(), 'ERROR', String(e).slice(0, 200)));
const cdp = await ctx.newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }); await cdp.send('Profiler.start');
await page.goto(`https://librecorsa.org/play?track=${circuit}&perf=1`, { waitUntil: 'commit' });
let done = false;
for (let i = 0; i < 300 && !done; i++) { await new Promise((r) => setTimeout(r, 1000)); done = await page.evaluate(() => performance.getEntriesByType('mark').some((m) => /circuit in: the session/.test(m.name))).catch(() => false); if (i === 40) await page.screenshot({ path: `${circuit}.png` }).catch(() => {}); }
console.log(at(), 'circuit in:', done); await new Promise((r) => setTimeout(r, 3000));
const { profile } = await cdp.send('Profiler.stop');
const res = await page.evaluate(() => ({ marks: performance.getEntriesByType('mark').map((m) => [Math.round(m.startTime), m.name]), files: performance.getEntriesByType('resource').filter((r) => r.duration > 300 || r.decodedBodySize > 1e6).map((r) => [Math.round(r.startTime), Math.round(r.responseEnd), +(r.encodedBodySize / 1e6).toFixed(2), r.name.split('/').slice(-2).join('/').slice(0, 60)]) }));
console.log('\nstages (ms):'); for (const [t, n] of res.marks) console.log(String(t).padStart(8), n);
console.log('\nfiles (start, end, MB):'); for (const f of res.files) console.log(f.join('  '));
const byId = new Map(profile.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const name = (n) => { const f = n.callFrame; return `${f.functionName || '(anon)'} ${f.url.split('/').pop().slice(0, 16)}:${f.lineNumber}:${f.columnNumber}`; };
const self = new Map(), total = new Map(); profile.samples.forEach((id, i) => { const ms = (profile.timeDeltas[i] ?? 0) / 1000; const k = name(byId.get(id)); self.set(k, (self.get(k) ?? 0) + ms); const seen = new Set(); for (let p = id; p !== undefined; p = parent.get(p)) { const q = name(byId.get(p)); if (!seen.has(q)) { seen.add(q); total.set(q, (total.get(q) ?? 0) + ms); } } });
const top = (m, n) => [...m].filter(([k]) => !/^\((root|idle)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${String(Math.round(v)).padStart(8)} ${k}`).join('\n');
console.log('\nmain thread, own time (ms):\n' + top(self, 40)); console.log('\nmain thread, with what it calls (ms):\n' + top(total, 70));
writeFileSync(`${circuit}.cpuprofile`, JSON.stringify(profile)); await browser.close();
