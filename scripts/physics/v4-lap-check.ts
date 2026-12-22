/**
 * Honest V4 laps against the boards' lap check: for every car the game lists, a flying lap of a circuit and a run up a
 * hill climb driven by V4's AI driver at skill 1, timed by the page's lap clock and recorded by its lap recorder, then
 * given to `checkLap` (cloudflare/api/lap-check.ts) as the API gets it; and a full-throttle launch on a flat pad. Each
 * row says what the check answered and how close the lap's sustained acceleration comes to the car's cap
 * (lap-plausibility.ts). One car at a time, in this process.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-lap-check.ts [--cars lc26,amg-gt3] [--track okayama]
 *     [--hill borgloh] [--json out]
 */
import { writeFileSync } from 'node:fs';
import { checkLap } from '../../cloudflare/api/lap-check';
import { CARS } from '../../src/lib/cars/car-registry';
import { MAX_SUSTAINED_ACCEL_G, sustainedAccelG } from '../../src/lib/sim/lap-plausibility';
import { LapRecorder } from '../../src/lib/sim/lap-recorder';
import { LAP_SAMPLE_STRIDE, lapPhysicsVersion, type LapRecording } from '../../src/lib/sim/lap-types';
import { sectorStartsOf, V4LapClock } from '../../src/lib/sim/v4-lap-clock';
import type { CarTelemetry, VehicleModelId } from '../../src/types/f1';
import { type Circuit, loadCircuit, type Pose, startOf, STEP_S, V4Car } from './lib/v4-headless';

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const VEHICLES = (opt('cars')?.split(',') ?? [...new Set(CARS.map((c) => c.physics))]) as VehicleModelId[];
const TRACK = opt('track') ?? 'okayama';
const HILL = opt('hill') ?? 'borgloh';
const JSON_OUT = opt('json');
/** 500 Hz steps between two readings: about a frame */
const BATCH = 8;
/** Longest a run may take before it counts as not finished (s of the sim's clock) */
const MAX_RUN_S = 600;

/** One timed lap (or hill-climb run) as the page records it, or null when it never finished */
async function drive(vehicle: VehicleModelId, c: Circuit): Promise<{ rec: LapRecording; valid: boolean } | null> {
  const p2p = c.track.pointToPoint;
  const { car: ts, start } = startOf(c, vehicle, !p2p);
  const car = await V4Car.create(vehicle, c, start, { driver: { skill: 1, aggression: 0.5 }, line: ts.racingLineId ?? 'f1' });
  const sectors = sectorStartsOf(c.track.samples);
  const clock = new V4LapClock({ lapLengthM: c.track.totalLengthM, sectorStartsM: sectors, ...(p2p ? { pointToPoint: { finishS: p2p.finishS } } : {}) });
  const recorder = new LapRecorder({ trackLengthM: c.track.totalLengthM, turns: [], trackId: c.id, vehicle, driverName: 'Measure', driverCode: 'MSR' });
  const tel = { offTrack: false, runId: 0 } as unknown as CarTelemetry;
  try {
    for (let t = 0; t < MAX_RUN_S; t += BATCH * STEP_S) {
      const p = car.step(BATCH);
      clock.update(p.t, p.s);
      Object.assign(tel, {
        speedKmh: p.speedKmh,
        throttle: p.throttle,
        brake: p.brake,
        steering: p.steer,
        gear: p.gear,
        lapCount: clock.lapCount,
        currentLapTimeMs: clock.currentLapTimeMs,
        lastLapTimeMs: clock.lastLapTimeMs,
        sectorTimesMs: clock.sectorTimesMs,
        lapInvalid: clock.lapInvalid,
        lastLapValid: clock.lastLapValid,
        trackDistanceM: p.s,
      });
      const done = recorder.update({
        telemetry: tel,
        position: { x: p.x, y: p.y, z: p.z },
        quaternion: { x: p.qx, y: p.qy, z: p.qz, w: p.qw },
        conditions: {
          assists: 'pro', compound: 'soft', surface: 'dry', realism: 'full', physicsVersion: lapPhysicsVersion(vehicle, c.id),
          sim: 'v4', simRev: 1, autopilot: false,
        },
      });
      if (done) return { rec: done.recording, valid: done.summary.valid };
    }
    return null;
  } finally {
    car.free();
  }
}

/** Samples of a 20 s full-throttle launch on a flat pad, in the lap's row layout */
async function launch(vehicle: VehicleModelId): Promise<{ data: number[]; topKmh: number }> {
  const car = await V4Car.create(vehicle, null, { x: 0, y: 0.6, z: 0, yawRad: 0, speedMs: 0 });
  const data: number[] = [];
  let s = 0;
  let prev: Pose | null = null;
  let topKmh = 0;
  for (let k = 0; k <= 800; k++) {
    const p = car.step(25, { throttle: 1, brake: 0, steer: 0 });
    if (prev) s += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
    prev = p;
    topKmh = Math.max(topKmh, p.speedKmh);
    const row = [k * 25 * STEP_S, s, p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.speedKmh, 1, 0, 0, p.gear];
    if (row.length !== LAP_SAMPLE_STRIDE) throw new Error('the lap sample layout has changed');
    data.push(...row);
  }
  car.free();
  return { data, topKmh };
}

async function main(): Promise<void> {
  const circuits = [TRACK, HILL].map((id) => {
    const c = loadCircuit(id);
    if (!c) console.log(`SKIP  ${id}: files not here`);
    return c;
  });
  const rows: object[] = [];
  let refused = 0;
  for (const vehicle of VEHICLES) {
    const cap = MAX_SUSTAINED_ACCEL_G[vehicle];
    try {
      const l = await launch(vehicle);
      const g = sustainedAccelG(l.data);
      rows.push({ car: vehicle, run: 'launch', g: +g.toFixed(3), cap, topKmh: +l.topKmh.toFixed(0) });
      console.log(`${g > cap ? 'OVER' : 'ok  '}  ${vehicle.padEnd(28)} launch   ${g.toFixed(2)} g of ${cap}  top ${l.topKmh.toFixed(0)} km/h`);
    } catch (err) {
      console.log(`ERR   ${vehicle} launch: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const c of circuits) {
      if (!c) continue;
      try {
        const run = await drive(vehicle, c);
        if (!run) {
          console.log(`NONE  ${vehicle.padEnd(28)} ${c.id}: no lap in ${MAX_RUN_S} s`);
          rows.push({ car: vehicle, run: c.id, lapMs: null });
          continue;
        }
        const checked = checkLap(JSON.parse(JSON.stringify(run.rec)));
        const g = sustainedAccelG(run.rec.data);
        if (!checked.ok) refused++;
        rows.push({ car: vehicle, run: c.id, lapMs: run.rec.lapTimeMs, valid: run.valid, g: +g.toFixed(3), cap, error: checked.ok ? null : checked.error });
        console.log(
          `${checked.ok ? 'ok  ' : 'REFUSED'}  ${vehicle.padEnd(28)} ${c.id.padEnd(8)} ${(run.rec.lapTimeMs / 1000).toFixed(3).padStart(8)} s  ${g.toFixed(2)} g of ${cap}${run.valid ? '' : '  cut'}${checked.ok ? '' : `  ${checked.error}`}`
        );
      } catch (err) {
        console.log(`ERR   ${vehicle} ${c.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  console.log(`\n${refused} laps refused; ${VEHICLES.length} cars`);
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(rows, null, 1));
}

void main().then(() => process.exit(0));
