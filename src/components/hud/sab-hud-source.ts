/**
 * The driving HUD's telemetry straight from the sim's shared memory: the newest published `HudFrame` (abi.ts) read
 * once a display frame, mapped into ONE `CarTelemetry` the HUD's hot writer reads (`HotTelemetrySource`), with no
 * React render and no allocation per frame.
 *
 * - `poll()` takes the HUD triple buffer's front slot (`hud_front_idx` / `hud_seq`, through `Atomics.load` on a
 *   `SharedArrayBuffer`), and does nothing at all when the frame's `tick_seq` hasn't moved: no listener is called, so
 *   the writer reads nothing and writes nothing.
 * - `getSnapshot()` returns the same mirror object every time, updated in place, for the hot writer and the canvases.
 *   React state built on it does not re-render: React renders from `commit()`, a copy made when `version()` moved.
 * - Fields the HudFrame carries that `CarTelemetry` has no place for (redline and shift rpm, the delta, rack torque,
 *   wake deficits, flags, DRS / aero queue, race position, the backend, the 20-car radar) and 4 s traces of the pedals,
 *   steering and g are on `raw` (`SabHudSnapshot`), for the canvas layer (hud-canvas-layer.ts).
 *
 * No DOM at import, nor three.js: the frame scheduler is injected (`requestAnimationFrame` when there is one), so
 * src/components/hud/sab-hud-source-test.ts drives it headlessly.
 */
import type { CarTelemetry, F12026Channels, LiveTunerState, PlayerDamageStatus } from "@/types/f1";
import {
  AERO_MODE,
  AERO_QUEUE_FLAG,
  HUD_DAMAGE_FLAG,
  HUD_FLAG,
  HudFrame,
  HudFrameView,
  RADAR_FLAG,
  RADAR_POS_MASK,
  RadarEntry,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  type AbiBuffer,
  type AcquiredSlot,
} from "@/lib/sim/transport/abi";
import type { HotTelemetrySource } from "./hot-hud-writer";
import { createHudTelemetryCommit, type HudTelemetryExtra } from "@/lib/hud-telemetry";
import type { V4LapClock } from "@/lib/sim/v4-lap-clock";
import { V4_FFB_TO_WHEEL } from "@/lib/input/v4-ffb";
import { FLAT_SPOT_MAX_DROP_M } from "@/lib/sim/f12026-car/flat-spot";
import { gripTempC, type TyreGripLayers } from "@/lib/sim/tyre-grip-temp";

/** Samples in each trace ring: 4 s at 60 Hz */
export const TRACE_LEN = 240;
/** Radar contacts a HudFrame carries */
export const RADAR_CONTACTS = 20;
const KPA_TO_PSI = 0.1450377377;
const RAD_TO_DEG = 180 / Math.PI;
/** Gravity (m/s²) for the downforce in kgf, as the TS car takes it (F12026CarSim `G`) */
const G_MS2 = 9.81;

/** One of the 20 radar slots, decoded (rewritten in place each tick) */
export interface RadarContact {
  /** The slot holds a car (`RADAR_FLAG.VALID`); the rest of an invalid slot is stale */
  valid: boolean;
  /** Right of the player's car (m) */
  relX: number;
  /** Ahead of the player's car (m) */
  relZ: number;
  /** Heading relative to the player's (rad) */
  relYaw: number;
  /** Race position (`RADAR_POS_MASK`), 0 when unknown */
  pos: number;
  lapped: boolean;
  lapping: boolean;
  sameLapAhead: boolean;
  blueFlagged: boolean;
  /** The raw `flags_and_pos` word */
  bits: number;
}

/** The pedal, steering and g traces: fixed rings, `head` the next write, oldest at `head` once `count` is full */
export interface HudTraces {
  throttle: Float32Array;
  brake: Float32Array;
  steer: Float32Array;
  latG: Float32Array;
  lonG: Float32Array;
  head: number;
  count: number;
}

/** The HudFrame values `CarTelemetry` has no place for, and the traces (all rewritten in place) */
export interface SabHudSnapshot {
  /** The frame's own tick counter; 0 before the first frame */
  tickSeq: number;
  epoch: number;
  simTimeS: number;
  redlineRpm: number;
  shiftRpm: number;
  /** Delta to the best lap (s, + slower) */
  deltaBestS: number;
  rackTorqueNm: number;
  /** The frame's `ffb_norm` as V4 publishes it (the mirror's `ffbTorqueNorm` is it in the wheel's sign, v4-ffb.ts) */
  ffbNorm: number;
  wakeDfDeficit: number;
  wakeCoolingDeficit: number;
  /** `BACKEND_MODE` */
  backendMode: number;
  physicsVersion: number;
  activeCarCount: number;
  simStepUs: number;
  /** `HUD_FLAG` bits */
  flagBits: number;
  /** `AERO_QUEUE_FLAG` bits (DRS / active aero) */
  aeroQueueBits: number;
  ersMode: number;
  overtakeState: number;
  ersDeployKw: number;
  ersHarvestKw: number;
  racePos: number;
  raceTotal: number;
  gapAheadS: number;
  gapBehindS: number;
  gapLeaderS: number;
  penaltyS: number;
  waterDepthMm: number;
  /** Body yaw rate (rad/s), pitch and roll (rad) as the frame carries them */
  yawRateRadS: number;
  pitchRad: number;
  rollRad: number;
  /** Axle ride heights (m) */
  rideHeightFrontM: number;
  rideHeightRearM: number;
  fuelCapacityKg: number;
  /** The battery's capacity (J); 0 on a car with no ERS */
  ersCapacityJ: number;
  ambientTempC: number;
  trackTempC: number;
  /** [corner FL, FR, RL, RR][inner, mid, outer] */
  tyreSurfaceTempC: Float32Array;
  /** The carcass liner under the strips (the frame's `tyre_bulk_temp_c`, the same on every strip) */
  tyreBulkTempC: Float32Array;
  /** Each strip's tread bulk, under its surface: the carcass temperature V4's grip reads with the surface's */
  tyreGripCarcassTempC: Float32Array;
  tyrePressureKpa: Float32Array;
  /** The rubber on the road each tyre rolls over (0..1) */
  marblePickup: Float32Array;
  brakeDiscTempC: Float32Array;
  brakePadTempC: Float32Array;
  /** 0..1 */
  tyreWear: Float32Array;
  /** Each wheel's spin (rpm, + rolling forward), FL FR RL RR */
  wheelRpm: Float32Array;
  /** The damage readout: body zones front, rear, left, right and suspension per corner FR, FL, RR, RL (0..1) */
  damageBody: Float32Array;
  damageSuspension: Float32Array;
  damageOverall: number;
  /** `HUD_DAMAGE_FLAG` bits */
  damageFlags: number;
  /** The aero's downforce on the front and rear axles and its drag (N) */
  downforceFrontN: number;
  downforceRearN: number;
  dragN: number;
  /** Physical kerb hit level per corner (0..1, FL/FR/RL/RR) and strike rate per side (Hz, [left, right]) */
  wheelKerbHit: Float32Array;
  kerbHitHz: Float32Array;
  /** The engine's coolant (°C) and the power share it leaves (1: full power) */
  coolantTempC: number;
  powerDerate: number;
  /** The front's share of the brake as applied this step (0..1) */
  brakeBiasFront: number;
  /** Seconds car 0 spent against a barrier above 2 m/s since it was last placed (sim-summed, each 500 Hz step) */
  wallContactS: number;
  /** Times car 0 was put back after its state blew up or it fell through the world */
  lostRecoveries: number;
  /** The grip the braking guide allows for on V4's tyres (HudFrame `guide_grip`; 0: not sent) */
  guideGrip: number;
  /** `HUD_TRACK_LIMIT_FLAG` bits: latched wheel-off flags for car 0 */
  trackLimitFlags: number;
  /** Max signed metres each wheel's inboard edge exceeded track limits [FL, FR, RL, RR] */
  wheelOffEdgeM: Float32Array;
  /** Bitmask (bits 0..2) for valid entries in `sectorTimesMs` */
  sectorTimesMsValid: number;
  /** Completed sector times from the sim's HudFrame (ms; 0 when bit unset) */
  sectorTimesMs: Float32Array;
  /** Best sector times from the sim's HudFrame (ms; 0 when none) */
  bestSectorTimesMs: Float32Array;
  radar: RadarContact[];
  /** Valid radar slots this tick */
  radarCount: number;
  traces: HudTraces;
}

/** A snapshot with every reading at zero, around the trace rings `traces` (a fresh set when not given) */
export function createSabHudSnapshot(traces: HudTraces = createHudTraces()): SabHudSnapshot {
  return {
    tickSeq: 0,
    epoch: 0,
    simTimeS: 0,
    redlineRpm: 0,
    shiftRpm: 0,
    deltaBestS: 0,
    rackTorqueNm: 0,
    ffbNorm: 0,
    wakeDfDeficit: 0,
    wakeCoolingDeficit: 0,
    backendMode: 0,
    physicsVersion: 0,
    activeCarCount: 0,
    simStepUs: 0,
    flagBits: 0,
    aeroQueueBits: 0,
    ersMode: 0,
    overtakeState: 0,
    ersDeployKw: 0,
    ersHarvestKw: 0,
    racePos: 0,
    raceTotal: 0,
    gapAheadS: 0,
    gapBehindS: 0,
    gapLeaderS: 0,
    penaltyS: 0,
    waterDepthMm: 0,
    yawRateRadS: 0,
    pitchRad: 0,
    rollRad: 0,
    rideHeightFrontM: 0,
    rideHeightRearM: 0,
    fuelCapacityKg: 0,
    ersCapacityJ: 0,
    ambientTempC: 0,
    trackTempC: 0,
    tyreSurfaceTempC: new Float32Array(12),
    tyreBulkTempC: new Float32Array(12),
    tyreGripCarcassTempC: new Float32Array(12),
    tyrePressureKpa: new Float32Array(4),
    marblePickup: new Float32Array(4),
    brakeDiscTempC: new Float32Array(4),
    brakePadTempC: new Float32Array(4),
    tyreWear: new Float32Array(4),
    wheelRpm: new Float32Array(4),
    damageBody: new Float32Array(4),
    damageSuspension: new Float32Array(4),
    damageOverall: 0,
    damageFlags: 0,
    downforceFrontN: 0,
    downforceRearN: 0,
    dragN: 0,
    wheelKerbHit: new Float32Array(4),
    kerbHitHz: new Float32Array(2),
    coolantTempC: 0,
    powerDerate: 1,
    brakeBiasFront: 0,
    wallContactS: 0,
    lostRecoveries: 0,
    guideGrip: 0,
    trackLimitFlags: 0,
    wheelOffEdgeM: new Float32Array(4),
    sectorTimesMsValid: 0,
    sectorTimesMs: new Float32Array(3),
    bestSectorTimesMs: new Float32Array(3),
    radar: Array.from({ length: RADAR_CONTACTS }, () => ({ valid: false, relX: 0, relZ: 0, relYaw: 0, pos: 0, lapped: false, lapping: false, sameLapAhead: false, blueFlagged: false, bits: 0 })),
    radarCount: 0,
    traces,
  };
}

/** Empty 4 s trace rings */
/** A damage status with nothing damaged */
export function newDamageStatus(): PlayerDamageStatus {
  return { front: 0, rear: 0, left: 0, right: 0, suspension: [0, 0, 0, 0], punctured: [false, false, false, false], overall: 0, terminal: false, steerPull: null };
}

/**
 * The frame's damage readout into the page's damage status, in place: the same zones, the same corner order (FR, FL,
 * RR, RL) and the same pull the TS car's damage gives
 */
export function damageStatusFromFrame(r: Pick<SabHudSnapshot, "damageBody" | "damageSuspension" | "damageOverall" | "damageFlags">, out: PlayerDamageStatus): PlayerDamageStatus {
  const b = r.damageBody;
  const f = r.damageFlags;
  out.front = b[0];
  out.rear = b[1];
  out.left = b[2];
  out.right = b[3];
  for (let c = 0; c < 4; c++) out.suspension[c] = r.damageSuspension[c];
  out.punctured[0] = (f & HUD_DAMAGE_FLAG.PUNCTURE_FR) !== 0;
  out.punctured[1] = (f & HUD_DAMAGE_FLAG.PUNCTURE_FL) !== 0;
  out.punctured[2] = (f & HUD_DAMAGE_FLAG.PUNCTURE_RR) !== 0;
  out.punctured[3] = (f & HUD_DAMAGE_FLAG.PUNCTURE_RL) !== 0;
  out.overall = r.damageOverall;
  out.terminal = (f & HUD_DAMAGE_FLAG.TERMINAL) !== 0;
  out.steerPull = f & HUD_DAMAGE_FLAG.PULL_LEFT ? "left" : f & HUD_DAMAGE_FLAG.PULL_RIGHT ? "right" : null;
  return out;
}

export function createHudTraces(): HudTraces {
  return {
    throttle: new Float32Array(TRACE_LEN),
    brake: new Float32Array(TRACE_LEN),
    steer: new Float32Array(TRACE_LEN),
    latG: new Float32Array(TRACE_LEN),
    lonG: new Float32Array(TRACE_LEN),
    head: 0,
    count: 0,
  };
}

/** How the runtime asks for the next display frame (`requestAnimationFrame` by default) */
export interface HudScheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

export interface SabHudStats {
  /** `poll()` calls */
  polls: number;
  /** Polls that found a new frame and notified */
  updates: number;
  /** Polls that found the same `tick_seq` (no notification) */
  unchanged: number;
  /** Reads the writer overtook mid-copy (retried once, then dropped until the next poll) */
  torn: number;
}

const F = HudFrame.f;

/** How often the panels React still renders read the mirror again (`version`): the page's HUD commit rate, 30 Hz */
export const REACT_READ_MS = 30;

function rafScheduler(): HudScheduler | null {
  const g = globalThis as { requestAnimationFrame?: (cb: () => void) => number; cancelAnimationFrame?: (h: number) => void };
  if (typeof g.requestAnimationFrame !== "function" || typeof g.cancelAnimationFrame !== "function") return null;
  return { request: (cb) => g.requestAnimationFrame!(cb), cancel: (h) => g.cancelAnimationFrame!(h) };
}

/**
 * A new array of `n` numbers holding doubles unboxed, copied from `from`. Starting from a double literal sets the
 * array's element kind to doubles. A copied array (structuredClone's included) may hold tagged elements, and then
 * every double stored in it would box a new number.
 */
function doubles(n: number, from?: readonly (number | null | undefined)[]): number[] {
  const out = n === 3 ? [0.5, 0.5, 0.5] : n === 2 ? [0.5, 0.5] : [0.5, 0.5, 0.5, 0.5];
  for (let i = 0; i < n; i++) out[i] = from?.[i] ?? 0;
  return out;
}

function pair(arr: readonly number[] | undefined): [number, number] {
  return doubles(2, arr) as [number, number];
}

function quad(arr: readonly number[] | undefined): [number, number, number, number] {
  return doubles(4, arr) as [number, number, number, number];
}

function band3x4(arr: readonly (readonly number[])[] | undefined): [[number, number, number], [number, number, number], [number, number, number], [number, number, number]] {
  const band = (c: number) => doubles(3, arr?.[c]) as [number, number, number];
  return [band(0), band(1), band(2), band(3)];
}

// The frame is read with DataView calls in place: StructView.get() isn't inlined, and in a function this long neither
// is a small reader, so either would box every non-integer value it returns (50-80 B a poll). DataView methods are
// reduced to loads where they are called
/** A lap or sector time is there when it is positive and finite (0, negative or not finite: none) */
const hasLap = (v: number): boolean => v > 0 && Number.isFinite(v);
/** The mirror has both already (`carrySession`) */
const NO_EXTRA: HudTelemetryExtra = { steerInput: undefined, steerLockDeg: 0 };
const sameThree = (a: readonly (number | null)[], b: readonly (number | null)[]): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** No reading of any of the four wheels */
const NO_WHEELS: readonly [number, number, number, number] = [NaN, NaN, NaN, NaN];
/** No wheel's brake released by the ABS (its lamp is the frame's) */
const NO_ABS_CUT: readonly [number, number, number, number] = [0, 0, 0, 0];

/**
 * A view of the page's car channels with the driven car's measurements over them: the sim's TC / ABS lamps and barrier
 * contact (`HUD_FLAG` bits), flaps and DRS zone, slip ratios, ride height and aero balance from the frame, and no reading
 * of what V4 publishes nowhere (the travel to the bump stops, the differential's locking torque, the share of the friction
 * circle, a barrier impact). What the car has, its performance mode, and race control's DRS and Overtake verdicts are the
 * page's. Read through, since
 * the page's car takes a new channels object with every state and a copy each frame would allocate
 */
class ChannelsNow implements ProxyHandler<object> {
  src: F12026Channels | null = null;
  bits = 0;
  /** The flaps' openings counted from the frames */
  opened = 0;
  /** The driven car's channels, for the notices judged where it is (`setSessionSource`'s driven car) */
  driven: F12026Channels | null = null;
  readonly view = new Proxy({}, this) as F12026Channels;
  constructor(
    private readonly mirror: () => CarTelemetry,
    private readonly raw: () => SabHudSnapshot,
  ) {}
  private measured(key: string): unknown {
    switch (key) {
      case "WHEEL_SR_LF":
        return this.mirror().wheelSlipRatios[0];
      case "WHEEL_SR_RF":
        return this.mirror().wheelSlipRatios[1];
      case "WHEEL_SR_LR":
        return this.mirror().wheelSlipRatios[2];
      case "WHEEL_SR_RR":
        return this.mirror().wheelSlipRatios[3];
      case "AERO_HEIGHT":
        return 0.5 * (this.raw().rideHeightFrontM + this.raw().rideHeightRearM);
      case "AERO_BALANCE":
        return this.mirror().aeroCopFrontPct;
      case "BUMPSTOPUP_TRAVEL_LF":
      case "BUMPSTOPUP_TRAVEL_RF":
      case "BUMPSTOPUP_TRAVEL_LR":
      case "BUMPSTOPUP_TRAVEL_RR":
      case "LSD_LOCKING_TORQUE":
        return NaN;
      case "CHANGED_DRS_OPEN":
        return (this.raw().aeroQueueBits & AERO_QUEUE_FLAG.OPEN) !== 0;
      case "drsAvailable":
        return (this.raw().aeroQueueBits & AERO_QUEUE_FLAG.AVAILABLE) !== 0;
      case "drsQueued":
        return (this.raw().aeroQueueBits & AERO_QUEUE_FLAG.QUEUED) !== 0;
      case "drsZone":
        return (this.raw().aeroQueueBits & AERO_QUEUE_FLAG.ZONE) !== 0;
      case "drsOpenEvents":
        return this.opened;
      case "circleFraction":
        return NO_WHEELS;
      case "wallImpact":
        return null;
      // Race control's verdicts and their times are for the car being driven, never the page's own car under V4
      case "drsDetection":
      case "straightModeAhead":
      case "overtakeDetection":
        return this.driven?.[key];
      default:
        return undefined;
    }
  }
  get(_target: object, key: string | symbol): unknown {
    if (key === "tcActive") return (this.bits & HUD_FLAG.TC_ACTIVE) !== 0;
    if (key === "absActive") return (this.bits & HUD_FLAG.ABS_ACTIVE) !== 0;
    if (key === "wallContact") return (this.bits & HUD_FLAG.WALL_CONTACT) !== 0;
    const own = typeof key === "string" ? this.measured(key) : undefined;
    if (own !== undefined) return own;
    return this.src ? (this.src as unknown as Record<string | symbol, unknown>)[key] : undefined;
  }
  has(_target: object, key: string | symbol): boolean {
    return this.src !== null && key in this.src;
  }
  ownKeys(): ArrayLike<string | symbol> {
    return this.src ? Reflect.ownKeys(this.src) : [];
  }
  getOwnPropertyDescriptor(target: object, key: string | symbol): PropertyDescriptor | undefined {
    if (!this.src || !Object.prototype.hasOwnProperty.call(this.src, key)) return undefined;
    return { value: this.get(target, key), writable: true, enumerable: true, configurable: true };
  }
}

/**
 * The page's car's tuner as it is now, with no TC throttle cut, ABS release or differential phase of its own (the sim
 * publishes none): read through
 */
class TunerNow implements ProxyHandler<object> {
  src: LiveTunerState | null = null;
  readonly view = new Proxy({}, this) as LiveTunerState;
  get(_target: object, key: string | symbol): unknown {
    if (key === "tcCutFraction") return 0;
    if (key === "absCutPerWheel") return NO_ABS_CUT;
    if (key === "diffActivePhase") return undefined;
    return this.src ? (this.src as unknown as Record<string | symbol, unknown>)[key] : undefined;
  }
  has(_target: object, key: string | symbol): boolean {
    return this.src !== null && key in this.src;
  }
  ownKeys(): ArrayLike<string | symbol> {
    return this.src ? Reflect.ownKeys(this.src) : [];
  }
  getOwnPropertyDescriptor(target: object, key: string | symbol): PropertyDescriptor | undefined {
    if (!this.src || !Object.prototype.hasOwnProperty.call(this.src, key)) return undefined;
    return { value: this.get(target, key), writable: true, enumerable: true, configurable: true };
  }
}

/**
 * The SharedArrayBuffer HUD source. Construct it with the sim's shared buffer (or one `HudFrame` image, 1536 B, as
 * the sidecar's frames come) and a `CarTelemetry` to start from (its fields the HudFrame doesn't carry stay as given,
 * unless the page gives a session source: `setSessionSource`).
 */
export class SabHudRuntime implements HotTelemetrySource {
  readonly raw: SabHudSnapshot;
  readonly stats: SabHudStats = { polls: 0, updates: 0, unchanged: 0, torn: 0 };
  private readonly mirror: CarTelemetry;
  private readonly sab: SimSharedBufferView | null;
  private readonly frame: HudFrameView;
  private readonly radarView: HudFrameView;
  private readonly taken: AcquiredSlot = { slot: 0, seq: 0 };
  /** Last, best and the three best sector times as last stored (-1: none; NaN: not read yet) */
  private readonly lapCache = new Float64Array(5).fill(NaN);
  private readonly listeners: (() => void)[] = [];
  /** `version()`: moved by `poll()` at most every `REACT_READ_MS` */
  private reactVersion = 0;
  private reactReadAtMs = -Infinity;
  private readonly clock: () => number;
  private lastTick = 0;
  private lastSlotSeq = -1;
  private readonly scheduler: HudScheduler | null;
  private handle = 0;
  private running = false;
  /** The circuit's lap (m): `trackProgress` is the frame's `track_s_m` over it; 0 until the page gives it */
  private lapLengthM = 0;
  /** The driven car's telemetry on the page, for what the frame doesn't carry (`setSessionSource`); null: the session's */
  private drivenCar: (() => CarTelemetry | null) | null = null;
  /** The page's own telemetry the session's fields are carried from each frame (`setSessionSource`); null: none */
  private session: (() => CarTelemetry | null) | null = null;
  /** The driven car's tyres as its grip temperature needs them (`setTyreGrip`) */
  private gripBrush = true;
  private readonly channelsNow = new ChannelsNow(() => this.mirror, () => this.raw);
  /** The discs' cores, the pads' friction, each band's wear, and physical kerb hits: the mirror's once a frame has come */
  private readonly brakeCores = quad(undefined);
  private readonly padMus = quad(undefined);
  private readonly bandWears = band3x4(undefined);
  private readonly kerbHits = quad(undefined);
  private readonly kerbHz = pair(undefined);
  /** V4's damage as the HUD reads it, refilled from each frame */
  private readonly damageNow: PlayerDamageStatus = newDamageStatus();
  private readonly tunerNow = new TunerNow();
  private readonly loop = (): void => {
    if (!this.running) return;
    this.poll();
    this.handle = this.scheduler!.request(this.loop);
  };

  constructor(buffer: AbiBuffer | SimSharedBufferView | DataView, base: CarTelemetry, opts: { scheduler?: HudScheduler | null; clock?: () => number } = {}) {
    if (buffer instanceof SimSharedBufferView) {
      this.sab = buffer;
      this.frame = new HudFrameView(buffer.view, buffer.hudOffset(0));
    } else if (buffer instanceof DataView) {
      if (buffer.byteLength < HudFrame.size) throw new RangeError(`a HudFrame needs ${HudFrame.size} bytes, got ${buffer.byteLength}`);
      this.sab = null;
      this.frame = new HudFrameView(buffer, 0);
    } else if (buffer.byteLength >= SAB_TOTAL_BYTES) {
      this.sab = new SimSharedBufferView(buffer);
      this.frame = new HudFrameView(this.sab.view, this.sab.hudOffset(0));
    } else {
      // One frame image (the sidecar's): no triple buffer to take a slot from
      if (buffer.byteLength < HudFrame.size) throw new RangeError(`a HudFrame needs ${HudFrame.size} bytes, got ${buffer.byteLength}`);
      this.sab = null;
      this.frame = new HudFrameView(new DataView(buffer), 0);
    }
    this.radarView = new HudFrameView(this.frame.view, this.frame.base);
    this.scheduler = opts.scheduler === undefined ? rafScheduler() : opts.scheduler;
    this.clock = opts.clock ?? (() => performance.now());

    // The one mirror: a copy of the starting telemetry, with every array poll() writes into made once, here
    const m = structuredClone(base);
    m.tireTempsC = quad(m.tireTempsC);
    m.tireWearPct = quad(m.tireWearPct);
    m.brakeTempsC = quad(m.brakeTempsC);
    m.wheelSlipRatios = quad(m.wheelSlipRatios);
    m.wheelSlipAnglesDeg = quad(m.wheelSlipAnglesDeg);
    m.wheelLoadsN = quad(m.wheelLoadsN);
    m.suspensionTravelMm = quad(m.suspensionTravelMm);
    m.tirePressuresPsi = quad(m.tirePressuresPsi);
    m.tireGrainLevel = quad(m.tireGrainLevel);
    m.tireBlisterLevel = quad(m.tireBlisterLevel);
    m.tireBandTempsC = band3x4(m.tireBandTempsC);
    m.sectorTimesMs = doubles(3) as [number, number, number];
    m.bestSectorTimesMs = [null, null, null];
    // (the map layouts read it: never undefined, even on a base that has none)
    if (!Number.isFinite(m.trackProgress)) m.trackProgress = 0;
    // (a number from the start: a field that comes later, or changes type, has the polls allocate)
    m.brakeSlipOfPeak = NaN;
    m.wheelRideHeightsMm = quad(m.wheelRideHeightsMm);
    m.tireFlatSpotSeverity = quad(m.tireFlatSpotSeverity);
    m.tireDirtyLevel = quad(m.tireDirtyLevel);
    // (the driven car's, which works it out from V4's engine: `carrySession`)
    m.turboBoostBar = NaN;
    // What no frame has given yet, or V4 publishes nowhere: no reading (a layout shows a dash, or nothing), never the
    // starting telemetry's number
    m.totalPowerKw = NaN;
    m.frontDownforceN = NaN;
    m.aeroCopFrontPct = NaN;
    m.ffbClipping = false;
    m.brakeCoreTempsC = undefined;
    m.brakePadMuFactor = undefined;
    m.tireBandWearPct = undefined;
    m.wheelKerbHit = undefined;
    m.kerbHitHz = undefined;
    m.ersRechargeLeftJ = undefined;
    m.ersRechargeLimitJ = undefined;
    m.ersDeployLeftJ = undefined;
    this.mirror = m;

    this.raw = createSabHudSnapshot();
  }

  // -- HotTelemetrySource

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.push(listener);
    return () => {
      const at = this.listeners.indexOf(listener);
      if (at >= 0) this.listeners.splice(at, 1);
    };
  };

  getSnapshot = (): CarTelemetry => this.mirror;

  /**
   * The mirror is one object updated in place, so the panels React still renders (`useGatedTelemetry`, the struct gate)
   * can't tell a new frame by the object: this moves for them, at most every `REACT_READ_MS` (the 30 Hz the page's own
   * HUD commits came at), and the writer's leaves keep the frame rate
   */
  version = (): number => this.reactVersion;

  /**
   * The mirror as React renders it: an object of its own for each `version()`, the same one until it moves, its arrays
   * its own until the commit after next (hud-telemetry.ts, as the page's own commits). Made when first asked for. The
   * sector times are new arrays only when one of them changed, which is what the lap lists wait for
   */
  commit = (): CarTelemetry => {
    if (this.committed !== null && this.committedAt === this.reactVersion) return this.committed;
    const m = this.mirror;
    const was = this.committed;
    const c = this.copyMirror(m, NO_EXTRA);
    c.steerInput = m.steerInput;
    c.steerLockDeg = m.steerLockDeg;
    c.sectorTimesMs = was !== null && sameThree(was.sectorTimesMs, m.sectorTimesMs) ? was.sectorTimesMs : [...m.sectorTimesMs];
    c.bestSectorTimesMs = was !== null && sameThree(was.bestSectorTimesMs, m.bestSectorTimesMs) ? was.bestSectorTimesMs : [...m.bestSectorTimesMs];
    this.committed = c;
    this.committedAt = this.reactVersion;
    return c;
  };
  private committed: CarTelemetry | null = null;
  private committedAt = -1;
  private readonly copyMirror = createHudTelemetryCommit();

  // -- driving it

  /** Polls once a display frame until `stop()`; false when there is no scheduler (call `poll()` yourself) */
  start(): boolean {
    if (this.running) return true;
    if (!this.scheduler) return false;
    this.running = true;
    this.handle = this.scheduler.request(this.loop);
    return true;
  }

  /**
   * Where the session's own fields come from (the page's car telemetry as it is now), carried into the mirror with
   * every frame read: race control and the race (`race`, `start`, `startNotice`, `startReactionMs`, `qualifying`,
   * `timeTrial`, `pit`, `trackLimits`, `lowGrip`, `overtakingRules`), the driver (`drivingInput`, `aiAutopilot`,
   * `recovery`, `runId`), the tyres' working window (`tireOptimalTempC`), the tuner the MFD sets (`liveTuner`) and the
   * car's channels (`f12026`, with the driven car's measurements and its flap and Overtake notices over them:
   * `ChannelsNow`). By reference, nothing copied: what the sim writes is never taken from it. Null: they stay as the
   * starting telemetry had them.
   *
   * `driven`: the driven car's telemetry as the page has it, for what the frame has no place for and the HUD shows: where
   * it is on the lap (sector, corner, slope, pit lane), the surfaces under it, the others round it (`peers`, `radar`), the
   * Boost and Overtake controls and the driver's aids. Null: `source`'s
   */
  setSessionSource(source: (() => CarTelemetry | null) | null, driven: (() => CarTelemetry | null) | null = null): void {
    this.session = source;
    this.drivenCar = driven;
  }

  /**
   * The driven car's tyres as the temperature their grip is read at needs them (tyre-grip-temp.ts `tyreGripLayers`):
   * a brush tyre or not. Null: a brush tyre
   */
  setTyreGrip(layers: TyreGripLayers | null): void {
    this.gripBrush = layers?.brush ?? true;
  }

  /** The braking slip of the wheel nearest to locking over its own tyre's peak: the drawn pose's, as the frame has none */
  setBrakeSlip(ofPeak: number): void {
    this.mirror.brakeSlipOfPeak = ofPeak;
  }

  /** The circuit's lap length (m), for `trackProgress`; not positive or not finite: none (progress stays where it is) */
  setLapLength(lengthM: number): void {
    this.lapLengthM = Number.isFinite(lengthM) && lengthM > 0 ? lengthM : 0;
  }

  /**
   * Where the lap times come from: a lap clock (v4-lap-clock.ts) while the sim's HUD frame carries none; null: the
   * frame's. With one, the lap count, lap times, sectors and lap validity are the clock's, and the page places the car
   * on the lap (`placeOnLap`), which steps the clock
   */
  setLapClock(clock: V4LapClock | null): void {
    this.lapClock = clock;
  }
  private lapClock: V4LapClock | null = null;
  /** A lap clock times the laps (`setLapClock`) */
  get hasLapClock(): boolean {
    return this.lapClock !== null;
  }

  /**
   * Where the page placed the car on the lap, for `placeOnLap`: [0] the distance along the lap (m), [1] the lateral
   * offset (m, as the TS car's). Written here and not passed: a double passed to a call that is not inlined is boxed
   */
  readonly lapPlace = new Float64Array(2);

  /**
   * The lap clock's own reading for `placeOnLap`, from a page that gives one: [0] the sim's clock at the pose V4
   * published (s; NaN: none this frame), [1] that pose's distance along the lap (m). The car `lapPlace` places is that
   * pose carried ahead, and the last frame's clock is another moment's. `lapAtGiven` false: the clock takes the place
   * in `lapPlace` at the last frame's time
   */
  readonly lapAt = new Float64Array(2);
  lapAtGiven = false;

  /**
   * The car is where `lapPlace` says (the page's projection of the drawn car onto the lap): the distance along the lap,
   * the lap fraction and the lateral offset are that, and the lap clock (if any) takes `lapAt` as its reading, or
   * without one that place at the last frame's sim time. Allocates nothing
   */
  placeOnLap(): void {
    const m = this.mirror;
    const sM = this.lapPlace[0];
    if (!Number.isFinite(sM)) return;
    m.trackDistanceM = sM;
    this.progressFromDistance();
    m.lateralOffsetM = this.lapPlace[1];
    const clock = this.lapClock;
    if (clock === null) return;
    clock.reading[0] = this.lapAtGiven ? this.lapAt[0] : this.raw.simTimeS;
    clock.reading[1] = this.lapAtGiven ? this.lapAt[1] : sM;
    clock.reading[2] = m.speedMs;
    clock.step();
    this.lapFromClock(clock);
  }

  private progressFromDistance(): void {
    const m = this.mirror;
    // The lap fraction (0..1) the map layouts draw the car at
    if (this.lapLengthM > 0 && Number.isFinite(m.trackDistanceM)) {
      const p = m.trackDistanceM / this.lapLengthM;
      m.trackProgress = p - Math.floor(p);
    }
  }

  /** The last and best lap times (ms; not positive: none) into the mirror, stored only on a change */
  private lapTimes(last: number, best: number): void {
    const m = this.mirror;
    const laps = this.lapCache;
    const lastKey = hasLap(last) ? last : -1;
    if (lastKey !== laps[0]) {
      laps[0] = lastKey;
      m.lastLapTimeMs = lastKey < 0 ? null : last;
    }
    const bestKey = hasLap(best) ? best : -1;
    if (bestKey !== laps[1]) {
      laps[1] = bestKey;
      m.bestLapTimeMs = bestKey < 0 ? null : best;
    }
  }

  /** The lap count, times, sectors and validity from the lap clock */
  private lapFromClock(clock: V4LapClock): void {
    const m = this.mirror;
    m.lapCount = clock.lapCount;
    m.currentLapTimeMs = clock.currentLapTimeMs;
    this.lapTimes(clock.lastLapTimeMs ?? -1, clock.bestLapTimeMs ?? -1);
    const laps = this.lapCache;
    for (let i = 0; i < 3; i++) {
      m.sectorTimesMs[i] = clock.sectorTimesMs[i];
      const sector = clock.bestSectorTimesMs[i] ?? -1;
      const sectorKey = hasLap(sector) ? sector : -1;
      if (sectorKey !== laps[2 + i]) {
        laps[2 + i] = sectorKey;
        m.bestSectorTimesMs[i] = sectorKey < 0 ? null : sector;
      }
    }
    // (with the times, so a sector's end and its time come together)
    if (clock.hasSectors) m.currentSector = clock.currentSector;
    m.lapInvalid = clock.lapInvalid;
    m.lastLapValid = clock.lastLapValid;
    m.outLap = clock.outLap;
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.scheduler?.cancel(this.handle);
  }

  /**
   * Reads the newest frame. True (and the listeners called) when its `tick_seq` moved; false, with nothing called and
   * nothing written, when it hasn't, before the first publish, or when the writer overtook the read twice.
   */
  poll(): boolean {
    this.stats.polls++;
    const sab = this.sab;
    if (sab) {
      if (!sab.acquire("hud", this.taken)) return false;
      // The same publish as last time: nothing can have moved
      if (this.taken.seq === this.lastSlotSeq) {
        this.stats.unchanged++;
        return false;
      }
      this.frame.base = sab.hudOffset(this.taken.slot);
    }
    const tick = this.frame.get(F.tick_seq);
    if (tick === this.lastTick) {
      if (sab) this.lastSlotSeq = this.taken.seq;
      this.stats.unchanged++;
      return false;
    }
    this.read();
    if (sab && !sab.stillValid("hud", this.taken)) {
      // The writer reused the slot under the read: take the newest front once more
      this.stats.torn++;
      if (!sab.acquire("hud", this.taken)) return false;
      this.frame.base = sab.hudOffset(this.taken.slot);
      this.read();
      if (!sab.stillValid("hud", this.taken)) {
        this.stats.torn++;
        return false;
      }
    }
    this.lastTick = this.frame.get(F.tick_seq);
    if (sab) this.lastSlotSeq = this.taken.seq;
    this.pushTraces();
    this.stats.updates++;
    const nowMs = this.clock();
    if (nowMs - this.reactReadAtMs >= REACT_READ_MS) {
      this.reactReadAtMs = nowMs;
      this.reactVersion++;
    }
    const listeners = this.listeners;
    for (let i = 0; i < listeners.length; i++) listeners[i]();
    return true;
  }

  /** The session's fields from the page's car telemetry (`setSessionSource`), by reference; allocates nothing */
  private carrySession(flags: number): void {
    const s = this.session?.() ?? null;
    if (s === null) return;
    const m = this.mirror;
    m.race = s.race;
    m.start = s.start;
    m.startNotice = s.startNotice;
    m.startReactionMs = s.startReactionMs;
    m.qualifying = s.qualifying;
    m.timeTrial = s.timeTrial;
    m.pit = s.pit;
    m.trackLimits = s.trackLimits;
    m.lowGrip = s.lowGrip;
    m.overtakingRules = s.overtakingRules;
    // The 2026 rules limit no lap's deployment: what is left of it is the whole store, which V4 publishes (`lowGrip` is
    // there exactly on a car under those rules). Whole joules, so the field stays a small integer and a poll allocates none
    if (s.lowGrip !== undefined) m.ersDeployLeftJ = Math.round(this.frame.get(F.ers_energy_j));
    m.drivingInput = s.drivingInput;
    m.aiAutopilot = s.aiAutopilot;
    m.recovery = s.recovery;
    // Damage on in this session (the page's setting): V4's own, from the frame, never the TS shadow's
    m.practiceDamage = s.practiceDamage ? this.damageNow : undefined;
    m.runId = s.runId;
    // The fitted compound's working window: a pit stop's new compound is fitted to both cars together
    if (s.tireOptimalTempC) m.tireOptimalTempC = s.tireOptimalTempC;
    m.tireOptimalPsi = s.tireOptimalPsi;
    const tuner = s.liveTuner;
    this.tunerNow.src = tuner ?? null;
    m.liveTuner = tuner ? this.tunerNow.view : undefined;
    const ch = s.f12026;
    this.channelsNow.src = ch ?? null;
    this.channelsNow.bits = flags;
    m.f12026 = ch ? this.channelsNow.view : undefined;
    const d = this.drivenCar?.() ?? s;
    this.channelsNow.driven = d.f12026 ?? null;
    // (a lap clock's own sector, which moves together with its times: `lapFromClock`)
    if (this.lapClock === null || !this.lapClock.hasSectors) m.currentSector = d.currentSector;
    m.currentTurnNumber = d.currentTurnNumber;
    m.currentTurnName = d.currentTurnName;
    m.slopePercent = d.slopePercent;
    m.bankingDeg = d.bankingDeg;
    m.topSpeedThisLapKmh = d.topSpeedThisLapKmh;
    m.pitLane = d.pitLane;
    m.offTrack = d.offTrack;
    m.onKerbLeft = d.onKerbLeft;
    m.onKerbRight = d.onKerbRight;
    m.surface = d.surface;
    m.wheelSurfaces = d.wheelSurfaces;
    m.tireSlipRatio = d.tireSlipRatio;
    m.driveshaftRadS = d.driveshaftRadS;
    m.iceOff = d.iceOff;
    m.turboBoostBar = d.turboBoostBar;
    m.tireDirtyLevel = d.tireDirtyLevel;
    // (its engine off out of the pit box: V4's engine speed is the gearbox's then)
    if (d.iceOff) m.rpm = 0;
    m.peers = d.peers;
    m.radar = d.radar;
    m.brakingUrgency = d.brakingUrgency;
    m.targetCornerSpeedKmh = d.targetCornerSpeedKmh;
    m.ersBoostActive = d.ersBoostActive;
    m.manualOverrideActive = d.manualOverrideActive;
    m.overtakeRace = d.overtakeRace;
    m.overtakeAvailable = d.overtakeAvailable;
    m.overtakeInUse = d.overtakeInUse;
    m.overtakeAuto = d.overtakeAuto;
    m.autoXMode = d.autoXMode;
    m.clutchControl = d.clutchControl;
    m.neutralControl = d.neutralControl;
    m.steerInput = d.steerInput;
    m.steerLockDeg = d.steerLockDeg;
  }

  /** The frame into the mirror and `raw` */
  private read(): void {
    const f = this.frame;
    const dv = f.view;
    const fb = f.base;
    const m = this.mirror;
    const r = this.raw;

    r.tickSeq = dv.getUint32(fb + F.tick_seq.offset, true);
    r.epoch = dv.getUint32(fb + F.epoch.offset, true);
    r.simTimeS = dv.getFloat64(fb + F.sim_time_s.offset, true);

    m.speedKmh = dv.getFloat32(fb + F.speed_kmh.offset, true);
    m.speedMs = m.speedKmh / 3.6;
    m.rpm = dv.getFloat32(fb + F.rpm.offset, true);
    m.gear = dv.getInt8(fb + F.gear.offset);
    m.throttle = dv.getFloat32(fb + F.throttle.offset, true);
    m.brake = dv.getFloat32(fb + F.brake.offset, true);
    // The frame's clutch is the driver's pedal (1 pressed), telemetry's the engagement (1 engaged, types/f1.ts)
    m.clutch = 1 - dv.getFloat32(fb + F.clutch.offset, true);
    m.steering = dv.getFloat32(fb + F.steer_norm.offset, true);
    // + turning right, as the TS car's telemetry (F12026CarSim: −a·carLeft): the sim's is + toward the car's left.
    // (0 − g, not −g: a level 0 stays 0, where −0 is no small integer and its store boxed a number each frame)
    m.lateralG = 0 - dv.getFloat32(fb + F.lat_g.offset, true);
    m.longitudinalG = dv.getFloat32(fb + F.lon_g.offset, true);
    m.verticalG = dv.getFloat32(fb + F.vert_g.offset, true);
    m.fuelKg = dv.getFloat32(fb + F.fuel_kg.offset, true);
    const ersCap = dv.getFloat32(fb + F.ers_capacity_j.offset, true);
    r.ersCapacityJ = ersCap;
    r.fuelCapacityKg = dv.getFloat32(fb + F.fuel_capacity_kg.offset, true);
    r.yawRateRadS = dv.getFloat32(fb + F.yaw_rate_rad_s.offset, true);
    r.pitchRad = dv.getFloat32(fb + F.pitch_rad.offset, true);
    r.rollRad = dv.getFloat32(fb + F.roll_rad.offset, true);
    r.rideHeightFrontM = dv.getFloat32(fb + F.ride_height_front_m.offset, true);
    r.rideHeightRearM = dv.getFloat32(fb + F.ride_height_rear_m.offset, true);
    r.ambientTempC = dv.getFloat32(fb + F.ambient_temp_c.offset, true);
    r.trackTempC = dv.getFloat32(fb + F.track_temp_c.offset, true);
    m.ersBatteryPercent = ersCap > 0 ? (100 * dv.getFloat32(fb + F.ers_energy_j.offset, true)) / ersCap : 0;
    r.ersDeployKw = dv.getFloat32(fb + F.ers_deploy_kw.offset, true);
    r.ersHarvestKw = dv.getFloat32(fb + F.ers_harvest_kw.offset, true);
    m.mgukPowerKw = r.ersDeployKw - r.ersHarvestKw;
    // In the wheel's sign, as the game's car gives it (v4-ffb.ts): V4 publishes the opposite
    r.ffbNorm = dv.getFloat32(fb + F.ffb_norm.offset, true);
    m.ffbTorqueNorm = V4_FFB_TO_WHEEL * r.ffbNorm;
    m.ffbClipping = Math.abs(r.ffbNorm) > 0.95;
    m.activeAeroMode = dv.getUint8(fb + F.active_aero_mode.offset) === AERO_MODE.X_MODE ? "X_MODE" : "Z_MODE";
    const clock = this.lapClock;
    // With a lap clock the page places the car on the lap (`placeOnLap`): a V4 frame without an AI track carries the
    // distance driven since the spawn there, not the place on the lap
    if (!clock) {
      m.trackDistanceM = dv.getFloat32(fb + F.track_s_m.offset, true);
      this.progressFromDistance();
      m.lateralOffsetM = dv.getFloat32(fb + F.lateral_offset_m.offset, true);
    }
    const flags = dv.getUint32(fb + F.flag_bits.offset, true);
    const sectorValid = dv.getUint32(fb + F.sector_times_ms_valid.offset, true);
    r.sectorTimesMsValid = sectorValid;
    for (let i = 0; i < 3; i++) {
      r.sectorTimesMs[i] = sectorValid & (1 << i) ? dv.getFloat32(fb + F.sector_times_ms.offset + i * F.sector_times_ms.stride, true) : 0;
      const bestS = dv.getFloat32(fb + F.best_sector_times_ms.offset + i * F.best_sector_times_ms.stride, true);
      r.bestSectorTimesMs[i] = hasLap(bestS) ? bestS : 0;
    }
    if (clock) this.lapFromClock(clock);
    else {
      m.lapCount = dv.getUint16(fb + F.lap_count.offset, true);
      m.currentLapTimeMs = dv.getFloat64(fb + F.current_lap_ms.offset, true);
      // These slots hold number | null: every store, and even comparing a double with one, boxes a number. Compare
      // with the last values as doubles instead (-1 for none) and store only on a change, about once a lap
      this.lapTimes(dv.getFloat64(fb + F.last_lap_ms.offset, true), dv.getFloat64(fb + F.best_lap_ms.offset, true));
      const laps = this.lapCache;
      for (let i = 0; i < 3; i++) {
        m.sectorTimesMs[i] = r.sectorTimesMs[i];
        const sector = r.bestSectorTimesMs[i];
        const sectorKey = hasLap(sector) ? sector : -1;
        if (sectorKey !== laps[2 + i]) {
          laps[2 + i] = sectorKey;
          m.bestSectorTimesMs[i] = sectorKey < 0 ? null : sector;
        }
      }
      m.lapInvalid = (flags & HUD_FLAG.LAP_INVALID) !== 0;
    }
    m.engineStalled = (flags & HUD_FLAG.ENGINE_STALLED) !== 0;

    // Per corner, FL FR RL RR. The band temperatures are listed left to right as seen from behind (`Band3`): a left
    // wheel's inner strip is on its right. Each strip shows the temperature V4's grip is read at (tyre-grip-temp.ts
    // `gripTempC`, for the car's tyres: `setTyreGrip`) from its own surface and the tread bulk under it
    // (`tyre_grip_carcass_temp_c`), so a strip in the compound's window grips at its best
    const brush = this.gripBrush;
    const bands = m.tireBandTempsC!;
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let s = 0; s < 3; s++) {
        const i = c * 3 + s;
        const st = dv.getFloat32(fb + F.tyre_surface_temp_c.offset + i * F.tyre_surface_temp_c.stride, true);
        const gc = dv.getFloat32(fb + F.tyre_grip_carcass_temp_c.offset + i * F.tyre_grip_carcass_temp_c.stride, true);
        r.tyreSurfaceTempC[i] = st;
        r.tyreBulkTempC[i] = dv.getFloat32(fb + F.tyre_bulk_temp_c.offset + i * F.tyre_bulk_temp_c.stride, true);
        r.tyreGripCarcassTempC[i] = gc;
        sum += gripTempC(gc, st, brush);
      }
      const left = c === 0 || c === 2;
      const band = bands[c];
      const g = r.tyreGripCarcassTempC;
      const sf = r.tyreSurfaceTempC;
      const inner = c * 3 + (left ? 2 : 0);
      const outer = c * 3 + (left ? 0 : 2);
      band[0] = Math.round(gripTempC(g[inner], sf[inner], brush));
      band[1] = Math.round(gripTempC(g[c * 3 + 1], sf[c * 3 + 1], brush));
      band[2] = Math.round(gripTempC(g[outer], sf[outer], brush));
      // The three strips' mean
      m.tireTempsC[c] = Math.round(sum / 3);
      const wear = dv.getFloat32(fb + F.tyre_wear.offset + c * F.tyre_wear.stride, true);
      r.tyreWear[c] = wear;
      m.tireWearPct[c] = Math.round(wear * 1000) / 10;
      const kpa = dv.getFloat32(fb + F.tyre_pressure_kpa.offset + c * F.tyre_pressure_kpa.stride, true);
      r.tyrePressureKpa[c] = kpa;
      m.tirePressuresPsi![c] = Math.round(kpa * KPA_TO_PSI * 10) / 10;
      const disc = dv.getFloat32(fb + F.brake_disc_temp_c.offset + c * F.brake_disc_temp_c.stride, true);
      r.brakeDiscTempC[c] = disc;
      r.brakePadTempC[c] = dv.getFloat32(fb + F.brake_pad_temp_c.offset + c * F.brake_pad_temp_c.stride, true);
      m.brakeTempsC[c] = Math.round(disc);
      this.brakeCores[c] = Math.round(dv.getFloat32(fb + F.brake_core_temp_c.offset + c * F.brake_core_temp_c.stride, true));
      this.padMus[c] = Math.round(dv.getFloat32(fb + F.brake_pad_mu.offset + c * F.brake_pad_mu.stride, true) * 1000) / 1000;
      // Each band's tread worn (%), left to right as the temperatures are
      const wears = this.bandWears[c];
      for (let s = 0; s < 3; s++) {
        const from = c * 3 + (left ? 2 - s : s);
        wears[s] = Math.round(dv.getFloat32(fb + F.tyre_band_wear.offset + from * F.tyre_band_wear.stride, true) * 100);
      }
      m.tireGrainLevel![c] = dv.getFloat32(fb + F.tyre_graining.offset + c * F.tyre_graining.stride, true);
      m.tireBlisterLevel![c] = dv.getFloat32(fb + F.tyre_blistering.offset + c * F.tyre_blistering.stride, true);
      // (0..1 of the deepest flat spot the model lets a tyre have, V4's own severity)
      m.tireFlatSpotSeverity![c] = Math.min(1, dv.getFloat32(fb + F.flat_spot_amp_mm.offset + c * F.flat_spot_amp_mm.stride, true) / (FLAT_SPOT_MAX_DROP_M * 1000));
      r.marblePickup[c] = dv.getFloat32(fb + F.marble_pickup.offset + c * F.marble_pickup.stride, true);
      // Each axle's ride height on both its wheels, whole millimetres, as the page's own car gives them
      m.wheelRideHeightsMm[c] = Math.round((c < 2 ? r.rideHeightFrontM : r.rideHeightRearM) * 1000);
      m.wheelSlipRatios[c] = dv.getFloat32(fb + F.slip_ratio.offset + c * F.slip_ratio.stride, true);
      m.wheelSlipAnglesDeg[c] = dv.getFloat32(fb + F.slip_angle_rad.offset + c * F.slip_angle_rad.stride, true) * RAD_TO_DEG;
      m.wheelLoadsN[c] = dv.getFloat32(fb + F.normal_load_n.offset + c * F.normal_load_n.stride, true);
      m.suspensionTravelMm[c] = dv.getFloat32(fb + F.susp_travel_m.offset + c * F.susp_travel_m.stride, true) * 1000;
      r.wheelRpm[c] = dv.getFloat32(fb + F.wheel_rpm.offset + c * F.wheel_rpm.stride, true);
      r.damageBody[c] = dv.getFloat32(fb + F.damage_body.offset + c * F.damage_body.stride, true);
      r.damageSuspension[c] = dv.getFloat32(fb + F.damage_suspension.offset + c * F.damage_suspension.stride, true);
      const kh = dv.getFloat32(fb + F.wheel_kerb_hit.offset + c * F.wheel_kerb_hit.stride, true);
      const khClean = Number.isFinite(kh) ? Math.max(0, Math.min(1, kh)) : 0;
      r.wheelKerbHit[c] = khClean;
      this.kerbHits[c] = khClean;
    }
    for (let s = 0; s < 2; s++) {
      const hz = dv.getFloat32(fb + F.kerb_hit_hz.offset + s * F.kerb_hit_hz.stride, true);
      const hzClean = Number.isFinite(hz) && hz > 0 ? hz : 0;
      r.kerbHitHz[s] = hzClean;
      this.kerbHz[s] = hzClean;
    }
    m.brakeCoreTempsC = this.brakeCores;
    m.brakePadMuFactor = this.padMus;
    m.tireBandWearPct = this.bandWears;
    m.wheelKerbHit = this.kerbHits;
    m.kerbHitHz = this.kerbHz;
    // The drivetrain's power, engine and motor together
    m.totalPowerKw = dv.getFloat32(fb + F.total_power_kw.offset, true);
    // The lap's energy left (whole joules, so the fields stay small integers and a poll allocates none): a capped lap's
    // deployment (the 2026 rules' is in `carrySession`), and the recharge where the lap has a limit
    const deployLeft = dv.getFloat32(fb + F.ers_deploy_left_j.offset, true);
    m.ersDeployLeftJ = deployLeft >= 0 ? Math.round(deployLeft) : undefined;
    const rechargeLimit = dv.getFloat32(fb + F.ers_recharge_limit_j.offset, true);
    m.ersRechargeLimitJ = rechargeLimit > 0 ? Math.round(rechargeLimit) : undefined;
    m.ersRechargeLeftJ = rechargeLimit > 0 ? Math.round(dv.getFloat32(fb + F.ers_recharge_left_j.offset, true)) : undefined;
    r.damageOverall = dv.getFloat32(fb + F.damage_overall.offset, true);
    r.damageFlags = dv.getUint32(fb + F.damage_flags.offset, true);
    // The aero loads also into the telemetry the driving layouts read, as the TS car gives them
    const dfFront = dv.getFloat32(fb + F.downforce_n.offset, true);
    const dfRear = dv.getFloat32(fb + F.downforce_n.offset + 4, true);
    r.downforceFrontN = dfFront;
    r.downforceRearN = dfRear;
    r.dragN = dv.getFloat32(fb + F.drag_n.offset, true);
    m.frontDownforceN = Number.isFinite(dfFront) ? dfFront : NaN;
    m.rearDownforceN = dfRear;
    m.downforceN = dfFront + dfRear;
    m.downforceKgf = (dfFront + dfRear) / G_MS2;
    m.dragN = r.dragN;
    // The share of the downforce on the front axle (%); NaN (nothing to show) for a car making none
    m.aeroCopFrontPct = dfFront + dfRear > 1 ? (100 * dfFront) / (dfFront + dfRear) : NaN;
    r.coolantTempC = dv.getFloat32(fb + F.coolant_temp_c.offset, true);
    r.powerDerate = dv.getFloat32(fb + F.power_derate.offset, true);
    r.brakeBiasFront = dv.getFloat32(fb + F.brake_bias_front.offset, true);
    r.wallContactS = dv.getFloat32(fb + F.wall_contact_s.offset, true);
    r.guideGrip = dv.getFloat32(fb + F.guide_grip.offset, true);
    r.lostRecoveries = dv.getUint32(fb + F.lost_recoveries.offset, true);
    r.trackLimitFlags = dv.getUint32(fb + F.track_limit_flags.offset, true);
    for (let c = 0; c < 4; c++) {
      r.wheelOffEdgeM[c] = dv.getFloat32(fb + F.wheel_off_edge_m.offset + c * F.wheel_off_edge_m.stride, true);
    }
    damageStatusFromFrame(r, this.damageNow);

    r.redlineRpm = dv.getFloat32(fb + F.redline_rpm.offset, true);
    r.shiftRpm = dv.getFloat32(fb + F.shift_rpm.offset, true);
    r.deltaBestS = dv.getFloat64(fb + F.delta_best_s.offset, true);
    r.rackTorqueNm = dv.getFloat32(fb + F.rack_torque_nm.offset, true);
    r.wakeDfDeficit = dv.getFloat32(fb + F.wake_df_deficit.offset, true);
    r.wakeCoolingDeficit = dv.getFloat32(fb + F.wake_cooling_deficit.offset, true);
    r.backendMode = dv.getUint32(fb + F.backend_mode.offset, true);
    r.physicsVersion = dv.getUint32(fb + F.physics_version.offset, true);
    r.activeCarCount = dv.getUint32(fb + F.active_car_count.offset, true);
    r.simStepUs = dv.getFloat32(fb + F.sim_step_us.offset, true);
    r.flagBits = flags;
    this.carrySession(flags);
    const aero = dv.getUint32(fb + F.drs_or_aero_queue.offset, true);
    if ((aero & AERO_QUEUE_FLAG.OPEN) !== 0 && (r.aeroQueueBits & AERO_QUEUE_FLAG.OPEN) === 0) this.channelsNow.opened++;
    r.aeroQueueBits = aero;
    r.ersMode = dv.getUint8(fb + F.ers_mode.offset);
    r.overtakeState = dv.getUint8(fb + F.overtake_state.offset);
    r.racePos = dv.getUint8(fb + F.race_pos.offset);
    r.raceTotal = dv.getUint8(fb + F.race_total.offset);
    r.gapAheadS = dv.getFloat32(fb + F.gap_ahead_s.offset, true);
    r.gapBehindS = dv.getFloat32(fb + F.gap_behind_s.offset, true);
    r.gapLeaderS = dv.getFloat32(fb + F.gap_leader_s.offset, true);
    r.penaltyS = dv.getFloat32(fb + F.penalty_s.offset, true);
    r.waterDepthMm = dv.getFloat32(fb + F.water_depth_mm.offset, true);

    // The radar: 20 slots, each decoded in place
    const rv = this.radarView;
    let count = 0;
    for (let i = 0; i < RADAR_CONTACTS; i++) {
      rv.base = f.base + F.radar.offset + i * RadarEntry.size;
      const bits = dv.getUint32(rv.base + RadarEntry.f.flags_and_pos.offset, true);
      const c = r.radar[i];
      c.bits = bits;
      c.valid = (bits & RADAR_FLAG.VALID) !== 0;
      c.relX = dv.getFloat32(rv.base + RadarEntry.f.rel_x_m.offset, true);
      c.relZ = dv.getFloat32(rv.base + RadarEntry.f.rel_z_m.offset, true);
      c.relYaw = dv.getFloat32(rv.base + RadarEntry.f.rel_yaw_rad.offset, true);
      c.pos = bits & RADAR_POS_MASK;
      c.lapped = (bits & RADAR_FLAG.LAPPED) !== 0;
      c.lapping = (bits & RADAR_FLAG.LAPPING) !== 0;
      c.sameLapAhead = (bits & RADAR_FLAG.SAME_LAP_AHEAD) !== 0;
      c.blueFlagged = (bits & RADAR_FLAG.BLUE_FLAGGED) !== 0;
      if (c.valid) count++;
    }
    r.radarCount = count;
  }

  /** One sample of each trace (a new frame only) */
  private pushTraces(): void {
    const t = this.raw.traces;
    const m = this.mirror;
    const at = t.head;
    t.throttle[at] = m.throttle;
    t.brake[at] = m.brake;
    t.steer[at] = m.steering;
    t.latG[at] = m.lateralG;
    t.lonG[at] = m.longitudinalG;
    t.head = (at + 1) % TRACE_LEN;
    if (t.count < TRACE_LEN) t.count++;
  }
}
