/**
 * The V4 car as it is drawn: what the car's rig reads (`updateFromTelemetry`, `WheelSeating`) made from the V4 sim's
 * own pose (`CarPoseSlot`, v4-sab-bridge.ts) instead of the TS car's, so the drawn body, its wheels, wishbones, steer,
 * spin, aero flaps and brake glow all move as the V4 car does.
 *
 * - The tyres (`tyres`, `TyreVisualState` in the rigs' order `VF_ORDER` = FR, FL, RR, RL): each hub in the car frame
 *   from V4's world hub height (`wheel_hub_y`) over the corner's mounting point (the TS car's `hubInCar` x and z, the
 *   same car's hardpoints) at V4's pose, as F12026CarSim's `syncTyreVisuals` makes them from its own wheels; the
 *   bottom of each tyre on the road under it where the road is within the tyre's radius, else the hub less it. The rig
 *   then seats each wheel on V4's own unsprung hub (`WheelSeating.hubs`).
 * - The telemetry (`telemetry`): what the drawn car's listeners read (engine and kerb audio, pad rumble, the camera, the
 *   UDP feed), V4's wherever V4 publishes it: from the pose its steer (normalised, + right), speed, rpm, gear, pedals,
 *   aero mode, brake temperatures, each wheel's surface (and from them the kerb sides, the surface and off the
 *   track) and combined slip; from the HUD frame (`V4HudReadings`, `V4HudRaw`) the ERS readings, lateral and
 *   longitudinal g, slip ratios and angles, wheel loads, suspension travel (and its rate), the stall, the lap's
 *   distance, progress, validity, count and times, the lateral offset, the clutch, fuel, tyre temperatures (each strip's too), wear
 *   and pressures, the force feedback's normalised torque, the driven wheels' speed and the TC / ABS lamps. Telemetry order (FL, FR,
 *   RL, RR) is the sim's own wheel order. The turbo's boost (v4-turbo.ts), the shafts' torque, the motor's speed, the
 *   engine off out of the pit box and the tyres' dirt (v4-driveline.ts) are worked out from V4's readings. What only the
 *   TS car has (per-wheel kerb ridge hits, the TC's throttle cut) is neutral here, not the TS car's: that car is a shadow
 *   driven with the same inputs that soon leaves V4's line (it went off and stopped at the first corners). The rest
 *   still reads through to the TS car's live telemetry (its prototype, not copied).
 *
 * The pose is drawn where the sim publishes it: no ride-height or CG offset is taken off here (the sim publishes the
 * car's model position, `model_position`).
 *
 * Nothing allocated per frame: one bridge per drawn car, its objects refreshed in place. No three.js import.
 */
import type { AeroNotices, CarTelemetry } from "@/types/f1";
import type { SimulatorCar, SimulatorWheel, TyreVisualState } from "./sim/simulator-car";
import type { GroundHit, GroundQuery, TrackSurfaceKind } from "./sim/f12026-car/TrackColliderQuery";
import type { F12026Channels, LiveTunerState, SurfaceType } from "@/types/f1";
import { wetnessFromWater } from "./sim/wet-tyres";
import { DRIVE_IN, DRIVE_OUT, type V4Driveline } from "./v4-driveline";
import { TURBO_IN, type V4Turbo } from "./v4-turbo";
import { AERO_MODE, AERO_QUEUE_FLAG, HUD_FLAG, HUD_OVERTAKE_STATE, HUD_TRACK_LIMIT_FLAG } from "./sim/transport/abi";
import { filterChassisG } from "./sim/chassis-g";
import { judgeAeroNotices } from "./sim/overtaking-rules";
import { lockShareOf } from "./sim/tyre-slide-fx";

/** The rigs' tyre order (FR, FL, RR, RL) as the sim's wheels (FL, FR, RL, RR): F12026CarSim's `VF_ORDER` */
export const VF_ORDER = [1, 0, 3, 2] as const;

/** What the bridge reads of a V4 pose (`CarPoseSlot`) */
export interface V4PoseLike {
  /** Un-extrapolated world position `[x, y, z]` (m) at the physics tick `wheelHubY` was sampled */
  readonly pos?: ArrayLike<number>;
  /** Un-extrapolated orientation `[x, y, z, w]` at the physics tick `wheelHubY` was sampled */
  readonly quat?: ArrayLike<number>;
  readonly vel: ArrayLike<number>;
  steerAngle: number;
  speedKmh: number;
  rpm: number;
  throttle: number;
  brake: number;
  gear: number;
  activeAeroMode: number;
  /** Per wheel in the sim's order (FL, FR, RL, RR) */
  readonly wheelSpinRad: ArrayLike<number>;
  readonly wheelHubY: ArrayLike<number>;
  readonly brakeDiscTempC: ArrayLike<number>;
  /** The road under each wheel (lc-track `SurfaceKind` codes, `SURFACE_CODES`): absent, the TS car's stand */
  readonly surfaceCodes?: ArrayLike<number>;
  /** Each wheel's combined slip (normalised, as `tireSlipRatio`) */
  readonly wheelSlipNorm?: ArrayLike<number>;
}

interface XYZ {
  x: number;
  y: number;
  z: number;
}
interface XYZW extends XYZ {
  w: number;
}

/** The TS car the bridge takes the corners' mounting points, tyre radii and the rest of the telemetry from */
export interface V4VisualBase {
  /** The page times the laps with its own clock (v4-lap-clock.ts): the sim's sector times are not the lap's */
  pageLapClock?: boolean;
  telemetry: CarTelemetry;
  tyreVisuals?: readonly TyreVisualState[];
  /** Road-wheel angle at full lock (rad) */
  maxSteerAngleRad: number;
  /** The wheels the engine drives (sim order: 0/1 the front pair, 2/3 the rear); the rear pair when not given */
  drivenWheels?: readonly [number, number];
  /** The car's mass without fuel as V4 runs it (kg): with V4's fuel, the mass the g's and the braking guide allow for */
  dryMassKg?: number;
  /** Whether the car's power unit runs the 2026 rules (the Boost and Overtake are two controls), from its config */
  rules2026?: boolean;
  /** Race control's live Low Grip Conditions (overrides stale `telemetry.lowGrip` when the TS shadow step is skipped) */
  lowGrip?: boolean;
}

/**
 * What the HUD runtime's telemetry (`SabHudRuntime.getSnapshot()`, V4's HudFrame) carries. Its lateral g is the sim's
 * (+ toward the car's left, the HudFrame's `lat_g`); its vertical g is not read (the frame's `vert_g` is not written)
 */
export type V4HudReadings = Pick<CarTelemetry, "mgukPowerKw" | "ersBatteryPercent"> &
  Partial<
    Pick<
      CarTelemetry,
      | "steering"
      | "lateralG"
      | "longitudinalG"
      | "wheelSlipRatios"
      | "wheelSlipAnglesDeg"
      | "wheelLoadsN"
      | "suspensionTravelMm"
      | "frontDownforceN"
      | "wheelKerbHit"
      | "kerbHitHz"
      | "engineStalled"
      | "clutch"
      | "lapInvalid"
      | "tireGrainLevel"
      | "tireBlisterLevel"
      | "trackDistanceM"
      | "trackProgress"
      | "lateralOffsetM"
      | "ffbTorqueNorm"
      | "fuelKg"
      | "tireTempsC"
      | "tireBandTempsC"
      | "tireWearPct"
      | "tirePressuresPsi"
      | "lapCount"
      | "currentLapTimeMs"
      | "lastLapTimeMs"
      | "bestLapTimeMs"
      | "sectorTimesMs"
      | "bestSectorTimesMs"
      | "lastLapValid"
      | "outLap"
    >
  >;

/** The HudFrame values telemetry has no place for (`SabHudRuntime.raw`) */
export interface V4HudRaw {
  /** The frame's sim time (s) */
  readonly simTimeS: number;
  /** `HUD_FLAG` bits */
  readonly flagBits: number;
  /** `AERO_QUEUE_FLAG` bits: V4's own DRS zone, whether its flaps may open, are open, or wait for the zone */
  readonly aeroQueueBits?: number;
  /** Each wheel's spin (rpm, + rolling forward), sim order */
  readonly wheelRpm?: ArrayLike<number>;
  /** The front's share of the brakes as it is now (0..1) and the water on the road (mm), for the turbo's boost */
  readonly brakeBiasFront?: number;
  readonly waterDepthMm?: number;
  /** The rubber on the road each tyre rolls over (0..1), for the tyres' dirt */
  readonly marblePickup?: ArrayLike<number>;
  /**
   * V4's own barrier time (s): summed by the sim each 500 Hz step against a barrier above 2 m/s, back to 0 when the car
   * is placed (HudFrame `wall_contact_s`, from 693ec1962). Absent: the bridge sums it from the frames' flag
   */
  readonly wallContactS?: number;
  /** `HUD_TRACK_LIMIT_FLAG` bits: latched wheel-off flags for car 0 (absent: fall back to pose `OFF_CODES`) */
  readonly trackLimitFlags?: number;
  /** Max signed metres each wheel's inboard edge exceeded track limits [FL, FR, RL, RR] */
  readonly wheelOffEdgeM?: ArrayLike<number>;
  /** Bitmask (bits 0..2) for valid completed sector entries in `sectorTimesMs` */
  readonly sectorTimesMsValid?: number;
  /** Completed sector times from the sim's HudFrame (ms; 0 when bit unset) */
  readonly sectorTimesMs?: ArrayLike<number>;
  /** Best sector times from the sim's HudFrame (ms; 0 when none) */
  readonly bestSectorTimesMs?: ArrayLike<number>;
  /** V4's Overtake for car 0 (`HUD_OVERTAKE_STATE`; NONE outside the 2026 straight-mode rules) */
  readonly overtakeState?: number;
  /** The grip the braking guide allows for on V4's tyres; 0 or NaN: not sent */
  readonly guideGrip?: number;
}

/** lc-track `SurfaceKind` codes (`SURFACE_CODES`) as the TS car names its wheels' surfaces (F12026CarSim's `surfaceType`) */
/** `from`'s first four numbers into `to` from `at` (a missing array leaves them as they are) */
function copy4(from: ArrayLike<number> | undefined, to: Float64Array, at: number): void {
  if (from && from.length >= 4) for (let j = 0; j < 4; j++) to[at + j] = from[j];
}

/** Degrees to radians */
const DEG = Math.PI / 180;
const SURFACE_OF_CODE: readonly SurfaceType[] = ["asphalt", "kerb", "kerb", "runoff", "asphalt", "grass", "runoff"];
/** The pit lane's code */
const PIT_LANE_CODE = 4;
/** The codes a tyre picks dirt up on, as `advanceTreadDirt` names them (gravel apart from the run-off, unlike above) */
const DIRT_OF_CODE: readonly string[] = ["", "", "", "runoff", "", "grass", "gravel"];
/** Codes past the track's edge: run-off, grass, gravel */
const OFF_CODES = (1 << 3) | (1 << 5) | (1 << 6);
const RPM_TO_RAD_S = Math.PI / 30;

const TWO_PI = Math.PI * 2;
const DRIVEN_REAR: readonly [number, number] = [2, 3];
/** No tyre dirt where none is worked out (`V4Driveline`): the shadow's (often in the grass) is not this car's */
const CLEAN_TYRES: [number, number, number, number] = [0, 0, 0, 0];
const GRAVITY = 9.81;
/** How slowly `verticalG` follows the wheel loads (s): the speed's downforce, not the road's bumps */
const LOAD_G_SLOW_TAU_S = 0.35;
// `V4VisualBridge.clock`'s slots
const TRAVEL_T = 0;
const LOAD_G_SLOW = 1;
const LOAD_G_FAST = 2;
const LOAD_T = 3;
const CLOCK_RESET = [NaN, 1, 1, NaN];
/** A spin step past this (rad/s) is a respawn, not the wheel's turn */
const MAX_SPIN_RATE_RAD_S = 1000;

/**
 * A point in the car frame the bridge writes a frame. Its own class, not an `{ x, y, z }` literal: every such literal in
 * the page shares one hidden class, and once other code (three.js's node builder does) stores a non-number in one, a
 * double stored in any of them is boxed (128 B a frame here)
 */
class InCar implements XYZ {
  x = 0;
  y = 0;
  z = 0;
}

/** A wheel as the player's skid marks, smoke and spray read it (`SimulatorWheel`), from V4 at the drawn pose */
interface FxWheel extends SimulatorWheel {
  /** The tyre's contact with the road (world) */
  readonly worldPos: InCar;
  /** The road's height under the hub (world Y), or the tyre's bottom with no road found */
  zRoad: number;
  surfaceKind: TrackSurfaceKind | undefined;
}

/**
 * (an object literal, as `newTyre`'s: a class instance's number fields took a new heap number on each store of a
 * fraction here, 16 B a field a wheel a frame)
 */
function newFxWheel(): FxWheel {
  return {
    worldPos: new InCar(),
    zRoad: 0,
    fzN: 0,
    combinedSlipNorm: 0,
    slideSpeedMs: 0,
    lockShare: 0,
    surfaceType: "asphalt",
    surfaceKind: undefined,
    spinVel: 0,
  };
}

/** The ground under a hub, filled by the ground query: its own class, for the reason `InCar` is (no three.js import here) */
class HitSlot implements GroundHit {
  height = 0;
  nx = 0;
  ny = 1;
  nz = 0;
  surface: GroundHit["surface"] = "road";
  grip = 1;
  props = null as unknown as GroundHit["props"];
  source = "";
}

function newTyre(): TyreVisualState {
  return {
    loadedRadiusM: 0.33,
    // A number from the start (NaN: V4 hasn't said), never undefined: a field written both ways is boxed each write
    r0M: Number.NaN,
    verticalDeflectionM: 0,
    lateralForceN: 0,
    camberRad: 0,
    contactInCar: new InCar(),
    hubInCar: new InCar(),
    hubRateInCarMs: 0,
    onRoad: false,
    spinRad: 0,
    spinVelRadS: 0,
    carcassDeflectionXM: 0,
    carcassDeflectionYM: 0,
  };
}

/** No wheel's brake released by the ABS (V4 publishes its lamp, not the cut per wheel) */
const NO_ABS_CUT: readonly [number, number, number, number] = [0, 0, 0, 0];

/**
 * The TS car's tuner state as it is now with no TC throttle cut or ABS release (V4 publishes neither): a view, read
 * through, since that car makes a new state object each step and copying one a frame boxed its numbers
 */
class TunerView implements ProxyHandler<object> {
  src: LiveTunerState | null = null;
  readonly view = new Proxy({}, this) as LiveTunerState;
  get(_target: object, key: string | symbol): unknown {
    if (key === "tcCutFraction") return 0;
    // (the ABS lamp is V4's; the shadow's own ABS would light the dashes' lamp with it)
    if (key === "absCutPerWheel") return NO_ABS_CUT;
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
 * The TS car's channels as they are now with V4's TC / ABS lamps and barrier contact (and its time): a view, read through, since the worker-hosted car
 * takes a new channels object with every other state and a view made on each (`Object.create`) allocated
 */
/**
 * The speed over which barrier contact counts toward `wallContactS` (m/s): the TS car's (F12026CarSim), so a car parked
 * against a wall breaks no rule
 */
const WALL_CONTACT_MIN_SPEED_MS = 2;
/** A sim-time gap between two frames longer than this (s) is not summed into the barrier time (a new session, a stall) */
const WALL_GAP_MAX_S = 0.25;

class ChannelsView implements ProxyHandler<object> {
  src: F12026Channels | null = null;
  bits = 0;
  /** V4's flap state (`AERO_QUEUE_FLAG`); -1: the frame gives none */
  aeroBits = -1;
  /** V4's barrier time (`wallContactS`), summed by the bridge */
  wallS = 0;
  /** The flap and Overtake notices judged where V4's car is (`V4VisualBridge.noticeAt`) */
  notices: AeroNotices | null = null;
  readonly view = new Proxy({}, this) as F12026Channels;
  get(_target: object, key: string | symbol): unknown {
    if (key === "tcActive") return (this.bits & HUD_FLAG.TC_ACTIVE) !== 0;
    if (key === "absActive") return (this.bits & HUD_FLAG.ABS_ACTIVE) !== 0;
    // (V4's body against a barrier: its FFB's wall knock and the pad's rumble read it)
    if (key === "wallContact") return (this.bits & HUD_FLAG.WALL_CONTACT) !== 0;
    // (V4's seconds against a barrier while moving, since the car was put down: the wall-touch rule's, as the TS car's)
    if (key === "wallContactS") return this.wallS;
    // (V4 has no barrier impact event: the TS car's would be the shadow's, arming the FFB's protection on its knocks)
    if (key === "wallImpact") return undefined;
    // (never the TS car's notices: it is told of them and judged somewhere else on the lap)
    if (key === "drsDetection" || key === "straightModeAhead" || key === "overtakeDetection") return this.notices?.[key] ?? null;
    if (this.aeroBits >= 0) {
      // (V4's flaps and zone: the sound cues and the cockpits' lamps)
      if (key === "CHANGED_DRS_OPEN") return (this.aeroBits & AERO_QUEUE_FLAG.OPEN) !== 0;
      if (key === "drsAvailable") return (this.aeroBits & AERO_QUEUE_FLAG.AVAILABLE) !== 0;
      if (key === "drsQueued") return (this.aeroBits & AERO_QUEUE_FLAG.QUEUED) !== 0;
      if (key === "drsZone") return (this.aeroBits & AERO_QUEUE_FLAG.ZONE) !== 0;
    }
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

export class V4VisualBridge {
  /** The car's tyres' unloaded radius as V4 runs them (front, rear, m; `tyre_radii_m` after its spawn); null: the TS car's */
  tyreR0: readonly [number, number] | null = null;
  /**
   * The player's car-to-car contact counter as V4 has it (a V4 field's contacts of its car 0: `V4AiField.playerCarContact`),
   * read each drawn frame into `telemetry.carContact`; none: no contact counted
   */
  contactSource: (() => CarTelemetry["carContact"]) | null = null;

  /** The car's turbo, its boost worked out from V4's engine speed and pedals (v4-turbo.ts); null: a car without one */
  turbo: V4Turbo | null = null;
  /** The car's shafts, motor, electric running and tyre dirt for its sounds (v4-driveline.ts); null: the car has none */
  driveline: V4Driveline | null = null;
  /** The setup's share of the wastegate's pressure (0.4..1) */
  wastegateShare = 1;

  /** The sim time V4's barrier time was last counted to (s; NaN: none yet) */
  private wallAtS = NaN;

  /** The car was put down again (a respawn): its barrier time and notices start over, as the TS car's on a placement */
  resetWallContact(): void {
    this.channels.wallS = 0;
    this.wallAtS = NaN;
    this.channels.notices = null;
    this.noticeFrom = NaN;
  }

  /** The lap fraction the notices were last judged to (NaN: none yet) */
  private noticeFrom = NaN;

  /**
   * The drawn car is at lap fraction `progress`: its flap and Overtake notices are judged there, with the driven car's
   * points (`aeroNoticePoints`) and race control, at V4's sim time
   */
  noticeAt(progress: number, car: Pick<SimulatorCar, "aeroNoticePoints" | "raceControl">): void {
    this.channels.notices ??= { drsDetection: null, straightModeAhead: null, overtakeDetection: null };
    const points = car.aeroNoticePoints?.();
    if (points) judgeAeroNotices(points, this.noticeFrom, progress, this.simTimeMs, car.raceControl, this.channels.notices);
    this.noticeFrom = progress;
  }

  /** V4's sim time at the last frame read (ms) */
  private simTimeMs = 0;

  /**
   * V4's body against a barrier while moving (from 2 m/s, as the TS car's channel): the sim time since the last frame
   * summed into `wallContactS`. By the sim's clock, so a pause adds nothing; a gap of more than WALL_GAP_MAX_S (a new
   * session, a stall) is not counted
   */
  private wallTime(t: CarTelemetry, raw: V4HudRaw | null): void {
    if (!raw) return;
    // The sim's own sum, step by step (no frame's flag sampled for a whole frame's time)
    if (raw.wallContactS !== undefined && Number.isFinite(raw.wallContactS)) {
      this.channels.wallS = Math.max(0, raw.wallContactS);
      this.wallAtS = raw.simTimeS;
      return;
    }
    const d = raw.simTimeS - this.wallAtS;
    this.wallAtS = raw.simTimeS;
    if ((raw.flagBits & HUD_FLAG.WALL_CONTACT) !== 0 && t.speedMs > WALL_CONTACT_MIN_SPEED_MS && d > 0 && d <= WALL_GAP_MAX_S) this.channels.wallS += d;
  }
  /** The rigs' tyres (FR, FL, RR, RL), refreshed by `update` */
  readonly tyres: readonly TyreVisualState[] = [newTyre(), newTyre(), newTyre(), newTyre()];
  /**
   * The wheels as the player's skid marks, smoke and spray read them (FR, FL, RR, RL, as `SimulatorWheel`s), refreshed
   * with `tyres`: each tyre's contact at the drawn pose and the road under it; V4's load, combined slip and surface;
   * the tread's slide and a braked wheel's lock from the HUD frame's slip ratio and angle (no load, no slide)
   */
  readonly wheels: readonly [SimulatorWheel, SimulatorWheel, SimulatorWheel, SimulatorWheel] = [newFxWheel(), newFxWheel(), newFxWheel(), newFxWheel()];
  /** The car's speed along its heading at the last `update` (m/s; V4's velocity on the drawn pose's forward) */
  forwardSpeedMs = 0;
  /** The HUD's wheel loads, slip ratios and slip angles (deg) for the effects' wheels, 4 each (`fxWheels`) */
  private readonly fxIn = new Float64Array(12);
  /**
   * The telemetry the rig draws, refreshed by `update`; null until the first. V4's readings are its own fields, the rest
   * read through to the TS car's telemetry (its prototype): read fields, never spread or list its keys
   */
  telemetry: CarTelemetry | null = null;
  private telemetryOf: CarTelemetry | null = null;
  /** The car's spin for a wheel with no spin of its own (rad): the rear left's */
  wheelRotationRad = 0;
  /** The bridge's own brake temperatures (the TS car's array is never written) */
  private readonly brakeTempsC: [number, number, number, number] = [0, 0, 0, 0];
  // The bridge's own per-wheel arrays and views (refreshed in place, never the TS car's)
  private readonly wheelSurfaces: [SurfaceType, SurfaceType, SurfaceType, SurfaceType] = ["asphalt", "asphalt", "asphalt", "asphalt"];
  private readonly dirtUnder: [string, string, string, string] = ["", "", "", ""];
  private readonly tireSlip: [number, number, number, number] = [0, 0, 0, 0];
  private readonly suspVelMs: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastTravelMm = new Float64Array(4);
  private readonly sectorTimes: [number, number, number] = [0, 0, 0];
  private readonly bestSectorTimes: [number | null, number | null, number | null] = [null, null, null];
  private readonly bestSectorCache = new Float64Array([-1, -1, -1]);
  /**
   * The clocks and filters (a typed array: a double kept in a field is boxed again on each store): the suspension
   * travel's sim time; Σ wheel load / weight slow (`verticalG`: 1 + downforce / weight) and fast (`chassisVerticalG`),
   * and their sim time
   */
  private readonly clock = new Float64Array([NaN, 1, 1, NaN]);
  /** The TS car's channels with V4's TC / ABS lamps over them */
  private readonly channels = new ChannelsView();
  /** The TS car's tuner state (its levels are the ones the sim was given) with no TC throttle cut of its own */
  private readonly tuner = new TunerView();
  private readonly lastSpin = new Float64Array(4);
  private hasLastSpin = false;
  /** (the query fills it in; no surface table imported for it, so no three.js comes with this module) */
  private readonly hit: GroundHit = new HitSlot();
  /** The point a hub's ground is queried at (x, z, probe height): `GroundQuery.queryAt` */
  private readonly groundAt = new Float64Array(3);

  /** The next update starts the wheels' spin rates over (a respawn, a new car) */
  reset(): void {
    this.hasLastSpin = false;
    this.clock.set(CLOCK_RESET);
    this.turbo?.reset();
    this.driveline?.reset();
  }

  /**
   * Refreshes `tyres`, `telemetry` and `wheelRotationRad` from V4's pose drawn at `pos` / `quat`. False (the tyres not
   * usable) when the TS car gives no corner mounting points (`tyreVisuals` with `hubInCar`): the telemetry is V4's all
   * the same
   */
  update(
    pose: V4PoseLike,
    pos: XYZ,
    quat: XYZW,
    base: V4VisualBase,
    ground: GroundQuery | null,
    dtS: number,
    hud?: V4HudReadings | null,
    raw?: V4HudRaw | null
  ): boolean {
    const src = base.tyreVisuals;
    let tyres = src !== undefined && src.length >= 4;
    for (let k = 0; k < 4 && tyres; k++) if (!src![k].hubInCar) tyres = false;
    if (tyres) {
      const { x: qx, y: qy, z: qz, w: qw } = quat;
      // The car's up in the world (the rotation's +Y)
      const upX = 2 * (qx * qy - qw * qz);
      const upY = 1 - 2 * (qx * qx + qz * qz);
      const upZ = 2 * (qy * qz + qw * qx);
      const upClamped = Math.max(0.5, upY);
      // Un-extrapolated snapshot pose (`pose.pos` / `pose.quat`) matching `pose.wheelHubY` so car-local hub height
      // (`hubInCar.y`) is immune to `vel.y * ΔleadS` extrapolation jitter on slopes and crests
      const pPos = pose.pos;
      const pQuat = pose.quat;
      const hasPosePos = pPos !== undefined && pPos.length >= 3 && Number.isFinite(pPos[0] + pPos[1] + pPos[2]);
      const hasPoseQuat = pQuat !== undefined && pQuat.length >= 4 && Number.isFinite(pQuat[0] + pQuat[1] + pQuat[2] + pQuat[3]);
      const py0 = hasPosePos ? pPos[1] : pos.y;
      const pqx = hasPoseQuat ? pQuat[0] : qx;
      const pqy = hasPoseQuat ? pQuat[1] : qy;
      const pqz = hasPoseQuat ? pQuat[2] : qz;
      const pqw = hasPoseQuat ? pQuat[3] : qw;
      const poseUpClamped = Math.max(0.5, 1 - 2 * (pqx * pqx + pqz * pqz));
      const rate = dtS > 0 && Number.isFinite(dtS) ? 1 / dtS : 0;
      const rpm = raw?.wheelRpm && raw.wheelRpm.length >= 4 ? raw.wheelRpm : null;
      for (let k = 0; k < 4; k++) {
        const i = VF_ORDER[k];
        const from = src![k];
        const out = this.tyres[k] as TyreVisualState & { contactInCar: XYZ; hubInCar: XYZ };
        const hp = from.hubInCar!;
        // The corner's mounting point in the world at the drawn pose (y 0 in the car frame)
        const wx = pos.x + rotX(qx, qy, qz, qw, hp.x, hp.z);
        const wy = pos.y + rotY(qx, qy, qz, qw, hp.x, hp.z);
        const wz = pos.z + rotZ(qx, qy, qz, qw, hp.x, hp.z);
        // The corner's mounting point height at the un-extrapolated physics tick (same tick as `pose.wheelHubY`)
        const pwy = py0 + rotY(pqx, pqy, pqz, pqw, hp.x, hp.z);
        // The tyre's undeflected radius: V4's where it has said (the car's real tyre), else as the TS car has it (its
        // loaded radius and deflection back together)
        const v4R0 = this.tyreR0 ? this.tyreR0[k < 2 ? 0 : 1] : Number.NaN;
        const r0 = v4R0 > 0.05 ? v4R0 : Math.max(0.1, (from.loadedRadiusM > 0 ? from.loadedRadiusM : 0.33) + Math.max(0, from.verticalDeflectionM));
        out.r0M = v4R0 > 0.05 ? v4R0 : Number.NaN;
        const hubWorldY = pose.wheelHubY[i];
        out.hubInCar.x = hp.x;
        out.hubInCar.z = hp.z;
        out.hubInCar.y = (hubWorldY - pwy) / poseUpClamped;
        out.hubRateInCarMs = 0;
        // Carry the wheel hub vertically with the drawn corner extrapolation so road queries and tyre contact
        // stay consistent with the extrapolated chassis on slopes and crests
        const drawnHubY = hubWorldY + (wy - pwy);
        // The bottom of the tyre: on the road under the hub while the road is within the tyre's radius
        let bottomY = drawnHubY - r0;
        let onRoad = false;
        const fx = this.wheels[k] as FxWheel;
        fx.surfaceKind = undefined;
        fx.zRoad = NaN;
        if (ground) {
          // (the hub's world x / z: the mounting point carried along the car's up to the hub)
          const lift = out.hubInCar.y;
          const hx = wx + upX * lift;
          const hz = wz + upZ * lift;
          const at = this.groundAt;
          at[0] = hx;
          at[1] = hz;
          at[2] = drawnHubY + 0.5;
          const found = ground.queryAt ? ground.queryAt(at, this.hit) : ground.query(hx, hz, drawnHubY + 0.5, this.hit);
          if (found) {
            fx.zRoad = this.hit.height;
            fx.surfaceKind = this.hit.surface;
          }
          if (found && (drawnHubY - this.hit.height) * Math.max(0.5, this.hit.ny) < r0) {
            bottomY = this.hit.height;
            onRoad = true;
          }
        }
        out.contactInCar.x = hp.x;
        out.contactInCar.z = hp.z;
        out.contactInCar.y = (bottomY - wy) / upClamped;
        out.onRoad = onRoad;
        // (the contact: the mounting point carried along the car's up to the tyre's bottom)
        const cy = out.contactInCar.y;
        fx.worldPos.x = wx + upX * cy;
        fx.worldPos.y = wy + upY * cy;
        fx.worldPos.z = wz + upZ * cy;
        if (!(fx.zRoad === fx.zRoad)) fx.zRoad = bottomY;
        out.loadedRadiusM = onRoad ? Math.max(0.05, drawnHubY - bottomY) : r0;
        out.verticalDeflectionM = onRoad ? Math.max(0, r0 - (drawnHubY - bottomY)) : 0;
        out.camberRad = from.camberRad;
        out.lateralForceN = 0;
        out.carcassDeflectionXM = 0;
        out.carcassDeflectionYM = 0;
        const spin = pose.wheelSpinRad[i];
        // The wheel's rate is the sim's own reading where the HUD frame has one. The angle's change over a drawn frame
        // is no rate: a frame the sim has not stepped for hands over the same angle, which read 0 (the rim's blur fell
        // out for that frame: wheel-blur.ts) and double on the next
        const own = rpm ? rpm[i] * RPM_TO_RAD_S : Number.NaN;
        if (Number.isFinite(own)) {
          out.spinVelRadS = own;
        } else if (this.hasLastSpin && rate > 0) {
          let d = (spin - this.lastSpin[i]) % TWO_PI;
          if (d > Math.PI) d -= TWO_PI;
          else if (d < -Math.PI) d += TWO_PI;
          const w = d * rate;
          out.spinVelRadS = Math.abs(w) < MAX_SPIN_RATE_RAD_S ? w : 0;
        } else {
          out.spinVelRadS = 0;
        }
        this.lastSpin[i] = spin;
        out.spinRad = spin;
        fx.spinVel = out.spinVelRadS;
      }
      this.hasLastSpin = true;
      this.wheelRotationRad = pose.wheelSpinRad[2];
    }
    // The telemetry: V4's own readings over the TS car's live telemetry (its prototype: read through, never copied,
    // so every other field is the TS car's as it is now)
    if (this.telemetryOf !== base.telemetry || this.telemetry === null) {
      this.telemetryOf = base.telemetry;
      this.telemetry = Object.create(base.telemetry) as CarTelemetry;
    }
    const t = this.telemetry;
    t.speedKmh = pose.speedKmh;
    t.speedMs = pose.speedKmh / 3.6;
    t.rpm = pose.rpm;
    t.gear = pose.gear;
    t.throttle = pose.throttle;
    t.brake = pose.brake;
    // V4's own steer (its HUD's `steer_norm`, −1..1 of its lock, + right); the pose's road-wheel angle over the TS car's
    // lock only without a HUD frame: the two cars' locks differ, so that reads short on a car whose V4 lock is smaller
    const hudSteer = hud?.steering;
    t.steering = hudSteer !== undefined && Number.isFinite(hudSteer) ? Math.max(-1, Math.min(1, hudSteer)) : steeringOf(pose.steerAngle, base.maxSteerAngleRad);
    t.activeAeroMode = pose.activeAeroMode === AERO_MODE.X_MODE ? "X_MODE" : "Z_MODE";
    // Telemetry order (FL, FR, RL, RR) is the sim's wheel order
    for (let j = 0; j < 4; j++) this.brakeTempsC[j] = Math.round(pose.brakeDiscTempC[j]);
    t.brakeTempsC = this.brakeTempsC;
    t.mgukPowerKw = hud ? hud.mgukPowerKw : base.telemetry.mgukPowerKw;
    t.ersBatteryPercent = hud ? hud.ersBatteryPercent : base.telemetry.ersBatteryPercent;
    this.surfaces(t, pose, raw ?? null);
    this.hudFields(t, base, hud ?? null, raw ?? null);
    this.fxWheels(pose, quat, hud ?? null);
    // (the sim's own sector times only where the page has no lap clock: beside the page's lap time they do not add up)
    if (hud) this.hudLapAndTyres(t, hud, base.pageLapClock ? null : raw ?? null);
    this.wallTime(t, raw ?? null);
    if (raw) this.simTimeMs = raw.simTimeS * 1000;
    this.overtakeLamp(t, base.telemetry, raw ?? null, base.lowGrip);
    if (raw) this.energy(t, base, raw);
    this.neutral(t, base, pose, hud ?? null, raw ?? null);
    return tyres;
  }

  /**
   * The Overtake lamp as V4 grants it (`overtake_state`), never the TS car's: that car judges its own copy of the drive,
   * somewhere else on the lap. Off in Low Grip, where V4 gives none. In use by the driver's press or while the Automatic
   * Overtake fires. No state (not the 2026 rules): the TS car's
   */
  private overtakeLamp(t: CarTelemetry, baseTel: CarTelemetry, raw: V4HudRaw | null, liveLowGrip?: boolean): void {
    const state = raw?.overtakeState ?? HUD_OVERTAKE_STATE.NONE;
    const v4 = state !== HUD_OVERTAKE_STATE.NONE;
    const lowGrip = liveLowGrip ?? baseTel.lowGrip;
    t.overtakeAvailable = v4 ? state !== HUD_OVERTAKE_STATE.UNAVAILABLE && lowGrip !== true : baseTel.overtakeAvailable;
    const auto = raw !== null && (raw.flagBits & HUD_FLAG.OVERTAKE_AUTO) !== 0;
    t.overtakeInUse = v4 ? state === HUD_OVERTAKE_STATE.IN_USE || auto : baseTel.overtakeInUse;
  }

  /**
   * What V4's motor is doing (`HudFrame.flag_bits`): the push, the Boost and the Automatic Overtake, never the TS car's
   * own. And what the braking guide allows for on V4's tyres (`guide_grip`; not sent: the TS car's)
   */
  private energy(t: CarTelemetry, base: V4VisualBase, raw: V4HudRaw): void {
    const bits = raw.flagBits;
    t.manualOverrideActive = (bits & HUD_FLAG.MOTOR_PUSH) !== 0;
    // (undefined on a car off the 2026 rules: the lamps tell the two kinds apart by it)
    if (base.rules2026 !== undefined) t.ersBoostActive = base.rules2026 ? (bits & HUD_FLAG.ERS_BOOST) !== 0 : undefined;
    t.overtakeAuto = (bits & HUD_FLAG.OVERTAKE_AUTO) !== 0;
    const grip = raw.guideGrip;
    t.guideGrip = grip !== undefined && grip > 0 && grip < Infinity ? grip : base.telemetry.guideGrip;
  }

  /** The driveline's inputs, its electric running and its tyres' dirt, ahead of the turbo's step */
  private beginDriveline(line: V4Driveline, t: CarTelemetry, pose: V4PoseLike, raw: V4HudRaw): void {
    const i = line.in;
    const codes = pose.surfaceCodes;
    let onPit = 0;
    if (codes && codes.length >= 4) {
      for (let j = 0; j < 4; j++) {
        if (codes[j] === PIT_LANE_CODE) onPit++;
        this.dirtUnder[j] = DIRT_OF_CODE[codes[j]] ?? "";
      }
    }
    i[DRIVE_IN.TIME] = raw.simTimeS;
    i[DRIVE_IN.SPEED_KMH] = t.speedKmh;
    i[DRIVE_IN.GEAR] = t.gear;
    i[DRIVE_IN.RPM] = t.rpm;
    i[DRIVE_IN.SOC] = t.ersBatteryPercent / 100;
    i[DRIVE_IN.PIT_WHEELS] = onPit;
    i[DRIVE_IN.STALLED] = (raw.flagBits & HUD_FLAG.ENGINE_STALLED) !== 0 ? 1 : 0;
    i[DRIVE_IN.SHAFT_RAD_S] = t.driveshaftRadS ?? 0;
    i[DRIVE_IN.MOTOR_KW] = t.mgukPowerKw;
    line.begin(this.dirtUnder, raw.marblePickup ?? null);
  }

  /** `t.turboBoostBar`: the boost pressure (absolute bar, 1 without a turbo) at V4's engine speed, pedals, gear and motor power */
  private boostBar(t: CarTelemetry, base: V4VisualBase, raw: V4HudRaw | null): void {
    const turbo = this.turbo;
    if (turbo === null) {
      t.turboBoostBar = 1;
      return;
    }
    if (raw === null) {
      t.turboBoostBar = turbo.bar[0];
      return;
    }
    const tuner = base.telemetry.liveTuner;
    const driven = base.drivenWheels ?? DRIVEN_REAR;
    const i = turbo.in;
    i[TURBO_IN.TIME] = raw.simTimeS;
    i[TURBO_IN.RPM] = t.rpm;
    i[TURBO_IN.THROTTLE] = t.throttle;
    i[TURBO_IN.BRAKE] = t.brake;
    i[TURBO_IN.GEAR] = t.gear;
    i[TURBO_IN.SPEED] = t.speedMs;
    i[TURBO_IN.WHEEL_RPM] = raw.wheelRpm ? 0.5 * (raw.wheelRpm[driven[0]] + raw.wheelRpm[driven[1]]) : 0;
    i[TURBO_IN.MOTOR_KW] = t.mgukPowerKw;
    i[TURBO_IN.SOC] = t.ersBatteryPercent / 100;
    i[TURBO_IN.BRAKE_BIAS] = raw.brakeBiasFront ?? (tuner?.brakeBiasPct ?? 60) / 100;
    i[TURBO_IN.ENGINE_MAP] = tuner?.engineMap ?? 1;
    i[TURBO_IN.WETNESS] = wetnessFromWater(raw.waterDepthMm ?? 0);
    i[TURBO_IN.WASTEGATE] = this.wastegateShare;
    i[TURBO_IN.STALLED] = (raw.flagBits & HUD_FLAG.ENGINE_STALLED) !== 0 || this.driveline?.electric ? 1 : 0;
    turbo.mode = base.telemetry.f12026?.performanceMode ?? "";
    turbo.step();
    t.turboBoostBar = turbo.bar[0];
  }

  /**
   * The effects' wheels' load, slip, slide, lock and surface (V4's, in its order FL, FR, RL, RR, to the rigs' FR, FL,
   * RR, RL). The slide and lock as the TS car's: the tread's speed over the road along the wheel (slip ratio × road
   * speed) and across it (road speed × sin slip angle); a wheel with no load slides and locks nothing
   */
  private fxWheels(pose: V4PoseLike, quat: XYZW, hud: V4HudReadings | null): void {
    const v = pose.vel;
    const { x: qx, y: qy, z: qz, w: qw } = quat;
    // (the drawn pose's forward, its +Z, in the world)
    const vx = v[0] * 2 * (qx * qz + qw * qy) + v[1] * 2 * (qy * qz - qw * qx) + v[2] * (1 - 2 * (qx * qx + qy * qy));
    this.forwardSpeedMs = Number.isFinite(vx) ? vx : 0;
    const road = Math.abs(this.forwardSpeedMs);
    // (the HUD's per-wheel arrays copied into the bridge's own doubles first: read straight from them in the sums
    // below, each wheel's numbers were new heap numbers, 128 B a frame)
    const fxIn = this.fxIn;
    fxIn.fill(NaN);
    if (hud) copy4(hud.wheelLoadsN, fxIn, 0);
    if (hud) copy4(hud.wheelSlipRatios, fxIn, 4);
    if (hud) copy4(hud.wheelSlipAnglesDeg, fxIn, 8);
    const slip = pose.wheelSlipNorm;
    for (let k = 0; k < 4; k++) {
      const i = VF_ORDER[k];
      const fx = this.wheels[k] as FxWheel;
      const fz = fxIn[i];
      fx.fzN = fz > 0 ? fz : 0;
      const n = slip ? slip[i] : NaN;
      fx.combinedSlipNorm = Number.isFinite(n) ? n : 0;
      fx.surfaceType = this.wheelSurfaces[i];
      const kappa = fxIn[4 + i];
      const alphaDeg = fxIn[8 + i];
      const slipX = Number.isFinite(kappa) ? kappa * road : 0;
      const slipY = Number.isFinite(alphaDeg) ? road * Math.sin(alphaDeg * DEG) : 0;
      fx.slideSpeedMs = fx.fzN > 0 ? Math.sqrt(slipX * slipX + slipY * slipY) : 0;
      fx.lockShare = fx.fzN > 0 ? lockShareOf(slipX, road) : 0;
    }
  }

  /** Each wheel's surface from V4's codes, and from them the kerb sides, the surface and off the track (latched HudFrame flags when available) */
  private surfaces(t: CarTelemetry, pose: V4PoseLike, raw: V4HudRaw | null): void {
    const codes = pose.surfaceCodes;
    const hasLatched = raw !== null && raw.trackLimitFlags !== undefined;
    const latchedAllFourOff = hasLatched ? ((raw.trackLimitFlags! & HUD_TRACK_LIMIT_FLAG.ALL_FOUR_OFF) !== 0) : false;
    if (codes && codes.length >= 4) {
      const ws = this.wheelSurfaces;
      let off = 0;
      for (let j = 0; j < 4; j++) {
        const c = codes[j];
        ws[j] = SURFACE_OF_CODE[c] ?? "asphalt";
        if (c >= 0 && c < 31 && (OFF_CODES & (1 << c)) !== 0) off++;
      }
      t.wheelSurfaces = ws;
      t.onKerbLeft = ws[0] === "kerb" || ws[2] === "kerb";
      t.onKerbRight = ws[1] === "kerb" || ws[3] === "kerb";
      t.surface = t.onKerbLeft || t.onKerbRight ? "kerb" : ws[0] === "grass" || ws[1] === "grass" ? "grass" : ws[0] === "runoff" || ws[1] === "runoff" ? "runoff" : "asphalt";
      // Prefer Rust's latched tread-edge flag when HudFrame provides it (catches brief 2 ms spikes and spares wheels
      // whose inboard tread is still on kerb/asphalt); fall back to pose centre-point OFF_CODES when no HudFrame is given.
      t.offTrack = hasLatched ? latchedAllFourOff : off === 4;
    } else if (hasLatched) {
      t.offTrack = latchedAllFourOff;
    }
    const slip = pose.wheelSlipNorm;
    if (slip && slip.length >= 4) {
      for (let j = 0; j < 4; j++) this.tireSlip[j] = Number.isFinite(slip[j]) ? slip[j] : 0;
      t.tireSlipRatio = this.tireSlip;
    }
  }

  /** What the HUD frame carries: g, the tyres' slip and load, suspension travel and rate, the lap, the driven wheels */
  private hudFields(t: CarTelemetry, base: V4VisualBase, hud: V4HudReadings | null, raw: V4HudRaw | null): void {
    if (hud) {
      const mass = base.dryMassKg !== undefined && hud.fuelKg !== undefined ? base.dryMassKg + hud.fuelKg : NaN;
      if (Number.isFinite(mass)) t.guideMassKg = mass;
      // (+ turning right, as the TS car's: the HUD runtime turns the sim's, + toward the car's left)
      if (hud.lateralG !== undefined && Number.isFinite(hud.lateralG)) t.lateralG = hud.lateralG;
      if (hud.longitudinalG !== undefined && Number.isFinite(hud.longitudinalG)) t.longitudinalG = hud.longitudinalG;
      if (hud.wheelSlipRatios) t.wheelSlipRatios = hud.wheelSlipRatios;
      if (hud.wheelSlipAnglesDeg) t.wheelSlipAnglesDeg = hud.wheelSlipAnglesDeg;
      if (hud.wheelLoadsN) {
        t.wheelLoadsN = hud.wheelLoadsN;
        this.loadG(hud.wheelLoadsN, t, raw);
      }
      if (hud.engineStalled !== undefined) t.engineStalled = hud.engineStalled;
      // (V4's clutch pedal as the HUD runtime turns it into engagement, for the telemetry feed: not the TS car's)
      if (hud.clutch !== undefined && Number.isFinite(hud.clutch)) t.clutch = hud.clutch;
      if (hud.lapInvalid !== undefined) t.lapInvalid = hud.lapInvalid;
      if (hud.trackDistanceM !== undefined && Number.isFinite(hud.trackDistanceM)) t.trackDistanceM = hud.trackDistanceM;
      if (hud.trackProgress !== undefined && Number.isFinite(hud.trackProgress)) t.trackProgress = hud.trackProgress;
      if (hud.lateralOffsetM !== undefined && Number.isFinite(hud.lateralOffsetM)) t.lateralOffsetM = hud.lateralOffsetM;
      const travel = hud.suspensionTravelMm;
      if (travel) {
        t.suspensionTravelMm = travel;
        // The rate from one HUD frame to the next by the sim's own clock (held between frames, 0 after a gap)
        const c = this.clock;
        if (raw !== null && Number.isFinite(raw.simTimeS) && raw.simTimeS !== c[TRAVEL_T]) {
          const now = raw.simTimeS;
          const dt = now - c[TRAVEL_T];
          const ok = dt > 0 && dt < 0.25;
          for (let j = 0; j < 4; j++) {
            this.suspVelMs[j] = ok ? (travel[j] - this.lastTravelMm[j]) / 1000 / dt : 0;
            this.lastTravelMm[j] = travel[j];
          }
          c[TRAVEL_T] = now;
        }
        t.suspensionVelocityMs = this.suspVelMs;
      }
    }
    // The driven wheels' mean speed (rad/s), as the TS car's shaft
    const rpm = raw?.wheelRpm;
    if (rpm && rpm.length >= 4) {
      // (indexed, not destructured: once the page has three.js's node builder loaded, `const [a, b] =` makes an iterator)
      const driven = base.drivenWheels ?? DRIVEN_REAR;
      const w = 0.5 * (rpm[driven[0]] + rpm[driven[1]]) * RPM_TO_RAD_S;
      t.driveshaftRadS = Number.isFinite(w) ? w : 0;
    }
  }

  /**
   * The lap's count, times, sectors and validity, fuel, tyre temperatures, wear and pressures and the force feedback's torque from the HUD
   * frame (a method of its own: one long one stopped being optimised whole, and boxed its numbers)
   */
  private hudLapAndTyres(t: CarTelemetry, hud: V4HudReadings, raw: V4HudRaw | null): void {
    if (hud.ffbTorqueNorm !== undefined && Number.isFinite(hud.ffbTorqueNorm)) t.ffbTorqueNorm = hud.ffbTorqueNorm;
    if (hud.fuelKg !== undefined && Number.isFinite(hud.fuelKg)) t.fuelKg = hud.fuelKg;
    if (hud.tireTempsC) t.tireTempsC = hud.tireTempsC;
    // (each tyre's three strips too: the wheel's screen shows the inner one)
    if (hud.tireBandTempsC) t.tireBandTempsC = hud.tireBandTempsC;
    if (hud.tireWearPct) t.tireWearPct = hud.tireWearPct;
    if (hud.tirePressuresPsi) t.tirePressuresPsi = hud.tirePressuresPsi;
    // (the drawn tyres' look reads these)
    if (hud.tireGrainLevel) t.tireGrainLevel = hud.tireGrainLevel;
    if (hud.tireBlisterLevel) t.tireBlisterLevel = hud.tireBlisterLevel;
    if (hud.lapCount !== undefined) t.lapCount = hud.lapCount;
    if (hud.currentLapTimeMs !== undefined && Number.isFinite(hud.currentLapTimeMs)) t.currentLapTimeMs = hud.currentLapTimeMs;
    // (number | null: stored only when it changes, about once a lap, as the HUD runtime does: a store boxes a number)
    if (hud.lastLapTimeMs !== undefined && t.lastLapTimeMs !== hud.lastLapTimeMs) t.lastLapTimeMs = hud.lastLapTimeMs;
    if (hud.bestLapTimeMs !== undefined && t.bestLapTimeMs !== hud.bestLapTimeMs) t.bestLapTimeMs = hud.bestLapTimeMs;
    if (raw && raw.sectorTimesMsValid !== undefined && raw.sectorTimesMsValid !== 0 && raw.sectorTimesMs && raw.sectorTimesMs.length >= 3) {
      const valid = raw.sectorTimesMsValid;
      const st = this.sectorTimes;
      const bs = this.bestSectorTimes;
      const bc = this.bestSectorCache;
      const rawBest = raw.bestSectorTimesMs;
      for (let i = 0; i < 3; i++) {
        st[i] = (valid & (1 << i)) !== 0 ? raw.sectorTimesMs[i] : 0;
        if (rawBest && rawBest.length >= 3) {
          const val = rawBest[i];
          const key = Number.isFinite(val) && val > 0 ? val : -1;
          if (key !== bc[i]) {
            bc[i] = key;
            bs[i] = key < 0 ? null : val;
          }
        }
      }
      t.sectorTimesMs = st;
      if (rawBest && rawBest.length >= 3) t.bestSectorTimesMs = bs;
      else if (hud.bestSectorTimesMs) t.bestSectorTimesMs = hud.bestSectorTimesMs;
    } else {
      if (hud.sectorTimesMs) t.sectorTimesMs = hud.sectorTimesMs;
      if (hud.bestSectorTimesMs) t.bestSectorTimesMs = hud.bestSectorTimesMs;
    }
    if (hud.lastLapValid !== undefined) t.lastLapValid = hud.lastLapValid;
    if (hud.outLap !== undefined) t.outLap = hud.outLap;
  }

  /**
   * The vertical g's from V4's wheel loads over the car's weight (`tel.guideMassKg`: its dry mass and V4's fuel), by the sim's clock:
   * `verticalG` as the TS car's (1 + downforce / weight, no bumps in it) is the ratio slowly followed; `chassisVerticalG`
   * (the tub's accelerometer: 1 g at a steady speed however hard downforce presses it, more over a bump, less over a
   * crest) is 1 plus what the ratio is above that, low-passed at 20 Hz as the TS car's (chassis-g.ts)
   */
  private loadG(loads: ArrayLike<number>, tel: CarTelemetry, raw: V4HudRaw | null): void {
    // (the clock read only once `raw` is known: `raw ? raw.simTimeS : NaN` boxed a double each frame)
    const massKg = tel.guideMassKg;
    if (raw === null || !(massKg !== undefined && massKg > 0)) return;
    const now = raw.simTimeS;
    const c = this.clock;
    if (!Number.isFinite(now) || now === c[LOAD_T]) return;
    const dt = now - c[LOAD_T];
    c[LOAD_T] = now;
    const ratio = (loads[0] + loads[1] + loads[2] + loads[3]) / (massKg * GRAVITY);
    if (!Number.isFinite(ratio)) return;
    if (!(dt > 0 && dt < 0.25)) {
      c[LOAD_G_SLOW] = ratio;
      c[LOAD_G_FAST] = 1;
      return;
    }
    c[LOAD_G_SLOW] += (ratio - c[LOAD_G_SLOW]) * (1 - Math.exp(-dt / LOAD_G_SLOW_TAU_S));
    c[LOAD_G_FAST] = filterChassisG(c[LOAD_G_FAST], 1 + ratio - c[LOAD_G_SLOW], dt);
  }

  /**
   * What V4 publishes through the HUD frame (front downforce, physical kerb hits) or works out from it (the turbo, the
   * driveline, the tyres' dirt), else neutral rather than the shadow's (the TC's throttle cut; kerb hits/downforce when
   * no HUD frame has arrived yet); car contacts V4's; the TC / ABS lamps V4's
   */
  private neutral(t: CarTelemetry, base: V4VisualBase, pose: V4PoseLike, hud: V4HudReadings | null, raw: V4HudRaw | null): void {
    const baseTel = base.telemetry;
    const c = this.clock;
    const loaded = Number.isFinite(c[LOAD_T]);
    t.verticalG = loaded ? c[LOAD_G_SLOW] : 1;
    t.chassisVerticalG = loaded ? c[LOAD_G_FAST] : 1;
    const line = this.driveline;
    if (line !== null && raw !== null) this.beginDriveline(line, t, pose, raw);
    this.boostBar(t, base, raw);
    if (line !== null && raw !== null) {
      line.in[DRIVE_IN.ENGINE_NM] = this.turbo ? this.turbo.engineNm[0] : 0;
      line.finish();
    }
    // (the shafts' torque where the engine's is known: a turbo car's. The gear whines go by the pedal without it)
    // (in branches, and the boost written by `boostBar` itself: a number that may also be undefined, or is returned, is
    // boxed on every frame drawn)
    if (line !== null && this.turbo !== null) t.driveshaftTorqueNm = line.out[DRIVE_OUT.SHAFT_NM];
    else t.driveshaftTorqueNm = undefined;
    if (line?.motorOnGearbox) t.mguRpm = line.out[DRIVE_OUT.MOTOR_RPM];
    else t.mguRpm = undefined;
    // Out of the pit box on the motor alone: the engine is off, and its speed reads none, as the TS car's
    t.iceOff = line !== null && line.electric;
    if (t.iceOff) t.rpm = 0;
    t.wheelKerbHit = hud?.wheelKerbHit;
    t.kerbHitHz = hud?.kerbHitHz;
    // Car-to-car contact: V4's own with the cars of a V4 field (`contactSource`), never the shadow's
    t.carContact = this.contactSource?.() ?? undefined;
    // V4's front aero downforce from the HUD frame when finite; NaN (neutral compensation) otherwise, never the shadow's
    // (in branches, never `hud?.frontDownforceN`: a double merged with undefined boxes 16 B on every frame drawn)
    if (hud !== null && hud.frontDownforceN !== undefined && Number.isFinite(hud.frontDownforceN)) {
      t.frontDownforceN = hud.frontDownforceN;
    } else {
      t.frontDownforceN = NaN;
    }
    t.tireDirtyLevel = line !== null ? line.dirt : CLEAN_TYRES;
    const ch = baseTel.f12026;
    if (ch) {
      this.channels.src = ch;
      this.channels.bits = raw ? raw.flagBits : 0;
      this.channels.aeroBits = raw?.aeroQueueBits ?? -1;
      t.f12026 = this.channels.view;
    } else {
      this.channels.src = null;
      t.f12026 = undefined;
    }
    const lt = baseTel.liveTuner;
    this.tuner.src = lt ?? null;
    t.liveTuner = lt ? this.tuner.view : undefined;
  }
}

/** V4's road-wheel steer (rad, + left: the sim's) as telemetry's steering (−1..1, + right) */
export function steeringOf(steerAngleRad: number, maxSteerAngleRad: number): number {
  if (!Number.isFinite(steerAngleRad) || !(maxSteerAngleRad > 1e-3)) return 0;
  return Math.max(-1, Math.min(1, -steerAngleRad / maxSteerAngleRad));
}

/** The car's forward (+Z) and left (+X) speeds (m/s) from a world velocity and the car's rotation */
export function bodyVelocity(vel: ArrayLike<number>, q: XYZW, out: { vxMs: number; vyMs: number }): void {
  const { x, y, z, w } = q;
  // The rotation's +Z and +X in the world
  const fx = 2 * (x * z + w * y);
  const fy = 2 * (y * z - w * x);
  const fz = 1 - 2 * (x * x + y * y);
  const lx = 1 - 2 * (y * y + z * z);
  const ly = 2 * (x * y + w * z);
  const lz = 2 * (x * z - w * y);
  out.vxMs = vel[0] * fx + vel[1] * fy + vel[2] * fz;
  out.vyMs = vel[0] * lx + vel[1] * ly + vel[2] * lz;
}

// The car-frame point (px, 0, pz) rotated by q, one world axis each
function rotX(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return (1 - 2 * (y * y + z * z)) * px + 2 * (x * z + w * y) * pz;
}
function rotY(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return 2 * (x * y + w * z) * px + 2 * (y * z - w * x) * pz;
}
function rotZ(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return 2 * (x * z - w * y) * px + (1 - 2 * (x * x + y * y)) * pz;
}
