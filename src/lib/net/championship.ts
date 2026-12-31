/**
 * The weekly championship over Race A, B and C: every finisher takes points by place, a driver's ten best results of the
 * week (Monday 00:00 UTC to the next) count, and the three highest totals win its medals. A car that left, was taken out
 * or never took the flag takes none, and neither does a race nobody else was in.
 *
 * No three.js, no DOM: the Worker imports this file.
 */
import { RACE_SERIES, type RaceSeriesId } from "./race-series";

/** Race A's points by place; every place after the last takes that one's. B's are twice these, C's four times */
const PLACE_POINTS = [25, 20, 17, 15, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1] as const;

/** A driver's best results of the week that count */
export const CHAMPIONSHIP_RESULTS = 10;

/** The points for finishing `position` (from 1) of a race `starters` cars started */
export function championshipPoints(series: RaceSeriesId, position: number, starters: number): number {
  if (starters < 2 || !Number.isInteger(position) || position < 1) return 0;
  const place = PLACE_POINTS[Math.min(position, PLACE_POINTS.length) - 1];
  return (place * RACE_SERIES[series].winPoints) / PLACE_POINTS[0];
}

/** A week's total from a driver's results: the best CHAMPIONSHIP_RESULTS of them */
export const championshipTotal = (points: readonly number[]): number =>
  [...points]
    .sort((a, b) => b - a)
    .slice(0, CHAMPIONSHIP_RESULTS)
    .reduce((sum, p) => sum + p, 0);

/** One driver's line in the week's table (`GET /api/championship`) */
export interface ChampionshipRow {
  rank: number;
  name: string;
  points: number;
  /** Races finished with points this week, and how many of them were won */
  races: number;
  wins: number;
}

/** The week's table as the server answers it */
export interface ChampionshipTable {
  /** ISO week, "2027-W01" */
  week: string;
  startsMs: number;
  endsMs: number;
  /** Drivers with points */
  total: number;
  rows: ChampionshipRow[];
  /** The asked driver's own line, wherever it is; null without points yet */
  me: ChampionshipRow | null;
}
