/**
 * The laps the data logger holds: where each came from, moved onto today's circuit, and a board lap's recording, fetched
 * once a session (the board is not asked again for a lap already seen).
 */
import { fetchRemoteGhost } from "@/lib/net/leaderboard";
import { alignGhostToTrack } from "@/lib/sim/ghost-align";
import { lapKeyOf, type LapChoice } from "@/lib/sim/lap-analysis";
import { buildLapTrace, type LapTrace } from "@/lib/sim/lap-trace";
import type { LapRecording } from "@/lib/sim/lap-types";
import type { BuiltTrackData } from "@/lib/track-data";

export type LapSource = "session" | "best" | "latest" | "board" | "file";

export interface LoggerLap {
  key: string;
  /** The recording, moved onto today's circuit where it was driven on an earlier one */
  rec: LapRecording;
  aligned: boolean;
  /** Broke track limits or had the autopilot drive some of it */
  invalid: boolean;
  source: LapSource;
  lapNumber?: number;
  /** A board lap's driver as the board names them */
  driver?: string;
  trace: LapTrace;
}

/** The length of a lap as timed, and of the loop its distances go round */
export const timedLengthOf = (track: Pick<BuiltTrackData, "totalLengthM" | "pointToPoint">) => ({
  lengthM: track.pointToPoint?.finishS ?? track.totalLengthM,
  loopLengthM: track.totalLengthM,
  loop: !track.pointToPoint,
});

/** A lap ready to show; null when it has nothing to draw, or is another circuit's */
export function loggerLap(
  rec: LapRecording,
  track: BuiltTrackData,
  source: LapSource,
  extra: { invalid?: boolean; lapNumber?: number; driver?: string; key?: string } = {},
): LoggerLap | null {
  if (rec.trackId !== track.id) return null;
  const moved = alignGhostToTrack(rec, track);
  const trace = buildLapTrace(moved.recording, timedLengthOf(track));
  if (!trace) return null;
  return {
    key: extra.key ?? lapKeyOf(rec),
    rec: moved.recording,
    aligned: moved.aligned,
    invalid: extra.invalid ?? false,
    source,
    lapNumber: extra.lapNumber,
    driver: extra.driver,
    trace,
  };
}

export function ownLap(choice: LapChoice, track: BuiltTrackData): LoggerLap | null {
  const source: LapSource = choice.kind === "session" || choice.lapNumber !== undefined ? "session" : choice.kind;
  return loggerLap(choice.recording, track, source, { invalid: !choice.valid, lapNumber: choice.lapNumber });
}

const fetched = new Map<string, Promise<LapRecording | null>>();

/** A board lap's recording: asked for once, kept for the session; a failed read may be asked again */
export function fetchBoardLap(id: string): Promise<LapRecording | null> {
  let hit = fetched.get(id);
  if (!hit) {
    hit = fetchRemoteGhost(id)
      .catch(() => null)
      .then((rec) => {
        if (!rec) fetched.delete(id);
        return rec;
      });
    fetched.set(id, hit);
  }
  return hit;
}
