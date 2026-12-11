/**
 * How a car stops, coasts and corners on each surface off the track (src/lib/sim/track-surfaces.ts), on flat ground:
 * paved run-off nearly as the road, gravel and grass far less, gravel's plough drag in the range measured gravel beds
 * give, and easing off once a fast car skims over it.
 *
 *   npx tsx scripts/verify/verify-offtrack-surfaces.ts
 */
import * as THREE from 'three';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import type { TrackSurfaceKind } from '../../src/lib/sim/track-surfaces';
import { F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';

const DT = 1 / 120;
const G = 9.81;
const cars: [string, CarPhysicsConfig][] = [
  ['GT3', AMG_GT3_CONFIG as unknown as CarPhysicsConfig],
  ['F1', F12026_CAR_CONFIG as unknown as CarPhysicsConfig],
];
const surfaces: TrackSurfaceKind[] = ['road', 'runoff', 'gravel', 'grass'];
const make = (cfg: CarPhysicsConfig, s: TrackSurfaceKind) =>
  new VehiclePhysics({ ground: new FlatGroundQuery(0, s), config: cfg, airDensity: 1.18, ambientC: 25 });
const warm = (car: VehiclePhysics) => {
  for (const w of car.wheels) {
    w.brakeDisc.surfaceTempC = w.brakeDisc.coreTempC = 400;
  }
};

function brake(cfg: CarPhysicsConfig, s: TrackSurfaceKind, kmh: number): { dist: number; g: number } {
  const car = make(cfg, s);
  car.reset(0, 0, 0, kmh / 3.6);
  warm(car);
  for (let t = 0; t < 0.3; t += DT) car.step(DT, { throttle: 0, brake: 0, steer: 0 });
  const z0 = car.position.z;
  const v0 = car.speedMs;
  let pedal = 1;
  let prevSr = 0;
  let t = 0;
  for (; t < 30 && car.speedMs > 1; t += DT) {
    const sr = Math.min(...car.wheels.map((w) => w.slipRatio));
    // Predict slip ~17 ms (2 steps at 120 Hz) ahead across the 12–15 ms hydraulic brake lag so the synthetic
    // threshold driver stays damped on paved run-off instead of entering a lock-up limit cycle
    const srLead = sr + (sr - prevSr) * 2;
    prevSr = sr;
    pedal = THREE.MathUtils.clamp(pedal + (srLead < -0.12 ? -0.06 : 0.03), 0.05, 1);
    car.step(DT, { throttle: 0, brake: pedal, steer: 0 });
  }
  return { dist: Math.abs(car.position.z - z0), g: v0 / t / G };
}

function coast(cfg: CarPhysicsConfig, s: TrackSurfaceKind, kmh: number): number {
  const car = make(cfg, s);
  car.reset(0, 0, 0, kmh / 3.6);
  for (let t = 0; t < 0.3; t += DT) car.step(DT, { throttle: 0, brake: 0, steer: 0, clutch: 1 });
  const v0 = car.speedMs;
  for (let t = 0; t < 1.5; t += DT) car.step(DT, { throttle: 0, brake: 0, steer: 0, clutch: 1 });
  return (v0 - car.speedMs) / 1.5 / G;
}

function lateral(cfg: CarPhysicsConfig, s: TrackSurfaceKind, ms: number): number {
  const car = make(cfg, s);
  car.reset(0, 0, 0, ms);
  let best = 0;
  const drive = (c: VehiclePhysics, t: number): VehicleInputs => ({
    throttle: THREE.MathUtils.clamp(0.3 + (ms - c.speedMs) * 0.5, 0, 1),
    brake: 0,
    steer: Math.min(0.5, t / 6),
  });
  const lastPos = car.position.clone();
  let lastHeading = 0;
  for (let t = 0; t < 6; t += DT) {
    car.step(DT, drive(car, t));
    // lateral accel from the path: v * yaw rate
    const vel = car.position.clone().sub(lastPos).divideScalar(DT);
    lastPos.copy(car.position);
    const heading = Math.atan2(vel.x, vel.z);
    let d = heading - lastHeading;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    lastHeading = heading;
    if (t > 0.5) best = Math.max(best, Math.abs((vel.length() * d) / DT) / G);
  }
  return best;
}

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const f = (v: number, d = 2) => v.toFixed(d);

for (const [name, cfg] of cars) {
  console.log(`\n== ${name}`);
  console.log('surface  | brake 100: m / g | brake 200: m / g | coast 100 g | coast 200 g | lateral 30 m/s g');
  const r = {} as Record<TrackSurfaceKind, { b1: { dist: number; g: number }; b2: { dist: number; g: number }; c1: number; c2: number; l: number }>;
  for (const s of surfaces) {
    const b1 = brake(cfg, s, 100);
    const b2 = brake(cfg, s, 200);
    const c1 = coast(cfg, s, 100);
    const c2 = coast(cfg, s, 200);
    const l = lateral(cfg, s, 30);
    r[s] = { b1, b2, c1, c2, l };
    console.log(
      `${s.padEnd(8)} | ${b1.dist.toFixed(1).padStart(6)} / ${b1.g.toFixed(2)}  | ${b2.dist.toFixed(1).padStart(6)} / ${b2.g.toFixed(2)}  | ${c1.toFixed(2).padStart(10)} | ${c2.toFixed(2).padStart(10)} | ${l.toFixed(2).padStart(8)}`
    );
  }
  check(`${name}: on paved run-off it stops within 15 % of the road's distance from 100 km/h and 20 % from 200`,
    r.runoff.b1.dist < r.road.b1.dist * 1.15 && r.runoff.b2.dist < r.road.b2.dist * 1.2, `${f(r.runoff.b1.dist, 1)} vs ${f(r.road.b1.dist, 1)} m, ${f(r.runoff.b2.dist, 1)} vs ${f(r.road.b2.dist, 1)} m`);
  check(`${name}: and corners at over 85 % of the road's lateral g`, r.runoff.l > 0.85 * r.road.l, `${f(r.runoff.l)} vs ${f(r.road.l)} g`);
  check(`${name}: gravel corners at under 60 % of the road's, grass under 65 %`, r.gravel.l < 0.6 * r.road.l && r.grass.l < 0.65 * r.road.l, `${f(r.gravel.l)} / ${f(r.grass.l)} g`);
  check(`${name}: coasting into gravel at 100 km/h slows at 0.4-0.7 g`, r.gravel.c1 > 0.4 && r.gravel.c1 < 0.7, `${f(r.gravel.c1)} g`);
  check(`${name}: at 200 km/h it skims, about 0.6 g at most with the air's drag`, r.gravel.c2 > 0.3 && r.gravel.c2 < 0.75, `${f(r.gravel.c2)} g`);
  check(`${name}: braking hard in gravel stops at up to about 0.9 g from 100 km/h`, r.gravel.b1.g > 0.5 && r.gravel.b1.g < 1.0, `${f(r.gravel.b1.g)} g, ${f(r.gravel.b1.dist, 1)} m`);
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll off-track surface checks passed.');
process.exit(failures.length ? 1 : 0);
