/**
 * Headless verification of Weekly Challenge Badges & Hall of Fame (issue #129):
 *   - Migration 0008 schema, constraints and uniqueness index
 *   - Hall of Fame ranking preserving both Physics V1 and V2 podiums, tie-breaking, archive persistence,
 *     in-progress week exclusion from medals/tally, and Most Decorated sorting
 *   - Batch badge aggregation (weekly medals, track_record on current official boards only, OG on Physics V1,
 *     manual Bulb with note, 64-name batch cap, and graceful pre-0008 fallback)
 *   - Driver rename moving awards cleanly
 *   - Admin awards endpoints (auth parity with /api/admin/*, grant/update/revoke, driver search, validation)
 *   - Client parsers, formatters and badge cache (src/lib/net/awards.ts)
 *   - The Creator badge: bound to CREATOR_KEY_HASH's driver key (follows a rename, not a lapsed name), never on a
 *     room's typed-in names
 *   - The GOAT badge (#181): the top of the Most decorated list, ties shared, finished weeks only, never by hand, and
 *     the same drivers the Hall of Fame card marks
 *
 *   npx tsx scripts/verify/verify-awards.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleApi, SHARED_ANSWER_S } from "../../cloudflare/api/index";
import { driverNameKey, renameDriver, type BoardDeps } from "../../cloudflare/api/board";
import {
  BADGE_TYPES as SERVER_BADGE_TYPES,
  checkAwardInput,
  hallOfFameEvents,
  invalidateAutoWeeklyAwardsForDriver,
  MANUAL_BADGE_TYPES as SERVER_MANUAL_BADGE_TYPES,
  MIN_RECORD_DRIVERS,
  parseBadgeNames,
  parseCreatorKeyHashes,
  physicsIdOf,
  rankPodiums,
  tallyMostDecorated,
  tallyRecordHolders,
  type AdminAward,
} from "../../cloudflare/api/awards";
import type { AdminAwardsBody } from "../../cloudflare/api/admin";
import {
  BADGE_TYPES,
  badgeDetail,
  badgeLabel,
  badgeQueryNames,
  fetchBadges,
  filterBadgesForContext,
  forgetBadges,
  groupBoardsByClass,
  groupBoardsByVehicle,
  hasSupporterBadge,
  MANUAL_BADGE_TYPES,
  MAX_BADGE_NAMES,
  parseBadges,
  parseHallOfFame,
  roomNameBadges,
  sortBadges,
  type DriverBadge,
  type HallOfFameAnswer,
  type HallOfFameEvent,
} from "../../src/lib/net/awards";
import { goatKeys } from "../../src/lib/net/goat";
import { challengeAt } from "../../src/lib/net/weekly-challenge";
import { boardPhysicsVersion, CIRCUIT_REVISION_STEP, currentBoardBase, lapPhysicsVersion, shippingLapPhysicsVersion } from "../../src/lib/sim/lap-types";
import type { D1Database, Env, RateLimit } from "../../cloudflare/api/types";
import type { VehicleModelId } from "../../src/types/f1";
import { fakeD1, fakeR2 } from "../lib/fake-cloudflare";
import { formatNameplateBadges, NameplateBadgeCache } from "../../src/lib/render/overhead-nameplates";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(68)} ${detail}`);
  if (!ok) failures.push(name);
};

const migrations = join(__dirname, "..", "..", "cloudflare", "migrations");
const sql = (...files: string[]) => files.map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");
const PRE_0008 = sql("0001_lap_boards.sql", "0002_race_results.sql", "0003_usage.sql", "0004_admin_numbers.sql", "0005_lc26.sql", "0006_lap_counts.sql", "0007_lap_input.sql");
const FULL = `${PRE_0008}\n${sql("0008_awards.sql")}`;

const KEY = "test-admin-secret-key-for-awards";
const NOW = Date.UTC(2026, 10, 25, 12); // Wednesday of 2026-W48
const CURRENT_WEEK = challengeAt(NOW).id; // 2026-W48

let seq = 0;
async function addLap(
  db: D1Database,
  o: {
    name: string;
    track: string;
    vehicle: VehicleModelId;
    physics: number;
    ms: number;
    event?: string;
    assists?: string;
    realism?: string;
    created?: number;
  },
) {
  seq++;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  await db
    .prepare(
      "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      o.track,
      o.vehicle,
      o.physics,
      o.event ?? "",
      o.assists ?? "pro",
      o.realism ?? "full",
      "dry",
      "soft",
      driverNameKey(o.name),
      o.name,
      o.name.slice(0, 3).toUpperCase(),
      o.ms,
      o.ms / 3,
      o.ms / 3,
      o.ms / 3,
      NOW,
      o.created ?? NOW + seq,
    )
    .run();
  return id;
}

async function addDriver(db: D1Database, name: string, keyHash = "hash") {
  await db
    .prepare("INSERT OR IGNORE INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES (?, ?, ?, ?)")
    .bind(driverNameKey(name), keyHash, NOW - 10_000, NOW)
    .run();
}

function apiCall(env: Env, path: string, opts: { method?: string; key?: string; body?: unknown; ip?: string } = {}) {
  const url = new URL(`https://librecorsa.org${path}`);
  const headers: Record<string, string> = {};
  if (opts.key !== undefined) headers.Authorization = `Bearer ${opts.key}`;
  if (opts.ip) headers["CF-Connecting-IP"] = opts.ip;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return handleApi(
    new Request(url, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    env,
    url,
  );
}

function limiter(max: number): RateLimit {
  const hits = new Map<string, number>();
  return {
    limit: async ({ key }) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return { success: n <= max };
    },
  };
}

async function main(): Promise<void> {
  // 1. Pure ranking & physics version mapping ------------------------------------------------------------------------
  check("physicsIdOf: maps V1, V2, LC26 offsets (current and prior) and restarted circuits", physicsIdOf(7) === "v1" && physicsIdOf(527) === "v1" && physicsIdOf(1007) === "v1" && physicsIdOf(8) === "v2" && physicsIdOf(528) === "v2" && physicsIdOf(538) === "v2" && physicsIdOf(2538) === "v2");
  check("physicsIdOf: the LC-LMDH's own offset is V2, its earlier V2 laps too", physicsIdOf(18) === "v2" && physicsIdOf(1018) === "v2" && physicsIdOf(8) === "v2" && physicsIdOf(17) === "r17");
  check("physicsIdOf: maps V3, its LC26 and LC-LMDH offsets and restarted circuits", physicsIdOf(9) === "v3" && physicsIdOf(539) === "v3" && physicsIdOf(19) === "v3" && physicsIdOf(1009) === "v3" && physicsIdOf(2539) === "v3" && physicsIdOf(529) === "r529");
  check("physicsIdOf: maps V4, its LC26 and LC-LMDH offsets and restarted circuits", physicsIdOf(10) === "v4" && physicsIdOf(540) === "v4" && physicsIdOf(20) === "v4" && physicsIdOf(1010) === "v4" && physicsIdOf(2540) === "v4" && physicsIdOf(530) === "r530");

  const ranked = rankPodiums(
    [
      // 2026-W46 Physics V1 (liana physics=7) with a tie on time and duplicate class entry for Alice
      { event: "2026-W46", physics: 7, track_id: "dunsfold", vehicle: "liana", name_key: "alice", driver_name: "Alice", lap_time_ms: 80_000, created_at: 200, id: "b" },
      { event: "2026-W46", physics: 7, track_id: "dunsfold", vehicle: "liana", name_key: "alice", driver_name: "Alice", lap_time_ms: 81_500, created_at: 150, id: "a" },
      { event: "2026-W46", physics: 7, track_id: "dunsfold", vehicle: "liana", name_key: "bob", driver_name: "Bob", lap_time_ms: 80_000, created_at: 100, id: "c" },
      { event: "2026-W46", physics: 7, track_id: "dunsfold", vehicle: "liana", name_key: "carol", driver_name: "Carol", lap_time_ms: 82_000, created_at: 100, id: "d" },
      { event: "2026-W46", physics: 7, track_id: "dunsfold", vehicle: "liana", name_key: "dave", driver_name: "Dave", lap_time_ms: 83_000, created_at: 100, id: "e" },
      // 2026-W46 Physics V2 (liana physics=8): distinct podium preserved alongside V1!
      { event: "2026-W46", physics: 8, track_id: "dunsfold", vehicle: "liana", name_key: "carol", driver_name: "Carol", lap_time_ms: 78_500, created_at: 300, id: "f" },
      { event: "2026-W46", physics: 8, track_id: "dunsfold", vehicle: "liana", name_key: "alice", driver_name: "Alice", lap_time_ms: 79_000, created_at: 300, id: "g" },
      // 2026-W47 Physics V2 with a circuit restart (1008 beats 8)
      { event: "2026-W47", physics: 8, track_id: "le_mans_82", vehicle: "lc-lmdh", name_key: "old", driver_name: "Old", lap_time_ms: 190_000, created_at: 100, id: "h" },
      { event: "2026-W47", physics: 8 + CIRCUIT_REVISION_STEP, track_id: "le_mans_82", vehicle: "lc-lmdh", name_key: "alice", driver_name: "Alice", lap_time_ms: 192_000, created_at: 400, id: "i" },
      // Current week (2026-W48) — in progress
      { event: CURRENT_WEEK, physics: 8, track_id: "spielberg", vehicle: "amg-gt3", name_key: "dave", driver_name: "Dave", lap_time_ms: 85_000, created_at: 500, id: "j" },
    ],
    NOW,
  );

  check("rankPodiums: preserves V1 and V2 for the same week, newest first", ranked.map((e) => `${e.event}:${e.physics}`).join(",") === `${CURRENT_WEEK}:v2,2026-W47:v2,2026-W46:v2,2026-W46:v1`, ranked.map((e) => `${e.event}:${e.physics}`).join(","));
  const w46v1 = ranked.find((e) => e.event === "2026-W46" && e.physics === "v1")!;
  check("rankPodiums: tie breaks by earlier created_at and deduplicates driver", w46v1.podium.map((p) => `${p.place}:${p.nameKey}`).join(",") === "1:bob,2:alice,3:carol", w46v1.podium.map((p) => `${p.place}:${p.nameKey}`).join(","));
  const w47v2 = ranked.find((e) => e.event === "2026-W47" && e.physics === "v2")!;
  check("rankPodiums: newer circuit revision wins within same named version", w47v2.podium.length === 1 && w47v2.podium[0].nameKey === "alice");
  check("rankPodiums: marks current week as current=true and finished weeks false", ranked[0].current === true && ranked.slice(1).every((e) => e.current === false));

  const tally = tallyMostDecorated(ranked);
  check("tallyMostDecorated: ignores current week and sorts gold > silver > bronze", tally.map((d) => `${d.nameKey}:${d.gold}-${d.silver}-${d.bronze}`).join(",") === "alice:1-2-0,carol:1-0-1,bob:1-0-0", tally.map((d) => `${d.nameKey}:${d.gold}-${d.silver}-${d.bronze}`).join(","));

  // A GT car's restart (src/lib/car-board-resets.ts) is still Physics V4: a week driven before it keeps its podium
  const gtWeek = (rows: readonly [string, number, number][]) =>
    rankPodiums(
      rows.map(([name, physics, ms]) => ({ event: "2026-W47", physics, track_id: "spielberg", vehicle: "amg-gt3", name_key: name, driver_name: name, lap_time_ms: ms, created_at: 1, id: name })),
      NOW,
    ).map((e) => `${e.physics}:${e.revision}:${e.podium.map((p) => p.nameKey).join("+")}`).join();
  check("rankPodiums: a GT week from before the new tyres keeps its V4 podium", gtWeek([["alice", 10, 85_000], ["bob", 10, 86_000]]) === "v4:10:alice+bob", gtWeek([["alice", 10, 85_000], ["bob", 10, 86_000]]));
  check("rankPodiums: a GT week driven on both has one V4 podium, the newer board's", gtWeek([["alice", 10, 85_000], ["carol", 20, 90_000]]) === "v4:20:carol", gtWeek([["alice", 10, 85_000], ["carol", 20, 90_000]]));

  // 2. Migration 0008 constraints ------------------------------------------------------------------------------------
  {
    const db = fakeD1(FULL);
    let badTypeRejected = false;
    try {
      await db.prepare("INSERT INTO driver_awards (name_key, badge_type, awarded_at) VALUES ('alice', 'invalid_badge', 1)").run();
    } catch {
      badTypeRejected = true;
    }
    check("migration 0008: rejects unknown badge_type via CHECK constraint", badTypeRejected);

    await db.prepare("INSERT INTO driver_awards (name_key, badge_type, event_id, physics, awarded_at) VALUES ('alice', 'weekly_gold', '2026-W46', 'v1', 1)").run();
    let dupRejected = false;
    try {
      await db.prepare("INSERT INTO driver_awards (name_key, badge_type, event_id, physics, awarded_at) VALUES ('alice', 'weekly_gold', '2026-W46', 'v1', 2)").run();
    } catch {
      dupRejected = true;
    }
    check("migration 0008: unique index prevents duplicate auto/manual awards", dupRejected);
  }

  // 3. End-to-end Hall of Fame, auto-archiving, and Badges API -------------------------------------------------------
  {
    const db = fakeD1(FULL);
    const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: KEY } as unknown as Env;

    for (const n of ["Alice", "Bob", "Carol", "Dave", "Eve"]) await addDriver(db, n);

    const v1Liana = boardPhysicsVersion(7, "liana");
    const v2Liana = boardPhysicsVersion(8, "liana");
    const v1Lc26 = boardPhysicsVersion(7, "lc26");
    const nowLc26 = lapPhysicsVersion("lc26", "sachsenring");
    const nowGt3 = lapPhysicsVersion("amg-gt3", "spielberg");

    // Completed week 2026-W46: both V1 and V2 podiums
    await addLap(db, { name: "Alice", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 80_000, event: "2026-W46" });
    await addLap(db, { name: "Bob", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 81_000, event: "2026-W46" });
    await addLap(db, { name: "Carol", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 82_000, event: "2026-W46" });
    await addLap(db, { name: "Dave", track: "dunsfold", vehicle: "liana", physics: v2Liana, ms: 79_000, event: "2026-W46" });
    await addLap(db, { name: "Alice", track: "dunsfold", vehicle: "liana", physics: v2Liana, ms: 79_500, event: "2026-W46" });

    // Current week (running at Date.now()): compute dynamically via challengeAt(Date.now())
    const liveWeek = challengeAt(Date.now()).id;
    await addLap(db, { name: "Eve", track: "spielberg", vehicle: "amg-gt3", physics: nowGt3, ms: 88_000, event: liveWeek });

    // Open boards: contested track records (requires MIN_RECORD_DRIVERS unique drivers) + OG
    // Alice holds P1 on sachsenring lc26 (current version, shipping engine) against 5 unique full-realism drivers -> earns track_record
    // Faster casual and standard laps on the same board must NOT steal the track_record or inflate driver counts!
    await addLap(db, { name: "CasualFast", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 58_000, realism: "casual" });
    await addLap(db, { name: "StandardFast", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 59_000, realism: "standard" });
    await addLap(db, { name: "Alice", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 62_000 });
    await addLap(db, { name: "Dave", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 63_000 });
    await addLap(db, { name: "Rival1", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 64_000 });
    await addLap(db, { name: "Rival2", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 65_000 });
    await addLap(db, { name: "Rival3", track: "sachsenring", vehicle: "lc26", physics: nowLc26, ms: 66_000 });
    // Under-populated board (4 unique full drivers + 2 casual drivers): must NOT grant track_record
    await addLap(db, { name: "Alice", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 80_000, assists: "pro" });
    await addLap(db, { name: "Alice", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 81_000, assists: "assisted" });
    await addLap(db, { name: "Dave", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 82_000 });
    await addLap(db, { name: "Rival1", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 83_000 });
    await addLap(db, { name: "Rival2", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 84_000 });
    await addLap(db, { name: "CasualExtra1", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 78_000, realism: "casual" });
    await addLap(db, { name: "CasualExtra2", track: "okayama", vehicle: "amg-gt3", physics: nowGt3, ms: 79_000, realism: "casual" });
    // Legacy classic LC26 engine (base revision without rigid-body offset) with 5 drivers: must NOT grant track_record
    const legacyLc26 = currentBoardBase("sachsenring");
    for (const [idx, driver] of ["Alice", "Dave", "Rival1", "Rival2", "Rival3"].entries()) {
      await addLap(db, { name: driver, track: "sachsenring", vehicle: "lc26", physics: legacyLc26, ms: 60_000 + idx * 1000 });
    }
    // Bob holds P1 on OLD V1 board (grants OG, NOT track_record)
    await addLap(db, { name: "Bob", track: "sachsenring", vehicle: "lc26", physics: v1Lc26, ms: 61_000 });
    // Eve holds P1 on a retired/unofficial track even with 5 drivers (NOT track_record)
    for (const [idx, driver] of ["Eve", "Dave", "Rival1", "Rival2", "Rival3"].entries()) {
      await addLap(db, { name: driver, track: "retired_fake_circuit", vehicle: "amg-gt3", physics: nowGt3, ms: 70_000 + idx * 1000 });
    }

    // First Hall of Fame read archives finished week 2026-W46 (both V1 and V2)
    const hofRes = await apiCall(env, "/api/hall-of-fame");
    const hofBody = (await hofRes.json()) as HallOfFameAnswer;
    check(
      "api: GET /api/hall-of-fame returns V1 & V2 podiums and contested recordHolders",
      hofRes.status === 200 &&
        hofRes.headers.get("Cache-Control") === `public, max-age=${SHARED_ANSWER_S.hallOfFame}` &&
        hofBody.ok &&
        hofBody.events.some((e) => e.event === "2026-W46" && e.physics === "v1" && e.podium.length === 3) &&
        hofBody.events.some((e) => e.event === "2026-W46" && e.physics === "v2" && e.podium.length === 2) &&
        hofBody.recordHolders.minDrivers === MIN_RECORD_DRIVERS &&
        hofBody.recordHolders.overall.length === 1 &&
        hofBody.recordHolders.overall[0].nameKey === "alice" &&
        hofBody.recordHolders.overall[0].count === 1 &&
        hofBody.recordHolders.byClass.f1?.[0]?.nameKey === "alice" &&
        hofBody.recordHolders.byClass.gt3 === undefined,
      JSON.stringify(hofBody.recordHolders),
    );

    const archivedCount = (await db.prepare("SELECT COUNT(*) AS n FROM driver_awards WHERE awarded_by = 'auto'").first<{ n: number }>())?.n ?? 0;
    check("hall-of-fame: auto-archives finished V1 + V2 podiums (5 rows), not current week", archivedCount === 5, `archived=${archivedCount}`);

    // Delete 2026-W46 laps and verify archived podiums survive!
    await db.prepare("DELETE FROM laps WHERE event = '2026-W46'").run();
    const hofAfterDelete = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
    const archivedAfter = (await db.prepare("SELECT COUNT(*) AS n FROM driver_awards WHERE awarded_by = 'auto'").first<{ n: number }>())?.n ?? 0;
    check(
      "hall-of-fame: archived V1 & V2 podiums persist after laps removed, no duplicates",
      archivedAfter === 5 &&
        hofAfterDelete.events.some((e) => e.event === "2026-W46" && e.physics === "v1" && e.podium[0].name === "Alice") &&
        hofAfterDelete.events.some((e) => e.event === "2026-W46" && e.physics === "v2" && e.podium[0].name === "Dave"),
    );

    // Grant Bulb badge via Admin API to Dave
    const grantRes = await apiCall(env, "/api/admin/awards", {
      method: "POST",
      key: KEY,
      body: { name: "Dave", note: "Suggested wet-weather spray fix" },
    });
    const grantBody = (await grantRes.json()) as { ok: boolean; award?: AdminAward };
    check("admin: POST /api/admin/awards defaults to bulb and saves note", grantRes.status === 200 && grantBody.ok && grantBody.award?.badge === "bulb" && grantBody.award.note === "Suggested wet-weather spray fix");

    // Batch GET /api/badges
    const badgesRes = await apiCall(env, "/api/badges?names=Alice,Bob,Carol,Dave,Eve");
    const badgesBody = (await badgesRes.json()) as { ok: boolean; badges: Record<string, DriverBadge[]> };
    const types = (k: string) => (badgesBody.badges[k] ?? []).map((b) => `${b.type}:${b.count}`).join(",");
    const aliceTr = badgesBody.badges.alice?.find((b) => b.type === "track_record");
    check(
      "badges: Alice has the GOAT (sole leader), weekly_gold (V1), weekly_silver (V2), and 1 contested track_record (excludes <5 drivers & legacy LC26)",
      badgesRes.status === 200 &&
        badgesRes.headers.get("Cache-Control") === `public, max-age=${SHARED_ANSWER_S.badges}` &&
        types("alice") === "goat:1,weekly_gold:1,weekly_silver:1,track_record:1" &&
        aliceTr?.boards?.length === 1 &&
        aliceTr.boards[0].trackId === "sachsenring" &&
        aliceTr.boards[0].vehicle === "lc26" &&
        aliceTr.boards[0].lapTimeMs === 62_000 &&
        aliceTr.boards[0].drivers === 5,
      JSON.stringify({ types: types("alice"), boards: aliceTr?.boards }),
    );
    check("badges: Bob has weekly_silver (V1) and og (V1 LC26 lap), not track_record", types("bob") === "weekly_silver:1,og:1", types("bob"));
    check("badges: Dave has weekly_gold (V2) and bulb with note, not og", types("dave") === "weekly_gold:1,bulb:1" && badgesBody.badges.dave.find((b) => b.type === "bulb")?.note === "Suggested wet-weather spray fix", types("dave"));
    check("badges: Eve (only current week + unofficial track) has no badges", (badgesBody.badges.eve ?? []).length === 0, types("eve"));

    // Batch cap (>64 names rejected)
    const tooMany = Array.from({ length: MAX_BADGE_NAMES + 1 }, (_, i) => `Driver${i}`).join(",");
    const capRes = await apiCall(env, `/api/badges?names=${tooMany}`);
    check("badges: rejects >64 unique names with 400", capRes.status === 400);

    // Driver rename moves driver_awards cleanly
    const driverKey = "a".repeat(40);
    await db.prepare("DELETE FROM drivers WHERE name_key = 'dave'").run();
    const keyHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(driverKey))), (b) => b.toString(16).padStart(2, "0")).join("");
    await addDriver(db, "Dave", keyHash);
    const boardDeps: BoardDeps = { db, ghosts: fakeR2(), eventRule: () => null, now: () => NOW };
    const ren = await renameDriver(
      boardDeps,
      new Request("https://librecorsa.org/api/drivers/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: "Dave", to: "David", driverKey }),
      }),
    );
    const renamedBadges = (await (await apiCall(env, "/api/badges?names=Dave,David")).json()) as { ok: boolean; badges: Record<string, DriverBadge[]> };
    check(
      "rename: moves manual bulb and archived medals to new name",
      ren.status === 200 &&
        (renamedBadges.badges.dave ?? []).length === 0 &&
        (renamedBadges.badges.david ?? []).map((b) => b.type).join(",") === "weekly_gold,bulb",
      (renamedBadges.badges.david ?? []).map((b) => b.type).join(","),
    );
  }

  // 4. Admin validation, auth parity, search, update, and revoke -----------------------------------------------------
  {
    const db = fakeD1(FULL);
    const limit = limiter(10);
    const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: KEY, ADMIN_LIMIT: limit } as unknown as Env;
    await addDriver(db, "Max_Test%1");
    await addDriver(db, "Maxine");

    // Auth guard: wrong key or missing key on GET/POST/DELETE returns plain 404
    const unauthGet = await apiCall(env, "/api/admin/awards", { ip: "1.1.1.1" });
    const unauthPost = await apiCall(env, "/api/admin/awards", { method: "POST", key: "wrong", body: { name: "Maxine" }, ip: "1.1.1.1" });
    const unauthDel = await apiCall(env, "/api/admin/awards/1", { method: "DELETE", key: "wrong", ip: "1.1.1.1" });
    check("admin awards: unauthorized GET/POST/DELETE return 404", unauthGet.status === 404 && unauthPost.status === 404 && unauthDel.status === 404);

    // Input validation unit checks
    check("checkAwardInput: rejects weekly_gold manual grant", !checkAwardInput({ name: "Alice", badge: "weekly_gold" }).ok);
    check("checkAwardInput: rejects empty name and comma in name", !checkAwardInput({ name: "   " }).ok && !checkAwardInput({ name: "a,b" }).ok);
    check("checkAwardInput: accepts name_key & badge_type aliases and cleans control chars", (() => {
      const r = checkAwardInput({ name_key: "Maxine", badge_type: "bulb", note: "Great\nidea\t!" });
      return r.ok && r.award.nameKey === "maxine" && r.award.badge === "bulb" && r.award.note === "Great idea !";
    })());

    // Grant, update note, search with LIKE wildcard escaping, revoke
    const g1 = (await (await apiCall(env, "/api/admin/awards", { method: "POST", key: KEY, body: { name: "Maxine", note: "First note" }, ip: "2.2.2.2" })).json()) as { ok: boolean; award: AdminAward };
    const g2 = (await (await apiCall(env, "/api/admin/awards", { method: "POST", key: KEY, body: { name: "Maxine", note: "Updated note" }, ip: "2.2.2.2" })).json()) as { ok: boolean; award: AdminAward };
    check("admin awards: re-granting updates note on same row without duplicating", g1.ok && g2.ok && g1.award.id === g2.award.id && g2.award.note === "Updated note");

    const listSearch = (await (await apiCall(env, "/api/admin/awards?q=%251", { key: KEY, ip: "2.2.2.2" })).json()) as AdminAwardsBody;
    check(
      "admin awards: GET ?q= escapes LIKE wildcards and lists manual awards",
      listSearch.ok && listSearch.ready && listSearch.awards.length === 1 && listSearch.drivers.length === 1 && listSearch.drivers[0].nameKey === "max_test%1",
      JSON.stringify(listSearch.drivers),
    );

    const delOk = await apiCall(env, `/api/admin/awards/${g1.award.id}`, { method: "DELETE", key: KEY, ip: "2.2.2.2" });
    const delAgain = await apiCall(env, `/api/admin/awards/${g1.award.id}`, { method: "DELETE", key: KEY, ip: "2.2.2.2" });
    check("admin awards: DELETE revokes award (200) and second delete returns 404", delOk.status === 200 && delAgain.status === 404);
  }

  // 5. Pre-migration 0008 graceful fallback --------------------------------------------------------------------------
  {
    const db = fakeD1(PRE_0008);
    const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: KEY } as unknown as Env;
    await addLap(db, { name: "Alice", track: "dunsfold", vehicle: "liana", physics: 7, ms: 80_000, event: "2026-W46" });
    const hof = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
    const badges = (await (await apiCall(env, "/api/badges?names=Alice")).json()) as { ok: boolean; badges: Record<string, DriverBadge[]> };
    const adm = (await (await apiCall(env, "/api/admin/awards", { key: KEY })).json()) as AdminAwardsBody;
    check(
      "pre-0008 fallback: hall-of-fame, badges and admin awards still answer cleanly",
      hof.ok && hof.events.length === 1 && badges.ok && badges.badges.alice.some((b) => b.type === "weekly_gold") && adm.ok && adm.ready === false,
    );
  }

  // 6. Client helpers & cache (src/lib/net/awards.ts) ----------------------------------------------------------------
  {
    check("client: badgeQueryNames deduplicates and drops commas", badgeQueryNames([" Alice ", "alice", "Bad,Name", "Bob"]).join(",") === "alice,bob");
    check("client: parseHallOfFame and parseBadges drop malformed items", parseHallOfFame({ ok: true, current: "2026-W48", events: [{ event: "bad", physics: "v1", podium: [] }], mostDecorated: [] })?.events.length === 0 && parseBadges({ ok: true, badges: { alice: [{ type: "bulb", count: 1, note: "Hi" }, { type: "nope", count: 1 }] } })?.alice.length === 1);

    forgetBadges();
    let calls = 0;
    const mockFetch = async (url: string) => {
      calls++;
      if (!url.includes("alice%2Cbob")) throw new Error(`Expected sorted query, got ${url}`);
      return { status: 200, body: { ok: true, badges: { alice: [{ type: "og", count: 1 }], bob: [] } } };
    };
    const first = await fetchBadges(["Bob", "Alice"], { nowMs: 1000, fetchJson: mockFetch });
    const second = await fetchBadges(["alice", "bob"], { nowMs: 2000, fetchJson: mockFetch });
    check("client: fetchBadges caches hits and sorts query keys", calls === 1 && first.alice?.[0]?.type === "og" && second.alice?.[0]?.type === "og" && second.bob === undefined);

    // Client context-aware filtering, class grouping, richer badgeDetail and recordHolders parsing
    {
      const multiBadges: DriverBadge[] = [
        { type: "weekly_gold", count: 1 },
        {
          type: "track_record",
          count: 3,
          boards: [
            { trackId: "norisring", vehicle: "lc26", lapTimeMs: 44_800, drivers: 65 },
            { trackId: "okayama", vehicle: "lc26", lapTimeMs: 70_100, drivers: 39 },
            { trackId: "spielberg", vehicle: "amg-gt3", lapTimeMs: 88_200, drivers: 18 },
          ],
        },
        { type: "og", count: 1 },
      ];
      const byClass = groupBoardsByClass(multiBadges[1].boards);
      const byVehicle = groupBoardsByVehicle(multiBadges[1].boards);
      const onlyGt3 = filterBadgesForContext(multiBadges, { scope: "vehicle", vehicle: "amg-gt3" });
      const onlyRoad = filterBadgesForContext(multiBadges, { scope: "class", classId: "road" });
      const onlyF1Class = filterBadgesForContext(multiBadges, { scope: "class", classId: "f1" });
      check(
        "client: groupBoardsByClass/Vehicle and filterBadgesForContext scope FL to active car/class",
        byClass.map((g) => `${g.classId}:${g.count}`).join(",") === "f1:2,gt3:1" &&
          byVehicle.map((g) => `${g.vehicle}:${g.count}`).join(",") === "lc26:2,amg-gt3:1" &&
          onlyGt3.find((b) => b.type === "track_record")?.count === 1 &&
          onlyGt3.find((b) => b.type === "track_record")?.boards?.[0]?.vehicle === "amg-gt3" &&
          onlyRoad.some((b) => b.type === "weekly_gold") &&
          !onlyRoad.some((b) => b.type === "track_record") &&
          onlyF1Class.find((b) => b.type === "track_record")?.count === 2 &&
          badgeDetail(multiBadges[1]).includes("Proto 26 ×2") &&
          badgeDetail(multiBadges[1]).includes("GT3 ×1"),
        JSON.stringify({ byClass: byClass.map((g) => `${g.classId}:${g.count}`), detail: badgeDetail(multiBadges[1]) }),
      );

      // Pure tallyRecordHolders ranks by count, then competition score (total drivers beaten), and separates classes
      const tallied = tallyRecordHolders([
        { track_id: "norisring", vehicle: "lc26", physics: shippingLapPhysicsVersion("lc26", "norisring"), name_key: "alpha", driver_name: "Alpha", lap_time_ms: 45_000, drivers: 60 },
        { track_id: "dunsfold", vehicle: "lc26", physics: shippingLapPhysicsVersion("lc26", "dunsfold"), name_key: "beta", driver_name: "Beta", lap_time_ms: 60_000, drivers: 12 },
        { track_id: "spielberg", vehicle: "amg-gt3", physics: shippingLapPhysicsVersion("amg-gt3", "spielberg"), name_key: "beta", driver_name: "Beta", lap_time_ms: 88_000, drivers: 20 },
        { track_id: "okayama", vehicle: "amg-gt3", physics: shippingLapPhysicsVersion("amg-gt3", "okayama"), name_key: "gamma", driver_name: "Gamma", lap_time_ms: 89_000, drivers: 4 }, // under minDrivers
      ]);
      check(
        "tallyRecordHolders: ranks overall and per-class with competition-score tie-break",
        tallied.overall.map((h) => `${h.nameKey}:${h.count}`).join(",") === "beta:2,alpha:1" &&
          tallied.byClass.f1?.map((h) => `${h.nameKey}:${h.count}`).join(",") === "alpha:1,beta:1" &&
          tallied.byClass.gt3?.map((h) => `${h.nameKey}:${h.count}`).join(",") === "beta:1",
        JSON.stringify(tallied),
      );

      // The LC-LMDH and the R8 Hypercar hold Hypercar records, the MTR 496R a prototype one: a car's records follow its
      // class as the Worker reads it now, with nothing stored per class
      const split = tallyRecordHolders([
        { track_id: "spielberg", vehicle: "lc-lmdh", physics: shippingLapPhysicsVersion("lc-lmdh", "spielberg"), name_key: "delta", driver_name: "Delta", lap_time_ms: 84_000, drivers: 9 },
        { track_id: "sebring", vehicle: "audi-r8-hit", physics: shippingLapPhysicsVersion("audi-r8-hit", "sebring"), name_key: "delta", driver_name: "Delta", lap_time_ms: 111_000, drivers: 6 },
        { track_id: "valencia", vehicle: "mtr-496r", physics: shippingLapPhysicsVersion("mtr-496r", "valencia"), name_key: "eps", driver_name: "Eps", lap_time_ms: 122_000, drivers: 7 },
      ]);
      const splitGroups = groupBoardsByClass(split.byClass.hypercar?.[0]?.boards.concat(split.byClass.proto?.[0]?.boards ?? []));
      check(
        "tallyRecordHolders and groupBoardsByClass: LC-LMDH and R8 Hypercar records are Hypercar ones, the MTR 496R's a prototype one",
        split.byClass.hypercar?.map((h) => `${h.nameKey}:${h.count}`).join(",") === "delta:2" &&
          split.byClass.proto?.map((h) => `${h.nameKey}:${h.count}`).join(",") === "eps:1" &&
          splitGroups.map((g) => `${g.classId}:${g.count}`).join(",") === "hypercar:2,proto:1",
        JSON.stringify({ hypercar: split.byClass.hypercar, proto: split.byClass.proto }),
      );

      const parsedHof = parseHallOfFame({
        ok: true,
        current: "2026-W48",
        events: [],
        mostDecorated: [],
        recordHolders: tallied,
      });
      check(
        "client: parseHallOfFame preserves recordHolders overall & byClass and lapTimeMs/drivers",
        parsedHof !== null &&
          parsedHof.recordHolders.minDrivers === MIN_RECORD_DRIVERS &&
          parsedHof.recordHolders.overall[0]?.boards[0]?.drivers === 20 &&
          parsedHof.recordHolders.byClass.f1?.[0]?.name === "Alpha",
      );
    }

    forgetBadges();
    const offline = await fetchBadges(["Alice"], { nowMs: 1000, fetchJson: async () => null });
    check("client: fetchBadges returns empty map gracefully when offline", Object.keys(offline).length === 0);
  }

  // 7. Admin lap deletion / driver clear refreshes archived auto weekly awards, plus /api/badges canonicalization & rate limit
  {
    const db = fakeD1(FULL);
    const ghosts = fakeR2();
    const badgeLim = limiter(2);
    const env = {
      ONLINE_BOARD: "on",
      BOARD_DB: db,
      GHOSTS: ghosts,
      ADMIN_KEY: KEY,
      BADGES_LIMIT: badgeLim,
    } as unknown as Env;

    const v1Liana = boardPhysicsVersion(7, "liana");
    const v2Liana = boardPhysicsVersion(8, "liana");
    const cheatLapId = await addLap(db, { name: "Cheater", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 50_000, event: "2026-W46" });
    await ghosts.put(`laps/${cheatLapId}.json`, "{}");
    await addLap(db, { name: "Alice", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 80_000, event: "2026-W46" });
    await addLap(db, { name: "Bob", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 81_000, event: "2026-W46" });
    await addLap(db, { name: "Carol", track: "dunsfold", vehicle: "liana", physics: v1Liana, ms: 82_000, event: "2026-W46" });
    await addLap(db, { name: "Dave", track: "dunsfold", vehicle: "liana", physics: v2Liana, ms: 79_000, event: "2026-W46" });

    // Archive 2026-W46 (V1 has Cheater P1, Alice P2, Bob P3; V2 has Dave P1) and give Alice a manual bulb award
    await apiCall(env, "/api/hall-of-fame");
    await apiCall(env, "/api/admin/awards", { method: "POST", key: KEY, body: { name: "Alice", note: "Keep manual award" } });

    // Unauthorized DELETE returns 404 parity
    const unauthLapDel = await apiCall(env, `/api/admin/laps/${cheatLapId}`, { method: "DELETE", key: "wrong" });
    const unauthDriverDel = await apiCall(env, "/api/admin/drivers/Cheater/laps", { method: "DELETE" });
    check("admin lap/driver delete: unauthorized requests return 404", unauthLapDel.status === 404 && unauthDriverDel.status === 404);

    // Admin deletes the fraudulent P1 lap -> auto rows for 2026-W46:v1 invalidated, ghost removed, V2 & manual bulb untouched
    const delLapRes = await apiCall(env, `/api/admin/laps/${cheatLapId}`, { method: "DELETE", key: KEY });
    const hofAfterCheat = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
    const v1After = hofAfterCheat.events.find((e) => e.event === "2026-W46" && e.physics === "v1");
    const v2After = hofAfterCheat.events.find((e) => e.event === "2026-W46" && e.physics === "v2");
    check(
      "admin lap delete: refreshes archived weekly auto awards and promotes clean podium",
      delLapRes.status === 200 &&
        !ghosts.objects.has(`laps/${cheatLapId}.json`) &&
        v1After?.podium.map((p) => `${p.place}:${p.nameKey}`).join(",") === "1:alice,2:bob,3:carol" &&
        v2After?.podium[0]?.nameKey === "dave",
      v1After?.podium.map((p) => `${p.place}:${p.nameKey}`).join(","),
    );

    // Admin clears Alice's laps -> V1 podium refreshes again (Bob P1, Carol P2) while Alice's manual bulb award stays
    const clearAliceRes = await apiCall(env, "/api/admin/drivers/Alice/laps", { method: "DELETE", key: KEY });
    const hofAfterClear = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
    const v1Cleared = hofAfterClear.events.find((e) => e.event === "2026-W46" && e.physics === "v1");
    check(
      "admin driver clear: deletes driver laps and refreshes affected archived weekly podiums",
      clearAliceRes.status === 200 && v1Cleared?.podium.map((p) => `${p.place}:${p.nameKey}`).join(",") === "1:bob,2:carol",
      v1Cleared?.podium.map((p) => `${p.place}:${p.nameKey}`).join(","),
    );

    // Canonicalization & deduplication of names= on /api/badges + rate limiting
    check(
      "parseBadgeNames: canonicalizes, deduplicates and sorts name keys",
      parseBadgeNames("Carol, bob, BOB , Alice")?.join(",") === "alice,bob,carol",
    );
    const b1 = await apiCall(env, "/api/badges?names=Bob,alice,ALICE,Bob", { ip: "9.9.9.1" });
    const b2 = await apiCall(env, "/api/badges?names=alice,bob", { ip: "9.9.9.1" });
    const b3 = await apiCall(env, "/api/badges?names=alice,bob", { ip: "9.9.9.1" });
    const b1Text = await b1.text();
    const b2Text = await b2.text();
    check(
      "badges: unordered/duplicate names produce identical canonical JSON and enforce BADGES_LIMIT (429 no-store)",
      b1.status === 200 &&
        b2.status === 200 &&
        b1Text === b2Text &&
        b1Text.includes('"bulb"') &&
        b3.status === 429 &&
        b3.headers.get("Cache-Control") === "no-store",
      `statuses=${b1.status},${b2.status},${b3.status}`,
    );

    // /api/badges never falls back to BOARD_LIMIT (a read must never consume the lap-upload budget)
    let boardLimitHits = 0;
    const countedBoardLimit: RateLimit = {
      async limit() {
        boardLimitHits++;
        return { success: false };
      },
    };
    const noBadgesLimitEnv = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: ghosts, BOARD_LIMIT: countedBoardLimit } as unknown as Env;
    const nb1 = await apiCall(noBadgesLimitEnv, "/api/badges?names=bob", { ip: "9.9.9.2" });
    check("badges: never consumes BOARD_LIMIT when BADGES_LIMIT is unbound", nb1.status === 200 && boardLimitHits === 0);

    // Client fetchBadges backs off for 60s after a 429 response instead of hammering /api/badges
    {
      forgetBadges();
      let calls = 0;
      const hit429 = async () => {
        calls++;
        return { status: 429, body: { ok: false, error: "Too many badge requests" } };
      };
      await fetchBadges(["Bob"], { nowMs: 1_000_000, fetchJson: hit429 });
      await fetchBadges(["Bob"], { nowMs: 1_030_000, fetchJson: hit429 });
      await fetchBadges(["Bob"], { nowMs: 1_061_000, fetchJson: hit429 });
      check("client: fetchBadges backs off for 60s on 429 before retrying", calls === 2, `calls=${calls}`);
    }

    // Schema partial unique index prevents duplicate auto podium rows for the same (event_id, physics, badge_type)
    {
      let dupAutoRejected = false;
      try {
        await db
          .prepare(
            "INSERT INTO driver_awards (name_key, badge_type, event_id, physics, note, awarded_at, awarded_by, driver_name, track_id, vehicle, lap_time_ms) VALUES ('impostor', 'weekly_gold', '2026-W46', 'v1', '', 999999, 'auto', 'Impostor', 'rwanda_official', 'lc26', 60000)",
          )
          .run();
      } catch {
        dupAutoRejected = true;
      }
      check("migration 0008: partial unique index rejects duplicate auto gold for same week & physics", dupAutoRejected);
    }

    // Stale-reader race: reader 1 reads pre-delete laps, admin deletes P1 lap and invalidates archive,
    // then reader 1 writes its archive — atomic INSERT ... SELECT must archive the clean post-delete podium with 3 rows
    {
      const raceDb = fakeD1(FULL);
      const raceEvent = "2026-W45";
      const racePhys = lapPhysicsVersion("lc26", "rwanda_official");
      const cheatId = await addLap(raceDb, { name: "Cheater", track: "rwanda_official", vehicle: "lc26", physics: racePhys, ms: 61_000, event: raceEvent, created: 1 });
      await addLap(raceDb, { name: "Alice", track: "rwanda_official", vehicle: "lc26", physics: racePhys, ms: 70_000, event: raceEvent, created: 2 });
      await addLap(raceDb, { name: "Bob", track: "rwanda_official", vehicle: "lc26", physics: racePhys, ms: 71_000, event: raceEvent, created: 3 });
      await addLap(raceDb, { name: "Carol", track: "rwanda_official", vehicle: "lc26", physics: racePhys, ms: 72_000, event: raceEvent, created: 4 });
      let releaseReader!: () => void;
      let readerPaused!: () => void;
      const paused = new Promise<void>((r) => {
        readerPaused = r;
      });
      const gate = new Promise<void>((r) => {
        releaseReader = r;
      });
      let gatedOnce = false;
      const gatedDb: D1Database = {
        prepare(sqlText: string) {
          const stmt = raceDb.prepare(sqlText);
          if (!gatedOnce && sqlText.includes("INSERT INTO driver_awards")) {
            gatedOnce = true;
            return {
              bind(...values: unknown[]) {
                const bound = stmt.bind(...values);
                return {
                  ...bound,
                  async run() {
                    readerPaused();
                    await gate;
                    return bound.run();
                  },
                };
              },
              first: stmt.first.bind(stmt),
              all: stmt.all.bind(stmt),
              run: stmt.run.bind(stmt),
            };
          }
          return stmt;
        },
        batch: raceDb.batch.bind(raceDb),
      };
      const staleReader = hallOfFameEvents(gatedDb, NOW);
      await paused;
      // Admin deletes Cheater's lap before staleReader's archive INSERT executes
      await raceDb.prepare("DELETE FROM laps WHERE id = ?").bind(cheatId).run();
      await raceDb.prepare("DELETE FROM driver_awards WHERE awarded_by = 'auto' AND event_id = ?").bind(raceEvent).run();
      releaseReader();
      // Second concurrent reader runs alongside
      await Promise.all([staleReader, hallOfFameEvents(raceDb, NOW)]);
      const rows = (
        await raceDb
          .prepare("SELECT badge_type, name_key FROM driver_awards WHERE event_id = ? AND awarded_by = 'auto' ORDER BY id")
          .bind(raceEvent)
          .all<{ badge_type: string; name_key: string }>()
      ).results;
      const summary = rows.map((r: { badge_type: string; name_key: string }) => `${r.badge_type}:${r.name_key}`).join(",");
      check(
        "archive race: stale reader after admin delete archives clean post-delete podium with 3 rows",
        rows.length === 3 && summary === "weekly_gold:alice,weekly_silver:bob,weekly_bronze:carol",
        summary,
      );
    }

    // 8. Admin lap deletion preserves archived medals of other drivers whose laps were already purged
    {
      const keepDb = fakeD1(FULL);
      const keepEnv = { ONLINE_BOARD: "on", BOARD_DB: keepDb, GHOSTS: fakeR2(), ADMIN_KEY: KEY } as unknown as Env;
      const v1 = boardPhysicsVersion(7, "liana");
      const cheatId = await addLap(keepDb, { name: "Cheater", track: "dunsfold", vehicle: "liana", physics: v1, ms: 50_000, event: "2026-W45" });
      await addLap(keepDb, { name: "LapsedAlice", track: "dunsfold", vehicle: "liana", physics: v1, ms: 80_000, event: "2026-W45" });
      await addLap(keepDb, { name: "Bob", track: "dunsfold", vehicle: "liana", physics: v1, ms: 81_000, event: "2026-W45" });
      await addLap(keepDb, { name: "Carol", track: "dunsfold", vehicle: "liana", physics: v1, ms: 82_000, event: "2026-W45" });
      // Archive the week, then purge LapsedAlice's laps (as happens when a 6-month claim lapses)
      await apiCall(keepEnv, "/api/hall-of-fame");
      await keepDb.prepare("DELETE FROM laps WHERE name_key = 'lapsedalice'").run();
      // Admin deletes Cheater's P1 lap: LapsedAlice keeps her medal and moves to P1, Bob to P2, Carol to P3
      const del = await apiCall(keepEnv, `/api/admin/laps/${cheatId}`, { method: "DELETE", key: KEY });
      const hof = (await (await apiCall(keepEnv, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
      const w45 = hof.events.find((e) => e.event === "2026-W45" && e.physics === "v1");
      const podium = w45?.podium.map((p) => `${p.place}:${p.nameKey}`).join(",") ?? "";
      check(
        "admin lap delete: preserves archived medals of other drivers whose laps are gone",
        del.status === 200 && podium === "1:lapsedalice,2:bob,3:carol",
        podium,
      );

      // Even if a kept archived medal has lap_time_ms = NULL, it keeps its podium place ahead of slower laps
      await keepDb
        .prepare("UPDATE driver_awards SET lap_time_ms = NULL WHERE event_id = '2026-W45' AND name_key = 'lapsedalice'")
        .run();
      await addLap(keepDb, { name: "Dave", track: "dunsfold", vehicle: "liana", physics: v1, ms: 85_000, event: "2026-W45" });
      // Calling invalidateAutoWeeklyAwardsForDriver directly removes Bob even while Bob's lap is still in `laps`
      await invalidateAutoWeeklyAwardsForDriver(keepDb, "Bob");
      const hofAfterDriverInvalidate = (await (await apiCall(keepEnv, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
      const w45After = hofAfterDriverInvalidate.events.find((e) => e.event === "2026-W45" && e.physics === "v1");
      const podiumAfter = w45After?.podium.map((p) => `${p.place}:${p.nameKey}`).join(",") ?? "";
      check(
        "driver award invalidation excludes removed driver from laps and preserves null-time archived medals",
        podiumAfter === "1:lapsedalice,2:carol,3:dave",
        podiumAfter,
      );
    }

    // 9. Prototype-key driver names ("constructor", "toString") do not crash server or client badge lookups
    {
      const protoDb = fakeD1(FULL);
      const protoEnv = { ONLINE_BOARD: "on", BOARD_DB: protoDb, GHOSTS: fakeR2(), ADMIN_KEY: KEY } as unknown as Env;
      await apiCall(protoEnv, "/api/admin/awards", { method: "POST", key: KEY, body: { name: "Constructor", note: "Proto test" } });
      const res = await apiCall(protoEnv, "/api/badges?names=Constructor,toString");
      const body = (await res.json()) as { ok: boolean; badges: Record<string, DriverBadge[]> };
      forgetBadges();
      const clientMap = await fetchBadges(["Constructor", "toString", "valueOf"], {
        nowMs: 1000,
        fetchJson: async () => ({ status: 200, body: { ok: true, badges: {} } }),
      });
      check(
        "badges: driver names matching Object.prototype keys work on server and client",
        res.status === 200 &&
          body.ok &&
          Array.isArray(body.badges.constructor) &&
          body.badges.constructor[0]?.type === "bulb" &&
          clientMap.constructor === undefined &&
          clientMap.tostring === undefined,
        JSON.stringify({ server: body.badges.constructor, clientKeys: Object.keys(clientMap) }),
      );
    }
  }

  // 8. The Creator badge: the maker's driver key, never the bare name ------------------------------------------------
  {
    const sha = async (text: string) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
    const makerKey = "m".repeat(40);
    const makerHash = await sha(makerKey);
    const otherHash = await sha("x".repeat(40));
    const db = fakeD1(FULL);
    const base = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2() };
    // Upper case, spaces and a stray entry in the setting are forgiven
    const env = { ...base, CREATOR_KEY_HASH: ` ${makerHash.toUpperCase()} , not-a-hash` } as unknown as Env;
    const unset = base as unknown as Env;
    const read = async (e: Env, names: string) =>
      ((await (await apiCall(e, `/api/badges?names=${names}`)).json()) as { ok: boolean; badges: Record<string, DriverBadge[]> }).badges;
    const types = (list: DriverBadge[] | undefined) => (list ?? []).map((b) => `${b.type}:${b.count}`).join(",");

    check(
      "creator: parseCreatorKeyHashes keeps 64-hex hashes once, lower case",
      parseCreatorKeyHashes(`${makerHash.toUpperCase()}, ${makerHash},abc,`).join(",") === makerHash &&
        parseCreatorKeyHashes(undefined).length === 0 &&
        parseCreatorKeyHashes("").length === 0,
    );

    await addDriver(db, "KhazP", makerHash);
    await addDriver(db, "Impostor", otherHash);
    await addLap(db, { name: "KhazP", track: "sachsenring", vehicle: "lc26", physics: boardPhysicsVersion(7, "lc26"), ms: 61_000 });
    const held = await read(env, "KhazP,Impostor");
    check("creator: the maker's claimed name wears Creator, ahead of its other badges", types(held.khazp) === "creator:1,og:1", types(held.khazp));
    check("creator: a name another key holds has none", (held.impostor ?? []).length === 0, types(held.impostor));
    check("creator: nothing without CREATOR_KEY_HASH", !(await read(unset, "KhazP")).khazp?.some((b) => b.type === "creator"));

    // A lapsed claim taken by someone else: same name, another key
    await db.prepare("UPDATE drivers SET key_hash = ? WHERE name_key = 'khazp'").bind(otherHash).run();
    check("creator: the name under another key (a lapsed claim) loses it", types((await read(env, "KhazP")).khazp) === "og:1");
    await db.prepare("UPDATE drivers SET key_hash = ? WHERE name_key = 'khazp'").bind(makerHash).run();

    // A rename takes the claim, and with it the badge
    const ren = await renameDriver(
      { db, ghosts: fakeR2(), eventRule: () => null, now: () => NOW },
      new Request("https://librecorsa.org/api/drivers/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: "KhazP", to: "Alp", driverKey: makerKey }),
      }),
    );
    const renamed = await read(env, "KhazP,Alp");
    check(
      "creator: follows the maker's rename and leaves the old name",
      ren.status === 200 && renamed.alp?.[0]?.type === "creator" && !(renamed.khazp ?? []).some((b) => b.type === "creator"),
      `${ren.status} ${JSON.stringify(renamed)}`,
    );

    // The game's side
    const parsed = parseBadges({ ok: true, badges: { alp: [{ type: "og", count: 1 }, { type: "creator", count: 1 }] } });
    const mixed: DriverBadge[] = [{ type: "og", count: 1 }, { type: "weekly_gold", count: 1 }, { type: "creator", count: 1 }];
    check(
      "creator: parsed, named and sorted first by the game",
      parsed?.alp.map((b) => b.type).join(",") === "creator,og" &&
        badgeLabel({ type: "creator", count: 1 }) === "Creator" &&
        badgeDetail({ type: "creator", count: 1 }) === "Made LibreCorsa" &&
        sortBadges(mixed).map((b) => b.type).join(",") === "creator,weekly_gold,og",
    );
    check("creator: roomNameBadges drops it and keeps the rest", roomNameBadges(mixed).map((b) => b.type).join(",") === "og,weekly_gold");

    // Overhead nameplates read a room's typed-in names too
    const plates = new NameplateBadgeCache(async () => ({ khazp: [{ type: "creator", count: 1 }, { type: "og", count: 1 }] }));
    await plates.syncNames(["KhazP"]);
    check("creator: overhead nameplates leave it off", plates.get("KhazP")?.join(",") === "OG", JSON.stringify(plates.get("KhazP")));
    plates.dispose();
  }

  // 9. The GOAT (#181): the top of the Most decorated list, ties shared, finished weeks only, never by hand ------------
  {
    const week = (event: string, names: readonly string[], current = false): HallOfFameEvent => ({
      event,
      physics: "v2",
      trackId: "dunsfold",
      vehicle: "liana",
      current,
      podium: names.map((name, i) => ({ place: (i + 1) as 1 | 2 | 3, name, nameKey: driverNameKey(name), lapTimeMs: 60_000 + i })),
    });
    const goatsOf = (events: readonly HallOfFameEvent[]) => [...goatKeys(tallyMostDecorated(events, Infinity))].sort().join(",");

    // Ana 2-1-0, Ben 1-1-0, Cy 0-1-2
    const sole = [week("2026-W40", ["Ana", "Ben", "Cy"]), week("2026-W41", ["Ben", "Ana", "Cy"]), week("2026-W42", ["Ana", "Cy"])];
    check("goat: a sole leader gets it", goatsOf(sole) === "ana", goatsOf(sole));

    // Misk and Vixorr 1-1-0 each, as on the live boards when #181 was built
    const tied = [week("2026-W40", ["Misk", "Vixorr"]), week("2026-W41", ["Vixorr", "Misk"]), week("2026-W42", ["Third"])];
    check("goat: an exact tie on gold, silver and bronze shares it", goatsOf(tied) === "misk,vixorr", goatsOf(tied));

    // Ana 1-1-1, Ben 1-1-0: level on gold and silver, apart only on bronze
    const bronzeSplit = [week("2026-W40", ["Ana", "Ben", "Cy"]), week("2026-W41", ["Ben", "Ana", "Dee"]), week("2026-W42", ["Eve", "Fay", "Ana"])];
    check(
      "goat: a tie broken only by bronze isn't shared",
      goatsOf(bronzeSplit) === "ana" && tallyMostDecorated(bronzeSplit).slice(0, 2).map((d) => d.nameKey).join(",") === "ana,ben",
      goatsOf(bronzeSplit),
    );

    const silverOnly: HallOfFameEvent = {
      ...week("2026-W40", []),
      podium: [
        { place: 2, name: "Ana", nameKey: "ana", lapTimeMs: 60_000 },
        { place: 3, name: "Ben", nameKey: "ben", lapTimeMs: 61_000 },
      ],
    };
    check(
      "goat: no golds means nobody",
      goatsOf([silverOnly]) === "" &&
        goatsOf([]) === "" &&
        goatKeys([{ nameKey: "a", gold: 0, silver: 3, bronze: 1 }, { nameKey: "b", gold: 0, silver: 3, bronze: 1 }]).size === 0,
      goatsOf([silverOnly]),
    );

    // Counted, the week running now would tie Ben with Ana (1-1-0 each); a live week alone crowns nobody
    const withLive = [week(CURRENT_WEEK, ["Ben", "Ana"], true), week("2026-W40", ["Ana", "Ben"])];
    check(
      "goat: the week running now (unfinished) is ignored",
      goatsOf(withLive) === "ana" && goatsOf([week(CURRENT_WEEK, ["Ben"], true)]) === "",
      goatsOf(withLive),
    );

    // Eleven winners of one week each: the badge reaches all of them, the Hall of Fame lists (and marks) ten
    const eleven = Array.from({ length: 11 }, (_, i) => week(`2026-W${30 + i}`, [`D${String(i).padStart(2, "0")}`]));
    check(
      "goat: more than ten tied leaders all get it, from the whole tally",
      goatsOf(eleven).split(",").length === 11 && goatKeys(tallyMostDecorated(eleven)).size === 10,
      goatsOf(eleven),
    );
    check(
      "goat: the tallies may come in any order",
      [...goatKeys([...tallyMostDecorated(tied, Infinity)].reverse())].sort().join(",") === "misk,vixorr",
    );

    // Never by hand: not a manual type on either side, refused by the admin path, and a stored row is never read as one
    check(
      "goat: not a manual badge, and checkAwardInput refuses it",
      !(SERVER_MANUAL_BADGE_TYPES as readonly string[]).includes("goat") &&
        !(MANUAL_BADGE_TYPES as readonly string[]).includes("goat") &&
        !checkAwardInput({ name: "Misk", badge: "goat" }).ok &&
        !checkAwardInput({ name: "Misk", badge_type: "goat" }).ok,
    );
    {
      const db = fakeD1(FULL);
      const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: KEY } as unknown as Env;
      const grant = await apiCall(env, "/api/admin/awards", { method: "POST", key: KEY, body: { name: "Misk", badge: "goat" } });
      let rowRejected = false;
      try {
        await db.prepare("INSERT INTO driver_awards (name_key, badge_type, awarded_at, awarded_by) VALUES ('misk', 'goat', 1, 'owner')").run();
      } catch {
        rowRejected = true;
      }
      // A table whose CHECK would take a goat row: the badge read still leaves it out
      const loose = FULL.replace("'og', 'bulb')", "'og', 'bulb', 'goat')");
      const looseDb = fakeD1(loose);
      await looseDb.prepare("INSERT INTO driver_awards (name_key, badge_type, awarded_at, awarded_by) VALUES ('nobody', 'goat', 1, 'owner')").run();
      const looseEnv = { ONLINE_BOARD: "on", BOARD_DB: looseDb, GHOSTS: fakeR2() } as unknown as Env;
      const looseBadges = ((await (await apiCall(looseEnv, "/api/badges?names=Nobody")).json()) as { badges: Record<string, DriverBadge[]> }).badges;
      check(
        "goat: never appears via the manual path (admin grant, stored row)",
        grant.status === 400 && rowRejected && loose !== FULL && (looseBadges.nobody ?? []).length === 0,
        `grant=${grant.status} rowRejected=${rowRejected} nobody=${JSON.stringify(looseBadges.nobody)}`,
      );
    }

    // End to end: /api/badges gives it to the drivers the Hall of Fame card marks, and the live week stays out
    {
      const db = fakeD1(FULL);
      const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2() } as unknown as Env;
      const v2 = lapPhysicsVersion("liana", "dunsfold");
      const liveWeek = challengeAt(Date.now()).id;
      const lap = (name: string, event: string, ms: number) => addLap(db, { name, track: "dunsfold", vehicle: "liana", physics: v2, ms, event });
      await lap("Misk", "2026-W40", 60_000);
      await lap("Vixorr", "2026-W40", 61_000);
      await lap("Vixorr", "2026-W41", 60_000);
      await lap("Misk", "2026-W41", 61_000);
      await lap("Third", "2026-W42", 60_000);
      // Counted, this week would make Misk the sole leader (1-2-0) and Live a gold winner
      await lap("Live", liveWeek, 59_000);
      await lap("Misk", liveWeek, 59_500);

      const hof = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
      const answer = (await (await apiCall(env, "/api/badges?names=Misk,Vixorr,Third,Live")).json()) as { badges: Record<string, DriverBadge[]> };
      const types = (k: string) => (answer.badges[k] ?? []).map((b) => `${b.type}:${b.count}`).join(",");
      const wearing = Object.keys(answer.badges).filter((k) => answer.badges[k].some((b) => b.type === "goat")).sort().join(",");
      const marked = [...goatKeys(hof.mostDecorated)].sort().join(",");
      check(
        "goat: /api/badges gives it to both tied leaders, first, and not to the live week's winner",
        types("misk") === "goat:1,weekly_gold:1,weekly_silver:1" &&
          types("vixorr") === "goat:1,weekly_gold:1,weekly_silver:1" &&
          types("third") === "weekly_gold:1" &&
          types("live") === "",
        JSON.stringify(answer.badges),
      );
      check("goat: the Hall of Fame card marks the same drivers /api/badges gives it to", wearing === "misk,vixorr" && marked === wearing, `badges=${wearing} card=${marked}`);
    }
    {
      const db = fakeD1(FULL);
      const env = { ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2() } as unknown as Env;
      const v2 = lapPhysicsVersion("liana", "dunsfold");
      const names = Array.from({ length: 11 }, (_, i) => `D${String(i).padStart(2, "0")}`);
      for (const [i, name] of names.entries()) await addLap(db, { name, track: "dunsfold", vehicle: "liana", physics: v2, ms: 60_000, event: `2026-W${30 + i}` });
      const answer = (await (await apiCall(env, `/api/badges?names=${names.join(",")}`)).json()) as { badges: Record<string, DriverBadge[]> };
      const hof = (await (await apiCall(env, "/api/hall-of-fame")).json()) as HallOfFameAnswer;
      check(
        "goat: /api/badges reaches all eleven tied leaders though the Hall of Fame lists ten",
        names.every((n) => answer.badges[driverNameKey(n)]?.[0]?.type === "goat") && hof.mostDecorated.length === 10 && goatKeys(hof.mostDecorated).size === 10,
        `listed=${hof.mostDecorated.length}`,
      );
    }

    // The game's side
    const goat: DriverBadge = { type: "goat", count: 1 };
    const mixed: DriverBadge[] = [{ type: "og", count: 1 }, { type: "weekly_gold", count: 1 }, { type: "creator", count: 1 }, goat];
    check(
      "goat: the Worker and the game list the same badge types, the Creator first and the GOAT next",
      SERVER_BADGE_TYPES.join(",") === BADGE_TYPES.join(",") && BADGE_TYPES[0] === "creator" && BADGE_TYPES[1] === "goat",
      SERVER_BADGE_TYPES.join(","),
    );
    check(
      "goat: parsed, named and sorted ahead of the medals by the game, after the Creator",
      parseBadges({ ok: true, badges: { misk: [{ type: "weekly_gold", count: 1 }, { type: "goat", count: 1 }] } })?.misk.map((b) => b.type).join(",") === "goat,weekly_gold" &&
        sortBadges(mixed).map((b) => b.type).join(",") === "creator,goat,weekly_gold,og" &&
        badgeLabel(goat) === "GOAT" &&
        badgeDetail(goat).includes("Hall of Fame"),
      badgeDetail(goat),
    );
    check(
      "goat: shown on every board, room and class (not narrowed like Fastest Lap), and on a room's names",
      filterBadgesForContext([goat], { scope: "vehicle", vehicle: "amg-gt3" }).length === 1 &&
        filterBadgesForContext([goat], { scope: "class", classId: "road" }).length === 1 &&
        roomNameBadges(mixed).some((b) => b.type === "goat") &&
        formatNameplateBadges([{ type: "weekly_gold", count: 1 }, goat]).join(",") === "GOAT,G",
    );
  }

  // 13. The Stig badge: live P1 record holder on the permanent Middle Gear Lap Board (Suzuki Liana at Dunsfold)
  {
    const stigDb = fakeD1(FULL);
    const stigEnv = { ONLINE_BOARD: "on", BOARD_DB: stigDb, GHOSTS: fakeR2() } as unknown as Env;
    const mgPhys = lapPhysicsVersion("liana", "dunsfold");
    // Open-board lap on Dunsfold/Liana must NOT award The Stig badge
    await addLap(stigDb, { name: "OpenFast", track: "dunsfold", vehicle: "liana", physics: mgPhys, ms: 99_000, event: "" });
    // Middle Gear Lap Board laps
    await addLap(stigDb, { name: "Cousin", track: "dunsfold", vehicle: "liana", physics: mgPhys, ms: 106_000, event: "middle-gear" });
    await addLap(stigDb, { name: "BenCollins", track: "dunsfold", vehicle: "liana", physics: mgPhys, ms: 104_500, event: "middle-gear" });

    const before = (await (await apiCall(stigEnv, "/api/badges?names=OpenFast,Cousin,BenCollins")).json()) as { badges: Record<string, DriverBadge[]> };
    check(
      "stig: P1 on middle-gear board earns The Stig badge (open board and P2 do not)",
      (before.badges.bencollins ?? []).some((b) => b.type === "stig" && b.count === 1) &&
        !(before.badges.cousin ?? []).some((b) => b.type === "stig") &&
        !(before.badges.openfast ?? []).some((b) => b.type === "stig"),
      JSON.stringify(before.badges),
    );

    // Beating P1 moves The Stig badge automatically to the new record holder
    await addLap(stigDb, { name: "NewStig", track: "dunsfold", vehicle: "liana", physics: mgPhys, ms: 103_900, event: "middle-gear" });
    const after = (await (await apiCall(stigEnv, "/api/badges?names=NewStig,BenCollins")).json()) as { badges: Record<string, DriverBadge[]> };
    check(
      "stig: badge moves automatically when another driver beats P1 on middle-gear",
      (after.badges.newstig ?? []).some((b) => b.type === "stig" && b.count === 1) &&
        !(after.badges.bencollins ?? []).some((b) => b.type === "stig"),
      JSON.stringify(after.badges),
    );

    // Manual grant of stig is rejected
    const manualStig = checkAwardInput({ name: "Cousin", badge: "stig" });
    check("stig: cannot be granted by hand (comes from Middle Gear board alone)", !manualStig.ok);

    // Client-side parsing, ordering, nameplate formatting & white helmet pill rendering
    const stigBadge: DriverBadge = { type: "stig", count: 1 };
    check(
      "stig: parsed, sorted after GOAT, shown on nameplates, and rendered as solid chalk S.T.I.G. pill",
      parseBadges({ ok: true, badges: { cousin: [{ type: "weekly_gold", count: 1 }, { type: "stig", count: 1 }, { type: "goat", count: 1 }] } })
        ?.cousin.map((b) => b.type)
        .join(",") === "goat,stig,weekly_gold" &&
        badgeLabel(stigBadge) === "S.T.I.G." &&
        badgeDetail(stigBadge).includes("Middle Gear") &&
        roomNameBadges([stigBadge]).some((b) => b.type === "stig") &&
        formatNameplateBadges([{ type: "weekly_gold", count: 1 }, stigBadge]).join(",") === "S.T.I.G.,G",
    );
  }

  check(
    "supporter: hasSupporterBadge matches supporter badges and stays false after roomNameBadges strips them",
    hasSupporterBadge([{ type: "supporter", count: 1 }]) &&
      !hasSupporterBadge([{ type: "og", count: 1 }]) &&
      !hasSupporterBadge(roomNameBadges([{ type: "supporter", count: 1 }, { type: "og", count: 1 }])),
  );

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("\nAll awards & Hall of Fame checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
