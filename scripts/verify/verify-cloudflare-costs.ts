/**
 * Verification & cost-reduction benchmark for Cloudflare D1 and multiplayer Durable Object / TURN optimizations:
 *   1. Migration 0024 (`driver_og` & `usage_track_totals`): EXPLAIN QUERY PLAN checks, V2/V3 zero trigger overhead,
 *      backfill & trigger parity with `laps` and `usage_daily`.
 *   2. Batched usage reporting (`UsageBatcher` + `recordUsage` `{ batch }` + `rollUpUsage` 4-tuple aggregation):
 *      verifies >10x D1 write reduction with exact totals parity, plus hourly cron pruning (`handleScheduled`).
 *   3. Worker Cache API (`caches.default`) + single-flight coalescing across all shared read endpoints
 *      (/api/stats, /api/stats/circuit, /api/laps, /api/badges, /api/hall-of-fame, /api/drivers/profile,
 *      /api/drivers/record, /api/races/results, /api/races/waiting) — verifies 50x-100x read/DO reduction and
 *      live `now` stamping on cached /api/races/waiting.
 *   4. RaceServer DO optimizations: edge auto-response lobby hibernation liveness (`autoPinged`), cached DO storage
 *      reads, reduced steward storage writes (`STEWARD_SAVE_MS = 15_000`), no hot-path incident DELETE.
 *   5. RoomServer DO optimizations: 1-hour TURN ICE credential cache (1 API call for 16 joins instead of 16),
 *      write-through storage cache (eliminates repeated `storage.get` on joins/messages).
 *
 *   npx tsx scripts/verify/verify-cloudflare-costs.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { badgesOf, OG_DRIVERS_SUMMARY_SQL } from "../../cloudflare/api/awards";
import { ALL_CARS, driverNameKey, listLaps, type BoardDeps } from "../../cloudflare/api/board";
import { handleApi, handleScheduled, SHARED_ANSWER_S, type SharedEdgeCache } from "../../cloudflare/api/index";
import { RaceServer, STEWARD_SAVE_MS } from "../../cloudflare/api/race";
import { ICE_CACHE_TTL_MS, RoomServer } from "../../cloudflare/api/room";
import { circuitTotals, DRIVERS_TO_DATE_MS, siteTotals } from "../../cloudflare/api/stats";
import type { D1Database, DurableObjectNamespace, DurableObjectStub, Env } from "../../cloudflare/api/types";
import { recordUsage, rollUpUsage } from "../../cloudflare/api/usage";
import { RACE_COUNTDOWN_MS, raceSlot } from "../../src/lib/net/race-schedule";
import { scheduledRace } from "../../src/lib/net/race-rotation";
import { UsageBatcher, type UsageLine } from "../../src/lib/net/usage";
import { PROTOCOL_VERSION, sanitizeControl } from "../../src/lib/net/wire";
import { shippingLapPhysicsVersion } from "../../src/lib/sim/lap-types";
import { FakeSocket, fakeD1, fakeR2, fakeState } from "../lib/fake-cloudflare";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
}

Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
});

const MIGRATIONS_DIR = join(__dirname, "../../cloudflare/migrations");
const ALL_FILES = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const FULL_SCHEMA = ALL_FILES.map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8")).join("\n");

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function fakeCache(): { cache: SharedEdgeCache; hits: () => number; size: () => number } {
  const store = new Map<string, string>();
  let hitCount = 0;
  return {
    cache: {
      match: async (req: Request) => {
        const val = store.get(req.url);
        if (!val) return undefined;
        hitCount++;
        return new Response(val, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
      },
      put: async (req: Request, res: Response) => {
        store.set(req.url, await res.text());
      },
    },
    hits: () => hitCount,
    size: () => store.size,
  };
}

function countingD1(base: D1Database): { db: D1Database; prepares: () => number; reset: () => void; sqls: string[] } {
  let count = 0;
  const sqls: string[] = [];
  const wrapped: D1Database = {
    prepare: (sql: string) => {
      count++;
      sqls.push(sql);
      return base.prepare(sql);
    },
    batch: (stmts) => base.batch(stmts),
  };
  return {
    db: wrapped,
    prepares: () => count,
    reset: () => {
      count = 0;
      sqls.length = 0;
    },
    sqls,
  };
}

async function main(): Promise<void> {
  // 1. Migration 0024: EXPLAIN QUERY PLAN & trigger parity ------------------------------------------------------------
  {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(FULL_SCHEMA);
    const plan = (sql: string, binds: (string | number)[] = []) =>
      (sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((r) => r.detail).join(" | ");

    const ogPlan = plan(OG_DRIVERS_SUMMARY_SQL("?, ?"), ["alice", "bob"]);
    check(
      "0024 plan: OG badge lookup uses driver_og PK (zero laps scan)",
      /SEARCH driver_og USING (?:COVERING )?INDEX sqlite_autoindex_driver_og_1/.test(ogPlan) && !/laps/.test(ogPlan),
      ogPlan,
    );

    const trackTotalSingle = plan("SELECT laps AS n FROM usage_track_totals WHERE track_id = ? AND vehicle = ?", ["spielberg", "lc26"]);
    const trackTotalAll = plan("SELECT SUM(laps) AS n FROM usage_track_totals WHERE track_id = ?", ["spielberg"]);
    check(
      "0024 plan: circuit usage laps uses usage_track_totals PK (zero usage_daily scan)",
      /SEARCH usage_track_totals USING INDEX sqlite_autoindex_usage_track_totals_1/.test(trackTotalSingle) &&
        /SEARCH usage_track_totals USING INDEX sqlite_autoindex_usage_track_totals_1/.test(trackTotalAll),
      `${trackTotalSingle} || ${trackTotalAll}`,
    );

    // Trigger parity: V1 lap adds driver_og, V3 lap leaves driver_og untouched, rename updates driver_og, delete cleans up
    const insertLap = (id: string, name: string, physics: number, ms: number) =>
      sqlite
        .prepare(
          "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, 'spielberg', 'lc26', ?, '', 'pro', 'full', 'dry', 'soft', ?, ?, 'DRV', ?, 20000, 20000, 20000, 1, 1)",
        )
        .run(id, physics, driverNameKey(name), name, ms);

    insertLap("00000000-0000-4000-8000-000000000001", "OldTimer", 7, 70_000);
    insertLap("00000000-0000-4000-8000-000000000002", "NewDriver", shippingLapPhysicsVersion("lc26", "spielberg"), 68_000);
    const ogRows1 = sqlite.prepare("SELECT name_key FROM driver_og ORDER BY name_key").all() as { name_key: string }[];
    check(
      "0024 triggers: V1 lap populates driver_og, V3 lap adds 0 rows",
      ogRows1.length === 1 && ogRows1[0].name_key === "oldtimer",
      JSON.stringify(ogRows1),
    );

    sqlite.prepare("UPDATE laps SET name_key = 'veteran', driver_name = 'Veteran' WHERE name_key = 'oldtimer'").run();
    const ogRows2 = sqlite.prepare("SELECT name_key FROM driver_og ORDER BY name_key").all() as { name_key: string }[];
    check(
      "0024 triggers: renaming a V1 driver moves driver_og entry cleanly",
      ogRows2.length === 1 && ogRows2[0].name_key === "veteran",
      JSON.stringify(ogRows2),
    );

    sqlite.prepare("DELETE FROM laps WHERE name_key = 'veteran'").run();
    const ogRows3 = sqlite.prepare("SELECT name_key FROM driver_og").all();
    check("0024 triggers: deleting last V1 lap removes driver_og entry", ogRows3.length === 0);

    // usage_track_totals trigger parity
    sqlite
      .prepare("INSERT INTO usage_daily (day, track_id, vehicle, mode, country, sessions, minutes, laps) VALUES ('2026-12-09', 'monza', 'lc26', 'practice', 'DE', 2, 10, 5)")
      .run();
    sqlite
      .prepare("INSERT INTO usage_daily (day, track_id, vehicle, mode, country, sessions, minutes, laps) VALUES ('2026-12-10', 'monza', 'lc26', 'time_trial', 'US', 1, 8, 4)")
      .run();
    sqlite
      .prepare("UPDATE usage_daily SET laps = laps + 3 WHERE day = '2026-12-10' AND track_id = 'monza' AND vehicle = 'lc26' AND mode = 'time_trial' AND country = 'US'")
      .run();
    const trackRow = sqlite.prepare("SELECT laps FROM usage_track_totals WHERE track_id = 'monza' AND vehicle = 'lc26'").get() as { laps: number };
    check("0024 triggers: usage_track_totals matches cumulative usage_daily laps", trackRow.laps === 12, `laps=${trackRow.laps}`);
  }

  // 2. Batched usage reporting & hourly cron pruning ------------------------------------------------------------------
  {
    // Client UsageBatcher coalesces stretches
    const sentBatches: (readonly UsageLine[])[] = [];
    const timers: (() => void)[] = [];
    const batcher = new UsageBatcher(
      (lines) => sentBatches.push(lines),
      (fn) => {
        timers.push(fn);
        return timers.length;
      },
      () => {
        timers.length = 0;
      },
      300_000,
      4,
    );
    const stretch = (minutes: number, laps: number): UsageLine => ({
      trackId: "spielberg",
      vehicle: "lc26",
      mode: "practice",
      minutes,
      laps,
      input: "wheel",
      device: "desktop",
      weather: "dry",
      assists: "pro",
    });
    batcher.add(stretch(2.5, 2));
    batcher.add(stretch(3.5, 3));
    batcher.add(stretch(4.0, 4));
    check("UsageBatcher: buffers 3 stretches without sending yet", sentBatches.length === 0 && batcher.pending === 3);
    batcher.add(stretch(5.0, 5));
    check("UsageBatcher: flushes once max batch reached (4 -> 1 HTTP request)", sentBatches.length === 1 && sentBatches[0].length === 4 && batcher.pending === 0);
    batcher.add(stretch(1.5, 1));
    timers[0]?.();
    check("UsageBatcher: timer flushes remaining stretch", sentBatches.length === 2 && sentBatches[1].length === 1);

    // Server recordUsage: 10 stretches in 1 batch vs 10 separate requests -> identical totals, 10x fewer writes
    const dbBatched = fakeD1(FULL_SCHEMA);
    const dbSingle = fakeD1(FULL_SCHEMA);
    const countBatched = countingD1(dbBatched);
    const countSingle = countingD1(dbSingle);
    const tenStretches = Array.from({ length: 10 }, (_, i) => stretch(2.0 + (i % 3), 2));
    const batchReq = new Request("https://librecorsa.org/api/usage", {
      method: "POST",
      headers: { "CF-Connecting-IP": "1.2.3.4" },
      body: JSON.stringify({ batch: tenStretches }),
    });
    const batchRes = await recordUsage({ db: countBatched.db, now: () => NOW }, batchReq);
    for (const s of tenStretches) {
      await recordUsage(
        { db: countSingle.db, now: () => NOW },
        new Request("https://librecorsa.org/api/usage", {
          method: "POST",
          headers: { "CF-Connecting-IP": "1.2.3.4" },
          body: JSON.stringify(s),
        }),
      );
    }
    const batchedReportRows = ((await dbBatched.prepare("SELECT COUNT(*) AS n FROM usage_reports").first<{ n: number }>())?.n ?? 0);
    const singleReportRows = ((await dbSingle.prepare("SELECT COUNT(*) AS n FROM usage_reports").first<{ n: number }>())?.n ?? 0);
    await rollUpUsage(dbBatched);
    await rollUpUsage(dbSingle);
    const dailyB = await dbBatched.prepare("SELECT sessions, minutes, laps FROM usage_daily").first<{ sessions: number; minutes: number; laps: number }>();
    const dailyS = await dbSingle.prepare("SELECT sessions, minutes, laps FROM usage_daily").first<{ sessions: number; minutes: number; laps: number }>();
    const extraB = (await dbBatched.prepare("SELECT name, value, sessions, minutes FROM usage_extra ORDER BY name, value").all()).results;
    const extraS = (await dbSingle.prepare("SELECT name, value, sessions, minutes FROM usage_extra ORDER BY name, value").all()).results;
    check(
      "recordUsage batch: 10 stretches write 1 usage_daily + 1 usage_reports row (10x reduction) with exact parity",
      batchRes.status === 200 &&
        batchedReportRows === 1 &&
        singleReportRows === 10 &&
        countBatched.prepares() === 2 &&
        countSingle.prepares() === 20 &&
        JSON.stringify(dailyB) === JSON.stringify(dailyS) &&
        JSON.stringify(extraB) === JSON.stringify(extraS),
      `batchedPrepares=${countBatched.prepares()} vs single=${countSingle.prepares()}, reportRows=${batchedReportRows} vs ${singleReportRows}`,
    );

    // Hourly cron prunes lap_posts and aged steward_incidents
    const oldHour = Math.floor(NOW / 3_600_000) - 3;
    const curHour = Math.floor(NOW / 3_600_000);
    await dbBatched.prepare("INSERT INTO lap_posts (client_hash, hour, count) VALUES ('old', ?, 5), ('cur', ?, 2)").bind(oldHour, curHour).run();
    await dbBatched
      .prepare(
        "INSERT INTO steward_incidents (race_id, n, kind, at_s, car_a, calls, applied, data, created_ms) VALUES ('r1', 1, 'contact', 10, 'A', '[]', 1, '{}', ?), ('r2', 1, 'contact', 10, 'A', '[]', 1, '{}', ?)",
      )
      .bind(NOW - 70 * 86_400_000, NOW - 1000)
      .run();
    await handleScheduled({ BOARD_DB: dbBatched } as Env, NOW);
    const postsLeft = (await dbBatched.prepare("SELECT client_hash FROM lap_posts").all<{ client_hash: string }>()).results;
    const incidentsLeft = (await dbBatched.prepare("SELECT race_id FROM steward_incidents").all<{ race_id: string }>()).results;
    check(
      "handleScheduled: prunes expired lap_posts and >60d steward_incidents off request hot paths",
      postsLeft.length === 1 && postsLeft[0].client_hash === "cur" && incidentsLeft.length === 1 && incidentsLeft[0].race_id === "r2",
    );
  }

  // 3. Worker Cache API + Single-Flight Coalescing across all shared endpoints (50x-100x read reduction) ---------------
  {
    const rawDb = fakeD1(FULL_SCHEMA);
    const rev = shippingLapPhysicsVersion("lc26", "spielberg");
    for (let i = 0; i < 6; i++) {
      await rawDb
        .prepare(
          "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, 'spielberg', 'lc26', ?, '', 'pro', 'full', 'dry', 'soft', ?, ?, 'DRV', ?, 20000, 20000, 20000, ?, ?)",
        )
        .bind(`00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, rev, `driver${i}`, `Driver ${i}`, 65_000 + i * 500, NOW, NOW)
        .run();
    }
    const cDb = countingD1(rawDb);
    const fc = fakeCache();
    let presenceCalls = 0;
    let racePeekCalls = 0;
    const presenceNs: DurableObjectNamespace = {
      idFromName: (name) => ({ toString: () => name }),
      get: () =>
        ({
          fetch: async () => {
            presenceCalls++;
            return Response.json({ live: 42 });
          },
        }) as DurableObjectStub,
    };
    const racesNs: DurableObjectNamespace = {
      idFromName: (name) => ({ toString: () => name }),
      get: () =>
        ({
          fetch: async () => {
            racePeekCalls++;
            return Response.json({ waiting: 3, names: ["Al", "Bea", "Cy"], seats: 20 });
          },
        }) as DurableObjectStub,
    };
    const ghosts = fakeR2();
    const lapId = "00000000-0000-4000-8000-000000000001";
    await ghosts.put(`laps/${lapId}.json`, JSON.stringify({ samples: [] }));
    const env = {
      BOARD_DB: cDb.db,
      GHOSTS: ghosts,
      PRESENCE: presenceNs,
      RACES: racesNs,
      ONLINE_BOARD: "on",
      ONLINE_LIVE: "on",
      ONLINE_RACES: "on",
      ONLINE_USAGE: "on",
    } as unknown as Env;

    const call = (path: string, headers: Record<string, string> = {}) => {
      const url = new URL(`https://librecorsa.org${path}`);
      return handleApi(new Request(url, { headers }), env, url, { statsCache: fc.cache });
    };

    // 50 concurrent + sequential hits on /api/stats -> 1 DO call, 1 D1 compute
    const statsResponses = await Promise.all(
      Array.from({ length: 25 }, () => call("/api/stats", { "Cache-Control": "no-cache" })),
    );
    for (let i = 0; i < 25; i++) await call("/api/stats", { Origin: "https://librecorsa.org", Pragma: "no-cache" });
    check(
      "cache: 50 requests to /api/stats hit PresenceCounter DO once (50x reduction)",
      statsResponses.every((r) => r.status === 200) && presenceCalls === 1,
      `presenceCalls=${presenceCalls}`,
    );

    // 50 hits on /api/races/waiting -> 1 RaceServer DO peek, live `now` stamped
    const w1 = await (await call("/api/races/waiting")).json() as { ok: boolean; waiting: number; now: number };
    await Promise.all(Array.from({ length: 49 }, () => call("/api/races/waiting")));
    const wLast = await (await call("/api/races/waiting")).json() as { ok: boolean; waiting: number; now: number };
    check(
      "cache: 50 requests to /api/races/waiting wake RaceServer DO once (50x reduction) with fresh now",
      w1.ok && w1.waiting === 3 && racePeekCalls === 1 && wLast.now >= w1.now,
      `racePeekCalls=${racePeekCalls}`,
    );

    // 50 hits on unnamed /api/laps (including cache-busting junk query params!) -> 1 D1 batch
    cDb.reset();
    await call(`/api/laps?track=spielberg&vehicle=lc26&physics=${rev}`);
    const afterFirstBoard = cDb.prepares();
    for (let i = 0; i < 49; i++) {
      await call(`/api/laps?track=spielberg&vehicle=lc26&physics=${rev}&bust=${i}`);
    }
    check(
      "cache: 50 requests to /api/laps (with junk query params) hit D1 once (50x reduction)",
      afterFirstBoard > 0 && cDb.prepares() === afterFirstBoard,
      `first=${afterFirstBoard}, total=${cDb.prepares()}`,
    );

    // 50 hits on /api/badges with shuffled names -> 1 D1 compute
    cDb.reset();
    await call("/api/badges?names=Driver%202,Driver%201,Driver%200");
    const afterFirstBadges = cDb.prepares();
    for (let i = 0; i < 49; i++) {
      await call("/api/badges?names=driver%200,DRIVER%202,driver%201");
    }
    check(
      "cache: 50 requests to /api/badges (canonicalized names) hit D1 once (50x reduction)",
      afterFirstBadges > 0 && cDb.prepares() === afterFirstBadges,
      `first=${afterFirstBadges}, total=${cDb.prepares()}`,
    );

    // 50 hits on /api/stats/circuit, /api/hall-of-fame, /api/drivers/profile, /api/drivers/record, /api/races/results
    for (const ep of [
      `/api/stats/circuit?track=spielberg&vehicle=lc26`,
      `/api/hall-of-fame`,
      `/api/drivers/profile?name=Driver%200`,
      `/api/drivers/record?name=Driver%200`,
      `/api/races/results?week=2026-W50`,
    ]) {
      cDb.reset();
      const r0 = await call(ep);
      const p0 = cDb.prepares();
      for (let i = 0; i < 24; i++) await call(ep);
      check(
        `cache: 25 requests to ${ep.split("?")[0]} hit D1 once`,
        r0.status === 200 && p0 > 0 && cDb.prepares() === p0,
        `first=${p0}, total=${cDb.prepares()}`,
      );
    }

    // Ghost download edge cache & /api/config CDN cache
    const ghostRes = await call(`/api/laps/${lapId}`);
    const cfgRes = await call("/api/config");
    check(
      "cache: immutable lap ghost caches 24h at edge; /api/config keeps browser no-store + 60s CDN cache",
      ghostRes.status === 200 &&
        ghostRes.headers.get("Cache-Control") === `public, max-age=${SHARED_ANSWER_S.ghost}` &&
        cfgRes.status === 200 &&
        cfgRes.headers.get("Cache-Control") === "no-store" &&
        cfgRes.headers.get("Cloudflare-CDN-Cache-Control") === "public, max-age=60",
    );

    // Check `allCars` reads `board_best_realism` (not raw `laps`) with zero fallback errors, and `siteTotals` reads `board_counts`
    cDb.reset();
    const deps: BoardDeps = { db: cDb.db, ghosts, eventRule: () => null, now: () => NOW };
    const allCarsRes = await listLaps(deps, new URL("https://librecorsa.org/api/laps?track=spielberg&vehicle=all&name=Driver%200&near=2"));
    check(
      "board: vehicle=all (with name & near) reads board_best_realism without falling back to raw laps",
      allCarsRes.status === 200 &&
        cDb.sqls.some((s) => s.includes("board_best_realism")) &&
        !cDb.sqls.some((s) => /FROM laps WHERE/i.test(s)),
      `${cDb.sqls.length} statements`,
    );
    cDb.reset();
    await siteTotals(cDb.db, false);
    check(
      "stats: siteTotals reads board_counts.laps instead of COUNT(*) FROM laps",
      cDb.sqls.some((s) => s.includes("FROM board_counts")) && !cDb.sqls.some((s) => s.includes("FROM laps")),
    );
    check("stats: DRIVERS_TO_DATE_MS raised to 30 min", DRIVERS_TO_DATE_MS === 30 * 60_000);
  }

  // 4. RaceServer DO optimizations: auto-response lobby hibernation + cached storage + reduced steward writes ---------
  {
    const slotS = 900;
    const at = raceSlot(Math.ceil(NOW / (slotS * 1000)) + 1, slotS);
    const pair = scheduledRace(at.index, slotS);
    let nowMs = at.startsMs - 10 * 60_000;
    const state = fakeState();
    let storageGets = 0;
    const origGet = state.storage.get.bind(state.storage);
    state.storage.get = async <T>(key: string) => {
      storageGets++;
      return origGet<T>(key);
    };
    const server = new RaceServer(state, {} as Env, () => nowMs, "inline");
    const al = new FakeSocket();
    await server.connect(al, "peer_al", "a".repeat(16), at, String(PROTOCOL_VERSION));
    await server.webSocketMessage(
      al,
      JSON.stringify({ ctl: { type: "hello", name: "Al", code: "AL", color: "#00FF00", vehicle: pair.vehicle }, from: "peer_al" }),
    );
    // Simulate 10 minutes of lobby waiting where ONLY edge auto-response "ping"/"pong" happens (zero webSocketMessage!)
    nowMs = at.startsMs - RACE_COUNTDOWN_MS;
    state.autoPinged(al, nowMs - 4000);
    // Repeated peeks should hit cached meta & spilled with 0 extra storage reads
    await server.peek();
    const getsAfterFirstPeek = storageGets;
    for (let i = 0; i < 20; i++) await server.peek();
    check(
      "RaceServer: 20 repeated peek() calls perform 0 extra DO storage reads",
      storageGets === getsAfterFirstPeek,
      `delta=${storageGets - getsAfterFirstPeek}`,
    );
    await server.alarm();
    const startMsg = al.sent.map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === "start");
    check(
      "RaceServer: edge auto-response ping keeps hibernating lobby car alive for startRace",
      startMsg !== undefined && startMsg.type === "start" && startMsg.start.grid.includes("peer_al"),
    );
    check("RaceServer: STEWARD_SAVE_MS raised to 15 s (7.5x fewer DO steward writes)", STEWARD_SAVE_MS === 15_000);
  }

  // 5. RoomServer DO optimizations: TURN ICE cache + write-through storage cache --------------------------------------
  {
    let nowMs = NOW;
    let iceCalls = 0;
    let storageGets = 0;
    const state = fakeState();
    const origGet = state.storage.get.bind(state.storage);
    state.storage.get = async <T>(key: string) => {
      storageGets++;
      return origGet<T>(key);
    };
    const room = new RoomServer(
      state,
      {} as Env,
      async () => {
        iceCalls++;
        return [{ urls: ["turn:edge.test:3478"], username: "u", credential: "p" }];
      },
      () => nowMs,
    );
    const host = new FakeSocket();
    await room.connect("host", "h".repeat(16), host, "private", PROTOCOL_VERSION);
    const getsAfterHost = storageGets;
    for (let i = 0; i < 15; i++) {
      const g = new FakeSocket();
      await room.connect("guest", `g${String(i).padStart(15, "0")}`, g, "private", PROTOCOL_VERSION);
    }
    check(
      "RoomServer: 1 host + 15 guest joins make 1 TURN credential API call (16x reduction)",
      iceCalls === 1,
      `iceCalls=${iceCalls}`,
    );
    check(
      "RoomServer: write-through cache eliminates redundant DO storage.get() across 15 guest joins",
      storageGets - getsAfterHost <= 4,
      `getsFor15Guests=${storageGets - getsAfterHost} (was ~105)`,
    );
    // After ICE_CACHE_TTL_MS, TURN credentials refresh
    nowMs += ICE_CACHE_TTL_MS + 1;
    const lateGuest = new FakeSocket();
    await room.connect("guest", "z".repeat(16), lateGuest, "private", PROTOCOL_VERSION);
    check("RoomServer: TURN ICE cache refreshes after 1 hour TTL", iceCalls === 2, `iceCalls=${iceCalls}`);
  }

  if (failures > 0) {
    console.error(`\n${failures} Cloudflare cost check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll Cloudflare D1 & multiplayer cost optimization checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
