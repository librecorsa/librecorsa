/**
 * Where the lens is focused: autofocus on the followed car, or a keyframed distance. Ported from CamTool 3's
 * core/focus.lua (GPL v3, see types.ts).
 */
import { normalizeAngle } from "./angles";

/** Nearer than this the depth of field is switched off rather than focused */
export const MIN_FOCUS_M = 0.1;

/** Straight-line distance */
export function distance(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Whether autofocus follows the car this frame: it holds while the camera is aimed more than a quarter turn away from it,
 * where refocusing would pump the picture for something out of shot
 */
export function shouldRefocus(cameraHeading: number, trackedHeading: number): boolean {
  return Math.abs(cameraHeading - normalizeAngle(cameraHeading, trackedHeading)) <= Math.PI / 2;
}

/** Depth of field on (1) or off (0) for a focus distance */
export function depthOfFieldFactor(distanceM: number): number {
  return distanceM < MIN_FOCUS_M ? 0 : 1;
}
