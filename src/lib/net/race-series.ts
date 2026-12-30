/**
 * The three open races: Race A (every 15 minutes, about 8 minutes long), Race B (every half hour, about 20 minutes) and
 * Race C (every two hours, 45 minutes with a required pit stop). Each has a car and a circuit for everyone: Race A new
 * ones at every start, Race B for a day (from 00:00 UTC) and Race C for a week (from Monday 00:00 UTC), those two with a
 * qualifying board of their own for as long as they run.
 *
 * Every start falls on a five-minute tick of the clock and no two races share one, so a race's number is its tick
 * (`raceSlot(index, SERIES_TICK_S)`) and the number alone says which race it is: the race server's names, addresses and
 * results need no letter.
 *
 * Which circuit and car a race is on, the server decides and says (series-rotation.ts): the game reads this file for the
 * clock, the lengths and the words, never for the pair.
 *
 * No three.js, no DOM: the Worker imports this file.
 */
import { RACE_COUNTDOWN_MS, RACE_JOIN_CUTOFF_MS, raceSlot, type RaceSlot } from "./race-schedule";

export type RaceSeriesId = "a" | "b" | "c";
export const RACE_SERIES_IDS: readonly RaceSeriesId[] = ["a", "b", "c"];
export const isRaceSeriesId = (v: unknown): v is RaceSeriesId => v === "a" || v === "b" || v === "c";

/** The tick the races' starts are on (s): a race's number counts these since the epoch */
export const SERIES_TICK_S = 5 * 60;
const TICK_MS = SERIES_TICK_S * 1000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** 1 January 1970 was a Thursday: the Monday of that week is three days before the epoch */
const FIRST_MONDAY_MS = -3 * DAY_MS;

/** The Monday the races' first calendar begins (series-rotation.ts); a race before it takes a pair from the calendar's end */
export const SERIES_FROM_MS = Date.UTC(2027, 0, 4);

export interface RaceSeriesSpec {
  id: RaceSeriesId;
  /** Minutes between its starts, and the minutes past the first of them (from 00:00 UTC) */
  everyMin: number;
  offsetMin: number;
  /** How long the race is meant to last at a good pace (min) */
  targetMin: number;
  /**
   * How long an entry in it takes the player (min): the race at a slower pace and the last cars home. Two entries that
   * overlap by this can't both be held
   */
  busyMin: number;
  /** Its car and circuit change at every start, every UTC day, or every Monday */
  changes: "start" | "day" | "week";
  /** Everyone races the car's own setup; false: each driver's own garage setup */
  fixedSetup: boolean;
  /** A timed race's time (min); absent: a race over laps */
  raceMinutes?: number;
  /** Pit stops every car has to make, and the seconds each one missed costs at the flag */
  pitStops?: number;
  missedStopS?: number;
  /** The clock runs this much faster than real time; absent: it stands still */
  timeScale?: number;
  /** Only a driver with a time on its qualifying board gets in */
  needsTime?: true;
  /** Championship points for a win (championship.ts) */
  winPoints: number;
}

export const RACE_SERIES: Readonly<Record<RaceSeriesId, RaceSeriesSpec>> = {
  // :00, :15, :30, :45
  a: { id: "a", everyMin: 15, offsetMin: 0, targetMin: 8, busyMin: 10, changes: "start", fixedSetup: true, winPoints: 25 },
  // :10, :40
  b: { id: "b", everyMin: 30, offsetMin: 10, targetMin: 20, busyMin: 25, changes: "day", fixedSetup: true, winPoints: 50 },
  // :20 of every even hour
  c: {
    id: "c",
    everyMin: 120,
    offsetMin: 20,
    targetMin: 45,
    busyMin: 50,
    changes: "week",
    fixedSetup: false,
    raceMinutes: 45,
    pitStops: 1,
    missedStopS: 60,
    timeScale: 5,
    needsTime: true,
    winPoints: 100,
  },
};

/** The race that starts on tick `index`; null for a tick without one */
export function seriesOfSlot(index: number): RaceSeriesId | null {
  const min = Math.round((index * SERIES_TICK_S) / 60);
  for (const id of RACE_SERIES_IDS) {
    const { everyMin, offsetMin } = RACE_SERIES[id];
    if ((((min - offsetMin) % everyMin) + everyMin) % everyMin === 0) return id;
  }
  return null;
}

/** The series' first start at or after `fromMs` */
export function seriesSlotFrom(id: RaceSeriesId, fromMs: number): RaceSlot {
  const { everyMin, offsetMin } = RACE_SERIES[id];
  const every = everyMin * MINUTE_MS;
  const offset = offsetMin * MINUTE_MS;
  const startsMs = Math.ceil((fromMs - offset) / every) * every + offset;
  return raceSlot(Math.round(startsMs / TICK_MS), SERIES_TICK_S);
}

/** The series' next race that can still be entered at `nowMs` */
export const nextSeriesSlot = (id: RaceSeriesId, nowMs: number): RaceSlot => seriesSlotFrom(id, nowMs + RACE_JOIN_CUTOFF_MS);

/** Races ahead a game may enter: each series' next one, and for the short ones the one after that too */
export const ENTER_AHEAD_MS = 2 * 60 * MINUTE_MS + 2 * MINUTE_MS;

/**
 * When the car and circuit of a race starting at `startsMs` came in and go out again: a UTC day, or a week from Monday.
 * Race A's: the day its starts are dealt for (race-a-deal.ts), and that its qualifying boards ran for until 31 December
 * 2026
 */
export function comboSpan(id: RaceSeriesId, startsMs: number): { fromMs: number; toMs: number } {
  if (RACE_SERIES[id].changes !== "week") {
    const fromMs = Math.floor(startsMs / DAY_MS) * DAY_MS;
    return { fromMs, toMs: fromMs + DAY_MS };
  }
  const fromMs = FIRST_MONDAY_MS + Math.floor((startsMs - FIRST_MONDAY_MS) / WEEK_MS) * WEEK_MS;
  return { fromMs, toMs: fromMs + WEEK_MS };
}

/** The id of a series' qualifying board (a lap's `event`): the series and the day its car and circuit came in */
export const qualifyingId = (id: RaceSeriesId, startsMs: number): string => `race-${id}-${new Date(comboSpan(id, startsMs).fromMs).toISOString().slice(0, 10)}`;

const QUALIFYING_ID_RE = /^race-([abc])-(\d{4}-\d{2}-\d{2})$/;
export const isQualifyingId = (v: string): boolean => QUALIFYING_ID_RE.test(v);

/** The series of a qualifying board and when it runs; null for an id that is no board's (a day that isn't, a C on a Tuesday) */
export function qualifyingOf(event: string): { series: RaceSeriesId; fromMs: number; toMs: number } | null {
  const m = QUALIFYING_ID_RE.exec(event);
  if (!m) return null;
  const series = m[1] as RaceSeriesId;
  const at = Date.parse(`${m[2]}T00:00:00Z`);
  if (!Number.isFinite(at) || qualifyingId(series, at) !== event || comboSpan(series, at).fromMs !== at) return null;
  return { series, ...comboSpan(series, at) };
}

/** A race as the entries compare it: its series and its lights */
export interface SeriesEntry {
  series: RaceSeriesId;
  startsMs: number;
}

/** From the grid forming to the last cars home */
const busySpan = (e: SeriesEntry): [number, number] => [e.startsMs - RACE_COUNTDOWN_MS, e.startsMs + RACE_SERIES[e.series].busyMin * MINUTE_MS - RACE_COUNTDOWN_MS];

/** The two races can't both be driven (or are the same one) */
export function racesOverlap(a: SeriesEntry, b: SeriesEntry): boolean {
  const [a0, a1] = busySpan(a);
  const [b0, b1] = busySpan(b);
  return a0 < b1 && b0 < a1;
}

/** An entered player is asked to come to the race this long before its lights (ms) */
export const CALL_BEFORE_MS = 5 * MINUTE_MS;
