/**
 * Online race control on the race server (cloudflare/api/race.ts with src/lib/net/steward, #251): the steward sees
 * the cars' states and contact reports, its calls go to every car and into the official result, its incidents go to
 * the log on D1, and the safety ratings are counted once at the final result.
 *
 *   npx tsx scripts/verify/verify-race-control-server.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RaceServer } from '../../cloudflare/api/race';
import type { D1Database, Env } from '../../cloudflare/api/types';
import { raceSlot, RACE_COUNTDOWN_MS, type RaceSlot } from '../../src/lib/net/race-schedule';
import { isLongRaceSlot, scheduledRace } from '../../src/lib/net/race-rotation';
import { encodeState, PROTOCOL_VERSION, sanitizeControl, stateInfoJson, vehicleClassOf, type ControlMessage, type LobbyState, type RaceStartInfo, type StewardCall } from '../../src/lib/net/wire';
import type { CarClassId } from '../../src/lib/cars/car-registry';
import type { StatePacketFields } from '../../src/lib/net/state-codec';
import { sha256Hex } from '../../cloudflare/api/board';
import { adminIncident, adminListIncidents, adminReviewIncident } from '../../cloudflare/api/steward-log';
import { FakeSocket, fakeD1, fakeState } from '../lib/fake-cloudflare';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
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
// The server logs a missing table as an error; the checks below look at the tables themselves
const quiet = console.error;

const SLOT_S = 900;
/** A scheduled race's rules as the server sets them: its pair */
const raceRules = (at: RaceSlot) => ({ race: scheduledRace(at.index, SLOT_S) });
// 12:30 on 11 Nov 2026: the race at half past, the week's (RISE in the 2026 prototype, an F1-class car)
const slot = raceSlot(Math.ceil(Date.UTC(2026, 10, 11, 12, 30) / (SLOT_S * 1000)), SLOT_S);
const rules = raceRules(slot);
const V = String(PROTOCOL_VERSION);
const token = (c: string) => c.repeat(16);
/** The first race slot from `slot` on (a week at most) whose race is in a car of `classId` */
const slotOfClass = (classId: CarClassId): RaceSlot | null => {
  for (let w = 0; w < 7 * 96; w++) {
    const at = raceSlot(slot.index + w, SLOT_S);
    // (a race over laps: the hourly long race is timed)
    if (!isLongRaceSlot(at.index, SLOT_S) && vehicleClassOf(raceRules(at).race.vehicle) === classId) return at;
  }
  return null;
};
const migrations = (...files: string[]) => files.map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8')).join('\n');
const SCHEMA = migrations('0001_lap_boards.sql', '0002_race_results.sql', '0011_accounts.sql', '0012_driver_bans.sql', '0013_race_control.sql', '0019_safety_ghost.sql');

const controls = (ws: FakeSocket): ControlMessage[] => ws.sent.map((m) => sanitizeControl(m.ctl)).filter((c): c is ControlMessage => c !== null);
const stewardCalls = (ws: FakeSocket): StewardCall[] => controls(ws).flatMap((c) => (c.type === 'steward' ? [c.call] : []));
const lobbyOf = (ws: FakeSocket): LobbyState | undefined => [...controls(ws)].reverse().find((c) => c.type === 'lobby')?.lobby as LobbyState | undefined;
const startOf = (ws: FakeSocket): RaceStartInfo | undefined => [...controls(ws)].reverse().find((c) => c.type === 'start')?.start as RaceStartInfo | undefined;
const lastResult = (ws: FakeSocket) => [...controls(ws)].reverse().find((c) => c.type === 'result') as Extract<ControlMessage, { type: 'result' }> | undefined;
const states = (ws: FakeSocket) => ws.sent.filter((m) => typeof m.peerId === 'string');

interface Setup {
  server: RaceServer;
  state: ReturnType<typeof fakeState>;
  db: D1Database;
  al: FakeSocket;
  bea: FakeSocket;
  start: RaceStartInfo;
  lightsOut: number;
  setNow: (ms: number) => void;
  now: () => number;
}

const KEY_AL = 'k'.repeat(40);
const KEY_BEA = 'b'.repeat(40);

/** Al and Bea on the grid of the race at `at` (this file's F1 week unless given); `lightsOut` as the cars count it */
/** A stored rating: its value (three races), or the row's columns */
type Rating = number | { sr: number; races: number; ghosted?: number; ghost_count?: number };

async function setup(env: Record<string, string>, ratings: Record<string, Rating> = {}, at: RaceSlot = slot, lateRatings: Record<string, Rating> = {}): Promise<Setup> {
  const vehicle = raceRules(at).race.vehicle;
  let nowMs = at.startsMs - 10 * 60_000;
  const state = fakeState();
  const db = fakeD1(SCHEMA);
  const rate = async (all: Record<string, Rating>) => {
    for (const [key, rating] of Object.entries(all)) {
      const r = typeof rating === 'number' ? { sr: rating, races: 3 } : rating;
      await db
        .prepare('INSERT INTO safety_ratings (identity, sr, races, updated_ms, ghosted, ghost_count) VALUES (?, ?, ?, 1, ?, ?)')
        .bind(`key:${await sha256Hex(key)}`, r.sr, r.races, r.ghosted ?? 0, r.ghost_count ?? 0)
        .run();
    }
  };
  await rate(ratings);
  const server = new RaceServer(state, { BOARD_DB: db, ...env } as unknown as Env, () => nowMs, 'inline');
  const join_ = async (peer: string, tok: string, name: string, key: string) => {
    const ws = new FakeSocket();
    await server.connect(ws, peer, tok, at, V);
    await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.slice(0, 3), color: '#00FF00', vehicle }, from: peer }));
    await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'identify', driverKey: key }, from: peer }));
    return ws;
  };
  const al = await join_('peer_al', token('a'), 'Al', KEY_AL);
  nowMs += 1000;
  const bea = await join_('peer_bea', token('b'), 'Bea', KEY_BEA);
  // Ratings the sockets never saw (stored after the cars proved their keys): only the grid's own look-up finds them
  await rate(lateRatings);
  nowMs = at.startsMs - RACE_COUNTDOWN_MS;
  // Still here when the grid is made
  await server.webSocketMessage(al, JSON.stringify({ ctl: { type: 'ping', t0: 1 }, from: 'peer_al' }));
  await server.webSocketMessage(bea, JSON.stringify({ ctl: { type: 'ping', t0: 1 }, from: 'peer_bea' }));
  await server.alarm();
  const start = startOf(al)!;
  // A rolling start goes at the first light; a standing one five lights and the hold later (race-session.ts)
  const lightsOut = start.startType === 'rolling' ? start.lightsStartHostMs : start.lightsStartHostMs + 5000 + start.holdMs;
  return { server, state, db, al, bea, start, lightsOut, setNow: (ms) => (nowMs = ms), now: () => nowMs };
}

/** A car's binary state at race clock `t`, stamped on its own clock (`clockMs` ahead) */
function stateOf(start: RaceStartInfo, peer: string, t: number, clockMs: number, z: number, vz: number, brake: number, seq: number) {
  const p = {
    peerId: peer,
    driverCode: peer === 'peer_al' ? 'AL' : 'BEA',
    teamColorHex: '#112233',
    name: peer === 'peer_al' ? 'Al' : 'Bea',
    vehicle: start.vehicle,
    timestampMs: t + clockMs,
    seq,
    pos: [0, 0, z],
    quat: [0, 0, 0, 1],
    linVel: [0, 0, vz],
    angVel: [0, 0, 0],
    steerAngle: 0,
    wheelRPMs: [1, 1, 1, 1],
    throttle: brake > 0 ? 0 : 1,
    brake,
    trackS: z % 3000,
    speedKmh: vz * 3.6,
    race: { id: start.id, dist: z, fin: null, best: null },
  };
  return encodeState(p as unknown as StatePacketFields, stateInfoJson(p as unknown as StatePacketFields));
}

let seq = 0;
/**
 * From `fromMs` to `toMs` (race clock) both cars at 20 Hz: Bea ahead at 40 m/s, braking around each punt time; Al 5 m
 * behind her at each punt, closing at 10 m/s over the 3 s before it. Bea reports each touch.
 */
async function race(s: Setup, fromMs: number, toMs: number, punts: number[]) {
  const bz = (t: number) => 2000 + 40 * ((t - s.lightsOut) / 1000);
  for (let t = fromMs; t <= toMs; t += 50) {
    const near = punts.find((p) => t > p - 3000 && t <= p);
    const after = punts.some((p) => t > p && t < p + 3000);
    const alZ = near !== undefined ? bz(t) - 5 - ((near - t) / 1000) * 10 : bz(t) - (after ? 8 : 40);
    const alV = near !== undefined ? 50 : 40;
    const braking = punts.some((p) => Math.abs(t - p) < 800) ? 0.8 : 0;
    s.setNow(t + 30);
    await s.server.webSocketMessage(s.al, stateOf(s.start, 'peer_al', t, 4000, alZ, alV, 0, seq++));
    await s.server.webSocketMessage(s.bea, stateOf(s.start, 'peer_bea', t, -2000, bz(t), 40, braking, seq++));
    for (const p of punts) {
      if (t === p) await s.server.webSocketMessage(s.bea, JSON.stringify({ ctl: { type: 'contact', id: s.start.id, other: 'peer_al', t: p + 15, closing: 10 }, from: 'peer_bea' }));
    }
  }
}

/** A believable race time for the race's laps (the race server refuses one faster than a lap can be), plus `extraS` */
const raceTime = (s: Setup, extraS: number) => (0.6 * 600 * s.start.laps) / (s.start.laps + 0.5) + 20 + extraS;

/** A car takes the flag at `raceTime(extraS)`, the server's clock just after */
async function finish(s: Setup, ws: FakeSocket, peer: string, extraS: number, over: Record<string, unknown> = {}) {
  const timeS = raceTime(s, extraS);
  s.setNow(Math.max(s.now(), s.lightsOut + (timeS + 1) * 1000));
  await s.server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'finish', id: s.start.id, timeS, penaltyS: 0, laps: s.start.laps, bestLapMs: 60000, ...over }, from: peer }));
}

async function main() {
  console.error = () => {};
  // -------------------------------------------------------------------------------------------------------------------
  // Enforced: a punt, then two more (disqualified)
  // -------------------------------------------------------------------------------------------------------------------
  {
    const s = await setup({ STEWARD_MODE: 'enforce' }, { [KEY_AL]: 72 });
    const al = lobbyOf(s.bea)?.players.find((p) => p.peerId === 'peer_al');
    const bea = lobbyOf(s.bea)?.players.find((p) => p.peerId === 'peer_bea');
    check('lobby: a rated driver shows their safety rating once identified, a new one none', al?.sr === 72 && bea?.sr === undefined, `${al?.sr} / ${bea?.sr}`);
    const p1 = s.lightsOut + 40_000;
    await race(s, s.lightsOut + 30_000, p1 + 6000, [p1]);
    const calls = stewardCalls(s.al);
    const pen = calls.find((c) => c.kind === 'time_penalty');
    check('enforced: the punt is under investigation, then 5 s and a 5 s ghost for Al', calls[0]?.kind === 'investigation' && pen?.peer === 'peer_al' && pen.seconds === 5 && pen.ghostS === 5, JSON.stringify(calls));
    check('enforced: every car hears the call', JSON.stringify(stewardCalls(s.bea)) === JSON.stringify(calls));
    const rows = await s.db.prepare('SELECT * FROM steward_incidents').all<{ kind: string; fault: string; applied: number; car_a: string; car_b: string; data: string; calls: string }>();
    const row = rows.results[0];
    check('enforced: the incident is logged on D1 with the names raced, fault and calls', rows.results.length === 1 && row.kind === 'contact' && row.fault?.endsWith('Al') && row.applied === 1 && row.car_a.endsWith('Al') && row.car_b.endsWith('Bea') && JSON.parse(row.calls).some((c: { kind: string }) => c.kind === 'time_penalty'), JSON.stringify({ ...row, data: undefined }));
    const data = JSON.parse(row?.data ?? '{}');
    check('enforced: the log keeps both cars’ states around it, and their names', (data.samples?.peer_al?.length ?? 0) > 40 && (data.samples?.peer_bea?.length ?? 0) > 40 && data.cars?.peer_bea?.name === 'Bea');

    const p2 = p1 + 20_000;
    const p3 = p2 + 20_000;
    await race(s, p1 + 6050, p3 + 6000, [p2, p3]);
    const all = stewardCalls(s.bea);
    check('enforced: the third penalised collision disqualifies Al', all.filter((c) => c.kind === 'time_penalty' && c.peer === 'peer_al').length === 3 && all.some((c) => c.kind === 'dq' && c.peer === 'peer_al'));
    s.bea.sent.length = 0;
    await race(s, p3 + 6050, p3 + 7000, []);
    check('enforced: a disqualified car’s state goes to nobody', !states(s.bea).some((m) => m.peerId === 'peer_al'));

    // Bea finishes; Al, out of the race, never does: the result is due at once
    await finish(s, s.bea, 'peer_bea', 0, { tl: 2 });
    const res = lastResult(s.bea);
    check('result: final as soon as the only car still out is disqualified', res?.final === true, String(res?.final));
    const rAl = res?.rows.find((r) => r.peer === 'peer_al');
    const rBea = res?.rows.find((r) => r.peer === 'peer_bea');
    check('result: Al disqualified, classified last, with race control’s 15 s', rAl?.dq === true && rAl.dnf === true && rAl.position === 2 && rAl.penaltyS === 15 && rBea?.position === 1);
    const cars = await s.db.prepare('SELECT name, dq, dnf FROM race_cars ORDER BY position').all<{ name: string; dq: number; dnf: number }>();
    check('result on D1: the disqualified car is stored dq and dnf', cars.results[1]?.name === 'Al' && cars.results[1].dq === 1 && cars.results[1].dnf === 1);

    const ratings = await s.db.prepare('SELECT identity, sr, races FROM safety_ratings ORDER BY identity').all<{ identity: string; sr: number; races: number }>();
    const raced = await s.db.prepare('SELECT identity, sr_before, sr_after, points FROM safety_races').all<{ identity: string; sr_before: number; sr_after: number; points: number }>();
    const alId = `key:${await sha256Hex(KEY_AL)}`;
    const beaId = `key:${await sha256Hex(KEY_BEA)}`;
    const alR = raced.results.find((r) => r.identity === alId);
    const beaR = raced.results.find((r) => r.identity === beaId);
    check('ratings: both drivers counted once for the race', raced.results.length === 2 && ratings.results.length === 2);
    check('ratings: Al from 72 down, by the most a race allows', alR?.sr_before === 72 && alR.sr_after === 57, JSON.stringify(alR));
    check('ratings: Bea from 50 (new), half points as the car hit, her strikes counted', beaR?.sr_before === 50 && (beaR.points ?? 0) === 7 && beaR.sr_after < 50 && beaR.sr_after > 35, JSON.stringify(beaR));
    const storeSafety = (s.server as unknown as { storeSafety: (b: unknown, n: number) => Promise<void> }).storeSafety.bind(s.server);
    const book = (s.server as unknown as { book: unknown }).book;
    await storeSafety(book, s.now() + 1000);
    const again = await s.db.prepare('SELECT COUNT(*) AS n FROM safety_races').first<{ n: number }>();
    const alAgain = await s.db.prepare('SELECT sr, races FROM safety_ratings WHERE identity = ?').bind(alId).first<{ sr: number; races: number }>();
    check('ratings: counting the race again changes nothing', again?.n === 2 && alAgain?.sr === 57 && alAgain.races === 4);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The default: race control only logs
  // -------------------------------------------------------------------------------------------------------------------
  {
    const s = await setup({});
    const p1 = s.lightsOut + 40_000;
    await race(s, s.lightsOut + 30_000, p1 + 6000, [p1]);
    check('log mode (the default): no call goes out for the punt', stewardCalls(s.bea).length === 0, JSON.stringify(stewardCalls(s.bea)));
    const row = await s.db.prepare('SELECT applied, calls FROM steward_incidents').first<{ applied: number; calls: string }>();
    check('log mode: the incident is logged as not applied, with the call it would have made', row?.applied === 0 && JSON.parse(row.calls).some((c: { kind: string; peer: string }) => c.kind === 'time_penalty' && c.peer === 'peer_al'));
    await finish(s, s.bea, 'peer_bea', 0);
    await finish(s, s.al, 'peer_al', 1);
    const res = lastResult(s.bea);
    check('log mode: the result has no race control penalty', res?.final === true && res.rows.every((r) => r.penaltyS === 0 && !r.dq));
    const raced = await s.db.prepare('SELECT points FROM safety_races ORDER BY identity').all<{ points: number }>();
    check('log mode: the ratings count the contact no-fault (the same points each)', raced.results.length === 2 && raced.results[0].points === raced.results[1].points && raced.results[0].points === 4, JSON.stringify(raced.results));
    // The owner's review in /admin
    const list = await adminListIncidents(s.db, new URL('https://x.test/api/admin/incidents?days=7&review=open'), s.now() + 1000);
    const lb = list.body as { ready: boolean; incidents: { raceId: string; n: number; fault: string | null; applied: boolean }[]; summary: { contacts: number; atFault: number; penalised: number; agree: number } };
    check('admin: the log lists the incident, with a summary', lb.ready && lb.incidents.length === 1 && lb.incidents[0].fault?.endsWith('Al') === true && !lb.incidents[0].applied && lb.summary.contacts === 1 && lb.summary.atFault === 1 && lb.summary.penalised === 1, JSON.stringify(lb.summary));
    const one = await adminIncident(s.db, lb.incidents[0].raceId, lb.incidents[0].n);
    const ob = one.body as { incident: { data: { samples: Record<string, number[][]> } } };
    check('admin: one incident comes with both cars\u2019 states', Object.keys(ob.incident.data.samples).length === 2);
    const marked = await adminReviewIncident(s.db, lb.incidents[0].raceId, lb.incidents[0].n, new Request('https://x.test', { method: 'POST', body: JSON.stringify({ review: 'agree' }) }));
    const after = await adminListIncidents(s.db, new URL('https://x.test/api/admin/incidents?days=7&review=open'), s.now() + 1000);
    const ab = after.body as { incidents: unknown[]; summary: { agree: number } };
    check('admin: a mark takes the incident off the open list and counts in the summary', marked.status === 200 && ab.incidents.length === 0 && ab.summary.agree === 1);
    const bad = await adminReviewIncident(s.db, lb.incidents[0].raceId, lb.incidents[0].n, new Request('https://x.test', { method: 'POST', body: JSON.stringify({ review: 'maybe' }) }));
    check('admin: only agree, disagree or none is a mark', bad.status === 400);
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Blue flags: Al a lap down holds up Bea 30 m behind him on the road for 20 s (the lap is 3000 m: stateOf's lap
  // position is the race distance mod 3000). Applied while race control only logs, and carried into the result
  // -------------------------------------------------------------------------------------------------------------------
  {
    const lapRace = async (s: Setup, fromMs: number, toMs: number) => {
      const az = (t: number) => 1000 + 40 * ((t - s.lightsOut) / 1000);
      for (let t = fromMs; t <= toMs; t += 50) {
        s.setNow(t + 30);
        await s.server.webSocketMessage(s.al, stateOf(s.start, 'peer_al', t, 4000, az(t), 40, 0, seq++));
        await s.server.webSocketMessage(s.bea, stateOf(s.start, 'peer_bea', t, -2000, az(t) + 3000 - 30, 40, 0, seq++));
      }
    };
    const s = await setup({});
    await lapRace(s, s.lightsOut + 20_000, s.lightsOut + 40_000);
    const calls = stewardCalls(s.bea).filter((c) => c.reason === 'blue_flag');
    check('blue flags (log mode): a warning, then 5 s for the lapped car, to every car', calls.length === 2 && calls[0].kind === 'warning' && calls[1].kind === 'time_penalty' && calls.every((c) => c.peer === 'peer_al' && c.other === 'peer_bea') && JSON.stringify(stewardCalls(s.al)) === JSON.stringify(stewardCalls(s.bea)), JSON.stringify(calls));
    const rows = await s.db.prepare("SELECT kind, applied, car_a, car_b FROM steward_incidents WHERE kind = 'blue_flag'").all<{ kind: string; applied: number; car_a: string; car_b: string }>();
    check('blue flags: logged as applied, the lapped car first', rows.results.length === 2 && rows.results.every((r) => r.applied === 1 && r.car_a.endsWith('Al') && r.car_b.endsWith('Bea')), JSON.stringify(rows.results));
    await finish(s, s.bea, 'peer_bea', 0);
    await finish(s, s.al, 'peer_al', 30);
    const res = lastResult(s.bea);
    const rAl = res?.rows.find((r) => r.peer === 'peer_al');
    check('blue flags: the penalty is in the result (log mode)', res?.final === true && rAl?.penaltyS === 5 && res.rows.find((r) => r.peer === 'peer_bea')?.penaltyS === 0, JSON.stringify(res?.rows));
    const stored = await s.db.prepare('SELECT name, penalty_s FROM race_cars ORDER BY position').all<{ name: string; penalty_s: number }>().catch(() => null);
    if (stored) check('blue flags: and in the stored result', stored.results.some((r) => r.name === 'Al' && r.penalty_s === 5), JSON.stringify(stored.results));
    const list = await adminListIncidents(s.db, new URL('https://x.test/api/admin/incidents?days=7&review=all&kind=blue_flag'), s.now() + 1000);
    check('blue flags: the admin log filters them', (list.body as { incidents: unknown[] }).incidents.length === 2);
  }
  {
    const s = await setup({ BLUE_FLAGS: 'off' });
    const az = (t: number) => 1000 + 40 * ((t - s.lightsOut) / 1000);
    for (let t = s.lightsOut + 20_000; t <= s.lightsOut + 40_000; t += 50) {
      s.setNow(t + 30);
      await s.server.webSocketMessage(s.al, stateOf(s.start, 'peer_al', t, 4000, az(t), 40, 0, seq++));
      await s.server.webSocketMessage(s.bea, stateOf(s.start, 'peer_bea', t, -2000, az(t) + 3000 - 30, 40, 0, seq++));
    }
    check('blue flags: BLUE_FLAGS "off" turns them off', !stewardCalls(s.bea).some((c) => c.reason === 'blue_flag'));
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Off; a driver under the ghost line
  // -------------------------------------------------------------------------------------------------------------------
  {
    const s = await setup({ STEWARD_MODE: 'off' }, { [KEY_AL]: 60 });
    const p1 = s.lightsOut + 40_000;
    await race(s, s.lightsOut + 30_000, p1 + 6000, [p1]);
    const n = await s.db.prepare('SELECT COUNT(*) AS n FROM steward_incidents').first<{ n: number }>();
    check('off: no race control, nothing logged, no rating shown', n?.n === 0 && stewardCalls(s.bea).length === 0 && lobbyOf(s.bea)?.players.every((p) => p.sr === undefined) === true);
  }
  {
    const s = await setup({ SAFETY_GHOSTS: 'on', STEWARD_MODE: 'enforce' }, { [KEY_AL]: 12, [KEY_BEA]: 40 });
    check('ghost line on: a driver rated under 20 races as a ghost, the others don’t', s.start.ghostedPeers?.join() === 'peer_al', String(s.start.ghostedPeers));
    const s2 = await setup({}, { [KEY_AL]: 12 });
    check('ghost line off (the default): nobody is ghosted', s2.start.ghostedPeers === undefined);
    const s3 = await setup({ SAFETY_GHOSTS: 'on' }, { [KEY_AL]: 12 });
    check('ghost line on while race control only logs: nobody is ghosted', s3.start.ghostedPeers === undefined);
  }
  {
    // Probation: a new driver races their first open races as a ghost
    const s = await setup({ SAFETY_PROBATION: 'on' }, { [KEY_AL]: 60 });
    check('probation on: the unrated driver races as a ghost on probation, the rated one doesn’t', s.start.ghostedPeers?.join() === 'peer_bea' && s.start.probationPeers?.join() === 'peer_bea', JSON.stringify([s.start.ghostedPeers, s.start.probationPeers]));
    const s2 = await setup({ SAFETY_PROBATION: 'on' }, { [KEY_AL]: 60, [KEY_BEA]: { sr: 70, races: 2 } });
    check('probation: two rated races are still probation, three are not', s2.start.ghostedPeers?.join() === 'peer_bea', String(s2.start.ghostedPeers));
    const s3 = await setup({ SAFETY_PROBATION: 'on', STEWARD_MODE: 'off' });
    check('probation with race control off: nobody is ghosted', s3.start.ghostedPeers === undefined);
    const sLate = await setup({ SAFETY_PROBATION: 'on' }, { [KEY_AL]: 60 }, slot, { [KEY_BEA]: 70 });
    check('probation: the grid reads the ratings when it is made, not the sockets\' copies', sLate.start.ghostedPeers === undefined, String(sLate.start.ghostedPeers));
    const s4 = await setup({});
    check('probation off (the default): nobody is ghosted', s4.start.ghostedPeers === undefined && s4.start.probationPeers === undefined);
    // The safety ghost holds until the rating is back over its exit line (30 the first time), not just over 20
    const s5 = await setup({ SAFETY_GHOSTS: 'on', SAFETY_PROBATION: 'on', STEWARD_MODE: 'enforce' }, { [KEY_AL]: { sr: 25, races: 9, ghosted: 1, ghost_count: 1 }, [KEY_BEA]: 60 });
    check('safety ghost: on at 25 until back over 30, and not called probation', s5.start.ghostedPeers?.join() === 'peer_al' && s5.start.probationPeers === undefined, JSON.stringify([s5.start.ghostedPeers, s5.start.probationPeers]));
  }
  {
    // After a race on the safety ghost's switch: a driver under the line is put on it, counted once
    const s = await setup({ SAFETY_GHOSTS: 'on', STEWARD_MODE: 'enforce' }, { [KEY_AL]: 12, [KEY_BEA]: 60 });
    await race(s, s.lightsOut + 1000, s.lightsOut + 25_000, []);
    await finish(s, s.bea, 'peer_bea', 0);
    await finish(s, s.al, 'peer_al', 5);
    const rows = await s.db.prepare('SELECT identity, sr, races, ghosted, ghost_count FROM safety_ratings').all<{ identity: string; sr: number; races: number; ghosted: number; ghost_count: number }>();
    const alId = `key:${await sha256Hex(KEY_AL)}`;
    const beaId = `key:${await sha256Hex(KEY_BEA)}`;
    const al = rows.results.find((r) => r.identity === alId);
    const bea = rows.results.find((r) => r.identity === beaId);
    check('safety ghost: Al (12) put on it once, still under its exit line; Bea not', al?.ghosted === 1 && al.ghost_count === 1 && al.sr < 30 && al.races === 4 && bea?.ghosted === 0 && bea.ghost_count === 0, JSON.stringify(rows.results));
  }
  {
    // With the switch off, a race moves no flag
    const s = await setup({ STEWARD_MODE: 'enforce' }, { [KEY_AL]: 12 });
    await race(s, s.lightsOut + 1000, s.lightsOut + 25_000, []);
    await finish(s, s.bea, 'peer_bea', 0);
    await finish(s, s.al, 'peer_al', 5);
    const rows = await s.db.prepare('SELECT ghosted, ghost_count FROM safety_ratings').all<{ ghosted: number; ghost_count: number }>();
    check('safety ghost off: no driver is put on it', rows.results.length === 2 && rows.results.every((r) => r.ghosted === 0 && r.ghost_count === 0), JSON.stringify(rows.results));
  }
  {
    // Race control's counts reach storage while the race runs, calls or none, so an evicted object keeps them
    const s = await setup({ STEWARD_MODE: 'enforce' });
    await race(s, s.lightsOut + 1000, s.lightsOut + 25_000, []);
    const snap = s.state.store.get('steward') as { cars: Record<string, { km: number }> } | undefined;
    check('race control’s counts are kept every few seconds with no call to send', (snap?.cars.peer_bea?.km ?? 0) > 0.4, JSON.stringify(snap?.cars.peer_bea));
  }
  {
    // A binding call is stored, confirmed, before any car hears it; advice and counts are stored lazily
    const s = await setup({ STEWARD_MODE: 'enforce' });
    const confirmed = new Map<string, unknown>();
    const writes: { key: string; confirmed: boolean; at: number }[] = [];
    const put = s.state.storage.put.bind(s.state.storage);
    s.state.storage.put = async <T,>(key: string, value: T, options?: { allowUnconfirmed?: boolean }) => {
      const sure = options?.allowUnconfirmed !== true;
      writes.push({ key, confirmed: sure, at: s.now() });
      if (sure) confirmed.set(key, JSON.parse(JSON.stringify(value)));
      return put(key, value);
    };
    const unsure: string[] = [];
    const send = s.bea.send.bind(s.bea);
    let heardS = 0;
    s.bea.send = (msg: string | ArrayBuffer) => {
      const call = typeof msg === 'string' ? (JSON.parse(msg) as { ctl?: { type?: string; call?: StewardCall } }).ctl : undefined;
      if (call?.type === 'steward' && call.call) {
        const c = call.call;
        const stored = (confirmed.get('steward') as { cars: Record<string, { penaltyS: number; dq: boolean }> } | undefined)?.cars[c.peer];
        if (c.kind === 'time_penalty') heardS += c.seconds ?? 0;
        if ((c.kind === 'time_penalty' && (stored?.penaltyS ?? 0) < heardS) || (c.kind === 'dq' && !stored?.dq)) unsure.push(`${c.kind} n${c.n} before its write`);
      }
      send(msg);
    };
    const p1 = s.lightsOut + 40_000;
    await race(s, s.lightsOut + 1000, p1 + 46_000, [p1, p1 + 20_000, p1 + 40_000]);
    const calls = stewardCalls(s.bea);
    check('writes: every penalty and the disqualification reach storage, confirmed, before a car hears them', unsure.length === 0 && calls.filter((c) => c.kind === 'time_penalty').length === 3 && calls.some((c) => c.kind === 'dq'), unsure.join('; '));
    const lazy = writes.filter((w) => w.key === 'steward' && !w.confirmed);
    const sure = writes.filter((w) => w.key === 'steward' && w.confirmed);
    const spanS = (p1 + 46_000 - s.lightsOut) / 1000;
    check(
      'writes: the counts and the investigations go to storage unconfirmed, every 2 s at most',
      lazy.length > 0 && lazy.length <= spanS / 2 + 1 && lazy.every((w, i) => i === 0 || w.at - lazy[i - 1].at >= 2000) && calls.filter((c) => c.kind === 'investigation').length === 3,
      `${lazy.length} unconfirmed and ${sure.length} confirmed writes of race control in ${spanS.toFixed(0)} s`,
    );
    check('writes: a confirmed write only for binding calls (3 penalties, the dq with the third)', sure.length >= 1 && sure.length <= 4, String(sure.length));
  }
  {
    // Race control on many cars at once: 20 cars in pairs 4 m apart, the one behind closing, each car reporting its pair's
    // other car twice a second, on their second lap (the opening lap is ghosted: race control drops its contacts)
    const n = 20;
    const at = slot;
    let nowMs = at.startsMs - 60_000;
    const state = fakeState();
    const db = fakeD1(SCHEMA);
    let d1Batches = 0;
    const batch = db.batch.bind(db);
    db.batch = (st) => {
      d1Batches++;
      return batch(st);
    };
    const writes: { key: string; confirmed: boolean }[] = [];
    const put = state.storage.put.bind(state.storage);
    state.storage.put = async <T,>(key: string, value: T, options?: { allowUnconfirmed?: boolean }) => {
      writes.push({ key, confirmed: options?.allowUnconfirmed !== true });
      return put(key, value);
    };
    const server = new RaceServer(state, { BOARD_DB: db, STEWARD_MODE: 'enforce' } as unknown as Env, () => nowMs, () => {});
    const cars: FakeSocket[] = [];
    for (let i = 0; i < n; i++) {
      const ws = new FakeSocket();
      cars.push(ws);
      await server.connect(ws, `peer_s${i}`, token(String.fromCharCode(97 + i)), at, V);
      await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name: `Car ${i}`, code: 'CAR', color: '#00FF00', vehicle: rules.race.vehicle }, from: `peer_s${i}` }));
    }
    nowMs = at.startsMs - RACE_COUNTDOWN_MS;
    for (let i = 0; i < n; i++) await server.webSocketMessage(cars[i], JSON.stringify({ ctl: { type: 'ping', t0: 1 }, from: `peer_s${i}` }));
    await server.alarm();
    const start = startOf(cars[0])!;
    const lightsOut = start.startType === 'rolling' ? start.lightsStartHostMs : start.lightsStartHostMs + 5000 + start.holdMs;
    writes.length = 0;
    d1Batches = 0;
    const STORM_S = 20;
    let k = 0;
    for (let t = lightsOut + 1000; t <= lightsOut + 1000 + STORM_S * 1000; t += 50) {
      nowMs = t;
      for (let i = 0; i < n; i++) {
        const z = 2000 + 40 * Math.floor(i / 2) + 4 * (i % 2) + 40 * ((t - lightsOut) / 1000);
        const p = { peerId: `peer_s${i}`, driverCode: 'CAR', teamColorHex: '#112233', name: `Car ${i}`, vehicle: start.vehicle, timestampMs: t, seq: k++, pos: [0, 0, z], quat: [0, 0, 0, 1], linVel: [0, 0, i % 2 === 0 ? 46 : 40], angVel: [0, 0, 0], steerAngle: 0, wheelRPMs: [1, 1, 1, 1], throttle: 1, brake: 0, trackS: z % 3000, speedKmh: 144, race: { id: start.id, dist: 3000 + z, fin: null, best: null } };
        await server.webSocketMessage(cars[i], encodeState(p as unknown as StatePacketFields, stateInfoJson(p as unknown as StatePacketFields)));
        // Each car on a phase of its own, as real players are: a report in most ticks
        if ((t - lightsOut + 50 * i) % 500 === 0) await server.webSocketMessage(cars[i], JSON.stringify({ ctl: { type: 'contact', id: start.id, other: `peer_s${i ^ 1}`, t, closing: 6 }, from: `peer_s${i}` }));
      }
      await server.flushRelay();
    }
    const heard = stewardCalls(cars[0]);
    const steward = writes.filter((w) => w.key === 'steward' || w.key === 'book');
    const sure = steward.filter((w) => w.confirmed).length;
    const lazy = steward.filter((w) => !w.confirmed).length;
    check(
      `storm: race control on ${n} cars at once holds the relay for at most 4 confirmed writes a second, logs every 2 s`,
      heard.length > 50 && sure <= STORM_S * 4 + 1 && d1Batches <= STORM_S / 2 + 1,
      `${heard.length} calls heard by a car; race control's writes ${(sure / STORM_S).toFixed(1)}/s confirmed + ${(lazy / STORM_S).toFixed(1)}/s unconfirmed, ${(d1Batches / STORM_S).toFixed(1)} log batches/s`,
    );
  }
  // -------------------------------------------------------------------------------------------------------------------
  // A rolling start (#289): a GT3 week's race goes at the first light, and race control's race time starts there too
  // -------------------------------------------------------------------------------------------------------------------
  {
    const gt3 = slotOfClass('gt3');
    const s = gt3 ? await setup({ STEWARD_MODE: 'enforce' }, {}, gt3) : null;
    check('rolling: a GT3 week’s race starts rolling, with no hold', s?.start.startType === 'rolling' && s.start.holdMs === 0, `${s?.start.startType} / ${s?.start.holdMs}`);
    if (s) {
      const p1 = s.start.lightsStartHostMs + 40_000;
      await race(s, s.start.lightsStartHostMs + 30_000, p1 + 6000, [p1]);
      const calls = stewardCalls(s.al);
      const inv = calls.find((c) => c.kind === 'investigation');
      check(
        'rolling: race control times a punt 40 s after the first light at 40 s, as the cars count it',
        inv?.atS === 40 && calls.some((c) => c.kind === 'time_penalty' && c.peer === 'peer_al'),
        JSON.stringify(inv),
      );
    }
  }
  {
    // A driver the owner barred (driver_bans) is turned away: by its key once known, by its name without one
    const state = fakeState();
    const db = fakeD1(SCHEMA);
    await db.prepare("INSERT INTO driver_bans (name_key, key_hash, reason, banned_at) VALUES ('al', ?, 'wrecking', 1)").bind(await sha256Hex(KEY_AL)).run();
    const nowMs = slot.startsMs - 10 * 60_000;
    const server = new RaceServer(state, { BOARD_DB: db } as unknown as Env, () => nowMs, 'inline');
    const hello = (ws: FakeSocket, peer: string, name: string) =>
      server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name, code: name.slice(0, 3).toUpperCase(), color: '#00FF00', vehicle: rules.race.vehicle }, from: peer }));
    const ws = new FakeSocket();
    await server.connect(ws, 'peer_al', token('a'), slot, V);
    await hello(ws, 'peer_al', 'Alfred');
    check('a new name on a barred key is let in until the key is shown', !ws.sent.some((m) => m.t === 'banned') && ws.closed === null);
    await server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'identify', driverKey: KEY_AL }, from: 'peer_al' }));
    check('a barred driver key is turned away from the open race', ws.sent.some((m) => m.t === 'banned') && ws.closed !== null);
    const ws2 = new FakeSocket();
    await server.connect(ws2, 'peer_al2', token('c'), slot, V);
    await hello(ws2, 'peer_al2', 'AL');
    check('a barred name is turned away though its car never shows a key', ws2.sent.some((m) => m.t === 'banned') && ws2.closed !== null);
  }
  console.error = quiet;

  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll race control server checks passed');
}

main().catch((err) => {
  console.error = quiet;
  console.error(err);
  process.exit(1);
});
