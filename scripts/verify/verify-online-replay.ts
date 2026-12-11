/**
 * The replay of an online race (issue #248):
 *   1. The other players' cars as the netcode draws them (MultiplayerSyncManager over the bench's simulated network,
 *      scripts/lib/netcode-bench.ts) go into the ReplayBuffer the way drive-session.ts records them, and play back
 *      where they were drawn: in order, interpolated between frames, with a player who left mid-race still there up to
 *      where they left, and untouched by the network updates that keep coming while the replay plays.
 *   2. When the replay opens (`canOpenReplay`: an online race only once it is over for the player) and which frames
 *      are recorded (`recordsReplayFrame`: an online race on after the player's flag, for the others' finishes).
 *   3. The memory cap: a full online grid (16 cars) for longer than the 20-minute window, players coming and going
 *      under new ids, and the column cap (`maxCars`).
 *   4. The gear and rpm a remote player's packets leave out (`nominalGearRpm`).
 *   5. The last online race's replay (#335): the window an online race gets on a desktop and on a phone (its memory
 *      with a full grid measured), and when the race's replay is kept, opened from the lobby, and dropped.
 *
 * Run: npx tsx scripts/verify/verify-online-replay.ts
 */
import '../lib/use-procedural-track';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { getActiveTrackData } from '../../src/lib/track-data';
import { recordDrives, seeded, SimClient, SimNet, newSample, type CarSample } from '../lib/netcode-bench';
import type { InterpolatedPeerState, NetworkVehiclePacket } from '../../src/lib/sim/multiplayer-sync';
import {
  backToLobbyAfterKeptReplay,
  canOpenKeptReplay,
  canOpenReplay,
  dropsKeptReplay,
  keepsOnlineReplay,
  ONLINE_REPLAY_TAIL_S,
  ONLINE_REPLAY_WINDOW_S,
  recordsReplayFrame,
  REPLAY_WINDOW_S,
  ReplayBuffer,
  replayWindowS,
  type KeptReplayOpenGate,
  type ReplayOpenGate,
} from '../../src/lib/sim/replay-buffer';
import { MAX_CARS } from '../../src/lib/net/grid-slots';
import { nominalGearRpm } from '../../src/lib/sim/opponent-audio';
import { steerNormOf } from '../../src/lib/sim/car-pose';
import type { ReplayCarState } from '../../src/lib/sim/lap-types';

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, eps: number, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≉ ${b} (eps=${eps})`);

const REPLAY_HZ = 20;
const F1_LIMITER_RPM = 12000;

/** One state packet from a bench car (as scripts/lib/netcode-bench.ts sends them, with no gear or rpm: a remote player's) */
function packetOf(st: CarSample, c: SimClient): Omit<NetworkVehiclePacket, 'peerId' | 'timestampMs'> {
  const wheelRpm = ((st.speedKmh / 3.6) / 0.33) * (60 / (2 * Math.PI));
  return {
    driverCode: c.name.repeat(3).slice(0, 3),
    teamColorHex: '#3671c6',
    liveryId: c.name === 'A' ? 'custom' : null,
    ...(c.name === 'A' ? { customLivery: { primary: '#112233', secondary: '#445566', accent: '#778899' } } : {}),
    name: `Driver ${c.name}`,
    vehicle: 'lc26',
    trackId: 'bench',
    race: { id: 'r8k2m4x1', dist: st.s, fin: null, laps: 0, best: 91234.5, last: 92345.25, pen: 0, cmp: 'soft' },
    pos: [st.pos.x, st.pos.y, st.pos.z],
    quat: [st.quat.x, st.quat.y, st.quat.z, st.quat.w],
    linVel: [st.vel.x, st.vel.y, st.vel.z],
    angVel: [0, st.yawRate, 0],
    steerAngle: Math.max(-1, Math.min(1, st.yawRate * 0.2)),
    wheelRPMs: [wheelRpm, wheelRpm, wheelRpm, wheelRpm],
    throttle: st.throttle,
    brake: st.brake,
    trackS: st.s,
    speedKmh: st.speedKmh,
  };
}

/** The player's own car and the cars drawn this frame, as drive-session.ts turns them into one replay frame */
function replayFrameOf(own: CarSample, drawn: readonly InterpolatedPeerState[], estGear: Map<string, number>): ReplayCarState[] {
  const cars: ReplayCarState[] = [
    {
      id: 'player',
      x: own.pos.x,
      y: own.pos.y,
      z: own.pos.z,
      qx: own.quat.x,
      qy: own.quat.y,
      qz: own.quat.z,
      qw: own.quat.w,
      speedKmh: own.speedKmh,
      steer: 0,
      throttle: own.throttle,
      brake: own.brake,
      gear: 3,
      rpm: 9000,
      s: own.s,
    },
  ];
  for (const p of drawn) {
    if (p.ghost) continue;
    let gear = p.gear ?? 0;
    let rpm = p.rpm ?? 0;
    if (p.rpm === undefined) {
      const est = nominalGearRpm(p.speedKmh / 3.6, F1_LIMITER_RPM, estGear.get(p.peerId) ?? 1);
      estGear.set(p.peerId, est.gear);
      gear = est.gear;
      rpm = est.rpm;
    }
    cars.push({
      id: p.peerId,
      x: p.position.x,
      y: p.position.y,
      z: p.position.z,
      qx: p.quaternion.x,
      qy: p.quaternion.y,
      qz: p.quaternion.z,
      qw: p.quaternion.w,
      speedKmh: p.speedKmh,
      steer: steerNormOf(p.steerAngle),
      throttle: p.throttle,
      brake: p.brake,
      gear,
      rpm,
      s: p.trackS,
    });
  }
  return cars;
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('1. The other players, recorded as drawn, played back');
{
  const track = getActiveTrackData();
  const drives = recordDrives(track, 62);
  const net = new SimNet(seeded(11));
  const spec = { fps: 60, workMs: 8, sendAtMs: 5 };
  const host = new SimClient('A', { ...spec, clockOffsetMs: 1_000 }, drives[0], net);
  const me = new SimClient('B', { ...spec, clockOffsetMs: 123_456.7 }, drives[1], net);
  const leaver = new SimClient('C', { ...spec, clockOffsetMs: 98_765.4 }, drives[2], net);
  host.mgr.hostLocal();
  net.connect(host, me, { oneWayMs: 45, jitterMs: 4 });
  net.connect(host, leaver, { oneWayMs: 60, jitterMs: 6 });

  const raceEndMs = 40_000;
  const leaveMs = 25_000;
  const watchEndMs = 50_000;
  const buffer = new ReplayBuffer({ maxSeconds: 1200, hz: REPLAY_HZ });
  const estGear = new Map<string, number>();
  /** Every recorded frame: its replay time and each drawn car's pose then */
  const recorded: { t: number; cars: ReplayCarState[] }[] = [];
  /** The newest drawn pose of the host's car, live */
  const liveHost = new THREE.Vector3();
  let replayClockS = 0;
  let lastPushS = -1;
  let lastFrameMs = 0;
  const own = newSample();
  const sample = newSample();

  for (const c of [host, me, leaver]) {
    const period = 1000 / c.spec.fps;
    const frame = (tf: number) => {
      net.nowMs = tf + c.spec.sendAtMs;
      // The leaver's page is closed: nothing more from it
      if (c === leaver && tf >= leaveMs) return;
      const st = c.traj.sample(tf / 1000, c === me ? own : sample);
      const drawn = c.mgr.update(c.local(tf), packetOf(st, c));
      if (c === me) {
        const hostCar = drawn.find((p) => p.peerId === host.mgr.localPeerId);
        if (hostCar) liveHost.copy(hostCar.position);
        // Recording while the race is on (the session stops at the flag here: the replay opens after it)
        if (tf < raceEndMs) {
          replayClockS += (tf - lastFrameMs) / 1000;
          if (replayClockS - lastPushS >= 1 / REPLAY_HZ) {
            lastPushS = replayClockS;
            const cars = replayFrameOf(own, drawn, estGear);
            buffer.push(replayClockS, cars);
            recorded.push({ t: replayClockS, cars });
          }
        }
        lastFrameMs = tf;
      }
      const next = tf + period;
      if (next <= watchEndMs) net.queue.push(next, () => frame(next));
    };
    net.queue.push(c === host ? 0 : period * 0.37, () => frame(net.nowMs));
  }
  net.run(raceEndMs);

  const hostId = host.mgr.localPeerId;
  const leaverId = leaver.mgr.localPeerId;
  const at = (tS: number, id: string) => buffer.frameAt(tS)?.cars.find((c) => c.id === id);

  check('the whole field is in the replay: the player first, then both other players', () => {
    const ids = buffer.carIds();
    assert.equal(ids[0], 'player');
    assert.ok(ids.includes(hostId) && ids.includes(leaverId), `cars: ${ids.join(', ')}`);
    assert.equal(ids.length, 3);
    assert.ok(buffer.durationS > 38, `recorded ${buffer.durationS.toFixed(1)} s`);
  });

  check('every recorded frame plays back where the cars were drawn', () => {
    let compared = 0;
    for (const r of recorded) {
      const frame = buffer.frameAt(r.t)!;
      for (const want of r.cars) {
        const got = frame.cars.find((c) => c.id === want.id);
        assert.ok(got, `${want.id} missing at ${r.t.toFixed(2)} s`);
        near(got.x, want.x, 1e-3, 'x');
        near(got.y, want.y, 1e-3, 'y');
        near(got.z, want.z, 1e-3, 'z');
        near(Math.abs(got.qx * want.qx + got.qy * want.qy + got.qz * want.qz + got.qw * want.qw), 1, 1e-4, 'orientation');
        near(got.speedKmh, want.speedKmh, 1e-2, 'speed');
        near(got.steer, want.steer, 1e-4, 'steer');
        compared++;
      }
    }
    assert.ok(compared > 1500, `${compared} poses compared`);
  });

  check('in order: frames 1/20 s apart, and between two frames the car is between its two poses', () => {
    for (let i = 1; i < recorded.length; i++) {
      assert.ok(recorded[i].t - recorded[i - 1].t >= 1 / REPLAY_HZ - 1e-6, `frames ${i - 1}/${i} too close`);
    }
    let checked = 0;
    for (let i = 1; i < recorded.length; i += 7) {
      const a = recorded[i - 1].cars.find((c) => c.id === hostId);
      const b = recorded[i].cars.find((c) => c.id === hostId);
      if (!a || !b) continue;
      const mid = at((recorded[i - 1].t + recorded[i].t) / 2, hostId)!;
      near(mid.x, (a.x + b.x) / 2, 1e-3, 'mid x');
      near(mid.z, (a.z + b.z) / 2, 1e-3, 'mid z');
      checked++;
    }
    assert.ok(checked > 50);
    // Played forward the host's car runs along the lap, never backwards
    let prevS = -Infinity;
    let wraps = 0;
    for (let t = buffer.startS + 6; t < buffer.endS; t += 0.25) {
      const s = at(t, hostId)!.s!;
      if (s < prevS - track.totalLengthM / 2) wraps++;
      else assert.ok(s >= prevS - 0.5, `host car went back along the lap at ${t.toFixed(2)} s (${prevS.toFixed(1)} -> ${s.toFixed(1)})`);
      prevS = s;
    }
    assert.ok(wraps <= 2);
  });

  check('the replayed cars are where the real ones were (within 3 m, p95: the netcode draws them close, the replay interpolates at 20 Hz)', () => {
    const errs: number[] = [];
    for (let t = 6; t < 38; t += 0.5) {
      const truth = host.traj.sample(t, newSample());
      // The replay clock is this page's frame time, so replay time t is the moment t of the race
      const got = at(t, hostId)!;
      errs.push(Math.hypot(got.x - truth.pos.x, got.z - truth.pos.z));
    }
    errs.sort((a, b) => a - b);
    const p95 = errs[Math.floor(errs.length * 0.95)];
    assert.ok(p95 < 3, `p95 ${p95.toFixed(2)} m`);
  });

  check('a remote player gets a gear and an rpm from its speed (its packets carry neither)', () => {
    let prevGear = 0;
    for (const r of recorded) {
      const c = r.cars.find((x) => x.id === hostId);
      if (!c) continue;
      assert.ok(c.gear >= 1 && c.gear <= 8, `gear ${c.gear}`);
      assert.ok(c.rpm >= F1_LIMITER_RPM * 0.32 - 1e-6 && c.rpm <= F1_LIMITER_RPM + 1e-6, `rpm ${c.rpm}`);
      if (prevGear) assert.ok(Math.abs(c.gear - prevGear) <= 1, `gear jumped ${prevGear} -> ${c.gear}`);
      prevGear = c.gear;
    }
  });

  check('a player who left mid-race stays in the replay up to where they left', () => {
    const lastSeen = [...recorded].reverse().find((r) => r.cars.some((c) => c.id === leaverId))!.t;
    const firstSeen = recorded.find((r) => r.cars.some((c) => c.id === leaverId))!.t;
    // Left at 25 s: drawn on for the netcode's stale grace, then gone
    assert.ok(lastSeen > 24 && lastSeen < 32, `last seen ${lastSeen.toFixed(2)} s`);
    const early = at(firstSeen + 5, leaverId);
    assert.ok(early, 'leaver missing before they left');
    const want = recorded.find((r) => r.t >= firstSeen + 5)!.cars.find((c) => c.id === leaverId)!;
    assert.ok(Math.hypot(early.x - want.x, early.z - want.z) < 5);
    assert.equal(at(lastSeen + 0.5, leaverId), undefined, 'leaver still drawn after they left');
    assert.ok(buffer.carIds().includes(leaverId), 'leaver dropped from the car list');
    const v = buffer.velocityAt(firstSeen + 5, leaverId).length() * 3.6;
    near(v, early.speedKmh, 15, 'leaver speed from the frames');
  });

  check('network updates during the replay never move the replayed cars', () => {
    const tS = 20;
    const before = JSON.stringify(buffer.frameAt(tS));
    const endBefore = buffer.endS;
    const liveBefore = liveHost.clone();
    // The replay plays: the session stops recording (no `driving`), the network keeps on
    assert.equal(recordsReplayFrame({ driving: false, onTrack: false, podium: false, coolDown: true, online: { sinceFlagS: 3, resultsFinal: false, replayOpened: true } }), false);
    net.run(watchEndMs);
    assert.ok(liveHost.distanceTo(liveBefore) > 50, 'the live car did not move on');
    assert.equal(JSON.stringify(buffer.frameAt(tS)), before);
    assert.equal(buffer.endS, endBefore);
  });
  for (const c of [host, me, leaver]) c.mgr.dispose();
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('2. When the replay opens, and what is recorded');
{
  const gate = (over: Partial<ReplayOpenGate>): boolean =>
    canOpenReplay({ raceKind: 'mp', inOnlineRoom: true, classified: false, recordedS: 300, onTrack: true, ...over });
  check('an online race: not while it runs, yes once it is over for the player (the results card)', () => {
    assert.equal(gate({}), false);
    assert.equal(gate({ classified: true }), true);
    assert.equal(gate({ classified: true, recordedS: 0.5 }), false);
    assert.equal(gate({ classified: true, onTrack: false }), false);
  });
  check("an online room's practice or qualifying: never", () => {
    assert.equal(gate({ raceKind: 'practice' }), false);
    assert.equal(gate({ raceKind: 'practice', classified: true }), false);
  });
  check('offline as before: practice and AI races with a second recorded', () => {
    assert.equal(gate({ raceKind: 'practice', inOnlineRoom: false }), true);
    assert.equal(gate({ raceKind: 'ai', inOnlineRoom: false }), true);
    assert.equal(gate({ raceKind: 'ai', inOnlineRoom: false, recordedS: 0.9 }), false);
    assert.equal(gate({ raceKind: 'ai', inOnlineRoom: false, onTrack: false }), false);
  });

  const online = (o: Partial<{ sinceFlagS: number | null; resultsFinal: boolean; replayOpened: boolean }>) => ({
    sinceFlagS: null,
    resultsFinal: false,
    replayOpened: false,
    ...o,
  });
  const live = { driving: true, onTrack: true, podium: false, coolDown: false };
  const paused = { ...live, driving: false };
  const inReplay = { ...live, driving: false, onTrack: false };
  check('offline: every driving frame, never paused / in a replay / under the podium shot (the field waits too)', () => {
    assert.equal(recordsReplayFrame(live), true);
    assert.equal(recordsReplayFrame(paused), false);
    assert.equal(recordsReplayFrame(inReplay), false);
    assert.equal(recordsReplayFrame({ ...live, podium: true }), false);
  });
  check('online: paused, in the seat panel or under the podium shot too (the others drive on), never in a replay', () => {
    assert.equal(recordsReplayFrame({ ...live, online: online({}) }), true);
    assert.equal(recordsReplayFrame({ ...paused, online: online({}) }), true);
    assert.equal(recordsReplayFrame({ ...live, podium: true, online: online({}) }), true);
    assert.equal(recordsReplayFrame({ ...inReplay, online: online({}) }), false);
    assert.equal(recordsReplayFrame({ ...live, onTrack: false, driving: false, online: online({}) }), false);
  });
  check('after the flag: offline the replay ends there', () => {
    assert.equal(recordsReplayFrame({ ...live, coolDown: true }), false);
  });
  check('after the flag online: on for the others until all are classified, at most the tail, not after a replay', () => {
    const flag = { ...live, coolDown: true };
    assert.equal(recordsReplayFrame({ ...flag, online: online({ sinceFlagS: 0 }) }), true);
    assert.equal(recordsReplayFrame({ ...flag, driving: false, online: online({ sinceFlagS: 3 }) }), true);
    assert.equal(recordsReplayFrame({ ...flag, online: online({ sinceFlagS: ONLINE_REPLAY_TAIL_S - 1 }) }), true);
    assert.equal(recordsReplayFrame({ ...flag, online: online({ sinceFlagS: ONLINE_REPLAY_TAIL_S }) }), false);
    assert.equal(recordsReplayFrame({ ...flag, online: online({ sinceFlagS: 5, resultsFinal: true }) }), false);
    assert.equal(recordsReplayFrame({ ...flag, online: online({ sinceFlagS: 5, replayOpened: true }) }), false);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('3. The memory cap');
const carAt = (id: string, t: number, k: number): ReplayCarState => {
  const a = t * 0.05 + k;
  return { id, x: Math.cos(a) * 500, y: 0, z: Math.sin(a) * 500, qx: 0, qy: Math.sin(a / 2), qz: 0, qw: Math.cos(a / 2), speedKmh: 200, steer: 0, throttle: 1, brake: 0, gear: 7, rpm: 11000, s: (t * 55) % 5000 };
};
/** Chunk bytes for `frames` frames of `cols` cars (512-frame chunks, one more for the partly filled head and tail) */
const boundBytes = (frames: number, cols: number) => (Math.ceil(frames / 512) + 1) * 512 * (8 + cols * 17 * 4);
{
  check('a full online grid (16 cars) for 30 minutes: the last 20 kept, memory bounded', () => {
    const buf = new ReplayBuffer({ maxSeconds: 1200, hz: REPLAY_HZ });
    const ids = ['player', ...Array.from({ length: 15 }, (_, i) => `peer-${i.toString(36)}x${(i * 7919).toString(36)}`)];
    const frames = 30 * 60 * REPLAY_HZ;
    for (let f = 0; f <= frames; f++) {
      const t = f / REPLAY_HZ;
      buf.push(t, ids.map((id, k) => carAt(id, t, k)));
    }
    assert.equal(buf.frameCount, 1200 * REPLAY_HZ + 1);
    near(buf.durationS, 1200, 1e-6, 'window');
    near(buf.startS, 600, 1e-6, 'oldest frame');
    assert.equal(buf.carIds().length, 16);
    assert.equal(buf.carColumns, 16);
    const mb = buf.byteLength / 1e6;
    assert.ok(buf.byteLength <= boundBytes(buf.frameCount, 16), `${mb.toFixed(1)} MB`);
    console.log(`      16 cars, 20 min window: ${mb.toFixed(1)} MB`);
    const last = buf.frameAt(buf.endS)!;
    assert.equal(last.cars.length, 16);
    near(last.cars[5].x, carAt(ids[5], 1800, 5).x, 1e-2, 'newest frame');
  });

  check('players coming and going under new ids for 2 hours: columns are reused, memory stays bounded', () => {
    const buf = new ReplayBuffer({ maxSeconds: 1200, hz: REPLAY_HZ });
    const seats = ['player', ...Array.from({ length: 15 }, (_, i) => `seat${i}-0`)];
    let maxBytes = 0;
    const everyS = 180;
    for (let f = 0; f <= 2 * 3600 * REPLAY_HZ; f++) {
      const t = f / REPLAY_HZ;
      // Every 3 minutes one seat's player drops and comes back with a new id
      if (f > 0 && f % (everyS * REPLAY_HZ) === 0) {
        const k = 1 + ((f / (everyS * REPLAY_HZ)) % 15);
        seats[k] = `seat${k - 1}-${f}`;
      }
      buf.push(t, seats.map((id, k) => carAt(id, t, k)));
      if (f % 6000 === 0) maxBytes = Math.max(maxBytes, buf.byteLength);
    }
    // In the window: 16 seated plus one per 3 minutes that left within the last 20
    const colsBound = 16 + Math.ceil(1200 / everyS) + 1;
    assert.ok(buf.carColumns <= colsBound, `${buf.carColumns} columns`);
    assert.ok(maxBytes <= boundBytes(1200 * REPLAY_HZ + 1, colsBound), `${(maxBytes / 1e6).toFixed(1)} MB`);
    console.log(`      2 h with a new id every 3 min: ${buf.carColumns} columns, at most ${(maxBytes / 1e6).toFixed(1)} MB`);
    // Every car in the window plays back; those that left before it are gone
    const ids = buf.carIds();
    assert.ok(ids.length <= colsBound && ids.length >= 16);
    for (const id of seats) assert.ok(ids.includes(id), `${id} missing`);
  });

  check('a reused column never shows the car that had it', () => {
    const buf = new ReplayBuffer({ maxSeconds: 30, hz: REPLAY_HZ, maxCars: 2 });
    for (let f = 0; f <= 60 * REPLAY_HZ; f++) {
      const t = f / REPLAY_HZ;
      const cars = [carAt('player', t, 0)];
      if (t < 10) cars.push(carAt('gone', t, 1));
      if (t >= 45) cars.push(carAt('new', t, 2));
      buf.push(t, cars);
    }
    assert.equal(buf.carColumns, 2);
    assert.deepEqual([...buf.carIds()].sort(), ['new', 'player']);
    for (let t = buf.startS; t <= buf.endS; t += 0.5) {
      const ids = buf.frameAt(t)!.cars.map((c) => c.id);
      assert.ok(!ids.includes('gone'));
      assert.equal(ids.includes('new'), t >= 45, `new at ${t}`);
    }
    near(buf.frameAt(50)!.cars.find((c) => c.id === 'new')!.x, carAt('new', 50, 2).x, 1e-2, 'new x');
  });

  check('over the column cap a newcomer waits for a column: the field already recorded is kept', () => {
    const buf = new ReplayBuffer({ maxSeconds: 20, hz: REPLAY_HZ, maxCars: 4 });
    const six = ['player', 'a', 'b', 'c', 'd', 'e'];
    for (let f = 0; f <= 10 * REPLAY_HZ; f++) buf.push(f / REPLAY_HZ, six.map((id, k) => carAt(id, f / REPLAY_HZ, k)));
    assert.deepEqual([...buf.carIds()], ['player', 'a', 'b', 'c']);
    assert.equal(buf.frameAt(5)!.cars.length, 4);
    // 'b' and 'c' leave; once their last frames scroll out of the window, 'd' and 'e' are recorded
    for (let f = 10 * REPLAY_HZ + 1; f <= 40 * REPLAY_HZ; f++) {
      const t = f / REPLAY_HZ;
      buf.push(t, ['player', 'a', 'd', 'e'].map((id, k) => carAt(id, t, k)));
    }
    assert.equal(buf.carColumns, 4);
    assert.deepEqual([...buf.carIds()].sort(), ['a', 'd', 'e', 'player']);
    const end = buf.frameAt(buf.endS)!.cars.map((c) => c.id).sort();
    assert.deepEqual(end, ['a', 'd', 'e', 'player']);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('4. Gear and rpm from speed');
check('a steady speed keeps its gear; speeding up shifts one gear at a time; rpm stays in range', () => {
  let g = 1;
  const seen: number[] = [];
  for (let v = 0; v <= 95; v += 0.5) {
    const est = nominalGearRpm(v, F1_LIMITER_RPM, g);
    assert.ok(Math.abs(est.gear - g) <= 1);
    assert.ok(est.rpm >= F1_LIMITER_RPM * 0.32 - 1e-6 && est.rpm <= F1_LIMITER_RPM + 1e-6);
    g = est.gear;
    seen.push(g);
  }
  assert.equal(seen[seen.length - 1], 8);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], 'shifted down while speeding up');
  // Inside a gear's band (62..96 % of its top speed) a car wobbling in speed holds it
  const held = nominalGearRpm(45, F1_LIMITER_RPM, 5).gear;
  assert.equal(held, 5);
  for (let k = 0; k < 20; k++) assert.equal(nominalGearRpm(45 + ((k % 3) - 1) * 2, F1_LIMITER_RPM, held).gear, held);
});
check('a GT engine (limiter under 9500 rpm) has six gears', () => {
  let g = 1;
  for (let v = 0; v <= 90; v += 0.5) g = nominalGearRpm(v, 7500, g).gear;
  assert.equal(g, 6);
  assert.equal(nominalGearRpm(10, 7500, Number.NaN).gear >= 1, true);
});

// ---------------------------------------------------------------------------------------------------------------------
console.log('5. The last online race, kept');
{
  check('an online race gets its whole length on a desktop, 20 minutes on a phone; offline keeps 20 minutes', () => {
    assert.equal(replayWindowS({ online: true, phoneClass: false }), ONLINE_REPLAY_WINDOW_S);
    assert.equal(replayWindowS({ online: true, phoneClass: true }), REPLAY_WINDOW_S);
    assert.equal(replayWindowS({ online: false, phoneClass: false }), REPLAY_WINDOW_S);
    assert.equal(replayWindowS({ online: false, phoneClass: true }), REPLAY_WINDOW_S);
    assert.equal(REPLAY_WINDOW_S, 1200);
    // The longest race planned (45 minutes), a minute on the grid and its last lap, and the tail after the flag
    assert.ok(ONLINE_REPLAY_WINDOW_S >= 45 * 60 + 60 + 120 + 180, `${ONLINE_REPLAY_WINDOW_S} s`);
    assert.equal(new ReplayBuffer({ maxSeconds: ONLINE_REPLAY_WINDOW_S }).maxSeconds, ONLINE_REPLAY_WINDOW_S);
  });

  check(`a full online grid (${MAX_CARS} cars) for the online window: memory per minute and in all`, () => {
    const ids = ['player', ...Array.from({ length: MAX_CARS - 1 }, (_, i) => `peer-${i}`)];
    const minutes = (buf: ReplayBuffer) => buf.durationS / 60;
    // A desktop: the whole hour
    const desk = new ReplayBuffer({ maxSeconds: ONLINE_REPLAY_WINDOW_S, hz: REPLAY_HZ });
    for (let f = 0; f <= ONLINE_REPLAY_WINDOW_S * REPLAY_HZ; f++) desk.push(f / REPLAY_HZ, ids.map((id, k) => carAt(id, f / REPLAY_HZ, k)));
    assert.equal(desk.windowFull, false, 'an hour fits the desktop window');
    const perMin = desk.byteLength / minutes(desk) / 1e6;
    console.log(`      ${MAX_CARS} cars at ${REPLAY_HZ} Hz: ${perMin.toFixed(2)} MB a minute, ${(desk.byteLength / 1e6).toFixed(1)} MB for ${minutes(desk).toFixed(0)} min`);
    assert.ok(desk.byteLength <= boundBytes(ONLINE_REPLAY_WINDOW_S * REPLAY_HZ + 1, MAX_CARS), `${(desk.byteLength / 1e6).toFixed(1)} MB`);
    assert.ok(desk.byteLength / 1e6 < 125, 'a full grid for an hour stays under 125 MB');
    // Every column the buffer allows (players leaving and coming back under new ids)
    const cols = 32;
    console.log(`      at the ${cols}-column cap: ${(((8 + cols * 17 * 4) * REPLAY_HZ * 60) / 1e6).toFixed(2)} MB a minute, ${(((8 + cols * 17 * 4) * REPLAY_HZ * ONLINE_REPLAY_WINDOW_S) / 1e6).toFixed(0)} MB for the hour`);
    // A phone: 20 minutes, then the last 20
    const phone = new ReplayBuffer({ maxSeconds: replayWindowS({ online: true, phoneClass: true }), hz: REPLAY_HZ });
    for (let f = 0; f <= 25 * 60 * REPLAY_HZ; f++) phone.push(f / REPLAY_HZ, ids.map((id, k) => carAt(id, f / REPLAY_HZ, k)));
    assert.equal(phone.windowFull, true, 'a 25-minute race on a phone is its last 20');
    near(phone.durationS, REPLAY_WINDOW_S, 1e-6, 'phone window');
    console.log(`      a phone: ${(phone.byteLength / 1e6).toFixed(1)} MB for the last ${minutes(phone).toFixed(0)} min`);
    phone.clear();
    assert.equal(phone.windowFull, false, 'cleared');
  });

  check('the race is kept when its run ends with a second or more recorded; offline runs are not', () => {
    assert.equal(keepsOnlineReplay({ onlineRace: true, recordedS: 600 }), true);
    assert.equal(keepsOnlineReplay({ onlineRace: true, recordedS: 0.5 }), false);
    assert.equal(keepsOnlineReplay({ onlineRace: false, recordedS: 600 }), false);
  });

  check('it opens on track outside an online race, in the car raced; never in the menus or an online race', () => {
    const lobby: KeptReplayOpenGate = { onTrack: true, inOnlineRace: false, sameCar: true, recordedS: 600 };
    assert.equal(canOpenKeptReplay(lobby), true);
    assert.equal(canOpenKeptReplay({ ...lobby, onTrack: false }), false);
    assert.equal(canOpenKeptReplay({ ...lobby, inOnlineRace: true }), false);
    assert.equal(canOpenKeptReplay({ ...lobby, sameCar: false }), false);
    assert.equal(canOpenKeptReplay({ ...lobby, recordedS: 0 }), false);
  });

  check('the next online race drops it; practice and an AI race do not', () => {
    assert.equal(dropsKeptReplay('mp'), true);
    assert.equal(dropsKeptReplay('practice'), false);
    assert.equal(dropsKeptReplay('ai'), false);
  });

  check('closing it goes back to the lobby only from the practice it opened in: a race that started is never left', () => {
    assert.equal(backToLobbyAfterKeptReplay({ openedFromLobby: true, raceKind: 'practice' }), true);
    assert.equal(backToLobbyAfterKeptReplay({ openedFromLobby: true, raceKind: 'mp' }), false);
    assert.equal(backToLobbyAfterKeptReplay({ openedFromLobby: false, raceKind: 'practice' }), false);
  });

  check('a kept race replay plays back unchanged while a new recording fills beside it', () => {
    const race = new ReplayBuffer({ maxSeconds: ONLINE_REPLAY_WINDOW_S, hz: REPLAY_HZ });
    const ids = ['player', 'peer-a', 'peer-b'];
    for (let f = 0; f <= 120 * REPLAY_HZ; f++) race.push(f / REPLAY_HZ, ids.map((id, k) => carAt(id, f / REPLAY_HZ, k)));
    const before = race.frameAt(60)!;
    // The run records on into a new buffer (drive-session keepOnlineReplay): the kept one is never written again
    const next = new ReplayBuffer({ maxSeconds: REPLAY_WINDOW_S, hz: REPLAY_HZ });
    for (let f = 0; f <= 30 * REPLAY_HZ; f++) next.push(f / REPLAY_HZ, [carAt('player', f / REPLAY_HZ + 1000, 9)]);
    assert.deepEqual(race.frameAt(60), before);
    assert.deepEqual([...race.carIds()], ['player', 'peer-a', 'peer-b']);
    near(race.durationS, 120, 1e-6, 'kept length');
  });
}

console.log(`\nAll ${passed} online replay checks passed.`);
