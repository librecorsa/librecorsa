/**
 * Headless verification of the Circuit creator badge (`circuit_creator`), given by hand to someone who made a circuit
 * in the game:
 *   - Migration 0029 keeps the awards already stored, their ids and their indexes, and admits the new type
 *   - The grant: the circuit's name in the note (required), one row per driver, two circuits on it, removal
 *   - Only the owner can give it; an unknown type is refused; it is never the game's Creator badge
 *   - Order, label, tooltip, short tag, legend, nameplate and room names, and an answer with a type the game doesn't know
 *
 *   node scripts/verify/run-verify.mjs circuit-creator-badge
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { handleApi } from "../../cloudflare/api/index";
import { BADGE_TYPES as SERVER_BADGE_TYPES, checkAwardInput, MANUAL_BADGE_TYPES as SERVER_MANUAL_BADGE_TYPES, type AdminAward } from "../../cloudflare/api/awards";
import type { AdminAwardsBody } from "../../cloudflare/api/admin";
import type { D1Database, Env } from "../../cloudflare/api/types";
import { BadgeLegend, DriverBadges } from "../../src/components/ui/DriverBadges";
import { ICONS } from "../../src/components/ui/icons/registry";
import {
  addCircuits,
  BADGE_TYPES,
  badgeDetail,
  badgeLabel,
  badgeName,
  filterBadgesForContext,
  MANUAL_BADGE_TYPES,
  parseBadges,
  roomNameBadges,
  sortBadges,
  type DriverBadge,
} from "../../src/lib/net/awards";
import { formatNameplateBadges } from "../../src/lib/render/overhead-nameplates";
import { CIRCUIT_VENUE_NAMES } from "../../src/lib/track-names";
import { fakeD1, fakeR2 } from "../lib/fake-cloudflare";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(68)} ${detail}`);
  if (!ok) failures.push(name);
};

const KEY = "test-admin-secret-key-for-circuit-badge";
const MIGRATION = "0029_circuit_creator.sql";
const migrations = join(__dirname, "..", "..", "cloudflare", "migrations");
const files = readdirSync(migrations)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const sql = (list: readonly string[]) => list.map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");

const envOf = (db: D1Database) => ({ ONLINE_BOARD: "on", BOARD_DB: db, GHOSTS: fakeR2(), ADMIN_KEY: KEY }) as unknown as Env;

function api(env: Env, path: string, opts: { method?: string; key?: string; body?: unknown } = {}) {
  const url = new URL(`https://librecorsa.org${path}`);
  const headers: Record<string, string> = {};
  if (opts.key !== undefined) headers.Authorization = `Bearer ${opts.key}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return handleApi(new Request(url, { method: opts.method ?? "GET", headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }), env, url);
}

const grant = async (env: Env, body: unknown, key = KEY) => {
  const res = await api(env, "/api/admin/awards", { method: "POST", key, body });
  return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string; award?: AdminAward } };
};

/** The badges as the game reads them: the Worker's answer through the client's parser */
const badgesOfName = async (env: Env, name: string): Promise<DriverBadge[]> => {
  const res = await api(env, `/api/badges?names=${encodeURIComponent(name)}`);
  return parseBadges(await res.json())?.[name.toLowerCase()] ?? [];
};

async function main(): Promise<void> {
  // 1. The migration -------------------------------------------------------------------------------------------------
  {
    const before = files.filter((f) => f < MIGRATION);
    const db = fakeD1(sql(before));
    const refusedBefore = await db
      .prepare("INSERT INTO driver_awards (name_key, badge_type, awarded_at) VALUES ('early', 'circuit_creator', 1)")
      .run()
      .then(() => false, () => true);
    await db.prepare("INSERT INTO driver_awards (id, name_key, badge_type, note, awarded_at, driver_name) VALUES (7, 'alice', 'bulb', 'Rain', 5, 'Alice')").run();
    await db
      .prepare(
        "INSERT INTO driver_awards (id, name_key, badge_type, event_id, physics, awarded_at, awarded_by, driver_name, track_id, vehicle, lap_time_ms) VALUES (9, 'bob', 'weekly_gold', '2026-W46', 'v1', 6, 'auto', 'Bob', 'dunsfold', 'liana', 80000.5)",
      )
      .run();
    const old = (await db.prepare("SELECT * FROM driver_awards ORDER BY id").all()).results;
    const indexes = async () =>
      (await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'driver_awards' AND sql IS NOT NULL ORDER BY name").all<{ name: string; sql: string }>()).results;
    const indexesBefore = await indexes();

    // The fake database takes one statement at a time: the file's, without its comment lines
    const statements = sql([MIGRATION])
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statements) await db.prepare(s).run();

    const kept = (await db.prepare("SELECT * FROM driver_awards ORDER BY id").all()).results;
    check("migration 0029: the awards already stored are kept, ids included", JSON.stringify(kept) === JSON.stringify(old) && kept.length === 2);
    check("migration 0029: the same four indexes as before", indexesBefore.length === 4 && JSON.stringify(await indexes()) === JSON.stringify(indexesBefore));
    const added = await db
      .prepare("INSERT INTO driver_awards (name_key, badge_type, note, awarded_at) VALUES ('early', 'circuit_creator', 'Mugello', 1) RETURNING id")
      .first<{ id: number }>();
    check("migration 0029: admits circuit_creator, refused before it", refusedBefore && added !== null && added.id > 9, `id=${added?.id}`);
    const stillRefused = await db
      .prepare("INSERT INTO driver_awards (name_key, badge_type, awarded_at) VALUES ('early', 'track_maker', 1)")
      .run()
      .then(() => false, () => true);
    const twice = await db
      .prepare("INSERT INTO driver_awards (name_key, badge_type, note, awarded_at) VALUES ('early', 'circuit_creator', 'Imola', 2)")
      .run()
      .then(() => false, () => true);
    check("migration 0029: an unknown type is still refused", stillRefused);
    check("migration 0029: still one row per driver and type", twice);
  }

  // 2. Giving and taking the badge through the API ---------------------------------------------------------------------
  {
    const db = fakeD1(sql(files));
    const env = envOf(db);
    const rowsOf = async () => (await db.prepare("SELECT * FROM driver_awards").all<{ note: string; badge_type: string }>()).results;

    const noKey = await api(env, "/api/admin/awards", { method: "POST", body: { name: "Player", badge: "circuit_creator", note: "Mugello" } });
    const wrongKey = await grant(env, { name: "Player", badge: "circuit_creator", note: "Mugello" }, "not-the-key");
    const onPublic = await api(env, "/api/badges", { method: "POST", body: { name: "Player", badge: "circuit_creator", note: "Mugello" } });
    check(
      "grant: a player can't give it (no key, wrong key, the public route)",
      noKey.status === 404 && wrongKey.status === 404 && onPublic.status >= 400 && (await rowsOf()).length === 0,
      `${noKey.status} ${wrongKey.status} ${onPublic.status}`,
    );

    const noCircuit = await grant(env, { name: "Maker", badge: "circuit_creator", note: "  " });
    check("grant: the circuit's name is required", noCircuit.status === 400 && /circuit/i.test(noCircuit.body.error ?? "") && (await rowsOf()).length === 0, noCircuit.body.error);
    const unknown = await grant(env, { name: "Maker", badge: "track_maker", note: "Mugello" });
    check("grant: an unknown type is refused", unknown.status === 400 && !checkAwardInput({ name: "Maker", badge: "track_maker", note: "x" }).ok);
    const creator = await grant(env, { name: "Maker", badge: "creator", note: "Mugello" });
    check("grant: the game's Creator still can't be given by hand", creator.status === 400);

    const first = await grant(env, { name: "Maker", badge: "circuit_creator", note: "Yas Marina" });
    check("grant: given, with the circuit as its note", first.status === 200 && first.body.award?.badge === "circuit_creator" && first.body.award.note === "Yas Marina");
    let badges = await badgesOfName(env, "Maker");
    check(
      "badges: the game reads it, once, with the circuit and no Creator badge",
      badges.length === 1 && badges[0].type === "circuit_creator" && badges[0].count === 1 && badges[0].note === "Yas Marina",
      JSON.stringify(badges),
    );

    const second = await grant(env, { name: "Maker", badge: "circuit_creator", note: addCircuits("Yas Marina", "Madring") });
    badges = await badgesOfName(env, "Maker");
    check(
      "grant: giving it again updates the one row, both circuits named",
      second.status === 200 && second.body.award?.id === first.body.award?.id && (await rowsOf()).length === 1 && badges[0]?.note === "Yas Marina, Madring" && badges[0].count === 1,
      badges[0]?.note,
    );
    const listed = (await (await api(env, "/api/admin/awards", { key: KEY })).json()) as AdminAwardsBody;
    check("admin: it is listed with its circuits", listed.awards.length === 1 && listed.awards[0].note === "Yas Marina, Madring");

    const playerDelete = await api(env, `/api/admin/awards/${first.body.award?.id}`, { method: "DELETE", key: "not-the-key" });
    const removed = await api(env, `/api/admin/awards/${first.body.award?.id}`, { method: "DELETE", key: KEY });
    check("removal: the owner's only, and the badge goes", playerDelete.status === 404 && removed.status === 200 && (await badgesOfName(env, "Maker")).length === 0);

    // Beside the others: the Worker's order
    await grant(env, { name: "Maker", badge: "bulb", note: "Idea" });
    await grant(env, { name: "Maker", badge: "og" });
    await grant(env, { name: "Maker", badge: "circuit_creator", note: "Mugello" });
    const raw = (await (await api(env, "/api/badges?names=Maker")).json()) as { badges: Record<string, DriverBadge[]> };
    check("order: the Worker's answer lists it first of these", raw.badges.maker.map((b) => b.type).join(",") === "circuit_creator,og,bulb", raw.badges.maker.map((b) => b.type).join(","));
  }

  check("circuits: added ones follow the named ones, each once, tidied", addCircuits("Yas Marina", " madring ,yas marina,, Mugello") === "Yas Marina, madring, Mugello" && addCircuits("", " , ") === "");
  check(
    "circuits: the picker offers each circuit in index.json once",
    CIRCUIT_VENUE_NAMES.includes("RISE Motordrome") && new Set(CIRCUIT_VENUE_NAMES).size === CIRCUIT_VENUE_NAMES.length && CIRCUIT_VENUE_NAMES.length > 20,
    String(CIRCUIT_VENUE_NAMES.length),
  );

  // 3. The game's side -------------------------------------------------------------------------------------------------
  const badge: DriverBadge = { type: "circuit_creator", count: 1, note: "Mugello" };
  check("types: the Worker and the game list the same ones", SERVER_BADGE_TYPES.join(",") === BADGE_TYPES.join(","), BADGE_TYPES.join(","));
  check("types: given by hand on both sides", SERVER_MANUAL_BADGE_TYPES.join(",") === MANUAL_BADGE_TYPES.join(",") && MANUAL_BADGE_TYPES.includes("circuit_creator"));
  check("order: after the Creator and the GOAT, ahead of every medal", BADGE_TYPES[0] === "creator" && BADGE_TYPES[2] === "circuit_creator" && BADGE_TYPES.indexOf("circuit_creator") < BADGE_TYPES.indexOf("weekly_gold"));
  const all = BADGE_TYPES.map((type) => ({ type, count: 1 }));
  check("order: the game sorts as the list reads", sortBadges([...all].reverse()).map((b) => b.type).join(",") === BADGE_TYPES.join(","));

  check("label: names the circuit", badgeName("circuit_creator") === "Circuit creator" && badgeLabel(badge) === "Circuit creator: made Mugello" && badgeDetail(badge) === "Circuit creator: made Mugello", badgeLabel(badge));
  const bare: DriverBadge = { type: "circuit_creator", count: 1 };
  check("label: without a circuit, the plain name", badgeLabel(bare) === "Circuit creator" && badgeDetail(bare) === "Made a circuit in the game");
  check("label: not the Creator's", badgeLabel(bare) !== badgeLabel({ type: "creator", count: 1 }) && badgeDetail(bare) !== badgeDetail({ type: "creator", count: 1 }));

  const draw = (badges: DriverBadge[], compact: boolean) => renderToStaticMarkup(createElement(DriverBadges, { badges, compact }));
  const compact = draw([badge], true);
  check(
    "pill: short tag on a board row, the circuit in its tooltip and spoken name",
    compact.includes("TRACK") && compact.includes('title="Circuit creator: made Mugello"') && compact.includes('aria-label="Circuit creator: made Mugello"'),
  );
  check("pill: the full name on the driver card", draw([badge], false).includes(">Circuit creator<"));
  const azure = BADGE_TYPES.filter((type) => draw([{ type, count: 1 }], true).includes("lc-azure"));
  check("pill: the only badge in its colour", azure.join(",") === "circuit_creator", azure.join(","));
  const drawings = Object.entries(ICONS).filter(([, icon]) => icon === ICONS.circuitCreator);
  check("icon: its own drawing", drawings.length === 1, drawings.map(([name]) => name).join(","));
  const legend = renderToStaticMarkup(createElement(BadgeLegend, { badges: [badge] }));
  check("legend: says what it means", legend.includes("Made a circuit in the game") && legend.includes("TRACK"));

  check("nameplate: its own code, not the Creator's", formatNameplateBadges([badge]).join(",") === "TRACK");
  check(
    "rooms: shown like the Bulb, on every car and class",
    roomNameBadges([badge]).length === 1 && filterBadgesForContext([badge], { scope: "class", classId: "road" }).length === 1,
  );

  // A client older than a badge type drops that badge and keeps the rest (parseBadge)
  const later = parseBadges({ ok: true, badges: { maker: [{ type: "from_a_later_build", count: 1 }, { type: "bulb", count: 1 }] } });
  check("older client: an unknown type is dropped, the others kept", later?.maker.map((b) => b.type).join(",") === "bulb");

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll Circuit creator badge checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
