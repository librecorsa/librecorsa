/**
 * The open races' official results, on D1 (cloudflare/migrations/0002_race_results.sql, 0030_race_series.sql):
 *   GET /api/races/results?week=<challenge id>
 *       -> { week, races: [{ id, finishedMs, trackId, vehicle, laps, podium: [{ position, name, code, timeS, dnf }] }],
 *            standings: [{ name, starts, wins, podiums }] }
 *   GET /api/drivers/record?name=
 *       -> { name, starts, finishes, wins, podiums, bestFinish, safety: { sr, races } | null }   (safety: the rating of the key
 *          or player account holding the name, race.ts; null before its first rated race)
 *
 * The race server stores a race when its result turns final (storeRaceResult). A car's result counts for a driver
 * only when the name it raced under was proven with that name's driver key, or a key on the name's player account (the
 * `identify` message, checked against the board's claims in `drivers`); other cars are stored under their name without
 * a claim key and count for nobody. A car that finished under a name nobody holds (or whose claim has lapsed) claims
 * it for its key here, as a first lap upload would (claimRaceNames), so a driver's races count before their first lap
 * on a board. A result already stored without a claim key stays that way: no key was kept with it.
 */
import type { OfficialResultRow } from "../../src/lib/net/wire";
import { nameProblem } from "../../src/lib/net/name-filter";
import { championshipPoints } from "../../src/lib/net/championship";
import type { RaceSeriesId } from "../../src/lib/net/race-series";
import { forgetChampionship } from "./championship";
import { claimName, driverNameKey, EVENT_ID_RE, isBanned } from "./board";
import { accountOfKey, accountsOfKeys, keyProvesName, type NameOwner } from "./name-proof";
import { forgetSharedRow, sharedRows } from "./shared-answers";
import type { D1Database, D1PreparedStatement, R2Bucket } from "./types";

type Answer = { status: number; body: unknown };
const fail = (error: string, status = 400): Answer => ({ status, body: { ok: false, error } });

/** Races listed per week, and drivers in its standings */
const LATEST_RACES = 10;
const STANDINGS = 20;

export interface StoredRace {
  id: string;
  week: string;
  kind: "open";
  trackId: string;
  vehicle: string;
  laps: number;
  finishedMs: number;
  /** Race A, B or C, whose finishers take championship points, and the qualifying board its grid was drawn from */
  series?: RaceSeriesId;
  combo?: string;
}

/** Why a car that didn't finish wasn't there at the end (migration 0030 `left_reason`) */
export type LeftReason = "quit" | "lost" | "removed" | "running";

/** A car on the grid as the race server knew it: the name it raced under, and its driver key's SHA-256 if it sent one */
export interface RaceEntrant {
  name: string;
  code: string;
  keyHash?: string;
  /** Why it left, for a car that didn't finish, and when (race time, s) */
  left?: LeftReason;
  leftS?: number;
  /** Its qualifying time when the grid was made (ms) */
  qualiMs?: number;
}

/**
 * The claim key of each entrant whose driver key owns the name it raced under: the key that claimed it, or a key on
 * the name's player account (name-proof.ts)
 */
export async function provenNameKeys(db: D1Database, entrants: Record<string, RaceEntrant>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const claimed = Object.entries(entrants).filter((entry): entry is [string, RaceEntrant & { keyHash: string }] => entry[1].keyHash !== undefined);
  if (claimed.length === 0) return out;
  const keys = [...new Set(claimed.map(([, e]) => driverNameKey(e.name)))];
  const keyAccounts = await accountsOfKeys(db, claimed.map(([, e]) => e.keyHash));
  const owners = await db
    .prepare(`SELECT name_key, key_hash${keyAccounts ? ", account_id" : ""} FROM drivers WHERE name_key IN (${keys.map(() => "?").join(",")})`)
    .bind(...keys)
    .all<NameOwner & { name_key: string }>();
  const ownerOf = new Map(owners.results.map((r) => [r.name_key, r]));
  for (const [peer, e] of claimed) {
    const key = driverNameKey(e.name);
    if (keyProvesName(ownerOf.get(key), e.keyHash, keyAccounts?.get(e.keyHash))) out.set(peer, key);
  }
  return out;
}

/** The race server's stand-in name for a car without one of its own or with a refused one (race.ts): many people, so never claimed */
const STAND_IN_NAME_KEY = "driver";

/**
 * Claims the name each finisher raced under for its driver key when nobody holds it or its claim has lapsed, and adds
 * those cars to `proven`. It is the board's own claim (board.ts claimName: a lapsed owner's laps go with their claim,
 * and a key on a player account brings the name onto it) after the board's checks (the name filter, driver_bans).
 * Only a car classified as a finisher claims: a car that never finished (or was disqualified) took no name, which keeps
 * a grid of idle cars from taking names. A name another car in the race proved (`held`) is in use, lapsed or not, so
 * nobody takes it here. Cars are taken in finishing order, so two cars under one free name resolve the same way every
 * time. A claim that fails leaves the car unproven; the result is stored all the same.
 */
async function claimRaceNames(
  db: D1Database,
  ghosts: R2Bucket | undefined,
  rows: readonly OfficialResultRow[],
  entrants: Record<string, RaceEntrant>,
  proven: Map<string, string>,
  held: ReadonlySet<string>,
  nowMs: number,
): Promise<void> {
  for (const r of [...rows].sort((a, b) => a.position - b.position)) {
    const e = entrants[r.peer];
    if (r.dnf || r.dq || proven.has(r.peer) || !e?.keyHash) continue;
    const nameKey = driverNameKey(e.name);
    if (!nameKey || nameKey === STAND_IN_NAME_KEY || held.has(nameKey) || nameProblem(e.name)) continue;
    try {
      const account = await accountOfKey(db, e.keyHash);
      if (await isBanned(db, e.keyHash, [nameKey], account?.accountId)) continue;
      if (await claimName({ db, ghosts }, nameKey, e.keyHash, account, nowMs)) proven.set(r.peer, nameKey);
    } catch (err) {
      console.error("race name claim", err);
    }
  }
}

/**
 * Stores a final result; storing the same race again changes nothing. Racing under a name its key proves counts as
 * using it, so the claim doesn't lapse (board.ts) while its driver still races. `ghosts` is the board's lap ghosts, for
 * the laps a lapsed claim leaves behind
 */
export async function storeRaceResult(
  db: D1Database,
  race: StoredRace,
  rows: OfficialResultRow[],
  entrants: Record<string, RaceEntrant>,
  ghosts?: R2Bucket,
): Promise<void> {
  const proven = await provenNameKeys(db, entrants);
  const held = new Set(proven.values());
  await claimRaceNames(db, ghosts, rows, entrants, proven, held, race.finishedMs);
  const insert = (table: string, values: Record<string, string | number | null>): D1PreparedStatement => {
    const columns = Object.keys(values);
    return db.prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...Object.values(values));
  };
  const { series } = race;
  const writes = (seriesColumns: boolean): D1PreparedStatement[] => [
    insert("races", {
      id: race.id,
      week: race.week,
      kind: race.kind,
      track_id: race.trackId,
      vehicle: race.vehicle,
      laps: race.laps,
      finished_ms: race.finishedMs,
      ...(seriesColumns ? { series: series ?? null, combo: race.combo ?? null } : {}),
    }),
    ...rows.map((r) => {
      const e = entrants[r.peer];
      return insert("race_cars", {
        race_id: race.id,
        position: r.position,
        name_key: proven.get(r.peer) ?? null,
        name: e?.name ?? "Driver",
        code: e?.code ?? "DRV",
        time_s: r.dnf ? null : r.timeS,
        penalty_s: r.penaltyS,
        laps: r.laps,
        best_lap_ms: r.bestLapMs,
        dnf: r.dnf ? 1 : 0,
        grid: r.grid,
        ...(r.dq ? { dq: 1 } : {}),
        ...(seriesColumns
          ? {
              points: series === undefined ? null : r.dnf ? 0 : championshipPoints(series, r.position, rows.length),
              left_reason: r.dnf ? (e?.left ?? null) : null,
              left_s: r.dnf ? (e?.leftS ?? null) : null,
              quali_ms: e?.qualiMs ?? null,
            }
          : {}),
      });
    }),
    ...[...held].map((nameKey) => db.prepare("UPDATE drivers SET last_seen = ? WHERE name_key = ? AND last_seen < ?").bind(race.finishedMs, nameKey, race.finishedMs)),
  ];
  try {
    await db.batch(writes(true));
  } catch (err) {
    // A database without migration 0030: the result alone (its championship points are lost)
    if (!/has no column named (series|combo|points|left_reason|left_s|quali_ms)/i.test(String(err))) throw err;
    await db.batch(writes(false));
  }
  // The week's results show the new race at once
  await forgetSharedRow(db, weekResultsKey(race.week));
  if (series !== undefined) await forgetChampionship(db, race.week);
}

/** The qualifying times of the last grid drawn from a race's board, and the cars on it ; null without one */
export async function lastGrid(db: D1Database, combo: string): Promise<{ cars: number; timesMs: number[] } | null> {
  try {
    const rows = (
      await db
        .prepare(
          "SELECT c.race_id, c.quali_ms FROM race_cars c JOIN (SELECT id FROM races WHERE combo = ? ORDER BY finished_ms DESC LIMIT 1) r ON r.id = c.race_id ORDER BY c.quali_ms IS NULL, c.quali_ms",
        )
        .bind(combo)
        .all<{ quali_ms: number | null }>()
    ).results;
    return rows.length > 0 ? { cars: rows.length, timesMs: rows.flatMap((r) => (r.quali_ms === null ? [] : [r.quali_ms])) } : null;
  } catch (err) {
    if (/no such column/i.test(String(err))) return null;
    throw err;
  }
}

const WIN = "SUM(CASE WHEN c.position = 1 AND c.dnf = 0 THEN 1 ELSE 0 END)";
const PODIUM = "SUM(CASE WHEN c.position <= 3 AND c.dnf = 0 THEN 1 ELSE 0 END)";

/**
 * How long a week's results are kept for everyone (shared-answers.ts): the standings add up every car of the week's
 * races, and the race pages ask for them on every view. A stored race makes them stale at once (storeRaceResult);
 * a renamed driver shows under the new name within this time
 */
export const WEEK_RESULTS_MS = 60_000;
const weekResultsKey = (week: string) => `race-results:${week}`;

export async function listRaceResults(db: D1Database, url: URL, nowMs = Date.now()): Promise<Answer> {
  const week = url.searchParams.get("week") ?? "";
  if (!EVENT_ID_RE.test(week)) return fail("week is required");
  const [body] = await sharedRows(db, weekResultsKey(week), nowMs, WEEK_RESULTS_MS, async () => [await weekResults(db, week)]);
  return { status: 200, body };
}

async function weekResults(db: D1Database, week: string): Promise<Record<string, unknown>> {
  const [races, standings] = await db.batch([
    db.prepare("SELECT id, track_id, vehicle, laps, finished_ms FROM races WHERE week = ? ORDER BY finished_ms DESC LIMIT ?").bind(week, LATEST_RACES),
    // Proven drivers only, under the name they last raced with (SQLite takes the bare column from the MAX row)
    db
      .prepare(
        `SELECT c.name AS name, MAX(r.finished_ms) AS last_ms, COUNT(*) AS starts, ${WIN} AS wins, ${PODIUM} AS podiums FROM race_cars c JOIN races r ON r.id = c.race_id WHERE r.week = ? AND c.name_key IS NOT NULL GROUP BY c.name_key ORDER BY wins DESC, podiums DESC, starts DESC, last_ms ASC LIMIT ?`,
      )
      .bind(week, STANDINGS),
  ]);
  const raceRows = races.results as { id: string; track_id: string; vehicle: string; laps: number; finished_ms: number }[];
  const podiums = new Map<string, { position: number; name: string; code: string; timeS: number | null; dnf: boolean }[]>();
  if (raceRows.length > 0) {
    const ids = raceRows.map((r) => r.id);
    const cars = await db
      .prepare(`SELECT race_id, position, name, code, time_s, dnf FROM race_cars WHERE race_id IN (${ids.map(() => "?").join(",")}) AND position <= 3 ORDER BY position`)
      .bind(...ids)
      .all<{ race_id: string; position: number; name: string; code: string; time_s: number | null; dnf: number }>();
    for (const c of cars.results) {
      const list = podiums.get(c.race_id) ?? [];
      list.push({ position: c.position, name: c.name, code: c.code, timeS: c.time_s, dnf: c.dnf === 1 });
      podiums.set(c.race_id, list);
    }
  }
  return {
    week,
    races: raceRows.map((r) => ({ id: r.id, finishedMs: r.finished_ms, trackId: r.track_id, vehicle: r.vehicle, laps: r.laps, podium: podiums.get(r.id) ?? [] })),
    standings: (standings.results as { name: string; starts: number; wins: number; podiums: number }[]).map((s) => ({
      name: s.name,
      starts: s.starts,
      wins: s.wins,
      podiums: s.podiums,
    })),
  };
}

export async function driverRecord(db: D1Database, url: URL): Promise<Answer> {
  const name = url.searchParams.get("name") ?? "";
  const key = name.length <= 64 ? driverNameKey(name) : "";
  if (!key) return fail("name is required");
  const row = await db
    .prepare(
      `SELECT (SELECT c2.name FROM race_cars c2 JOIN races r2 ON r2.id = c2.race_id WHERE c2.name_key = ? ORDER BY r2.finished_ms DESC LIMIT 1) AS name, COUNT(*) AS starts, SUM(c.dnf = 0) AS finishes, ${WIN} AS wins, ${PODIUM} AS podiums, MIN(CASE WHEN c.dnf = 0 THEN c.position END) AS best FROM race_cars c WHERE c.name_key = ?`,
    )
    .bind(key, key)
    .first<{ name: string | null; starts: number; finishes: number | null; wins: number | null; podiums: number | null; best: number | null }>();
  return {
    status: 200,
    body: {
      name: row?.name ?? name.trim(),
      starts: row?.starts ?? 0,
      finishes: row?.finishes ?? 0,
      wins: row?.wins ?? 0,
      podiums: row?.podiums ?? 0,
      bestFinish: row?.best ?? null,
      safety: await safetyOfName(db, key),
    },
  };
}

/** The safety rating of whoever holds a name: their player account's, else the claiming key's; null without one */
async function safetyOfName(db: D1Database, nameKey: string): Promise<{ sr: number; races: number } | null> {
  try {
    const owner = await db.prepare("SELECT key_hash FROM drivers WHERE name_key = ?").bind(nameKey).first<{ key_hash: string }>();
    if (!owner?.key_hash) return null;
    const account = owner.key_hash.startsWith("account:")
      ? owner.key_hash.slice("account:".length)
      : (await accountsOfKeys(db, [owner.key_hash]).catch(() => undefined))?.get(owner.key_hash);
    const identity = account ? `account:${account}` : `key:${owner.key_hash}`;
    const r = await db.prepare("SELECT sr, races FROM safety_ratings WHERE identity = ?").bind(identity).first<{ sr: number; races: number }>();
    return r && r.races > 0 ? { sr: Math.round(r.sr * 10) / 10, races: r.races } : null;
  } catch {
    // No safety table yet (migration 0013 not applied)
    return null;
  }
}
