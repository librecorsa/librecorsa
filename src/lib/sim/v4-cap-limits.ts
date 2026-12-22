/**
 * What the field's racecraft allows for on a V4 car (`?sim=v4&v4field=1`):
 *
 * - how hard the car brakes on V4 (`v4PlanBrakingMs2`): as its V4 driver plans on it, from the limits the sim hands out
 *   for the car (`ai_plan_limits`, read after each spawn: V4's own g-g-v table of the car, measured on V4). A speed cap
 *   the field drops below the car's speed is handed to V4's driver no faster than the car can brake to it
 *   (V4FieldCar), and the field's follow rule takes the car's braking from it (V4AiField). A car without the limits
 *   (no driver yet, an older sim) has none here, and its caps go to V4 as the field sets them;
 * - how far off its line a V4 car is (`v4LateralSlackM`): V4's driver holds the line the field asks for less tightly
 *   than the game's own (a lateral bias error of 0.47-0.84 m RMS against 0.15 m), so the field keeps that much more
 *   room beside and ahead of each V4 car (V4AiField).
 *
 * Pure: no DOM, no three.js.
 */

const G = 9.80665;

/** Room each V4 car's line error asks for beside and ahead of it (m): the driver's, so every class alike */
const LATERAL_SLACK_M = 0.5;

/**
 * How hard the car brakes at `speedMs` (m/s²) by `ai_plan_limits`' `limits` (`[grip, n, then n rows of (speed m/s,
 * cornering g, braking g, acceleration g)]`, level ground): `braking_g(v) · g · grip`, linear between rows and held
 * past the ends, as V4's plan takes it. Null without limits
 */
export function v4PlanBrakingMs2(limits: ArrayLike<number> | null | undefined, speedMs: number): number | null {
  if (!limits || limits.length < 6) return null;
  const grip = limits[0];
  const n = Math.min(Math.floor(limits[1]), Math.floor((limits.length - 2) / 4));
  if (!(n >= 1) || !(grip > 0)) return null;
  const v = Number.isFinite(speedMs) ? speedMs : 0;
  const speedAt = (i: number) => limits[2 + 4 * i];
  const brakeAt = (i: number) => limits[2 + 4 * i + 2];
  let b: number;
  if (v <= speedAt(0)) b = brakeAt(0);
  else if (v >= speedAt(n - 1)) b = brakeAt(n - 1);
  else {
    let i = 1;
    while (i < n - 1 && v > speedAt(i)) i++;
    const v0 = speedAt(i - 1);
    const v1 = speedAt(i);
    b = v1 > v0 ? brakeAt(i - 1) + ((brakeAt(i) - brakeAt(i - 1)) * (v - v0)) / (v1 - v0) : brakeAt(i);
  }
  return b > 0 ? b * G * grip : null;
}

/** The room the field keeps for a V4 car's line error (m) */
export function v4LateralSlackM(_vehicle: string | undefined): number {
  return LATERAL_SLACK_M;
}

/**
 * The cap to hand V4's driver this frame: `capMs`, or where the car braking as hard as it can from the cap last handed
 * (`sentMs`, or its speed) would be after `dtS`, whichever is higher. A cap at or above the speed, a stop (≤ 0) and a
 * car of unknown braking go as they are.
 */
export function v4CapToSend(capMs: number, speedMs: number, sentMs: number, dtS: number, brakingMs2: number | null): number {
  const v = Math.max(0, speedMs);
  if (!(capMs < v) || capMs <= 0 || brakingMs2 === null || !(dtS > 0)) return capMs;
  const from = Number.isFinite(sentMs) ? Math.min(sentMs, v) : v;
  return Math.max(capMs, from - brakingMs2 * dtS);
}
