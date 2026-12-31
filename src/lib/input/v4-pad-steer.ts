/**
 * How a controller steers under V4. By default (`null`), the driver-aids JSON leaves `pad_free_wheel` unset so V4 runs
 * progressive recovery with a 0.95 target and 900 deg/s rim cap. Use `?padsteer=pure` to disable recovery for a
 * comparison. Variants `a` to `g` are opt-in trials by address only (`?padsteer=a` to `g`), each a change to that default
 * (or to `f` itself for `g`). `a` and `b` change only how quickly V4's stick
 * smoother (lc-ai `driver_aids.rs` `SmoothTowards`, scaled by `steering_rate_mult`) follows the stick, through the two
 * numbers of the controller's resolved settings that set it: `steering_rate` and `rate_increase_with_speed`. Both scale the
 * player's own pad tuning rather than replace it, so the steering-rate and speed-sensitivity sliders keep working. Under
 * them the grip limit, the self-steer and the countersteer are untouched. Under all of them so are the stick's dead zones
 * and curve, a wheel, the mouse and touch, which steer the rack directly, and the keyboard, whose keys go through the same
 * smoother at the keyboard's own rate (`keyboard` in the JSON, not changed here). The pad's gyro is added to the stick, so
 * it changes with it.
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
 * - `f`: in a slide the stick is a hand on a real wheel (`pad_free_wheel` 1, off when absent). Let go, the front wheels
 *   turn to where their axle travels, as caster turns a wheel nobody holds: today's self-steer turns them only part of
 *   the way, where the front tyres grip best and push the nose further round, and a slide a free wheel straightens
 *   grows into a spin. The two self-steer sliders count there too: how far (whole from 50 % up) and at most how many
 *   degrees. Held full into the turn below some 60 km/h, they reach full lock, where today's grip limit closes to
 *   straight ahead (a donut); any faster the limit stays, or the wheels would jump to full lock as the rears step out.
 *   In a turn the car still holds it is today's steering, but the stick asks for no more of the front tyres than the
 *   rears can follow: from 0.8 of the rears' peak slip to 1.5 the fronts go from their best slip to none, and it is the
 *   rears that say when the car slides, so a car the plain free wheel swings or spins under a held stick comes to rest at
 *   its limit. A slide the throttle or the brakes start is left to the driver.
 * - `g`: identical to `f` (`pad_free_wheel` 1, yaw guard and rear-limit protections intact) except an explicit opt-in
 *   trial controller front peak-slip target of 0.95 (`pad_target_slip` 0.95, absent for every other variant so `f`
 *   keeps its 0.94 target).
 *
 * A test build can have one of them on for everybody: `NEXT_PUBLIC_V4_PAD_STEER` names it (`f` too), and only there
 * `?padsteer=today` turns it off, to drive the two against each other. The game's own builds leave it unset.
 *
 * Worker-safe: no DOM, no three.js.
 */
export type V4PadSteerVariant = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "pure";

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

/** The pad setting V4 reads the free wheel from (0..1), 1 under `f` and `g` */
export const V4_PAD_FREE_WHEEL_FIELD = "pad_free_wheel";
/** The pad setting V4 reads an explicit trial front peak-slip target from (absent: use the normal target mapping) */
export const V4_PAD_TARGET_SLIP_FIELD = "pad_target_slip";
/** Trial controller front peak-slip target under `g` */
export const V4_PAD_TARGET_SLIP_G = 0.95;

/** The fields `c`, `d` and `e` add to the pad's settings, and nothing else */
export function padSteadyFields(variant: "c" | "d" | "e"): Record<string, number> {
  return variant === "e"
    ? { [V4_PAD_STEADY_FIELD]: V4_PAD_STEADY_STRENGTH.e, [V4_PAD_RETURN_FIELD]: V4_PAD_RETURN_RATIO_E }
    : { [V4_PAD_STEADY_FIELD]: V4_PAD_STEADY_STRENGTH[variant] };
}

function asVariant(v: string | null | undefined): V4PadSteerVariant | null {
  const q = v?.trim().toLowerCase();
  return q === "a" || q === "b" || q === "c" || q === "d" || q === "e" || q === "f" || q === "g" || q === "pure" ? q : null;
}

/** Default V4 pad steering: `null` (progressive recovery) */
export const V4_PAD_STEER_DEFAULT: V4PadSteerVariant | null = null;
/** The variant a test build drives with when its address names none; null in the game's own builds */
const TEST_BUILD_VARIANT = asVariant(process.env.NEXT_PUBLIC_V4_PAD_STEER);

/**
 * `?padsteer=a` to `g` (any case); anything else, or none: the test build's own, or [`V4_PAD_STEER_DEFAULT`] (`null`)
 * in the game's. `?padsteer=today`: null (shipping default), in a test build only
 */
export function v4PadSteerVariant(search: string | URLSearchParams | null | undefined, testBuild: V4PadSteerVariant | null = TEST_BUILD_VARIANT): V4PadSteerVariant | null {
  const q = (typeof search === "string" ? new URLSearchParams(search) : search)?.get("padsteer");
  if (testBuild && q?.trim().toLowerCase() === "today") return null;
  return asVariant(q) ?? testBuild ?? V4_PAD_STEER_DEFAULT;
}

/** V4's speed term (degrees): the lock the car needs at `speedMs`, as `steering_rate_mult` has it */
function speedLockDeg(speedMs: number): number {
  return 65 / (Math.max(speedMs, 8) - 7.3) + 3.5;
}

/**
 * With the controller's steering assist off, V4 takes the stick straight to the rack: full lock at any speed, which no
 * thumb can drive. This is the one thing left in: the faster the car, the less lock a full stick gives, from the speed
 * alone (no tyre, no grip). What the stick is scaled by (0..1); full lock below about 40 km/h.
 */
export function noAssistStickRange(speedMs: number, lockDeg: number): number {
  return lockDeg > 0 ? Math.min(1, speedLockDeg(speedMs) / lockDeg) : 1;
}

/** The pad's rate settings as the driver-aids JSON has them (snake case) */
export interface PadRateJson {
  steering_rate: number;
  rate_increase_with_speed: number;
}

/**
 * The controller's settings (the driver-aids JSON's `steering.controller`) with the variant's rate, steadying or free
 * wheel, for a car whose road-wheel lock is `lockDeg`. A copy: every other field as it was
 */
export function padSteerController<T extends PadRateJson>(controller: T, variant: V4PadSteerVariant, lockDeg: number): T {
  if (variant === "pure") return { ...controller, pad_pure: true };
  if (variant === "c" || variant === "d" || variant === "e") return { ...controller, ...padSteadyFields(variant) };
  if (variant === "f") return { ...controller, [V4_PAD_FREE_WHEEL_FIELD]: 1 };
  if (variant === "g") return { ...controller, [V4_PAD_FREE_WHEEL_FIELD]: 1, [V4_PAD_TARGET_SLIP_FIELD]: V4_PAD_TARGET_SLIP_G };
  if (variant === "b") return { ...controller, steering_rate: controller.steering_rate * V4_PAD_STEER_B_SCALE };
  if (variant !== "a" || !(lockDeg > 0)) return controller;
  const same = Math.min(speedLockDeg(V4_PAD_STEER_A_SAME_KMH / 3.6), lockDeg);
  return {
    ...controller,
    steering_rate: controller.steering_rate * Math.pow(lockDeg / same, V4_PAD_STEER_A_SPEED_EXP),
    rate_increase_with_speed: controller.rate_increase_with_speed - V4_PAD_STEER_A_SPEED_EXP,
  };
}
