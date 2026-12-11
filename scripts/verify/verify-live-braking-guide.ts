/**
 * The braking guide shown to the player follows the grip and mass the car has now (src/lib/sim/live-braking-guide.ts):
 *   npx tsx scripts/verify/verify-live-braking-guide.ts
 *
 * Verifies:
 *  - The grip / mass reading is smoothed (time constant, first reading taken as it is, nothing from NaN, clamped).
 *  - At the planned grip and mass the live guide is the car's own guide, exactly.
 *  - Braking points move later on fresh, warm tyres in the dry and earlier in the wet, on worn tyres and with more fuel,
 *    and land within a few metres of a full re-solve of the speed profile at that grip and mass (RISE Motordrome; the
 *    Circuit de la Sarthe 1982 too where the hosted file is present).
 *  - The braking zones and the live braking urgency move with them.
 *  - Following off hands back the car's own guide; noisy readings solve again rarely; a solve is cheap.
 */
import '../lib/use-procedural-track';
import fs from 'node:fs';
import { setActiveTrack, getActiveTrackData, type BuiltTrackData } from '../../src/lib/track-data';
import { activateTrackOrProcedural } from '../lib/procedural-circuit';
import { LC_LMDH_PROFILE_CAR } from '../../src/lib/sim/proto/LcLmdhSim';
import { AMG_GT3_PROFILE_CAR } from '../../src/lib/sim/gt3/AmgGt3Sim';
import {
  brakingGuideFor,
  createLc26ProfileCarModel,
  withPlanningGrip,
  type BrakingGuide,
  type SpeedProfileCarModel,
} from '../../src/lib/sim/speed-profile';
import {
  GUIDE_GRIP_TAU_S,
  GUIDE_RESOLVE_MIN_S,
  GuideConditionFilter,
  LiveBrakingGuide,
  rescaleBrakingGuide,
  type LiveGuideArrays,
} from '../../src/lib/sim/live-braking-guide';
import { evaluateDynamicBrakingUrgency } from '../../src/lib/sim/track-occupancy';
import type { RacingLineId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

// 1. The reading's filter
{
  const f = new GuideConditionFilter();
  f.update(0.9, 1.05, 1 / 60);
  check('First reading is taken as it is', f.grip === 0.9 && f.massRatio === 1.05, `grip ${f.grip} mass ${f.massRatio}`);
  for (let k = 0; k < 60 * GUIDE_GRIP_TAU_S; k++) f.update(1.0, 1.05, 1 / 60);
  const expected = 1 - 0.1 * Math.exp(-1);
  check('A step settles with the time constant (63 % after τ)', Math.abs(f.grip - expected) < 0.002, `grip ${f.grip.toFixed(4)} vs ${expected.toFixed(4)}`);
  const before = f.grip;
  f.update(Number.NaN, undefined, 1 / 60);
  check('A non-finite reading changes nothing', f.grip === before && f.massRatio === 1.05);
  f.reset();
  f.update(5, 0.01, 1 / 60);
  check('Readings are clamped to a sane range', f.grip <= 1.2 && f.massRatio >= 0.6, `grip ${f.grip} mass ${f.massRatio}`);
  // A tyre's heat spiking through a corner (±4 % at 0.3 Hz) moves the smoothed grip by under 1.5 %
  f.reset();
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < 60 * 30; k++) {
    f.update(0.95 + 0.04 * Math.sin((2 * Math.PI * 0.3 * k) / 60), 1, 1 / 60);
    if (k > 60 * 10) {
      lo = Math.min(lo, f.grip);
      hi = Math.max(hi, f.grip);
    }
  }
  check('A corner-by-corner ±4 % heat wobble moves the smoothed grip ±0.8 % at most', hi - lo < 0.016, `swing ${((hi - lo) * 100).toFixed(2)} %`);
}

const arraysOf = (n: number): LiveGuideArrays => ({
  speedMs: new Float64Array(n),
  brakeEnvelopeMs: new Float64Array(n),
  brakingZone: new Float32Array(n),
});

/** Each heavy braking zone: the apex it brakes for and the approach speed it starts from (the peak before it) */
function corners(guide: BrakingGuide): { apex: number; peak: number }[] {
  const v = guide.speedMs;
  const n = v.length;
  const out: { apex: number; peak: number }[] = [];
  for (let i = 0; i < n; i++) {
    const prev = v[(i - 1 + n) % n];
    const next = v[(i + 1) % n];
    if (!(v[i] <= prev && v[i] < next)) continue;
    // The peak before it
    let k = i;
    for (let s = 0; s < n; s++) {
      const a = (k - 1 + n) % n;
      if (v[a] < v[k] - 1e-9) break;
      k = a;
    }
    if (v[k] - v[i] > 15) out.push({ apex: i, peak: k });
  }
  return out;
}

/** Distance before the apex where the envelope first falls under `vRef` (m): the braking point for that approach speed */
function brakeDistance(env: ArrayLike<number>, seg: ArrayLike<number>, apex: number, vRef: number): number {
  const n = env.length;
  let d = 0;
  let i = apex;
  for (let s = 0; s < n / 2; s++) {
    const a = (i - 1 + n) % n;
    if (env[a] >= vRef) {
      // Interpolate inside the step
      const t = (vRef - env[i]) / Math.max(1e-9, env[a] - env[i]);
      return d + t * seg[a];
    }
    d += seg[a];
    i = a;
  }
  return d;
}

interface CarCase {
  id: string;
  car: SpeedProfileCarModel;
  line: RacingLineId;
}

function caseChecks(trackName: string, track: BuiltTrackData, c: CarCase, strict: boolean): void {
  const base = brakingGuideFor(track.samples, c.id, c.car, c.line);
  const n = base.speedMs.length;
  const seg = base.segLenM!;
  const out = arraysOf(n);
  rescaleBrakingGuide(base, 1, 1, out);
  let same = true;
  for (let i = 0; i < n; i++) {
    if (out.speedMs[i] !== base.speedMs[i] || out.brakeEnvelopeMs[i] !== base.brakeEnvelopeMs[i] || out.brakingZone[i] !== base.brakingZone[i]) same = false;
  }
  check(`${trackName} ${c.id}: planned grip and mass give the car's own guide exactly`, same);

  const list = corners(base);
  const scenarios: { name: string; grip: number; mass: number; later: boolean; mass_?: true }[] = [
    { name: 'wet (grip 0.80)', grip: 0.8, mass: 1, later: false },
    { name: 'worn / cold tyres (grip 0.92)', grip: 0.92, mass: 1, later: false },
    { name: 'fresh warm tyres, rubbered line (grip 1.03)', grip: 1.03, mass: 1, later: true },
    { name: 'heavier: more fuel (mass +8 %)', grip: 1, mass: 1.08, later: false, mass_: true },
    { name: 'lighter: fuel burnt (mass -6 %)', grip: 1, mass: 0.94, later: true, mass_: true },
  ];
  for (const sc of scenarios) {
    rescaleBrakingGuide(base, sc.grip, sc.mass, out);
    const fullCar = { ...withPlanningGrip(c.car, sc.grip), massKg: c.car.massKg * sc.mass };
    const full = brakingGuideFor(track.samples, `${c.id}:verify:${sc.grip}:${sc.mass}`, fullCar, c.line);
    const errs: number[] = [];
    const shifts: number[] = [];
    let rightWay = 0;
    let counted = 0;
    for (const k of list) {
      const vRef = base.speedMs[k.peak] - 1;
      const dBase = brakeDistance(base.brakeEnvelopeMs, seg, k.apex, vRef);
      const dLive = brakeDistance(out.brakeEnvelopeMs, seg, k.apex, vRef);
      const dFull = brakeDistance(full.brakeEnvelopeMs, seg, k.apex, vRef);
      if (dBase < 20) continue;
      counted++;
      shifts.push(dFull - dBase);
      errs.push(Math.abs(dLive - dFull));
      // Later braking = a shorter braking distance before the apex
      if (sc.later ? dLive < dBase : dLive > dBase) rightWay++;
    }
    errs.sort((a, b) => a - b);
    const med = errs[Math.floor(errs.length / 2)] ?? 0;
    const p90 = errs[Math.floor(errs.length * 0.9)] ?? 0;
    const meanShift = shifts.reduce((a, b) => a + Math.abs(b), 0) / Math.max(1, shifts.length);
    check(
      `${trackName} ${c.id} ${sc.name}: braking points move the right way`,
      counted > 0 && rightWay === counted,
      `${rightWay}/${counted} corners, mean shift ${meanShift.toFixed(1)} m`
    );
    if (strict) {
      check(
        `${trackName} ${c.id} ${sc.name}: within a few metres of a full re-solve`,
        med <= Math.max(3, 0.25 * meanShift) && p90 <= Math.max(8, 0.5 * meanShift),
        `error median ${med.toFixed(1)} m, p90 ${p90.toFixed(1)} m (shift ${meanShift.toFixed(1)} m)`
      );
    } else {
      console.log(`INFO  ${trackName} ${c.id} ${sc.name}: error median ${med.toFixed(1)} m, p90 ${p90.toFixed(1)} m (shift ${meanShift.toFixed(1)} m)`);
    }
    // The static braking zones (the colours beyond the live window, and the amber cue for a zone ahead): the first red
    // sample before each corner moves the same way, or stays; none moves the wrong way by more than a sample. (Their
    // grading is coarse, a sample's step: even a full re-solve moves a red start by a sample either way on a small change)
    const firstRed = (z: Float32Array, apex: number) => {
      let i = apex;
      let d = 0;
      let last = -1;
      for (let s = 0; s < n / 3; s++) {
        const a = (i - 1 + n) % n;
        d += seg[a];
        if (z[a] >= 1) last = d;
        else if (last >= 0 && z[a] === 0) break;
        i = a;
      }
      return last;
    };
    const stepM = track.totalLengthM / n;
    let zonesRight = 0;
    let zonesWrong = 0;
    let zonesCounted = 0;
    let movedM = 0;
    for (const k of list) {
      const zb = firstRed(base.brakingZone, k.apex);
      const zl = firstRed(out.brakingZone, k.apex);
      if (zb < 0 || zl < 0) continue;
      zonesCounted++;
      if (sc.mass_) {
        // The car's own speed on the way in changes with its mass too (it accelerates less, heavier), so where its
        // profile meets the braking curve can go either way: held against a full re-solve at that mass instead
        const zf = firstRed(full.brakingZone, k.apex);
        if (zf >= 0 && Math.abs(zl - zf) <= stepM * 2.01 + 0.5) zonesRight++;
        continue;
      }
      const d = sc.later ? zb - zl : zl - zb;
      movedM += d;
      if (d >= -0.5) zonesRight++;
      else if (d < -(stepM * 1.01 + 0.5)) zonesWrong++;
    }
    if (sc.mass_) {
      check(
        `${trackName} ${c.id} ${sc.name}: red braking zones start where a full re-solve starts them`,
        zonesCounted > 0 && zonesRight >= zonesCounted * 0.75,
        `${zonesRight}/${zonesCounted} corners within two samples`
      );
    } else {
      check(
        `${trackName} ${c.id} ${sc.name}: red braking zones start ${sc.later ? 'later' : 'earlier'} (or stay)`,
        zonesCounted > 0 && zonesRight >= zonesCounted * 0.75 && zonesWrong === 0 && movedM >= 0,
        `${zonesRight}/${zonesCounted} corners, mean ${(movedM / Math.max(1, zonesCounted)).toFixed(1)} m ${sc.later ? 'later' : 'earlier'}`
      );
    }
  }

  // The live urgency: arriving at the heaviest braking zone at its approach speed, the wet guide goes red sooner
  const heavy = list.reduce((a, b) => (base.speedMs[b.peak] - base.speedMs[b.apex] > base.speedMs[a.peak] - base.speedMs[a.apex] ? b : a), list[0]);
  if (heavy) {
    const L = track.totalLengthM;
    const vIn = base.speedMs[heavy.peak];
    const dBase = brakeDistance(base.brakeEnvelopeMs, seg, heavy.apex, vIn - 1);
    const apexS = track.samples[heavy.apex].s;
    const marker = (apexS - dBase - 25 + L) % L;
    const carS = (marker - 60 + L) % L;
    const wet = arraysOf(n);
    rescaleBrakingGuide(base, 0.8, 1, wet);
    const liveWet: BrakingGuide = { ...base, ...wet };
    const uBase = evaluateDynamicBrakingUrgency(track, carS, vIn, marker, base);
    const uWet = evaluateDynamicBrakingUrgency(track, carS, vIn, marker, liveWet);
    check(
      `${trackName} ${c.id}: 25 m before the dry braking point the wet guide already says brake`,
      uWet >= 0.99 && uBase < 0.99,
      `urgency dry ${uBase.toFixed(2)}, wet ${uWet.toFixed(2)} at ${(vIn * 3.6).toFixed(0)} km/h`
    );
  }

  // Cost of a solve
  const t0 = performance.now();
  const reps = 50;
  for (let k = 0; k < reps; k++) rescaleBrakingGuide(base, 0.9 + 0.001 * k, 1.02, out);
  const ms = (performance.now() - t0) / reps;
  check(`${trackName} ${c.id}: one solve is cheap (< 1.5 ms, ${n} samples)`, ms < 1.5, `${ms.toFixed(3)} ms`);
}

// 2. RISE Motordrome (CI-safe)
const rwanda = (() => {
  activateTrackOrProcedural('rwanda_official');
  return getActiveTrackData(1200);
})();
const CARS: CarCase[] = [
  { id: 'lc26', car: createLc26ProfileCarModel('balanced'), line: 'f1' },
  { id: 'lc-lmdh', car: LC_LMDH_PROFILE_CAR, line: 'gt3' },
  { id: 'amg-gt3', car: AMG_GT3_PROFILE_CAR, line: 'gt3' },
];
for (const c of CARS) caseChecks('RISE', rwanda, c, true);

// 3. Circuit de la Sarthe 1982: 11.4 m samples, the reduced envelope; a looser look (reported, not held)
const LE_MANS_PATH = 'public/tracks/le_mans_82/track_data.json';
if (fs.existsSync(LE_MANS_PATH)) {
  setActiveTrack('le_mans_82', JSON.parse(fs.readFileSync(LE_MANS_PATH, 'utf8')));
  const leMans = getActiveTrackData(1200);
  caseChecks('Sarthe', leMans, { id: 'lc-lmdh', car: LC_LMDH_PROFILE_CAR, line: 'gt3' }, false);
} else {
  console.log(`SKIP  Sarthe 1982 (${LE_MANS_PATH} not in this checkout)`);
}

// 4. The live guide object
{
  activateTrackOrProcedural('rwanda_official');
  const track = getActiveTrackData(1200);
  const base = brakingGuideFor(track.samples, 'lc-lmdh', LC_LMDH_PROFILE_CAR, 'gt3');
  const lg = new LiveBrakingGuide();
  const off = lg.update(base, { grip: 0.8, massKg: LC_LMDH_PROFILE_CAR.massKg }, 1 / 60, false);
  check('Following off hands back the car\'s own guide', off === base);
  const on = lg.update(base, { grip: 1, massKg: LC_LMDH_PROFILE_CAR.massKg }, 1 / 60, true)!;
  check('Following on at the planned grip shows the planned guide', on !== base && on.speedMs.every((v, i) => v === base.speedMs[i]) && on.revision === 1);
  const revBefore = on.revision;
  // A minute of a noisy reading round 0.97 at 60 Hz, the fuel burning off slowly
  let rng = 12345;
  const noise = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.04;
  for (let k = 0; k < 3600; k++) lg.update(base, { grip: 0.97 + noise(), massKg: LC_LMDH_PROFILE_CAR.massKg * (1 - 0.00001 * k) }, 1 / 60, true);
  const solves = (on.revision ?? 0) - (revBefore ?? 0);
  check('A noisy minute solves again rarely (never more than 4 Hz)', solves >= 1 && solves <= 30, `${solves} solves in 60 s`);
  check('The same object and arrays are handed out every frame', lg.update(base, { grip: 0.97 }, 1 / 60, true) === on);
  const rev = on.revision;
  const wetBase = brakingGuideFor(track.samples, 'lc-lmdh:wet-bucket', withPlanningGrip(LC_LMDH_PROFILE_CAR, 0.85), 'gt3');
  lg.update(wetBase, { grip: 0.97 }, 1 / 60, true);
  check('A new guide from the car (a wet step, another car) is solved at once', on.revision === (rev ?? 0) + 1);
  check('Resolve interval is a quarter second', GUIDE_RESOLVE_MIN_S === 0.25);
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('\nAll live braking guide checks passed.');
