/**
 * Stretches of a circuit's converted walls (`Track_Collider_Wall_*`) that are wrong in its hosted model, put right in
 * code. A converted wall is a line with a point every 5-14 m: on the inside of a tight corner it can cut across the road,
 * where no one can see it.
 */
import * as THREE from 'three';
import { type TrackWallQuery, type WallSegmentFilter, WALL_SEGMENT_STRIDE } from './f12026-car/TrackColliderQuery';

type PlanPoint = readonly [x: number, z: number];

export interface WallCorrection {
  /** The converted wall's points there, end to end: the faces between them are left out */
  was: readonly PlanPoint[];
  /** The line that takes their place, from the same first point to the same last one */
  now: readonly PlanPoint[];
}

/** By circuit. Found and checked with scripts/tracks/walls-on-road.ts */
export const WALL_CORRECTIONS: Readonly<Record<string, readonly WallCorrection[]>> = {
  // The wall came 3.3 m onto the road at 355 m, 3.4 m at 745 m (a car stopped dead there) and 1.7 m at 800 m. The lines
  // that take its place keep 0.15 m or more outside the road's edge
  spielberg_inner: [
    {
      was: [[10.38, 28.35], [14.41, 24.94], [19.71, 20.91], [27.19, 17.0], [35.95, 14.97]],
      now: [[10.38, 28.35], [22.52, 23.47], [35.95, 14.97]],
    },
    {
      was: [[36.72, 23.51], [28.27, 32.2], [14.75, 35.87]],
      now: [[36.72, 23.51], [25.37, 29.69], [14.75, 35.87]],
    },
    {
      was: [[-4.6, 71.26], [0.09, 74.2], [4.58, 77.22], [8.84, 80.23], [12.83, 83.08]],
      now: [[-4.6, 71.26], [0.65, 76.83], [4.33, 79.26], [12.83, 83.08]],
    },
  ],
};

/** A wall's end is a listed point within this (m): the list has two decimals */
const SAME_POINT_M = 0.02;
const same = (x: number, z: number, p: PlanPoint) => Math.abs(x - p[0]) <= SAME_POINT_M && Math.abs(z - p[1]) <= SAME_POINT_M;
const faceOf = (c: WallCorrection, ax: number, az: number, bx: number, bz: number) => {
  for (let k = 0; k + 1 < c.was.length; k++) {
    const p = c.was[k];
    const q = c.was[k + 1];
    if ((same(ax, az, p) && same(bx, bz, q)) || (same(ax, az, q) && same(bx, bz, p))) return k;
  }
  return -1;
};

/**
 * What puts `trackId`'s walls right: the converted faces to leave out, and the walls to add. A stretch whose faces aren't
 * all in `walls` (a newer model) is left as it is. Null for a circuit with nothing to put right
 */
export function wallCorrection(trackId: string, walls: TrackWallQuery): { leaveOut: WallSegmentFilter; add: THREE.Mesh } | null {
  const listed = Object.hasOwn(WALL_CORRECTIONS, trackId) ? WALL_CORRECTIONS[trackId] : [];
  const pos: number[] = [];
  const fits: WallCorrection[] = [];
  for (const c of listed) {
    const found = new Set<number>();
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let o = 0; o < walls.segments.length; o += WALL_SEGMENT_STRIDE) {
      const s = walls.segments;
      const k = faceOf(c, s[o], s[o + 1], s[o + 2], s[o + 3]);
      if (k < 0) continue;
      found.add(k);
      y0 = Math.min(y0, s[o + 4]);
      y1 = Math.max(y1, s[o + 5]);
    }
    if (found.size !== c.was.length - 1) continue;
    fits.push(c);
    for (let k = 0; k + 1 < c.now.length; k++) {
      const [ax, az] = c.now[k];
      const [bx, bz] = c.now[k + 1];
      pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
    }
  }
  if (!fits.length) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const add = new THREE.Mesh(geom);
  add.name = 'Track_Collider_Wall_Corrected';
  add.visible = false;
  add.userData = { collider: 'wall' };
  return { leaveOut: (ax, az, bx, bz) => fits.some((c) => faceOf(c, ax, az, bx, bz) >= 0), add };
}
