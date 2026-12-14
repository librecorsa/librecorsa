/**
 * Headless checks for the rev limiter of the f12026-car vehicle model (`VehiclePhysics.solveDrivetrain`): flat out
 * against the limiter the car holds its speed instead of surging (the limiter used to shut the throttle for a cycle,
 * so the engine's whole overrun drag slowed the car at every cut: a 488 GTE fell from 268 to 259 km/h in sixth, over
 * and over).
 *
 *   npx tsx scripts/verify/verify-rev-limiter.ts
 *
 * Each car on a flat pad, the gear held (the auto box off), the throttle floored from just under the limiter's speed in that gear: in a
 * low gear and in the highest gear whose limiter the car reaches on its power. Over the last seconds of the run the
 * speed stays within 1 km/h and the engine within half a percent of the limiter, which it never passes by more than
 * that on the way there either.
 * Then a lift: off the throttle the engine's overrun drag is all there.
 */
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { FERRARI_488_GTE_CONFIG } from '../../src/lib/sim/gt3/Ferrari488GteConfig';
import { LC26_CAR_CONFIG } from '../../src/lib/sim/f12026-car/Lc26Config';
import { LC25_CAR_CONFIG } from '../../src/lib/sim/f12025-car/Lc25Config';
import { NISSAN_R32_CONFIG } from '../../src/lib/sim/classic/NissanR32Config';
import { SUZUKI_LIANA_CONFIG } from '../../src/lib/sim/road/SuzukiLianaConfig';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 1) => v.toFixed(d);
const DT = 1 / 120;
const flat = new FlatGroundQuery(0);

const CARS: readonly (readonly [string, CarPhysicsConfig])[] = [
  ['Ferrari 488 GTE', FERRARI_488_GTE_CONFIG as unknown as CarPhysicsConfig],
  ['LC26', LC26_CAR_CONFIG as unknown as CarPhysicsConfig],
  ['LC25', LC25_CAR_CONFIG],
  ['Skyline GT-R R32', NISSAN_R32_CONFIG as unknown as CarPhysicsConfig],
  ['Suzuki Liana', SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig],
];

/** The speed band and the engine's band about the limiter the car must hold (km/h, share of the limiter's rpm) */
const SPEED_BAND_KMH = 1;
const RPM_BAND = 0.005;

interface Held {
  reached: boolean;
  vMin: number;
  vMax: number;
  rpmMin: number;
  rpmMax: number;
  /** The hardest the car slowed with the throttle floored (g, + = slowing) */
  decelG: number;
  gear: number;
}

/** Road speed at the limiter in `gear` on the driven tyres' free radius (m/s) */
function limiterSpeedMs(cfg: CarPhysicsConfig, gear: number): number {
  const dry = cfg.tyreCompounds[cfg.compoundSlots.soft]!;
  const r = cfg.drivenAxle === 'front' ? dry.front.radius : dry.rear.radius;
  return (cfg.gearbox.gears.redline_rpm * Math.PI * r) / (30 * cfg.gearbox.ratios[gear - 1] * cfg.gearbox.finalDrive);
}

/**
 * Floored in `gear` from 96 % of its limiter speed for `seconds`; the last `window` seconds measured (a hybrid's
 * battery lasts the run), the engine's highest speed from 1.5 s on (the first second is the car settling on its
 * springs and its clutch from the reset)
 */
function floored(cfg: CarPhysicsConfig, gear: number, seconds = 12, window = 4): Held {
  const car = new VehiclePhysics({ ground: flat, config: cfg, airDensity: 1.225 });
  car.autoShift = false;
  car.reset(0, 0, 0, 0.96 * limiterSpeedMs(cfg, gear));
  car.gear = gear;
  const redline = cfg.gearbox.gears.redline_rpm;
  const out: Held = { reached: false, vMin: Infinity, vMax: 0, rpmMin: Infinity, rpmMax: 0, decelG: 0, gear };
  let vPrev = car.velocity.length();
  for (let t = 0; t < seconds; t += DT) {
    car.step(DT, { throttle: 1, brake: 0, steer: 0 });
    const v = car.velocity.length();
    if (t >= 1.5) out.rpmMax = Math.max(out.rpmMax, car.rpm);
    if (t >= seconds - window) {
      out.vMin = Math.min(out.vMin, v * 3.6);
      out.vMax = Math.max(out.vMax, v * 3.6);
      out.rpmMin = Math.min(out.rpmMin, car.rpm);
      out.decelG = Math.max(out.decelG, (vPrev - v) / DT / 9.81);
    }
    vPrev = v;
  }
  // On the limiter for the whole of the window: a car still creeping up to it when the window opens is not measured here
  out.reached = out.rpmMin >= redline * (1 - RPM_BAND);
  return out;
}

for (const [name, cfg] of CARS) {
  console.log(`\n== ${name}`);
  const redline = cfg.gearbox.gears.redline_rpm;
  const top = cfg.gearbox.ratios.length;
  // The highest gear whose limiter the car reaches on its power on the flat
  let high = top;
  let run = floored(cfg, high);
  // A car whose power and drag meet at its top gear's limiter (the 488 GTE in sixth) takes far longer to creep onto
  // it: give the top gear a long run before measuring a gear lower
  if (!run.reached) run = floored(cfg, high, 60);
  while (!run.reached && high > 2) run = floored(cfg, --high);
  const low = Math.min(2, high - 1);
  for (const [label, r] of [[high === top ? 'top gear' : `gear ${high} (the highest it reaches the limiter in)`, run], [`gear ${low}`, floored(cfg, low)]] as const) {
    const detail = `${fmt(r.vMin)}–${fmt(r.vMax)} km/h, ${fmt(r.rpmMin, 0)}–${fmt(r.rpmMax, 0)} rpm of ${redline}, slows at most ${fmt(r.decelG, 3)} g`;
    check(`${label}: on the limiter the speed holds within ${SPEED_BAND_KMH} km/h`, r.reached && r.vMax - r.vMin <= SPEED_BAND_KMH, detail);
    check(`${label}: the engine stays within ${RPM_BAND * 100} % of the limiter, never past it by more`, r.reached && r.rpmMin >= redline * (1 - RPM_BAND) && r.rpmMax <= redline * (1 + RPM_BAND), detail);
  }
  // A lift at the limiter: the overrun drag is the engine's own, as it is anywhere else in the rev range
  {
    const v0 = 0.985 * limiterSpeedMs(cfg, low);
    /** Mean slowing over half a second, a quarter of a second after the start (g) */
    const coast = (gear: number) => {
      const car = new VehiclePhysics({ ground: flat, config: cfg, airDensity: 1.225 });
      car.autoShift = false;
      car.reset(0, 0, 0, v0);
      car.gear = gear;
      let from = 0;
      for (let i = 0; i < 90; i++) {
        if (i === 30) from = car.velocity.length();
        car.step(DT, { throttle: 0, brake: 0, steer: 0 });
      }
      return (from - car.velocity.length()) / (60 * DT) / 9.81;
    };
    const lifted = coast(low);
    const neutral = coast(0);
    check(`gear ${low}: a lift just under the limiter still slows the car on the engine's overrun`, lifted > neutral + 0.02, `${fmt(lifted, 3)} g lifted in gear against ${fmt(neutral, 3)} g out of gear`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll rev limiter checks passed.');
process.exit(failures.length ? 1 : 0);
