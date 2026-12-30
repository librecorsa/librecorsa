import * as THREE from "three";
import { inDeadZone, type BuiltTrackData } from "@/lib/track-data";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";

/*
 * The spectators standing along a point-to-point course (a hill climb), drawn by crowds.ts. They stand behind the
 * barrier line on both sides, from a little before the start line to a little past the finish: deepest at those two,
 * deep on the outside of the corners, in groups with gaps between them on the straights. Every place comes from the
 * track data and the colliders' ground alone, so a course has the same people every session.
 *
 * `settleOnModel` then looks at the circuit's own model, a few thousand triangles at a time: feet go onto the drawn
 * ground, and whoever would stand inside something (a parked car, a trunk, a wall, a bale) is taken out.
 */

/** The most people along one course; more are thinned out evenly */
export const ROADSIDE_BUDGET = 9000;

/** From here before the start line to here past the finish, as far as the road goes (m) */
const BEFORE_START_M = 45;
const PAST_FINISH_M = 75;
/** Clear of the ends of the road (m) */
const ROAD_END_CLEAR_M = 4;
/** The course is read every so many metres */
const STATION_M = 2;

/** The front row stands this far behind the barrier line, plus up to its jitter; the rows behind it, a row's depth more each */
const FRONT_ROW_M = 0.85;
const FRONT_JITTER_M = 0.5;
const ROW_DEPTH_M = 0.85;
const MAX_ROWS = 4;
/** ...and never nearer to the road's edge than this: the road collider reaches 1.6 m past it (TrackColliderQuery.ts) */
const EDGE_CLEAR_M = 1.65;
/** Nobody stands nearer behind any barrier line of the course than this, whichever stretch they were placed from (m) */
const BARRIER_CLEAR_M = 0.6;
/** Where the barrier is further than this from the centreline there is none at the road: nobody stands there (m) */
const MAX_WALL_M = 21;
/** The barrier line steps from sample to sample: the furthest within this far along the road counts (m) */
const WALL_REACH_M = 4;
/** Shoulder to shoulder along a row (m), and its jitter */
const SPACING_M = 0.56;
const SPACING_JITTER_M = 0.34;
/** No two people nearer than this (m) */
const MIN_APART_M = 0.42;
/** The ground they stand on, against the road beside them: this far under it or over it (m), more the further out */
const GROUND_BELOW_M = 1.6;
const GROUND_ABOVE_M = 2.6;
const GROUND_PER_M = 0.12;
/** Ground steeper than this is a bank or a wall's foot (its normal's y) */
const GROUND_MIN_NY = 0.8;
/** The gap left at a marshal's post (m, each way along the road) */
const POST_GAP_M = 1.6;
/** Corners: from this curvature on people gather, and from this on they stand as deep as they get (1/m) */
const CORNER_FROM = 1 / 300;
const CORNER_FULL = 1 / 90;
/** They stand by a corner's approach and exit too, thinning out over this far (m) */
const CORNER_REACH_M = 26;
/** One in so many is a child, in the front rows */
const CHILD_SHARE = 0.09;

/** One spectator at the roadside */
export interface RoadsidePerson {
  x: number;
  y: number;
  z: number;
  /** Which way they face (rad, 0 = +z, as the figure's) */
  yaw: number;
  /** Along the road from the start line (m; negative short of it) */
  s: number;
  /** Side of the road: +1 the binormal's (right), -1 the other */
  side: 1 | -1;
  /** 0 at the barrier, 1 to 3 behind it */
  row: number;
  /** From the centreline (m) */
  lateralM: number;
  /** Height against the figure's 1.77 m */
  scale: number;
  /** A share in 0..1: drawn when below the tier's density. Lower at the barrier, so a thin crowd still lines the road */
  keep: number;
}

export interface RoadsideOptions {
  budget?: number;
  /** Marshals' posts: a gap is left there (their distance along the loop and side of the road) */
  posts?: readonly { s: number; side: 1 | -1 }[];
  /** Places already taken: the circuit's own people */
  taken?: (x: number, z: number) => boolean;
}

/** Seeded random numbers (mulberry32) */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (x: number, a: number, b: number) => THREE.MathUtils.smoothstep(x, a, b);

/** Smooth noise along the road in 0..1: random values `waveM` apart, eased between */
function noiseAlong(random: () => number, fromM: number, toM: number, waveM: number): (s: number) => number {
  const values = Array.from({ length: Math.ceil((toM - fromM) / waveM) + 2 }, random);
  return (s) => {
    const u = Math.min(Math.max(0, (s - fromM) / waveM), values.length - 1.001);
    const i = Math.floor(u);
    const f = u - i;
    return values[i] + (values[i + 1] - values[i]) * f * f * (3 - 2 * f);
  };
}

/** One cross-section of the loop, on the ground plan: its centre, unit tangent and unit right */
interface Station {
  s: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  half: number;
  /** Barrier line each side, from the centreline (m); NaN where there is none at the road */
  wallL: number;
  wallR: number;
  driven: boolean;
}

function stationAt(track: BuiltTrackData, s: number, driven: boolean): Station {
  const sp = track.getSampleAtDistance(s);
  const tl = Math.hypot(sp.tangent.x, sp.tangent.z) || 1;
  const rl = Math.hypot(sp.binormal.x, sp.binormal.z) || 1;
  const half = sp.width / 2;
  const wall = (w: number | undefined, runoff: number | undefined) => {
    const at = w !== undefined && Number.isFinite(w) ? Math.max(w, half) : half + (runoff ?? 3);
    return at > MAX_WALL_M ? NaN : at;
  };
  return {
    s,
    x: sp.position.x,
    y: sp.position.y,
    z: sp.position.z,
    tx: sp.tangent.x / tl,
    tz: sp.tangent.z / tl,
    rx: sp.binormal.x / rl,
    rz: sp.binormal.z / rl,
    half,
    wallL: wall(sp.wallLeftM, sp.runoffLeftM),
    wallR: wall(sp.wallRightM, sp.runoffRightM),
    driven,
  };
}

/** Things on the ground plan by the square cell they lie in */
class PlanGrid<T extends { x: number; z: number }> {
  private readonly cells = new Map<number, T[]>();
  constructor(private readonly cellM: number) {}
  /** One number for a cell (up to 2^20 of them each way from the middle) */
  private static key(ix: number, iz: number): number {
    return (ix + 0x100000) * 0x200000 + iz + 0x100000;
  }
  add(item: T): void {
    const key = PlanGrid.key(Math.floor(item.x / this.cellM), Math.floor(item.z / this.cellM));
    const cell = this.cells.get(key);
    if (cell) cell.push(item);
    else this.cells.set(key, [item]);
  }
  /** Whether `test` holds for anything within a cell's size of (x, z) */
  some(x: number, z: number, test: (item: T) => boolean): boolean {
    const ix = Math.floor(x / this.cellM), iz = Math.floor(z / this.cellM);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (this.cells.get(PlanGrid.key(ix + a, iz + b))?.some(test)) return true;
    return false;
  }
}

/**
 * Where the spectators of a point-to-point course stand; none on a circuit. The same track, ground and seed give the
 * same people. They come in a random order, so any first part of the list is spread over the whole course.
 */
export function placeRoadsideCrowd(track: BuiltTrackData, ground: GroundQuery, seed: number, options: RoadsideOptions = {}): RoadsidePerson[] {
  const course = track.pointToPoint;
  if (!course) return [];
  const loopM = track.totalLengthM;
  const fromS = Math.max(-BEFORE_START_M, course.startS - loopM + ROAD_END_CLEAR_M);
  const toS = Math.min(course.finishS + PAST_FINISH_M, course.endS - ROAD_END_CLEAR_M);
  const random = seededRandom(seed);

  // The whole loop, to keep people off all of it: the road that is driven with its barriers, and the line that isn't
  const near = new PlanGrid<Station>(MAX_WALL_M + 6);
  for (let s = 0; s < loopM; s += STATION_M) near.add(stationAt(track, s, !inDeadZone(course, s)));
  const onTheRoad = (x: number, z: number): boolean =>
    near.some(x, z, (st) => {
      const dx = x - st.x, dz = z - st.z;
      if (Math.abs(dx * st.tx + dz * st.tz) > STATION_M + 0.2) return false;
      const lat = dx * st.rx + dz * st.rz;
      const wall = lat > 0 ? st.wallR : st.wallL;
      return Math.abs(lat) < (!st.driven || Number.isNaN(wall) ? st.half + EDGE_CLEAR_M : Math.max(wall + BARRIER_CLEAR_M, st.half + 1));
    });

  // The stretch people stand along
  const line: Station[] = [];
  for (let s = fromS; s <= toS; s += STATION_M) line.push(stationAt(track, s, true));
  const n = line.length;
  if (n < 3) return [];
  const at = (s: number) => Math.min(n - 1, Math.max(0, Math.round((s - fromS) / STATION_M)));
  // Turning to the right (1/m), from the road itself, over 20 m; then how much of a corner each place is by, 0..1
  const bend = line.map((_, i) => {
    const a = line[Math.max(0, i - 5)], b = line[Math.min(n - 1, i + 5)];
    return Math.asin(Math.max(-1, Math.min(1, b.tx * a.rx + b.tz * a.rz))) / Math.max(STATION_M, b.s - a.s);
  });
  const reach = Math.round(CORNER_REACH_M / STATION_M);
  const cornerBy = (sign: 1 | -1) =>
    line.map((_, i) => {
      let most = 0;
      for (let j = Math.max(0, i - reach); j <= Math.min(n - 1, i + reach); j++)
        most = Math.max(most, smooth(bend[j] * sign, CORNER_FROM, CORNER_FULL) * (1 - Math.abs(j - i) / (reach + 1)));
      return most;
    });
  const rightHander = cornerBy(1);
  const leftHander = cornerBy(-1);
  const wallReach = Math.round(WALL_REACH_M / STATION_M);
  /** The barrier line on a side, the furthest nearby; NaN where any of it is away from the road */
  const wallsOf = (side: 1 | -1) =>
    line.map((_, i) => {
      let most = 0;
      for (let j = Math.max(0, i - wallReach); j <= Math.min(n - 1, i + wallReach); j++) most = Math.max(most, side > 0 ? line[j].wallR : line[j].wallL);
      return most;
    });

  const hit = createGroundHit();
  const people: RoadsidePerson[] = [];
  const placed = new PlanGrid<RoadsidePerson>(MIN_APART_M);
  for (const side of [-1, 1] as const) {
    const walls = wallsOf(side);
    const groups = noiseAlong(random, fromS, toS, 17);
    const finer = noiseAlong(random, fromS, toS, 5);
    const gaps = (options.posts ?? []).filter((p) => p.side === side).map((p) => (p.s > toS + POST_GAP_M ? p.s - loopM : p.s));
    /** How many deep they stand here: a whole row is full, a part of one is that share of it */
    const depthAt = (s: number, i: number): number => {
      const group = 0.1 + 2.4 * smooth(0.7 * groups(s) + 0.3 * finer(s), 0.4, 0.68);
      const outside = side > 0 ? leftHander[i] : rightHander[i];
      const inside = side > 0 ? rightHander[i] : leftHander[i];
      const loose = 0.7 + 0.5 * finer(s);
      const start = smooth(s, -BEFORE_START_M - 20, -12) * (1 - smooth(s, 30, 85));
      const finish = smooth(s, course.finishS - 75, course.finishS - 20) * (1 - smooth(s, course.finishS + 25, course.finishS + PAST_FINISH_M + 10));
      return Math.max(group, outside * 3.4 * loose, inside * 1.7 * loose, (3.9 + 0.1 * loose) * Math.max(start, finish));
    };
    for (let row = 0; row < MAX_ROWS; row++) {
      let s = fromS + random() * SPACING_M;
      while (s <= toS) {
        // (every place draws the same random numbers whatever becomes of it)
        const i = at(s);
        const st = line[i];
        const [apart, there, out, turn, tall, kept] = [random(), random(), random(), random(), random(), random()];
        const lateral = Math.max((walls[i] || 0) + FRONT_ROW_M, st.half + EDGE_CLEAR_M) + row * ROW_DEPTH_M + out * FRONT_JITTER_M;
        const here = s;
        // Shoulder to shoulder where they stand: further round the outside of a bend than along its middle
        s += (SPACING_M + SPACING_JITTER_M * apart) / Math.min(2.5, Math.max(0.5, 1 - side * bend[i] * lateral));
        if (Number.isNaN(walls[i]) || there >= (depthAt(here, i) - row) * 0.94) continue;
        if (gaps.some((g) => Math.abs(g - here) < POST_GAP_M)) continue;
        const along = here - st.s;
        const roadX = st.x + st.tx * along, roadZ = st.z + st.tz * along;
        const x = roadX + st.rx * lateral * side;
        const z = roadZ + st.rz * lateral * side;
        if (onTheRoad(x, z) || options.taken?.(x, z)) continue;
        if (placed.some(x, z, (p) => Math.hypot(p.x - x, p.z - z) < MIN_APART_M)) continue;
        if (!ground.query(x, z, st.y + 6, hit) || hit.source === "flat") continue;
        // A road, a kerb or a pit lane behind the barrier is somebody else's way through
        if (hit.surface === "road" || hit.surface === "kerb" || hit.surface === "sausage" || hit.surface === "pitlane") continue;
        const slack = GROUND_PER_M * (lateral - st.half);
        if (hit.ny < GROUND_MIN_NY || hit.height < st.y - GROUND_BELOW_M - slack || hit.height > st.y + GROUND_ABOVE_M + slack) continue;
        // Facing the road, a little toward where the cars come from
        const aim = lateral * (0.22 + (turn - 0.5) * 0.75);
        const child = row < 2 && tall < CHILD_SHARE;
        const person: RoadsidePerson = {
          x,
          y: hit.height,
          z,
          yaw: Math.atan2(roadX - st.tx * aim - x, roadZ - st.tz * aim - z),
          s: here,
          side,
          row,
          lateralM: lateral,
          scale: child ? 0.6 + (tall / CHILD_SHARE) * 0.2 : 0.93 + ((tall - CHILD_SHARE) / (1 - CHILD_SHARE)) * 0.14,
          keep: 0.7 * kept + 0.1 * row,
        };
        people.push(person);
        placed.add(person);
      }
    }
  }

  // A random order, and the budget its first part
  for (let i = people.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [people[i], people[j]] = [people[j], people[i]];
  }
  return people.slice(0, Math.max(0, options.budget ?? ROADSIDE_BUDGET));
}

// ── On the circuit's model ───────────────────────────────────────────────────────────────────────────────────────

/** What a figure takes up: this far round it, from over its ankles to its head (m; the head by its height) */
const BODY_RADIUS_M = 0.2;
const BODY_FROM_M = 0.38;
const BODY_TO_M = 1.7;
/** Drawn ground this far under or over the colliders' is what they stand on (m) */
const FEET_DOWN_M = 0.9;
const FEET_UP_M = 0.38;
/** Low plants people stand in: they are in nobody's way */
const LOW_PLANTS_RE = /grass|gras\b|flower|weed|clover|fern/i;
/** Triangles looked at between two yields */
const SETTLE_SLICE = 512;

/** The meshes a figure could stand in: the drawn ones, without the colliders and the moving parts */
export function drawnMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry?.getAttribute("position") && !/^Track_(Collider|Surface)/.test(mesh.name)) out.push(mesh);
  });
  return out;
}

export interface Settled {
  /** 1 for a person standing in something */
  blocked: Uint8Array;
  /** The drawn ground under each, NaN where there is none near the colliders' */
  groundY: Float32Array;
}

/**
 * Looks through `meshes` for what the people at `places` (x, y, z, one more number each) stand on and in, filling `out`
 * as it goes; yields every few hundred triangles, so it can be spread over frames. `scales`: each one's height.
 */
export function* settleOnModel(meshes: readonly THREE.Mesh[], places: ArrayLike<number>, scales: ArrayLike<number>, out: Settled): Generator<void, void, void> {
  const count = out.blocked.length;
  out.groundY.fill(NaN);
  if (count === 0) return;
  // The people by square cells, as linked lists: each cell's first, and each one's next
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    minX = Math.min(minX, places[i * 4]);
    maxX = Math.max(maxX, places[i * 4]);
    minZ = Math.min(minZ, places[i * 4 + 2]);
    maxZ = Math.max(maxZ, places[i * 4 + 2]);
  }
  minX -= 1; minZ -= 1; maxX += 1; maxZ += 1;
  const cellM = Math.max(2, Math.sqrt(((maxX - minX) * (maxZ - minZ)) / 250_000));
  const nx = Math.ceil((maxX - minX) / cellM), nz = Math.ceil((maxZ - minZ) / cellM);
  const first = new Int32Array(nx * nz).fill(-1);
  const next = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    const c = Math.floor((places[i * 4 + 2] - minZ) / cellM) * nx + Math.floor((places[i * 4] - minX) / cellM);
    next[i] = first[c];
    first[c] = i;
  }
  /** Whether anybody is in the cells under a box on the ground plan */
  const anybodyIn = (x0: number, z0: number, x1: number, z1: number): boolean => {
    const cx0 = Math.max(0, Math.floor((x0 - BODY_RADIUS_M - minX) / cellM)), cx1 = Math.min(nx - 1, Math.floor((x1 + BODY_RADIUS_M - minX) / cellM));
    const cz0 = Math.max(0, Math.floor((z0 - BODY_RADIUS_M - minZ) / cellM)), cz1 = Math.min(nz - 1, Math.floor((z1 + BODY_RADIUS_M - minZ) / cellM));
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) if (first[cz * nx + cx] >= 0) return true;
    return false;
  };

  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const poly = new Float64Array(24), cut = new Float64Array(24);
  const triangle = (blocks: boolean) => {
    const x0 = Math.min(a.x, b.x, c.x) - BODY_RADIUS_M, x1 = Math.max(a.x, b.x, c.x) + BODY_RADIUS_M;
    const z0 = Math.min(a.z, b.z, c.z) - BODY_RADIUS_M, z1 = Math.max(a.z, b.z, c.z) + BODY_RADIUS_M;
    if (!(x1 >= minX && x0 <= maxX && z1 >= minZ && z0 <= maxZ)) return;
    const y0 = Math.min(a.y, b.y, c.y), y1 = Math.max(a.y, b.y, c.y);
    const cx0 = Math.max(0, Math.floor((x0 - minX) / cellM)), cx1 = Math.min(nx - 1, Math.floor((x1 - minX) / cellM));
    const cz0 = Math.max(0, Math.floor((z0 - minZ) / cellM)), cz1 = Math.min(nz - 1, Math.floor((z1 - minZ) / cellM));
    for (let cz = cz0; cz <= cz1; cz++)
      for (let cx = cx0; cx <= cx1; cx++)
        for (let i = first[cz * nx + cx]; i >= 0; i = next[i]) {
          const px = places[i * 4], py = places[i * 4 + 1], pz = places[i * 4 + 2];
          if (px < x0 || px > x1 || pz < z0 || pz > z1 || y1 < py - FEET_DOWN_M || y0 > py + BODY_TO_M) continue;
          // Ground: a face under the feet that looks up or down (its height at this point)
          const det = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
          if (Math.abs(det) > 1e-9) {
            const u = ((px - a.x) * (c.z - a.z) - (c.x - a.x) * (pz - a.z)) / det;
            const v = ((b.x - a.x) * (pz - a.z) - (px - a.x) * (b.z - a.z)) / det;
            if (u >= 0 && v >= 0 && u + v <= 1) {
              const y = a.y + u * (b.y - a.y) + v * (c.y - a.y);
              const flat = Math.abs(det) >= 0.7 * _n.crossVectors(_e1.subVectors(b, a), _e2.subVectors(c, a)).length();
              if (flat && y >= py - FEET_DOWN_M && y <= py + FEET_UP_M && !(y <= out.groundY[i])) out.groundY[i] = y;
            }
          }
          if (blocks && !out.blocked[i] && touchesBody(px, pz, py + BODY_FROM_M, py + BODY_TO_M * scales[i])) out.blocked[i] = 1;
        }
  };
  /** Whether the triangle, cut to the heights between `lo` and `hi`, comes within a body's radius of the point */
  const touchesBody = (px: number, pz: number, lo: number, hi: number): boolean => {
    a.toArray(poly, 0);
    b.toArray(poly, 3);
    c.toArray(poly, 6);
    let m = 3;
    for (const [level, sign] of [[lo, 1], [hi, -1]] as const) {
      let k = 0;
      for (let i = 0; i < m; i++) {
        const p = i * 3, q = ((i + 1) % m) * 3;
        const dp = (poly[p + 1] - level) * sign, dq = (poly[q + 1] - level) * sign;
        if (dp >= 0) {
          cut.set(poly.subarray(p, p + 3), k * 3);
          k++;
        }
        if (dp >= 0 !== dq >= 0) {
          const f = dp / (dp - dq);
          for (let j = 0; j < 3; j++) cut[k * 3 + j] = poly[p + j] + (poly[q + j] - poly[p + j]) * f;
          k++;
        }
      }
      if (k === 0) return false;
      m = k;
      poly.set(cut.subarray(0, m * 3));
    }
    let sides = 0;
    for (let i = 0; i < m; i++) {
      const p = i * 3, q = ((i + 1) % m) * 3;
      const ex = poly[q] - poly[p], ez = poly[q + 2] - poly[p + 2];
      const dx = px - poly[p], dz = pz - poly[p + 2];
      const t = Math.max(0, Math.min(1, (dx * ex + dz * ez) / (ex * ex + ez * ez || 1)));
      if ((dx - ex * t) ** 2 + (dz - ez * t) ** 2 < BODY_RADIUS_M * BODY_RADIUS_M) return true;
      sides += Math.sign(ex * dz - ez * dx);
    }
    return Math.abs(sides) === m;
  };

  let sinceYield = 0;
  const box = new THREE.Box3(), world = new THREE.Box3();
  const m4 = new THREE.Matrix4();
  for (const mesh of meshes) {
    const g = mesh.geometry;
    const pos = g.getAttribute("position") as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const index = g.index;
    const tris = Math.floor((index ? index.count : pos.count) / 3);
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const blocks = !materials.every((m) => LOW_PLANTS_RE.test(m?.name ?? ""));
    const inst = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
    // (a geometry with no box of its own costs a pass over its corners; instances need it, a plain mesh goes without)
    if (g.boundingBox) box.copy(g.boundingBox);
    else if (inst) box.setFromBufferAttribute(pos as THREE.BufferAttribute);
    else box.makeEmpty();
    for (let k = 0; k < (inst ? inst.count : 1); k++) {
      if (inst) {
        inst.getMatrixAt(k, m4);
        m4.premultiply(mesh.matrixWorld);
      } else m4.copy(mesh.matrixWorld);
      if (++sinceYield % SETTLE_SLICE === 0) yield;
      if (!box.isEmpty()) {
        world.copy(box).applyMatrix4(m4);
        if (!anybodyIn(world.min.x, world.min.z, world.max.x, world.max.z)) continue;
      }
      for (let t = 0; t < tris; t++) {
        const i0 = index ? index.getX(t * 3) : t * 3;
        const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(m4);
        b.fromBufferAttribute(pos, i1).applyMatrix4(m4);
        c.fromBufferAttribute(pos, i2).applyMatrix4(m4);
        triangle(blocks);
        if (++sinceYield % SETTLE_SLICE === 0) yield;
      }
    }
  }
}
const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3(), _n = new THREE.Vector3();

// ── A cheer ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** How fast a cheer goes up (a share of the whole a second), how long it holds, and how long the whole of one dies down */
const CHEER_RISE_PER_S = 3.5;
const CHEER_HOLD_S = 1.4;
const CHEER_FALL_S = 5;
const CHEER_LATE_S = 0.8;

/** The crowd's cheer: raised in a moment, held a little, dying down over a few seconds */
export class CrowdCheer {
  level = 0;
  /** The level as the last to join in have it: up over CHEER_LATE_S, and down with the others */
  late = 0;
  private peak = 0;
  private held = 0;

  /** A cheer of `level` (0..1). A smaller one than what is under way changes nothing */
  raise(level: number): void {
    const to = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    if (to <= 0 || to < Math.max(this.peak, this.level)) return;
    this.peak = to;
    this.held = CHEER_HOLD_S;
  }

  /** `dtS` seconds on; returns the level now */
  step(dtS: number): number {
    if (this.peak > 0) {
      this.level = Math.min(this.peak, this.level + CHEER_RISE_PER_S * dtS);
      if (this.level >= this.peak && (this.held -= dtS) <= 0) this.peak = 0;
    } else this.level = Math.max(0, this.level - dtS / CHEER_FALL_S);
    this.late = Math.min(this.level, this.late + dtS / CHEER_LATE_S);
    return this.level;
  }
}
