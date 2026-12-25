/**
 * A camera's recorded path. The camera reads it at a position of its own: scaled by its speed and shifted by its offset,
 * from the path's first sample. Ported from CamTool 3's core/spline.lua (GPL v3, see types.ts).
 */
import { interpolateBezier } from "./interpolation";
import type { CamToolCamera, CamToolListName, CamToolSpline } from "./types";

/** Whether this camera has a recorded path */
export function hasPath(camera: CamToolCamera): camera is CamToolCamera & { spline: CamToolSpline } {
  return Array.isArray(camera.spline?.the_x) && camera.spline.the_x.length > 0;
}

/** Where along the recorded path to read, given the car's track position */
export function pathPosition(position: number, positions: readonly number[], speed: number, offset: number, list: CamToolListName): number {
  if (positions.length === 0) return position;
  const first = positions[0];
  const query = (position - first) * speed - offset + first;
  // A path recorded across the start line stores positions past 1: below half a lap the car is on the far side of it
  return positions[positions.length - 1] > 1 && list !== "time" && query < 0.5 ? query + 1 : query;
}

export interface PathPoint {
  x: number;
  y: number;
  z: number;
  heading: number | null;
  pitch: number | null;
  roll: number | null;
}

/** The path at a position from pathPosition, moved sideways and up by the offsets; null without a path */
export function samplePath(camera: CamToolCamera, query: number, offsetLateral = 0, offsetVertical = 0): PathPoint | null {
  if (!hasPath(camera)) return null;
  const path = camera.spline;
  const channel = (values: number[] | undefined) => (values && values.length > 0 ? interpolateBezier(query, path.the_x, values) : null);

  const heading = channel(path.rot_z);
  let x = channel(path.loc_x);
  let y = channel(path.loc_y);
  const z = channel(path.loc_z);
  if (x === null || y === null || z === null) return null;
  if (heading !== null) {
    // Across the look direction (−cos h, sin h), so this moves the camera sideways rather than along its view
    x += Math.sin(heading) * offsetLateral;
    y += Math.cos(heading) * offsetLateral;
  }
  return { x, y, z: z + offsetVertical, heading, pitch: channel(path.rot_x), roll: channel(path.rot_y) };
}

/** A keyframed value mixed with the path's: 0 keeps the keyframes, 1 takes the path */
export function mixPath(fromKeyframes: number | null | undefined, fromPath: number | null | undefined, affect: number): number | null {
  if (fromPath == null) return fromKeyframes ?? null;
  if (fromKeyframes == null) return fromPath;
  return fromKeyframes * (1 - affect) + fromPath * affect;
}
