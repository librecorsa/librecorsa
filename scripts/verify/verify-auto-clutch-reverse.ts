/**
 * Headless checks that an auto clutch never leaves its engine stopped after the car is thrown backwards
 * (`VehiclePhysics.solveDrivetrain`): the wheels turning against the gear at speed used to hold the clutch shut on
 * the throttle, drag the engine to 0 rpm and leave it there, so the car sat still on full throttle for good (the
 * stall controller only runs with a manual clutch). Players met it as a car that would not move after a spin or a
 * crash, with no damage and no stall shown.
 *
 *   npx tsx scripts/verify/verify-auto-clutch-reverse.ts
 *
 * Each car on a flat pad, auto clutch and auto gearbox, sent backwards in first gear at speed, the throttle
 * floored (and, in a second run, coasting first, then floored): the engine is still running, and the car drives
 * forward again. Floored means floored through traction control, as players run it: the bare model has none, and with
 * the pedal flat the clutch is shut and the car in first, but the driven wheels spin at 110-160 km/h and the car turns
 * circles at walking pace (measured: gear 1, engagement 1, on the limiter). The stand-in here lifts while the fastest
 * wheel runs more than 15 % (and 2 m/s) over the car's speed.
 */
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { FERRARI_488_GTE_CONFIG } from '../../src/lib/sim/gt3/Ferrari488GteConfig';
import { LC26_CAR_CONFIG } from '../../src/lib/sim/f12026-car/Lc26Config';
import { NISSAN_R32_CONFIG } from '../../src/lib/sim/classic/NissanR32Config';
import { SUZUKI_LIANA_CONFIG } from '../../src/lib/sim/road/SuzukiLianaConfig';
import { LC_LMDH_CONFIG } from '../../src/lib/sim/proto/LcLmdhConfig';
import { VANWALL_680_CONFIG } from '../../src/lib/sim/proto/Vanwall680Config';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 120;
const flat = new FlatGroundQuery(0);

const CARS: readonly (readonly [string, CarPhysicsConfig])[] = [
  ['Ferrari 488 GTE', FERRARI_488_GTE_CONFIG as unknown as CarPhysicsConfig],
  ['LC26', LC26_CAR_CONFIG as unknown as CarPhysicsConfig],
  ['LC-LMDH', LC_LMDH_CONFIG as unknown as CarPhysicsConfig],
  ['Vanwall 680', VANWALL_680_CONFIG as unknown as CarPhysicsConfig],
  ['Skyline GT-R R32', NISSAN_R32_CONFIG as unknown as CarPhysicsConfig],
  ['Suzuki Liana', SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig],
];

/** Backwards at `kmh` in first gear; `coastS` seconds off the throttle first, then floored to the end of `seconds`
 * (30: the 106 hp Liana takes 17 s on a slipping clutch to stop rolling backwards from 108 km/h) */
function thrownBackwards(cfg: CarPhysicsConfig, kmh: number, coastS: number, seconds = 30) {
  const car = new VehiclePhysics({ ground: flat, config: cfg, airDensity: 1.225 });
  // Rolling forward at the speed, settled for a moment, then the car's velocity and its wheels turned round: the
  // state a spin or a hit leaves it in (a reset takes no backward speed)
  car.reset(0, 0, 0, kmh / 3.6);
  for (let t = 0; t < 0.5; t += DT) car.step(DT, { throttle: 0.3, brake: 0, steer: 0 });
  // The car's nose in its own frame, to tell driving forward again (whichever way it has spun round to face) from
  // still sliding backwards
  const nose = car.velocity.clone().setY(0).normalize().applyQuaternion(car.quaternion.clone().invert());
  car.velocity.multiplyScalar(-1);
  for (const w of car.wheels) w.omega = -w.omega;
  car.gear = 1;
  let rpmMin = Infinity;
  for (let t = 0; t < seconds; t += DT) {
    // Wheel speed against the car's own, along the way the wheels turn: forward spin only once the car is no longer
    // sliding backwards faster than the wheels turn
    const v = car.velocity.length();
    let spin = 0;
    for (const w of car.wheels) spin = Math.max(spin, w.omega * w.rollingRadius);
    const slipping = spin > Math.max(v * 1.15, v + 2);
    car.step(DT, { throttle: t >= coastS ? (slipping ? 0.1 : 1) : 0, brake: 0, steer: 0 });
    if (t > 0.5) rpmMin = Math.min(rpmMin, car.rpm);
  }
  const fwd = car.velocity.dot(nose.applyQuaternion(car.quaternion)) * 3.6;
  return { rpm: car.rpm, rpmMin, kmh: fwd };
}

for (const [name, cfg] of CARS) {
  console.log(`\n== ${name}`);
  const idle = cfg.engine.idleRpm;
  for (const [label, kmh, coast] of [['backwards at 120 km/h, floored', 120, 0], ['backwards at 60 km/h, floored', 60, 0], ['backwards at 120 km/h, coasting 3 s then floored', 120, 3]] as const) {
    const r = thrownBackwards(cfg, kmh, coast);
    const detail = `${r.rpm.toFixed(0)} rpm at the end (lowest ${r.rpmMin.toFixed(0)}, idle ${idle}), ${r.kmh.toFixed(0)} km/h`;
    check(`${label}: the engine is running at the end`, r.rpm >= idle * 0.9, detail);
    check(`${label}: the car drives again`, r.kmh > 80, detail);
  }
}

if (failures.length) {
  console.error(`\n${failures.length} auto clutch check(s) failed`);
  process.exit(1);
}
console.log('\nAll auto clutch reverse checks passed.');
