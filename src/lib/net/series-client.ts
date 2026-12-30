/**
 * What the game reads of Race A, B and C, of their championship and of a time trial's spread, from the site's API
 * (cloudflare/api/races.ts, championship.ts). Every answer is checked before use, and every start in it is moved onto
 * this device's clock; null when the races are off or the answer could not be read.
 */
import { isVehicleModelId, type AssistPreset } from "../../types/f1";
import { SIM_REALISM_LEVELS, type SimRealism } from "../sim/sim-realism";
import type { ChampionshipRow, ChampionshipTable } from "./championship";
import { noteQualifying } from "./qualifying-events";
import { count, getOnlineJson, isRecord, isTimeOfDay, parseScheduledRace, text, type ScheduledRaceInfo } from "./race-results";
import { qualifyingOf, RACE_SERIES_IDS, type RaceSeriesId } from "./race-series";
import type { SeriesPair, SeriesStart } from "./races-answer";
import { SPREAD_BARS, type LapSpread } from "./trial-targets";
import type { QualifyingChallenge } from "./weekly-challenge";

/** The next start of one of the three races, on this device's clock */
export interface SeriesCardData {
  series: RaceSeriesId;
  index: number;
  startsMs: number;
  race: ScheduledRaceInfo;
  /** Drivers in it over every split, the first of them, what one split seats and how many are in each */
  waiting: number;
  names: string[];
  seats?: number;
  splits: number[];
  /** Null for a race without qualifying (Race A, on a new pair every start): its grid is set by the pair's open board */
  qualifying: QualifyingChallenge | null;
  /** The last grid drawn from its qualifying board: its cars and their times (ms, quickest first) */
  lastGrid: { cars: number; timesMs: number[] } | null;
  /** The cars and circuits after this one, soonest first */
  then: SeriesPair[];
  /** Race A's next starts after this one, each on a pair of its own; empty for the others */
  soon: SeriesStart[];
}

export type SeriesBoard = Record<RaceSeriesId, SeriesCardData>;

const TRACK_ID_RE = /^[a-z0-9_]{1,48}$/;
const CAR_ID_RE = /^[a-z0-9-]{1,48}$/;
const ASSISTS: readonly AssistPreset[] = ["pro", "semi_pro", "assisted"];
const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parsePair(v: unknown, offsetMs: number): SeriesPair | null {
  if (!isRecord(v) || !finite(v.fromMs) || typeof v.trackId !== "string" || !TRACK_ID_RE.test(v.trackId)) return null;
  if (typeof v.vehicle !== "string" || !isVehicleModelId(v.vehicle)) return null;
  return { fromMs: v.fromMs + offsetMs, trackId: v.trackId, vehicle: v.vehicle, ...(typeof v.car === "string" && CAR_ID_RE.test(v.car) ? { car: v.car } : {}) };
}

function parseStart(v: unknown, offsetMs: number): SeriesStart | null {
  const pair = parsePair(v, offsetMs);
  return pair && isRecord(v) && isTimeOfDay(v.timeOfDay) ? { ...pair, timeOfDay: v.timeOfDay } : pair;
}

function parseQualifying(v: unknown, series: RaceSeriesId, offsetMs: number): QualifyingChallenge | null {
  if (!isRecord(v) || typeof v.id !== "string" || qualifyingOf(v.id)?.series !== series) return null;
  const pair = parsePair({ ...v, fromMs: v.startsMs }, offsetMs);
  if (!pair || !finite(v.endsMs) || !ASSISTS.includes(v.assists as AssistPreset) || !SIM_REALISM_LEVELS.includes(v.realism as SimRealism)) return null;
  return {
    id: v.id,
    qualifying: series,
    startsMs: pair.fromMs,
    endsMs: v.endsMs + offsetMs,
    trackId: pair.trackId,
    vehicle: pair.vehicle,
    ...(pair.car !== undefined ? { car: pair.car } : {}),
    assists: v.assists as AssistPreset,
    realism: v.realism as SimRealism,
    ...(v.fixedSetup === true ? { fixedSetup: true as const } : {}),
    ...(isTimeOfDay(v.timeOfDay) ? { timeOfDay: v.timeOfDay } : {}),
  };
}

function parseSeriesNext(v: unknown, series: RaceSeriesId, offsetMs: number): SeriesCardData | null {
  if (!isRecord(v) || !isRecord(v.race) || !finite(v.startsMs)) return null;
  const race = parseScheduledRace({ ...v.race, index: v.index, startsMs: v.startsMs }, offsetMs);
  // Race A dealt a pair at every start: the qualifying still in the answer is for the pages from before it
  const anew = Array.isArray(v.soon);
  const qualifying = anew ? null : parseQualifying(v.qualifying, series, offsetMs);
  // (a race's number, in the millions, is read with the race: `count` stops short of it)
  if (race?.index === undefined || race.series !== series || (!qualifying && !anew)) return null;
  const seats = count(v.seats);
  const splits = list(v.splits).slice(0, 16).map(count);
  const cars = isRecord(v.lastGrid) ? count(v.lastGrid.cars) : null;
  const times = isRecord(v.lastGrid) ? list(v.lastGrid.timesMs).slice(0, 64).filter((t): t is number => finite(t) && t > 0) : [];
  return {
    series,
    index: race.index,
    startsMs: v.startsMs + offsetMs,
    race,
    waiting: count(v.waiting) ?? 0,
    names: list(v.names).map(text).filter((n): n is string => n !== null).slice(0, 6),
    ...(seats ? { seats } : {}),
    splits: splits.every((n): n is number => n !== null) ? (splits as number[]) : [],
    qualifying,
    lastGrid: cars ? { cars, timesMs: times.sort((a, b) => a - b) } : null,
    then: list(v.then).slice(0, 8).map((p) => parsePair(p, offsetMs)).filter((p): p is SeriesPair => p !== null),
    soon: list(v.soon).slice(0, 8).map((p) => parseStart(p, offsetMs)).filter((p): p is SeriesStart => p !== null),
  };
}

/**
 * The three races of an answer of `GET /api/races/waiting`; null for one without them (a server on the clock before
 * them) or one that can't be read. Their qualifying boards are noted, so a lap driven in one finds its rules
 */
export function parseSeriesBoard(body: unknown, deviceNowMs: number = Date.now()): SeriesBoard | null {
  if (!isRecord(body) || !isRecord(body.series)) return null;
  const offsetMs = finite(body.now) ? deviceNowMs - body.now : 0;
  const out: Partial<SeriesBoard> = {};
  for (const id of RACE_SERIES_IDS) {
    const next = parseSeriesNext(body.series[id], id, offsetMs);
    if (!next) return null;
    out[id] = next;
  }
  const board = out as SeriesBoard;
  noteQualifying(RACE_SERIES_IDS.map((id) => board[id].qualifying).filter((q) => q !== null));
  return board;
}

/** Where a qualifying time would have put a driver on the last grid (from 1); null without a time or a grid to compare */
export function placeOnGrid(lapMs: number | null, grid: SeriesCardData["lastGrid"]): number | null {
  if (lapMs === null || !grid) return null;
  return grid.timesMs.filter((t) => t < lapMs).length + 1;
}

function parseRow(v: unknown): ChampionshipRow | null {
  if (!isRecord(v)) return null;
  const rank = count(v.rank);
  const name = text(v.name);
  const points = count(v.points);
  if (!rank || name === null || points === null) return null;
  return { rank, name, points, races: count(v.races) ?? 0, wins: count(v.wins) ?? 0 };
}

/** An answer of `GET /api/championship`, checked; null when it is not one */
export function parseChampionship(body: unknown): ChampionshipTable | null {
  if (!isRecord(body) || typeof body.week !== "string" || !finite(body.startsMs) || !finite(body.endsMs) || !Array.isArray(body.rows)) return null;
  const rows = body.rows.slice(0, 100).map(parseRow).filter((r): r is ChampionshipRow => r !== null);
  return { week: body.week.slice(0, 16), startsMs: body.startsMs, endsMs: body.endsMs, total: count(body.total) ?? rows.length, rows, me: parseRow(body.me) };
}

/** The week's championship with `name`'s own line; `week`: another week than this one ("2027-W01") */
export async function fetchChampionship(name: string, week?: string): Promise<ChampionshipTable | null> {
  return parseChampionship(await getOnlineJson("/championship", { name: name.trim(), ...(week ? { week } : {}) }));
}

/** An answer of `GET /api/trials/spread`: how the board's laps are spread; null when it is not one, or for an empty board */
export function parseTrialSpread(body: unknown): { drivers: number; spread: LapSpread } | null {
  if (!isRecord(body) || !isRecord(body.spread)) return null;
  const { fastestMs, step, bars } = body.spread;
  const drivers = count(body.drivers);
  if (drivers === null || !finite(fastestMs) || fastestMs <= 0 || !finite(step) || step <= 0 || !Array.isArray(bars)) return null;
  const counts = bars.slice(0, SPREAD_BARS * 2).map(count);
  return counts.length > 0 && counts.every((n): n is number => n !== null) ? { drivers, spread: { fastestMs, step, bars: counts as number[] } } : null;
}

export async function fetchTrialSpread(event: string): Promise<{ drivers: number; spread: LapSpread } | null> {
  return parseTrialSpread(await getOnlineJson("/trials/spread", { event }, "board"));
}
