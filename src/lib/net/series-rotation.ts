/**
 * Which circuit and car Race A, B and C are on (race-series.ts has their clock). The server decides and tells the game,
 * as it always has for the scheduled races (race-rotation.ts): only the Worker and the checks import this file.
 *
 * Race A's are dealt anew for every start (race-a-deal.ts). Race B's and C's calendar is written out so anyone can read
 * what is coming (race-year-2027.ts): Race B's day by day and Race C's week by week, from Monday 4 January 2027, 52
 * weeks, then round again. A real race weekend at a circuit of the game is raced there in the nearest car; every other
 * day mixes the pairs that race. The calendar's Race A is what it raced until 31 December 2026, a pair a day. Checked on
 * every day of the year (scripts/verify/verify-race-series.ts): no circuit and no car of a race is on it again the next
 * day, and on no day do two of the calendar's three races share a circuit or a car.
 *
 * To change the calendar, add an entry to CALENDARS that starts on a later Monday (and the next year's before this one
 * goes round again on 3 January 2028). Never edit a week that has begun: a day's qualifying board belongs to the car and
 * the circuit it began with.
 *
 * No three.js, no DOM: the Worker imports this file.
 */
import type { LapConditions } from "../sim/lap-types";
import { DRIVER_PACE, longRaceLapsFor, MIN_RACE_LAPS, raceLapsFor, scheduledRace, SLOW_PACE, type RacePair, type ScheduledRace } from "./race-rotation";
import { comboSpan, qualifyingId, qualifyingOf, RACE_SERIES, SERIES_FROM_MS, SERIES_TICK_S, seriesOfSlot, type RaceSeriesId } from "./race-series";
import { RACE_A_DEALT_FROM_MS, raceADealAt, type RaceADeal } from "./race-a-deal";
import { raceSlot } from "./race-schedule";
import { RACE_YEAR_2027, type RaceWeek } from "./race-year-2027";
import { canRace, pairNamed } from "./series-pairs";
import { challengeAt, trialProblem, weekTimeOfDayAt, type QualifyingChallenge } from "./weekly-challenge";

interface Calendar {
  /** The Monday it begins (epoch ms) */
  fromMs: number;
  /** One entry a day for A and B, one a week for C, all over the same weeks: pairs, best first (`pairsOf`) */
  a: readonly string[];
  b: readonly string[];
  c: readonly string[];
}

const calendarOf = (fromMs: number, weeks: readonly RaceWeek[]): Calendar => ({
  fromMs,
  a: weeks.flatMap((w) => w.a),
  b: weeks.flatMap((w) => w.b),
  c: weeks.map((w) => w.c),
});

/** In order of their Mondays; before the first, the first counted back from its end (the races opened days before it) */
export const CALENDARS: readonly Calendar[] = [calendarOf(SERIES_FROM_MS, RACE_YEAR_2027)];

/** An entry's pairs: its own, then the one that stands in while its circuit isn't in the game or is on hold */
export const pairsOf = (entry: string): RacePair[] => entry.split(" | ").map(pairNamed);

const DAY_MS = 86_400_000;

/** Race A's start at `startsMs` as it is dealt; null before RACE_A_DEALT_FROM_MS, when it had a pair a day */
const raceADealtAt = (startsMs: number): RaceADeal | null =>
  startsMs >= RACE_A_DEALT_FROM_MS ? raceADealAt(startsMs, (dayMs) => [seriesPair("b", dayMs), seriesPair("c", dayMs)]) : null;

/** The car and circuit a series races at `startsMs`; a day without a pair that can race gives way to the next */
export function seriesPair(id: RaceSeriesId, startsMs: number): RacePair {
  const dealt = id === "a" ? raceADealtAt(startsMs) : null;
  if (dealt) return dealt.pair;
  const { fromMs } = comboSpan(id, startsMs);
  const calendar = CALENDARS.filter((c) => c.fromMs <= fromMs).pop() ?? CALENDARS[0];
  const list = calendar[id];
  const n = Math.round((fromMs - calendar.fromMs) / (RACE_SERIES[id].changes === "week" ? 7 * DAY_MS : DAY_MS));
  for (let k = 0; k < list.length; k++) {
    const pair = pairsOf(list[(((n + k) % list.length) + list.length) % list.length]).find(canRace);
    if (pair) return pair;
  }
  return pairsOf(list[0])[0];
}

/**
 * The laps of a race of a series on an ideal lap of `lapS` (a timed race's: an estimate). Race A's never so many that a
 * slow driver (SLOW_PACE) is still out when the grid of the Race B ten minutes later forms
 */
export function seriesLaps(id: RaceSeriesId, lapS: number): number {
  const { raceMinutes, targetMin } = RACE_SERIES[id];
  if (raceMinutes !== undefined) return longRaceLapsFor(raceMinutes, lapS);
  return id === "a" ? Math.max(MIN_RACE_LAPS, Math.min(raceLapsFor(lapS), Math.floor((RACE_SERIES.a.busyMin * 60) / (lapS * SLOW_PACE)))) : Math.max(MIN_RACE_LAPS, Math.round((targetMin * 60) / (lapS * DRIVER_PACE)));
}

/** The race on tick `index` of the series' clock; null for a tick without one */
export function seriesRace(index: number): ScheduledRace | null {
  const id = seriesOfSlot(index);
  if (id === null) return null;
  const { startsMs } = raceSlot(index, SERIES_TICK_S);
  const spec = RACE_SERIES[id];
  const dealt = id === "a" ? raceADealtAt(startsMs) : null;
  const pair = dealt?.pair ?? seriesPair(id, startsMs);
  return {
    index,
    startsMs,
    trackId: pair.trackId,
    vehicle: pair.vehicle,
    ...(pair.car !== undefined ? { car: pair.car } : {}),
    laps: seriesLaps(id, pair.lapS),
    ...(spec.raceMinutes !== undefined ? { raceMinutes: spec.raceMinutes } : {}),
    lapS: pair.lapS,
    weekly: false,
    week: challengeAt(startsMs).id,
    ...(spec.fixedSetup ? { fixedSetup: true as const } : {}),
    series: id,
    // (a dealt race has no board of its own: its grid is set by the pair's open board)
    ...(dealt ? {} : { combo: qualifyingId(id, startsMs) }),
    ...(dealt?.timeOfDay !== undefined ? { timeOfDay: dealt.timeOfDay } : {}),
    ...(spec.pitStops !== undefined ? { pitStops: spec.pitStops } : {}),
    ...(spec.timeScale !== undefined ? { timeScale: spec.timeScale } : {}),
  };
}

/**
 * The race of slot `index` on slots of `slotS` seconds: a race of the three on their five-minute ticks, else a race of
 * the clock before them (race-rotation.ts), which a stored race from before and the short slots of a test still name
 */
export const raceOf = (index: number, slotS: number): ScheduledRace => (slotS === SERIES_TICK_S ? seriesRace(index) : null) ?? scheduledRace(index, slotS);

/** Whether the race of a series at `startsMs` has a qualifying board: not Race A's, whose pair is new at every start */
export const hasQualifying = (id: RaceSeriesId, startsMs: number): boolean => id !== "a" || startsMs < RACE_A_DEALT_FROM_MS;

/**
 * The qualifying of a series at `startsMs` as a time trial: the race's car, circuit, setup and assists. A dealt Race A has
 * none (`hasQualifying`): what this says of it only keeps a page from before 31 December 2026 reading the races' answer
 */
export function qualifyingChallenge(id: RaceSeriesId, startsMs: number): QualifyingChallenge {
  const { fromMs, toMs } = comboSpan(id, startsMs);
  const pair = seriesPair(id, startsMs);
  const week = challengeAt(fromMs);
  return {
    id: qualifyingId(id, startsMs),
    qualifying: id,
    startsMs: fromMs,
    endsMs: toMs,
    trackId: pair.trackId,
    vehicle: pair.vehicle,
    ...(pair.car !== undefined ? { car: pair.car } : {}),
    assists: week.assists,
    realism: week.realism,
    ...(RACE_SERIES[id].fixedSetup ? { fixedSetup: true as const } : {}),
    timeOfDay: weekTimeOfDayAt(fromMs),
  };
}

export function qualifyingChallengeById(event: string): QualifyingChallenge | null {
  const q = qualifyingOf(event);
  return q === null || !hasQualifying(q.series, q.fromMs) ? null : qualifyingChallenge(q.series, q.fromMs);
}

/** Null when `lap` may go on the qualifying board `event` at `nowMs`, else why not (`CHALLENGE_MISS_TEXT`) */
export function qualifyingProblem(lap: { trackId: string; vehicle: string; conditions?: LapConditions }, event: string, nowMs: number): string | null {
  return trialProblem(lap, qualifyingChallengeById(event), nowMs);
}
