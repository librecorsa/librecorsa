/**
 * Holes in a circuit's converted ground (`Track_Collider_Road`, `Track_Surface_*`) beside its road, filled in code: its
 * model draws grass or paving there, the converted ground has none, and a car fell through. The drawn faces over a hole
 * join the ground, as the surface they are drawn as, their heights brought to the converted ground's at its rim.
 */
import * as THREE from 'three';
import { createGroundHit, type TrackColliderQuery } from './f12026-car/TrackColliderQuery';
import { isPhysics, materialName } from './drawn-surfaces';
import type { TrackSurfaceKind } from './track-surfaces';

export interface GroundCorrection {
  /** A drawn point in the hole: x, height, z */
  at: readonly [x: number, y: number, z: number];
  /** The materials drawn over the hole, and what each is to drive on */
  drawn: Readonly<Record<string, TrackSurfaceKind>>;
  /** How many of their faces lie over it: another number is another model, and its ground is left as it is */
  faces: number;
  /** For a hole that is open to the end of the circuit's ground: the outline (x, z) it is filled within */
  within?: readonly (readonly [x: number, z: number])[];
}

/** By circuit, with the lap distance beside each hole. The surfaces are what the converted ground calls each material round it */
export const GROUND_CORRECTIONS: Readonly<Record<string, readonly GroundCorrection[]>> = {
  korea: [
    // 1654 m, right
    { at: [-176.2, 6.37, -333.9], drawn: { GRASS_MD_01: 'grass', ROAD_UBS_BLANCO: 'runoff' }, faces: 27 },
    // 2478 m, right
    { at: [426.4, 6.16, -477.9], drawn: { GRASS_MD_TER_01: 'grass', BORDETRACK: 'grass', ROAD_MAIN_NORMAL: 'runoff' }, faces: 29 },
    // 3646 m, right
    { at: [-384.5, 5.22, -259.1], drawn: { GRASS_MD_TER_02: 'grass', BORDETRACK: 'grass', ROAD_CURVON_02: 'runoff' }, faces: 38 },
    // 4761 m, left
    { at: [-335.7, 6.16, 365.8], drawn: { ROAD_LISO_M05: 'runoff', ROAD_GREEN_01: 'runoff' }, faces: 3 },
  ],
  korea_national: [
    // 639 m, right
    { at: [497.2, 6.15, -167.8], drawn: { GRASS_MD_TER_01: 'grass', BORDETRACK: 'grass', ROAD_MAIN_NORMAL: 'runoff' }, faces: 29 },
    // 1798 m, right
    { at: [-313.8, 5.22, 51.4], drawn: { GRASS_MD_TER_02: 'grass', BORDETRACK: 'grass', ROAD_CURVON_02: 'runoff' }, faces: 41 },
    // 2896 m, right: out to the barriers, and to the line between their ends where they leave a gap
    {
      at: [-110.1, 6.4, -15.8],
      drawn: {
        GRASS_MD_01: 'grass',
        ROAD_MAIN_NORMAL: 'runoff',
        ROADA10: 'runoff',
        ROAD_MD_01: 'runoff',
        // The kerbs of the road the full circuit has there: paving here, far off this lap
        RMBL_PIANO_K01: 'runoff',
        RMBL_PIANO_K02: 'runoff',
        RMBL_PIANO_K03: 'runoff',
        RMBL_PIANO_REJA_01: 'runoff',
        RMBL_PIANO_REJA_02: 'runoff',
      },
      faces: 294,
      within: [[-140, -32], [-78.4, -32], [-77.5, 1.2], [-90.6, 23.4], [-92, 35.2], [-94.5, 47.5], [-140, 47.5]],
    },
  ],
  korea_short: [
    // 2468 m, left
    { at: [-394.8, 5.43, 191], drawn: { ROAD_LISO_M05: 'runoff', GRASS_MD_TER_01: 'grass' }, faces: 6 },
  ],
};

/** The fill's points lie this far apart (m) */
const STEP_M = 0.5;
/** A hole that runs on further than this from its point (m) is not the listed one */
const REACH_M = 50;
/** Ground and drawn faces count within this height of the listed point (m) */
const NEAR_Y_M = 4;
/** The drawn heights meet the converted ground's over this far from the rim (m) */
const BLEND_M = 4;
/** The rim's drawn and converted heights lie no further apart than this (m), or it is another model */
const RIM_MAX_M = 0.5;
/** A drawn face this near level is ground */
const LEVEL_NY = 0.6;

interface Point {
  i: number;
  j: number;
  /** No converted ground here */
  hole: boolean;
  /** Outside the outline the hole is filled within: neither filled nor rim */
  out: boolean;
  /** The converted ground's height at the rim, else the fill's */
  y: number;
  drawnY: number;
  surface: TrackSurfaceKind | null;
}

/**
 * The ground that fills `trackId`'s listed holes in `ground`, as meshes to build it again with: ground only where there is
 * none (`fallbackGround`), so everywhere else it stays what it was. Empty for a circuit with nothing listed; a hole whose
 * drawn faces or rim aren't the listed ones is left open
 */
export function groundCorrections(trackId: string, root: THREE.Object3D, ground: TrackColliderQuery): THREE.Mesh[] {
  const listed = Object.hasOwn(GROUND_CORRECTIONS, trackId) ? GROUND_CORRECTIONS[trackId] : [];
  const faces = new Map<TrackSurfaceKind, number[]>();
  for (const c of listed) fillHole(c, root, ground, faces);
  return [...faces].map(([surface, pos]) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mesh = new THREE.Mesh(geom);
    mesh.name = `Track_Surface_Filled_${surface}`;
    mesh.visible = false;
    mesh.userData = { surface, fallbackGround: true };
    return mesh;
  });
}

function fillHole(c: GroundCorrection, root: THREE.Object3D, ground: TrackColliderQuery, out: Map<TrackSurfaceKind, number[]>): void {
  const [x0, y0, z0] = c.at;
  const hit = createGroundHit();
  const points = new Map<string, Point>();
  const key = (i: number, j: number) => `${i},${j}`;
  const pointAt = (i: number, j: number): Point => {
    const k = key(i, j);
    let p = points.get(k);
    if (!p) {
      const x = i * STEP_M;
      const z = j * STEP_M;
      const on = ground.query(x, z, y0 + NEAR_Y_M, hit) && hit.height > y0 - NEAR_Y_M;
      const out = !on && c.within !== undefined && !inside(c.within, x, z);
      p = { i, j, hole: !on && !out, out, y: on ? hit.height : -Infinity, drawnY: -Infinity, surface: null };
      points.set(k, p);
    }
    return p;
  };

  // The hole, from its point out to where there is ground, and the rim all round it
  const first = pointAt(Math.round(x0 / STEP_M), Math.round(z0 / STEP_M));
  if (!first.hole) return;
  const hole = [first];
  const listedAs = new Set(hole);
  for (let n = 0; n < hole.length; n++) {
    const p = hole[n];
    if (Math.abs(p.i * STEP_M - x0) > REACH_M || Math.abs(p.j * STEP_M - z0) > REACH_M) return;
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        const q = pointAt(p.i + di, p.j + dj);
        if (!q.hole || di * dj !== 0 || listedAs.has(q)) continue;
        listedAs.add(q);
        hole.push(q);
      }
  }

  if (drawnOver(c, root, points, listedAs) !== c.faces) return;
  // A point on the hairline between two drawn meshes is as the drawn points beside it
  for (const p of hole.filter((q) => q.surface === null)) {
    let n = 0;
    let sum = 0;
    let surface: TrackSurfaceKind | null = null;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const q = points.get(key(p.i + di, p.j + dj));
      if (!q?.surface) continue;
      n++;
      sum += q.drawnY;
      surface ??= q.surface;
    }
    if (n < 2) return;
    p.drawnY = sum / n;
    p.surface = surface;
  }
  const rim = [...points.values()].filter((p) => !p.hole && !p.out && p.surface !== null);
  if (!rim.length || rim.some((p) => Math.abs(p.y - p.drawnY) > RIM_MAX_M)) return;

  // Each point's height: the drawn one, brought to the converted ground's the nearer it lies to the rim
  for (const p of hole) {
    let nearest = Infinity;
    let sum = 0;
    let weight = 0;
    for (const r of rim) {
      const d2 = ((r.i - p.i) ** 2 + (r.j - p.j) ** 2) * STEP_M * STEP_M;
      nearest = Math.min(nearest, d2);
      const w = 1 / (d2 * d2);
      sum += w * (r.y - r.drawnY);
      weight += w;
    }
    const u = Math.min(1, Math.sqrt(nearest) / BLEND_M);
    p.y = p.drawnY + (sum / weight) * (1 - u * u * (3 - 2 * u));
  }

  // A square for each four points with one in the hole among them; its outer points lie on the converted ground
  for (const p of points.values())
    squares: {
      const q = [p, points.get(key(p.i, p.j + 1)), points.get(key(p.i + 1, p.j + 1)), points.get(key(p.i + 1, p.j))];
      if (!q.some((r) => r !== undefined && listedAs.has(r))) continue;
      for (const r of q) if (!r || r.out || (r.hole && !listedAs.has(r))) break squares;
      const at = q as Point[];
      const own = at.filter((r) => r.hole).map((r) => r.surface as TrackSurfaceKind);
      const surface = own.reduce((a, b) => (own.filter((s) => s === b).length > own.filter((s) => s === a).length ? b : a));
      const pos = out.get(surface) ?? [];
      out.set(surface, pos);
      for (const k of [0, 1, 2, 0, 2, 3]) pos.push(at[k].i * STEP_M, at[k].y, at[k].j * STEP_M);
    }
}

function inside(outline: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let within = false;
  for (let k = 0, m = outline.length - 1; k < outline.length; m = k++) {
    const [ax, az] = outline[k];
    const [bx, bz] = outline[m];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) within = !within;
  }
  return within;
}

/** Reads the height and surface of the topmost listed drawn face at each point; how many such faces lie over the hole */
function drawnOver(c: GroundCorrection, root: THREE.Object3D, points: ReadonlyMap<string, Point>, hole: ReadonlySet<Point>): number {
  let i0 = Infinity;
  let i1 = -Infinity;
  let j0 = Infinity;
  let j1 = -Infinity;
  for (const p of points.values()) {
    i0 = Math.min(i0, p.i);
    i1 = Math.max(i1, p.i);
    j0 = Math.min(j0, p.j);
    j1 = Math.max(j1, p.j);
  }
  let faces = 0;
  const [a, b, d] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || isPhysics(o, root)) return;
    const material = materialName(o);
    if (!Object.hasOwn(c.drawn, material)) return;
    const surface = c.drawn[material];
    const pos = (o.geometry as THREE.BufferGeometry).getAttribute('position');
    const index = (o.geometry as THREE.BufferGeometry).getIndex();
    const n = index ? index.count : pos.count;
    for (let k = 0; k + 2 < n; k += 3) {
      a.fromBufferAttribute(pos, index ? index.getX(k) : k).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, index ? index.getX(k + 1) : k + 1).applyMatrix4(o.matrixWorld);
      d.fromBufferAttribute(pos, index ? index.getX(k + 2) : k + 2).applyMatrix4(o.matrixWorld);
      const pi0 = Math.max(i0, Math.ceil(Math.min(a.x, b.x, d.x) / STEP_M));
      const pi1 = Math.min(i1, Math.floor(Math.max(a.x, b.x, d.x) / STEP_M));
      const pj0 = Math.max(j0, Math.ceil(Math.min(a.z, b.z, d.z) / STEP_M));
      const pj1 = Math.min(j1, Math.floor(Math.max(a.z, b.z, d.z) / STEP_M));
      if (pi0 > pi1 || pj0 > pj1) continue;
      const den = (b.x - a.x) * (d.z - a.z) - (d.x - a.x) * (b.z - a.z);
      const nx = (b.y - a.y) * (d.z - a.z) - (b.z - a.z) * (d.y - a.y);
      const nz = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
      if (!(Math.abs(den) > 1e-9) || den * den < LEVEL_NY * LEVEL_NY * (nx * nx + den * den + nz * nz)) continue;
      let over = false;
      for (let i = pi0; i <= pi1; i++)
        for (let j = pj0; j <= pj1; j++) {
          const p = points.get(`${i},${j}`);
          if (!p) continue;
          const px = i * STEP_M - a.x;
          const pz = j * STEP_M - a.z;
          const u = (px * (d.z - a.z) - (d.x - a.x) * pz) / den;
          const v = ((b.x - a.x) * pz - px * (b.z - a.z)) / den;
          if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
          const y = a.y + u * (b.y - a.y) + v * (d.y - a.y);
          if (Math.abs(y - c.at[1]) > NEAR_Y_M) continue;
          if (hole.has(p)) over = true;
          if (y <= p.drawnY) continue;
          p.drawnY = y;
          p.surface = surface;
        }
      if (over) faces++;
    }
  });
  return faces;
}
