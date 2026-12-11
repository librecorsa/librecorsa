/**
 * The open races' official results, on D1 (cloudflare/migrations/0002_race_results.sql):
 *   GET /api/races/results?week=<challenge id>
 *       -> { week, races: [{ id, finishedMs, trackId, vehicle, laps, podium: [{ position, name, code, timeS, dnf }] }],
 *            standings: [{ name, starts, wins, podiums }] }
 *   GET /api/drivers/record?name=
 *       -> { name, starts, wins, podiums, bestFinish, safety: { sr, races } | null }   (safety: the rating of the key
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
import { CLAIM_LAPSES_MS, deleteLaps, driverNameKey, EVENT_ID_RE } from "./board";
import { accountsOfKeys, KEY_USE_REFRESH_MS, keyProvesName, missingAccountsSchema, type KeyAccount, type NameOwner } from "./name-proof";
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
}

/** A car on the grid as the race server knew it: the name it raced under, and its driver key's SHA-256 if it sent one */
export interface RaceEntrant {
  name: string;
  code: string;
  keyHash?: string;
}

/**
 * Resolves the claim key of each entrant whose driver key owns the name it raced under, along with the account
 * records (`KeyAccount`) of all entrants' keys so `claimRaceNames` can reuse them without extra D1 round-trips.
 */
async function provenNameKeysWithAccounts(
  db: D1Database,
  entrants: Record<string, RaceEntrant>,
): Promise<{ proven: Map<string, string>; keyAccounts: Map<string, KeyAccount> | undefined }> {
  const out = new Map<string, string>();
  const claimed = Object.entries(entrants).filter((entry): entry is [string, RaceEntrant & { keyHash: string }] => entry[1].keyHash !== undefined);
  if (claimed.length === 0) return { proven: out, keyAccounts: undefined };
  const keys = [...new Set(claimed.map(([, e]) => driverNameKey(e.name)))];
  const keyHashes = [...new Set(claimed.map(([, e]) => e.keyHash))];
  let keyAccounts: Map<string, KeyAccount> | undefined;
  let ownerRows: (NameOwner & { name_key: string })[];
  if (keyHashes.length <= 50) {
    try {
      const [accRes, ownerRes] = await db.batch([
        db
          .prepare(`SELECT key_hash, account_id, last_used_at FROM account_keys WHERE key_hash IN (${keyHashes.map(() => "?").join(",")})`)
          .bind(...keyHashes),
        db
          .prepare(`SELECT name_key, key_hash, account_id FROM drivers WHERE name_key IN (${keys.map(() => "?").join(",")})`)
          .bind(...keys),
      ]);
      keyAccounts = new Map(
        (accRes.results as { key_hash: string; account_id: string; last_used_at: number | null }[]).map((r) => [
          r.key_hash,
          { accountId: r.account_id, lastUsedAt: r.last_used_at },
        ]),
      );
      ownerRows = ownerRes.results as unknown as (NameOwner & { name_key: string })[];
    } catch (err) {
      if (!missingAccountsSchema(err)) throw err;
      keyAccounts = undefined;
      ownerRows = (
        await db
          .prepare(`SELECT name_key, key_hash FROM drivers WHERE name_key IN (${keys.map(() => "?").join(",")})`)
          .bind(...keys)
          .all<NameOwner & { name_key: string }>()
      ).results;
    }
  } else {
    keyAccounts = await accountsOfKeys(db, keyHashes);
    ownerRows = (
      await db
        .prepare(`SELECT name_key, key_hash${keyAccounts ? ", account_id" : ""} FROM drivers WHERE name_key IN (${keys.map(() => "?").join(",")})`)
        .bind(...keys)
        .all<NameOwner & { name_key: string }>()
    ).results;
  }
  const ownerOf = new Map(ownerRows.map((r) => [r.name_key, r]));
  for (const [peer, e] of claimed) {
    const key = driverNameKey(e.name);
    if (keyProvesName(ownerOf.get(key), e.keyHash, keyAccounts?.get(e.keyHash)?.accountId)) out.set(peer, key);
  }
  return { proven: out, keyAccounts };
}

/**
 * The claim key of each entrant whose driver key owns the name it raced under: the key that claimed it, or a key on
 * the name's player account (name-proof.ts)
 */
export async function provenNameKeys(db: D1Database, entrants: Record<string, RaceEntrant>): Promise<Map<string, string>> {
  return (await provenNameKeysWithAccounts(db, entrants)).proven;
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
 *
 * Returns `UPDATE account_keys SET last_used_at` statements to fold into `storeRaceResult`'s final `db.batch`.
 */
async function claimRaceNames(
  db: D1Database,
  ghosts: R2Bucket | undefined,
  rows: readonly OfficialResultRow[],
  entrants: Record<string, RaceEntrant>,
  proven: Map<string, string>,
  held: ReadonlySet<string>,
  keyAccounts: Map<string, KeyAccount> | undefined,
  nowMs: number,
): Promise<D1PreparedStatement[]> {
  interface Candidate {
    peer: string;
    nameKey: string;
    keyHash: string;
    account: KeyAccount | null | undefined;
  }
  const eligible: Candidate[] = [];
  for (const r of [...rows].sort((a, b) => a.position - b.position)) {
    const e = entrants[r.peer];
    if (r.dnf || r.dq || proven.has(r.peer) || !e?.keyHash) continue;
    const nameKey = driverNameKey(e.name);
    if (!nameKey || nameKey === STAND_IN_NAME_KEY || held.has(nameKey) || nameProblem(e.name)) continue;
    const account = keyAccounts === undefined ? undefined : (keyAccounts.get(e.keyHash) ?? null);
    eligible.push({ peer: r.peer, nameKey, keyHash: e.keyHash, account });
  }
  if (eligible.length === 0) return [];

  try {
    // 1. Check driver_bans for all candidate keys, names, and accounts in one query (graceful fallback without migration 0012)
    const bannedKeys = new Set<string>();
    const bannedNames = new Set<string>();
    const bannedAccounts = new Set<string>();
    try {
      const checkKeys = [...new Set(eligible.map((c) => c.keyHash))];
      const checkNames = [...new Set(eligible.map((c) => c.nameKey))];
      const checkAccounts = [...new Set(eligible.map((c) => c.account?.accountId).filter((id): id is string => Boolean(id)))];
      const conds = [
        `key_hash IN (${checkKeys.map(() => "?").join(",")})`,
        `name_key IN (${checkNames.map(() => "?").join(",")})`,
        ...(checkAccounts.length > 0 ? [`account_id IN (${checkAccounts.map(() => "?").join(",")})`] : []),
      ];
      const bans = await db
        .prepare(`SELECT name_key, key_hash, account_id FROM driver_bans WHERE ${conds.join(" OR ")}`)
        .bind(...checkKeys, ...checkNames, ...checkAccounts)
        .all<{ name_key: string | null; key_hash: string | null; account_id: string | null }>();
      for (const b of bans.results) {
        if (b.key_hash) bannedKeys.add(b.key_hash);
        if (b.name_key) bannedNames.add(b.name_key);
        if (b.account_id) bannedAccounts.add(b.account_id);
      }
    } catch {
      // No driver_bans table yet (pre-migration 0012): nobody is barred
    }

    const allowed = eligible.filter(
      (c) => !bannedKeys.has(c.keyHash) && !bannedNames.has(c.nameKey) && !(c.account?.accountId && bannedAccounts.has(c.account.accountId)),
    );
    if (allowed.length === 0) return [];

    // Deduplicate candidate nameKeys in finishing order so the highest-finishing eligible car wins any free name
    const seenNames = new Set<string>();
    const candidates: Candidate[] = [];
    for (const c of allowed) {
      if (seenNames.has(c.nameKey)) continue;
      seenNames.add(c.nameKey);
      candidates.push(c);
    }

    // 2. Batch lapsed-claim delete, claim inserts, owner reads, and leftover lap reads into one D1 round-trip
    const accounts = keyAccounts !== undefined;
    const candidateNames = candidates.map((c) => c.nameKey);
    const marks = candidateNames.map(() => "?").join(",");
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(`DELETE FROM drivers WHERE name_key IN (${marks}) AND last_seen < ?${accounts ? " AND account_id IS NULL" : ""}`)
        .bind(...candidateNames, nowMs - CLAIM_LAPSES_MS),
    ];
    for (const c of candidates) {
      stmts.push(
        accounts
          ? db
              .prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen, account_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name_key) DO NOTHING")
              .bind(c.nameKey, c.keyHash, nowMs, nowMs, c.account?.accountId ?? null)
          : db
              .prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT (name_key) DO NOTHING")
              .bind(c.nameKey, c.keyHash, nowMs, nowMs),
      );
    }
    stmts.push(
      db.prepare(`SELECT name_key, key_hash${accounts ? ", account_id" : ""} FROM drivers WHERE name_key IN (${marks})`).bind(...candidateNames),
      db.prepare(`SELECT id, name_key FROM laps WHERE name_key IN (${marks})`).bind(...candidateNames),
    );
    const results = await db.batch(stmts);
    const ownerRows = results[1 + candidates.length].results as unknown as (NameOwner & { name_key: string })[];
    const ownerOf = new Map(ownerRows.map((r) => [r.name_key, r]));
    const newlyClaimedNames = new Set<string>();
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (results[1 + i].meta?.changes === 1 && keyProvesName(ownerOf.get(c.nameKey), c.keyHash, c.account?.accountId)) {
        newlyClaimedNames.add(c.nameKey);
      }
    }

    const accountKeyUpdates: D1PreparedStatement[] = [];
    const refreshedKeys = new Set<string>();
    for (const c of allowed) {
      if (!keyProvesName(ownerOf.get(c.nameKey), c.keyHash, c.account?.accountId)) continue;
      proven.set(c.peer, c.nameKey);
      if (c.account && !refreshedKeys.has(c.keyHash) && (c.account.lastUsedAt === null || nowMs - c.account.lastUsedAt >= KEY_USE_REFRESH_MS)) {
        refreshedKeys.add(c.keyHash);
        accountKeyUpdates.push(db.prepare("UPDATE account_keys SET last_used_at = ? WHERE key_hash = ?").bind(nowMs, c.keyHash));
        c.account.lastUsedAt = nowMs;
      }
    }

    // 3. Delete any laps (and R2 ghosts) left behind under freshly claimed lapsed names
    if (newlyClaimedNames.size > 0) {
      const lapRows = results[2 + candidates.length].results as { id: string; name_key: string }[];
      const lapsedLapIds = lapRows.filter((r) => newlyClaimedNames.has(r.name_key)).map((r) => r.id);
      if (lapsedLapIds.length > 0) await deleteLaps({ db, ghosts }, lapsedLapIds);
    }
    return accountKeyUpdates;
  } catch (err) {
    console.error("race name claim", err);
    return [];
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
  const { proven, keyAccounts } = await provenNameKeysWithAccounts(db, entrants);
  const held = new Set(proven.values());
  const accountKeyUpdates = await claimRaceNames(db, ghosts, rows, entrants, proven, held, keyAccounts, race.finishedMs);
  const writes: D1PreparedStatement[] = [
    db
      .prepare("INSERT OR IGNORE INTO races (id, week, kind, track_id, vehicle, laps, finished_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(race.id, race.week, race.kind, race.trackId, race.vehicle, race.laps, race.finishedMs),
  ];
  for (const r of rows) {
    const e = entrants[r.peer];
    writes.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO race_cars (race_id, position, name_key, name, code, time_s, penalty_s, laps, best_lap_ms, dnf, grid${r.dq ? ", dq" : ""}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${r.dq ? ", 1" : ""})`,
        )
        .bind(race.id, r.position, proven.get(r.peer) ?? null, e?.name ?? "Driver", e?.code ?? "DRV", r.dnf ? null : r.timeS, r.penaltyS, r.laps, r.bestLapMs, r.dnf ? 1 : 0, r.grid),
    );
  }
  for (const nameKey of held) {
    writes.push(db.prepare("UPDATE drivers SET last_seen = ? WHERE name_key = ? AND last_seen < ?").bind(race.finishedMs, nameKey, race.finishedMs));
  }
  writes.push(...accountKeyUpdates);
  await db.batch(writes);
  // The week's results show the new race at once
  await forgetSharedRow(db, weekResultsKey(race.week));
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
      `SELECT (SELECT c2.name FROM race_cars c2 JOIN races r2 ON r2.id = c2.race_id WHERE c2.name_key = ? ORDER BY r2.finished_ms DESC LIMIT 1) AS name, COUNT(*) AS starts, ${WIN} AS wins, ${PODIUM} AS podiums, MIN(CASE WHEN c.dnf = 0 THEN c.position END) AS best FROM race_cars c WHERE c.name_key = ?`,
    )
    .bind(key, key)
    .first<{ name: string | null; starts: number; wins: number | null; podiums: number | null; best: number | null }>();
  return {
    status: 200,
    body: {
      name: row?.name ?? name.trim(),
      starts: row?.starts ?? 0,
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
      : (await accountsOfKeys(db, [owner.key_hash]).catch(() => undefined))?.get(owner.key_hash)?.accountId;
    const identity = account ? `account:${account}` : `key:${owner.key_hash}`;
    const r = await db.prepare("SELECT sr, races FROM safety_ratings WHERE identity = ?").bind(identity).first<{ sr: number; races: number }>();
    return r && r.races > 0 ? { sr: Math.round(r.sr * 10) / 10, races: r.races } : null;
  } catch {
    // No safety table yet (migration 0013 not applied)
    return null;
  }
}
