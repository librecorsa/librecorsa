/**
 * Headless checks of the server side of Race A, B and C (cloudflare/api/race.ts, races.ts, results.ts, championship.ts):
 * who gets into Race C, its grid from its own qualifying board, the required pit stop judged by the race server, why and
 * when a car left, the championship's points, table and medals, what the Races screen reads, and the qualifying boards
 * taken down again.
 *
 *   npx tsx scripts/verify/verify-race-series-server.ts
 *
 * The Durable Object, its sockets and the database are stood in for (scripts/lib/fake-cloudflare.ts); the clock is the
 * suite's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleApi, handleScheduled, raceSeriesOn } from "../../cloudflare/api/index";
import { RaceServer } from "../../cloudflare/api/race";
import { badgesOf } from "../../cloudflare/api/awards";
import { pruneQualifying, QUALIFYING_KEPT_MS, sha256Hex } from "../../cloudflare/api/board";
import { awardChampionship, championship, FINAL_AFTER_MS } from "../../cloudflare/api/championship";
import { driverRecord, storeRaceResult, type RaceEntrant } from "../../cloudflare/api/results";
import { seriesWaiting, trialSpread } from "../../cloudflare/api/races";
import type { D1Database, Env } from "../../cloudflare/api/types";
import { championshipPoints } from "../../src/lib/net/championship";
import { nextSeriesSlot, qualifyingId, RACE_SERIES, RACE_SERIES_IDS, SERIES_TICK_S, seriesOfSlot, seriesSlotFrom } from "../../src/lib/net/race-series";
import { RACE_COUNTDOWN_MS, RACE_SCHEDULE_VERSION, raceSlot } from "../../src/lib/net/race-schedule";
import { DRIVER_PACE } from "../../src/lib/net/race-rotation";
import { qualifyingChallenge, seriesRace } from "../../src/lib/net/series-rotation";
import type { SeriesWaiting } from "../../src/lib/net/races-answer";
import { sideTrialAt } from "../../src/lib/net/weekly-challenge";
import type { StatePacketFields } from "../../src/lib/net/state-codec";
import { MISSED_STOP_S } from "../../src/lib/net/steward/mandatory-stops";
import { lapPhysicsVersion, shippingLapPhysicsVersion } from "../../src/lib/sim/lap-types";
import { roomSimRevision } from "../../src/lib/sim/v4-realism";
import { encodeState, PROTOCOL_VERSION, sanitizeControl, stateInfoJson, type OfficialResultRow, type RaceStartInfo, type StewardCall } from "../../src/lib/net/wire";
import { FakeSocket, fakeD1, fakeR2, fakeState } from "../lib/fake-cloudflare";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(name);
};

Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
});

const migrations = join(__dirname, "..", "..", "cloudflare", "migrations");
const files = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort();
const schema = (skip: string[] = []) => files.filter((f) => !skip.includes(f)).map((f) => readFileSync(join(migrations, f), "utf8")).join("\n");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Monday 4 January 2027, the first week of the calendars */
const MONDAY = Date.UTC(2027, 0, 4);
const V = String(PROTOCOL_VERSION);
const SIM = String(roomSimRevision(0, true));
const token = (c: string) => c.repeat(16);

let lapN = 0;
async function addLap(db: D1Database, o: { name: string; trackId: string; vehicle: string; physics: number; event: string; ms: number }): Promise<string> {
  const id = `00000000-0000-4000-8000-${String(++lapN).padStart(12, "0")}`;
  await db
    .prepare(
      "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, ?, ?, ?, ?, 'pro', 'full', 'dry', 'soft', ?, ?, 'AAA', ?, 1, 1, 1, 1, ?)",
    )
    .bind(id, o.trackId, o.vehicle, o.physics, o.event, o.name.toLowerCase(), o.name, o.ms, lapN)
    .run();
  return id;
}

const packet = (peerId: string, over: Record<string, unknown>) =>
  ({
    peerId,
    driverCode: "ABC",
    teamColorHex: "#112233",
    timestampMs: 0,
    pos: [1, 0, 3],
    quat: [0, 0, 0, 1],
    linVel: [0, 0, 0],
    angVel: [0, 0, 0],
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 0,
    brake: 0,
    trackS: 50,
    speedKmh: 0,
    ...over,
  }) as unknown as StatePacketFields;
const carState = (p: StatePacketFields) => encodeState(p, stateInfoJson(p));
const startOf = (ws: FakeSocket): RaceStartInfo | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === "start")?.start as RaceStartInfo | undefined;
const callsOf = (ws: FakeSocket): StewardCall[] =>
  ws.sent.map((m) => sanitizeControl(m.ctl)).flatMap((c) => (c?.type === "steward" ? [c.call] : []));
const resultOf = (ws: FakeSocket): { final: boolean; rows: OfficialResultRow[] } | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === "result") as { final: boolean; rows: OfficialResultRow[] } | undefined;

/** A driver key per name, whose claim the database holds */
const keyOf = (name: string) => `${name.toLowerCase()}-key-`.padEnd(40, "k");
async function claim(db: D1Database, name: string): Promise<void> {
  await db.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES (?, ?, 1, 1)").bind(name.toLowerCase(), await sha256Hex(keyOf(name))).run();
}

async function raceC() {
  console.log("\nRace C, from the door to the result");
  const db = fakeD1(schema());
  const slot = seriesSlotFrom("c", MONDAY + 12 * HOUR);
  const race = seriesRace(slot.index)!;
  const combo = race.combo!;
  const board = { trackId: race.trackId, vehicle: race.vehicle, physics: lapPhysicsVersion(race.vehicle, race.trackId) };
  // Al is quicker on the open board, Bea on the race's own: the grid goes by the race's own
  await addLap(db, { name: "Al", ...board, event: "", ms: 80_000 });
  await addLap(db, { name: "Al", ...board, event: combo, ms: 95_000 });
  await addLap(db, { name: "Bea", ...board, event: combo, ms: 91_000 });
  await addLap(db, { name: "Cy", ...board, event: combo, ms: 97_000 });
  await addLap(db, { name: "Di", ...board, event: combo, ms: 98_000 });
  await addLap(db, { name: "Eve", ...board, event: "", ms: 70_000 });
  await addLap(db, { name: "Fay", ...board, event: qualifyingId("c", slot.startsMs - 7 * DAY), ms: 70_000 });
  for (const n of ["Al", "Bea", "Cy", "Di"]) await claim(db, n);

  let nowMs = slot.startsMs - 40 * 60_000;
  const state = fakeState();
  const env = { BOARD_DB: db, STEWARD_MODE: "off" } as unknown as Env;
  let server = new RaceServer(state, env, () => nowMs, "inline");
  const at = { ...slot };
  const enter = async (name: string, sched = String(RACE_SCHEDULE_VERSION)) => {
    const peer = `peer_${name.toLowerCase()}`;
    const ws = new FakeSocket();
    await server.connect(ws, peer, token(name[0].toLowerCase()), at, V, null, sched);
    if (ws.closed === null) await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: "hello", name, code: name.slice(0, 3), color: "#00FF00", vehicle: race.vehicle }, from: peer }));
    if (ws.closed === null) await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: "identify", driverKey: keyOf(name) }, from: peer }));
    return ws;
  };

  const old = await enter("Old", "2");
  check("a game on the schedule before this one is told to reload", old.sent.some((m) => m.t === "update") && old.closed === 4000, old.sent);
  const al = await enter("Al");
  const welcome = al.sent.find((m) => m.t === "welcome") as { race: Record<string, unknown> } | undefined;
  check(
    "the welcome says which race it is, its board, its stop and its clock",
    welcome?.race.series === "c" && welcome.race.combo === combo && welcome.race.pitStops === 1 && welcome.race.timeScale === 5 && welcome.race.raceMinutes === 45,
    welcome,
  );
  const eve = await enter("Eve");
  check("a driver without a time on the race's board is turned away, whatever they have on the open one", eve.sent.some((m) => m.t === "noTime") && eve.closed === 4000, eve.sent);
  const fay = await enter("Fay");
  check("last week's qualifying time doesn't get a driver into this week's race", fay.sent.some((m) => m.t === "noTime"), fay.sent);
  const bea = await enter("Bea");
  const cy = await enter("Cy");
  const di = await enter("Di");

  nowMs = slot.startsMs - RACE_COUNTDOWN_MS;
  for (const ws of [al, bea, cy, di]) state.autoPinged(ws, nowMs - 1000);
  await server.alarm();
  const start = startOf(al);
  check("the grid is drawn from the race's own qualifying board", start?.grid.join() === "peer_bea,peer_al,peer_cy,peer_di", start?.grid);
  check("the start asks for one stop, on the classic rules, with the clock running", start?.rules?.pitStops === 1 && start.rules.preset === "classic" && start.timeScale === 5 && start.raceMinutes === 45, start);

  const lights = slot.startsMs + (start?.startType === "rolling" ? 0 : 5000 + (start?.holdMs ?? 0));
  /** One state of a car: at race second `s`, at `kmh`, in the pit lane or not */
  const drive = async (ws: FakeSocket, peer: string, s: number, kmh: number, pit: boolean) => {
    nowMs = lights + s * 1000;
    await server.webSocketMessage(ws, carState(packet(peer, { timestampMs: nowMs, speedKmh: kmh, race: { id: start!.id, dist: s * 40 }, ...(pit ? { pit: true } : {}) })));
  };
  for (const [ws, peer] of [[al, "peer_al"], [bea, "peer_bea"], [cy, "peer_cy"], [di, "peer_di"]] as const) await drive(ws, peer, 10, 150, false);

  // Cy leaves for good, Di's connection goes
  nowMs = lights + 600_000;
  await server.webSocketMessage(cy, JSON.stringify({ ctl: { type: "leave", reason: "quit" }, from: "peer_cy" }));
  cy.closing = true;
  await server.webSocketClose(cy, 1000);
  state.sockets.splice(state.sockets.indexOf(cy), 1);
  nowMs = lights + 700_000;
  await server.webSocketClose(di, 1006);
  state.sockets.splice(state.sockets.indexOf(di), 1);

  // Al drives through the lane without stopping, then stops in it; Bea only drives through
  await drive(al, "peer_al", 899.5, 150, false);
  for (let s = 900; s < 910; s += 0.5) await drive(al, "peer_al", s, 78, true);
  await drive(al, "peer_al", 910, 120, false);
  for (let s = 1200; s < 1204; s += 0.5) await drive(al, "peer_al", s, 60, true);
  for (let s = 1204; s < 1207; s += 0.5) await drive(al, "peer_al", s, 0, true);
  for (let s = 1207; s < 1210; s += 0.5) await drive(al, "peer_al", s, 60, true);
  await drive(al, "peer_al", 1210, 120, false);
  for (let s = 1300; s < 1310; s += 0.5) await drive(bea, "peer_bea", s, 78, true);
  await drive(bea, "peer_bea", 1310, 120, false);

  // The object is put to sleep right after: the stop is not forgotten
  server = new RaceServer(state, env, () => nowMs, "inline");

  const lapS = race.lapS * DRIVER_PACE;
  const laps = Math.ceil(2700 / lapS);
  const finish = async (ws: FakeSocket, peer: string, timeS: number) => {
    await drive(ws, peer, timeS, 200, false);
    await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: "finish", id: start!.id, timeS, penaltyS: 0, laps, bestLapMs: Math.round(lapS * 1000) }, from: peer }));
  };
  await finish(bea, "peer_bea", laps * lapS);
  await finish(al, "peer_al", laps * lapS + 20);
  const missed = callsOf(al).filter((c) => c.reason === "mandatory_stop");
  nowMs += 400_000;
  await server.alarm();
  const result = resultOf(al);
  check("a drive through the lane is no stop: Bea gets 60 s, once, and everybody hears it", callsOf(al).filter((c) => c.reason === "mandatory_stop").length === 1 && missed.concat(callsOf(al)).some((c) => c.peer === "peer_bea" && c.seconds === 60 && c.stops === 1), callsOf(al));
  check("race control off (STEWARD_MODE) doesn't switch the required stop off, and it calls nothing else", callsOf(al).every((c) => c.reason === "mandatory_stop"), callsOf(al));
  check(
    "Al, who stopped, wins by it",
    result?.final === true && result.rows[0].peer === "peer_al" && result.rows[0].penaltyS === 0 && result.rows[1].peer === "peer_bea" && result.rows[1].penaltyS === 60,
    result,
  );
  const cars = (await db.prepare("SELECT name, position, points, dnf, left_reason, left_s, quali_ms FROM race_cars ORDER BY position").all<Record<string, unknown>>()).results;
  const car = (name: string) => cars.find((c) => c.name === name) ?? {};
  const stored = await db.prepare("SELECT series, combo, week FROM races").first<Record<string, unknown>>();
  check("the race is stored as Race C with its board", stored?.series === "c" && stored.combo === combo && stored.week === "2027-W01", stored);
  check("points for the finishers by place, none for the cars that left", car("Al").points === 100 && car("Bea").points === championshipPoints("c", 2, 4) && car("Cy").points === 0 && car("Di").points === 0, cars);
  check("one quit after 10 minutes, one lost its connection", car("Cy").left_reason === "quit" && Math.abs(Number(car("Cy").left_s) - 600) < 1 && car("Di").left_reason === "lost" && Math.abs(Number(car("Di").left_s) - 700) < 1 && car("Al").left_reason === null, cars);
  check("the qualifying times are kept with the result", car("Bea").quali_ms === 91_000 && car("Al").quali_ms === 95_000, cars);
  return { db, combo, slot };
}

async function rejoinAndSleep() {
  console.log("\nA car back in its race");
  const db = fakeD1(schema());
  const slot = seriesSlotFrom("a", MONDAY + 9 * HOUR);
  const race = seriesRace(slot.index)!;
  let nowMs = slot.startsMs - 5 * 60_000;
  const state = fakeState();
  const server = new RaceServer(state, { BOARD_DB: db } as unknown as Env, () => nowMs, "inline");
  const join1 = async (name: string) => {
    const ws = new FakeSocket();
    const peer = `peer_${name}`;
    await server.connect(ws, peer, token(name[0]), { ...slot }, V);
    if (startOf(ws) === undefined && ws.closed === null) await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: "hello", name, code: "AAA", color: "#00FF00", vehicle: race.vehicle }, from: peer }));
    return ws;
  };
  // Hal has a lap on the pair's open board, Gus a quicker one that only counts on a board of Race A's own
  const board = { trackId: race.trackId, vehicle: race.vehicle, physics: lapPhysicsVersion(race.vehicle, race.trackId) };
  await addLap(db, { name: "hal", ...board, event: "", ms: 90_000 });
  await addLap(db, { name: "gus", ...board, event: qualifyingId("a", slot.startsMs), ms: 80_000 });
  const gus = await join1("gus");
  const hal = await join1("hal");
  check("Race A takes a driver without a qualifying time", gus.closed === null && hal.closed === null);
  nowMs = slot.startsMs - RACE_COUNTDOWN_MS;
  for (const ws of [gus, hal]) state.autoPinged(ws, nowMs - 1000);
  await server.alarm();
  const start = startOf(gus)!;
  check("Race A's grid goes by the open board, a driver without a lap there behind", start.grid.join() === "peer_hal,peer_gus", start.grid);
  check("Race A has no required stop and a clock that stands still", start.rules === undefined && start.timeScale === undefined && start.raceMinutes === undefined, start);
  nowMs = slot.startsMs + 60_000;
  await server.webSocketClose(gus, 1006);
  state.sockets.splice(state.sockets.indexOf(gus), 1);
  check("a lost connection is noted", JSON.stringify(state.store.get("leaves")).includes('"why":"lost"'), state.store.get("leaves"));
  await join1("gus");
  check("and forgotten when the car is back", JSON.stringify(state.store.get("leaves")) === "{}", state.store.get("leaves"));
}

const row = (peer: string, position: number, over: Partial<OfficialResultRow> = {}): OfficialResultRow => ({ peer, position, timeS: 100 + position, penaltyS: 0, laps: 5, bestLapMs: 90_000, dnf: false, grid: position, ...over });

async function championshipChecks() {
  console.log("\nThe championship");
  const db = fakeD1(schema());
  for (const n of ["Ann", "Ben", "Cat", "Dan"]) await claim(db, n);
  const entrants: Record<string, RaceEntrant> = {};
  for (const n of ["Ann", "Ben", "Cat", "Dan"]) entrants[n] = { name: n, code: "AAA", keyHash: await sha256Hex(keyOf(n)), left: "running" };
  entrants.Nobody = { name: "Nobody", code: "NOB" };
  const store = async (n: number, order: OfficialResultRow[], at = MONDAY + HOUR + n * 900_000, week = "2027-W01") =>
    storeRaceResult(db, { id: `open-${at}-${n}`, week, kind: "open", trackId: "monza", vehicle: "gt3_evo", laps: 5, finishedMs: at, series: "a", combo: "race-a-2027-01-04" }, order, entrants);
  // Ann wins 12 Race A's (10 count), Ben finishes second in each; Cat is third in one and leaves the others
  for (let n = 0; n < 12; n++) await store(n, [row("Ann", 1), row("Ben", 2), n === 0 ? row("Cat", 3) : row("Cat", 3, { dnf: true, timeS: null }), row("Nobody", 4)]);
  const now = MONDAY + 6 * HOUR;
  const ask = async (q: string, at = now) => (await championship(db, new URL(`https://librecorsa.org/api/championship${q}`), at)).body as Record<string, unknown> & { rows: Record<string, unknown>[]; me: Record<string, unknown> | null };
  const table = await ask("?name=ben");
  check("ten best results count: twelve wins make 250", table.rows[0].name === "Ann" && table.rows[0].points === 250 && table.rows[0].races === 12 && table.rows[0].wins === 12, table.rows);
  check("the asked driver's own line comes along", table.me?.name === "Ben" && table.me.rank === 2 && table.me.points === 200, table.me);
  check("a driver whose name isn't proven, and one who only left, aren't in it", table.total === 3 && !table.rows.some((r) => r.name === "Nobody"), table);
  await store(20, [row("Dan", 1), row("Ann", 2)]);
  check("a stored race shows at once", (await ask("?name=dan")).me?.points === 25);
  await store(21, [row("Dan", 1)]);
  check("a race driven alone gives no points", (await ask("?name=dan")).me?.points === 25);
  check("an unknown week and one to come are refused", (await championship(db, new URL("https://x/?week=2031-W05"), now)).status === 400 && (await championship(db, new URL("https://x/?week=x"), now)).status === 400);
  await db.prepare("INSERT INTO driver_bans (name_key, reason, banned_at) VALUES ('dan', '', 1)").run();
  check("a barred driver is out of the table", (await ask("?name=dan", now + 10 * 60_000)).me === null);

  const record = (await driverRecord(db, new URL("https://x/?name=cat"))).body as Record<string, unknown>;
  check("a driver's record counts the races they finished", record.starts === 12 && record.finishes === 1, record);

  const end = MONDAY + 7 * DAY;
  check("no medals while the week's last race may still be out", (await awardChampionship(db, end + FINAL_AFTER_MS - 1000)) === 0);
  await handleScheduled({ BOARD_DB: db } as unknown as Env, end + FINAL_AFTER_MS + 60_000);
  const medals = (await db.prepare("SELECT name_key, badge_type, event_id FROM driver_awards ORDER BY id").all<Record<string, string>>()).results;
  check("then the hourly cron gives the first three their medals", medals.map((m) => `${m.name_key}:${m.badge_type}:${m.event_id}`).join() === "ann:cup_gold:2027-W01,ben:cup_silver:2027-W01,cat:cup_bronze:2027-W01", medals);
  check("once", (await awardChampionship(db, end + 5 * HOUR)) === 0);
  const badges = await badgesOf(db, ["ann", "cat"], end + 5 * HOUR);
  check("the medal is a badge", badges.ann?.[0]?.type === "cup_gold" && badges.ann[0].count === 1 && badges.ann[0].events?.[0].event === "2027-W01" && badges.cat?.[0]?.type === "cup_bronze", badges);

  const before = fakeD1(schema(["0030_race_series.sql"]));
  await storeRaceResult(before, { id: "open-1-1", week: "2027-W01", kind: "open", trackId: "monza", vehicle: "gt3_evo", laps: 5, finishedMs: MONDAY, series: "a", combo: "race-a-2027-01-04" }, [row("Ann", 1), row("Ben", 2)], entrants);
  check("on a database without the new columns the result is still stored, and the table is empty", (await before.prepare("SELECT COUNT(*) AS n FROM race_cars").first<{ n: number }>())?.n === 2 && ((await championship(before, new URL("https://x/"), now)).body as { total: number }).total === 0);
}

async function screens(raced: { db: D1Database; combo: string; slot: { index: number; startsMs: number } }) {
  console.log("\nWhat the screens read");
  const asked: string[] = [];
  const races = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString(): string }) => ({
      fetch: async (r: Request) => {
        asked.push(`${id.toString()} ${new URL(r.url).search}`);
        return new Response(JSON.stringify(id.toString().endsWith("-s2") ? { waiting: 2, names: ["Z"] } : { waiting: 3, names: ["X", "Y"], seats: 20, spilled: id.toString() === `race-300-${nextSeriesSlot("b", at).index}` }));
      },
    }),
  };
  const at = raced.slot.startsMs + 2 * HOUR - 50 * 60_000;
  const w: SeriesWaiting = await seriesWaiting(races as unknown as Parameters<typeof seriesWaiting>[0], raced.db, new URL("https://librecorsa.org/api/races/waiting"), at);
  check("the next start of each race, with who is in it", RACE_SERIES_IDS.every((id) => w.series[id].index === nextSeriesSlot(id, at).index && w.series[id].race.series === id && w.series[id].names.join() === "X,Y"), w);
  check("every split counts", w.series.b.waiting === 5 && w.series.b.splits.join() === "3,2" && w.series.a.waiting === 3, w.series.b);
  check("Race B's and C's qualifying is their board, and Race A has none", (["b", "c"] as const).every((id) => w.series[id].race.combo !== undefined && w.series[id].qualifying.id === w.series[id].race.combo) && w.series.a.race.combo === undefined);
  check("the qualifying told for each race is on its car and circuit", RACE_SERIES_IDS.every((id) => w.series[id].qualifying.trackId === w.series[id].race.trackId && w.series[id].qualifying.vehicle === w.series[id].race.vehicle));
  check("the last grid drawn from Race C's board, quickest first", w.series.c.lastGrid?.cars === 4 && w.series.c.lastGrid.timesMs.join() === "91000,95000,97000,98000" && w.series.a.lastGrid === null, w.series.c.lastGrid);
  const soon = w.series.a.soon ?? [];
  check(
    "Race A's next four starts, a quarter of an hour apart, each on its own pair",
    w.series.a.then.length === 0 && soon.length === 4 && soon.every((s, i) => s.fromMs === w.series.a.startsMs + (i + 1) * 15 * 60_000 && s.trackId === seriesRace(seriesSlotFrom("a", s.fromMs).index)!.trackId && s.vehicle === seriesRace(seriesSlotFrom("a", s.fromMs).index)!.vehicle),
    soon,
  );
  check("the rest of the week for Race B, next week's for Race C", w.series.b.then.length === 6 && w.series.b.then[0].fromMs === MONDAY + DAY && w.series.c.then.length === 1 && w.series.c.then[0].fromMs === MONDAY + 7 * DAY, w.series.b.then);
  check("tomorrow is told on a Sunday too", (await seriesWaiting(races as unknown as Parameters<typeof seriesWaiting>[0], undefined, new URL("https://x/"), MONDAY + 6 * DAY + HOUR)).series.b.then.length === 1);

  const trial = sideTrialAt("classic", at)!;
  const physics = shippingLapPhysicsVersion(trial.vehicle, trial.trackId);
  for (const [name, ms] of [["Ann", 100_000], ["Ben", 102_900], ["Cat", 109_000]] as const) await addLap(raced.db, { name, trackId: trial.trackId, vehicle: trial.vehicle, physics, event: trial.id, ms });
  const spread = (await trialSpread(raced.db, new URL(`https://x/?event=${trial.id}`), at)).body as { drivers: number; spread: { fastestMs: number; bars: number[] } };
  check("the spread of a trial's laps", spread.drivers === 3 && spread.spread.fastestMs === 100_000 && spread.spread.bars[0] === 1 && spread.spread.bars[5] === 1, spread);
  check("no spread for a trial nobody can have driven", (await trialSpread(raced.db, new URL("https://x/?event=2027-W09-stage"), at)).status === 400 && (await trialSpread(raced.db, new URL("https://x/?event=x"), at)).status === 400);

  check(
    "the three races begin with their switch, or on the day it names",
    raceSeriesOn({ RACE_SERIES: "on" } as unknown as Env, 0) && !raceSeriesOn({} as Env, at) && !raceSeriesOn({ RACE_SERIES: "2027-01-04" } as unknown as Env, MONDAY - 1) && raceSeriesOn({ RACE_SERIES: "2027-01-04" } as unknown as Env, MONDAY) && !raceSeriesOn({ RACE_SERIES: "soon" } as unknown as Env, at),
  );
  const env = { ONLINE_RACES: "on", ONLINE_BOARD: "on", RACE_SERIES: "on", RACES: races, BOARD_DB: raced.db, GHOSTS: fakeR2() } as unknown as Env;
  const get = (path: string) => handleApi(new Request(`https://librecorsa.org${path}`, { headers: { Upgrade: "websocket" } }), env, new URL(`https://librecorsa.org${path}`));
  const sock = `?peer=peer_x&token=${token("x")}&v=${V}&sched=${RACE_SCHEDULE_VERSION}&sim=${SIM}`;
  // (the Worker's own clock: whichever tick is near now)
  const tick = Math.ceil(Date.now() / (SERIES_TICK_S * 1000)) + 1;
  const near = Array.from({ length: 12 }, (_, k) => tick + k);
  const raceTick = near.find((i) => seriesOfSlot(i) !== null)!;
  const noTick = near.find((i) => seriesOfSlot(i) === null)!;
  check("a race is entered by its number", (await get(`/api/races/${raceTick}${sock}`)).status === 200 && asked.at(-1)!.startsWith(`race-300-${raceTick} `) && asked.at(-1)!.includes("slotS=300"), asked.at(-1));
  check("a tick no race starts on is no race, and neither is one days ahead", (await get(`/api/races/${noTick}${sock}`)).status === 404 && (await get(`/api/races/${nextSeriesSlot("a", Date.now() + 2 * DAY).index}${sock}`)).status === 404);
  const waiting = (await (await get("/api/races/waiting")).json()) as { ok: boolean; series: Record<string, unknown> };
  check("the Races screen's answer has the three of them", waiting.ok && Object.keys(waiting.series).join() === "a,b,c", Object.keys(waiting));
  const lapsOf = async (event: string) => (await get(`/api/laps?track=${trial.trackId}&vehicle=${trial.vehicle}&physics=${physics}&event=${event}`)).status;
  check("qualifying and side trials have boards, made-up ids don't", (await lapsOf("race-a-2027-01-04")) === 200 && (await lapsOf(trial.id)) === 200 && (await lapsOf("race-d-2027-01-04")) === 400 && (await lapsOf("2027-W01-x")) === 400);

  const ghosts = fakeR2();
  const ids = (await raced.db.prepare("SELECT id FROM laps WHERE event = ?").bind(raced.combo).all<{ id: string }>()).results.map((r) => r.id);
  for (const id of ids) ghosts.objects.set(`laps/${id}.json`, "{}");
  const over = MONDAY + 7 * DAY + QUALIFYING_KEPT_MS;
  const lapCount = async () => (await raced.db.prepare("SELECT COUNT(*) AS n FROM laps").first<{ n: number }>())!.n;
  const all = await lapCount();
  // (Fay's, on the board of the week before, went by the time this one's may go)
  await pruneQualifying({ db: raced.db, ghosts }, over - 1);
  check("a qualifying board stays up a week after its last race", (await raced.db.prepare("SELECT COUNT(*) AS n FROM laps WHERE event = ?").bind(raced.combo).first<{ n: number }>())?.n === ids.length && ids.length === 4);
  await pruneQualifying({ db: raced.db, ghosts }, over);
  check("then its laps and ghosts go, and nobody else's", (await lapCount()) === all - ids.length - 1 && ghosts.objects.size === 0, { all, left: await lapCount() });
}

async function main() {
  check("a missed stop costs a room's race what it did", MISSED_STOP_S === 30 && RACE_SERIES.c.missedStopS === 60);
  check("a race on a five-minute tick is the series' own", qualifyingChallenge("c", MONDAY).id === "race-c-2027-01-04" && raceSlot(seriesSlotFrom("c", MONDAY).index, SERIES_TICK_S).startsMs === MONDAY + 20 * 60_000);
  const raced = await raceC();
  await rejoinAndSleep();
  await championshipChecks();
  await screens(raced);
  if (failures.length > 0) {
    console.log(`\n${failures.length} failed:\n${failures.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log("\nAll passed");
}

void main();
