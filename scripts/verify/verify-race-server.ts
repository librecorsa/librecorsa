/**
 * Headless checks of the race server (cloudflare/api/race.ts), which stands in for the host of a scheduled race:
 * it takes entrants until shortly before the lights, makes the grid, answers clock pings, passes each car's state
 * and pings on to the others, and lets nobody speak as another car or as the server.
 *
 *   npx tsx scripts/verify/verify-race-server.ts
 *
 * The Durable Object's state and sockets are stood in for by plain objects, and its clock is the test's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleApi, onlineConfig, raceSlotSeconds } from '../../cloudflare/api/index';
import { MAX_RACERS, RACE_SERVER_ID, RaceServer } from '../../cloudflare/api/race';
import type { Env } from '../../cloudflare/api/types';
import { nextRaceSlot, RACE_COUNTDOWN_MS, RACE_JOIN_CUTOFF_MS, RACE_SCHEDULE_VERSION, raceSlot, type RaceSlot } from '../../src/lib/net/race-schedule';
import { isLongRaceSlot, racesFrom, scheduledRace } from '../../src/lib/net/race-rotation';
import { challengeAt } from '../../src/lib/net/weekly-challenge';
import { lapPhysicsVersion } from '../../src/lib/sim/lap-types';
import { gridOrder } from '../../cloudflare/api/race';
import {
  encodeState,
  MAX_STATE_PACKETS_PER_S,
  PROTOCOL_VERSION,
  sanitizeControl,
  startTypeForClass,
  stateInfoJson,
  VEHICLE_CLASS_BY_MODEL,
  vehicleClassOf,
  type ControlMessage,
  type LobbyState,
  type MpStartType,
  type RaceStartInfo,
} from '../../src/lib/net/wire';
import type { CarClassId } from '../../src/lib/cars/car-registry';
import { MultiplayerRace } from '../../src/lib/sim/race-session';
import type { StatePacketFields } from '../../src/lib/net/state-codec';
import { sha256Hex } from '../../cloudflare/api/board';
import { driverRecord, storeRaceResult } from '../../cloudflare/api/results';
import type { R2Bucket } from '../../cloudflare/api/types';
import type { OfficialResultRow } from '../../src/lib/net/wire';
import { parseDriverRecord, parseRaceWaiting, parseScheduledRace, parseWeekRaceResults } from '../../src/lib/net/race-results';
import { FakeSocket, fakeD1, fakeState } from '../lib/fake-cloudflare';
import { gridSlotsOf, raceSeatsOn } from '../../src/lib/net/grid-slots';
import { MAX_BUNDLE_BYTES } from '../../src/lib/net/state-codec';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

// Workers runtime global used by RaceServer for edge WebSocket keepalive auto-response
Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
});

const SLOT_S = 900;
/** A slot's race as the server sets it (`race`), in the challenge week it starts in */
const raceRules = (at: RaceSlot) => ({ ...challengeAt(at.startsMs), race: scheduledRace(at.index, SLOT_S) });
// 12:30 on 11 Nov 2026: the race at half past, the week's own (the race at 12:00 is the hourly long race, timed)
const slot = raceSlot(Math.ceil(Date.UTC(2026, 10, 11, 12, 30) / (SLOT_S * 1000)), SLOT_S);
const rules = raceRules(slot);
let nowMs = slot.startsMs - 10 * 60_000;
const token = (c: string) => c.repeat(16);

const packet = (peerId: string, over: Record<string, unknown> = {}) => ({
  peerId,
  driverCode: 'ABC',
  teamColorHex: '#112233',
  timestampMs: 1000,
  pos: [1, 2, 3],
  quat: [0, 0, 0, 1],
  linVel: [10, 0, 0],
  angVel: [0, 0, 0],
  steerAngle: 0,
  wheelRPMs: [100, 100, 100, 100],
  throttle: 1,
  brake: 0,
  trackS: 50,
  speedKmh: 36,
  ...over,
});
/** A car state as the game sends it: binary, with its slow fields */
const carState = (p: Record<string, unknown>) => encodeState(p as unknown as StatePacketFields, stateInfoJson(p as unknown as StatePacketFields));
const V = String(PROTOCOL_VERSION);
const lobbyOf = (ws: FakeSocket): LobbyState | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === 'lobby')?.lobby as LobbyState | undefined;
const startOf = (ws: FakeSocket): RaceStartInfo | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === 'start')?.start as RaceStartInfo | undefined;
const states = (ws: FakeSocket) => ws.sent.filter((m) => typeof m.peerId === 'string');
/** The first race slot from `slot` on (a week at most) whose race is in a car of `classId` */
const slotOfClass = (classId: CarClassId): RaceSlot | null => {
  for (let w = 0; w < 7 * 96; w++) {
    const at = raceSlot(slot.index + w, SLOT_S);
    // (a race over laps: the hourly long race is timed, checked on its own)
    if (!isLongRaceSlot(at.index, SLOT_S) && vehicleClassOf(raceRules(at).race.vehicle) === classId) return at;
  }
  return null;
};

async function main() {
  const state = fakeState();
  // The week's challenge times: Bea has one, so she starts ahead of Al, who joined first
  const db = fakeD1(['0001_lap_boards.sql', '0002_race_results.sql'].map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8')).join('\n'));
  await db
    .prepare("INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES ('x', ?, ?, ?, '', 'pro', 'full', 'dry', 'soft', 'bea', 'Bea', 'BEA', 90000, 1, 1, 1, 1, 1)")
    .bind(rules.race.trackId, rules.race.vehicle, lapPhysicsVersion(rules.race.vehicle, rules.race.trackId))
    .run();
  // The board reads, counted: the grid takes one query for the race, whoever is in it
  let lapQueries = 0;
  const countingDb = new Proxy(db, {
    get: (target, key) =>
      key === 'prepare'
        ? (sql: string) => {
            if (/FROM laps/.test(sql)) lapQueries++;
            return target.prepare(sql);
          }
        : (target as unknown as Record<string | symbol, unknown>)[key],
  });
  let server = new RaceServer(state, { BOARD_DB: countingDb } as unknown as Env, () => nowMs, 'inline');
  const join_ = async (peer: string, tok: string, name?: string) => {
    const ws = new FakeSocket();
    await server.connect(ws, peer, tok, slot, V);
    if (name && ws.closed === null) {
      await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.slice(0, 3), color: '#00FF00', vehicle: rules.race.vehicle }, from: peer }));
    }
    return ws;
  };

  const before = await (await server.fetch(new Request('https://librecorsa.test/api/races/waiting?peek=1'))).json() as { waiting: number; names: string[] };
  check('a look at the race before anyone joins: nobody waiting, and nothing set up', before.waiting === 0 && before.names.length === 0 && state.alarmMs === null, JSON.stringify(before));
  const al = await join_('peer_al', token('a'), 'Al');
  check('an entrant is welcomed with the start time, then the lobby', al.sent[0].t === 'welcome' && al.sent[0].startsMs === slot.startsMs && sanitizeControl(al.sent[1].ctl)?.type === 'lobby' && al.sent[1].from === RACE_SERVER_ID);
  const welcomed = al.sent[0].race as { trackId: string; vehicle: string; laps: number; week: string; weekly: boolean } | undefined;
  check(
    'the welcome carries the race\'s circuit, car, laps and week, as the server set them',
    welcomed?.trackId === rules.race.trackId && welcomed.vehicle === rules.race.vehicle && welcomed.laps === rules.race.laps && welcomed.week === rules.id && welcomed.weekly === true,
    JSON.stringify(welcomed),
  );
  check('the grid alarm is set for 30 s before the lights', state.alarmMs === slot.startsMs - 30_000);
  const lobby = lobbyOf(al);
  check('the lobby names the server as host and the week\'s circuit, car and laps', lobby?.hostId === RACE_SERVER_ID && lobby.settings.trackId === rules.race.trackId && lobby.settings.vehicle === rules.race.vehicle && lobby.settings.laps === rules.race.laps && lobby.race === null);
  check('an entrant is in the lobby once it has said hello', lobby?.players.length === 1 && lobby.players[0].name === 'Al' && lobby.players[0].isHost === false);

  nowMs += 1000;
  const bea = await join_('peer_bea', token('b'), 'Bea');
  check('everyone sees a new entrant', lobbyOf(al)?.players.length === 2 && lobbyOf(bea)?.players.length === 2);
  const look = await (await server.fetch(new Request('https://librecorsa.test/api/races/waiting?peek=1'))).json() as { waiting: number; names: string[] };
  check('someone not in the race sees how many are waiting, and their names', look.waiting === 2 && look.names.join() === 'Al,Bea', JSON.stringify(look));
  check('a bad id or token is refused', (await join_('peer bad!', token('c'))).last()?.t === 'bad' && (await join_(RACE_SERVER_ID, token('c'))).last()?.t === 'bad' && (await join_('peer_c', 'short')).last()?.t === 'bad');
  check("someone else can't take an entrant's id", (await join_('peer_al', token('z'))).last()?.t === 'taken' && al.closed === null);

  check("the lobby says the server's protocol version", lobbyOf(bea)?.proto === PROTOCOL_VERSION);

  // Clock and delays
  al.sent.length = 0;
  bea.sent.length = 0;
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'ping', t0: 5 }, from: 'peer_al' }));
  const pong = al.sent.find((m) => sanitizeControl(m.ctl)?.type === 'pong');
  check('a ping is answered with the server\'s clock, to the sender only', pong?.from === RACE_SERVER_ID && (pong.ctl as { now: number }).now === nowMs && (pong.ctl as { t0: number }).t0 === 5 && !bea.sent.some((m) => m.from === RACE_SERVER_ID));
  check('and passed on, so cars can measure their delay to each other', bea.sent.length === 1 && bea.sent[0].from === 'peer_al' && sanitizeControl(bea.sent[0].ctl)?.type === 'ping');
  await server.webSocketMessage(bea, JSON.stringify({ ctl: { type: 'pong', t0: 5, now: 77 }, from: 'peer_bea', to: 'peer_al' }));
  check("a car's pong reaches the car it answers", al.sent[al.sent.length - 1].from === 'peer_bea' && al.sent[al.sent.length - 1].to === 'peer_al');

  // Nobody speaks as another car or as the server
  const n = bea.sent.length;
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'hello', name: 'Fake', code: 'FAK', color: '#000000' }, from: 'peer_bea' }));
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'lobby', lobby: { hostId: 'peer_al', settings: {}, players: [] } }, from: 'peer_al' }));
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'start', start: { id: 'x', lightsStartHostMs: 1, holdMs: 1, laps: 1, grid: [] } }, from: 'peer_al' }));
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'abort', id: 'x' }, from: 'peer_al' }));
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'ping', t0: 1 }, from: RACE_SERVER_ID }));
  await server.webSocketMessage(al, 'not json');
  check("a car can't speak as another, nor send a lobby, a start or an abort", bea.sent.length === n);

  // Before the race, cars are not passed on
  await server.webSocketMessage(al, carState(packet('peer_al')));
  check('before the race, car state is not passed on', states(bea).length === 0);

  // A late entrant, and one who left
  const cy = await join_('peer_cy', token('c'), 'Cy');
  check("and the names in the lobby are still their own", lobbyOf(cy)?.players.find((p) => p.peerId === 'peer_bea')?.name === 'Bea');
  // As the runtime does it: the socket is still listed while its close is handled
  cy.closing = true;
  await server.webSocketClose(cy, 1001);
  cy.closing = false;
  check('an entrant who leaves is gone from the lobby at once', lobbyOf(al)?.players.length === 2);
  const dee = await join_('peer_dee', token('d'));
  nowMs = slot.startsMs - RACE_JOIN_CUTOFF_MS + 1;
  check('too close to the lights nobody new is taken', (await join_('peer_late', token('e'), 'Late')).last()?.t === 'closed');

  // Driver keys: Al's owns his name on the board, Bea's is not the key her name was claimed with
  const keyAl = 'k'.repeat(40);
  const keyBea = 'b'.repeat(40);
  // Bea's claim is recent: it holds her name, so a race can't take it for another key
  await db
    .prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('al', ?, 1, 1), ('bea', ?, 1, ?)")
    .bind(await sha256Hex(keyAl), await sha256Hex('x'.repeat(40)), slot.startsMs)
    .run();
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'identify', driverKey: keyAl }, from: 'peer_al' }));
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'identify', driverKey: 'z'.repeat(40) }, from: 'peer_al' }));
  await server.webSocketMessage(bea, JSON.stringify({ ctl: { type: 'identify', driverKey: keyBea }, from: 'peer_bea' }));
  const keys = state.store.get('keys') as Record<string, string> | undefined;
  check('a driver key is kept as its SHA-256 only, and once per socket', keys?.peer_al === (await sha256Hex(keyAl)) && !JSON.stringify([...state.store.values()]).includes(keyAl));

  // The grid
  nowMs = slot.startsMs - RACE_COUNTDOWN_MS;
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'ping', t0: 9 }, from: 'peer_al' }));
  await server.webSocketMessage(bea, JSON.stringify({ ctl: { type: 'ping', t0: 9 }, from: 'peer_bea' }));
  lapQueries = 0;
  await server.alarm();
  check('the grid reads the boards once for the race (one D1 query, not one per entrant)', lapQueries === 1, String(lapQueries));
  const start = startOf(al);
  check('at the alarm everyone gets the same start', start !== undefined && JSON.stringify(start) === JSON.stringify(startOf(bea)));
  check('the start comes 30 s before the lights: the grid phase', start !== undefined && start.lightsStartHostMs - nowMs === 30_000);
  check('the lights are on the server\'s clock at the slot time', start?.lightsStartHostMs === slot.startsMs && start.trackId === rules.race.trackId && start.vehicle === rules.race.vehicle && start.laps === rules.race.laps);
  check('the grid: the fastest on the board of that circuit and car first, then the order they joined; no one who never said hello', start?.grid.join() === 'peer_bea,peer_al', start?.grid.join());
  check('every lobby from now on carries the race', lobbyOf(al)?.race?.id === start?.id);
  check(
    "an F1 week's race stands (#289): the lobby says so before the grid, the start too, with a hold after the fifth light",
    vehicleClassOf(rules.race.vehicle) === 'f1' && lobby?.settings.startType === 'standing' && start?.startType === 'standing' && start.holdMs >= 200 && lobbyOf(al)?.settings.startType === 'standing',
    `${lobby?.settings.startType} / ${start?.startType} / ${start?.holdMs}`,
  );
  nowMs += 10_000;
  check('someone new on the formed grid is not taken into this race (the server sends them to the next)', (await join_('peer_gus', token('g'), 'Gus')).last()?.t === 'started');
  nowMs -= 10_000;
  check('the room is set to close well after the race', (state.alarmMs ?? 0) > slot.startsMs + rules.race.laps * 60_000);
  void dee;

  // The race: state is passed on, cleaned, to the others
  check("the race has an open race's contact rule", start?.collisions === 'protected' && lobbyOf(bea)?.settings.collisions === 'protected', String(start?.collisions));
  bea.sent.length = 0;
  await server.webSocketMessage(al, carState(packet('peer_al', { quat: [0, 0, 0, 2], hz: true })));
  const relayed = states(bea)[0];
  check("a car's state reaches the others, cleaned, in binary", relayed?.peerId === 'peer_al' && relayed.binary === true && Math.abs((relayed.quat as number[])[3] - 1) < 1e-6 && relayed.driverCode === 'ABC');
  check('with its hazard flag', relayed?.hz === true);
  check('and never comes back to its sender', states(al).length === 0);
  await server.webSocketMessage(al, carState(packet('peer_bea')));
  await server.webSocketMessage(al, carState(packet('peer_al', { pos: [1, 2, Infinity] })));
  await server.webSocketMessage(al, carState(packet('peer_al', { pos: [1e9, 0, 0] })));
  // Text state is an older game's, which the server never let in: not passed on
  await server.webSocketMessage(al, JSON.stringify(packet('peer_al')));
  check("another car's state, an impossible one or one in text is dropped", states(bea).length === 1);
  for (let i = 0; i < 200; i++) await server.webSocketMessage(al, carState(packet('peer_al', { seq: i })));
  check('a flooding car is cut off', states(bea).length <= MAX_STATE_PACKETS_PER_S + 1, `${states(bea).length} passed of 201`);

  // The official result: Al finishes, Bea never does
  const laps = rules.race.laps;
  const lightsOut = (start?.lightsStartHostMs ?? 0) + 5000 + (start?.holdMs ?? 0);
  const raceId = start?.id ?? '';
  const finish = (ws: FakeSocket, from: string, over: Record<string, unknown> = {}) =>
    server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'finish', id: raceId, timeS: laps * 80, penaltyS: 5, laps, bestLapMs: 78_000, ...over }, from }));
  const results = (ws: FakeSocket) => ws.sent.map((m) => sanitizeControl(m.ctl)).filter((c) => c?.type === 'result') as Extract<ControlMessage, { type: 'result' }>[];
  nowMs = lightsOut + (laps * 80 + 5) * 1000;
  al.sent.length = 0;
  bea.sent.length = 0;
  await finish(bea, 'peer_bea');
  check('a finish from a car that sent no state in the race is refused', results(al).length === 0 && results(bea).length === 0);
  await server.webSocketMessage(bea, carState(packet('peer_bea', { race: { id: raceId, dist: 900, fin: null, best: null } })));
  await finish(al, 'peer_al', { timeS: laps * 20 });
  await finish(al, 'peer_al', { timeS: laps * 80 + 60 });
  await finish(al, 'peer_al', { laps: laps + 1 });
  await finish(al, 'peer_al', { id: 'race0' });
  await finish(al, 'peer_al', { laps: laps - 1, timeS: (laps - 1) * 80 });
  check('a finish sooner than laps of a believable lap, in the future, over the distance, short of it as the first car home or of another race is refused', results(al).length === 0);
  const alarmBefore = state.alarmMs;
  await finish(al, 'peer_al');
  const provisional = results(bea)[0];
  check('a finish goes to everyone as a result that is not final yet', provisional !== undefined && !provisional.final && results(al).length === 1);
  check(
    'the result: finishers by time with the penalty in, the others after them, with their grid places',
    provisional?.rows[0].peer === 'peer_al' && provisional.rows[0].timeS === laps * 80 + 5 && provisional.rows[0].grid === 2 && provisional.rows[1].peer === 'peer_bea' && !provisional.rows[1].dnf && provisional.rows[1].grid === 1,
    JSON.stringify(provisional?.rows),
  );
  check('the alarm now closes the result 90 s after the first finish, before the room', state.alarmMs === nowMs + 90_000 && (alarmBefore ?? 0) > nowMs + 90_000, `${state.alarmMs} vs ${nowMs + 90_000}`);
  await finish(al, 'peer_al', { timeS: laps * 79 });
  check('the first report stands: a repeat only hears the result again', results(al).length === 2 && results(al)[1].rows[0].timeS === laps * 80 + 5);
  // Evicted meanwhile: a new instance on the same storage
  const revived = new RaceServer(state, { BOARD_DB: db } as unknown as Env, () => nowMs, 'inline');
  nowMs += 90_000;
  await revived.alarm();
  const final = results(bea).find((r) => r.final);
  check('90 s after the first finish the result is final, the car still out DNF (after an eviction too)', final !== undefined && final.rows[0].peer === 'peer_al' && final.rows[1].dnf && final.rows[1].timeS === null, JSON.stringify(final?.rows));
  check('then the alarm is back on the room close', state.alarmMs === slot.startsMs + (rules.race.laps * 4 + 10) * 60_000, String(state.alarmMs));
  const stored = await db.prepare('SELECT position, name_key, name, time_s, dnf, grid FROM race_cars ORDER BY position').all<{ position: number; name_key: string | null; name: string; time_s: number | null; dnf: number; grid: number }>();
  const storedRace = await db.prepare('SELECT week, kind, laps FROM races').first<{ week: string; kind: string; laps: number }>();
  check('the final result is stored: the race and a row per car', storedRace?.week === rules.id && storedRace.kind === 'open' && stored.results.length === 2 && stored.results[1].dnf === 1 && stored.results[0].time_s === laps * 80 + 5, JSON.stringify(stored.results));
  check('a name is credited only when its driver key proved it', stored.results[0].name_key === 'al' && stored.results[1].name_key === null && stored.results[1].name === 'Bea');
  await revived.alarm();
  check('a second alarm stores nothing twice', ((await db.prepare('SELECT COUNT(*) AS n FROM race_cars').first<{ n: number }>())?.n ?? 0) === 2 && results(bea).filter((r) => r.final).length === 1);
  server = revived;

  // Getting back in
  const back = await join_('peer_al', token('a'));
  check('a car on the grid gets back in on a new socket, and hears the race', back.sent[0].t === 'welcome' && lobbyOf(back)?.race?.id === start?.id && al.closed === 4001);
  check('and the result as it stands', results(back).some((r) => r.final));
  check('with the wrong token it does not', (await join_('peer_bea', token('q'))).last()?.t === 'taken');
  // A car whose socket dropped: out of the lobby, then back in it under its own name when it reconnects
  bea.closing = true;
  await server.webSocketClose(bea, 1006);
  bea.closing = false;
  check('a car whose socket dropped leaves the lobby', !lobbyOf(back)?.players.some((p) => p.peerId === 'peer_bea'));
  const beaBack = await join_('peer_bea', token('b'));
  check(
    'back on a new socket it is in everyone\'s lobby again, under the name it raced with',
    lobbyOf(back)?.players.find((p) => p.peerId === 'peer_bea')?.name === 'Bea' && lobbyOf(beaBack)?.players.some((p) => p.peerId === 'peer_bea') === true,
    JSON.stringify(lobbyOf(back)?.players.map((p) => p.name)),
  );
  check('nobody joins a race under way', (await join_('peer_new', token('n'), 'New')).last()?.t === 'started');

  // The end
  nowMs = slot.startsMs + (rules.race.laps * 4 + 10) * 60_000;
  await server.alarm();
  check('long after the race the room closes and forgets everything', state.sockets.every((s) => s.closed !== null) && state.store.size === 0 && state.alarmMs === null);

  // Nobody came
  const empty = fakeState();
  const quiet = new RaceServer(empty, {} as Env, () => nowMs, 'inline');
  nowMs = slot.startsMs - 60_000;
  const lone = new FakeSocket();
  await quiet.connect(lone, 'peer_lone', token('l'), slot, V);
  await quiet.webSocketClose(lone, 1001);
  lone.close();
  nowMs = slot.startsMs - RACE_COUNTDOWN_MS;
  await quiet.alarm();
  check('a race nobody is in at the alarm just closes', empty.store.size === 0);

  // Full
  const packed = fakeState();
  const busy = new RaceServer(packed, {} as Env, () => slot.startsMs - 60_000, 'inline');
  const seats = Math.min(MAX_RACERS, raceSeatsOn(rules.race.trackId));
  check('a race seats 24 cars, or fewer on a circuit whose grid has fewer slots', MAX_RACERS === 24 && seats === Math.min(24, gridSlotsOf(rules.race.trackId)), `${seats} on ${rules.race.trackId}`);
  const seated: FakeSocket[] = [];
  for (let i = 0; i < seats; i++) {
    const ws = new FakeSocket();
    seated.push(ws);
    await busy.connect(ws, `peer_${i}`, token('p'), slot, V);
  }
  const extra = new FakeSocket();
  await busy.connect(extra, 'peer_extra', token('p'), slot, V);
  check(`entrant ${seats + 1} is told the race is full`, extra.last()?.t === 'full' && seated.every((ws) => ws.last()?.t !== 'full'));
  // The hour's race at Chang (1 Mar 2027, the 2026 car's week): the grid's 13th slot is in the final hairpin, so 12 seats
  {
    const changSlot = raceSlot(Math.ceil(Date.UTC(2027, 2, 3, 18, 30) / (SLOT_S * 1000)), SLOT_S);
    const changRace = scheduledRace(changSlot.index, SLOT_S);
    const st = fakeState();
    let t = changSlot.startsMs - 40_000;
    const chang = new RaceServer(st, {} as Env, () => t, 'inline');
    const in12: FakeSocket[] = [];
    for (let i = 0; i < 13; i++) {
      const ws = new FakeSocket();
      in12.push(ws);
      await chang.connect(ws, `peer_c${i}`, token('c'), changSlot, V);
      await chang.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name: `Driver ${i}`, code: 'DRV', color: '#123456', vehicle: changRace.vehicle }, from: `peer_c${i}` }));
    }
    check(
      'the weekly race at Chang seats 12: the 13th entrant is told the race is full',
      changRace.weekly && changRace.trackId === 'chang' && raceSeatsOn('chang') === 12 && in12[12].last()?.t === 'full' && in12.slice(0, 12).every((ws) => ws.last()?.t !== 'full'),
      `${changRace.trackId} ${changRace.vehicle} weekly=${changRace.weekly}`,
    );
    t = changSlot.startsMs - RACE_COUNTDOWN_MS;
    await chang.alarm();
    check('and its grid is those 12 cars', startOf(in12[0])?.grid.length === 12, String(startOf(in12[0])?.grid.length));
  }
  // Another version of the game: told to reload, before anything else is looked at
  const older = new FakeSocket();
  await busy.connect(older, 'peer_older', token('o'), slot, null);
  const newer = new FakeSocket();
  await busy.connect(newer, 'peer_newer', token('n'), slot, String(PROTOCOL_VERSION + 1));
  check('a game of another version (an older one says none) is told to reload', older.last()?.t === 'update' && newer.last()?.t === 'update' && older.closed !== null && newer.closed !== null);
  const oldSchedule = new FakeSocket();
  await busy.connect(oldSchedule, 'peer_old_sched', token('s'), slot, V, null, null);
  check('a game on the old schedule (no `sched`: 20-minute slots, the week\'s pair) is told to reload', oldSchedule.last()?.t === 'update' && oldSchedule.closed !== null);

  // The relay: one bundle per car per tick, with every other car's newest state
  {
    const st = fakeState();
    let t = slot.startsMs - 40_000;
    const ticks: (() => void)[] = [];
    const srv = new RaceServer(st, {} as Env, () => t, (run) => ticks.push(run));
    const n = Math.min(MAX_RACERS, raceSeatsOn(rules.race.trackId));
    const cars: FakeSocket[] = [];
    for (let i = 0; i < n; i++) {
      const ws = new FakeSocket();
      cars.push(ws);
      await srv.connect(ws, `peer_b${i}`, token(String.fromCharCode(97 + (i % 26))), slot, V);
      await srv.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name: `Driver ${i}`, code: 'DRV', color: '#123456', vehicle: rules.race.vehicle }, from: `peer_b${i}` }));
    }
    t = slot.startsMs - RACE_COUNTDOWN_MS;
    await srv.alarm();
    const raceId = startOf(cars[0])?.id ?? '';
    check(`relay: ${n} cars on the grid`, startOf(cars[0])?.grid.length === n, String(startOf(cars[0])?.grid.length));
    const send = async (seq: number, info: boolean) => {
      for (let i = 0; i < n; i++) {
        const p = packet(`peer_b${i}`, { seq, vehicle: rules.race.vehicle, trackId: rules.race.trackId, race: { id: raceId, dist: 100 + i, fin: null, best: null } });
        await srv.webSocketMessage(cars[i], info ? carState(p) : encodeState(p as unknown as StatePacketFields));
      }
    };
    for (const ws of cars) ws.sent.length = 0;
    t += 10;
    await send(1, true);
    check('relay: nothing goes out before the tick, and one tick is due', cars.every((ws) => ws.binaryMessages === 0) && ticks.length === 1, String(ticks.length));
    t += 40;
    ticks.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    const bundleOk = cars.every((ws, i) => ws.binaryMessages === 1 && ws.bundles === 1 && states(ws).length === n - 1 && !states(ws).some((m) => m.peerId === `peer_b${i}`));
    check(`relay: at the tick each car gets ONE bundle with the ${n - 1} others' states, not its own`, bundleOk, `${cars[0].binaryMessages} messages, ${states(cars[0]).length} states`);
    check('relay: a bundle with every car\'s slow fields fits one WebRTC-safe message', cars.every((ws) => ws.binaryBytes <= MAX_BUNDLE_BYTES), `${cars[0].binaryBytes} bytes`);
    for (const ws of cars) {
      ws.sent.length = 0;
      ws.binaryMessages = 0;
      ws.binaryBytes = 0;
    }
    // Two packets of a car in one tick: only the newer goes on (the slow fields known from before)
    t += 10;
    await send(2, false);
    await send(3, false);
    check('relay: one tick due however many packets came', ticks.length === 1, String(ticks.length));
    t += 40;
    ticks.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    const newest = cars.every((ws) => ws.binaryMessages === 1 && states(ws).length === n - 1 && states(ws).every((m) => m.seq === 3));
    check('relay: two packets of a car in a tick: its newer one only, still one message per car', newest, `${cars[0].binaryMessages} messages, seqs ${states(cars[0]).map((m) => m.seq).join(',')}`);
    check(`relay: without slow fields a tick of ${n - 1} cars is under 2 kB`, cars[0].binaryBytes < 2048, `${cars[0].binaryBytes} bytes`);
  }

  // Through the API
  let routed = '';
  const races = { idFromName: (name: string) => ({ toString: () => name }), get: (id: { toString(): string }) => ({ fetch: async (r: Request) => ((routed = `${id.toString()} ${new URL(r.url).search}`), new Response('race')) }) };
  const live = { ONLINE_RACES: 'on', RACES: races } as unknown as Env;
  const api = (path: string, e: Env) => {
    const url = new URL(`https://librecorsa.org${path}`);
    return handleApi(new Request(url), e, url);
  };
  check('config: races on with the switch and the binding, every 15 minutes', onlineConfig(live).races && onlineConfig(live).raceSlotS === 900 && !onlineConfig({ ...live, ONLINE_RACES: 'off' }).races);
  check('config: the slot length can be set, within reason', raceSlotSeconds({ RACE_SLOT_S: '60' } as Env) === 60 && raceSlotSeconds({ RACE_SLOT_S: '1' } as Env) === 900);
  const VS = `v=${PROTOCOL_VERSION}&sched=${RACE_SCHEDULE_VERSION}`;
  const next = await api(`/api/races/next?peer=peer_x&token=aaaaaaaaaaaaaaaa&slot=1&slotS=1&${VS}`, live);
  const wanted = nextRaceSlot(Date.now(), 900).index;
  check('GET /api/races/next goes to the next race by the server\'s clock, whatever the caller says', (await next.text()) === 'race' && routed.startsWith(`race-900-${wanted} `) && routed.includes(`slot=${wanted}`) && routed.includes('slotS=900'), routed);
  check('a race far in the past or the future is not found', (await api(`/api/races/5?${VS}`, live)).status === 404 && (await api(`/api/races/${wanted + 50}?${VS}`, live)).status === 404);
  // A game from before (no `sched`), asking for the next race or for its 20-minute race back: a race server that only
  // tells it to reload, never a race
  routed = '';
  await api(`/api/races/next?peer=peer_x&token=aaaaaaaaaaaaaaaa&v=${PROTOCOL_VERSION}`, live);
  const oldNext = routed;
  routed = '';
  await api(`/api/races/${nextRaceSlot(Date.now(), 1200).index - 1}?peer=peer_x&token=aaaaaaaaaaaaaaaa&v=${PROTOCOL_VERSION}`, live);
  check('an old game (no `sched`) goes to the server that tells it to reload, for the next race and for one under way', oldNext.startsWith('race-update ') && routed.startsWith('race-update '), `${oldNext} | ${routed}`);
  {
    const refuser = new RaceServer(fakeState(), {} as Env, () => nowMs);
    let accepted: FakeSocket | null = null;
    Object.assign(globalThis, { WebSocketPair: class { 0 = new FakeSocket(); 1 = new FakeSocket(); constructor() { accepted = this[1]; } } });
    // (Node refuses a 101 Response: what matters is what the socket was told)
    await refuser.fetch(new Request(`https://librecorsa.test/api/races/123?peer=peer_x&token=aaaaaaaaaaaaaaaa&v=${PROTOCOL_VERSION}`, { headers: { Upgrade: 'websocket' } })).catch(() => null);
    const told = accepted as FakeSocket | null;
    check('and that server says "update" and closes, whatever slot was asked for', told !== null && told.last()?.t === 'update' && told.closed !== null, JSON.stringify(told?.sent));
  }
  // A look at the next races: three, as the server will run them, the first as its own server has it
  {
    const peeked = { ...scheduledRace(nextRaceSlot(Date.now(), 900).index, 900), trackId: 'vir' };
    const peekRaces = { idFromName: (name: string) => ({ toString: () => name }), get: () => ({ fetch: async () => new Response(JSON.stringify({ waiting: 2, names: ['Al', 'Bea'], race: peeked })) }) };
    const res = await api('/api/races/waiting', { ONLINE_RACES: 'on', RACES: peekRaces } as unknown as Env);
    const body = (await res.json()) as { now: number; startsMs: number; waiting: number; races: { index: number; startsMs: number; trackId: string; vehicle: string; laps: number; weekly: boolean; week: string; lapS?: number }[] };
    const want = racesFrom(nextRaceSlot(body.now, 900).index, 3, 900);
    check(
      'GET /api/races/waiting: the next three races with circuit, car, laps and start, and the server\'s clock',
      body.races.length === 3 && Math.abs(body.now - Date.now()) < 5000 && body.races.every((r, i) => r.index === want[i].index && r.startsMs === want[i].startsMs && r.laps > 0 && r.lapS === undefined) && body.races[1].trackId === want[1].trackId && body.waiting === 2,
      JSON.stringify(body.races.map((r) => `${r.index} ${r.trackId} ${r.vehicle}`)),
    );
    check('and the next one\'s pair is its own server\'s once it has one', body.races[0].trackId === 'vir');
    const client = parseRaceWaiting(body);
    check('the game reads the same races from it', client?.races.length === 3 && client.races.map((r) => r.trackId).join() === body.races.map((r) => r.trackId).join());
  }
  // A race kept by a server from before (no pair stored): nobody is taken in, and its alarm tells whoever is left to
  // reload and closes it
  {
    const st = fakeState();
    const old = raceSlot(nextRaceSlot(Date.now(), 1200).index, 1200);
    st.store.set('meta', { index: old.index, startsMs: old.startsMs });
    const srv = new RaceServer(st, {} as Env, () => old.startsMs - 5 * 60_000);
    const ws = new FakeSocket();
    await srv.connect(ws, 'peer_old', token('o'), old, V);
    check('a race kept from before the server chose the pairs takes nobody: told to reload', ws.last()?.t === 'update' && ws.closed !== null && st.store.has('meta') && (st.store.get('meta') as { pair?: unknown } | undefined)?.pair === undefined);
    await srv.alarm();
    check('and its alarm closes it without a grid', st.store.size === 0);
  }
  // The grid order
  {
    const times = new Map([['b', 90_000], ['c', 85_000]]);
    const order = [{ peer: 'a', joinedMs: 1 }, { peer: 'b', joinedMs: 2 }, { peer: 'c', joinedMs: 3 }, { peer: 'd', joinedMs: 4 }].sort(gridOrder(times)).map((e) => e.peer);
    const none = [{ peer: 'z', joinedMs: 9 }, { peer: 'y', joinedMs: 5 }].sort(gridOrder(new Map())).map((e) => e.peer);
    check('grid order: fastest board lap first, those without a time after in join order; nobody with a time: join order', order.join() === 'c,b,a,d' && none.join() === 'y,z');
  }
  check('races switched off: no race socket', (await api('/api/races/next', { ...live, ONLINE_RACES: 'off' })).status === 404);

  // A race everyone finishes: final at the last finish, no wait
  {
    const st = fakeState();
    let t = slot.startsMs - 60_000;
    const srv = new RaceServer(st, { BOARD_DB: db } as unknown as Env, () => t, 'inline');
    const a = new FakeSocket();
    const b = new FakeSocket();
    // The next hour's race: the week's again, so the same circuit, car and laps
    const slot2 = raceSlot(slot.index + 4, SLOT_S);
    // In before entries close (they close a little before the grid forms)
    t = slot2.startsMs - RACE_JOIN_CUTOFF_MS - 5_000;
    await srv.connect(a, 'peer_x', token('x'), slot2, V);
    await srv.connect(b, 'peer_y', token('y'), slot2, V);
    for (const [ws, peer, name] of [[a, 'peer_x', 'Xan'], [b, 'peer_y', 'Yul']] as const) {
      await srv.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.toUpperCase(), color: '#00FF00' }, from: peer }));
    }
    t = slot2.startsMs - RACE_COUNTDOWN_MS;
    await srv.alarm();
    const s0 = startOf(a);
    t = (s0?.lightsStartHostMs ?? 0) + 5000 + (s0?.holdMs ?? 0) + (laps * 90 + 10) * 1000;
    for (const [ws, peer, time] of [[a, 'peer_x', laps * 90], [b, 'peer_y', laps * 85]] as const) {
      await srv.webSocketMessage(ws, carState(packet(peer)));
      await srv.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'finish', id: s0?.id, timeS: time, penaltyS: 0, laps, bestLapMs: null }, from: peer }));
    }
    const last = results(a)[results(a).length - 1];
    check('everyone in: the result is final at once, and stored', last?.final === true && last.rows[0].peer === 'peer_y' && (st.alarmMs ?? 0) > t + 90_000, JSON.stringify(last));
  }

  // The hourly long race (#413): the hour's first race, a timed race of 30-45 minutes. A build from before timed races
  // (its socket without `timed=1`), or from before their pit stops (without `pits=1`), is told to update for it, and
  // only for it; the timed start, the result's close a lap and a half after the winner, the room's life from its time;
  // the races after it open on their own servers meanwhile
  {
    const longSlot = raceSlot(slot.index - 2, SLOT_S);
    const longRace = scheduledRace(longSlot.index, SLOT_S);
    const minutes = longRace.raceMinutes ?? 0;
    check(
      'long race: 12:00 is a timed race of 30-45 min on its own pair, its laps an estimate for an old build',
      isLongRaceSlot(longSlot.index, SLOT_S) && minutes >= 30 && minutes <= 45 && longRace.laps >= 10 && !longRace.weekly,
      `${longRace.trackId} ${longRace.vehicle} ${minutes} min ${longRace.laps} laps`,
    );
    const st = fakeState();
    let t = longSlot.startsMs - 5 * 60_000;
    // (no database: the results routes below count the races stored above only)
    const srv = new RaceServer(st, {} as Env, () => t, 'inline');
    const old = new FakeSocket();
    await srv.connect(old, 'peer_o', token('o'), longSlot, V, null, String(RACE_SCHEDULE_VERSION), {}, false);
    check('long race: a build without timed races is told to update and let go', old.last()?.t === 'update' && old.closed !== null && !st.sockets.some((s) => s === old && s.tags.includes('car')), JSON.stringify(old.sent));
    const noCrew = new FakeSocket();
    await srv.connect(noCrew, 'peer_n', token('n'), longSlot, V, null, String(RACE_SCHEDULE_VERSION), {}, true, false);
    check('long race: so is one with timed races but no pit crew in them', noCrew.last()?.t === 'update' && noCrew.closed !== null, JSON.stringify(noCrew.sent));
    const after = new FakeSocket();
    await new RaceServer(fakeState(), {} as Env, () => t, 'inline').connect(after, 'peer_o', token('o'), raceSlot(longSlot.index + 1, SLOT_S), V, null, String(RACE_SCHEDULE_VERSION), {}, false);
    const afterWelcome = after.sent.find((m) => m.t === 'welcome') as { race?: { raceMinutes?: number } } | undefined;
    check('long race: the same build still races the race over laps after it', afterWelcome !== undefined && afterWelcome.race?.raceMinutes === undefined && after.closed === null);
    // Through the socket's own request: `timed=1&pits=1`, `timed=1` alone, or neither
    {
      let accepted: FakeSocket | null = null;
      const saved = (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
      Object.assign(globalThis, { WebSocketPair: class { 0 = new FakeSocket(); 1 = new FakeSocket(); constructor() { accepted = this[1]; } } });
      const url = (flags: string, peer: string) =>
        `https://librecorsa.test/api/races/${longSlot.index}?peer=${peer}&token=${token(peer.slice(-1))}&v=${V}&sched=${RACE_SCHEDULE_VERSION}&slot=${longSlot.index}&slotS=${SLOT_S}${flags}`;
      const probe = new RaceServer(fakeState(), {} as Env, () => t, 'inline');
      await probe.fetch(new Request(url('', 'peer_p'), { headers: { Upgrade: 'websocket' } })).catch(() => null);
      const without = accepted as FakeSocket | null;
      await probe.fetch(new Request(url('&timed=1', 'peer_r'), { headers: { Upgrade: 'websocket' } })).catch(() => null);
      const timedOnly = accepted as FakeSocket | null;
      await probe.fetch(new Request(url('&timed=1&pits=1', 'peer_q'), { headers: { Upgrade: 'websocket' } })).catch(() => null);
      const withTimed = accepted as FakeSocket | null;
      Object.assign(globalThis, { WebSocketPair: saved });
      check(
        'long race: a socket without timed=1 and pits=1 hears "update", one with both the welcome',
        without?.last()?.t === 'update' && timedOnly?.last()?.t === 'update' && withTimed?.sent.some((m) => m.t === 'welcome') === true,
        `${JSON.stringify(without?.sent)} | ${JSON.stringify(timedOnly?.sent)} | ${JSON.stringify(withTimed?.sent.map((m) => m.t))}`,
      );
    }
    const a = new FakeSocket();
    const b = new FakeSocket();
    // (in just before entries close: a car not heard from for long is gone at the grid)
    t = longSlot.startsMs - RACE_JOIN_CUTOFF_MS - 5_000;
    await srv.connect(a, 'peer_a', token('a'), longSlot, V);
    await srv.connect(b, 'peer_b', token('b'), longSlot, V);
    const said = parseScheduledRace((a.sent.find((m) => m.t === 'welcome') as { race?: unknown } | undefined)?.race);
    check('long race: the welcome says its time, and the game reads it', said?.raceMinutes === minutes && said.laps === longRace.laps, JSON.stringify(said));
    for (const [ws, peer, name] of [[a, 'peer_a', 'Ann'], [b, 'peer_b', 'Ben']] as const) {
      await srv.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.toUpperCase(), color: '#00FF00' }, from: peer }));
    }
    t = longSlot.startsMs - RACE_COUNTDOWN_MS;
    await srv.alarm();
    const s0 = startOf(a);
    check('long race: the start carries its time (and the estimate as its laps)', s0?.raceMinutes === minutes && s0.laps === longRace.laps, JSON.stringify({ raceMinutes: s0?.raceMinutes, laps: s0?.laps }));
    check('long race: the room lives its time plus 20 minutes, not the laps\' 4 minutes each', st.alarmMs === longSlot.startsMs + (minutes + 20) * 60_000, `${st.alarmMs} vs ${longSlot.startsMs + (minutes + 20) * 60_000}`);
    // Meanwhile the next races open as ever, each on its own server: the one at 12:15 takes entries while this one runs
    const during = longSlot.startsMs + 5 * 60_000;
    const joiner = new FakeSocket();
    const lateHere = new FakeSocket();
    t = during;
    await new RaceServer(fakeState(), {} as Env, () => during, 'inline').connect(joiner, 'peer_j', token('j'), nextRaceSlot(during, SLOT_S), V);
    await srv.connect(lateHere, 'peer_l', token('l'), longSlot, V);
    check(
      'overlap: 5 minutes into the long race the next race is 12:15\'s, on another server, and takes a joiner; the long race tells a newcomer it started',
      nextRaceSlot(during, SLOT_S).index === longSlot.index + 1 && joiner.sent.some((m) => m.t === 'welcome') && lateHere.last()?.t === 'started',
    );
    const lightsOut = (s0?.lightsStartHostMs ?? 0) + (s0?.startType === 'rolling' ? 0 : 5000 + (s0?.holdMs ?? 0));
    const limitS = minutes * 60;
    for (const [ws, peer] of [[a, 'peer_a'], [b, 'peer_b']] as const) await srv.webSocketMessage(ws, carState(packet(peer)));
    // A finish before the time is up is refused (a build that raced the estimate's laps can't end it early)
    t = lightsOut + 10 * 60_000;
    await srv.webSocketMessage(a, JSON.stringify({ ctl: { type: 'finish', id: s0?.id, timeS: 590, penaltyS: 0, laps: 6, bestLapMs: 95_000 }, from: 'peer_a' }));
    check('long race: a finish before the time is up goes in no result', results(a).length === 0);
    // The winner: the lap after the time ran out; the close a lap and a half of its best lap after (135 s, not 90)
    const laps = Math.floor(limitS / 95) + 1;
    t = lightsOut + (limitS + 70) * 1000;
    await srv.webSocketMessage(a, JSON.stringify({ ctl: { type: 'finish', id: s0?.id, timeS: limitS + 60, penaltyS: 0, laps, bestLapMs: 90_000 }, from: 'peer_a' }));
    const firstFinishMs = t;
    check('long race: the winner\'s finish after the time is in the result, not final', results(a).length === 1 && results(a)[0].final === false);
    check('long race: the result closes 135 s after the first finish (1.5 of a 90 s best lap)', st.alarmMs === firstFinishMs + 135_000, `${st.alarmMs !== null && st.alarmMs !== undefined ? (st.alarmMs - firstFinishMs) / 1000 : 'none'} s`);
    // A car a lap down finishes its own lap 100 s after the winner: classified, the result final with everyone in
    t = firstFinishMs + 100_000;
    await srv.webSocketMessage(b, JSON.stringify({ ctl: { type: 'finish', id: s0?.id, timeS: limitS + 160, penaltyS: 0, laps: laps - 1, bestLapMs: 93_000 }, from: 'peer_b' }));
    const last = results(a)[results(a).length - 1];
    check(
      'long race: a car finishing 100 s after the winner is classified, not DNF, and the result is final',
      last?.final === true && last.rows.length === 2 && last.rows[1].peer === 'peer_b' && last.rows[1].dnf !== true,
      JSON.stringify(last?.rows.map((r) => [r.peer, r.laps, r.dnf])),
    );
  }

  // The results routes
  const withDb = { ...live, BOARD_DB: db } as unknown as Env;
  const weekRes = await api(`/api/races/results?week=${rules.id}`, withDb);
  const week = (await weekRes.json()) as { races: { podium: { name: string; position: number }[] }[]; standings: { name: string; starts: number; wins: number; podiums: number }[] };
  check('GET /api/races/results: the week\'s latest races with their podium, never cached', weekRes.status === 200 && weekRes.headers.get('Cache-Control') === 'no-store' && week.races.length === 2 && week.races.some((r) => r.podium[0]?.name === 'Al'), JSON.stringify(week.races));
  check('and the standings of proven drivers only', week.standings.length === 1 && week.standings[0].name === 'Al' && week.standings[0].wins === 1 && week.standings[0].podiums === 1 && week.standings[0].starts === 1, JSON.stringify(week.standings));
  const rec = (await (await api('/api/drivers/record?name=%20AL%20', withDb)).json()) as { starts: number; wins: number; podiums: number; bestFinish: number | null; name: string };
  check('GET /api/drivers/record: starts, wins, podiums and best finish, by the name\'s claim', rec.name === 'Al' && rec.starts === 1 && rec.wins === 1 && rec.podiums === 1 && rec.bestFinish === 1, JSON.stringify(rec));
  const parsedWeek = parseWeekRaceResults(week);
  const parsedRec = parseDriverRecord(rec);
  check("the game's client reads both answers", parsedWeek?.standings[0]?.name === 'Al' && parsedWeek.races.length === 2 && parsedRec?.wins === 1 && parsedRec.bestFinish === 1 && parseWeekRaceResults({ races: 'x' }) === null);
  const none = (await (await api('/api/drivers/record?name=Bea', withDb)).json()) as { starts: number; bestFinish: number | null };
  check('an unproven name has no record', none.starts === 0 && none.bestFinish === null, JSON.stringify(none));
  check('a bad week or no name is refused; without races or the database, no results', (await api('/api/races/results?week=x', withDb)).status === 400 && (await api('/api/drivers/record', withDb)).status === 400 && (await api(`/api/races/results?week=${rules.id}`, live)).status === 404 && (await api(`/api/races/results?week=${rules.id}`, { ...withDb, ONLINE_RACES: 'off' })).status === 404);

  // #295: a finisher's name is claimed at the result when nobody holds it (or its claim has lapsed), so a driver's
  // races count before their first board lap. The board's own claim (board.ts claimName), after its checks
  {
    const DAY = 86_400_000;
    const t0 = Date.UTC(2026, 10, 30, 12);
    const cdb = fakeD1(['0001_lap_boards.sql', '0002_race_results.sql', '0011_accounts.sql', '0012_driver_bans.sql'].map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8')).join('\n'));
    const deletedGhosts: string[] = [];
    const ghosts = { get: async () => null, put: async () => null, delete: async (k: string | string[]) => void deletedGhosts.push(...[k].flat()) } as unknown as R2Bucket;
    const hash = (k: string) => sha256Hex(k);
    let raceN = 0;
    /** One race, cars in finishing order: a name, its driver key if it showed one, and whether it failed to finish */
    const raceOf = async (cars: { name: string; key?: string; dnf?: boolean }[], finishedMs = t0) => {
      const rows: OfficialResultRow[] = [];
      const entrants: Record<string, { name: string; code: string; keyHash?: string }> = {};
      for (const [i, c] of cars.entries()) {
        const peer = `peer_c${i}`;
        rows.push({ peer, position: i + 1, timeS: c.dnf ? null : 300 + i, penaltyS: 0, laps: c.dnf ? 1 : 3, bestLapMs: null, dnf: c.dnf === true, grid: i + 1 });
        entrants[peer] = { name: c.name, code: c.name.slice(0, 3).toUpperCase(), keyHash: c.key ? await hash(c.key) : undefined };
      }
      await storeRaceResult(cdb, { id: `claim-${++raceN}`, week: rules.id, kind: 'open', trackId: 'chang', vehicle: 'mtr-496r', laps: 3, finishedMs }, rows, entrants, ghosts);
    };
    const record = async (name: string) =>
      (await driverRecord(cdb, new URL(`https://librecorsa.test/api/drivers/record?name=${encodeURIComponent(name)}`))).body as { starts: number; wins: number; podiums: number };
    const owner = (nameKey: string) => cdb.prepare('SELECT key_hash, claimed_at, last_seen, account_id FROM drivers WHERE name_key = ?').bind(nameKey).first<{ key_hash: string; claimed_at: number; last_seen: number; account_id: string | null }>();
    const credited = async (nameKey: string) => (await cdb.prepare('SELECT COUNT(*) AS n FROM race_cars WHERE name_key = ?').bind(nameKey).first<{ n: number }>())?.n ?? 0;
    const lap = (id: string, nameKey: string) =>
      cdb
        .prepare("INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, 'chang', 'mtr-496r', 2, '', 'pro', 'full', 'dry', 'soft', ?, ?, 'XXX', 90000, 1, 1, 1, 1, 1)")
        .bind(id, nameKey, nameKey)
        .run();
    const KEY_NIA = 'n'.repeat(43);
    const KEY_TOM = 't'.repeat(43);
    const KEY_THIEF = 'h'.repeat(43);
    const KEY_BANNED = 'q'.repeat(43);
    const KEY_LIA = 'l'.repeat(43);
    const KEY_LAPSED = 'p'.repeat(43);
    const KEY_ANA = 'a'.repeat(43);

    // A browser that made its key for this race, under a name nobody holds: two wins, both counted
    await raceOf([{ name: 'Nia', key: KEY_NIA }, { name: 'Driver' }]);
    const nia = await owner('nia');
    check('#295: a finisher with a new key and a free name claims it for that key at the result', nia?.key_hash === (await hash(KEY_NIA)) && nia.claimed_at === t0, JSON.stringify(nia));
    await raceOf([{ name: 'NIA ', key: KEY_NIA }], t0 + DAY);
    const niaRec = await record('Nia');
    check('#295: and both of their wins count in the record', niaRec.wins === 2 && niaRec.starts === 2 && niaRec.podiums === 2, JSON.stringify(niaRec));

    // A name another key holds stays uncredited, and its claim is untouched
    await cdb.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen, account_id) VALUES ('tom', ?, 1, ?, NULL)").bind(await hash(KEY_TOM), t0 - 10 * DAY).run();
    await lap('tom-lap', 'tom');
    await raceOf([{ name: 'Tom', key: KEY_THIEF }]);
    const tom = await owner('tom');
    check("#295: a name another key holds stays uncredited, its claim and laps untouched", (await credited('tom')) === 0 && tom?.key_hash === (await hash(KEY_TOM)) && (await record('Tom')).wins === 0 && (await cdb.prepare("SELECT id FROM laps WHERE id = 'tom-lap'").first()) !== null, JSON.stringify(tom));
    // Its owner racing under it keeps the claim alive
    await raceOf([{ name: 'Tom', key: KEY_TOM }], t0 + 2 * DAY);
    check('#295: the owner racing under a held name is credited and the claim counts as used', (await credited('tom')) === 1 && (await owner('tom'))?.last_seen === t0 + 2 * DAY);

    // Barred drivers claim nothing: by key (under another name) or by name
    await cdb.prepare("INSERT INTO driver_bans (name_key, key_hash, reason, banned_at) VALUES ('cheat', ?, 'x', 1), ('zed', NULL, 'x', 1)").bind(await hash(KEY_BANNED)).run();
    await raceOf([{ name: 'Bo', key: KEY_BANNED }, { name: 'Zed', key: 'z'.repeat(43) }]);
    check('#295: a barred key or a barred name claims nothing', (await owner('bo')) === null && (await owner('zed')) === null && (await credited('bo')) === 0 && (await credited('zed')) === 0);

    // No claim without a finish, under the stand-in name, under a refused name, or for a car without a key
    await raceOf([{ name: 'Driver', key: 'd'.repeat(43) }, { name: 'Admin', key: 'e'.repeat(43) }, { name: 'Kai' }, { name: 'Dan', key: 'f'.repeat(43), dnf: true }]);
    check('#295: no claim for a DNF, the stand-in "Driver", a refused name or a car that showed no key', (await owner('driver')) === null && (await owner('admin')) === null && (await owner('kai')) === null && (await owner('dan')) === null);

    // Two finishers under one free name: the first home claims it, the other stays uncredited
    await raceOf([{ name: 'Max', key: 'm'.repeat(43) }, { name: 'max', key: 'w'.repeat(43) }]);
    const maxRows = await cdb.prepare("SELECT position, name_key FROM race_cars WHERE race_id = ? ORDER BY position").bind(`claim-${raceN}`).all<{ position: number; name_key: string | null }>();
    check('#295: two cars under one free name: the first home claims it', (await owner('max'))?.key_hash === (await hash('m'.repeat(43))) && maxRows.results[0].name_key === 'max' && maxRows.results[1].name_key === null, JSON.stringify(maxRows.results));

    // A lapsed claim is taken as a first upload takes it: the lapsed owner's laps (and ghosts) go with their claim
    await cdb.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('lia', ?, 1, ?)").bind(await hash(KEY_LAPSED), t0 - 200 * DAY).run();
    await lap('lia-old', 'lia');
    await raceOf([{ name: 'Lia', key: KEY_LIA }]);
    check(
      '#295: a claim lapsed six months is taken by the finisher, and the laps left under it go',
      (await owner('lia'))?.key_hash === (await hash(KEY_LIA)) && (await credited('lia')) === 1 && (await cdb.prepare("SELECT id FROM laps WHERE id = 'lia-old'").first()) === null && deletedGhosts.includes('laps/lia-old.json'),
      JSON.stringify(deletedGhosts),
    );
    // A driver whose own claim lapsed keeps it, and their laps, by racing under it
    await cdb.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('ola', ?, 1, ?)").bind(await hash(KEY_LAPSED), t0 - 200 * DAY).run();
    await lap('ola-own', 'ola');
    await raceOf([{ name: 'Ola', key: KEY_LAPSED }]);
    check("#295: a driver racing under their own lapsed claim keeps it and their laps", (await owner('ola'))?.last_seen === t0 && (await cdb.prepare("SELECT id FROM laps WHERE id = 'ola-own'").first()) !== null && (await credited('ola')) === 1);
    // Even when another car in the same race finishes ahead under that name with a new key
    await cdb.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('uma', ?, 1, ?)").bind(await hash(KEY_LAPSED), t0 - 200 * DAY).run();
    await lap('uma-own', 'uma');
    await raceOf([{ name: 'Uma', key: 'u'.repeat(43) }, { name: 'Uma', key: KEY_LAPSED }]);
    const umaRows = await cdb.prepare('SELECT position, name_key FROM race_cars WHERE race_id = ? ORDER BY position').bind(`claim-${raceN}`).all<{ position: number; name_key: string | null }>();
    check(
      '#295: a name its lapsed owner races under in the same race is not taken by another car',
      (await owner('uma'))?.key_hash === (await hash(KEY_LAPSED)) && (await cdb.prepare("SELECT id FROM laps WHERE id = 'uma-own'").first()) !== null && umaRows.results[0].name_key === null && umaRows.results[1].name_key === 'uma',
      JSON.stringify(umaRows.results),
    );

    // A key on a player account brings the name it claims onto the account
    await cdb.prepare("INSERT INTO account_keys (key_hash, account_id, added_at) VALUES (?, 'acc1', 1)").bind(await hash(KEY_ANA)).run();
    await raceOf([{ name: 'Ana', key: KEY_ANA }]);
    check('#295: a key on an account claims the name onto the account', (await owner('ana'))?.account_id === 'acc1' && (await credited('ana')) === 1);
  }

  // The start follows the class of the week's car (#289): the GTs, the Hypercars, the prototypes and the stock cars roll, the rest stand. The
  // lobby says it before the grid forms and the start carries it, both as the game reads them (sanitizeControl)
  {
    const expected: Record<CarClassId, MpStartType> = {
      f1: 'standing',
      gt3: 'rolling',
      hypercar: 'rolling',
      proto: 'rolling',
      stock: 'rolling',
      classic: 'standing',
      road: 'standing',
      fs: 'standing',
    };
    check(
      'the class rule: GTs, Hypercars, prototypes and stock cars roll; single-seaters, classics and road cars stand',
      (Object.keys(expected) as CarClassId[]).every((c) => startTypeForClass(c) === expected[c]),
    );
    for (const classId of Object.keys(expected) as CarClassId[]) {
      const at = slotOfClass(classId);
      if (!at) {
        // A class with no car yet has no week; one with a car must be in the rotation
        check(`a ${classId} week of scheduled races within two years`, !Object.values(VEHICLE_CLASS_BY_MODEL).includes(classId));
        continue;
      }
      const vehicle = raceRules(at).race.vehicle;
      let t = at.startsMs - RACE_JOIN_CUTOFF_MS - 5_000;
      const srv = new RaceServer(fakeState(), {} as Env, () => t, 'inline');
      const a = new FakeSocket();
      const b = new FakeSocket();
      await srv.connect(a, 'peer_r1', token('r'), at, V);
      await srv.connect(b, 'peer_r2', token('s'), at, V);
      for (const [ws, peer, name] of [[a, 'peer_r1', 'Ros'], [b, 'peer_r2', 'Sam']] as const) {
        await srv.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.toUpperCase(), color: '#00FF00', vehicle }, from: peer }));
      }
      const before = lobbyOf(a)?.settings.startType;
      t = at.startsMs - RACE_COUNTDOWN_MS;
      await srv.alarm();
      const s0 = startOf(a);
      const want = expected[classId];
      check(
        `${classId} week (${vehicle}): a ${want} start, in the lobby before the grid and in the race`,
        before === want && s0?.startType === want && lobbyOf(b)?.settings.startType === want && (want === 'rolling' ? s0.holdMs === 0 : s0.holdMs >= 200),
        `${before} / ${s0?.startType} / hold ${s0?.holdMs}`,
      );
      if (want === 'rolling' && s0) {
        // The game takes it up as a room's rolling start: held in place through the grid phase, under way at the first
        // light (no five lights, no hold), the same zero race control counts from
        const mr = new MultiplayerRace(s0, 4000, 'peer_r1', { name: 'Ros', code: 'ROS', color: '#00FF00' }, []);
        const onGrid = mr.frame(s0.lightsStartHostMs - RACE_COUNTDOWN_MS);
        const atLight = mr.frame(s0.lightsStartHostMs);
        check(
          `${classId} week: the game holds the rolling grid for the 30 s grid phase, then races from the first light`,
          onGrid.phase === 'countdown' && onGrid.countdownS === 30 && atLight.phase === 'racing' && atLight.raceTimeS === 0,
          `${onGrid.phase} ${onGrid.countdownS} s / ${atLight.phase} ${atLight.raceTimeS} s`,
        );
      }
    }
  }

  // Duplicate / blank driver codes in a scheduled race lobby are normalized and deduplicated
  {
    const st = fakeState();
    const slot3 = raceSlot(slot.index + 1, SLOT_S);
    let t = slot3.startsMs - 60_000;
    const srv = new RaceServer(st, {} as Env, () => t, 'inline');
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    const s3 = new FakeSocket();
    await srv.connect(s1, 'peer_d1', token('1'), slot3, V);
    t += 100;
    await srv.connect(s2, 'peer_d2', token('2'), slot3, V);
    t += 100;
    await srv.connect(s3, 'peer_d3', token('3'), slot3, V);
    await srv.webSocketMessage(s1, JSON.stringify({ ctl: { type: 'hello', name: 'Driver', code: '', color: '#FF0000' }, from: 'peer_d1' }));
    await srv.webSocketMessage(s2, JSON.stringify({ ctl: { type: 'hello', name: 'Driver', code: '   ', color: '#00FF00' }, from: 'peer_d2' }));
    await srv.webSocketMessage(s3, JSON.stringify({ ctl: { type: 'hello', name: 'Éric', code: '', color: '#0000FF' }, from: 'peer_d3' }));
    const dupLobby = lobbyOf(s3);
    const codes = dupLobby?.players.map((p) => p.code) ?? [];
    check(
      'scheduled lobby normalizes blank codes and deduplicates colliding 3-letter codes',
      codes.length === 3 && new Set(codes).size === 3 && codes[2] === 'ERI' && codes.every((c) => /^[A-Z0-9]{3}$/.test(c)),
      codes.join(', '),
    );
  }

  // Lifecycle regressions: RaceServer.webSocketError runs steward.left, relayed.drop, and broadcastLobby once;
  // RaceServer.shut() cancels pending relay flush timers and empties StateRelay
  {
    const st = fakeState();
    const slot4 = raceSlot(slot.index + 2, SLOT_S);
    const pair4 = scheduledRace(slot4.index, SLOT_S);
    let t = slot4.startsMs - RACE_COUNTDOWN_MS - 5_000;
    const ticks: (() => void)[] = [];
    const srv = new RaceServer(st, { STEWARD_MODE: 'log' } as unknown as Env, () => t, (run) => ticks.push(run));
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    await srv.connect(s1, 'peer_e1', token('e'), slot4, V);
    await srv.connect(s2, 'peer_e2', token('f'), slot4, V);
    await srv.webSocketMessage(s1, JSON.stringify({ ctl: { type: 'hello', name: 'ErrOne', code: 'ER1', color: '#FF0000', vehicle: pair4.vehicle }, from: 'peer_e1' }));
    await srv.webSocketMessage(s2, JSON.stringify({ ctl: { type: 'hello', name: 'ErrTwo', code: 'ER2', color: '#00FF00', vehicle: pair4.vehicle }, from: 'peer_e2' }));
    t = slot4.startsMs - RACE_COUNTDOWN_MS;
    await srv.alarm();
    const raceStart = startOf(s1)!;
    t = slot4.startsMs + 10_000;

    // Queue a binary state from s1, then trigger webSocketError followed by webSocketClose
    const mkPkt = (peerId: string, seq: number) =>
      ({
        peerId,
        driverCode: 'ERR',
        teamColorHex: '#ff0000',
        timestampMs: t,
        sendDelayMs: 0,
        seq,
        pos: [100, 1, 20],
        quat: [0, 0, 0, 1],
        linVel: [40, 0, 0],
        angVel: [0, 0, 0],
        steerAngle: 0,
        wheelRPMs: [1000, 1000, 1000, 1000],
        throttle: 1,
        brake: 0,
        trackS: 200,
        speedKmh: 144,
        name: peerId,
        vehicle: pair4.vehicle,
        race: { id: raceStart.id, dist: 200, fin: null, best: null },
      }) as unknown as StatePacketFields;
    const p1 = mkPkt('peer_e1', 1);
    await srv.webSocketMessage(s1, encodeState(p1, stateInfoJson(p1)));
    const lobbiesBefore = s2.sent.filter((m) => sanitizeControl(m.ctl)?.type === 'lobby').length;
    const binBefore = s2.binaryMessages;
    s1.closing = true;
    await srv.webSocketError(s1);
    await srv.webSocketClose(s1, 1006);
    s1.closing = false;
    while (ticks.length > 0) ticks.shift()!();
    const lobbiesAfter = s2.sent.filter((m) => sanitizeControl(m.ctl)?.type === 'lobby').length;
    const latestLobby = lobbyOf(s2);
    check(
      'RaceServer.webSocketError drops relay state and broadcasts lobby once even if webSocketClose also fires',
      s1.closed === 1011 &&
        lobbiesAfter === lobbiesBefore + 1 &&
        latestLobby?.players.length === 1 &&
        latestLobby.players[0].peerId === 'peer_e2' &&
        s2.binaryMessages === binBefore,
      `closed=${s1.closed} lobbyDelta=${lobbiesAfter - lobbiesBefore} binDelta=${s2.binaryMessages - binBefore}`,
    );

    // Queue a state from s2, then shut the race down via room-close alarm -> pending flush timer is cancelled and relay cleared
    const p2 = mkPkt('peer_e2', 2);
    await srv.webSocketMessage(s2, encodeState(p2, stateInfoJson(p2)));
    const queuedTicks = ticks.length;
    t = slot4.startsMs + (pair4.laps * 4 + 15) * 60_000;
    await srv.alarm();
    let flushRanAfterShut = false;
    const origGetSockets = st.getWebSockets;
    st.getWebSockets = (...args) => {
      flushRanAfterShut = true;
      return origGetSockets(...args);
    };
    while (ticks.length > 0) ticks.shift()!();
    st.getWebSockets = origGetSockets;
    check(
      'RaceServer.shut() cancels pending relay flush timers and empties StateRelay',
      queuedTicks >= 1 && !flushRanAfterShut && st.store.size === 0 && s2.closed === 1000,
      `queuedTicks=${queuedTicks} flushRanAfterShut=${flushRanAfterShut} storeSize=${st.store.size}`,
    );
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll race server checks passed');
}

void main();
