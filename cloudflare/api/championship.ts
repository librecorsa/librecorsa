/**
 * The weekly championship over Race A, B and C (src/lib/net/championship.ts), on the race results' database
 * (migration 0030):
 *   GET /api/championship?week=<challenge id>&name=
 *       -> ChampionshipTable: the week's first TABLE_ROWS drivers, how many have points, and the asked driver's own line
 *
 * A finisher's points are stored with the race (results.ts). A driver counts under a name proven with its driver key,
 * as in every other standing, and a barred one (driver_bans) not at all. The whole table is worked out once for
 * everybody and kept (shared-answers.ts); a stored race makes it stale at once.
 *
 * The three highest totals of a finished week win its medals (`cup_gold`, `cup_silver`, `cup_bronze` in driver_awards),
 * given once by the hourly cron, FINAL_AFTER_MS into the next week, when the last race of the old one is stored.
 */
import { CHAMPIONSHIP_RESULTS, type ChampionshipRow, type ChampionshipTable } from "../../src/lib/net/championship";
import { challengeAt, challengeById } from "../../src/lib/net/weekly-challenge";
import { driverNameKey, EVENT_ID_RE } from "./board";
import { forgetSharedRow, sharedRows } from "./shared-answers";
import type { D1Database } from "./types";

type Answer = { status: number; body: unknown };
const fail = (error: string, status = 400): Answer => ({ status, body: { ok: false, error } });

/** Drivers the table lists */
export const TABLE_ROWS = 100;
/** How long the table is shared before it is worked out again without a new race (a rename, a ban) (ms) */
export const CHAMPIONSHIP_KEPT_MS = 5 * 60_000;
/** The week's last race starts minutes before Monday 00:00 UTC and is stored within the hour (ms) */
export const FINAL_AFTER_MS = 3_600_000;
export const CUP_MEDALS = ["cup_gold", "cup_silver", "cup_bronze"] as const;
/** What the medals' rows say in driver_awards' `physics` (which tells a week's podiums apart) */
export const CUP_PHYSICS = "cup";

const tableKey = (week: string) => `championship:${week}`;
/** The table holds a new race's points at once */
export const forgetChampionship = (db: D1Database, week: string): Promise<void> => forgetSharedRow(db, tableKey(week));

interface Total {
  nameKey: string;
  name: string;
  points: number;
  races: number;
  wins: number;
}

/** Every driver's total of a week, in the table's order: points, then wins, then who had them first */
const TOTALS_SQL = (bans: boolean) => `WITH scored AS (
  SELECT c.name_key, c.name, c.points, c.position, r.finished_ms,
    ROW_NUMBER() OVER (PARTITION BY c.name_key ORDER BY c.points DESC, r.finished_ms) AS n
  FROM races r JOIN race_cars c ON c.race_id = r.id
  WHERE r.week = ? AND c.points > 0 AND c.name_key IS NOT NULL${bans ? " AND NOT EXISTS (SELECT 1 FROM driver_bans b WHERE b.name_key = c.name_key)" : ""}
), latest AS (
  SELECT name_key, name, MAX(finished_ms) FROM scored GROUP BY name_key
)
SELECT s.name_key AS nameKey, l.name AS name,
  SUM(CASE WHEN s.n <= ${CHAMPIONSHIP_RESULTS} THEN s.points ELSE 0 END) AS points,
  COUNT(*) AS races, SUM(s.position = 1) AS wins,
  MAX(CASE WHEN s.n <= ${CHAMPIONSHIP_RESULTS} THEN s.finished_ms END) AS last_ms
FROM scored s JOIN latest l ON l.name_key = s.name_key
GROUP BY s.name_key
ORDER BY points DESC, wins DESC, last_ms, s.name_key`;

async function totals(db: D1Database, week: string): Promise<Total[]> {
  const read = async (bans: boolean) =>
    (await db.prepare(TOTALS_SQL(bans)).bind(week).all<Total & { last_ms: number }>()).results.map(({ nameKey, name, points, races, wins }) => ({ nameKey, name, points, races, wins }));
  try {
    return await read(true);
  } catch (err) {
    if (/no such table: driver_bans/i.test(String(err))) return read(false);
    // Before migration 0030 no race has points
    if (/no such column/i.test(String(err))) return [];
    throw err;
  }
}

const rowOf = (t: Total, i: number): ChampionshipRow => ({ rank: i + 1, name: t.name, points: t.points, races: t.races, wins: t.wins });

export async function championship(db: D1Database, url: URL, nowMs: number): Promise<Answer> {
  const asked = url.searchParams.get("week") ?? "";
  const week = asked === "" ? challengeAt(nowMs) : EVENT_ID_RE.test(asked) ? challengeById(asked) : null;
  if (!week || week.startsMs > nowMs) return fail("Unknown week");
  const all = await sharedRows(db, tableKey(week.id), nowMs, CHAMPIONSHIP_KEPT_MS, () => totals(db, week.id));
  const nameKey = driverNameKey((url.searchParams.get("name") ?? "").slice(0, 64));
  const mine = nameKey ? all.findIndex((t) => t.nameKey === nameKey) : -1;
  const body: ChampionshipTable & { ok: true } = {
    ok: true,
    week: week.id,
    startsMs: week.startsMs,
    endsMs: week.endsMs,
    total: all.length,
    rows: all.slice(0, TABLE_ROWS).map(rowOf),
    me: mine >= 0 ? rowOf(all[mine], mine) : null,
  };
  return { status: 200, body };
}

/** The medals of the week that ended last, once: nothing while its last race may still be running, or after they are given */
export async function awardChampionship(db: D1Database, nowMs: number): Promise<number> {
  const week = challengeAt(challengeAt(nowMs).startsMs - 1);
  if (nowMs < week.endsMs + FINAL_AFTER_MS) return 0;
  const given = await db
    .prepare(`SELECT 1 AS x FROM driver_awards WHERE event_id = ? AND physics = ? AND awarded_by = 'auto' LIMIT 1`)
    .bind(week.id, CUP_PHYSICS)
    .first();
  if (given) return 0;
  const podium = (await totals(db, week.id)).slice(0, CUP_MEDALS.length);
  if (podium.length === 0) return 0;
  await db.batch(
    podium.map((t, i) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO driver_awards (name_key, badge_type, event_id, physics, note, awarded_at, awarded_by, driver_name) VALUES (?, ?, ?, ?, '', ?, 'auto', ?)",
        )
        .bind(t.nameKey, CUP_MEDALS[i], week.id, CUP_PHYSICS, nowMs, t.name),
    ),
  );
  return podium.length;
}

/** A barred driver's championship medals go with their laps */
export async function takeCupMedals(db: D1Database, nameKey: string): Promise<void> {
  try {
    await db.prepare("DELETE FROM driver_awards WHERE name_key = ? AND physics = ? AND awarded_by = 'auto'").bind(nameKey, CUP_PHYSICS).run();
  } catch (err) {
    if (!/no such table/i.test(String(err))) throw err;
  }
}
