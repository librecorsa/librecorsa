/**
 * The Telemetry HUD layout's readings (`sim-telemetry`): what the physics is doing, from the V4 sim's HUD frame
 * (sab-hud-source.ts `raw` and its mirror) or, under the TS physics, from the car's telemetry alone.
 *
 * `update()` rewrites one model in place a display frame, with no allocation: the painter
 * (sim-telemetry-painter.ts) draws it. A row the car or the source doesn't have is hidden (`show`), never invented:
 * the hybrid rows only on a car with a battery, Overtake only under the 2026 straight-mode rules, the coolant and its
 * power cut only on a car whose coolant moves.
 *
 * No DOM, no React, no three.js.
 */
import type { CarTelemetry } from "@/types/f1";
import { HUD_ERS_MODE, HUD_FLAG, HUD_OVERTAKE_STATE } from "@/lib/sim/transport/abi";
import type { SabHudSnapshot } from "./sab-hud-source";

const RAD_TO_DEG = 180 / Math.PI;
const KPA_TO_PSI = 0.1450377377;

/** One wheel's readings */
export interface SimTelemetryWheel {
  /** Each strip's surface (°C), left to right as seen from behind; NaN when the source has none */
  surfaceC: Float64Array;
  /** The temperature each strip's grip is read at (°C), left to right as seen from behind */
  gripC: Float64Array;
  /** The tread bulk under each strip that the grip reads (°C), left to right as seen from behind; NaN without */
  gripCarcassC: Float64Array;
  /** The carcass liner (°C); NaN without */
  linerC: number;
  pressurePsi: number;
  wearPct: number;
  loadN: number;
  slipRatio: number;
  slipAngleDeg: number;
  travelMm: number;
  brakeDiscC: number;
}

/** Which rows are drawn */
export interface SimTelemetryShow {
  /** V4: the frame carries the surface / carcass layers and the liner */
  layers: boolean;
  yawRate: boolean;
  attitude: boolean;
  rideHeight: boolean;
  aero: boolean;
  /** The coolant and its power cut: a car that models its coolant, or one losing power to it now (V4) */
  coolant: boolean;
  hybrid: boolean;
  ersMode: boolean;
  overtake: boolean;
  bias: boolean;
  aidLevels: boolean;
  /** Damage is on in this session (the page's setting) */
  damage: boolean;
}

export interface SimTelemetryModel {
  /** True: from the V4 frame; false: the TS car's telemetry */
  v4: boolean;
  speedKmh: number;
  gear: number;
  rpm: number;
  throttle: number;
  brake: number;
  clutch: number;
  steer: number;
  lonG: number;
  latG: number;
  vertG: number;
  yawRateDegS: number;
  pitchDeg: number;
  rollDeg: number;
  rideFrontMm: number;
  rideRearMm: number;
  /** The aero's downforce on the front and rear axles and its drag (N) */
  downforceFrontN: number;
  downforceRearN: number;
  dragN: number;
  coolantC: number;
  /** The power the hot coolant takes away (0..1; 0 at full power) */
  powerCut: number;
  fuelKg: number;
  socPct: number;
  deployKw: number;
  harvestKw: number;
  /** "PSH", "RAC", ... or "" */
  ersMode: string;
  /** `HUD_OVERTAKE_STATE` */
  overtake: number;
  tcActive: boolean;
  absActive: boolean;
  tcLevel: number;
  absLevel: number;
  biasPct: number;
  currentLapMs: number;
  /** NaN until there is one */
  lastLapMs: number;
  bestLapMs: number;
  lapCount: number;
  /** The damage (0..1): overall, body front / rear / left / right, suspension and punctures by screen corner FL FR RL RR */
  damageOverall: number;
  damageBody: Float64Array;
  damageSusp: Float64Array;
  damageFlat: boolean[];
  /** The fitted compound's working window (°C) */
  window: [number, number];
  wheels: [SimTelemetryWheel, SimTelemetryWheel, SimTelemetryWheel, SimTelemetryWheel];
  show: SimTelemetryShow;
}

const ERS_MODE_NAMES = (() => {
  const names: string[] = [];
  for (const [name, code] of Object.entries(HUD_ERS_MODE)) names[code] = code === HUD_ERS_MODE.NONE ? "" : name;
  return names;
})();

const wheel = (): SimTelemetryWheel => ({
  surfaceC: new Float64Array(3).fill(Number.NaN),
  gripC: new Float64Array(3).fill(Number.NaN),
  gripCarcassC: new Float64Array(3).fill(Number.NaN),
  linerC: Number.NaN,
  pressurePsi: Number.NaN,
  wearPct: 0,
  loadN: 0,
  slipRatio: 0,
  slipAngleDeg: 0,
  travelMm: 0,
  brakeDiscC: 0,
});

export function createSimTelemetryModel(): SimTelemetryModel {
  return {
    v4: false,
    speedKmh: 0,
    gear: 0,
    rpm: 0,
    throttle: 0,
    brake: 0,
    clutch: 0,
    steer: 0,
    lonG: 0,
    latG: 0,
    vertG: 0,
    yawRateDegS: 0,
    pitchDeg: 0,
    rollDeg: 0,
    rideFrontMm: 0,
    rideRearMm: 0,
    downforceFrontN: 0,
    downforceRearN: 0,
    dragN: 0,
    coolantC: 0,
    powerCut: 0,
    fuelKg: 0,
    socPct: 0,
    deployKw: 0,
    harvestKw: 0,
    ersMode: "",
    overtake: HUD_OVERTAKE_STATE.NONE,
    tcActive: false,
    absActive: false,
    tcLevel: 0,
    absLevel: 0,
    biasPct: 0,
    currentLapMs: 0,
    lastLapMs: Number.NaN,
    bestLapMs: Number.NaN,
    lapCount: 0,
    damageOverall: 0,
    damageBody: new Float64Array(4),
    damageSusp: new Float64Array(4),
    damageFlat: [false, false, false, false],
    window: [85, 105],
    wheels: [wheel(), wheel(), wheel(), wheel()],
    show: { layers: false, yawRate: false, attitude: false, rideHeight: false, aero: false, coolant: false, hybrid: false, ersMode: false, overtake: false, bias: false, aidLevels: false, damage: false },
  };
}

/** The strip at screen place `s` (0 = left as seen from behind) of corner `c`, in the frame's [inner, mid, outer] */
export const stripOfScreen = (c: number, s: number): number => (s === 1 ? 1 : (c === 0 || c === 2) === (s === 0) ? 2 : 0);

const lapOrNaN = (ms: number | null | undefined): number => (typeof ms === "number" && ms > 0 && Number.isFinite(ms) ? ms : Number.NaN);

/**
 * The model from the telemetry `t` and, under V4, the frame's own readings `raw` (null under the TS physics). The
 * mirror a V4 runtime keeps is `t` then: the shared readings come from it either way.
 */
export function updateSimTelemetryModel(m: SimTelemetryModel, t: CarTelemetry, raw: SabHudSnapshot | null): void {
  const v4 = raw !== null;
  m.v4 = v4;
  m.speedKmh = t.speedKmh;
  m.gear = t.gear;
  m.rpm = t.rpm;
  m.throttle = t.throttle;
  m.brake = t.brake;
  // (the pedal, as its bar draws it: telemetry's clutch is the engagement)
  m.clutch = 1 - (t.clutch ?? 1);
  m.steer = t.steering;
  m.lonG = t.longitudinalG;
  m.latG = t.lateralG;
  // V4 takes gravity out of its vertical g; shown with it (+1 g at rest) as the TS car gives it
  m.vertG = (t.verticalG ?? 0) + (raw ? 1 : 0);
  m.fuelKg = t.fuelKg;
  m.currentLapMs = t.currentLapTimeMs ?? 0;
  m.lastLapMs = lapOrNaN(t.lastLapTimeMs);
  m.bestLapMs = lapOrNaN(t.bestLapTimeMs);
  m.lapCount = t.lapCount ?? 0;

  // The damage the driving layouts show: a race's, else practice's (under V4 the frame's, sab-hud-source.ts)
  const dmg = t.race?.damage ?? t.practiceDamage;
  m.show.damage = dmg != null;
  if (dmg) {
    m.damageOverall = dmg.overall;
    m.damageBody[0] = dmg.front;
    m.damageBody[1] = dmg.rear;
    m.damageBody[2] = dmg.left;
    m.damageBody[3] = dmg.right;
    // The damage lists its corners FR, FL, RR, RL
    for (let c = 0; c < 4; c++) {
      m.damageSusp[c] = dmg.suspension[c ^ 1];
      m.damageFlat[c] = dmg.punctured[c ^ 1];
    }
  }
  const win = t.tireOptimalTempC;
  if (win) {
    m.window[0] = win[0];
    m.window[1] = win[1];
  }
  const tuner = t.liveTuner;
  m.show.aidLevels = tuner !== undefined;
  // The brake bias: under V4 the one applied this step (the frame's), else the tuner's setting
  const liveBias = raw !== null && raw.brakeBiasFront > 0 && Number.isFinite(raw.brakeBiasFront);
  m.show.bias = liveBias || tuner !== undefined;
  m.biasPct = liveBias ? raw!.brakeBiasFront * 100 : (tuner?.brakeBiasPct ?? 0);
  m.tcLevel = tuner?.tcLevel ?? 0;
  m.absLevel = tuner?.absLevel ?? 0;

  const show = m.show;
  const ch = t.f12026;
  if (raw) {
    m.yawRateDegS = raw.yawRateRadS * RAD_TO_DEG;
    m.pitchDeg = raw.pitchRad * RAD_TO_DEG;
    m.rollDeg = raw.rollRad * RAD_TO_DEG;
    m.rideFrontMm = raw.rideHeightFrontM * 1000;
    m.rideRearMm = raw.rideHeightRearM * 1000;
    m.tcActive = (raw.flagBits & HUD_FLAG.TC_ACTIVE) !== 0;
    m.absActive = (raw.flagBits & HUD_FLAG.ABS_ACTIVE) !== 0;
    show.layers = true;
    show.yawRate = true;
    show.attitude = true;
    show.rideHeight = true;
    show.aero = true;
    m.downforceFrontN = raw.downforceFrontN;
    m.downforceRearN = raw.downforceRearN;
    m.dragN = raw.dragN;
    // The coolant where it moves: a car that models it (amg-gt3, lc-gt3, lc-lmdh, lc25), or any losing power to it
    show.coolant = ch?.hasCoolantModel === true || raw.powerDerate < 1;
    m.coolantC = raw.coolantTempC;
    m.powerCut = Number.isFinite(raw.powerDerate) ? Math.max(0, 1 - raw.powerDerate) : 0;
    // A battery: the frame says (`HAS_BATTERY`; the cars without one carry a 1 J placeholder store)
    const battery = (raw.flagBits & HUD_FLAG.HAS_BATTERY) !== 0;
    show.hybrid = battery;
    m.socPct = battery ? t.ersBatteryPercent : 0;
    m.deployKw = raw.ersDeployKw;
    m.harvestKw = raw.ersHarvestKw;
    m.ersMode = ERS_MODE_NAMES[raw.ersMode] ?? "";
    show.ersMode = m.ersMode !== "";
    m.overtake = raw.overtakeState;
    show.overtake = raw.overtakeState !== HUD_OVERTAKE_STATE.NONE;
  } else {
    const rh = t.wheelRideHeightsMm;
    show.layers = false;
    show.yawRate = false;
    show.attitude = false;
    show.rideHeight = Array.isArray(rh);
    if (rh) {
      m.rideFrontMm = (rh[0] + rh[1]) / 2;
      m.rideRearMm = (rh[2] + rh[3]) / 2;
    }
    show.aero = Number.isFinite(t.frontDownforceN) && Number.isFinite(t.rearDownforceN) && Number.isFinite(t.dragN);
    m.downforceFrontN = t.frontDownforceN;
    m.downforceRearN = t.rearDownforceN;
    m.dragN = t.dragN;
    // The TS car's telemetry carries no coolant
    show.coolant = false;
    m.tcActive = Boolean(ch?.tcActive);
    m.absActive = Boolean(ch?.absActive);
    // A battery: the car's own channels say (the HUD's charge readout); without them, a motor in the readings
    show.hybrid = ch ? (ch.hasBattery ?? ch.hasErs) : t.mgukPowerKw !== 0;
    m.socPct = t.ersBatteryPercent;
    m.deployKw = Math.max(0, t.mgukPowerKw);
    m.harvestKw = Math.max(0, -t.mgukPowerKw);
    m.ersMode = "";
    show.ersMode = false;
    // Overtake: only under the 2026 straight-mode rules (every car's telemetry may carry the flags)
    const rules = t.overtakingRules === "straight-mode-2026";
    show.overtake = rules;
    m.overtake = !rules ? HUD_OVERTAKE_STATE.NONE : t.overtakeInUse ? HUD_OVERTAKE_STATE.IN_USE : t.overtakeAvailable ? HUD_OVERTAKE_STATE.AVAILABLE : HUD_OVERTAKE_STATE.UNAVAILABLE;
  }

  const bands = t.tireBandTempsC;
  for (let c = 0; c < 4; c++) {
    const w = m.wheels[c];
    for (let s = 0; s < 3; s++) {
      if (raw) {
        const k = c * 3 + stripOfScreen(c, s);
        w.surfaceC[s] = raw.tyreSurfaceTempC[k];
        w.gripCarcassC[s] = raw.tyreGripCarcassTempC[k];
      } else {
        w.surfaceC[s] = Number.NaN;
        w.gripCarcassC[s] = Number.NaN;
      }
      w.gripC[s] = bands ? bands[c][s] : t.tireTempsC[c];
    }
    w.linerC = raw ? raw.tyreBulkTempC[c * 3] : Number.NaN;
    w.pressurePsi = raw ? raw.tyrePressureKpa[c] * KPA_TO_PSI : (t.tirePressuresPsi?.[c] ?? Number.NaN);
    w.wearPct = raw ? raw.tyreWear[c] * 100 : t.tireWearPct[c];
    w.loadN = t.wheelLoadsN[c];
    w.slipRatio = t.wheelSlipRatios[c];
    w.slipAngleDeg = t.wheelSlipAnglesDeg[c];
    w.travelMm = t.suspensionTravelMm[c];
    w.brakeDiscC = raw ? raw.brakeDiscTempC[c] : t.brakeTempsC[c];
  }
}
