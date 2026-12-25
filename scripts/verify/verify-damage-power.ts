/**
 * Damage that puts a car out takes all of its drive away, a hybrid's motors with its engine (car-damage.ts hands
 * `powerMult` 0), headless:
 *
 *   npx tsx scripts/verify/verify-damage-power.ts
 *
 * On a flat straight, for the hybrids of the rigid-body engine (LC26, LC25, the LMDh, the Audi R8 HIT with its electric
 * front axle) and one car without a motor (the 488 GTE), and for the LC26 of the classic engine (f1-physics-2026.ts):
 * 1. Out of the race at a standstill, in first, floored for 6 s: the car doesn't move
 * 2. Out of the race at 160 km/h (where each hybrid's motors deploy), floored for 4 s: no motor drives, and the car only slows
 * 3. Undamaged (and repaired), the same car pulls away: the checks above measure the damage, not a car that can't drive
 */
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { NO_DAMAGE_EFFECTS, type CarDamageEffects } from '../../src/lib/sim/car-damage';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createLc25Sim } from '../../src/lib/sim/f12025-car/Lc25Sim';
import { createFerrari488GteSim } from '../../src/lib/sim/gt3/Ferrari488GteSim';
import { createAudiR8HitSim } from '../../src/lib/sim/proto/AudiR8HitSim';
import { createLcLmdhSim } from '../../src/lib/sim/proto/LcLmdhSim';
import type { CarTelemetry, ControlInputs } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const DT = 1 / 120;
const pad = createFlatTestTrack(30_000, 600);
const OUT: CarDamageEffects = { ...NO_DAMAGE_EFFECTS, wheelGripMult: [1, 1, 1, 1], wheelToeRad: [0, 0, 0, 0], powerMult: 0 };

/** What the two engines' cars share, as far as this suite drives them */
interface Car {
  telemetry: CarTelemetry;
  step(dt: number, inputs: Partial<ControlInputs>): CarTelemetry;
  teleportToDistance(s: number, speedMs?: number): void;
  setDamageEffects(effects: Readonly<CarDamageEffects> | null): void;
}
/** The motors' drive this step (N·m at the crank, plus an electric axle's at its wheels), where the engine tells it */
const motorNm = (car: Car): number => {
  const v = (car as unknown as { vehicle?: { mgukTorque: number; telemetry: { eAxleNm?: number } } }).vehicle;
  if (v) return Math.max(0, v.mgukTorque) + Math.max(0, v.telemetry.eAxleNm ?? 0);
  return Math.max(0, (car as unknown as { drivetrain: { mgukTorqueNm: number } }).drivetrain.mgukTorqueNm) * ((car as unknown as { damage: CarDamageEffects | null }).damage?.powerMult ?? 1);
};

const CARS: Array<[string, () => Car, boolean]> = [
  ['LC26', () => new F12026CarSim(pad), true],
  ['LC25', () => createLc25Sim(pad), true],
  ['LC LMDh', () => createLcLmdhSim(pad), true],
  ['Audi R8 HIT', () => createAudiR8HitSim(pad), true],
  ['Ferrari 488 GTE', () => createFerrari488GteSim(pad), false],
  ['LC26, classic engine', () => new F1Physics2026(pad), true],
];

for (const [name, make, hybrid] of CARS) {
  console.log(`== ${name}`);
  // From `kmh`, `s` seconds on the pedals given: where the speed went, and the most the motors drove with
  const run = (kmh: number, s: number, inputs: Partial<ControlInputs>, effects: CarDamageEffects | null, repairAfterS = Infinity) => {
    const car = make();
    car.teleportToDistance(1000, kmh / 3.6);
    car.setDamageEffects(effects);
    let top = kmh;
    let motor = 0;
    for (let t = 0; t < s; t += DT) {
      if (t >= repairAfterS) car.setDamageEffects(null);
      car.step(DT, inputs);
      top = Math.max(top, car.telemetry.speedKmh);
      motor = Math.max(motor, motorNm(car));
    }
    return { end: car.telemetry.speedKmh, top, motor };
  };
  const flat: Partial<ControlInputs> = { throttle: 1, brake: 0 };
  const sound = run(0, 6, flat, null);
  check(`${name}: undamaged, it pulls away from rest (past 80 km/h in 6 s)`, sound.end > 80, `${sound.end.toFixed(1)} km/h${hybrid ? `, motors up to ${sound.motor.toFixed(0)} N·m` : ''}`);
  const rest = run(0, 6, flat, OUT);
  check(`${name}: out of the race at rest, floored for 6 s, it doesn't move (< 1 km/h, no motor drive)`, rest.top < 1 && rest.motor < 1, `top ${rest.top.toFixed(2)} km/h, motors up to ${rest.motor.toFixed(1)} N·m`);
  const out = run(160, 4, flat, OUT);
  check(`${name}: out of the race at 160 km/h, floored for 4 s, no motor drives and it only slows`, out.top < 160.5 && out.motor < 1 && out.end < 156,
    `160 → ${out.end.toFixed(1)} km/h, top ${out.top.toFixed(1)}, motors up to ${out.motor.toFixed(1)} N·m`);
  const repaired = run(0, 8, flat, OUT, 2);
  check(`${name}: repaired after 2 s, it drives again`, repaired.end > 80, `${repaired.end.toFixed(1)} km/h 6 s on`);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll damage power checks passed.');
