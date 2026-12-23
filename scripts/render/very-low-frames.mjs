#!/usr/bin/env node
/**
 * Frame times of Very Low against Low in a running copy of the game: the same car standing at the same places of the
 * lap, the display's frame-rate cap taken off, the presets taking turns (low, verylow, verylow, low, ...) so a machine
 * that warms up or slows down costs both alike.
 *
 *   node scripts/render/very-low-frames.mjs http://localhost:3000
 *
 * The figures mean something only on an otherwise idle machine, on a production build: each run prints the load
 * average it started at. Env: RUNS (3 per preset), SECONDS (15 per place), PLACES (fractions of the lap, 0.02,0.35,0.7),
 * WIDTH and HEIGHT (1920x1080), DPR (1), PRESETS (low,verylow), and very-low-harness.mjs's CHROME, HEADLESS, CAR, TRACK.
 */
import { loadavg } from "node:os";
import { launch, openGame, drive, sleep } from "./very-low-harness.mjs";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/render/very-low-frames.mjs <base url>");
  process.exit(2);
}
const RUNS = Number(process.env.RUNS ?? 3);
const SECONDS = Number(process.env.SECONDS ?? 15);
const PLACES = (process.env.PLACES ?? "0.02,0.35,0.7").split(",").map(Number);
const PRESETS = (process.env.PRESETS ?? "low,verylow").split(",");
const viewport = { width: Number(process.env.WIDTH ?? 1920), height: Number(process.env.HEIGHT ?? 1080) };
const DPR = Number(process.env.DPR ?? 1);

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const fix = (v) => v.toFixed(2);

/** The page's frame intervals for `seconds` */
const sample = (page, seconds) =>
  page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const out = [];
        let last = null;
        let end = null;
        const tick = (t) => {
          end ??= t + ms;
          if (last !== null) out.push(t - last);
          last = t;
          if (t < end) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
    seconds * 1000,
  );

/** results[preset][place] = one { p50, p95, fps } per run */
const results = Object.fromEntries(PRESETS.map((p) => [p, PLACES.map(() => [])]));
let errorCount = 0;
for (let run = 0; run < RUNS; run++) {
  for (const preset of run % 2 ? [...PRESETS].reverse() : PRESETS) {
    const load = loadavg()[0];
    const browser = await launch(base, ["--disable-frame-rate-limit", "--disable-gpu-vsync"]);
    try {
      const { page, errors } = await openGame(browser, base, preset, { context: { viewport, deviceScaleFactor: DPR } });
      await drive(page);
      const lapM = await page.evaluate(() => {
        const s = window.__lcTrackSamples();
        return s.reduce((sum, p, i) => sum + Math.hypot(p[0] - s[(i + 1) % s.length][0], p[2] - s[(i + 1) % s.length][2]), 0);
      });
      for (let i = 0; i < PLACES.length; i++) {
        await page.evaluate((m) => window.__lcTeleport(m), PLACES[i] * lapM);
        await sleep(5000);
        const frames = await sample(page, SECONDS);
        const sorted = [...frames].sort((a, b) => a - b);
        const r = {
          p50: median(frames),
          p95: sorted[Math.floor(sorted.length * 0.95)],
          fps: (1000 * frames.length) / frames.reduce((a, b) => a + b, 0),
        };
        results[preset][i].push(r);
        const canvas = await page.evaluate(() => {
          const c = window.__lcRenderer.domElement;
          return `${c.width}x${c.height}`;
        });
        console.log(`run ${run + 1} ${preset.padEnd(7)} place ${PLACES[i]}: p50 ${fix(r.p50)} ms, p95 ${fix(r.p95)} ms, ${r.fps.toFixed(0)} fps, canvas ${canvas}, load ${fix(load)}`);
      }
      errorCount += errors.length;
      if (errors.length) console.log(`  console errors: ${errors.length}, first: ${errors[0]}`);
    } finally {
      await browser.close();
    }
  }
}

console.log(`\nmedian of ${RUNS} runs, ${viewport.width}x${viewport.height} at DPR ${DPR}, no frame-rate cap`);
console.log(["place".padEnd(6), ...PRESETS.map((p) => `${p} p50 / p95 ms`.padEnd(24))].join(" "));
for (let i = 0; i < PLACES.length; i++) {
  console.log(
    [String(PLACES[i]).padEnd(6), ...PRESETS.map((p) => `${fix(median(results[p][i].map((r) => r.p50)))} / ${fix(median(results[p][i].map((r) => r.p95)))}`.padEnd(24))].join(" "),
  );
}
process.exit(errorCount ? 1 : 0);
