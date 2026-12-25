/**
 * The HUD's map of a free-roam map (StreetMap.tsx draws it): the streets round the car instead of a circuit's lap. Here
 * is all of it that is not drawing: the cars it shows this frame, the view that turns with the car, the outlines of the
 * streets and junctions, and which of them are near enough to be seen. No DOM, no three.js.
 */
import { onFreeRoamMap } from "@/lib/free-roam";
import { activeStreets, nearestStreet, type Street, type StreetNetwork } from "@/lib/streets";

/** The streets the HUD's map draws; null on a circuit, whose map is its lap */
export const streetMapNet = (): StreetNetwork | null => (onFreeRoamMap() ? activeStreets() : null);

/* ------------------------------------------------------------------------------------------------------------------ */
/* The cars, each drawn frame                                                                                          */
/* ------------------------------------------------------------------------------------------------------------------ */

export interface StreetMapFrame {
  /** The car on screen: the player's, or the one a replay or a spectator follows */
  x: number;
  z: number;
  /** Where its nose points: clockwise from north (-z), rad */
  bearing: number;
  speedKmh: number;
  /** The other cars: the first `count` of a list kept between frames */
  cars: { x: number; z: number; color: string }[];
  count: number;
  /** The city's traffic near the car: the first `trafficCount` of the session's own list */
  traffic?: readonly { x: number; z: number }[];
  trafficCount?: number;
}

interface Place {
  readonly x: number;
  readonly z: number;
}

/** The player's own car on the map while the view follows another one */
const OWN_CAR_COLOR = "#f5f7fa";

const frame: StreetMapFrame = { x: 0, z: 0, bearing: 0, speedKmh: 0, cars: [], count: 0 };
const maps = new Set<(frame: StreetMapFrame) => void>();

function addCar(at: Place, color: string): void {
  const car = (frame.cars[frame.count++] ??= { x: 0, z: 0, color });
  car.x = at.x;
  car.z = at.z;
  car.color = color;
}

/**
 * The session's one line for the map, every frame it draws: the car on screen as drawn, and the others. `followed` is
 * the other car the view is on (null: the player's own), and `own` then the player's car, where there is one. The first
 * `trafficCount` of `traffic` are small dots.
 */
export function feedStreetMap(
  at: Place,
  turn: { readonly x: number; readonly y: number; readonly z: number; readonly w: number },
  speedKmh: number,
  others: readonly { peerId: string; position: Place; teamColorHex: string; ghost?: boolean }[],
  followed: string | null,
  own: Place | null,
  traffic?: readonly Place[],
  trafficCount = 0
): void {
  if (maps.size === 0) return;
  // A place that is none (a car being put somewhere else) would stay in the view's turn for good: the last frame stands
  if (!Number.isFinite(at.x + at.z + turn.x + turn.y + turn.z + turn.w)) return;
  frame.x = at.x;
  frame.z = at.z;
  // The car's +z axis on the ground plane. Standing on its nose it points nowhere: the last bearing stays
  const noseX = 2 * (turn.x * turn.z + turn.w * turn.y);
  const noseZ = 1 - 2 * (turn.x * turn.x + turn.y * turn.y);
  if (noseX * noseX + noseZ * noseZ > 0.01) frame.bearing = Math.atan2(noseX, -noseZ);
  frame.speedKmh = speedKmh;
  frame.count = 0;
  for (let i = 0; i < others.length; i++) {
    const p = others[i];
    if (!p.ghost && p.peerId !== followed) addCar(p.position, p.teamColorHex);
  }
  if (own && followed !== null) addCar(own, OWN_CAR_COLOR);
  frame.traffic = traffic;
  frame.trafficCount = trafficCount;
  for (const draw of maps) draw(frame);
}

/** Has `draw` called with every frame's cars, inside that frame. Returns what stops it */
export function watchStreetMap(draw: (frame: StreetMapFrame) => void): () => void {
  maps.add(draw);
  return () => maps.delete(draw);
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The view                                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

/** The map follows the car's nose with this lag (s), so a kerb or a twitch does not shake the whole city */
const TURN_LAG_S = 0.08;
/** Up to the first speed the map keeps its town scale; from there it opens to `STREET_MAP_ZOOM` at the second (km/h) */
const ZOOM_FROM_KMH = 80;
const ZOOM_TO_KMH = 190;
export const STREET_MAP_ZOOM = 1.5;
const ZOOM_LAG_S = 1.2;
/** Further than this in one frame is a jump (put back on the road, another car followed): nothing glides across it (m) */
const JUMP_M = 25;

const wrapped = (rad: number): number => rad - 2 * Math.PI * Math.round(rad / (2 * Math.PI));

/** The place, the turn and the zoom the map is drawn at, following the car without a jolt */
export class StreetMapView {
  x = 0;
  z = 0;
  bearing = 0;
  cos = 1;
  sin = 0;
  /** How many times as much of the city as at town speed: 1 .. `STREET_MAP_ZOOM` */
  zoom = 1;
  private started = false;

  follow(f: StreetMapFrame, dtS: number): void {
    const jumped = !this.started || Math.hypot(f.x - this.x, f.z - this.z) > JUMP_M;
    this.x = f.x;
    this.z = f.z;
    const fast = Math.min(Math.max((Math.abs(f.speedKmh) - ZOOM_FROM_KMH) / (ZOOM_TO_KMH - ZOOM_FROM_KMH), 0), 1);
    const zoom = 1 + (STREET_MAP_ZOOM - 1) * fast * fast * (3 - 2 * fast);
    this.bearing = jumped ? f.bearing : wrapped(this.bearing + wrapped(f.bearing - this.bearing) * (1 - Math.exp(-dtS / TURN_LAG_S)));
    this.zoom = this.started ? this.zoom + (zoom - this.zoom) * (1 - Math.exp(-dtS / ZOOM_LAG_S)) : zoom;
    this.cos = Math.cos(this.bearing);
    this.sin = Math.sin(this.bearing);
    this.started = true;
  }

  /** Metres to the right of the car and below it on the map, for a point on the ground */
  right(x: number, z: number): number {
    return (x - this.x) * this.cos + (z - this.z) * this.sin;
  }
  down(x: number, z: number): number {
    return (z - this.z) * this.cos - (x - this.x) * this.sin;
  }
}

/** Asked again only once the car has gone this far (m) */
const ASK_EVERY_M = 2;
/** From one street's highlight to the next (s) */
const SWAP_S = 0.25;

/** The street the car is on, for its highlight. Crossing a junction, it stays the one the car came from until it is on another */
export class StreetHere {
  id = -1;
  /** The street before it, fading out while `fade` goes from 0 to 1 */
  before = -1;
  fade = 1;
  private x = Infinity;
  private z = Infinity;

  update(net: StreetNetwork, x: number, z: number, dtS: number): void {
    this.fade = Math.min(1, this.fade + dtS / SWAP_S);
    const moved = Math.hypot(x - this.x, z - this.z);
    if (moved < ASK_EVERY_M) return;
    this.x = x;
    this.z = z;
    const near = nearestStreet(net, x, z);
    if (!near) return;
    const street = net.streets[near.street];
    const on = near.distanceM < street.widthM / 2 + 1 && near.s > 0 && near.s < street.lengthM;
    // Off every street (a car park, the grass) none is lit; in a junction the last one is still near
    const id = on ? near.street : near.distanceM < street.widthM / 2 + 14 && moved < JUMP_M ? this.id : -1;
    if (id === this.id) return;
    this.before = this.id;
    this.id = id;
    this.fade = 0;
  }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The outlines                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

/** The outline of a street or a junction: x, z, x, z ..., all of them round the same way, so together they fill as one */
export interface StreetShape {
  points: Float32Array;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** A street reaches this far into its junctions, so no hairline shows between the two (m) */
const OVERLAP_M = 0.6;
/** A kerb is rounded where two streets' edges meet within this of their ends (m); else it runs straight across */
const CORNER_MAX_M = 45;
const CORNER_STEPS = 6;

function shapeOf(points: number[]): StreetShape {
  let area = 0;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  const n = points.length;
  for (let i = 0; i < n; i += 2) {
    const x = points[i];
    const z = points[i + 1];
    area += x * points[(i + 3) % n] - points[(i + 2) % n] * z;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const from = area < 0 ? n - 2 - i : i;
    out[i] = points[from];
    out[i + 1] = points[from + 1];
  }
  return { points: out, minX, minZ, maxX, maxZ };
}

/** A street's pavement, its two edges beside the centre line */
export function streetShape(street: Street): StreetShape {
  const p = street.points;
  const n = p.length / 3;
  const half = street.widthM / 2;
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < n; i++) {
    const before = Math.max(i - 1, 0);
    const after = Math.min(i + 1, n - 1);
    const inX = p[i * 3] - p[before * 3];
    const inZ = p[i * 3 + 2] - p[before * 3 + 2];
    const outX = p[after * 3] - p[i * 3];
    const outZ = p[after * 3 + 2] - p[i * 3 + 2];
    const inL = Math.hypot(inX, inZ) || 1;
    const outL = Math.hypot(outX, outZ) || 1;
    // The way through the point, and how much further out the edge is on a bend
    let dx = inX / inL + outX / outL;
    let dz = inZ / inL + outZ / outL;
    const l = Math.hypot(dx, dz) || 1;
    const out = half * (i === 0 || i === n - 1 ? 1 : Math.min(2 / l, 1.5));
    dx /= l;
    dz /= l;
    const push = i === 0 && street.a >= 0 ? -OVERLAP_M : i === n - 1 && street.b >= 0 ? OVERLAP_M : 0;
    const x = p[i * 3] + dx * push;
    const z = p[i * 3 + 2] + dz * push;
    right.push(x - dz * out, z + dx * out);
    left.push(x + dz * out, z - dx * out);
  }
  for (let i = left.length - 2; i >= 0; i -= 2) right.push(left[i], left[i + 1]);
  return shapeOf(right);
}

/** A junction's pavement: across the mouth of each street, and round the kerb from one to the next; null with no streets */
export function junctionShape(net: StreetNetwork, id: number): StreetShape | null {
  const mouths: { x: number; z: number; dx: number; dz: number; half: number; angle: number }[] = [];
  const junction = net.junctions[id];
  const seen = new Set<number>();
  for (const s of junction.streets) {
    const { points: p, widthM, a, b } = net.streets[s];
    // (a street that starts and ends here is in the list twice)
    if (seen.has(s)) continue;
    seen.add(s);
    const n = p.length;
    for (const [end, k, next] of [[a, 0, 3], [b, n - 3, n - 6]]) {
      if (end !== id) continue;
      const dx = p[next] - p[k];
      const dz = p[next + 2] - p[k + 2];
      const l = Math.hypot(dx, dz) || 1;
      mouths.push({ x: p[k], z: p[k + 2], dx: dx / l, dz: dz / l, half: widthM / 2, angle: Math.atan2(p[k + 2] - junction.z, p[k] - junction.x) });
    }
  }
  if (mouths.length < 2) return null;
  mouths.sort((m, o) => m.angle - o.angle);
  const out: number[] = [];
  mouths.forEach((m, i) => {
    const o = mouths[(i + 1) % mouths.length];
    const x = m.x - m.dz * m.half;
    const z = m.z + m.dx * m.half;
    out.push(m.x + m.dz * m.half, m.z - m.dx * m.half, x, z);
    // To the near corner of the next mouth: the two edges run on into the junction and the kerb rounds where they meet
    const ox = o.x + o.dz * o.half;
    const oz = o.z - o.dx * o.half;
    const cross = m.dx * o.dz - m.dz * o.dx;
    if (Math.abs(cross) < 0.15) return;
    const t = ((ox - x) * o.dz - (oz - z) * o.dx) / cross;
    const u = ((ox - x) * m.dz - (oz - z) * m.dx) / cross;
    if (t > 0 || u > 0 || t < -CORNER_MAX_M || u < -CORNER_MAX_M) return;
    const cx = x + m.dx * t;
    const cz = z + m.dz * t;
    for (let k = 1; k < CORNER_STEPS; k++) {
      const f = k / CORNER_STEPS;
      const g = 1 - f;
      out.push(g * g * x + 2 * g * f * cx + f * f * ox, g * g * z + 2 * g * f * cz + f * f * oz);
    }
  });
  return shapeOf(out);
}

/** The side of the squares the map is kept in: everything a view from inside one can reach is drawn as one piece (m) */
export const STREET_CELL_M = 200;

/** Every outline of the map, and those in reach of a square of it */
export class StreetShapes {
  /** By street id */
  readonly streets: StreetShape[];
  readonly junctions: StreetShape[];

  constructor(net: StreetNetwork) {
    this.streets = net.streets.map(streetShape);
    this.junctions = net.junctions.map((j) => junctionShape(net, j.id)).filter((s) => s !== null);
  }

  /** What lies within `reachM` of the square `ix`, `iz` */
  near(ix: number, iz: number, reachM: number): StreetShape[] {
    const minX = ix * STREET_CELL_M - reachM;
    const minZ = iz * STREET_CELL_M - reachM;
    const maxX = (ix + 1) * STREET_CELL_M + reachM;
    const maxZ = (iz + 1) * STREET_CELL_M + reachM;
    const inReach = (s: StreetShape) => s.maxX > minX && s.minX < maxX && s.maxZ > minZ && s.minZ < maxZ;
    return [...this.streets.filter(inReach), ...this.junctions.filter(inReach)];
  }
}
