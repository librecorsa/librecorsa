/**
 * The controller's brake trigger on V4, fitted to the car ("Car" at Settings > Controls > Controller > Brake curve).
 *
 * The pedal a wheel locks at runs from 0.4 of the travel to all of it, car by car, so on one curve for every car the
 * stretch between full braking and a locked wheel is a few of the trigger's 255 steps. Here the same trigger positions
 * mean the same thing in every car:
 *
 *    45 %  on the way from there down to the pedal a locked wheel turns again at (as a rule a little under 45 %)
 *    55 %  just under where full braking starts
 *    92 %  just past where a wheel locks at top speed
 *   100 %  the whole pedal
 *
 * The pedals are V4's own (v4-brake-map-table.ts, measured by scripts/physics/v4-brake-map.ts). The trigger positions,
 * margins and slopes below are choices about the control, not data about a car.
 *
 * A curve is fixed by the car and its setup before a wheel turns. No slip, load, speed or grip reaches it, and it is the
 * same pressing and lifting, so it is the shape of a pedal and not a driving aid.
 *
 * Worker-safe: no DOM.
 */
import { PAD_BRAKE_GAMMA, type PedalCurve } from "./pad-brake";
import { V4_BRAKE_WINDOWS } from "./v4-brake-map-table";

/** One car's pedals (0..1) on V4 at its default setup, tyres and discs warm, on a dry road */
export interface V4BrakeWindow {
  /** The lowest pedal that is still low enough to free a locked wheel, over the speeds measured */
  free: number;
  /** The lowest pedal that brakes within 3 % of the car's best, over the speeds measured */
  from: number;
  /** The highest pedal a wheel first locks at, over the speeds measured; null: the brakes can't lock one */
  lock: number | null;
  /** The front axle's share of the brake at the default setup */
  bias: number;
  /** The brake (pedal × that axle's share) the front, and the rear, wheels lock at; null: they never did */
  front: number | null;
  rear: number | null;
}

/** What of the setup moves the pedal a wheel locks at */
export interface BrakeSetup {
  /** The brake pressure as a share of the car's own (the garage's brake pressure, 0.8..1) */
  pressure: number;
  /** The bias dial (the front's share, 0..1); null for the car's own, and on a car without the dial */
  bias: number | null;
}

export const DEFAULT_BRAKE_SETUP: BrakeSetup = { pressure: 1, bias: null };

/** From the garage's brake pressure (`ChassisSetup.brakePowerPct`, −20..0) and the bias dial (front %, 0 on a car with none) */
export const brakeSetupOf = (brakePowerPct: number, brakeBiasPct: number | undefined): BrakeSetup => ({
  pressure: 1 + brakePowerPct / 100,
  bias: brakeBiasPct !== undefined && brakeBiasPct > 0 ? brakeBiasPct / 100 : null,
});

const TRIGGER_FREE = 0.45;
const TRIGGER_FROM = 0.55;
const TRIGGER_LOCK = 0.92;
/** The margin under the start of full braking, and over the lock */
export const UNDER_FROM = 0.93;
export const OVER_LOCK = 1.03;
/** The last of the pedal is kept for the end of the trigger */
export const LOCK_MAX = 0.98;
/** The steepest the curve gets up to 45 %, and from there to full braking (pedal per trigger) */
const FIRST_SLOPE = 1.05;
const MID_SLOPE = 2;
/**
 * And from 45 % to full braking no more than this share of the pedal there. A car that brakes fully on a third of its
 * pedal would have half of that in a tenth of the trigger otherwise, and a wheel locks just past it
 */
const MID_SHARE = 0.33;
/** The least the pedal at 45 % stays under the one at 55 % */
const MID_LEAST = 0.03;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The lowest pedal either axle locks at with the front taking `bias` of the brake (Infinity: neither can) */
const locksAt = (w: V4BrakeWindow, bias: number) =>
  Math.min(w.front === null ? Infinity : w.front / clamp(bias, 0.01, 1), w.rear === null ? Infinity : w.rear / clamp(1 - bias, 0.01, 1));

/**
 * How far the setup moves the car's pedals: 1 as measured, 1.25 with the pressure at 80 %. The pedal a wheel locks at
 * goes as 1 / pressure, and each axle locks at its own brake, whichever comes first at the bias set
 */
export function setupPedalScale(w: V4BrakeWindow, setup: BrakeSetup): number {
  const moved = setup.bias === null ? 1 : locksAt(w, setup.bias) / locksAt(w, w.bias);
  return (Number.isFinite(moved) ? moved : 1) / clamp(setup.pressure, 0.1, 2);
}

/** The pedals at 45, 55 and 92 % of the trigger; null for a car whose brakes never lock a wheel (a straight line) */
export function brakeMapKnots(w: V4BrakeWindow, setup: BrakeSetup = DEFAULT_BRAKE_SETUP): readonly [number, number, number] | null {
  if (w.lock === null) return null;
  const scale = setupPedalScale(w, setup);
  const lock = Math.min(LOCK_MAX, OVER_LOCK * w.lock * scale);
  // (a setup that puts the lock past the end of the pedal leaves the two lower points under it)
  const under = Math.min(UNDER_FROM * w.from * scale, lock - 0.05);
  const rise = Math.min(MID_SLOPE * (TRIGGER_FROM - TRIGGER_FREE), MID_SHARE * under);
  const free = Math.min(Math.max(w.free * scale, under - rise), FIRST_SLOPE * TRIGGER_FREE, under - MID_LEAST);
  return [free, Math.min(under, free + rise), lock];
}

/**
 * A smooth curve through (0, 0), the points given and (1, 1) that never turns back: a cubic between each two, its slope
 * at a point the weighted harmonic mean of the ones either side (Fritsch and Butland)
 */
export function monotoneCurve(points: readonly (readonly [number, number])[]): PedalCurve {
  const x = [0, ...points.map((p) => p[0]), 1];
  const y = [0, ...points.map((p) => p[1]), 1];
  const n = x.length - 1;
  const h: number[] = [];
  const s: number[] = [];
  for (let i = 0; i < n; i++) {
    h.push(x[i + 1]! - x[i]!);
    s.push((y[i + 1]! - y[i]!) / h[i]!);
  }
  const m = [s[0]!];
  for (let i = 1; i < n; i++) {
    const a = 2 * h[i]! + h[i - 1]!;
    const b = h[i]! + 2 * h[i - 1]!;
    m.push((a + b) / (a / s[i - 1]! + b / s[i]!));
  }
  m.push(s[n - 1]!);
  return (at) => {
    if (!(at > 0)) return 0;
    if (at >= 1) return 1;
    let i = 0;
    while (at > x[i + 1]!) i++;
    const t = (at - x[i]!) / h[i]!;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y[i]! + (t3 - 2 * t2 + t) * h[i]! * m[i]! + (3 * t2 - 2 * t3) * y[i + 1]! + (t3 - t2) * h[i]! * m[i + 1]!;
  };
}

const standard: PedalCurve = (at) => Math.pow(at, PAD_BRAKE_GAMMA);
const straight: PedalCurve = (at) => at;

/** The trigger's curve for a car (its vehicle model) and its setup; one V4 has no pedals of keeps the standard curve */
export function carBrakeCurve(vehicle: string, setup: BrakeSetup = DEFAULT_BRAKE_SETUP): PedalCurve {
  const w = V4_BRAKE_WINDOWS[vehicle];
  if (!w) return standard;
  const k = brakeMapKnots(w, setup);
  if (!k) return straight;
  return monotoneCurve([
    [TRIGGER_FREE, k[0]],
    [TRIGGER_FROM, k[1]],
    [TRIGGER_LOCK, k[2]],
  ]);
}

/** The curve of the car driven, made again only when the car, its brake pressure or its bias changes */
export class CarBrakeCurve {
  private vehicle: string | null = null;
  private powerPct = 0;
  private biasPct: number | undefined;
  private curve: PedalCurve = standard;

  /** `make`: another curve for the car, to compare (v4-brake-trial.ts) */
  constructor(private readonly make: (vehicle: string, setup: BrakeSetup) => PedalCurve = carBrakeCurve) {}

  /** The arguments: the car's vehicle model, and what `brakeSetupOf` takes */
  of(vehicle: string, brakePowerPct: number, brakeBiasPct: number | undefined): PedalCurve {
    if (vehicle !== this.vehicle || brakePowerPct !== this.powerPct || brakeBiasPct !== this.biasPct) {
      this.vehicle = vehicle;
      this.powerPct = brakePowerPct;
      this.biasPct = brakeBiasPct;
      this.curve = this.make(vehicle, brakeSetupOf(brakePowerPct, brakeBiasPct));
    }
    return this.curve;
  }
}
