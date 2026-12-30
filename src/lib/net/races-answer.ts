/**
 * What `GET /api/races/waiting` answers about Race A, B and C (cloudflare/api/races.ts): the Races screen's cards, the
 * qualifying each card's button starts, and the cars and circuits to come. The Worker imports this file.
 */
import type { VehicleModelId } from "../../types/f1";
import type { TimeOfDayId } from "../sim/weather";
import type { RaceSeriesId } from "./race-series";
import type { ScheduledRace } from "./race-rotation";
import type { QualifyingChallenge } from "./weekly-challenge";

/** A race's car and circuit from `fromMs` (epoch ms) on */
export interface SeriesPair {
  fromMs: number;
  trackId: string;
  vehicle: VehicleModelId;
  car?: string;
}

/** A start of Race A to come, with its pair and, where it isn't the usual one, its time of day */
export interface SeriesStart extends SeriesPair {
  timeOfDay?: TimeOfDayId;
}

/** The next start of one race */
export interface SeriesNext {
  /** Its number (race-series.ts) and its lights (epoch ms) */
  index: number;
  startsMs: number;
  race: Omit<ScheduledRace, "index" | "startsMs" | "lapS">;
  /** Drivers in it, over every split; the first to join; what a split seats; each split's count */
  waiting: number;
  names: string[];
  seats?: number;
  splits: number[];
  /**
   * Its qualifying, as the time trial the game drives. Race A has none (`soon` says so); a page from before 31 December
   * 2026 reads no race at all without one, so its answer still holds one
   */
  qualifying: QualifyingChallenge;
  /** The last grid drawn from that board: its cars, and their qualifying times (ms, quickest first; a car without one isn't in them) */
  lastGrid: { cars: number; timesMs: number[] } | null;
  /** The cars and circuits after this one: Race B's for the rest of the week, Race C's next */
  then: SeriesPair[];
  /** Race A: its next starts after this one, each on a pair of its own. Its grid is set by the pair's open board */
  soon?: SeriesStart[];
}

export interface SeriesWaiting {
  /** The server's clock (epoch ms) */
  now: number;
  series: Record<RaceSeriesId, SeriesNext>;
}
