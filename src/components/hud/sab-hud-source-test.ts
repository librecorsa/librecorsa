/**
 * The SharedArrayBuffer HUD runtime (sab-hud-source.ts) and its canvas layer (hud-canvas-layer.ts), headless:
 *
 *   npx tsx src/components/hud/sab-hud-source-test.ts
 *
 *  1. 600 HudFrame ticks published into a real SharedArrayBuffer through all three triple-buffer slots: every mapped
 *     CarTelemetry field and every raw V4 field (radar, traces, wake, rack torque, backend) matches what was written,
 *     to f32
 *  2. The hot writer over fake leaf nodes: no React render, and a poll whose tick_seq didn't move writes nothing
 *  3. A torn read is retried; a single-frame buffer (the sidecar's) reads; the injected scheduler drives polling
 *  4. The canvas layer draws its five widgets over the 600 ticks on a spy context, LTR, with no DOM
 *  5. Lap times from a lap clock (setLapClock) in place of the frame's, stepped by the page's place on the lap
 *     (placeOnLap) at the frames' sim time; the frame's own distance (V4's distance driven) not read; and back
 *  7. Once V4 drives, no field a HUD layout reads is still the telemetry the HUD started from (`STANDING` names the
 *     exceptions), and what V4 publishes nowhere reads as no reading
 *  6. poll() allocates nothing, with or without a new frame (and reading a lap clock); neither file touches the DOM or three.js; the layer takes
 *     a CanvasRenderingContext2D or an OffscreenCanvasRenderingContext2D (checked by the type checker)
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import type { CarTelemetry } from "@/types/f1";
import { GRIP_TEMP_SURFACE_SHARE } from "@/lib/sim/tyre-grip-temp";
import {
  AERO_MODE,
  BACKEND_MODE,
  HUD_FLAG,
  HudFrame,
  HudFrameView,
  RADAR_FLAG,
  RadarEntry,
  SimSharedBufferView,
} from "@/lib/sim/transport/abi";
import { HotHudWriter, type HotField, type HotNode } from "./hot-hud-writer";
import { RADAR_CONTACTS, SabHudRuntime, TRACE_LEN, type HudScheduler } from "./sab-hud-source";
import { HudCanvasLayer, LED_COUNT, type Canvas2DLike } from "./hud-canvas-layer";
import { V4LapClock } from "@/lib/sim/v4-lap-clock";

const here = path.dirname(new URL(import.meta.url).pathname);
let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
function run(section: string, fn: () => void): void {
  const before = failures;
  try {
    fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}

const F = HudFrame.f;

/** The telemetry the runtime starts from (the fields the frame doesn't carry keep these values) */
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

/** The fields a HUD layout reads that stay as the HUD started with them, each with the reason it may */
const STANDING: Record<string, string> = {};

/**
 * The fields a HUD layout reads from the page's own car, which V4 doesn't move: who drives, the session and race control,
 * and the driver's settings. Any other comes from V4's frame, the lap clock or the driven car. `f12026.` and `liveTuner.`:
 * a field of the car's channels or of its tuner
 */
const FROM_THE_PAGES_CAR: Record<string, string> = {
  aiAutopilot: "who drives and with what",
  drivingInput: "who drives and with what",
  lowGrip: "race control and the session",
  overtakingRules: "race control and the session",
  pit: "race control and the session",
  qualifying: "race control and the session",
  race: "race control and the session",
  recovery: "race control and the session",
  runId: "race control and the session",
  start: "race control and the session",
  startNotice: "race control and the session",
  startReactionMs: "race control and the session",
  timeTrial: "race control and the session",
  trackLimits: "race control and the session",
  tireOptimalPsi: "what the fitted tyre is made for, the same table for both cars",
  tireOptimalTempC: "what the fitted tyre is made for, the same table for both cars",
  "f12026.carId": "what the car has",
  "f12026.hasBattery": "what the car has",
  "f12026.hasCoolantModel": "what the car has",
  "f12026.hasDrs": "what the car has",
  "f12026.hasErs": "what the car has",
  "liveTuner.absAllowed": "what the car has",
  "liveTuner.driveModes": "what the car has",
  "liveTuner.hasCockpitDiff": "what the car has",
  "liveTuner.hasErs": "what the car has",
  "liveTuner.hasTcSlipAngle": "what the car has",
  "f12026.performanceMode": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.absLevel": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.brakeBiasPct": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.brakeMigrationPct": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.diffEntry": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.diffExit": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.diffMid": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.driveMode": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.engineMap": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.ersMode": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.motorDeployKw": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.regenKw": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.tc2Level": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.tcLevel": "a setting of the driver's, sent to V4 with every frame",
  "liveTuner.tcSlipAngleLevel": "a setting of the driver's, sent to V4 with every frame",
};

const bareCode = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The field names of an interface in `src/types/f1.ts` */
function fieldsOf(name: string): string[] {
  const types = bareCode(readFileSync(path.join(here, "../../types/f1.ts"), "utf8"));
  const keys: string[] = [];
  let depth = 0;
  for (const line of types.slice(types.indexOf("{", types.indexOf(`interface ${name} `)) + 1).split("\n")) {
    const field = depth === 0 ? /^\s*(\w+)\??:/.exec(line)?.[1] : undefined;
    if (field) keys.push(field);
    for (const ch of line) depth += "{([".includes(ch) ? 1 : "})]".includes(ch) ? -1 : 0;
    if (depth < 0) break;
  }
  return keys;
}
const FIELDS = { telemetry: fieldsOf("CarTelemetry"), channels: fieldsOf("F12026Channels"), tuner: fieldsOf("LiveTunerState") };

/** Every name the HUD's files use as a field (`.field` or "field"; more than they read, never fewer) */
function hudNames(): Set<string> {
  const files = [path.join(here, "../F1TelemetryHud.tsx")];
  const walk = (dir: string): void => {
    for (const f of readdirSync(dir)) {
      const at = path.join(dir, f);
      if (statSync(at).isDirectory()) walk(at);
      else if (/\.tsx?$/.test(f) && !/test\.tsx?$/.test(f) && f !== "sab-hud-source.ts" && !f.startsWith("HudHarness")) files.push(at);
    }
  };
  walk(here);
  const names = new Set<string>();
  for (const f of files) for (const m of bareCode(readFileSync(f, "utf8")).matchAll(/\.(\w+)\b|["'](\w+)["']/g)) names.add(m[1] ?? m[2]);
  return names;
}

/** A telemetry with every field given, and each of them different for each `n` */
function telemetryOf(n: number): CarTelemetry {
  const base = baseTelemetry() as unknown as Record<string, unknown>;
  const of = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(of);
    if (typeof v === "boolean") return n % 2 === 0;
    if (typeof v === "string") return `text ${n}`;
    return 1000 * n + 0.5;
  };
  const t: Record<string, unknown> = Object.fromEntries(FIELDS.telemetry.map((k) => [k, of(base[k])]));
  t.f12026 = Object.fromEntries(FIELDS.channels.map((k) => [k, of(0)]));
  t.liveTuner = Object.fromEntries(FIELDS.tuner.map((k) => [k, of(0)]));
  return t as unknown as CarTelemetry;
}

/** Tick i's frame, deterministic: values that move every tick, some that move slowly, radar slots that come and go */
function writeFrame(v: HudFrameView, i: number): void {
  const s = i / 60;
  v.set(F.tick_seq, i + 1);
  v.set(F.epoch, 3);
  v.set(F.sim_time_s, s);
  v.set(F.current_lap_ms, 1000 * s + 0.25);
  v.set(F.last_lap_ms, i > 300 ? 91234.5 : 0);
  v.set(F.best_lap_ms, i > 300 ? 90876.25 : -1);
  v.set(F.delta_best_s, Math.sin(s) * 0.7);
  v.set(F.speed_kmh, 120 + 180 * Math.abs(Math.sin(s * 0.3)));
  v.set(F.rpm, 6000 + 6000 * Math.abs(Math.sin(s * 1.7)));
  v.set(F.redline_rpm, 12000);
  v.set(F.shift_rpm, 11500);
  v.set(F.throttle, 0.5 + 0.5 * Math.sin(s * 2));
  v.set(F.brake, Math.max(0, -Math.sin(s * 2)));
  v.set(F.clutch, 1);
  v.set(F.steer_norm, Math.sin(s * 0.9) * 0.8);
  v.set(F.lat_g, Math.sin(s * 0.9) * 4.1);
  v.set(F.lon_g, Math.cos(s * 2) * -3.3);
  v.set(F.vert_g, 1 + 0.1 * Math.sin(s * 13));
  v.set(F.rack_torque_nm, 18 * Math.sin(s));
  v.set(F.ffb_norm, 0.6 * Math.sin(s));
  v.set(F.fuel_kg, 100 - s * 0.03);
  v.set(F.ers_energy_j, 2e6 + 1e6 * Math.sin(s));
  v.set(F.ers_capacity_j, 4e6);
  v.set(F.ers_deploy_kw, i % 3 ? 350 : 0);
  v.set(F.ers_harvest_kw, i % 3 ? 0 : 250);
  v.set(F.wake_df_deficit, 0.1 * Math.abs(Math.sin(s)));
  v.set(F.wake_cooling_deficit, 0.05 * Math.abs(Math.cos(s)));
  v.set(F.track_s_m, 12.5 * i);
  v.set(F.lateral_offset_m, Math.sin(s) * 3);
  v.set(F.gear, i % 50 === 0 ? -1 : 1 + (i % 8));
  v.set(F.active_aero_mode, i % 120 < 60 ? AERO_MODE.Z_MODE : AERO_MODE.X_MODE);
  v.set(F.ers_mode, i % 4);
  v.set(F.overtake_state, i % 2);
  v.set(F.lap_count, Math.floor(i / 300));
  v.set(F.race_pos, 1 + (i % 20));
  v.set(F.race_total, 20);
  v.set(F.flag_bits, (i % 7 === 0 ? HUD_FLAG.LAP_INVALID : 0) | (i % 11 === 0 ? HUD_FLAG.ENGINE_STALLED : 0) | HUD_FLAG.GREEN);
  v.set(F.sector_times_ms_valid, i % 4);
  for (let k = 0; k < 3; k++) {
    v.set(F.sector_times_ms, 30000 + k * 100 + i, k);
    v.set(F.best_sector_times_ms, i % 5 === k ? 0 : 29000 + k * 100, k);
  }
  v.set(F.gap_ahead_s, 1.25);
  v.set(F.gap_behind_s, 0.5);
  v.set(F.gap_leader_s, 12.5);
  v.set(F.penalty_s, i > 500 ? 5 : 0);
  v.set(F.water_depth_mm, 0.4);
  v.set(F.drs_or_aero_queue, i % 32);
  for (let c = 0; c < 4; c++) {
    for (let st = 0; st < 3; st++) {
      v.set(F.tyre_surface_temp_c, 80 + c * 5 + st * 3 + Math.sin(s + c) * 10, c * 3 + st);
      v.set(F.tyre_bulk_temp_c, 90 + c * 2 + st, c * 3 + st);
      v.set(F.tyre_grip_carcass_temp_c, 95 + c * 3 + st * 2 + Math.sin(s - c) * 6, c * 3 + st);
    }
    v.set(F.tyre_carcass_temp_c, 93 + c * 2, c);
    v.set(F.tyre_pressure_kpa, 160 + c + Math.sin(s) * 2, c);
    v.set(F.brake_disc_temp_c, 300 + 400 * Math.abs(Math.sin(s + c)), c);
    v.set(F.brake_pad_temp_c, 250 + c, c);
    v.set(F.tyre_wear, 0.01 * c + s * 0.001, c);
    v.set(F.tyre_graining, 0.02 * c, c);
    v.set(F.tyre_blistering, 0.01 * c, c);
    v.set(F.slip_ratio, 0.05 * Math.sin(s + c), c);
    v.set(F.slip_angle_rad, 0.06 * Math.cos(s + c), c);
    v.set(F.normal_load_n, 4000 + 1000 * c, c);
    v.set(F.susp_travel_m, 0.02 + 0.001 * c, c);
    v.set(F.brake_core_temp_c, 280 + 200 * Math.abs(Math.sin(s * 0.4 + c)), c);
    v.set(F.brake_pad_mu, 0.95 + 0.04 * Math.sin(s + c), c);
    for (let st = 0; st < 3; st++) v.set(F.tyre_band_wear, 0.01 * c + 0.02 * st + s * 0.0005, c * 3 + st);
    v.set(F.wheel_kerb_hit, Math.min(1, 0.1 * c + 0.3 * Math.abs(Math.sin(s * 2 + c))), c);
  }
  v.set(F.kerb_hit_hz, 24 + 8 * Math.abs(Math.sin(s)), 0);
  v.set(F.kerb_hit_hz, 18 + 6 * Math.abs(Math.cos(s)), 1);
  v.set(F.downforce_n, 1800 + 400 * Math.sin(s), 0);
  v.set(F.downforce_n, 2400 + 500 * Math.sin(s), 1);
  v.set(F.total_power_kw, 420 + 300 * Math.sin(s * 1.1));
  // (a car under the 2026 rules: a recharge limit, no cap on the lap's deployment)
  v.set(F.ers_deploy_left_j, -1);
  v.set(F.ers_recharge_limit_j, 8_500_000);
  v.set(F.ers_recharge_left_j, 4_000_000 + 1_000_000 * Math.sin(s));
  v.set(F.sim_step_us, 140);
  v.set(F.physics_version, 9);
  v.set(F.backend_mode, BACKEND_MODE.WASM_MT);
  v.set(F.active_car_count, 20);
  // Radar: slot j holds a car on ticks where (i + j) % 3 != 0
  const rv = new HudFrameView(v.view, v.base);
  for (let j = 0; j < RADAR_CONTACTS; j++) {
    rv.base = v.base + F.radar.offset + j * RadarEntry.size;
    const valid = (i + j) % 3 !== 0;
    const bits = (valid ? RADAR_FLAG.VALID : 0) | (j % 4 === 1 ? RADAR_FLAG.LAPPED : 0) | (j % 4 === 2 ? RADAR_FLAG.LAPPING : 0) | (j % 5 === 0 ? RADAR_FLAG.BLUE_FLAGGED : 0) | (j % 6 === 3 ? RADAR_FLAG.SAME_LAP_AHEAD : 0) | (j + 2);
    rv.set(RadarEntry.f.rel_x_m, ((j % 5) - 2) * 3.1 + Math.sin(s) * 0.5);
    rv.set(RadarEntry.f.rel_z_m, (j - 10) * 4.2);
    rv.set(RadarEntry.f.rel_yaw_rad, 0.1 * Math.sin(s + j));
    rv.set(RadarEntry.f.flags_and_pos, bits);
  }
}

/** What the runtime must show for the frame (read back from the frame itself, so f32 rounding is the frame's) */
function mismatches(rt: SabHudRuntime, v: HudFrameView): string[] {
  const t = rt.getSnapshot();
  const r = rt.raw;
  const out: string[] = [];
  const eq = (name: string, got: unknown, want: unknown) => {
    if (!Object.is(got, want)) out.push(`${name}: ${String(got)} vs ${String(want)}`);
  };
  const g = (fld: (typeof F)[keyof typeof F], i = 0) => v.get(fld, i);
  eq("speedKmh", t.speedKmh, g(F.speed_kmh));
  eq("speedMs", t.speedMs, g(F.speed_kmh) / 3.6);
  eq("rpm", t.rpm, g(F.rpm));
  eq("gear", t.gear, g(F.gear));
  eq("throttle", t.throttle, g(F.throttle));
  eq("brake", t.brake, g(F.brake));
  eq("clutch", t.clutch, 1 - g(F.clutch));
  eq("steering", t.steering, g(F.steer_norm));
  // (+ turning right, as the TS car's: the frame's lat_g is + toward the car's left)
  eq("lateralG", t.lateralG, 0 - g(F.lat_g));
  eq("longitudinalG", t.longitudinalG, g(F.lon_g));
  eq("verticalG", t.verticalG, g(F.vert_g));
  eq("fuelKg", t.fuelKg, g(F.fuel_kg));
  eq("ersBatteryPercent", t.ersBatteryPercent, (100 * g(F.ers_energy_j)) / g(F.ers_capacity_j));
  eq("mgukPowerKw", t.mgukPowerKw, g(F.ers_deploy_kw) - g(F.ers_harvest_kw));
  eq("ffbTorqueNorm (the wheel's sign)", t.ffbTorqueNorm, -g(F.ffb_norm));
  eq("activeAeroMode", t.activeAeroMode, g(F.active_aero_mode) === AERO_MODE.X_MODE ? "X_MODE" : "Z_MODE");
  eq("trackDistanceM", t.trackDistanceM, g(F.track_s_m));
  eq("lateralOffsetM", t.lateralOffsetM, g(F.lateral_offset_m));
  eq("lapCount", t.lapCount, g(F.lap_count));
  eq("currentLapTimeMs", t.currentLapTimeMs, g(F.current_lap_ms));
  eq("lastLapTimeMs", t.lastLapTimeMs, g(F.last_lap_ms) > 0 ? g(F.last_lap_ms) : null);
  eq("bestLapTimeMs", t.bestLapTimeMs, g(F.best_lap_ms) > 0 ? g(F.best_lap_ms) : null);
  for (let k = 0; k < 3; k++) {
    eq(`sectorTimesMs[${k}]`, t.sectorTimesMs[k], g(F.sector_times_ms_valid) & (1 << k) ? g(F.sector_times_ms, k) : 0);
    eq(`bestSectorTimesMs[${k}]`, t.bestSectorTimesMs[k], g(F.best_sector_times_ms, k) > 0 ? g(F.best_sector_times_ms, k) : null);
  }
  eq("lapInvalid", t.lapInvalid, (g(F.flag_bits) & HUD_FLAG.LAP_INVALID) !== 0);
  eq("engineStalled", t.engineStalled, (g(F.flag_bits) & HUD_FLAG.ENGINE_STALLED) !== 0);
  for (let c = 0; c < 4; c++) {
    const s = [0, 1, 2].map((k) => g(F.tyre_surface_temp_c, c * 3 + k));
    const b = [0, 1, 2].map((k) => g(F.tyre_grip_carcass_temp_c, c * 3 + k));
    // V4's grip temperature, strip by strip: its tread bulk, then its surface's share
    const grip = [0, 1, 2].map((k) => b[k] + GRIP_TEMP_SURFACE_SHARE * (s[k] - b[k]));
    const left = c === 0 || c === 2;
    const band = left ? [grip[2], grip[1], grip[0]] : grip;
    for (let k = 0; k < 3; k++) eq(`tireBandTempsC[${c}][${k}]`, t.tireBandTempsC?.[c][k], Math.round(band[k]));
    eq(`tireTempsC[${c}]`, t.tireTempsC[c], Math.round((grip[0] + grip[1] + grip[2]) / 3));
    eq(`tireWearPct[${c}]`, t.tireWearPct[c], Math.round(g(F.tyre_wear, c) * 1000) / 10);
    eq(`tirePressuresPsi[${c}]`, t.tirePressuresPsi?.[c], Math.round(g(F.tyre_pressure_kpa, c) * 0.1450377377 * 10) / 10);
    eq(`brakeTempsC[${c}]`, t.brakeTempsC[c], Math.round(g(F.brake_disc_temp_c, c)));
    eq(`tireGrainLevel[${c}]`, t.tireGrainLevel?.[c], g(F.tyre_graining, c));
    eq(`tireBlisterLevel[${c}]`, t.tireBlisterLevel?.[c], g(F.tyre_blistering, c));
    eq(`wheelSlipRatios[${c}]`, t.wheelSlipRatios[c], g(F.slip_ratio, c));
    eq(`wheelSlipAnglesDeg[${c}]`, t.wheelSlipAnglesDeg[c], g(F.slip_angle_rad, c) * (180 / Math.PI));
    eq(`wheelLoadsN[${c}]`, t.wheelLoadsN[c], g(F.normal_load_n, c));
    eq(`suspensionTravelMm[${c}]`, t.suspensionTravelMm[c], g(F.susp_travel_m, c) * 1000);
    eq(`brakeCoreTempsC[${c}]`, t.brakeCoreTempsC?.[c], Math.round(g(F.brake_core_temp_c, c)));
    eq(`brakePadMuFactor[${c}]`, t.brakePadMuFactor?.[c], Math.round(g(F.brake_pad_mu, c) * 1000) / 1000);
    for (let k = 0; k < 3; k++) eq(`tireBandWearPct[${c}][${k}]`, t.tireBandWearPct?.[c][k], Math.round(g(F.tyre_band_wear, c * 3 + (left ? 2 - k : k)) * 100));
    eq(`wheelKerbHit[${c}]`, t.wheelKerbHit?.[c], g(F.wheel_kerb_hit, c));
    eq(`raw.wheelKerbHit[${c}]`, r.wheelKerbHit[c], g(F.wheel_kerb_hit, c));
    for (let k = 0; k < 3; k++) eq(`raw.tyreSurfaceTempC[${c * 3 + k}]`, r.tyreSurfaceTempC[c * 3 + k], s[k]);
    eq(`raw.brakeDiscTempC[${c}]`, r.brakeDiscTempC[c], g(F.brake_disc_temp_c, c));
    eq(`raw.tyrePressureKpa[${c}]`, r.tyrePressureKpa[c], g(F.tyre_pressure_kpa, c));
  }
  for (let side = 0; side < 2; side++) {
    eq(`kerbHitHz[${side}]`, t.kerbHitHz?.[side], g(F.kerb_hit_hz, side));
    eq(`raw.kerbHitHz[${side}]`, r.kerbHitHz[side], g(F.kerb_hit_hz, side));
  }
  eq("frontDownforceN", t.frontDownforceN, g(F.downforce_n, 0));
  eq("raw.downforceFrontN", r.downforceFrontN, g(F.downforce_n, 0));
  eq("totalPowerKw", t.totalPowerKw, g(F.total_power_kw));
  eq("ersRechargeLimitJ", t.ersRechargeLimitJ, g(F.ers_recharge_limit_j) > 0 ? Math.round(g(F.ers_recharge_limit_j)) : undefined);
  eq("ersRechargeLeftJ", t.ersRechargeLeftJ, g(F.ers_recharge_limit_j) > 0 ? Math.round(g(F.ers_recharge_left_j)) : undefined);
  eq("raw.tickSeq", r.tickSeq, g(F.tick_seq));
  eq("raw.redlineRpm", r.redlineRpm, g(F.redline_rpm));
  eq("raw.shiftRpm", r.shiftRpm, g(F.shift_rpm));
  eq("raw.deltaBestS", r.deltaBestS, g(F.delta_best_s));
  eq("raw.rackTorqueNm", r.rackTorqueNm, g(F.rack_torque_nm));
  eq("raw.wakeDfDeficit", r.wakeDfDeficit, g(F.wake_df_deficit));
  eq("raw.wakeCoolingDeficit", r.wakeCoolingDeficit, g(F.wake_cooling_deficit));
  eq("raw.backendMode", r.backendMode, g(F.backend_mode));
  eq("raw.flagBits", r.flagBits, g(F.flag_bits));
  eq("raw.aeroQueueBits", r.aeroQueueBits, g(F.drs_or_aero_queue));
  eq("raw.racePos", r.racePos, g(F.race_pos));
  eq("raw.raceTotal", r.raceTotal, g(F.race_total));
  eq("raw.penaltyS", r.penaltyS, g(F.penalty_s));
  const rv = new HudFrameView(v.view, v.base);
  let valid = 0;
  for (let j = 0; j < RADAR_CONTACTS; j++) {
    rv.base = v.base + F.radar.offset + j * RadarEntry.size;
    const bits = rv.get(RadarEntry.f.flags_and_pos);
    const c = r.radar[j];
    eq(`radar[${j}].valid`, c.valid, (bits & RADAR_FLAG.VALID) !== 0);
    eq(`radar[${j}].relX`, c.relX, rv.get(RadarEntry.f.rel_x_m));
    eq(`radar[${j}].relZ`, c.relZ, rv.get(RadarEntry.f.rel_z_m));
    eq(`radar[${j}].relYaw`, c.relYaw, rv.get(RadarEntry.f.rel_yaw_rad));
    eq(`radar[${j}].pos`, c.pos, bits & 0xff);
    eq(`radar[${j}].lapped`, c.lapped, (bits & RADAR_FLAG.LAPPED) !== 0);
    eq(`radar[${j}].lapping`, c.lapping, (bits & RADAR_FLAG.LAPPING) !== 0);
    eq(`radar[${j}].blue`, c.blueFlagged, (bits & RADAR_FLAG.BLUE_FLAGGED) !== 0);
    eq(`radar[${j}].ahead`, c.sameLapAhead, (bits & RADAR_FLAG.SAME_LAP_AHEAD) !== 0);
    if (bits & RADAR_FLAG.VALID) valid++;
  }
  eq("raw.radarCount", r.radarCount, valid);
  return out;
}

/** A leaf node as the writer sees one, counting its writes */
class FakeNode implements HotNode {
  textContent: string | null = null;
  writes = 0;
  readonly style = {
    setProperty: () => void this.writes++,
    removeProperty: () => void this.writes++,
  };
  setAttribute(): void {
    this.writes++;
  }
  removeAttribute(): void {
    this.writes++;
  }
}
/** Text writes counted through the setter */
function countingNode(): FakeNode {
  const n = new FakeNode();
  let text: string | null = null;
  Object.defineProperty(n, "textContent", {
    get: () => text,
    set: (v: string | null) => {
      text = v;
      n.writes++;
    },
  });
  return n;
}

/** A canvas context that records its calls and never touches a DOM */
class SpyContext implements Canvas2DLike {
  fillStyle: unknown = "#000";
  strokeStyle: unknown = "#000";
  lineWidth = 1;
  font = "10px sans-serif";
  textAlign = "start";
  textBaseline = "alphabetic";
  globalAlpha = 1;
  direction = "inherit";
  calls: Record<string, number> = {};
  texts: string[] = [];
  depth = 0;
  maxDepth = 0;
  nonFinite = 0;
  private hit(name: string, ...nums: number[]): void {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    for (const n of nums) if (!Number.isFinite(n)) this.nonFinite++;
  }
  save(): void {
    this.hit("save");
    this.depth++;
    this.maxDepth = Math.max(this.maxDepth, this.depth);
  }
  restore(): void {
    this.hit("restore");
    this.depth--;
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.hit("clearRect", x, y, w, h);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.hit("fillRect", x, y, w, h);
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.hit("strokeRect", x, y, w, h);
  }
  beginPath(): void {
    this.hit("beginPath");
  }
  moveTo(x: number, y: number): void {
    this.hit("moveTo", x, y);
  }
  lineTo(x: number, y: number): void {
    this.hit("lineTo", x, y);
  }
  arc(x: number, y: number, r: number, a: number, b: number): void {
    this.hit("arc", x, y, r, a, b);
  }
  closePath(): void {
    this.hit("closePath");
  }
  fill(): void {
    this.hit("fill");
  }
  stroke(): void {
    this.hit("stroke");
  }
  fillText(text: string, x: number, y: number): void {
    this.hit("fillText", x, y);
    this.texts.push(text);
  }
}

// The layer takes the browser's 2D contexts as they are: checked by the type checker, nothing runs
type Takes<T> = T extends Canvas2DLike ? true : false;
const onscreenFits: Takes<CanvasRenderingContext2D> = true;
const offscreenFits: Takes<OffscreenCanvasRenderingContext2D> = true;
void onscreenFits;
void offscreenFits;

function main(): void {
  const sab = SimSharedBufferView.create(true);
  const rt = new SabHudRuntime(sab, baseTelemetry(), { scheduler: null });
  const writer = new HotHudWriter(rt.getSnapshot());
  const ctx = new SpyContext();
  const layer = new HudCanvasLayer(ctx, rt, 1280, 720);
  const nodes: FakeNode[] = [];
  const fields: HotField[][] = [
    [{ to: "text", read: (c) => Math.round(c.t.speedKmh) }],
    [{ to: "text", read: (c) => (c.t.gear < 0 ? "R" : c.t.gear === 0 ? "N" : c.t.gear) }],
    [{ to: "text", read: (c) => Math.round(c.t.rpm / 100) * 100 }],
    [{ to: "style:width", read: (c) => `${Math.round(c.t.throttle * 100)}%` }],
    [{ to: "text", read: (c) => c.t.tireTempsC[0] }],
    [{ to: "text", read: (c) => c.t.tirePressuresPsi?.[3] }],
    [{ to: "text", read: (c) => (c.t.bestLapTimeMs === null ? "--" : (c.t.bestLapTimeMs / 1000).toFixed(3)) }],
    [{ to: "attr:data-invalid", read: (c) => (c.lapInvalid ? "1" : null) }],
  ];
  for (const f of fields) {
    const n = countingNode();
    nodes.push(n);
    writer.bind(n, { current: f });
  }
  const totalWrites = () => nodes.reduce((a, n) => a + n.writes, 0);

  run("before any publish: poll finds nothing and notifies no one", () => {
    let heard = 0;
    const off = rt.subscribe(() => heard++);
    check("poll() is false", rt.poll() === false && heard === 0);
    off();
  });

  writer.attach(rt);
  const detach = layer.attach();
  const slots = new Set<number>();
  const mapErrors: string[] = [];
  let pollsTrue = 0;
  let unchangedWrites = 0;
  let unchangedTicks = 0;
  const frame = new HudFrameView(sab.view, 0);
  run("600 ticks through all three slots: every mapped field matches", () => {
    for (let i = 0; i < 600; i++) {
      const slot = sab.backSlot("hud");
      slots.add(slot);
      frame.base = sab.hudOffset(slot);
      writeFrame(frame, i);
      sab.publish("hud", slot);
      if (rt.poll()) pollsTrue++;
      mapErrors.push(...mismatches(rt, frame).map((e) => `tick ${i}: ${e}`));
      // A display frame with no new tick: nothing is notified, nothing written
      const w = totalWrites();
      const ticks = writer.stats.ticks;
      for (let k = 0; k < 3; k++) rt.poll();
      unchangedWrites += totalWrites() - w;
      unchangedTicks += writer.stats.ticks - ticks;
    }
    check("all three triple-buffer slots used", slots.size === 3, [...slots].join(","));
    check("every publish read once", pollsTrue === 600 && rt.stats.updates === 600, `${pollsTrue} / ${rt.stats.updates}`);
    check("mapped CarTelemetry and raw fields match the frame (f32)", mapErrors.length === 0, mapErrors.slice(0, 5).join(" | "));
    check("unchanged polls: 0 notifications, 0 DOM writes", unchangedWrites === 0 && unchangedTicks === 0 && rt.stats.unchanged >= 1800, `${unchangedWrites} writes, ${unchangedTicks} ticks, ${rt.stats.unchanged} unchanged`);
    check("getSnapshot() is one mirror object", rt.getSnapshot() === writer.ctx.t);
  });

  run("hot writer: no React render, writes only what moved", () => {
    check("stats.renders === 0", writer.stats.renders === 0, String(writer.stats.renders));
    check("one writer tick per new frame (plus attach)", writer.stats.ticks === 601, String(writer.stats.ticks));
    check("writes fewer than reads (dirty check working)", writer.stats.writes > 0 && writer.stats.writes < writer.stats.reads, `${writer.stats.writes} / ${writer.stats.reads}`);
    // The same tick republished (the sim stalled, the slot re-sent): no notification, no write
    const w = totalWrites();
    const ticks = writer.stats.ticks;
    const slot = sab.backSlot("hud");
    frame.base = sab.hudOffset(slot);
    writeFrame(frame, 599);
    sab.publish("hud", slot);
    check("a republished tick_seq is skipped", rt.poll() === false && totalWrites() === w && writer.stats.ticks === ticks);
  });

  run("traces: 4 s rings of throttle, brake, steer, lat/lon g", () => {
    const tr = rt.raw.traces;
    check("full ring", tr.count === TRACE_LEN && tr.head === 600 % TRACE_LEN, `${tr.count} @ ${tr.head}`);
    // The newest sample is tick 599's
    const last = (tr.head - 1 + TRACE_LEN) % TRACE_LEN;
    frame.base = sab.hudOffset(sab.load("hud_front_idx"));
    check("newest samples equal the last frame", tr.throttle[last] === frame.get(F.throttle) && tr.brake[last] === frame.get(F.brake) && tr.steer[last] === frame.get(F.steer_norm) && tr.latG[last] === 0 - frame.get(F.lat_g) && tr.lonG[last] === frame.get(F.lon_g));
    // The oldest (240 samples back) is tick 360's
    const probe = new HudFrameView(new ArrayBuffer(HudFrame.size), 0);
    writeFrame(probe, 360);
    check("oldest sample is 4 s back", tr.throttle[tr.head] === probe.get(F.throttle) && tr.lonG[tr.head] === probe.get(F.lon_g));
  });

  run("canvas layer: five widgets on every new tick, LTR, no DOM", () => {
    check("no DOM in this process", typeof (globalThis as { document?: unknown }).document === "undefined");
    check("drew every new tick", layer.stats.drawn === 600, `${layer.stats.drawn} drawn of ${layer.stats.frames}`);
    check("balanced save/restore", ctx.depth === 0 && (ctx.calls.save ?? 0) === 600);
    check("LEDs: 15 per frame", (ctx.calls.arc ?? 0) >= 600 * LED_COUNT);
    check("panels for trace, radar, tyres and G meter", (ctx.calls.strokeRect ?? 0) === 600 * 4);
    check("radar boxes = valid contacts + the player", (ctx.calls.closePath ?? 0) > 600 && (ctx.calls.closePath ?? 0) <= 600 * (RADAR_CONTACTS + 1));
    check("every coordinate finite", ctx.nonFinite === 0, String(ctx.nonFinite));
    check("direction forced to ltr", ctx.direction === "ltr");
    check("numeric labels only (LTR-safe)", ctx.texts.every((s) => /^-?\d+(\.\d+)?$/.test(s)), ctx.texts.find((s) => !/^-?\d+(\.\d+)?$/.test(s)) ?? "");
    // Radar respects VALID: with every slot invalid only the player's box is drawn
    const before = ctx.calls.closePath ?? 0;
    const slot = sab.backSlot("hud");
    frame.base = sab.hudOffset(slot);
    writeFrame(frame, 1000);
    const rv = new HudFrameView(sab.view, 0);
    for (let j = 0; j < RADAR_CONTACTS; j++) {
      rv.base = frame.base + F.radar.offset + j * RadarEntry.size;
      rv.set(RadarEntry.f.flags_and_pos, RADAR_FLAG.LAPPED | 3);
    }
    sab.publish("hud", slot);
    rt.poll();
    check("invalid radar slots are not drawn", (ctx.calls.closePath ?? 0) - before === 1 && rt.raw.radarCount === 0);
    const drawn = layer.stats.drawn;
    layer.draw();
    check("drawing the same tick again is skipped", layer.stats.drawn === drawn);
    detach();
  });

  run("torn reads are retried; single frames and the scheduler work", () => {
    // The writer overtakes the first read
    let left = 1;
    const real = sab.stillValid.bind(sab);
    sab.stillValid = (section, taken) => (left-- > 0 ? false : real(section, taken));
    const slot = sab.backSlot("hud");
    frame.base = sab.hudOffset(slot);
    writeFrame(frame, 1200);
    sab.publish("hud", slot);
    const torn = rt.stats.torn;
    check("torn read retried and taken", rt.poll() === true && rt.stats.torn === torn + 1 && rt.raw.tickSeq === 1201);
    sab.stillValid = real;

    // One HudFrame image (the sidecar's frames): no triple buffer
    const one = new ArrayBuffer(HudFrame.size);
    const single = new SabHudRuntime(one, baseTelemetry(), { scheduler: null });
    const fv = new HudFrameView(one, 0);
    writeFrame(fv, 42);
    check("single frame read", single.poll() === true && mismatches(single, fv).length === 0, mismatches(single, fv).slice(0, 3).join(" | "));
    check("single frame unchanged", single.poll() === false);
    // The map's lap fraction: none until the lap is given, then track_s_m over it (wrapped into 0..1)
    const lapBuf = new ArrayBuffer(HudFrame.size);
    const lapRt = new SabHudRuntime(lapBuf, { speedKmh: 0 } as unknown as CarTelemetry, { scheduler: null });
    const lapFv = new HudFrameView(lapBuf, 0);
    const startProgress = lapRt.getSnapshot().trackProgress;
    lapFv.set(F.track_s_m, 750);
    lapFv.set(F.tick_seq, 1);
    lapRt.poll();
    const noLap = lapRt.getSnapshot().trackProgress;
    lapRt.setLapLength(1000);
    lapFv.set(F.track_s_m, 1250);
    lapFv.set(F.tick_seq, 2);
    lapRt.poll();
    check("trackProgress: 0 on a base without it, kept without a lap, track_s_m / lap (wrapped) with one", startProgress === 0 && noLap === 0 && Math.abs(lapRt.getSnapshot().trackProgress - 0.25) < 1e-9, `${startProgress} ${noLap} ${lapRt.getSnapshot().trackProgress}`);
    // The brake slip the page reads off the drawn pose (the frame has none): kept from frame to frame
    const noSlip = lapRt.getSnapshot().brakeSlipOfPeak;
    lapRt.setBrakeSlip(1.25);
    lapFv.set(F.tick_seq, 3);
    lapRt.poll();
    check("brakeSlipOfPeak: none (NaN) until the page gives it, then the page's", Number.isNaN(noSlip) && lapRt.getSnapshot().brakeSlipOfPeak === 1.25);
    check("too short a buffer refused", (() => {
      try {
        new SabHudRuntime(new ArrayBuffer(100), baseTelemetry(), { scheduler: null });
        return false;
      } catch {
        return true;
      }
    })());

    // The injected scheduler: one poll per frame until stop()
    const queue: (() => void)[] = [];
    const sched: HudScheduler = { request: (cb) => queue.push(cb), cancel: () => void (queue.length = 0) };
    const timed = new SabHudRuntime(sab, baseTelemetry(), { scheduler: sched });
    check("start() schedules", timed.start() === true && queue.length === 1);
    for (let k = 0; k < 5; k++) queue.shift()!();
    check("five frames, five polls", timed.stats.polls === 5 && queue.length === 1);
    timed.stop();
    check("stop() cancels", queue.length === 0);
    check("no scheduler: start() is false", new SabHudRuntime(sab, baseTelemetry(), { scheduler: null }).start() === false);
  });

  run("lap times from a lap clock the frames drive (V4 frames carry none)", () => {
    const buf = new ArrayBuffer(HudFrame.size);
    const lr = new SabHudRuntime(buf, baseTelemetry(), { scheduler: null });
    const fv = new HudFrameView(buf, 0);
    writeFrame(fv, 7);
    const clock = new V4LapClock({ lapLengthM: 3000, sectorStartsM: [1000, 2000] });
    lr.setLapClock(clock);
    // Two laps at 60 m/s from 100 m before the line, a frame each 1/60 s: 50 s laps, timed from the frames' sim time
    // and distance along the lap
    let t = 0;
    for (let i = 0; i <= 6200; i++) {
      t = i / 60;
      fv.set(F.sim_time_s, t);
      // (the frame's own distance: the distance driven since the spawn, as V4 writes it without an AI track)
      fv.set(F.track_s_m, (60 * t) % 3000);
      fv.set(F.tick_seq, 8 + i);
      lr.poll();
      lr.lapPlace[0] = (2900 + 60 * t) % 3000;
      lr.lapPlace[1] = -1.25;
      lr.placeOnLap();
    }
    clock.invalidate();
    fv.set(F.tick_seq, 7000);
    fv.set(F.sim_time_s, t + 1 / 60);
    lr.poll();
    const placedS = (2900 + 60 * t) % 3000;
    const m = lr.getSnapshot();
    check(
      "the clock's lap count, times, sectors and validity, and the page's place on the lap, not the frame's",
      m.lapCount === clock.lapCount &&
        m.lapCount === 3 &&
        Math.abs((m.lastLapTimeMs ?? 0) - 50_000) < 0.5 &&
        m.currentLapTimeMs === clock.currentLapTimeMs &&
        m.lastLapTimeMs === clock.lastLapTimeMs &&
        m.bestLapTimeMs === clock.bestLapTimeMs &&
        m.sectorTimesMs.every((x, i) => x === clock.sectorTimesMs[i]) &&
        m.bestSectorTimesMs.every((x, i) => x === clock.bestSectorTimesMs[i]) &&
        m.lapInvalid === true &&
        m.lastLapValid === true &&
        m.outLap === false &&
        m.trackDistanceM === placedS &&
        m.lateralOffsetM === -1.25,
      `${m.lapCount} ${m.currentLapTimeMs} ${m.lastLapTimeMs} ${m.bestLapTimeMs} ${m.sectorTimesMs} ${m.bestSectorTimesMs} ${m.lapInvalid} ${m.outLap}`,
    );
    lr.setLapClock(null);
    fv.set(F.tick_seq, 7001);
    lr.poll();
    check("setLapClock(null): the frame's again", mismatches(lr, fv).length === 0, mismatches(lr, fv).slice(0, 3).join(" | "));
  });

  run("poll() allocates nothing, with or without a new frame", () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    writer.attach(null);
    // Frames prepared up front in a plain buffer, so publishing is a byte copy that allocates nothing either
    const FRAMES = 64;
    const prepared = new Uint8Array(HudFrame.size * FRAMES);
    const pv = new HudFrameView(prepared.buffer, 0);
    for (let k = 0; k < FRAMES; k++) {
      pv.base = k * HudFrame.size;
      writeFrame(pv, 3000 + k);
    }
    const shared = new Uint8Array(sab.view.buffer, sab.view.byteOffset);
    let seq = 100000;
    const tick = new DataView(prepared.buffer);
    const publish = (k: number) => {
      const at = (k % FRAMES) * HudFrame.size;
      tick.setUint32(at + F.tick_seq.offset, seq++, true);
      const slot = sab.backSlot("hud");
      shared.set(prepared.subarray(at, at + HudFrame.size), sab.hudOffset(slot));
      sab.publish("hud", slot);
    };
    const N = 2000;
    // Bytes per iteration, the least of 15 batches (a batch that straddles a scavenge reads low or negative)
    const perIter = (withPoll: boolean, fresh: boolean): number => {
      let least = Infinity;
      for (let r = 0; r < 15; r++) {
        gc();
        const before = process.memoryUsage().heapUsed;
        for (let k = 0; k < N; k++) {
          if (fresh) publish(k);
          if (withPoll) rt.poll();
        }
        const grew = (process.memoryUsage().heapUsed - before) / N;
        if (grew >= 0) least = Math.min(least, grew);
      }
      return least;
    };
    for (let w = 0; w < 3; w++) {
      perIter(true, true);
      perIter(false, true);
    }
    const base = perIter(false, true);
    const changed = perIter(true, true) - base;
    const unchanged = perIter(true, false);
    console.log(`      per poll: ${changed.toFixed(2)} B with a new frame (publishing alone ${base.toFixed(2)} B), ${unchanged.toFixed(2)} B without`);
    check("a poll with a new frame allocates < 2 B", changed < 2, `${changed.toFixed(2)} B`);
    check("a poll without one allocates < 2 B", unchanged < 2, `${unchanged.toFixed(2)} B`);
    // The same with the lap times from a lap clock
    // With a lap clock, the page placing the car on the lap after each poll (the prepared frames' sim times go round:
    // the clock restarts on each, and times a lap where they run on)
    const clock = new V4LapClock({ lapLengthM: 3000, sectorStartsM: [1000, 2000] });
    rt.setLapClock(clock);
    // (in a typed array: a double kept in a closure's variable is boxed on each store)
    const placed = new Float64Array(1);
    const placedIter = (withPlace: boolean): number => {
      let least = Infinity;
      for (let r = 0; r < 15; r++) {
        gc();
        const before = process.memoryUsage().heapUsed;
        for (let k = 0; k < N; k++) {
          publish(k);
          rt.poll();
          if (!withPlace) continue;
          placed[0] = (placed[0] + 12.5) % 3000;
          rt.lapPlace[0] = placed[0] + 0.25;
          rt.lapPlace[1] = 0.5;
          rt.placeOnLap();
        }
        const grew = (process.memoryUsage().heapUsed - before) / N;
        if (grew >= 0) least = Math.min(least, grew);
      }
      return least;
    };
    for (let w = 0; w < 3; w++) placedIter(true);
    const clocked = placedIter(true) - perIter(false, true);
    rt.setLapClock(null);
    console.log(`      per poll and placeOnLap with a lap clock: ${clocked.toFixed(2)} B (${clock.lapCount} laps)`);
    check("a poll and placeOnLap with a lap clock allocate < 2 B", clocked < 2, `${clocked.toFixed(2)} B`);
  });

  run("the session's fields carried from the page's car (setSessionSource)", () => {
    const buf = new ArrayBuffer(HudFrame.size);
    const base = baseTelemetry();
    const rt = new SabHudRuntime(buf, base, { scheduler: null });
    const fv = new HudFrameView(buf, 0);
    const tuner = { tcLevel: 2, tc2Level: 6, absLevel: 3, brakeBiasPct: 55.5, ersMode: "RAC", hasErs: false, tcCutFraction: 0.4 } as unknown as NonNullable<CarTelemetry["liveTuner"]>;
    const channels = { hasErs: false, hasBattery: false, tcActive: false, absActive: false, carId: "ferrari-488-gte" } as unknown as NonNullable<CarTelemetry["f12026"]>;
    const page = { ...base, liveTuner: tuner, f12026: channels, timeTrial: true, runId: 7 } as CarTelemetry;
    writeFrame(fv, 10);
    rt.poll();
    check("without a source the starting telemetry's fields stay", rt.getSnapshot().runId === base.runId && rt.getSnapshot().liveTuner === base.liveTuner);
    rt.setSessionSource(() => page);
    writeFrame(fv, 11);
    fv.set(F.flag_bits, HUD_FLAG.ABS_ACTIVE);
    rt.poll();
    const m = rt.getSnapshot();
    check("the race control and driver fields are the page's", m.timeTrial === true && m.runId === 7);
    check("the tuner is the page's as it is now, with no TC cut of its own", m.liveTuner?.absLevel === 3 && m.liveTuner?.brakeBiasPct === 55.5 && m.liveTuner?.tcCutFraction === 0);
    (page as { liveTuner: unknown }).liveTuner = { ...tuner, absLevel: 5, tcLevel: 4 };
    writeFrame(fv, 12);
    fv.set(F.flag_bits, HUD_FLAG.ABS_ACTIVE);
    rt.poll();
    check("an MFD change shows on the next frame (the page's new tuner object)", m.liveTuner?.absLevel === 5 && m.liveTuner?.tcLevel === 4);
    check("the car's channels are the page's (no ERS on a car without it)", m.f12026?.hasErs === false && m.f12026?.hasBattery === false && m.f12026?.carId === "ferrari-488-gte");
    check("with the sim's TC / ABS lamps over them", m.f12026?.absActive === true && m.f12026?.tcActive === false);
    // Where the driven car is, who is round it and its controls: the driven car's (V4's), not the page's own car's
    const peers = [{ peerId: "a" }] as unknown as CarTelemetry["peers"];
    const radar = [{ id: "a" }] as unknown as CarTelemetry["radar"];
    const lane = { laneM: 40, offsetM: 0, inLimitZone: true };
    const own = { ...page, currentSector: 1, currentTurnName: "One", pitLane: null, offTrack: false } as CarTelemetry;
    const driven = { ...page, currentSector: 3, currentTurnNumber: 9, currentTurnName: "Nine", slopePercent: -4, pitLane: lane, offTrack: true, peers, radar, ersBoostActive: true, overtakeRace: true, overtakeAvailable: true, brakingUrgency: 0.75, steerInput: 0.5 } as unknown as CarTelemetry;
    rt.setSessionSource(() => own, () => driven);
    writeFrame(fv, 13);
    rt.poll();
    check(
      "its sector, corner, slope and pit lane, off the track, the others and its boost are the driven car's",
      m.currentSector === 3 && m.currentTurnNumber === 9 && m.currentTurnName === "Nine" && m.slopePercent === -4 && m.pitLane === lane && m.offTrack === true && m.peers === peers && m.radar === radar && m.ersBoostActive === true && m.overtakeAvailable === true && m.brakingUrgency === 0.75 && m.steerInput === 0.5,
      `${m.currentSector} ${m.currentTurnName} ${m.offTrack}`,
    );
    // With the lap clock the sector moves with the sector's time, not a frame after it
    const clock = new V4LapClock({ lapLengthM: 3000, sectorStartsM: [1000, 2000] });
    rt.setLapClock(clock);
    let told = 0;
    let late = 0;
    for (let k = 0; k <= 60 * 62; k++) {
      writeFrame(fv, 5000 + k);
      fv.set(F.sim_time_s, 1000 + k / 60);
      rt.poll();
      rt.lapPlace[0] = (2700 + (60 * k) / 60) % 3000;
      const was = m.currentSector;
      rt.placeOnLap();
      if (m.currentSector === was || m.outLap) continue;
      told++;
      if (was < m.currentSector && !(m.sectorTimesMs[was - 1] > 16_000)) late++;
    }
    // (the driven car's own sector is 3 on every frame here: the clock's stands over it)
    check("with a lap clock, the clock's sector, its time there with it", told > 0 && late === 0 && m.currentSector === clock.currentSector, `${told} ${late} ${m.currentSector}`);
    rt.setLapClock(null);
    rt.setSessionSource(null);
  });

  run("the lap's deploy energy left is the store V4 publishes, on a car under the 2026 rules", () => {
    const buf = new ArrayBuffer(HudFrame.size);
    const base = baseTelemetry();
    const rt = new SabHudRuntime(buf, base, { scheduler: null });
    const fv = new HudFrameView(buf, 0);
    // (`lowGrip` is there exactly on a car under those rules: F12026CarSim `updateSessionTelemetry`)
    const under = { ...base, lowGrip: false } as CarTelemetry;
    rt.setSessionSource(() => under);
    const seen = new Set<number>();
    let same = true;
    for (let i = 0; i < 120; i++) {
      writeFrame(fv, i);
      rt.poll();
      const left = rt.getSnapshot().ersDeployLeftJ;
      same &&= left === Math.round(fv.get(F.ers_energy_j));
      seen.add(left ?? -1);
    }
    check("it is the frame's store (J)", same);
    check("and it moves with it", seen.size > 100, `${seen.size}`);
    check("React's copy has it too", rt.commit().ersDeployLeftJ === rt.getSnapshot().ersDeployLeftJ);
    rt.setSessionSource(() => ({ ...base, lowGrip: undefined }) as CarTelemetry);
    writeFrame(fv, 200);
    rt.poll();
    check("none on a car outside those rules", rt.getSnapshot().ersDeployLeftJ === undefined);
  });

  run("no field a HUD layout reads is still the telemetry the HUD started from", () => {
    const names = hudNames();
    const read = FIELDS.telemetry.filter((k) => names.has(k));
    check(
      "the scan finds the telemetry's fields and the layouts' reads",
      FIELDS.telemetry.length > 120 && FIELDS.channels.length > 30 && FIELDS.tuner.length > 25 && read.length > 90 && names.has("wheelRideHeightsMm") && names.has("hasErs"),
      `${FIELDS.telemetry.length} ${FIELDS.channels.length} ${FIELDS.tuner.length} ${read.length}`,
    );
    let marbles: ArrayLike<number> = [];
    const shown = (from: number, page: number): CarTelemetry => {
      const buf = new ArrayBuffer(HudFrame.size);
      const fv = new HudFrameView(buf, 0);
      const rt = new SabHudRuntime(buf, telemetryOf(from), { scheduler: null });
      // As the page sets it up (v4-session-adapter.ts)
      const own = telemetryOf(page);
      const driven = telemetryOf(4);
      rt.setSessionSource(() => own, () => driven);
      rt.setLapLength(3000);
      rt.setBrakeSlip(0.5);
      rt.setLapClock(new V4LapClock({ lapLengthM: 3000, sectorStartsM: [1000, 2000] }));
      for (let i = 0; i < 60 * 60; i++) {
        writeFrame(fv, i);
        fv.set(F.ride_height_front_m, 0.0312);
        fv.set(F.ride_height_rear_m, 0.0478);
        fv.set(F.downforce_n, 3000, 0);
        fv.set(F.downforce_n, 5000, 1);
        fv.set(F.flat_spot_amp_mm, 1.4, 2);
        fv.set(F.marble_pickup, 0.25, 1);
        rt.poll();
        rt.lapPlace[0] = i % 3000;
        rt.placeOnLap();
      }
      marbles = rt.raw.marblePickup;
      return rt.getSnapshot();
    };
    const flat = (t: CarTelemetry): Record<string, string> => {
      const text = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "number" && !Number.isFinite(x) ? String(x) : x)) ?? "none";
      const out: Record<string, string> = {};
      for (const k of read) if (k !== "f12026" && k !== "liveTuner") out[k] = text((t as unknown as Record<string, unknown>)[k]);
      for (const k of FIELDS.channels) if (names.has(k)) out[`f12026.${k}`] = text((t.f12026 as unknown as Record<string, unknown>)[k]);
      for (const k of FIELDS.tuner) if (names.has(k)) out[`liveTuner.${k}`] = text((t.liveTuner as unknown as Record<string, unknown>)[k]);
      return out;
    };
    const moved = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).filter((k) => a[k] !== b[k]).sort();
    const differs = (got: string[], named: Record<string, string>) => [...got.filter((k) => !(k in named)), ...Object.keys(named).filter((k) => !got.includes(k)).map((k) => `(${k} no longer)`)];
    const m = shown(1, 3);
    const one = flat(m);
    const standing = differs(moved(one, flat(shown(2, 3))), STANDING);
    check("the fields that stand are the named ones", standing.length === 0, standing.join(" "));
    const page = differs(moved(one, flat(shown(1, 6))), FROM_THE_PAGES_CAR);
    check("the fields from the page's own car are the named ones", page.length === 0, page.join(" "));
    check("the ride heights are the frame's, each axle's on both its wheels", m.wheelRideHeightsMm.join() === "31,31,48,48", m.wheelRideHeightsMm.join());
    check("the front's share of the downforce is the frame's", Math.abs((m.aeroCopFrontPct ?? NaN) - 37.5) < 1e-6, String(m.aeroCopFrontPct));
    check("a flat spot of half the deepest drop is half; the marbles the frame's, and the tyres' dirt the driven car's", Math.abs(m.tireFlatSpotSeverity![2] - 0.5) < 1e-6 && m.tireFlatSpotSeverity![0] === 0 && marbles[1] === 0.25 && String(m.tireDirtyLevel) === String(telemetryOf(4).tireDirtyLevel));
    const notices = (t: CarTelemetry) => JSON.stringify([t.f12026!.drsDetection, t.f12026!.straightModeAhead, t.f12026!.overtakeDetection]);
    check("the verdicts at a detection point or ahead of a straight are the driven car's, judged where it is", notices(m) === notices(telemetryOf(4)) && notices(m) !== notices(telemetryOf(3)), notices(m));
    check("the boost is the driven car's", m.turboBoostBar === telemetryOf(4).turboBoostBar, String(m.turboBoostBar));
    check("the drivetrain's power and the discs' cores are the frame's", Number.isFinite(m.totalPowerKw) && m.brakeCoreTempsC !== undefined);
  });

  run("the lap's energy left is the frame's: a capped lap's deployment, a limited lap's recharge, none otherwise", () => {
    const buf = new ArrayBuffer(HudFrame.size);
    const rt = new SabHudRuntime(buf, baseTelemetry(), { scheduler: null });
    const fv = new HudFrameView(buf, 0);
    const shown = (i: number, deploy: number, limit: number, left: number) => {
      writeFrame(fv, i);
      fv.set(F.ers_deploy_left_j, deploy);
      fv.set(F.ers_recharge_limit_j, limit);
      fv.set(F.ers_recharge_left_j, left);
      rt.poll();
      const m = rt.getSnapshot();
      return `${m.ersDeployLeftJ} ${m.ersRechargeLeftJ} ${m.ersRechargeLimitJ}`;
    };
    check("a capped lap: what is left of it, no recharge limit", shown(1, 1_760_000.25, 0, 0) === "1760000 undefined undefined");
    check("none of it left is a reading", shown(2, 0, 0, 0) === "0 undefined undefined");
    check("no cap, a recharge limit: none of the deployment, the recharge left and limit", shown(3, -1, 8_500_000, 3_400_000) === "undefined 3400000 8500000");
    check("a car with neither", shown(4, -1, 0, 0) === "undefined undefined undefined");
  });

  run("pre-poll neutrality and sanitization for frontDownforceN, wheelKerbHit and kerbHitHz", () => {
    const buf = new ArrayBuffer(HudFrame.size);
    const seed = { ...baseTelemetry(), frontDownforceN: 3456, wheelKerbHit: [0.9, 0.9, 0.9, 0.9], kerbHitHz: [42, 42] } as CarTelemetry;
    const rt = new SabHudRuntime(buf, seed, { scheduler: null });
    const before = rt.getSnapshot();
    check("before first poll: neutral (no starting telemetry leakage)", Number.isNaN(before.frontDownforceN) && before.wheelKerbHit === undefined && before.kerbHitHz === undefined);
    const fv = new HudFrameView(buf, 0);
    writeFrame(fv, 1);
    fv.set(F.downforce_n, NaN, 0);
    fv.set(F.wheel_kerb_hit, -0.5, 0);
    fv.set(F.wheel_kerb_hit, 2.5, 1);
    fv.set(F.wheel_kerb_hit, NaN, 2);
    fv.set(F.wheel_kerb_hit, 0.5, 3);
    fv.set(F.kerb_hit_hz, -10, 0);
    fv.set(F.kerb_hit_hz, NaN, 1);
    rt.poll();
    const after = rt.getSnapshot();
    check(
      "non-finite / out-of-range values are sanitized",
      Number.isNaN(after.frontDownforceN) &&
        after.wheelKerbHit?.[0] === 0 &&
        after.wheelKerbHit?.[1] === 1 &&
        after.wheelKerbHit?.[2] === 0 &&
        after.wheelKerbHit?.[3] === 0.5 &&
        after.kerbHitHz?.[0] === 0 &&
        after.kerbHitHz?.[1] === 0
    );
  });

  run("no DOM, no three.js in the runtime or the canvas layer", () => {
    for (const file of ["sab-hud-source.ts", "hud-canvas-layer.ts"]) {
      const code = readFileSync(path.join(here, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      check(`${file}: no three.js`, !/from\s+['"]three/.test(code) && !/\bTHREE\b/.test(code));
      check(`${file}: no DOM globals`, !/\b(window|document|HTMLElement|HTMLCanvasElement|localStorage|sessionStorage)\b/.test(code));
      check(`${file}: no React`, !/from\s+['"]react/.test(code));
    }
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} SAB HUD checks passed.`);
  process.exit(failures ? 1 : 0);
}

main();
