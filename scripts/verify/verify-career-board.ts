/**
 * The career board's Worker endpoints (cloudflare/api/career-board.ts through index.ts `handleApi`), on an in-memory
 * SQLite with every migration, as the lap boards' suites run theirs:
 *   - the switch: off by default (no ONLINE_CAREERS), off with the lap boards off, 404 on every route while off;
 *   - a career raced through the career code is taken, ranked, listed and drilled into;
 *   - each forged field refused over HTTP with its reason, nothing stored;
 *   - a row replaced only when its season count or score grew, never by a copy with fewer seasons;
 *   - the names: the name filter, a name another key holds refused, one player one row across a rename and a second
 *     device on the same account, rows another player left under a name dropped when the name is claimed again;
 *   - the ban list honoured (a barred name, key or account), a ban taking the driver's careers off, the admin's delete;
 *   - a rename: a send the board has already moves its row to the new name and code;
 *   - limits: the rate-limit binding counted apart from lap uploads, the hourly count, the body's size;
 *   - the lap boards untouched; the D1 queries each endpoint makes.
 *
 *   npx tsx scripts/verify/verify-career-board.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleApi, onlineConfig, type SharedEdgeCache } from "../../cloudflare/api/index";
import { MAX_POSTS_PER_HOUR } from "../../cloudflare/api/career-board";
import { careerBoardPayload, type CareerBoardPayload, type CareerBoardRow } from "../../src/lib/career/board-payload";
import type { D1Database, D1PreparedStatement, Env, RateLimit } from "../../cloudflare/api/types";
import { fakeD1, fakeR2 } from "../lib/fake-cloudflare";
import { FORGERIES, playCareer } from "../lib/career-board-fixtures";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${!ok && detail ? ` — ${detail}` : ""}`);
};
const section = (name: string) => console.log(`\n${name}`);

const DIR = join(__dirname, "../../cloudflare/migrations");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const ALL_SQL = FILES.map((f) => readFileSync(join(DIR, f), "utf8")).join("\n");
// Found by its name, not its number: the number is rechecked (and may change) when the branch merges
const MIGRATION = FILES.filter((f) => f.endsWith("_career_board.sql"));
check(`one career board migration (${MIGRATION.join(", ")}), with a number of its own`, MIGRATION.length === 1 && FILES.filter((f) => f.slice(0, 4) === MIGRATION[0].slice(0, 4)).length === 1, FILES.slice(-3).join(", "));

/** D1 with a count of the statements it runs (a batch's each), as D1 counts queries */
function countingD1(db: D1Database): D1Database & { queries: number } {
  const counter = { queries: 0 };
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => ({
    bind: (...v: unknown[]) => wrap(s.bind(...v)),
    first: <T>() => (counter.queries++, s.first<T>()),
    all: <T>() => (counter.queries++, s.all<T>()),
    run: () => (counter.queries++, s.run()),
    // The batch hands the inner statements on: its own count is added there
    ...({ inner: s } as object),
  });
  return Object.assign(counter, {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (statements: D1PreparedStatement[]) => {
      counter.queries += statements.length;
      return db.batch(statements.map((s) => (s as unknown as { inner: D1PreparedStatement }).inner));
    },
  });
}

const ADMIN_KEY = "admin-key-for-the-checks-only";
interface World {
  env: Env;
  db: D1Database & { queries: number };
  raw: D1Database;
  limited: string[];
}
function makeWorld(vars: Record<string, string> = { ONLINE_BOARD: "on", ONLINE_CAREERS: "on" }, opts: { limitAt?: number } = {}): World {
  const raw = fakeD1(ALL_SQL);
  const db = countingD1(raw);
  const limited: string[] = [];
  const limiter: RateLimit = {
    limit: async ({ key }) => {
      limited.push(key);
      return { success: opts.limitAt === undefined || limited.filter((k) => k === key).length <= opts.limitAt };
    },
  };
  const env = { ...vars, BOARD_DB: db, GHOSTS: fakeR2(), BOARD_LIMIT: limiter, PROFILE_LIMIT: limiter, ADMIN_KEY } as unknown as Env;
  return { env, db, raw, limited };
}

const SITE = "https://librecorsa.org";
let ipSeq = 1;
async function api(w: World, path: string, init: RequestInit & { ip?: string; edge?: SharedEdgeCache } = {}): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const url = new URL(`${SITE}${path}`);
  const headers = new Headers(init.headers);
  headers.set("CF-Connecting-IP", init.ip ?? `10.0.0.${ipSeq++ % 250}`);
  const res = await handleApi(new Request(url, { ...init, headers }), w.env, url, { statsCache: init.edge });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, headers: res.headers };
}

const KEY_A = "A".repeat(43);
const KEY_B = "B".repeat(43);
const KEY_C = "C".repeat(43);
const KEY_D = "D".repeat(43);
const send = (w: World, career: unknown, who: { key?: string; name?: string; code?: string; ip?: string } = {}) =>
  api(w, "/api/careers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ driverKey: who.key ?? KEY_A, name: who.name ?? "Ayrton Test", code: who.code ?? "AYR", career }),
    ip: who.ip,
  });
const board = (w: World, query: string) => api(w, `/api/careers?${query}`);
const count = (w: World, sql: string, ...binds: unknown[]) => w.raw.prepare(sql).bind(...binds).first<{ n: number }>().then((r) => r?.n ?? 0);

/** A career raced through the career code, and its payload (a few seasons, some on version 2) */
function career(discipline: "road" | "historic" | "formula" | "sportsCar", seed: number, skill = 0.8): CareerBoardPayload {
  const { run } = playCareer(discipline, seed, { seasons: 4, skill });
  return careerBoardPayload(run)!;
}
/** Version 2 seasons in a payload (what the board counts) */
const boardSeasons = (p: CareerBoardPayload) => p.seasons.filter((x) => x.scoring === 2).length;
/** The same career as it stood after its first `n` seasons */
const upTo = (p: CareerBoardPayload, n: number): CareerBoardPayload => ({ ...p, seasons: p.seasons.slice(0, n) });

async function main(): Promise<void> {
  const road = career("road", 101, 0.9);
  const roadB = career("road", 202, 0.6);
  const formula = career("formula", 303, 0.7);
  check("the fixtures: careers of 2 seasons or more", road.seasons.length >= 2 && roadB.seasons.length >= 2 && formula.seasons.length >= 2, `${road.seasons.length}, ${roadB.seasons.length}, ${formula.seasons.length}`);

  // ---- The switch
  section("the switch");
  {
    const def = makeWorld({ ONLINE_BOARD: "on" });
    check("off by default (no ONLINE_CAREERS)", onlineConfig(def.env).careerBoard === false);
    check("off when set to anything but on", onlineConfig(makeWorld({ ONLINE_BOARD: "on", ONLINE_CAREERS: "off" }).env).careerBoard === false);
    check("off with the lap boards off", onlineConfig(makeWorld({ ONLINE_BOARD: "off", ONLINE_CAREERS: "on" }).env).careerBoard === false);
    check("on with both", onlineConfig(makeWorld().env).careerBoard === true);
    const cfg = await api(def, "/api/config");
    check("GET /api/config says so", cfg.body.careerBoard === false);
    const before = def.db.queries;
    const routes = [await send(def, road), await board(def, "discipline=road"), await api(def, `/api/careers/${road.id}?name=x`)];
    check("every route answers 404 off while off", routes.every((r) => r.status === 404 && r.body.code === "off"), routes.map((r) => r.status).join(","));
    check("…without a query to the database", def.db.queries === before, `${def.db.queries - before}`);
    check("…and nothing stored", (await count(def, "SELECT COUNT(*) AS n FROM career_board")) === 0);
  }

  // ---- Taken, ranked, listed, drilled into
  section("a career taken");
  const w = makeWorld();
  {
    const lapsBefore = await count(w, "SELECT COUNT(*) AS n FROM laps");
    const q0 = w.db.queries;
    const r = await send(w, road);
    const sendQueries = w.db.queries - q0;
    check("taken: 200, first of one", r.status === 200 && r.body.ok === true && r.body.rank === 1 && r.body.total === 1, JSON.stringify(r.body));
    const scoreSent = road.seasons.reduce((a, s) => a + (s.scoring === 2 ? s.score : 0), 0);
    check("…its score the version 2 seasons added up", r.body.score === scoreSent, `${r.body.score} vs ${scoreSent}`);
    console.log(`        (a send made ${sendQueries} queries)`);
    check(`a send makes a handful of queries (${sendQueries})`, sendQueries <= 16);
    check("the name is claimed with the key, as a lap upload claims it", (await count(w, "SELECT COUNT(*) AS n FROM drivers WHERE name_key = 'ayrton test'")) === 1);
    check("the lap boards' laps untouched", (await count(w, "SELECT COUNT(*) AS n FROM laps")) === lapsBefore);
    check("the drill-down stored, without the rival lines", ((await w.raw.prepare("SELECT detail FROM career_board_detail").first<{ detail: string }>())?.detail ?? "").includes('"rounds"') && !((await w.raw.prepare("SELECT detail FROM career_board_detail").first<{ detail: string }>())?.detail ?? "").includes('"lines"'));
    check("the owner is the key's hash, never the key", ((await w.raw.prepare("SELECT owner FROM career_board").first<{ owner: string }>())?.owner ?? "").startsWith("k:") && !(await w.raw.prepare("SELECT owner FROM career_board").first<{ owner: string }>())?.owner.includes(KEY_A));

    await send(w, roadB, { key: KEY_B, name: "Bruno Test", code: "BRU" });
    await send(w, formula, { key: KEY_C, name: "Carla Test", code: "CAR" });
    const q1 = w.db.queries;
    const list = await board(w, "discipline=road");
    const listQueries = w.db.queries - q1;
    const rows = list.body.rows as CareerBoardRow[];
    check("the road board lists its two careers, best first", list.status === 200 && rows.length === 2 && rows[0].score >= rows[1].score && list.body.total === 2, JSON.stringify(list.body).slice(0, 200));
    check("…not the formula career", rows.every((x) => x.careerId !== formula.id));
    check("…a row: name, code, score, seasons, top series, status", rows.every((x) => typeof x.name === "string" && x.code.length > 0 && x.seasons > 0 && typeof x.topSeries === "string" && ["active", "complete", "over"].includes(x.status)));
    check(`…in one batch of ${listQueries} queries`, listQueries <= 3);
    check("a page without a name is shared for 30 s", (list.headers.get("Cache-Control") ?? "").includes("max-age=30"));
    const q2 = w.db.queries;
    const named = await board(w, "discipline=road&name=bruno%20TEST");
    const namedQueries = w.db.queries - q2;
    const me = named.body.me as CareerBoardRow | null;
    check("with a name: the driver's own row and rank (any case)", me?.name === "Bruno Test" && me.rank === rows.findIndex((x) => x.name === "Bruno Test") + 1, JSON.stringify(me));
    check(`…in one batch of ${namedQueries} queries, kept by no one`, namedQueries <= 5 && named.headers.get("Cache-Control") === "no-store");
    const none = await board(w, "discipline=historic&name=Nobody");
    check("an empty board: no rows, no me", none.status === 200 && (none.body.rows as unknown[]).length === 0 && none.body.me === null && none.body.total === 0);
    check("an unknown discipline refused", (await board(w, "discipline=karting")).status === 400);
    const page2 = await board(w, "discipline=road&limit=1&offset=1");
    check("paged: the second place on its own page keeps its rank", (page2.body.rows as CareerBoardRow[])[0]?.rank === 2 && page2.body.offset === 1);
    const q3 = w.db.queries;
    const d = await api(w, `/api/careers/${road.id}?name=Ayrton%20Test`);
    const detailQueries = w.db.queries - q3;
    const detail = d.body.detail as { seasons: { seriesId: string; rounds: { trackId: string; score: number }[] }[] } | undefined;
    const v2 = road.seasons.filter((s) => s.scoring === 2);
    check("the drill-down: its seasons and rounds", d.status === 200 && detail?.seasons.length === v2.length && detail.seasons.every((s, i) => s.rounds.length === (v2[i] as { rounds: unknown[] }).rounds.length));
    check(`…one query (${detailQueries}), shared for a minute`, detailQueries === 1 && (d.headers.get("Cache-Control") ?? "").includes("max-age=60"));
    check("…404 for a career not on the board", (await api(w, `/api/careers/${road.id}?name=Someone%20Else`)).status === 404);

    // Through the Worker's shared answer cache (index.ts `cachedSharedAnswer`), as the lap board's pages are
    const store = new Map<string, string>();
    const edge: SharedEdgeCache = {
      match: async (req) => {
        const hit = store.get(req.url);
        return hit === undefined ? undefined : new Response(hit, { status: 200 });
      },
      put: async (req, res) => void store.set(req.url, await res.text()),
    };
    const reads = async (path: string) => {
      const before = w.db.queries;
      const r = await api(w, path, { edge });
      return { r, queries: w.db.queries - before };
    };
    const page = "/api/careers?discipline=road&limit=20&junk=1";
    const first = await reads(page);
    const again = await reads("/api/careers?discipline=road&limit=20&junk=2");
    check("the edge cache: a board page read once, then kept (junk in the query ignored)", first.queries > 0 && again.queries === 0 && JSON.stringify(again.r.body) === JSON.stringify(first.r.body));
    const otherPage = await reads("/api/careers?discipline=road&limit=20&offset=1");
    check("…another page is its own", otherPage.queries > 0);
    const mine = await reads("/api/careers?discipline=road&limit=20&name=Ayrton%20Test");
    const mineAgain = await reads("/api/careers?discipline=road&limit=20&name=Ayrton%20Test");
    check("…a page with a name is never kept", mine.queries > 0 && mineAgain.queries > 0 && mineAgain.r.headers.get("Cache-Control") === "no-store");
    const det = `/api/careers/${road.id}?name=Ayrton%20Test`;
    const d1 = await reads(det);
    const d2 = await reads(det);
    check("…a career's seasons read once, then kept", d1.queries === 1 && d2.queries === 0 && d2.r.status === 200 && JSON.stringify(d2.r.body) === JSON.stringify(d1.r.body));
    const gone1 = await reads(`/api/careers/${road.id}?name=Someone%20Else`);
    const gone2 = await reads(`/api/careers/${road.id}?name=Someone%20Else`);
    check("…a 404 is never kept", gone1.r.status === 404 && gone2.r.status === 404 && gone2.queries === 1);
  }

  // ---- Forgeries over HTTP
  section("forged fields refused over HTTP");
  {
    const fw = makeWorld();
    const pool = [road, roadB, formula, career("historic", 404, 0.2), career("sportsCar", 505, 0.95), career("road", 606, 0.05)];
    for (const [i, f] of FORGERIES.entries()) {
      const forged = pool.map(f.forge).find((x): x is CareerBoardPayload => x !== null);
      if (!forged) {
        check(`${f.name}: a career to forge`, false);
        continue;
      }
      const r = await send(fw, forged, { ip: `10.9.${i}.1` });
      check(`${f.name}: ${r.status} ${String(r.body.code)}`, r.status === 422 && r.body.code === f.code, JSON.stringify(r.body));
    }
    check("…nothing stored", (await count(fw, "SELECT COUNT(*) AS n FROM career_board")) === 0);
    const junk = await api(fw, "/api/careers", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
    check("a body that isn't JSON: 400", junk.status === 400 && junk.body.code === "json");
  }

  // ---- Replaced only when grown
  section("replaced only when it grew");
  {
    const gw = makeWorld();
    const n = road.seasons.length;
    const first = await send(gw, upTo(road, n - 1));
    const scoreOf = () => gw.raw.prepare("SELECT seasons, score FROM career_board").first<{ seasons: number; score: number }>();
    const a = await scoreOf();
    const second = await send(gw, road);
    const b = await scoreOf();
    check("a season more replaces the row", first.status === 200 && second.status === 200 && b!.seasons > a!.seasons, `${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
    let q = gw.db.queries;
    const again = await send(gw, road);
    const notGrownQueries = gw.db.queries - q;
    check("the same career again: 409 notGrown, kept as it was", again.status === 409 && again.body.code === "notGrown" && JSON.stringify(await scoreOf()) === JSON.stringify(b));
    console.log(`        (a send the board has already made ${notGrownQueries} queries)`);
    check(`…in a handful of queries (${notGrownQueries})`, notGrownQueries <= 10);
    // Renamed since, nothing grown: the row follows the new name and code, scores untouched
    q = gw.db.queries;
    const renamed = await send(gw, road, { name: "Ayrton Renamed", code: "ARN" });
    const renameQueries = gw.db.queries - q;
    const row = await gw.raw.prepare("SELECT driver_name, driver_code, name_key, seasons, score FROM career_board").first<{ driver_name: string; driver_code: string; name_key: string; seasons: number; score: number }>();
    check("renamed, not grown: 409 notGrown, the row under the new name and code", renamed.status === 409 && renamed.body.renamed === true && row?.driver_name === "Ayrton Renamed" && row.driver_code === "ARN" && row.name_key === "ayrton renamed", JSON.stringify(row));
    check("…its score and seasons as they were", row?.seasons === b!.seasons && row.score === b!.score);
    console.log(`        (a rename without growth made ${renameQueries} queries)`);
    q = gw.db.queries;
    const forged = await send(gw, FORGERIES[0].forge(road) ?? road, { name: "Ayrton Renamed", code: "ARN" });
    const refusedQueries = gw.db.queries - q;
    check(`a refused career costs ${refusedQueries} queries (the hourly count, and its pruning at an address's first send in an hour)`, forged.status === 422 && refusedQueries <= 2);
    const older = await send(gw, upTo(road, n - 1));
    check("an older copy (fewer seasons) never replaces it", older.status === 409 && older.body.notGrown === true && JSON.stringify(await scoreOf()) === JSON.stringify(b));
    check("one row all along", (await count(gw, "SELECT COUNT(*) AS n FROM career_board")) === 1 && (await count(gw, "SELECT careers AS n FROM career_board_counts WHERE discipline = 'road'")) === 1);
  }

  // ---- Names and owners
  section("names, keys and accounts");
  {
    const nw = makeWorld();
    const n = road.seasons.length;
    check("the names fixture: a career of 3 seasons or more", n >= 3, String(n));
    await send(nw, upTo(road, n - 2));
    const taken = await send(nw, roadB, { key: KEY_B, name: "AYRTON  test" });
    check("a name another key holds: 409 taken", taken.status === 409 && taken.body.code === "taken" && taken.body.taken === true);
    const rude = await send(nw, roadB, { key: KEY_B, name: "fuck" });
    check("a name the filter refuses: 400 name", rude.status === 400 && rude.body.code === "name");
    const keyless = await api(nw, "/api/careers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "X", code: "X", career: road }) });
    check("no driver key: 400 key", keyless.status === 400 && keyless.body.code === "key");
    // The same player under a new name (a rename): still one row, shown under the new name
    const renamed = await send(nw, upTo(road, n - 1), { name: "Ayrton Renamed" });
    const rows = await nw.raw.prepare("SELECT driver_name FROM career_board").all<{ driver_name: string }>();
    check("a rename: one row for the career, under the name it was last sent with", renamed.status === 200 && rows.results.length === 1 && rows.results[0].driver_name === "Ayrton Renamed", JSON.stringify(rows.results));
    // Both keys join one account; the career, grown on the second device, is sent from there
    await nw.raw.prepare("INSERT INTO account_keys (key_hash, account_id, added_at) VALUES (?, 'acct1', 0), (?, 'acct1', 0)").bind(await hash(KEY_A), await hash(KEY_C)).run();
    await nw.raw.prepare("UPDATE drivers SET account_id = 'acct1' WHERE name_key = 'ayrton renamed'").run();
    const onAccount = await send(nw, road, { key: KEY_C, name: "Ayrton Renamed" });
    const ownersNow = await nw.raw.prepare("SELECT owner, seasons FROM career_board").all<{ owner: string; seasons: number }>();
    check("a key on the account sends the grown career: taken (the account proves the name)", onAccount.status === 200, JSON.stringify(onAccount.body));
    check("…one row, now the account's, with the new season (the key's copy gone)", ownersNow.results.length === 1 && ownersNow.results[0].owner === "a:acct1" && ownersNow.results[0].seasons === boardSeasons(road), JSON.stringify(ownersNow.results));
    const oldDevice = await send(nw, upTo(road, n - 1), { key: KEY_A, name: "Ayrton Renamed" });
    check("…the first device's older copy can't bring a second row back", oldDevice.status === 409 && oldDevice.body.code === "notGrown" && (await count(nw, "SELECT COUNT(*) AS n FROM career_board")) === 1);
    // A name given up and claimed by someone else: the old holder's rows under it go
    const xw = makeWorld();
    await send(xw, road, { key: KEY_A, name: "Shared Name" });
    await xw.raw.prepare("DELETE FROM drivers WHERE name_key = 'shared name'").run();
    const claimed = await send(xw, roadB, { key: KEY_B, name: "Shared Name" });
    const left = await xw.raw.prepare("SELECT career_id FROM career_board WHERE name_key = 'shared name'").all<{ career_id: string }>();
    check("a name claimed again: the rows another player left under it go", claimed.status === 200 && left.results.length === 1 && left.results[0].career_id === roadB.id, JSON.stringify(left.results));
  }

  // ---- Bans and the admin
  section("bans and the admin");
  {
    const bw = makeWorld();
    await send(bw, road);
    await send(bw, roadB, { key: KEY_B, name: "Bruno Test" });
    await bw.raw.prepare("INSERT INTO driver_bans (name_key, key_hash, account_id, reason, banned_at) VALUES ('banned one', NULL, NULL, '', 0)").run();
    const byName = await send(bw, formula, { key: KEY_C, name: "Banned One" });
    check("a barred name: 403 banned", byName.status === 403 && byName.body.code === "banned");
    await bw.raw.prepare("INSERT INTO driver_bans (name_key, key_hash, account_id, reason, banned_at) VALUES ('other', ?, NULL, '', 0)").bind(await hash(KEY_C)).run();
    const byKey = await send(bw, formula, { key: KEY_C, name: "Fresh Name" });
    check("a barred key under another name: 403 banned", byKey.status === 403 && byKey.body.code === "banned");
    // A barred account: any key on it is refused, under any name
    await bw.raw.prepare("INSERT INTO account_keys (key_hash, account_id, added_at) VALUES (?, 'acct9', 0)").bind(await hash(KEY_D)).run();
    await bw.raw.prepare("INSERT INTO driver_bans (name_key, key_hash, account_id, reason, banned_at) VALUES ('acct nine', NULL, 'acct9', '', 0)").run();
    const byAccount = await send(bw, formula, { key: KEY_D, name: "Another Fresh Name" });
    check("a key on a barred account under another name: 403 banned", byAccount.status === 403 && byAccount.body.code === "banned");
    const admin = (path: string, method: string, key = ADMIN_KEY) => api(bw, path, { method, headers: { Authorization: `Bearer ${key}` } });
    const ban = await admin("/api/admin/bans/Ayrton%20Test", "POST");
    check("a ban takes the driver's careers off the board", ban.status === 200 && (await count(bw, "SELECT COUNT(*) AS n FROM career_board WHERE name_key = 'ayrton test'")) === 0);
    check("…and their drill-downs", (await count(bw, "SELECT COUNT(*) AS n FROM career_board_detail WHERE career_id = ?", road.id)) === 0);
    check("…the board's size follows", (await count(bw, "SELECT careers AS n FROM career_board_counts WHERE discipline = 'road'")) === 1);
    const wrongKey = await admin(`/api/admin/careers/Bruno%20Test/${roadB.id}`, "DELETE", "nope");
    check("the admin's delete wants the key", wrongKey.status === 404 && (await count(bw, "SELECT COUNT(*) AS n FROM career_board")) === 1);
    let q = bw.db.queries;
    const del = await admin(`/api/admin/careers/Bruno%20Test/${roadB.id}`, "DELETE");
    console.log(`        (the admin's delete of one career made ${bw.db.queries - q} queries)`);
    check("the admin deletes one career", del.status === 200 && (await count(bw, "SELECT COUNT(*) AS n FROM career_board")) === 0);
    const gone = await admin(`/api/admin/careers/Bruno%20Test/${roadB.id}`, "DELETE");
    check("…404 once gone", gone.status === 404);
    await send(bw, roadB, { key: KEY_B, name: "Bruno Test" });
    q = bw.db.queries;
    const all = await admin("/api/admin/careers/Bruno%20Test", "DELETE");
    console.log(`        (the admin's delete of a driver's careers made ${bw.db.queries - q} queries)`);
    check("…or all of a driver's", all.status === 200 && all.body.deleted === 1 && (await count(bw, "SELECT COUNT(*) AS n FROM career_board")) === 0);
  }

  // ---- Limits
  section("limits");
  {
    const lw = makeWorld(undefined, { limitAt: 3 });
    const ip = "10.7.7.7";
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push((await send(lw, road, { ip })).status);
    check("past the rate-limit binding: 429 limited", answers.slice(3).every((s) => s === 429), answers.join(","));
    check("…counted apart from lap uploads (its own key on BOARD_LIMIT)", lw.limited.every((k) => k.startsWith("career:")));
    const hw = makeWorld();
    const hourly = [];
    for (let i = 0; i < MAX_POSTS_PER_HOUR + 2; i++) hourly.push((await send(hw, road, { ip: "10.8.8.8" })).status);
    check(`past ${MAX_POSTS_PER_HOUR} sends an hour from one address: 429`, hourly[MAX_POSTS_PER_HOUR] === 429 && hourly[MAX_POSTS_PER_HOUR - 1] !== 429, hourly.join(","));
    check("…its own count, not the lap uploads'", (await count(hw, "SELECT COUNT(*) AS n FROM lap_posts")) === 0 && (await count(hw, "SELECT COUNT(*) AS n FROM career_posts")) === 1);
    const big = { ...road, padding: "x".repeat(300 * 1024) };
    const tooBig = await send(makeWorld(), big);
    check("a body over 256 KB: 413", tooBig.status === 413 && tooBig.body.code === "tooLarge");
    const many = { ...road, seasons: Array.from({ length: 41 }, () => road.seasons[0]) };
    check("over 40 seasons: refused", (await send(makeWorld(), many)).status === 422);
  }

  // ---- Ties and ranks
  section("ranks");
  {
    const rw = makeWorld();
    // Rows written straight in: three careers, two tied
    const put = (owner: string, id: string, name: string, score: number, at: number) =>
      rw.raw
        .prepare("INSERT INTO career_board (owner, career_id, discipline, name_key, driver_name, driver_code, score, seasons, old_seasons, top_series, status, created_at, updated_at) VALUES (?, ?, 'historic', ?, ?, 'XXX', ?, 1, 0, 'procar', 'active', ?, ?)")
        .bind(owner, id, name.toLowerCase(), name, score, at, at)
        .run();
    await put("k:1", "c1", "One", 500, 1);
    await put("k:2", "c2", "Two", 900, 2);
    await put("k:3", "c3", "Three", 500, 3);
    await put("k:3", "c4", "Three", 100, 4);
    const r = await board(rw, "discipline=historic&name=Three");
    const ranks = (r.body.rows as CareerBoardRow[]).map((x) => `${x.name}:${x.rank}`).join(" ");
    check("a tie shares its rank, the earlier first", ranks === "Two:1 One:2 Three:2 Three:4", ranks);
    check("a driver with two careers: their best is theirs", (r.body.me as CareerBoardRow).rank === 2 && (r.body.me as CareerBoardRow).careerId === "c3");
    check("the size counted by the triggers", r.body.total === 4);
    const p = await board(rw, "discipline=historic&limit=2&offset=2");
    check("a page starting inside a tie keeps the tie's rank", (p.body.rows as CareerBoardRow[]).map((x) => x.rank).join(",") === "2,4");
  }

  console.log(`\n${passed} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

async function hash(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
