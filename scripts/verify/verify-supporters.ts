/**
 * Supporters (cloudflare/api/support.ts, migration 0014) on Node's SQLite with the real migrations:
 *   - the webhook's signature (HMAC-SHA256 of the raw body, hex), test deliveries taken but never stored, retries and
 *     unknown types answered 200, coffees, refunds, memberships and monthly support, and late events never
 *     overwriting newer ones
 *   - supporter codes: one per driver key, found in a message in any spelling, linking the supporter to the key
 *   - the Supporter badge through /api/badges: on the key's names and its account's, Monthly while a subscription runs,
 *     gone with a refund, kept after a cancellation, by hand from the admin route, and no fault without migration 0014
 *   - the month's total for the support page's goal, and the client's parsers and threshold (src/lib/support-goal.ts)
 *   - the Supporter, like the Creator, stays off a room's typed-in names
 *   - thanked by name in the credits (migration 0016): only with a code, only while the badge is on, the account's
 *     newest name, never a barred one, and nothing before the migration
 *   - the Donate press counter: places and kinds the game has, per day, off with the usage counter, and the owner's read
 *
 *   npx tsx scripts/verify/verify-supporters.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleApi } from "../../cloudflare/api/index";
import { driverNameKey, sha256Hex } from "../../cloudflare/api/board";
import { CODE_ALPHABET, codeInText, monthStartMs, newCode, paymentOf, webhookSignature } from "../../cloudflare/api/support";
import type { D1Database, Env } from "../../cloudflare/api/types";
import { parseBadges, roomNameBadges, type DriverBadge } from "../../src/lib/net/awards";
import { parseSupporterCode, parseSupporterStatus, parseSupportProgress, shownProgress, SUPPORT_GOAL_USD } from "../../src/lib/support-goal";
import { fakeD1, fakeR2 } from "../lib/fake-cloudflare";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const migrations = join(__dirname, "..", "..", "cloudflare", "migrations");
const sql = (...files: string[]) => files.map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");
const BASE = sql(
  "0001_lap_boards.sql",
  "0002_race_results.sql",
  "0003_usage.sql",
  "0004_admin_numbers.sql",
  "0005_lc26.sql",
  "0006_lap_counts.sql",
  "0007_lap_input.sql",
  "0008_awards.sql",
  "0009_lap_setup.sql",
  "0010_driver_profile_index.sql",
  "0011_accounts.sql",
  "0012_driver_bans.sql",
);
const WITH_0014 = `${BASE}\n${sql("0014_supporters.sql")}`;
const FULL = `${WITH_0014}\n${sql("0016_support_reach.sql")}`;

const SECRET = "whsec_test_signing_secret";
const ADMIN = "test-admin-secret-key-for-supporters";
const KEY_A = "a".repeat(40);
const KEY_B = "b".repeat(40);
const KEY_C = "c".repeat(40);
const NOW_S = Math.floor(Date.now() / 1000);

function call(env: Env, path: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  const url = new URL(`https://librecorsa.org${path}`);
  return handleApi(new Request(url, { method: opts.method ?? "GET", headers: opts.headers, body: opts.body }), env, url);
}

let eventSeq = 1000;
async function deliver(env: Env, type: string, data: Record<string, unknown>, o: { created?: number; live?: boolean; secret?: string; eventId?: number } = {}) {
  const body = JSON.stringify({ event_id: o.eventId ?? ++eventSeq, type, live_mode: o.live ?? true, created: o.created ?? NOW_S, attempt: 1, data });
  const sig = await webhookSignature(body, o.secret ?? SECRET);
  const res = await call(env, "/api/support/webhook", { method: "POST", body, headers: { "Content-Type": "application/json", "x-signature-sha256": sig } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function claim(db: D1Database, name: string, key: string, accountId: string | null = null) {
  await db
    .prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen, account_id) VALUES (?, ?, ?, ?, ?)")
    .bind(driverNameKey(name), await sha256Hex(key), Date.now() - 1000, Date.now(), accountId)
    .run();
}

async function badgesOfNames(env: Env, names: string[]): Promise<Record<string, DriverBadge[]>> {
  const res = await call(env, `/api/badges?names=${encodeURIComponent(names.join(","))}`);
  return parseBadges(await res.json()) ?? {};
}
const supporterBadge = (all: Record<string, DriverBadge[]>, name: string) => (all[driverNameKey(name)] ?? []).find((b) => b.type === "supporter");

async function codeOf(env: Env, key: string) {
  const res = await call(env, "/api/support/code", { method: "POST", body: JSON.stringify({ driverKey: key }), headers: { "Content-Type": "application/json" } });
  return { status: res.status, parsed: parseSupporterCode(await res.json()) };
}

async function progress(env: Env) {
  const res = await call(env, "/api/support/progress");
  return parseSupportProgress(await res.json());
}

const donation = (o: Record<string, unknown>) => ({
  id: 98765,
  object: "payment",
  status: "succeeded",
  refunded: "false",
  amount: 15,
  currency: "USD",
  supporter_id: 501,
  supporter_name: "Alex",
  supporter_email: "alex@example.com",
  support_note: "",
  created_at: NOW_S,
  ...o,
});
const membership = (o: Record<string, unknown>) => ({
  id: 4242,
  object: "membership",
  duration_type: "month",
  status: "active",
  canceled: "false",
  paused: "false",
  supporter_id: 777,
  supporter_email: "sam@example.com",
  support_note: null,
  amount: 7,
  currency: "USD",
  started_at: NOW_S,
  current_period_start: NOW_S,
  current_period_end: NOW_S + 30 * 86400,
  membership_level_id: 1,
  membership_level_name: "Pit crew",
  ...o,
});

async function main() {
  // Pure pieces
  check("A code in a message, any spelling", codeInText("Great game! LC-7K2M9Q") === "LC-7K2M9Q" && codeInText("lc 7k2m9q thanks") === "LC-7K2M9Q" && codeInText("LC7K2M9Q") === "LC-7K2M9Q");
  check("No code, a near miss or no message", codeInText("LC-7K2M9") === null && codeInText("LC-7K2M9QX") === null && codeInText("LC-0OIL1U") === null && codeInText(null) === null);
  const made = Array.from({ length: 200 }, () => newCode());
  check("New codes use only the readable letters", made.every((c) => new RegExp(`^LC-[${CODE_ALPHABET}]{6}$`).test(c)) && new Set(made).size > 190);
  check("Unknown event types are no payment", paymentOf("extra_purchase.created", { id: 1, amount: 5 }, NOW_S) === null && paymentOf("membership.renewed", { id: 1, amount: 5 }, NOW_S) === null);
  const yearly = paymentOf("recurring_donation.started", { id: 9, amount: "60.00", duration_type: "year", status: "active", supporter_id: 3, started_at: NOW_S }, NOW_S);
  check("Monthly support reads as a yearly subscription when it is one", yearly?.kind === "recurring" && yearly.period === "year" && yearly.amountCents === 6000 && yearly.supporter === "bmc:3");

  // Buy Me a Coffee's own test delivery, as its dashboard sent it (30 Nov 2026): taken but not stored as a test, and
  // read right as a live one
  const BMC_TEST = {
    type: "recurring_donation.started",
    live_mode: false,
    attempt: 1,
    created: 1795992842,
    event_id: 1,
    data: {
      id: 16,
      object: "recurring_donation",
      psp_id: "sub_1Mc70vJEtINljGAa1xaGI5q9",
      duration_type: "month",
      status: "active",
      canceled: "false",
      cancel_at_period_end: "false",
      paused: "false",
      paused_at: null,
      paused_until: null,
      unpaused_at: null,
      paused_by: null,
      support_note: "Thanks for the good work",
      note_hidden: true,
      supporter_name: "John",
      supporter_name_type: "default",
      supporter_id: 2345,
      supporter_email: "john@example.com",
      supporter_feedback: null,
      amount: 1,
      currency: "USD",
      canceled_at: null,
      started_at: 1676552204,
      current_period_start: 1676552201,
      current_period_end: 1678971401,
    },
  };
  const real = paymentOf(BMC_TEST.type, BMC_TEST.data, BMC_TEST.created);
  check(
    "Buy Me a Coffee's test payload reads as $1 monthly support from supporter 2345",
    real?.id === "recurring:16" && real.kind === "recurring" && real.amountCents === 100 && real.period === "month" && real.status === "active" && real.supporter === "bmc:2345" && real.paidAt === 1676552204000,
  );

  // The routes
  const db = fakeD1(FULL);
  const env = { ONLINE_BOARD: "on", ONLINE_USAGE: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: ADMIN, BMC_WEBHOOK_SECRET: SECRET } as unknown as Env;
  const off = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2() } as unknown as Env;

  check("Without the secret, the webhook is off", (await deliver(off, "donation.created", donation({}))).status === 404);
  check("A wrong signature is refused", (await deliver(env, "donation.created", donation({}), { secret: "other" })).status === 401);
  const unsigned = await call(env, "/api/support/webhook", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  check("No signature is refused", unsigned.status === 401);
  const test = await deliver(env, "donation.created", donation({ id: 1 }), { live: false });
  const stored = await db.prepare("SELECT COUNT(*) AS n FROM support_payments").first<{ n: number }>();
  check("A dashboard test delivery answers 200 and stores nothing", test.status === 200 && test.body.test === true && stored?.n === 0);
  const realBody = JSON.stringify(BMC_TEST);
  const realTest = await call(env, "/api/support/webhook", { method: "POST", body: realBody, headers: { "Content-Type": "application/json", "x-signature-sha256": await webhookSignature(realBody, SECRET) } });
  check("Buy Me a Coffee's test delivery gets a 200", realTest.status === 200 && ((await realTest.json()) as { test?: boolean }).test === true);
  const foreign = await call(env, "/api/support/webhook", { method: "POST", body: "{}", headers: { Origin: "https://evil.example", "x-signature-sha256": "0".repeat(64) } });
  check("A browser on another site gets nothing", foreign.status === 403);

  // Codes
  check("Codes are off without the secret", (await codeOf(off, KEY_A)).status === 404);
  const checkOnlyC = await call(env, "/api/support/code", { method: "POST", body: JSON.stringify({ driverKey: KEY_C, create: false }), headers: { "Content-Type": "application/json" } });
  const parsedC = parseSupporterStatus(await checkOnlyC.json());
  const cRow = await db.prepare("SELECT code FROM supporter_codes WHERE key_hash = ?").bind(await sha256Hex(KEY_C)).first();
  check("A read-only status check (create: false) mints no code row", checkOnlyC.status === 200 && parsedC?.code === null && parsedC.supporter === false && cRow === null);
  const a1 = await codeOf(env, KEY_A);
  const a2 = await codeOf(env, KEY_A);
  const b1 = await codeOf(env, KEY_B);
  const checkOnlyA = await call(env, "/api/support/code", { method: "POST", body: JSON.stringify({ driverKey: KEY_A, create: false }), headers: { "Content-Type": "application/json" } });
  check("Read-only check still returns an existing code", checkOnlyA.status === 200 && parseSupporterStatus(await checkOnlyA.json())?.code === a1.parsed?.code);
  check("A driver key gets a code, the same each time", a1.status === 200 && a1.parsed !== null && a1.parsed.code === a2.parsed?.code, a1.parsed?.code ?? "");
  check("Another key gets its own code", b1.parsed !== null && b1.parsed.code !== a1.parsed?.code);
  check("No badge before supporting", a1.parsed?.supporter === false && a1.parsed.monthly === false);
  check("A bad driver key is refused", (await call(env, "/api/support/code", { method: "POST", body: JSON.stringify({ driverKey: "x" }) })).status === 400);
  const codeA = a1.parsed!.code;
  const codeB = b1.parsed!.code;

  // A coffee with the code links the supporter; the badge goes on the key's names
  await claim(db, "Alex Racer", KEY_A);
  await claim(db, "Nobody", KEY_C);
  const coffee = await deliver(env, "donation.created", donation({ support_note: `Love it. ${codeA.toLowerCase()}` }), { eventId: 5001 });
  check("A coffee is taken", coffee.status === 200 && coffee.body.ok === true);
  const row = await db.prepare("SELECT * FROM support_payments WHERE id = 'donation:98765'").first<Record<string, unknown>>();
  check("Kept: amount, currency, status, supporter number, and no email or name", row?.amount_cents === 1500 && row.currency === "USD" && row.status === "succeeded" && row.supporter === "bmc:501" && !JSON.stringify(row).includes("alex"));
  let badges = await badgesOfNames(env, ["Alex Racer", "Nobody"]);
  check("The Supporter badge is on the linked key's name", supporterBadge(badges, "Alex Racer")?.count === 1 && !supporterBadge(badges, "Alex Racer")?.monthly);
  check("Not on anyone else's", !supporterBadge(badges, "Nobody"));
  check("The code route now says supporter", (await codeOf(env, KEY_A)).parsed?.supporter === true);
  const again = await deliver(env, "donation.created", donation({ amount: 99 }), { eventId: 5001 });
  const after = await db.prepare("SELECT amount_cents FROM support_payments WHERE id = 'donation:98765'").first<{ amount_cents: number }>();
  check("A retried delivery changes nothing", again.status === 200 && again.body.duplicate === true && after?.amount_cents === 1500);
  check("Shop items answer 200 and are ignored", (await deliver(env, "extra_purchase.created", { id: 3, amount: 5 })).body.ignored === "extra_purchase.created");

  // A refund takes the badge; a late copy of the original never brings it back
  await deliver(env, "donation.refunded", donation({ status: "refunded", refunded: "true" }), { created: NOW_S + 60 });
  badges = await badgesOfNames(env, ["Alex Racer"]);
  check("A refunded coffee takes the badge off", !supporterBadge(badges, "Alex Racer"));
  await deliver(env, "donation.created", donation({}), { created: NOW_S - 60 });
  const late = await db.prepare("SELECT status FROM support_payments WHERE id = 'donation:98765'").first<{ status: string }>();
  check("A late, older event doesn't undo the refund", late?.status === "refunded");

  // A membership with key B's code: the badge on every name of B's account, Monthly while it runs
  await db.prepare("INSERT INTO account_keys (key_hash, account_id, label, added_at) VALUES (?, 'acc-1', 'Chrome', ?), (?, 'acc-1', 'Phone', ?)").bind(await sha256Hex(KEY_B), Date.now(), await sha256Hex("d".repeat(40)), Date.now()).run();
  await claim(db, "Sam Fast", "d".repeat(40), "acc-1");
  await claim(db, "Sam Slow", "e".repeat(40), "acc-1");
  await deliver(env, "membership.started", membership({ support_note: `code ${codeB}` }));
  badges = await badgesOfNames(env, ["Sam Fast", "Sam Slow", "Alex Racer"]);
  check("A member's badge is on every name of the account", supporterBadge(badges, "Sam Fast")?.monthly === true && supporterBadge(badges, "Sam Slow")?.monthly === true);
  check("It reads Monthly Supporter", roomNameBadges(badges[driverNameKey("Sam Fast")] ?? []).length === 0 && badges[driverNameKey("Sam Fast")]!.some((b) => b.type === "supporter" && b.monthly));
  const status = (await codeOf(env, KEY_B)).parsed;
  check("The code route says supporter and monthly", status?.supporter === true && status.monthly === true);
  await deliver(env, "membership.updated", membership({ amount: 12, support_note: "" }), { created: NOW_S + 10 });
  const level = await db.prepare("SELECT amount_cents FROM support_payments WHERE id = 'membership:4242'").first<{ amount_cents: number }>();
  check("A level change updates the amount, and a note without code keeps the link", level?.amount_cents === 1200 && supporterBadge(await badgesOfNames(env, ["Sam Fast"]), "Sam Fast") !== undefined);

  // A cancellation or refund that leaves the amount out still changes the status, and keeps the amount
  await deliver(env, "donation.created", donation({ id: 50, supporter_id: 650, amount: 5, created_at: Math.floor(monthStartMs(Date.now()) / 1000) - 7200 }));
  const { amount: _drop, ...noAmount } = donation({ id: 50, supporter_id: 650, status: "refunded", refunded: "true" });
  await deliver(env, "donation.refunded", noAmount, { created: NOW_S + 5 });
  const bare = await db.prepare("SELECT status, amount_cents FROM support_payments WHERE id = 'donation:50'").first<{ status: string; amount_cents: number }>();
  check("A refund without an amount refunds, and keeps the amount", bare?.status === "refunded" && bare.amount_cents === 500);
  const newWithout = await deliver(env, "donation.created", { id: 51, supporter_id: 651, currency: "USD" });
  check("A new coffee without an amount is taken but not kept", newWithout.status === 200 && newWithout.body.ignored === "donation.created" && !(await db.prepare("SELECT 1 FROM support_payments WHERE id = 'donation:51'").first()));

  // The month's total
  await deliver(env, "donation.created", donation({ id: 2, supporter_id: 600, amount: 25 }));
  await deliver(env, "donation.created", donation({ id: 3, supporter_id: 601, amount: 40, created_at: Math.floor(monthStartMs(Date.now()) / 1000) - 3600 }));
  await deliver(env, "donation.created", donation({ id: 4, supporter_id: 602, amount: 50, currency: "EUR" }));
  await deliver(env, "recurring_donation.started", { id: 77, object: "recurring_donation", duration_type: "year", status: "active", supporter_id: 603, amount: 120, currency: "USD", started_at: NOW_S });
  const p = await progress(env);
  // 12 (membership) + 25 (this month's coffee) + 120 / 12 (yearly) = 47; last month's coffee, the euro one and the refund don't count
  check("The month's total: running subscriptions and this month's coffees, in dollars", p?.monthCents === 4700, String(p?.monthCents));
  // 600, 601 (last month), 777 (member), 603 (yearly); 501 and 650 were refunded, 602 paid in euros
  check("Monthly supporters and supporters are counted", p?.monthlySupporters === 2 && p.supporters === 4, JSON.stringify(p));
  check("The total is off without the secret", (await call(off, "/api/support/progress")).status === 404);

  // A cancellation keeps the badge, not the Monthly
  const { amount: _amt, ...cancelNoAmount } = membership({ status: "canceled", canceled: "true" });
  await deliver(env, "membership.cancelled", cancelNoAmount, { created: NOW_S + 20 });
  badges = await badgesOfNames(env, ["Sam Fast"]);
  check("Cancelled: still a Supporter, no longer Monthly", supporterBadge(badges, "Sam Fast") !== undefined && !supporterBadge(badges, "Sam Fast")?.monthly);
  check("Cancelled: the month's total drops it", (await progress(env))?.monthCents === 4700 - 1200);

  // By hand
  const noKey = await call(env, "/api/admin/supporters", { method: "POST", body: JSON.stringify({ name: "Nobody" }) });
  check("The admin route wants the admin key", noKey.status === 404);
  const auth = { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json" };
  const grant = await call(env, "/api/admin/supporters", { method: "POST", body: JSON.stringify({ name: "Nobody" }), headers: auth });
  check("The badge by hand on a name", grant.status === 200 && supporterBadge(await badgesOfNames(env, ["Nobody"]), "Nobody") !== undefined);
  check("A name nobody holds is refused", (await call(env, "/api/admin/supporters", { method: "POST", body: JSON.stringify({ name: "Ghost" }), headers: auth })).status === 404);
  const revoke = await call(env, `/api/admin/supporters/${encodeURIComponent("Nobody")}`, { method: "DELETE", headers: auth });
  check("And off again", revoke.status === 200 && !supporterBadge(await badgesOfNames(env, ["Nobody"]), "Nobody"));

  // Thanked by name in the credits
  const credits = async (e: Env) => ((await (await call(e, "/api/support/credits")).json()) as { names?: string[] }).names;
  const optIn = (e: Env, key: string, credit: unknown) =>
    call(e, "/api/support/credit", { method: "POST", body: JSON.stringify({ driverKey: key, credit }), headers: { "Content-Type": "application/json" } });
  const lap = (name: string, createdAt: number) =>
    db
      .prepare(
        "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, 'spielberg', 'lc26', 7, '', 'pro', 'full', 'dry', 'medium', ?, ?, 'SAM', 90000, 1, 1, 1, ?, ?)",
      )
      .bind(`lap-${name}`, driverNameKey(name), name, createdAt, createdAt)
      .run();
  await lap("Sam Fast", Date.now() - 1000);
  await lap("Sam Slow", Date.now() - 5000);
  await lap("Alex Racer", Date.now() - 1000);
  await db.prepare("UPDATE drivers SET last_seen = ? WHERE name_key = ?").bind(Date.now(), driverNameKey("Sam Fast")).run();
  await db.prepare("UPDATE drivers SET last_seen = ? WHERE name_key = ?").bind(Date.now() - 60_000, driverNameKey("Sam Slow")).run();
  check("Nobody is named before asking", (await credits(env))?.length === 0);
  check("A key without a code can't ask", (await optIn(env, KEY_C, true)).status === 404);
  check("Only yes or no", (await optIn(env, KEY_B, "yes")).status === 400 && (await optIn(env, "x", true)).status === 400);
  const named = await optIn(env, KEY_B, true);
  check("A supporter asks to be named", named.status === 200 && ((await named.json()) as { credit?: boolean }).credit === true);
  check("The code route says so", (await codeOf(env, KEY_B)).parsed?.credit === true && (await codeOf(env, KEY_A)).parsed?.credit === false);
  check("Named by the account's newest name with a lap", JSON.stringify(await credits(env)) === JSON.stringify(["Sam Fast"]), JSON.stringify(await credits(env)));
  await optIn(env, KEY_A, true);
  check("Not while the badge is off (a refunded coffee)", JSON.stringify(await credits(env)) === JSON.stringify(["Sam Fast"]));
  await db.prepare("INSERT INTO driver_bans (name_key, key_hash, banned_at) VALUES (?, ?, ?)").bind(driverNameKey("Sam Fast"), await sha256Hex("d".repeat(40)), Date.now()).run();
  check("A barred name is skipped for the next one", JSON.stringify(await credits(env)) === JSON.stringify(["Sam Slow"]), JSON.stringify(await credits(env)));
  await db.prepare("DELETE FROM driver_bans").run();
  await optIn(env, KEY_B, false);
  check("Unticked, the name goes", (await credits(env))?.length === 0);
  check("The names are off without the secret", (await call(off, "/api/support/credits")).status === 404);

  // Donate presses
  const press = (e: Env, body: unknown) => call(e, "/api/support/press", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "text/plain" } });
  check("A press is counted", (await press(env, { placement: "home-tile", kind: "once" })).status === 200);
  await press(env, { placement: "home-tile", kind: "once" });
  await press(env, { placement: "waiting-room", kind: "page" });
  const pressed = await db.prepare("SELECT presses FROM support_presses WHERE placement = 'home-tile' AND kind = 'once'").first<{ presses: number }>();
  check("Per day, place and kind", pressed?.presses === 2);
  check("A place or kind the game doesn't have is refused", (await press(env, { placement: "banner", kind: "once" })).status === 400 && (await press(env, { placement: "home-tile", kind: "ad" })).status === 400);
  check("Off with the usage counter", (await press(off, { placement: "home-tile", kind: "once" })).status === 404);
  const pressRow = await db.prepare("SELECT * FROM support_presses LIMIT 1").first<Record<string, unknown>>();
  check("Nothing but the day, place, kind and count is kept", JSON.stringify(Object.keys(pressRow ?? {}).sort()) === JSON.stringify(["day", "kind", "placement", "presses"]));
  check("The owner's read wants the key", (await call(env, "/api/admin/support")).status === 404);
  const reach = (await (await call(env, "/api/admin/support?days=7", { headers: auth })).json()) as {
    counted?: boolean;
    presses?: { placement: string; kind: string; presses: number }[];
    perDay?: { day: string; presses: number }[];
    codesMade?: number;
    credited?: number;
  };
  check(
    "The owner reads presses per place, every day of the range, codes made and names asked for",
    reach.counted === true && reach.presses?.[0]?.placement === "home-tile" && reach.presses[0].presses === 2 && reach.perDay?.length === 7 && reach.perDay[6].presses === 3 && reach.codesMade === 2 && reach.credited === 1,
    JSON.stringify(reach).slice(0, 160),
  );

  // Before migration 0016: codes still work, nobody is named, nothing is counted
  const pre = fakeD1(WITH_0014);
  const preEnv = { ONLINE_BOARD: "on", ONLINE_USAGE: "on", BOARD_DB: pre, GHOSTS: fakeR2(), ADMIN_KEY: ADMIN, BMC_WEBHOOK_SECRET: SECRET } as unknown as Env;
  const preCode = await codeOf(preEnv, KEY_A);
  check("Before 0016 a code still comes, not named", preCode.status === 200 && preCode.parsed?.credit === false);
  check("Before 0016 the names are empty and a press is not counted", (await credits(preEnv))?.length === 0 && (await press(preEnv, { placement: "home-tile", kind: "once" })).status === 404);

  // A database without migration 0014 still answers badges
  const old = fakeD1(BASE);
  const oldEnv = { ONLINE_BOARD: "on", BOARD_DB: old, GHOSTS: fakeR2(), BMC_WEBHOOK_SECRET: SECRET } as unknown as Env;
  await claim(old, "Alex Racer", KEY_A);
  const oldBadges = await call(oldEnv, "/api/badges?names=Alex%20Racer");
  check("Badges still answer before migration 0014", oldBadges.status === 200 && parseBadges(await oldBadges.json()) !== null);

  // The client's side
  check("The goal is a round, high number", SUPPORT_GOAL_USD >= 1000 && SUPPORT_GOAL_USD % 100 === 0, `$${SUPPORT_GOAL_USD}`);
  check("No bar below a tenth of the goal", shownProgress({ monthCents: SUPPORT_GOAL_USD * 100 * 0.05, monthlySupporters: 1, supporters: 3 }) === null);
  check("A bar from a tenth, capped at full", shownProgress({ monthCents: SUPPORT_GOAL_USD * 100 * 0.25, monthlySupporters: 1, supporters: 3 }) === 0.25 && shownProgress({ monthCents: SUPPORT_GOAL_USD * 300, monthlySupporters: 9, supporters: 9 }) === 1);
  check("Odd answers are refused", parseSupportProgress({ ok: true, monthCents: -1, monthlySupporters: 0, supporters: 0 }) === null && parseSupporterCode({ ok: true, code: "LC-0OIL1U" }) === null);
}

main()
  .catch((err) => {
    console.error(err);
    failures.push("crashed");
  })
  .finally(() => {
    console.log(failures.length ? `\n${failures.length} supporter check(s) failed.` : "\nAll supporter checks passed.");
    process.exit(failures.length ? 1 : 0);
  });
