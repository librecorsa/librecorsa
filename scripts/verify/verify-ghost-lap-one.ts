/**
 * The opening lap's ghost in online races (Discussions #395, #423): with a room's `ghost_lap1` rule (new rooms' default)
 * and an open race's `protected`, no two cars touch while either is still on its first lap, a rolling start's
 * formation included; a pair turns solid once both cars have started lap 2 and are first seen clear.
 *
 *   npx tsx scripts/verify/verify-ghost-lap-one.ts
 *
 *  1. The notice: "Lap 1: no contact" on the race control feed for the first seconds of such a race, and only then.
 *  2. Race control (race-steward.ts) drops a contact report from the opening lap, on the race server (no lap length)
 *     and on a room's host (with it), and still judges the same contact on lap 2.
 *  3. Two clients, each with its own car and race, cars overlapping from the start into lap 2, packets between them
 *     delayed: neither car's half of any contact (online-contacts.ts `touchOtherPlayers`, as drive-session.ts and the
 *     simulation worker's tail run it) touches on lap 1, both are drawn see-through, both touch on lap 2 once clear,
 *     and the two clients agree on when contact is on (to within the packets' delay).
 *  4. A room race headless (scripts/lib/room-race-harness.ts): host, guest and two AI cars; nothing touches on lap 1,
 *     the host draws its AI cars see-through as the guest does, and two AI cars forced into each other pass through on
 *     lap 1 and touch on lap 2 (and on lap 1 under `on`). Under Ghost mode (`off`) nothing ever touches: two AI cars
 *     forced together on lap 1 or lap 2, an AI car forced onto the host's car or the guest's; race control hears of no
 *     contact and drops a forged report (under `on` the same forcing touches and the same report is looked at).
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { isRoomAiId, type CollisionMode, type MpStartType, type RaceStartInfo } from '../../src/lib/net/wire';
import { RaceSteward, type StewardConfig } from '../../src/lib/net/steward/race-steward';
import type { StatePacketLike } from '../../src/lib/net/steward/car-history';
import { MultiplayerRace, OPENING_LAP_NOTICE_S } from '../../src/lib/sim/race-session';
import { touchOtherPlayers } from '../../src/lib/sim/online-contacts';
import { ghostsOpeningLap, inOpeningLapGhost, OPENING_LAP_GHOST_MAX_M } from '../../src/lib/sim/mp-contact';
import type { InterpolatedPeerState } from '../../src/lib/sim/multiplayer-sync';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { createLcLmdhSim } from '../../src/lib/sim/proto/LcLmdhSim';
import { getActiveTrackData } from '../../src/lib/track-data';
import { text } from '../../src/lib/text';
import { FRAME_S, loadCircuit, RoomAiRace } from '../lib/room-race-harness';
import { hasV4Wasm } from '../lib/v4-session';
import { seededRng } from '../../src/lib/sim/ai-tuning';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const t0 = performance.now();
const section = (title: string) => console.log(`\n== ${title} (at ${((performance.now() - t0) / 1000).toFixed(1)} s)`);

const LIGHTS_START = 10_000;
const HOLD_MS = 500;
const startInfo = (id: string, collisions: CollisionMode, startType: MpStartType = 'standing'): RaceStartInfo => ({
  id,
  lightsStartHostMs: LIGHTS_START,
  holdMs: startType === 'rolling' ? 0 : HOLD_MS,
  laps: 3,
  collisions,
  carClass: 'proto',
  vehicle: 'lc-lmdh',
  trackId: 'rwanda_official_short',
  grid: ['a', 'b'],
  startType,
});
/** Lights out on the host's clock: five lights a second apart and the hold, or at once for a rolling start */
const lightsOutOf = (start: RaceStartInfo) => (start.startType === 'rolling' ? start.lightsStartHostMs : start.lightsStartHostMs + 5000 + start.holdMs);
const roster = [
  { peerId: 'a', name: 'Alpha', code: 'AAA', color: '#ff0000' },
  { peerId: 'b', name: 'Bravo', code: 'BBB', color: '#0000ff' },
];
const newRace = (start: RaceStartInfo, lapLen: number, me: 'a' | 'b', spectating = false) =>
  new MultiplayerRace(start, lapLen, me, roster.find((r) => r.peerId === me)!, roster, { spectating });

// ---------------------------------------------------------------------------------------------------------------------
section('1. The notice at the start');
{
  const noticeAt = (collisions: CollisionMode, lapLen: number, atS: number, spectating = false) => {
    const start = startInfo(`notice-${collisions}`, collisions);
    const race = newRace(start, lapLen, 'a', spectating);
    race.lapClock.reset(lapLen - 20);
    const status = race.status(race.frame(lightsOutOf(start) + atS * 1000), 0);
    return status.raceControl?.find((m) => m.text === text('game.raceControl.openingLapGhost')) ?? null;
  };
  const room = noticeAt('ghost_lap1', 3000, 1);
  const open = noticeAt('protected', 3000, 1);
  check(
    'a room (ghost_lap1) and an open race (protected) say "Lap 1: no contact" at the start',
    room !== null && open !== null && room.kind === 'info' && room.detail === text('game.raceControl.openingLapGhostDetail'),
    `${room?.text} · ${room?.detail}`,
  );
  check('…and not under full contact (on) or Ghost mode (off)', noticeAt('on', 3000, 1) === null && noticeAt('off', 3000, 1) === null);
  check(`…only for its first ${OPENING_LAP_NOTICE_S} s`, noticeAt('ghost_lap1', 3000, OPENING_LAP_NOTICE_S - 0.5) !== null && noticeAt('ghost_lap1', 3000, OPENING_LAP_NOTICE_S + 0.5) === null);
  check('…and not to a spectator', noticeAt('ghost_lap1', 3000, 1, true) === null);
  const leMans = noticeAt('protected', 13_626, 1);
  check(
    `on a lap longer than ${OPENING_LAP_GHOST_MAX_M / 1000} km it says the ghost's distance`,
    leMans?.detail === text('game.raceControl.openingLapGhostDetailKm', { km: OPENING_LAP_GHOST_MAX_M / 1000 }),
    leMans?.detail ?? 'none',
  );
  check(
    'the rule: ghost_lap1 and protected ghost the opening lap, on and off do not',
    ghostsOpeningLap('ghost_lap1') && ghostsOpeningLap('protected') && !ghostsOpeningLap('on') && !ghostsOpeningLap('off'),
  );
  check(
    'a car is in the ghost from the grid to the line that starts lap 2 (6 km at most)',
    inOpeningLapGhost(-40, 3000) && inOpeningLapGhost(2999.9, 3000) && !inOpeningLapGhost(3000, 3000) && inOpeningLapGhost(5999, 13_626) && !inOpeningLapGhost(6000, 13_626),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
section('2. Race control drops contact reports from the opening lap');
{
  const RACE = 'steward-lap1';
  const LAP = 4000;
  const LIGHTS_OUT = 100_000;
  /** A punt (A into the back of B braking), at race distance `atDist` for B; returns the contact incidents */
  const punt = (config: StewardConfig, atDist: number) => {
    const steward = new RaceSteward(RACE, ['A', 'B'], config, LIGHTS_OUT);
    const tc = LIGHTS_OUT + 30_000;
    // B at 50 m/s, braking to 30 over the last second (40 on average), at `atDist` at the touch
    const bz = (t: number) => atDist - 40 + (t < tc - 1000 ? 50 : 40) * ((t - (tc - 1000)) / 1000);
    const pose = (id: 'A' | 'B', t: number) => {
      const zB = bz(t);
      return id === 'B'
        ? { x: 0, z: zB, vx: 0, vz: t < tc - 1000 ? 50 : 30, brake: t >= tc - 1000 && t < tc + 500 ? 0.8 : 0 }
        : { x: 0.2, z: zB - 5 - Math.max(0, (tc - t) / 1000) * 12, vx: 0, vz: t < tc ? 42 : 32, brake: 0 };
    };
    const packet = (p: { x: number; z: number; vx: number; vz: number; brake: number }, t: number): StatePacketLike => ({
      timestampMs: t,
      pos: [p.x, 0, p.z],
      quat: [0, 0, 0, 1],
      linVel: [p.vx, 0, p.vz],
      angVel: [0, 0, 0],
      speedKmh: Math.hypot(p.vx, p.vz) * 3.6,
      brake: p.brake,
      throttle: p.brake > 0 ? 0 : 1,
      // (on a lap of LAP m: the lap position is the race distance less whole laps, the grid's a lap back)
      trackS: ((p.z % LAP) + LAP) % LAP,
      race: { id: RACE, dist: p.z },
    });
    for (let t = tc - 5000; t <= tc + 5000; t += 50) {
      for (const id of ['A', 'B'] as const) steward.ingest(id, packet(pose(id, t), t), t + 40);
      if (t === tc) {
        steward.report('B', 'A', tc + 10, 12, t + 40);
        steward.report('A', 'B', tc - 5, 11, t + 45);
      }
      steward.tick(t + 60);
    }
    return steward.drainIncidents().filter((i) => i.kind === 'contact');
  };
  const server: StewardConfig = { enforce: true, judgeContact: true, autoModeration: false, ghostOpeningLap: true };
  const host: StewardConfig = { ...server, lapLengthM: LAP };
  const off: StewardConfig = { enforce: true, judgeContact: true, autoModeration: false };
  const lap1Server = punt(server, 1500);
  const lap2Server = punt(server, LAP + 1500);
  const lap1Host = punt(host, 1500);
  const lap2Host = punt(host, LAP + 1500);
  const lap1Off = punt(off, 1500);
  check('race server (lap length unknown): a lap-1 punt is no incident, the same punt on lap 2 is one', lap1Server.length === 0 && lap2Server.length === 1, `lap1 ${lap1Server.length} lap2 ${lap2Server.length}`);
  check('room host (lap length known): the same', lap1Host.length === 0 && lap2Host.length === 1, `lap1 ${lap1Host.length} lap2 ${lap2Host.length}`);
  check('a race without the lap-1 ghost (collisions on) still judges the lap-1 punt', lap1Off.length === 1 && lap1Off[0].verdict?.atFault === 'a', JSON.stringify(lap1Off[0]?.verdict ?? null));
  check('the lap-2 punt scores safety-rating points as before', (lap2Host[0]?.points.A ?? 0) > 0 && (lap2Host[0]?.points.B ?? 0) > 0, JSON.stringify(lap2Host[0]?.points));
  // A car still behind the line on the grid, the other over it: still the opening lap (dist −L ≡ trackS)
  const gridServer = punt(server, -20);
  check('a contact behind the line (a rolling start\'s formation, the grid) is dropped too', gridServer.length === 0, `${gridServer.length}`);
  // Ghost mode (a room's `off`): no car touches another, so race control drops every report, lap 2's punt too
  const ghostMode: StewardConfig = { enforce: true, judgeContact: true, autoModeration: false, ghostAll: true };
  const ghostAllHost = [punt({ ...ghostMode, lapLengthM: LAP }, 1500), punt({ ...ghostMode, lapLengthM: LAP }, LAP + 1500)];
  const ghostAllServer = [punt(ghostMode, 1500), punt(ghostMode, LAP + 1500)];
  check(
    'Ghost mode (off): race control drops the punt on lap 1 and on lap 2, on a room host and on the race server',
    [...ghostAllHost, ...ghostAllServer].every((l) => l.length === 0),
    `host ${ghostAllHost.map((l) => l.length)} server ${ghostAllServer.map((l) => l.length)}`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
section('3. Two clients, cars overlapping from the start into lap 2');
const track = getActiveTrackData(1200);
const LAP = track.totalLengthM;
{
  interface Sent {
    at: number;
    peer: InterpolatedPeerState;
  }
  interface Client {
    id: 'a' | 'b';
    other: 'a' | 'b';
    race: MultiplayerRace;
    car: SimulatorCar;
    inbox: Sent[];
    seen: InterpolatedPeerState | null;
    hitsLap1: number;
    hitsHeld: number;
    hitsLap2: number;
    seeThroughLap1: number;
    solidLookLap1: number;
  }
  const peerOf = (c: Client): InterpolatedPeerState => {
    const car = c.car;
    const v = car.worldVelocity ?? new THREE.Vector3();
    return {
      peerId: c.id,
      driverCode: c.id === 'a' ? 'AAA' : 'BBB',
      teamColorHex: '#ffffff',
      vehicle: 'lc-lmdh',
      position: car.worldPosition.clone(),
      quaternion: car.worldQuaternion.clone(),
      linearVelocity: new THREE.Vector3(v.x, v.y, v.z),
      steerAngle: 0,
      wheelRPMs: [0, 0, 0, 0],
      throttle: 1,
      brake: 0,
      trackS: car.sMeters,
      speedKmh: car.telemetry.speedKmh,
      isAiPeer: false,
      contactReady: true,
      race: c.race.progress(),
    } as unknown as InterpolatedPeerState;
  };

  /**
   * One race between the two clients: both cars driven along the same line, B 1 m ahead of A and 0.6 m to its side
   * (inside each other), from the grid (or a rolling start's formation) to 40 m into lap 2; then B pulls clear and drops
   * back into A. Packets reach the other client `delayFrames` frames later
   */
  const run = (collisions: CollisionMode, startType: MpStartType, delayFrames: number) => {
    const start = startInfo(`two-${collisions}-${startType}-${delayFrames}`, collisions, startType);
    const clients: Client[] = (['a', 'b'] as const).map((id) => ({
      id,
      other: id === 'a' ? 'b' : 'a',
      race: newRace(start, LAP, id),
      car: createLcLmdhSim(track, null),
      inbox: [],
      seen: null,
      hitsLap1: 0,
      hitsHeld: 0,
      hitsLap2: 0,
      seeThroughLap1: 0,
      solidLookLap1: 0,
    }));
    const [A, B] = clients;
    // A's race distance: on the grid 30 m behind the line (a rolling start's formation 400 m back)
    const startDist = startType === 'rolling' ? -400 : -30;
    const lat = { a: 0, b: 0.6 };
    const place = (c: Client, dist: number, speedMs: number) => c.car.teleportToDistance(((dist % LAP) + LAP) % LAP, speedMs, lat[c.id]);
    place(A, startDist, 0);
    place(B, startDist + 1, 0);
    for (const c of clients) c.race.lapClock.reset(c.car.sMeters);
    let hostMs = LIGHTS_START - 1000;
    let dist = startDist;
    let frame = 0;
    let phase: 'together' | 'apart' | 'back' = 'together';
    let apartFrames = 0;
    let backFrames = 0;
    let disagree = 0;
    let disagreeLap1 = 0;
    const firstSolid: Record<string, number | null> = { a: null, b: null };
    const speed = 45;
    while (frame < 200_000) {
      frame++;
      hostMs += FRAME_S * 1000;
      const f = A.race.frame(hostMs);
      const racing = f.phase === 'racing';
      // At speed near the line (the start, the end of lap 1) and from lap 2 on; elsewhere, where nothing changes, up to
      // 120 m a frame (the lap clock takes any step under half a lap; a teleport costs ~10 ms)
      if (racing) {
        const slow = phase !== 'together' || (dist >= -30 && dist < 10) || dist >= LAP - 30;
        dist = slow ? dist + speed * FRAME_S : Math.min(dist + 120, dist < -30 ? -30 : LAP - 30);
      }
      if (phase === 'together' && dist >= LAP + 40) phase = 'apart';
      // (standing on the grid until lights out)
      if (racing) {
        place(A, dist, speed);
        place(B, dist + (phase === 'apart' ? 25 : 1), speed);
      }
      if (phase === 'apart' && ++apartFrames > 20) phase = 'back';
      if (phase === 'back' && ((A.hitsLap2 > 0 && B.hitsLap2 > 0) || ++backFrames > 400)) break;
      for (const c of clients) {
        if (racing) c.race.lapClock.update(c.car.sMeters, f.raceTimeS, start.laps);
        // (what this client sends now reaches the other `delayFrames` frames later)
        clients.find((o) => o.id === c.other)!.inbox.push({ at: frame + delayFrames, peer: peerOf(c) });
      }
      const active: Record<string, boolean> = {};
      for (const c of clients) {
        while (c.inbox.length > 0 && c.inbox[0].at <= frame) c.seen = c.inbox.shift()!.peer;
        const peer = c.seen;
        if (!peer) continue;
        c.race.ingestPeers([peer], racing ? f.raceTimeS : 0);
        const p = c.car.worldPosition;
        const v = c.car.worldVelocity ?? { x: 0, z: 0 };
        const hits = touchOtherPlayers(
          c.car,
          [peer],
          {
            dtS: FRAME_S,
            driving: true,
            collisionMode: collisions,
            localSafetyGhost: false,
            race: c.race,
            frame: f,
            guard: c.race.guard,
            guardSelf: { x: p.x, z: p.z, vx: v.x, vz: v.z },
            inPitlane: () => false,
          },
          { x: v.x, z: v.z },
        );
        active[c.id] = c.race.collisionsActiveWith(f, c.other);
        const ownLap1 = c.race.lapClock.distM < LAP;
        if (phase === 'together' && ownLap1) {
          c.hitsLap1 += hits;
          if (racing) peer.passThrough ? c.seeThroughLap1++ : c.solidLookLap1++;
        } else if (phase === 'together') c.hitsHeld += hits;
        else c.hitsLap2 += hits;
        if (active[c.id] && firstSolid[c.id] === null) firstSolid[c.id] = frame;
      }
      if (active.a !== undefined && active.b !== undefined && active.a !== active.b) {
        disagree++;
        if (A.race.lapClock.distM < LAP - 1 && B.race.lapClock.distM < LAP - 1) disagreeLap1++;
      }
    }
    return { A, B, disagree, disagreeLap1, firstSolid };
  };

  for (const [collisions, startType] of [
    ['ghost_lap1', 'standing'],
    ['ghost_lap1', 'rolling'],
    ['protected', 'standing'],
  ] as const) {
    for (const delayFrames of [0, 3]) {
      const r = run(collisions, startType, delayFrames);
      const label = `${collisions}, ${startType} start, packets ${Math.round(delayFrames * FRAME_S * 1000)} ms late`;
      check(
        `${label}: no contact on lap 1 on either client${startType === 'rolling' ? ' (formation included)' : ''}`,
        r.A.hitsLap1 === 0 && r.B.hitsLap1 === 0,
        `A ${r.A.hitsLap1} B ${r.B.hitsLap1}`,
      );
      check(
        `${label}: each draws the other see-through on every racing frame of lap 1`,
        r.A.seeThroughLap1 > 0 && r.B.seeThroughLap1 > 0 && r.A.solidLookLap1 === 0 && r.B.solidLookLap1 === 0,
        `see-through frames A ${r.A.seeThroughLap1}/${r.A.seeThroughLap1 + r.A.solidLookLap1} B ${r.B.seeThroughLap1}/${r.B.seeThroughLap1 + r.B.solidLookLap1}`,
      );
      check(`${label}: still inside each other as lap 2 starts, they stay apart until first seen clear`, r.A.hitsHeld === 0 && r.B.hitsHeld === 0, `A ${r.A.hitsHeld} B ${r.B.hitsHeld}`);
      check(`${label}: on lap 2, once clear, both cars touch`, r.A.hitsLap2 > 0 && r.B.hitsLap2 > 0, `A ${r.A.hitsLap2} B ${r.B.hitsLap2}`);
      const gap = r.firstSolid.a !== null && r.firstSolid.b !== null ? Math.abs(r.firstSolid.a - r.firstSolid.b) : Infinity;
      check(
        `${label}: the clients agree when contact comes on (${delayFrames === 0 ? 'the same frame' : `within ${delayFrames + 1} frames`})`,
        r.disagreeLap1 === 0 && gap <= delayFrames + 1 && r.disagree <= delayFrames + 1,
        `first solid a@${r.firstSolid.a} b@${r.firstSolid.b}, frames apart ${r.disagree}`,
      );
    }
  }
  // Full contact as the control: the same overlap touches at once on lap 1
  const on = run('on', 'standing', 0);
  check('control: under full contact (on) the same overlap touches on lap 1', on.A.hitsLap1 > 0 && on.B.hitsLap1 > 0, `A ${on.A.hitsLap1} B ${on.B.hitsLap1}`);
}

// ---------------------------------------------------------------------------------------------------------------------
async function roomRace(): Promise<void> {
  section('4. A room race with AI cars (host, guest, two AI drivers), the host on Physics V4');
  const circuit = hasV4Wasm() ? loadCircuit('test_pad') : null;
  if (!circuit) {
    console.log('SKIP  no V4 build (public/wasm/st): scripts/build-wasm.sh makes it');
  } else {
    const aiCars = (h: RoomAiRace) => h.field?.roomCars() ?? [];
    const contactsOf = (h: RoomAiRace) => h.field?.contactCheck.v4 ?? 0;
    const hitsOf = (h: RoomAiRace) => h.sides().reduce((n, s) => n + [...s.hits.values()].reduce((a, b) => a + b, 0), 0);
    const playerContactsOf = (h: RoomAiRace) => [...(h.roomAi.current?.playerContacts.values() ?? [])].reduce((a, b) => a + b, 0);
    // (every run the same: the ids, the lights' hold and the damage are drawn)
    Math.random = seededRng(1);
    const setUp = async (collisions: CollisionMode, stewards = false) => {
      const h = await RoomAiRace.create(circuit.track, circuit.root, { trackId: 'test_pad', vehicle: 'lc-lmdh', aiDrivers: 2, laps: 5, collisions, stewards, guest: true, oneWayMs: 40 });
      await h.startRace(1000);
      return h;
    };
    /** Counts the contact reports the host's race control hears from here on (the AI cars', the host's, the guest's) */
    const countReports = (h: RoomAiRace) => {
      const race = h.host.race!;
      const hear = race.stewardContact.bind(race);
      let n = 0;
      race.stewardContact = (...args) => {
        n++;
        hear(...args);
      };
      return () => n;
    };
    const L = circuit.track.totalLengthM;
    /** How far into lap 1 the AI cars race before they are forced together (m) */
    const FIRST_CORNERS_M = 900;

    /** Every car's race distance on the host (its own, the guest's as the guest keeps it, the AI cars') */
    const dists = (h: RoomAiRace) => [h.host.race?.lapClock.distM ?? 0, h.guest?.race?.lapClock.distM ?? 0, ...aiCars(h).map((c) => c.clock.distM)];
    const contactsNow = (h: RoomAiRace) => ({ hits: hitsOf(h), aiPlayer: playerContactsOf(h), field: contactsOf(h) });
    /** Steps the race until `until` holds (at most `maxS` of race), calling `each` on every racing frame */
    const runUntil = async (h: RoomAiRace, until: () => boolean, maxS: number, each?: () => void) => {
      for (let i = 0; i < 60 * maxS; i++) {
        await h.step();
        if (h.host.frame?.phase !== 'racing' || aiCars(h).length < 2) continue;
        if (until()) return true;
        each?.();
      }
      return false;
    };
    /** AI car 2 put into the back of AI car 1, half over it and faster, for 20 frames: the contacts V4 recorded */
    const forceOverlap = async (h: RoomAiRace) => {
      const x = aiCars(h)[0].sim;
      const before = contactsOf(h);
      await h.move(2, x.sMeters - 3, x.lateralOffsetM + 0.4, Math.max(20, x.vxMs) + 6);
      for (let i = 0; i < 20; i++) await h.step();
      return contactsOf(h) - before;
    };
    /** AI car 1 put into the back of another car (`at`: where it is now) likewise */
    const forceOnto = async (h: RoomAiRace, at: () => { s: number; lat: number; vMs: number } | null) => {
      const before = contactsNow(h);
      const t = at();
      if (t) await h.move(1, t.s - 3, t.lat + 0.4, Math.max(20, t.vMs) + 6);
      for (let i = 0; i < 20; i++) await h.step();
      const after = contactsNow(h);
      return { hits: after.hits - before.hits, aiPlayer: after.aiPlayer - before.aiPlayer, field: after.field - before.field };
    };
    /** The host's car, and the guest's as the host draws it */
    const hostCarAt = (h: RoomAiRace) => () => ({ s: h.host.car.sMeters, lat: h.host.car.lateralOffsetM, vMs: h.host.car.vxMs });
    const guestCarAt = (h: RoomAiRace) => () => {
      const p = h.host.peers.find((q) => q.peerId === h.guest!.mp.localPeerId);
      if (!p) return null;
      const on = circuit.track.projectWorldToTrack(p.position.x, p.position.z, p.trackS);
      return { s: on.s, lat: on.lateralOffset, vMs: p.speedKmh / 3.6 };
    };
    /**
     * The two AI cars taken on to lap 2 (moved along their road a third of a lap a frame, so their lap clocks count the
     * line), a car length apart and then clear of each other: the lap each is on
     */
    const toLap2 = async (h: RoomAiRace) => {
      let at = aiCars(h)[0].clock.distM;
      while (Math.min(...aiCars(h).map((c) => c.clock.distM)) < L + 200) {
        at += L / 3;
        await h.move(1, at, 0, 40);
        await h.move(2, at + 30, 0, 40);
        for (let i = 0; i < 4; i++) await h.step();
      }
      for (let i = 0; i < 10; i++) await h.step();
      return aiCars(h).map((c) => Math.floor(c.clock.distM / L) + 1);
    };
    /**
     * A contact report the host's race control hears from the guest's game (a modified one, in a race where the cars
     * can't touch) against the host's car, closing at 12 m/s: race control's calls on the guest for it, a second on
     */
    const forgedReportCalls = async (h: RoomAiRace) => {
      const guestId = h.guest!.mp.localPeerId;
      const hostId = h.host.mp.localPeerId;
      const t = h.host.mp.hostNowMs(h.nowMs);
      const callsBefore = h.host.calls.length;
      h.host.race!.stewardContact(guestId, hostId, t, 12, t);
      for (let i = 0; i < 60; i++) await h.step();
      return h.host.calls.slice(callsBefore).filter((c) => c.peer === guestId && c.reason === 'contact');
    };

    // One race under ghost_lap1, as it runs: the first corners, two AI cars forced into each other, the rest of lap 1
    // (every car on it), then the same AI cars forced together again on lap 2
    {
      const h = await setUp('ghost_lap1');
      let seeThrough = 0;
      let solidLook = 0;
      let disagree = 0;
      let compared = 0;
      let racing = 0;
      // While every car is on lap 1: how the host draws its AI cars, and whether host and guest agree contact is off
      const watch = () => {
        racing++;
        const hf = h.host.frame!;
        const gf = h.guest!.frame;
        for (const p of h.host.peers) if (isRoomAiId(p.peerId)) p.passThrough ? seeThrough++ : solidLook++;
        if (gf?.phase === 'racing') {
          compared++;
          if (h.host.race!.collisionsActiveWith(hf, h.guest!.mp.localPeerId) !== h.guest!.race!.collisionsActiveWith(gf, h.host.mp.localPeerId)) disagree++;
        }
      };
      // (the first corners and on: the opening lap's carnage; the whole lap would take most of two minutes here)
      const intoLap1 = await runUntil(h, () => Math.min(...aiCars(h).map((c) => c.clock.distM)) >= FIRST_CORNERS_M, 60, watch);
      const firstCorners = contactsNow(h);
      const forcedLap1 = await forceOverlap(h);
      const afterForced = contactsNow(h);
      check('ghost_lap1 room: a race with two AI cars gets going', intoLap1 && racing > 600 && Math.max(...dists(h)) < L, `${racing} racing frames, every car on lap 1`);
      check(
        `ghost_lap1 room: nothing touches in the first ${FIRST_CORNERS_M} m (players, AI against players, AI against AI)`,
        firstCorners.hits === 0 && firstCorners.aiPlayer === 0 && firstCorners.field === 0,
        JSON.stringify(firstCorners),
      );
      check('ghost_lap1 room: two AI cars driven into each other on lap 1 pass through', forcedLap1 === 0 && afterForced.hits === 0 && afterForced.aiPlayer === 0, `field contacts ${forcedLap1}`);
      check('ghost_lap1 room: the host draws its AI cars see-through on lap 1', seeThrough > 0 && solidLook === 0, `${seeThrough} of ${seeThrough + solidLook} car-frames`);
      check('ghost_lap1 room: host and guest agree contact is off between them on lap 1', compared > 600 && disagree === 0, `${disagree} of ${compared} frames apart`);
      // The two AI cars taken on to lap 2 and clear of each other, before they are forced together again
      const laps = await toLap2(h);
      const forcedLap2 = await forceOverlap(h);
      check('ghost_lap1 room: on lap 2 (both past the line, first seen clear) the same two AI cars touch', forcedLap2 > 0 && laps.every((l) => l === 2), `field contacts ${forcedLap2} (laps ${laps})`);
      await h.close();
    }
    // Full contact as the control, race control on: the same forced overlap touches on lap 1, an AI car forced onto the
    // host's car or the guest's touches it, race control hears of it, and it looks at the forged report
    {
      const h = await setUp('on', true);
      const reports = countReports(h);
      // (the guest's driver sees nobody: 200 m back, it runs into no car of its own accord)
      while (h.host.frame?.phase !== 'racing') await h.step();
      h.guest!.car.teleportToDistance(h.guest!.car.sMeters - 200, 0, h.guest!.car.lateralOffsetM);
      const intoLap1 = await runUntil(h, () => Math.min(...aiCars(h).map((c) => c.clock.distM)) >= FIRST_CORNERS_M, 60);
      const forced = await forceOverlap(h);
      check('control: under full contact (on) the two AI cars touch on lap 1', intoLap1 && forced > 0, `field contacts ${forced}`);
      const ontoHost = await forceOnto(h, hostCarAt(h));
      const ontoGuest = await forceOnto(h, guestCarAt(h));
      check(
        'control: under full contact (on) an AI car forced onto the host\'s car or the guest\'s touches it',
        ontoHost.field > 0 && ontoGuest.aiPlayer + ontoGuest.hits > 0,
        `host: field ${ontoHost.field} · guest: AI half ${ontoGuest.aiPlayer}, players' halves ${ontoGuest.hits}`,
      );
      const heard = reports();
      const forged = await forgedReportCalls(h);
      check('control: under full contact (on) race control hears of those contacts and looks at a report', heard > 0 && forged.some((c) => c.kind === 'investigation'), `reports ${heard}, calls on the forged one ${forged.map((c) => c.kind)}`);
      await h.close();
    }
    // Ghost mode (off), race control on: no two cars ever touch (two AI cars forced together on lap 1 and on lap 2, an
    // AI car forced onto the host's car or the guest's), race control hears of no contact and drops a forged report
    {
      const h = await setUp('off', true);
      const reports = countReports(h);
      const intoLap1 = await runUntil(h, () => Math.min(...aiCars(h).map((c) => c.clock.distM)) >= FIRST_CORNERS_M, 60);
      const firstCorners = contactsNow(h);
      const forcedLap1 = await forceOverlap(h);
      check('off room: a race with two AI cars gets going', intoLap1 && Math.max(...dists(h)) < L, `every car on lap 1`);
      check(
        `off room: nothing touches in the first ${FIRST_CORNERS_M} m (players, AI against players, AI against AI)`,
        firstCorners.hits === 0 && firstCorners.aiPlayer === 0 && firstCorners.field === 0,
        JSON.stringify(firstCorners),
      );
      check('off room: two AI cars driven into each other on lap 1 pass through', forcedLap1 === 0, `field contacts ${forcedLap1}`);
      const ontoHost = await forceOnto(h, hostCarAt(h));
      const ontoGuest = await forceOnto(h, guestCarAt(h));
      check(
        'off room: an AI car driven onto the host\'s car or the guest\'s passes through',
        [ontoHost, ontoGuest].every((c) => c.field === 0 && c.aiPlayer === 0 && c.hits === 0),
        `host ${JSON.stringify(ontoHost)} · guest ${JSON.stringify(ontoGuest)}`,
      );
      const laps = await toLap2(h);
      // (more than a second since any touch on lap 1, so one now would count as a new contact: `noteContact`)
      for (let i = 0; i < 90; i++) await h.step();
      const forcedLap2 = await forceOverlap(h);
      check('off room: on lap 2 the same two AI cars still pass through', forcedLap2 === 0 && laps.every((l) => l === 2), `field contacts ${forcedLap2} (laps ${laps})`);
      const heard = reports();
      const forged = await forgedReportCalls(h);
      // (and nothing race control looked at, once any contact's consequences would have been weighed)
      for (let i = 0; i < 60 * 8; i++) await h.step();
      const looked = h.host.race!.exportLog().incidents.filter((i) => i.kind === 'contact');
      check(
        'off room: race control hears of no contact, drops a forged report, logs no contact incident',
        heard === 0 && forged.length === 0 && looked.length === 0,
        `reports ${heard}, calls on the forged one ${forged.length}, contact incidents ${looked.length}`,
      );
      await h.close();
    }
  }
}

void roomRace().then(() => {
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('\nAll opening-lap ghost checks passed.');
  process.exit(0);
});
