/**
 * Where a car's plank meets the road over a lap, and how long the floor sparks would show at a few clearance
 * thresholds (floor-sparks.ts `SPARK_CLEARANCE_M`): the car on the autopilot from a flying start, its exported plank
 * contact (`telemetry.plankContact`) read and drained every 4 ms tick, as the page would. Physics only: no browser.
 *
 *   npx tsx scripts/physics/plank-contact-probe.ts [--track spielberg] [--car lc26] [--rh 0,0] [--laps 2] [--mm 0,3,6,10]
 *     [--pace 0.8]
 *
 * `--rh`: the garage's ride-height offsets (mm, front,rear). Emission time is the time a tick would throw sparks at
 * that threshold (contact, or a point within it of the road); "where" lists the stretches of the lap (s, m) with the
 * car's top speed in each. `--pace`: the autopilot's pace (`aiPaceScale`; the car's own when absent). A car whose plank
 * has an outline (`AeroData.plankOutline`, the LC26) also gets each outline point's clearance over the road and its
 * texture and its time on the road, and the sparks are counted from the outline's skids, as the page throws them. Drives
 * the local track files (public/tracks), which may lag the hosted ones.
 */
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { overtakingRulesForSeason } from '../../src/lib/sim/overtaking-rules';
import { DEFAULT_CHASSIS_SETUP } from '../../src/lib/sim/car-setup';
import { drainPlankContact, PLANK_FAR_M } from '../../src/lib/sim/plank-contact';
import { outlineSparkCounts, plankSparkCounts } from '../../src/lib/render/floor-sparks';
import type { VehicleModelId } from '../../src/types/f1';
import { loadTrackGeometry } from '../lib/glb-geometry';

const argv = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const trackId = opt('track', 'spielberg');
const carId = opt('car', 'lc26') as VehicleModelId;
const [rhF, rhR] = opt('rh', '0,0').split(',').map(Number);
const laps = Number(opt('laps', '2'));
const thresholdsMm = opt('mm', '0,3,6,10').split(',').map(Number);
const pace = opt('pace', '');

setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const L = track.totalLengthM;
const car = vehicleModelSpec(carId).createSim(track, loadTrackGeometry(track)) as ReturnType<ReturnType<typeof vehicleModelSpec>['createSim']> & {
  setOvertakingRules?(r: unknown): void;
  applyChassisSetup?(s: unknown): void;
};
car.setOvertakingRules?.(overtakingRulesForSeason(2026));
if (rhF || rhR) car.applyChassisSetup?.({ ...DEFAULT_CHASSIS_SETUP, rideHeightFrontMm: rhF, rideHeightRearMm: rhR });
car.resetToStartGrid(true);
car.aiAutopilot = true;
if (pace) car.aiPaceScale = Number(pace);

const DT = 0.004;
const counts = [0, 0, 0, 0];
interface Tick {
  lap: number;
  s: number;
  kmh: number;
  minClear: number[];
  workJ: number[];
  peakN: number[];
  sparks: number[];
  /** The outline's points: least clearance and time on the road this tick */
  outlineClear: number[];
  outlineOnS: number[];
}
const ticks: Tick[] = [];
let lap = 1;
let prevS = car.sMeters;
let points: number[] = [];
let count = 0;
let outlinePoints: number[] = [];
let outlineSkid: number[] = [];
const outlineCounts: number[] = [];
for (let t = 0; t < 400 && lap <= laps; t += DT) {
  car.step(DT, {});
  const s = car.sMeters;
  if (s < prevS - L / 2) lap++;
  prevS = s;
  const c = car.telemetry.plankContact;
  if (!c) throw new Error(`${carId} exports no plank contact`);
  count = c.count;
  points = c.points.slice(0, 3 * c.count);
  const o = c.outline;
  const sparks = thresholdsMm.map((mm) =>
    o && o.count > 0 ? outlineSparkCounts(c, car.vxMs, mm / 1000, outlineCounts) : plankSparkCounts(c, car.vxMs, mm / 1000, counts)
  );
  if (o) {
    outlinePoints = o.points.slice(0, 3 * o.count);
    outlineSkid = o.skid.slice(0, o.count);
  }
  ticks.push({
    lap,
    s,
    kmh: car.vxMs * 3.6,
    minClear: c.minClearanceM.slice(0, count),
    workJ: c.workJ.slice(0, count),
    peakN: c.peakN.slice(0, count),
    sparks,
    outlineClear: o ? o.minClearanceM.slice(0, o.count) : [],
    outlineOnS: o ? o.contactS.slice(0, o.count) : [],
  });
  drainPlankContact(c);
}

const mm = (x: number) => (x >= PLANK_FAR_M ? 'none' : (x * 1000).toFixed(1));
const name = count === 4 ? ['FL', 'FR', 'RL', 'RR'] : ['front', 'rear'];
console.log(`${carId} at ${trackId}, ride height ${rhF}/${rhR} mm, ${count} plank points (rig frame x,y,z): ${name.map((n, k) => `${n} ${points.slice(3 * k, 3 * k + 3).map((v) => v.toFixed(3)).join(',')}`).join('; ')}`);
/** Contiguous ticks (within 5 m) into stretches: [from s, to s, top km/h] */
function stretches(list: Tick[]): string {
  const out: [number, number, number][] = [];
  for (const r of list) {
    const last = out[out.length - 1];
    if (last && r.s - last[1] < 5 && r.s >= last[1]) {
      last[1] = r.s;
      last[2] = Math.max(last[2], r.kmh);
    } else out.push([r.s, r.s, r.kmh]);
  }
  return out.map(([a, b, k]) => `${a.toFixed(0)}-${b.toFixed(0)}@${k.toFixed(0)}`).join(' ') || '-';
}
for (let l = 1; l <= laps; l++) {
  const w = ticks.filter((r) => r.lap === l);
  if (!w.length) continue;
  const whole = l < laps || w[w.length - 1].s > L - 50;
  console.log(`\nlap ${l}${whole ? '' : ' (partial)'}: ${(w.length * DT).toFixed(1)} s`);
  for (let k = 0; k < count; k++) {
    const touch = w.filter((r) => r.workJ[k] > 0 || r.peakN[k] > 0);
    // Strikes: runs of touching ticks
    const strikes: { work: number; peak: number; s: number; kmh: number; ticks: number }[] = [];
    let prev = -2;
    w.forEach((r, i) => {
      if (!(r.peakN[k] > 0)) return;
      if (i !== prev + 1) strikes.push({ work: 0, peak: 0, s: r.s, kmh: r.kmh, ticks: 0 });
      const st = strikes[strikes.length - 1];
      st.work += r.workJ[k];
      st.peak = Math.max(st.peak, r.peakN[k]);
      st.ticks++;
      prev = i;
    });
    const work = touch.reduce((a, r) => a + r.workJ[k], 0);
    console.log(
      `  ${name[k].padEnd(5)} min clearance ${mm(Math.min(...w.map((r) => r.minClear[k])))} mm; touching ${(touch.length * DT).toFixed(3)} s in ${strikes.length} strike(s), ` +
        `peak ${Math.max(0, ...w.map((r) => r.peakN[k])).toFixed(0)} N, friction work ${work.toFixed(0)} J`
    );
    for (const st of strikes.slice(0, 8)) {
      console.log(`        s ${st.s.toFixed(0)} m at ${st.kmh.toFixed(0)} km/h: ${(st.ticks * DT * 1000).toFixed(0)} ms, peak ${st.peak.toFixed(0)} N, ${st.work.toFixed(0)} J`);
    }
  }
  if (outlineSkid.length) {
    console.log(`  the plank's outline (rig frame x,z; against the road and its texture):`);
    outlineSkid.forEach((skid, k) => {
      const on = w.filter((r) => r.outlineOnS[k] > 0);
      let runs = 0;
      w.forEach((r, i) => {
        if (r.outlineOnS[k] > 0 && !(i > 0 && w[i - 1].outlineOnS[k] > 0)) runs++;
      });
      const at = outlinePoints.slice(3 * k, 3 * k + 3);
      console.log(
        `    ${(skid ? 'skid' : 'plank').padEnd(5)} ${at[0].toFixed(3)},${at[2].toFixed(3)}  min clearance ${mm(Math.min(...w.map((r) => r.outlineClear[k])))} mm; ` +
          `on the road ${on.reduce((a, r) => a + r.outlineOnS[k], 0).toFixed(3)} s in ${runs} strike(s) at ${stretches(on)}`
      );
    });
  }
  thresholdsMm.forEach((t, i) => {
    const on = w.filter((r) => r.sparks[i] > 0);
    const n = w.reduce((a, r) => a + r.sparks[i], 0);
    console.log(`  threshold ${String(t).padStart(2)} mm: sparks for ${(on.length * DT).toFixed(2)} s (${n.toFixed(0)} sparks) at ${stretches(on)}`);
  });
}
