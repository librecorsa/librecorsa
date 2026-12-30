/**
 * The pace of the hill climb that is loaded, for its weekend: every car's times up it worked out on the players' own
 * lines (hill-solver.ts), and brought to what the quickest players do there (hill-board-times.json: the quickest clean
 * dry lap on the online boards per car, fetched by scripts/ai/hill-board-times.ts). A car nobody has a lap in takes the
 * calculated time, moved by as much as players beat it in the other cars, and so does one whose board only has slower
 * laps: a car hardly anyone has driven there says nothing of what it can do.
 */
import { aiTrackFor } from "@/lib/sim/ai/ai-track";
import { PROFILE_RACING_LINE, racingLineOfVehicle } from "@/lib/sim/own-pace";
import type { PlayerLines } from "@/lib/sim/player-lines";
import { aiLineOffsetM } from "@/lib/sim/speed-profile";
import { sectorStartsOf } from "@/lib/sim/v4-lap-clock";
import type { BuiltTrackData } from "@/lib/track-data";
import type { VehicleModelId } from "@/types/f1";
import boardTimes from "./hill-board-times.json";
import { HillTimes, type HillCourse } from "./hill-solver";
import type { HillPace } from "./pace";

export type BoardTimes = Partial<Record<VehicleModelId, number>>;

const BOARD: Readonly<Record<string, BoardTimes>> = boardTimes;

/** The course as the solver takes it; null where the loaded circuit isn't a hill climb */
export function hillCourseOf(track: BuiltTrackData): HillCourse | null {
  const p = track.pointToPoint;
  if (!p) return null;
  const t = aiTrackFor(track);
  const slot = track.spawnGrid[0]?.s;
  // Its sector lines, or thirds of the run where it has none (as lap-analysis.ts splits a lap)
  const sectors = sectorStartsOf(track.samples);
  return {
    track: t,
    offsets: lineOffsets(track, null, "lc26"),
    finishS: p.finishS,
    runUpM: slot === undefined ? 0 : Math.min(60, Math.max(0, slot > track.totalLengthM / 2 ? track.totalLengthM - slot : 0)),
    sectors: sectors && sectors[1] < p.finishS ? sectors : [p.finishS / 3, (2 * p.finishS) / 3],
  };
}

function lineOffsets(track: BuiltTrackData, lines: PlayerLines | null, physics: VehicleModelId): Float64Array {
  const t = aiTrackFor(track);
  const kind = racingLineOfVehicle(physics);
  const own = lines?.lineFor(physics, kind) ?? lines?.lineFor(null, PROFILE_RACING_LINE[physics]) ?? null;
  return Float64Array.from({ length: t.n }, (_, i) => {
    const sample = track.getSampleAtDistance(i * t.ds);
    return own ? own.offsetM({ s: i * t.ds }) : aiLineOffsetM(sample, kind);
  });
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
};

/** Reference times out of the calculated ones and the boards' */
export function paceFrom(times: HillTimes, board: BoardTimes): HillPace {
  const calculated = (p: VehicleModelId) => times.plan(p).timeS * 1000;
  const known = (Object.keys(board) as VehicleModelId[]).filter((p) => (board[p] ?? 0) > 0);
  const beaten = known.length ? median(known.map((p) => board[p]! / calculated(p))) : 1;
  return {
    referenceMs: (p) => Math.min(board[p] ?? Infinity, calculated(p) * beaten),
    plan: (p, road) => times.plan(p, road),
    roadFactor: (p, road) => times.roadFactor(p, road),
  };
}

/** The loaded hill's pace, with the course it was worked out on */
export interface VenuePace extends HillPace {
  course: HillCourse;
  /** Where a car's line is across the road (m, + right), `s` metres from the start line, short of it too */
  offsetAt(physics: VehicleModelId): (s: number) => number;
}

export function hillPaceOf(track: BuiltTrackData, trackId: string, lines: PlayerLines | null): VenuePace | null {
  const course = hillCourseOf(track);
  if (!course) return null;
  const { ds, lengthM } = course.track;
  return {
    ...paceFrom(new HillTimes(course, (physics) => lineOffsets(track, lines, physics)), BOARD[trackId] ?? {}),
    course,
    offsetAt: (physics) => {
      const off = lineOffsets(track, lines, physics);
      const n = off.length;
      return (s) => {
        const x = (((s % lengthM) + lengthM) % lengthM) / ds;
        const i = Math.floor(x) % n;
        return off[i] + (off[(i + 1) % n] - off[i]) * (x - Math.floor(x));
      };
    },
  };
}
