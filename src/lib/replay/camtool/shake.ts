/**
 * Camera shake: sums of sines at unrelated frequencies, stronger the faster the camera pans. One trembles the camera's
 * aim, the other moves the point it aims at along the car's path. The clock is the replay's own, so the same footage
 * shakes the same way every time it is played. Ported from CamTool 3's core/shake.lua (GPL v3, see types.ts).
 */

/** How many of the last headings the pan speed is measured over */
export const MOMENTUM_WINDOW = 50;

/** How fast the camera pans, 0..1: the latest heading against the mean of the ones before it */
export function panMomentum(latest: number, meanBefore: number): number {
  return Math.min(1, Math.abs(latest - meanBefore) * 25);
}

/** The shake of the camera's aim, in radians to add to it */
export function rotationShake(strength: number, t: number, momentum: number, replayRate: number): { pitch: number; heading: number } {
  const s = strength * (momentum * 0.2 + 0.8) * 0.001;
  const heading = (Math.sin(t * 8) + Math.sin(t * 5) + Math.sin(t)) * s;
  const pitch = (Math.sin(t * 7) + Math.sin(t * 2) + Math.sin(t * 8)) * s;
  return { pitch: pitch * replayRate, heading: heading * replayRate };
}

/**
 * The wobble added to the aim's lead: a slow beat while the camera is still, a plain faster sine while it pans.
 * CamTool 2 works out a division by the replay speed here and drops the result, so it is not slowed with the replay
 */
export function trackingShake(strength: number, t: number, momentum: number): number {
  const slow = Math.sin(t * 3) * Math.sin(t * 4);
  const fast = Math.sin(t * 9);
  return (slow * (1 - momentum) + fast * momentum) * (momentum * 0.2 + 0.8) * strength * 0.25;
}
