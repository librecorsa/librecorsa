/**
 * How much of a lap a car's skids are on the road on V4: the car driven by V4's AI driver headless, its plank read off
 * its pose as the page does for the floor sparks (src/lib/sim/plank-probe.ts).
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-plank-probe.ts [--track lusail] [--car lc26] [--laps 2]
 *     [--ms 2] [--wasm folder] [--skill 1]
 *
 * `--ms`: the time between two readings (2: every step; 16: about the page's). `--wasm`: the folder of `lc-sim-st.js`
 * (public/wasm/st). The old physics' numbers: scripts/physics/plank-contact-probe.ts. Prints, per lap, each skid's
 * least clearance and its time on the road, the time any of them is, how deep, and the stretches of the lap.
 */
import path from 'node:path';
import type { VehicleModelId } from '../../src/types/f1';
import { drainPlankContact, PLANK_FAR_M } from '../../src/lib/sim/plank-contact';
import { PlankProbe } from '../../src/lib/sim/plank-probe';
import { v4CarConfig } from '../../src/lib/v4-session-adapter';
import { loadCircuit, loadGlueFiles, startOf, STEP_S, V4Car } from './lib/v4-headless';

const argv = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const trackId = opt('track', 'lusail');
const carId = opt('car', 'lc26') as VehicleModelId;
const laps = Number(opt('laps', '2'));
const batch = Math.max(1, Math.round(Number(opt('ms', '2')) / (STEP_S * 1000)));
const wasm = opt('wasm', '');
if (wasm) Object.assign(loadGlueFiles, { js: path.join(wasm, 'lc-sim-st.js'), wasm: path.join(wasm, 'lc-sim-st_bg.wasm') });

interface Tick { lap: number; s: number; kmh: number; brake: number; clear: number[] }

async function main(): Promise<void> {
  const circuit = loadCircuit(trackId);
  if (!circuit) throw new Error(`no files for ${trackId}`);
  const { car: ts, start } = startOf(circuit, carId, true);
  const car = await V4Car.create(carId, circuit, start, { driver: { skill: Number(opt('skill', '1')), aggression: 0.5 }, line: ts.racingLineId ?? 'f1' });
  const plank = new PlankProbe(v4CarConfig(carId)!);
  const L = circuit.track.totalLengthM;
  const DT = batch * STEP_S;
  const skids = plank.contact.outline!.skid.flatMap((s, k) => (s && k < plank.contact.outline!.count ? [k] : []));
  const ticks: Tick[] = [];
  let lap = 1;
  let prevS = start.s;
  for (let t = 0; t < 400 && lap <= laps; t += DT) {
    const p = car.step(batch);
    if (p.s < prevS - L / 2) lap++;
    prevS = p.s;
    const o = plank.probe(p, { x: p.qx, y: p.qy, z: p.qz, w: p.qw }, circuit.ground, DT).outline!;
    ticks.push({ lap, s: p.s, kmh: p.speedKmh, brake: p.brake, clear: skids.map((k) => o.minClearanceM[k]) });
    drainPlankContact(plank.contact);
  }
  car.free();

  const pts = plank.contact.outline!.points;
  const pct = (n: number, of: number) => `${((100 * n) / Math.max(1, of)).toFixed(2)} %`;
  const least = (r: Tick) => Math.min(...r.clear);
  console.log(`${carId} at ${trackId} on V4, read every ${DT * 1000} ms`);
  for (let l = 1; l <= laps; l++) {
    const w = ticks.filter((r) => r.lap === l);
    if (!w.length) continue;
    const on = w.filter((r) => least(r) <= 0);
    const moving = on.reduce((a, r) => a + r.kmh, 0) / Math.max(1, on.length);
    console.log(`\nlap ${l}: ${(w.length * DT).toFixed(1)} s; any skid on the road ${(on.length * DT).toFixed(2)} s = ${pct(on.length, w.length)} (mean ${moving.toFixed(0)} km/h), braking in ${pct(on.filter((r) => r.brake > 0.05).length, on.length)} of it`);
    for (const mm of [2, 5, 10, 15]) console.log(`   deeper than ${mm} mm: ${(w.filter((r) => least(r) <= -mm / 1000).length * DT).toFixed(2)} s = ${pct(w.filter((r) => least(r) <= -mm / 1000).length, w.length)}`);
    skids.forEach((k, i) => {
      const c = w.map((r) => r.clear[i]).filter((x) => x < PLANK_FAR_M).sort((a, b) => a - b);
      const q = (f: number) => (c.length ? (c[Math.floor(f * (c.length - 1))] * 1000).toFixed(1) : 'none');
      const n = c.filter((x) => x <= 0).length;
      console.log(`   skid x ${pts[3 * k].toFixed(2)} z ${pts[3 * k + 2].toFixed(2)}: on the road ${(n * DT).toFixed(2)} s = ${pct(n, w.length)}; clearance least ${q(0)}, 1 % ${q(0.01)}, 10 % ${q(0.1)}, median ${q(0.5)} mm (read in ${pct(c.length, w.length)} of the lap)`);
    });
    const out: { from: number; to: number; kmh: number; mm: number; n: number }[] = [];
    for (const r of on) {
      const last = out[out.length - 1];
      if (last && r.s - last.to < 8 && r.s >= last.to) Object.assign(last, { to: r.s, kmh: Math.max(last.kmh, r.kmh), mm: Math.min(last.mm, least(r) * 1000), n: last.n + 1 });
      else out.push({ from: r.s, to: r.s, kmh: r.kmh, mm: least(r) * 1000, n: 1 });
    }
    console.log(`   where (m, top km/h, deepest mm, ms): ${out.map((x) => `${x.from.toFixed(0)}-${x.to.toFixed(0)}@${x.kmh.toFixed(0)} ${x.mm.toFixed(0)}mm ${(x.n * DT * 1000).toFixed(0)}ms`).join(' | ') || '-'}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
