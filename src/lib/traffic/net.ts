/**
 * The lanes a free-roam map's traffic drives: the map's traffic.json (scripts/tracks/traffic_from_xodr.py and
 * traffic-ground.ts, from the city's own road file), read into the shape the simulation wants. Streets are lanes with a
 * junction at each end, and every way from a lane into another through a junction is a lane of its own. No DOM, no
 * three.js.
 */

/** As the file has it */
export interface TrafficJson {
  version: 1;
  lanes: {
    /** The lane's middle: x, y, z of its start and the step from each point to the next (cm) */
    p: number[];
    /** The speed limit (m/s) */
    v: number;
    /** The lanes it leads into */
    n: number[];
    /** A way through a junction: the junction, and to which side it turns (-1 left, 1 right) */
    j?: number;
    t?: -1 | 1;
    /** What it waits for: a light (the light's junction and turn, traffic/lights.ts), or 1: a stop sign */
    c?: [junction: number, turn: number] | 1;
    /** The ways it crosses (each pair once): the other, from and to along this one and along that one (m), kind, right of way */
    x?: number[][];
    /** The lanes to its left and right in its own direction, and the first one of the other direction */
    l?: number;
    r?: number;
    o?: number;
    /** From its middle to the kerb on the left and on the right (m) */
    w?: [left: number, right: number];
  }[];
  /** Parking spaces in rows: x, z of the first, the step to the next, how many, the way the cars look (degrees), y of the first and the last */
  rows: number[][];
  /** Which squares are inside a building: a bit each, along x then z */
  hides: { x: number; z: number; cell: number; nx: number; nz: number; bits: string };
}

/** Two ways through a junction that are in each other's way */
export const CROSSES = 0;
export const MERGES = 1;
export const PARTS = 2;

export interface Crossing {
  other: number;
  /** Where along this way a car is in the other's way (m), and the same along the other */
  from: number;
  to: number;
  otherFrom: number;
  otherTo: number;
  /** `CROSSES`, `MERGES` (both lead into one lane) or `PARTS` (both come from one) */
  kind: number;
  /** 1: this one gives way, 0: the other does, 2: whoever is there first goes first */
  gives: number;
}

export interface Lane {
  id: number;
  lengthM: number;
  speedMs: number;
  next: number[];
  /** The lanes that lead into it */
  from: number[];
  /** -1: a street's lane, else the junction this is a way through */
  junction: number;
  turn: number;
  /** Its light's junction (-1: none) and turn */
  light: number;
  lightTurn: number;
  stop: boolean;
  left: number;
  right: number;
  against: number;
  roomLeftM: number;
  roomRightM: number;
  /** A way's number among its junction's ways, and where it and each of those others are in each other's way */
  place: number;
  versus: Crossing[][];
  /** x, y, z of each point, how far along each is (m), and how fast a car may be there for the bends from there on (m/s) */
  points: Float32Array;
  at: Float32Array;
  bend: Float32Array;
  /** Its tightest bend (m), and how fast that lets a car go (m/s) */
  radiusM: number;
  slowMs: number;
}

export interface TrafficNet {
  lanes: Lane[];
  junctions: number;
  bays: ParkingBays;
  hides: HidingGrid;
}

/** The parking spaces: x, y, z and the way the car looks (rad, 0 = +x, a quarter turn = +z) of each */
export interface ParkingBays {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  look: Float32Array;
  /** How much the road climbs there the way the car looks, as a slope */
  climb: Float32Array;
}

/** A bend is taken at this much to the side (m/s2), and slowed down for at this much (m/s2) */
const BEND_SIDE_MS2 = 2.5;
export const BEND_BRAKE_MS2 = 1.5;
/** A bend is read over this far either side of a point (m): the kept points are good to 2 cm */
const BEND_REACH_M = 2.2;

/** A place on a lane: where it is and which way the lane runs there (unit, on the ground plane) */
export interface LanePlace {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** The place `s` metres along a lane (its ends run on straight), into `out`. `hint`: the point to look from; returns the one found */
export function laneAt(lane: Lane, s: number, hint: number, out: LanePlace): number {
  const { points: p, at } = lane;
  const last = at.length - 1;
  let i = hint < 1 ? 1 : hint > last ? last : hint;
  while (i < last && at[i] < s) i++;
  while (i > 1 && at[i - 1] > s) i--;
  const k = i * 3;
  const span = at[i] - at[i - 1];
  const t = (s - at[i - 1]) / span;
  const dx = p[k] - p[k - 3];
  const dz = p[k + 2] - p[k - 1];
  out.x = p[k - 3] + t * dx;
  out.y = p[k - 2] + t * (p[k + 1] - p[k - 2]);
  out.z = p[k - 1] + t * dz;
  out.dirX = dx / span;
  out.dirZ = dz / span;
  return i;
}

/** A lorry or a bus has more than this between its axles (m) */
export const LONG_BASE_M = 3.6;
/** The widest a long car swings out in a turn (m) */
const SWING_MOST_M = 1.5;

/**
 * How far to the side of a way's middle a car's front axle goes (m, + to the right): out in a turn, as its rear axle cuts
 * in, and until that is through. `s`: how far along the way the front axle is, on beyond its end
 */
export function swingAt(way: Lane, s: number, baseM: number): number {
  const over = way.lengthM + baseM;
  if (way.turn === 0 || s <= 0 || s >= over) return 0;
  const half = Math.sin((Math.PI * s) / over);
  // (a short one hardly has to)
  const share = baseM > LONG_BASE_M ? 3 : 8;
  return -way.turn * Math.min((baseM * baseM) / (share * way.radiusM), SWING_MOST_M) * half * half;
}

/** How fast a car may be `s` metres along a lane for the bends from there on (m/s) */
export function bendSpeed(lane: Lane, s: number, hint: number): number {
  const { at, bend } = lane;
  const i = hint < 1 ? 1 : hint >= at.length ? at.length - 1 : hint;
  const t = Math.min(Math.max((s - at[i - 1]) / (at[i] - at[i - 1]), 0), 1);
  return bend[i - 1] + (bend[i] - bend[i - 1]) * t;
}

function bendsOf(lane: Lane): void {
  const { at, bend, lengthM } = lane;
  const a: LanePlace = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  const b: LanePlace = { ...a };
  const c: LanePlace = { ...a };
  lane.radiusM = Infinity;
  for (let i = 0; i < at.length; i++) {
    const s = Math.min(Math.max(at[i], BEND_REACH_M), Math.max(lengthM - BEND_REACH_M, BEND_REACH_M));
    laneAt(lane, s - BEND_REACH_M, i, a);
    laneAt(lane, s, i, b);
    laneAt(lane, s + BEND_REACH_M, i, c);
    // The circle through the three
    const ab = Math.hypot(b.x - a.x, b.z - a.z);
    const bc = Math.hypot(c.x - b.x, c.z - b.z);
    const ca = Math.hypot(a.x - c.x, a.z - c.z);
    const twice = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
    const radius = twice > 1e-4 ? (ab * bc * ca) / (2 * twice) : Infinity;
    lane.radiusM = Math.min(lane.radiusM, radius);
    bend[i] = Math.sqrt(BEND_SIDE_MS2 * Math.min(radius, 1e4));
  }
  lane.slowMs = Math.min(lane.speedMs, Math.sqrt(BEND_SIDE_MS2 * Math.min(lane.radiusM, 1e4)));
  for (let i = at.length - 2; i >= 0; i--) bend[i] = Math.min(bend[i], Math.sqrt(bend[i + 1] ** 2 + 2 * BEND_BRAKE_MS2 * (at[i + 1] - at[i])));
}

export function parseTraffic(json: TrafficJson): TrafficNet {
  const lanes = json.lanes.map((raw, id): Lane => {
    const n = raw.p.length / 3;
    const points = new Float32Array(n * 3);
    const at = new Float32Array(n);
    let [x, y, z] = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      x += raw.p[i * 3];
      y += raw.p[i * 3 + 1];
      z += raw.p[i * 3 + 2];
      points[i * 3] = x / 100;
      points[i * 3 + 1] = y / 100;
      points[i * 3 + 2] = z / 100;
      if (i > 0) at[i] = at[i - 1] + Math.max(Math.hypot(raw.p[i * 3], raw.p[i * 3 + 2]) / 100, 1e-3);
    }
    const c = raw.c;
    return {
      id,
      lengthM: at[n - 1],
      speedMs: raw.v,
      next: raw.n,
      from: [],
      junction: raw.j ?? -1,
      turn: raw.t ?? 0,
      light: Array.isArray(c) ? c[0] : -1,
      lightTurn: Array.isArray(c) ? c[1] : 0,
      stop: c === 1,
      left: raw.l ?? -1,
      right: raw.r ?? -1,
      against: raw.o ?? -1,
      roomLeftM: raw.w?.[0] ?? 0,
      roomRightM: raw.w?.[1] ?? 0,
      place: -1,
      versus: [],
      points,
      at,
      bend: new Float32Array(n),
      radiusM: Infinity,
      slowMs: Infinity,
    };
  });
  const ways: number[] = [];
  for (const lane of lanes) {
    if (lane.junction < 0) continue;
    ways[lane.junction] ??= 0;
    lane.place = ways[lane.junction]++;
  }
  json.lanes.forEach((raw, id) => {
    for (const to of raw.n) lanes[to].from.push(id);
    for (const [other, from, to, otherFrom, otherTo, kind, gives] of raw.x ?? []) {
      (lanes[id].versus[lanes[other].place] ??= []).push({ other, from, to, otherFrom, otherTo, kind, gives });
      (lanes[other].versus[lanes[id].place] ??= []).push({ other: id, from: otherFrom, to: otherTo, otherFrom: from, otherTo: to, kind, gives: gives === 2 ? 2 : 1 - gives });
    }
  });
  for (const lane of lanes) bendsOf(lane);
  return { lanes, junctions: ways.length, bays: baysOf(json.rows), hides: new HidingGrid(json.hides) };
}

function baysOf(rows: number[][]): ParkingBays {
  const count = rows.reduce((n, r) => n + r[4], 0);
  const bays: ParkingBays = { count, x: new Float32Array(count), y: new Float32Array(count), z: new Float32Array(count), look: new Float32Array(count), climb: new Float32Array(count) };
  let k = 0;
  for (const [x, z, dx, dz, n, look, y0, y1] of rows) {
    // A row along the kerb climbs as its cars do; one of cars side by side says nothing of it
    const along = dx * Math.cos((look * Math.PI) / 180) + dz * Math.sin((look * Math.PI) / 180);
    const climb = n > 1 && Math.abs(along) > 3 ? (y1 - y0) / (n - 1) / along : 0;
    for (let i = 0; i < n; i++, k++) {
      bays.x[k] = x + dx * i;
      bays.z[k] = z + dz * i;
      bays.y[k] = n > 1 ? y0 + ((y1 - y0) * i) / (n - 1) : y0;
      bays.look[k] = (look * Math.PI) / 180;
      bays.climb[k] = climb;
    }
  }
  return bays;
}

/** What the buildings hide, seen from the street: squares that are wholly inside one */
export class HidingGrid {
  private readonly bits: Uint8Array;
  private readonly x: number;
  private readonly z: number;
  private readonly cell: number;
  private readonly nx: number;
  private readonly nz: number;

  constructor(json: TrafficJson["hides"]) {
    ({ x: this.x, z: this.z, cell: this.cell, nx: this.nx, nz: this.nz } = json);
    const raw = atob(json.bits);
    this.bits = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) this.bits[i] = raw.charCodeAt(i);
  }

  /** Whether a point is inside a building */
  inside(x: number, z: number): boolean {
    const i = Math.floor((x - this.x) / this.cell);
    const k = Math.floor((z - this.z) / this.cell);
    if (i < 0 || k < 0 || i >= this.nx || k >= this.nz) return false;
    const at = k * this.nx + i;
    return (this.bits[at >> 3] & (1 << (at & 7))) !== 0;
  }

  /** Whether a building stands between two points on the ground plane */
  hidden(ax: number, az: number, bx: number, bz: number): boolean {
    const { cell, nx, nz, bits } = this;
    let i = Math.floor((ax - this.x) / cell);
    let k = Math.floor((az - this.z) / cell);
    const i1 = Math.floor((bx - this.x) / cell);
    const k1 = Math.floor((bz - this.z) / cell);
    const dx = bx - ax;
    const dz = bz - az;
    const stepX = dx > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const acrossX = dx === 0 ? Infinity : cell / Math.abs(dx);
    const acrossZ = dz === 0 ? Infinity : cell / Math.abs(dz);
    let toX = dx === 0 ? Infinity : ((this.x + (i + (dx > 0 ? 1 : 0)) * cell - ax) / dx);
    let toZ = dz === 0 ? Infinity : ((this.z + (k + (dz > 0 ? 1 : 0)) * cell - az) / dz);
    for (let n = Math.abs(i1 - i) + Math.abs(k1 - k); n >= 0; n--) {
      if (i >= 0 && k >= 0 && i < nx && k < nz) {
        const at = k * nx + i;
        if (bits[at >> 3] & (1 << (at & 7))) return true;
      }
      if (toX < toZ) {
        toX += acrossX;
        i += stepX;
      } else {
        toZ += acrossZ;
        k += stepZ;
      }
    }
    return false;
  }
}
