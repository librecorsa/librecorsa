/**
 * The car's steering rotation on the player's wheel, in the desktop app (lc-desktop's "wheel-range" feature, Settings >
 * Display > Desktop app > Match the car's steering rotation).
 *
 * While a car is driven, the page asks the app to turn the wheel's rotation down to the car's steering lock, where that
 * lock is narrower than the player's own rotation: the wheel then stops where the car's wheel stops. The app does it only
 * for a wheel it drives itself with a documented rotation command (a classic Logitech wheel, on macOS and Linux), and
 * puts the player's rotation back whenever it lets go of the wheel.
 *
 * The steering ratio never changes: the page asks only for a narrower rotation, and while the app says one is set
 * (`rangeDeg` in its wheel view) the page reads the steering axis over that rotation, with the dead zone as wide in
 * degrees as the player set it. A car whose lock is as wide as the player's rotation or wider asks for nothing.
 *
 * On the web, in the older Go launcher and on Windows nothing is asked and nothing is set: the axis is read over the
 * player's rotation, as it always was.
 */

/** The rotations the app takes (deg, lock to lock): lc-desktop's MIN_RANGE_DEG and MAX_RANGE_DEG */
export const WHEEL_RANGE_MIN_DEG = 40;
export const WHEEL_RANGE_MAX_DEG = 3600;

export interface WheelRangeRequest {
  /** The rotation to set while driving (deg, lock to lock) */
  carDeg: number;
  /** The player's own rotation, put back when the app lets go of the wheel */
  playerDeg: number;
}

const roundIn = (deg: number): number => Math.min(WHEEL_RANGE_MAX_DEG, Math.max(WHEEL_RANGE_MIN_DEG, Math.round(deg)));

/**
 * What to ask the app for, for a car with steering lock `carLockDeg` and a player whose wheel turns `playerDeg`:
 * the car's lock when it is narrower, null otherwise (nothing to set).
 */
export function wheelRangeRequest(carLockDeg: number, playerDeg: number): WheelRangeRequest | null {
  if (!Number.isFinite(carLockDeg) || !Number.isFinite(playerDeg) || carLockDeg <= 0 || playerDeg <= 0) return null;
  const carDeg = roundIn(carLockDeg);
  const player = roundIn(playerDeg);
  return carDeg < player ? { carDeg, playerDeg: player } : null;
}

/** The rotation the app says it set on the wheel now (deg), null when none */
let applied: number | null = null;

/** What the app's wheel view says (`rangeDeg`; absent from an older app, null while no rotation is set) */
export function noteWheelRange(deg: number | null | undefined): void {
  applied = typeof deg === "number" && Number.isFinite(deg) && deg > 0 ? deg : null;
}

export const appliedWheelRangeDeg = (): number | null => applied;

export interface SteeringAxis {
  /** The rotation the steering axis spans (deg, lock to lock) */
  rotationDeg: number;
  /** The dead zone, a fraction of that axis */
  deadzone: number;
}

/**
 * The steering axis as the wheel turns now, for a player whose rotation setting is `rotationDeg` with dead zone
 * `deadzone`: over the rotation the app set while it has one (the dead zone kept as wide in degrees), else as set.
 */
export function steeringAxis(rotationDeg: number, deadzone = 0, set: number | null = applied): SteeringAxis {
  if (set === null || !(rotationDeg > 0)) return { rotationDeg, deadzone };
  return { rotationDeg: set, deadzone: deadzone > 0 ? Math.min(0.5, (deadzone * rotationDeg) / set) : deadzone };
}
