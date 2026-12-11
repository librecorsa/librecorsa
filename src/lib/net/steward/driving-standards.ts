/**
 * Driving standards race control watches beside contact (#251), from the cars' own states and no circuit data:
 *
 *  - A brake test: the car ahead braking hard where nobody brakes. Each car's hard braking is mapped along the lap
 *    (25 m stretches) as the race goes; braking hard in a stretch where at least two other cars have gone through and
 *    none (nor the car itself on an earlier lap) braked from 150 m before it to 50 m after is unexpected. A car that
 *    runs into the back of a car that just did that is not at fault. Race control never penalises the car ahead for
 *    it: the call only clears the car behind, until the owner has reviewed enough of them.
 *    (Lift-and-coast, a missed braking point and someone braking late are not told apart from a brake test: that
 *    is why it never penalises anyone.)
 *  - Weaving: the car ahead, with a car close behind on a straight, changing direction more than once (three moves
 *    across the road, each at least MOVE_M, in WEAVE_WINDOW_MS). A warning.
 *
 * No three.js and no DOM: the race server imports this file.
 */
import type { CarHistory, CarSample } from './car-history';
import { CAR_WIDTH_M } from './contact-judge';

/** A stretch of the lap the brake map counts in (m) */
const BUCKET_M = 25;
/** Braking hard: the pedal at least this far down */
export const HARD_BRAKE = 0.6;
/** Expected here when someone braked hard within this many stretches before it (150 m: drivers start braking for a
 *  corner at different points), or two after */
const NEAR_BEFORE = 6;
const NEAR_AFTER = 2;
/** The stretch must have been driven through by this many other cars */
const MIN_OTHERS = 2;
/** A brake test is looked for in this long before a contact (ms) */
const BRAKE_LOOKBACK_MS = 2000;
/** The car's own braking in a stretch counts as "it brakes here" when it was this long before (an earlier lap, ms) */
const OWN_EARLIER_MS = 15_000;
/** Straight-line brake test: cruising before braking, throttle lift, sudden speed drop and deceleration */
const CRUISE_SPEED_MS = 20;
const CRUISE_THROTTLE = 0.5;
const BRAKE_THROTTLE_MAX = 0.2;
const MIN_BRAKE_DROP_MS = 5;
const MIN_BRAKE_DECEL_MS2 = 6;
/** Inline trailing car behind the lead car when braking begins (m) */
const TRAIL_MAX_M = 50;
const INLINE_WIDTH_RATIO = 0.65;
/** Another live car slowing or stopped directly ahead of the lead car excuses braking (m, m/s) */
const OBSTACLE_AHEAD_M = 100;
const OBSTACLE_ACROSS_M = 3 * CAR_WIDTH_M;
const OBSTACLE_SLOW_MS = 15;
const OBSTACLE_SPEED_RATIO = 0.7;
const OBSTACLE_BRAKE = 0.3;

/** Weaving: the car behind within this much road (m) and this far across (m) */
const WEAVE_BEHIND_M = 25;
const WEAVE_ACROSS_M = 3;
/** On a straight: both cars' yaw rate under this, on average (rad/s) */
const STRAIGHT_YAW_RATE = 0.06;
/** A move: this far across the road (m); weaving: this many moves, alternating, within this long (ms) */
export const MOVE_M = 1.5;
export const WEAVE_MOVES = 3;
export const WEAVE_WINDOW_MS = 4000;

export class BrakeMap {
  /** Per stretch: the cars that drove through, and when each first braked hard there (race clock ms) */
  private readonly passed = new Map<number, Set<string>>();
  private readonly braked = new Map<number, Map<string, number>>();

  record(peer: string, s: CarSample): void {
    if (s.pit || s.dist === undefined) return;
    const k = Math.floor(s.trackS / BUCKET_M);
    let p = this.passed.get(k);
    if (!p) this.passed.set(k, (p = new Set()));
    p.add(peer);
    if (s.brake >= HARD_BRAKE) {
      let b = this.braked.get(k);
      if (!b) this.braked.set(k, (b = new Map()));
      if (!b.has(peer)) b.set(peer, s.t);
    }
  }

  /** True when another car, or `peer` on an earlier lap, braked hard in `[k - NEAR_BEFORE, k + NEAR_AFTER]` */
  brakedNear(peer: string, trackS: number, atMs: number): boolean {
    const k = Math.floor(trackS / BUCKET_M);
    for (let j = k - NEAR_BEFORE; j <= k + NEAR_AFTER; j++) {
      for (const [who, at] of this.braked.get(j) ?? []) {
        if (who !== peer) return true;
        if (at < atMs - OWN_EARLIER_MS) return true;
      }
    }
    return false;
  }

  /**
   * The car `peer` braked hard in the BRAKE_LOOKBACK_MS before `t` where nobody brakes: true only when the map knows
   * that stretch well (MIN_OTHERS other cars through it) and nobody else, nor the car on an earlier lap, braked near
   */
  unexpectedBrake(peer: string, h: CarHistory, t: number): boolean {
    const hard = h.between(t - BRAKE_LOOKBACK_MS, t).find((s) => s.brake >= HARD_BRAKE && !s.pit);
    if (!hard) return false;
    const k = Math.floor(hard.trackS / BUCKET_M);
    const others = [...(this.passed.get(k) ?? [])].filter((p) => p !== peer);
    if (others.length < MIN_OTHERS) return false;
    return !this.brakedNear(peer, hard.trackS, hard.t);
  }
}

/**
 * Zero-lap straight-line brake-test detector: runs from lap 1 without requiring `MIN_OTHERS` prior cars.
 * Confirms straight-line driving (mean |yawRate| < STRAIGHT_YAW_RATE), hard braking (>= HARD_BRAKE), sudden
 * deceleration from cruising throttle, and an inline trailing car within `0.65 * CAR_WIDTH_M`.
 * Returns false if `brakeMap` shows nearby braking, if `ahead` is in pits or flagged as a hazard, or if another
 * live car is slowing or stopped directly ahead of `ahead`.
 */
export function straightLineBrakeTest(
  peer: string,
  ahead: CarHistory,
  behind: CarHistory,
  t: number,
  brakeMap: BrakeMap,
  others: readonly CarHistory[] = [],
): boolean {
  const samples = ahead.between(t - BRAKE_LOOKBACK_MS, t);
  if (samples.length < 4) return false;
  if (samples.some((s) => s.pit || s.hz)) return false;

  const hardIdx = samples.findIndex((s) => s.brake >= HARD_BRAKE);
  if (hardIdx < 0) return false;
  const hard = samples[hardIdx];

  if (brakeMap.brakedNear(peer, hard.trackS, hard.t)) return false;

  const meanYaw = samples.reduce((sum, s) => sum + Math.abs(s.yawRate), 0) / samples.length;
  if (meanYaw >= STRAIGHT_YAW_RATE) return false;

  // Cruising on throttle just before hard braking began
  const pre = ahead.between(hard.t - 1500, hard.t - 40);
  if (pre.length < 2) return false;
  const preThrottle = pre.reduce((sum, s) => sum + s.throttle, 0) / pre.length;
  if (preThrottle < CRUISE_THROTTLE) return false;
  const vBefore = pre.reduce((max, s) => Math.max(max, s.speedMs), 0);
  if (vBefore < CRUISE_SPEED_MS) return false;

  // Lifted off throttle during hard braking and decelerated sharply
  const braking = samples.slice(hardIdx);
  const hardSamples = braking.filter((s) => s.brake >= HARD_BRAKE);
  if (hardSamples.length === 0) return false;
  const meanBrakeThrottle = hardSamples.reduce((sum, s) => sum + s.throttle, 0) / hardSamples.length;
  if (meanBrakeThrottle > BRAKE_THROTTLE_MAX) return false;

  let minSample = braking[0];
  for (const s of braking) {
    if (s.speedMs < minSample.speedMs) minSample = s;
  }
  const dropMs = vBefore - minSample.speedMs;
  const dtS = Math.max(0.1, (minSample.t - hard.t) / 1000);
  if (dropMs < MIN_BRAKE_DROP_MS || dropMs / dtS < MIN_BRAKE_DECEL_MS2) return false;

  // Road direction from the lead car's travel over the lookback window
  let vx = 0;
  let vz = 0;
  for (const s of samples) {
    vx += s.vx;
    vz += s.vz;
  }
  const len = Math.hypot(vx, vz);
  if (len < 1e-3) return false;
  const dir = { x: vx / len, z: vz / len };

  // Inline trailing car behind when the lead car slammed the brakes
  const sb = behind.at(hard.t, 250);
  if (!sb) return false;
  const trailAlong = (hard.x - sb.x) * dir.x + (hard.z - sb.z) * dir.z;
  const trailAcross = Math.abs((hard.x - sb.x) * dir.z - (hard.z - sb.z) * dir.x);
  if (trailAlong <= 0 || trailAlong > TRAIL_MAX_M || trailAcross >= INLINE_WIDTH_RATIO * CAR_WIDTH_M) return false;

  // Guard: another live car slowing or stopped directly ahead excuses hard braking
  for (const other of others) {
    const so = other.at(hard.t, 400);
    if (!so || so.pit) continue;
    const alongAhead = (so.x - hard.x) * dir.x + (so.z - hard.z) * dir.z;
    const acrossAhead = Math.abs((so.x - hard.x) * dir.z - (so.z - hard.z) * dir.x);
    if (alongAhead > 0 && alongAhead <= OBSTACLE_AHEAD_M && acrossAhead <= OBSTACLE_ACROSS_M) {
      if (so.hz || so.speedMs < OBSTACLE_SLOW_MS || so.speedMs < vBefore * OBSTACLE_SPEED_RATIO || so.brake >= OBSTACLE_BRAKE) {
        return false;
      }
    }
  }

  return true;
}

/** Moves across the road (each at least MOVE_M, alternating direction) in a run of a car's states */
export function movesAcross(samples: readonly CarSample[], dir: { x: number; z: number }): number {
  if (samples.length < 3) return 0;
  const right = { x: dir.z, z: -dir.x };
  const across = samples.map((s) => (s.x - samples[0].x) * right.x + (s.z - samples[0].z) * right.z);
  // A move: the first once it is MOVE_M from where it started, then each turn back of MOVE_M from the furthest point
  let moves = 0;
  let sign = 0;
  let extreme = across[0];
  for (const a of across) {
    if (sign === 0) {
      if (Math.abs(a - across[0]) >= MOVE_M) {
        sign = Math.sign(a - across[0]);
        moves = 1;
        extreme = a;
      }
      continue;
    }
    if (sign > 0 ? a > extreme : a < extreme) {
      extreme = a;
      continue;
    }
    if (Math.abs(a - extreme) >= MOVE_M) {
      sign = -sign;
      moves++;
      extreme = a;
    }
  }
  return moves;
}

/**
 * `ahead` weaving in front of `behind` over the WEAVE_WINDOW_MS before `t`: the car behind close all the while, both
 * on a straight, and WEAVE_MOVES moves across the road
 */
export function weaving(ahead: CarHistory, behind: CarHistory, t: number): boolean {
  const a = ahead.between(t - WEAVE_WINDOW_MS, t);
  const b = behind.between(t - WEAVE_WINDOW_MS, t);
  if (a.length < 10 || b.length < 10) return false;
  const meanYaw = (xs: readonly CarSample[]) => xs.reduce((sum, s) => sum + Math.abs(s.yawRate), 0) / xs.length;
  if (meanYaw(a) > STRAIGHT_YAW_RATE || meanYaw(b) > STRAIGHT_YAW_RATE) return false;
  // The road's direction: where the two went over the window
  let x = 0;
  let z = 0;
  for (const s of [...a, ...b]) {
    x += s.vx;
    z += s.vz;
  }
  const len = Math.hypot(x, z);
  if (len < 1e-3) return false;
  const dir = { x: x / len, z: z / len };
  // The car behind close behind throughout (every second of the window)
  for (let k = 0; k <= WEAVE_WINDOW_MS; k += 1000) {
    const pa = ahead.at(t - k, 300);
    const pb = behind.at(t - k, 300);
    if (!pa || !pb) return false;
    const along = (pa.x - pb.x) * dir.x + (pa.z - pb.z) * dir.z;
    const across = Math.abs((pa.x - pb.x) * dir.z - (pa.z - pb.z) * dir.x);
    if (along < 0 || along > WEAVE_BEHIND_M || across > WEAVE_ACROSS_M) return false;
  }
  return movesAcross(a, dir) >= WEAVE_MOVES;
}
