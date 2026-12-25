/**
 * A steering wheel's car in the simulation worker, in lockstep with the page's frames (`sim-runtime.ts`), checked
 * without a worker: the worker's side in this process behind the same messages (`loopbackTransport`).
 *
 *   npx tsx scripts/verify/verify-wheel-sim-worker.ts
 *
 * The boards must not move: for the same wheel's controls, frame by frame, the worker's car is the car the page steps
 * itself (`?sim=main`), to the bit, for every car model, a timed lap and an AI race, whether the page shares memory
 * with the worker (`sim-shared.ts`: an isolated page, the desktop app) or only sends it messages. Then the force
 * feedback the worker sends the bridge: the page's packets, the same to the last digit; it goes on while a frame is
 * late, and the late frame steps only what is left of its time. A worker that falls behind is sent no more than a few
 * frames: the frames held back go with the next one, which steps the car by their time with the newest controls and
 * their presses, the force worked out over all of it; a worker that keeps up never has a frame held back. Last, the
 * bridge connection: the page reaches the bridge first and hands it over, keeps it when the worker cannot reach it,
 * never fights another tab for it, and looks for it again once it went.
 */
import '../lib/needs-rise';
import { setLc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { DEFAULT_WHEEL_SETTINGS, type PadLike, type WheelSettings } from '../../src/lib/input/device-input';
import { WheelFfbClient } from '../../src/lib/input/wheel-ffb';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { createSimHost, loopbackTransport, type SimTransport } from '../../src/lib/sim/runtime/sim-host';
import { commandTransfer, eventTransfer, SIM_TICK_S, type SimCommand, type SimEvent } from '../../src/lib/sim/runtime/sim-protocol';
import { SimRuntime } from '../../src/lib/sim/runtime/sim-runtime';
import { createSharedWords } from '../../src/lib/sim/runtime/sim-shared';
import { WorkerAiField } from '../../src/lib/sim/runtime/worker-ai-field';
import type { FfbSocketLike } from '../../src/lib/sim/runtime/worker-ffb';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData } from '../../src/lib/track-data';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';
import { loadGlbGeometry } from '../lib/glb-geometry';
import * as THREE from 'three';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

const track = getActiveTrackData(1200);
const L = track.totalLengthM;

/** The game's set-up of a new car (drive-session's createCar, shortened) */
function setUp(car: SimulatorCar, flying: boolean, autoGearbox = true): void {
  car.aiAutopilot = false;
  car.assistPreset = 'semi_pro';
  car.gamepadAssistEnabled = false;
  car.autoGearbox = autoGearbox;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(flying);
}

/**
 * The page's frame times: 60 Hz with a little jitter, a slow frame now and then and a hitch every few seconds (the
 * page steps whatever time a frame took, so the worker must too)
 */
const frameDt = (f: number) => (f % 293 === 140 ? 0.071 : f % 61 === 30 ? 0.034 : 1 / 60 + (((f * 7919) % 13) - 6) * 0.0004);

/** A wheel's rim as the game reads it: 16-bit steps, `steerRim` (straight to the rack) */
const rim = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767;
const BASE: ControlInputs = { throttle: 0, brake: 0, steerLeft: 0, steerRight: 0, manualOverride: false, toggleXMode: false, shiftUp: false, shiftDown: false, clutchBound: true };

/** Open loop: a launch on the clutch, rim flicks and sweeps, paddles, a neutral, a mode and an overtake press */
function scripted(f: number, t: number): ControlInputs {
  const flick = f % 180 < 6 ? 0.6 * Math.sign(Math.sin(f)) : 0;
  return {
    ...BASE,
    throttle: t < 4 ? 1 : t < 4.6 ? 0.1 : 0.85,
    brake: t >= 4 && t < 4.6 ? 0.7 : 0,
    clutch: t < 0.4 ? 1 - t / 0.4 : 0,
    analogSteer: rim(0.05 * Math.sin(t * 1.3) + flick),
    steerRim: true,
    shiftUp: f === 140 || f === 260 || f === 330,
    shiftDown: f === 300,
    neutral: f === 420,
    toggleXMode: f === 200,
    overtake: f === 380,
  };
}

/** Closed loop, as a driver would: the rim towards the line ahead, the pedals for the corner's speed */
const sampleAt = (s: number) => track.samples[Math.floor(((((s % L) + L) % L) / L) * track.samples.length) % track.samples.length];
const _fwd = new THREE.Vector3();
function driver(c: SimulatorCar): ControlInputs {
  const v = Math.max(5, c.vxMs);
  const s = c.sMeters;
  const look = sampleAt(s + 6 + v * 0.35);
  const target = look.racingLinePos ?? look.position;
  const p = c.worldPosition;
  _fwd.set(0, 0, 1).applyQuaternion(c.worldQuaternion);
  let err = Math.atan2(target.x - p.x, target.z - p.z) - Math.atan2(_fwd.x, _fwd.z);
  while (err > Math.PI) err -= 2 * Math.PI;
  while (err < -Math.PI) err += 2 * Math.PI;
  let limit = Infinity;
  for (let d = 0; d < 160; d += 8) limit = Math.min(limit, sampleAt(s + d).brakeLimitKmh ?? sampleAt(s + d).optimalSpeedKmh);
  const errKmh = Math.min(limit, sampleAt(s).optimalSpeedKmh) * 0.78 - v * 3.6;
  return {
    ...BASE,
    analogSteer: rim(-err * 2.2),
    steerRim: true,
    throttle: Math.max(0, Math.min(1, errKmh / 15)),
    brake: Math.max(0, Math.min(1, -errKmh / 25)),
  };
}

const poseOf = (car: SimulatorCar) => [
  car.worldPosition.x,
  car.worldPosition.y,
  car.worldPosition.z,
  car.worldQuaternion.x,
  car.worldQuaternion.y,
  car.worldQuaternion.z,
  car.worldQuaternion.w,
  car.vxMs,
  car.vyMs,
  car.yawRateRadS,
  car.telemetry.rpm,
  car.telemetry.gear,
  car.telemetry.currentLapTimeMs,
  car.telemetry.ffbTorqueNorm ?? Number.NaN,
  ...car.wheels.map((w) => w.spinVel),
];
const worstDifference = (a: number[], b: number[]) => a.reduce((worst, v, i) => Math.max(worst, Number.isNaN(v) && Number.isNaN(b[i]) ? 0 : Math.abs(v - b[i])), 0);

/**
 * How the page reaches the worker: by messages alone (the website), or sharing memory with it as well (an isolated
 * page: the desktop app). The boards must not tell them apart
 */
type Path = 'messages' | 'shared';
const PATHS: readonly Path[] = ['messages', 'shared'];

/** The worker's side of a wheel's car: the stand-in the page drives, in lockstep */
interface Rig {
  host: ReturnType<typeof createSimHost>;
  loop: ReturnType<typeof loopbackTransport>;
  car: SimulatorCar;
}
function rig(
  vehicle: VehicleModelId,
  flying: boolean,
  autoGearbox = true,
  root: THREE.Object3D | null = null,
  openSocket: ((url: string) => FfbSocketLike) | null = null,
  path: Path = 'messages'
): Rig {
  const loop = loopbackTransport(openSocket, { shared: path === 'shared' });
  const host = createSimHost(loop.transport, loop.wallNowMs);
  host.lockstep = true;
  const car = host.adopt(vehicleModelSpec(vehicle).createSim(track, root), vehicle, root ?? undefined);
  setUp(car, flying, autoGearbox);
  // The simulation takes the car over before it moves
  host.endFrame(true);
  return { host, loop, car };
}
/** One frame of the game in the worker: the frame's time passes, its controls step the car, the frame ends */
function frame(r: Rig, dt: number, inputs: ControlInputs): void {
  r.loop.advance(dt);
  r.car.step(dt, inputs);
  r.host.endFrame(true);
}

// ------------------------------------------------------------------------------------------------------------------
console.log('== Every car model: the same wheel controls, frame by frame, on the page and in the worker (messages, shared memory)');
const MODELS: [string, VehicleModelId, boolean][] = [
  ['LC26', 'lc26', false],
  ['LC26 (rigid-body)', 'lc26', true],
  ['LC25 Prototype', 'lc25', false],
  ['f12026-car', 'f12026-car', false],
  ['AMG GT3', 'amg-gt3', false],
  ['MTR 496R', 'mtr-496r', false],
  ['Pagani Zonda C12R', 'zonda-c12r', false],
  ['Ligier JS P4', 'ligier-jsp4', false],
  ['Audi R8 Hypercar', 'audi-r8-hit', false],
  ['Oreca 07', 'oreca-07', false],
  ['Vanwall Vandervell 680', 'vanwall-680', false],
  ['LC-LMDH', 'lc-lmdh', false],
  ['Nissan R33 JGTC', 'nissan-r33-jgtc', false],
  ['Nissan R32 JTCC', 'nissan-r32-jtcc', false],
  ['BMW M1 Procar', 'bmw-m1-procar', false],
  ['VW Scirocco GTX 16V', 'vw-scirocco-gtx', false],
  ['Lamborghini Diablo SE30 Jota', 'lamborghini-diablo-se30-jota', false],
  ['Chaparral 2D', 'chaparral-2d', false],
  ['Chaparral 2D 1967', 'chaparral-2d-67', false],
  ['Porsche 934 Turbo RSR', 'porsche-934-rsr', false],
  ['Chevrolet Copa Montana', 'copa-montana', false],
  ['Euro NASCAR', 'euronascar', false],
  ["Legends Car '34 Coupe", 'legends-car', false],
  ['F1 2007', 'f1-2007', false],
  ['McLaren MP4-13', 'mclaren-mp4-13', false],
  ['Formula Renault 3.5', 'fr35-2014', false],
  ['ETSEIB Motorsport CAT04', 'cat04', false],
  ['BMW M6 GT3', 'bmw-m6-gt3', false],
  ['Mazda MX-5 NE GT4', 'mx5-gt4', false],
  ['Global Mazda MX-5 Cup', 'mx5-cup', false],
  ['Aston Martin V8 Vantage GTE', 'aston-vantage-gte', false],
  ['Porsche 911 RSR', 'porsche-911-rsr', false],
  ['Ferrari 488 GTE Evo', 'ferrari-488-gte', false],
  ['Nissan GT-R NISMO GT1', 'nissan-gtr-gt1', false],
  ['KA100 Kart', 'ka100', false],
  ['Liana', 'liana', false],
];
MODELS.forEach(([name, vehicle, rigid], i) => {
  setLc26OnRigidBody(rigid);
  // Every other car on the paddles
  const auto = i % 2 === 0;
  const rigs = PATHS.map((path) => rig(vehicle, false, auto, null, null, path));
  const sims = rigs.map((r) => r.loop.runtime.simulatedCar!);
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, false, auto);
  let t = 0;
  const worstAlong = PATHS.map(() => 0);
  let pathsApart = 0;
  for (let f = 0; f < 480; f++) {
    const dt = frameDt(f);
    t += dt;
    const inputs = scripted(f, t);
    page.step(dt, inputs);
    for (const r of rigs) frame(r, dt, inputs);
    if (f % 60 === 59) {
      sims.forEach((sim, k) => (worstAlong[k] = Math.max(worstAlong[k], worstDifference(poseOf(sim), poseOf(page)))));
      pathsApart = Math.max(pathsApart, worstDifference(poseOf(sims[0]), poseOf(sims[1])));
    }
  }
  const worst = Math.max(...worstAlong, ...sims.map((sim) => worstDifference(poseOf(sim), poseOf(page))));
  pathsApart = Math.max(pathsApart, worstDifference(poseOf(sims[0]), poseOf(sims[1])));
  const counted = rigs.every((r) => r.host.lockstepFrames.sent === 480 && r.host.lockstepFrames.answered === 480);
  check(
    `${name}: the worker's car is the page's, to the bit, on both paths${auto ? '' : ' (paddles)'}`,
    worst === 0 && pathsApart === 0 && counted && rigs.every((r) => r.loop.runtime.inLockstep && r.host.remote),
    worst === 0 && pathsApart === 0
      ? `${t.toFixed(1)} s, ${(sims[1].vxMs * 3.6).toFixed(0)} km/h, gear ${sims[1].telemetry.gear}`
      : `largest difference ${worst.toExponential(2)}, between the paths ${pathsApart.toExponential(2)}`
  );
});
setLc26OnRigidBody(false);

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A timed lap and its force feedback: page against worker');

const WHEEL: WheelSettings = {
  ...DEFAULT_WHEEL_SETTINGS,
  ffbEnabled: true,
  hidFfb: false,
  steer: { padId: 'wheel', axis: 0, center: 0, invert: false },
  rotationDeg: 900,
  ffbDownforceComp: 0.5,
  ffbCollisionGuard: true,
  ffbShift: 0.4,
};
const padsFor = (inputs: ControlInputs): PadLike[] => [{ id: 'wheel', index: 0, connected: true, mapping: '', axes: [(inputs.analogSteer ?? 0) * 0.35], buttons: [] }];

// ---- A mock force-feedback bridge (scripts/ffb-bridge, launcher/ffbrelay.go): one connection at a time, a new one
// replaces the old (told "replaced"), the status message on connect
type Side = 'page' | 'worker';
class MockSocket implements FfbSocketLike {
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  constructor(
    readonly side: Side,
    readonly bridge: MockBridge
  ) {
    bridge.sockets.push(this);
  }
  send(data: string): void {
    if (this.readyState === 0) throw new Error('send on a connecting socket');
    if (this.readyState !== 1) {
      this.bridge.lost++;
      return;
    }
    this.bridge.received.push({ side: this.side, msg: data, atMs: this.bridge.clock() });
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }
  deliver(m: object): void {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) });
  }
}
class MockBridge {
  readonly sockets: MockSocket[] = [];
  readonly received: { side: Side; msg: string; atMs: number }[] = [];
  current: MockSocket | null = null;
  lost = 0;
  replacedSent = 0;
  clock = () => 0;
  /** The browser refuses this side's sockets (a worker it does not let reach this computer's ports) */
  refuse: Side | null = null;
  /** Opens (or fails) every socket still connecting, as the network would by the next frame */
  settle(): void {
    for (let round = 0; round < 10; round++) {
      const pending = this.sockets.filter((s) => s.readyState === 0);
      if (pending.length === 0) return;
      for (const s of pending) {
        if (this.refuse === s.side) {
          s.close();
          continue;
        }
        const old = this.current;
        if (old && old.readyState === 1) {
          this.replacedSent++;
          old.deliver({ type: 'replaced' });
          old.close();
        }
        this.current = s;
        s.readyState = 1;
        s.onopen?.({});
        s.deliver({ type: 'status', host: 'launcher', ok: true, device: 'Mock wheel', axes: 1, error: null, code: null });
      }
    }
  }
  /** Another tab connects */
  intruder(): void {
    new MockSocket('page', this);
    this.settle();
  }
  /** The bridge quits */
  quit(): void {
    const s = this.current;
    this.current = null;
    s?.close();
  }
  packets(side?: Side): string[] {
    return this.received.filter((p) => !side || p.side === side).map((p) => p.msg);
  }
}
let bridge = new MockBridge();
// The page's sockets: the browser's WebSocket
(globalThis as { WebSocket?: unknown }).WebSocket = class PageSocket extends MockSocket {
  static readonly OPEN = 1;
  constructor(_url: string) {
    super('page', bridge);
  }
};
const workerSockets = (url: string): FfbSocketLike => {
  if (!url.startsWith('ws://127.0.0.1:')) throw new Error(`unexpected bridge address ${url}`);
  return new MockSocket('worker', bridge);
};

/** The page's own client as `?sim=main` runs it, its packets kept (no socket) */
function pageClient(): { client: WheelFfbClient; sent: string[] } {
  const client = new WheelFfbClient();
  const sent: string[] = [];
  const inner = client as unknown as { send(m: object): boolean; keepConnection(): void };
  inner.send = (m) => {
    sent.push(JSON.stringify(m));
    return true;
  };
  inner.keepConnection = () => {};
  return { client, sent };
}
/** The session's client with the worker attached, as drive-session attaches it */
function workerClient(r: Rig): WheelFfbClient {
  const client = new WheelFfbClient();
  client.attachWorker({ post: (c) => r.loop.transport.post(c), listen: (l) => r.loop.transport.listen(l) });
  return client;
}
/** The menu frames before a session drives: the client reaches the bridge (and hands it to the worker) */
function connect(client: WheelFfbClient, nowMs: number): void {
  for (let i = 0; i < 3; i++) {
    client.update({} as never, WHEEL, [], nowMs, false);
    bridge.settle();
  }
}

for (const [name, vehicle] of [
  ['f12026-car', 'f12026-car'],
  ['AMG GT3', 'amg-gt3'],
] as const) {
  // The lap on the page, the driver's controls kept, frame by frame
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, true);
  const ref = pageClient();
  const recorded: { dt: number; inputs: ControlInputs }[] = [];
  const pageLaps: (number | null)[] = [];
  const pageForce: number[] = [];
  let nowMs = 1000;
  connect(ref.client, nowMs);
  ref.sent.length = 0;
  const startLaps = page.telemetry.lapCount;
  for (let f = 0; f < 60 * 240 && page.telemetry.lapCount < startLaps + 2; f++) {
    const dt = frameDt(f);
    nowMs += dt * 1000;
    const inputs = driver(page);
    recorded.push({ dt, inputs });
    page.step(dt, inputs);
    ref.client.update(page.telemetry, WHEEL, padsFor(inputs), nowMs, true, vehicle);
    pageForce.push(ref.client.force);
    if (pageLaps.length < page.telemetry.lapCount - startLaps) pageLaps.push(page.telemetry.lastLapTimeMs);
  }

  for (const path of PATHS) {
    // The same controls to the worker's car, its force feedback through its own socket to the bridge
    bridge = new MockBridge();
    const r = rig(vehicle, true, true, null, workerSockets, path);
    const client = workerClient(r);
    nowMs = 1000;
    connect(client, nowMs);
    const handedOver = bridge.current?.side === 'worker' && bridge.sockets.filter((s) => s.side === 'page').every((s) => s.readyState === 3);
    bridge.received.length = 0;
    const workerLaps: (number | null)[] = [];
    const workerForce: number[] = [];
    let pageRead = true;
    for (const { dt, inputs } of recorded) {
      nowMs += dt * 1000;
      const pads = padsFor(inputs);
      client.beforeStep(WHEEL, pads, nowMs, true, vehicle);
      frame(r, dt, inputs);
      client.update(r.car.telemetry, WHEEL, pads, nowMs, true, vehicle, r.host.lockstep && r.host.droveLastFrame);
      bridge.settle();
      workerForce.push(client.force);
      // What the page reads (and submits) is the worker's lap
      const t = r.car.telemetry;
      if (workerLaps.length < t.lapCount - startLaps) {
        workerLaps.push(t.lastLapTimeMs);
        pageRead &&= t.lastLapValid === page.telemetry.lastLapValid || workerLaps.length < pageLaps.length;
      }
    }
    const sim = r.loop.runtime.simulatedCar!;
    const worst = worstDifference(poseOf(sim), poseOf(page));
    check(`${name} (${path}): a flying lap and the next, on the driver's wheel: the same car to the bit`, worst === 0, `${recorded.length} frames, largest difference ${worst}`);
    const fmt = (ms: number | null) => (ms === null ? '—' : `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`);
    check(
      `${name} (${path}): the lap times the page reads are the page's own`,
      pageLaps.length >= 1 && pageLaps.every((v) => v !== null) && JSON.stringify(workerLaps) === JSON.stringify(pageLaps) && pageRead,
      `${pageLaps.map(fmt).join(', ')} (page) / ${workerLaps.map(fmt).join(', ')} (worker), valid ${page.telemetry.lastLapValid}`
    );
    check(`${name} (${path}): the page handed the bridge to the worker`, handedOver && client.status.connection === 'connected' && client.status.device === 'Mock wheel');
    const workerPackets = bridge.packets();
    const samePackets = workerPackets.length === ref.sent.length && workerPackets.every((p, i) => p === ref.sent[i]);
    check(
      `${name} (${path}): the bridge gets the page's force packets, every one the same`,
      samePackets && bridge.received.every((p) => p.side === 'worker') && bridge.lost === 0,
      samePackets ? `${workerPackets.length} packets` : `${workerPackets.length} against ${ref.sent.length}, first difference at ${workerPackets.findIndex((p, i) => p !== ref.sent[i])}`
    );
    check(
      `${name} (${path}): and the page's meter shows the same force`,
      workerForce.length === pageForce.length && workerForce.every((v, i) => v === pageForce[i]) && client.meter.suggestedGain === ref.client.meter.suggestedGain,
      `suggested gain ${ref.client.meter.suggestedGain ?? '—'}`
    );
    client.dispose();
  }
  ref.client.dispose();
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== An AI race on the wheel: the page\'s race against the worker\'s, frame by frame');
{
  const vehicle: VehicleModelId = 'amg-gt3';
  const OPPONENTS = 3;
  const SKILL = 80;
  const SEED = 4242;
  const conditions = { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' as const };
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  const setUpRace = (field: { raceLaps: number; gridOrder: string; playerGrid: string; damageLevel: string; aggressionAdd: number }) => {
    field.raceLaps = 3;
    field.gridOrder = 'qualifying';
    field.playerGrid = 'middle';
    field.damageLevel = 'full';
    field.aggressionAdd = 0.1;
  };
  // The race on the page (`?sim=main`), stepped as drive-session steps a frame: the road, the player's car (held on
  // the grid until the lights go out), the field
  const pagePlayer = vehicleModelSpec(vehicle).createSim(track, root);
  setUp(pagePlayer, false);
  const pageEnv = new TrackEnvironment(track, conditions);
  const pageField = new AiOpponentField(track, pagePlayer, aiDriversFor(OPPONENTS), pageEnv, { skill: SKILL, seed: SEED });
  setUpRace(pageField as never);
  pageField.startRace(true);
  const recorded: { dt: number; inputs: ControlInputs }[] = [];
  let raceS = 0;
  for (let f = 0; raceS < 40; f++) {
    const dt = frameDt(f);
    raceS += dt;
    const inputs = driver(pagePlayer);
    recorded.push({ dt, inputs });
    pageEnv.update(dt, pageField.sims());
    const gridHeld = pageField.playerFrozen && pageField.manualStart && !pageField.gridStanding;
    pagePlayer.gridHold = gridHeld;
    if (!pageField.playerFrozen || gridHeld) pagePlayer.step(dt, inputs);
    pageField.update(dt);
  }

  for (const path of PATHS) {
    // The same race in the worker, the car in lockstep
    const r = rig(vehicle, false, true, root, null, path);
    const link = r.host.raceLink();
    const env = new TrackEnvironment(track, conditions);
    const race = new WorkerAiField(link!, env, r.car, OPPONENTS, SKILL, () => r.car.groundQuery ?? null);
    race.seed = SEED;
    setUpRace(race as never);
    race.startRace(true);
    for (const { dt, inputs } of recorded) {
      frame(r, dt, inputs);
      race.update();
    }
    const workerField = r.loop.runtime.raceField!;
    const sim = r.loop.runtime.simulatedCar!;
    const pageReport = JSON.stringify(pageField.report());
    const workerReport = JSON.stringify(workerField.report());
    check(
      `the worker's race reports exactly what the page's does (${path})`,
      pageReport === workerReport && race.phase === 'racing',
      pageReport === workerReport ? `${raceS.toFixed(0)} s, ${OPPONENTS + 1} cars, P${race.status().position}` : 'reports differ'
    );
    const worst = worstDifference(poseOf(sim), poseOf(pagePlayer));
    check(`the player's car ends where the page's does, to the bit (${path})`, worst === 0, `${(sim.vxMs * 3.6).toFixed(0)} km/h at ${sim.sMeters.toFixed(0)} m, largest difference ${worst}`);
  }
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A stall past the quiet hold: the late frame is stepped once, as the page steps it');
{
  const vehicle: VehicleModelId = 'f12026-car';
  const r = rig(vehicle, true);
  const sim = r.loop.runtime.simulatedCar!;
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, true);
  const FRAME = 1 / 60;
  const simTime = (c: SimulatorCar) => (c as unknown as { simTimeMs: number }).simTimeMs / 1000;
  for (let f = 0; f < 60; f++) {
    const inputs = driver(r.car);
    frame(r, FRAME, inputs);
    page.step(FRAME, inputs);
  }
  // A 400 ms stall: the worker runs the car on by its clock, then holds once the page has been quiet for 250 ms, as
  // its wake does (sim-worker.ts)
  const QUIET_S = 0.25;
  const STALL_S = 0.4;
  let coasted = 0;
  for (let quietS = SIM_TICK_S; quietS <= STALL_S + 1e-9; quietS += SIM_TICK_S) {
    r.loop.advance(SIM_TICK_S);
    if (quietS > QUIET_S) r.loop.runtime.hold(true);
    else coasted += r.loop.runtime.coast(r.loop.wallNowMs());
  }
  // The late frame steps the page's capped time, then one frame on time
  const lateS = Math.min(STALL_S + FRAME, 0.25);
  for (const dt of [lateS, FRAME]) {
    const inputs = driver(r.car);
    if (dt === FRAME) r.loop.advance(dt);
    r.car.step(dt, inputs);
    r.host.endFrame(true);
    page.step(dt, inputs);
  }
  check('the worker ran the car on through the stall before holding', coasted > 0, `${coasted} ticks`);
  check(
    "a 400 ms stall: the car's clock is the page's, the stall not stepped twice",
    Math.abs(simTime(sim) - simTime(page)) < 0.0021,
    `${simTime(sim).toFixed(3)} s against ${simTime(page).toFixed(3)} s on the page`
  );
}

console.log('\n== A press in lockstep: one step sees it, a late frame run on included');
{
  const r = rig('f12026-car', true);
  const sim = r.loop.runtime.simulatedCar!;
  const FRAME = 1 / 60;
  for (let f = 0; f < 30; f++) frame(r, FRAME, driver(r.car));
  const seen = { overtake: 0, selectGear: 0 };
  const step = sim.step.bind(sim);
  sim.step = (dtS: number, inputs: Partial<ControlInputs>) => {
    if (inputs.overtake) seen.overtake++;
    if (inputs.selectGear) seen.selectGear++;
    return step(dtS, inputs);
  };
  frame(r, FRAME, { ...driver(r.car), overtake: true, selectGear: 1 });
  // The next frame comes 60 ms late: the worker runs the car on meanwhile, with the last frame's controls
  let coasted = 0;
  for (let t = 0; t < 15; t++) {
    r.loop.advance(SIM_TICK_S);
    coasted += r.loop.runtime.coast(r.loop.wallNowMs());
  }
  frame(r, FRAME, driver(r.car));
  sim.step = step;
  check('a late frame ran the car on', coasted > 0, `${coasted} ticks`);
  check('an Overtake press is seen on one step only', seen.overtake === 1, `seen on ${seen.overtake} step(s)`);
  check('a Drive press is seen on one step only', seen.selectGear === 1, `seen on ${seen.selectGear} step(s)`);
}

console.log('\n== The frames the worker handled reach the page: with its states, or in the memory it shares');
for (const path of PATHS) {
  const r = rig('f12026-car', true, true, null, null, path);
  const FRAME = 1 / 60;
  const counts: string[] = [];
  r.loop.transport.listen((e) => {
    if (e.type === 'frames') counts.push(`frames ${e.frames}`);
  });
  let even = true;
  for (let f = 0; f < 30; f++) {
    frame(r, FRAME, driver(r.car));
    const n = r.host.lockstepFrames;
    even &&= n.sent === f + 1 && n.answered === n.sent;
  }
  // The next frame is 60 ms late: the worker runs the car on meanwhile, past the late frame's whole time (a page that
  // counted less of the stall than the worker ran)
  for (let t = 0; t < 15; t++) {
    r.loop.advance(SIM_TICK_S);
    r.loop.runtime.coast(r.loop.wallNowMs());
  }
  const states = { n: 0 };
  const unlisten = r.loop.transport.listen((e) => {
    if (e.type === 'state') states.n++;
  });
  r.car.step(FRAME, driver(r.car));
  r.host.endFrame(true);
  unlisten();
  const n = r.host.lockstepFrames;
  check(
    `${path}: every frame counted handled as it was, one the worker ran through included`,
    even && n.sent === 31 && n.answered === 31 && states.n === 0,
    `${n.answered} of ${n.sent}`
  );
  check(
    `${path}: ${path === 'shared' ? 'no message for the frame that sent no state (the memory has it)' : 'a frame that sent no state says so'}`,
    path === 'shared' ? counts.length === 0 : counts.join() === 'frames 31',
    counts.join() || 'none'
  );
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A worker that falls behind: frames held back, their time and presses with the next one sent');
/**
 * A worker as a busy one is: the page's commands wait for it until it works (`work`), and its messages reach the page
 * only as the page's next frame begins (`deliver`). Sharing memory, the frames it handled are counted for the page the
 * moment it has handled them
 */
class BusyWorker {
  wallMs = 0;
  readonly runtime: SimRuntime;
  readonly transport: SimTransport;
  /** Every lockstep frame as the page sent it */
  readonly frames: Extract<SimCommand, { type: 'inputs' }>[] = [];
  /** Force-feedback samples in the states delivered */
  samples = 0;
  /**
   * The force's frame times as the page's client sent them, and for each folded frame, the time its force should be
   * worked out over: those of the frames it carries, its own included, as sent before it (newest first, as the worker adds them)
   */
  readonly ffbDts: number[] = [];
  readonly foldedFfbDts: number[] = [];
  private queue: SimCommand[] = [];
  private outbox: SimEvent[] = [];
  private readonly listeners = new Set<(event: SimEvent) => void>();
  constructor(path: Path, openSocket: ((url: string) => FfbSocketLike) | null) {
    this.runtime = new SimRuntime((event) => {
      if (event.type === 'state' && event.wallMs === 0) event.wallMs = this.wallMs;
      const transfer = eventTransfer(event);
      this.outbox.push(transfer ? structuredClone(event, { transfer }) : structuredClone(event));
    }, openSocket);
    const shared = path === 'shared' ? createSharedWords(true) : null;
    if (shared) this.runtime.handle(structuredClone({ type: 'shared', words: shared } satisfies SimCommand));
    this.transport = {
      shared,
      post: (command) => {
        const transfer = commandTransfer(command);
        const copy = transfer ? structuredClone(command, { transfer }) : structuredClone(command);
        if (copy.type === 'inputs' && copy.frame) this.frames.push(structuredClone(copy));
        if (copy.type === 'ffb' && copy.op === 'frame') this.ffbDts.push(copy.dtS);
        if (copy.type === 'inputs' && copy.frame?.folded) {
          let dtS = 0;
          for (let i = 1; i <= Math.min(copy.frame.folded + 1, this.ffbDts.length); i++) dtS += this.ffbDts[this.ffbDts.length - i];
          this.foldedFfbDts.push(Math.min(0.1, dtS));
        }
        this.queue.push(copy);
      },
      listen: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      dispose: () => this.listeners.clear(),
    };
  }
  /** The worker handles everything waiting for it */
  work(): void {
    const queue = this.queue;
    this.queue = [];
    for (const command of queue) this.runtime.handle(command);
  }
  /** The worker's messages since the last reach the page */
  deliver(): void {
    const events = this.outbox;
    this.outbox = [];
    for (const event of events) {
      if (event.type === 'state') this.samples += event.ffb.length;
      for (const listener of this.listeners) listener(event);
    }
  }
}
const PRESS_KEYS = ['shiftUp', 'shiftDown', 'neutral', 'toggleXMode', 'overtake'] as const;
/** What the worker's car steps a lockstep frame with, part by part (`SimRuntime.stepFrame`, `stepInputs`) */
function framesAsStepped(frames: readonly Extract<SimCommand, { type: 'inputs' }>[]): { dt: number; inputs: Partial<ControlInputs> }[] {
  const steps: { dt: number; inputs: Partial<ControlInputs> }[] = [];
  for (const f of frames) {
    let dt = f.frame!.dtS;
    let inputs = f.inputs;
    while (dt > 0.25) {
      dt -= 0.25;
      steps.push({ dt: 0.25, inputs });
      // (a press is on the first part only)
      inputs = { ...inputs };
      for (const k of PRESS_KEYS) inputs[k] = false;
      delete inputs.selectGear;
    }
    steps.push({ dt, inputs });
  }
  return steps;
}
type Busy = 'keeps up' | 'busy' | 'catches up mid-frame';
/**
 * A lap's start on a wheel against a worker busy as `busy` says frame by frame: busy, it handles nothing; catching up
 * mid-frame, it handles what waited before the page's frame sends its own (a count in shared memory is new to that
 * frame, the messages are not). Presses come where `pressAt` puts them
 */
function busyRun(path: Path, frames: number, busy: (f: number) => Busy, pressAt: (f: number) => Partial<ControlInputs> = () => ({})) {
  const vehicle: VehicleModelId = 'f12026-car';
  bridge = new MockBridge();
  const w = new BusyWorker(path, workerSockets);
  const host = createSimHost(w.transport, () => w.wallMs);
  host.lockstep = true;
  const car = host.adopt(vehicleModelSpec(vehicle).createSim(track, null), vehicle);
  setUp(car, true);
  w.work();
  w.deliver();
  host.endFrame(true);
  // The force's time each folded frame got
  const client = new WheelFfbClient();
  client.attachWorker({ post: (c) => w.transport.post(c), listen: (l) => w.transport.listen(l) });
  const ffb = w.runtime.wheelFfb as unknown as { foldFrames(n: number): void; frameDtS: number };
  const fold = ffb.foldFrames.bind(ffb);
  const foldedDt: number[] = [];
  ffb.foldFrames = (n) => {
    fold(n);
    foldedDt.push(ffb.frameDtS);
  };
  let nowMs = 1000;
  for (let i = 0; i < 3; i++) {
    client.update({} as never, WHEEL, [], nowMs, false);
    bridge.settle();
    w.work();
    w.deliver();
    bridge.settle();
  }
  bridge.received.length = 0;
  // The worker's car's steps: the presses it saw
  const sim = w.runtime.simulatedCar!;
  const seen: Record<string, number> = {};
  const step = sim.step.bind(sim);
  sim.step = (dtS: number, inputs: Partial<ControlInputs>) => {
    for (const k of [...PRESS_KEYS, 'selectGear'] as const) if (inputs[k]) seen[k] = (seen[k] ?? 0) + 1;
    return step(dtS, inputs);
  };
  const pressed: Record<string, number> = {};
  let pageSamples = 0;
  let frameTime = 0;
  let mostUnanswered = 0;
  // Frames held back with no more than two unanswered (never right), and frames sent with more (only past the longest frame)
  let heldEarly = 0;
  let sentBehind = 0;
  for (let f = 0; f < frames; f++) {
    const dt = frameDt(f);
    frameTime += dt;
    w.deliver();
    const mode = busy(f);
    if (mode === 'catches up mid-frame') w.work();
    w.wallMs += dt * 1000;
    nowMs += dt * 1000;
    const press = pressAt(f);
    for (const [k, v] of Object.entries(press)) if (v) pressed[k] = (pressed[k] ?? 0) + 1;
    const inputs = { ...driver(car), ...press };
    const pads = padsFor(inputs);
    client.beforeStep(WHEEL, pads, nowMs, true, vehicle);
    const n = host.lockstepFrames;
    const unanswered = n.sent - n.answered;
    mostUnanswered = Math.max(mostUnanswered, unanswered);
    car.step(dt, inputs);
    const held = host.lockstepFrames.held > n.held;
    if (held && unanswered <= 2) heldEarly++;
    if (!held && unanswered > 2) sentBehind++;
    host.endFrame(true);
    client.update(car.telemetry, WHEEL, pads, nowMs, true, vehicle, host.lockstep && host.droveLastFrame);
    pageSamples += car.telemetry.ffbSubframeSamples?.length ?? 0;
    if (mode === 'keeps up') w.work();
    bridge.settle();
  }
  // The worker catches up and its last messages arrive; one more frame takes the samples in them (the frame it sends
  // is no part of the run)
  w.work();
  w.deliver();
  const counts = host.lockstepFrames;
  const sent = w.frames.slice();
  car.step(0, driver(car));
  pageSamples += car.telemetry.ffbSubframeSamples?.length ?? 0;
  const bridgeSamples = bridge
    .packets('worker')
    .map((m) => JSON.parse(m) as { t: string; s?: number[] })
    .filter((m) => m.t === 'f')
    .reduce((t, m) => t + (m.s?.length ?? 0), 0);
  client.dispose();
  return { w, sim, counts, sent, seen, pressed, pageSamples, bridgeSamples, foldedDt, frameTime, mostUnanswered, heldEarly, sentBehind };
}
/** A page car stepped by the frames a run sent, as the worker steps them, and the force's samples it gave */
function replayFrames(frames: readonly Extract<SimCommand, { type: 'inputs' }>[]): { page: SimulatorCar; samples: number } {
  const page = vehicleModelSpec('f12026-car').createSim(track, null);
  setUp(page, true);
  let samples = 0;
  for (const { dt, inputs } of framesAsStepped(frames)) {
    page.step(dt, inputs);
    samples += page.telemetry.ffbSubframeSamples?.length ?? 0;
  }
  return { page, samples };
}
const simTimeS = (c: SimulatorCar) => (c as unknown as { simTimeMs: number }).simTimeMs / 1000;
const BUSY_FRAMES = 60 * 12;
{
  // A worker that keeps up (each frame handled before the next begins, its state there at the next frame's start): no
  // frame is ever held back, and the car is the page's own to the bit, on both paths
  for (const path of PATHS) {
    const run = busyRun(path, BUSY_FRAMES, () => 'keeps up');
    const page = vehicleModelSpec('f12026-car').createSim(track, null);
    setUp(page, true);
    for (const f of run.sent) page.step(f.frame!.dtS, f.inputs);
    const worst = worstDifference(poseOf(run.sim), poseOf(page));
    const n = run.counts;
    check(
      `${path}: a worker that keeps up: no frame held back, every frame as the page's own`,
      n.held === 0 && n.sent === BUSY_FRAMES && n.answered === n.sent && run.foldedDt.length === 0 &&
        run.sent.every((f, i) => f.frame!.folded === undefined && f.frame!.dtS === frameDt(i)) && worst === 0,
      `${n.held} held, ${n.sent} sent, at most ${run.mostUnanswered} unanswered, largest difference ${worst}`
    );
  }

  // Busy for 13 frames (217 ms, about the longest seen in Chrome) every 3 s; it then catches up during a frame
  const window = (f: number): Busy => {
    const k = f % 180;
    return f < 60 ? 'keeps up' : k >= 100 && k < 113 ? 'busy' : k === 113 ? 'catches up mid-frame' : 'keeps up';
  };
  // One press of each kind on frames the page holds back, and an Overtake press two frames apart in one window
  const pressAt = (f: number): Partial<ControlInputs> => {
    const k = f % 180;
    if (f < 180 || f >= 180 * 3) return {};
    return k === 105 ? { overtake: true } : k === 107 ? { selectGear: 1 } : k === 108 && f < 360 ? { shiftUp: true } : k === 110 && f >= 360 ? { overtake: true } : {};
  };
  const runs = PATHS.map((path) => ({ path, run: busyRun(path, BUSY_FRAMES, window, pressAt) }));
  for (const { path, run } of runs) {
    const n = run.counts;
    const folded = run.sent.filter((f) => f.frame!.folded);
    // Held while more than two were unanswered and only then, never more than three in flight
    check(
      `${path}: a busy worker: frames held back while more than two are unanswered, and only then`,
      n.held > 0 && folded.length > 0 && run.heldEarly === 0 && run.sentBehind === 0 && run.mostUnanswered <= 3 &&
        n.sent + n.held === BUSY_FRAMES && n.answered === n.sent,
      `${n.held} frame(s) held in ${folded.length} folded frame(s), ${n.sent} sent, at most ${run.mostUnanswered} unanswered, ` +
        `${run.heldEarly} held early, ${run.sentBehind} sent behind`
    );
    const { page, samples } = replayFrames(run.sent);
    const worst = worstDifference(poseOf(run.sim), poseOf(page));
    check(
      `${path}: the worker's car is a page car stepped by the frames sent, to the bit, and none of the time is lost`,
      worst === 0 && Math.abs(simTimeS(run.sim) - run.frameTime) < SIM_TICK_S && Math.abs(simTimeS(page) - simTimeS(run.sim)) === 0,
      `largest difference ${worst}, ${simTimeS(run.sim).toFixed(3)} s simulated of ${run.frameTime.toFixed(3)} s of frames`
    );
    const presses = [...PRESS_KEYS, 'selectGear'];
    check(
      `${path}: every press on a frame held back is seen on one step, none lost, none doubled`,
      presses.every((k) => (run.seen[k] ?? 0) === (run.pressed[k] ?? 0)) && (run.pressed.overtake ?? 0) >= 2 && (run.pressed.selectGear ?? 0) >= 2,
      presses.filter((k) => run.pressed[k]).map((k) => `${k} ${run.seen[k] ?? 0}/${run.pressed[k]}`).join(', ')
    );
    // (a step keeps its newest samples, as the page's own car does on a long frame: the bridge plays the newest it has)
    check(
      `${path}: the force's samples all reach the page and the bridge, those of the frames held back included`,
      run.w.samples === samples && run.pageSamples === run.w.samples && run.bridgeSamples === run.w.samples,
      `${run.w.samples} samples, a page car stepped so ${samples}, page ${run.pageSamples}, bridge ${run.bridgeSamples}`
    );
    check(
      `${path}: a folded frame's force is worked out over the frame times of all it carries`,
      run.foldedDt.length === folded.length &&
        run.foldedDt.every((got, i) => got === run.w.foldedFfbDts[i] && got > 1.5 / 60) &&
        run.w.foldedFfbDts.length === folded.length,
      run.foldedDt.map((got) => (got * 1000).toFixed(1)).slice(0, 6).join(', ') + ' ms'
    );
  }
  const [messages, shared] = runs.map((r) => r.run);
  check(
    'the shared memory has the count first: no more frames held back than over messages',
    shared.counts.held > 0 && shared.counts.held < messages.counts.held,
    `${shared.counts.held} held sharing memory, ${messages.counts.held} over messages`
  );

  // A worker busy past the page's longest frame (0.4 s): the frames held back go on once their time reaches it, and the
  // worker steps a frame longer than the car takes at once in parts, none of its time lost
  for (const path of PATHS) {
    const long = (f: number): Busy => (f >= 60 && f < 84 ? 'busy' : 'keeps up');
    const run = busyRun(path, 180, long);
    const { page } = replayFrames(run.sent);
    const longest = Math.max(...run.sent.map((f) => f.frame!.dtS));
    check(
      `${path}: held back past the longest frame: sent on, stepped in parts, no time lost`,
      longest > 0.25 && run.heldEarly === 0 && run.sentBehind > 0 && worstDifference(poseOf(run.sim), poseOf(page)) === 0 &&
        Math.abs(simTimeS(run.sim) - run.frameTime) < SIM_TICK_S,
      `longest frame sent ${(longest * 1000).toFixed(0)} ms, ${run.sentBehind} sent behind, ${simTimeS(run.sim).toFixed(3)} s simulated of ${run.frameTime.toFixed(3)} s`
    );
  }
}

console.log('\n== A late frame: the worker runs on, the force with it');
{
  const vehicle: VehicleModelId = 'f12026-car';
  bridge = new MockBridge();
  const r = rig(vehicle, true, true, null, workerSockets);
  bridge.clock = r.loop.wallNowMs;
  const client = workerClient(r);
  let nowMs = 1000;
  connect(client, nowMs);
  const sim = r.loop.runtime.simulatedCar!;
  // The same frames on the page: its car steps each late frame's whole time at once
  const page = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(page, true);
  const FRAME = 1 / 60;
  const STALL_S = 0.06;
  let pageTime = 0;
  let coasted = 0;
  let worstGapMs = 0;
  let worstGapOnTimeMs = 0;
  let lastAt = 0;
  bridge.received.length = 0;
  for (let f = 0; f < 60 * 6; f++) {
    // A 60 ms task on the page every second: that frame comes late
    const late = f % 60 === 45;
    const dt = FRAME + (late ? STALL_S : 0);
    // The worker's clock meanwhile, a wake every tick (sim-worker.ts)
    const due = r.loop.wallNowMs() + dt * 1000;
    while (r.loop.wallNowMs() + SIM_TICK_S * 1000 < due - 1e-9) {
      r.loop.advance(SIM_TICK_S);
      coasted += r.loop.runtime.coast(r.loop.wallNowMs());
    }
    r.loop.advance((due - r.loop.wallNowMs()) / 1000);
    nowMs += dt * 1000;
    const inputs = driver(r.car);
    const pads = padsFor(inputs);
    client.beforeStep(WHEEL, pads, nowMs, true, vehicle);
    r.car.step(dt, inputs);
    r.host.endFrame(true);
    client.update(r.car.telemetry, WHEEL, pads, nowMs, true, vehicle, r.host.lockstep && r.host.droveLastFrame);
    page.step(dt, inputs);
    pageTime += dt;
    for (const p of bridge.received.slice(-50)) {
      if (p.atMs <= lastAt) continue;
      const gap = p.atMs - lastAt;
      if (lastAt > 0) {
        worstGapMs = Math.max(worstGapMs, gap);
        if (!late) worstGapOnTimeMs = Math.max(worstGapOnTimeMs, gap);
      }
      lastAt = p.atMs;
    }
  }
  const simTimeS = (sim as unknown as { simTimeMs: number }).simTimeMs / 1000;
  const pageSimS = (page as unknown as { simTimeMs: number }).simTimeMs / 1000;
  check(
    'a 60 ms stall a second: the worker runs the car on by its own clock meanwhile',
    coasted > 0,
    `${coasted} ticks (${((coasted * SIM_TICK_S * 1000) / 6).toFixed(0)} ms a stall)`
  );
  check(
    'and the force reaches the bridge throughout: no gap longer than a late frame is allowed',
    worstGapMs <= FRAME * 1000 * 1.5 + 4 + SIM_TICK_S * 1000 + 1e-6 && worstGapOnTimeMs <= FRAME * 1000 + 1e-6,
    `longest gap ${worstGapMs.toFixed(1)} ms (on the page's own socket: ${(FRAME * 1000 + STALL_S * 1000).toFixed(1)} ms)`
  );
  check(
    "the late frame steps only what is left of its time: the car's clock is the page's",
    Math.abs(simTimeS - pageSimS) < 0.0021 && Math.abs(pageSimS - pageTime) < 0.0021,
    `${simTimeS.toFixed(3)} s against ${pageSimS.toFixed(3)} s on the page (${pageTime.toFixed(3)} s of frames)`
  );
  check('and in lockstep again once the frames are on time', r.loop.runtime.inLockstep && sim.sMeters > 0, `${(sim.vxMs * 3.6).toFixed(0)} km/h`);
  // A pause: the page's stop holds the force at zero and the worker still (no running on)
  const before = bridge.received.length;
  client.stop();
  r.host.endFrame(true);
  r.loop.advance(0.2);
  const ran = r.loop.runtime.coast(r.loop.wallNowMs());
  const after = bridge.packets().slice(before);
  const afterParsed = after.map((p) => JSON.parse(p) as { t?: string; f?: number; k?: number; a?: number });
  check(
    'a pause: the bridge gets a zero cutoff and zero force, and the worker does not run the car on',
    ran === 0 &&
      afterParsed.some((p) => p.t === 'z') &&
      afterParsed.some((p) => p.t === 'f' && p.f === 0 && p.k === 0 && p.a === 0) &&
      afterParsed.every((p) => p.t === 'z' || (p.t === 'f' && p.f === 0 && p.k === 0 && p.a === 0)),
    `${after.length} packet(s) after the stop`
  );
  client.dispose();
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== The bridge connection');
{
  const vehicle: VehicleModelId = 'f12026-car';
  const drive = (r: Rig, client: WheelFfbClient, frames: number, at: { nowMs: number }) => {
    for (let f = 0; f < frames; f++) {
      at.nowMs += 1000 / 60;
      const inputs = { ...BASE, throttle: 0.6, analogSteer: rim(0.02), steerRim: true };
      client.beforeStep(WHEEL, padsFor(inputs), at.nowMs, true, vehicle);
      frame(r, 1 / 60, inputs);
      client.update(r.car.telemetry, WHEEL, padsFor(inputs), at.nowMs, true, vehicle, r.host.lockstep && r.host.droveLastFrame);
      bridge.settle();
    }
  };
  const isPacket = (m: string) => {
    const o = JSON.parse(m) as { t?: string };
    return o.t === 'f' || o.t === 'z' || o.t === 'tel' || o.t === 'test';
  };

  // The browser lets the page reach the bridge but not the worker: the page keeps its socket, and sends the worker's force
  bridge = new MockBridge();
  bridge.refuse = 'worker';
  {
    const r = rig(vehicle, true, true, null, workerSockets);
    const client = workerClient(r);
    const at = { nowMs: performance.now() };
    connect(client, at.nowMs);
    bridge.received.length = 0;
    drive(r, client, 120, at);
    const pageOpen = bridge.current?.side === 'page' && bridge.current.readyState === 1;
    check(
      'a worker the browser keeps off the bridge: the page keeps the socket and sends the worker\'s force',
      pageOpen && client.status.connection === 'connected' && bridge.received.length >= 120 && bridge.received.every((p) => p.side === 'page') && bridge.packets().every(isPacket),
      `${bridge.received.length} packets from the page, ${bridge.sockets.filter((s) => s.side === 'worker').length} worker attempt(s)`
    );
    client.dispose();
  }

  // A worker with no WebSocket at all: the same, at once
  bridge = new MockBridge();
  {
    const r = rig(vehicle, true, true, null, null);
    const client = workerClient(r);
    const at = { nowMs: performance.now() };
    connect(client, at.nowMs);
    bridge.received.length = 0;
    drive(r, client, 30, at);
    check(
      'a worker with no WebSocket: the page keeps the socket and sends the worker\'s force',
      bridge.current?.side === 'page' && client.status.connection === 'connected' && bridge.received.length >= 30 && bridge.received.every((p) => p.side === 'page'),
      `${bridge.received.length} packets from the page`
    );
    client.dispose();
  }

  // Another tab takes the bridge from the worker: "replaced", and nobody takes it back
  bridge = new MockBridge();
  {
    const r = rig(vehicle, true, true, null, workerSockets);
    const client = workerClient(r);
    const at = { nowMs: performance.now() };
    connect(client, at.nowMs);
    drive(r, client, 30, at);
    const tab = bridge.sockets.length;
    bridge.intruder();
    const intruder = bridge.current;
    drive(r, client, 600, at);
    check(
      'another tab takes the bridge: "replaced", and neither the page nor the worker takes it back',
      client.status.connection === 'replaced' && bridge.current === intruder && bridge.sockets.length === tab + 1 && bridge.replacedSent === 1,
      `${bridge.sockets.length - tab - 1} new attempts in 10 s`
    );
    // Force feedback off and on again: the page reaches the bridge and hands it over once more
    client.update({} as never, { ...WHEEL, ffbEnabled: false }, [], at.nowMs, false);
    connect(client, at.nowMs);
    check('force feedback off and on: the bridge is the worker\'s again', bridge.current?.side === 'worker' && client.status.connection === 'connected');
    client.dispose();
  }

  // The bridge quits while the worker holds it: the page looks for it again on its usual round, and hands it over
  bridge = new MockBridge();
  {
    const r = rig(vehicle, true, true, null, workerSockets);
    const client = workerClient(r);
    const at = { nowMs: performance.now() };
    connect(client, at.nowMs);
    drive(r, client, 30, at);
    bridge.quit();
    const n = bridge.sockets.length;
    drive(r, client, 60, at);
    const waited = bridge.sockets.length === n && client.status.connection === 'unreachable';
    at.nowMs = performance.now() + 5000;
    drive(r, client, 3, at);
    check(
      'the bridge quits: the page tries again after its usual 5 s, and the worker takes the socket again',
      waited && bridge.current?.side === 'worker' && client.status.connection === 'connected',
      `${bridge.sockets.length - n} new socket(s)`
    );
    // The direction test and telemetry out go by the socket that is open
    bridge.received.length = 0;
    client.test(false);
    client.sendTelemetry(9996, { speed: 1 });
    check(
      'the direction test and telemetry out go by the worker\'s socket',
      bridge.received.length === 2 && bridge.received.every((p) => p.side === 'worker') && JSON.parse(bridge.received[0].msg).t === 'test' && JSON.parse(bridge.received[1].msg).t === 'tel'
    );
    // The session ends: the worker lets go of the socket
    client.dispose();
    client.attachWorker(null);
    check('the session ends: the worker lets go of the bridge', bridge.sockets.every((s) => s.readyState === 3), client.status.connection);
  }

  // The bridges' messages: only the ones the page has always sent (old relays take them as they are)
  check('the worker sends the bridge only the messages the page always has', bridge.packets().every(isPacket));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll wheel-in-the-worker checks passed.');
