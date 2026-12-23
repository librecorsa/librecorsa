/**
 * The streets of a free-roam map: each one's centre line, paved width and lanes, and the junctions they meet at. Written
 * into the map's track_data.json (`streets`) by scripts/tracks/streets_from_xodr.py, in the track's own coordinates.
 *
 * The lap of such a map (`samples`) is only the loop its autopilot drives. Whatever has to know the streets themselves
 * asks here: the street map, putting a car back on the road, the sprints. No DOM, no three.js.
 */
import { getActiveTrackSource, type RawTrackJson } from "@/lib/track-data";

/** As the file has it */
export interface StreetsJson {
  version: 1;
  /** The part of the city the map was cut from: minX, minZ, maxX, maxZ (m) */
  bounds: number[];
  /** x, y, z of each */
  junctions: number[][];
  streets: {
    /** The junctions it runs between; -1: its end is open (the edge of the map, or a dead end) */
    a: number;
    b: number;
    /** The paved width, kerb to kerb (m) */
    widthM: number;
    /** Driving lanes from `a` to `b`, and from `b` to `a`. Traffic keeps right; a one-way street has 0 one way */
    lanes: number[];
    /** The middle of the outermost of those lanes, this far to the right of the pavement's middle the way it is driven (m) */
    laneM?: number[];
    /** x, y, z, x, y, z ... along the middle of the pavement, from `a` to `b` */
    points: number[];
  }[];
  /** Where the map's edge closes a street: x, y, z, the way out (x, z) and the street's width along the edge (m) */
  closed?: number[][];
}

export interface Street {
  /** Its place in `StreetNetwork.streets` */
  id: number;
  a: number;
  b: number;
  widthM: number;
  lanesAlong: number;
  lanesAgainst: number;
  /** The middle of the outer lane that runs from `a` to `b`, and of the one from `b` to `a`, right of the centre line as it is driven (m) */
  laneAlongM: number;
  laneAgainstM: number;
  lengthM: number;
  /** x, y, z of each point, and how far along the street it is (m) */
  points: Float32Array;
  at: Float32Array;
}

export interface StreetJunction {
  id: number;
  x: number;
  y: number;
  z: number;
  /** The streets that meet here (ids); one that starts and ends here is in it twice */
  streets: number[];
}

export interface StreetNetwork {
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  junctions: StreetJunction[];
  streets: Street[];
}

/** A place on a street's centre line */
export interface StreetPlace {
  street: number;
  /** How far along it (m) */
  s: number;
  x: number;
  y: number;
  z: number;
  /** The street's direction there, from `a` to `b` (unit, on the ground plane) */
  dirX: number;
  dirZ: number;
}

export interface NearestStreet extends StreetPlace {
  /** How far the asked point is from the centre line (m, on the ground plane) */
  distanceM: number;
  /** The asked point is this far to the right of the centre line, looking along `dir` (m; - to the left) */
  rightM: number;
}

/** Where a car stands in its lane: the ground there, and the way the traffic runs */
export interface LanePose {
  street: number;
  s: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** The widest a driving lane is taken to be where the file doesn't say where the lanes are (m): the rest is parking along the kerbs */
const LANE_MAX_M = 3;

function outerLaneM(raw: StreetsJson["streets"][number], way: 0 | 1): number {
  const [along, against] = raw.lanes;
  if (raw.laneM) return raw.laneM[way];
  return along === 0 || against === 0 ? 0 : (raw.lanes[way] - 0.5) * Math.min(LANE_MAX_M, raw.widthM / (along + against));
}

export function parseStreets(json: StreetsJson): StreetNetwork {
  const [minX, minZ, maxX, maxZ] = json.bounds;
  const junctions: StreetJunction[] = json.junctions.map(([x, y, z], id) => ({ id, x, y, z, streets: [] }));
  const streets = json.streets.map((raw, id): Street => {
    const points = Float32Array.from(raw.points);
    const at = new Float32Array(points.length / 3);
    for (let i = 1; i < at.length; i++) at[i] = at[i - 1] + Math.hypot(points[i * 3] - points[i * 3 - 3], points[i * 3 + 2] - points[i * 3 - 1]);
    junctions[raw.a]?.streets.push(id);
    junctions[raw.b]?.streets.push(id);
    const [lanesAlong, lanesAgainst] = raw.lanes;
    return { id, a: raw.a, b: raw.b, widthM: raw.widthM, lanesAlong, lanesAgainst, laneAlongM: outerLaneM(raw, 0), laneAgainstM: outerLaneM(raw, 1), lengthM: at[at.length - 1], points, at };
  });
  return { bounds: { minX, minZ, maxX, maxZ }, junctions, streets };
}

/** The place `s` metres along a street (held to its ends) */
export function streetPlaceAt(street: Street, s: number): StreetPlace {
  const { points, at } = street;
  const d = Math.min(Math.max(s, 0), street.lengthM);
  let i = 1;
  while (i < at.length - 1 && at[i] < d) i++;
  return placeOn(street, i, at[i] > at[i - 1] ? (d - at[i - 1]) / (at[i] - at[i - 1]) : 0, points);
}

function placeOn(street: Street, i: number, t: number, p: Float32Array): StreetPlace {
  const k = i * 3;
  const dx = p[k] - p[k - 3];
  const dz = p[k + 2] - p[k - 1];
  const length = Math.hypot(dx, dz) || 1;
  return {
    street: street.id,
    s: street.at[i - 1] + t * length,
    x: p[k - 3] + t * dx,
    y: p[k - 2] + t * (p[k + 1] - p[k - 2]),
    z: p[k - 1] + t * dz,
    dirX: dx / length,
    dirZ: dz / length,
  };
}

/** The street nearest a point on the ground plane, and where on it; null on a network without any */
export function nearestStreet(net: StreetNetwork, x: number, z: number): NearestStreet | null {
  let best = Infinity;
  let bestStreet: Street | null = null;
  let bestI = 1;
  let bestT = 0;
  for (const street of net.streets) {
    const p = street.points;
    for (let k = 3, i = 1; k < p.length; k += 3, i++) {
      const dx = p[k] - p[k - 3];
      const dz = p[k + 2] - p[k - 1];
      const t = Math.min(Math.max(((x - p[k - 3]) * dx + (z - p[k - 1]) * dz) / (dx * dx + dz * dz || 1), 0), 1);
      const ox = x - p[k - 3] - t * dx;
      const oz = z - p[k - 1] - t * dz;
      const d2 = ox * ox + oz * oz;
      if (d2 < best) {
        best = d2;
        bestStreet = street;
        bestI = i;
        bestT = t;
      }
    }
  }
  if (!bestStreet) return null;
  const place = placeOn(bestStreet, bestI, bestT, bestStreet.points);
  // Right of (dirX, dirZ), seen from above with x to the right and z toward the viewer, is (-dirZ, dirX)
  return { ...place, distanceM: Math.sqrt(best), rightM: (x - place.x) * -place.dirZ + (z - place.z) * place.dirX };
}

/**
 * The lane at a place on a street for a car looking along (lookX, lookZ): the outer one on the right-hand side of the
 * street in the direction nearer to that, or the way a one-way street runs. In the middle of that lane
 */
export function lanePose(net: StreetNetwork, place: StreetPlace, lookX: number, lookZ: number): LanePose {
  const street = net.streets[place.street];
  const oneWay = street.lanesAlong === 0 || street.lanesAgainst === 0;
  const along = oneWay ? street.lanesAlong >= street.lanesAgainst : lookX * place.dirX + lookZ * place.dirZ >= 0;
  const dirX = along ? place.dirX : -place.dirX;
  const dirZ = along ? place.dirZ : -place.dirZ;
  const right = along ? street.laneAlongM : street.laneAgainstM;
  return { street: street.id, s: place.s, x: place.x - dirZ * right, y: place.y, z: place.z + dirX * right, dirX, dirZ };
}

let cached: { raw: RawTrackJson; net: StreetNetwork | null } | null = null;

/** The streets of the map that is loaded now; null on a circuit, which has none */
export function activeStreets(): StreetNetwork | null {
  const { raw } = getActiveTrackSource();
  if (cached?.raw !== raw) cached = { raw, net: raw.streets ? parseStreets(raw.streets) : null };
  return cached.net;
}
