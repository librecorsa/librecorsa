/**
 * Answers many requests share, kept in D1 (migration 0015): worked out once every few minutes for every player,
 * wherever they are, instead of once per request. The badges and the Hall of Fame (awards.ts) rank every lap on the
 * boards to find the track records and the weekly podiums, a few hundred milliseconds of the database each time; run
 * for every board a player opened, they kept the database too busy to take laps.
 *
 * A stale answer is worked out again by one request. It takes the refresh by moving the answer's time on, for
 * `REFRESH_TAKEN_MS` only (a refresh that fails is tried again soon after), and the others answer from the stale rows
 * meanwhile. Without the table (before migration 0015), every request works the answer out, as before it.
 */
import type { D1Database } from "./types";

/** How long a refresh one request took holds the others to the stale rows (ms) */
export const REFRESH_TAKEN_MS = 30_000;

const missingTable = (err: unknown) => /no such table/i.test(err instanceof Error ? err.message : String(err));

interface Kept {
  body: string;
  at: number;
}

/**
 * The rows `compute` gives, as kept under `key` when worked out less than `maxAgeMs` ago, else worked out now (by this
 * request, or by the one that took the refresh). `maxAgeMs` is longer than `REFRESH_TAKEN_MS`. Rows `keep` turns down
 * (worked out with a read missing) answer this request only: the next one works them out again, as after a failure.
 */
export async function sharedRows<T>(
  db: D1Database,
  key: string,
  nowMs: number,
  maxAgeMs: number,
  compute: () => Promise<T[]>,
  keep: (rows: T[]) => boolean = () => true,
): Promise<T[]> {
  let kept: Kept | null;
  try {
    kept = await db.prepare("SELECT body, at FROM shared_answers WHERE key = ?").bind(key).first<Kept>();
  } catch (err) {
    if (missingTable(err)) return compute();
    throw err;
  }
  if (kept && nowMs - kept.at < maxAgeMs) return JSON.parse(kept.body) as T[];
  if (kept) {
    // Only the request whose update finds the time it read takes the refresh
    const taken = await db
      .prepare("UPDATE shared_answers SET at = ? WHERE key = ? AND at = ?")
      .bind(nowMs - maxAgeMs + REFRESH_TAKEN_MS, key, kept.at)
      .run();
    if (taken.meta.changes !== 1) return JSON.parse(kept.body) as T[];
  }
  const rows = await compute();
  if (!keep(rows)) return rows;
  try {
    await db
      .prepare("INSERT INTO shared_answers (key, body, at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET body = excluded.body, at = excluded.at")
      .bind(key, JSON.stringify(rows), nowMs)
      .run();
  } catch (err) {
    // Not kept (too large, the database busy): this request still has its answer, and the next one tries again
    console.error("shared answer not kept", key, err instanceof Error ? err.message : "error");
  }
  return rows;
}

/**
 * Makes kept answers stale, so the next request works them out again: after laps are taken off the boards by hand
 * (every answer), or a driver changes their name (`names`: only the answers that hold one of those name keys), the
 * records and podiums show it at once rather than a few minutes on. Renames come every minute or so, and most of the
 * drivers renamed hold no record or podium, so they leave the answers be
 */
export async function forgetSharedRows(db: D1Database, names?: readonly string[]): Promise<void> {
  try {
    if (!names) {
      await db.prepare("UPDATE shared_answers SET at = 0").run();
      return;
    }
    const kept = await db.prepare("SELECT key, body FROM shared_answers").all<{ key: string; body: string }>();
    // A name key as it stands in the rows' JSON (a driver name spelled the same only makes the refresh early)
    const quoted = names.filter(Boolean).map((n) => JSON.stringify(n));
    for (const k of kept.results) {
      if (quoted.some((q) => k.body.includes(q))) await db.prepare("UPDATE shared_answers SET at = 0 WHERE key = ?").bind(k.key).run();
    }
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
}

/** Makes one kept answer stale (`key`), so the next request works it out again: a week's race results, when a race is stored */
export async function forgetSharedRow(db: D1Database, key: string): Promise<void> {
  try {
    await db.prepare("UPDATE shared_answers SET at = 0 WHERE key = ?").bind(key).run();
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
}
