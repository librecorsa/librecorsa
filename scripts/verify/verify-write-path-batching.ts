/**
 * Regression & query-count benchmark suite for Cloudflare D1/R2 write-path batching:
 *   1. 20-car race with 20 unproven finishers (`storeRaceResult` / `claimRaceNames`):
 *      - Completes in <= 4 D1 round-trips (excluding `forgetSharedRow`), down from 120-140 serial calls
 *      - Deterministic finishing-order tie-breaking (and banned-leader yield)
 *      - Batched lapsed-claim lap & R2 ghost cleanup, account_keys.last_used_at refresh
 *      - Pre-migration compatibility (no account_keys / driver_bans) and fault tolerance on DB error
 *   2. Open-board and dual-board event lap uploads (`submitLap` / `takeLap` / `claimName`):
 *      - Open-board upload completes in <= 6 D1/R2 round-trips (<= 5 D1 calls)
 *      - Dual-board event upload completes in <= 6 round-trips (<= 5 D1 calls, concurrent R2 puts, single R2 delete)
 *      - Zero `DELETE FROM lap_posts` on `POST /api/laps` and `POST /api/drivers/rename`
 *      - Error status precedence (`429` before `413`, `400`, `409`, `403`, `notFaster: true`)
 *      - Pre-migration compatibility (missing `has_setup`, `damage`, `account_keys`, `driver_bans`, `board_best`)
 *   3. Migration `0026_lap_posts_hour_index.sql` and `handleScheduled`:
 *      - `EXPLAIN QUERY PLAN` confirms `DELETE FROM lap_posts WHERE hour < ?` uses `lap_posts_hour`
 *      - `handleScheduled` prunes expired `lap_posts` rows cleanly on empty and populated tables
 *
 *   npx tsx scripts/verify/verify-write-path-batching.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { renameDriver, sha256Hex, submitLap, type BoardDeps } from "../../cloudflare/api/board";
import { handleScheduled } from "../../cloudflare/api/index";
import { storeRaceResult, type RaceEntrant } from "../../cloudflare/api/results";
import type { D1Database, D1PreparedStatement, Env, R2Bucket } from "../../cloudflare/api/types";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import type { OfficialResultRow } from "../../src/lib/net/wire";
import { LapRecorder } from "../../src/lib/sim/lap-recorder";
import { lapPhysicsVersion, type LapRecording } from "../../src/lib/sim/lap-types";
import { getActiveTrackData } from "../../src/lib/track-data";
import { fakeD1, fakeR2 } from "../lib/fake-cloudflare";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
}

const MIGRATIONS_DIR = join(__dirname, "../../cloudflare/migrations");
const ALL_MIGRATION_FILES = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const FULL_SCHEMA = ALL_MIGRATION_FILES.map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8")).join("\n");
const readMigrations = (files: string[]) => files.map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8")).join("\n");

interface InstrumentedD1 {
  db: D1Database;
  roundTrips: () => number;
  roundTripsExcludingShared: () => number;
  sqls: string[];
  reset: () => void;
}

/** Wraps a D1Database to count actual network round-trips (.first/.all/.run/.batch) and record executed SQL */
function instrumentD1(base: D1Database): InstrumentedD1 {
  let trips = 0;
  let sharedTrips = 0;
  const sqls: string[] = [];
  const stmtSql = new WeakMap<D1PreparedStatement, string>();

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const wrapped: D1PreparedStatement = {
      bind: (...values: unknown[]) => wrapStmt(stmt.bind(...values), sql),
      first: async <T>() => {
        trips++;
        if (/\bshared_answers\b/i.test(sql)) sharedTrips++;
        sqls.push(sql);
        return stmt.first<T>();
      },
      all: async <T>() => {
        trips++;
        if (/\bshared_answers\b/i.test(sql)) sharedTrips++;
        sqls.push(sql);
        return stmt.all<T>();
      },
      run: async () => {
        trips++;
        if (/\bshared_answers\b/i.test(sql)) sharedTrips++;
        sqls.push(sql);
        return stmt.run();
      },
    };
    stmtSql.set(wrapped, sql);
    // Keep underlying statement reference for batch()
    (wrapped as unknown as { __inner: D1PreparedStatement }).__inner = stmt;
    return wrapped;
  };

  const db: D1Database = {
    prepare: (sql: string) => wrapStmt(base.prepare(sql), sql),
    batch: async (statements: D1PreparedStatement[]) => {
      trips++;
      let allShared = statements.length > 0;
      const inner = statements.map((s) => {
        const sql = stmtSql.get(s) ?? "";
        sqls.push(sql);
        if (!/\bshared_answers\b/i.test(sql)) allShared = false;
        return (s as unknown as { __inner?: D1PreparedStatement }).__inner ?? s;
      });
      if (allShared) sharedTrips++;
      return base.batch(inner);
    },
  };

  return {
    db,
    roundTrips: () => trips,
    roundTripsExcludingShared: () => trips - sharedTrips,
    sqls,
    reset: () => {
      trips = 0;
      sharedTrips = 0;
      sqls.length = 0;
    },
  };
}

interface InstrumentedR2 {
  bucket: R2Bucket & { objects: Map<string, string> };
  putCalls: () => number;
  putWaves: () => number;
  maxConcurrentPuts: () => number;
  deleteCalls: () => number;
  deletedKeys: string[];
  reset: () => void;
}

/** Wraps fakeR2 to track put/delete counts and prove concurrent Promise.all R2 writes */
function instrumentR2(): InstrumentedR2 {
  const base = fakeR2();
  let puts = 0;
  let waves = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  let deletes = 0;
  const deletedKeys: string[] = [];

  const bucket: R2Bucket & { objects: Map<string, string> } = {
    objects: base.objects,
    get: (key) => base.get(key),
    put: async (key, value, options) => {
      puts++;
      if (inFlight === 0) waves++;
      inFlight++;
      if (inFlight > maxConcurrent) maxConcurrent = inFlight;
      // Yield a microtask so concurrent Promise.all puts overlap in flight
      await Promise.resolve();
      try {
        return await base.put(key, value, options);
      } finally {
        inFlight--;
      }
    },
    delete: async (keys) => {
      deletes++;
      for (const k of Array.isArray(keys) ? keys : [keys]) deletedKeys.push(k);
      return base.delete(keys);
    },
  };

  return {
    bucket,
    putCalls: () => puts,
    putWaves: () => waves,
    maxConcurrentPuts: () => maxConcurrent,
    deleteCalls: () => deletes,
    deletedKeys,
    reset: () => {
      puts = 0;
      waves = 0;
      inFlight = 0;
      maxConcurrent = 0;
      deletes = 0;
      deletedKeys.length = 0;
    },
  };
}

/** Records one valid lap on RISE Motordrome Short (no sealed GLB required) */
function recordValidLap(driverName: string, driverCode: string): LapRecording {
  const track = getActiveTrackData();
  const car = new F1Physics2026(track);
  car.aiAutopilot = true;
  const physicsVersion = lapPhysicsVersion("lc26", "rwanda_official_short");
  const recorder = new LapRecorder({
    trackLengthM: track.totalLengthM,
    turns: [],
    trackId: "rwanda_official_short",
    vehicle: "lc26",
    driverName,
    driverCode,
  });
  let laps = 0;
  for (let f = 0; f < 60 * 600; f++) {
    const t = car.step(1 / 60, {});
    const done = recorder.update({
      telemetry: t,
      position: car.worldPosition,
      quaternion: car.worldQuaternion,
      conditions: {
        assists: "pro",
        compound: "medium",
        surface: "dry",
        realism: "full",
        physicsVersion,
        autopilot: false,
      },
      input: "wheel",
    });
    if (!done) continue;
    laps++;
    if (laps === 2) return done.recording;
  }
  throw new Error("Failed to record a valid lap");
}

function fasterCopy(base: LapRecording, deltaMs: number): LapRecording {
  const rec: LapRecording = JSON.parse(JSON.stringify(base));
  rec.lapTimeMs -= deltaMs;
  rec.sectorTimesMs = [rec.sectorTimesMs[0] - deltaMs, rec.sectorTimesMs[1], rec.sectorTimesMs[2]];
  rec.recordedAt += 1000;
  return rec;
}

const postJson = (url: string, body: unknown, ip = "203.0.113.10") =>
  new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });

async function main(): Promise<void> {
  const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
  const DAY = 86_400_000;

  // 1. 20-car race with 20 unproven finishers -------------------------------------------------------------------------
  {
    const base = fakeD1(FULL_SCHEMA);
    const idb = instrumentD1(base);
    const r2 = instrumentR2();
    const rows: OfficialResultRow[] = [];
    const entrants: Record<string, RaceEntrant> = {};

    // Put 5 of the 20 cars on player accounts so we verify account_keys.last_used_at refresh is folded into the final batch
    for (let i = 0; i < 20; i++) {
      const peer = `peer_${i + 1}`;
      const rawKey = `race-key-${String(i + 1).padStart(2, "0")}-${"x".repeat(32)}`;
      const keyHash = await sha256Hex(rawKey);
      if (i < 5) {
        await base
          .prepare("INSERT INTO account_keys (key_hash, account_id, added_at, last_used_at) VALUES (?, ?, ?, NULL)")
          .bind(keyHash, `acc_${i + 1}`, NOW - DAY)
          .run();
      }
      rows.push({
        peer,
        position: i + 1,
        timeS: 300 + i * 0.5,
        penaltyS: 0,
        laps: 5,
        bestLapMs: 60_000 + i * 100,
        dnf: false,
        grid: i + 1,
      });
      entrants[peer] = { name: `Driver ${i + 1}`, code: `D${String(i + 1).padStart(2, "0")}`, keyHash };
    }

    idb.reset();
    await storeRaceResult(
      idb.db,
      { id: "race-20-unproven", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 5, finishedMs: NOW },
      rows,
      entrants,
      r2.bucket,
    );
    const d1Trips = idb.roundTripsExcludingShared();
    const claimedCount = (await base.prepare("SELECT COUNT(*) AS n FROM drivers").first<{ n: number }>())?.n ?? 0;
    const creditedCount = (await base.prepare("SELECT COUNT(*) AS n FROM race_cars WHERE race_id = 'race-20-unproven' AND name_key IS NOT NULL").first<{ n: number }>())?.n ?? 0;
    const refreshedAccounts = (await base.prepare("SELECT COUNT(*) AS n FROM account_keys WHERE last_used_at = ?").bind(NOW).first<{ n: number }>())?.n ?? 0;
    check(
      "20-car unproven race: storeRaceResult completes in <= 4 D1 round-trips (excluding forgetSharedRow)",
      d1Trips <= 4 && claimedCount === 20 && creditedCount === 20 && refreshedAccounts === 5,
      `d1Trips=${d1Trips}, claimed=${claimedCount}, credited=${creditedCount}, refreshedAccounts=${refreshedAccounts}`,
    );

    // Deterministic tie-breaking: two unproven finishers under the same free name -> higher finisher wins
    const k1 = await sha256Hex(`tie-key-1-${"a".repeat(32)}`);
    const k2 = await sha256Hex(`tie-key-2-${"b".repeat(32)}`);
    await storeRaceResult(
      base,
      { id: "race-tie", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 3, finishedMs: NOW + 1000 },
      [
        { peer: "p2", position: 2, timeS: 201, penaltyS: 0, laps: 3, bestLapMs: 66_000, dnf: false, grid: 2 },
        { peer: "p1", position: 1, timeS: 200, penaltyS: 0, laps: 3, bestLapMs: 65_000, dnf: false, grid: 1 },
      ],
      { p1: { name: "TwinName", code: "TW1", keyHash: k1 }, p2: { name: "twinname", code: "TW2", keyHash: k2 } },
      r2.bucket,
    );
    const twinOwner = await base.prepare("SELECT key_hash FROM drivers WHERE name_key = 'twinname'").first<{ key_hash: string }>();
    const twinRows = (await base.prepare("SELECT position, name_key FROM race_cars WHERE race_id = 'race-tie' ORDER BY position").all<{ position: number; name_key: string | null }>()).results;
    check(
      "20-car race tie-breaking: higher-finishing unproven car wins free name deterministically",
      twinOwner?.key_hash === k1 && twinRows[0]?.name_key === "twinname" && twinRows[1]?.name_key === null,
      JSON.stringify(twinRows),
    );

    // Banned leader yields free name to next eligible finisher
    const kBanned = await sha256Hex(`ban-key-${"c".repeat(32)}`);
    const kClean = await sha256Hex(`clean-key-${"d".repeat(32)}`);
    await base.prepare("INSERT INTO driver_bans (name_key, key_hash, reason, banned_at) VALUES ('otherban', ?, 'x', 1)").bind(kBanned).run();
    await storeRaceResult(
      base,
      { id: "race-ban-yield", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 3, finishedMs: NOW + 2000 },
      [
        { peer: "pb", position: 1, timeS: 200, penaltyS: 0, laps: 3, bestLapMs: 65_000, dnf: false, grid: 1 },
        { peer: "pc", position: 2, timeS: 201, penaltyS: 0, laps: 3, bestLapMs: 66_000, dnf: false, grid: 2 },
      ],
      { pb: { name: "YieldName", code: "BAN", keyHash: kBanned }, pc: { name: "YieldName", code: "CLN", keyHash: kClean } },
      r2.bucket,
    );
    const yieldOwner = await base.prepare("SELECT key_hash FROM drivers WHERE name_key = 'yieldname'").first<{ key_hash: string }>();
    check("race claim: banned P1 key yields free name to eligible P2 finisher", yieldOwner?.key_hash === kClean);

    // Lapsed claim takeover deletes lapsed laps and R2 ghosts in batch
    const kOld = await sha256Hex(`old-key-${"e".repeat(32)}`);
    const kNew = await sha256Hex(`new-key-${"f".repeat(32)}`);
    await base.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('lapsedcar', ?, 1, ?)").bind(kOld, NOW - 200 * DAY).run();
    await base
      .prepare(
        "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES ('00000000-0000-4000-8000-000000000099', 'rwanda_official_short', 'lc26', 539, '', 'pro', 'full', 'dry', 'medium', 'lapsedcar', 'LapsedCar', 'LAP', 95000, 30000, 30000, 35000, 1, 1)",
      )
      .run();
    await r2.bucket.put("laps/00000000-0000-4000-8000-000000000099.json", "{}");
    r2.reset();
    await storeRaceResult(
      base,
      { id: "race-lapsed", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 3, finishedMs: NOW + 3000 },
      [{ peer: "pn", position: 1, timeS: 200, penaltyS: 0, laps: 3, bestLapMs: 65_000, dnf: false, grid: 1 }],
      { pn: { name: "LapsedCar", code: "NEW", keyHash: kNew } },
      r2.bucket,
    );
    const lapsedLapLeft = await base.prepare("SELECT id FROM laps WHERE name_key = 'lapsedcar'").first();
    check(
      "race claim: lapsed claim takeover removes old laps and R2 ghosts",
      lapsedLapLeft === null && r2.deletedKeys.includes("laps/00000000-0000-4000-8000-000000000099.json"),
      JSON.stringify(r2.deletedKeys),
    );

    // Pre-migration compatibility (without 0011_accounts.sql and 0012_driver_bans.sql)
    const oldDb = fakeD1(readMigrations(["0001_lap_boards.sql", "0002_race_results.sql"]));
    await storeRaceResult(
      oldDb,
      { id: "race-pre-0011", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 3, finishedMs: NOW },
      [{ peer: "p1", position: 1, timeS: 200, penaltyS: 0, laps: 3, bestLapMs: 65_000, dnf: false, grid: 1 }],
      { p1: { name: "OldSchema", code: "OLD", keyHash: k1 } },
    );
    const oldClaimed = await oldDb.prepare("SELECT key_hash FROM drivers WHERE name_key = 'oldschema'").first<{ key_hash: string }>();
    check("race claim: pre-0011/0012 schema claims names cleanly", oldClaimed?.key_hash === k1);

    // Fault tolerance: error inside claimRaceNames still stores races and race_cars
    const faultBase = fakeD1(FULL_SCHEMA);
    const origError = console.error;
    console.error = () => {};
    let faultBatches = 0;
    const faultDb: D1Database = {
      prepare: (sql) => faultBase.prepare(sql),
      batch: async (stmts) => {
        faultBatches++;
        // Batch 1 is provenNameKeysWithAccounts; batch 2 is claimRaceNames -> fail it to test fault tolerance
        if (faultBatches === 2) throw new Error("simulated D1 transient failure");
        return faultBase.batch(stmts);
      },
    };
    try {
      await storeRaceResult(
        faultDb,
        { id: "race-fault", week: "2026-W50", kind: "open", trackId: "rwanda_official_short", vehicle: "lc26", laps: 3, finishedMs: NOW },
        [{ peer: "pf", position: 1, timeS: 200, penaltyS: 0, laps: 3, bestLapMs: 65_000, dnf: false, grid: 1 }],
        { pf: { name: "FaultCar", code: "FLT", keyHash: k1 } },
      );
    } finally {
      console.error = origError;
    }
    const storedRace = await faultBase.prepare("SELECT id FROM races WHERE id = 'race-fault'").first<{ id: string }>();
    const storedCar = await faultBase.prepare("SELECT name_key FROM race_cars WHERE race_id = 'race-fault'").first<{ name_key: string | null }>();
    check(
      "race claim: DB error during claimRaceNames still stores races and race_cars",
      storedRace?.id === "race-fault" && storedCar?.name_key === null,
    );
  }

  // 2. Open-board and dual-board event lap uploads (`submitLap` / `takeLap`) ------------------------------------------
  {
    const base = fakeD1(FULL_SCHEMA);
    const idb = instrumentD1(base);
    const r2 = instrumentR2();
    let clock = NOW;
    const deps: BoardDeps = {
      db: idb.db,
      ghosts: r2.bucket,
      eventRule: () => null,
      now: () => clock,
    };

    const lap1 = recordValidLap("Speedy Driver", "SPD");
    const lap2 = fasterCopy(lap1, 500);
    const lap3 = fasterCopy(lap2, 500);
    const key = "driver-key-upload-benchmark-0123456789abcdef";

    // 2a. Open-board upload (new lap)
    idb.reset();
    r2.reset();
    const openNew = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: lap1, driverKey: key }));
    const openNewD1 = idb.roundTrips();
    const openNewR2Waves = r2.putWaves() + r2.deleteCalls();
    const openNewTotal = openNewD1 + openNewR2Waves;
    const openNewHasLapPostsDelete = idb.sqls.some((s) => /DELETE\s+FROM\s+lap_posts/i.test(s));
    check(
      "open-board new upload: <= 6 D1+R2 round-trips, zero lap_posts DELETE",
      openNew.status === 200 &&
        openNewD1 <= 5 &&
        r2.putCalls() === 1 &&
        r2.deleteCalls() === 0 &&
        openNewTotal <= 6 &&
        !openNewHasLapPostsDelete &&
        (openNew.body as { rank: number; total: number }).rank === 1 &&
        (openNew.body as { rank: number; total: number }).total === 1,
      `d1=${openNewD1}, r2PutWaves=${r2.putWaves()}, total=${openNewTotal}`,
    );

    // 2b. Open-board upload (faster lap replacing previous lap)
    idb.reset();
    r2.reset();
    clock += 10_000;
    const openReplace = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: lap2, driverKey: key }));
    const openRepD1 = idb.roundTrips();
    // Stale ghost delete runs in parallel with placesOf, so sequential round-trips = d1Calls + r2PutWaves
    const openRepSeq = openRepD1 + r2.putWaves();
    check(
      "open-board faster replacement: <= 6 sequential round-trips, single ghosts.delete",
      openReplace.status === 200 && openRepD1 <= 5 && r2.putCalls() === 1 && r2.deleteCalls() === 1 && openRepSeq <= 6 && r2.bucket.objects.size === 1,
      `d1=${openRepD1}, r2Puts=${r2.putCalls()}, r2Deletes=${r2.deleteCalls()}, seq=${openRepSeq}`,
    );

    // 2c. Dual-board event upload (new lap for a fresh driver on both open + event boards)
    const eventKey = "event-driver-key-benchmark-0123456789abcdef";
    const evLap1 = { ...lap1, driverName: "Event Racer", driverCode: "EVR" };
    const evLap2 = fasterCopy(evLap1, 400);
    idb.reset();
    r2.reset();
    const evNew = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: evLap1, driverKey: eventKey, event: "2026-W50" }));
    const evNewD1 = idb.roundTrips();
    const evNewSeq = evNewD1 + r2.putWaves();
    const evBody = evNew.body as { ok: boolean; rank: number; total: number; eventRank: number; eventTotal: number };
    check(
      "dual-board event new upload: <= 6 round-trips, 2 parallel R2 puts in 1 wave",
      evNew.status === 200 &&
        evNewD1 <= 5 &&
        r2.putCalls() === 2 &&
        r2.putWaves() === 1 &&
        r2.maxConcurrentPuts() === 2 &&
        r2.deleteCalls() === 0 &&
        evNewSeq <= 6 &&
        evBody.rank === 2 &&
        evBody.total === 2 &&
        evBody.eventRank === 1 &&
        evBody.eventTotal === 1,
      `d1=${evNewD1}, r2Puts=${r2.putCalls()}, r2Waves=${r2.putWaves()}, maxConcurrent=${r2.maxConcurrentPuts()}, seq=${evNewSeq}`,
    );

    // 2d. Dual-board event upload (faster lap replacing both open & event laps)
    idb.reset();
    r2.reset();
    clock += 10_000;
    const evReplace = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: evLap2, driverKey: eventKey, event: "2026-W50" }));
    const evRepD1 = idb.roundTrips();
    const evRepSeq = evRepD1 + r2.putWaves();
    check(
      "dual-board event replacement: <= 6 sequential round-trips, 1 ghosts.delete for both old ghosts",
      evReplace.status === 200 &&
        evRepD1 <= 5 &&
        r2.putCalls() === 2 &&
        r2.maxConcurrentPuts() === 2 &&
        r2.deleteCalls() === 1 &&
        r2.deletedKeys.length === 2 &&
        evRepSeq <= 6,
      `d1=${evRepD1}, r2Deletes=${r2.deleteCalls()}, deletedKeys=${r2.deletedKeys.length}, seq=${evRepSeq}`,
    );

    // 2e. Slower lap returns 409 notFaster with 0 R2 puts
    idb.reset();
    r2.reset();
    const slower = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: lap1, driverKey: key }));
    check(
      "slower lap: 409 notFaster with 0 R2 puts and <= 3 D1 round-trips",
      slower.status === 409 && (slower.body as { notFaster?: boolean }).notFaster === true && r2.putCalls() === 0 && idb.roundTrips() <= 3,
      `d1=${idb.roundTrips()}, r2Puts=${r2.putCalls()}`,
    );

    // 2f. POST /api/drivers/rename on first call of a new hour never runs DELETE FROM lap_posts
    idb.reset();
    clock += 3_600_000;
    const ren = await renameDriver(
      deps,
      postJson("https://librecorsa.test/api/drivers/rename", { from: "Speedy Driver", to: "Speedy Driver Two", driverKey: key }, "198.51.100.5"),
    );
    const renHasLapPostsDelete = idb.sqls.some((s) => /DELETE\s+FROM\s+lap_posts/i.test(s));
    check(
      "renameDriver: zero DELETE FROM lap_posts on request path",
      ren.status === 200 && !renHasLapPostsDelete,
      `status=${ren.status}`,
    );

    // 2g. Error status precedence: 429 before 413, 400, 409, 403
    const limitIp = "198.51.100.99";
    const hour = Math.floor(clock / 3_600_000);
    await base.prepare("INSERT INTO lap_posts (client_hash, hour, count) VALUES (?, ?, 30)").bind(await sha256Hex(limitIp), hour).run();
    const overBig = await submitLap(
      deps,
      new Request("https://librecorsa.test/api/laps", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": "9999999", "CF-Connecting-IP": limitIp },
        body: "{}",
      }),
    );
    check("precedence: 429 rate-limit fires before 413 body size check", overBig.status === 429, `status=${overBig.status}`);

    const taken = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: { ...lap3, driverName: "Event Racer" }, driverKey: key }));
    check("precedence: taken name returns 409 with taken: true", taken.status === 409 && (taken.body as { taken?: boolean }).taken === true);

    await base.prepare("INSERT INTO driver_bans (name_key, key_hash, reason, banned_at) VALUES ('bannedone', NULL, 'x', 1)").run();
    const banned = await submitLap(deps, postJson("https://librecorsa.test/api/laps", { rec: { ...lap3, driverName: "BannedOne" }, driverKey: key }));
    check("precedence: banned driver returns 403", banned.status === 403);

    // 2h. Pre-migration compatibility for submitLap (pre-0009 minimal schema, and pre-0017 without board_best)
    const minDeps: BoardDeps = {
      db: fakeD1(readMigrations(["0001_lap_boards.sql", "0007_lap_input.sql"])),
      ghosts: fakeR2(),
      eventRule: () => null,
      now: () => NOW,
    };
    const minAns = await submitLap(minDeps, postJson("https://librecorsa.test/api/laps", { rec: lap1, driverKey: key, event: "2026-W50" }));
    const minBody = minAns.body as { ok: boolean; rank: number; total: number; eventRank: number; eventTotal: number };
    check(
      "pre-migration submitLap (no has_setup/damage/accounts/bans/board_best): succeeds with open + event ranks",
      minAns.status === 200 && minBody.ok && minBody.rank === 1 && minBody.total === 1 && minBody.eventRank === 1 && minBody.eventTotal === 1,
      JSON.stringify(minAns),
    );
  }

  // 3. Migration 0026_lap_posts_hour_index.sql and handleScheduled ----------------------------------------------------
  {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(FULL_SCHEMA);
    const plan = (sqlite.prepare("EXPLAIN QUERY PLAN DELETE FROM lap_posts WHERE hour < ?").all(100) as { detail: string }[])
      .map((r) => r.detail)
      .join(" | ");
    check(
      "0026 plan: DELETE FROM lap_posts WHERE hour < ? uses lap_posts_hour index",
      /SEARCH lap_posts USING (?:COVERING )?INDEX lap_posts_hour/i.test(plan),
      plan,
    );

    // handleScheduled succeeds on empty lap_posts and prunes only expired rows on populated lap_posts
    const db = fakeD1(FULL_SCHEMA);
    const env = { BOARD_DB: db } as unknown as Env;
    let emptyOk = true;
    try {
      await handleScheduled(env, NOW);
    } catch {
      emptyOk = false;
    }
    const curHour = Math.floor(NOW / 3_600_000);
    await db
      .prepare("INSERT INTO lap_posts (client_hash, hour, count) VALUES ('old1', ?, 5), ('old2', ?, 2), ('prev', ?, 3), ('curr', ?, 1)")
      .bind(curHour - 10, curHour - 2, curHour - 1, curHour)
      .run();
    await handleScheduled(env, NOW);
    const kept = (await db.prepare("SELECT client_hash FROM lap_posts ORDER BY hour").all<{ client_hash: string }>()).results.map((r) => r.client_hash);
    check(
      "handleScheduled: prunes expired lap_posts rows without failing on empty table",
      emptyOk && kept.join(",") === "prev,curr",
      `emptyOk=${emptyOk}, kept=${kept.join(",")}`,
    );
  }

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} FAILURE(S)`}`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
