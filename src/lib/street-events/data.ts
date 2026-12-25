/**
 * What there is to do in the streets of a free-roam map: speed traps, and short sprints from one street to another.
 * Written into the map's track_data.json (`streetEvents`) by scripts/tracks/street_events.py, in the track's own
 * coordinates. Their names are names, like a corner's: not translated.
 *
 * No DOM, no three.js.
 */
import { getActiveTrackSource, type RawTrackJson } from "@/lib/track-data";

/** A line across the whole of a street, at its middle, and the direction along the street it is crossed in */
export interface StreetGate {
  x: number;
  y: number;
  z: number;
  /** Unit, on the ground plane */
  dirX: number;
  dirZ: number;
  /** The street's paved width there, kerb to kerb (m) */
  widthM: number;
}

/** Reads the speed of a car that crosses its line, either way */
export interface SpeedTrap extends StreetGate {
  id: string;
  name: string;
}

/** As the file has it */
export interface StreetEventsJson {
  version: 1;
  traps: SpeedTrap[];
  sprints: {
    id: string;
    name: string;
    lengthM: number;
    start: StreetGate;
    finish: StreetGate;
    /** Where the route turns off at a junction: how far along it (m), and by how much (degrees, + to the right) */
    turns: number[][];
    /** Where the split times are taken (m along the route) */
    splits: number[];
    /** x, y, z, x, y, z ... along the middle of the streets, from the start to the finish */
    points: number[];
  }[];
}

export interface SprintTurn {
  atM: number;
  /** + to the right */
  deg: number;
}

export interface Sprint {
  id: string;
  name: string;
  lengthM: number;
  start: StreetGate;
  finish: StreetGate;
  turns: SprintTurn[];
  splits: number[];
  /** x, y, z of each point of the route, and how far along it (m) */
  points: Float32Array;
  at: Float32Array;
}

export interface StreetEvents {
  traps: SpeedTrap[];
  sprints: Sprint[];
}

export function parseStreetEvents(json: StreetEventsJson): StreetEvents {
  return {
    traps: json.traps,
    sprints: json.sprints.map((raw): Sprint => {
      const points = Float32Array.from(raw.points);
      const at = new Float32Array(points.length / 3);
      for (let i = 1; i < at.length; i++) at[i] = at[i - 1] + Math.hypot(points[i * 3] - points[i * 3 - 3], points[i * 3 + 2] - points[i * 3 - 1]);
      return { ...raw, lengthM: at[at.length - 1], turns: raw.turns.map(([atM, deg]) => ({ atM, deg })), points, at };
    }),
  };
}

/** Where a point is along a sprint's route */
export interface RoutePlace {
  /** m along it */
  m: number;
  /** From the middle of its streets (m) */
  offM: number;
}

/**
 * The place on the route nearest a point, looked for only from `fromM` to `toM` along it: a route may come close to
 * itself, and a car on it is a little further on than it was a moment ago. Into `out`
 */
export function placeOnRoute(sprint: Sprint, x: number, z: number, fromM: number, toM: number, out: RoutePlace): RoutePlace {
  const { points: p, at } = sprint;
  let best = Infinity;
  for (let i = 1, k = 3; i < at.length; i++, k += 3) {
    if (at[i] < fromM) continue;
    if (at[i - 1] > toM) break;
    const dx = p[k] - p[k - 3];
    const dz = p[k + 2] - p[k - 1];
    const t = Math.min(Math.max(((x - p[k - 3]) * dx + (z - p[k - 1]) * dz) / (dx * dx + dz * dz || 1), 0), 1);
    const ox = x - p[k - 3] - t * dx;
    const oz = z - p[k - 1] - t * dz;
    const d2 = ox * ox + oz * oz;
    if (d2 < best) {
      best = d2;
      out.m = at[i - 1] + t * (at[i] - at[i - 1]);
    }
  }
  out.offM = Math.sqrt(best);
  return out;
}

let cached: { raw: RawTrackJson; events: StreetEvents | null } | null = null;

/** The events of the map that is loaded now; null on a circuit, or on a map that has none yet */
export function activeStreetEvents(): StreetEvents | null {
  const { raw } = getActiveTrackSource();
  if (cached?.raw !== raw) cached = { raw, events: raw.streetEvents ? parseStreetEvents(raw.streetEvents) : null };
  return cached.events;
}
