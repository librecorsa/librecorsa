/**
 * Players' reports of other drivers in online races (#251), for the owner's review in /admin. Modelled on
 * AssettoServer's ReportPlugin (a reason, the last minute's replay clip and an audit log, sent to its owner), here to a
 * queue on D1 with the clip on R2 instead of a webhook:
 *   POST /api/reports   { driverKey, race: { id, kind, trackId }, reporter: { name, code }, accused: { name, code },
 *                         reason, text?, atS?, clip }   -> { ok, id }
 *   GET  /api/admin/reports?status=open|all          -> { ready, reports: [...newest first] }
 *   GET  /api/admin/reports/<id>                     -> { report: { ...row, clip } }
 *   POST /api/admin/reports/<id>  { status: "dismissed" | "actioned", srPenalty? }   the owner's decision; a safety
 *                                 rating penalty reaches the accused when the race was an open one and their name
 *                                 was proven (results.ts)
 *
 * Free to run: a report needs a driver key, one address may send a few a minute (BOARD_LIMIT, counted apart from lap
 * uploads) and REPORTS_PER_IP_PER_DAY a day, one key five a day, and all players together REPORTS_PER_DAY a day; the
 * body is read no further than its cap, a clip is at most MAX_CLIP_CHARS; and
 * every report older than 30 days goes, with its clip, when a new one comes in. At that size the queue stays inside
 * the plan's included D1 and R2 use.
 */
import { driverNameKey, sha256Hex } from "./board";
import { accountsOfKeys } from "./name-proof";
import { REPORT_REASONS } from "../../src/lib/net/report-clip";
import type { D1Database, R2Bucket } from "./types";

type Answer = { status: number; body: unknown };
const fail = (error: string, status = 400): Answer => ({ status, body: { ok: false, error } });

export const MAX_CLIP_CHARS = 400_000;
const MAX_BODY_CHARS = MAX_CLIP_CHARS + 8_000;
export const REPORTS_PER_KEY_PER_DAY = 5;
/** One address (a home, a LAN with a few players behind it) a day */
export const REPORTS_PER_IP_PER_DAY = 10;
export const REPORTS_PER_DAY = 200;
const KEEP_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;
const DRIVER_KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;
const REPORT_ID_RE = /^[0-9a-f]{24}$/;
const RACE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const clipKey = (id: string) => `reports/${id}.json`;
/** A name matched as itself in a LIKE pattern (with a backslash as its ESCAPE): its %, _ and backslashes are no wildcards */
const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const clean = (v: unknown, max: number) => (typeof v === "string" ? Array.from(v.replace(/[\u0000-\u001f\u007f<>]/g, " ").trim()).slice(0, max).join("") : "");

export interface ReportDeps {
  db: D1Database;
  clips: R2Bucket;
  now: () => number;
}

/** A clip as the game makes it (src/lib/net/report-clip.ts): checked for shape, kept as sent */
function clipProblem(clip: unknown): string | null {
  if (!clip || typeof clip !== "object") return "clip is missing";
  const c = clip as { cars?: unknown; hz?: unknown };
  if (!Array.isArray(c.cars) || c.cars.length === 0 || c.cars.length > 24) return "clip has no cars";
  for (const car of c.cars) {
    const k = car as { id?: unknown; samples?: unknown };
    if (typeof k.id !== "string" || !Array.isArray(k.samples) || k.samples.length > 1200) return "clip car is malformed";
  }
  return null;
}

/** The body as text, read no further than `max` bytes (null past it): a body that says nothing of its length, or lies
 *  about it, is never held whole */
async function readCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function submitReport(deps: ReportDeps, request: Request): Promise<Answer> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_CHARS) return fail("The report is too large", 413);
  const text = await readCapped(request, MAX_BODY_CHARS);
  if (text === null) return fail("The report is too large", 413);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("The report is not valid JSON");
  }
  if (!raw || typeof raw !== "object") return fail("The report is not valid JSON");
  if (typeof raw.driverKey !== "string" || !DRIVER_KEY_RE.test(raw.driverKey)) return fail("A report needs your driver key");
  const race = raw.race as { id?: unknown; kind?: unknown; trackId?: unknown } | undefined;
  if (!race || typeof race.id !== "string" || !RACE_ID_RE.test(race.id) || (race.kind !== "open" && race.kind !== "room")) return fail("Which race?");
  const accused = raw.accused as { name?: unknown; code?: unknown } | undefined;
  const reporter = raw.reporter as { name?: unknown; code?: unknown } | undefined;
  const accusedName = clean(accused?.name, 32);
  if (!accusedName) return fail("Who are you reporting?");
  if (!(REPORT_REASONS as readonly unknown[]).includes(raw.reason)) return fail("Why are you reporting them?");
  const clipText = JSON.stringify(raw.clip ?? null);
  if (clipText.length > MAX_CLIP_CHARS) return fail("The clip is too long", 413);
  const problem = clipProblem(raw.clip);
  if (problem) return fail(problem);

  const now = deps.now();
  const keyHash = await sha256Hex(raw.driverKey);
  const ipHash = await sha256Hex(`${Math.floor(now / DAY_MS)}:${request.headers.get("CF-Connecting-IP") ?? "unknown"}`);
  const counts = await deps.db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM reports WHERE created_ms >= ?) AS day, (SELECT COUNT(*) FROM reports WHERE reporter_key = ? AND created_ms >= ?) AS mine, (SELECT COUNT(*) FROM reports WHERE reporter_ip = ? AND created_ms >= ?) AS here",
    )
    .bind(now - DAY_MS, keyHash, now - DAY_MS, ipHash, now - DAY_MS)
    .first<{ day: number; mine: number; here: number }>();
  if ((counts?.mine ?? 0) >= REPORTS_PER_KEY_PER_DAY || (counts?.here ?? 0) >= REPORTS_PER_IP_PER_DAY) {
    return fail("You've sent the most reports a day allows. Try again tomorrow.", 429);
  }
  if ((counts?.day ?? 0) >= REPORTS_PER_DAY) return fail("The report queue is full today. Try again tomorrow.", 429);

  // Reports past their month go, with their clips
  const old = await deps.db.prepare("SELECT id FROM reports WHERE created_ms < ? LIMIT 50").bind(now - KEEP_MS).all<{ id: string }>();
  if (old.results.length > 0) {
    await deps.clips.delete(old.results.map((r) => clipKey(r.id)));
    await deps.db.prepare(`DELETE FROM reports WHERE id IN (${old.results.map(() => "?").join(",")})`).bind(...old.results.map((r) => r.id)).run();
  }

  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  const atS = typeof raw.atS === "number" && Number.isFinite(raw.atS) && raw.atS >= 0 && raw.atS < 1e6 ? raw.atS : null;
  // The row first, so the caps count it before its clip costs anything; a clip that fails to store takes the row back
  await deps.db
    .prepare(
      "INSERT INTO reports (id, race_id, race_kind, track_id, reporter_name, reporter_code, reporter_key, reporter_ip, accused_name, accused_code, reason, text, at_s, status, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)",
    )
    .bind(id, race.id, race.kind, clean(race.trackId, 64), clean(reporter?.name, 32) || "Driver", clean(reporter?.code, 3), keyHash, ipHash, accusedName, clean(accused?.code, 3), raw.reason, clean(raw.text, 300), atS, now)
    .run();
  try {
    await deps.clips.put(clipKey(id), clipText, { httpMetadata: { contentType: "application/json" } });
  } catch (err) {
    await deps.db.prepare("DELETE FROM reports WHERE id = ?").bind(id).run();
    throw err;
  }
  return { status: 200, body: { ok: true, id } };
}

interface ReportRaw {
  id: string;
  race_id: string;
  race_kind: string;
  track_id: string;
  reporter_name: string;
  reporter_code: string;
  accused_name: string;
  accused_code: string;
  reason: string;
  text: string;
  at_s: number | null;
  status: string;
  sr_penalty: number | null;
  created_ms: number;
  resolved_ms: number | null;
}

const reportOf = (r: ReportRaw) => ({
  id: r.id,
  raceId: r.race_id,
  raceKind: r.race_kind,
  trackId: r.track_id,
  reporter: { name: r.reporter_name, code: r.reporter_code },
  accused: { name: r.accused_name, code: r.accused_code },
  reason: r.reason,
  text: r.text,
  atS: r.at_s,
  status: r.status,
  srPenalty: r.sr_penalty,
  createdMs: r.created_ms,
  resolvedMs: r.resolved_ms,
});
export type AdminReport = ReturnType<typeof reportOf>;

const COLS = "id, race_id, race_kind, track_id, reporter_name, reporter_code, accused_name, accused_code, reason, text, at_s, status, sr_penalty, created_ms, resolved_ms";

export async function adminListReports(db: D1Database, url: URL): Promise<Answer> {
  const open = (url.searchParams.get("status") ?? "open") === "open";
  try {
    const rows = await db.prepare(`SELECT ${COLS} FROM reports ${open ? "WHERE status = 'open'" : ""} ORDER BY created_ms DESC LIMIT 100`).all<ReportRaw>();
    return { status: 200, body: { ready: true, reports: rows.results.map(reportOf) } };
  } catch (err) {
    if (err instanceof Error && /no such table/i.test(err.message)) return { status: 200, body: { ready: false, reports: [] } };
    throw err;
  }
}

export async function adminReport(deps: ReportDeps, id: string): Promise<Answer> {
  if (!REPORT_ID_RE.test(id)) return fail("bad report");
  const row = await deps.db.prepare(`SELECT ${COLS} FROM reports WHERE id = ?`).bind(id).first<ReportRaw>();
  if (!row) return fail("Not found", 404);
  const obj = await deps.clips.get(clipKey(id));
  let clip: unknown = null;
  if (obj) {
    try {
      clip = JSON.parse(await obj.text());
    } catch {
      clip = null;
    }
  }
  // An open race's own race control incidents with the accused, from its log: the audit next to the clip
  let incidents: unknown[] = [];
  if (row.race_kind === "open" && /^open-/.test(row.race_id)) {
    try {
      const r = await deps.db
        .prepare("SELECT n, kind, at_s, car_a, car_b, fault, calls FROM steward_incidents WHERE race_id = ? AND (car_a LIKE ? ESCAPE '\\' OR car_b LIKE ? ESCAPE '\\') ORDER BY n")
        .bind(row.race_id, `% ${likeLiteral(row.accused_name)}`, `% ${likeLiteral(row.accused_name)}`)
        .all();
      incidents = r.results;
    } catch {
      incidents = [];
    }
  }
  return { status: 200, body: { report: { ...reportOf(row), clip, incidents } } };
}

/** The driver's safety rating identity: their proven name in the open race reported (results.ts), else null */
async function provenIdentity(db: D1Database, raceId: string, raceKind: string, driverName: string): Promise<string | null> {
  if (raceKind !== "open") return null;
  const car = await db.prepare("SELECT name_key FROM race_cars WHERE race_id = ? AND name = ? AND name_key IS NOT NULL").bind(raceId, driverName).first<{ name_key: string }>();
  const nameKey = car?.name_key ?? null;
  if (!nameKey || nameKey !== driverNameKey(driverName)) return null;
  const owner = await db.prepare("SELECT key_hash FROM drivers WHERE name_key = ?").bind(nameKey).first<{ key_hash: string }>();
  if (!owner?.key_hash) return null;
  const accounts = await accountsOfKeys(db, [owner.key_hash]).catch(() => undefined);
  const account = accounts?.get(owner.key_hash);
  return account ? `account:${account}` : `key:${owner.key_hash}`;
}

/** The reporter's safety rating identity in an open race: proven name first, else their submitted driver key hash */
async function reporterIdentity(db: D1Database, row: ReportRaw & { reporter_key: string }): Promise<string | null> {
  if (row.race_kind !== "open") return null;
  const proven = await provenIdentity(db, row.race_id, row.race_kind, row.reporter_name);
  if (proven) return proven;
  if (!/^[0-9a-f]{64}$/.test(row.reporter_key)) return null;
  const accounts = await accountsOfKeys(db, [row.reporter_key]).catch(() => undefined);
  const account = accounts?.get(row.reporter_key);
  return account ? `account:${account}` : `key:${row.reporter_key}`;
}

export async function adminResolveReport(deps: ReportDeps, id: string, request: Request): Promise<Answer> {
  if (!REPORT_ID_RE.test(id)) return fail("bad report");
  const body = (await request.json().catch(() => null)) as { status?: unknown; srPenalty?: unknown; restoreReporterSr?: unknown; reversePenaltyS?: unknown } | null;
  const status = body?.status;
  if (status !== "dismissed" && status !== "actioned" && status !== "open") return fail("status is open, dismissed or actioned");
  const srPenalty = typeof body?.srPenalty === "number" && Number.isFinite(body.srPenalty) ? Math.max(0, Math.min(30, Math.round(body.srPenalty))) : 0;
  const restoreAuto = body?.restoreReporterSr === true;
  const restoreFixed =
    typeof body?.restoreReporterSr === "number" && Number.isFinite(body.restoreReporterSr) ? Math.max(0, Math.min(30, Math.round(body.restoreReporterSr))) : 0;
  const reversePenaltyS =
    typeof body?.reversePenaltyS === "number" && Number.isFinite(body.reversePenaltyS) ? Math.max(0, Math.min(60, Math.round(body.reversePenaltyS))) : 0;
  const row = await deps.db.prepare(`SELECT ${COLS}, reporter_key FROM reports WHERE id = ?`).bind(id).first<ReportRaw & { reporter_key: string }>();
  if (!row) return fail("Not found", 404);
  const now = deps.now();
  let applied = false;
  let restored = false;
  let penaltyReversed = false;
  if (status === "actioned" && srPenalty > 0 && !row.sr_penalty) {
    const identity = await provenIdentity(deps.db, row.race_id, row.race_kind, row.accused_name);
    if (identity) {
      const cur = await deps.db.prepare("SELECT sr FROM safety_ratings WHERE identity = ?").bind(identity).first<{ sr: number }>();
      const before = cur?.sr ?? 50;
      const after = Math.max(0, Math.round((before - srPenalty) * 100) / 100);
      await deps.db.batch([
        deps.db
          .prepare("INSERT INTO safety_ratings (identity, sr, races, updated_ms) VALUES (?, ?, 0, ?) ON CONFLICT(identity) DO UPDATE SET sr = excluded.sr, updated_ms = excluded.updated_ms")
          .bind(identity, after, now),
        // The change is kept with the race changes, under the report's own id
        deps.db
          .prepare("INSERT OR IGNORE INTO safety_races (race_id, identity, sr_before, sr_after, km, close_km, points, finished_ms) VALUES (?, ?, ?, ?, 0, 0, 0, ?)")
          .bind(`report-${id}`, identity, before, after, now),
      ]);
      applied = true;
    }
  }
  if (status === "actioned" && row.race_kind === "open" && (restoreAuto || restoreFixed > 0)) {
    const repId = await reporterIdentity(deps.db, row);
    if (repId) {
      const restoreRaceId = `report-restore-${id}`;
      const existing = await deps.db.prepare("SELECT 1 AS ok FROM safety_races WHERE race_id = ? AND identity = ?").bind(restoreRaceId, repId).first<{ ok: number }>();
      if (!existing) {
        let amount = restoreFixed;
        if (restoreAuto) {
          const lost = await deps.db
            .prepare("SELECT sr_before, sr_after FROM safety_races WHERE race_id = ? AND identity = ?")
            .bind(row.race_id, repId)
            .first<{ sr_before: number; sr_after: number }>();
          if (lost && lost.sr_before > lost.sr_after) {
            amount = Math.min(30, Math.round((lost.sr_before - lost.sr_after) * 100) / 100);
          }
        }
        if (amount > 0) {
          const cur = await deps.db.prepare("SELECT sr FROM safety_ratings WHERE identity = ?").bind(repId).first<{ sr: number }>();
          const before = cur?.sr ?? 50;
          const after = Math.min(100, Math.round((before + amount) * 100) / 100);
          await deps.db.batch([
            deps.db
              .prepare("INSERT INTO safety_ratings (identity, sr, races, updated_ms) VALUES (?, ?, 0, ?) ON CONFLICT(identity) DO UPDATE SET sr = excluded.sr, updated_ms = excluded.updated_ms")
              .bind(repId, after, now),
            deps.db
              .prepare("INSERT OR IGNORE INTO safety_races (race_id, identity, sr_before, sr_after, km, close_km, points, finished_ms) VALUES (?, ?, ?, ?, 0, 0, 0, ?)")
              .bind(restoreRaceId, repId, before, after, now),
          ]);
          restored = true;
        }
      }
    }
  }
  if (status === "actioned" && row.race_kind === "open" && reversePenaltyS > 0 && row.status !== "actioned") {
    const car = await deps.db
      .prepare("SELECT position, penalty_s, time_s FROM race_cars WHERE race_id = ? AND name = ?")
      .bind(row.race_id, row.reporter_name)
      .first<{ position: number; penalty_s: number; time_s: number | null }>();
    if (car && car.penalty_s > 0) {
      const delta = Math.min(car.penalty_s, reversePenaltyS);
      const nextPenalty = Math.max(0, Math.round((car.penalty_s - delta) * 100) / 100);
      const nextTime = car.time_s !== null ? Math.max(0, Math.round((car.time_s - delta) * 1000) / 1000) : null;
      await deps.db
        .prepare("UPDATE race_cars SET penalty_s = ?, time_s = ? WHERE race_id = ? AND position = ?")
        .bind(nextPenalty, nextTime, row.race_id, car.position)
        .run();
      penaltyReversed = true;
    }
  }
  await deps.db
    .prepare("UPDATE reports SET status = ?, sr_penalty = COALESCE(sr_penalty, ?), resolved_ms = ? WHERE id = ?")
    .bind(status, applied ? srPenalty : null, status === "open" ? null : now, id)
    .run();
  return { status: 200, body: { ok: true, status, applied, restored, penaltyReversed } };
}
