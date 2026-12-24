#!/usr/bin/env node
/**
 * Frame times of Very Low against Low in a running copy of the game, with what each frame drew: the same car on the same
 * track, the display's frame-rate cap taken off, the presets taking turns (low verylow, then verylow low, ...) so a
 * machine that warms up or slows down costs both alike.
 *
 *   node scripts/render/very-low-frames.mjs http://localhost:3000
 *
 * Two cases:
 *   alone  the car standing at three places of the lap
 *   field  a race against 19 AI cars from the back of the grid: the grid while the lights are on, then 20 s of racing
 *          with the autopilot in the player's car
 *
 * The times mean something on an otherwise idle machine, on a production build: every figure carries the load average
 * before and after its run, marked * above 6. The counts (draws, triangles, textures, resolution) hold either way.
 *
 * Env: RUNS (3 per preset), CASES (alone,field), PLACES (fractions of the lap, 0.02,0.35,0.7), WIDTH and HEIGHT
 * (1920x1080), DPR (1), PRESETS (low,verylow), and very-low-harness.mjs's CHROME, HEADLESS, CAR, TRACK.
 */
import { loadavg } from "node:os";
import { launch, openGame, drive, button, sleep } from "./very-low-harness.mjs";

const [base] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/render/very-low-frames.mjs <base url>");
  process.exit(2);
}
const RUNS = Number(process.env.RUNS ?? 3);
const CASES = (process.env.CASES ?? "alone,field").split(",");
const PLACES = (process.env.PLACES ?? "0.02,0.35,0.7").split(",").map(Number);
const PRESETS = (process.env.PRESETS ?? "low,verylow").split(",");
const viewport = { width: Number(process.env.WIDTH ?? 1920), height: Number(process.env.HEIGHT ?? 1080) };
const DPR = Number(process.env.DPR ?? 1);
const LOADED = 6;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** `seconds` of the page's frames: their intervals, the pass meter's draws and triangles, and the size the view is drawn at */
async function sample(page, seconds) {
  const before = loadavg()[0];
  const r = await page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const renderer = window.__lcRenderer;
        const totals = window.__lcPassMeter.totals;
        const inner = renderer.render;
        // The largest target a scene is drawn into through a perspective camera: the view, ahead of mirrors and probes
        let view = { w: 0, h: 0 };
        renderer.render = function (scene, camera) {
          if (scene.isScene && camera.isPerspectiveCamera) {
            const target = renderer.getRenderTarget();
            const w = target ? target.width : renderer.domElement.width;
            const h = target ? target.height : renderer.domElement.height;
            if (w * h > view.w * view.h) view = { w, h };
          }
          return inner.call(this, scene, camera);
        };
        const [draws, triangles] = [totals.draws, totals.triangles];
        const frames = [];
        let last = null;
        let end = null;
        const tick = (t) => {
          end ??= t + ms;
          if (last !== null) frames.push(t - last);
          last = t;
          if (t < end) return requestAnimationFrame(tick);
          renderer.render = inner;
          resolve({
            frames,
            draws: (totals.draws - draws) / frames.length,
            triangles: (totals.triangles - triangles) / frames.length,
            textures: renderer.info.memory.textures,
            geometries: renderer.info.memory.geometries,
            view: `${view.w}x${view.h}`,
            canvas: `${renderer.domElement.width}x${renderer.domElement.height}`,
          });
        };
        requestAnimationFrame(tick);
      }),
    seconds * 1000,
  );
  const sorted = [...r.frames].sort((a, b) => a - b);
  return {
    ...r,
    p50: median(sorted),
    p95: sorted[Math.floor(sorted.length * 0.95)],
    fps: (1000 * r.frames.length) / r.frames.reduce((a, b) => a + b, 0),
    load: [before, loadavg()[0]],
  };
}

const CASE = {
  async alone(page, report) {
    const lapM = await page.evaluate(() => {
      const s = window.__lcTrackSamples();
      return s.reduce((sum, p, i) => sum + Math.hypot(p[0] - s[(i + 1) % s.length][0], p[2] - s[(i + 1) % s.length][2]), 0);
    });
    for (const place of PLACES) {
      await page.evaluate((m) => window.__lcTeleport(m), place * lapM);
      await sleep(3000);
      report(`alone at ${place}`, await sample(page, 8));
    }
  },
  async field(page, report) {
    await page.evaluate(() => window.__lcSim.patchSettings((p) => ({ ...p, race: { ...p.race, opponents: 19 } })));
    await page.keyboard.press("Escape");
    await sleep(1500);
    await button(page, /race the ai/i).click({ timeout: 15000 });
    await sleep(1000);
    await button(page, /^start race$/i).click({ timeout: 15000 });
    await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase === "lights", null, { timeout: 120000, polling: 100 });
    // Where Start race leaves the menu open
    const resume = page.getByRole("button", { name: /^resume/i });
    await sleep(300);
    if (await resume.count()) await resume.first().click({ timeout: 15000 });
    await sleep(700);
    const cars = await page.evaluate(() => window.__lcSim.session.getSnapshot().telemetry.race.fieldSize);
    if (cars !== 20) throw new Error(`the race has ${cars} cars, not 20`);
    report("19 AI, grid", await sample(page, 4));
    await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase !== "lights", null, { timeout: 60000, polling: 100 });
    await page.evaluate(() => window.__lcSim.session.toggleAutopilot());
    await sleep(2000);
    report("19 AI, racing", await sample(page, 20));
  },
};

const results = new Map();
let failures = 0;
for (let run = 0; run < RUNS; run++) {
  for (const name of CASES) {
    for (const preset of run % 2 ? [...PRESETS].reverse() : PRESETS) {
      const browser = await launch(base, ["--disable-frame-rate-limit", "--disable-gpu-vsync"]);
      try {
        const { page, errors } = await openGame(browser, base, preset, { query: "&perf=1&gputimer=off", context: { viewport, deviceScaleFactor: DPR } });
        await drive(page);
        await CASE[name](page, (window, r) => {
          const key = `${window}|${preset}`;
          results.set(key, [...(results.get(key) ?? []), r]);
          const [a, b] = r.load;
          console.log(
            `run ${run + 1} ${preset.padEnd(7)} ${window.padEnd(14)} p50 ${r.p50.toFixed(2)} p95 ${r.p95.toFixed(2)} ms, ${r.fps.toFixed(0)} fps, ${r.draws.toFixed(0)} draws, ${(r.triangles / 1e6).toFixed(2)} M tris, ${r.textures} tex, ${r.geometries} geo, view ${r.view}, canvas ${r.canvas}, load ${a.toFixed(1)}>${b.toFixed(1)}${Math.max(a, b) > LOADED ? " *" : ""}`,
          );
        });
        if (errors.length) {
          failures++;
          console.log(`  console errors: ${errors.length}, first: ${errors[0]}`);
        }
      } catch (e) {
        failures++;
        console.log(`run ${run + 1} ${preset} ${name} FAILED: ${String(e.message).split("\n")[0]}`);
      } finally {
        await browser.close();
      }
    }
  }
}

console.log(`\nmedian of the runs, ${viewport.width}x${viewport.height} at DPR ${DPR}, no frame-rate cap; * a run started or ended above load ${LOADED}`);
console.log("| case | preset | runs | p50 ms | p95 ms | draws | M triangles | textures | geometries | view drawn at | load |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const [key, rs] of [...results].sort(([a], [b]) => a.localeCompare(b))) {
  const [window, preset] = key.split("|");
  const m = (f) => median(rs.map((r) => r[f]));
  const loads = rs.flatMap((r) => r.load);
  console.log(
    `| ${window} | ${preset} | ${rs.length} | ${m("p50").toFixed(2)} | ${m("p95").toFixed(2)} | ${m("draws").toFixed(0)} | ${(m("triangles") / 1e6).toFixed(2)} | ${m("textures").toFixed(0)} | ${m("geometries").toFixed(0)} | ${[...new Set(rs.map((r) => r.view))].join(" ")} | ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)}${Math.max(...loads) > LOADED ? " *" : ""} |`,
  );
}
process.exit(failures ? 1 : 0);
