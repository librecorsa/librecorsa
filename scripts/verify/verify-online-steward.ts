/**
 * Race control for races between people (#251, src/lib/net/steward): scripted cars on a straight road, their states
 * sent as packets on their own clocks, judged the way the race server and a room's host judge them.
 *
 *   npx tsx scripts/verify/verify-online-steward.ts
 */
import { AT_FAULT_GHOST_S, RACE_GHOST_S, RaceSteward, RESTORE_NUMBER_GAP, type StewardConfig } from '../../src/lib/net/steward/race-steward';
import { CarHistory, yawOf, type StatePacketLike } from '../../src/lib/net/steward/car-history';
import { CarModeration } from '../../src/lib/net/steward/auto-moderation';
import { BlueFlagRule } from '../../src/lib/net/steward/blue-flag-rule';
import { StewardClient } from '../../src/lib/net/steward/steward-client';
import { nextSafetyRating, nextSafetyStanding, safetyGhostReason, safetyGrade, contactPoints, ghostExitLine, SR_START, type SafetyStanding } from '../../src/lib/net/safety-rating';
import { decodeState, encodeState, sanitizeControl, sanitizePacket, StateInfoMemory, stateInfoJson, PROTOCOL_VERSION } from '../../src/lib/net/wire';
import type { StatePacketFields } from '../../src/lib/net/state-codec';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const RACE = 'race7';
const LIGHTS_OUT = 100_000;

/** A car on the road at race clock t: position (x across, z along), velocity, heading, pedals */
interface Pose {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Heading (rad, 0 = along +z); defaults to the velocity's */
  yaw?: number;
  yawRate?: number;
  brake?: number;
  throttle?: number;
  pit?: boolean;
  off?: boolean;
  hz?: boolean;
}

/** A quaternion turning +z to heading `yaw` about +y */
const quatOf = (yaw: number): [number, number, number, number] => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

function packetOf(pose: Pose, stampMs: number, dist: number): StatePacketLike {
  const yaw = pose.yaw ?? Math.atan2(pose.vx, pose.vz);
  return {
    timestampMs: stampMs,
    pos: [pose.x, 0, pose.z],
    quat: quatOf(yaw),
    linVel: [pose.vx, 0, pose.vz],
    angVel: [0, pose.yawRate ?? 0, 0],
    speedKmh: Math.hypot(pose.vx, pose.vz) * 3.6,
    brake: pose.brake ?? 0,
    throttle: pose.throttle ?? 1,
    trackS: dist % 4000,
    race: { id: RACE, dist },
    pit: pose.pit,
    off: pose.off,
    hz: pose.hz,
  };
}

interface Driver {
  id: string;
  pose: (t: number) => Pose;
  /** This car's clock minus the race clock (ms), and its packets' trip time (ms, a function for jitter) */
  clockMs: number;
  tripMs: (i: number) => number;
}

/** Runs cars from `fromMs` to `toMs` at 20 Hz into the steward, calling `each` every step; returns every call */
function drive(steward: RaceSteward, drivers: Driver[], fromMs: number, toMs: number, each?: (t: number) => void) {
  const calls: ReturnType<RaceSteward['tick']> = [];
  let i = 0;
  for (let t = fromMs; t <= toMs; t += 50, i++) {
    for (const d of drivers) {
      const pose = d.pose(t);
      const dist = pose.z;
      steward.ingest(d.id, packetOf(pose, t + d.clockMs, dist), t + d.tripMs(i));
    }
    each?.(t);
    calls.push(...steward.tick(t + 60));
  }
  return calls;
}

const steady = (trip = 40) => () => trip;
const config = (enforce: boolean): StewardConfig => ({ enforce, judgeContact: true, autoModeration: true });

// ---------------------------------------------------------------------------------------------------------------------
// Clock alignment and history
// ---------------------------------------------------------------------------------------------------------------------
{
  const h = new CarHistory();
  // Own clock 5 s ahead of the race clock; trips of 40 ms, one in five 120 ms late
  for (let i = 0; i < 100; i++) {
    const t = 1000 + i * 50;
    h.push(packetOf({ x: 0, z: i, vx: 0, vz: 20 }, t + 5000, i), t + 40 + (i % 5 === 0 ? 120 : 0));
  }
  const s = h.at(1000 + 50 * 50);
  check('history: a car on its own clock lands on the race clock (within its quickest trip)', s !== null && Math.abs(s.z - 50) < 1.2, `z ${s?.z.toFixed(2)}`);
  check('history: late packets show as jitter', h.jitterMs > 15 && h.jitterMs < 40, `${h.jitterMs.toFixed(1)} ms`);
  check('history: heading from the quaternion', Math.abs(yawOf(quatOf(0.7)) - 0.7) < 1e-9);
}

// ---------------------------------------------------------------------------------------------------------------------
// A punt: A runs into B from behind while B brakes for a corner
// ---------------------------------------------------------------------------------------------------------------------
function puntRace(enforce: boolean, exempt: string[] = []) {
  const steward = new RaceSteward(RACE, ['A', 'B'], config(enforce), LIGHTS_OUT);
  steward.setExempt(exempt);
  const tc = LIGHTS_OUT + 30_000;
  // B ahead braking from 50 to 30 m/s over the second before the touch; A at 50 m/s, not braking
  const bz = (t: number) => 1000 + (t < tc - 1000 ? 50 * ((t - LIGHTS_OUT) / 1000) : 50 * ((tc - 1000 - LIGHTS_OUT) / 1000) + 40 * ((t - (tc - 1000)) / 1000));
  const B: Driver = {
    id: 'B',
    clockMs: -3000,
    tripMs: steady(35),
    pose: (t) => ({ x: 0, z: bz(t), vx: 0, vz: t < tc - 1000 ? 50 : 30, brake: t >= tc - 1000 && t < tc + 500 ? 0.8 : 0 }),
  };
  // A catches up: 5 m behind B at the touch, closing at ~12 m/s
  const A: Driver = {
    id: 'A',
    clockMs: 7000,
    tripMs: steady(45),
    pose: (t) => ({ x: 0.2, z: bz(t) - 5 - Math.max(0, (tc - t) / 1000) * 12, vx: 0, vz: t < tc ? 42 : 32, brake: 0 }),
  };
  const calls = drive(steward, [A, B], LIGHTS_OUT + 25_000, tc + 5000, (t) => {
    if (t === tc) {
      steward.report('B', 'A', tc + 10, 12, t + 40);
      steward.report('A', 'B', tc - 5, 11, t + 45);
    }
  });
  return { steward, calls, incidents: steward.drainIncidents() };
}
{
  const { steward, calls, incidents } = puntRace(true);
  const contact = incidents.find((i) => i.kind === 'contact');
  check('punt: one incident from two reports', incidents.filter((i) => i.kind === 'contact').length === 1 && contact?.reports?.length === 2);
  check('punt: the car behind is A, at fault, and it is a punt', contact?.a === 'A' && contact.verdict?.atFault === 'a' && contact.verdict.punt === true, JSON.stringify(contact?.verdict));
  const pen = calls.find((c) => c.kind === 'time_penalty');
  check('punt: enforced, A gets 5 s for the punt and a 5 s ghost', pen?.peer === 'A' && pen.seconds === 5 && pen.ghostS === 5 && (pen.reason === 'punt' || pen.reason === 'collision'));
  check('punt: B is told it is the other car', pen?.other === 'B');
  check('punt: under investigation first', calls[0]?.kind === 'investigation' && calls[0].peer !== undefined);
  check(
    'punt: the ghost runs 5 s from the decision (seconds after the touch), its end sent with the call',
    pen?.ghostUntilS !== undefined && pen.ghostUntilS >= pen.atS + 5 + 3 && Math.abs(LIGHTS_OUT + pen.ghostUntilS * 1000 - steward.ghostUntilMs('A')) <= 100,
    `atS ${pen?.atS} until ${pen?.ghostUntilS}`,
  );
  check('punt: the penalty is in the ledger, the ghost runs 5 s', steward.penaltyS('A') === 5 && steward.penaltyS('B') === 0 && steward.ghostUntilMs('A') > LIGHTS_OUT + 34_000);
  check('punt: both cars score the contact, A scores fault on top', (contact?.points.A ?? 0) > (contact?.points.B ?? 0) && (contact?.points.B ?? 0) >= 2);
  check('punt: the incident keeps both cars’ states around it', (contact?.samples?.A?.length ?? 0) > 60 && (contact?.samples?.B?.length ?? 0) > 60);
}
{
  const { steward, calls, incidents } = puntRace(false);
  const contact = incidents.find((i) => i.kind === 'contact');
  check('log mode: nobody is penalised, ghosted or told', steward.penaltyS('A') === 0 && !Number.isFinite(steward.ghostUntilMs('A')) && calls.length === 0, `${calls.length} calls`);
  check('log mode: the incident says what enforcing would have called', contact?.applied === false && contact.calls.some((c) => c.peer === 'A' && c.kind === 'time_penalty'));
  check('log mode: both cars score the same (no-fault) points', contact !== undefined && contact.points.A === contact.points.B && contact.points.A >= 2);
}

// ---------------------------------------------------------------------------------------------------------------------
// Side by side: B moves across into A, and A spins
// ---------------------------------------------------------------------------------------------------------------------
{
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const tc = LIGHTS_OUT + 40_000;
  const z = (t: number) => 500 + 45 * ((t - LIGHTS_OUT) / 1000);
  // A on the left lane, steady; B alongside a little ahead, swerving left (toward A) in the 0.6 s before the touch
  const A: Driver = {
    id: 'A',
    clockMs: 0,
    tripMs: steady(30),
    pose: (t) => (t < tc ? { x: -1.1, z: z(t), vx: 0, vz: 45 } : { x: -1.1 - 3 * ((t - tc) / 1000), z: z(t), vx: -3, vz: 40, yaw: 0.9, yawRate: 2.2 }),
  };
  const B: Driver = {
    id: 'B',
    clockMs: 2000,
    tripMs: steady(30),
    pose: (t) => {
      const swerving = t > tc - 600 && t < tc + 200;
      return { x: t < tc - 600 ? 2.2 : swerving ? 2.2 - 3.5 * ((t - (tc - 600)) / 1000) : -0.6, z: z(t) + 1.5, vx: swerving ? -3.5 : 0, vz: 45 };
    },
  };
  const calls = drive(steward, [A, B], LIGHTS_OUT + 35_000, tc + 5000, (t) => {
    if (t === tc) steward.report('A', 'B', tc, 4, t + 30);
  });
  const contact = steward.drainIncidents().find((i) => i.kind === 'contact');
  check('side by side: B moved across into A: B at fault', contact?.verdict?.atFault !== null && (contact?.verdict?.atFault === 'a' ? contact.a : contact?.b) === 'B', JSON.stringify(contact?.verdict));
  check('side by side: A spun, so B gets a time penalty for the collision', calls.some((c) => c.kind === 'time_penalty' && c.peer === 'B' && c.reason === 'collision'));
  check('side by side: the consequence is A’s spin', contact?.consequence?.A?.spun === true && contact.consequence.B?.spun === false);
}

// ---------------------------------------------------------------------------------------------------------------------
// Doubt: both moved together; loose timing; a report the histories don't back
// ---------------------------------------------------------------------------------------------------------------------
{
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const tc = LIGHTS_OUT + 40_000;
  const z = (t: number) => 500 + 45 * ((t - LIGHTS_OUT) / 1000);
  const conv = (t: number) => t > tc - 600 && t < tc + 200;
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: conv(t) ? -1.6 + 2 * ((t - (tc - 600)) / 1000) : -1.6, z: z(t), vx: conv(t) ? 2 : 0, vz: 45 }) };
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: conv(t) ? 1.6 - 2 * ((t - (tc - 600)) / 1000) : 1.6, z: z(t) + 1, vx: conv(t) ? -2 : 0, vz: 45 }) };
  const calls = drive(steward, [A, B], LIGHTS_OUT + 35_000, tc + 5000, (t) => {
    if (t === tc) steward.report('A', 'B', tc, 4, t + 30);
  });
  const contact = steward.drainIncidents().find((i) => i.kind === 'contact');
  check('both moved across together: a racing incident', contact?.verdict?.confirmed === true && contact.verdict.atFault === null, JSON.stringify(contact?.verdict));
  check('both moved across together: no penalty, a "no further action"', !calls.some((c) => c.kind === 'time_penalty') && calls.some((c) => c.kind === 'nfa'));
}
{
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const tc = LIGHTS_OUT + 30_000;
  const bz = (t: number) => 1000 + 40 * ((t - LIGHTS_OUT) / 1000);
  // The punt again, with A's packets 0 to 300 ms late
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: bz(t), vx: 0, vz: 40, brake: t > tc - 800 ? 0.8 : 0 }) };
  const A: Driver = { id: 'A', clockMs: 0, tripMs: (i) => 30 + ((i * 7919) % 300), pose: (t) => ({ x: 0, z: bz(t) - 5 - Math.max(0, (tc - t) / 1000) * 10, vx: 0, vz: t < tc ? 50 : 40 }) };
  const calls = drive(steward, [A, B], LIGHTS_OUT + 20_000, tc + 5000, (t) => {
    if (t === tc) steward.report('B', 'A', tc, 10, t + 30);
  });
  const contact = steward.drainIncidents().find((i) => i.kind === 'contact');
  check('loose timing: no fault (doubt: jitter), no penalty', contact?.verdict?.doubt === 'jitter' && contact.verdict.atFault === null && !calls.some((c) => c.kind === 'time_penalty'), JSON.stringify(contact?.verdict));
}
{
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const tc = LIGHTS_OUT + 30_000;
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000), vx: 0, vz: 40 }) };
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000) + 60, vx: 0, vz: 40, brake: 1 }) };
  drive(steward, [A, B], LIGHTS_OUT + 25_000, tc + 5000, (t) => {
    if (t === tc) steward.report('B', 'A', tc, 15, t + 30);
  });
  const contact = steward.drainIncidents().find((i) => i.kind === 'contact');
  const safety = steward.safety('A');
  check('a report the cars’ states don’t back (60 m apart): unconfirmed, no points', contact?.verdict?.confirmed === false && contact.verdict.doubt === 'far' && Object.keys(contact.points).length === 0 && safety?.points === 0);
}
{
  // A light touch from behind (closing at 1 m/s by both cars' states), one car's report saying 20 m/s
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const tc = LIGHTS_OUT + 30_000;
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000) + 100, vx: 0, vz: 40, brake: 0.8 }) };
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0.1, z: 40 * ((t - LIGHTS_OUT) / 1000) + 95 - Math.max(0, (tc - t) / 1000), vx: 0, vz: t < tc ? 41 : 40 }) };
  const calls = drive(steward, [A, B], LIGHTS_OUT + 25_000, tc + 5000, (t) => {
    if (t === tc) steward.report('A', 'B', tc, 20, t + 30);
  });
  const contact = steward.drainIncidents().find((i) => i.kind === 'contact');
  const impact = contact?.verdict?.impactMs ?? 99;
  check('a car’s report can’t make a light touch a punt: the closing speed stays near what the states show', contact?.verdict?.confirmed === true && impact <= 3.5 && contact.verdict.punt === false, `${impact.toFixed(2)} m/s`);
  check('…and no penalty for it', !calls.some((c) => c.kind === 'time_penalty'), JSON.stringify(calls.map((c) => c.kind)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Three penalised collisions: disqualified
// ---------------------------------------------------------------------------------------------------------------------
{
  const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  const allCalls: ReturnType<RaceSteward['tick']> = [];
  for (let k = 0; k < 3; k++) {
    const tc = LIGHTS_OUT + 30_000 + k * 20_000;
    const bz = (t: number) => 1000 + 40 * ((t - LIGHTS_OUT) / 1000);
    const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: bz(t), vx: 0, vz: 40, brake: Math.abs(t - tc) < 800 ? 0.8 : 0 }) };
    const A: Driver = {
      id: 'A',
      clockMs: 0,
      tripMs: steady(30),
      pose: (t) => ({ x: 0, z: bz(t) - 5 - Math.max(0, Math.min(3, (tc - t) / 1000)) * 10 - (t > tc ? 3 : 0), vx: 0, vz: t < tc && t > tc - 3000 ? 50 : 40 }),
    };
    allCalls.push(
      ...drive(steward, [A, B], tc - 5000, tc + 5000, (t) => {
        if (t === tc) steward.report('B', 'A', tc, 10, t + 30);
      }),
    );
  }
  const pens = allCalls.filter((c) => c.kind === 'time_penalty' && c.peer === 'A');
  check('three penalised collisions: 3 penalties, then disqualified', pens.length === 3 && allCalls.some((c) => c.kind === 'dq' && c.peer === 'A' && c.reason === 'incident_limit') && steward.disqualified('A') && steward.isOut('A'), `${pens.length} penalties`);
  check(
    'the first penalised collision ghosts the car for 5 s, the second for the rest of the race',
    pens[0]?.ghostS === AT_FAULT_GHOST_S && pens[1]?.ghostS === RACE_GHOST_S && (pens[1]?.ghostUntilS ?? 0) > 3600 && steward.ghostUntilMs('A') > LIGHTS_OUT + 3_600_000,
    JSON.stringify(pens.map((c) => c.ghostS)),
  );
  const before = steward.drainIncidents().length;
  steward.report('B', 'A', LIGHTS_OUT + 95_000, 10, LIGHTS_OUT + 95_030);
  steward.flush();
  check('a disqualified car’s contacts are no longer judged', steward.drainIncidents().length === 0 && before >= 3);
}

// ---------------------------------------------------------------------------------------------------------------------
// Auto-moderation (after AssettoServer): the wrong way, parked on the road
// ---------------------------------------------------------------------------------------------------------------------
{
  const m = new CarModeration();
  const kinds: string[] = [];
  for (let s = 1; s <= 70; s++) for (const a of m.update({ wrongWay: true, blockingRoad: false })) kinds.push(`${s}:${a.kind}${a.kind === 'warning' ? `>${a.next}` : ''}`);
  check('moderation ladder: warn at half time, pits at full time, twice, then removed', kinds.join(' ') === '11:warning>pits 21:pits 32:warning>pits 42:pits 53:warning>removed 63:removed', kinds.join(' '));
  const m2 = new CarModeration();
  const k2: string[] = [];
  for (let s = 1; s <= 40; s++) for (const a of m2.update({ wrongWay: s % 15 !== 0, blockingRoad: false })) k2.push(a.kind);
  check('moderation: the count starts over when the car turns round', k2.join(' ') === 'warning warning', k2.join(' '));
}
function wrongWayRace(enforce: boolean, exempt: string[] = []) {
  const steward = new RaceSteward(RACE, ['A', 'B'], config(enforce), LIGHTS_OUT);
  steward.setExempt(exempt);
  // A goes the wrong way from 25 s in, at 15 m/s
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => (t < LIGHTS_OUT + 25_000 ? { x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000), vx: 0, vz: 40 } : { x: 0, z: 1000 - 15 * ((t - LIGHTS_OUT - 25_000) / 1000), vx: 0, vz: -15, yaw: Math.PI }) };
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 3, z: 40 * ((t - LIGHTS_OUT) / 1000), vx: 0, vz: 40 }) };
  return { steward, calls: drive(steward, [A, B], LIGHTS_OUT, LIGHTS_OUT + 50_000) };
}
{
  const { steward, calls } = wrongWayRace(true);
  const warn = calls.find((c) => c.kind === 'warning' && c.reason === 'wrong_way');
  check('wrong way: warned with the countdown to the pits', warn?.peer === 'A' && warn.next === 'pits' && (warn.inS ?? 0) >= 9);
  check('wrong way: sent to the pits after 20 s', calls.some((c) => c.kind === 'pits' && c.peer === 'A' && c.reason === 'wrong_way'));
  check('wrong way: B, driving the right way, is never called', !calls.some((c) => c.peer === 'B'));
  check('wrong way: logged with the car’s states', steward.drainIncidents().some((i) => i.kind === 'wrong_way' && (i.samples?.A?.length ?? 0) > 10));
}
{
  const { calls } = wrongWayRace(false);
  const warn = calls.find((c) => c.kind === 'warning' && c.reason === 'wrong_way');
  check('wrong way, log mode: still warned, but no countdown and no pits', warn !== undefined && warn.next === undefined && !calls.some((c) => c.kind === 'pits'));
}
{
  const steward = new RaceSteward(RACE, ['A', 'B', 'C'], config(true), LIGHTS_OUT);
  // A parks on the road from 30 s; B stands in the pit lane all race; C stands on the grid for the first 25 s
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => (t < LIGHTS_OUT + 30_000 ? { x: 0, z: 30 * ((t - LIGHTS_OUT) / 1000), vx: 0, vz: 30 } : { x: 0, z: 900, vx: 0, vz: 0 }) };
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: () => ({ x: 20, z: 10, vx: 0, vz: 0, pit: true }) };
  const C: Driver = { id: 'C', clockMs: 0, tripMs: steady(30), pose: (t) => (t < LIGHTS_OUT + 25_000 ? { x: 2, z: -8, vx: 0, vz: 0 } : { x: 2, z: 30 * ((t - LIGHTS_OUT - 25_000) / 1000), vx: 0, vz: 30 }) };
  const calls = drive(steward, [A, B, C], LIGHTS_OUT, LIGHTS_OUT + 70_000);
  check('parked on the road: warned, then sent to the pits after 30 s', calls.some((c) => c.kind === 'warning' && c.reason === 'blocking' && c.peer === 'A') && calls.some((c) => c.kind === 'pits' && c.peer === 'A' && c.reason === 'blocking'));
  check('parked in the pit lane, or on the grid in the first 20 s: never called', !calls.some((c) => c.peer === 'B') && !calls.some((c) => c.peer === 'C'));
}

// ---------------------------------------------------------------------------------------------------------------------
// A room's AI cars (src/lib/sim/room-ai.ts): judged so the blame lands right, never called
// ---------------------------------------------------------------------------------------------------------------------
{
  // An AI car (A) punts a player (B): weighed as any punt, at fault, but no call on it
  const { steward, calls, incidents } = puntRace(true, ['A']);
  const contact = incidents.find((i) => i.kind === 'contact');
  check('exempt: an AI car punting a player is still found at fault', contact?.verdict?.atFault === 'a' && contact.a === 'A', JSON.stringify(contact?.verdict));
  check('exempt: but no call lands on it at all', !calls.some((c) => c.peer === 'A'), JSON.stringify(calls));
  check(
    'exempt: its ledger stays clean; the player it hit is only looked at',
    steward.penaltyS('A') === 0 && steward.ghostUntilMs('A') === -Infinity && calls.every((c) => c.peer !== 'B' || c.kind === 'investigation'),
  );
}
{
  // A player (A) punts an AI car (B): called as for any car
  const { steward, calls } = puntRace(true, ['B']);
  check('exempt: a player who punts an AI car gets the penalty', calls.some((c) => c.peer === 'A' && c.kind === 'time_penalty') && steward.penaltyS('A') === 5);
  check('exempt: the AI car is never called, not even looked at', !calls.some((c) => c.peer === 'B'), JSON.stringify(calls));
}
{
  const { calls } = wrongWayRace(true, ['A']);
  check('exempt: auto-moderation leaves an AI car alone (no warning, no pits)', !calls.some((c) => c.peer === 'A'), JSON.stringify(calls));
}
{
  // A report from the AI car's side (its host files it) puts the investigation on the player
  const steward = new RaceSteward(RACE, ['bot_1', 'peer_a'], config(true), LIGHTS_OUT);
  steward.setExempt(['bot_1']);
  steward.report('bot_1', 'peer_a', LIGHTS_OUT + 30_000, 8, LIGHTS_OUT + 30_050);
  const calls = steward.tick(LIGHTS_OUT + 30_100);
  check('exempt: a report from the AI car\'s side investigates the player only', calls.length === 1 && calls[0].kind === 'investigation' && calls[0].peer === 'peer_a', JSON.stringify(calls));
  steward.report('bot_1', 'bot_2', LIGHTS_OUT + 31_000, 8, LIGHTS_OUT + 31_050);
}

// ---------------------------------------------------------------------------------------------------------------------
// Who moved into whom, as the AI race judges it (race-incidents.ts `judgeContact`): from the states before the touch,
// on the closing speed between the two cars. P is a player, K a room's AI car
// ---------------------------------------------------------------------------------------------------------------------
/** P and K on a straight at 45 m/s, touching at tc; the contact's verdict as "<car at fault> <reason>" */
function sideBySide(p: (t: number, tc: number) => Pose, k: (t: number, tc: number) => Pose, closing = 3) {
  const steward = new RaceSteward(RACE, ['P', 'K'], config(true), LIGHTS_OUT);
  steward.setExempt(['K']);
  const tc = LIGHTS_OUT + 40_000;
  const P: Driver = { id: 'P', clockMs: 0, tripMs: steady(30), pose: (t) => p(t, tc) };
  const K: Driver = { id: 'K', clockMs: 1500, tripMs: steady(30), pose: (t) => k(t, tc) };
  drive(steward, [P, K], LIGHTS_OUT + 35_000, tc + 5000, (t) => {
    if (t === tc) steward.report('P', 'K', tc, closing, t + 30);
  });
  const v = steward.drainIncidents().find((i) => i.kind === 'contact')?.verdict;
  if (!v) return 'no contact';
  return `${v.atFault === null ? '-' : v.atFault} ${v.reason}${v.doubt ? ` (${v.doubt})` : ''}`;
}
{
  const z = (t: number) => 500 + 45 * ((t - LIGHTS_OUT) / 1000);
  // The video (24 Nov): P holds a straight line on the left; K, alongside 1.5 m ahead, drifts left into it at 1.2 m/s
  // and spins. After the touch P is knocked left and steers straight back across toward K, which is pushed away right
  const kDrift = (t: number, tc: number): Pose => {
    if (t >= tc) return { x: 0.85 + 1.5 * ((t - tc) / 1000), z: z(t) + 1.5, vx: 1.5, vz: 40, yaw: 0.8, yawRate: 2.4 };
    const drifting = t > tc - 600;
    return { x: drifting ? 0.85 + 1.2 * ((tc - t) / 1000) : 1.57, z: z(t) + 1.5, vx: drifting ? -1.2 : 0, vz: 45 };
  };
  const pHolds = (t: number, tc: number): Pose => {
    if (t < tc) return { x: -1.1, z: z(t), vx: 0, vz: 45 };
    const back = t > tc + 150;
    return { x: back ? -1.4 + 2.4 * ((t - tc - 150) / 1000) : -1.1 - 2 * ((t - tc) / 1000), z: z(t), vx: back ? 2.4 : -2, vz: 45 };
  };
  const video = sideBySide(pHolds, kDrift);
  check('judged: an AI car drifts into a car holding its line alongside → the AI car (b)', video === 'b Moved into a car alongside', video);
  // The probe: turning in together at 2 m/s, K 3.0-4.2 m ahead 0.5 m to one side, P running into it at 3 m/s: P,
  // the car behind, "hit the car ahead", whichever side K is on
  const probe: string[] = [];
  for (const gap of [3.0, 3.6, 4.2]) {
    for (const side of [-1, 1]) {
      const across = (t: number, tc: number) => (t > tc - 600 ? 2 * ((t - (tc - 600)) / 1000) : 0);
      const vAcross = (t: number, tc: number) => (t > tc - 600 ? 2 : 0);
      probe.push(
        sideBySide(
          (t, tc) => ({ x: across(t, tc), z: z(t) - gap - 3 * Math.max(0, (tc - t) / 1000), vx: vAcross(t, tc), vz: t < tc ? 48 : 45 }),
          (t, tc) => ({ x: 0.5 * side + across(t, tc), z: z(t), vx: vAcross(t, tc), vz: 45 }),
        ),
      );
    }
  }
  check('judged: turning in together, nose to tail 0.5 m off → the car behind (a)', probe.every((v) => v === 'a Hit the car ahead'), [...new Set(probe)].join(', '));
  // Alongside, turning in together: P crosses the road at 2.5 m/s, K at 2.0, so the gap between them closes at 0.5 m/s.
  // Neither moved into the other: a racing incident (on each car's own speed across the road P was at fault)
  const turnP = (t: number, tc: number) => (t > tc - 600 ? (t - (tc - 600)) / 1000 : 0);
  const together = sideBySide(
    (t, tc) => ({ x: -1.4 + 2.5 * turnP(t, tc), z: z(t), vx: t > tc - 600 ? 2.5 : 0, vz: 45 }),
    (t, tc) => ({ x: 0.85 + 2.0 * turnP(t, tc), z: z(t) + 1.5, vx: t > tc - 600 ? 2.0 : 0, vz: 45 }),
  );
  check('judged: alongside, turning in together, the gap closing at 0.5 m/s → racing incident', together === '- Racing incident', together);
  // The player drifts into K holding its line alongside
  const pDrift = (t: number, tc: number): Pose => {
    const drifting = t > tc - 600 && t < tc;
    return { x: t < tc - 600 ? -1.82 : drifting ? -1.1 - 1.2 * ((tc - t) / 1000) : -1.1, z: z(t), vx: drifting ? 1.2 : 0, vz: 45 };
  };
  const mine = sideBySide(pDrift, (t) => ({ x: 0.85, z: z(t) + 1.5, vx: 0, vz: 45 }));
  check('judged: the player drifts into an AI car holding its line → the player (a)', mine === 'a Moved into a car alongside', mine);
}

// ---------------------------------------------------------------------------------------------------------------------
// The safety rating's inputs and the rating
// ---------------------------------------------------------------------------------------------------------------------
{
  const steward = new RaceSteward(RACE, ['A', 'B', 'C'], config(false), LIGHTS_OUT);
  // A and B nose to tail all race (10 m apart); C alone a lap ahead
  const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000), vx: 0, vz: 40 }) };
  const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000) + 10, vx: 0, vz: 40 }) };
  const C: Driver = { id: 'C', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: 40 * ((t - LIGHTS_OUT) / 1000) + 3000, vx: 0, vz: 40 }) };
  drive(steward, [A, B, C], LIGHTS_OUT, LIGHTS_OUT + 100_000);
  const a = steward.safety('A')!;
  const c = steward.safety('C', 2)!;
  check('rating inputs: 100 s at 40 m/s is about 4 km', Math.abs(a.km - 4) < 0.15, `${a.km} km`);
  check('rating inputs: nose to tail is close racing, alone is not', a.closeKm > 3.5 && c.closeKm === 0, `${a.closeKm} / ${c.closeKm}`);
  check('rating inputs: track-limit strikes from the finish count half a point each', c.points === 1);
}
{
  const clean = nextSafetyRating(SR_START, { km: 20, closeKm: 5, points: 0 });
  const dirty = nextSafetyRating(SR_START, { km: 20, closeKm: 5, points: 8 });
  const alone = nextSafetyRating(SR_START, { km: 20, closeKm: 0, points: 0 });
  check('rating: a clean race climbs, close racing climbs faster', clean > alone && alone > SR_START, `${clean} / ${alone}`);
  check('rating: incident points take it down', dirty < SR_START, `${dirty}`);
  check('rating: one race moves it 15 at most', nextSafetyRating(50, { km: 0, closeKm: 0, points: 100 }) === 35 && nextSafetyRating(50, { km: 1000, closeKm: 1000, points: 0 }) === 65);
  check('rating: the climb slows toward the top', nextSafetyRating(90, { km: 20, closeKm: 5, points: 0 }) - 90 < clean - SR_START);
  check('rating: grades', safetyGrade(85) === 'A' && safetyGrade(70) === 'B' && safetyGrade(50) === 'C' && safetyGrade(31) === 'D' && safetyGrade(10) === 'E');
  check('rating: contact points by closing speed', contactPoints(1) === 0 && contactPoints(2) === 1 && contactPoints(5) === 2 && contactPoints(12) === 4);
}
{
  // The safety ghost and probation (safety-rating.ts)
  const on = { safety: true, probation: true };
  const st = (sr: number, races = 10, ghosted = false, ghostCount = 0): SafetyStanding => ({ sr, races, ghosted, ghostCount });
  const clean = { km: 20, closeKm: 10, points: 0 };
  const crash = { km: 20, closeKm: 10, points: 30 };
  check('ghosts: unrated or under 3 races is probation; rated, not', safetyGhostReason(undefined, on) === 'probation' && safetyGhostReason(st(70, 2), on) === 'probation' && safetyGhostReason(st(70, 3), on) === null);
  check('ghosts: under the line, or kept on, is the safety ghost (before probation)', safetyGhostReason(st(15, 1), on) === 'safety' && safetyGhostReason(st(25, 9, true, 1), on) === 'safety' && safetyGhostReason(st(25, 9), on) === null);
  check('ghosts: each switch alone', safetyGhostReason(st(15), { safety: false, probation: true }) === null && safetyGhostReason(undefined, { safety: true, probation: false }) === null);
  check('ghosts: the exit line rises 10 a time, to 60', ghostExitLine(1) === 30 && ghostExitLine(2) === 40 && ghostExitLine(9) === 60);
  const dropped = nextSafetyStanding(st(30), crash, on);
  check('ghosts: falling under the line puts a driver on it, counted once', dropped.ghosted && dropped.ghostCount === 1 && dropped.sr < 20, JSON.stringify(dropped));
  const kept = nextSafetyStanding(st(25, 10, true, 1), clean, on);
  check('ghosts: on it, a clean race over 20 but under 30 keeps it on', kept.ghosted && kept.ghostCount === 1 && kept.sr > 25 && kept.sr < 30, JSON.stringify(kept));
  check('ghosts: on it, a race earns half the climb from distance alone', kept.sr - 25 < (nextSafetyRating(25, clean) - 25) / 2, `${kept.sr}`);
  const off = nextSafetyStanding(st(29.9, 10, true, 1), { km: 200, closeKm: 0, points: 0 }, on);
  check('ghosts: back over the exit line comes off it, the count kept', !off.ghosted && off.ghostCount === 1 && off.sr >= 30, JSON.stringify(off));
  const again = nextSafetyStanding(st(22, 10, false, 1), crash, on);
  check('ghosts: put on it again, the count goes up (exit line 40)', again.ghosted && again.ghostCount === 2 && ghostExitLine(again.ghostCount) === 40, JSON.stringify(again));
  const legacy = nextSafetyStanding(st(15, 10, false, 0), clean, on);
  check('ghosts: under the line without the flag (a report, the switch just turned on) counts as put on it', legacy.ghosted && legacy.ghostCount === 1, JSON.stringify(legacy));
  const switchedOff = nextSafetyStanding(st(30), crash, { safety: false, probation: true });
  check('ghosts: switched off, no flag moves and the race counts in full', !switchedOff.ghosted && switchedOff.ghostCount === 0 && switchedOff.races === 11 && switchedOff.sr === nextSafetyRating(30, crash));
}
{
  // A player ghosted for the race is told why at the start
  const fresh = new StewardClient('me', ['me', 'x'], ['me']);
  const low = new StewardClient('me', ['me'], []);
  const fine = new StewardClient('me', ['x'], ['x']);
  const at0 = fresh.feed(0, (p) => p)[0];
  check('notice: a player on probation is told at the start', at0?.kind === 'info' && /ghost/i.test(at0.text) && /3/.test(at0.detail ?? ''), JSON.stringify(at0));
  check('notice: on the safety ghost the reason is the rating', /rating/i.test(low.feed(1, (p) => p)[0]?.detail ?? ''));
  check('notice: gone after the start, and never for a player not ghosted', fresh.feed(30, (p) => p).length === 0 && fine.feed(0, (p) => p).length === 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Kept across a restart of its keeper
// ---------------------------------------------------------------------------------------------------------------------
{
  const { steward } = puntRace(true);
  const snap = JSON.parse(JSON.stringify(steward.snapshot()));
  const again = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
  again.restore(snap);
  const back = again.snapshot();
  check(
    'snapshot: penalties, ghost and counts survive a restart',
    again.penaltyS('A') === 5 && again.ghostUntilMs('A') === steward.ghostUntilMs('A') && JSON.stringify(back.cars) === JSON.stringify(steward.snapshot().cars) && back.second === snap.second,
  );
  // The keeper stores advice lazily: the numbers skip past whatever the cars may have heard after the snapshot
  check('snapshot: a restored race control numbers its calls and incidents on past the snapshot\'s', back.callN === snap.callN + RESTORE_NUMBER_GAP && back.incidentN === snap.incidentN + RESTORE_NUMBER_GAP && RESTORE_NUMBER_GAP >= 1000);
}

// ---------------------------------------------------------------------------------------------------------------------
// On the wire
// ---------------------------------------------------------------------------------------------------------------------
{
  const pkt = {
    peerId: 'peer_a',
    driverCode: 'ABC',
    teamColorHex: '#112233',
    timestampMs: 1234,
    pos: [1, 2, 3],
    quat: [0, 0, 0, 1],
    linVel: [1, 0, 2],
    angVel: [0, 0.1, 0],
    steerAngle: 0,
    wheelRPMs: [1, 1, 1, 1],
    throttle: 0.5,
    brake: 0.25,
    trackS: 10,
    speedKmh: 50,
    fl: true,
    pit: true,
    off: true,
  } as unknown as StatePacketFields;
  const dec = decodeState(encodeState(pkt, stateInfoJson(pkt)), new StateInfoMemory());
  const clean = dec.ok ? sanitizePacket(dec.packet) : null;
  check('codec: pit lane and off-track bits survive, with the light flash', clean?.pit === true && clean.off === true && clean.fl === true);
  const plain = decodeState(encodeState({ ...pkt, pit: false, off: false, fl: false } as StatePacketFields, stateInfoJson(pkt)), new StateInfoMemory());
  const p2 = plain.ok ? sanitizePacket(plain.packet) : null;
  check('codec: and read as off when not set', p2 !== null && p2.pit === undefined && p2.off === undefined && p2.fl === undefined);
  check('codec: protocol 4 or later (the new bits change what a packet means)', PROTOCOL_VERSION >= 4);
  const contact = sanitizeControl({ type: 'contact', id: RACE, other: 'peer_b', t: 1e6, closing: 7.5 });
  check('wire: a contact report', contact?.type === 'contact' && contact.other === 'peer_b' && contact.closing === 7.5);
  check('wire: a contact report naming no car is refused', sanitizeControl({ type: 'contact', id: RACE, other: 'not a peer!', t: 1, closing: 1 }) === null);
  const st = sanitizeControl({ type: 'steward', id: RACE, call: { n: 3, kind: 'time_penalty', reason: 'punt', peer: 'peer_a', other: 'peer_b', seconds: 5, ghostS: 5, atS: 33.2, junk: 1 } });
  check('wire: a steward call', st?.type === 'steward' && st.call.kind === 'time_penalty' && st.call.seconds === 5 && st.call.ghostS === 5 && !('junk' in st.call));
  check('wire: a steward call of an unknown kind is refused', sanitizeControl({ type: 'steward', id: RACE, call: { n: 1, kind: 'ban_hammer', reason: 'punt', peer: 'a', atS: 1 } }) === null);
  const fin = sanitizeControl({ type: 'finish', id: RACE, timeS: 300, penaltyS: 5, laps: 5, bestLapMs: 60000, dq: true, tl: 3 });
  check('wire: a finish carries its disqualification and track-limit strikes', fin?.type === 'finish' && fin.dq === true && fin.tl === 3);
  const res = sanitizeControl({ type: 'result', id: RACE, final: true, rows: [{ peer: 'peer_a', position: 2, timeS: null, penaltyS: 0, laps: 5, bestLapMs: null, dnf: false, dq: true, grid: 1 }] });
  check('wire: a disqualified row reads as not finished too', res?.type === 'result' && res.rows[0].dq === true && res.rows[0].dnf === true);
  check('wire: a kick', sanitizeControl({ type: 'refuse', reason: 'kicked' })?.type === 'refuse');
}

// ---------------------------------------------------------------------------------------------------------------------
// Driving standards (driving-standards.ts): brake tests and weaving
// ---------------------------------------------------------------------------------------------------------------------
{
  /** `othersBrake`: the cars before braked there, or this far (m) before the stretch (an earlier braking point) */
  const run = (othersBrake: boolean | number) => {
    const steward = new RaceSteward(RACE, ['A', 'B', 'C', 'D'], config(true), LIGHTS_OUT);
    const tc = LIGHTS_OUT + 60_000;
    // B ahead at 40 m/s brakes hard for the 0.8 s before the touch; A 5 m behind, off the brake, at the touch
    const bz = (t: number) => 40 * ((t - LIGHTS_OUT) / 1000) + 100;
    const zTouch = bz(tc);
    const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: bz(t), vx: 0, vz: 40, brake: t > tc - 800 && t < tc + 300 ? 0.9 : 0 }) };
    const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: bz(t) - 5 - Math.max(0, Math.min(3, (tc - t) / 1000)) * 10, vx: 0, vz: t < tc && t > tc - 3000 ? 50 : 40 }) };
    // C and D went through the same stretch earlier (300 and 600 m ahead), braking there or not
    const lead = (id: string, ahead: number): Driver => ({
      id,
      clockMs: 0,
      tripMs: steady(30),
      pose: (t) => {
        const z = bz(t) + ahead;
        const at = zTouch - (typeof othersBrake === 'number' ? othersBrake : 0);
        const near = Math.abs(z - at) < (typeof othersBrake === 'number' ? 10 : 40);
        return { x: 0, z, vx: 0, vz: 40, brake: othersBrake !== false && near ? 0.9 : 0 };
      },
    });
    const calls = drive(steward, [A, B, lead('C', 300), lead('D', 600)], LIGHTS_OUT + 30_000, tc + 5000, (t) => {
      if (t === tc) steward.report('B', 'A', tc, 10, t + 30);
    });
    return { calls, contact: steward.drainIncidents().find((i) => i.kind === 'contact') };
  };
  const test = run(false);
  check(
    'brake test: hard braking where nobody brakes shifts fault to the car ahead and clears the car behind',
    test.contact?.verdict?.brakeTest === true && test.contact.verdict.atFault === 'b' && test.contact.verdict.punt === false && !test.calls.some((c) => c.peer === 'A' && c.kind === 'time_penalty'),
    JSON.stringify(test.contact?.verdict),
  );
  check(
    'brake test: penalises the car ahead with brake_test and a 5 s ghost',
    test.calls.some((c) => c.peer === 'B' && c.kind === 'time_penalty' && c.reason === 'brake_test' && c.seconds === 5 && c.ghostS === AT_FAULT_GHOST_S),
    JSON.stringify(test.calls),
  );
  const zone = run(true);
  check('braking where the others brake is no brake test: the punt stands', zone.contact?.verdict?.brakeTest === undefined && zone.calls.some((c) => c.kind === 'time_penalty' && c.peer === 'A'), JSON.stringify(zone.contact?.verdict));
  const later = run(120);
  check('braking 120 m after where the others start braking is the same braking zone: no brake test', later.contact?.verdict?.brakeTest === undefined, JSON.stringify(later.contact?.verdict));
}
{
  // Zero-lap straight-line brake-check by P1 against P2 (no prior cars in BrakeMap)
  const straightCheck = (opts: { yawRate?: number; hazardAhead?: boolean; p2Retires?: boolean; jitter?: boolean } = {}) => {
    const grid = opts.hazardAhead ? ['P1', 'P2', 'HAZ'] : ['P1', 'P2'];
    const steward = new RaceSteward(RACE, grid, config(true), LIGHTS_OUT);
    const tc = LIGHTS_OUT + 25_000;
    const tBrake = tc - 800;
    // P1 cruises at 70 m/s on full throttle on a straight, then slams brakes to 0 throttle and drops to 45 m/s
    const p1z = (t: number) => {
      if (t <= tBrake) return 500 + 70 * ((t - LIGHTS_OUT) / 1000);
      const dt = (t - tBrake) / 1000;
      const z0 = 500 + 70 * ((tBrake - LIGHTS_OUT) / 1000);
      const v = Math.max(45, 70 - 30 * dt);
      return z0 + ((70 + v) / 2) * dt;
    };
    const p1v = (t: number) => (t <= tBrake ? 70 : Math.max(45, 70 - 30 * ((t - tBrake) / 1000)));
    const P1: Driver = {
      id: 'P1',
      clockMs: 0,
      tripMs: steady(30),
      pose: (t) => ({
        x: 0,
        z: p1z(t),
        vx: 0,
        vz: p1v(t),
        yawRate: opts.yawRate ?? 0,
        brake: t >= tBrake && t < tc + 300 ? 0.95 : 0,
        throttle: t >= tBrake && t < tc + 300 ? 0 : 1,
      }),
    };
    // P2 drafts inline (0.3 m offset < 0.65 * CAR_WIDTH_M) behind P1 at 70 m/s until contact
    const P2: Driver = {
      id: 'P2',
      clockMs: 0,
      tripMs: opts.jitter ? (i) => 30 + ((i * 7919) % 300) : steady(30),
      pose: (t) => ({
        x: 0.3,
        z: t <= tc ? p1z(tc) - 5 - 70 * ((tc - t) / 1000) : p1z(tc) - 5 + 45 * ((t - tc) / 1000),
        vx: 0,
        vz: t < tc ? 70 : 45,
        brake: 0,
        throttle: 1,
      }),
    };
    const drivers: Driver[] = [P1, P2];
    if (opts.hazardAhead) {
      const hazZ = p1z(tBrake) + 55;
      drivers.push({
        id: 'HAZ',
        clockMs: 0,
        tripMs: steady(30),
        pose: () => ({ x: 0.5, z: hazZ, vx: 0, vz: 0, brake: 1, throttle: 0, hz: true }),
      });
    }
    const calls = drive(steward, drivers, LIGHTS_OUT + 18_000, tc + 5000, (t) => {
      if (t === tc) {
        steward.report('P2', 'P1', tc, 20, t + 30);
        steward.report('P1', 'P2', tc, 20, t + 30);
      }
      if (opts.p2Retires && t === tc + 500) steward.left('P2', t + 30);
    });
    return { steward, calls, contact: steward.drainIncidents().find((i) => i.kind === 'contact') };
  };

  const lap1 = straightCheck();
  check(
    'lap-1 straight brake-check: detects brakeTest with zero prior cars, shifts fault to P1, clears P2',
    lap1.contact?.verdict?.brakeTest === true && lap1.contact.verdict.atFault === 'b' && lap1.contact.verdict.punt === false && lap1.steward.penaltyS('P2') === 0,
    JSON.stringify(lap1.contact?.verdict),
  );
  check(
    'lap-1 straight brake-check: issues 5 s brake_test penalty, 5 s ghost, and at-fault points to P1; waives P2 points',
    lap1.steward.penaltyS('P1') === 5 &&
      lap1.calls.some((c) => c.peer === 'P1' && c.other === 'P2' && c.kind === 'time_penalty' && c.reason === 'brake_test' && c.seconds === 5 && c.ghostS === AT_FAULT_GHOST_S) &&
      (lap1.contact?.points.P1 ?? 0) > (lap1.contact?.points.P2 ?? 0) &&
      lap1.contact?.points.P2 === 0,
    JSON.stringify({ points: lap1.contact?.points, penP1: lap1.steward.penaltyS('P1') }),
  );
  const retired = straightCheck({ p2Retires: true });
  check(
    'lap-1 straight brake-check: assigns 10 s brake_test penalty when victim retires',
    retired.steward.penaltyS('P1') === 10 && retired.calls.some((c) => c.peer === 'P1' && c.reason === 'brake_test' && c.seconds === 10),
    JSON.stringify(retired.calls),
  );
  const corner = straightCheck({ yawRate: 0.25 });
  check(
    'corner braking punt: lead car turning into a corner keeps fault on trailing car',
    corner.contact?.verdict?.brakeTest === undefined && corner.contact?.verdict?.atFault === 'a' && corner.steward.penaltyS('P2') === 5 && corner.steward.penaltyS('P1') === 0,
    JSON.stringify(corner.contact?.verdict),
  );
  const hazard = straightCheck({ hazardAhead: true });
  check(
    'stopped hazard ahead: straight-line braking in front of a stopped hazard car is not a brake test',
    hazard.contact?.verdict?.brakeTest === undefined && hazard.steward.penaltyS('P1') === 0,
    JSON.stringify(hazard.contact?.verdict),
  );
  const jittered = straightCheck({ jitter: true });
  check(
    'doubt (jitter): never penalises the lead car for a brake test when timing has doubt',
    jittered.contact?.verdict?.doubt === 'jitter' && jittered.contact.verdict.atFault === null && jittered.steward.penaltyS('P1') === 0,
    JSON.stringify(jittered.contact?.verdict),
  );
}
{
  const weave = (moves: 'weave' | 'one' | 'none') => {
    const steward = new RaceSteward(RACE, ['A', 'B'], config(true), LIGHTS_OUT);
    const z = (t: number) => 60 * ((t - LIGHTS_OUT) / 1000);
    const t0 = LIGHTS_OUT + 40_000;
    // B ahead on a straight: across the road in a 2 m swing every 1.2 s (weave), one move over (one), or steady
    const across = (t: number) => {
      if (t < t0) return 0;
      if (moves === 'weave') return 2 * Math.sin(((t - t0) / 1200) * Math.PI);
      if (moves === 'one') return Math.min(2.5, ((t - t0) / 1000) * 2.5);
      return 0;
    };
    const B: Driver = { id: 'B', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: across(t), z: z(t) + 12, vx: (across(t + 50) - across(t - 50)) * 10, vz: 60 }) };
    const A: Driver = { id: 'A', clockMs: 0, tripMs: steady(30), pose: (t) => ({ x: 0, z: z(t), vx: 0, vz: 60 }) };
    const calls = drive(steward, [A, B], LIGHTS_OUT + 30_000, t0 + 6000);
    return { calls, incidents: steward.drainIncidents().filter((i) => i.kind === 'weaving') };
  };
  const w = weave('weave');
  check('weaving: changing direction again and again in front of a close car is a warning', w.incidents.length >= 1 && w.calls.some((c) => c.kind === 'warning' && c.reason === 'weaving' && c.peer === 'B'), `${w.incidents.length} incidents`);
  check('weaving: the second time is 5 s', w.calls.filter((c) => c.reason === 'weaving' && c.kind === 'time_penalty').length <= 1);
  check('one move to defend is allowed', weave('one').incidents.length === 0);
  check('driving straight is nothing', weave('none').incidents.length === 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// Blue flags (blue-flag-rule.ts): a lapped car holding up the car lapping it, judged as the player offline (the lap is
// 4000 m: packetOf's lap position is the race distance mod 4000)
// ---------------------------------------------------------------------------------------------------------------------
{
  const LAP = 4000;
  const T0 = LIGHTS_OUT + 30_000;
  /**
   * L, a lap down at 40 m/s; P a lap up, `gap0` m behind it on the road at T0 and closing at `closeMs`, passing it
   * (`yields`) or held up behind it at `holdM` until `toMs`
   */
  const lapping = (o: { cfg: StewardConfig; gap0: number; closeMs: number; holdM?: number; toS: number; exempt?: string[]; lapperPit?: boolean; lappedPit?: boolean }) => {
    const steward = new RaceSteward(RACE, ['L', 'P'], o.cfg, LIGHTS_OUT);
    steward.setExempt(o.exempt ?? []);
    const zl = (t: number) => 1000 + 40 * ((t - LIGHTS_OUT) / 1000);
    const behind = (t: number) => {
      const g = o.gap0 - o.closeMs * Math.max(0, (t - T0) / 1000);
      return o.holdM !== undefined ? Math.max(o.holdM, g) : g;
    };
    const L: Driver = { id: 'L', clockMs: 2000, tripMs: steady(40), pose: (t) => ({ x: 0, z: zl(t), vx: 0, vz: 40, pit: o.lappedPit }) };
    const P: Driver = {
      id: 'P',
      clockMs: -1500,
      tripMs: steady(60),
      pose: (t) => ({ x: 1, z: zl(t) + LAP - behind(t), vx: 0, vz: 40 + (o.holdM !== undefined && behind(t) <= o.holdM ? 0 : o.closeMs), pit: o.lapperPit }),
    };
    const calls = drive(steward, [L, P], T0, T0 + o.toS * 1000);
    return { steward, calls, incidents: steward.drainIncidents().filter((i) => i.kind === 'blue_flag') };
  };
  const logOnly: StewardConfig = { ...config(false), blueFlags: true };
  const held = lapping({ cfg: logOnly, gap0: 30, closeMs: 0, toS: 26 });
  const warn = held.calls.find((c) => c.reason === 'blue_flag' && c.kind === 'warning');
  const pens = held.calls.filter((c) => c.reason === 'blue_flag' && c.kind === 'time_penalty');
  check('blue flag: held up 6 s, a warning for the lapped car, naming the lapper', warn?.peer === 'L' && warn.other === 'P' && warn.atS > 35 && warn.atS < 37.5, JSON.stringify(warn));
  check('blue flag: held up 14 s, 5 s; again 10 s later', pens.length === 2 && pens.every((c) => c.peer === 'L' && c.seconds === 5) && pens[0].atS > 43 && pens[0].atS < 45.5, JSON.stringify(pens));
  check('blue flag: applied while the rest of race control only logs (the penalty counts)', held.steward.penaltyS('L') === 10 && held.steward.penaltyS('P') === 0, `${held.steward.penaltyS('L')} s`);
  check('blue flag: never a call on the car lapping', !held.calls.some((c) => c.peer === 'P'));
  check('blue flag: each call is an incident in the log, applied, with both cars’ states', held.incidents.length === 3 && held.incidents.every((i) => i.applied && i.a === 'L' && i.b === 'P' && (i.samples?.L?.length ?? 0) > 20 && (i.samples?.P?.length ?? 0) > 20), `${held.incidents.length}`);
  check('blue flag: the flag is up for the lapped car while it holds the lapper up', held.steward.blueFlagOf('L') === 'P' && held.steward.blueFlagOf('P') === null);
  const quick = lapping({ cfg: logOnly, gap0: 80, closeMs: 15, toS: 12 });
  check('blue flag: a lapped car that lets the lapper through at once gets nothing', !quick.calls.some((c) => c.reason === 'blue_flag') && quick.incidents.length === 0 && quick.steward.blueFlagOf('L') === null);
  const slowPass = lapping({ cfg: logOnly, gap0: 60, closeMs: 6, holdM: 20, toS: 9 });
  check('blue flag: kept 20 m behind for longer than 6 s is a warning, not yet a penalty', slowPass.calls.some((c) => c.reason === 'blue_flag' && c.kind === 'warning') && !slowPass.calls.some((c) => c.kind === 'time_penalty'));
  check('blue flag: off, nothing', lapping({ cfg: config(false), gap0: 30, closeMs: 0, toS: 20 }).calls.length === 0);
  check('blue flag: a lapper in the pit lane holds nobody up', !lapping({ cfg: logOnly, gap0: 30, closeMs: 0, toS: 20, lapperPit: true }).calls.some((c) => c.reason === 'blue_flag'));
  check('blue flag: a lapped car in the pit lane is not judged', !lapping({ cfg: logOnly, gap0: 30, closeMs: 0, toS: 20, lappedPit: true }).calls.some((c) => c.reason === 'blue_flag'));
  check('blue flag: a car never called (a room’s AI car) is not judged…', !lapping({ cfg: logOnly, gap0: 30, closeMs: 0, toS: 20, exempt: ['L'] }).calls.some((c) => c.reason === 'blue_flag'));
  check('blue flag: …but laps the others as any car', lapping({ cfg: logOnly, gap0: 30, closeMs: 0, toS: 20, exempt: ['P'] }).calls.some((c) => c.reason === 'blue_flag' && c.peer === 'L'));
  const given = lapping({ cfg: { ...logOnly, lapLengthM: LAP }, gap0: 30, closeMs: 0, toS: 15 });
  check('blue flag: a lap length given (a room’s host) judges the same', given.calls.filter((c) => c.reason === 'blue_flag').length === 2);
  check('blue flag: a call survives the wire', sanitizeControl({ type: 'steward', id: RACE, call: pens[0] }) !== null);

  const rule = new BlueFlagRule();
  rule.observe(150, 150);
  const unknown = rule.lapLengthM;
  rule.observe(-37.5, LAP - 37.5);
  rule.observe(LAP + 2 * LAP + 10, 10);
  check('blue flag: the lap is worked out from race distance against lap position', unknown === null && rule.lapLengthM === LAP, `${rule.lapLengthM}`);
  check('blue flag: nothing is judged before the lap is known', new BlueFlagRule().update(LIGHTS_OUT, []).length === 0);

  const me = new StewardClient('L');
  me.apply({ n: 1, kind: 'warning', reason: 'blue_flag', peer: 'L', other: 'P', atS: 36 }, 36);
  const w = me.feed(37, (p) => (p === 'P' ? 'PPP' : 'LLL'))[0];
  check('blue flag: the lapped car is told to let the lapper through', w?.kind === 'warning' && w.text === 'Blue flag warning' && w.detail === 'Let PPP through', JSON.stringify(w));
  me.apply({ n: 2, kind: 'time_penalty', reason: 'blue_flag', peer: 'L', other: 'P', seconds: 5, atS: 44 }, 44);
  const pen = me.feed(45, (p) => p)[0];
  check('blue flag: then its penalty, and why', pen?.kind === 'penalty' && pen.text.includes('5') && pen.detail === 'Ignoring the blue flag', JSON.stringify(pen));
  const lapper = new StewardClient('P');
  lapper.apply({ n: 1, kind: 'warning', reason: 'blue_flag', peer: 'L', other: 'P', atS: 36 }, 36);
  check('blue flag: the lapper is not shown the other car’s warning', lapper.feed(37, (p) => p).length === 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// A car taking the calls (steward-client.ts)
// ---------------------------------------------------------------------------------------------------------------------
{
  const me = new StewardClient('me', ['slow']);
  check('client: a car ghosted for the race touches nobody from the start', me.ghosted('slow', 0) && !me.ghosted('other', 0));
  me.apply({ n: 1, kind: 'time_penalty', reason: 'punt', peer: 'other', other: 'me', seconds: 5, ghostS: 5, atS: 10 }, 10);
  check('client: the car at fault races as a ghost for its 5 s', me.ghosted('other', 14.9) && !me.ghosted('other', 15.1));
  const feed = me.feed(11, (p) => p.toUpperCase().slice(0, 3));
  check('client: the car hit is told who got the penalty, and why', feed[0]?.kind === 'penalty' && feed[0].text.includes('OTH') && feed[0].text.includes('5') && (feed[0].detail ?? '').includes('ME'), JSON.stringify(feed[0]));
  check('client: a message leaves the feed after a while', me.feed(20, (p) => p).length === 0);
  me.apply({ n: 1, kind: 'time_penalty', reason: 'punt', peer: 'other', other: 'me', seconds: 5, ghostS: 5, atS: 10 }, 30);
  check('client: a repeated call changes nothing', !me.ghosted('other', 31));
  me.apply({ n: 7, kind: 'time_penalty', reason: 'punt', peer: 'late', other: 'me', seconds: 5, ghostS: 5, ghostUntilS: 36, atS: 31 }, 35);
  check('client: a call that arrives late ends its ghost when everyone else’s does', me.ghosted('late', 35.9) && !me.ghosted('late', 36.1));
  me.apply({ n: 2, kind: 'warning', reason: 'wrong_way', peer: 'me', next: 'pits', inS: 10, atS: 40 }, 40);
  const warn = me.feed(43, (p) => p);
  check('client: a wrong-way warning counts down to the pits', warn[0]?.kind === 'warning' && (warn[0].detail ?? '').includes('7'), JSON.stringify(warn[0]));
  me.apply({ n: 3, kind: 'pits', reason: 'wrong_way', peer: 'me', atS: 50 }, 50);
  check('client: an order to the pits is taken once', me.takePitsOrder() && !me.takePitsOrder());
  me.apply({ n: 4, kind: 'warning', reason: 'wrong_way', peer: 'third', atS: 51 }, 51);
  check('client: another car\u2019s auto-moderation warning is not shown', me.feed(52, (p) => p).every((m) => m.id !== 100_004));
  me.apply({ n: 5, kind: 'dq', reason: 'incident_limit', peer: 'third', atS: 60 }, 60);
  check('client: a disqualified car is out, a ghost, and everyone hears of it', me.isOut('third') && me.ghosted('third', 1e6) && me.feed(61, (p) => p).some((m) => m.id === 100_005));
  me.apply({ n: 6, kind: 'removed', reason: 'blocking', peer: 'me', atS: 70 }, 70);
  check('client: the player taken out knows it', me.selfOut === 'removed');

  // A contact warning goes to both cars: each is told the other one's code, never its own
  const contact = { n: 1, kind: 'warning', reason: 'contact', peer: 'striker', other: 'hit', atS: 80 } as const;
  const named = (local: string) => {
    const c = new StewardClient(local);
    c.apply(contact, 80);
    return c.feed(81, (p) => p.toUpperCase())[0];
  };
  const striker = named('striker');
  const hit = named('hit');
  check('client: the car warned for contact is told the car it hit', striker?.kind === 'warning' && striker.detail === 'Contact with HIT', JSON.stringify(striker));
  check('client: the car hit is told the car warned', hit?.kind === 'warning' && hit.detail === 'Contact with STRIKER', JSON.stringify(hit));

  // Brake-test penalty feed message for both the penalized lead driver and the trailing victim
  const btCall = { n: 10, kind: 'time_penalty', reason: 'brake_test', peer: 'p1', other: 'p2', seconds: 5, ghostS: 5, atS: 90 } as const;
  const p1Client = new StewardClient('p1');
  p1Client.apply(btCall, 90);
  const p1Feed = p1Client.feed(91, (p) => p.toUpperCase())[0];
  const p2Client = new StewardClient('p2');
  p2Client.apply(btCall, 90);
  const p2Feed = p2Client.feed(91, (p) => p.toUpperCase())[0];
  check(
    'client: brake_test penalty shows readable message for both penalized driver and victim',
    p1Feed?.kind === 'penalty' &&
      p1Feed.text === '5 s time penalty' &&
      p1Feed.detail === 'Brake-testing P2' &&
      p2Feed?.kind === 'penalty' &&
      p2Feed.text === 'P1 · 5 s penalty' &&
      p2Feed.detail === 'Brake-testing P2',
    JSON.stringify({ p1Feed, p2Feed }),
  );
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll online race control checks passed');
