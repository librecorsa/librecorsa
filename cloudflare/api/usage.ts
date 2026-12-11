/**
 * The anonymous usage counter: POST /api/usage adds one stretch of driving (circuit, car, mode, minutes) to the day's
 * totals (migrations/0003_usage.sql). Anyone can call it, so every field is checked and the minutes are capped; the
 * address only feeds the rate limit (USAGE_LIMIT) and is never stored, and nothing ties one report to another.
 * Optional extras (input, device, weather, assists, build, and how the game ran: renderer, quality, fps, hitches,
 * stutter, hold, gpu; USAGE_EXTRAS) are added up each on their own (migrations/0004: one table for any name, so a new
 * extra needs no migration, only a Worker that knows its values). So is each pause-menu use the stretch had
 * (PAUSE_USES), as name "pause": the stretches that used it, never how often. One extra is two crossed, and only that
 * one: fps_device, the frame-rate band with the kind of screen, which the game sends as a field of its own and is
 * counted like the rest; nothing is crossed here. The laps the stretch completed go with its minutes
 * (migrations/0006), capped at six a minute (usage-modes.ts).
 *
 * The extras of a report go in as one row (migrations/0018) and are added into usage_extra every few minutes
 * (`rollUpUsage`: the Worker's cron, and the admin page before it reads them): one row written a report, not one per
 * extra. Before that migration they are added up as the report comes in, as they used to be.
 */
import { isVehicleModelId } from "../../src/types/f1";
import { MAX_USAGE_MINUTES, MIN_USAGE_MINUTES, isUsageMode, pauseUsesOf, usageExtrasOf, usageLapsOf } from "../../src/lib/net/usage-modes";
import { TRACK_ID_RE } from "./lap-check";
import type { D1Database } from "./types";

type Answer = { status: number; body: unknown };
const fail = (error: string, status = 400): Answer => ({ status, body: { ok: false, error } });

/** A report (or a batch of up to MAX_USAGE_BATCH reports) is a few short fields: anything longer is refused */
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SINGLE_BODY_BYTES = 2048;
export const MAX_USAGE_BATCH = 16;

export interface UsageDeps {
  db: D1Database;
  now: () => number;
}

/** The UTC day of `ms`, "2026-11-11" */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The two-letter country Cloudflare puts on the request, "XX" when it has none */
export function requestCountry(request: Request): string {
  const country = (request as Request & { cf?: { country?: unknown } }).cf?.country;
  return typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : "XX";
}

interface ParsedUsageItem {
  trackId: string;
  vehicle: string;
  mode: string;
  counted: number;
  laps: number;
  extras: [string, string][];
}

function parseUsageItem(raw: unknown): ParsedUsageItem | Answer {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("Not an object");
  const fields = raw as Record<string, unknown>;
  const { trackId, vehicle, mode, minutes } = fields;
  if (typeof trackId !== "string" || !TRACK_ID_RE.test(trackId)) return fail("Invalid trackId");
  if (!isVehicleModelId(vehicle)) return fail("Invalid vehicle");
  if (!isUsageMode(mode)) return fail("Invalid mode");
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < MIN_USAGE_MINUTES) return fail("Invalid minutes");
  const counted = Math.round(Math.min(minutes, MAX_USAGE_MINUTES) * 10) / 10;
  const laps = usageLapsOf(fields.laps, minutes);
  const extras: [string, string][] = [...Object.entries(usageExtrasOf(fields)), ...pauseUsesOf(fields.pause).map((use): [string, string] => ["pause", use])];
  return { trackId, vehicle, mode, counted, laps, extras };
}

export async function recordUsage(deps: UsageDeps, request: Request): Promise<Answer> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return fail("Too large", 413);
  // Sent as plain text so the browser needs no preflight; read as JSON whatever its type says
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return fail("Too large", 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("Not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("Not an object");
  const root = raw as Record<string, unknown>;
  const isBatch = Array.isArray(root.batch);
  if (!isBatch && text.length > MAX_SINGLE_BODY_BYTES) return fail("Too large", 413);
  const rawItems: unknown[] = isBatch ? (root.batch as unknown[]) : [raw];
  if (rawItems.length === 0 || rawItems.length > MAX_USAGE_BATCH) return fail("Invalid batch");

  const items: ParsedUsageItem[] = [];
  for (const entry of rawItems) {
    const parsed = parseUsageItem(entry);
    if ("status" in parsed) return parsed;
    items.push(parsed);
  }

  const day = utcDay(deps.now());
  const country = requestCountry(request);

  // Coalesce identical (trackId, vehicle, mode) stretches from a batched report into one D1 row write per bucket
  const dailyBuckets = new Map<string, { trackId: string; vehicle: string; mode: string; sessions: number; minutes: number; laps: number }>();
  for (const item of items) {
    const k = `${item.trackId}|${item.vehicle}|${item.mode}`;
    const b = dailyBuckets.get(k);
    if (b) {
      b.sessions += 1;
      b.minutes = Math.round((b.minutes + item.counted) * 10) / 10;
      b.laps += item.laps;
    } else {
      dailyBuckets.set(k, { trackId: item.trackId, vehicle: item.vehicle, mode: item.mode, sessions: 1, minutes: item.counted, laps: item.laps });
    }
  }

  const buckets = [...dailyBuckets.values()];
  try {
    await deps.db.batch(
      buckets.map((b) =>
        deps.db
          .prepare(
            "INSERT INTO usage_daily (day, track_id, vehicle, mode, country, sessions, minutes, laps) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, track_id, vehicle, mode, country) DO UPDATE SET sessions = sessions + excluded.sessions, minutes = minutes + excluded.minutes, laps = laps + excluded.laps",
          )
          .bind(day, b.trackId, b.vehicle, b.mode, country, b.sessions, b.minutes, b.laps),
      ),
    );
  } catch {
    // Before migration 0006 there is no laps column: the session and its minutes still count
    await deps.db.batch(
      buckets.map((b) =>
        deps.db
          .prepare(
            "INSERT INTO usage_daily (day, track_id, vehicle, mode, country, sessions, minutes) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, track_id, vehicle, mode, country) DO UPDATE SET sessions = sessions + excluded.sessions, minutes = minutes + excluded.minutes",
          )
          .bind(day, b.trackId, b.vehicle, b.mode, country, b.sessions, b.minutes),
      ),
    );
  }

  // The extras: coalesce all stretches in this request into ONE usage_reports row (migration 0018), rolled up by the
  // hourly cron. Single-stretch reports write compact 2-tuples [name, value]; multi-stretch batches write pre-aggregated
  // 4-tuples [name, value, sessions, minutes] so even a 16-stretch batch writes 1 row instead of 16.
  const extraItems = items.filter((i) => i.extras.length > 0);
  if (extraItems.length > 0) {
    const extraBuckets = new Map<string, { name: string; value: string; sessions: number; minutes: number }>();
    for (const item of extraItems) {
      for (const [name, value] of item.extras) {
        const k = `${name}\0${value}`;
        const b = extraBuckets.get(k);
        if (b) {
          b.sessions += 1;
          b.minutes = Math.round((b.minutes + item.counted) * 10) / 10;
        } else {
          extraBuckets.set(k, { name, value, sessions: 1, minutes: item.counted });
        }
      }
    }
    const payload =
      extraItems.length === 1
        ? extraItems[0].extras
        : [...extraBuckets.values()].map((b) => [b.name, b.value, b.sessions, b.minutes]);
    const rowMinutes = extraItems.length === 1 ? extraItems[0].counted : 0;
    try {
      await deps.db
        .prepare("INSERT INTO usage_reports (day, minutes, extras) VALUES (?, ?, ?)")
        .bind(day, rowMinutes, JSON.stringify(payload))
        .run();
    } catch (err) {
      if (!missingReports(err)) console.error("usage extras", err);
      try {
        await deps.db.batch(
          [...extraBuckets.values()].map((b) =>
            deps.db
              .prepare(
                "INSERT INTO usage_extra (day, name, value, sessions, minutes) VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, name, value) DO UPDATE SET sessions = sessions + excluded.sessions, minutes = minutes + excluded.minutes",
              )
              .bind(day, b.name, b.value, b.sessions, b.minutes),
          ),
        );
      } catch {
        // Not counted: the main totals have it
      }
    }
  }
  return { status: 200, body: { ok: true } };
}

/** The error of a database from before migration 0018 */
const missingReports = (err: unknown): boolean => /no such table: usage_reports/.test(String((err as Error)?.message ?? err));

/**
 * Adds the reports waiting in usage_reports into usage_extra and deletes them, in one transaction: each report is
 * added once however many of these run at once (each takes the rows there when its transaction runs, up to the last
 * one it saw). How many reports it added; 0 before migration 0018.
 */
export async function rollUpUsage(db: D1Database): Promise<number> {
  let top: number;
  try {
    top = Number((await db.prepare("SELECT MAX(id) AS id FROM usage_reports").first<{ id: number | null }>())?.id ?? 0);
  } catch (err) {
    if (missingReports(err)) return 0;
    throw err;
  }
  return top > 0 ? rollUpUsageTo(db, top) : 0;
}

/** The roll-up of the reports up to row `top`; on its own for the checks (one that read `top` before another ran) */
export async function rollUpUsageTo(db: D1Database, top: number): Promise<number> {
  const [, gone] = await db.batch([
    db
      .prepare(
        "INSERT INTO usage_extra (day, name, value, sessions, minutes) SELECT r.day, json_extract(e.value, '$[0]'), json_extract(e.value, '$[1]'), SUM(COALESCE(json_extract(e.value, '$[2]'), 1)), SUM(COALESCE(json_extract(e.value, '$[3]'), r.minutes)) FROM usage_reports r, json_each(r.extras) e WHERE r.id <= ? GROUP BY 1, 2, 3 ON CONFLICT (day, name, value) DO UPDATE SET sessions = sessions + excluded.sessions, minutes = minutes + excluded.minutes",
      )
      .bind(top),
    db.prepare("DELETE FROM usage_reports WHERE id <= ?").bind(top),
  ]);
  return Number(gone?.meta?.changes ?? 0);
}
