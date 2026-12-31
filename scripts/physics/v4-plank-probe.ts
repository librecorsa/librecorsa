/**
 * How much of a lap a car's skids are on the road on V4: the car driven by V4's AI driver headless, its plank read off
 * its pose as the page does for the floor sparks (src/lib/sim/plank-probe.ts).
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-plank-probe.ts [--track lusail] [--car lc26] [--laps 2]
 *     [--ms 2] [--wasm folder] [--skill 1] [--lead 8,16,33,50]
 *
 * `--ms`: the time between two readings (2: every step; 16: about the page's). `--wasm`: the folder of `lc-sim-st.js`
 * (public/wasm/st). The old physics' numbers: scripts/physics/plank-contact-probe.ts. Prints, per lap, each skid's
 * least clearance and its time on the road, the time any of them is, how deep, the friction work and the sparks it is
 * worth, and the stretches of the lap.
 *
 * `--lead`: how far off the plank would be read at the pose carried ahead for drawing (V4's by its velocity and yaw rate
 * over so many milliseconds, `V4PlaySession.drawnPose()`), against V4's own pose that much later.
 */
import path from 'node:path';
import type { VehicleModelId } from '../../src/types/f1';
import { outlineSparkCounts } from '../../src/lib/render/floor-sparks';
import { drainPlankContact, PLANK_FAR_M, PLANK_OUTLINE_MAX } from '../../src/lib/sim/plank-contact';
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
const leadsMs = opt('lead', '').split(',').filter(Boolean).map(Number);
const wasm = opt('wasm', '');
if (wasm) Object.assign(loadGlueFiles, { js: path.join(wasm, 'lc-sim-st.js'), wasm: path.join(wasm, 'lc-sim-st_bg.wasm') });

interface Tick { lap: number; s: number; kmh: number; brake: number; clear: number[]; workJ: number; sparks: number }
interface At { p: number[]; q: number[]; s: number; lap: number; brake: number; kmh: number }

/** The most sparks in any 50 ms of the readings */
function most50(w: Tick[]): number {
  const n = Math.max(1, Math.round(0.05 / (batch * STEP_S)));
  let sum = 0, most = 0;
  w.forEach((r, i) => {
    sum += r.sparks - (i >= n ? w[i - n].sparks : 0);
    most = Math.max(most, sum);
  });
  return most;
}

async function main(): Promise<void> {
  const circuit = loadCircuit(trackId);
  if (!circuit) throw new Error(`no files for ${trackId}`);
  const { car: ts, start } = startOf(circuit, carId, true);
  const car = await V4Car.create(carId, circuit, start, { driver: { skill: Number(opt('skill', '1')), aggression: 0.5 }, line: ts.racingLineId ?? 'f1', asPlayer: true });
  const plank = new PlankProbe(v4CarConfig(carId)!);
  const L = circuit.track.totalLengthM;
  const DT = batch * STEP_S;
  const skids = plank.contact.outline!.skid.flatMap((s, k) => (s && k < plank.contact.outline!.count ? [k] : []));
  const ticks: Tick[] = [];
  const path2ms: At[] = [];
  const counts = new Array<number>(PLANK_OUTLINE_MAX).fill(0);
  let lap = 1;
  let prevS = start.s;
  for (let t = 0; t < 400 && lap <= laps; t += DT) {
    const p = car.step(batch);
    if (p.s < prevS - L / 2) lap++;
    prevS = p.s;
    const at: At = { p: [p.x, p.y, p.z], q: [p.qx, p.qy, p.qz, p.qw], s: p.s, lap, brake: p.brake, kmh: p.speedKmh };
    if (leadsMs.length) path2ms.push(at);
    const c = plank.probe(at.p, at.q, circuit.ground, DT, p.speedKmh / 3.6);
    const o = c.outline!;
    ticks.push({
      lap, s: p.s, kmh: p.speedKmh, brake: p.brake, clear: skids.map((k) => o.minClearanceM[k]),
      workJ: c.workJ.reduce((a, b) => a + b, 0), sparks: outlineSparkCounts(c, p.speedKmh / 3.6, 0, counts),
    });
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
    const sum = (f: (r: Tick) => number) => w.reduce((a, r) => a + f(r), 0);
    console.log(`   friction work ${sum((r) => r.workJ).toFixed(0)} J; ${sum((r) => r.sparks).toFixed(0)} sparks, most in 50 ms ${most50(w).toFixed(0)}`);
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

  // The plank at the pose carried ahead, against V4's own that much later
  const probe = new PlankProbe(v4CarConfig(carId)!);
  const least1 = (q: number[], at: number[]) => {
    const o = probe.probe(at, q, circuit.ground, DT, 0).outline!;
    const m = skids.map((k) => o.minClearanceM[k]);
    drainPlankContact(probe.contact);
    return Math.min(...m);
  };
  for (const ms of leadsMs) {
    const n = Math.round(ms / 1000 / DT);
    const off: { mm: number; own: number; r: At }[] = [];
    for (let i = 1; i + n < path2ms.length; i++) {
      const a = path2ms[i - 1], b = path2ms[i], later = path2ms[i + n];
      if (b.lap !== laps || later.lap !== laps) continue;
      const lead = n * DT;
      const [x, y, z, w] = b.q;
      // The turn from one step to the next about the car's own up
      const dy = a.q[3] * y - a.q[1] * w + a.q[2] * x - a.q[0] * z;
      const h = Math.asin(Math.max(-1, Math.min(1, dy))) * (lead / DT);
      const sn = Math.sin(h), cs = Math.cos(h);
      const carried = least1([x * cs - z * sn, w * sn + y * cs, x * sn + z * cs, w * cs - y * sn], b.p.map((v, j) => v + ((v - a.p[j]) / DT) * lead));
      const own = least1(later.q, later.p);
      if (carried < PLANK_FAR_M && own < PLANK_FAR_M) off.push({ mm: (carried - own) * 1000, own: own * 1000, r: later });
    }
    const say = (label: string, l: typeof off) => {
      if (!l.length) return;
      const v = l.map((r) => r.mm).sort((a, b) => a - b);
      const q = (f: number) => v[Math.floor(f * (v.length - 1))].toFixed(1);
      const low = l.reduce((a, r) => (r.mm < a.mm ? r : a));
      const inRoad = l.filter((r) => r.own + r.mm < 0);
      console.log(`   ${label}: off by ${q(0)} / ${q(0.01)} / ${q(0.5)} / ${q(0.99)} / ${q(1)} mm (least, 1 %, median, 99 %, most); lowest at ${low.r.s.toFixed(0)} m, ${low.r.kmh.toFixed(0)} km/h; in the road ${(inRoad.length * DT).toFixed(2)} s, V4's own ${(l.filter((r) => r.own < 0).length * DT).toFixed(2)} s, deepest ${Math.min(...l.map((r) => r.own + r.mm)).toFixed(1)} mm against ${Math.min(...l.map((r) => r.own)).toFixed(1)} mm`);
    };
    console.log(`\ncarried ahead by ${(n * DT * 1000).toFixed(0)} ms, lap ${laps}: the lowest skid against V4's own pose then`);
    say('whole lap', off);
    say('braking  ', off.filter((r) => r.r.brake > 0.05));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
