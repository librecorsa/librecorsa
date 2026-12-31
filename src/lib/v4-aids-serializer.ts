/**
 * What V4 needs of a car beyond its physics config, as JSON for the sim:
 *
 * - `serializeCarConfigEnvelopeJson(vehicle)`: the car's config JSON (`carConfigToJson`, as `register_car_config_json`
 *   reads it) with the garage's per-car tables and the model id beside it, `{ "config": {...}, "garage": {...},
 *   "carId": "..." }`. The garage's fields
 *   are lc-sim's `GarageTables` (config/builtin.rs), named as there: the wing click (`WING_CLICK_DEG`), the fuel load
 *   (`FUEL_LOAD`), the steering ratio the lock is quoted on (`STEER_RATIO_BASE`), the profile's static toe and whether
 *   the diff is set from the cockpit. A registered car keeps its garage that way, as a built-in car does.
 * - `serializeDriverAidsJson(...)`: the player's driver layer for `set_driver_aids` (schema `DriverAidsJson` below):
 *   the assist preset, the TC / ABS dials as they are on the TS car, the gearbox and clutch automation, the steering
 *   assist's resolved settings for the pad and the keyboard, and the car's own electronics and assist tables the dials
 *   read. How a controller steers (input/v4-pad-steer.ts: every player's variant, or the address's), when it is given,
 *   changes the pad's settings there and nothing else.
 *
 * - `effectiveChassisSetup(mode, garage)`: the chassis setup the TS car runs, which V4's car gets too.
 *
 * Every number is finite (a value that is not throws, so a bad table never reaches the sim). Keys are snake_case.
 * No DOM; the car tables import three.js types only through the car models.
 */
import { anyCarById, type CarId } from "./cars/car-registry";
import { isVehicleModelId, VEHICLE_MODELS } from "./cars/vehicle-models";
import { DEFAULT_CHASSIS_SETUP, FUEL_LOAD, STEER_RATIO_BASE, WING_CLICK_DEG, type ChassisSetup } from "./sim/car-setup";
import { lowestFuelSetup } from "./sim/time-trial";
import { V4_BRAKE_FRONT_SHARE } from "./sim/v4-brake-bias";
import { V4_COLD_PRESSURE_PSI } from "./sim/v4-cold-pressure";
import { v4PhysicsRevision } from "./sim/v4-realism";
import { F12026_ELECTRONICS, type CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { DEFAULT_DEVICE_ASSIST_TUNING, steeringAssistSettings, type SteeringAssistSettings } from "./sim/steering-assist";
import { carConfigToJson } from "./sim/transport/vehicle-codes";
import { padSteerController, type V4PadSteerVariant, V4_PAD_FREE_WHEEL_FIELD } from "./input/v4-pad-steer";
import type { PlayerSettings } from "./settings/player-settings";
import type { AssistPreset, LiveTunerState, VehicleModelId } from "@/types/f1";

/** The schema version of the driver-aids JSON */
export const DRIVER_AIDS_VERSION = 1;
/** Fastest a driver turns the steering wheel (deg/s at the rim): F12026CarSim's `DRIVER_RIM_SPEED_DEG_S` */
export const DRIVER_RIM_SPEED_DEG_S = 900;
/** Rim angle per road-wheel angle where a profile gives none: F12026CarSim's `DEFAULT_STEER_RATIO` */
export const DEFAULT_RIM_STEER_RATIO = 12.6;

/** lc-sim's `GarageTables`, field for field */
export interface GarageTablesJson {
  wing_click_deg: [number, number];
  fuel_default_kg: number;
  fuel_min_kg: number;
  fuel_max_kg: number;
  steer_ratio_base: number;
  static_toe_deg: [number, number];
  cockpit_diff: boolean;
}

/** The dials the player sets (LiveTunerState's), as the TS car has them now */
export interface DriverAidLevels {
  tcLevel: number;
  tc2Level: number;
  tcSlipAngleLevel: number;
  absLevel: number;
}

/** What the driver layer reads of the player's settings */
export type DriverAidSettings = Pick<PlayerSettings, "keyboardTuning" | "padTuning" | "gamepadAssist">;

/**
 * The `set_driver_aids` JSON (version 1):
 *
 * - `levels`: TC1 (slip threshold, 0 off..12), TC2 (cut depth, 1..12), the slip-angle TC (0 off..12) and ABS (0 off..12),
 *   whole numbers, on the car's `electronics` tables.
 * - `steering`: whether the pad's assist is on, the rim's top speed and ratio (the rack's lock is the config's
 *   `maxRoadWheelDeg` × `steer_ratio`), and the assist's resolved settings per device (steering-assist.ts
 *   `SteeringAssistSettings`), with the car's own keyboard curve (`keyboard_steer`, null for the default ramp).
 * - `car`: the electronics (`CarElectronicsProfile`, F12026CarSim.ts), the assist presets' dials, whether the class
 *   allows ABS, has the endurance ABS maps or the slip-angle dial, and whether the real car has TC of its own.
 */
export interface DriverAidsJson {
  version: number;
  vehicle: VehicleModelId;
  preset: AssistPreset;
  auto_shift: boolean;
  auto_clutch: boolean;
  levels: { tc: number; tc2: number; tc_slip_angle: number; abs: number };
  steering: {
    gamepad_assist: boolean;
    rim_speed_deg_s: number;
    steer_ratio: number;
    controller: Record<string, unknown>;
    keyboard: Record<string, unknown>;
    keyboard_steer: Record<string, unknown> | null;
  };
  car: {
    abs_allowed: boolean;
    endurance_abs_maps: boolean;
    tc_slip_angle_dial: boolean;
    factory_tc: boolean;
    assist_dials: Record<string, unknown>;
    electronics: Record<string, unknown>;
  };
}

/**
 * Which setup the TS car runs (drive-session.ts, as its `setChassisSetup` puts it on): a time trial's (`trial`, its
 * fuel the lowest), a time trial that fixes the setup (`trial-fixed`), a fixed-setup race (`race-fixed`), else the
 * garage's (`own`). A time trial comes first, as there
 */
export type V4SetupMode = "own" | "trial" | "trial-fixed" | "race-fixed";
export function v4SetupMode(timeTrial: boolean, trialFixesSetup: boolean, raceFixedSetup: boolean): V4SetupMode {
  return timeTrial ? (trialFixesSetup ? "trial-fixed" : "trial") : raceFixedSetup ? "race-fixed" : "own";
}

/** The chassis setup the TS car runs in `mode`, from the garage's (`garage` itself when it runs that) */
export function effectiveChassisSetup(mode: V4SetupMode, garage: ChassisSetup): ChassisSetup {
  switch (mode) {
    case "trial":
      return lowestFuelSetup(garage);
    case "trial-fixed":
      return lowestFuelSetup(DEFAULT_CHASSIS_SETUP);
    case "race-fixed":
      return DEFAULT_CHASSIS_SETUP;
    default:
      return garage;
  }
}

/** The physics model a model id (itself) or a car id (`carById(id).physics`) runs on */
export function aidsVehicle(id: CarId | VehicleModelId): VehicleModelId {
  if (isVehicleModelId(id)) return id;
  const car = anyCarById(id as CarId);
  if (car) return car.physics;
  throw new Error(`v4-aids-serializer: no car or model ${String(id)}`);
}

/** The profile the TS sim runs a model on */
function simProfile(vehicle: VehicleModelId): CarSimProfile {
  const p = VEHICLE_MODELS[vehicle]?.simProfile;
  if (!p) throw new Error(`v4-aids-serializer: no sim profile for ${vehicle}`);
  return p;
}

/**
 * How a model's tyres are built, by which V4 gives a car with no model id its belt (`tyre_construction` in
 * crates/lc-ai/src/v4_calibration.rs, held to this table by v4-aids-serializer-test.ts); every other is a radial slick,
 * V4's own answer where the envelope names none
 */
export const V4_TYRE_CONSTRUCTION: Readonly<Partial<Record<VehicleModelId, "biasSlick" | "f1Slick" | "treaded">>> = {
  "bmw-m1-procar": "biasSlick",
  "porsche-934-rsr": "biasSlick",
  "chaparral-2d": "biasSlick",
  "chaparral-2d-67": "biasSlick",
  ka100: "biasSlick",
  "f1-2007": "f1Slick",
  lc25: "f1Slick",
  lc26: "f1Slick",
  "f12026-car": "f1Slick",
  "mclaren-mp4-13": "f1Slick",
  "vw-scirocco-gtx": "treaded",
  liana: "treaded",
  "legends-car": "treaded",
};

/** The garage's per-car tables (lc-sim's `GarageTables`); `own`: a converted car's own physics, on the model's garage */
export function garageTables(vehicle: VehicleModelId, own?: CarSimProfile | null): GarageTablesJson {
  const profile = own ?? simProfile(vehicle);
  const wing = WING_CLICK_DEG[vehicle];
  const fuel = FUEL_LOAD[vehicle];
  const toe = profile.staticToeDeg;
  return finiteDeep({
    wing_click_deg: [wing.front, wing.rear],
    fuel_default_kg: fuel.defaultKg,
    fuel_min_kg: fuel.minKg,
    fuel_max_kg: fuel.maxKg,
    steer_ratio_base: STEER_RATIO_BASE[vehicle],
    static_toe_deg: [toe?.front ?? 0, toe?.rear ?? 0],
    cockpit_diff: profile.cockpitDiff === true,
  }, "garage") as GarageTablesJson;
}

/**
 * The car's config JSON, its garage tables and its model id: `{ "config": {...}, "garage": {...}, "carId": "..." }`.
 *
 * `own`: a converted car's own physics, made on `vehicle`. It goes with no model id, since what V4 has measured of the
 * model is not the car's: its own fuel flow goes instead, and how the model's tyres are built
 */
export function serializeCarConfigEnvelopeJson(vehicle: VehicleModelId, own?: CarSimProfile | null): string {
  if (own) {
    const { fuelLPerS1000Rpm, fuelFlowCurveKgS, fuelFlowKgS, fuelFromEngineWork } = own;
    const fuel = finiteDeep({ fuelLPerS1000Rpm, fuelFlowCurveKgS, fuelFlowKgS, fuelFromEngineWork }, "fuel");
    const construction = V4_TYRE_CONSTRUCTION[vehicle];
    return `{\n"config": ${carConfigToJson(own.config)},\n"garage": ${JSON.stringify(garageTables(vehicle, own))},\n"fuel": ${JSON.stringify(fuel)}${
      construction ? `,\n"tyreConstruction": ${JSON.stringify(construction)}` : ""
    }\n}`;
  }
  // The config the TS sim runs the model on (the profile's: the one `serializeCarConfigJson` writes), as
  // `carConfigToJson` writes it, byte for byte, inside the envelope
  const config = simProfile(vehicle).config;
  // `carId`: the model, by which V4 gives a measured car its own curing and fuel flow (crates/lc-ai v4_calibration.rs)
  return `{\n"config": ${carConfigToJson(config)},\n"garage": ${JSON.stringify(garageTables(vehicle))},\n"carId": ${JSON.stringify(vehicle)}\n}`;
}

/**
 * The front axle's share of the brakes V4 gives a model's car (0..1): V4's own, else the config's it is sent with. A
 * converted car (`own`: its physics) brakes with its own config's
 */
export function v4BrakeFrontShare(vehicle: VehicleModelId, own?: CarSimProfile | null): number {
  if (own) return own.config.brakes.front_bias;
  return V4_BRAKE_FRONT_SHARE[vehicle] ?? simProfile(vehicle).config.brakes.front_bias;
}

/** The cold pressures V4 gives a model's slicks in place of its config's, front and rear; none on a converted car (`own`) */
export function v4ColdPressures(vehicle: VehicleModelId, own?: CarSimProfile | null): readonly [number, number] | undefined {
  return own ? undefined : V4_COLD_PRESSURE_PSI[vehicle];
}

/**
 * A slider at 0 % means none of it. `deviceAssistTuning` keeps a floor under its whole range, so at 0 the part is taken
 * out here: no self-steer (its angle capped at 0), no yaw damping. The free wheel is self-steer in a slide: whole from
 * the slider's default up, less in step with it below, none at 0
 */
function noneAtZero(device: Record<string, unknown>, tuning: { selfSteerStrength?: number; dampingStrength: number }): Record<string, unknown> {
  const selfSteer = tuning.selfSteerStrength ?? DEFAULT_DEVICE_ASSIST_TUNING.selfSteerStrength;
  return {
    ...device,
    ...(selfSteer === 0 ? { max_self_steer_angle_deg: 0 } : {}),
    ...(V4_PAD_FREE_WHEEL_FIELD in device
      ? { [V4_PAD_FREE_WHEEL_FIELD]: Math.min(1, Math.max(0, selfSteer / DEFAULT_DEVICE_ASSIST_TUNING.selfSteerStrength)) }
      : {}),
    ...(tuning.dampingStrength === 0 ? { damping_strength: 0 } : {}),
  };
}

/** The driver-aids object (`serializeDriverAidsJson` is its JSON); `own`: a converted car's own physics, for the model's */
export function driverAids(
  id: CarId | VehicleModelId,
  preset: AssistPreset,
  settings: DriverAidSettings,
  aidLevels: DriverAidLevels,
  autoShift: boolean,
  autoClutch: boolean,
  padSteer: V4PadSteerVariant | null = null,
  own?: CarSimProfile | null
): DriverAidsJson {
  const vehicle = aidsVehicle(id);
  const profile = own ?? simProfile(vehicle);
  // On V4: a keyboard self-steer the player hasn't set is V4's own (`V4_KEYBOARD_SELF_STEER`), sent resolved
  const steer: SteeringAssistSettings = steeringAssistSettings(settings.padTuning, settings.keyboardTuning, true);
  const controller = snake(steer.controller) as Record<string, unknown> & { steering_rate: number; rate_increase_with_speed: number };
  const out: DriverAidsJson = {
    version: DRIVER_AIDS_VERSION,
    vehicle,
    preset,
    auto_shift: autoShift,
    auto_clutch: autoClutch,
    levels: {
      tc: dial(aidLevels.tcLevel, 0),
      tc2: dial(aidLevels.tc2Level, 1),
      tc_slip_angle: dial(aidLevels.tcSlipAngleLevel, 0),
      abs: dial(aidLevels.absLevel, 0),
    },
    steering: {
      gamepad_assist: settings.gamepadAssist !== false,
      rim_speed_deg_s: DRIVER_RIM_SPEED_DEG_S,
      steer_ratio: profile.steerRatio ?? DEFAULT_RIM_STEER_RATIO,
      // (the lock V4 scales the pad's rate by: the config it runs the car on, `serializeCarConfigEnvelopeJson`'s)
      controller: noneAtZero(padSteer ? padSteerController(controller, padSteer, profile.config.chassis.maxRoadWheelDeg) : controller, settings.padTuning),
      keyboard: noneAtZero(snake(steer.keyboard) as Record<string, unknown>, settings.keyboardTuning),
      keyboard_steer: profile.keyboardSteer ? (snake(profile.keyboardSteer) as Record<string, unknown>) : null,
    },
    car: {
      abs_allowed: profile.absAllowed !== false,
      endurance_abs_maps: profile.enduranceAbsMaps === true,
      tc_slip_angle_dial: profile.tcSlipAngleDial === true,
      factory_tc: profile.assistDials.pro.tcLevel > 0,
      assist_dials: snake(profile.assistDials) as Record<string, unknown>,
      electronics: snake(profile.electronics ?? F12026_ELECTRONICS) as Record<string, unknown>,
    },
  };
  return finiteDeep(out, "driver aids") as DriverAidsJson;
}

/** The first V4 build whose live controls take the brake migration and the motor's dials */
const V4_MOTOR_DIALS_REVISION = 7;

/** The ERS modes V4's live controls take (lc-ai `LiveControls`): any other is left out */
const V4_ERS_MODES: ReadonlySet<string> = new Set(["PSH", "RAC", "BAL", "LIC", "CHR"]);

/**
 * The cockpit dials the player has on the car now, as V4's live controls (`set_live_controls_json`, lc-ai
 * `LiveControls`): the brake bias, the engine map, the ERS mode (on a car with ERS modes) and the TC, TC2, TC slip-angle
 * and ABS levels, and the differential's entry, mid-corner and exit dials on a car with them in the cockpit, as the TS
 * car holds them after its own clamps and the preset's bans. Every field finite; the ERS mode only when the car has modes
 * and it is one V4 knows, the bias only when the car has one, the differential only when it is in the cockpit (V4 keeps
 * the garage's on any other car).
 *
 * A bias the driver hasn't dialled (`LiveTunerState.v4Bias`) is V4's own, so none is sent and the car brakes exactly as an
 * AI's. V4 keeps the last one it was sent, through a change of car too, so once one was (`biasSent`) its own goes as well
 *
 * The brake migration, a prototype's motor deployment and regeneration (kW) and an electric-drive hybrid's own drive mode
 * go only to a build that knows them (`revision`: the loaded build's): an older one refuses the whole call over one
 * field it does not know, and with it every other dial
 */
export function serializeLiveControlsJson(st: LiveTunerState, biasSent = false, revision = v4PhysicsRevision()): string {
  const o: Record<string, number | string> = {};
  const num = (k: string, x: number | undefined): void => {
    if (typeof x === "number" && Number.isFinite(x)) o[k] = x;
  };
  // (none on a car braking its rear axle alone: it has no bias dial, and shows 0)
  const own = st.v4Bias;
  const bias = !own || own.dialled ? st.brakeBiasPct : biasSent ? own.ownPct : 0;
  if (bias > 0) num("brakeBiasPct", bias);
  num("engineMap", st.engineMap);
  if (st.hasErs && V4_ERS_MODES.has(st.ersMode)) o.ersMode = st.ersMode;
  num("tcLevel", st.tcLevel);
  num("tc2Level", st.tc2Level);
  num("tcSlipAngleLevel", st.tcSlipAngleLevel);
  num("absLevel", st.absLevel);
  if (st.hasCockpitDiff) {
    num("diffEntry", st.diffEntry);
    num("diffMid", st.diffMid);
    num("diffExit", st.diffExit);
  }
  if (revision >= V4_MOTOR_DIALS_REVISION) {
    num("brakeMigrationPct", st.brakeMigrationPct);
    num("motorDeployKw", st.motorDeployKw ?? undefined);
    num("regenKw", st.regenKw ?? undefined);
    if ((st.driveModes?.length ?? 0) > 1) num("driveMode", st.driveMode);
  }
  return JSON.stringify(o);
}

/** The player's driver layer as the `set_driver_aids` JSON (`DriverAidsJson`) */
export function serializeDriverAidsJson(
  id: CarId | VehicleModelId,
  settings: DriverAidSettings & Pick<PlayerSettings, "assistPreset">,
  aidLevels: DriverAidLevels,
  autoShift: boolean,
  autoClutch: boolean,
  padSteer: V4PadSteerVariant | null = null,
  own?: CarSimProfile | null
): string {
  return JSON.stringify(driverAids(id, settings.assistPreset, settings, aidLevels, autoShift, autoClutch, padSteer, own));
}

/** A dial's whole level, `lo`..12 (a value that is not a number: `lo`) */
function dial(v: number, lo: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(12, Math.round(v))) : lo;
}

/** camelCase keys to snake_case, all the way down (arrays kept, undefined fields left out) */
function snake(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(snake);
  if (v !== null && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = snake(x);
    return o;
  }
  return v;
}

/** The value as it is, once every number in it is finite and it holds nothing but JSON (throws naming the path) */
function finiteDeep<T>(v: T, path: string): T {
  const walk = (x: unknown, at: string): void => {
    if (typeof x === "number") {
      if (!Number.isFinite(x)) throw new Error(`v4-aids-serializer: ${at} is ${x}`);
    } else if (Array.isArray(x)) x.forEach((y, i) => walk(y, `${at}[${i}]`));
    else if (x !== null && typeof x === "object") for (const [k, y] of Object.entries(x)) walk(y, `${at}.${k}`);
    else if (typeof x !== "string" && typeof x !== "boolean" && x !== null && x !== undefined) throw new Error(`v4-aids-serializer: ${at} is a ${typeof x}`);
  };
  walk(v, path);
  return v;
}
