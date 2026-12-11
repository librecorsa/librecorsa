/**
 * Headless checks for the KA100 Senior kart (`src/lib/sim/kart`): the f12026-car vehicle model on the physics of
 * ohyeah2389's kart mod, with no springs, a solid rear axle and the kingpins lifting the body as they turn.
 *
 *   npx tsx scripts/verify/verify-kart-ka100.ts
 *
 * At rest, steering lift, launch and top speed, braking on the rear axle alone, and a driver holding a yaw rate
 * through slow and quick corners on flat ground. The ranges are a sprint kart's (≈ 100 km/h on a KA100's gearing,
 * 1–2 g in a corner on three wheels), not tuned to these numbers.
 */
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { KA100_KART_CONFIG } from '../../src/lib/sim/kart/Ka100Config';
import { KA100_KART_PROFILE_CAR } from '../../src/lib/sim/kart/Ka100Sim';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(56)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const DT = 1 / 500;
const flat = new FlatGroundQuery(0);
const C = KA100_KART_CONFIG as unknown as CarPhysicsConfig;

const makeCar = (mod?: (c: CarPhysicsConfig) => void) => {
  const c = structuredClone(C);
  mod?.(c);
  return new VehiclePhysics({ ground: flat, config: c, airDensity: 1.225 });
};
const run = (car: VehiclePhysics, seconds: number, drive: (t: number) => VehicleInputs) => {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(t));
};
const hold = (car: VehiclePhysics, vMs: number) => Math.max(0, Math.min(1, (vMs - car.velocity.length()) * 2 + 0.5));
/** Sideslip of the body (deg) */
const sideslipDeg = (car: VehiclePhysics) => {
  const lv = car.velocity.clone().applyQuaternion(car.quaternion.clone().invert());
  return (Math.atan2(lv.x, lv.z) * 180) / Math.PI;
};

console.log('\n== At rest');
{
  const car = makeCar();
  car.reset(0, 0, 0);
  run(car, 2, () => ({ throttle: 0, brake: 0, steer: 0 }));
  const fz = car.wheels.map((w) => w.fz);
  const total = fz.reduce((a, b) => a + b, 0);
  check('Carries its 161 kg', Math.abs(total / 9.81 - 161) < 2, `${fmt(total / 9.81, 1)} kg`);
  const front = (fz[0] + fz[1]) / total;
  // 43 % of the kart on the front, as the mod's CG_LOCATION puts it, the hubs (5 kg front, 20 kg rear) included
  check('Front axle carries ≈ 43 % of the weight', Math.abs(front - 0.43) < 0.01, `${fmt(front * 100, 1)} %`);
}

console.log('\n== Steering lift (rolling at walking pace, full lock)');
{
  const lockLoads = (jack: boolean) => {
    const car = makeCar((c) => (c.suspensions.front.steerJacking = jack));
    car.reset(0, 0, 0, 0.5);
    run(car, 3, (t) => ({ throttle: 0, brake: 0, steer: Math.min(1, t / 1.5) }));
    return car.wheels.map((w) => w.fz);
  };
  const off = lockLoads(false);
  const on = lockLoads(true);
  // Steering right: the right front (inside) drops and loads, the diagonal (left rear) with it; the left front and the
  // right rear unload
  check('Inside front loads up on the lift', on[1] > off[1] + 150, `RF ${fmt(off[1], 0)} → ${fmt(on[1], 0)} N`);
  check('Inside rear unloads on the lift', on[3] < off[3] - 150, `RR ${fmt(off[3], 0)} → ${fmt(on[3], 0)} N`);
  check('Without the lift the corners barely change', Math.max(...off.map((f, i) => Math.abs(f - [340, 340, 450, 450][i]))) < 60, off.map((f) => fmt(f, 0)).join(' / '));
}

console.log('\n== Launch and top speed');
{
  const car = makeCar();
  car.reset(0, 0, 0);
  run(car, 1, () => ({ throttle: 0, brake: 0, steer: 0 }));
  let t60 = NaN;
  let vMax = 0;
  for (let t = 0; t < 40; t += DT) {
    car.step(DT, { throttle: 1, brake: 0, steer: 0 });
    const v = car.velocity.length() * 3.6;
    if (v >= 60 && Number.isNaN(t60)) t60 = t;
    vMax = Math.max(vMax, v);
  }
  check('0–60 km/h in 5–8 s off the clutch', t60 > 5 && t60 < 8, `${fmt(t60)} s`);
  check('≈ 99 km/h on the 16 000 rpm limiter', Math.abs(vMax - 99) < 3 && car.rpm > 15500, `${fmt(vMax, 1)} km/h at ${fmt(car.rpm, 0)} rpm`);
  check('The planning model\'s top speed is the car\'s', Math.abs(KA100_KART_PROFILE_CAR.vMaxMs * 3.6 - vMax) < 4, `${fmt(KA100_KART_PROFILE_CAR.vMaxMs * 3.6, 1)} km/h`);
}

console.log('\n== Braking on the rear axle');
// No ABS on a kart. On tyres at their 60 °C start the brake can't lock the rears, and it stops straight at any pedal (on
// cold tyres a full pedal locks the axle, and a locked solid axle swaps ends)
for (const pedal of [0.6, 1]) {
  const car = makeCar();
  car.reset(0, 0, 0, 80 / 3.6);
  run(car, 0.5, () => ({ throttle: 0.6, brake: 0, steer: 0 }));
  const z0 = car.position.z;
  let t = 0;
  let maxYaw = 0;
  for (; t < 10 && car.velocity.length() > 0.5; t += DT) {
    car.step(DT, { throttle: 0, brake: pedal, steer: 0 });
    maxYaw = Math.max(maxYaw, Math.abs(car.angularVelocity.y));
  }
  const dist = car.position.z - z0;
  check(`Pedal ${pedal}: stops straight from 80 km/h`, maxYaw < 0.2, `${fmt(dist, 1)} m in ${fmt(t)} s, yaw rate ≤ ${fmt(maxYaw, 3)} rad/s`);
  if (pedal === 1) check('Full pedal: 80 → 0 in 28–40 m', dist > 28 && dist < 40, `${fmt(dist, 1)} m`);
}

console.log('\n== A driver holding a corner');
// A yaw-rate loop on the steering (the way a driver or the autopilot holds a radius) at a steady speed. On four wheels
// the solid axle scrubs and the kart pushes; past ≈ 1.2 g the frame's twist lifts the inside rear and it holds a sprint
// kart's 1.5 g and more on three wheels. At 60 km/h, 1.1 g takes ≈ 7° of lock, short of the 10–20° that lifts a kart by
// its steering, so the load transfer alone leaves the inside rear light there
for (const [kmh, g, rear] of [[30, 1.4, 'up'], [60, 1.1, 'light']] as const) {
  const car = makeCar();
  const vs = kmh / 3.6;
  car.reset(0, 0, 0, vs);
  run(car, 1, () => ({ throttle: hold(car, vs), brake: 0, steer: 0 }));
  let integ = 0;
  let spun = false;
  const ays: number[] = [];
  let lifted = 0;
  let insideRearN = 0;
  for (let t = 0; t < 8; t += DT) {
    const v = car.velocity.length();
    const target = Math.min(g, 0.3 + t * 0.3);
    const e = (target * 9.81) / Math.max(1, v) + car.angularVelocity.y;
    integ = Math.max(-1, Math.min(1, integ + e * DT * 1.5));
    car.step(DT, { throttle: hold(car, vs), brake: 0, steer: Math.max(-1, Math.min(1, 0.6 * e + integ)) });
    if (Math.abs(sideslipDeg(car)) > 15) {
      spun = true;
      break;
    }
    if (t > 5) {
      ays.push(Math.abs(car.angularVelocity.y * v) / 9.81);
      if (car.wheels[3].fz < 20) lifted++;
      insideRearN += car.wheels[3].fz;
    }
  }
  const ay = ays.length ? ays.reduce((a, b) => a + b, 0) / ays.length : 0;
  check(`${kmh} km/h at ${g} g: holds it without spinning`, !spun && ay >= g - 0.1, `${fmt(ay)} g${spun ? ', spun' : ''}`);
  const rearN = insideRearN / Math.max(1, ays.length);
  const detail = `${fmt(rearN, 0)} N on it, up ${fmt((100 * lifted) / Math.max(1, ays.length), 0)} % of the time`;
  if (rear === 'light') check(`${kmh} km/h at ${g} g: the inside rear light (≤ 40 % of its static load)`, rearN < 0.4 * 450, detail);
  else check(`${kmh} km/h at ${g} g: on three wheels, the inside rear up`, lifted > ays.length * 0.5, detail);
}

console.log('\n== On three wheels at a fixed lock');
// 60 km/h at 7.5° of lock, the throttle holding the speed: the inside rear stays up and the kart holds a sprint kart's
// 1.5 g and more, steadily (a kart that hops or chatters swings its lateral g by well over a tenth of a g). On Physics
// V3 it holds 1.62 g, swinging by about 0.10 g: the bound is 0.12 g until a karter has driven it
{
  const car = makeCar();
  const vs = 60 / 3.6;
  car.reset(0, 0, 0, vs);
  const max = C.chassis.maxRoadWheelDeg;
  const ays: number[] = [];
  let lifted = 0;
  let spun = false;
  for (let t = 0; t < 5.5; t += DT) {
    car.step(DT, { throttle: hold(car, vs), brake: 0, steer: (Math.min(1, t) * 7.5) / max });
    if (Math.abs(sideslipDeg(car)) > 15) {
      spun = true;
      break;
    }
    if (t > 2.5) {
      ays.push(Math.abs(car.angularVelocity.y * car.velocity.length()) / 9.81);
      if (car.wheels[3].fz < 20) lifted++;
    }
  }
  const ay = ays.length ? ays.reduce((a, b) => a + b, 0) / ays.length : 0;
  const sd = ays.length ? Math.sqrt(ays.reduce((a, b) => a + (b - ay) ** 2, 0) / ays.length) : 0;
  check('60 km/h, 7.5° of lock: ≥ 1.5 g on three wheels, steady', !spun && ay >= 1.5 && lifted > ays.length * 0.9 && sd < 0.12, `${fmt(ay)} ± ${fmt(sd)} g, inside rear up ${fmt((100 * lifted) / Math.max(1, ays.length), 0)} %${spun ? ', spun' : ''}`);
}

console.log('\n== A slow hairpin, between four wheels and three');
// 30 km/h at 11-13° of lock, where the kart goes from four wheels (≈ 1 g) to three (≈ 1.4 g). With too little damping
// in its tyres it hopped there at 7 Hz: the inside rear landing on the solid axle threw it onto its outside rear, its
// lateral g swinging by 0.1-0.35 g and its outside front in the air for a fifth of the time
for (const deg of [11, 12, 13]) {
  const car = makeCar();
  const vs = 30 / 3.6;
  car.reset(0, 0, 0, vs);
  const max = C.chassis.maxRoadWheelDeg;
  const ays: number[] = [];
  let frontUp = 0;
  let spun = false;
  for (let t = 0; t < 7; t += DT) {
    car.step(DT, { throttle: hold(car, vs), brake: 0, steer: (Math.min(1, t) * deg) / max });
    if (Math.abs(sideslipDeg(car)) > 15) {
      spun = true;
      break;
    }
    if (t > 4) {
      ays.push(Math.abs(car.angularVelocity.y * car.velocity.length()) / 9.81);
      if (car.wheels[0].fz < 10) frontUp++;
    }
  }
  const ay = ays.length ? ays.reduce((a, b) => a + b, 0) / ays.length : 0;
  const sd = ays.length ? Math.sqrt(ays.reduce((a, b) => a + (b - ay) ** 2, 0) / ays.length) : 0;
  const upPct = (100 * frontUp) / Math.max(1, ays.length);
  check(`30 km/h, ${deg}° of lock: steady, the outside front on the ground`, !spun && sd < 0.05 && upPct < 1, `${fmt(ay)} ± ${fmt(sd)} g, outside front up ${fmt(upPct, 0)} %${spun ? ', spun' : ''}`);
}

console.log(failures.length ? `\n${failures.length} FAILED: ${failures.join('; ')}` : '\nAll KA100 checks passed');
process.exit(failures.length ? 1 : 0);
