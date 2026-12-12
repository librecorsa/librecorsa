/**
 * Supporters, on the lap boards' database (migration 0014):
 *   POST /api/support/webhook   Buy Me a Coffee's webhook: coffees, memberships and monthly support, signed with
 *                               the webhook's secret (BMC_WEBHOOK_SECRET) in `x-signature-sha256`
 *   POST /api/support/code      { driverKey } -> { ok, code, supporter, monthly }: the code this driver key puts in its
 *                               message when supporting, and whether its names already wear the Supporter badge
 *   GET /api/support/progress   { ok, monthCents, monthlySupporters, supporters }: this month's total for the support
 *                               page's goal (src/lib/support-goal.ts), the same for everyone, kept a few minutes
 *   POST /api/support/credit    { driverKey, credit } -> { ok, credit }: thanked by name in the credits, or not
 *   GET /api/support/credits    { ok, names }: the names of the supporters who asked to be thanked by name
 *   POST /api/support/press     { placement, kind }: one press of a Donate, counted per day and place (migration 0016)
 * and, for the owner (index.ts, behind the admin key), a badge given by hand to a driver name that lost its code, and
 * the Donate presses per place.
 *
 * What a payment is kept as: its amount, currency, status and dates, and Buy Me a Coffee's supporter number. The name,
 * email and message in the webhook are read and dropped; the message is only searched for a code ("LC-7K2M9Q"). A
 * supporter whose message carried a code is linked to that code's driver key, and from then on the Supporter badge
 * (awards.ts) is on every name that key holds and every name of the account the key is on. A newer code moves the
 * link; a link set by hand stays.
 *
 * Buy Me a Coffee retries a delivery that doesn't get a 2xx up to four times over two and a half hours, and turns the
 * webhook off after ten failures in a row, so everything short of a bad signature or a fault answers 200: a test event
 * from the dashboard (`live_mode` false, taken but never stored), a delivery already taken, a type nothing here uses.
 */
import { isSupportPlacement, isSupportPressKind } from "../../src/lib/support-placements";
import { sha256Hex } from "./board";
import { missingAccountsSchema } from "./name-proof";
import type { D1Database, D1PreparedStatement } from "./types";
import { utcDay } from "./usage";

type Answer = { status: number; body: unknown };
const fail = (error: string, status = 400): Answer => ({ status, body: { ok: false, error } });

/** The most a webhook body may be: a delivery is a few kilobytes */
export const MAX_WEBHOOK_BYTES = 64 * 1024;
const MAX_CODE_BODY_BYTES = 1024;
const DRIVER_KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;

/** The letters a code is made of: no 0/O, 1/I/L or U, so it reads back right from a screenshot */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 6;
/** A code anywhere in a message: "LC-7K2M9Q", "lc 7k2m9q", "LC7K2M9Q" */
const CODE_IN_TEXT_RE = new RegExp(`\\bLC[\\s-]?([${CODE_ALPHABET}]{${CODE_LENGTH}})\\b`, "i");

/** The payment statuses that earn the badge: anything but a refunded coffee */
const BADGE_STATUSES = "('succeeded', 'active', 'canceled', 'paused')";

/** "LC-7K2M9Q" from a message holding one, else null */
export function codeInText(text: unknown): string | null {
  if (typeof text !== "string" || text.length === 0) return null;
  const m = CODE_IN_TEXT_RE.exec(text.slice(0, 2000));
  return m ? `LC-${m[1].toUpperCase()}` : null;
}

/** A new random code */
export function newCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `LC-${out}`;
}

/* The signature ------------------------------------------------------------------------------------------------- */

const toHex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** HMAC-SHA256 of the raw body with the webhook's secret, as lower-case hex: what `x-signature-sha256` holds */
export async function webhookSignature(rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(rawBody)));
}

/** Compared in constant time for strings of one length */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* The webhook --------------------------------------------------------------------------------------------------- */

export type PaymentKind = "donation" | "membership" | "recurring";

/** One payment row as an event describes it */
export interface PaymentRow {
  id: string;
  kind: PaymentKind;
  supporter: string;
  /** null: the event left it out (a status change), and the row keeps the amount it has */
  amountCents: number | null;
  currency: string;
  period: "" | "month" | "year";
  status: "succeeded" | "refunded" | "active" | "canceled" | "paused";
  paidAt: number;
  periodEnd: number | null;
  eventAt: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A whole number, from a number or its digits */
const int = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) ? n : null;
};
/** Buy Me a Coffee writes its flags as "true"/"false" */
const flag = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "1";
const money = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 100) : null;
};
const currencyOf = (v: unknown): string => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : "USD");
/** Seconds to ms, for the event's own times */
const msOf = (seconds: number | null): number | null => (seconds === null || seconds <= 0 ? null : seconds * 1000);

/**
 * The payment an event is about, or null for a type nothing here uses (shop items, commissions, wishlists) and for an
 * event too broken to read: no id, or a new payment without an amount. A refund, cancellation, pause or level change
 * without one still changes the status. `created` is the event's own time (seconds).
 */
export function paymentOf(type: string, data: Record<string, unknown>, created: number): PaymentRow | null {
  const id = int(data.id);
  if (id === null) return null;
  const supporterId = int(data.supporter_id);
  const amountCents = money(data.amount) ?? money(data.total_amount_charged);
  if (amountCents === null && (type === "donation.created" || type.endsWith(".started"))) return null;
  const currency = currencyOf(data.currency);
  if (type === "donation.created" || type === "donation.refunded") {
    const refunded = type === "donation.refunded" || flag(data.refunded) || data.status === "refunded";
    return {
      id: `donation:${id}`,
      kind: "donation",
      supporter: supporterId !== null ? `bmc:${supporterId}` : `payment:${id}`,
      amountCents,
      currency,
      period: "",
      status: refunded ? "refunded" : "succeeded",
      paidAt: msOf(int(data.created_at)) ?? created * 1000,
      periodEnd: null,
      eventAt: created,
    };
  }
  const membership = type.startsWith("membership.");
  if (!membership && !type.startsWith("recurring_donation.")) return null;
  if (!["started", "updated", "cancelled", "paused"].includes(type.slice(type.indexOf(".") + 1))) return null;
  const kind: PaymentKind = membership ? "membership" : "recurring";
  let status: PaymentRow["status"] =
    data.status === "canceled" || data.status === "paused" || data.status === "active" ? data.status : "active";
  if (type.endsWith(".cancelled") || flag(data.canceled)) status = "canceled";
  else if (type.endsWith(".paused") || flag(data.paused)) status = "paused";
  return {
    id: `${kind}:${id}`,
    kind,
    supporter: supporterId !== null ? `bmc:${supporterId}` : `${kind}:${id}`,
    amountCents,
    currency,
    period: data.duration_type === "year" ? "year" : "month",
    status,
    paidAt: msOf(int(data.started_at)) ?? created * 1000,
    periodEnd: msOf(int(data.current_period_end)),
    eventAt: created,
  };
}

/** Writes a payment unless the row already holds a newer event's word on it */
function upsertPayment(db: D1Database, p: PaymentRow): D1PreparedStatement {
  const keepAmount = p.amountCents === null ? 1 : 0;
  return db
    .prepare(
      `INSERT INTO support_payments (id, kind, supporter, amount_cents, currency, period, status, paid_at, period_end, event_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET supporter = excluded.supporter,
         amount_cents = CASE WHEN ? = 1 THEN support_payments.amount_cents ELSE excluded.amount_cents END,
         currency = CASE WHEN ? = 1 THEN support_payments.currency ELSE excluded.currency END,
         period = excluded.period, status = excluded.status,
         period_end = COALESCE(excluded.period_end, support_payments.period_end), event_at = excluded.event_at
       WHERE excluded.event_at >= support_payments.event_at`,
    )
    .bind(p.id, p.kind, p.supporter, p.amountCents ?? 0, p.currency, p.period, p.status, p.paidAt, p.periodEnd, p.eventAt, keepAmount, keepAmount);
}

export interface WebhookDeps {
  db: D1Database;
  secret: string | undefined;
  now: () => number;
}

/** One delivery from Buy Me a Coffee */
export async function handleWebhook(deps: WebhookDeps, request: Request): Promise<Answer> {
  if (!deps.secret) return fail("Supporters are off", 404);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_WEBHOOK_BYTES) return fail("Body is too large", 413);
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BYTES) return fail("Body is too large", 413);
  const given = (request.headers.get("x-signature-sha256") ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given) || !sameHex(given, await webhookSignature(raw, deps.secret))) {
    return fail("Bad signature", 401);
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return fail("Body is not valid JSON");
  }
  if (!isRecord(event) || typeof event.type !== "string" || !isRecord(event.data)) return fail("Not a webhook event");
  const eventId = int(event.event_id);
  const created = int(event.created) ?? Math.floor(deps.now() / 1000);
  if (eventId === null) return fail("Not a webhook event");
  // The dashboard's test deliveries: signed like the rest, and a sign the secret is right, but no one paid
  if (event.live_mode !== true) return { status: 200, body: { ok: true, test: true } };

  const seen = await deps.db.prepare("SELECT 1 AS seen FROM support_events WHERE event_id = ?").bind(eventId).first<{ seen: number }>();
  if (seen) return { status: 200, body: { ok: true, duplicate: true } };

  const writes: D1PreparedStatement[] = [];
  const payment = paymentOf(event.type, event.data, created);
  if (payment) {
    writes.push(upsertPayment(deps.db, payment));
    const code = codeInText(event.data.support_note);
    const codeRow = code ? await deps.db.prepare("SELECT key_hash FROM supporter_codes WHERE code = ?").bind(code).first<{ key_hash: string }>() : null;
    if (codeRow && payment.supporter.startsWith("bmc:")) {
      writes.push(
        deps.db
          .prepare(
            `INSERT INTO supporter_links (supporter, key_hash, via, linked_at) VALUES (?, ?, 'code', ?)
             ON CONFLICT (supporter) DO UPDATE SET key_hash = excluded.key_hash, linked_at = excluded.linked_at
             WHERE supporter_links.via = 'code'`,
          )
          .bind(payment.supporter, codeRow.key_hash, deps.now()),
      );
    }
  }
  // Taken in the same batch, so a delivery that failed halfway is taken again on its retry
  writes.push(deps.db.prepare("INSERT OR IGNORE INTO support_events (event_id, type, received_at) VALUES (?, ?, ?)").bind(eventId, event.type.slice(0, 64), deps.now()));
  await deps.db.batch(writes);
  // Taken but not kept as a payment: a type nothing here uses, or a payment event too broken to read
  if (!payment) console.warn(JSON.stringify({ event: "support_webhook_ignored", type: event.type.slice(0, 64), eventId }));
  return { status: 200, body: payment ? { ok: true } : { ok: true, ignored: event.type.slice(0, 64) } };
}

/* A driver's code and standing -------------------------------------------------------------------------------- */

/**
 * Whether the names of this driver key wear the Supporter badge, and whether a subscription is running: the key's own
 * links, and those of every key on its account
 */
export async function supporterStatusOfKey(db: D1Database, keyHash: string): Promise<{ supporter: boolean; monthly: boolean }> {
  const read = (keys: string) =>
    db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(CASE WHEN p.kind != 'donation' AND p.status = 'active' THEN 1 ELSE 0 END) AS monthly
         FROM supporter_links l LEFT JOIN support_payments p ON p.supporter = l.supporter
         WHERE l.key_hash IN (${keys}) AND (l.via = 'admin' OR p.status IN ${BADGE_STATUSES})`,
      )
      .bind(keyHash, ...(keys.includes("account_keys") ? [keyHash] : []))
      .first<{ n: number; monthly: number | null }>();
  let row: { n: number; monthly: number | null } | null;
  try {
    row = await read("SELECT ? UNION SELECT key_hash FROM account_keys WHERE account_id = (SELECT account_id FROM account_keys WHERE key_hash = ?)");
  } catch (err) {
    if (!missingAccountsSchema(err)) throw err;
    row = await read("?");
  }
  return { supporter: (row?.n ?? 0) > 0, monthly: (row?.monthly ?? 0) === 1 };
}

/**
 * POST /api/support/code: the driver key's code and standing. With `create: false` (used to check whether a player
 * already wears the Supporter badge before showing the support card), it reads without minting a new code row.
 */
export async function supporterCode(deps: { db: D1Database; now: () => number; random?: (n: number) => Uint8Array }, request: Request): Promise<Answer> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_CODE_BODY_BYTES) return fail("Body is too large", 413);
  const text = await request.text();
  if (text.length > MAX_CODE_BODY_BYTES) return fail("Body is too large", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("Body is not valid JSON");
  }
  const driverKey = isRecord(body) ? body.driverKey : undefined;
  const create = !(isRecord(body) && body.create === false);
  if (typeof driverKey !== "string" || !DRIVER_KEY_RE.test(driverKey)) return fail("Missing driver key. Reload the game and try again");
  const keyHash = await sha256Hex(driverKey);

  let code = (await deps.db.prepare("SELECT code FROM supporter_codes WHERE key_hash = ?").bind(keyHash).first<{ code: string }>())?.code ?? null;
  if (create) {
    for (let tries = 0; !code && tries < 5; tries++) {
      const next = newCode(deps.random);
      const done = await deps.db
        .prepare("INSERT OR IGNORE INTO supporter_codes (code, key_hash, created_at) VALUES (?, ?, ?)")
        .bind(next, keyHash, deps.now())
        .run();
      if ((done.meta?.changes ?? 0) > 0) code = next;
      // Taken by this key in a race with itself: read it back; else the code was someone else's, draw again
      else code = (await deps.db.prepare("SELECT code FROM supporter_codes WHERE key_hash = ?").bind(keyHash).first<{ code: string }>())?.code ?? null;
    }
    if (!code) return fail("Couldn't make a code. Try again in a moment", 500);
  }
  const [status, credit] = await Promise.all([supporterStatusOfKey(deps.db, keyHash), creditOfKey(deps.db, keyHash)]);
  return { status: 200, body: { ok: true, code, ...status, credit } };
}

/** A database before migration 0016: no credits column, no press counts */
const before0016 = (err: unknown): boolean => /no such (column|table)|has no column/i.test(err instanceof Error ? err.message : String(err));

/** Whether this key's player asked to be thanked by name in the credits; false before migration 0016 */
async function creditOfKey(db: D1Database, keyHash: string): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT credit FROM supporter_codes WHERE key_hash = ?").bind(keyHash).first<{ credit: number }>();
    return row?.credit === 1;
  } catch (err) {
    if (before0016(err)) return false;
    throw err;
  }
}

/** The body of a small POST, parsed; an Answer when it is too large or not JSON */
async function smallJson(request: Request, maxBytes: number): Promise<{ body: unknown } | Answer> {
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) return fail("Body is too large", 413);
  const text = await request.text();
  if (text.length > maxBytes) return fail("Body is too large", 413);
  try {
    return { body: JSON.parse(text) };
  } catch {
    return fail("Body is not valid JSON");
  }
}

/**
 * POST /api/support/credit { driverKey, credit }: thanked by name in the credits, or not. Only for a key that has a
 * code (the box sits beside it); the name shows once the key's names wear the badge (supporterCredits)
 */
export async function setSupporterCredit(deps: { db: D1Database }, request: Request): Promise<Answer> {
  const read = await smallJson(request, MAX_CODE_BODY_BYTES);
  if ("status" in read) return read;
  const body = read.body;
  const driverKey = isRecord(body) ? body.driverKey : undefined;
  const credit = isRecord(body) ? body.credit : undefined;
  if (typeof driverKey !== "string" || !DRIVER_KEY_RE.test(driverKey)) return fail("Missing driver key. Reload the game and try again");
  if (typeof credit !== "boolean") return fail("Say yes or no");
  const keyHash = await sha256Hex(driverKey);
  const done = await deps.db.prepare("UPDATE supporter_codes SET credit = ? WHERE key_hash = ?").bind(credit ? 1 : 0, keyHash).run();
  if ((done.meta?.changes ?? 0) === 0) return fail("Show your code first", 404);
  return { status: 200, body: { ok: true, credit } };
}

/** The most names the credits list: far more than there are, and a bound on one answer */
export const MAX_CREDITED = 500;

/**
 * GET /api/support/credits: the driver names of the supporters who asked to be thanked by name, A to Z. A name shows
 * while its key's names, or its account's, wear the Supporter badge: the name last driven with, as it was written on
 * its newest lap. A key with no lap on the boards, and a barred key or name, shows nothing.
 */
export async function supporterCredits(db: D1Database): Promise<{ ok: true; names: string[] }> {
  const backers = `backers AS (
    SELECT DISTINCT l.key_hash FROM supporter_links l LEFT JOIN support_payments p ON p.supporter = l.supporter
    WHERE l.via = 'admin' OR p.status IN ${BADGE_STATUSES}
  )`;
  const read = async (accounts: boolean) => {
    const badged = accounts
      ? `c.key_hash IN (SELECT key_hash FROM backers) OR EXISTS (
           SELECT 1 FROM account_keys me JOIN account_keys other ON other.account_id = me.account_id
           WHERE me.key_hash = c.key_hash AND other.key_hash IN (SELECT key_hash FROM backers))`
      : "c.key_hash IN (SELECT key_hash FROM backers)";
    const holds = accounts
      ? `(d.key_hash = c.key_hash OR (d.account_id IS NOT NULL AND d.account_id = (SELECT account_id FROM account_keys WHERE key_hash = c.key_hash)))
         AND (d.account_id IS NULL OR d.account_id NOT IN (SELECT account_id FROM driver_bans WHERE account_id IS NOT NULL))`
      : "d.key_hash = c.key_hash";
    return (
      await db
        .prepare(
          `WITH ${backers}
           SELECT (SELECT lp.driver_name FROM drivers d JOIN laps lp ON lp.name_key = d.name_key
                   WHERE ${holds} AND d.name_key NOT IN (SELECT name_key FROM driver_bans)
                     AND d.key_hash NOT IN (SELECT key_hash FROM driver_bans WHERE key_hash IS NOT NULL)
                   ORDER BY d.last_seen DESC, lp.created_at DESC LIMIT 1) AS name
           FROM supporter_codes c
           WHERE c.credit = 1 AND (${badged})
             AND c.key_hash NOT IN (SELECT key_hash FROM driver_bans WHERE key_hash IS NOT NULL)
           LIMIT ${MAX_CREDITED}`,
        )
        .all<{ name: string | null }>()
    ).results;
  };
  let rows: { name: string | null }[];
  try {
    try {
      rows = await read(true);
    } catch (err) {
      if (!missingAccountsSchema(err)) throw err;
      rows = await read(false);
    }
  } catch (err) {
    // Before migrations 0014 and 0016 nobody has asked
    if (/no such table/i.test(err instanceof Error ? err.message : String(err)) || before0016(err)) return { ok: true, names: [] };
    throw err;
  }
  const names = [...new Set(rows.map((r) => r.name).filter((n): n is string => typeof n === "string" && n.trim().length > 0))];
  names.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return { ok: true, names };
}

/* Donate presses ---------------------------------------------------------------------------------------------- */

const MAX_PRESS_BODY_BYTES = 256;

/**
 * POST /api/support/press { placement, kind }: one press of a Donate, Support monthly or support page link, added to
 * the day's count for its place (src/lib/support-placements.ts). Sent as plain text, so the browser needs no preflight.
 * Nothing in it tells two players apart.
 */
export async function recordSupportPress(deps: { db: D1Database; now: () => number }, request: Request): Promise<Answer> {
  const read = await smallJson(request, MAX_PRESS_BODY_BYTES);
  if ("status" in read) return read;
  const body = read.body;
  const placement = isRecord(body) ? body.placement : undefined;
  const kind = isRecord(body) ? body.kind : undefined;
  if (!isSupportPlacement(placement) || !isSupportPressKind(kind)) return fail("Not a place or press the game has");
  try {
    await deps.db
      .prepare(
        `INSERT INTO support_presses (day, placement, kind, presses) VALUES (?, ?, ?, 1)
         ON CONFLICT (day, placement, kind) DO UPDATE SET presses = support_presses.presses + 1`,
      )
      .bind(utcDay(deps.now()), placement, kind)
      .run();
  } catch (err) {
    if (before0016(err)) return fail("Not counted yet", 404);
    throw err;
  }
  return { status: 200, body: { ok: true } };
}

export interface SupportReach {
  ok: true;
  days: number;
  from: string;
  to: string;
  /** Before migration 0016: nothing counted yet */
  counted: boolean;
  /** Presses per place and kind in the range, most first */
  presses: { placement: string; kind: string; presses: number }[];
  /** Presses per day, every day of the range */
  perDay: { day: string; presses: number }[];
  /** Codes shown for the first time in the range, and players who asked to be named (all time) */
  codesMade: number;
  credited: number;
}

/** GET /api/admin/support?days=30: the Donate presses, for the owner's page */
export async function adminSupportReach(db: D1Database, days: number, nowMs: number): Promise<Answer> {
  const DAY_MS = 86_400_000;
  const to = utcDay(nowMs);
  const from = utcDay(nowMs - (days - 1) * DAY_MS);
  const startMs = Date.parse(`${from}T00:00:00Z`);
  const empty: SupportReach = { ok: true, days, from, to, counted: false, presses: [], perDay: [], codesMade: 0, credited: 0 };
  try {
    const [presses, perDay, codes] = await Promise.all([
      db
        .prepare(
          `SELECT placement, kind, SUM(presses) AS presses FROM support_presses WHERE day >= ? AND day <= ?
           GROUP BY placement, kind ORDER BY presses DESC, placement, kind`,
        )
        .bind(from, to)
        .all<{ placement: string; kind: string; presses: number }>(),
      db
        .prepare("SELECT day, SUM(presses) AS presses FROM support_presses WHERE day >= ? AND day <= ? GROUP BY day")
        .bind(from, to)
        .all<{ day: string; presses: number }>(),
      db
        .prepare("SELECT SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS made, SUM(credit) AS credited FROM supporter_codes")
        .bind(startMs)
        .first<{ made: number | null; credited: number | null }>(),
    ]);
    const byDay = new Map(perDay.results.map((r) => [r.day, r.presses]));
    const allDays: { day: string; presses: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = utcDay(nowMs - i * DAY_MS);
      allDays.push({ day, presses: byDay.get(day) ?? 0 });
    }
    const body: SupportReach = {
      ...empty,
      counted: true,
      presses: presses.results,
      perDay: allDays,
      codesMade: codes?.made ?? 0,
      credited: codes?.credited ?? 0,
    };
    return { status: 200, body };
  } catch (err) {
    if (before0016(err) || /no such table/i.test(err instanceof Error ? err.message : String(err))) return { status: 200, body: empty };
    throw err;
  }
}

/* The month's total ------------------------------------------------------------------------------------------- */

/** The first ms of this calendar month (UTC) */
export const monthStartMs = (nowMs: number): number => {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

/**
 * This month's support in US cents (the page's currency): coffees bought since the 1st, plus every running
 * subscription's monthly share (a yearly one counts a twelfth). Supporters: everyone whose support wasn't refunded.
 */
export async function supportProgress(db: D1Database, nowMs: number): Promise<{ ok: true; monthCents: number; monthlySupporters: number; supporters: number }> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'donation' AND status = 'succeeded' AND paid_at >= ? THEN amount_cents ELSE 0 END), 0) AS coffees,
         COALESCE(SUM(CASE WHEN kind != 'donation' AND status = 'active' THEN (CASE WHEN period = 'year' THEN amount_cents / 12 ELSE amount_cents END) ELSE 0 END), 0) AS subs,
         COUNT(DISTINCT CASE WHEN kind != 'donation' AND status = 'active' THEN supporter END) AS monthly,
         COUNT(DISTINCT CASE WHEN status != 'refunded' THEN supporter END) AS supporters
       FROM support_payments WHERE currency = 'USD'`,
    )
    .bind(monthStartMs(nowMs))
    .first<{ coffees: number; subs: number; monthly: number; supporters: number }>();
  return {
    ok: true,
    monthCents: Math.round((row?.coffees ?? 0) + (row?.subs ?? 0)),
    monthlySupporters: row?.monthly ?? 0,
    supporters: row?.supporters ?? 0,
  };
}

/* The badge (awards.ts) ----------------------------------------------------------------------------------------- */

/**
 * Which of these names (keys) wear the Supporter badge, and which of them have a subscription running. Empty on a
 * database without migration 0014; names alone on one without player accounts (0011).
 */
export async function supporterNames(db: D1Database, keys: readonly string[]): Promise<{ name_key: string; monthly: number }[]> {
  if (keys.length === 0) return [];
  const marks = keys.map(() => "?").join(", ");
  const backers = `WITH backers AS (
    SELECT l.key_hash, MAX(CASE WHEN p.kind != 'donation' AND p.status = 'active' THEN 1 ELSE 0 END) AS monthly
    FROM supporter_links l LEFT JOIN support_payments p ON p.supporter = l.supporter
    WHERE l.via = 'admin' OR p.status IN ${BADGE_STATUSES}
    GROUP BY l.key_hash
  )`;
  try {
    try {
      return (
        await db
          .prepare(
            `${backers}
             SELECT d.name_key, MAX(b.monthly) AS monthly FROM drivers d JOIN backers b
               ON b.key_hash = d.key_hash OR (d.account_id IS NOT NULL AND d.account_id = (SELECT account_id FROM account_keys WHERE key_hash = b.key_hash))
             WHERE d.name_key IN (${marks}) GROUP BY d.name_key`,
          )
          .bind(...keys)
          .all<{ name_key: string; monthly: number }>()
      ).results;
    } catch (err) {
      if (!missingAccountsSchema(err)) throw err;
      return (
        await db
          .prepare(`${backers} SELECT d.name_key, MAX(b.monthly) AS monthly FROM drivers d JOIN backers b ON b.key_hash = d.key_hash WHERE d.name_key IN (${marks}) GROUP BY d.name_key`)
          .bind(...keys)
          .all<{ name_key: string; monthly: number }>()
      ).results;
    }
  } catch (err) {
    // Before migration 0014 there are no supporters to find; anything else is a real fault
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) return [];
    throw err;
  }
}

/* The owner's side ------------------------------------------------------------------------------------------- */

/**
 * POST /api/admin/supporters { name }: the badge, by hand, on a name whose supporter lost their code (or never had
 * one). It goes on the key that holds the name, so it follows renames and the key's account, as a code's would.
 * DELETE /api/admin/supporters/<name> takes such a badge off again.
 */
export async function adminLinkSupporter(db: D1Database, nameKey: string, nowMs: number, remove = false): Promise<Answer> {
  if (!nameKey || nameKey.length > 64) return fail("A driver name of 1 to 64 characters is needed");
  if (remove) {
    const done = await db.prepare("DELETE FROM supporter_links WHERE supporter = ? AND via = 'admin'").bind(`admin:${nameKey}`).run();
    return (done.meta?.changes ?? 0) > 0 ? { status: 200, body: { ok: true } } : fail("No badge given by hand to that name", 404);
  }
  const driver = await db.prepare("SELECT key_hash FROM drivers WHERE name_key = ?").bind(nameKey).first<{ key_hash: string }>();
  if (!driver) return fail("No driver holds that name", 404);
  await db
    .prepare(
      `INSERT INTO supporter_links (supporter, key_hash, via, linked_at) VALUES (?, ?, 'admin', ?)
       ON CONFLICT (supporter) DO UPDATE SET key_hash = excluded.key_hash, linked_at = excluded.linked_at`,
    )
    .bind(`admin:${nameKey}`, driver.key_hash, nowMs)
    .run();
  return { status: 200, body: { ok: true } };
}
