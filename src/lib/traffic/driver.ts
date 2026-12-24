import type { TrafficCar } from "./car";

/**
 * How a driver of the traffic follows the car ahead: the Improved Intelligent Driver Model (Treiber and Kesting,
 * "Traffic Flow Dynamics", 2013, section 11.3.7). Pure functions.
 */

/** No driver brakes harder than this (m/s2) */
export const HARDEST_MS2 = 8;
/** At a light, or for someone who has the right of way, a driver stops if this is enough to (m/s2) */
export const FIRM_MS2 = 3.6;

/** The acceleration a driver wants who likes to go at `wish` m/s and is `gap` metres behind something it nears at `closing` m/s */
export function follow(car: TrafficCar, wish: number, gap: number, closing: number): number {
  const { v, accel, brake } = car;
  const x = v / wish;
  const free = v <= wish ? accel * (1 - x * x * x * x) : Math.max((wish - v) * 0.8, -brake);
  if (gap === Infinity) return free;
  if (gap < 0.1) return -HARDEST_MS2;
  const want = car.gapM + Math.max(0, v * car.headwayS + (v * closing) / (2 * Math.sqrt(accel * brake)));
  const z = want / gap;
  let a: number;
  if (z >= 1) a = Math.min(free, 0) + accel * (1 - z * z);
  else a = v <= wish && free > 0.01 ? free * (1 - Math.pow(z, (2 * accel) / free)) : free;
  return Math.max(a, -HARDEST_MS2);
}

/** The acceleration to come to a stand `gap` metres from here: no harder than it takes, however late it is decided */
export function stopIn(car: TrafficCar, wish: number, gap: number): number {
  const takes = (car.v * car.v) / (2 * Math.max(gap, 0.2));
  return Math.max(follow(car, wish, gap + car.gapM, car.v), -takes * 1.15 - 0.2);
}

/** Whether a car can still stop within `gap` metres without braking harder than firmly */
export function canStop(v: number, gap: number): boolean {
  return v * v <= 2 * FIRM_MS2 * gap;
}

/** ... or at all */
export function canBrake(v: number, gap: number): boolean {
  return v * v <= 2 * HARDEST_MS2 * 0.9 * gap;
}

/** How long `distM` takes from `v` m/s for a car that gains `accel` up to `top` (s) */
export function timeFor(distM: number, v: number, accel: number, top: number): number {
  if (distM <= 0) return 0;
  if (v >= top) return distM / v;
  const until = (top * top - v * v) / (2 * accel);
  return distM <= until ? (Math.sqrt(v * v + 2 * accel * distM) - v) / accel : (top - v) / accel + (distM - until) / top;
}
