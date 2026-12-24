import type { TrafficCar, TrafficKind } from "./car";

/**
 * What a hit does to a car of the traffic: up to three dents, each a place on its outline, the way it was pushed in and
 * how far. How deep follows the linear law of crash reconstruction, v = b0 + b1 * crush (McHenry's CRASH): the speed is
 * that of the energy the car took. The drawing (render/traffic-material.ts, webgpu/traffic-cars.ts) bends the body by
 * the same numbers. No DOM, no three.js.
 *
 * Places are on the car: x to its left, y up, z ahead of its middle (m).
 */

export const DENTS = 3;
/** x, z, and the push (x, z), whose length is the depth (m) */
export const DENT_FLOATS = 4;

/** Below this speed nothing stays bent (m/s), and how much faster it was for each metre (1/s) */
const B0_MS = 1.6;
const B1_S = 22;
/** Doors give way more easily than a car's ends */
const SIDE_SOFTER = 1.25;
/** A dent that nobody would see (m) */
const LEAST_M = 0.012;
/** As deep as it can get: what is in front of the passengers, and their doors (m) */
const DEEPEST_M: Readonly<Record<TrafficKind, number>> = { car: 0.8, taxi: 0.8, van: 0.6, truck: 0.45, bus: 0.45 };
const DEEPEST_SIDE_M = 0.4;
/** Another hit on the same place makes that dent deeper: this near (m) and from this direction (cosine) */
const SAME_M = 0.7;
const SAME_COS = 0.75;

/** How far a dent reaches, for the drawing and `hurtAt`: into the car (m per m of depth, and m), to its sides (m: whole, none) and up (m: whole, least) */
export const DENT_SHAPE = { inPerM: 2.2, inM: 0.3, asideM: [0.45, 1.3], upM: [0.8, 1.4], upLess: 0.7 } as const;
/** How bad it looks there: from, and per metre of depth */
export const DENT_HURTS = { from: 0.35, perM: 3 } as const;
/** From here on a lamp is broken, or a window: crazed all over (`eases` wide at its edge), and fallen out where it is worse by `band` */
export const BREAKS = { lamp: 0.42, glass: 0.07, eases: 0.07, band: 0.27 } as const;

const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(Math.max((v - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * Something hit the car at a place in the world, pushing it along (nx, nz) (unit, into the car), `impactMs` fast, and
 * weighs `otherKg` (Infinity: a wall)
 */
export function dentCar(car: TrafficCar, x: number, z: number, nx: number, nz: number, impactMs: number, otherKg: number): void {
  // Both bend alike, so each takes half of the energy that goes
  const share = otherKg === Infinity ? 1 : Math.sqrt(otherKg / (2 * (car.massKg + otherKg)));
  const { dirX, dirZ } = car;
  const px = nx * dirZ - nz * dirX;
  const pz = nx * dirX + nz * dirZ;
  const side = Math.abs(px) > Math.abs(pz);
  const depth = Math.min(((impactMs * share - B0_MS) / B1_S) * (side ? SIDE_SOFTER : 1), side ? DEEPEST_SIDE_M : DEEPEST_M[car.kind]);
  if (!(depth >= LEAST_M)) return;
  let ax = (x - car.x) * dirZ - (z - car.z) * dirX;
  let az = (x - car.x) * dirX + (z - car.z) * dirZ;
  // (the place is between two boxes that overlap: out to this one's edge)
  const out = Math.abs(px) * car.halfWidthM + (Math.abs(pz) * car.lengthM) / 2 + ax * px + az * pz;
  ax = Math.min(Math.max(ax - px * out, -car.halfWidthM), car.halfWidthM);
  az = Math.min(Math.max(az - pz * out, -car.lengthM / 2), car.lengthM / 2);
  putDent(car, ax, az, px * depth, pz * depth);
}

/** A dent on the car as numbers: a new one, or an old one made deeper */
export function putDent(car: TrafficCar, x: number, z: number, px: number, pz: number): void {
  const { dents } = car;
  const depth = Math.hypot(px, pz);
  let at = -1;
  let shallow = 0;
  let least = Infinity;
  for (let i = 0; i < DENTS; i++) {
    const k = i * DENT_FLOATS;
    const was = Math.hypot(dents[k + 2], dents[k + 3]);
    if (was === 0) {
      if (at < 0) at = i;
      least = 0;
      break;
    }
    if (was < least) [least, shallow] = [was, i];
    if (Math.hypot(dents[k] - x, dents[k + 1] - z) > SAME_M || (dents[k + 2] * px + dents[k + 3] * pz) / (was * depth) < SAME_COS) continue;
    // The energies add up, on the mean of both places
    const both = Math.hypot(was, depth);
    const side = Math.abs(px) > Math.abs(pz);
    const deep = Math.min(both, Math.max(was, side ? DEEPEST_SIDE_M : DEEPEST_M[car.kind]));
    const w = depth / (was + depth);
    const [qx, qz] = [dents[k + 2] + px, dents[k + 3] + pz];
    const long = Math.hypot(qx, qz);
    dents[k] += (x - dents[k]) * w;
    dents[k + 1] += (z - dents[k + 1]) * w;
    dents[k + 2] = (qx / long) * deep;
    dents[k + 3] = (qz / long) * deep;
    car.knocks++;
    return;
  }
  if (at < 0) {
    if (depth <= least) return;
    at = shallow;
  }
  const k = at * DENT_FLOATS;
  dents[k] = x;
  dents[k + 1] = z;
  dents[k + 2] = px;
  dents[k + 3] = pz;
  car.knocks++;
}

/** How far a dent (at `k` in `dents`) pushes a place on the car in (0: not at all .. 1: as far as it is deep) */
function nearDent(dents: Float32Array, k: number, x: number, y: number, z: number, depth: number): number {
  const nx = dents[k + 2] / depth;
  const nz = dents[k + 3] / depth;
  const rx = x - dents[k];
  const rz = z - dents[k + 1];
  const s = DENT_SHAPE;
  const into = Math.min(Math.max(1 - (rx * nx + rz * nz) / (depth * s.inPerM + s.inM), 0), 1);
  return into * (1 - smooth(s.asideM[0], s.asideM[1], Math.abs(rx * nz - rz * nx))) * (1 - s.upLess * smooth(s.upM[0], s.upM[1], y));
}

/** How badly the car is hurt at a place (0..1), as it is drawn */
export function hurtAt(dents: Float32Array, x: number, y: number, z: number): number {
  let worst = 0;
  for (let k = 0; k < DENTS * DENT_FLOATS; k += DENT_FLOATS) {
    const depth = Math.hypot(dents[k + 2], dents[k + 3]);
    if (depth === 0) break;
    worst = Math.max(worst, nearDent(dents, k, x, y, z, depth) * Math.min(1, DENT_HURTS.from + DENT_HURTS.perM * depth));
  }
  return worst;
}

/** How far a place on the car has moved (m): along x and z into `out` */
export function dentShift(dents: Float32Array, x: number, y: number, z: number, out: { x: number; z: number }): void {
  out.x = out.z = 0;
  for (let k = 0; k < DENTS * DENT_FLOATS; k += DENT_FLOATS) {
    const depth = Math.hypot(dents[k + 2], dents[k + 3]);
    if (depth === 0) break;
    const near = nearDent(dents, k, x, y, z, depth);
    out.x += dents[k + 2] * near;
    out.z += dents[k + 3] * near;
  }
}

/** What is worse on a car than it was, or null: the dent that gained the most, where it is and which way it goes on the car, and how fast it met another car for that, about (m/s) */
export function newestDent(was: Float32Array, now: Float32Array): { x: number; z: number; px: number; pz: number; ms: number } | null {
  let [at, most] = [-1, LEAST_M];
  for (let k = 0; k < DENTS * DENT_FLOATS; k += DENT_FLOATS) {
    // (an old one made deeper keeps its slot; the energies add up)
    const same = Math.hypot(now[k] - was[k], now[k + 1] - was[k + 1]) < SAME_M;
    const [before, depth] = [same ? Math.hypot(was[k + 2], was[k + 3]) : 0, Math.hypot(now[k + 2], now[k + 3])];
    const gained = Math.sqrt(Math.max(depth * depth - before * before, 0));
    if (gained > most) [at, most] = [k, gained];
  }
  if (at < 0) return null;
  const depth = Math.hypot(now[at + 2], now[at + 3]);
  // (two alike bend, as in `dentCar`: half of the speed each)
  return { x: now[at], z: now[at + 1], px: now[at + 2] / depth, pz: now[at + 3] / depth, ms: (B0_MS + B1_S * most) * 2 };
}

/** The deepest dent (m) */
export function deepest(dents: Float32Array): number {
  let deep = 0;
  for (let k = 0; k < DENTS * DENT_FLOATS; k += DENT_FLOATS) deep = Math.max(deep, Math.hypot(dents[k + 2], dents[k + 3]));
  return deep;
}
