/**
 * The slipstream (aero-wake.ts, track-environment.ts): a car straight behind another gets the tow its class should, on
 * every path the game hands a car the wake of the cars around it, and a car alone (a hot lap, a time trial with its
 * best-lap ghost) gets none.
 *
 *   npx tsx scripts/verify/verify-slipstream.ts
 *
 * - The tow, per vehicle model: two cars of the model at 250 km/h on a flat straight, the follower 10 / 20 / 40 m
 *   behind (between centres) on the same line, through `TrackEnvironment.update` as a race runs it. The drag the
 *   follower feels (its drag force over v², against the same car in clean air) must be at least the class's share
 *   lower (an open-wheeler's ≈ 21 / 17 / 11 %, a closed body's ≈ 24 / 19 / 13 %, aero-wake.ts `TOW_DRAG_CUT`), and its
 *   telemetry must say so.
 * - The tow fades with the gap to the side, and with nothing ahead there is none.
 * - A car alone, with or without its best-lap ghost ahead, is handed clean air every frame (drag and downforce × 1)
 *   and runs on exactly its own drag; a damaged car alone feels its damage's drag as it always did.
 * - Every path: an AI race on the page and in the simulation worker, practice with the car in the worker, another
 *   player online, and a room's AI cars on the host and on a guest.
 */
import * as THREE from 'three';
import { existsSync, readFileSync } from 'node:fs';
import { createVehicleSim, VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import type { AeroWakeState, WakeEmitterCar } from '../../src/lib/sim/aero-wake';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { NO_DAMAGE_EFFECTS } from '../../src/lib/sim/car-damage';
import type { InterpolatedPeerState } from '../../src/lib/sim/multiplayer-sync';
import { createSimHost, loopbackTransport } from '../../src/lib/sim/runtime/sim-host';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { WorkerAiField } from '../../src/lib/sim/runtime/worker-ai-field';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { peerWakeEmitters, TrackEnvironment } from '../../src/lib/sim/track-environment';
import { getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from '../../src/lib/track-data';
import type { VehicleModelId } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';
import { loadTrackRootOrProcedural } from "../lib/procedural-circuit";
import { RoomRaceHarness } from '../lib/room-race-harness';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};
const section = (title: string) => console.log(`\n-- ${title}`);
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : String(x));

const DT = 1 / 60;
const SPEED_MS = 250 / 3.6;
const flat = createFlatTestTrack(20_000, 600);

type Make = (t: BuiltTrackData, root?: THREE.Object3D | null) => SimulatorCar;
const CARS: { id: string; open: boolean; make: Make }[] = [
  ...(Object.keys(VEHICLE_MODELS) as VehicleModelId[]).map((v) => ({
    id: v,
    // The kart races with the road cars for now, but has no bodywork: it feels an open-wheeler's tow. A Formula Student
    // car is an open-wheeler too
    open: VEHICLE_MODELS[v].classId === 'f1' || VEHICLE_MODELS[v].classId === 'fs' || v === 'ka100',
    make: (t: BuiltTrackData, root: THREE.Object3D | null = null) => createVehicleSim(v, t, root),
  })),
  // The LC26 on its older engine, which a player can still ask for
  { id: 'lc26 (classic engine)', open: true, make: (t: BuiltTrackData) => new F1Physics2026(t) },
];

/**
 * The least share of its drag a car must save `gapM` behind another (between centres): the model's own (aero-wake.ts:
 * 22 %, falling off past 8 m over 46 m; a closed body × 1.15) less a 1.5-point margin for the car's ride height and
 * flow lag
 */
const towNeeded = (open: boolean, gapM: number) => (open ? 1 : 1.15) * 0.22 * Math.exp(-Math.max(0, gapM - 8) / 46) - 0.015;
/** No car saves more than this behind one other car */
const TOW_MAX = 0.3;

const setUp = (car: SimulatorCar) => {
  car.assistPreset = 'pro';
  return car;
};

/**
 * The drag the follower feels with a car of its model `gapM` ahead and `latM` to the side (a leader that drives too,
 * through the environment as a race runs it): its drag over v² against the same car alone, and its telemetry
 */
function towOf(make: Make, gapM: number, latM: number): { felt: number; reported: number } {
  const run = (withLeader: boolean) => {
    const env = new TrackEnvironment(flat);
    const car = setUp(make(flat));
    car.teleportToDistance(1000, SPEED_MS, 0);
    const leader = withLeader ? setUp(make(flat)) : null;
    leader?.teleportToDistance(1000 + gapM, SPEED_MS, latM);
    for (let i = 0; i < 30; i++) {
      env.update(DT, leader ? [leader, car] : [car]);
      leader?.step(DT, { throttle: 0.6 });
      car.step(DT, { throttle: 0.6 });
    }
    return { k: car.telemetry.dragN / (car.vxMs * car.vxMs), reported: car.telemetry.aeroWakeDragMult ?? Number.NaN };
  };
  const clean = run(false);
  const towed = run(true);
  return { felt: towed.k / clean.k, reported: towed.reported };
}

section('The tow, per car: two cars of the model at 250 km/h on a flat straight, the follower on the same line');
for (const c of CARS) {
  const rows = [10, 20, 40].map((g) => ({ g, ...towOf(c.make, g, 0) }));
  const enough = rows.every((r) => 1 - r.felt >= towNeeded(c.open, r.g) && 1 - r.felt <= TOW_MAX);
  const told = rows.every((r) => Math.abs(r.reported - r.felt) < 0.015);
  check(
    `${c.id}: ${c.open ? 'an open-wheeler' : 'a closed body'} saves its class's drag 10 / 20 / 40 m back`,
    enough,
    rows.map((r) => `${r.g} m ×${f(r.felt)} (≥ ${f(100 * towNeeded(c.open, r.g), 1)} % off)`).join(', ')
  );
  check(`${c.id}: its telemetry tells the drag it feels`, told, rows.map((r) => f(r.reported)).join(' / '));
}

section('The tow fades with the gap to the side');
for (const c of CARS.filter((x) => x.id === 'amg-gt3' || x.id === 'lc25' || x.id === 'liana')) {
  const cuts = [0, 1, 2, 3, 6].map((lat) => 1 - towOf(c.make, 15, lat).felt);
  const fades = cuts.every((x, i) => i === 0 || x < cuts[i - 1]);
  check(
    `${c.id}: 15 m back, 1 m aside keeps most of it, 3 m much less, 6 m none`,
    fades && cuts[1] > 0.8 * cuts[0] && cuts[3] < 0.4 * cuts[0] && cuts[4] < 0.002,
    cuts.map((x, i) => `${[0, 1, 2, 3, 6][i]} m ${f(100 * x, 1)} %`).join(', ')
  );
}

// ---- The circuit (RISE Motordrome's short lap, in the repo) for the race paths
const TRACK = 'rwanda_official_short';
const dataPath = `public/tracks/${TRACK}/track_data.json`;
/** The circuit's model: sealed on the site, so a copy fetched without the content key has the lap but not this */
const meshPath = 'public/tracks/rwanda_official/rwanda_official.glb';
const missingFiles = [dataPath, meshPath].filter((f) => !existsSync(f));
if (missingFiles.length) {
  console.log(`\nSKIP  the race paths: no ${missingFiles.join(' or ')} here`);
} else {
  setActiveTrack(TRACK, JSON.parse(readFileSync(dataPath, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const root = loadTrackRootOrProcedural(`public${track.meshUrl ?? ""}`);
  /** The middle of the circuit's longest straight (|κ| < 0.002 1/m) */
  const straightS = (() => {
    let best = { from: 0, len: 0 };
    let from = -1;
    for (let s = 0; s < 2 * track.totalLengthM; s += 2) {
      const ok = Math.abs(track.getSampleAtDistance(s % track.totalLengthM).curvature) < 0.002;
      if (ok && from < 0) from = s;
      if ((!ok || s + 2 >= 2 * track.totalLengthM) && from >= 0) {
        if (s - from > best.len) best = { from, len: s - from };
        from = -1;
      }
    }
    return (best.from + best.len / 2) % track.totalLengthM;
  })();
  const GT3: VehicleModelId = 'amg-gt3';
  const gameCar = (vehicle: VehicleModelId = GT3) => {
    const car = VEHICLE_MODELS[vehicle].createSim(track, root);
    car.assistPreset = 'semi_pro';
    car.autoGearbox = true;
    car.aeroPreset = 'balanced';
    car.tireCompound = 'medium';
    car.resetToStartGrid(false);
    return car;
  };
  /** The tow a GT3 needs 15 m straight behind another, less a little for the line through the place */
  const NEEDED_15 = 1 - (towNeeded(false, 15) - 0.02);

  section(`A car alone: a hot lap and a time trial with its best-lap ghost (${TRACK})`);
  {
    const peerAt = (s: number, lat: number, ghost: boolean): InterpolatedPeerState => {
      const smp = track.getSampleAtDistance(s);
      return {
        peerId: ghost ? 'ghost' : 'peer_remote',
        driverCode: 'REM',
        teamColorHex: '#ffffff',
        position: smp.position.clone().addScaledVector(smp.binormal, lat),
        quaternion: new THREE.Quaternion(),
        linearVelocity: new THREE.Vector3(),
        steerAngle: 0,
        wheelRPMs: [0, 0, 0, 0],
        throttle: 1,
        brake: 0,
        trackS: smp.s,
        speedKmh: 250,
        isAiPeer: false,
        ghost,
      };
    };
    for (const vehicle of [GT3, 'lc26', 'lc-lmdh'] as VehicleModelId[]) {
      const car = gameCar(vehicle);
      car.aiAutopilot = true;
      const env = new TrackEnvironment(track);
      const handed: AeroWakeState[] = [];
      const setWake = car.setAeroWakeState!.bind(car);
      car.setAeroWakeState = (w) => {
        handed.push(w);
        setWake(w);
      };
      const ghostWake: WakeEmitterCar[] = [];
      let worstMult = 1;
      let ghostEmitters = 0;
      for (let i = 0; i < 60 * 25; i++) {
        // The best-lap ghost 15 m ahead on the car's line all the way (as close as a ghost gets)
        peerWakeEmitters(track, [peerAt(car.sMeters + 15, car.lateralOffsetM, true)], ghostWake);
        ghostEmitters += ghostWake.length;
        env.update(DT, [car], ghostWake);
        car.step(DT, {});
        worstMult = Math.min(worstMult, car.telemetry.aeroWakeDragMult ?? 1);
      }
      const clean = (w: AeroWakeState) => w.dragMultiplier === 1 && w.frontDownforceMultiplier === 1 && w.rearDownforceMultiplier === 1;
      check(
        `${vehicle}: alone, its ghost ahead, it is handed clean air every frame`,
        ghostEmitters === 0 && handed.length === 60 * 25 && handed.every(clean) && worstMult === 1,
        `${(car.vxMs * 3.6).toFixed(0)} km/h at ${car.sMeters.toFixed(0)} m, ${handed.filter((w) => !clean(w)).length} frames in a wake, drag ×${worstMult}`
      );
    }
    // A damaged car alone (practice damage in a time trial): the damage's drag as it always was, the car's own factor
    for (const [vehicle, factor] of [[GT3, 0.18], ['lc-lmdh', 0.1], ['lc25', 1], ['liana', 1]] as [VehicleModelId, number][]) {
      const run = (damaged: boolean) => {
        const env = new TrackEnvironment(flat);
        const car = setUp(createVehicleSim(vehicle, flat, null));
        car.teleportToDistance(1000, SPEED_MS, 0);
        if (damaged) car.setDamageEffects?.({ ...NO_DAMAGE_EFFECTS, dragMult: 1.1 });
        for (let i = 0; i < 30; i++) {
          env.update(DT, [car]);
          car.step(DT, { throttle: 0.6 });
        }
        return car.telemetry.dragN / (car.vxMs * car.vxMs);
      };
      const ratio = run(true) / run(false);
      const expected = 1 + factor * 0.1;
      check(`${vehicle}: alone with 10 % more drag from damage, it drags ×${f(expected)} as it always did`, Math.abs(ratio - expected) < 0.003, `×${f(ratio, 4)}`);
    }
  }

  section('An AI race on the page: the field\'s cars and the player\'s share the road (drive-session: trackEnv.update(dt, field.sims()))');
  {
    const player = gameCar();
    const env = new TrackEnvironment(track);
    const field = new AiOpponentField(track, player, aiDriversFor(1), env, { skill: 80, seed: 7 });
    field.startRace(true);
    const ai = field.aiSims()[0];
    check('the field hands the road its own cars and the player\'s', field.sims().includes(player) && field.sims().includes(ai));
    const lat = track.getSampleAtDistance(straightS).racingLineOffset ?? 0;
    ai.teleportToDistance(straightS + 15, SPEED_MS, lat);
    player.teleportToDistance(straightS, SPEED_MS, lat);
    for (let i = 0; i < 20; i++) {
      env.update(DT, field.sims());
      ai.step(DT, { throttle: 0.6 });
      player.step(DT, { throttle: 0.6 });
    }
    const m = player.telemetry.aeroWakeDragMult ?? 1;
    check('the player 15 m straight behind an AI car gets its tow', m <= NEEDED_15, `drag ×${f(m)} (≤ ${f(NEEDED_15)})`);
    const aiMult = ai.telemetry.aeroWakeDragMult ?? 1;
    check('and the AI car ahead none', aiMult === 1, `×${aiMult}`);
  }

  section('An AI race in the simulation worker, the player\'s car in it (the worker\'s road: race.env.update(dt, field.sims()))');
  {
    const loop = loopbackTransport();
    const host = createSimHost(loop.transport, loop.wallNowMs);
    const car = host.adopt(gameCar(), GT3, root);
    host.endFrame(true);
    const link = host.raceLink();
    const race = link ? new WorkerAiField(link, new TrackEnvironment(track), car, 3, 80, () => car.groundQuery ?? null) : null;
    check('the worker has the car ready for a race', race !== null);
    if (race) {
      race.seed = 4242;
      race.playerGrid = 'back';
      race.startRace(true);
      car.aiAutopilot = true;
      const field = loop.runtime.raceField;
      const sim = loop.runtime.simulatedCar as SimulatorCar | null;
      check('the worker runs the field round its own car', field !== null && sim !== null && field.sims().includes(sim));
      let racingTicks = 0;
      let lowest = 1;
      let lowestSeen = 1;
      for (let tick = 0; tick < 60 / SIM_TICK_S && racingTicks < 12 / SIM_TICK_S; tick++) {
        car.step(SIM_TICK_S, {});
        loop.advance(SIM_TICK_S);
        host.endFrame(true);
        race.update();
        if (race.phase !== 'racing') continue;
        racingTicks++;
        lowest = Math.min(lowest, sim?.telemetry.aeroWakeDragMult ?? 1);
        lowestSeen = Math.min(lowestSeen, car.telemetry.aeroWakeDragMult ?? 1);
      }
      check(
        'from the back of the grid the player\'s car gets the tow of the cars ahead',
        lowest < 0.9,
        `lowest drag ×${f(lowest)} in the first 12 s, ${(sim!.vxMs * 3.6).toFixed(0)} km/h by then`
      );
      check('and the page sees it in the telemetry the worker sends', lowestSeen < 0.9 && Math.abs(lowestSeen - lowest) < 0.05, `×${f(lowestSeen)}`);
      // Straight behind an AI car at speed in the worker: the same tow as on the page
      const ai = field!.aiSlots()[0].sim;
      const lat = track.getSampleAtDistance(straightS).racingLineOffset ?? 0;
      ai.teleportToDistance(straightS + 15, SPEED_MS, lat);
      sim!.teleportToDistance(straightS, SPEED_MS, lat);
      for (let tick = 0; tick < 4; tick++) {
        car.step(SIM_TICK_S, {});
        loop.advance(SIM_TICK_S);
        host.endFrame(true);
        race.update();
      }
      const m = sim!.telemetry.aeroWakeDragMult ?? 1;
      check('the player 15 m straight behind an AI car in the worker gets its tow', m <= NEEDED_15, `drag ×${f(m)}`);
      race.dispose();
    }
  }

  section('Practice with the car in the worker, another player online ahead (trackEnv.update(dt, [standIn], remoteWake))');
  {
    const loop = loopbackTransport();
    const host = createSimHost(loop.transport, loop.wallNowMs);
    // The game's set-up through the stand-in, so the worker takes the car from its grid start
    const car = host.adopt(VEHICLE_MODELS[GT3].createSim(track, root), GT3, root);
    car.assistPreset = 'semi_pro';
    car.autoGearbox = true;
    car.aeroPreset = 'balanced';
    car.tireCompound = 'medium';
    car.resetToStartGrid(false);
    host.endFrame(true);
    for (let i = 0; i < 3; i++) {
      car.step(SIM_TICK_S, {});
      loop.advance(SIM_TICK_S);
      host.endFrame(true);
    }
    check('the worker drives the car', host.remote);
    const lat = track.getSampleAtDistance(straightS).racingLineOffset ?? 0;
    car.teleportToDistance(straightS, SPEED_MS, lat);
    const env = new TrackEnvironment(track);
    const remote: WakeEmitterCar[] = [];
    for (let frame = 0; frame < 20; frame++) {
      // The other player as the page places it: 15 m ahead on the car's line, as fast
      remote.length = 0;
      remote.push({ sMeters: car.sMeters + 15, lateralOffsetM: car.lateralOffsetM, speedMs: car.vxMs });
      env.update(DT, [car], remote);
      car.step(DT, { throttle: 0.6 });
      loop.advance(DT);
      host.endFrame(true);
    }
    const sim = loop.runtime.simulatedCar as SimulatorCar;
    const m = sim.telemetry.aeroWakeDragMult ?? 1;
    check('the tow reaches the car the worker drives', host.remote && m <= NEEDED_15, `drag ×${f(m)}, ${(sim.vxMs * 3.6).toFixed(0)} km/h`);
  }

  section('Another player online, as the page places it (peerWakeEmitters), and the best-lap ghost');
  {
    const car = setUp(gameCar());
    const lat = track.getSampleAtDistance(straightS).racingLineOffset ?? 0;
    car.teleportToDistance(straightS, SPEED_MS, lat);
    const env = new TrackEnvironment(track);
    const remote: WakeEmitterCar[] = [];
    const peer = (ghost: boolean): InterpolatedPeerState => {
      const smp = track.getSampleAtDistance(car.sMeters + 15);
      return {
        peerId: ghost ? 'ghost' : 'peer_remote',
        driverCode: 'REM',
        teamColorHex: '#ffffff',
        position: smp.position.clone().addScaledVector(smp.binormal, car.lateralOffsetM),
        quaternion: new THREE.Quaternion(),
        linearVelocity: new THREE.Vector3(),
        steerAngle: 0,
        wheelRPMs: [0, 0, 0, 0],
        throttle: 1,
        brake: 0,
        trackS: smp.s,
        speedKmh: car.vxMs * 3.6,
        isAiPeer: false,
        ghost,
      };
    };
    for (let i = 0; i < 20; i++) {
      peerWakeEmitters(track, [peer(false), peer(true)], remote);
      env.update(DT, [car], remote);
      car.step(DT, { throttle: 0.6 });
    }
    const m = car.telemetry.aeroWakeDragMult ?? 1;
    check('a player 15 m ahead gives the tow, the ghost beside it none', remote.length === 1 && m <= NEEDED_15, `${remote.length} emitter, drag ×${f(m)}`);
  }

  section('A room race: the host\'s AI car tows the host (on its road) and a guest (as a peer)');
  {
    const h = new RoomRaceHarness(track, root, { trackId: TRACK, vehicle: GT3, aiDrivers: 1, laps: 2, guest: true });
    for (let i = 0; i < 60; i++) h.step();
    h.startRace(1000);
    let n = 0;
    while (h.host.frame?.phase !== 'racing' && n++ < 60 * 30) h.step();
    for (let i = 0; i < 60 * 3; i++) h.step();
    const bot = h.roomAi.current?.sims()[0] ?? null;
    check('the room race is on, with its AI car', h.host.frame?.phase === 'racing' && bot !== null);
    if (bot) {
      // The host's car 15 m behind the AI car, on its line and as fast; a few frames on, the guest's likewise
      const behind = (car: SimulatorCar, s: number, lat: number, speedMs: number) => car.teleportToDistance(s - 15, Math.max(30, speedMs), lat);
      behind(h.host.car, bot.sMeters, bot.lateralOffsetM, bot.vxMs);
      let hostLowest = 1;
      for (let i = 0; i < 20; i++) {
        h.step();
        hostLowest = Math.min(hostLowest, h.host.car.telemetry.aeroWakeDragMult ?? 1);
      }
      check('the host straight behind its AI car gets the tow', hostLowest < 0.9, `lowest drag ×${f(hostLowest)}`);
      const g = h.guest!;
      const seen = g.peers.find((p) => p.bot);
      if (seen) behind(g.car, seen.trackS ?? 0, track.projectWorldToTrack(seen.position.x, seen.position.z, seen.trackS).lateralOffset, seen.speedKmh / 3.6);
      let guestLowest = 1;
      for (let i = 0; i < 20; i++) {
        h.step();
        guestLowest = Math.min(guestLowest, g.car.telemetry.aeroWakeDragMult ?? 1);
      }
      check('a guest straight behind it gets the tow too', seen !== undefined && guestLowest < 0.9, `lowest drag ×${f(guestLowest)}`);
    }
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll slipstream checks passed.');
if (failures.length) process.exitCode = 1;
