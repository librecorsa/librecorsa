import { isCurrentLapPhysics, LAP_SAMPLE_STRIDE, lapModCar, type LapRecording } from "./lap-types";
import type { VehicleModelId } from "@/types/f1";

export interface SessionLapEntry {
  recording: LapRecording;
  /** False when the lap broke track limits or used autopilot */
  valid: boolean;
  /** Session lap number when known */
  lapNumber?: number;
}

export interface LapChoice {
  id: string;
  kind: "best" | "latest" | "session";
  recording: LapRecording;
  valid: boolean;
  lapNumber?: number;
}

/**
 * Extracts the circuit's real Sector 1 -> 2 and Sector 2 -> 3 split distances (m) from track samples,
 * clamped to the timed length (for point-to-point courses). Returns null when sectors are absent or invalid.
 */
export function sectorSplitsFromSamples(
  samples: readonly { s: number; sector: 1 | 2 | 3 }[],
  timedLengthM: number,
): [number, number] | null {
  if (samples.length === 0 || !Number.isFinite(timedLengthM) || timedLengthM <= 0) return null;
  let s1: number | null = null;
  let s2: number | null = null;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (sample.s > timedLengthM) break;
    if (s1 === null && sample.sector >= 2 && sample.s > 0) s1 = sample.s;
    if (s2 === null && sample.sector >= 3 && sample.s > 0) {
      s2 = sample.s;
      break;
    }
  }
  if (s1 !== null && s2 !== null && s1 > 0 && s2 > s1 && s2 < timedLengthM) {
    return [s1, s2];
  }
  return null;
}

/** Resolves valid sector split distances and normalized fractions, falling back to equal thirds when unknown */
export function resolveSectorSplits(
  trackLengthM: number,
  splits?: readonly [number, number] | null,
): { splitsM: [number, number]; fractions: [number, number] } {
  const len = Number.isFinite(trackLengthM) && trackLengthM > 0 ? trackLengthM : 1;
  if (
    splits &&
    Number.isFinite(splits[0]) &&
    Number.isFinite(splits[1]) &&
    splits[0] > 0 &&
    splits[1] > splits[0] &&
    splits[1] < len
  ) {
    return {
      splitsM: [splits[0], splits[1]],
      fractions: [splits[0] / len, splits[1] / len],
    };
  }
  return {
    splitsM: [len / 3, (len * 2) / 3],
    fractions: [1 / 3, 2 / 3],
  };
}

/**
 * Picks this car's fastest saved personal best on `trackId` — never another car's lap. The car is `vehicle`'s own, or
 * the mod car `modCar` on it (lap-types.ts `lapModCar`): a mod car shares its vehicle model's id, never its bests.
 * Prefers the current physics revision before falling back to an older revision of the same car.
 */
export function selectCarBestLap(
  laps: readonly LapRecording[],
  trackId: string,
  vehicle: VehicleModelId,
  modCar: string | null = null,
): LapRecording | null {
  let currentBest: LapRecording | null = null;
  let legacyBest: LapRecording | null = null;
  for (let i = 0; i < laps.length; i++) {
    const lap = laps[i];
    if (lap.trackId !== trackId || lap.vehicle !== vehicle || lapModCar(lap) !== modCar || lap.data.length < LAP_SAMPLE_STRIDE) continue;
    const isCurrent =
      lap.conditions !== undefined && isCurrentLapPhysics(vehicle, lap.conditions.physicsVersion, trackId);
    if (isCurrent) {
      if (!currentBest || lap.lapTimeMs < currentBest.lapTimeMs) currentBest = lap;
    } else if (!legacyBest || lap.lapTimeMs < legacyBest.lapTimeMs) {
      legacyBest = lap;
    }
  }
  return currentBest ?? legacyBest;
}

const hasSamples = (r: LapRecording | null | undefined): r is LapRecording => !!r && r.data.length >= LAP_SAMPLE_STRIDE;

/** One lap, however many places hold it (the session, the saved bests, the latest lap) */
export function lapKeyOf(r: LapRecording): string {
  return `${r.trackId}|${r.vehicle}|${r.recordedAt}|${Math.round(r.lapTimeMs)}`;
}

/**
 * The player's own laps of one circuit as one list: the best, this session's laps, the latest lap and the saved bests of
 * every car and board, each lap once. The default reference is the fastest valid one of the best and the session, the
 * default comparison the newest lap driven.
 */
export function buildLapChoices(params: {
  sessionLaps?: readonly SessionLapEntry[];
  allTimeBest?: LapRecording | null;
  latestLap?: LapRecording | null;
  savedBests?: readonly LapRecording[];
}): {
  choices: LapChoice[];
  defaultRefId: string | null;
  defaultCmpId: string | null;
} {
  const sessionLaps = (params.sessionLaps ?? []).filter((e) => hasSamples(e.recording));
  const allTimeBest = hasSamples(params.allTimeBest) ? params.allTimeBest : null;
  const latestLap = hasSamples(params.latestLap) ? params.latestLap : null;

  const byKey = new Map<string, LapChoice>();
  const choices: LapChoice[] = [];

  const add = (choice: LapChoice): LapChoice => {
    const key = lapKeyOf(choice.recording);
    const existing = byKey.get(key);
    if (existing) {
      if (choice.lapNumber !== undefined && existing.lapNumber === undefined) {
        existing.lapNumber = choice.lapNumber;
      }
      return existing;
    }
    byKey.set(key, choice);
    choices.push(choice);
    return choice;
  };

  // Fastest valid reference candidate: all-time best or fastest valid session lap (never an invalid lap)
  const validSessionBest = sessionLaps
    .filter((e) => e.valid)
    .reduce<SessionLapEntry | null>((best, e) => (!best || e.recording.lapTimeMs < best.recording.lapTimeMs ? e : best), null);
  const refBest =
    allTimeBest && (!validSessionBest || allTimeBest.lapTimeMs <= validSessionBest.recording.lapTimeMs)
      ? { recording: allTimeBest, valid: true, lapNumber: undefined }
      : validSessionBest;

  let defaultRef: LapChoice | null = null;
  if (refBest) {
    defaultRef = add({
      id: "best",
      kind: "best",
      recording: refBest.recording,
      valid: true,
      lapNumber: refBest.lapNumber,
    });
  }

  let defaultCmp: LapChoice | null = null;
  for (let i = 0; i < sessionLaps.length; i++) {
    const entry = sessionLaps[i];
    const added = add({
      id: `session-${i}`,
      kind: "session",
      recording: entry.recording,
      valid: entry.valid,
      lapNumber: entry.lapNumber,
    });
    if (i === 0) defaultCmp = added;
  }

  if (latestLap) {
    const addedLatest = add({
      id: "latest",
      kind: "latest",
      recording: latestLap,
      valid: true,
    });
    if (!defaultCmp) defaultCmp = addedLatest;
  }

  (params.savedBests ?? []).filter(hasSamples).forEach((recording, i) => {
    add({ id: `saved-${i}`, kind: "best", recording, valid: true });
  });

  if (!defaultRef) {
    // Only invalid session laps exist so far: use the fastest available session lap as baseline
    const fastestAny = choices.reduce<LapChoice | null>(
      (best, c) => (!best || c.recording.lapTimeMs < best.recording.lapTimeMs ? c : best),
      null,
    );
    defaultRef = fastestAny;
  }
  if (!defaultCmp) defaultCmp = defaultRef;

  return {
    choices,
    defaultRefId: defaultRef?.id ?? null,
    defaultCmpId: defaultCmp?.id ?? null,
  };
}

/**
 * The lap to hold `lap` against: the fastest other valid one, of the same car where there is one (a lap of another car
 * shows the car's difference more than the driver's). Null when there is no other
 */
export function opponentFor(lap: LapRecording, choices: readonly LapChoice[]): LapRecording | null {
  const key = lapKeyOf(lap);
  const others = choices.filter((c) => c.valid && lapKeyOf(c.recording) !== key).map((c) => c.recording);
  return fastestOfCar(others, lap.vehicle, lapModCar(lap));
}

/**
 * The player's lap to compare with a board lap of `vehicle`: their best in that car (on today's physics first), else their
 * fastest lap in any car, which the logger says is another car
 */
export function ownBestAgainst(vehicle: VehicleModelId, choices: readonly LapChoice[]): LapRecording | null {
  return fastestOfCar(choices.filter((c) => c.valid).map((c) => c.recording), vehicle, null);
}

function fastestOfCar(laps: readonly LapRecording[], vehicle: VehicleModelId, modCar: string | null): LapRecording | null {
  if (laps.length === 0) return null;
  const fastest = (list: readonly LapRecording[]) =>
    list.reduce<LapRecording | null>((best, l) => (!best || l.lapTimeMs < best.lapTimeMs ? l : best), null);
  return selectCarBestLap(laps, laps[0].trackId, vehicle, modCar) ?? fastest(laps);
}
