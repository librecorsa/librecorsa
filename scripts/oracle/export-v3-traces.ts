/**
 * Records the Physics V3 differential-oracle traces: four deterministic 500 Hz scenarios on the TypeScript engine,
 * written as `.lcv3` checkpoint traces (scripts/oracle/trace-format.ts) for the Rust port to replay and diff.
 *
 *   npx tsx scripts/oracle/export-v3-traces.ts [--out <dir>] [--tracks-dir <public/tracks>]   write the fixtures
 *   npx tsx scripts/oracle/export-v3-traces.ts --verify                                       re-simulate, compare
 *
 * Writing refuses to replace a fixture that exists: the committed set is the oracle and is never regenerated in place.
 * `--verify` re-runs every scenario in memory and checks the bytes against `manifest.sha256.json` and the files on
 * disk (SHA-256, size, structure, every value finite), and writes nothing.
 *
 * Scenarios (one record per fixed step, FIXED_DT 0.002 s, four 2 kHz substeps inside each):
 *  a. gt3_valencia_motec: the GT3 on flat ground in the reference logs' state (scripts/lib/gt3-reference.ts): a steer
 *     ramp at 117 km/h, threshold braking from 189 km/h, a full-throttle pull from 63 km/h
 *  b. lc26_standing_aero: the tuned LC26 from a standstill, then at speed with the flaps opened (X mode) and shut
 *     (Z mode), then a high-speed steer ramp
 *  c. wet_aquaplaning: the LC26 at ~290 km/h in a steady turn while the water film rises from 0.08 to 1.6 mm
 *  d. ai_race_contact: the player and seven AI cars (seed 7, no learning) on Istanbul Park's back straight, the
 *     player running into the car ahead, as scripts/verify/verify-race-contact.ts sets it up
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import * as THREE from 'three';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { AI_LITE_LEVERS, VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { LC26_TUNED_CONFIG } from '../../src/lib/sim/f12026-car/Lc26Tune';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { AiOpponentField, type FieldIncident } from '../../src/lib/sim/ai-opponents';
import { hydrodynamicDragN } from '../../src/lib/sim/wet-tyres';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { GT3_LOG_CONDITIONS, GT3_REF, RHO } from '../lib/gt3-reference';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { LCV3_CHANNELS, LCV3_CHANNEL_INDEX, LCV3_FIXED_DT_S, Lcv3Writer, readLcv3, sha256Hex, verifyLcv3 } from './trace-format';

const DT = LCV3_FIXED_DT_S;
if (VehiclePhysics.FIXED_DT !== DT || VehiclePhysics.SUBSTEPS !== 4) {
  throw new Error(`engine fixed step changed: FIXED_DT ${VehiclePhysics.FIXED_DT}, SUBSTEPS ${VehiclePhysics.SUBSTEPS}`);
}
const G = 9.81;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ---- arguments
const argv = process.argv.slice(2);
const argOf = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const VERIFY = argv.includes('--verify');
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const FIXTURE_DIR = path.join(REPO, 'tests/oracle-fixtures');
const OUT_DIR = path.resolve(argOf('--out') ?? FIXTURE_DIR);
const MANIFEST = 'manifest.sha256.json';

/** public/tracks with the circuit's files: the flag's, this checkout's, then the main checkout's (worktrees lack them) */
function tracksDir(): string {
  const flag = argOf('--tracks-dir');
  if (flag) return path.resolve(flag);
  const own = path.join(REPO, 'public/tracks');
  if (existsSync(path.join(own, 'istanbul_park/track_data.json'))) return own;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: REPO, encoding: 'utf8' }).trim();
    const main = path.join(path.dirname(common), 'public/tracks');
    if (existsSync(path.join(main, 'istanbul_park/track_data.json'))) return main;
  } catch {
    // not a git checkout: fall through
  }
  return own;
}

// ---- determinism guard: anything that falls back to Math.random draws from a fixed sequence instead
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedMathRandom = (seed: number) => {
  Math.random = mulberry32(seed);
};

// ---- one car's record
interface StepInputs {
  throttle: number;
  brake: number;
  steer: number;
  waterMm: number;
  drsPress: boolean;
}

const rec = new Float64Array(LCV3_CHANNELS.length);
const C = LCV3_CHANNEL_INDEX;
const WHEEL0 = C.lf_slip_ratio;
const WHEEL_STRIDE = C.rf_slip_ratio - C.lf_slip_ratio;

function record(v: VehiclePhysics, seg: number, tS: number, inp: StepInputs, prevVel: THREE.Vector3): Float64Array {
  rec.fill(0);
  rec[C.seg] = seg;
  rec[C.t_s] = tS;
  rec[C.in_throttle] = inp.throttle;
  rec[C.in_brake] = inp.brake;
  rec[C.in_steer] = inp.steer;
  rec[C.in_water_mm] = inp.waterMm;
  rec[C.in_drs_press] = inp.drsPress ? 1 : 0;
  rec[C.pos_x] = v.position.x;
  rec[C.pos_y] = v.position.y;
  rec[C.pos_z] = v.position.z;
  rec[C.quat_x] = v.quaternion.x;
  rec[C.quat_y] = v.quaternion.y;
  rec[C.quat_z] = v.quaternion.z;
  rec[C.quat_w] = v.quaternion.w;
  rec[C.vel_x] = v.velocity.x;
  rec[C.vel_y] = v.velocity.y;
  rec[C.vel_z] = v.velocity.z;
  rec[C.angvel_x] = v.angularVelocity.x;
  rec[C.angvel_y] = v.angularVelocity.y;
  rec[C.angvel_z] = v.angularVelocity.z;
  rec[C.accel_x] = (v.velocity.x - prevVel.x) / DT;
  rec[C.accel_y] = (v.velocity.y - prevVel.y) / DT;
  rec[C.accel_z] = (v.velocity.z - prevVel.z) / DT;
  rec[C.lon_g] = v.telemetry.lonG;
  rec[C.lat_g] = v.telemetry.latG;
  rec[C.speed_ms] = v.speedMs;
  for (let i = 0; i < 4; i++) {
    const w = v.wheels[i];
    const o = WHEEL0 + i * WHEEL_STRIDE;
    rec[o] = w.slipRatio;
    rec[o + 1] = w.slipAngleRad;
    rec[o + 2] = w.fx;
    rec[o + 3] = w.fy;
    rec[o + 4] = w.fz;
    rec[o + 5] = w.mz;
    rec[o + 6] = w.compression;
    rec[o + 7] = w.compressionVel;
    rec[o + 8] = w.suspensionForce;
    rec[o + 9] = w.omega;
    rec[o + 10] = w.gripState;
  }
  rec[C.ffb_torque_norm] = v.telemetry.ffbTorqueNorm;
  rec[C.lf_mz_rack_nm] = v.wheels[0].mzRack;
  rec[C.rf_mz_rack_nm] = v.wheels[1].mzRack;
  rec[C.lf_mz_twist_rack_nm] = v.wheels[0].mzTwistRack;
  rec[C.rf_mz_twist_rack_nm] = v.wheels[1].mzTwistRack;
  rec[C.lf_gyro_steer_nm] = v.wheels[0].gyroSteerNm;
  rec[C.rf_gyro_steer_nm] = v.wheels[1].gyroSteerNm;
  rec[C.gear] = v.gear;
  rec[C.rpm] = v.telemetry.rpm;
  rec[C.drs_open] = v.telemetry.drsOpen ? 1 : 0;
  rec[C.downforce_n] = v.telemetry.downforceN;
  rec[C.drag_n] = v.telemetry.dragN;
  rec[C.substeps] = activeSubsteps(v);
  rec[C.lod_tier] = v.aiLitePhysics ? v.aiLodTier : 1;
  return rec;
}

/** The substeps the engine runs a car on (VehiclePhysics.activeSubsteps, which is private) */
const activeSubsteps = (v: VehiclePhysics) => (!v.aiLitePhysics ? VehiclePhysics.SUBSTEPS : v.aiFarDetail ? AI_LITE_LEVERS.farSubsteps : 2);

// ---- cars on flat ground
interface FlatCarOpts {
  config: CarPhysicsConfig;
  v0: number;
  fuelKg?: number;
  tyreTempC?: number;
}

/** A car on flat ground at sea-level air, in the reference state (the same set-up as `measureGt3`'s) */
function flatCar({ config, v0, fuelKg, tyreTempC }: FlatCarOpts): VehiclePhysics {
  const c = new VehiclePhysics({ ground: new FlatGroundQuery(0), config, airDensity: RHO });
  if (fuelKg) {
    c.setFuelMass(fuelKg);
    c.refreshStaticGeometry();
  }
  c.reset(0, 0, 0, v0);
  if (tyreTempC !== undefined) {
    for (const w of c.wheels) {
      w.surfaceTempC = w.coreTempC = tyreTempC;
      for (let b = 0; b < 3; b++) w.bandTempsC[b] = w.bandCoreTempsC[b] = w.bandCarcassTempsC[b] = tyreTempC;
      w.circumferentialTempsC.fill(tyreTempC);
    }
  }
  return c;
}

/** Steps a car `steps` fixed steps on a driver, recording each one */
function drive(
  out: Lcv3Writer,
  car: VehiclePhysics,
  seg: number,
  steps: number,
  driver: (c: VehiclePhysics, i: number) => StepInputs,
  each?: (c: VehiclePhysics, i: number) => void
): void {
  const prev = new THREE.Vector3();
  for (let i = 0; i < steps; i++) {
    const inp = driver(car, i);
    prev.copy(car.velocity);
    car.waterMm = inp.waterMm;
    const vin: VehicleInputs = { throttle: inp.throttle, brake: inp.brake, steer: inp.steer, drs: inp.drsPress };
    car.step(DT, vin);
    out.push(record(car, seg, (i + 1) * DT, inp, prev));
    each?.(car, i);
  }
}

interface Peaks {
  peakLatG: number;
  peakBrakeG: number;
  peakSpeedKmh: number;
}
const newPeaks = (): Peaks => ({ peakLatG: 0, peakBrakeG: 0, peakSpeedKmh: 0 });
const track = (p: Peaks, c: VehiclePhysics) => {
  p.peakLatG = Math.max(p.peakLatG, Math.abs(c.telemetry.latG));
  p.peakBrakeG = Math.max(p.peakBrakeG, -c.telemetry.lonG);
  p.peakSpeedKmh = Math.max(p.peakSpeedKmh, c.speedMs * 3.6);
};
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

interface ScenarioResult {
  bytes: Buffer;
  frames: number;
  cars: number;
  fingerprints: Record<string, unknown>;
  inputs?: Record<string, string>;
}

class ScenarioFault extends Error {}
const expect = (ok: boolean, what: string) => {
  if (!ok) throw new ScenarioFault(what);
};

// ---- (a) GT3 on the reference manoeuvres
function gt3ValenciaMotec(): ScenarioResult {
  // 120 Hz driver gains of the reference harness, scaled per 500 Hz step
  const k = DT * 120;
  const LAT = 750;
  const BRAKE = 800;
  const PULL = 800;
  const out = new Lcv3Writer('gt3_valencia_motec', 1, LAT + BRAKE + PULL);
  const peaks = newPeaks();
  const base = { config: AMG_GT3_CONFIG, ...GT3_LOG_CONDITIONS };
  const dry = { waterMm: 0, drsPress: false };

  // Seg 0: steer ramp at 117 km/h, speed held on the throttle
  const latKmh = GT3_REF.lateralG[2][0];
  const steerTop = 0.9 * Math.min(1, 1.6 * (81 / latKmh) ** 2);
  let pedal = 0.3;
  let latPeak = 0;
  drive(out, flatCar({ ...base, v0: latKmh / 3.6 }), 0, LAT, (c, i) => {
    pedal = clamp(pedal + (c.telemetry.speedKmh < latKmh ? 0.02 : -0.02) * k, 0, 1);
    return { throttle: pedal, brake: 0, steer: -Math.min(1, (i + 1) / LAT) * steerTop, ...dry };
  }, (c) => {
    track(peaks, c);
    latPeak = Math.max(latPeak, Math.abs(c.telemetry.latG));
  });

  // Seg 1: threshold braking from 189 km/h, slip held at the reference ABS level (lead over the pressure lag ~16 ms)
  const brakeKmh = GT3_REF.brakingG[3][0];
  let bp = 1;
  let prevSr = 0;
  let brakePeak = 0;
  drive(out, flatCar({ ...base, v0: brakeKmh / 3.6 }), 1, BRAKE, (c) => {
    const sr = Math.min(...c.wheels.map((w) => w.slipRatio));
    const lead = sr + (sr - prevSr) * 8;
    prevSr = sr;
    bp = clamp(bp + (lead < -GT3_REF.absFrontSlip ? -0.06 : 0.03) * k, 0.2, 1);
    return { throttle: 0, brake: bp, steer: 0, ...dry };
  }, (c) => {
    track(peaks, c);
    brakePeak = Math.max(brakePeak, -c.telemetry.lonG);
  });

  // Seg 2: full-throttle pull from 63 km/h, rear slip held at the reference TC level
  let tp = 0.6;
  let pullPeak = 0;
  let pullEndKmh = 0;
  drive(out, flatCar({ ...base, v0: GT3_REF.throttleG[0][0] / 3.6 }), 2, PULL, (c) => {
    const sr = Math.max(c.wheels[2].slipRatio, c.wheels[3].slipRatio);
    tp = clamp(tp + (GT3_REF.tcRearSlip - sr) * 0.25 * k, 0.3, 1);
    return { throttle: tp, brake: 0, steer: 0, ...dry };
  }, (c) => {
    track(peaks, c);
    pullPeak = Math.max(pullPeak, c.telemetry.lonG);
    pullEndKmh = c.speedMs * 3.6;
  });

  expect(latPeak > 1.0, `GT3 steer ramp peaked at ${latPeak.toFixed(2)} g`);
  expect(brakePeak > 1.2, `GT3 braking peaked at ${brakePeak.toFixed(2)} g`);
  expect(pullPeak > 0.5, `GT3 pull peaked at ${pullPeak.toFixed(2)} g`);
  return {
    bytes: out.finish(),
    frames: out.frameCount,
    cars: 1,
    fingerprints: {
      ...Object.fromEntries(Object.entries(peaks).map(([kk, v]) => [kk, r6(v)])),
      segments: { steerRamp117: [0, LAT], brake189: [LAT, LAT + BRAKE], pull63: [LAT + BRAKE, LAT + BRAKE + PULL] },
      segPeakLatG: r6(latPeak),
      segPeakBrakeG: r6(brakePeak),
      segPeakThrottleG: r6(pullPeak),
      pullEndKmh: r6(pullEndKmh),
      initial: {
        car: 'AMG_GT3_CONFIG',
        ground: 'flat y=0',
        airDensity: RHO,
        ...GT3_LOG_CONDITIONS,
        tyres: `every band, carcass, core and sector at ${GT3_LOG_CONDITIONS.tyreTempC} °C`,
        segments: [
          { seg: 0, frames: [0, LAT], v0Kmh: latKmh, driver: `steer ramp to -${r6(steerTop)} over the segment, speed held by a ±0.02/120 Hz pedal` },
          { seg: 1, frames: [LAT, LAT + BRAKE], v0Kmh: brakeKmh, driver: `threshold brake to slip ${GT3_REF.absFrontSlip} (8-step lead)` },
          { seg: 2, frames: [LAT + BRAKE, LAT + BRAKE + PULL], v0Kmh: GT3_REF.throttleG[0][0], driver: `pedal trimmed to rear slip ${GT3_REF.tcRearSlip}` },
        ],
      },
    },
  };
}

// ---- (b) LC26 standing start and active aero
function lc26StandingAero(): ScenarioResult {
  const START = 1000;
  const AERO = 1000;
  const OPEN_AT = 150;
  const SHUT_AT = 450;
  const RAMP_FROM = 550;
  const out = new Lcv3Writer('lc26_standing_aero', 1, START + AERO);
  const peaks = newPeaks();
  const cfg: CarPhysicsConfig = LC26_TUNED_CONFIG;
  const FUEL = 50;
  const TC_SLIP = 0.11;

  // Seg 0: standing start, full pedal trimmed to the soft tyre's peak drive slip
  let tp = 1;
  let startEndKmh = 0;
  drive(out, flatCar({ config: cfg, v0: 0, fuelKg: FUEL }), 0, START, (c) => {
    const sr = Math.max(c.wheels[2].slipRatio, c.wheels[3].slipRatio);
    tp = clamp(tp + (TC_SLIP - sr) * 0.06, 0.2, 1);
    return { throttle: tp, brake: 0, steer: 0, waterMm: 0, drsPress: false };
  }, (c) => {
    track(peaks, c);
    startEndKmh = c.speedMs * 3.6;
  });

  // Seg 1: from 250 km/h on full pedal (a lift would shut the flaps): Z mode, the flaps opened (X mode), shut again
  // (Z), then a high-speed steer ramp with the speed held by a smooth proportional pedal
  const V0_KMH = 250;
  let cornerKmh = 0;
  let dragZ = 0;
  let dragX = 0;
  let xSteps = 0;
  const flipFrames: number[] = [];
  let wasOpen = false;
  let cornerPeak = 0;
  drive(out, flatCar({ config: cfg, v0: V0_KMH / 3.6, fuelKg: FUEL }), 1, AERO, (c, i) => {
    if (i === RAMP_FROM) cornerKmh = c.telemetry.speedKmh;
    const throttle = i < RAMP_FROM ? 1 : clamp(0.6 + 0.15 * (cornerKmh - c.telemetry.speedKmh), 0.2, 1);
    const steer = i < RAMP_FROM ? 0 : -0.08 * Math.min(1, (i - RAMP_FROM + 1) / (AERO - RAMP_FROM));
    return { throttle, brake: 0, steer, waterMm: 0, drsPress: i === OPEN_AT || i === SHUT_AT };
  }, (c, i) => {
    track(peaks, c);
    const open = c.telemetry.drsOpen;
    if (open !== wasOpen) flipFrames.push(START + i);
    wasOpen = open;
    if (i === OPEN_AT - 1) dragZ = c.telemetry.dragN;
    if (open) {
      xSteps++;
      dragX = c.telemetry.dragN;
    }
    if (i >= RAMP_FROM) cornerPeak = Math.max(cornerPeak, Math.abs(c.telemetry.latG));
  });

  expect(startEndKmh > 40, `LC26 reached only ${startEndKmh.toFixed(1)} km/h from a standstill`);
  // The flaps open on the first press and shut on the second, nowhere else
  expect(
    flipFrames.length === 2 && flipFrames[0] >= START + OPEN_AT && flipFrames[0] < START + SHUT_AT && flipFrames[1] >= START + SHUT_AT && flipFrames[1] < START + RAMP_FROM,
    `LC26 flaps changed state at frames [${flipFrames.join(', ')}], want one open after ${START + OPEN_AT} and one shut after ${START + SHUT_AT}`
  );
  expect(dragX < dragZ, `LC26 drag in X mode ${dragX.toFixed(0)} N not below Z mode ${dragZ.toFixed(0)} N`);
  expect(cornerPeak > 1.0, `LC26 high-speed cornering peaked at ${cornerPeak.toFixed(2)} g`);
  return {
    bytes: out.finish(),
    frames: out.frameCount,
    cars: 1,
    fingerprints: {
      ...Object.fromEntries(Object.entries(peaks).map(([kk, v]) => [kk, r6(v)])),
      initial: {
        car: 'LC26_TUNED_CONFIG',
        ground: 'flat y=0',
        airDensity: RHO,
        fuelKg: FUEL,
        tyres: 'reset state (compound default, as off the blankets)',
        segments: [
          { seg: 0, frames: [0, START], v0Kmh: 0, driver: `pedal trimmed to rear slip ${TC_SLIP}` },
          { seg: 1, frames: [START, START + AERO], v0Kmh: V0_KMH, driver: `full pedal, flap button at ${OPEN_AT} and ${SHUT_AT}; from ${RAMP_FROM} steer ramp to -0.08 with a proportional speed hold` },
        ],
      },
      startEndKmh: r6(startEndKmh),
      xModeSteps: xSteps,
      aeroFlipFrames: flipFrames,
      dragZModeN: r6(dragZ),
      dragXModeN: r6(dragX),
      cornerKmh: r6(cornerKmh),
      cornerPeakLatG: r6(cornerPeak),
      drsPressFrames: [START + OPEN_AT, START + SHUT_AT],
    },
  };
}

// ---- (c) wet: the water film rises under the LC26 running straight at speed
function wetAquaplaning(): ScenarioResult {
  const STEPS = 1500;
  const W0 = 0.08;
  const W1 = 1.6;
  const V0_KMH = 320;
  const PEDAL = 0.85;
  const STEER = 0;
  /** Frames the water drag is averaged over at each end */
  const WINDOW = 250;
  const out = new Lcv3Writer('wet_aquaplaning', 1, STEPS);
  const peaks = newPeaks();
  const cfg: CarPhysicsConfig = LC26_TUNED_CONFIG;
  const FUEL = 50;
  const car = flatCar({ config: cfg, v0: V0_KMH / 3.6, fuelKg: FUEL });
  const grip = (c: VehiclePhysics) => c.wheels.reduce((a, w) => a + w.gripState, 0) / 4;
  // The water wedge's drag on the four tyres (N), as the engine works it out (`hydrodynamicDragN`: none below 0.6 mm)
  const widths = cfg.tyreCompounds as unknown as Record<string, { front: { width: number }; rear: { width: number } }>;
  const waterDrag = (c: VehiclePhysics) =>
    c.wheels.reduce((a, w) => {
      const t = widths[c.telemetry.compound];
      return a + hydrodynamicDragN(c.waterMm, Math.abs(w.vx), w.isFront ? t.front.width : t.rear.width, w.fz);
    }, 0);
  const at = (i: number) => ({ i, grip: 0, latG: 0, waterDragN: 0, aeroDragN: 0, lonG: 0, speedKmh: 0, slipAngleMaxRad: 0 });
  const early = at(249);
  const late = at(STEPS - 1);
  let minSpeed = Infinity;
  let maxSpeed = 0;
  let maxSlipAngle = 0;
  let fxEarly = 0;
  let fxLate = 0;
  let peakWaterDrag = 0;
  drive(out, car, 0, STEPS, (_c, i) => ({ throttle: PEDAL, brake: 0, steer: STEER, waterMm: W0 + ((W1 - W0) * i) / (STEPS - 1), drsPress: false }), (c, i) => {
    track(peaks, c);
    const kmh = c.speedMs * 3.6;
    minSpeed = Math.min(minSpeed, kmh);
    maxSpeed = Math.max(maxSpeed, kmh);
    const sa = Math.max(...c.wheels.map((w) => Math.abs(w.slipAngleRad)));
    maxSlipAngle = Math.max(maxSlipAngle, sa);
    const wd = waterDrag(c);
    peakWaterDrag = Math.max(peakWaterDrag, wd);
    if (i < WINDOW) fxEarly += wd / WINDOW;
    if (i >= STEPS - WINDOW) fxLate += wd / WINDOW;
    for (const s of [early, late]) {
      if (s.i !== i) continue;
      s.grip = grip(c);
      s.latG = Math.abs(c.telemetry.latG);
      s.waterDragN = waterDrag(c);
      s.aeroDragN = c.telemetry.dragN;
      s.lonG = c.telemetry.lonG;
      s.speedKmh = kmh;
      s.slipAngleMaxRad = sa;
    }
  });
  expect(minSpeed >= 260 && maxSpeed <= 320, `wet run left 260-320 km/h: ${minSpeed.toFixed(1)}-${maxSpeed.toFixed(1)}`);
  expect(late.grip < early.grip, `wet grip did not fall: ${early.grip.toFixed(4)} -> ${late.grip.toFixed(4)}`);
  expect(fxLate > fxEarly && fxLate > 100, `water drag did not rise: mean ${fxEarly.toFixed(1)} -> ${fxLate.toFixed(1)} N`);
  const snap = (s: typeof early) => Object.fromEntries(Object.entries(s).map(([kk, v]) => [kk, kk === 'i' ? v : r6(v)]));
  return {
    bytes: out.finish(),
    frames: out.frameCount,
    cars: 1,
    fingerprints: {
      ...Object.fromEntries(Object.entries(peaks).map(([kk, v]) => [kk, r6(v)])),
      initial: {
        car: 'LC26_TUNED_CONFIG',
        ground: 'flat y=0',
        airDensity: RHO,
        fuelKg: FUEL,
        tyres: 'reset state (compound default, as off the blankets)',
        v0Kmh: V0_KMH,
        driver: `fixed pedal ${PEDAL}, fixed steer ${STEER}`,
        waterMm: `linear ${W0} -> ${W1} over the run (car-wide waterMm)`,
      },
      speedRangeKmh: [r6(minSpeed), r6(maxSpeed)],
      maxSlipAngleRad: r6(maxSlipAngle),
      // The water wedge's drag on the four tyres, mean over the first and last 0.5 s and peak (N)
      waterDragMeanFirst0_5sN: r6(fxEarly),
      waterDragMeanLast0_5sN: r6(fxLate),
      waterDragPeakN: r6(peakWaterDrag),
      at0_5s: snap(early),
      atEnd: snap(late),
    },
  };
}

// ---- (d) eight cars, the player into the car ahead
function aiRaceContact(): ScenarioResult {
  const STEPS = 750;
  const dir = tracksDir();
  const dataPath = path.join(dir, 'istanbul_park/track_data.json');
  if (!existsSync(dataPath)) throw new Error(`no Istanbul Park track data under ${dir} (pass --tracks-dir)`);
  const rawText = readFileSync(dataPath, 'utf8');
  // The AI's own line 1.15 m right of the middle, as the contact suite runs this straight
  const raw = JSON.parse(rawText) as RawTrackJson & { samples: { ro?: number }[] };
  for (const s of raw.samples) s.ro = 1.15;
  setActiveTrack('istanbul_park', raw);
  const trk = getActiveTrackData(1200);
  if (!trk.meshUrl) throw new Error('Istanbul Park track data names no model');
  const glbPath = path.join(path.dirname(dir), trk.meshUrl);
  if (!existsSync(glbPath)) throw new Error(`no Istanbul Park model at ${glbPath}`);
  const root = loadGlbGeometry(glbPath);

  const player = new F12026CarSim(trk, root);
  player.assistPreset = 'pro';
  const drivers = ['AIC', 'AI2', 'AI3', 'AI4', 'AI5', 'AI6', 'AI7'].map((code, i) => ({
    code,
    teamColorHex: '#00ff00',
    pace: 0.96 - i * 0.005,
  }));
  const field = new AiOpponentField(trk, player, drivers, undefined, { seed: 7, learning: false, damage: 'full' });
  field.startRace(false);
  const ais = field.aiSims();
  if (ais.length !== 7) throw new Error(`field has ${ais.length} AI cars`);
  const sims: F12026CarSim[] = [player, ...ais.map((a) => {
    if (!(a instanceof F12026CarSim)) throw new Error('AI car is not on the f12026-car engine');
    return a;
  })];
  // Back straight, from Turn 11 (4166 m): [s, lateral (m, + right), speed (m/s)]. The player closes 22 m/s on AIC
  const S = 4166;
  const placement: [number, number, number][] = [
    [S + 300, 0, 62],
    [S + 318, 0, 40],
    [S + 250, -3.5, 58],
    [S + 270, 3.5, 57],
    [S + 345, -3.5, 50],
    [S + 365, 3.5, 49],
    [S + 395, -3.5, 47],
    [S + 420, 3.5, 46],
  ];
  sims.forEach((c, i) => c.teleportToDistance(placement[i][0], placement[i][2], placement[i][1]));

  const out = new Lcv3Writer('ai_race_contact', sims.length, STEPS);
  const peaks = newPeaks();
  const prev = sims.map(() => new THREE.Vector3());
  const vel: THREE.Vector3[][] = [];
  let contact: Extract<FieldIncident, { kind: 'contact' }> | null = null;
  let contactFrame = -1;
  let contacts = 0;
  const substepSeen = sims.map(() => new Set<number>());
  const tierSeen = sims.map(() => new Set<number>());
  for (let i = 0; i < STEPS; i++) {
    sims.forEach((c, k) => prev[k].copy(c.vehicle.velocity));
    player.step(DT, { throttle: 0.6 });
    field.update(DT);
    for (const inc of field.incidents) {
      if (inc.kind !== 'contact') continue;
      contacts++;
      if (!contact) {
        contact = inc;
        contactFrame = i;
      }
    }
    vel.push(sims.map((c) => c.vehicle.velocity.clone()));
    sims.forEach((c, k) => {
      const v = c.vehicle;
      out.push(record(v, 0, (i + 1) * DT, { throttle: v.telemetry.throttle, brake: v.telemetry.brake, steer: v.telemetry.steer, waterMm: v.waterMm, drsPress: false }, prev[k]));
      track(peaks, v);
      substepSeen[k].add(activeSubsteps(v));
      tierSeen[k].add(v.aiLitePhysics ? v.aiLodTier : 1);
    });
  }
  expect(contact !== null && contactFrame > 50, `no clean pre-contact window: first contact at frame ${contactFrame}`);
  const c0 = contact!;
  const idx = (code: string) => (code === 'YOU' ? 0 : 1 + drivers.findIndex((d) => d.code === code));
  const a = idx(c0.a);
  const b = idx(c0.b);
  expect(a >= 0 && b >= 0, `contact between unknown cars ${c0.a} / ${c0.b}`);
  // Each car's change of velocity across the contact: 10 steps before to 20 after (20 ms / 40 ms)
  const before = vel[Math.max(0, contactFrame - 10)];
  const after = vel[Math.min(STEPS - 1, contactFrame + 20)];
  const dv = (k: number) => r6(after[k].clone().sub(before[k]).length());
  const glbBytes = readFileSync(glbPath);
  return {
    bytes: out.finish(),
    frames: out.frameCount,
    cars: sims.length,
    fingerprints: {
      ...Object.fromEntries(Object.entries(peaks).map(([kk, v]) => [kk, r6(v)])),
      carOrder: ['YOU', ...drivers.map((d) => d.code)],
      initial: {
        circuit: 'istanbul_park (track_data samples ro = 1.15, getActiveTrackData(1200), GLB collider)',
        field: { seed: 7, learning: false, damage: 'full', startRace: 'rolling (standing = false)', playerAssistPreset: 'pro' },
        playerInputs: { throttle: 0.6 },
        placements: sims.map((_, i) => ({ car: i === 0 ? 'YOU' : drivers[i - 1].code, s: placement[i][0], lateralM: placement[i][1], speedMs: placement[i][2], ...(i ? { pace: drivers[i - 1].pace } : {}) })),
        mathRandom: 'mulberry32(0x4c435633) for anything unseeded',
      },
      substepsByCar: substepSeen.map((set) => [...set].sort()),
      lodTiersByCar: tierSeen.map((set) => [...set].sort()),
      seed: 7,
      learning: false,
      contactFrame,
      contactCars: [c0.a, c0.b],
      contactClosingSpeedMs: r6(c0.impactMs),
      contactDeltaVMs: { [c0.a]: dv(a), [c0.b]: dv(b) },
      contactDeltaVWindowFrames: [contactFrame - 10, contactFrame + 20],
      contactIncidents: contacts,
    },
    inputs: {
      'istanbul_park/track_data.json': sha256Hex(Buffer.from(rawText, 'utf8')),
      [path.relative(path.dirname(dir), glbPath)]: sha256Hex(glbBytes),
    },
  };
}

const SCENARIOS: [string, () => ScenarioResult][] = [
  ['gt3_valencia_motec.lcv3', gt3ValenciaMotec],
  ['lc26_standing_aero.lcv3', lc26StandingAero],
  ['wet_aquaplaning.lcv3', wetAquaplaning],
  ['ai_race_contact.lcv3', aiRaceContact],
];

interface ManifestEntry {
  file: string;
  sha256: string;
  bytes: number;
  frames: number;
  cars: number;
  channels: number;
  fingerprints: Record<string, unknown>;
  inputs?: Record<string, string>;
}
interface Manifest {
  format: 'lcv3';
  version: number;
  fixedDtS: number;
  substeps: number;
  generator: string;
  scenarios: ManifestEntry[];
}

function runAll(): ManifestEntry[] {
  const entries: ManifestEntry[] = [];
  for (const [file, fn] of SCENARIOS) {
    seedMathRandom(0x4c435633);
    const t0 = Date.now();
    const r = fn();
    const trace = readLcv3(r.bytes);
    const check = verifyLcv3(trace);
    if (!check.ok) throw new Error(`${file}: ${check.problems.join('; ')}`);
    const e: ManifestEntry = {
      file,
      sha256: sha256Hex(r.bytes),
      bytes: r.bytes.length,
      frames: r.frames,
      cars: r.cars,
      channels: LCV3_CHANNELS.length,
      fingerprints: r.fingerprints,
      ...(r.inputs ? { inputs: r.inputs } : {}),
    };
    console.log(`  ${file.padEnd(26)} ${String(r.frames).padStart(5)} frames × ${r.cars} car(s)  ${(r.bytes.length / 1024).toFixed(0).padStart(5)} KiB  ${e.sha256.slice(0, 16)}…  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    entries.push(e);
    buffers.set(file, r.bytes);
  }
  return entries;
}
const buffers = new Map<string, Buffer>();

function main(): void {
  console.log(VERIFY ? 'Re-simulating the oracle traces against the manifest' : `Exporting the oracle traces to ${OUT_DIR}`);
  let entries: ManifestEntry[];
  try {
    entries = runAll();
  } catch (e) {
    console.error(`FAIL  ${e instanceof ScenarioFault ? 'scenario did not show its event: ' : ''}${(e as Error).message}`);
    process.exit(1);
  }

  if (VERIFY) {
    const manifestPath = path.join(FIXTURE_DIR, MANIFEST);
    if (!existsSync(manifestPath)) {
      console.error(`FAIL  no ${path.relative(REPO, manifestPath)}`);
      process.exit(1);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    const failures: string[] = [];
    for (const e of entries) {
      const m = manifest.scenarios.find((s) => s.file === e.file);
      const onDisk = path.join(FIXTURE_DIR, e.file);
      const disk = existsSync(onDisk) ? readFileSync(onDisk) : null;
      const diskSha = disk ? sha256Hex(disk) : 'missing';
      const diskOk = disk ? verifyLcv3(readLcv3(disk)) : { ok: false, problems: ['missing'] };
      const ok = !!m && m.sha256 === e.sha256 && m.bytes === e.bytes && m.frames === e.frames && diskSha === m.sha256 && diskOk.ok;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${e.file.padEnd(26)} re-run ${e.sha256.slice(0, 16)}…  manifest ${m?.sha256.slice(0, 16) ?? 'none'}…  disk ${diskSha.slice(0, 16)}…${diskOk.ok ? '' : `  (${diskOk.problems.join('; ')})`}`);
      if (!ok) failures.push(e.file);
      if (m?.inputs && e.inputs && JSON.stringify(m.inputs) !== JSON.stringify(e.inputs)) {
        console.log(`      note: ${e.file} ran on different circuit files than the manifest records`);
      }
    }
    console.log(failures.length ? `\n${failures.length} trace(s) differ: ${failures.join(', ')}` : '\nAll oracle traces re-simulate bit-identically.');
    process.exit(failures.length ? 1 : 0);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const targets = [...entries.map((e) => e.file), MANIFEST].map((f) => path.join(OUT_DIR, f));
  const existing = targets.filter((t) => existsSync(t));
  if (existing.length) {
    console.error(`FAIL  refusing to replace the oracle: ${existing.map((t) => path.relative(REPO, t)).join(', ')} exist`);
    process.exit(1);
  }
  for (const e of entries) writeFileSync(path.join(OUT_DIR, e.file), buffers.get(e.file)!);
  const manifest: Manifest = {
    format: 'lcv3',
    version: 1,
    fixedDtS: DT,
    substeps: VehiclePhysics.SUBSTEPS,
    generator: 'scripts/oracle/export-v3-traces.ts',
    scenarios: entries,
  };
  writeFileSync(path.join(OUT_DIR, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`\nWrote ${entries.length} traces and ${MANIFEST}.`);
}

main();
