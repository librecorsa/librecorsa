/**
 * The racing lines out of the quickest players' laps (made by scripts/ai/player-lines.ts), one for each car on each
 * circuit that has enough of them: the line the player is shown (shown-line.ts), and the one V4's AI drives with the cars
 * it is better on it with (v4-field-link.ts). The player's own car is judged by the circuit's line alone.
 *
 * A circuit's file (public/racing-lines/<circuit>.json) holds a line for each kind of car with a value for each track
 * sample, and every car's difference from its kind's every few metres: that is smooth, where a line across the road has
 * every jog of the road's centre in it. Offsets only mean something on the road they were measured from, so the file has
 * a few points of its centreline, and on a circuit that has moved since it is left out.
 */
import { withBasePath } from "@/lib/base-path";
import type { BuiltTrackData } from "@/lib/track-data";
import type { RacingLineId, TrackSamplePoint } from "@/types/f1";
import { PLAYER_LINE_CIRCUITS } from "./player-lines-circuits";

export interface PlayerLinesFile {
  version: 1;
  /** The centreline at equal steps of the lap from the start line on: [x, z] (m) */
  road: [number, number][];
  /** By the kind of line a car drives, across the road (mm, + right) at equal steps of the lap: also a mod car's line */
  kinds: Partial<Record<RacingLineId, number[]>>;
  /**
   * Each car's difference from its kind's line (cm, + right) at equal steps of the lap. `ai`: V4's AI is better on it
   * than on the circuit's own line, planning on this share of the car's grip (scripts/ai/player-line-grips.ts)
   */
  cars: Record<string, { kind: RacingLineId; off: number[]; ai?: number }>;
}

/** One car's line on one circuit. The same object for the same car, so it tells one line from another */
export interface PlayersLine {
  /** Where it lies at a track sample (m, + right of the road's centre) */
  offsetM(sample: Pick<TrackSamplePoint, "s">): number;
  /** The share of the car's grip V4's AI plans its laps on along it; null: the AI is better on the circuit's own line */
  readonly aiGrip: number | null;
}

/** How far the road's centre may be from where it was when the lines were made (m) */
const SAME_ROAD_M = 0.5;

/** A circuit's lines */
export class PlayerLines {
  private readonly made = new Map<object, PlayersLine>();

  constructor(
    private readonly file: PlayerLinesFile,
    private readonly lengthM: number
  ) {}

  /** The line of `car` (null: a car with physics of its own), which drives the circuit's `line`; null where there is none */
  lineFor(car: string | null, line: RacingLineId): PlayersLine | null {
    const { cars, kinds } = this.file;
    const own = car !== null && Object.hasOwn(cars, car) ? cars[car] : undefined;
    const kind = kinds[own?.kind ?? line];
    if (!kind) return null;
    const known = this.made.get(own ?? kind);
    if (known) return known;
    const made: PlayersLine = {
      aiGrip: own?.ai ?? null,
      offsetM: ({ s }) => {
        const lap = (((s % this.lengthM) + this.lengthM) % this.lengthM) / this.lengthM;
        return between(kind, lap) / 1000 + (own ? between(own.off, lap) / 100 : 0);
      },
    };
    this.made.set(own ?? kind, made);
    return made;
  }
}

/** The value a share `lap` of the way round, smooth between the steps (Catmull-Rom) */
function between(values: readonly number[], lap: number): number {
  const n = values.length;
  const u = lap * n;
  const near = Math.round(u);
  // (The track's samples are where a kind's values are: those are read as they stand)
  if (Math.abs(u - near) < 1e-6) return values[near % n];
  const i = Math.floor(u);
  const f = u - i;
  const [a, b, c, d] = [values[(i - 1 + n) % n], values[i % n], values[(i + 1) % n], values[(i + 2) % n]];
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

type Road = Pick<BuiltTrackData, "samples" | "totalLengthM" | "getSampleAtDistance">;

/** The centreline points a file is recognised by */
export function roadPoints(track: Road, count: number): [number, number][] {
  return Array.from({ length: count }, (_, k) => {
    const { position } = track.getSampleAtDistance((k * track.totalLengthM) / count);
    return [position.x, position.z];
  });
}

const isRow = (x: unknown, atLeast = 4): x is number[] => Array.isArray(x) && x.length >= atLeast && x.every((v) => Number.isFinite(v));

/** The lines of a circuit's file, or null where it isn't one or was made on another version of the circuit */
export function readPlayerLines(raw: unknown, track: Road): PlayerLines | null {
  const file = raw as PlayerLinesFile | null;
  if (file?.version !== 1 || !Array.isArray(file.road) || !file.road.length || !file.road.every((p) => isRow(p, 2))) return null;
  if (!file.kinds || !Object.values(file.kinds).every((k) => isRow(k))) return null;
  if (!file.cars || !Object.values(file.cars).every((c) => file.kinds[c?.kind] && isRow(c.off) && (c.ai === undefined || (c.ai >= 0.5 && c.ai <= 1.2)))) return null;
  const now = roadPoints(track, file.road.length);
  if (!file.road.every(([x, z], k) => Math.hypot(x - now[k][0], z - now[k][1]) <= SAME_ROAD_M)) return null;
  return new PlayerLines(file, track.totalLengthM);
}

/** Fetches a circuit's lines; null for one without them, or while its file can't be had (the circuit's own line is then shown) */
export async function loadPlayerLines(track: Road & Pick<BuiltTrackData, "id">): Promise<PlayerLines | null> {
  if (!track.id || !PLAYER_LINE_CIRCUITS.has(track.id)) return null;
  try {
    const res = await fetch(withBasePath(`/racing-lines/${track.id}.json`));
    return res.ok ? readPlayerLines(await res.json(), track) : null;
  } catch {
    return null;
  }
}
