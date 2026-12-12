/**
 * The autopilot's track lookup reused by `locateProgress` in the same tick (`F12026CarSim`): it must return exactly what
 * a fresh lookup with `locateProgress`'s own hint returns, so the cache changes nobody's lap progress, DRS or energy by
 * a bit. On every circuit with its data here:
 *  - the premise (`BuiltTrackData.locateHintCentre`): two hints centred on the same sample locate any point alike
 *  - AI driving, with a jump of `sMeters`, a `restorePose` without `s` and a teleport on the way: every `locateProgress`
 *    call against a fresh `locateWorldPointInto` with the hint it held, bit for bit
 *  - the same run on a circuit without `locateHintCentre` (no cache): the same car, bit for bit
 *  - a car moved within a tick (no invalidation): a fresh lookup, not the tick's stale distance
 *  - teleport, `restorePose`, `resetToStartGrid` and `sMeters` clear the cached point
 *  - manual driving: `locateProgress` locates through `locateWorldPointInto` and builds no sample
 *
 *   npx tsx scripts/verify/verify-tick-projection-cache.ts [trackId ...]
 *
 * With no circuits named, every circuit with its data here.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  getActiveTrackData,
  setActiveTrack,
  type BuiltTrackData,
  type RawTrackJson,
  type TrackLocationResult,
} from '../../src/lib/track-data';
import { F12026CarSim, TrackSampleGroundQuery } from '../../src/lib/sim/f12026-car/F12026CarSim';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const named = process.argv.slice(2);
const ids = named.length
  ? named
  : readdirSync('public/tracks', { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`public/tracks/${d.name}/track_data.json`))
      .map((d) => d.name)
      .sort();
if (ids.length === 0) {
  console.log('SKIP  no circuit data here');
  process.exit(0);
}

let rngState = 0x51a7c3d1;
const rnd = () => {
  rngState = (Math.imul(rngState ^ (rngState >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
  return rngState / 2 ** 32;
};
const newLoc = (): TrackLocationResult => ({ i0: 0, i1: 0, t: 0, s: 0, lateralH: 0 });

/** The car's private state the cache lives in */
type CarInternals = {
  vehicle: {
    position: { x: number; z: number };
    trackProgress: number;
    ersEnergyJ: number;
    setGround: (g: TrackSampleGroundQuery) => void;
    locateProgress?: (x: number, z: number) => number;
  };
  progressHintS: number | undefined;
  poseHintS: number | undefined;
  tickProjX: number;
  tickProjZ: number;
  tickProjS: number;
  tickProjCentre: number;
  autopilot: (h: number) => unknown;
};
const inner = (car: F12026CarSim) => car as unknown as CarInternals;

/** A copy of the circuit (the pit lane is a getter a spread leaves behind) */
function copyTrack(base: BuiltTrackData, over: Partial<BuiltTrackData> = {}): BuiltTrackData {
  const track: BuiltTrackData = { ...base, ...over };
  Object.defineProperty(track, 'pitLane', { get: () => base.pitLane });
  return track;
}

/** The circuit with each lookup counted */
function countedTrack(base: BuiltTrackData) {
  const counts = { locate: 0, locateInto: 0, project: 0, projectInto: 0, sample: 0, sampleInto: 0 };
  const track = copyTrack(base, {
    projectWorldToTrack: (x, z, hint) => (counts.project++, base.projectWorldToTrack(x, z, hint)),
    projectWorldToTrackInto: (x, z, out, hint) => (counts.projectInto++, base.projectWorldToTrackInto!(x, z, out, hint)),
    locateWorldPoint: (x, z, hint) => (counts.locate++, base.locateWorldPoint(x, z, hint)),
    locateWorldPointInto: (x, z, out, hint) => (counts.locateInto++, base.locateWorldPointInto!(x, z, out, hint)),
    getSampleAtDistance: (s) => (counts.sample++, base.getSampleAtDistance(s)),
    getSampleAtDistanceInto: (s, out) => (counts.sampleInto++, base.getSampleAtDistanceInto!(s, out)),
  });
  return { track, counts };
}

/** A car on `track` whose ground is probed on `base`, out of the counts */
function newCar(track: BuiltTrackData, base: BuiltTrackData, ai: boolean): F12026CarSim {
  const car = new F12026CarSim(track, null);
  inner(car).vehicle.setGround(new TrackSampleGroundQuery(base));
  car.aiAutopilot = ai;
  return car;
}

/**
 * Wraps the car's `locateProgress` to compare each call against a fresh `locateWorldPointInto` on `base` with the hint
 * it held (what the call did with no cache), and to count the calls the cache answered
 */
function watchProgress(car: F12026CarSim, base: BuiltTrackData) {
  const c = inner(car);
  const own = c.vehicle.locateProgress!;
  const ref = newLoc();
  const stats = { calls: 0, hits: 0, mismatches: 0, first: '' };
  c.vehicle.locateProgress = (x, z) => {
    const hint = c.progressHintS;
    const hit = x === c.tickProjX && z === c.tickProjZ && base.locateHintCentre!(hint) === c.tickProjCentre;
    const got = own(x, z);
    base.locateWorldPointInto!(x, z, ref, hint);
    stats.calls++;
    if (hit) stats.hits++;
    if (!Object.is(got, ref.s / base.totalLengthM) || !Object.is(c.progressHintS, ref.s)) {
      stats.mismatches++;
      if (!stats.first) stats.first = `call ${stats.calls} (${hit ? 'cached' : 'fresh'}): ${got * base.totalLengthM} vs ${ref.s}`;
    }
    return got;
  };
  return stats;
}

/** Frames of uneven length, so a step runs 1 to 8 ticks */
const FRAMES = [0.008, 0.016, 0.004, 0.012, 0.0167, 0.002];

/** AI driving for `seconds`, with a jump of `sMeters`, a `restorePose` without `s` and a teleport on the way */
function drive(car: F12026CarSim, L: number, seconds: number, each?: () => void): void {
  car.teleportToDistance(L * 0.1, 55, 0);
  let t = 0;
  let k = 0;
  let event = 0;
  while (t < seconds) {
    const dt = FRAMES[k++ % FRAMES.length];
    car.step(dt, {});
    t += dt;
    each?.();
    if (event === 0 && t > seconds * 0.25) {
      // The setter moves the pose's hint but not the progress hint: the two hints differ most here
      car.sMeters = (car.sMeters + L * 0.37) % L;
      event++;
    } else if (event === 1 && t > seconds * 0.5) {
      const p = car.worldPosition;
      car.restorePose({ x: p.x + 1.5, z: p.z - 1, yawRad: 0.2, speedMs: 30 });
      event++;
    } else if (event === 2 && t > seconds * 0.75) {
      car.teleportToDistance(L * 0.62, 45, 3);
      event++;
    }
  }
}

for (const id of ids) {
  const path = `public/tracks/${id}/track_data.json`;
  if (!existsSync(path)) {
    console.log(`SKIP  ${id}: no track data here (a hosted circuit not downloaded)`);
    continue;
  }
  setActiveTrack(id, JSON.parse(readFileSync(path, 'utf8')) as RawTrackJson);
  const base = getActiveTrackData(1200);
  const L = base.totalLengthM;
  const n = base.samples.length;
  const locateInto = base.locateWorldPointInto;
  const centreOf = base.locateHintCentre;
  if (!locateInto || !centreOf) {
    check(`${id}: the circuit offers locateWorldPointInto and locateHintCentre`, false);
    continue;
  }

  // 1. The premise: a lookup depends on its hint only through the sample the hint centres the search on
  {
    check(
      `${id}: no usable hint centres nowhere (-1)`,
      [undefined, Number.NaN, Infinity, -Infinity].every((h) => centreOf(h) === -1)
    );
    const a = newLoc();
    const b = newLoc();
    let first = '';
    let differentCentres = 0;
    for (let i = 0; i < 4000 && !first; i++) {
      const s = rnd() * L;
      const smp = base.getSampleAtDistance(s);
      const bl = Math.hypot(smp.binormal.x, smp.binormal.z) || 1;
      // On the road, off it, and far enough off (up to 60 m) for the whole-circuit search to take over
      const lat = (rnd() - 0.5) * (i % 4 === 0 ? 120 : 30);
      const x = smp.position.x + (smp.binormal.x / bl) * lat;
      const z = smp.position.z + (smp.binormal.z / bl) * lat;
      // A hint up to 200 m off, then another in the same sample's bucket, possibly a lap or two away or below zero
      const h1 = s + (rnd() - 0.5) * 400;
      const c = centreOf(h1);
      const h2 = (c + rnd() * 0.999) * (L / n) + L * (Math.floor(rnd() * 5) - 2);
      if (centreOf(h2) !== c) {
        differentCentres++;
        continue;
      }
      locateInto(x, z, a, h1);
      locateInto(x, z, b, h2);
      for (const k of ['i0', 'i1', 't', 's', 'lateralH'] as const) {
        if (!Object.is(a[k], b[k])) {
          first = `i=${i} ${k}: ${a[k]} vs ${b[k]} (hints ${h1}, ${h2})`;
          break;
        }
      }
    }
    check(
      `${id}: two hints with the same centre locate 4000 points bit for bit alike`,
      first === '',
      first || `${differentCentres} pairs whose second hint rounded to another sample, skipped`
    );
  }

  // 2. AI driving: every locateProgress call against a fresh lookup with its own hint
  {
    const car = newCar(copyTrack(base), base, true);
    const stats = watchProgress(car, base);
    drive(car, L, 24);
    check(
      `${id}: AI 24 s: locateProgress equals a fresh lookup on all ${stats.calls} calls`,
      stats.calls > 0 && stats.mismatches === 0,
      stats.first || `${stats.hits} cached (${((100 * stats.hits) / Math.max(1, stats.calls)).toFixed(1)} %)`
    );
    check(`${id}: AI 24 s: the cache answers some calls`, stats.hits > 0, `${stats.hits} of ${stats.calls}`);
  }

  // 3. The same run with the cache unavailable: the same car to the last bit
  {
    const cached = newCar(copyTrack(base), base, true);
    const fresh = newCar(copyTrack(base, { locateHintCentre: undefined }), base, true);
    const states: string[][] = [[], []];
    const snap = (car: F12026CarSim, into: string[]) => () => {
      const c = inner(car);
      const p = car.worldPosition;
      const v = car.worldVelocity;
      const q = car.worldQuaternion;
      into.push(
        [p.x, p.y, p.z, v.x, v.y, v.z, q.x, q.y, q.z, q.w, car.sMeters, c.vehicle.trackProgress, c.vehicle.ersEnergyJ]
          .map((x) => (Object.is(x, -0) ? '-0' : String(x)))
          .join(',')
      );
    };
    drive(cached, L, 16, snap(cached, states[0]));
    drive(fresh, L, 16, snap(fresh, states[1]));
    const at = states[0].findIndex((st, i) => st !== states[1][i]);
    check(
      `${id}: AI 16 s with and without the cache: the same car every frame (${states[0].length})`,
      states[0].length === states[1].length && at === -1,
      at === -1 ? '' : `first differs at frame ${at}`
    );
    check(
      `${id}: the uncached car never fills the cache`,
      Number.isNaN(inner(fresh).tickProjX) && Number.isNaN(inner(fresh).tickProjZ)
    );
  }

  // 4. Moved within a tick, with nothing to clear the cache: a fresh lookup, not the tick's distance
  {
    const car = newCar(copyTrack(base), base, true);
    car.teleportToDistance(L * 0.3, 50, 0);
    for (let i = 0; i < 10; i++) car.step(0.008, {});
    const c = inner(car);
    const locate = c.vehicle.locateProgress!;
    const ref = newLoc();
    // This tick's autopilot fills the cache for where the car is now, with the progress hint on the same centre
    c.progressHintS = c.poseHintS;
    c.autopilot(0.002);
    const pos = c.vehicle.position;
    const cachedS = c.tickProjS;
    check(`${id}: the autopilot caches the car's own point`, c.tickProjX === pos.x && c.tickProjZ === pos.z);
    const hint = c.progressHintS;
    const same = locate(pos.x, pos.z);
    const freshS = locateInto(pos.x, pos.z, ref, hint).s;
    check(
      `${id}: the same point: the cached distance, equal to a fresh lookup`,
      Object.is(same, cachedS / L) && Object.is(same, freshS / L),
      `${same * L} vs ${freshS}`
    );
    // Then something moves the car 4 m on and 1 m across before the physics locates it
    pos.x += 4;
    pos.z -= 1;
    const hint2 = c.progressHintS;
    const moved = locate(pos.x, pos.z);
    const want = locateInto(pos.x, pos.z, ref, hint2).s;
    check(
      `${id}: moved within the tick: a fresh lookup, not the stale distance`,
      Object.is(moved, want / L) && !Object.is(moved, cachedS / L),
      `${moved * L} vs fresh ${want}, stale ${cachedS}`
    );
    // The same point again with a hint centred elsewhere: what that hint finds, not the cache
    pos.x -= 4;
    pos.z += 1;
    c.autopilot(0.002);
    c.progressHintS = (cachedS + L / 2) % L;
    const farHint = c.progressHintS;
    const elsewhere = locate(pos.x, pos.z);
    check(
      `${id}: the same point with a hint centred elsewhere: a fresh lookup with that hint`,
      Object.is(elsewhere, locateInto(pos.x, pos.z, ref, farHint).s / L),
      `${elsewhere * L} vs ${ref.s}`
    );
  }

  // 5. Placing the car clears the cached point
  {
    const car = newCar(copyTrack(base), base, true);
    const c = inner(car);
    const cleared = () => Number.isNaN(c.tickProjX) && Number.isNaN(c.tickProjZ);
    car.teleportToDistance(L * 0.2, 60, 0);
    car.step(0.008, {});
    check(`${id}: after an AI step the cache holds a point`, !cleared());
    car.teleportToDistance(L * 0.5, 50, 0);
    check(`${id}: teleportToDistance clears it`, cleared());
    car.step(0.008, {});
    const smp = base.getSampleAtDistance(L * 0.7);
    car.restorePose({ x: smp.position.x, z: smp.position.z, yawRad: Math.atan2(smp.tangent.x, smp.tangent.z), speedMs: 40 });
    check(`${id}: restorePose clears it`, cleared());
    car.step(0.008, {});
    car.resetToStartGrid(false, 0);
    check(`${id}: resetToStartGrid clears it`, cleared());
    car.step(0.008, {});
    car.sMeters = L * 0.9;
    check(`${id}: the sMeters setter clears it`, cleared());
  }

  // 6. Manual driving: no cache, every locateProgress call one locateWorldPointInto and no sample built
  {
    const { track, counts } = countedTrack(base);
    const car = newCar(track, base, false);
    car.teleportToDistance(L * 0.25, 55, 0);
    for (let i = 0; i < 5; i++) car.step(0.004, { throttle: 0.8 });
    const c = inner(car);
    const own = c.vehicle.locateProgress!;
    let calls = 0;
    let other = 0;
    let lookups = 0;
    c.vehicle.locateProgress = (x, z) => {
      const before = { ...counts };
      const p = own(x, z);
      calls++;
      lookups += counts.locateInto - before.locateInto;
      other += counts.locate - before.locate + counts.project - before.project + counts.projectInto - before.projectInto;
      other += counts.sample - before.sample + counts.sampleInto - before.sampleInto;
      return p;
    };
    for (let i = 0; i < 250; i++) car.step(0.004, { throttle: 0.8 });
    check(
      `${id}: manual 1 s: each locateProgress call is one locateWorldPointInto, nothing else`,
      calls > 0 && lookups === calls && other === 0,
      `${calls} calls, ${lookups} locateWorldPointInto, ${other} other lookups`
    );
  }
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
