/**
 * What the field's racecraft allows for on a V4 car (`?sim=v4&v4field=1`), until V4's own g-g-v tables reach the page:
 *
 * - how hard a car of each class brakes on V4 (`v4CapBrakingMs2`): a speed cap the field drops below the car's speed
 *   is handed to V4's driver no faster than the car can brake to it (V4FieldCar), not as a step it can't follow.
 *   Measured on V4's AMG GT3 (its g-g-v table's braking at 25 / 35 / 45 / 55 / 65 m/s); a class with no measured
 *   braking yet has none here, and its caps go to V4 as the field sets them;
 * - how far off its line a V4 car is (`v4LateralSlackM`): V4's driver holds the line the field asks for less tightly
 *   than the game's own (a lateral bias error of 0.47-0.84 m RMS against 0.15 m), so the field keeps that much more
 *   room beside and ahead of each V4 car (V4AiField).
 *
 * Pure: no DOM, no three.js.
 */
import { vehicleClassOf, type VehicleClassId } from "@/lib/cars/vehicle-class";

const G = 9.80665;

/** Braking (g) at speed (m/s), by class: V4's AMG GT3 table */
const BRAKING_G: Partial<Record<VehicleClassId, readonly (readonly [number, number])[]>> = {
  gt3: [
    [25, 1.49],
    [35, 1.6],
    [45, 1.74],
    [55, 1.98],
    [65, 2.07],
  ],
};

/** Room each V4 car's line error asks for beside and ahead of it (m): the driver's, so every class alike */
const LATERAL_SLACK_M = 0.5;

/** How hard a `vehicle` brakes on V4 at `speedMs` (m/s², the table's ends held past them); null where not measured */
export function v4CapBrakingMs2(vehicle: string | undefined, speedMs: number): number | null {
  const cls = vehicle ? vehicleClassOf(vehicle) : null;
  const table = cls ? BRAKING_G[cls] : undefined;
  if (!table) return null;
  const v = Number.isFinite(speedMs) ? speedMs : 0;
  if (v <= table[0][0]) return table[0][1] * G;
  for (let i = 1; i < table.length; i++) {
    const [v1, g1] = table[i];
    if (v <= v1) {
      const [v0, g0] = table[i - 1];
      return (g0 + ((g1 - g0) * (v - v0)) / (v1 - v0)) * G;
    }
  }
  return table[table.length - 1][1] * G;
}

/** The room the field keeps for a V4 car's line error (m) */
export function v4LateralSlackM(_vehicle: string | undefined): number {
  return LATERAL_SLACK_M;
}

/**
 * The cap to hand V4's driver this frame: `capMs`, or where the car braking as hard as it can from the cap last handed
 * (`sentMs`, or its speed) would be after `dtS`, whichever is higher. A cap at or above the speed, a stop (≤ 0) and a
 * car of unmeasured braking go as they are.
 */
export function v4CapToSend(capMs: number, speedMs: number, sentMs: number, dtS: number, brakingMs2: number | null): number {
  const v = Math.max(0, speedMs);
  if (!(capMs < v) || capMs <= 0 || brakingMs2 === null || !(dtS > 0)) return capMs;
  const from = Number.isFinite(sentMs) ? Math.min(sentMs, v) : v;
  return Math.max(capMs, from - brakingMs2 * dtS);
}
