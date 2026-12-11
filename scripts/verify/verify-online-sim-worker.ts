/**
 * Online with the car in the simulation worker (drive-session.ts `onlineTail`, online-contacts.ts, sim-runtime.ts in
 * lockstep): a private room race headless, host and guest in one process (scripts/lib/room-race-harness.ts), each
 * side's frame stepped in the order drive-session.ts steps an online one, its car on the page or behind the worker's
 * messages, whose states reach the page only at the start of the next frame, as a worker's do.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-online-sim-worker.ts
 *
 * 1. The same driver (a pad's controls, a wheel's) and the same recorded stream of the other cars as drawn give the
 *    same car to the bit, the same contacts and the same race (lap clock, the host's AI cars, race control's calls,
 *    the results) with the car on the page or in the worker: on the host with its AI cars, and on a guest, whether
 *    the page shares memory with the worker (`sim-shared.ts`: the desktop app) or only sends it messages. A car on the
 *    worker's own clock (a pad's in practice) does not: the measure of why online runs in lockstep.
 * 2. A stalled page (60 ms every second): the worker runs the car on, its force feedback with it, the late frame's
 *    work judges nothing on a car that ran past it, and the room stays in sync.
 * 3. Old and new together: a worker's client and a page's client race each other over the unchanged wire.
 * 4. A state that comes late (the worker's message after the page's next frame began, as on a busy worker or with
 *    frames faster than its step): the frame's work judges no contact on a car from before it, and the lap clock takes
 *    each state at its own time, as a clock fed on time with the worker's car does.
 * 5. A worker that falls behind (busy for 10 frames every 2 s): the page holds frames back and sends their time with
 *    the next; a held frame's work has no state of its own and judges no contact, the force's samples all arrive, the
 *    race ends the same on both sides, and the same over messages as sharing memory.
 *
 * Each client draws its own random numbers, as each browser does (ids, the lights' hold, damage): here each side's
 * frame, each piece of its work after the step and the link have their own seeded stream, so the order the two
 * sides' work runs in (a frame later, with the worker) does not change what either draws.
 */
import { carById, carOvertakingRules, type CarId } from '../../src/lib/cars/car-registry';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import type { RaceStartInfo } from '../../src/lib/net/wire';
import { LocalContactSafety, type LocalSafetyState } from '../../src/lib/sim/mp-contact';
import type { InterpolatedPeerState } from '../../src/lib/sim/multiplayer-sync';
import { HeldContacts, touchOtherPlayers } from '../../src/lib/sim/online-contacts';
import { PlayerDamageFeed } from '../../src/lib/sim/player-damage';
import { LapClock, placePeersWhereDrawn } from '../../src/lib/sim/race-session';
import { createSimHost, type SimHost, type SimTransport } from '../../src/lib/sim/runtime/sim-host';
import { commandTransfer, eventTransfer, SIM_TICK_S, type SimCommand, type SimEvent } from '../../src/lib/sim/runtime/sim-protocol';
import { SimRuntime } from '../../src/lib/sim/runtime/sim-runtime';
import { createSharedWords } from '../../src/lib/sim/runtime/sim-shared';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { peerWakeEmitters } from '../../src/lib/sim/track-environment';
import type { BuiltTrackData } from '../../src/lib/track-data';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';
import { FRAME_S, loadCircuit, packetOf, RoomRaceHarness, type RoomRaceOptions, type Side } from '../lib/room-race-harness';
import { skipSuite } from '../lib/hosted-files';
import * as THREE from 'three';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

// A short circuit: a lap in under a minute, so the race runs to its flag and results
const TRACK = 'sachsenring_short';
const circuit = loadCircuit(TRACK);
if (!circuit) {
  skipSuite(`${TRACK} is hosted on librecorsa.org and not in this copy (npm run fetch-dev-content fetches it)`);
}
const { track, root } = circuit;
const VEHICLE: VehicleModelId = 'lc26';
// The first car made draws random numbers for tables every later one shares: made here, so every run draws alike
vehicleModelSpec(VEHICLE).createSim(track, root);

// ---- Each client's own random numbers -----------------------------------------------------------------------------
/** A seeded stream (mulberry32) for `keys` */
function randomOf(...keys: number[]): () => number {
  let h = 2166136261;
  for (const k of keys) {
    h = Math.imul(h ^ (k >>> 0), 16777619);
    h ^= h >>> 13;
  }
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let random = randomOf(1);
// (what keeps `Math.random` itself, a race's damage or the AI field, draws from the stream in use when it draws)
Math.random = () => random();
const withRandom = <T>(stream: () => number, fn: () => T): T => {
  const before = random;
  random = stream;
  try {
    return fn();
  } finally {
    random = before;
  }
};
/** The streams' keys: the link, each side's frame, the time between frames, each piece of work after a step */
const LINK = 1;
const FRAME = 2;
const BETWEEN = 3;
const AFTER_STEP = 10;

// ---- The worker behind its messages --------------------------------------------------------------------------------
/**
 * A `SimRuntime` as the worker runs it: a command reaches it at once (a lockstep frame's controls step the car as they
 * come), its events reach the page only when `deliver` is called (at the start of the next frame: a worker's messages
 * wait for the page's frame to end). Its own clock (`wakeTo`) runs the car on while the page is stalled. `shared`: the
 * page shares memory with it, as an isolated page does with the worker. Busy (`setBusy`), it handles nothing: the
 * page's commands wait for it
 */
class QueuedWorker {
  wallMs = 0;
  readonly runtime: SimRuntime;
  readonly transport: SimTransport;
  private readonly listeners = new Set<(event: SimEvent) => void>();
  private queue: SimEvent[] = [];
  /** The page's commands waiting while the worker is busy */
  private waiting: SimCommand[] | null = null;
  /** States delivered, and force feedback samples in them */
  states = 0;
  ffbSamples = 0;

  constructor(shared = false) {
    this.runtime = new SimRuntime((event) => {
      if (event.type === 'state' && event.wallMs === 0) event.wallMs = this.wallMs;
      const transfer = eventTransfer(event);
      this.queue.push(transfer ? structuredClone(event, { transfer }) : structuredClone(event));
    }, null);
    const words = shared ? createSharedWords(true) : null;
    if (words) this.runtime.handle(structuredClone({ type: 'shared', words } satisfies SimCommand));
    this.transport = {
      shared: words,
      post: (command) => {
        const transfer = commandTransfer(command);
        const copy = transfer ? structuredClone(command, { transfer }) : structuredClone(command);
        if (this.waiting) this.waiting.push(copy);
        else this.runtime.handle(copy);
      },
      listen: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      dispose: () => this.listeners.clear(),
    };
  }

  /**
   * The worker's messages since the last frame reach the page; returns how many. `holdNewest`: its newest state (and
   * what came after it) is still on its way, as when the worker's message comes after the page's next frame began
   */
  deliver(holdNewest = false): number {
    let events = this.queue;
    this.queue = [];
    if (holdNewest) {
      let newest = -1;
      events.forEach((event, i) => {
        if (event.type === 'state') newest = i;
      });
      if (newest >= 0) {
        this.queue = events.slice(newest);
        events = events.slice(0, newest);
      }
    }
    for (const event of events) {
      if (event.type === 'state') {
        this.states++;
        this.ffbSamples += event.ffb.length;
      }
      for (const listener of this.listeners) listener(event);
    }
    return events.length;
  }

  /** Busy, or no longer: what waited is handled at once */
  setBusy(on: boolean): void {
    if (on) {
      this.waiting ??= [];
      return;
    }
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting) for (const command of waiting) this.runtime.handle(command);
  }

  /** The worker's timer to `toMs` (a wake every 4 ms, as sim-worker.ts): the car runs on in lockstep. Returns the ticks */
  wakeTo(toMs: number): number {
    let ticks = 0;
    for (let t = this.wallMs + SIM_TICK_S * 1000; t <= toMs; t += SIM_TICK_S * 1000) {
      this.wallMs = t;
      ticks += this.runtime.coast(t);
    }
    this.wallMs = toMs;
    return ticks;
  }
}

// ---- The drivers ---------------------------------------------------------------------------------------------------
const L = track.totalLengthM;
const sampleAt = (t: BuiltTrackData, s: number) => t.samples[Math.floor(((((s % L) + L) % L) / L) * t.samples.length) % t.samples.length];
const _fwd = new THREE.Vector3();
const BASE: ControlInputs = { throttle: 0, brake: 0, steerLeft: 0, steerRight: 0, manualOverride: false, toggleXMode: false, shiftUp: false, shiftDown: false, clutchBound: true };
/** A wheel's rim as the game reads it: 16-bit steps */
const rim = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767;
type Device = 'pad' | 'wheel';
/**
 * A driver who drives the line at `pace` of the circuit's speed, blind to traffic (a faster one runs into the cars it
 * catches): a wheel's rim straight to the rack, or a pad's stick through the car's own pad steering. Overtake presses
 * now and then (the room's race control answers for them)
 */
function driverOf(device: Device, pace: number): (car: SimulatorCar, frame: number) => ControlInputs {
  return (c, frame) => {
    const v = Math.max(5, c.vxMs);
    const s = c.sMeters;
    const look = sampleAt(track, s + 6 + v * 0.35);
    const target = look.racingLinePos ?? look.position;
    const p = c.worldPosition;
    _fwd.set(0, 0, 1).applyQuaternion(c.worldQuaternion);
    let err = Math.atan2(target.x - p.x, target.z - p.z) - Math.atan2(_fwd.x, _fwd.z);
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    let limit = Infinity;
    for (let d = 0; d < 160; d += 8) limit = Math.min(limit, sampleAt(track, s + d).brakeLimitKmh ?? sampleAt(track, s + d).optimalSpeedKmh);
    const errKmh = Math.min(limit, sampleAt(track, s).optimalSpeedKmh) * pace - v * 3.6;
    const steer = -err * 2.2;
    return {
      ...BASE,
      ...(device === 'wheel' ? { analogSteer: rim(steer), steerRim: true } : { analogSteer: Math.max(-1, Math.min(1, steer)) }),
      throttle: Math.max(0, Math.min(1, errKmh / 15)),
      brake: Math.max(0, Math.min(1, -errKmh / 25)),
      overtake: frame % 400 === 200,
    };
  };
}

/** The page's frame times: 60 Hz with a little jitter, a slow frame now and then and a hitch every few seconds */
const frameDt = (f: number) => (f % 293 === 140 ? 0.071 : f % 61 === 30 ? 0.034 : 1 / 60 + (((f * 7919) % 13) - 6) * 0.0004);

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
  car.sMeters,
  car.telemetry.rpm,
  car.telemetry.gear,
  car.telemetry.currentLapTimeMs,
  car.telemetry.lapCount,
  ...car.wheels.map((w) => w.spinVel),
];
const worstDifference = (a: readonly number[], b: readonly number[]) =>
  a.length !== b.length ? Infinity : a.reduce((worst, v, i) => Math.max(worst, Number.isNaN(v) && Number.isNaN(b[i]) ? 0 : Math.abs(v - b[i])), 0);

/** The other cars as drawn for a frame, kept as they are (drive-session.ts `keepPeers`) */
const keepPeers = (peers: readonly InterpolatedPeerState[]): InterpolatedPeerState[] =>
  peers.map((p) => ({
    ...p,
    position: p.position.clone(),
    quaternion: p.quaternion.clone(),
    linearVelocity: p.linearVelocity.clone(),
    wheelRPMs: [...p.wheelRPMs] as InterpolatedPeerState['wheelRPMs'],
    ...(p.race ? { race: { ...p.race } } : {}),
  }));

// ---- A room race stepped as drive-session.ts steps it ---------------------------------------------------------------
/** Where a side's car runs: on the page; in the worker in lockstep (online); in the worker on its own clock */
type Mode = 'page' | 'worker' | 'tick';
interface SideSpec {
  mode: Mode;
  device: Device;
  pace: number;
  /** Record the other cars as drawn each frame (`recorded`) */
  record?: boolean;
  /** Draw these instead of the room's (a recorded stream) */
  replay?: Map<number, InterpolatedPeerState[]>;
  /** The page shares memory with the worker (an isolated page) */
  shared?: boolean;
}
/** What a side did, frame by frame */
interface SideRun {
  spec: SideSpec;
  worker: QueuedWorker | null;
  simHost: SimHost | null;
  drive: (car: SimulatorCar, frame: number) => ControlInputs;
  held: HeldContacts;
  /** The last frame's work after its step, waiting for the worker's state of it (drive-session.ts `onlineTail`) */
  tail: (() => void)[];
  tailCar: SimulatorCar | null;
  safety: LocalContactSafety;
  safe: LocalSafetyState;
  damageFeed: PlayerDamageFeed;
  latestPeers: readonly InterpolatedPeerState[];
  roomAiDrawn: InterpolatedPeerState[];
  reportedAt: Map<string, number>;
  recorded: Map<number, InterpolatedPeerState[]>;
  /** The car after each step: [frame, ...pose] */
  poses: number[][];
  /** Contacts with the other players' cars: `frame peer closing` */
  contacts: string[];
  /** Contact pushes given the car before each step (players' and AI cars' together) */
  pushes: number[];
  /** The lap clock after each update: `frame dist laps finish` */
  laps: string[];
  /** The host's AI cars after each of its frames: [frame, ...poses] */
  ai: number[][];
  /** Frames whose work skipped contact: the worker's state was from past the frame, or from before it */
  away: number[];
  /** Frames whose work had a state from before the frame: the frame's own was not here yet */
  behind: number[];
  /** The car's lap clock as a car on the page has it: the worker's car fed right after each step, at the frame's time */
  onTime: LapClock | null;
  /** The frames whose step completed a lap by `onTime` */
  onTimeLaps: number[];
  /** The car's force feedback samples each frame it was stepped (the worker's, as the page gets them) */
  ffb: Map<number, number>;
  /** Lockstep frames held back while the worker was behind (`remote-car.ts`) */
  heldBack: number[];
  /**
   * Force feedback samples the page's steps took; those delivered on a frame the page drew its own car (a takeover's,
   * or the grid's), not for it to take; and those delivered by the last frame (the ones after it reach no step)
   */
  ffbTaken: number;
  ffbNotForPage: number;
  ffbByLastFrame: number;
}

const UNSYNCED = { phase: 'countdown' as const, lightsOn: 0, countdownS: 0, raceTimeS: 0 };
const TAIL_STATE_AHEAD_MAX_MS = 2;

class SessionRoomRace extends RoomRaceHarness {
  frameNo = 0;
  private dtS = FRAME_S;
  readonly runs = new Map<Side, SideRun>();
  /** A page stall: every `everyFrames` frames, the page does nothing for `ms` before the frame (the worker's clock runs) */
  stall: { everyFrames: number; ms: number } | null = null;
  /** The frames that came late after a stall, and the ticks the worker ran meanwhile */
  readonly stalled: number[] = [];
  coastTicks = 0;
  /**
   * Frames whose worker state comes late: after the page's next frame began, so that frame's start has the states
   * before it only (two in a row: the second frame's work gets the first's state, new to it but from before it)
   */
  late: ((frameNo: number, run: SideRun) => boolean) | null = null;
  /**
   * Frames through which a side's worker is busy: the page's commands wait for it, and it handles them before the
   * first frame it is not (its states of them there at that frame's start)
   */
  busy: ((frameNo: number, run: SideRun) => boolean) | null = null;

  constructor(opts: RoomRaceOptions, specs: { host: SideSpec; guest?: SideSpec }) {
    super(track, root, opts);
    for (const [s, spec] of [
      [this.host, specs.host],
      [this.guest, specs.guest],
    ] as const) {
      if (!s || !spec) continue;
      const twin = vehicleModelSpec(VEHICLE).createSim(track, root);
      let car: SimulatorCar = twin;
      let worker: QueuedWorker | null = null;
      let simHost: SimHost | null = null;
      if (spec.mode !== 'page') {
        const w = new QueuedWorker(spec.shared);
        worker = w;
        simHost = createSimHost(w.transport, () => w.wallMs);
        simHost.lockstep = spec.mode === 'worker';
        car = simHost.adopt(twin, VEHICLE, root);
      }
      // createCar, shortened: the car's overtaking aids, and race control for them from the room race
      const rules = carOvertakingRules(carById(VEHICLE as CarId));
      if (rules !== undefined) car.setOvertakingRules?.(rules);
      if (car.overtakingRules) {
        const self = car;
        car.raceControl = {
          get racing() {
            return s.race?.raceRulesActive ?? false;
          },
          earnedAtDetection: () => s.race?.detectionEarnedFor(self) ?? true,
          get aidsLocked() {
            return false;
          },
        };
      }
      car.aiAutopilot = false;
      car.assistPreset = 'semi_pro';
      car.gamepadAssistEnabled = spec.device === 'pad';
      car.autoGearbox = true;
      car.aeroPreset = 'balanced';
      car.tireCompound = 'medium';
      car.resetToStartGrid(false);
      if (worker && simHost) {
        // The worker takes the car over before it moves
        worker.deliver();
        simHost.endFrame(true);
      }
      s.car = car;
      const safety = new LocalContactSafety();
      safety.armSpawnProtection(this.nowMs);
      this.runs.set(s, {
        spec,
        worker,
        simHost,
        drive: driverOf(spec.device, spec.pace),
        held: new HeldContacts(),
        tail: [],
        tailCar: null,
        safety,
        safe: { ghost: false, reason: null },
        damageFeed: new PlayerDamageFeed(),
        latestPeers: [],
        roomAiDrawn: [],
        reportedAt: new Map(),
        recorded: new Map(),
        poses: [],
        contacts: [],
        pushes: [],
        laps: [],
        ai: [],
        away: [],
        behind: [],
        onTime: null,
        onTimeLaps: [],
        ffb: new Map(),
        heldBack: [],
        ffbTaken: 0,
        ffbNotForPage: 0,
        ffbByLastFrame: 0,
      });
    }
  }

  run(s: Side): SideRun {
    return this.runs.get(s)!;
  }

  /** startMpRace, headless: the driver keeps the car (not its autopilot) */
  protected startSide(s: Side, start: RaceStartInfo): void {
    super.startSide(s, start);
    s.car.aiAutopilot = false;
    this.runs.get(s)?.safety.armSpawnProtection(this.nowMs);
  }

  /** One frame: its own time (60 Hz with jitter, a stall now and then), the link, then each side's frame */
  step(): void {
    const f = ++this.frameNo;
    let dtS = frameDt(f);
    if (this.stall && f % this.stall.everyFrames === 0) {
      // The page busy before this frame: the worker's clock runs its cars on meanwhile
      this.stalled.push(f);
      for (const r of this.runs.values()) if (r.worker) this.coastTicks += r.worker.wakeTo(this.nowMs + this.stall.ms);
      dtS += this.stall.ms / 1000;
    }
    this.dtS = dtS;
    this.nowMs += dtS * 1000;
    random = randomOf(RUN_SEED, f, LINK);
    if (!this.hostGone) this.link.pump();
    withRandom(randomOf(RUN_SEED, f, FRAME, 0), () => this.frameOf(this.host));
    if (this.guest) withRandom(randomOf(RUN_SEED, f, FRAME, 1), () => this.frameOf(this.guest!));
    random = randomOf(RUN_SEED, f, BETWEEN);
  }

  /**
   * The worker's messages since the last frame (its state of the last frame's step, unless late), then the work the
   * last frame left for that state. `last`: after the run, everything the worker sent is in
   */
  runTail(s: Side, last = false): void {
    const r = this.run(s);
    r.worker?.deliver(!last && (this.late?.(this.frameNo - 1, r) ?? false));
    if (r.tail.length === 0) return;
    const blocks = r.tail;
    const of = r.tailCar;
    r.tail = [];
    r.tailCar = null;
    if (of === s.car) for (const block of blocks) block();
  }

  /** drive-session.ts's frame of an online session, the parts a room race needs, in its order */
  protected frameOf(s: Side): void {
    const r = this.run(s);
    const mp = s.mp;
    if (this.busy) r.worker?.setBusy(this.busy(this.frameNo, r));
    const ffbBefore = r.worker?.ffbSamples ?? 0;
    // The worker's messages since the last frame, then the last frame's work after its step (`runOnlineTail`)
    this.runTail(s);
    const ffbDelivered = (r.worker?.ffbSamples ?? 0) - ffbBefore;
    const nowMs = this.nowMs;
    const race = s.race;
    const frame = race ? (mp.clockSynced ? race.frame(mp.hostNowMs(nowMs)) : UNSYNCED) : null;
    s.frame = frame;
    const racing = frame?.phase === 'racing';
    const isHost = s === this.host;
    const roomAi = isHost
      ? this.roomAi.sync(race, frame, { mp, track, car: r.held.of(s.car), environment: s.env, trackRoot: root, trackId: this.opts.trackId, inPitlane: this.inPit })
      : null;
    const dtS = isHost && this.hostDtS !== null ? this.hostDtS : this.dtS;
    // The road under the cars, from where they are now (the car as the last step left it, no push yet)
    s.env.update(dtS, roomAi ? [s.car, ...roomAi.sims()] : [s.car], s.remoteWake);
    const stepped = !race || racing;
    if (r.simHost) {
      r.simHost.lockstep = r.spec.mode === 'worker';
      const rulesOn = race !== null && race.raceRulesActive;
      r.simHost.raceControl = race && s.car.overtakingRules ? { racing: rulesOn, earned: rulesOn && race.detectionEarnedFor(s.car), aidsLocked: false } : null;
    }
    const inputs = r.drive(s.car, this.frameNo);
    r.pushes.push(r.held.held);
    r.held.release(s.car);
    if (r.worker) r.worker.wallMs = nowMs;
    const workerCar = r.worker?.runtime.simulatedCar ?? null;
    if (r.spec.mode === 'worker' && race && racing && workerCar && !r.onTime) {
      r.onTime = new LapClock(track.totalLengthM);
      r.onTime.reset(workerCar.sMeters);
    }
    if (stepped) {
      const heldBefore = r.simHost?.lockstepFrames.held ?? 0;
      s.car.step(dtS, inputs);
      if ((r.simHost?.lockstepFrames.held ?? 0) > heldBefore) r.heldBack.push(this.frameNo);
      // A pad's car on the worker's own clock: its ticks run as the frame's time passes there
      if (r.spec.mode === 'tick') r.worker!.runtime.advance(dtS);
      r.ffb.set(this.frameNo, s.car.telemetry.ffbSubframeSamples?.length ?? 0);
      r.ffbTaken += s.car.telemetry.ffbSubframeSamples?.length ?? 0;
    }
    r.simHost?.endFrame(true);
    if (!stepped || !r.simHost?.droveLastFrame) r.ffbNotForPage += ffbDelivered;
    if (stepped) r.poses.push([this.frameNo, ...poseOf(r.worker ? r.worker.runtime.simulatedCar! : s.car)]);
    if (r.onTime && workerCar && race && frame && racing) {
      const laps = r.onTime.lapsDone;
      r.onTime.update(workerCar.sMeters, frame.raceTimeS, race.start.laps, race.flagOut);
      if (r.onTime.lapsDone > laps) r.onTimeLaps.push(this.frameNo);
    }

    // ---- After the step: now, or with the worker driving, at the start of the next frame on its state of this step
    const frameNo = this.frameNo;
    const tailLater = r.simHost !== null && r.simHost.droveLastFrame;
    if (tailLater) r.tailCar = s.car;
    let piece = 0;
    const sideKey = isHost ? 0 : 1;
    const afterStep = (block: () => void) => {
      const stream = randomOf(RUN_SEED, frameNo, AFTER_STEP + piece++, sideKey);
      const work = () => withRandom(stream, block);
      if (tailLater) r.tail.push(work);
      else work();
    };
    const tailWallMs = nowMs;
    const aheadMs = () => {
      if (!tailLater || !r.simHost) return 0;
      const at = r.simHost.stateWallMs;
      return at === null ? Infinity : at - tailWallMs;
    };
    if (race && frame && racing) {
      afterStep(() => {
        const a = aheadMs();
        const raceTimeS = Number.isFinite(a) ? frame.raceTimeS + a / 1000 : frame.raceTimeS;
        race.lapClock.update(s.car.sMeters, raceTimeS, race.start.laps, race.flagOut);
        const c = race.lapClock;
        r.laps.push(`${frameNo} ${c.distM} ${c.lapsDone} ${c.lastLapMs} ${c.finishTimeS}`);
      });
    }
    afterStep(() => {
      if (race && frame) race.status(frame, s.car.vxMs);
    });
    afterStep(() => {
      const pos = s.car.worldPosition;
      let nearest = Infinity;
      for (const p of r.latestPeers) {
        if (p.isAiPeer) continue;
        nearest = Math.min(nearest, Math.hypot(p.position.x - pos.x, p.position.z - pos.z));
      }
      r.safe = r.safety.update({
        nowMs,
        dtS,
        paused: false,
        inMenu: false,
        inPitlane: this.inPit(pos.x, pos.z, pos.y),
        speedMs: s.car.telemetry.speedKmh / 3.6,
        hasInput: Math.abs(s.car.steerAngleNorm) > 0.05 || s.car.telemetry.throttle > 0.05 || s.car.telemetry.brake > 0.05,
        gridHeld: frame !== null && frame.phase !== 'racing',
        nearestPeerDistM: nearest,
      });
    });

    const interpolated = mp.update(nowMs, packetOf(s.car, s, this.opts.vehicle, this.opts.trackId, race, r.safe.ghost));
    let same = interpolated.filter((p) => !p.bot || (race !== null && p.race?.id === race.start.id));
    if (r.spec.record) r.recorded.set(frameNo, keepPeers(same));
    if (r.spec.replay) same = keepPeers(r.spec.replay.get(frameNo) ?? []);
    placePeersWhereDrawn(same, track.projectWorldToTrack, track.totalLengthM);
    peerWakeEmitters(track, same, s.remoteWake);
    const hostMs = mp.hostNowMs(nowMs);
    const players = tailLater ? keepPeers(same) : same;
    const drawn = same.length;
    afterStep(() => {
      const car = s.car;
      const pos = car.worldPosition;
      const v = car.worldVelocity;
      const vel = v ? { x: v.x, y: v.y, z: v.z } : { x: 0, y: 0, z: 0 };
      const a = aheadMs();
      const away = a < 0 || a > TAIL_STATE_AHEAD_MAX_MS;
      if (away) r.away.push(frameNo);
      if (a < 0) r.behind.push(frameNo);
      if (race?.stewardHost && racing) {
        const q = car.worldQuaternion;
        race.stewardIngest(
          mp.localPeerId,
          {
            timestampMs: hostMs,
            pos: [pos.x, pos.y, pos.z],
            quat: [q.x, q.y, q.z, q.w],
            linVel: [vel.x, vel.y, vel.z],
            angVel: [0, car.yawRateRadS, 0],
            speedKmh: car.telemetry.speedKmh,
            brake: car.telemetry.brake,
            throttle: car.telemetry.throttle,
            trackS: car.sMeters,
            race: race.progress(),
            pit: this.inPit(pos.x, pos.z, pos.y),
            off: car.telemetry.offTrack,
          },
          hostMs
        );
        race.stewardTick(hostMs);
      }
      r.latestPeers = players;
      if (roomAi && race && frame) {
        r.roomAiDrawn = this.roomAi.frame({ dtS, hostMs, frame, race, players, hostPaused: false, hostSafetyGhost: r.safe.ghost || away }, nowMs, mp);
        players.push(...r.roomAiDrawn);
        r.ai.push([frameNo, ...roomAi.sims().flatMap(poseOf)]);
      }
      if (race && frame) race.ingestPeers(players, racing ? frame.raceTimeS : 0);
      const guardSelf = { x: pos.x, z: pos.z, vx: vel.x, vz: vel.z, brake: car.telemetry.brake };
      touchOtherPlayers(
        r.held.of(car),
        players,
        {
          dtS,
          driving: true,
          collisionMode: race ? race.start.collisions : 'on',
          localSafetyGhost: r.safe.ghost || away,
          race,
          frame,
          guard: race && racing ? race.guard : null,
          guardSelf,
          inPitlane: this.inPit,
        },
        vel,
        (p, closingMs) => {
          r.contacts.push(`${frameNo} ${p.peerId} ${closingMs}`);
          s.hits.set(p.peerId, (s.hits.get(p.peerId) ?? 0) + 1);
          if (!race || frame?.phase !== 'racing') return;
          if (race.damage && closingMs > 2) race.damage.registerImpact({ localX: 0, localZ: 2.0, speedMs: closingMs, source: 'car' });
          if (!race.start.rules?.stewards || p.race?.id !== race.start.id) return;
          if (hostMs - (r.reportedAt.get(p.peerId) ?? -Infinity) <= 1500) return;
          r.reportedAt.set(p.peerId, hostMs);
          if (race.stewardHost) race.stewardContact(mp.localPeerId, p.peerId, hostMs, closingMs, hostMs);
          else mp.sendContact({ type: 'contact', id: race.start.id, other: p.peerId, t: hostMs, closing: Math.round(closingMs * 100) / 100 });
        }
      );
      if (tailLater) for (let i = 0; i < drawn; i++) same[i].passThrough = players[i].passThrough;
      if (race && frame && race.damage && racing) r.damageFeed.update(race.damage, car);
    });
    if (tailLater && roomAi && race && frame) same.push(...r.roomAiDrawn);
    s.peers = same;
  }
}

// ---- Running a room race -------------------------------------------------------------------------------------------
const OPTS: RoomRaceOptions = { trackId: TRACK, vehicle: VEHICLE, aiDrivers: 3, laps: 1, collisions: 'on', stewards: true, damage: 'reduced', oneWayMs: 30 };
/** Racing frames run at most: the room's flag and results come well before */
const RACE_FRAMES = 6000;
/** Every run's seed: the same room, the same ids, the same lights */
const RUN_SEED = 4242;

interface Outcome {
  race: SessionRoomRace;
  host: SideRun;
  guest: SideRun;
  started: boolean;
  /** Results and race control's calls as each side has them */
  hostResult: string;
  guestResult: string;
  hostCalls: string;
  guestCalls: string;
  hostLap: string;
  guestLap: string;
  hostDamage: string;
  guestDamage: string;
}

/**
 * A room race from the lobby to its results (and 30 frames more for race control's last word), or to `totalFrames`
 * exactly: a replay runs as many frames as the race it replays
 */
function runRace(specs: { host: SideSpec; guest: SideSpec }, extra: (r: SessionRoomRace) => void = () => {}, totalFrames?: number): Outcome {
  random = randomOf(RUN_SEED);
  const race = new SessionRoomRace(OPTS, specs);
  extra(race);
  random = randomOf(RUN_SEED, 0, BETWEEN);
  const start = race.startRace(1000);
  if (totalFrames !== undefined) {
    while (race.frameNo < totalFrames) race.step();
  } else {
    // To the results, and both players' own flags (a lap time each)
    let racing = 0;
    const flagged = (s: Side) => s.race?.lapClock.finishTimeS != null;
    while (racing < RACE_FRAMES && !(race.host.result && race.guest?.result && flagged(race.host) && flagged(race.guest))) {
      race.step();
      if (race.host.frame?.phase === 'racing') racing++;
    }
    for (let i = 0; i < 30; i++) race.step();
  }
  // The last frame's work, as the next frame would run it (a busy worker done with what waited)
  for (const r of race.runs.values()) {
    r.ffbByLastFrame = r.worker?.ffbSamples ?? 0;
    r.worker?.setBusy(false);
  }
  race.runTail(race.host, true);
  race.runTail(race.guest!, true);
  // To the flag: after it a car runs on only until the results reach it (a frame later from a host whose work waits for
  // the worker's state), which is no part of its race
  const lapOf = (s: Side) => {
    const c = s.race?.lapClock;
    return c ? `${c.lapsDone} laps, last ${c.lastLapMs} ms, best ${c.bestLapMs} ms, finish ${c.finishTimeS} s` : '';
  };
  return {
    race,
    host: race.run(race.host),
    guest: race.run(race.guest!),
    started: start !== null,
    hostResult: JSON.stringify(race.host.result),
    guestResult: JSON.stringify(race.guest!.result),
    hostCalls: JSON.stringify(race.host.calls),
    guestCalls: JSON.stringify(race.guest!.calls),
    hostLap: lapOf(race.host),
    guestLap: lapOf(race.guest!),
    hostDamage: JSON.stringify(race.host.race?.damage?.snapshot?.() ?? null),
    guestDamage: JSON.stringify(race.guest!.race?.damage?.snapshot?.() ?? null),
  };
}

/** The first frame two runs' cars differ, and by how much at worst */
function compareTracks(a: readonly number[][], b: readonly number[][]): { worst: number; firstFrame: number | null; frames: number } {
  let worst = 0;
  let firstFrame: number | null = null;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i][0] !== b[i][0] ? Infinity : worstDifference(a[i], b[i]);
    if (d > 0 && firstFrame === null) firstFrame = a[i][0];
    worst = Math.max(worst, d);
  }
  if (a.length !== b.length) worst = Infinity;
  return { worst, firstFrame, frames: n };
}
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const sum = (xs: readonly number[]) => xs.reduce((t, x) => t + x, 0);

// ------------------------------------------------------------------------------------------------------------------
console.log('== The same driver and the same recorded room: the car on the page and in the worker, to the bit');

const t0 = performance.now();
for (const subject of ['host', 'guest'] as const) {
  for (const device of ['wheel', 'pad'] as const) {
    const other: Device = device === 'wheel' ? 'pad' : 'wheel';
    // The room as it raced, both cars on the page: every frame's drawn cars recorded on each side. The guest, behind
    // on the grid, is the faster driver: into the host's car from behind
    const subjectPace = subject === 'host' ? 0.8 : 0.92;
    const otherPace = subject === 'host' ? 0.92 : 0.8;
    const live = runRace({
      host: { mode: 'page', device: subject === 'host' ? device : other, pace: subject === 'host' ? subjectPace : otherPace, record: true },
      guest: { mode: 'page', device: subject === 'guest' ? device : other, pace: subject === 'guest' ? subjectPace : otherPace, record: true },
    });
    const replayOf = (mode: Mode, shared = false) =>
      runRace(
        {
          host: { mode: subject === 'host' ? mode : 'page', device: subject === 'host' ? device : other, pace: subject === 'host' ? subjectPace : otherPace, replay: live.host.recorded, shared },
          guest: { mode: subject === 'guest' ? mode : 'page', device: subject === 'guest' ? device : other, pace: subject === 'guest' ? subjectPace : otherPace, replay: live.guest.recorded, shared },
        },
        undefined,
        live.race.frameNo
      );
    const page = replayOf('page');
    const worker = replayOf('worker');
    const sharing = replayOf('worker', true);
    const pick = (o: Outcome) => (subject === 'host' ? o.host : o.guest);
    const label = `${subject === 'host' ? 'host (3 AI cars)' : 'guest'}, ${device}`;
    const replayed = compareTracks(pick(live).poses, pick(page).poses);
    check(`${label}: the recorded room replayed on the page drives the car as the room did`, replayed.worst === 0, `${replayed.frames} frames`);
    const car = compareTracks(pick(page).poses, pick(worker).poses);
    const pushes = sum(pick(page).pushes);
    check(
      `${label}: the worker's car is the page's, to the bit`,
      car.worst === 0 && car.frames > 1000,
      car.worst === 0 ? `${car.frames} frames, ${pick(page).contacts.length} contact frame(s) with players, ${pushes} push(es) in all` : `first apart at frame ${car.firstFrame}, worst ${car.worst.toExponential(2)}`
    );
    check(`${label}: the same contacts, the same pushes`, same(pick(page).contacts, pick(worker).contacts) && same(pick(page).pushes.map(String), pick(worker).pushes.map(String)) && pushes > 0, `${pick(worker).contacts.length} contact frame(s), ${sum(pick(worker).pushes)} push(es)`);
    check(`${label}: the same lap clock, frame by frame`, same(pick(page).laps, pick(worker).laps) && pick(page).laps.length > 0, subject === 'host' ? page.hostLap : page.guestLap);
    if (subject === 'host') {
      const ai = compareTracks(page.host.ai, worker.host.ai);
      check(`${label}: the room's AI cars, to the bit`, ai.worst === 0 && ai.frames > 1000, ai.worst === 0 ? `${ai.frames} frames` : `first apart at frame ${ai.firstFrame}, worst ${ai.worst.toExponential(2)}`);
    }
    const outcomeKeys = ['hostResult', 'guestResult', 'hostCalls', 'guestCalls', 'hostDamage', 'guestDamage', 'hostLap', 'guestLap'] as const;
    const apart = outcomeKeys.filter((k) => page[k] !== worker[k]);
    check(
      `${label}: the same results, race control's calls, damage and laps on both sides`,
      apart.length === 0 && page.hostResult !== 'null',
      apart.length === 0
        ? `${JSON.parse(page.hostCalls).length} call(s); ${subject === 'host' ? page.hostLap : page.guestLap}`
        : apart.map((k) => `${k}: ${page[k].slice(0, 160)} | ${worker[k].slice(0, 160)}`).join(' ; ')
    );
    check(`${label}: no work on a state from past its frame`, pick(worker).away.length === 0, `${pick(worker).away.length}`);
    // The page sharing memory with the worker: the same again, to the bit
    const sharedCar = compareTracks(pick(worker).poses, pick(sharing).poses);
    const sharedApart = outcomeKeys.filter((k) => worker[k] !== sharing[k]);
    const sharedAi = subject === 'host' ? compareTracks(worker.host.ai, sharing.host.ai).worst : 0;
    // (a worker that keeps up is never held back a frame)
    const counted = (o: Outcome) => {
      const n = pick(o).simHost!.lockstepFrames;
      return n.sent === n.answered && n.sent > 1000 && n.held === 0;
    };
    check(
      `${label}: sharing memory with the worker, the same car, contacts, laps and race to the bit`,
      sharedCar.worst === 0 &&
        sharedAi === 0 &&
        sharedApart.length === 0 &&
        same(pick(worker).contacts, pick(sharing).contacts) &&
        same(pick(worker).pushes.map(String), pick(sharing).pushes.map(String)) &&
        same(pick(worker).laps, pick(sharing).laps) &&
        counted(worker) &&
        counted(sharing),
      sharedCar.worst === 0 && sharedApart.length === 0
        ? `${sharedCar.frames} frames, ${pick(sharing).simHost!.lockstepFrames.answered} frames handled`
        : `first apart at frame ${sharedCar.firstFrame}, worst ${sharedCar.worst.toExponential(2)}; ${sharedApart.join(', ')}`
    );

    if (subject === 'guest' && device === 'pad') {
      // A pad's car on the worker's own clock (4 ms ticks, as in practice): not the page's car
      const tick = replayOf('tick');
      const apart = compareTracks(pick(page).poses, pick(tick).poses);
      check(
        `${label}: on the worker's own clock the car is not the page's (why online runs in lockstep)`,
        apart.worst > 0,
        `first apart at frame ${apart.firstFrame}, worst ${apart.worst.toExponential(2)}; contacts ${pick(tick).contacts.length} against ${pick(page).contacts.length}`
      );
    }
  }
}
console.log(`  (${((performance.now() - t0) / 1000).toFixed(1)} s)`);

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A stalled page: 60 ms every second, the host in the worker on a wheel, the guest on the page');
{
  const stalled = runRace(
    {
      host: { mode: 'worker', device: 'wheel', pace: 0.78 },
      guest: { mode: 'page', device: 'pad', pace: 0.9 },
    },
    (r) => (r.stall = { everyFrames: 60, ms: 60 })
  );
  const r = stalled.race;
  const h = stalled.host;
  // The stalls while the car was driven (not on the grid before the lights: the page holds the car there)
  const driven = r.stalled.filter((f) => h.ffb.has(f - 1) && h.ffb.has(f));
  check('the worker runs the car on through each stall', driven.length > 10 && r.coastTicks >= driven.length * 5, `${driven.length} stalls while driving, ${r.coastTicks} ticks run meanwhile`);
  const lateSamples = driven.map((f) => h.ffb.get(f)!);
  const usual = [...h.ffb.entries()].filter(([f]) => !r.stalled.includes(f)).map(([, n]) => n);
  const usualMax = Math.max(...usual);
  check(
    "its force feedback goes on with it: the late frame has the stall's samples",
    lateSamples.every((n) => n > usualMax) && h.worker!.ffbSamples > 0,
    `late frames ${Math.min(...lateSamples)}-${Math.max(...lateSamples)} samples, a frame on time at most ${usualMax}`
  );
  const awaySet = new Set(h.away);
  check(
    "a late frame's work judges no contact on a car that ran past it",
    driven.every((f) => awaySet.has(f - 1)) && h.contacts.every((c) => !awaySet.has(Number(c.split(' ')[0]))),
    `${h.away.length} frame(s) passed over, ${h.contacts.length} contact frame(s) judged`
  );
  // (a car may creep back a hair on the grid before the lights: not the clock going back)
  let back: string | null = null;
  let lastDist = -Infinity;
  for (const line of h.laps) {
    const dist = Number(line.split(' ')[1]);
    if (dist < lastDist - 0.01 && back === null) back = `${line} after ${lastDist}`;
    lastDist = Math.max(lastDist, dist);
  }
  check('the lap clock runs on through the stalls, never back', back === null && h.laps.length > 1000, back ?? stalled.hostLap);
  const guestSees = r.guest!.peers.find((p) => p.peerId === r.host.mp.localPeerId);
  let desync = false;
  for (const p of r.guest!.peers) if (p.desync) desync = true;
  check('the guest still has the host, in sync', guestSees !== undefined && !desync && !guestSees.stale, guestSees ? `drawn ${guestSees.position.distanceTo(r.host.car.worldPosition).toFixed(2)} m from the host's car` : 'gone');
  check('the room race ends with results on both sides', stalled.hostResult !== 'null' && stalled.guestResult !== 'null' && stalled.hostResult === stalled.guestResult, stalled.guestLap);
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== Old and new in one room: a worker client against a page client, over the same wire');
{
  const runs = {
    'page host, page guest': runRace({ host: { mode: 'page', device: 'wheel', pace: 0.78 }, guest: { mode: 'page', device: 'pad', pace: 0.9 } }),
    'worker host, page guest': runRace({ host: { mode: 'worker', device: 'wheel', pace: 0.78 }, guest: { mode: 'page', device: 'pad', pace: 0.9 } }),
    'page host, worker guest': runRace({ host: { mode: 'page', device: 'wheel', pace: 0.78 }, guest: { mode: 'worker', device: 'pad', pace: 0.9 } }),
  };
  for (const [name, o] of Object.entries(runs)) {
    const hostResult = JSON.parse(o.hostResult) as { rows?: unknown[] } | null;
    check(
      `${name}: the race runs to its results, the same on both sides`,
      o.started && hostResult !== null && o.hostResult === o.guestResult,
      `${hostResult?.rows?.length ?? 0} row(s); host ${o.host.contacts.length} contact frame(s), guest ${o.guest.contacts.length}`
    );
    let flagged = 0;
    for (const s of [o.race.host, o.race.guest!]) for (const p of s.peers) if (p.desync || p.stale) flagged++;
    check(`${name}: nobody desynced or stale at the flag`, flagged === 0, `${flagged}`);
  }
  // The wire: a worker's car sends the very packet a page's car sends (the same fields, the same encoding)
  const a = runs['worker host, page guest'].race;
  const pkt = packetOf(a.host.car, a.host, VEHICLE, TRACK, a.host.race, false);
  const pagePkt = packetOf(runs['page host, page guest'].race.host.car, a.host, VEHICLE, TRACK, runs['page host, page guest'].race.host.race, false);
  check('a worker client\'s state packet has the page client\'s fields', JSON.stringify(Object.keys(pkt).sort()) === JSON.stringify(Object.keys(pagePkt).sort()), Object.keys(pkt).length + ' fields');
}

// ------------------------------------------------------------------------------------------------------------------
console.log("\n== A state that comes late: the worker's message after the page's next frame began");
{
  // The guest's car in the worker, its states late now and then: a frame here and there, and two in a row where its
  // step completes a lap (the crossing's state reaches the next frame's work, new to it but from before it)
  const singles = (f: number) => f >= 150 && f % 47 === 0;
  const o = runRace(
    {
      host: { mode: 'page', device: 'pad', pace: 0.8 },
      guest: { mode: 'worker', device: 'wheel', pace: 0.92 },
    },
    (r) => (r.late = (f, run) => singles(f) || run.onTimeLaps.includes(f) || run.onTimeLaps.includes(f - 1))
  );
  const g = o.guest;
  const stepped = new Set(g.poses.map((p) => p[0]));
  const behind = new Set(g.behind);
  const late = [...stepped].filter((f) => singles(f) || g.onTimeLaps.includes(f) || g.onTimeLaps.includes(f - 1));
  check(
    "a late state's frame works on a state from before it, and no other frame does",
    late.length > 20 && late.every((f) => behind.has(f)) && g.behind.every((f) => late.includes(f)),
    `${late.length} late while driving, ${g.behind.length} passed over`
  );
  const a = g.onTime;
  const b = o.race.guest!.race!.lapClock;
  const finishApartS = a?.finishTimeS != null && b.finishTimeS !== null ? Math.abs(a.finishTimeS - b.finishTimeS) : Infinity;
  check(
    'the lap clock counts a lap at the time of the state that completed it',
    a !== null && g.onTimeLaps.length > 0 && a.lapsDone === b.lapsDone && a.lastLapMs === b.lastLapMs && a.bestLapMs === b.bestLapMs && finishApartS < 1e-6,
    `${g.onTimeLaps.length} lap(s) on late states; on time: ${a?.lapsDone} laps, last ${a?.lastLapMs} ms, finish ${a?.finishTimeS} s; ${o.guestLap} (${(finishApartS * 1000).toExponential(1)} ms apart)`
  );
  check('the same results on both sides', o.hostResult !== 'null' && o.hostResult === o.guestResult, `${(JSON.parse(o.hostResult) as { rows?: unknown[] } | null)?.rows?.length ?? 0} row(s)`);

  // Late states in contact: the guest into the host's car from behind, two states in five late
  const busy = runRace(
    {
      host: { mode: 'page', device: 'pad', pace: 0.8 },
      guest: { mode: 'worker', device: 'wheel', pace: 0.92 },
    },
    (r) => (r.late = (f) => f % 5 === 1 || f % 5 === 2)
  );
  const bg = busy.guest;
  const busyBehind = new Set(bg.behind);
  const frameOfLine = (line: string) => Number(line.split(' ')[0]);
  check(
    'no contact is judged on a state from before its frame, the cars still touch',
    bg.behind.length > 500 && bg.contacts.length > 0 && bg.contacts.every((c) => !busyBehind.has(frameOfLine(c))),
    `${bg.behind.length} frame(s) passed over, ${bg.contacts.length} contact frame(s) judged`
  );
  let flagged = 0;
  for (const s of [busy.race.host, busy.race.guest!]) for (const p of s.peers) if (p.desync || p.stale) flagged++;
  check('the race runs to its results, the same on both sides, nobody desynced', busy.hostResult !== 'null' && busy.hostResult === busy.guestResult && flagged === 0, busy.guestLap);
}

// ------------------------------------------------------------------------------------------------------------------
console.log('\n== A worker that falls behind: frames held back, their time with the next one sent');
{
  // The guest's car in the worker, into the host's from behind; its worker busy for 10 frames every 2 s once racing
  const busyFrames = (f: number) => f >= 400 && f % 120 < 10;
  const runs = ([false, true] as const).map((shared) =>
    runRace(
      {
        host: { mode: 'page', device: 'pad', pace: 0.8 },
        guest: { mode: 'worker', device: 'wheel', pace: 0.92, shared },
      },
      (r) => (r.busy = (f, run) => run.worker !== null && busyFrames(f))
    )
  );
  for (const [i, o] of runs.entries()) {
    const path = i === 0 ? 'messages' : 'shared';
    const g = o.guest;
    const n = g.simHost!.lockstepFrames;
    const behind = new Set(g.behind);
    const stepped = g.ffb.size;
    check(
      `${path}: frames held back while the worker is busy, none of them lost`,
      g.heldBack.length > 50 && n.held === g.heldBack.length && n.sent + n.held === stepped && n.answered === n.sent && g.heldBack.every(busyFrames),
      `${n.held} frame(s) held, ${n.sent} sent, ${stepped} stepped`
    );
    check(
      `${path}: a held frame's work has no state of its own: it waits, and judges no contact`,
      g.heldBack.every((f) => behind.has(f)) && g.contacts.length > 0 && g.contacts.every((c) => !behind.has(Number(c.split(' ')[0]))),
      `${g.behind.length} frame(s) passed over, ${g.contacts.length} contact frame(s) judged`
    );
    let back: string | null = null;
    let lastDist = -Infinity;
    for (const line of g.laps) {
      const dist = Number(line.split(' ')[1]);
      if (dist < lastDist - 0.01 && back === null) back = `${line} after ${lastDist}`;
      lastDist = Math.max(lastDist, dist);
    }
    check(`${path}: the lap clock runs on, never back`, back === null && g.laps.length > 1000, back ?? o.guestLap);
    check(
      `${path}: the force's samples all reach the page`,
      g.ffbTaken > 10000 && g.ffbTaken + g.ffbNotForPage === g.ffbByLastFrame,
      `${g.ffbByLastFrame} delivered by the last frame, ${g.ffbTaken} taken, ${g.ffbNotForPage} on frames the page drew its own car`
    );
    let flagged = 0;
    for (const s of [o.race.host, o.race.guest!]) for (const p of s.peers) if (p.desync || p.stale) flagged++;
    check(`${path}: the race runs to its results, the same on both sides, nobody desynced`, o.hostResult !== 'null' && o.hostResult === o.guestResult && flagged === 0, o.guestLap);
  }
  const [messages, sharing] = runs;
  const car = compareTracks(messages.guest.poses, sharing.guest.poses);
  const keys = ['hostResult', 'guestResult', 'hostCalls', 'guestCalls', 'hostDamage', 'guestDamage', 'hostLap', 'guestLap'] as const;
  check(
    'the same frames held back over messages and sharing memory, the same car and race to the bit',
    same(messages.guest.heldBack.map(String), sharing.guest.heldBack.map(String)) && car.worst === 0 && keys.every((k) => messages[k] === sharing[k]) && same(messages.guest.contacts, sharing.guest.contacts),
    car.worst === 0 ? `${car.frames} frames` : `first apart at frame ${car.firstFrame}`
  );
}

if (failures.length > 0) {
  console.error(`\n${failures.length} online-in-the-worker check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll online-in-the-worker checks passed.');
