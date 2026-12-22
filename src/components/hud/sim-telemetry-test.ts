/**
 * The Telemetry HUD layout (`sim-telemetry`), headless:
 *
 *  1. V4 frames published into a real SharedArrayBuffer and read by a `SabHudRuntime`: every reading of the model
 *     equals the frame's own (read back from the frame, so f32 rounding is the frame's)
 *  2. rows hidden per car: a GT3 (no battery, no performance modes, no Overtake), an LMDh (a battery without performance
 *     modes) and an LC26 (a battery, performance modes and Overtake), the battery from the frame's `HAS_BATTERY`; the
 *     coolant and its power cut only on a car that models its coolant or loses power to it; the live brake bias
 *  3. the TS physics: the layout reads the car's telemetry, the V4-only rows hidden
 *  4. the painter: every plate inside the window, none over the centre of the view, no non-finite drawing, the shown
 *     rows' words on the canvas and the hidden rows' not
 *  5. registered: a layout id of its own, after the game's own driving layouts, in every registry
 *
 * Run: npx tsx src/components/hud/sim-telemetry-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CarTelemetry } from "@/types/f1";
import { HUD_DAMAGE_FLAG, HUD_ERS_MODE, HUD_FLAG, HUD_OVERTAKE_STATE, HudFrame, HudFrameView, SimSharedBufferView } from "@/lib/sim/transport/abi";
import { BUILT_IN_HUD_LAYOUTS, HUD_LAYOUTS, TOOL_HUD_LAYOUTS, hudLayout, parseHudPreset } from "@/lib/settings/hud-layouts";
import { SabHudRuntime, newDamageStatus } from "./sab-hud-source";
import { createSimTelemetryModel, stripOfScreen, updateSimTelemetryModel, type SimTelemetryModel } from "./sim-telemetry-model";
import { SIM_TELEMETRY_WORDS_EN, SimTelemetryPainter, simTelemetryLayout } from "./sim-telemetry-painter";
import { TelemetryCanvasSource } from "./sim-telemetry-source";
import type { Canvas2DLike, HudRect } from "./hud-canvas-layer";

const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, "../../..");
let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const F = HudFrame.f;
const RAD_TO_DEG = 180 / Math.PI;
const KPA_TO_PSI = 0.1450377377;

function baseTelemetry(): CarTelemetry {
  const q = (): [number, number, number, number] => [0, 0, 0, 0];
  return {
    speedKmh: 0, speedMs: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0,
    longitudinalG: 0, lateralG: 0, verticalG: 0, altitudeM: 0, trackElevationM: 0, airDensityKgM3: 1.2,
    activeAeroMode: "Z_MODE", autoXMode: false, downforceN: 0, downforceKgf: 0, frontDownforceN: 0, rearDownforceN: 0,
    groundEffectFactor: 0, dragN: 0, icePowerKw: 0, mgukPowerKw: 0, totalPowerKw: 0, ersBatteryPercent: 0,
    manualOverrideActive: false, boostRemainingS: 0, turboBoostBar: 0, fuelKg: 0,
    tireSlipRatio: q(), wheelSlipRatios: q(), wheelSlipAnglesDeg: q(), wheelLoadsN: q(), wheelRideHeightsMm: q(),
    suspensionTravelMm: q(), suspensionVelocityMs: q(), tireTempsC: q(), tireWearPct: q(), tireGripFactor: q(), brakeTempsC: q(),
    wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"], onKerbLeft: false, onKerbRight: false, offTrack: false, surface: "asphalt",
    trackDistanceM: 0, trackProgress: 0, lateralOffsetM: 0, gapToRacingLineM: 0, headingErrorRad: 0, targetCornerSpeedKmh: 0,
    brakingUrgency: 0, currentSector: 1, currentTurnNumber: 0, currentTurnName: "", bankingDeg: 0, slopePercent: 0,
    lapCount: 0, currentLapTimeMs: 0, lastLapTimeMs: null, bestLapTimeMs: null, sectorTimesMs: [0, 0, 0],
    bestSectorTimesMs: [null, null, null], topSpeedThisLapKmh: 0, allTimeTopSpeedKmh: 0, aiAutopilot: false,
  };
}

interface CarFrame {
  ersCapacityJ: number;
  /** The frame's `HAS_BATTERY` */
  battery: boolean;
  ersMode: number;
  overtake: number;
  /** The coolant's power share left (1: full power) */
  derate?: number;
}

/** Tick i of a car's frame: values that move every tick */
function writeFrame(v: HudFrameView, i: number, car: CarFrame): void {
  const s = i / 60;
  v.set(F.tick_seq, i + 1);
  v.set(F.sim_time_s, s);
  v.set(F.current_lap_ms, 1000 * s + 0.25);
  v.set(F.last_lap_ms, i > 30 ? 91234.5 : 0);
  v.set(F.best_lap_ms, i > 30 ? 90876.25 : -1);
  v.set(F.speed_kmh, 120 + 80 * Math.sin(s));
  v.set(F.rpm, 6000 + 3000 * Math.sin(s * 1.7));
  v.set(F.redline_rpm, 9000);
  v.set(F.throttle, 0.5 + 0.5 * Math.sin(s * 2));
  v.set(F.brake, Math.max(0, -Math.sin(s * 2)));
  v.set(F.clutch, 1);
  v.set(F.steer_norm, Math.sin(s * 0.9) * 0.8);
  v.set(F.lat_g, Math.sin(s * 0.9) * 2.1);
  v.set(F.lon_g, Math.cos(s * 2) * -1.3);
  v.set(F.vert_g, 0.1 * Math.sin(s * 13));
  v.set(F.yaw_rate_rad_s, 0.4 * Math.sin(s));
  v.set(F.pitch_rad, 0.01 * Math.sin(s));
  v.set(F.roll_rad, 0.02 * Math.cos(s));
  v.set(F.ride_height_front_m, 0.05 + 0.005 * Math.sin(s));
  v.set(F.ride_height_rear_m, 0.07 + 0.004 * Math.cos(s));
  v.set(F.fuel_kg, 100 - s * 0.03);
  v.set(F.fuel_capacity_kg, 120);
  v.set(F.ers_capacity_j, car.ersCapacityJ);
  v.set(F.ers_energy_j, car.ersCapacityJ * 0.6);
  v.set(F.ers_deploy_kw, car.ersCapacityJ > 0 ? 120 + i : 0);
  v.set(F.ers_harvest_kw, car.ersCapacityJ > 0 ? 40 : 0);
  v.set(F.gear, 1 + (i % 6));
  v.set(F.ers_mode, car.ersMode);
  v.set(F.overtake_state, car.overtake);
  v.set(F.lap_count, 2);
  v.set(F.flag_bits, (i % 3 === 0 ? HUD_FLAG.TC_ACTIVE : 0) | (i % 5 === 0 ? HUD_FLAG.ABS_ACTIVE : 0) | (car.battery ? HUD_FLAG.HAS_BATTERY : 0));
  v.set(F.downforce_n, 3100 + 900 * Math.sin(s), 0);
  v.set(F.downforce_n, 4200 + 1100 * Math.sin(s), 1);
  v.set(F.drag_n, 2600 + 700 * Math.sin(s));
  v.set(F.coolant_temp_c, 96 + 4 * Math.sin(s));
  v.set(F.power_derate, car.derate ?? 1);
  v.set(F.brake_bias_front, 0.58 + 0.02 * Math.sin(s));
  // Damage: a front-left hit (body front and left, the FL suspension) and the FL tyre flat, in the damage's FR FL RR RL
  for (let z = 0; z < 4; z++) v.set(F.damage_body, [0.3, 0, 0.2, 0][z] + i * 1e-3, z);
  for (let c = 0; c < 4; c++) v.set(F.damage_suspension, [0.05, 0.6, 0, 0.1][c], c);
  v.set(F.damage_overall, 0.25 + i * 1e-3);
  v.set(F.damage_flags, HUD_DAMAGE_FLAG.PUNCTURE_FL | (i === 59 ? HUD_DAMAGE_FLAG.TERMINAL : 0));
  for (let c = 0; c < 4; c++) {
    for (let st = 0; st < 3; st++) {
      v.set(F.tyre_surface_temp_c, 80 + c * 5 + st * 3 + Math.sin(s + c) * 10, c * 3 + st);
      v.set(F.tyre_bulk_temp_c, 70 + c * 2, c * 3 + st);
    }
    v.set(F.tyre_carcass_temp_c, 76 + c * 2 + Math.sin(s - c), c);
    // A different bulk under each strip, so a strip read off another's shows
    for (let st = 0; st < 3; st++) v.set(F.tyre_grip_carcass_temp_c, 74 + c * 2 + st * 1.5 + Math.sin(s - c), c * 3 + st);
    v.set(F.tyre_pressure_kpa, 175 + c + Math.sin(s) * 2, c);
    v.set(F.brake_disc_temp_c, 300 + 200 * Math.abs(Math.sin(s + c)), c);
    v.set(F.tyre_wear, 0.01 * c + s * 0.001, c);
    v.set(F.slip_ratio, 0.05 * Math.sin(s + c), c);
    v.set(F.slip_angle_rad, 0.06 * Math.cos(s + c), c);
    v.set(F.normal_load_n, 4000 + 1000 * c, c);
    v.set(F.susp_travel_m, 0.02 + 0.001 * c, c);
  }
}

/** What the model must read for the frame */
function mismatches(m: SimTelemetryModel, v: HudFrameView): string[] {
  const out: string[] = [];
  const g = (fld: (typeof F)[keyof typeof F], i = 0) => v.get(fld, i);
  const eq = (name: string, got: number | string | boolean, want: number | string | boolean) => {
    if (!Object.is(got, want)) out.push(`${name}: ${String(got)} vs ${String(want)}`);
  };
  eq("speed", m.speedKmh, g(F.speed_kmh));
  eq("rpm", m.rpm, g(F.rpm));
  eq("gear", m.gear, g(F.gear));
  eq("throttle", m.throttle, g(F.throttle));
  eq("brake", m.brake, g(F.brake));
  eq("clutch", m.clutch, g(F.clutch));
  eq("steer", m.steer, g(F.steer_norm));
  eq("lonG", m.lonG, g(F.lon_g));
  eq("latG (+ right)", m.latG, 0 - g(F.lat_g));
  eq("vertG (with gravity, as the TS car's)", m.vertG, g(F.vert_g) + 1);
  eq("yaw rate", m.yawRateDegS, g(F.yaw_rate_rad_s) * RAD_TO_DEG);
  eq("pitch", m.pitchDeg, g(F.pitch_rad) * RAD_TO_DEG);
  eq("roll", m.rollDeg, g(F.roll_rad) * RAD_TO_DEG);
  eq("ride front", m.rideFrontMm, g(F.ride_height_front_m) * 1000);
  eq("ride rear", m.rideRearMm, g(F.ride_height_rear_m) * 1000);
  eq("fuel", m.fuelKg, g(F.fuel_kg));
  eq("deploy", m.deployKw, g(F.ers_deploy_kw));
  eq("harvest", m.harvestKw, g(F.ers_harvest_kw));
  // The charge on a car with a battery; none on a placeholder store
  eq("charge", m.socPct, (g(F.flag_bits) & HUD_FLAG.HAS_BATTERY) !== 0 ? (100 * g(F.ers_energy_j)) / g(F.ers_capacity_j) : 0);
  eq("overtake", m.overtake, g(F.overtake_state));
  eq("tc lamp", m.tcActive, (g(F.flag_bits) & HUD_FLAG.TC_ACTIVE) !== 0);
  eq("abs lamp", m.absActive, (g(F.flag_bits) & HUD_FLAG.ABS_ACTIVE) !== 0);
  eq("current lap", m.currentLapMs, g(F.current_lap_ms));
  eq("last lap", m.lastLapMs, g(F.last_lap_ms) > 0 ? g(F.last_lap_ms) : Number.NaN);
  eq("best lap", m.bestLapMs, g(F.best_lap_ms) > 0 ? g(F.best_lap_ms) : Number.NaN);
  eq("laps", m.lapCount, g(F.lap_count));
  eq("downforce front", m.downforceFrontN, g(F.downforce_n, 0));
  eq("downforce rear", m.downforceRearN, g(F.downforce_n, 1));
  eq("drag", m.dragN, g(F.drag_n));
  eq("brake bias (live)", m.biasPct, g(F.brake_bias_front) * 100);
  eq("hybrid rows by HAS_BATTERY", m.show.hybrid, (g(F.flag_bits) & HUD_FLAG.HAS_BATTERY) !== 0);
  if (m.show.coolant) {
    eq("coolant", m.coolantC, g(F.coolant_temp_c));
    eq("power cut", m.powerCut, 1 - g(F.power_derate));
  }
  if (m.show.damage) {
    eq("damage overall", m.damageOverall, g(F.damage_overall));
    for (let z = 0; z < 4; z++) eq(`damage body ${z}`, m.damageBody[z], g(F.damage_body, z));
    // Screen corners FL FR RL RR from the damage's FR FL RR RL
    for (let c = 0; c < 4; c++) eq(`damage susp ${c}`, m.damageSusp[c], g(F.damage_suspension, c ^ 1));
    eq("FL flat (screen corner 0)", m.damageFlat.join(), "true,false,false,false");
  }
  for (let c = 0; c < 4; c++) {
    const w = m.wheels[c];
    for (let s = 0; s < 3; s++) {
      eq(`w${c} surface ${s}`, w.surfaceC[s], g(F.tyre_surface_temp_c, c * 3 + stripOfScreen(c, s)));
      // Each strip its own tread bulk, as the frame carries it
      eq(`w${c} grip carcass ${s}`, w.gripCarcassC[s], g(F.tyre_grip_carcass_temp_c, c * 3 + stripOfScreen(c, s)));
    }
    eq(`w${c} liner`, w.linerC, g(F.tyre_bulk_temp_c, c * 3));
    eq(`w${c} pressure`, w.pressurePsi, g(F.tyre_pressure_kpa, c) * KPA_TO_PSI);
    eq(`w${c} wear`, w.wearPct, g(F.tyre_wear, c) * 100);
    eq(`w${c} load`, w.loadN, g(F.normal_load_n, c));
    eq(`w${c} slip ratio`, w.slipRatio, g(F.slip_ratio, c));
    eq(`w${c} slip angle`, w.slipAngleDeg, g(F.slip_angle_rad, c) * RAD_TO_DEG);
    eq(`w${c} travel`, w.travelMm, g(F.susp_travel_m, c) * 1000);
    eq(`w${c} disc`, w.brakeDiscC, g(F.brake_disc_temp_c, c));
  }
  return out;
}

/** A canvas that counts what it is asked to draw */
class SpyContext implements Canvas2DLike {
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  lineWidth = 1;
  font = "";
  textAlign = "start";
  textBaseline = "alphabetic";
  globalAlpha = 1;
  direction = "inherit";
  texts: string[] = [];
  nonFinite = 0;
  rects: HudRect[] = [];
  private n(...v: number[]): void {
    for (const x of v) if (!Number.isFinite(x)) this.nonFinite++;
  }
  save(): void {}
  restore(): void {}
  clearRect(x: number, y: number, w: number, h: number): void {
    this.n(x, y, w, h);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.n(x, y, w, h);
    this.rects.push({ x, y, w, h });
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.n(x, y, w, h);
  }
  beginPath(): void {}
  moveTo(x: number, y: number): void {
    this.n(x, y);
  }
  lineTo(x: number, y: number): void {
    this.n(x, y);
  }
  arc(x: number, y: number, r: number, a: number, b: number): void {
    this.n(x, y, r, a, b);
  }
  closePath(): void {}
  fill(): void {}
  stroke(): void {}
  fillText(text: string, x: number, y: number): void {
    this.n(x, y);
    this.texts.push(text);
  }
}

// (the cars without a battery carry a 1 J placeholder store)
const GT3: CarFrame = { ersCapacityJ: 1, battery: false, ersMode: HUD_ERS_MODE.NONE, overtake: HUD_OVERTAKE_STATE.NONE };
const LMDH: CarFrame = { ersCapacityJ: 900e3, battery: true, ersMode: HUD_ERS_MODE.NONE, overtake: HUD_OVERTAKE_STATE.NONE };
const LC26: CarFrame = { ersCapacityJ: 4e6, battery: true, ersMode: HUD_ERS_MODE.RAC, overtake: HUD_OVERTAKE_STATE.AVAILABLE };

/** 60 ticks of a car's frames through the runtime into the model; the model's mismatches and the last model */
function drive(car: CarFrame, channels?: Partial<NonNullable<CarTelemetry["f12026"]>>, damageOn = false): { errors: string[]; model: SimTelemetryModel; rt: SabHudRuntime } {
  const sab = SimSharedBufferView.create(true);
  const rt = new SabHudRuntime(sab, baseTelemetry(), { scheduler: null });
  const session = { ...baseTelemetry(), liveTuner: { brakeBiasPct: 56.5, tcLevel: 3, absLevel: 2 } as CarTelemetry["liveTuner"], f12026: channels as CarTelemetry["f12026"], practiceDamage: damageOn ? newDamageStatus() : undefined };
  rt.setSessionSource(() => session);
  const frame = new HudFrameView(sab.view, 0);
  const model = createSimTelemetryModel();
  const errors: string[] = [];
  for (let i = 0; i < 60; i++) {
    const slot = sab.backSlot("hud");
    frame.base = sab.hudOffset(slot);
    writeFrame(frame, i, car);
    sab.publish("hud", slot);
    rt.poll();
    updateSimTelemetryModel(model, rt.getSnapshot(), rt.raw);
    errors.push(...mismatches(model, frame).map((e) => `tick ${i}: ${e}`));
  }
  return { errors, model, rt };
}

// ---- 1 + 2. V4 frames, per car

const gt3 = drive(GT3);
check("V4 GT3: 60 ticks, every reading equals the frame's", gt3.errors.length === 0, gt3.errors.slice(0, 3).join("; "));
{
  const sh = gt3.model.show;
  check("V4 GT3: no hybrid, ERS mode or Overtake rows (its placeholder store, no HAS_BATTERY)", !sh.hybrid && !sh.ersMode && !sh.overtake);
  check("V4 GT3: the frame's layers, yaw rate, attitude, ride height and aero loads shown", sh.layers && sh.yawRate && sh.attitude && sh.rideHeight && sh.aero);
  check("V4 GT3: the brake bias as applied (the frame's, not the tuner's 56.5 %), the aid levels from the tuner", sh.bias && gt3.model.biasPct !== 56.5 && gt3.model.biasPct > 55 && gt3.model.biasPct < 61 && gt3.model.tcLevel === 3 && gt3.model.absLevel === 2);
  check("V4 GT3 without a coolant model, at full power: no coolant rows", !sh.coolant);
}
const lmdh = drive(LMDH);
check("V4 LMDh: every reading equals the frame's", lmdh.errors.length === 0, lmdh.errors.slice(0, 3).join("; "));
check("V4 LMDh: the hybrid rows, no ERS mode (none in the frame), no Overtake", lmdh.model.show.hybrid && !lmdh.model.show.ersMode && !lmdh.model.show.overtake);
const lc26 = drive(LC26);
check("V4 LC26: every reading equals the frame's", lc26.errors.length === 0, lc26.errors.slice(0, 3).join("; "));
check(
  "V4 LC26: the hybrid rows, its ERS mode by name, Overtake ready",
  lc26.model.show.hybrid && lc26.model.show.ersMode && lc26.model.ersMode === "RAC" && lc26.model.show.overtake && lc26.model.overtake === HUD_OVERTAKE_STATE.AVAILABLE
);

{
  // The frame's HAS_BATTERY decides, not the store's size nor the page car's channels
  const gt3Store = drive({ ...GT3, ersCapacityJ: 4e6 }, { carId: "amg-gt3", hasErs: false, hasDrs: false });
  check("V4 GT3 whose frame carries a store but no HAS_BATTERY: no hybrid rows", gt3Store.errors.length === 0 && !gt3Store.model.show.hybrid);
  const chSayBattery = drive(GT3, { carId: "f12026-car", hasErs: true, hasDrs: false });
  check("V4: channels with a battery but a frame without HAS_BATTERY: no hybrid rows", chSayBattery.errors.length === 0 && !chSayBattery.model.show.hybrid);
  const lc26Ch = drive(LC26, { carId: "f12026-car", hasErs: true, hasDrs: false });
  check("V4 LC26 with its channels: the hybrid rows", lc26Ch.errors.length === 0 && lc26Ch.model.show.hybrid);
  // The coolant: a car that models it (its channels say), or any car losing power to it now
  const amg = drive(GT3, { carId: "amg-gt3", hasErs: false, hasDrs: false, hasCoolantModel: true });
  check("V4 AMG GT3 (a coolant model) at full power: the coolant rows, the frame's temperature, no power cut", amg.errors.length === 0 && amg.model.show.coolant && amg.model.powerCut === 0 && amg.model.coolantC > 90, amg.errors.slice(0, 3).join("; "));
  const hot = drive({ ...GT3, derate: 0.91 }, { carId: "bmw-m6-gt3", hasErs: false, hasDrs: false });
  check("V4: a car losing power to its coolant shows the rows, the cut 9 %", hot.errors.length === 0 && hot.model.show.coolant && Math.abs(hot.model.powerCut - 0.09) < 1e-6, hot.errors.slice(0, 3).join("; "));
  const amgCtx = new SpyContext();
  new SimTelemetryPainter(amgCtx, amg.rt, 1280, 720, true).draw(amg.model, true);
  check("painter, V4 AMG GT3: the coolant and power cut rows, the aero rows", amgCtx.texts.includes(SIM_TELEMETRY_WORDS_EN.coolant) && amgCtx.texts.includes(SIM_TELEMETRY_WORDS_EN.powerCut) && amgCtx.texts.includes(SIM_TELEMETRY_WORDS_EN.downforceFront) && amgCtx.texts.includes(SIM_TELEMETRY_WORDS_EN.drag) && amgCtx.nonFinite === 0);
}

{
  // Damage: off in the session, no rows (the frame's readout is never shown); on, the frame's own values
  check("V4, damage off in the session: no damage rows", !gt3.model.show.damage && gt3.rt.getSnapshot().practiceDamage === undefined);
  const hurt = drive(GT3, undefined, true);
  const pd = hurt.rt.getSnapshot().practiceDamage;
  check("V4, damage on: the frame's damage, by screen corner, the flat FL tyre and the car put out", hurt.errors.length === 0 && hurt.model.show.damage && pd?.terminal === true && pd.punctured.join() === "false,true,false,false" && pd.steerPull === null, hurt.errors.slice(0, 3).join("; "));
  const ctx = new SpyContext();
  new SimTelemetryPainter(ctx, hurt.rt, 1280, 720, true).draw(hurt.model, true);
  check("painter, V4 damage on: the damage rows, the flat tyre's word", ctx.texts.includes(SIM_TELEMETRY_WORDS_EN.damage) && ctx.texts.includes(SIM_TELEMETRY_WORDS_EN.flat) && ctx.nonFinite === 0);
}

// ---- 3. the TS physics

{
  const m = createSimTelemetryModel();
  const t: CarTelemetry = {
    ...baseTelemetry(),
    speedKmh: 211.5, rpm: 7400, gear: 5, downforceN: 6400, frontDownforceN: 2700, rearDownforceN: 3700, dragN: 2900, fuelKg: 61.25,
    wheelRideHeightsMm: [52, 54, 71, 73], tirePressuresPsi: [27.1, 27.3, 26.8, 26.9], tireWearPct: [3, 4, 5, 6],
    tireBandTempsC: [[80, 82, 84], [85, 83, 81], [86, 88, 90], [91, 89, 87]], brakeTempsC: [410, 420, 300, 310],
    f12026: { tcActive: true, absActive: false } as CarTelemetry["f12026"],
  };
  updateSimTelemetryModel(m, t, null);
  const sh = m.show;
  check("TS GT3: V4-only rows hidden (layers, yaw rate, attitude); no hybrid or Overtake", !m.v4 && !sh.layers && !sh.yawRate && !sh.attitude && !sh.hybrid && !sh.overtake && !sh.ersMode);
  check("TS GT3: the aero loads by axle and ride height from the TS car, no coolant rows", sh.aero && m.downforceFrontN === 2700 && m.downforceRearN === 3700 && m.dragN === 2900 && sh.rideHeight && m.rideFrontMm === 53 && m.rideRearMm === 72 && !sh.coolant);
  check("TS GT3: the brake bias from the tuner", (() => { const b = createSimTelemetryModel(); updateSimTelemetryModel(b, { ...t, liveTuner: { brakeBiasPct: 57.5 } as CarTelemetry["liveTuner"] }, null); return b.show.bias && b.biasPct === 57.5; })());
  check("TS GT3: the strips from its band temperatures, pressures, wear, discs and TC lamp", m.wheels[1].gripC[0] === 85 && m.wheels[3].pressurePsi === 26.9 && m.wheels[2].wearPct === 5 && m.wheels[0].brakeDiscC === 410 && m.tcActive && !m.absActive);
  const tsHurt = createSimTelemetryModel();
  const raceDamage = { ...newDamageStatus(), front: 0.4, suspension: [0.7, 0, 0, 0] as [number, number, number, number], punctured: [true, false, false, false] as [boolean, boolean, boolean, boolean], overall: 0.3 };
  updateSimTelemetryModel(tsHurt, { ...t, race: { damage: raceDamage } as unknown as CarTelemetry["race"] }, null);
  check("TS: a race's damage, FR in the damage's order on screen corner 1", tsHurt.show.damage && tsHurt.damageBody[0] === 0.4 && tsHurt.damageSusp[1] === 0.7 && tsHurt.damageFlat.join() === "false,true,false,false" && !createSimTelemetryModel().show.damage);
  check("TS: vertical g as the TS car gives it (gravity in)", (() => { const v = createSimTelemetryModel(); updateSimTelemetryModel(v, { ...t, verticalG: 1.02 }, null); return v.vertG === 1.02; })());
  check("TS GT3: no surface or bulk reading where the TS car gives none", Number.isNaN(m.wheels[0].surfaceC[0]) && Number.isNaN(m.wheels[0].gripCarcassC[1]) && Number.isNaN(m.wheels[0].linerC));
  // A TS GT3's telemetry as the game fills it: a full "battery" and the Overtake flags, on a car with neither
  const gtDefaults = createSimTelemetryModel();
  updateSimTelemetryModel(gtDefaults, { ...t, ersBatteryPercent: 100, overtakeAvailable: false, overtakeInUse: false, overtakingRules: "drs-rear" }, null);
  check("TS GT3 with the game's default battery and Overtake flags: no hybrid or Overtake rows", !gtDefaults.show.hybrid && !gtDefaults.show.overtake);
  const hy = createSimTelemetryModel();
  const lcCh = { carId: "f12026-car", hasErs: true, hasDrs: false, tcActive: false, absActive: false } as CarTelemetry["f12026"];
  updateSimTelemetryModel(hy, { ...t, f12026: lcCh, ersBatteryPercent: 64, mgukPowerKw: -120, overtakingRules: "straight-mode-2026", overtakeAvailable: true, overtakeInUse: false }, null);
  check("TS LC26: the hybrid rows (harvesting 120 kW) and Overtake ready", hy.show.hybrid && hy.harvestKw === 120 && hy.deployKw === 0 && hy.show.overtake && hy.overtake === HUD_OVERTAKE_STATE.AVAILABLE);

  // The TS source the canvas layer draws from
  const src = new TelemetryCanvasSource(() => t, () => [6000, 8500]);
  for (let i = 0; i < 300; i++) src.sample();
  check("TS source: 4 s of traces at most, the redline from the rev range, a tick a sample", src.raw.traces.count === 240 && src.raw.redlineRpm === 8500 && src.raw.tickSeq === 300 && src.raw.brakeDiscTempC[1] === 420);
}

// ---- 4. the painter

function inside(r: HudRect, w: number, h: number): boolean {
  return r.x >= 0 && r.y >= 0 && r.x + r.w <= w + 0.5 && r.y + r.h <= h + 0.5 && r.w > 0 && r.h > 0;
}
/** Whether `r` reaches into the centre of the view: the middle 40 % across, from 12 % to 88 % down */
function overCentre(r: HudRect, w: number, h: number): boolean {
  const cx0 = w * 0.3, cx1 = w * 0.7, cy0 = h * 0.12, cy1 = h * 0.88;
  return r.x < cx1 && r.x + r.w > cx0 && r.y < cy1 && r.y + r.h > cy0;
}
for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1080], [1024, 768]] as const) {
  for (const v4 of [true, false]) {
    const l = simTelemetryLayout(w, h, v4);
    const boxes = [l.car, l.tyreGrid, l.trace, l.gMeter, l.leds, l.radar].filter((b): b is HudRect => b !== null);
    check(`layout ${w}×${h} ${v4 ? "V4" : "TS"}: every plate inside the window, none over the centre of the view`, boxes.every((b) => inside(b, w, h)) && boxes.every((b) => !overCentre(b, w, h)), JSON.stringify(boxes.filter((b) => overCentre(b, w, h))));
    check(`layout ${w}×${h} ${v4 ? "V4" : "TS"}: the radar under V4 only, the canvas layer's tyres off (the tyre plate has them)`, (l.radar !== null) === v4 && l.tyres === null);
  }
}
{
  const ctx = new SpyContext();
  const p = new SimTelemetryPainter(ctx, lc26.rt, 1280, 720, true);
  p.draw(lc26.model, true);
  const said = new Set(ctx.texts);
  check("painter, V4 LC26: nothing non-finite drawn", ctx.nonFinite === 0, String(ctx.nonFinite));
  check("painter, V4 LC26: hybrid, ERS mode and Overtake rows on the canvas", said.has(SIM_TELEMETRY_WORDS_EN.charge) && said.has("RAC") && said.has(SIM_TELEMETRY_WORDS_EN.overtakeStates[2]));
  check("painter, V4 LC26: the tyres' surface, bulk and liner rows, the aero rows, no coolant rows (no model, full power)", said.has(SIM_TELEMETRY_WORDS_EN.surface) && said.has(SIM_TELEMETRY_WORDS_EN.carcass) && said.has(SIM_TELEMETRY_WORDS_EN.liner) && said.has(SIM_TELEMETRY_WORDS_EN.downforceRear) && !said.has(SIM_TELEMETRY_WORDS_EN.coolant));
  check("painter, V4 LC26: the best lap drawn as a lap time", said.has("1:30.876"));
  check("painter: every filled box inside the window", ctx.rects.every((r) => r.x >= -1 && r.y >= -1 && r.x + r.w <= 1281 && r.y + r.h <= 721));

  const g = new SpyContext();
  new SimTelemetryPainter(g, gt3.rt, 1280, 720, true).draw(gt3.model, true);
  const gs = new Set(g.texts);
  check("painter, V4 GT3: no hybrid or Overtake rows on the canvas", !gs.has(SIM_TELEMETRY_WORDS_EN.charge) && !gs.has(SIM_TELEMETRY_WORDS_EN.hybrid) && !gs.has(SIM_TELEMETRY_WORDS_EN.overtake));
  // A second frame with the same readings builds no new label: the same strings come back
  const first = g.texts.slice();
  g.texts.length = 0;
  const again = new SimTelemetryPainter(g, gt3.rt, 1280, 720, true);
  again.draw(gt3.model, true);
  check("painter: a frame draws the same words for the same readings", first.length > 40 && g.texts.join("|") === first.join("|"), `${first.length} vs ${g.texts.length}`);
}

// ---- 5. registered

{
  check("an id of its own, after the game's own driving layouts, and kept by a save", TOOL_HUD_LAYOUTS.map((l) => l.id).join() === "sim-telemetry" && HUD_LAYOUTS.findIndex((l) => l.id === "sim-telemetry") === BUILT_IN_HUD_LAYOUTS.length && parseHudPreset("sim-telemetry") === "sim-telemetry" && hudLayout("sim-telemetry").id === "sim-telemetry");
  check("the retired \"telemetry\" id still opens on Blade", parseHudPreset("telemetry") === "blade");
  const src = (p: string) => readFileSync(path.join(repo, p), "utf8");
  check("in the in-race registry, the /kit/hud harness, the broadcast slots, the previews and the picker", [
    ["src/components/F1TelemetryHud.tsx", /"sim-telemetry": \{ component: SimTelemetryHud, \.\.\.SIM_TELEMETRY_STYLE \}/],
    ["src/app/kit/hud/HudHarness.tsx", /"sim-telemetry": \{ component: SimTelemetryHud, options: SIM_TELEMETRY_STYLE \}/],
    ["src/components/hud/RaceBroadcast.tsx", /"sim-telemetry": (LEFT|RIGHT)/],
    ["src/components/settings/hud-preview.tsx", /"sim-telemetry": simTelemetryDraw/],
    ["src/components/settings/HudLayoutPicker.tsx", /\.\.\.TOOL_HUD_LAYOUTS/],
  ].every(([f, re]) => (re as RegExp).test(src(f as string))));
  const locales = ["ar", "de", "en", "es", "fr", "id", "it", "ko", "pt-BR", "tr", "vi", "zh-Hans", "zh-Hant"];
  const missing = locales.filter((l) => {
    const h = JSON.parse(src(`src/i18n/messages/${l}/game.json`)).hudLayouts;
    return !h.simTelemetry || !h.simTelemetryDetail;
  });
  check("its name and line in every locale the picker shows", missing.length === 0, missing.join(","));
  const hs = JSON.parse(src("src/i18n/messages/en/hudStyles.json")).simTelemetry as Record<string, string>;
  const words = Object.keys(SIM_TELEMETRY_WORDS_EN).filter((k) => k !== "corners" && k !== "overtakeStates" && k !== "bodyZones");
  check("every plate word in English", words.every((k) => typeof hs[k] === "string" && hs[k] === (SIM_TELEMETRY_WORDS_EN as unknown as Record<string, string>)[k]) && hs.overtakeReady === "Ready");
  for (const f of ["sim-telemetry-model.ts", "sim-telemetry-painter.ts", "sim-telemetry-source.ts"]) {
    const code = src(`src/components/hud/${f}`).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    check(`${f}: no DOM, React or three.js`, !/(?<![.\w])(window|document|globalThis)\s*\.|\brequestAnimationFrame\s*\(/.test(code) && !/from ["'](react|three)/.test(code));
  }
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
