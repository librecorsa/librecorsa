/**
 * The racing line the player is shown, and the braking guide its colours come from: the one out of the quickest players'
 * laps for the car (player-lines.ts), or on a circuit without one the circuit's own line, moved where V4's driver is
 * moved off it (v4-line-moves.ts). The AI drives the same line, but for a car it is better with on the circuit's own.
 *
 * The car's own guide (`brakingGuideFor`) stays on the circuit's line. Race control measures what a course cut saved
 * against it and touch auto brake presses by it, so no player's lap changes with the line shown.
 */
import type { RacingLineId, TrackSamplePoint } from "@/types/f1";
import type { PlayersLine } from "./player-lines";
import { aiLineOffsetM, type BrakingGuide, solveBrakingGuide } from "./speed-profile";
import { v4LineMoveAt, v4LineMovesOf, v4MovedLine } from "./v4-line-moves";

/** Where the line shown lies at a track sample (m, + right of the road's centre): on `path` where the car has one */
export function shownLineOffsetM(trackId: string | undefined, sample: TrackSamplePoint, line: RacingLineId, path?: PlayersLine | null): number {
  if (path) return path.offsetM(sample);
  return aiLineOffsetM(sample, line) + v4LineMoveAt(trackId, v4MovedLine(sample, line), sample.s, true);
}

interface ShownTrack {
  readonly id?: string;
  readonly samples: ReadonlyArray<TrackSamplePoint>;
}

const shownGuides = new WeakMap<BrakingGuide, BrakingGuide>();

/**
 * `guide` along the line shown (solved once for a `path`, then kept); the guide itself where that is the circuit's own
 * line. A guide without a planning model can't be solved again and stays as it is
 */
export function shownGuideOf(track: ShownTrack, guide: BrakingGuide, path: PlayersLine | null = null): BrakingGuide {
  let shown = shownGuides.get(guide);
  if (!shown || (shown.path ?? null) !== (guide.car ? path : null)) {
    const { car, line } = guide;
    const { id, samples } = track;
    const moved = path !== null || (samples.length > 0 && v4LineMovesOf(id).some((m) => m.line === v4MovedLine(samples[0], line) && !m.driverOnly));
    shown = car && moved ? solveBrakingGuide(samples, car, line, (sample) => shownLineOffsetM(id, sample, line, path)) : guide;
    if (car && path) shown.path = path;
    shownGuides.set(guide, shown);
  }
  return shown;
}
