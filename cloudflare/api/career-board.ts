/**
 * The career board (SPEC 7), on the lap boards' database (migration 0025), behind the ONLINE_CAREERS switch:
 *   POST /api/careers            { driverKey, name, code, career: CareerBoardPayload }
 *                                -> { ok: true, rank, total, score, seasons } | { ok: false, code, error, taken?, notGrown? }
 *   GET  /api/careers?discipline=&limit=&offset=&name=
 *                                -> { ok: true, discipline, offset, total, rows: CareerBoardRow[], me: CareerBoardRow | null }
 *                                   (limit 1 to 50, 20 by default; `me`: the named driver's best career there)
 *   GET  /api/careers/<id>?name= -> { ok: true, row: CareerBoardRow, detail: CareerBoardDetail } | 404
 *   DELETE /api/admin/careers/<name>[/<id>]   (index.ts, with the admin key) one career of a driver's, or all of them
 *
 * What it ranks: one row per player per career, its score the career's scoring version 2 seasons added up
 * (src/lib/career/board-payload.ts); a row is replaced only when its season count or score grew (and never by a copy
 * with fewer seasons). Every career sent is checked first (career-check.ts): the scores worked out again with the
 * game's own code, the ladder followed.
 *
 * Who sends it: the lap boards' driver name and key, proven exactly as a lap upload proves them (board.ts `claimName`,
 * name-proof.ts): the name filter, the ban list (`isBanned`), a name held by another key or account refused. A row
 * belongs to its player (`owner`: the key's account, else the key's hash), not to the name, so a rename or a second
 * device on the same account keeps one row; the name shown is the one it was last sent under. Rows another player left
 * under a name (a claim that lapsed or was given up in a rename) go when the name's holder sends a career.
 *
 * Limits: one address a few sends a minute (BOARD_LIMIT, counted apart from lap uploads, index.ts) and
 * MAX_POSTS_PER_HOUR an hour (career_posts, hashed address), a body of at most MAX_BODY_BYTES, at most MAX_SEASONS
 * seasons. Nothing is stored that the lap boards don't already keep (a name, a code, the key's hash or account id).
 *
 * Queries (measured, verify-career-board.ts): a send that is taken makes about 14 (the hourly count, the key's account,
 * the ban list, the name's claim, the career's rows, then one batch that writes it and reads its place); one the board
 * has already 9 (11 when it renames the row), one the check refuses 1 or 2 (the hourly count); a page of a board one
 * batch of 3, or 5 with the driver's own row; a drill-down 1; an admin delete 1.
 */
import { CAREER_DISCIPLINES, type CareerDisciplineId } from "../../src/lib/career/ladder";
import type { CareerBoardDetail, CareerBoardRow, CareerBoardStatus } from "../../src/lib/career/board-payload";
import { nameProblem } from "../../src/lib/net/name-filter";
import { BANNED, claimName, driverNameKey, isBanned, sha256Hex } from "./board";
import { checkCareer, type CareerCheckCode } from "./career-check";
import { accountOfKey } from "./name-proof";
import type { D1Database, R2Bucket } from "./types";

export interface CareerBoardDeps {
  db: D1Database;
  /** The lap ghosts: a fresh claim of a lapsed name takes the laps left under it, with their ghosts (board.ts claimName) */
  ghosts?: R2Bucket;
  now: () => number;
}

type Answer = { status: number; body: unknown };

/** Why a request was refused: a stable code the game words itself (src/lib/career/board-client.ts) */
export type CareerBoardCode = CareerCheckCode | "limited" | "tooLarge" | "json" | "name" | "key" | "banned" | "taken" | "notGrown" | "notFound" | "query";
const fail = (code: CareerBoardCode, error: string, status = 400, extra: Record<string, unknown> = {}): Answer => ({
  status,
  body: { ok: false, code, error, ...extra },
});

/** A whole career of 40 seasons is under 200 KB */
export const MAX_BODY_BYTES = 256 * 1024;
/** A send is a season's end: a few an hour cover a device sending several careers again after being offline */
export const MAX_POSTS_PER_HOUR = 12;
const DRIVER_KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;
const CAREER_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
const MAX_NAME_LENGTH = 64;
const MAX_CODE_LENGTH = 16;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_OFFSET = 100_000;
/** The board's order, everywhere a place is worked out: score, then who got there first, then the career */
const ORDER = "score DESC, updated_at, career_id";

const NAME_TAKEN = "This name is taken. Sign in to the account that holds it, import your driver key under Lap Times, or race under another name";

/** Counts one send from the request's address this hour (hashed); true once past the hourly limit */
async function overPostLimit(deps: CareerBoardDeps, request: Request, nowMs: number): Promise<boolean> {
  const hour = Math.floor(nowMs / 3_600_000);
  const client = await sha256Hex(request.headers.get("CF-Connecting-IP") ?? "unknown");
  const used = await deps.db
    .prepare("INSERT INTO career_posts (client_hash, hour, count) VALUES (?, ?, 1) ON CONFLICT (client_hash, hour) DO UPDATE SET count = count + 1 RETURNING count")
    .bind(client, hour)
    .first<{ count: number }>();
  if (used && used.count === 1) await deps.db.prepare("DELETE FROM career_posts WHERE hour < ?").bind(hour - 1).run();
  return (used?.count ?? 1) > MAX_POSTS_PER_HOUR;
}

/** POST /api/careers: a career sent at a season's end. A refusal goes to the Workers Logs with its reason (no name) */
export async function submitCareer(deps: CareerBoardDeps, request: Request): Promise<Answer> {
  const seen: { id?: string; discipline?: string } = {};
  const answer = await takeCareer(deps, request, seen);
  const body = answer.body as { code?: unknown; error?: unknown };
  if (answer.status >= 400 && body.code !== "notGrown") {
    console.warn(JSON.stringify({ event: "career_refused", status: answer.status, code: body.code, error: body.error, ...seen }));
  }
  return answer;
}

async function takeCareer(deps: CareerBoardDeps, request: Request, seen: { id?: string; discipline?: string }): Promise<Answer> {
  const nowMs = deps.now();
  if (await overPostLimit(deps, request, nowMs)) return fail("limited", "Too many careers sent, try again later", 429);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return fail("tooLarge", "Career is too large", 413);
  // A body sent without a length (chunked) is measured once read
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return fail("tooLarge", "Career is too large", 413);
  let body: { driverKey?: unknown; name?: unknown; code?: unknown; career?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return fail("json", "Body is not valid JSON");
  }
  if (typeof body !== "object" || body === null) return fail("json", "Body is not valid JSON");
  const raw = body.career as { id?: unknown; discipline?: unknown } | undefined;
  if (typeof raw?.id === "string") seen.id = raw.id.slice(0, 48);
  if (typeof raw?.discipline === "string") seen.discipline = raw.discipline.slice(0, 16);

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) return fail("name", "Invalid driver name");
  if (code.length === 0 || code.length > MAX_CODE_LENGTH) return fail("name", "Invalid driver code");
  const badName = nameProblem(name);
  if (badName) return fail("name", badName);
  if (typeof body.driverKey !== "string" || !DRIVER_KEY_RE.test(body.driverKey)) return fail("key", "Missing driver key. Reload the game and try again");

  const checked = checkCareer(body.career);
  if (!checked.ok) return fail(checked.code, checked.error, 422);
  const career = checked.career;

  const keyHash = await sha256Hex(body.driverKey);
  const nameKey = driverNameKey(name);
  const account = await accountOfKey(deps.db, keyHash);
  if (await isBanned(deps.db, keyHash, [nameKey], account?.accountId)) return fail("banned", BANNED, 403);
  if (!(await claimName(deps, nameKey, keyHash, account, nowMs))) return fail("taken", NAME_TAKEN, 409, { taken: true });

  // The player: the key's account when it has one, else the key. Their copy under the other (a key that joined an
  // account since) is the same career
  const byKey = `k:${keyHash}`;
  const owner = account?.accountId ? `a:${account.accountId}` : byKey;
  const theirs = [...new Set([owner, byKey])];
  const before = await deps.db
    .prepare(`SELECT owner, seasons, score, name_key, driver_name, driver_code FROM career_board WHERE career_id = ? AND owner IN (${theirs.map(() => "?").join(", ")})`)
    .bind(career.id, ...theirs)
    .all<{ owner: string; seasons: number; score: number; name_key: string; driver_name: string; driver_code: string }>();
  const had = before.results.reduce((a, r) => ({ seasons: Math.max(a.seasons, r.seasons), score: Math.max(a.score, r.score) }), { seasons: 0, score: -1 });
  const grown = career.seasons >= had.seasons && (career.seasons > had.seasons || career.score > had.score);
  if (!grown) {
    // Not grown, but sent under a new name or code (a rename since): the row follows the name it was just proven under,
    // so a finished career isn't left under a name its player gave up (and dropped when someone else claims it)
    const renamed = before.results.some((r) => r.name_key !== nameKey || r.driver_name !== name || r.driver_code !== code);
    if (renamed) {
      await deps.db.batch([
        deps.db.prepare(`DELETE FROM career_board WHERE name_key = ? AND owner NOT IN (${theirs.map(() => "?").join(", ")})`).bind(nameKey, ...theirs),
        deps.db
          .prepare(`UPDATE career_board SET name_key = ?, driver_name = ?, driver_code = ? WHERE career_id = ? AND owner IN (${theirs.map(() => "?").join(", ")})`)
          .bind(nameKey, name, code, career.id, ...theirs),
      ]);
    }
    return fail("notGrown", "The board has this career as far as this already", 409, { notGrown: true, ...(renamed ? { renamed: true } : {}) });
  }

  const others = theirs.filter((o) => o !== owner);
  const statements = [
    // Rows another player left under this name (a claim that lapsed, or was given up in a rename)
    deps.db.prepare(`DELETE FROM career_board WHERE name_key = ? AND owner NOT IN (${theirs.map(() => "?").join(", ")})`).bind(nameKey, ...theirs),
    ...(others.length
      ? [deps.db.prepare(`DELETE FROM career_board WHERE career_id = ? AND owner IN (${others.map(() => "?").join(", ")})`).bind(career.id, ...others)]
      : []),
    // Written only while it grew: a copy sent at the same moment with as much or more is kept
    deps.db
      .prepare(
        "INSERT INTO career_board (owner, career_id, discipline, name_key, driver_name, driver_code, score, seasons, old_seasons, top_series, status, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (owner, career_id) DO UPDATE SET " +
          "discipline = excluded.discipline, name_key = excluded.name_key, driver_name = excluded.driver_name, driver_code = excluded.driver_code, " +
          "score = excluded.score, seasons = excluded.seasons, old_seasons = excluded.old_seasons, top_series = excluded.top_series, " +
          "status = excluded.status, updated_at = excluded.updated_at " +
          "WHERE excluded.seasons >= career_board.seasons AND (excluded.seasons > career_board.seasons OR excluded.score > career_board.score)",
      )
      .bind(owner, career.id, career.discipline, nameKey, name, code, career.score, career.seasons, career.oldSeasons, career.topSeries, career.status, nowMs, nowMs),
    // Its drill-down, when the row is the one sent
    deps.db
      .prepare(
        "INSERT INTO career_board_detail (owner, career_id, detail) SELECT ?, ?, ? " +
          "WHERE EXISTS (SELECT 1 FROM career_board WHERE owner = ? AND career_id = ? AND seasons = ? AND score = ?) " +
          "ON CONFLICT (owner, career_id) DO UPDATE SET detail = excluded.detail",
      )
      .bind(owner, career.id, JSON.stringify(career.detail), owner, career.id, career.seasons, career.score),
    deps.db.prepare("SELECT COUNT(*) AS above FROM career_board WHERE discipline = ? AND score > ?").bind(career.discipline, career.score),
    deps.db.prepare("SELECT careers FROM career_board_counts WHERE discipline = ?").bind(career.discipline),
  ];
  const results = await deps.db.batch(statements);
  const above = (results[results.length - 2].results[0] as { above: number } | undefined)?.above ?? 0;
  const total = (results[results.length - 1].results[0] as { careers: number } | undefined)?.careers ?? 0;
  return { status: 200, body: { ok: true, rank: 1 + above, total, score: career.score, seasons: career.seasons } };
}

interface Row {
  career_id: string;
  driver_name: string;
  driver_code: string;
  score: number;
  seasons: number;
  old_seasons: number;
  top_series: string;
  status: string;
  updated_at: number;
}
const ROW_COLUMNS = "career_id, driver_name, driver_code, score, seasons, old_seasons, top_series, status, updated_at";

const rowOf = (r: Row, rank: number): CareerBoardRow => ({
  rank,
  careerId: r.career_id,
  name: r.driver_name,
  code: r.driver_code,
  score: r.score,
  seasons: r.seasons,
  oldSeasons: r.old_seasons,
  topSeries: r.top_series,
  status: r.status as CareerBoardStatus,
  updatedAt: r.updated_at,
});

const disciplineOf = (raw: string | null): CareerDisciplineId | null =>
  (CAREER_DISCIPLINES as readonly (string | null)[]).includes(raw) ? (raw as CareerDisciplineId) : null;

/** GET /api/careers: a page of a discipline's board, and the named driver's best career on it */
export async function listCareers(db: D1Database, url: URL): Promise<Answer> {
  const q = url.searchParams;
  const discipline = disciplineOf(q.get("discipline"));
  if (!discipline) return fail("query", "discipline is required");
  const limitRaw = Number(q.get("limit"));
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(MAX_LIMIT, Math.floor(limitRaw)) : DEFAULT_LIMIT;
  const offsetRaw = Number(q.get("offset"));
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.min(MAX_OFFSET, Math.floor(offsetRaw)) : 0;
  const name = q.get("name");
  const nameKey = name && name.length <= MAX_NAME_LENGTH ? driverNameKey(name) : "";

  const statements = [
    db.prepare(`SELECT ${ROW_COLUMNS} FROM career_board WHERE discipline = ? ORDER BY ${ORDER} LIMIT ? OFFSET ?`).bind(discipline, limit, offset),
    db.prepare("SELECT careers FROM career_board_counts WHERE discipline = ?").bind(discipline),
    // The careers above the page's first (a tie with it shares its rank)
    offset > 0
      ? db
          .prepare(`SELECT COUNT(*) AS above FROM career_board WHERE discipline = ? AND score > (SELECT score FROM career_board WHERE discipline = ? ORDER BY ${ORDER} LIMIT 1 OFFSET ?)`)
          .bind(discipline, discipline, offset)
      : db.prepare("SELECT 0 AS above"),
  ];
  if (nameKey) {
    statements.push(
      db.prepare(`SELECT ${ROW_COLUMNS} FROM career_board WHERE name_key = ? AND discipline = ? ORDER BY ${ORDER} LIMIT 1`).bind(nameKey, discipline),
      db
        .prepare("SELECT COUNT(*) AS above FROM career_board WHERE discipline = ? AND score > (SELECT MAX(score) FROM career_board WHERE name_key = ? AND discipline = ?)")
        .bind(discipline, nameKey, discipline),
    );
  }
  const results = await db.batch(statements);
  const page = results[0].results as unknown as Row[];
  const firstAbove = (results[2].results[0] as { above: number } | undefined)?.above ?? 0;
  const rows: CareerBoardRow[] = [];
  page.forEach((r, i) => {
    const rank = i === 0 ? 1 + firstAbove : r.score === page[i - 1].score ? rows[i - 1].rank : offset + i + 1;
    rows.push(rowOf(r, rank));
  });
  const mine = nameKey ? (results[3].results[0] as unknown as Row | undefined) : undefined;
  const myAbove = nameKey ? ((results[4].results[0] as { above: number } | undefined)?.above ?? 0) : 0;
  return {
    status: 200,
    body: {
      ok: true,
      discipline,
      offset,
      total: (results[1].results[0] as { careers: number } | undefined)?.careers ?? 0,
      rows,
      me: mine ? rowOf(mine, 1 + myAbove) : null,
    },
  };
}

/** GET /api/careers/<id>?name=: one career's row, its place, and its seasons and rounds */
export async function careerDetail(db: D1Database, url: URL, careerId: string): Promise<Answer> {
  const name = url.searchParams.get("name") ?? "";
  if (!CAREER_ID_RE.test(careerId) || name.length === 0 || name.length > MAX_NAME_LENGTH) return fail("query", "career id and name are required");
  const r = await db
    .prepare(
      `SELECT ${ROW_COLUMNS.split(", ").map((c) => `b.${c}`).join(", ")}, d.detail, ` +
        "(SELECT COUNT(*) FROM career_board c WHERE c.discipline = b.discipline AND c.score > b.score) AS above " +
        `FROM career_board b JOIN career_board_detail d ON d.owner = b.owner AND d.career_id = b.career_id WHERE b.career_id = ? AND b.name_key = ? ORDER BY b.${ORDER.split(", ").join(", b.")} LIMIT 1`,
    )
    .bind(careerId, driverNameKey(name))
    .first<Row & { detail: string; above: number }>();
  if (!r) return fail("notFound", "No such career on the board", 404);
  let detail: CareerBoardDetail;
  try {
    detail = JSON.parse(r.detail) as CareerBoardDetail;
  } catch {
    return fail("notFound", "No such career on the board", 404);
  }
  return { status: 200, body: { ok: true, row: rowOf(r, 1 + r.above), detail } };
}

// ---- The owner's controls (index.ts, behind the admin key)

/** DELETE /api/admin/careers/<name>/<id>: one career of a driver's off the board */
export async function adminDeleteCareer(db: D1Database, rawName: string, careerId: string): Promise<Answer> {
  const nameKey = driverNameKey(rawName);
  if (!nameKey || nameKey.length > MAX_NAME_LENGTH || !CAREER_ID_RE.test(careerId)) return fail("query", "Invalid driver name or career id");
  const done = await db.prepare("DELETE FROM career_board WHERE name_key = ? AND career_id = ?").bind(nameKey, careerId).run();
  if (!(done.meta?.changes ?? 0)) return fail("notFound", "No such career on the board", 404);
  return { status: 200, body: { ok: true, nameKey, careerId, deleted: done.meta.changes } };
}

/** DELETE /api/admin/careers/<name>: every career of a driver's off the board */
export async function adminClearDriverCareers(db: D1Database, rawName: string): Promise<Answer> {
  const nameKey = driverNameKey(rawName);
  if (!nameKey || nameKey.length > MAX_NAME_LENGTH) return fail("query", "Invalid driver name");
  const done = await db.prepare("DELETE FROM career_board WHERE name_key = ?").bind(nameKey).run();
  return { status: 200, body: { ok: true, nameKey, deleted: done.meta?.changes ?? 0 } };
}

/**
 * A barred driver's careers off the board (admin.ts `adminBanDriver`): under the name, and every one their key or
 * account sent under another. Nothing on a database without migration 0025
 */
export async function deleteBannedCareers(db: D1Database, nameKey: string, keyHash: string | null, accountId: string | null): Promise<number> {
  const owners = [...(keyHash ? [`k:${keyHash}`] : []), ...(accountId ? [`a:${accountId}`] : [])];
  try {
    const done = await db
      .prepare(`DELETE FROM career_board WHERE name_key = ?${owners.map(() => " OR owner = ?").join("")}`)
      .bind(nameKey, ...owners)
      .run();
    return done.meta?.changes ?? 0;
  } catch (err) {
    if (/no such table: career_board/i.test(String(err))) return 0;
    throw err;
  }
}
