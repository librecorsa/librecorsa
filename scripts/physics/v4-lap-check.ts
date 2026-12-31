/**
 * Honest V4 laps against the boards' lap check: for every car the game lists, a flying lap of a circuit and a run up a
 * hill climb driven by V4's AI driver at skill 1, timed by the page's lap clock and recorded by its lap recorder, then
 * given to `checkLap` (cloudflare/api/lap-check.ts) as the API gets it; and a full-throttle launch on a flat pad. Each
 * row says what the check answered and how close the lap's sustained acceleration comes to the car's cap
 * (lap-plausibility.ts). One car at a time, in this process.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-lap-check.ts [--cars lc26,amg-gt3]
 *     [--tracks okayama,watkins_glen_short] [--hill borgloh] [--hill-cars lc26,amg-gt3] [--json out]
 *
 * A lap's row also gives V4's time beside the circuit's plan lap (the physics before V4), where it has one.
 *
 * `--pairs file --out rows.jsonl [--shard 1/4]`: the laps of a list of "circuit car" strings instead (a JSON array), one
 * row appended as each is driven; laps already in the file on this revision are not driven again. `--pairs all`: every
 * listed car on every circuit with a lap (no hill climb or free roam), the list the lap table is rebuilt from.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { checkLap } from '../../cloudflare/api/lap-check';
import { CARS } from '../../src/lib/cars/car-registry';
import { MAX_SUSTAINED_ACCEL_G, sustainedAccelG } from '../../src/lib/sim/lap-plausibility';
import { LapRecorder } from '../../src/lib/sim/lap-recorder';
import { LAP_SAMPLE_STRIDE, lapPhysicsVersion, type LapRecording } from '../../src/lib/sim/lap-types';
import { sectorStartsOf, V4LapClock } from '../../src/lib/sim/v4-lap-clock';
import { getActiveTrackMetadata } from '../../src/lib/track-data';
import type { CarTelemetry, VehicleModelId } from '../../src/types/f1';
import { type Circuit, loadCircuit, type Pose, startOf, STEP_S, v4Revision, V4Car, wheelFootprint, wheelsOffRoad } from './lib/v4-headless';
import { POSE_FLAG } from '../../src/lib/sim/transport/abi';
import { MAX_LAP_AVERAGE_KMH } from '../../src/lib/sim/lap-plausibility';
import { runStartBoxM } from '../../src/lib/sim/run-start';

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const VEHICLES = (opt('cars')?.split(',') ?? [...new Set(CARS.map((c) => c.physics))]) as VehicleModelId[];
const TRACKS = opt('tracks')?.split(',') ?? ['okayama'];
const HILL = opt('hill') ?? 'borgloh';
/** The cars that also run the hill (all without) */
const HILL_CARS = opt('hill-cars')?.split(',');
const JSON_OUT = opt('json');
/** 500 Hz steps between two readings: about a frame */
const BATCH = 8;
/** Longest a run may take before it counts as not finished (s of the sim's clock); longer on a circuit so long that a slow car's run-up and lap take more (the Nordschleife) */
const MAX_RUN_S = 600;
const SLOWEST_RUN_MS = 20;
const maxRunS = (c: Circuit) => Math.max(MAX_RUN_S, c.track.totalLengthM / SLOWEST_RUN_MS);

let revision = 0;

/** One timed lap (or hill-climb run) as the page records it, or null when it never finished */
async function drive(vehicle: VehicleModelId, c: Circuit): Promise<{ rec: LapRecording; valid: boolean; startOk: boolean; topKmh: number; offS: number; wallS: number; offAtM: number | null; wallAtM: number | null } | null> {
  const p2p = c.track.pointToPoint;
  const { car: ts, start } = startOf(c, vehicle, !p2p);
  const car = await V4Car.create(vehicle, c, start, { driver: { skill: 1, aggression: 0.5 }, line: ts.racingLineId ?? 'f1', asPlayer: true });
  const sectors = sectorStartsOf(c.track.samples);
  const clock = new V4LapClock({ lapLengthM: c.track.totalLengthM, sectorStartsM: sectors, ...(p2p ? { pointToPoint: { finishS: p2p.finishS, startBoxM: runStartBoxM(c.track) } } : {}) });
  const recorder = new LapRecorder({ trackLengthM: c.track.totalLengthM, turns: [], trackId: c.id, vehicle, driverName: 'Measure', driverCode: 'MSR' });
  const tel = { offTrack: false, runId: 0 } as unknown as CarTelemetry;
  const wheels = wheelFootprint(ts);
  // (the hand-over: never every wheel off the road and no barrier in the first 5 s)
  let startOk = true;
  let topKmh = 0;
  // The driver's own mistakes: a lap with time all four wheels off or against a barrier is no lap target
  let offS = 0;
  let wallS = 0;
  // Where each first happened (m round the lap)
  let offAtM: number | null = null;
  let wallAtM: number | null = null;
  try {
    for (let t = 0; t < maxRunS(c); t += BATCH * STEP_S) {
      const p = car.step(BATCH);
      // (with the speed: a hill climb's run counts only from a car at rest at its line)
      clock.update(p.t, p.s, p.speedKmh / 3.6);
      topKmh = Math.max(topKmh, p.speedKmh);
      const allOff = wheelsOffRoad(c, wheels, p).off === wheels.length;
      const onWall = (p.flags & POSE_FLAG.WALL_CONTACT) !== 0;
      if (allOff) offS += BATCH * STEP_S;
      if (onWall) wallS += BATCH * STEP_S;
      if (allOff) offAtM ??= Math.round(p.s);
      if (onWall) wallAtM ??= Math.round(p.s);
      if (t < 5 && startOk) startOk = !allOff && !onWall;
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
          sim: 'v4', simRev: revision, autopilot: false,
        },
      });
      if (done) return { rec: done.recording, valid: done.summary.valid, startOk, topKmh, offS, wallS, offAtM, wallAtM };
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

/** One pair's row for `--pairs` */
async function lapRow(vehicle: VehicleModelId, c: Circuit): Promise<object> {
  const run = await drive(vehicle, c);
  c.activate();
  const meta = getActiveTrackMetadata();
  const planS = meta.aiPlans?.[vehicle]?.ok ? meta.aiPlans[vehicle]!.physicsLapS : null;
  if (!run) return { revision, car: vehicle, track: c.id, lapMs: null, planS };
  const checked = checkLap(JSON.parse(JSON.stringify(run.rec)));
  const lengthM = c.track.pointToPoint?.finishS ?? c.track.totalLengthM;
  return {
    revision, car: vehicle, track: c.id, lapMs: run.rec.lapTimeMs, planS, valid: run.valid,
    avgKmh: +((lengthM / run.rec.lapTimeMs) * 3600).toFixed(1), topKmh: +run.topKmh.toFixed(0),
    g: +sustainedAccelG(run.rec.data).toFixed(3), samples: run.rec.data.length / LAP_SAMPLE_STRIDE,
    offS: +run.offS.toFixed(2), wallS: +run.wallS.toFixed(2), offAtM: run.offAtM, wallAtM: run.wallAtM, error: checked.ok ? null : checked.error,
  };
}

/** Every listed car's physics on every circuit that has a lap: what `--pairs all` drives */
function everyPair(): string[] {
  const index = JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string; type?: string }[];
  const vehicles = [...new Set(CARS.map((c) => c.physics))];
  return index.filter((t) => t.type !== 'hillclimb' && t.type !== 'freeroam').flatMap((t) => vehicles.map((v) => `${t.id} ${v}`)).sort();
}

async function pairs(file: string, out: string): Promise<void> {
  const [shard, shards] = (opt('shard') ?? '1/1').split('/').map(Number);
  const done = new Set(
    existsSync(out)
      ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.revision === revision).map((r) => `${r.track} ${r.car}`)
      : []
  );
  const listed = file === 'all' ? everyPair() : (JSON.parse(readFileSync(file, 'utf8')) as string[]);
  const all = listed.filter((_, i) => i % shards === shard - 1).filter((p) => !done.has(p));
  let circuit: Circuit | null = null;
  let loaded = '';
  for (const [i, pair] of all.entries()) {
    const [track, vehicle] = pair.split(' ') as [string, VehicleModelId];
    if (track !== loaded) {
      circuit = loadCircuit(track);
      loaded = track;
    }
    let row: object;
    try {
      row = circuit ? await lapRow(vehicle, circuit) : { revision, car: vehicle, track, skipped: 'files not here' };
    } catch (err) {
      row = { revision, car: vehicle, track, failed: err instanceof Error ? err.message : String(err) };
    }
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    console.log(`${i + 1}/${all.length} ${JSON.stringify(row)}`);
  }
}

async function main(): Promise<void> {
  revision = await v4Revision();
  const list = opt('pairs');
  if (list) return pairs(list, opt('out')!);
  console.log(`V4 physics revision ${revision}; average-speed cap ${MAX_LAP_AVERAGE_KMH} km/h`);
  const circuits = [...TRACKS, HILL].map((id) => {
    const c = loadCircuit(id);
    if (!c) console.log(`SKIP  ${id}: files not here`);
    return c;
  });
  const rows: object[] = [];
  let refused = 0;
  for (const vehicle of VEHICLES) {
    if (JSON_OUT && rows.length) writeFileSync(JSON_OUT, JSON.stringify(rows, null, 1));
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
      if (!c || (c.id === HILL && HILL_CARS && !HILL_CARS.includes(vehicle))) continue;
      try {
        const run = await drive(vehicle, c);
        if (!run) {
          console.log(`NONE  ${vehicle.padEnd(28)} ${c.id}: no lap in ${maxRunS(c).toFixed(0)} s`);
          rows.push({ car: vehicle, run: c.id, lapMs: null });
          continue;
        }
        const checked = checkLap(JSON.parse(JSON.stringify(run.rec)));
        const g = sustainedAccelG(run.rec.data);
        c.activate();
        const planS = getActiveTrackMetadata().aiPlans?.[vehicle]?.physicsLapS ?? null;
        if (!checked.ok) refused++;
        const avgKmh = ((c.track.pointToPoint?.finishS ?? c.track.totalLengthM) / run.rec.lapTimeMs) * 3600;
        rows.push({ revision, car: vehicle, run: c.id, lapMs: run.rec.lapTimeMs, planS, avgKmh: +avgKmh.toFixed(0), topKmh: +run.topKmh.toFixed(0), startOk: run.startOk, valid: run.valid, g: +g.toFixed(3), cap, error: checked.ok ? null : checked.error });
        console.log(
          `${checked.ok ? 'ok  ' : 'REFUSED'}  ${vehicle.padEnd(28)} ${c.id.padEnd(18)} ${(run.rec.lapTimeMs / 1000).toFixed(3).padStart(8)} s  ${g.toFixed(2)} g of ${cap}${planS ? `  plan ${planS.toFixed(1)} s` : ''}  avg ${avgKmh.toFixed(0)} top ${run.topKmh.toFixed(0)}  start ${run.startOk ? 'ok' : 'BAD'}${run.valid ? '' : '  cut'}${checked.ok ? '' : `  ${checked.error}`}`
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
