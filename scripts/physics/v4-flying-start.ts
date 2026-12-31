/**
 * A hot lap's hand-over on V4: the car put down where the page puts it (the TS car's start pose and speed,
 * simulator-car.ts `hotLapStartPoint` / `hotLapStartSpeedMs`) and driven for `--seconds` (5) by V4's AI driver on the
 * circuit's line. A start is bad when a tyre leaves the road and kerbs, or the car touches a barrier, in that time. `off m`: the
 * furthest any wheel got past the road or a kerb. `hands-off`: the same start with nobody steering for 1 s.
 *
 *   npx tsx scripts/physics/v4-flying-start.ts [--tracks a,b] [--cars lc26,amg-gt3] [--seconds 5] [--speed 0.9]
 *     [--from earlier.json] [--json out]
 *
 * `--speed` puts the car down at that share of the page's speed (to see whether a bad start is one of speed). `--from`
 * drives only the starts an earlier run's `--json` found bad. `off s`: how long any wheel was off; `all 4`: how long
 * every wheel was (a car that is gone, not one that ran wide over an edge).
 */
import { writeFileSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createGroundHit } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { POSE_FLAG } from '../../src/lib/sim/transport/abi';
import type { VehicleModelId } from '../../src/types/f1';
import { type Circuit, loadCircuit, type Pose, startOf, STEP_S, v4Revision, V4Car, wheelFootprint, wheelsOffRoad } from './lib/v4-headless';

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const index = JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string; type?: string; unlisted?: boolean }[];
const TRACKS = opt('tracks')?.split(',') ?? index.filter((t) => !t.unlisted && t.type !== 'hillclimb').map((t) => t.id);
const CARS = (opt('cars')?.split(',') ?? ['liana', 'amg-gt3', 'lc-lmdh', 'lc26', 'ka100']) as VehicleModelId[];
const SECONDS = Number(opt('seconds') ?? 5);
const SPEED_SHARE = Number(opt('speed') ?? 1);
const JSON_OUT = opt('json');
const BATCH = 8;

const spot = new THREE.Vector3();
const turn = new THREE.Quaternion();
const hit = createGroundHit();
/** How far (m) the worst wheel is past the road and kerbs, measured towards the centreline */
function farOffM(c: Circuit, wheels: readonly THREE.Vector3[], p: Pose): number {
  const mid = c.track.getSampleAtDistance(p.s).position;
  turn.set(p.qx, p.qy, p.qz, p.qw);
  let far = 0;
  for (const rel of wheels) {
    spot.copy(rel).applyQuaternion(turn);
    const x = spot.x + p.x;
    const z = spot.z + p.z;
    const len = Math.hypot(mid.x - x, mid.z - z);
    let d = 0;
    for (; d < len; d += 0.1) {
      if (c.ground.query(x + ((mid.x - x) * d) / len, z + ((mid.z - z) * d) / len, p.y + 1.5, hit) && (hit.surface === 'road' || hit.surface === 'kerb')) break;
    }
    far = Math.max(far, d);
  }
  return far;
}

async function main(): Promise<void> {
  console.log(`V4 physics revision ${await v4Revision()}`);
  const rows: object[] = [];
  let bad = 0;
  const FROM = opt('from');
  const again = FROM
    ? new Set((JSON.parse(readFileSync(FROM, 'utf8')) as { track: string; car: string; offAtS: number | null; wallAtS: number | null }[]).filter((r) => r.offAtS !== null || r.wallAtS !== null).map((r) => `${r.track} ${r.car}`))
    : null;
  for (const id of TRACKS) {
    if (again && !CARS.some((v) => again.has(`${id} ${v}`))) continue;
    const c = loadCircuit(id);
    if (!c) {
      console.log(`SKIP  ${id}: files not here`);
      continue;
    }
    for (const vehicle of CARS) {
      if (again && !again.has(`${id} ${vehicle}`)) continue;
      try {
        const { car: ts, start } = startOf(c, vehicle, true);
        const speed = start.speedMs * SPEED_SHARE;
        const wheels = wheelFootprint(ts);
        const line = ts.racingLineId ?? 'f1';
        const loose = await V4Car.create(vehicle, c, { ...start, speedMs: speed });
        let handsOff = 0;
        for (let h = 0; h < 1; h += BATCH * STEP_S) handsOff = Math.max(handsOff, wheelsOffRoad(c, wheels, loose.step(BATCH, { throttle: 1, brake: 0, steer: 0 })).off);
        loose.free();
        const car = await V4Car.create(vehicle, c, { ...start, speedMs: speed }, { driver: { skill: 1, aggression: 0.5 }, line, asPlayer: true });
        let offM = 0;
        let wallS = 0;
        let offAtS: number | null = null;
        let offMaxM = 0;
        let offS = 0;
        let allOffS = 0;
        let wallAtS: number | null = null;
        let minKmh = Infinity;
        let maxBrake = 0;
        let t = 0;
        let offSurface = '';
        for (let k = 0; t < SECONDS; k++) {
          const p = car.step(BATCH);
          t += BATCH * STEP_S;
          const { off, surface } = wheelsOffRoad(c, wheels, p);
          if (off > 0) offSurface = surface;
          if (off > offMaxM) offMaxM = off;
          if (off > 0) offS += BATCH * STEP_S;
          if (off > 0) offM = Math.max(offM, farOffM(c, wheels, p));
          wallS = p.wallS;
          if (off === wheels.length) allOffS += BATCH * STEP_S;
          if (off > 0 && offAtS === null) offAtS = t;
          if ((p.flags & POSE_FLAG.WALL_CONTACT) !== 0 && wallAtS === null) wallAtS = t;
          minKmh = Math.min(minKmh, p.speedKmh);
          maxBrake = Math.max(maxBrake, p.brake);
        }
        car.free();
        const isBad = offAtS !== null || wallAtS !== null || handsOff > 0;
        if (isBad) bad++;
        const row = { track: id, car: vehicle, startKmh: +(speed * 3.6).toFixed(0), startS: +(start.s - c.track.totalLengthM).toFixed(0), offAtS, wheelsOff: offMaxM, offS: +offS.toFixed(2), allOffS: +allOffS.toFixed(2), surface: offSurface, offM: +offM.toFixed(1), handsOff, wallAtS, wallS: +wallS.toFixed(2), minKmh: +minKmh.toFixed(0), maxBrake: +maxBrake.toFixed(2) };
        rows.push(row);
        console.log(
          `${isBad ? 'BAD ' : 'ok  '} ${id.padEnd(22)} ${vehicle.padEnd(10)} ${String(row.startKmh).padStart(3)} km/h at ${String(row.startS).padStart(5)} m  ` +
            (isBad ? `off ${offAtS?.toFixed(2) ?? '-'} s (${offMaxM} wheels, ${offSurface}, ${offS.toFixed(2)} s, all 4 ${allOffS.toFixed(2)} s, ${offM.toFixed(1)} m past)  hands-off ${handsOff}  wall ${wallAtS?.toFixed(2) ?? '-'} s  ` : '') +
            `min ${row.minKmh} km/h brake ${row.maxBrake}`
        );
      } catch (err) {
        console.log(`ERR   ${id} ${vehicle}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  console.log(`\n${bad} bad of ${rows.length} starts`);
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(rows, null, 1));
}

void main().then(() => process.exit(0));
