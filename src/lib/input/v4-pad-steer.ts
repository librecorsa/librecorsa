/**
 * Trial pad-steering variants under V4, opt-in by address only (`?padsteer=a` or `?padsteer=b`), so the default feel
 * is the one every player has. They change only how quickly V4's stick smoother (lc-ai `driver_aids.rs`
 * `SmoothTowards`, scaled by `steering_rate_mult`) follows the stick, through the two numbers of the controller's
 * resolved settings that set it: `steering_rate` and `rate_increase_with_speed`. Both scale the player's own pad
 * tuning rather than replace it, so the steering-rate and speed-sensitivity sliders keep working. The grip limit, the
 * self-steer, the countersteer and the stick's dead zones and curve are untouched. So are a wheel, the mouse and touch,
 * which steer the rack directly, and the keyboard, whose keys go through the same smoother at the keyboard's own rate
 * (`keyboard` in the JSON, not changed here). The pad's gyro is added to the stick, so it changes with it.
 *
 * V4's rate at speed `v` (m/s) is `(lock / min(g(v), lock))^k × rate`, with `g(v) = 65 / (max(v, 8) − 7.3) + 3.5`
 * degrees and `lock` the car's road-wheel lock.
 *
 * - `a`: quicker the slower the car goes, the same as today at 300 km/h. `k` is lowered by 0.6 and the rate scaled so
 *   that the two agree at 300 km/h; below it the stick is `(min(g(v), lock) / g(300 km/h))^0.6` times as quick as
 *   today (1.7× at 60 km/h, 1.3× at 100, 1.1× at 200; at walking pace `(lock / g(300 km/h))^0.6`, 2.6× for a 21°
 *   lock, where the rack's own top speed sets the pace), above it slightly slower (1.5 % at 340 km/h). With the whole of
 *   the speed term (1 rather than 0.6) it was 2.4× at 60 km/h, where a small quick stick made the car twitch: the
 *   steering went in at 1.6× the angle it settled on and the assist's yaw damping took it back.
 * - `b`: 1.4× as quick as today at every speed.
 * - `c`, `d`, `e`: today's rate, with V4's pad-only steadying helper on at full strength (`c`, the AMG's measured
 *   best) or half (`d`, the Ferrari's, which over-damps at full), or at full with a quicker return to centre (`e`:
 *   `pad_return_ratio` 1.5). Both are optional fields of the pad's settings that V4 reads as off (steadying 0, return
 *   ratio 1) when they are absent, so without `c`, `d` or `e` the JSON is today's byte for byte. None combines with
 *   `a` or `b` for now.
 *
 * Worker-safe: no DOM, no three.js.
 */

export type V4PadSteerVariant = "a" | "b" | "c" | "d" | "e";

/** The speed (km/h) at which variant `a` steers as quickly as today */
export const V4_PAD_STEER_A_SAME_KMH = 300;
/** How much of V4's speed term variant `a` adds to the player's own */
export const V4_PAD_STEER_A_SPEED_EXP = 0.6;
/** How much quicker variant `b` is than today, at every speed */
export const V4_PAD_STEER_B_SCALE = 1.4;

/** The steadying helper's strength under `c` (full), `d` (half) and `e` (full) */
export const V4_PAD_STEADY_STRENGTH = { c: 1, d: 0.5, e: 1 } as const;
/** The pad setting (the driver-aids JSON's `steering.controller`) V4 reads the steadying helper's strength from (0..1) */
export const V4_PAD_STEADY_FIELD = "pad_yaw_steady";
/** The pad setting V4 reads the stick's return to centre from, as a ratio of its rate away from it (> 0, 1: the same) */
export const V4_PAD_RETURN_FIELD = "pad_return_ratio";
/** The return ratio under `e` (`c` and `d` leave it out: 1) */
export const V4_PAD_RETURN_RATIO_E = 1.5;

/** The fields `c`, `d` and `e` add to the pad's settings, and nothing else */
export function padSteadyFields(variant: "c" | "d" | "e"): Record<string, number> {
  return variant === "e"
    ? { [V4_PAD_STEADY_FIELD]: V4_PAD_STEADY_STRENGTH.e, [V4_PAD_RETURN_FIELD]: V4_PAD_RETURN_RATIO_E }
    : { [V4_PAD_STEADY_FIELD]: V4_PAD_STEADY_STRENGTH[variant] };
}

/** `?padsteer=a`, `b`, `c`, `d` or `e` (any case); anything else, or none: null (today's steering) */
export function v4PadSteerVariant(search: string | URLSearchParams | null | undefined): V4PadSteerVariant | null {
  if (!search) return null;
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const v = q.get("padsteer")?.trim().toLowerCase();
  return v === "a" || v === "b" || v === "c" || v === "d" || v === "e" ? v : null;
}

/** V4's speed term (degrees): the lock the car needs at `speedMs`, as `steering_rate_mult` has it */
function speedLockDeg(speedMs: number): number {
  return 65 / (Math.max(speedMs, 8) - 7.3) + 3.5;
}

/** The pad's rate settings as the driver-aids JSON has them (snake case) */
export interface PadRateJson {
  steering_rate: number;
  rate_increase_with_speed: number;
}

/**
 * The controller's settings (the driver-aids JSON's `steering.controller`) with the variant's rate or steadying, for a
 * car whose road-wheel lock is `lockDeg`. A copy: every other field as it was
 */
export function padSteerController<T extends PadRateJson>(controller: T, variant: V4PadSteerVariant, lockDeg: number): T {
  if (variant === "c" || variant === "d" || variant === "e") return { ...controller, ...padSteadyFields(variant) };
  if (variant === "b") return { ...controller, steering_rate: controller.steering_rate * V4_PAD_STEER_B_SCALE };
  if (!(lockDeg > 0)) return controller;
  const same = Math.min(speedLockDeg(V4_PAD_STEER_A_SAME_KMH / 3.6), lockDeg);
  return {
    ...controller,
    steering_rate: controller.steering_rate * Math.pow(lockDeg / same, V4_PAD_STEER_A_SPEED_EXP),
    rate_increase_with_speed: controller.rate_increase_with_speed - V4_PAD_STEER_A_SPEED_EXP,
  };
}
