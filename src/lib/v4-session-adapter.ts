/**
 * The V4 sim on `/play`: the game's physics, on every page. `?sim=sidecar`, `?sim=wasm-mt` or `?sim=wasm-st` in the
 * address picks how it runs, for testing (else the page chooses: `selectSimBackend`). drive-session.ts imports this
 * module on demand. Nothing is stored.
 *
 * While V4 runs, its player car (car 0) is the car that is drawn and that the camera follows, and the HUD reads its
 * shared buffer (`sabHud`, SabHudRuntime). The session's listeners of the drawn car read V4's telemetry too: the
 * engine and kerb sounds, pad rumble, the wheel's force (V4's own force feedback, worked out in the sim; off with
 * `?v4ffb=0` and on the native sidecar, where the TS car's is felt), the replay, the laps (V4's lap clock), the
 * spotter and the start and track-limit judges. The TypeScript sim keeps running underneath on the same inputs, as a
 * shadow for what V4 has no part of yet (the AI field, race control, the pit lane), and as the fallback: when V4
 * cannot start, the session carries on without it and says why in the console.
 *
 *   const v4 = await V4PlaySession.start({ search: location.search, car: () => ({ ... }), colliders: () => ..., ... });
 *   // each driving frame:  v4?.frame(inputs, dtS, nowMs);
 *   // each drawn frame:    if (v4?.drawnPose(renderCarPos, drawnQuat)) ... draw the car there, its wheels and
 *   //                      telemetry from v4.drawnVisuals(renderCarPos, drawnQuat, tsCar, ground, dtS)
 *   // the run starts over: v4?.respawn();       the session ends: await v4?.dispose();
 *
 * The session's car is read through `car()` each frame. Its first spawn waits for the track's colliders
 * (`colliders()`): the ground and walls go to the sim as LCTG / LCTW (to the native sidecar in base64 with the track
 * id, which it loads its own copy by only when they are over its 32 MiB message limit), and the sim's track
 * evolution starts over the circuit's lap (`trackLine()`'s length, the road at
 * `baseTrackTempC()`). A car with no built-in code has its config registered first (`registerCarConfigJson`, the JSON of
 * `serializeCarConfigEnvelopeJson`: the config with the garage's fuel, toe, steering ratio and cockpit diff beside it), then the garage setup goes on as LCS4 (`applySetup`, clamped to the car's sheet) and car
 * 0 is spawned at the TS car's pose and speed. A new car, a new setup, or `respawn()` (the run started over: a reset,
 * a teleport, a restart) does that again at the car's pose then; until the sim has published a pose from after that
 * spawn, `drawnPose()` gives none (the TS car is drawn), so the car before it never shows. A circuit with no road
 * collider leaves V4 on flat ground, which would not match the circuit drawn: V4 does not drive the drawn car or the
 * HUD there.
 *
 * The HUD: the session hands its runtime over (`onSabHud`) once V4 runs, and back (null) when V4 will not drive the
 * drawn car (flat ground, a failure, the end) or the page is not driving it (`setHudDriving(false)`: a replay, watching
 * another car), where the TS sim's telemetry is the HUD's. Only a change is told, never a frame that changes nothing.
 *
 * On WebGPU (a `webgpuKit` given) the sim's track flux is made on the page's renderer and the road reads it
 * (asphalt.ts): the circuit's samples are baked once into the flux's lap coordinates, and the road takes the flux in
 * while the sim publishes sectors (the asphalt's weight is 0 until then, and on WebGL nothing is made).
 *
 * Inputs: pedals, the steer (the rim's or stick's, else the keys'), the clutch when it is worked, the handbrake when
 * bound, and the buttons. The sim takes buttons as held and finds the presses itself, and its worker folds waiting
 * commands into the newest, so a one-frame press (gear up, the aero flap, Overtake) is kept in every command until the
 * sim has read one that carries it. In copy mode (no SharedArrayBuffer) the worker reads its own copy of each command
 * and the page never sees `cmd_read_seq` move, but each command is a message of its own there and none is folded: a
 * press is held `PRESS_HOLD_MS` there. Over a shared buffer it is held as long as the sim takes to read it.
 *
 * No static three.js import: poses are written into the caller's vectors.
 */
import type { ControlInputs, TireCompound, VehicleModelId } from "@/types/f1";
import { damageStatusFromFrame, newDamageStatus, type SabHudRuntime } from "@/components/hud/sab-hud-source";
import type { PlayerDamageStatus } from "@/types/f1";
import type { CarTelemetry } from "@/types/f1";
import type { CameraRigCar } from "@/lib/render/camera-rig";
import type { LedPlayerCar } from "@/lib/render/display-lead";
import type { WebHidFfb } from "./input/webhid-ffb";
import type { TrackFluxCoords, TrackFluxLine, V4AsphaltFlux } from "./render/webgpu";
import type { TrackFluxFactory } from "./render/v4-session-hook";
import type { SpawnPose } from "./sim/transport/v4-transport";
import { type PlaceRoad, V4PlaceDoor } from "./v4-place-door";
import { pctScale, type ChassisSetup } from "./sim/car-setup";
import type { TrackColliderBuffers, TrackWallBuffers } from "./sim/f12026-car/TrackColliderQuery";
import { type CarPhysicsConfig, F12026_CAR_CONFIG } from "./sim/f12026-car/F12026CarConfig";
import { LC26_TUNED_CONFIG } from "./sim/f12026-car/Lc26Tune";
import { LC25_CAR_CONFIG } from "./sim/f12025-car/Lc25Config";
import { AMG_GT3_CONFIG } from "./sim/gt3/AmgGt3Config";
import { LC_GT3_CONFIG } from "./sim/gt3/LcGt3Config";
import { BMW_M6_GT3_CONFIG } from "./sim/gt3/BmwM6Gt3Config";
import { MX5_GT4_CONFIG } from "./sim/gt3/Mx5Gt4Config";
import { ASTON_VANTAGE_GTE_CONFIG } from "./sim/gt3/AstonVantageGteConfig";
import { PORSCHE_911_RSR_CONFIG } from "./sim/gt3/Porsche911RsrConfig";
import { FERRARI_488_GTE_CONFIG } from "./sim/gt3/Ferrari488GteConfig";
import { NISSAN_GTR_GT1_CONFIG } from "./sim/gt3/NissanGtrGt1Config";
import { SUZUKI_LIANA_CONFIG } from "./sim/road/SuzukiLianaConfig";
import { MTR_496R_CONFIG } from "./sim/proto/Mtr496rConfig";
import { ZONDA_C12R_CONFIG } from "./sim/proto/ZondaC12rConfig";
import { LIGIER_JSP4_CONFIG } from "./sim/proto/LigierJsp4Config";
import { AUDI_R8_HIT_CONFIG } from "./sim/proto/AudiR8HitConfig";
import { ORECA_07_CONFIG } from "./sim/proto/Oreca07Config";
import { VANWALL_680_CONFIG } from "./sim/proto/Vanwall680Config";
import { LC_LMDH_CONFIG } from "./sim/proto/LcLmdhConfig";
import { NISSAN_R33_CONFIG } from "./sim/classic/NissanR33Config";
import { NISSAN_R32_CONFIG } from "./sim/classic/NissanR32Config";
import { BMW_M1_PROCAR_CONFIG } from "./sim/classic/BmwM1ProcarConfig";
import { CHAPARRAL_2D_67_CONFIG, CHAPARRAL_2D_CONFIG } from "./sim/classic/Chaparral2dConfig";
import { PORSCHE_934_RSR_CONFIG } from "./sim/classic/Porsche934RsrConfig";
import { COPA_MONTANA_CONFIG } from "./sim/stock/CopaMontanaConfig";
import { F12007_CONFIG } from "./sim/f1-2007/F12007Config";
import { VW_SCIROCCO_CONFIG } from "./sim/road/VwSciroccoConfig";
import { KA100_KART_CONFIG } from "./sim/kart/Ka100Config";
import { MCLAREN_MP4_13_CONFIG } from "./sim/formula/McLarenMp413Config";
import { FR35_CONFIG } from "./sim/formula/Fr35Config";
import { MX5_CUP_CONFIG } from "./sim/gt3/Mx5CupConfig";
import { EURO_NASCAR_CONFIG } from "./sim/stock/EuroNascarConfig";
import { DIABLO_SE30_JOTA_CONFIG } from "./sim/road/DiabloSe30JotaConfig";
import { KOENIGSEGG_AGERA_RS_CONFIG } from "./sim/road/KoenigseggAgeraRsSim";
import { LEGENDS_CAR_CONFIG } from "./sim/stock/LegendsCarConfig";
import { CAT04_CONFIG } from "./sim/fs/Cat04Config";
import { type AcquiredSlot, FieldFrame, FIXED_DT_S, HudFrame, INPUT_FLAG, InputCommand, type InputCommandView, POSE_FLAG, type SimSharedBufferView } from "./sim/transport/abi";
import { HAND_BACK_CALL, MAX_COMMAND_DT_S, MAX_STEPS_PER_CALL } from "./sim/transport/wasm-sim-worker";
import { WorkerCarry } from "./v4-worker-carry";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { carConfigToJson, isBuiltinVehicleCode, vehicleCodeOf } from "./sim/transport/vehicle-codes";
import { tyreGripLayers, type TyreGripLayers } from "./sim/tyre-grip-temp";
import { V4_BRAKE_PEAKS } from "./sim/gamepad-haptics";
import { worstBrakingSlip } from "./sim/tyre-slip";
import type { CarPoseSlot } from "./render/v4-sab-bridge";
import type { V4FfbFeed } from "./input/v4-ffb";
import type { GroundQuery } from "./sim/f12026-car/TrackColliderQuery";
import { PlankProbe } from "./sim/plank-probe";
import type { SparkingCar } from "./render/floor-sparks";
import { bodyVelocity, V4VisualBridge, type V4HudReadings, type V4VisualBase } from "./v4-visual-bridge";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import { circuitJson, newV4SessionState, V4SessionSync, type V4CircuitRules, type V4DamageLevel, type V4SessionState } from "./v4-session-inputs";
import type { V4SessionInput } from "./sim/transport/session-inputs";
import type { V4DrawWaitSlot } from "./v4-draw-wait";
import { V4OwnCars, type V4CarPlan } from "./v4-own-cars";
import { V4Driveline } from "./v4-driveline";
import { V4Turbo } from "./v4-turbo";
import { V4DriveController, type V4DriveStartOptions, type V4DriveStartResult } from "./v4-drive-controller";

const DRIVEN_REAR: readonly [number, number] = [2, 3];
const DRIVEN_FRONT: readonly [number, number] = [0, 1];

/** Each car's physics, as the TS sim runs it (the same objects: nothing is copied) */
const CAR_CONFIGS: Readonly<Record<VehicleModelId, CarPhysicsConfig>> = {
  lc26: LC26_TUNED_CONFIG as unknown as CarPhysicsConfig,
  lc25: LC25_CAR_CONFIG as unknown as CarPhysicsConfig,
  "f12026-car": F12026_CAR_CONFIG as unknown as CarPhysicsConfig,
  "amg-gt3": AMG_GT3_CONFIG as unknown as CarPhysicsConfig,
  "lc-gt3": LC_GT3_CONFIG as unknown as CarPhysicsConfig,
  "bmw-m6-gt3": BMW_M6_GT3_CONFIG as unknown as CarPhysicsConfig,
  "mx5-gt4": MX5_GT4_CONFIG as unknown as CarPhysicsConfig,
  "aston-vantage-gte": ASTON_VANTAGE_GTE_CONFIG as unknown as CarPhysicsConfig,
  "porsche-911-rsr": PORSCHE_911_RSR_CONFIG as unknown as CarPhysicsConfig,
  "ferrari-488-gte": FERRARI_488_GTE_CONFIG as unknown as CarPhysicsConfig,
  "nissan-gtr-gt1": NISSAN_GTR_GT1_CONFIG as unknown as CarPhysicsConfig,
  liana: SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig,
  "mtr-496r": MTR_496R_CONFIG as unknown as CarPhysicsConfig,
  "zonda-c12r": ZONDA_C12R_CONFIG as unknown as CarPhysicsConfig,
  "ligier-jsp4": LIGIER_JSP4_CONFIG as unknown as CarPhysicsConfig,
  "audi-r8-hit": AUDI_R8_HIT_CONFIG as unknown as CarPhysicsConfig,
  "oreca-07": ORECA_07_CONFIG as unknown as CarPhysicsConfig,
  "vanwall-680": VANWALL_680_CONFIG as unknown as CarPhysicsConfig,
  "lc-lmdh": LC_LMDH_CONFIG as unknown as CarPhysicsConfig,
  "nissan-r33-jgtc": NISSAN_R33_CONFIG as unknown as CarPhysicsConfig,
  "nissan-r32-jtcc": NISSAN_R32_CONFIG as unknown as CarPhysicsConfig,
  "bmw-m1-procar": BMW_M1_PROCAR_CONFIG as unknown as CarPhysicsConfig,
  "vw-scirocco-gtx": VW_SCIROCCO_CONFIG as unknown as CarPhysicsConfig,
  "chaparral-2d": CHAPARRAL_2D_CONFIG as unknown as CarPhysicsConfig,
  "chaparral-2d-67": CHAPARRAL_2D_67_CONFIG as unknown as CarPhysicsConfig,
  "porsche-934-rsr": PORSCHE_934_RSR_CONFIG as unknown as CarPhysicsConfig,
  "copa-montana": COPA_MONTANA_CONFIG as unknown as CarPhysicsConfig,
  "f1-2007": F12007_CONFIG as unknown as CarPhysicsConfig,
  cat04: CAT04_CONFIG as unknown as CarPhysicsConfig,
  ka100: KA100_KART_CONFIG as unknown as CarPhysicsConfig,
  "mclaren-mp4-13": MCLAREN_MP4_13_CONFIG as unknown as CarPhysicsConfig,
  "fr35-2014": FR35_CONFIG as unknown as CarPhysicsConfig,
  "mx5-cup": MX5_CUP_CONFIG as unknown as CarPhysicsConfig,
  euronascar: EURO_NASCAR_CONFIG as unknown as CarPhysicsConfig,
  "lamborghini-diablo-se30-jota": DIABLO_SE30_JOTA_CONFIG as unknown as CarPhysicsConfig,
  "koenigsegg-agera-rs": KOENIGSEGG_AGERA_RS_CONFIG as unknown as CarPhysicsConfig,
  "legends-car": LEGENDS_CAR_CONFIG as unknown as CarPhysicsConfig,
};

/** A car's physics as the TS sim runs it */
export function v4CarConfig(vehicle: VehicleModelId): CarPhysicsConfig | undefined {
  return CAR_CONFIGS[vehicle];
}

/**
 * The mass V4 laid over a car's config (kg without fuel; `v4_coverage_json`'s `calibration.massKg`), null where it laid
 * none (the car runs its config's) or the readout does not say
 */
export function v4AppliedMassKg(coverage: Record<string, unknown> | null): number | null {
  const kg = (coverage?.calibration as { massKg?: unknown } | undefined)?.massKg;
  return typeof kg === "number" && Number.isFinite(kg) && kg > 0 ? kg : null;
}

/** The config JSON `registerCarConfigJson` takes for a car (carConfigToJson of the config the TS sim runs) */
export function serializeCarConfigJson(vehicle: VehicleModelId): string {
  const config = CAR_CONFIGS[vehicle];
  if (!config) throw new Error(`serializeCarConfigJson: no config for ${String(vehicle)}`);
  return carConfigToJson(config);
}

const tyreGripByConfig = new WeakMap<CarPhysicsConfig, TyreGripLayers>();
/**
 * A car's tyres as the V4 HUD reads their grip temperature (tyre-grip-temp.ts `tyreGripLayers`), from its first
 * compound: every car's compounds agree on it (src/components/hud/v4-tyre-grip-temp-test.ts). `own`: a converted car's
 * own physics
 */
export function v4HudTyreGrip(vehicle: VehicleModelId, own?: CarSimProfile | null): TyreGripLayers | null {
  const config = own?.config ?? CAR_CONFIGS[vehicle];
  if (!config) return null;
  let layers = tyreGripByConfig.get(config);
  if (!layers) {
    const first = Object.values(config.tyreCompounds)[0];
    if (!first) return null;
    layers = tyreGripLayers(first);
    tyreGripByConfig.set(config, layers);
  }
  return layers;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
  set(x: number, y: number, z: number): unknown;
}
export interface QuatLike {
  x: number;
  y: number;
  z: number;
  w: number;
  set(x: number, y: number, z: number, w: number): unknown;
}

/** The session's car as the TS sim has it, read each frame */
export interface V4PlayCar {
  vehicle: VehicleModelId;
  /** A converted car's own physics, made on `vehicle` (the same object while the car is the same); none: the model's */
  own?: CarSimProfile | null;
  chassis: ChassisSetup;
  position: { x: number; y: number; z: number };
  quaternion: { x: number; y: number; z: number; w: number };
  speedMs: number;
}

export interface V4TrackColliders {
  ground: TrackColliderBuffers | null;
  walls: TrackWallBuffers | null;
}

export interface V4PlayOptions {
  /** The page's query string */
  search: string | null | undefined;
  /** The track's id, for the native sidecar */
  trackId?: string;
  car: () => V4PlayCar;
  /** The track's colliders, null until the circuit is in */
  colliders: () => V4TrackColliders | null;
  /** Kept off the wheel while the native sidecar holds it */
  webHidFfb?: Pick<WebHidFfb, "setNativeFfbSuppressed"> | null;
  /** The HUD runtime once the sim runs, and null when it stops */
  onSabHud?: (hud: SabHudRuntime | null) => void;
  /** V4 will not drive this session: it could not start or set the car up, stopped, or the circuit has no road for it. Told once */
  onUnavailable?: (kind: "failed" | "circuit", why: string) => void;
  /** V4 would not take the own physics of a car (a mod's), the player's or an AI car's, and drives it on its model's. Told once a car */
  onOwnRefused?: (own: CarSimProfile, why: string) => void;
  /** Told each step of the sim's start (v4-start-wait.ts) */
  onStart?: V4DriveStartOptions["onStart"];
  /** The page's session has ended meanwhile (another circuit picked while V4 starts) */
  abandoned?: V4DriveStartOptions["abandoned"];
  /** The circuit's and the cars' files are coming in */
  lineBusy?: V4DriveStartOptions["lineBusy"];
  log?: Pick<Console, "info" | "warn">;
  /**
   * The page's renderer and the WebGPU kit, read when V4 starts (null kit: WebGL, no track flux and the renderer not
   * passed on, so nothing WebGPU loads)
   */
  renderer?: () => unknown;
  webgpuKit?: () => V4WebGPUKit | null;
  /** The circuit's samples, for the flux's lap coordinates on the road; its length starts the sim's track evolution */
  trackLine?: () => TrackFluxLine | null;
  /** The circuit's road, where a car whose place is not a number goes (v4-place-door.ts) */
  road?: () => PlaceRoad | null;
  /**
   * The telemetry the V4 HUD's snapshot starts from (read once, when V4 starts): the TS car's, so every field a layout
   * reads is there; the fields the sim's HudFrame carries are V4's from the first frame on
   */
  hudBase?: () => CarTelemetry | null;
  /**
   * The page's car telemetry as it is now, whose session fields (race control, the race, the pit, the MFD's tuner, the
   * car's channels) the V4 HUD carries each frame (`SabHudRuntime.setSessionSource`); absent: they stay as `hudBase`
   * had them
   */
  hudSession?: () => CarTelemetry | null;
  /**
   * The driven car's telemetry as the page has it now (V4's, as drawn last), for what the HUD shows and the sim's frame
   * does not carry: its sector, corner and slope, the pit lane, the others round it, the Boost and Overtake controls;
   * absent: `hudSession`'s
   */
  hudDriven?: () => CarTelemetry | null;
  /**
   * The player's car-to-car contact counter as V4 has it (a V4 field's contacts of car 0), for the drawn car's
   * `telemetry.carContact`; absent or undefined: none
   */
  carContact?: () => CarTelemetry["carContact"];
  /** The road's temperature the track evolution starts from (°C; default `DEFAULT_BASE_TRACK_TEMP_C`) */
  baseTrackTempC?: () => number | null;
  /**
   * The circuit as V4's AI track (`aiTrackJson`, v4-field-link.ts): the car's place on the lap. V4 has no other place for
   * it, so without this every tyre has the grip of an even road, no DRS or Straight Mode zone ever opens and a lap's
   * energy is never reset. Null: none
   */
  lapTrack?: () => string | null;
  /** The racing line of the car set up (`fieldLine`, v4-field-link.ts), where the road's rubber lies for it; null: none */
  playerLine?: () => Float64Array | null;
  /**
   * What the session has told the game's car (v4-session-inputs.ts), read each frame and sent to the sim when it
   * changes: the TS car's `v4SessionState`, the circuit it was built with (`v4CircuitRules`, once per circuit) and the
   * circuit's air (`v4AirDensity27`). Absent: V4 runs on its own defaults
   */
  session?: V4PlaySessionSource | null;
  /** Tests: the controller, and what its start gets besides the above */
  controller?: V4DriveController;
  startOptions?: Partial<V4DriveStartOptions>;
}

/** Where the session inputs come from (the TS car, which the session tells every one of them, and the page's damage) */
export interface V4PlaySessionSource {
  /** Fills `out`; false when there is nothing to read (no car) */
  state(out: V4SessionState): boolean;
  /** The damage level the page judges the player's car by now (Practice Damage, or the race's) */
  damageLevel(): V4DamageLevel;
  /** The circuit as the TS car is built with it; null when there is none */
  circuit(): V4CircuitRules | null;
  /** The circuit's air at 27 °C (kg/m³); null for the sim's own */
  airDensity27(): number | null;
}

/** The road's temperature the track evolution starts from when the page gives none (°C; lc-ai's `DEFAULT_TRACK_TEMP_C`) */
export const DEFAULT_BASE_TRACK_TEMP_C = 30;

/** What V4 takes of the WebGPU kit (webgpu/index.ts) */
export interface V4WebGPUKit {
  createTrackFlux: TrackFluxFactory;
  v4Asphalt: V4AsphaltFlux;
}

/** The heading of a rotation: the sim's yaw, forward `(sin yaw, cos yaw)` in XZ (lc-ai's `forward_xz`) */
export function yawOfQuaternion(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
}

const F = InputCommand.f;
/** Buttons that are one-frame presses on the page */
const PRESS_BITS = INPUT_FLAG.SHIFT_UP | INPUT_FLAG.SHIFT_DOWN | INPUT_FLAG.NEUTRAL | INPUT_FLAG.SELECT_REVERSE | INPUT_FLAG.SELECT_FIRST | INPUT_FLAG.TOGGLE_AERO | INPUT_FLAG.OVERTAKE;
/** How long a press is held when the page cannot see the sim read it (copy mode): about a real button's tap */
export const PRESS_HOLD_MS = 50;
/**
 * Furthest `drawnPose()` carries V4's pose forward (s): a frame or two of commands the worker has not yet run, never a
 * stall (display-lead.ts's cap)
 */
export const POSE_LEAD_MAX_S = 0.05;
/**
 * Commands remembered for it: a pose is behind by up to the worker's running command and the one waiting, 100 ms of
 * sim each, some 33 frames of a 165 Hz screen
 */
const SENT_RING = 64;
/** Most the page waits for the HUD of a pose it read between the worker's two publishes (ms) */
const POSE_HUD_SKEW_MS = 0.25;

/** The buttons of a frame's inputs as `INPUT_FLAG` bits */
export function inputFlagsOf(inputs: Partial<ControlInputs>): number {
  let f = 0;
  if (inputs.shiftUp) f |= INPUT_FLAG.SHIFT_UP;
  if (inputs.shiftDown) f |= INPUT_FLAG.SHIFT_DOWN;
  if (inputs.neutral) f |= INPUT_FLAG.NEUTRAL;
  if (inputs.selectGear === -1) f |= INPUT_FLAG.SELECT_REVERSE;
  if (inputs.selectGear === 1) f |= INPUT_FLAG.SELECT_FIRST;
  if (inputs.toggleXMode) f |= INPUT_FLAG.TOGGLE_AERO;
  if (inputs.overtake) f |= INPUT_FLAG.OVERTAKE;
  if (inputs.manualOverride) f |= INPUT_FLAG.MANUAL_OVERRIDE;
  if (inputs.steerRim) f |= INPUT_FLAG.STEER_RIM;
  // The clutch counts whatever works it. With none bound, `clutchBound` false only leaves the car on its automatic clutch
  // (the driver layer's `auto_clutch`), and Gear up held as a manual start's clutch still opens it, as on the game's own car
  if (inputs.clutch !== undefined) f |= INPUT_FLAG.CLUTCH_BOUND;
  if (inputs.handbrake !== undefined) f |= INPUT_FLAG.HANDBRAKE_BOUND;
  if (inputs.pitLimiter) f |= INPUT_FLAG.PIT_LIMITER;
  return f;
}

const isShared = (b: ArrayBufferLike): boolean => typeof SharedArrayBuffer === "function" && b instanceof SharedArrayBuffer;
const clamp1 = (v: number): number => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
const unit = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** The steer the sim drives with (−1..1, + right): a rim's or stick's as given, else the keys' */
export function steerOf(inputs: Partial<ControlInputs>): number {
  if (inputs.analogSteer !== undefined) return clamp1(inputs.analogSteer);
  if (inputs.padSteer !== undefined) return clamp1(inputs.padSteer);
  if (inputs.kbSteer !== undefined && inputs.kbSteer !== 0) return clamp1(inputs.kbSteer);
  return clamp1((inputs.steerRight || 0) - (inputs.steerLeft || 0));
}

type Phase = "waiting" | "configuring" | "ready" | "failed";

export class V4PlaySession {
  /** Starts V4: null when it could not start (logged, nothing left over) */
  static async start(opts: V4PlayOptions): Promise<V4PlaySession | null> {
    const log = opts.log ?? console;
    const car = opts.car();
    const drive = opts.controller ?? new V4DriveController();
    const kit = opts.webgpuKit?.() ?? null;
    const renderer = kit ? opts.renderer?.() : undefined;
    const hudBase = opts.hudBase?.() ?? null;
    let res: V4DriveStartResult;
    try {
      res = await drive.start({
        ...(kit ? { renderer, webgpuKit: { createTrackFlux: kit.createTrackFlux } } : {}),
        ...opts.startOptions,
        ...(hudBase ? { hudOptions: { ...opts.startOptions?.hudOptions, base: hudBase } } : {}),
        vehicle: car.vehicle,
        search: opts.search,
        webHidFfb: opts.webHidFfb ?? null,
        onStart: opts.onStart,
        abandoned: opts.abandoned,
        lineBusy: opts.lineBusy,
      });
    } catch (err) {
      log.warn("[sim] V4 could not start:", err);
      await drive.dispose();
      opts.onUnavailable?.("failed", err instanceof Error ? err.message : String(err));
      return null;
    }
    log.info(`[sim] V4 on ${res.backend}${res.fallbackReason ? ` (${res.fallbackReason})` : ""}`);
    const session = new V4PlaySession(drive, opts, log, kit, renderer);
    session.syncHud();
    return session;
  }

  private phase: Phase = "waiting";
  private spawnedVehicle: VehicleModelId | null = null;
  /** The converted car's own physics car 0 was spawned on */
  private spawnedOwn: CarSimProfile | null = null;
  /** The car whose racing line V4 has been given */
  private lineOf: VehicleModelId | null = null;
  private spawnedChassis: ChassisSetup | null = null;
  private registered = new Set<number>();
  /** V4 has measured what its driver may plan the spawned car's own physics on */
  private ownPlanned = false;
  private respawnWanted = false;
  /** The circuit's load: sent once, by `preload()` or the first configure (`loadTrackOnce`) */
  private trackLoad: Promise<void> | null = null;
  private flatGround = false;
  /** Presses kept until the sim has read a command carrying them, the command seq that first did, and when */
  private heldPresses = 0;
  private heldSince = 0;
  private heldAtMs = 0;
  private configuring: Promise<void> | null = null;
  private disposed = false;
  /** No pose drawn: a spawn is on its way, or the sim has published none since (`pose_seq` at the spawn's ack) */
  private poseHidden = false;
  private poseBarrier: number | null = null;
  /** Where car 0 last was in V4, and the door its places go through (v4-place-door.ts) */
  private readonly goodPlace = { x: Number.NaN, y: Number.NaN, z: Number.NaN };
  private door: V4PlaceDoor | null = null;
  /**
   * The last commands sent, by their frame time (`wall_ms`, which the WASM worker stamps on the HUD frame it publishes
   * after running one): the sim time sent up to and including each, and the time the worker carries under a 500 Hz step
   * after it (its own sums, wasm-sim-worker.ts `advance`). So the drawn pose can be carried to the frame's time
   */
  private readonly sentWallMs = new Float64Array(SENT_RING);
  private readonly sentUpToS = new Float64Array(SENT_RING);
  private readonly sentCarryAfterS = new Float64Array(SENT_RING);
  private sentCount = 0;
  private sentTotalS = 0;
  private sentCarryS = 0;
  /** The worker's carry, measured (`takePoseLag`) */
  private readonly workerCarry = new WorkerCarry();
  /** How far `drawnPose()` last carried the pose forward (s) */
  private leadS = 0;
  /** The publish and the sim's clock of the last pose placed by the field frames (`takePoseLag`) */
  private poseAtSeq = 0;
  private poseAtS = 0;
  /** The sim's clock at the pose `drawnPose()` last read (s); NaN when the HUD's stamp was another command's */
  private poseS = NaN;
  /** The last pose drawn is the one the frame's own command made */
  private poseOwn = false;
  /** This frame's command, by its wall time (NaN: none sent this frame) */
  private sentThisFrameMs = NaN;
  private readonly hudTaken: AcquiredSlot = { slot: 0, seq: 0 };
  /** The shared buffer as f64s (the HUD frame's `wall_ms` is 8-byte aligned in every slot) */
  private hudF64: Float64Array | null = null;
  /** The page drives the player's car (not a replay, not watching another): the HUD is V4's then */
  private hudDriving = true;
  /** What `onSabHud` was last told (the page starts with none) */
  private hudTold: SabHudRuntime | null = null;
  /** `onUnavailable` was told */
  private toldUnavailable = false;
  /** The track flux the road reads, its lap coordinates, and the sector count last passed on */
  private boundFlux: unknown = null;
  private coords: TrackFluxCoords | null = null;
  private liveSectors = -1;
  private readonly camProxy: V4CameraCar;
  /** The drawn car's tyres and telemetry from V4's pose */
  private readonly visual = new V4VisualBridge();
  /** Car 0's spawns, so a tyre size or a mass read for an earlier one is not taken */
  private carSpawn = 0;
  /** The mass V4 laid over car 0's config (`v4AppliedMassKg`), null where it runs the config's or has not said yet */
  private spawnedMassKg: number | null = null;
  /** The spawn whose mass has been asked for */
  private massAsked = 0;
  /** The car the effects read (`fxCar()`), and whether this frame's `drawnVisuals()` gave it wheels */
  private readonly fxProxy = new V4FxCar();
  private fxReady = false;
  private drawnTel: V4VisualBase["telemetry"] | null = null;
  /** What `drawnVisuals` hands the bridge: the TS car's corners and telemetry, the driven wheels of the car V4 runs */
  private readonly visualBase: {
    telemetry: V4VisualBase["telemetry"];
    tyreVisuals?: V4VisualBase["tyreVisuals"];
    maxSteerAngleRad: number;
    drivenWheels: readonly [number, number];
    dryMassKg?: number;
    pageLapClock?: boolean;
    rules2026?: boolean;
    lowGrip?: boolean;
  } = {
    telemetry: null as unknown as V4VisualBase["telemetry"],
    tyreVisuals: undefined,
    maxSteerAngleRad: 0,
    drivenWheels: DRIVEN_REAR,
  };
  /** What the last `frame()` and `configure` did (tests and the console) */
  readonly stats = { frames: 0, commands: 0, spawns: 0, registrations: 0, setups: 0, errors: 0, evolutions: 0, driverAids: 0, sessionInputs: 0, sessionRefused: 0 };
  /** The session's inputs for car 0: what changed since they were last sent, collected into one reused list */
  private readonly sessionState = newV4SessionState();
  private readonly sessionSync = new V4SessionSync(0);
  private readonly sessionOut: V4SessionInput[] = [];
  private sessionInFlight = false;
  /** Input types the sim has no entry point for, or refused (each told once in the log) */
  private readonly sessionTold = new Set<string>();
  /** Session inputs this sim answered it has no entry point for: not sent again (one world per session) */
  private readonly sessionLacks = new Set<string>();

  private constructor(
    private readonly drive: V4DriveController,
    private readonly opts: V4PlayOptions,
    private readonly log: Pick<Console, "info" | "warn">,
    private readonly kit: V4WebGPUKit | null,
    private readonly renderer: unknown
  ) {
    this.camProxy = new V4CameraCar(drive);
    this.visual.contactSource = opts.carContact ?? null;
    V4OwnCars.of(drive, log).onRefused = (own, why) => {
      if (!this.disposed) opts.onOwnRefused?.(own, why);
    };
  }

  get controller(): V4DriveController {
    return this.drive;
  }
  get backend(): string | null {
    return this.drive.backend;
  }
  /** The backend's total grid cap (including the player), or null when unreported */
  get gridCap(): number | null {
    return this.drive.gridCap;
  }
  /** Car 0 is spawned and the sim drives the drawn car */
  get ready(): boolean {
    return this.phase === "ready" && !this.flatGround && this.drive.failed === null;
  }
  get failed(): string | null {
    return this.phase === "failed" ? "configure failed" : this.drive.failed;
  }
  /** V4's own clock (`sim_time_s`, s) while it runs the cars (`ready`), else NaN: what the race's frames stand for (v4-sim-clock.ts) */
  simTimeS(): number {
    const raw = this.drive.sabHud?.raw;
    return this.ready && raw ? raw.simTimeS : NaN;
  }

  /** Car 0 is spawned as it was last put down: no spawn on its way (a lead-in's driver is asked for then) */
  get spawnSettled(): boolean {
    return this.ready && this.configuring === null && !this.respawnWanted;
  }

  /** Car 0's spawns so far */
  get spawns(): number {
    return this.stats.spawns;
  }

  /** The sim's fixed steps run so far, as it last published them; NaN while unknown */
  simSteps(): number {
    return Math.round(this.simTimeS() / FIXED_DT_S);
  }

  /**
   * The sim takes its AI driver off car 0 after exactly `steps` more (a lead-in's run-up, lead-in-drive.ts): resolves
   * with the step it counts from. A sim without the call leaves that to the page, and counts from where it is now
   */
  async handBackAfter(steps: number): Promise<number> {
    try {
      const r = await this.drive.fieldCall(HAND_BACK_CALL, [steps]);
      if (r.applied && typeof r.result === "number") return r.result;
    } catch (err) {
      if (!this.disposed) this.log.warn("[sim] V4: the run-up's steps are counted on the page:", err);
    }
    return this.simSteps();
  }

  /**
   * Everything that can be done before driving, as soon as it can (again: nothing new): the circuit's colliders to the
   * sim (the WASM worker encodes them; the sidecar's are encoded here, now rather than in a driving frame), and on
   * WebGPU the road's flux coordinates baked and the flux bound (weight 0 until the sim publishes sectors), so the
   * road's pipelines take the flux in while the page is loading. Call when the colliders are in and when V4 starts
   */
  /**
   * The player's driver layer for car 0 (v4-aids-serializer.ts `serializeDriverAidsJson`): sent once the car is spawned,
   * again after each respawn, and whenever it changes (the newest only; nothing sent twice). A sim without a driver
   * layer, or one that refuses it, is told once in the log and keeps driving on raw inputs
   */
  setDriverAids(json: string): void {
    if (json !== this.aidsJson) {
      // (`DriverAidsJson`'s two flags, read out of the text this session otherwise only passes on)
      this.manualClutch = json.includes('"auto_shift":false') && json.includes('"auto_clutch":false');
      if (this.visual.driveline) this.visual.driveline.manualClutch = this.manualClutch;
    }
    this.aidsJson = json;
    this.pushDriverAids();
  }

  private aidsJson: string | null = null;
  /** The driver works the clutch (the last aids') */
  private manualClutch = false;
  /** The driver aids the sim has for the car spawned now (null: none since the spawn) */
  private aidsSent: string | null = null;
  private aidsInFlight = false;
  private aidsTold = false;
  /** Spawns so far: an answer from before the last spawn does not count for the car spawned since */
  private aidsEpoch = 0;

  /**
   * The cockpit dials the player has on car 0 now (v4-aids-serializer.ts `serializeLiveControlsJson`: brake bias, engine
   * map, ERS mode, the aid levels): sent at once, the newest only and nothing sent twice, again after each spawn. They go
   * on the car without restarting its driver layer, and the sim keeps them for the place. A sim without the entry point
   * is told once in the log and keeps its own
   */
  setLiveControls(json: string): void {
    this.liveJson = json;
    this.pushLiveControls();
  }

  private liveJson: string | null = null;
  /** The dials the sim has for the car spawned now (null: none since the spawn) */
  private liveSent: string | null = null;
  private liveInFlight = false;

  private pushLiveControls(): void {
    const json = this.liveJson;
    if (json === null || json === this.liveSent || this.liveInFlight || this.disposed || this.phase !== "ready" || this.drive.failed !== null) return;
    this.liveInFlight = true;
    const epoch = this.aidsEpoch;
    this.drive
      .sessionInput({ type: "setLiveControls", carIdx: 0, json })
      .then(
        (applied) => {
          if (applied) {
            this.liveApplied = true;
            this.stats.sessionInputs++;
          } else if (!this.sessionTold.has("setLiveControls")) {
            this.sessionTold.add("setLiveControls");
            this.log.info("[sim] V4: this sim has no setLiveControls; it keeps its own dials");
          }
        },
        (err) => {
          this.stats.sessionRefused++;
          if (!this.sessionTold.has("setLiveControls") && !this.disposed) {
            this.sessionTold.add("setLiveControls");
            this.log.warn("[sim] V4: the sim refused setLiveControls:", err);
          }
        }
      )
      .finally(() => {
        // (not sent again until it changes, taken or not)
        if (epoch === this.aidsEpoch) this.liveSent = json;
        this.liveInFlight = false;
        this.pushLiveControls();
      });
  }

  /** The sim has taken the dials (`setLiveControls`) at least once: the aid levels reach it that way, at once */
  get liveControlsTaken(): boolean {
    return this.liveApplied;
  }

  private liveApplied = false;

  private pushDriverAids(): void {
    const json = this.aidsJson;
    if (json === null || json === this.aidsSent || this.aidsInFlight || this.disposed || this.phase !== "ready" || this.drive.failed !== null) return;
    this.aidsInFlight = true;
    const epoch = this.aidsEpoch;
    this.drive.setDriverAids(0, json).then(
      (applied) => {
        if (epoch === this.aidsEpoch) this.aidsSent = json;
        if (applied) this.stats.driverAids++;
        else if (!this.aidsTold) {
          this.aidsTold = true;
          this.log.info("[sim] V4: this sim has no driver layer; the car drives on raw inputs");
        }
      },
      (err) => {
        // Not sent again until it changes: the car keeps driving
        if (epoch === this.aidsEpoch) this.aidsSent = json;
        if (!this.aidsTold && !this.disposed) {
          this.aidsTold = true;
          this.log.warn("[sim] V4: the sim refused the driver aids; the car drives on raw inputs:", err);
        }
      }
    ).finally(() => {
      this.aidsInFlight = false;
      this.pushDriverAids();
    });
  }

  /**
   * The session's inputs that changed since they were last sent, sent in order (one batch at a time; the next frame
   * collects what changed meanwhile). Nothing allocated while nothing changes
   */
  private pushSession(nowMs: number): void {
    const src = this.opts.session;
    if (!src || this.sessionInFlight || this.disposed || this.drive.failed !== null) return;
    if (!src.state(this.sessionState)) return;
    const out = this.sessionOut;
    out.length = 0;
    this.sessionSync.collect(this.sessionState, src.damageLevel(), nowMs, out);
    if (out.length === 0) return;
    this.sessionInFlight = true;
    void this.sendSession(out.splice(0, out.length)).finally(() => {
      this.sessionInFlight = false;
    });
  }

  /** Each input in order; one the sim lacks or refuses is told once and not sent again until it changes */
  private async sendSession(inputs: readonly V4SessionInput[]): Promise<void> {
    for (const input of inputs) {
      if (this.disposed || this.drive.failed !== null) return;
      if (this.sessionLacks.has(input.type)) continue;
      try {
        if (await this.drive.sessionInput(input)) this.stats.sessionInputs++;
        else {
          this.sessionLacks.add(input.type);
          if (!this.sessionTold.has(input.type)) {
            this.sessionTold.add(input.type);
            this.log.info(`[sim] V4: this sim has no ${input.type}; it keeps its own`);
          }
        }
      } catch (err) {
        this.stats.sessionRefused++;
        if (!this.sessionTold.has(input.type) && !this.disposed) {
          this.sessionTold.add(input.type);
          this.log.warn(`[sim] V4: the sim refused ${input.type}:`, err);
        }
      }
    }
  }

  /**
   * A pit stop's work on V4's car (`pit_service_json`, car 0): a new set of `compound` (`newSet`), the damage repaired.
   * No fuel goes in at a stop (pit-stop.ts). A sim without the entry point is told once and keeps the car as it was
   */
  servicePit(work: { newSet: boolean; compound?: TireCompound; repair: boolean }): void {
    if (this.disposed || this.drive.failed !== null) return;
    void this.sendSession([{ type: "servicePit", carIdx: 0, json: JSON.stringify({ newSet: work.newSet, ...(work.newSet ? { compound: work.compound } : {}), repair: work.repair }) }]);
  }

  /** A remote feed on its way to the sim, and the newest one waiting behind it (`setRemoteCars`) */
  private remoteInFlight = false;
  private remoteWaiting: Float32Array | null = null;
  private remoteHeld: Float32Array | null = null;

  /**
   * Online: the other players' cars against car 0 this frame (`set_remote_cars`, sim/v4-remote-cars.ts). One feed on
   * its way at a time; a frame's feed while one is on its way waits, replaced by any newer (the sim wants the newest).
   * Copied as it goes, so the caller may fill `feed` again. A sim without the entry point is told once
   */
  setRemoteCars(feed: Float32Array): void {
    if (this.disposed || this.drive.failed !== null || this.sessionLacks.has("setRemoteCars")) return;
    if (this.remoteInFlight) {
      (this.remoteHeld ??= new Float32Array(feed.length)).set(feed);
      this.remoteWaiting = this.remoteHeld;
      return;
    }
    this.remoteInFlight = true;
    // (posted, so copied, before sendSession's first wait)
    void this.sendSession([{ type: "setRemoteCars", feed }]).finally(() => {
      this.remoteInFlight = false;
      const next = this.remoteWaiting;
      this.remoteWaiting = null;
      if (next) this.setRemoteCars(next);
    });
  }

  /** Everything the session has told the car, sent now (waited for: the spawn takes them) */
  private async sessionBeforeSpawn(): Promise<void> {
    const src = this.opts.session;
    if (!src || !src.state(this.sessionState)) return;
    // (a batch sent by a frame may still be on its way: the sim takes requests in order, so this one lands after it)
    const out: V4SessionInput[] = [];
    this.sessionSync.collect(this.sessionState, src.damageLevel(), this.writeNowMs, out);
    await this.sendSession(out);
  }

  /** The circuit and its air to the sim, after its colliders (a failure is told and leaves the sim's defaults) */
  private async sendCircuit(): Promise<void> {
    const src = this.opts.session;
    if (!src) return;
    const inputs: V4SessionInput[] = [];
    try {
      const c = src.circuit();
      if (c !== null) inputs.push({ type: "loadCircuit", json: circuitJson(c) });
    } catch (err) {
      this.log.warn("[sim] V4: the circuit's rules could not be built; the sim keeps none:", err);
    }
    const rho = src.airDensity27();
    if (rho !== null && Number.isFinite(rho) && rho > 0) inputs.push({ type: "setAirDensity", rho });
    await this.sendSession(inputs);
  }

  preload(): void {
    if (this.disposed || this.phase === "failed" || this.drive.failed !== null) return;
    if (this.kit !== null) {
      if (this.coords === null) {
        const line = this.opts.trackLine?.() ?? null;
        if (line !== null) this.coords = this.kit.v4Asphalt.bake(line);
      }
      this.syncFlux(this.kit);
    }
    // (a failure is configure's to report: it sends the track again)
    if (this.opts.colliders() !== null) this.loadTrackOnce().catch(() => undefined);
  }

  /** The circuit is with the sim (its colliders in on the page: `colliders()`); rejects where the sim refuses it */
  circuitIn(): Promise<void> {
    return this.loadTrackOnce();
  }

  /** The run started over: car 0 goes back to the TS car's pose on the next frame, and is not drawn until it has */
  respawn(): void {
    this.respawnWanted = true;
    this.poseHidden = true;
    this.visual.resetWallContact();
  }

  /**
   * The page's car was put somewhere else in a race (a tow to the pits, the autopilot's rescue): car 0 goes there at a
   * standstill as it is (`place_car`), with its fuel, its tyres and their wear, and its damage repaired (a flat with it).
   * A `respawn()` puts a new car down, on a new set and with the race's starting load again. Not drawn until it is there
   */
  putBack(): void {
    const { position, quaternion } = this.opts.car();
    this.poseHidden = true;
    this.moveCar({ x: position.x, y: position.y, z: position.z, yawRad: yawOfQuaternion(quaternion), speedMs: 0 }, () => {
      const view = this.drive.transport?.view;
      this.poseBarrier = view ? view.load("pose_seq") : null;
      if (!this.respawnWanted) this.poseHidden = false;
    });
    this.servicePit({ newSet: false, repair: true });
  }

  /** V4's count of the times it put car 0 back after a fall through the ground (`lost_recoveries`); NaN without a sim */
  lostRecoveries(): number {
    return this.drive.sabHud?.raw?.lostRecoveries ?? NaN;
  }

  /**
   * Car 0 moved to a pose as it is (`place_car`): its tyres, fuel and damage stay, where a `respawn()` puts a new car
   * down. A sim without the call, or one that refuses it, gets the respawn. `moved`: told once the sim has it there
   */
  moveCar(asked: SpawnPose, moved?: () => void): void {
    const at = this.placeForV4(asked);
    const spawns = this.stats.spawns;
    const instead = () => {
      if (!this.disposed && spawns === this.stats.spawns) this.respawn();
    };
    this.visual.resetWallContact();
    this.drive.fieldCall("place_car", [0, at.x, at.y, at.z, at.yawRad, at.speedMs]).then(
      (r) => {
        if (!r.applied) instead();
        else if (!this.disposed && spawns === this.stats.spawns) moved?.();
      },
      (err: unknown) => {
        if (!this.disposed) this.log.warn("[sim] V4: the car could not be moved:", err);
        instead();
      }
    );
  }

  /** `at` as V4 is given it: never a place that is not a number */
  private placeForV4(at: SpawnPose): SpawnPose {
    this.door ??= new V4PlaceDoor(this.log);
    const to = this.door.through(at, this.goodPlace, this.opts.road?.() ?? null);
    this.goodPlace.x = to.x;
    this.goodPlace.y = to.y;
    this.goodPlace.z = to.z;
    return to;
  }

  /** The page drives the player's car (false in a replay or while watching another): V4's HUD only while it does */
  setHudDriving(driving: boolean): void {
    if (this.hudDriving === driving) return;
    this.hudDriving = driving;
    this.syncHud();
  }

  /**
   * Car 0's place on the lap, as the page projected the pose `drawnPose()` gave onto the circuit's line (`s` m along
   * it, `lateralOffset` m off it, as the TS car's): the HUD shows it and its lap clock takes it (a V4 frame without an
   * AI track carries the distance driven since the spawn, not the place on the lap). Call after `drawnPose()` and
   * before `drawnVisuals()`
   */
  placeOnLap(at: { readonly s: number; readonly lateralOffset: number }): void {
    const hud = this.hudTold;
    if (hud === null) return;
    hud.lapPlace[0] = at.s;
    hud.lapPlace[1] = at.lateralOffset;
    hud.placeOnLap();
  }

  /** The drawn car is at lap fraction `progress` (the page's projection, as `placeOnLap`'s): `car`'s notices are judged there */
  noticeAt(progress: number, car: Parameters<V4VisualBridge["noticeAt"]>[1]): void {
    this.visual.noticeAt(progress, car);
  }

  /**
   * The lap clock's own reading for the next `placeOnLap()` (v4-lap-reading.ts): [0] the sim's clock at the pose V4
   * published (s; NaN: none this frame), [1] that pose's distance along the lap (m). The drawn car `placeOnLap` is
   * given is that pose carried ahead, a different lead every frame
   */
  timeOnLap(reading: Float64Array): void {
    const hud = this.hudTold;
    if (hud === null) return;
    hud.lapAt.set(reading);
    hud.lapAtGiven = true;
  }

  /** Tells `onSabHud` the HUD runtime the page should read now, when that changed */
  private syncHud(): void {
    const hud = !this.disposed && this.phase !== "failed" && !this.flatGround && this.drive.failed === null && this.hudDriving ? this.drive.sabHud : null;
    // The lap the HUD's map places the car on
    if (hud !== null) {
      hud.setLapLength(this.opts.trackLine?.()?.totalLengthM ?? 0);
      // The driven car's tyres, for the temperature their grip is read at
      const car = this.opts.car();
      hud.setTyreGrip(this.spawnedVehicle !== null ? v4HudTyreGrip(this.spawnedVehicle, this.spawnedOwn) : v4HudTyreGrip(car.vehicle, this.ownOf(car)));
    }
    const lost = this.disposed ? null : (this.failed ?? (this.flatGround ? "no road collider" : null));
    if (lost !== null && !this.toldUnavailable) {
      this.toldUnavailable = true;
      this.opts.onUnavailable?.(this.failed !== null ? "failed" : "circuit", lost);
    }
    if (hud === this.hudTold) return;
    this.hudTold?.setSessionSource(null);
    hud?.setSessionSource(this.opts.hudSession ?? null, this.opts.hudDriven ?? null);
    this.hudTold = hud;
    this.opts.onSabHud?.(hud);
  }

  /**
   * One driving frame: (re)spawns car 0 when it must, then sends the frame's inputs and reads the sim's buffer
   * (poses, HUD). Never throws; nothing allocated in steady state
   */
  frame(inputs: Partial<ControlInputs>, frameDtS: number, nowMs: number): void {
    if (this.disposed || this.phase === "failed") return;
    this.stats.frames++;
    if (this.drive.failed !== null) {
      this.syncHud();
      return;
    }
    if (this.configuring === null && this.needsConfigure()) this.configure();
    this.sentThisFrameMs = NaN;
    if (this.phase === "ready") {
      const view = this.drive.transport?.view;
      // A press the sim has read (copy mode: held its time) is let go; new ones join those still waiting
      if (this.heldPresses !== 0 && (view === undefined || ((view.load("cmd_read_seq") - this.heldSince) | 0) >= 0 || (!isShared(view.buffer) && nowMs - this.heldAtMs >= PRESS_HOLD_MS))) this.heldPresses = 0;
      const flags = inputFlagsOf(inputs);
      const presses = flags & PRESS_BITS;
      if (presses !== 0 && this.heldPresses === 0 && view) {
        this.heldSince = (view.load("cmd_write_seq") + 1) >>> 0;
        this.heldAtMs = nowMs;
      }
      this.heldPresses |= presses;
      this.writeInputs = inputs;
      this.writeFlags = flags | this.heldPresses;
      this.writeDtS = frameDtS;
      this.writeNowMs = nowMs;
      if (this.drive.sendInput(this.writeCommand)) {
        this.stats.commands++;
        this.noteSent(this.writeDtS, this.writeNowMs);
        this.sentThisFrameMs = this.writeNowMs;
      }
      this.pushSession(nowMs);
    }
    const tick = this.drive.tick(nowMs, this.renderer);
    if (tick.posesUpdated) this.liftPoseBarrier();
    if (this.kit !== null) this.syncFlux(this.kit);
  }

  /** The road reads the controller's track flux once there is one, weighted by whether the sim publishes sectors */
  private syncFlux(kit: V4WebGPUKit): void {
    const flux = this.drive.coordinator?.trackFlux ?? null;
    if (flux !== this.boundFlux) {
      // (only the WebGPU backend's expanded flux is read by the road: nothing to bake for another)
      if (flux !== null && flux.webgpu && this.coords === null) {
        const line = this.opts.trackLine?.() ?? null;
        if (line !== null) this.coords = kit.v4Asphalt.bake(line);
      }
      if (flux === null || !flux.webgpu || this.coords !== null) {
        kit.v4Asphalt.bind(flux !== null && flux.webgpu && this.coords !== null ? { flux, coords: this.coords } : null);
        this.boundFlux = flux;
        this.liveSectors = -1;
      }
    }
    if (this.boundFlux === null) return;
    const sectors = this.drive.coordinator?.bridge.fluxMeta.sectorCount ?? 0;
    if (sectors !== this.liveSectors) {
      this.liveSectors = sectors;
      kit.v4Asphalt.setLive(sectors);
    }
  }

  /** The first pose the bridge has read since the spawn's ack lifts the barrier (one published but unread does not) */
  private liftPoseBarrier(): void {
    if (this.poseBarrier === null) return;
    const view = this.drive.transport?.view;
    if (view && ((view.load("pose_seq") - this.poseBarrier) | 0) > 0) this.poseBarrier = null;
  }

  /** A command sent: its frame time, and the sim time and the worker's carry after it, as the worker counts them */
  private noteSent(frameDtS: number, wallMs: number): void {
    const dt = Number.isFinite(frameDtS) && frameDtS > 0 ? Math.min(frameDtS, MAX_COMMAND_DT_S) : 0;
    // A command of no time steps nothing, so no pose is ever stamped with it: left out of the ring, which keeps the last
    // stepped command through a car held still (a flying lap's lead-in), and its pose is carried on from there
    if (dt === 0) return;
    this.sentTotalS += dt;
    this.sentCarryS += dt;
    const steps = Math.min(Math.floor(this.sentCarryS / FIXED_DT_S + 1e-9), MAX_STEPS_PER_CALL);
    if (steps > 0) this.sentCarryS = Math.max(0, this.sentCarryS - steps * FIXED_DT_S);
    const k = this.sentCount++ % SENT_RING;
    this.sentWallMs[k] = wallMs;
    this.sentUpToS[k] = this.sentTotalS;
    this.sentCarryAfterS[k] = this.sentCarryS;
  }

  /**
   * `leadS`: the sim time sent but not yet in the newest pose (s), the commands sent after the one it ran (this
   * frame's, when the page draws before the worker has stepped it) and what the worker carried under a step after that
   * one. WASM only (the sidecar does not stamp its frames); 0 when the HUD's command is not among the last sent.
   * (Stored, not returned: a double handed back from here is a heap number each frame)
   */
  private takePoseLag(): void {
    this.leadS = 0;
    const view = this.drive.transport?.view;
    const backend = this.drive.backend;
    const bridge = this.drive.coordinator?.bridge;
    if (!view || !bridge || (backend !== "wasm-mt" && backend !== "wasm-st") || !view.acquire("hud", this.hudTaken)) return;
    // The worker publishes the pose, then the HUD with its stamp, once each, so the two sequences move together. A pose
    // read between the two is the next publish's: the HUD it goes with is a moment off (a few kilobytes' copy), waited
    // for; past that the pose is placed by its own field frame
    let ahead = (bridge.poseSeq - this.hudTaken.seq) | 0;
    if (ahead > 0) {
      const until = performance.now() + POSE_HUD_SKEW_MS;
      for (let n = 1; ahead > 0; n++) {
        if (!view.acquire("hud", this.hudTaken)) return;
        ahead = (bridge.poseSeq - this.hudTaken.seq) | 0;
        if ((n & 31) === 0 && performance.now() >= until) break;
      }
    }
    if (this.hudF64 === null || this.hudF64.buffer !== view.buffer) this.hudF64 = new Float64Array(view.buffer);
    const hud = view.hudOffset(this.hudTaken.slot);
    const hudS = this.hudF64[(hud + HudFrame.f.sim_time_s.offset) >> 3];
    // A negated stamp: the worker is part way through that command (it publishes a long one in pieces)
    const stamp = this.hudF64[(hud + HudFrame.f.wall_ms.offset) >> 3];
    const part = stamp < 0;
    const wallMs = part ? -stamp : stamp;
    if (ahead === 0) this.poseS = hudS;
    const n = Math.min(this.sentCount, SENT_RING);
    for (let j = 1; j <= n; j++) {
      const k = (this.sentCount - j) % SENT_RING;
      if (this.sentWallMs[k] !== wallMs) continue;
      // The worker's carry after the HUD's command: measured from the sim time it published with it, once it is done
      const w = this.workerCarry;
      const counted = this.sentCarryAfterS[k];
      if (part || !w.measure(this.sentUpToS[k], hudS, counted)) w.fromCount(counted);
      if (ahead === 0 && !part) {
        this.poseOwn = j === 1 && wallMs === this.sentThisFrameMs;
        this.leadS = Math.min(this.sentTotalS - this.sentUpToS[k] + w.carryS, POSE_LEAD_MAX_S);
        return;
      }
      // A pose from the middle of a command, or from another publish than the HUD's: placed by the sim's clock at it
      if (ahead !== 0) this.findPoseTime(view, bridge.poseSeq);
      if ((ahead === 0 || this.poseAtSeq === bridge.poseSeq) && w.lag(this.sentTotalS, ahead === 0 ? hudS : this.poseAtS)) {
        this.poseOwn = w.lagS < FIXED_DT_S && this.sentWallMs[(this.sentCount - 1) % SENT_RING] === this.sentThisFrameMs;
        this.leadS = Math.min(Math.max(w.lagS, 0), POSE_LEAD_MAX_S);
        return;
      }
      // No field frame for the pose yet (or nothing measured): counted by commands. A pose ahead of a finished
      // command's stamp is the next one's, one behind it an earlier one's; outside the ring, not placed
      const jj = part ? j : j - ahead;
      if (jj < 1 || jj > n) return;
      const kk = (this.sentCount - jj) % SENT_RING;
      this.poseOwn = !part && jj === 1 && this.sentWallMs[kk] === this.sentThisFrameMs;
      w.fromCount(this.sentCarryAfterS[kk]);
      this.leadS = Math.min(this.sentTotalS - this.sentUpToS[kk] + w.carryS, POSE_LEAD_MAX_S);
      return;
    }
  }

  /** The sim's clock at the pose publish `poseSeq`, from the field frame that went with it, into `poseAtS` */
  private findPoseTime(view: SimSharedBufferView, poseSeq: number): void {
    for (let slot = 0; slot < 3; slot++) {
      const at = view.fieldOffset(slot);
      if (view.view.getUint32(at + FieldFrame.f.pose_seq.offset, true) !== poseSeq >>> 0) continue;
      this.poseAtS = view.view.getUint32(at + FieldFrame.f.step_lo.offset, true) * FIXED_DT_S;
      this.poseAtSeq = poseSeq;
      return;
    }
  }

  /**
   * Car 0's pose, into `pos` and `quat`: the newest the sim has published (the worker may have stepped this frame's
   * command since `frame()` read the buffer), carried forward to the frame's time by its own velocity and yaw rate over
   * the sim time it has been sent but not yet run (`drawnLeadS`), as the TS car is drawn at its own (its
   * `renderLeadS`). False (nothing written) while V4 does not drive the drawn car
   */
  drawnPose(pos: Vec3Like, quat: QuatLike): boolean {
    this.leadS = 0;
    this.poseS = NaN;
    this.poseOwn = false;
    // A spawn on its way, or no pose read since its ack: the pose is the car before it
    if (!this.ready || this.poseHidden) return false;
    const bridge = this.drive.coordinator?.bridge;
    if (bridge && bridge.pollPoses()) this.liftPoseBarrier();
    if (this.poseBarrier !== null) return false;
    const p = bridge?.poses[0];
    if (!p || !p.valid || (p.flags & POSE_FLAG.PLAYER) === 0) return false;
    const x = p.quat[0], y = p.quat[1], z = p.quat[2], w = p.quat[3];
    if (!Number.isFinite(p.pos[0] + p.pos[1] + p.pos[2] + x + y + z + w)) return false;
    this.goodPlace.x = p.pos[0];
    this.goodPlace.y = p.pos[1];
    this.goodPlace.z = p.pos[2];
    const v = p.vel;
    if (v !== undefined && Number.isFinite(v[0] + v[1] + v[2] + p.yawRate)) this.takePoseLag();
    this.carry(p, pos, quat);
    return true;
  }

  /**
   * `p` carried forward by `leadS` along its own velocity and yaw rate, into `pos` and `quat`. (The lead is read from its
   * field, not handed over: a double passed on is a heap number each frame)
   */
  private carry(p: CarPoseSlot, pos: Vec3Like, quat: QuatLike): void {
    const lead = this.leadS;
    const x = p.quat[0], y = p.quat[1], z = p.quat[2], w = p.quat[3];
    if (lead === 0) {
      pos.set(p.pos[0], p.pos[1], p.pos[2]);
      quat.set(x, y, z, w);
      return;
    }
    const v = p.vel!;
    pos.set(p.pos[0] + v[0] * lead, p.pos[1] + v[1] * lead, p.pos[2] + v[2] * lead);
    // Turned about the car's own up by its yaw rate: q ⊗ (0, sin h, 0, cos h), h half the angle
    const h = 0.5 * p.yawRate * lead;
    const s = Math.sin(h), c = Math.cos(h);
    quat.set(x * c - z * s, w * s + y * c, x * s + z * c, w * c - y * s);
  }

  /**
   * Car 0 where the field's cars are put in the frame's sim step: the pose last read, carried forward to the frame's
   * time (`polledLeadS`), into `pos` and `quat`. Returns that time on the sim's clock (s); NaN, and nothing written,
   * without a pose. For the replay's recording: the pose last drawn is a frame old by then, and the recording was
   * stamped with this frame's time, so after a long frame the car sat metres short of where it was, in one sample of
   * the twenty a second, and the replay (most of all the trackside cameras' long lenses on it) lurched
   */
  placedPose(pos: Vec3Like, quat: QuatLike): number {
    const p = this.followPose;
    if (!p || (p.flags & POSE_FLAG.PLAYER) === 0) return NaN;
    if (!Number.isFinite(p.pos[0] + p.pos[1] + p.pos[2] + p.quat[0] + p.quat[1] + p.quat[2] + p.quat[3])) return NaN;
    const moves = p.vel !== undefined && Number.isFinite(p.vel[0] + p.vel[1] + p.vel[2] + p.yawRate);
    const drawnPoseS = this.poseS;
    this.poseS = NaN;
    const lead = moves ? this.polledLeadS() : 0;
    const readS = this.poseTimeS;
    this.poseS = drawnPoseS;
    const drawnLeadS = this.leadS;
    this.leadS = lead;
    this.carry(p, pos, quat);
    this.leadS = drawnLeadS;
    if (Number.isFinite(readS)) return readS + lead;
    // The pose and the clock are not one publish's: the pose's own field frame has its time, else the frame's is counted
    // from the time sent
    if (this.poseAtSeq !== 0 && this.poseAtSeq === this.drive.coordinator?.bridge.poseSeq) return this.poseAtS + lead;
    const nowS = this.simTimeS();
    return nowS + (this.workerCarry.lag(this.sentTotalS, nowS) ? Math.min(Math.max(this.workerCarry.lagS, 0), POSE_LEAD_MAX_S) : lead);
  }

  /**
   * Car 0's pose read again late in the frame, just before the draw, as `drawnPose()` gives it: first waiting up to
   * `waitMs` (spinning on the HUD's stamp, which the worker publishes after the pose; never `Atomics.wait` on the page)
   * for the pose of this frame's own command when it has not come yet (over a shared buffer). Past the wait the pose is the one there is,
   * carried forward as before, so a late worker costs no frame. WASM only (the sidecar stamps no frames); false as
   * `drawnPose()`. What it waited: `lateWaitMs`; whether the pose is the frame's own: `drawnOwnInput`
   */
  latePose(pos: Vec3Like, quat: QuatLike, wait: V4DrawWaitSlot): boolean {
    wait.waitedMs = 0;
    const want = this.sentThisFrameMs;
    const view = this.drive.transport?.view;
    const backend = this.drive.backend;
    // (WASM over a shared buffer only: the sidecar stamps no frames, and in copy mode the pose comes in a message, which
    // no spin on the page lets in)
    if (wait.budgetMs > 0 && want === want && view !== undefined && (backend === "wasm-mt" || backend === "wasm-st") && isShared(view.buffer) && !this.hudStampIs(want)) {
      const t0 = performance.now();
      const until = t0 + wait.budgetMs;
      // (the clock read every 128 polls, about every 10 µs: a clock read may be a heap number)
      for (let n = 1; !this.hudStampIs(want); n++) if ((n & 127) === 0 && performance.now() >= until) break;
      wait.waitedMs = performance.now() - t0;
    }
    return this.drawnPose(pos, quat);
  }

  /** The HUD the worker last published is the one of the command sent at `wallMs` (WASM backends) */
  private hudStampIs(wallMs: number): boolean {
    const view = this.drive.transport?.view;
    const backend = this.drive.backend;
    if (!view || (backend !== "wasm-mt" && backend !== "wasm-st") || !view.acquire("hud", this.hudTaken)) return false;
    if (this.hudF64 === null || this.hudF64.buffer !== view.buffer) this.hudF64 = new Float64Array(view.buffer);
    return this.hudF64[(view.hudOffset(this.hudTaken.slot) + HudFrame.f.wall_ms.offset) >> 3] === wallMs;
  }

  /** The pose the last `drawnPose()` / `latePose()` gave is the one this frame's own command made */
  get drawnOwnInput(): boolean {
    return this.poseOwn;
  }

  /** How far the last `drawnPose()` carried V4's pose forward to the frame's time (s; 0 when it drew none) */
  get drawnLeadS(): number {
    return this.leadS;
  }

  /**
   * How far the poses last read from the pose frames (by whichever reader polled them) are carried forward to the
   * frame's time (s), worked out again at the call and polling nothing: for what draws those poses after this frame's
   * command went (the field's cars, posed in the frame's sim step), which `drawnLeadS` is not. That is the lead of the
   * last draw's pose to the last draw's time, so a car drawn by it shows where it was a frame ago, each frame moved on by
   * the frame before's length (uneven frames: back and forth). The drawn car's own reading (`drawnLeadS`) is kept
   */
  polledLeadS(): number {
    const drawnLead = this.leadS;
    const drawnOwn = this.poseOwn;
    this.takePoseLag();
    const lead = this.leadS;
    this.leadS = drawnLead;
    this.poseOwn = drawnOwn;
    return lead;
  }

  /** Car 0's pose in the pose frames is the car as last placed (no spawn on its way, none waiting to be read) */
  get carPoseLive(): boolean {
    return this.ready && !this.poseHidden && this.poseBarrier === null;
  }

  /** The pose the page's own car follows (v4-session-car.ts): car 0's as last placed, null until that is in the frames */
  get followPose(): CarPoseSlot | null {
    const p = this.carPoseLive ? this.drive.coordinator?.bridge.poses[0] : undefined;
    return p?.valid ? p : null;
  }

  /**
   * Car 0's world velocity (m/s) as the sim last published it, into `vel`: false (nothing written) while V4 does not
   * drive the drawn car or the pose carries no finite velocity. For the camera, alongside `drawnPose()`
   */
  drawnVelocity(vel: Vec3Like): boolean {
    if (!this.ready || this.poseHidden || this.poseBarrier !== null) return false;
    const p = this.drive.coordinator?.bridge.poses[0];
    if (!p || !p.valid || (p.flags & POSE_FLAG.PLAYER) === 0 || p.vel === undefined) return false;
    if (!Number.isFinite(p.vel[0] + p.vel[1] + p.vel[2])) return false;
    vel.set(p.vel[0], p.vel[1], p.vel[2]);
    return true;
  }

  /**
   * The car the camera follows while V4 drives the drawn car: V4's position, heading, yaw rate and body speeds, and its
   * drawn telemetry when given (`V4VisualBridge.telemetry`); the rest the TS car's
   */
  /**
   * The player's car as its skid marks, smoke, spray and Ultra's particles read it at the pose `drawnPose()` gave
   * (`pos` / `quat`): V4's wheels (`V4VisualBridge.wheels`), heading speed, yaw rate and telemetry. Null unless this
   * frame's `drawnVisuals()` gave the tyres (the TS car gives corner mounting points)
   */
  fxCar(pos: Vec3Like, quat: QuatLike): V4FxCar | null {
    const t = this.drawnTel;
    if (!this.fxReady || t === null) return null;
    const f = this.fxProxy;
    f.wheels = this.visual.wheels;
    f.worldPosition = pos as unknown as LedPlayerCar["worldPosition"];
    f.worldQuaternion = quat as unknown as LedPlayerCar["worldQuaternion"];
    f.vxMs = this.visual.forwardSpeedMs;
    const p = this.pose;
    f.yawRateRadS = p && p.valid && Number.isFinite(p.yawRate) ? -p.yawRate : 0;
    f.telemetry = t;
    return f;
  }

  /** The car's plank, for the car V4 runs, and the car `sparkCar()` gives */
  private plank: { of: CarPhysicsConfig; probe: PlankProbe } | null = null;
  private readonly sparkProxy = { vxMs: 0, telemetry: {} } as { -readonly [K in keyof SparkingCar]: SparkingCar[K] };

  /**
   * The car `fxCar()` gave this frame for the floor sparks, its plank read against `ground` (plank-probe.ts): V4's
   * frames carry no plank contact. It is read at the pose V4 published, not at the drawn one, which is that pose carried
   * ahead (`drawnPose()`); the sparks leave the drawn car. Null: `fxCar()` gave none, or there is no ground to read.
   * Call it once a frame, for a car that throws sparks: each call adds the frame's `dtS` to the contact's window
   */
  sparkCar(ground: GroundQuery | null, dtS: number): SparkingCar | null {
    const config = this.spawnedConfig;
    const p = this.pose;
    if (!this.fxReady || this.drawnTel === null || !ground || !config || !p?.valid) return null;
    if (this.plank?.of !== config) this.plank = { of: config, probe: new PlankProbe(config) };
    const { fxProxy: f, sparkProxy: s } = this;
    s.worldPosition = f.worldPosition;
    s.worldQuaternion = f.worldQuaternion;
    s.vxMs = f.vxMs;
    const v = p.vel;
    s.telemetry.plankContact = this.plank.probe.probe(p.pos, p.quat, ground, dtS, Math.hypot(v[0], v[1], v[2]));
    return s;
  }

  cameraCar(base: CameraRigCar, pos: Vec3Like, quat: QuatLike, telemetry: CameraRigCar["telemetry"] | null = null): CameraRigCar {
    this.camProxy.bind(base, pos, quat, telemetry);
    return this.camProxy;
  }

  /**
   * V4's force feedback samples since the last call, into `feed` (v4-ffb.ts): every page frame while the session lives,
   * whether or not the wheel is given them, so the ring never fills
   */
  drainFfb(feed: V4FfbFeed, nowMs: number): void {
    feed.drain(this.drive.transport?.view ?? null, nowMs);
  }

  /** Car 0's pose as last read (only meaningful after `drawnPose()` gave true this frame) */
  get pose(): CarPoseSlot | null {
    return this.drive.coordinator?.bridge.poses[0] ?? null;
  }

  /**
   * The sim's clock at `pose` as it was read (s): what a line crossed between two poses is timed with. NaN in a frame
   * whose pose and clock were not one command's (the next one's are), and without a pose
   */
  get poseTimeS(): number {
    // (the native sidecar stamps no frames: its clock as read, which may be a frame off)
    return this.drive.backend === "wasm-mt" || this.drive.backend === "wasm-st" ? this.poseS : this.simTimeS();
  }

  /** Car 0 is in the pit lane, by V4's pose (`POSE_FLAG.IN_PIT`; false without a pose) */
  get inPitLane(): boolean {
    return ((this.pose?.flags ?? 0) & POSE_FLAG.IN_PIT) !== 0;
  }

  private readonly damageOut: PlayerDamageStatus = newDamageStatus();
  /** Car 0's damage as V4 judges it (the HUD frame's readout, refilled in place); null without a frame */
  damageStatus(): PlayerDamageStatus | null {
    const hud = this.drive.sabHud;
    return hud ? damageStatusFromFrame(hud.raw, this.damageOut) : null;
  }

  /** Car 0's body touches a barrier, by V4's pose (`POSE_FLAG.WALL_CONTACT`; false without a pose) */
  get wallContact(): boolean {
    return ((this.pose?.flags ?? 0) & POSE_FLAG.WALL_CONTACT) !== 0;
  }

  /**
   * The mass V4 runs car 0 at, asked once a spawn when the car is first drawn (a measured car's own over its config's,
   * for the vertical g and the braking guide); not waited for, and a sim that doesn't say keeps the config's
   */
  private askMass(): void {
    const spawn = this.carSpawn;
    if (this.massAsked === spawn) return;
    this.massAsked = spawn;
    void Promise.resolve()
      .then(() => this.drive.v4Coverage(0))
      .then((c) => {
        if (spawn === this.carSpawn) this.spawnedMassKg = v4AppliedMassKg(c);
      })
      .catch(() => {});
  }

  /**
   * What the rig draws of car 0 at the pose `drawnPose()` gave this frame (`pos` / `quat`): its tyres on V4's hubs and
   * its telemetry (v4-visual-bridge.ts), or null when the TS car gives no corner mounting points (the rig then seats
   * the wheels on the road as before). Call only after `drawnPose()` gave true
   */
  drawnVisuals(pos: Vec3Like, quat: QuatLike, base: V4VisualBase, ground: GroundQuery | null, dtS: number, lowGrip?: boolean): V4VisualBridge | null {
    const p = this.pose;
    this.drawnTel = null;
    this.fxReady = false;
    if (!p || !p.valid) return null;
    const vb = this.visualBase;
    vb.telemetry = base.telemetry;
    vb.tyreVisuals = base.tyreVisuals;
    vb.maxSteerAngleRad = base.maxSteerAngleRad;
    const config = this.spawnedConfig;
    vb.drivenWheels = config?.drivenAxle === "front" ? DRIVEN_FRONT : DRIVEN_REAR;
    this.askMass();
    vb.dryMassKg = this.spawnedMassKg ?? config?.chassis.totalMassKg;
    // With the page's lap clock, the sectors are that clock's too (never the sim's beside the page's lap time)
    vb.pageLapClock = this.drive.sabHud?.hasLapClock === true;
    vb.rules2026 = config ? config.ers.regulations === "f1-2026" : undefined;
    vb.lowGrip = lowGrip;
    const tyres = this.visual.update(p, pos, quat, vb, ground, dtS, this.hudReadings(), this.drive.sabHud?.raw ?? null);
    this.drawnTel = this.visual.telemetry;
    if (this.drawnTel) this.hudTold?.setBrakeSlip(worstBrakingSlip(this.drawnTel, V4_BRAKE_PEAKS));
    this.fxReady = tyres;
    return tyres ? this.visual : null;
  }

  /**
   * The drawn car's telemetry from this frame's `drawnVisuals` (V4's, even when the TS car gives no corners and so no
   * visuals), or null when it drew nothing
   */
  drawnTelemetry(): V4VisualBase["telemetry"] | null {
    return this.drawnTel;
  }

  /** The HUD runtime's telemetry (what the pose does not carry: ERS, g, tyre loads and slips, the lap), or null without one */
  hudReadings(): V4HudReadings | null {
    return this.drive.sabHud?.getSnapshot() ?? null;
  }

  /** Lets go of the HUD, the wheel hand-off and the sim; again: nothing */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.syncHud();
    if (this.kit !== null && this.boundFlux !== null) this.kit.v4Asphalt.bind(null);
    this.boundFlux = null;
    this.coords?.texture.dispose();
    this.coords = null;
    await this.drive.dispose();
  }

  // ---- internals

  private writeInputs: Partial<ControlInputs> | null = null;
  private writeFlags = 0;
  private writeDtS = 0;
  private writeNowMs = 0;
  /** Bound once: the command writer `sendInput` calls (no closure a frame) */
  private readonly writeCommand = (c: InputCommandView): void => {
    const i = this.writeInputs!;
    new Uint8Array(c.view.buffer, c.view.byteOffset + c.base, InputCommand.size).fill(0);
    c.set(F.flags, this.writeFlags);
    c.set(F.wall_ms, this.writeNowMs);
    c.set(F.frame_dt_s, Number.isFinite(this.writeDtS) && this.writeDtS > 0 ? this.writeDtS : 0);
    c.set(F.throttle, unit(i.throttle));
    c.set(F.brake, unit(i.brake));
    c.set(F.steer, steerOf(i));
    c.set(F.clutch, unit(i.clutch));
    c.set(F.handbrake, unit(i.handbrake));
    c.set(F.steer_left, unit(i.steerLeft));
    c.set(F.steer_right, unit(i.steerRight));
    c.set(F.pad_steer, i.padSteer !== undefined ? clamp1(i.padSteer) : 0);
    c.set(F.kb_steer, i.kbSteer !== undefined ? clamp1(i.kbSteer) : 0);
    c.set(F.folded_frames, 1);
  };

  private needsConfigure(): boolean {
    if (this.opts.colliders() === null) return false;
    if (this.phase === "waiting" || this.respawnWanted) return true;
    const car = this.opts.car();
    return this.isNewCar(car) || car.chassis !== this.spawnedChassis;
  }

  /** The physics of its own V4 runs `car` on (null: its model's, as where V4 would not take the car's own) */
  private ownOf(car: V4PlayCar): CarSimProfile | null {
    return car.own && !this.refused(car.own) ? car.own : null;
  }

  /** `car` is another than the one spawned: another model, or a converted car's other physics */
  private isNewCar(car: V4PlayCar): boolean {
    return car.vehicle !== this.spawnedVehicle || this.ownOf(car) !== this.spawnedOwn;
  }

  /** V4 would not take `own`: the car it belongs to drives on its model's physics */
  refused(own: CarSimProfile | null | undefined): boolean {
    return own != null && V4OwnCars.of(this.drive, this.log).refusal(own) !== null;
  }

  /** The config of the car spawned: its own physics', else its model's */
  private get spawnedConfig(): CarPhysicsConfig | undefined {
    return this.spawnedOwn?.config ?? (this.spawnedVehicle ? CAR_CONFIGS[this.spawnedVehicle] : undefined);
  }

  /** What V4's driver has to plan the car spawned on (v4-field-link.ts) */
  get carPlan(): V4CarPlan {
    return this.spawnedOwn === null ? "model" : this.ownPlanned ? "measured" : "none";
  }

  /**
   * The code V4 has `own` under, registered and measured the first time (v4-own-cars.ts). Null where V4 won't take the
   * physics: the car then drives on its model's, which the page says to the player (`onOwnRefused`)
   */
  private async registerOwn(vehicle: VehicleModelId, own: CarSimProfile): Promise<number | null> {
    const cars = V4OwnCars.of(this.drive, this.log);
    const before = cars.registrations;
    const car = await cars.register(vehicle, own);
    this.stats.registrations += cars.registrations - before;
    if (car === null) return null;
    this.ownPlanned = car.planned;
    return car.code;
  }

  /** Track (once), the car's config (once a code), its setup and its spawn, in order; one at a time */
  private configure(): void {
    // A new car is spawned: the old one is not drawn meanwhile
    if (this.isNewCar(this.opts.car())) this.poseHidden = true;
    const prev = this.phase;
    this.phase = prev === "ready" ? "ready" : "configuring";
    this.configuring = this.configureNow().then(
      () => {
        this.configuring = null;
      },
      (err: unknown) => {
        this.configuring = null;
        this.stats.errors++;
        if (this.disposed) return;
        this.phase = "failed";
        this.log.warn("[sim] V4 could not set the car up:", err);
        this.poseHidden = true;
        this.syncHud();
      }
    );
  }

  /**
   * The sim's live track evolution over the circuit's lap (64 sectors into the flux the road reads); none without the
   * circuit's length. Sent in order after the track but not waited for: the car's setup and spawn never hang on it, and
   * a backend that refuses it (an older sidecar) leaves the sim driving with the flux at 0 sectors
   */
  private startTrackEvolution(): void {
    const lengthM = this.opts.trackLine?.()?.totalLengthM;
    if (lengthM === undefined || !Number.isFinite(lengthM) || lengthM <= 0) return;
    const base = this.opts.baseTrackTempC?.();
    this.drive.initTrackEvolution(lengthM, base !== null && base !== undefined && Number.isFinite(base) ? base : DEFAULT_BASE_TRACK_TEMP_C).then(
      () => void this.stats.evolutions++,
      (err: unknown) => {
        if (!this.disposed && this.drive.failed === null) this.log.warn("[sim] V4: no live track evolution; the road keeps its own:", err);
      }
    );
  }

  /** The circuit's load, sent once; a load that failed is forgotten, so the next configure sends it again */
  private loadTrackOnce(): Promise<void> {
    if (this.trackLoad === null) {
      const load = this.loadTrackNow();
      this.trackLoad = load;
      load.catch(() => {
        if (this.trackLoad === load) this.trackLoad = null;
      });
    }
    return this.trackLoad;
  }

  /** The circuit's colliders to the sim and its track evolution started; flat ground when it has no road collider */
  private async loadTrackNow(): Promise<void> {
    const col = this.opts.colliders()!;
    this.flatGround = col.ground === null;
    if (col.ground) {
      await this.drive.loadTrack({ trackId: this.opts.trackId, ground: col.ground, walls: col.walls });
      this.startTrackEvolution();
      await this.sendCircuit();
    } else {
      // The TS car stays the drawn one, so the HUD stays on it too
      this.log.warn("[sim] V4: the circuit has no road collider; V4 stays on flat ground and does not draw the car");
      this.syncHud();
    }
  }

  /** The car's racing line for V4 (`playerLine`), once for each car */
  private sendPlayerLine(vehicle: VehicleModelId): void {
    if (vehicle === this.lineOf) return;
    this.lineOf = vehicle;
    try {
      const line = this.opts.playerLine?.() ?? null;
      if (line !== null) this.drive.setPlayerLine(line);
    } catch (err) {
      this.log.warn("[sim] V4: the car's racing line was not taken; the road's rubber lies along its middle:", err);
    }
  }

  /** The car's place on the lap for V4 (`lapTrack`), once; a sim that won't take it drives the car without */
  private async sendLapTrack(): Promise<void> {
    // (the world keeps one for the cars after; one a field sent has its lines after it, which a second would forget)
    if (this.drive.aiTrackAsked) return;
    try {
      const json = this.opts.lapTrack?.() ?? null;
      if (json === null) return;
      const sent = await this.drive.fieldCall("load_ai_track_json", [json]);
      if (!sent.applied) this.log.warn("[sim] V4: this sim takes no AI track; DRS and Straight Mode stay shut");
    } catch (err) {
      this.log.warn("[sim] V4: the circuit's AI track was not taken; DRS and Straight Mode stay shut:", err);
    }
  }

  private async configureNow(): Promise<void> {
    const drive = this.drive;
    // The track first, once (`preload()` may have sent it already)
    await this.loadTrackOnce();
    // What is set up now (the caller may refresh its car object in place while this awaits)
    const car = this.opts.car();
    const { vehicle, chassis } = car;
    const modelCode = vehicleCodeOf(vehicle);
    if (modelCode === undefined) throw new Error(`no V4 vehicle code for ${vehicle}`);
    let own = this.ownOf(car);
    const ownCode = own !== null ? await this.registerOwn(vehicle, own) : null;
    if (ownCode === null) own = null;
    const code = ownCode ?? modelCode;
    if (own === null && !isBuiltinVehicleCode(code) && !this.registered.has(code)) {
      await drive.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(vehicle));
      this.registered.add(code);
      this.stats.registrations++;
    }
    await drive.applySetup(0, chassis, vehicle);
    this.stats.setups++;
    const newCar = vehicle !== this.spawnedVehicle || own !== this.spawnedOwn;
    const config = own?.config ?? CAR_CONFIGS[vehicle];
    // Before the spawn, and before any field's lines go in (`load_ai_track_json` forgets them)
    this.sendPlayerLine(vehicle);
    await this.sendLapTrack();
    if (newCar || this.visual.driveline === null) {
      this.visual.turbo = config?.engine.turbo ? new V4Turbo(config) : null;
      this.visual.driveline = config ? new V4Driveline(config, (own ?? VEHICLE_MODELS[vehicle].simProfile)?.motorOnGearbox === true) : null;
      if (this.visual.driveline) this.visual.driveline.manualClutch = this.manualClutch;
    }
    this.visual.wastegateShare = Math.min(1, Math.max(0.4, pctScale(chassis.turboBoostPct ?? 0)));
    const respawn = this.phase !== "ready" || this.respawnWanted || newCar;
    if (respawn) {
      // The session's inputs for the place before the car is spawned there (a cold start is the spawn's; a race's fuel
      // load is not: the spawn fills the garage's, so it goes after)
      this.sessionSync.spawning();
      await this.sessionBeforeSpawn();
      // The car's pose now (it may have moved while the setup went over)
      const now = this.opts.car();
      this.respawnWanted = false;
      this.visual.tyreR0 = null;
      if (newCar) this.spawnedMassKg = null;
      await drive.spawnCar(0, code, this.placeForV4({ x: now.position.x, y: now.position.y, z: now.position.z, yawRad: yawOfQuaternion(now.quaternion), speedMs: Number.isFinite(now.speedMs) ? now.speedMs : 0 }));
      this.stats.spawns++;
      // Its tyres' size as V4 runs them, for the drawn wheels (not waited for; a sim without the call keeps the TS car's,
      // and a transport without field calls throws as it is asked, so the ask goes in the promise chain too)
      const carSpawn = ++this.carSpawn;
      void Promise.resolve()
        .then(() => drive.fieldCall("tyre_radii_m", [0]))
        .then((r) => {
          const rr = r.applied ? r.result : null;
          if (carSpawn === this.carSpawn && rr instanceof Float64Array && rr.length >= 2 && rr[0] > 0.05 && rr[1] > 0.05) this.visual.tyreR0 = [rr[0], rr[1]];
        })
        .catch(() => {});
      this.sessionSync.spawned();
      // A new car: its driver layer and its dials again
      this.aidsSent = null;
      this.liveSent = null;
      this.aidsEpoch++;
      this.heldPresses = 0;
      this.visual.reset();
      // Drawn again once the sim publishes a pose after this ack (one already in the buffer is from before it)
      const view = drive.transport?.view;
      this.poseBarrier = view ? view.load("pose_seq") : null;
      if (!this.respawnWanted) this.poseHidden = false;
    }
    this.spawnedVehicle = vehicle;
    this.spawnedOwn = own;
    this.spawnedChassis = chassis;
    if (!this.disposed) this.phase = "ready";
    this.syncHud();
    this.pushDriverAids();
    this.pushLiveControls();
  }
}

/** What the player's skid marks, smoke, spray and Ultra's particles read of the car while V4 draws it (`fxCar()`) */
export class V4FxCar implements LedPlayerCar {
  // (fields, set by `fxCar()` each frame, for the reason V4CameraCar's are)
  wheels!: V4VisualBridge["wheels"];
  worldPosition!: LedPlayerCar["worldPosition"];
  worldQuaternion!: LedPlayerCar["worldQuaternion"];
  /** + turning right, as the TS car's */
  yawRateRadS = 0;
  vxMs = 0;
  telemetry!: CarTelemetry;
}

/**
 * What the camera reads of the car while V4 draws it: where V4 has it, its heading, yaw rate (+ right, as the TS car's
 * `bodyYawRate`) and body speeds, and its telemetry when the drawn car has its own (`telemetry` given to `bind`); the
 * rest the TS car's. The drawn pose already carries the body's pitch, roll and ride height, so none is added
 */
class V4CameraCar implements CameraRigCar {
  // (fields, filled by `bind` each frame: getters returning numbers, called rather than inlined, boxed each one)
  telemetry!: CameraRigCar["telemetry"];
  worldPosition!: CameraRigCar["worldPosition"];
  worldQuaternion!: CameraRigCar["worldQuaternion"];
  wheelbaseM = 0;
  cgHeightM = 0;
  readonly rideHeightOffsetM = 0;
  readonly pitchRad = 0;
  readonly rollRad = 0;
  /** + turning right: the sim's yaw rate is about world up (+ turning left) */
  yawRateRadS = 0;
  vxMs = 0;
  vyMs = 0;
  /** Where V4 has the car along the lap (the TS car, a shadow on the same inputs, is soon somewhere else) */
  sMeters = 0;
  /** From the drawn telemetry: V4's (the HUD frame's) when it has one */
  lateralOffsetM = 0;
  private readonly body = { vxMs: 0, vyMs: 0 };

  constructor(private readonly drive: V4DriveController) {}

  bind(base: CameraRigCar, pos: Vec3Like, quat: QuatLike, telemetry: CameraRigCar["telemetry"] | null = null): void {
    this.telemetry = telemetry ?? base.telemetry;
    this.worldPosition = pos as unknown as CameraRigCar["worldPosition"];
    this.worldQuaternion = quat as unknown as CameraRigCar["worldQuaternion"];
    this.wheelbaseM = base.wheelbaseM;
    this.cgHeightM = base.cgHeightM;
    const slot = this.drive.coordinator?.bridge.poses[0];
    const p = slot && slot.valid && Number.isFinite(slot.yawRate) && slot.vel !== undefined && Number.isFinite(slot.vel[0] + slot.vel[1] + slot.vel[2]) ? slot : null;
    if (p) {
      bodyVelocity(p.vel, quat, this.body);
      this.vxMs = this.body.vxMs;
      this.vyMs = this.body.vyMs;
      this.yawRateRadS = -p.yawRate;
    } else {
      this.vxMs = base.vxMs;
      this.vyMs = base.vyMs;
      this.yawRateRadS = base.yawRateRadS;
    }
    this.sMeters = slot && slot.valid && Number.isFinite(slot.trackS) ? slot.trackS : base.sMeters;
    const v = telemetry?.lateralOffsetM;
    this.lateralOffsetM = v !== undefined && Number.isFinite(v) ? v : base.lateralOffsetM;
  }
}
