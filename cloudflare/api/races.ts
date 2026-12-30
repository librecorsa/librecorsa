/**
 * What the Races and Time trials screens read of Race A, B and C and of the week's trials, without a socket:
 *   GET /api/races/waiting -> SeriesWaiting (src/lib/net/races-answer.ts): the next start of each race with who is in it, the
 *                             qualifying board and the last grid drawn from it (Race B and C), and the cars and
 *                             circuits to come
 *   GET /api/trials/spread?event= -> { ok, event, drivers, spread }: how far behind the fastest lap a time trial's
 *                             drivers are (trial-targets.ts `lapSpread`)
 */
import type { SeriesNext, SeriesWaiting } from "../../src/lib/net/races-answer";
import { comboSpan, nextSeriesSlot, RACE_SERIES, RACE_SERIES_IDS, SERIES_TICK_S, type RaceSeriesId } from "../../src/lib/net/race-series";
import { hasQualifying, qualifyingChallenge, raceOf, seriesPair, seriesRace } from "../../src/lib/net/series-rotation";
import type { ScheduledRace } from "../../src/lib/net/race-rotation";
import { MAX_RACE_SPLITS, raceObjectName } from "../../src/lib/net/race-splits";
import { lapSpread } from "../../src/lib/net/trial-targets";
import { challengeAt, trialOpen, timeTrialEventById } from "../../src/lib/net/weekly-challenge";
import { shippingLapPhysicsVersion } from "../../src/lib/sim/lap-types";
import { missingKeptOrder } from "./board";
import { publicPair } from "./race";
import { lastGrid } from "./results";
import { sharedRows } from "./shared-answers";
import type { D1Database, DurableObjectNamespace } from "./types";

type Answer = { status: number; body: unknown };

const DAY_MS = 86_400_000;
/** The last grid of a board is looked up again this often (ms) */
const LAST_GRID_KEPT_MS = 60_000;
/** Race A's starts told ahead, after the next one: an hour of them */
const STARTS_AHEAD = 4;
/** The spread of a trial's laps is worked out again this often (ms) */
export const SPREAD_KEPT_MS = 10 * 60_000;
/** Laps a spread is worked out from at most (the fastest) */
const SPREAD_LAPS = 20_000;

/** Who is in a race: a read of its server, no socket, every split of it counted (race-splits.ts) */
export async function peekRace(
  races: DurableObjectNamespace,
  slotS: number,
  index: number,
  url: URL,
): Promise<{ waiting: number; names: string[]; seats?: number; splits: number[]; race?: ScheduledRace }> {
  const to = new URL(url.toString());
  to.search = "";
  to.searchParams.set("peek", "1");
  type Peek = { waiting?: unknown; names?: unknown; race?: ScheduledRace; seats?: unknown; spilled?: unknown } | null;
  const peekSplit = async (split: number): Promise<Peek> => {
    const res = await races.get(races.idFromName(raceObjectName(slotS, index, split))).fetch(new Request(to));
    return (await res.json().catch(() => null)) as Peek;
  };
  const seen = await peekSplit(1);
  const countOf = (p: Peek) => (typeof p?.waiting === "number" ? p.waiting : 0);
  const splits = [countOf(seen)];
  // The splits a full one opened, in turn (a split that never spilled has none after it)
  for (let last = seen; last?.spilled === true && splits.length < MAX_RACE_SPLITS; ) {
    last = await peekSplit(splits.length + 1);
    splits.push(countOf(last));
  }
  return {
    waiting: splits.reduce((a, b) => a + b, 0),
    names: Array.isArray(seen?.names) ? seen.names.filter((n): n is string => typeof n === "string") : [],
    ...(typeof seen?.seats === "number" ? { seats: seen.seats } : {}),
    splits,
    ...(seen?.race && typeof seen.race === "object" && seen.race.index === index ? { race: seen.race } : {}),
  };
}

/** The numbers of the next Race A, B and C that can still be entered */
export const nextStarts = (nowMs: number): number[] => RACE_SERIES_IDS.map((id) => nextSeriesSlot(id, nowMs).index);

/** The cars and circuits of a series' next `count` days or weeks after the one running at `startsMs` */
function pairsAfter(id: RaceSeriesId, startsMs: number, count: number): SeriesNext["then"] {
  const out: SeriesNext["then"] = [];
  let at = comboSpan(id, startsMs).toMs;
  for (let k = 0; k < count; k++) {
    const pair = seriesPair(id, at);
    out.push({ fromMs: at, trackId: pair.trackId, vehicle: pair.vehicle, ...(pair.car !== undefined ? { car: pair.car } : {}) });
    at = comboSpan(id, at).toMs;
  }
  return out;
}

/** Race A's next `count` starts after tick `index`, each with its own car and circuit */
function startsAfter(index: number, count: number): NonNullable<SeriesNext["soon"]> {
  const ticks = (RACE_SERIES.a.everyMin * 60) / SERIES_TICK_S;
  return Array.from({ length: count }, (_, k) => seriesRace(index + (k + 1) * ticks)).flatMap((race) =>
    race
      ? [
          {
            fromMs: race.startsMs,
            trackId: race.trackId,
            vehicle: race.vehicle,
            ...(race.car !== undefined ? { car: race.car } : {}),
            ...(race.timeOfDay !== undefined ? { timeOfDay: race.timeOfDay } : {}),
          },
        ]
      : [],
  );
}

async function seriesNext(races: DurableObjectNamespace, db: D1Database | undefined, id: RaceSeriesId, url: URL, nowMs: number): Promise<SeriesNext> {
  const slot = nextSeriesSlot(id, nowMs);
  const board = hasQualifying(id, slot.startsMs);
  const [seen, grid] = await Promise.all([
    peekRace(races, SERIES_TICK_S, slot.index, url),
    db && board ? lastGridOf(db, id, slot.startsMs, nowMs).catch(() => null) : null,
  ]);
  // The race's own server has the last word on its pair once it has one
  const race = seen.race ?? raceOf(slot.index, SERIES_TICK_S);
  // The rest of the week shown in advance (B: up to Sunday, and always tomorrow), or next week's (C)
  const days = id === "c" ? 1 : Math.max(1, Math.round((challengeAt(slot.startsMs).endsMs - comboSpan(id, slot.startsMs).toMs) / DAY_MS));
  return {
    index: slot.index,
    startsMs: slot.startsMs,
    race: publicPair(race),
    waiting: seen.waiting,
    names: seen.names,
    ...(seen.seats !== undefined ? { seats: seen.seats } : {}),
    splits: seen.splits,
    qualifying: qualifyingChallenge(id, slot.startsMs),
    lastGrid: grid,
    then: board ? pairsAfter(id, slot.startsMs, days) : [],
    ...(board ? {} : { soon: startsAfter(slot.index, STARTS_AHEAD) }),
  };
}

async function lastGridOf(db: D1Database, id: RaceSeriesId, startsMs: number, nowMs: number): Promise<SeriesNext["lastGrid"]> {
  const combo = qualifyingChallenge(id, startsMs).id;
  const [grid] = await sharedRows(db, `last-grid:${id}:${combo}`, nowMs, LAST_GRID_KEPT_MS, async () => {
    const g = await lastGrid(db, combo);
    return g ? [g] : [];
  });
  return grid ?? null;
}

export async function seriesWaiting(races: DurableObjectNamespace, db: D1Database | undefined, url: URL, nowMs: number): Promise<SeriesWaiting> {
  const [a, b, c] = await Promise.all(RACE_SERIES_IDS.map((id) => seriesNext(races, db, id, url, nowMs)));
  return { now: nowMs, series: { a, b, c } };
}

/** The spread of a trial's laps, one a driver, on the board its laps go on now; a trial still to come has none to ask for */
export async function trialSpread(db: D1Database, url: URL, nowMs: number): Promise<Answer> {
  const event = url.searchParams.get("event") ?? "";
  const trial = event.length <= 32 ? timeTrialEventById(event) : null;
  if (!trial || (!trialOpen(trial, nowMs) && "startsMs" in trial && trial.startsMs > nowMs)) return { status: 400, body: { ok: false, error: "Unknown time trial" } };
  const board = [trial.trackId, trial.vehicle, shippingLapPhysicsVersion(trial.vehicle, trial.trackId), trial.id] as const;
  const [kept] = await sharedRows(db, `trial-spread:${trial.id}`, nowMs, SPREAD_KEPT_MS, async () => {
    const read = async (sql: string) => (await db.prepare(sql).bind(...board, SPREAD_LAPS).all<{ ms: number }>()).results.map((r) => r.ms);
    let laps: number[];
    try {
      laps = await read("SELECT lap_time_ms AS ms FROM board_best WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? ORDER BY lap_time_ms LIMIT ?");
    } catch (err) {
      if (!missingKeptOrder(err)) throw err;
      laps = await read("SELECT MIN(lap_time_ms) AS ms FROM laps WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? GROUP BY name_key ORDER BY ms LIMIT ?");
    }
    return [{ drivers: laps.length, spread: lapSpread(laps) }];
  });
  return { status: 200, body: { ok: true, event: trial.id, ...kept } };
}
