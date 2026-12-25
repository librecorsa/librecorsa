/**
 * Angle conventions. Ported from CamTool 3's core/angles.lua (GPL v3, see types.ts).
 *
 *   heading = atan2(dx, dy) + π/2
 *   pitch   = atan2(dz, √(dx² + dy²))
 *
 * with the deltas in CamTool space, which is Z up.
 */
import type { CamToolVec3 } from "./types";

export interface HeadingPitch {
  heading: number;
  pitch: number;
}

/** Aim angles from a camera position to a target, both in CamTool space */
export function aimAt(camX: number, camY: number, camZ: number, targetX: number, targetY: number, targetZ: number, out: HeadingPitch = { heading: 0, pitch: 0 }): HeadingPitch {
  const dx = targetX - camX;
  const dy = targetY - camY;
  const dz = targetZ - camZ;
  const horizontal = Math.sqrt(dx * dx + dy * dy);
  out.heading = Math.atan2(dx, dy) + Math.PI / 2;
  out.pitch = Math.atan2(dz, horizontal);
  return out;
}

/** A heading and pitch as a look vector in the world (Y up, unit length) */
export function lookVector(heading: number, pitch: number, out: CamToolVec3 = { x: 0, y: 0, z: 0 }): CamToolVec3 {
  const cp = Math.cos(pitch);
  out.x = -Math.cos(heading) * cp;
  out.y = Math.sin(pitch);
  out.z = Math.sin(heading) * cp;
  return out;
}

/** Heading and pitch of a look vector in the world (Y up): the inverse of lookVector */
export function fromLook(x: number, y: number, z: number, out?: HeadingPitch): HeadingPitch {
  return aimAt(0, 0, 0, x, z, y, out);
}

/**
 * The roll of a camera from its look and up vectors in the world (Y up), 0 when upright: the inverse of how playback.ts
 * builds the up vector from a roll
 */
export function rollFromUp(lx: number, ly: number, lz: number, ux: number, uy: number, uz: number): number {
  let sx = -lz;
  let sz = lx;
  const sl = Math.sqrt(sx * sx + sz * sz);
  if (sl < 1e-6) return 0;
  sx /= sl;
  sz /= sl;
  const vx = -sz * ly;
  const vy = sz * lx - sx * lz;
  const vz = sx * ly;
  return Math.atan2(ux * sx + uz * sz, ux * vx + uy * vy + uz * vz);
}

/** `value` on the revolution nearest `current`, so a blend between the two takes the short way round */
export function normalizeAngle(current: number, value: number): number {
  if (value < current) {
    if (Math.abs(value - current) > Math.abs(value + Math.PI * 2 - current)) return value + Math.PI * 2;
  } else if (Math.abs(value - current) > Math.abs(value - Math.PI * 2 - current)) {
    return value - Math.PI * 2;
  }
  return value;
}

/** `from` at weight 0, `to` at weight 1, the short way round */
export function blendAngles(from: number, to: number, weight: number): number {
  return from * (1 - weight) + normalizeAngle(from, to) * weight;
}

/**
 * The three sources of aim combined: the keyframes and the tracked car first, then the recorded path over the result.
 *
 *   (transform · (1 − track) + tracking · track) · (1 − spline) + splineAngle · spline
 *
 * A source that is absent falls back to `current`, the camera's present angle, so an unkeyframed camera holds its aim
 */
export function combineAim(
  current: number,
  transform: number | null | undefined,
  tracking: number | null | undefined,
  trackStrength: number,
  splineAngle: number | null | undefined,
  splineStrength: number
): number {
  const t = transform != null ? normalizeAngle(current, transform) : current;
  const k = tracking != null ? normalizeAngle(current, tracking) : current;
  const s = splineAngle != null ? normalizeAngle(current, splineAngle) : current;
  return (t * (1 - trackStrength) + k * trackStrength) * (1 - splineStrength) + s * splineStrength;
}
