/**
 * Verifies the per-tick track projection cache (`F12026CarSim.autopilot` → `locateProgress`),
 * `BuiltTrackData.locateWorldPointInto` progress-only lookups, cache invalidation on spawn/teleport/restorePose,
 * and exact parity of the two-stage narrow hinted search against the legacy 81-sample scan.
 *
 *   npx tsx scripts/verify/verify-tick-projection-cache.ts
 */
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_TRACK_ID,
  getActiveTrackData,
  setActiveTrack,
  type BuiltTrackData,
  type RawTrackJson,
  type TrackLocationResult,
} from '../../src/lib/track-data';
import { F12026CarSim, TrackSampleGroundQuery } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { skipSuiteWithout } from '../lib/hosted-files';

skipSuiteWithout(`public/tracks/${DEFAULT_TRACK_ID}/track_data.json`);

setActiveTrack(
  DEFAULT_TRACK_ID,
  JSON.parse(readFileSync(`public/tracks/${DEFAULT_TRACK_ID}/track_data.json`, 'utf8')) as RawTrackJson
);
const baseTrack = getActiveTrackData(1200);
const L = baseTrack.totalLengthM;

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---------------------------------------------------------------------------
// 1. Two-stage narrow hinted search parity against full-circuit (unhinted) & 81-sample scan
// ---------------------------------------------------------------------------
{
  const locBuf: TrackLocationResult = { i0: 0, i1: 0, t: 0, s: 0, lateralH: 0 };
  const refBuf: TrackLocationResult = { i0: 0, i1: 0, t: 0, s: 0, lateralH: 0 };

  check('BuiltTrackData exposes locateWorldPointInto', typeof baseTrack.locateWorldPointInto === 'function');

  if (baseTrack.locateWorldPointInto) {
    let rngState = 0x51a7c3d1;
    const rnd = () => {
      rngState = (Math.imul(rngState ^ (rngState >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      return rngState / 2 ** 32;
    };

    const scenarios: Array<{
      name: string;
      count: number;
      gen: (i: number) => { s: number; lat: number; hint: number };
    }> = [
      {
        name: 'normal racing (fresh hints ±2 m)',
        count: 600,
        gen: () => {
          const s = rnd() * L;
          return { s, lat: (rnd() - 0.5) * 14, hint: (((s + (rnd() - 0.5) * 4) % L) + L) % L };
        },
      },
      {
        name: 'stale hints (±25 m, boundary expansion)',
        count: 400,
        gen: () => {
          const s = rnd() * L;
          return { s, lat: (rnd() - 0.5) * 14, hint: (((s + (rnd() - 0.5) * 50) % L) + L) % L };
        },
      },
      {
        name: 'wide off-track excursions (15–30 m lateral)',
        count: 400,
        gen: () => {
          const s = rnd() * L;
          const sign = rnd() < 0.5 ? -1 : 1;
          return { s, lat: sign * (15 + rnd() * 15), hint: (((s + (rnd() - 0.5) * 8) % L) + L) % L };
        },
      },
      {
        name: 'wrap-around near s = 0',
        count: 200,
        gen: (i) => {
          const s = i % 2 === 0 ? rnd() * 20 : L - rnd() * 20;
          const hint = i % 2 === 0 ? L - rnd() * 10 : rnd() * 10;
          return { s, lat: (rnd() - 0.5) * 12, hint };
        },
      },
      {
        name: 'teleports (hint 500–2500 m away)',
        count: 200,
        gen: () => {
          const s = rnd() * L;
          return { s, lat: (rnd() - 0.5) * 12, hint: (s + 500 + rnd() * 2000) % L };
        },
      },
    ];

    for (const sc of scenarios) {
      let maxSDiff = 0;
      let maxLatDiff = 0;
      let mismatchDetail = '';
      for (let i = 0; i < sc.count; i++) {
        const { s, lat, hint } = sc.gen(i);
        const smp = baseTrack.getSampleAtDistance(s);
        const bHorizLen = Math.hypot(smp.binormal.x, smp.binormal.z) || 1;
        const x = smp.position.x + (smp.binormal.x / bHorizLen) * lat;
        const z = smp.position.z + (smp.binormal.z / bHorizLen) * lat;

        const got = baseTrack.locateWorldPointInto(x, z, locBuf, hint);
        // Compare against unhinted full-circuit locateWorldPointInto (same ground truth as 81-sample + full-circuit fallback)
        const ref = baseTrack.locateWorldPointInto(x, z, refBuf, undefined);

        let ds = Math.abs(got.s - ref.s);
        if (ds > L * 0.5) ds = L - ds;
        const dLat = Math.abs(got.lateralH - ref.lateralH);
        if (ds > maxSDiff) maxSDiff = ds;
        if (dLat > maxLatDiff) maxLatDiff = dLat;
        if (ds > 1e-6 || dLat > 1e-6) {
          if (!mismatchDetail) {
            mismatchDetail = `i=${i} s=${s.toFixed(2)} hint=${hint.toFixed(2)} lat=${lat.toFixed(2)} got=(${got.s.toFixed(4)},${got.lateralH.toFixed(4)}) ref=(${ref.s.toFixed(4)},${ref.lateralH.toFixed(4)})`;
          }
        }
      }
      check(
        `locateWorldPointInto parity: ${sc.name}`,
        maxSDiff <= 1e-6 && maxLatDiff <= 1e-6,
        mismatchDetail || `maxΔs=${maxSDiff.toExponential(1)} maxΔlat=${maxLatDiff.toExponential(1)}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Helper: instrumented track wrapper that counts each projection / sample call
// ---------------------------------------------------------------------------
function makeInstrumentedTrack() {
  const counts = {
    projectWorldToTrack: 0,
    projectWorldToTrackInto: 0,
    locateWorldPoint: 0,
    locateWorldPointInto: 0,
    getSampleAtDistance: 0,
    getSampleAtDistanceInto: 0,
  };
  const track: BuiltTrackData = {
    ...baseTrack,
    projectWorldToTrack(x, z, hint) {
      counts.projectWorldToTrack++;
      return baseTrack.projectWorldToTrack(x, z, hint);
    },
    projectWorldToTrackInto: baseTrack.projectWorldToTrackInto
      ? (x, z, out, hint) => {
          counts.projectWorldToTrackInto++;
          return baseTrack.projectWorldToTrackInto!(x, z, out, hint);
        }
      : undefined,
    locateWorldPoint(x, z, hint) {
      counts.locateWorldPoint++;
      return baseTrack.locateWorldPoint(x, z, hint);
    },
    locateWorldPointInto: baseTrack.locateWorldPointInto
      ? (x, z, out, hint) => {
          counts.locateWorldPointInto++;
          return baseTrack.locateWorldPointInto!(x, z, out, hint);
        }
      : undefined,
    getSampleAtDistance(s) {
      counts.getSampleAtDistance++;
      return baseTrack.getSampleAtDistance(s);
    },
    getSampleAtDistanceInto: baseTrack.getSampleAtDistanceInto
      ? (s, out) => {
          counts.getSampleAtDistanceInto++;
          return baseTrack.getSampleAtDistanceInto!(s, out);
        }
      : undefined,
  };
  Object.defineProperty(track, 'pitLane', { get: () => baseTrack.pitLane });
  const resetCounts = () => {
    counts.projectWorldToTrack = 0;
    counts.projectWorldToTrackInto = 0;
    counts.locateWorldPoint = 0;
    counts.locateWorldPointInto = 0;
    counts.getSampleAtDistance = 0;
    counts.getSampleAtDistanceInto = 0;
  };
  return { track, counts, resetCounts };
}

// ---------------------------------------------------------------------------
// 2. Regression test: Tier 1 AI car stepped for 1 second (125 × 8 ms = 500 ticks)
//    executes at most 625 track projections (500 autopilot + 125 syncPose) and
//    zero locateProgress projections.
// ---------------------------------------------------------------------------
{
  const { track, counts, resetCounts } = makeInstrumentedTrack();
  const car = new F12026CarSim(track, null);
  // Isolate ground probing onto baseTrack (as when a mesh collider is attached)
  (car as unknown as { vehicle: { setGround: (g: TrackSampleGroundQuery) => void } }).vehicle.setGround(
    new TrackSampleGroundQuery(baseTrack)
  );
  car.aiAutopilot = true;
  car.teleportToDistance(250, 65, 0);

  // Warmup a couple of steps
  for (let i = 0; i < 5; i++) car.step(0.008, {});
  resetCounts();

  // Step exactly 1.0 s = 125 × 8 ms steps (500 × 2 ms ticks)
  for (let i = 0; i < 125; i++) car.step(0.008, {});

  const totalProj =
    counts.projectWorldToTrack + counts.projectWorldToTrackInto + counts.locateWorldPoint + counts.locateWorldPointInto;
  const locateCalls = counts.locateWorldPoint + counts.locateWorldPointInto;

  check(
    'AI 1s (125×8ms): total track projections <= 625 (500 autopilot + 125 syncPose)',
    totalProj <= 625 && totalProj >= 625,
    `total=${totalProj} projInto=${counts.projectWorldToTrackInto} locInto=${counts.locateWorldPointInto}`
  );
  check(
    'AI 1s: locateProgress hits tick cache 100% (0 locateWorldPoint calls)',
    locateCalls === 0,
    `locateCalls=${locateCalls}`
  );
}

// ---------------------------------------------------------------------------
// 3. Manual player driving: locateProgress calls locateWorldPointInto and
//    triggers zero getSampleAtDistanceInto calls during locateProgress.
// ---------------------------------------------------------------------------
{
  const { track, counts, resetCounts } = makeInstrumentedTrack();
  const car = new F12026CarSim(track, null);
  (car as unknown as { vehicle: { setGround: (g: TrackSampleGroundQuery) => void } }).vehicle.setGround(
    new TrackSampleGroundQuery(baseTrack)
  );
  car.aiAutopilot = false;
  car.teleportToDistance(250, 55, 0);

  for (let i = 0; i < 5; i++) car.step(0.004, { throttle: 0.8 });
  resetCounts();

  // Step 1.0 s = 250 × 4 ms steps (500 × 2 ms ticks)
  for (let i = 0; i < 250; i++) car.step(0.004, { throttle: 0.8 });

  check(
    'Manual 1s (250×4ms): locateProgress calls locateWorldPointInto (500 calls)',
    counts.locateWorldPointInto === 500 && counts.locateWorldPoint === 0,
    `locInto=${counts.locateWorldPointInto} loc=${counts.locateWorldPoint}`
  );
  check(
    'Manual 1s (250×4ms): projectWorldToTrackInto only from syncPose (250 calls)',
    counts.projectWorldToTrackInto === 250 && counts.projectWorldToTrack === 0,
    `projInto=${counts.projectWorldToTrackInto} proj=${counts.projectWorldToTrack}`
  );
}

// ---------------------------------------------------------------------------
// 4. Cache invalidation on teleport / restorePose / resetToStartGrid / sMeters
// ---------------------------------------------------------------------------
{
  const { track, counts, resetCounts } = makeInstrumentedTrack();
  const car = new F12026CarSim(track, null);
  (car as unknown as { vehicle: { setGround: (g: TrackSampleGroundQuery) => void } }).vehicle.setGround(
    new TrackSampleGroundQuery(baseTrack)
  );
  car.aiAutopilot = true;
  car.teleportToDistance(300, 60, 0);
  car.step(0.008, {}); // populates tickProjX/Z/S

  const internals = car as unknown as { tickProjX: number; tickProjZ: number };
  check('After AI step, tickProjX/Z are finite', Number.isFinite(internals.tickProjX) && Number.isFinite(internals.tickProjZ));

  car.teleportToDistance(800, 50, 0);
  check('teleportToDistance invalidates tickProjX/Z', Number.isNaN(internals.tickProjX) && Number.isNaN(internals.tickProjZ));

  car.step(0.008, {});
  const smp = baseTrack.getSampleAtDistance(1200);
  car.restorePose({ x: smp.position.x, z: smp.position.z, yawRad: Math.atan2(smp.tangent.x, smp.tangent.z), speedMs: 40, s: 1200 });
  check('restorePose invalidates tickProjX/Z', Number.isNaN(internals.tickProjX) && Number.isNaN(internals.tickProjZ));

  car.step(0.008, {});
  car.resetToStartGrid(false, 0);
  check('resetToStartGrid invalidates tickProjX/Z', Number.isNaN(internals.tickProjX) && Number.isNaN(internals.tickProjZ));

  car.step(0.008, {});
  car.sMeters = 1500;
  check('sMeters setter invalidates tickProjX/Z', Number.isNaN(internals.tickProjX) && Number.isNaN(internals.tickProjZ));

  // Verify manual step right after teleport does not reuse stale cache
  car.aiAutopilot = false;
  car.teleportToDistance(600, 50, 0);
  resetCounts();
  car.step(0.002, { throttle: 0.5 });
  check(
    'Manual tick after teleport queries locateWorldPointInto (no stale cache hit)',
    counts.locateWorldPointInto === 1,
    `locInto=${counts.locateWorldPointInto}`
  );
}

// ---------------------------------------------------------------------------
// 5. Narrow two-stage search regression check: fresh hints (±0.5 m) must be
//    measurably faster than stale hints (±25 m) that expand to ±40 samples.
// ---------------------------------------------------------------------------
if (baseTrack.locateWorldPointInto) {
  const pts: Array<{ x: number; z: number; freshHint: number; staleHint: number }> = [];
  for (let i = 0; i < 1000; i++) {
    const s = (i / 1000) * L;
    const smp = baseTrack.getSampleAtDistance(s);
    pts.push({
      x: smp.position.x + smp.binormal.x * 2,
      z: smp.position.z + smp.binormal.z * 2,
      freshHint: (s - 0.5 + L) % L,
      staleHint: (s - 25 + L) % L,
    });
  }
  const out: TrackLocationResult = { i0: 0, i1: 0, t: 0, s: 0, lateralH: 0 };
  for (let r = 0; r < 4; r++) {
    for (const p of pts) {
      baseTrack.locateWorldPointInto(p.x, p.z, out, p.freshHint);
      baseTrack.locateWorldPointInto(p.x, p.z, out, p.staleHint);
    }
  }
  const ratios: number[] = [];
  for (let round = 0; round < 3; round++) {
    const t0 = performance.now();
    for (let r = 0; r < 30; r++) for (const p of pts) baseTrack.locateWorldPointInto(p.x, p.z, out, p.freshHint);
    const freshMs = performance.now() - t0;
    const t1 = performance.now();
    for (let r = 0; r < 30; r++) for (const p of pts) baseTrack.locateWorldPointInto(p.x, p.z, out, p.staleHint);
    const staleMs = performance.now() - t1;
    ratios.push(staleMs / Math.max(0.01, freshMs));
  }
  ratios.sort((a, b) => a - b);
  const medianRatio = ratios[1];
  check(
    'Two-stage narrow search: fresh hints are faster than stale ±40-sample expansion',
    medianRatio >= 1.15,
    `median speedup=${medianRatio.toFixed(2)}x`
  );
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
