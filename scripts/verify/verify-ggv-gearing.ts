/**
 * A car's g-g-v table (`src/lib/sim/ai/ggv.ts`, what the AI plans its speeds on) against the car after a change of
 * gearing: the traction row is measured in the gear the car is in at each speed, so a new final drive or rev limiter
 * moves it, and the top speed a drive plan takes from the table (`CarLimits.topSpeedMs`, where its traction reaches
 * zero) with it.
 *
 * The Ferrari 488 GTE went from the data's 14:48 final drive (out of revs at 269 km/h) to 11:35 (290 km/h). Its table
 * still had the 14:48's row: −0.30 g at 270 km/h, past that gearing's limiter, where the car now pulls 0.08 g, so a plan
 * on it stopped accelerating at 249 km/h.
 *
 * On the flat pad alone (no circuit needed), as `scripts/ai/measure-ggv.ts` measures it: full throttle with the TC
 * from a held speed, the mean acceleration over 0.5 s from 0.15 s after the pedal.
 *
 * Usage: npx tsx scripts/verify/verify-ggv-gearing.ts
 */
import { GGV_TABLES, carLimitsFor } from '../../src/lib/sim/ai/ggv';
import { createFerrari488GteSim } from '../../src/lib/sim/gt3/Ferrari488GteSim';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { createFlatTestTrack } from '../lib/flat-track';

const DT = 1 / 240;
const pad = createFlatTestTrack(40_000, 3000);

let failed = 0;
const check = (line: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${line}${detail ? `: ${detail}` : ''}`);
};
const fmt = (v: number, d = 2) => v.toFixed(d);

/** Forward acceleration (g) at full throttle from `vMs`, as measure-ggv.ts's traction row */
function pull(make: () => SimulatorCar, vMs: number): number {
  const car = make();
  car.assistPreset = 'semi_pro';
  car.autoGearbox = true;
  car.teleportToDistance(1500, vMs, 0);
  const hold = { throttle: 0.6 * (vMs / 90) + 0.2, analogSteer: 0 };
  for (let t = 0; t < 1.0; t += DT) car.step(DT, hold);
  car.teleportToDistance(car.sMeters, vMs, 0);
  for (let t = 0; t < 0.3; t += DT) car.step(DT, hold);
  let v0 = car.vxMs;
  for (let t = 0; t < 0.15 + 0.5; t += DT) {
    if (t < 0.15) v0 = car.vxMs;
    car.step(DT, { throttle: 1, analogSteer: 0 });
  }
  return (car.vxMs - v0) / 0.5 / 9.81;
}

/** Top speed flat out on the pad (km/h) */
function flatOut(make: () => SimulatorCar, fromMs: number): number {
  const car = make();
  car.assistPreset = 'semi_pro';
  car.autoGearbox = true;
  car.teleportToDistance(1000, fromMs, 0);
  let vmax = 0;
  for (let t = 0; t < 60; t += DT) {
    car.step(DT, { throttle: 1, analogSteer: 0 });
    vmax = Math.max(vmax, car.telemetry.speedKmh);
  }
  return vmax;
}

console.log('== Ferrari 488 GTE: the traction row and the planned top speed on the 11:35 final drive');
{
  const make = () => createFerrari488GteSim(pad);
  const table = GGV_TABLES['ferrari-488-gte'];
  const cells = table.speedsMs.map((v, i) => ({ v, cell: table.accelG[i], car: pull(make, v) }));
  // Under its top speed: the cells a plan accelerates on. (Past it, at 85 m/s, the row is the limiter's cut, and how
  // deep that reads depends on where in its cycle the window falls)
  const driven = cells.filter((c) => c.v <= 75);
  check(
    'every traction cell up to 270 km/h is within 0.03 g of the car',
    driven.every((c) => Math.abs(c.car - c.cell) < 0.03),
    driven.map((c) => `${fmt(c.v * 3.6, 0)} km/h ${fmt(c.cell, 3)} / ${fmt(c.car, 3)} g`).join(', ') + ' (table / car)'
  );
  const at270 = cells.find((c) => c.v === 75)!;
  check('at 270 km/h the table pulls, as the car does (20 km/h under its top speed)', at270.cell > 0 && at270.car > 0, `table ${fmt(at270.cell, 3)} g, car ${fmt(at270.car, 3)} g`);
  const vmax = flatOut(make, 70);
  const planTop = carLimitsFor('ferrari-488-gte', 1).topSpeedMs * 3.6;
  // The table's speeds are 10 m/s apart, and the plan's top speed is read between the last cell that pulls (75 m/s)
  // and the first past the limiter (85 m/s): it lands under the car's own top speed, never over it
  check("a plan's top speed from the table is past 270 km/h and not over the car's", planTop > 270 && planTop <= vmax, `${fmt(planTop, 1)} km/h planned, ${fmt(vmax, 1)} km/h flat out`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
