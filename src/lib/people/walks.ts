/**
 * The walkways of a free-roam map's pavements (people.json, scripts/tracks/walks_from_xodr.py and walks-ground.ts): for
 * every point, how far to each side a person may walk and how far they may step aside, all of it kept clear of walls,
 * trees, posts, benches and parked cars. No DOM, no three.js.
 */
import { HidingGrid, type TrafficJson } from "@/lib/traffic/net";

/** As the file has it */
export interface PeopleJson {
  version: 1;
  /**
   * A walkway each: the two places it ends at, the side the road is on (-1 left, 1 right, 0 neither), then for every
   * point the step from the last one (cm: x, y, z) and four distances to the right of the line in 5 cm: the corridor's two
   * sides, and as far as one may step aside on each
   */
  edges: number[][];
  /** Where people wait to cross: the walkway, how far along it (m) and which way they look (degrees, 0 = +x, 90 = +z) */
  waits: number[][];
  hides: TrafficJson["hides"];
}

export interface Walk {
  id: number;
  a: number;
  b: number;
  road: -1 | 0 | 1;
  lengthM: number;
  /** x, y, z of each point, and how far along it is (m) */
  p: Float32Array;
  at: Float32Array;
  /** Of each point: lo, hi, out0, out1 (m, + to the right of the way from a to b) */
  w: Float32Array;
}

export interface Wait {
  walk: number;
  s: number;
  lookX: number;
  lookZ: number;
}

export interface Walks {
  walks: Walk[];
  /** For each meeting place, the walkways' ends there: walk * 2 + (0 its start, 1 its end) */
  ends: number[][];
  waits: Wait[];
  /** The waits of each walkway */
  waitsOn: number[][];
  hides: HidingGrid;
}

/** A place on a walkway: the middle of the line, which way it runs and how wide one may be there */
export interface WalkPlace {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  lo: number;
  hi: number;
  out0: number;
  out1: number;
}

export const walkPlace = (): WalkPlace => ({ x: 0, y: 0, z: 0, dirX: 1, dirZ: 0, lo: 0, hi: 0, out0: 0, out1: 0 });

const STRIDE = 7;
/** A step of a corridor's numbers (m) */
const WIDE = 0.05;

export function parseWalks(json: PeopleJson): Walks {
  let nodes = 0;
  const walks = json.edges.map((row, id): Walk => {
    const [a, b, road] = row;
    nodes = Math.max(nodes, a + 1, b + 1);
    const n = (row.length - 3) / STRIDE;
    const p = new Float32Array(n * 3);
    const at = new Float32Array(n);
    const w = new Float32Array(n * 4);
    let [x, y, z] = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const k = 3 + i * STRIDE;
      x += row[k];
      y += row[k + 1];
      z += row[k + 2];
      p[i * 3] = x / 100;
      p[i * 3 + 1] = y / 100;
      p[i * 3 + 2] = z / 100;
      if (i > 0) at[i] = at[i - 1] + Math.max(Math.hypot(row[k], row[k + 2]) / 100, 1e-3);
      for (let j = 0; j < 4; j++) w[i * 4 + j] = row[k + 3 + j] * WIDE;
    }
    return { id, a, b, road: road as -1 | 0 | 1, lengthM: at[n - 1], p, at, w };
  });
  const ends: number[][] = Array.from({ length: nodes }, () => []);
  for (const walk of walks) {
    ends[walk.a].push(walk.id * 2);
    ends[walk.b].push(walk.id * 2 + 1);
  }
  const waitsOn: number[][] = walks.map(() => []);
  const waits = json.waits.map(([walk, s, look], i): Wait => {
    waitsOn[walk].push(i);
    return { walk, s, lookX: Math.cos((look * Math.PI) / 180), lookZ: Math.sin((look * Math.PI) / 180) };
  });
  return { walks, ends, waits, waitsOn, hides: new HidingGrid(json.hides) };
}

/** The place `s` metres along a walkway (held to its ends) into `out`. `hint`: the point to look from; returns the one found */
export function walkAt(walk: Walk, s: number, hint: number, out: WalkPlace): number {
  const { p, at, w } = walk;
  const last = at.length - 1;
  let i = hint < 1 ? 1 : hint > last ? last : hint;
  while (i < last && at[i] < s) i++;
  while (i > 1 && at[i - 1] > s) i--;
  const k = i * 3;
  const span = at[i] - at[i - 1];
  const t = Math.min(Math.max((s - at[i - 1]) / span, 0), 1);
  const dx = p[k] - p[k - 3];
  const dz = p[k + 2] - p[k - 1];
  const long = Math.hypot(dx, dz) || 1;
  out.x = p[k - 3] + t * dx;
  out.y = p[k - 2] + t * (p[k + 1] - p[k - 2]);
  out.z = p[k - 1] + t * dz;
  out.dirX = dx / long;
  out.dirZ = dz / long;
  const c = i * 4;
  out.lo = w[c - 4] + t * (w[c] - w[c - 4]);
  out.hi = w[c - 3] + t * (w[c + 1] - w[c - 3]);
  out.out0 = w[c - 2] + t * (w[c + 2] - w[c - 2]);
  out.out1 = w[c - 1] + t * (w[c + 3] - w[c - 1]);
  return i;
}
