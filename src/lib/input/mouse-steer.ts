/**
 * Mouse steering: the pointer's distance left or right of the middle of the window turns the wheel (drive-session.ts),
 * with a slight curve for finer control near the middle. `travel` is how far from the middle full lock is, as a share
 * of half the window's width: 0.65 (the centre 65 % of the window spans lock to lock, as it always did) unless the
 * player sets it (Controls > Keyboard > Mouse, Steering travel; lower is more sensitive: #376)
 *
 * On V4 the middle also gets finer the faster the car goes. A car corners hardest with its front wheels about
 * `v4BestSteerDeg` over (11° at 60 km/h, 4.3° at 250), and past that they slide. With one curve for every speed an F1
 * car's 19° of lock left all of that inside a fifth of the travel at 280 km/h, and a pointer at the end of it threw
 * away a third of the grip, with nothing to feel it by. So the first 55 % of the travel never goes past that angle,
 * whatever the speed, and the rest of it still goes on to full lock, to catch a slide with. It is only where the angles
 * lie along the travel: a mouse stays what it was, straight to the rack, with none of the help a stick or the keys get.
 *
 * Worker-safe: no DOM, no three.js.
 */
export const MOUSE_STEER_TRAVEL_MIN = 0.2;
export const MOUSE_STEER_TRAVEL_MAX = 1;
export const MOUSE_STEER_TRAVEL_DEFAULT = 0.65;
/** Finer near the middle: the steering is the pointer's share of the travel to this power */
const MOUSE_STEER_CURVE = 1.18;
/** On V4: where in the travel the front wheels are at the angle the car corners hardest with, whatever its speed */
export const V4_MOUSE_BEST_AT = 0.55;
/** `v4BestSteerDeg`: the tyres' part of it (degrees), and the corner's own (degrees × (m/s)²) */
const V4_BEST_STEER_SLIP_DEG = 3.9;
const V4_BEST_STEER_TURN = 2030;
/** On V4: how late the rest of the travel turns to full lock (a power: next to nothing at `V4_MOUSE_BEST_AT`) */
const V4_MOUSE_EDGE_CURVE = 8;

/** Where a pointer at `clientX` in a window `windowWidth` wide is in its travel, -1 the left end .. 1 the right */
export function mousePointerShare(clientX: number, windowWidth: number, travel: number): number {
  const w = Math.max(1, windowWidth);
  const t = Number.isFinite(travel) ? Math.min(MOUSE_STEER_TRAVEL_MAX, Math.max(MOUSE_STEER_TRAVEL_MIN, travel)) : MOUSE_STEER_TRAVEL_DEFAULT;
  return Math.min(1, Math.max(-1, ((clientX / w) * 2 - 1) / t));
}

/** The steering (-1 full left .. 1 full right) for a pointer `share` of its travel out: the same at every speed */
export function mouseSteer(share: number): number {
  return Math.sign(share) * Math.pow(Math.abs(share), MOUSE_STEER_CURVE);
}

/**
 * How far over (degrees) a car's front wheels are when it corners hardest at `speedMs`: what its tyres slip by, and what the
 * corner's own curve takes, which falls with the square of the speed. The median of 34 cars on V4 (one angle for all of
 * them: from 60 to 250 km/h eight in ten lie within a third of it)
 */
export function v4BestSteerDeg(speedMs: number): number {
  return V4_BEST_STEER_SLIP_DEG + V4_BEST_STEER_TURN / Math.max(1, speedMs * speedMs);
}

/** The steering on V4, for a car at `speedMs` whose front wheels turn `lockDeg` degrees at full lock */
export function v4MouseSteer(share: number, speedMs: number, lockDeg: number): number {
  const base = mouseSteer(share);
  if (!(lockDeg > 0) || !Number.isFinite(speedMs)) return base;
  const best = Math.pow(V4_MOUSE_BEST_AT, MOUSE_STEER_CURVE);
  const edge = Math.pow(V4_MOUSE_BEST_AT, V4_MOUSE_EDGE_CURVE);
  // How much of the slow car's curve is left: all of it up to the speed where that already has the angle further out
  const keep = Math.min(1, Math.max(0, (v4BestSteerDeg(speedMs) / lockDeg - edge) / (best - edge)));
  return keep * base + (1 - keep) * Math.sign(share) * Math.pow(Math.abs(share), V4_MOUSE_EDGE_CURVE);
}
