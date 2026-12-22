/**
 * A hot lap's hand-over on V4: the car put down where the page puts it (the TS car's start pose and speed,
 * simulator-car.ts `hotLapStartPoint` / `hotLapStartSpeedMs`) and driven for `--seconds` (5) by V4's AI driver on the
 * circuit's line. A start is bad when a tyre leaves the road and kerbs, or the car touches a barrier, in that time.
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
import { loadCircuit, startOf, STEP_S, V4Car } from './lib/v4-headless';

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
const ASPHALT = new Set(['road', 'kerb']);
const BATCH = 8;

async function main(): Promise<void> {
  const rows: object[] = [];
  const hit = createGroundHit();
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
        // The TS car's own wheel places, the footprint the start was checked with
        const wheels = ts.wheels.map((w) => {
          const rel = new THREE.Vector3(w.worldPos.x, w.worldPos.y, w.worldPos.z).sub(ts.worldPosition).applyQuaternion(new THREE.Quaternion().copy(ts.worldQuaternion).invert());
          return rel;
        });
        const line = ts.racingLineId ?? 'f1';
        const car = await V4Car.create(vehicle, c, { ...start, speedMs: speed }, { driver: { skill: 1, aggression: 0.5 }, line });
        let offAtS: number | null = null;
        let offMaxM = 0;
        let offS = 0;
        let allOffS = 0;
        let wallAtS: number | null = null;
        let minKmh = Infinity;
        let maxBrake = 0;
        let t = 0;
        const q = new THREE.Quaternion();
        const at = new THREE.Vector3();
        let offSurface = '';
        for (let k = 0; t < SECONDS; k++) {
          const p = car.step(BATCH);
          t += BATCH * STEP_S;
          q.set(p.qx, p.qy, p.qz, p.qw);
          let off = 0;
          for (const rel of wheels) {
            at.copy(rel).applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z));
            if (!c.ground.query(at.x, at.z, p.y + 1.5, hit) || !ASPHALT.has(hit.surface)) {
              off++;
              offSurface = hit.surface ?? 'none';
            }
          }
          if (off > offMaxM) offMaxM = off;
          if (off > 0) offS += BATCH * STEP_S;
          if (off === wheels.length) allOffS += BATCH * STEP_S;
          if (off > 0 && offAtS === null) offAtS = t;
          if ((p.flags & POSE_FLAG.WALL_CONTACT) !== 0 && wallAtS === null) wallAtS = t;
          minKmh = Math.min(minKmh, p.speedKmh);
          maxBrake = Math.max(maxBrake, p.brake);
        }
        car.free();
        const isBad = offAtS !== null || wallAtS !== null;
        if (isBad) bad++;
        const row = { track: id, car: vehicle, startKmh: +(speed * 3.6).toFixed(0), startS: +(start.s - c.track.totalLengthM).toFixed(0), offAtS, wheelsOff: offMaxM, offS: +offS.toFixed(2), allOffS: +allOffS.toFixed(2), surface: offSurface, wallAtS, minKmh: +minKmh.toFixed(0), maxBrake: +maxBrake.toFixed(2) };
        rows.push(row);
        console.log(
          `${isBad ? 'BAD ' : 'ok  '} ${id.padEnd(22)} ${vehicle.padEnd(10)} ${String(row.startKmh).padStart(3)} km/h at ${String(row.startS).padStart(5)} m  ` +
            (isBad ? `off ${offAtS?.toFixed(2) ?? '-'} s (${offMaxM} wheels, ${offSurface}, ${offS.toFixed(2)} s, all 4 ${allOffS.toFixed(2)} s)  wall ${wallAtS?.toFixed(2) ?? '-'} s  ` : '') +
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
