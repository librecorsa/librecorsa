/**
 * Headless checks for the Aston Martin V8 Vantage GTE (`src/lib/sim/gt3/AstonVantageGte*`): the f12026-car vehicle model
 * on the data of Yezhrod's car, a front-engined, rear-drive GTE with a 4.5 L V8, a six-speed sequential gearbox,
 * push-rod double wishbones at both ends, traction control and no ABS, an adjustable splitter and rear wing over a
 * ride-height map for its body and diffuser.
 *
 *   npx tsx scripts/verify/verify-aston-vantage-gte.ts
 *
 * The config, at rest, the suspension geometry, the aero against speed, the launch and straight line, braking (no ABS of
 * its own), cornering against its g-g-v table, step steer, the power and the brakes in a corner, the driver aids, the gear
 * changes, the force feedback, the ported body and its liveries (when this copy has them), then autopilot laps of Rwanda
 * against the GT cars. The ranges are what the mod's data gives (its tables, gearing, brake torque and tyre data), not
 * tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { ASTON_VANTAGE_GTE_CONFIG, ASTON_VANTAGE_GTE_DATA_CONFIG, ASTON_VANTAGE_GTE_ELECTRONICS } from '../../src/lib/sim/gt3/AstonVantageGteConfig';
import { GT_BOP } from '../../src/lib/sim/gt3/gt-bop';
import { ASTON_VANTAGE_GTE_PROFILE_CAR, ASTON_VANTAGE_GTE_SIM_PROFILE, createAstonVantageGteSim } from '../../src/lib/sim/gt3/AstonVantageGteSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLcGt3Sim } from '../../src/lib/sim/gt3/LcGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createMx5Gt4Sim } from '../../src/lib/sim/gt3/Mx5Gt4Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { activateTrackOrProcedural } from '../lib/procedural-circuit';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { midCorner, stepSteer, steadyRamp, steerFor } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { evaluateBrakePadMuFactor } from '../../src/lib/sim/brake-physics';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { anyCarById } from '../../src/lib/cars/car-registry';
import { DEFAULT_CHASSIS_SETUP } from '../../src/lib/sim/car-setup';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const DT = 1 / 120;
const flat = new FlatGroundQuery(0);
const RHO = 1.225;
const D = 180 / Math.PI;
const lerp = (lut: readonly (readonly [number, number])[], x: number) => {
  if (x <= lut[0][0]) return lut[0][1];
  for (let i = 1; i < lut.length; i++) {
    if (x <= lut[i][0]) return lut[i - 1][1] + ((lut[i][1] - lut[i - 1][1]) * (x - lut[i - 1][0])) / (lut[i][0] - lut[i - 1][0]);
  }
  return lut[lut.length - 1][1];
};

const C = ASTON_VANTAGE_GTE_CONFIG as unknown as CarPhysicsConfig;
/** The car as its mod's data has it, before its balance of performance (gt-bop.ts) */
const DATA = ASTON_VANTAGE_GTE_DATA_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const TOP = C.gearbox.ratios.length;
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's sea-level air (it is written at ρ 1.06) */
const PM = ASTON_VANTAGE_GTE_PROFILE_CAR;
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;
/** Body slip angle (°) */
const bodySlip = (sim: F12026CarSim) => Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * D;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine drives the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
}

console.log('\n== At rest');
{
  const car = makeCar();
  car.reset(0, 0, 0);
  run(car, 3, () => ({ throttle: 0, brake: 1, steer: 0 }));
  const t = car.telemetry;
  const fz = car.wheels.map((w) => w.fz);
  const total = fz.reduce((a, b) => a + b, 0);
  const front = (fz[0] + fz[1]) / total;
  const hubs = 2 * C.chassis.unsprungMassFront + 2 * C.chassis.unsprungMassRear;
  const hubFront = ((MASS - hubs) * C.chassis.frontWeightFraction + 2 * C.chassis.unsprungMassFront) / MASS;
  check('the weight split the data gives (49 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The map's pickups (aero.ini FRONT_PICKUP / REAR_PICKUP, 277 and 270 mm under the body's reference) off the ground as
  // the data's static ride sets them. The model reads both at their mean height, so the front reads 3.5 mm higher and the
  // rear 3.5 mm lower than at their own pickups
  const floorShift = (pickup: number) => C.aero.floorOffsetY! - pickup;
  const front0 = C.aero.front_target_height + floorShift(-0.277);
  const rear0 = C.aero.rear_target_height + floorShift(-0.27);
  check(`the map's pickups ride ${fmt(C.aero.front_target_height * 1000, 0)} / ${fmt(C.aero.rear_target_height * 1000, 0)} mm off the ground, as the data sets them`,
    Math.abs(t.aeroHeightFront - front0) < 0.004 && Math.abs(t.aeroHeightRear - rear0) < 0.004,
    `${fmt((t.aeroHeightFront - floorShift(-0.277)) * 1000, 1)} / ${fmt((t.aeroHeightRear - floorShift(-0.27)) * 1000, 1)} mm`);
}

console.log('\n== Suspension geometry');
{
  for (const front of [true, false]) {
    const spec = front ? C.suspensions.front : C.suspensions.rear;
    const hp = buildDoubleWishboneHardpoints(spec.hardpoints!, front, spec.actuation);
    const halfTrack = 0.5 * (front ? C.chassis.trackWidthFront : C.chassis.trackWidthRear);
    const at = (z: number) => solveCornerKinematics3D(hp, z, 0, true, front ? RF : RR);
    const gain = ((at(0.005).uprightCamberRad - at(-0.005).uprightCamberRad) / 0.01) * D;
    const rc = -at(0).contactInboardPerBump * halfTrack;
    check(`${front ? 'front' : 'rear'}: the hardpoints give the config's camber gain and roll centre`, Math.abs(gain - spec.camberGainKinematic) < 1 && Math.abs(rc - spec.rollCentreHeight) < 0.003,
      `${fmt(gain, 1)} °/m, roll centre ${fmt(rc * 1000, 1)} mm`);
  }
}

console.log('\n== Aero against speed (flat, held speed)');
{
  const at = (kmh: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, kmh / 3.6);
    let pedal = 0.5;
    run(car, 6, (c) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.01 : -0.01), 0, 1);
      return { throttle: pedal, brake: 0, steer: 0 };
    });
    const t = car.telemetry;
    const q = 0.5 * RHO * (kmh / 3.6) ** 2;
    return { clA: t.downforceN / q, cdA: t.dragN / q, front: t.aeroHeightFront, rear: t.aeroHeightRear };
  };
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  const all = [120, 160, 200, 250, 280].map((kmh) => ({ kmh, ...at(kmh) }));
  console.log(`      ${all.map((m) => `${m.kmh} km/h CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`).join('\n      ')}`);
  for (const m of all.filter((x) => x.kmh === 160 || x.kmh === 250)) {
    check(`at ${m.kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
  // The splitter and the rear wing adjust in 1° clicks (setup.ini WING_1 0-4°, WING_2 0-10°). At their defaults, 2° and
  // 6°, both sit near the top of their tables (wing_front_AOA_CL.lut, wing_rear_AOA_CL.lut), so more angle adds little;
  // both at 0° take ≈ 0.38 m² of CL·A off (0.15 at the splitter, 0.23 at the wing), ≈ 13 %
  const clicked = (front: number, rear: number) => {
    const sim = createAstonVantageGteSim(pad);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, frontWingClicks: front, rearWingClicks: rear });
    sim.teleportToDistance(1000, 200 / 3.6);
    let pedal = 0.6;
    for (let t = 0; t < 4; t += DT) {
      pedal = THREE.MathUtils.clamp(pedal + (sim.telemetry.speedKmh < 200 ? 0.01 : -0.01), 0, 1);
      sim.step(DT, { throttle: pedal });
    }
    return (sim as unknown as { vehicle: VehiclePhysics }).vehicle.telemetry.downforceN;
  };
  const base = clicked(0, 0);
  const least = clicked(-2, -6);
  const most = clicked(2, 4);
  check('the splitter and wing at 0° take 8-18 % of the downforce off at 200 km/h; at 4° and 10° they add a little', least < base * 0.92 && least > base * 0.82 && most > base,
    `${fmt(least, 0)} N ← ${fmt(base, 0)} N → ${fmt(most, 0)} N`);
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createAstonVantageGteSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  for (let t = 0; t < 80; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  check('0-100 km/h 3.6–4.6 s flat out with the TC', t100 > 3.6 && t100 < 4.6, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(vmax, 1)} km/h, ${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter (no ABS of its own)');
{
  /** A full pedal on Pro (no ABS), or the AI's stop (the autopilot on its ABS table at the semi-pro level) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createAstonVantageGteSim(pad);
    sim.assistPreset = driver === 'ai' ? 'semi_pro' : 'pro';
    sim.teleportToDistance(1000, kmh / 3.6);
    if (driver === 'ai') brakeAsTheAi(sim);
    const s0 = sim.sMeters;
    let lock = 0;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, driver === 'ai' ? {} : { brake: 1 });
      if (sim.telemetry.speedKmh > 30) {
        lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
        slip = Math.max(slip, bodySlip(sim));
      }
    }
    return { dist: sim.sMeters - s0, lock, slip };
  };
  /** The plan's stop from `kmh` at the pad's air, its μ eased by load as the plan eases it */
  const planned = (kmh: number) => {
    let d = 0;
    for (let v = kmh / 3.6; v > 1; v -= 0.05) {
      const mu = plannedMu({ ...PM, downforceCoef: CL }, PM.muLong, v);
      const grip = mu * (9.81 + (CL * v * v) / PM.massKg);
      d += (v * 0.05) / (Math.min(grip, PM.maxBrakeForceN / PM.massKg) + (CD * v * v) / PM.massKg);
    }
    return d;
  };
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 200);
  // 3750 Nm, 66 % of it on the front (brakes.ini MAX_TORQUE, the setup's bias): with no ABS a full pedal locks the fronts first
  // and the car goes straight on
  check("200→0 km/h with the ABS (the AI's): 75–95 m, straight (body slip under 3°)", abs200.dist > 75 && abs200.dist < 95 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, wheels locked to ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of slip)`);
  check('without the ABS a locked stop stays straight', raw.slip < 3, `${fmt(raw.slip, 1)}°`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createAstonVantageGteSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['aston-vantage-gte'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createAstonVantageGteSim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds (its 240° of lock reaches 1.98 g at 54 km/h, so
  // the tyres set every speed)
  const over = table.speedsMs.map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 91–101 % of the grip the car has at every speed', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log('\n== Step steer (flat, half its grip, no aids)');
{
  // The yaw rate answers as quickly as the GT3s' (0.05 s at 200 km/h, as the AMG's, the LC-GT3's and the MX-5's) and at
  // 200 km/h overshoots about as theirs does on this test (AMG 34 %, LC-GT3 33 %, M6 26 %, MX-5 47 %)
  const make = () => createAstonVantageGteSim(pad);
  for (const [kmh, maxOver] of [[110, 15], [200, 40]] as const) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`${kmh} km/h: yaw rate within 0.04–0.2 s, overshoot under ${maxOver} %`, !st.spun && st.responseTimeS > 0.04 && st.responseTimeS < 0.2 && st.overshootPct < maxOver,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %`);
  }
}

console.log('\n== Power and brakes in a corner');
{
  /** Held in a steady corner at `kmh` on 70 % of its grip's steer, then `pedal` for 2.5 s: the most body slip */
  const inCorner = (preset: 'pro' | 'semi_pro', kmh: number, pedal: 'throttle' | 'brake', tcOff = false) => {
    const make = () => createAstonVantageGteSim(pad);
    const steer = steerFor(steadyRamp(make, kmh / 3.6), 0.7);
    const sim = make();
    sim.assistPreset = preset;
    sim.autoGearbox = true;
    if (tcOff) sim.tcLevel = 0;
    sim.teleportToDistance(1000, kmh / 3.6);
    let hold = 0.4;
    for (let t = 0; t < 3; t += DT) {
      hold = THREE.MathUtils.clamp(hold + (sim.telemetry.speedKmh < kmh ? 0.01 : -0.01), 0, 1);
      sim.step(DT, { throttle: hold, analogSteer: steer });
    }
    let slip = 0;
    for (let t = 0; t < 2.5 && sim.telemetry.speedKmh > 20; t += DT) {
      sim.step(DT, pedal === 'throttle' ? { throttle: 1, analogSteer: steer } : { brake: 1, analogSteer: steer });
      slip = Math.max(slip, bodySlip(sim));
    }
    return slip;
  };
  // Floored out of a 90 km/h corner in its gear: its TC (TC 3 on Pro, the data's 11 %) holds the rears
  const power = inCorner('pro', 90, 'throttle');
  const powerOff = inCorner('pro', 90, 'throttle', true);
  check('floored out of a 90 km/h corner on its TC: no spin (body slip under 8°)', power < 8, `${fmt(power, 1)}° (TC off: ${fmt(powerOff, 1)}°)`);
  // A full pedal in a 150 km/h corner. On Pro, with no ABS, the fronts lock and it runs wide. On semi-pro the driver's ABS
  // keeps the fronts turning and lets the brakes off; the 60 % coast lock holds the inside rear with its partner
  const brakePro = inCorner('pro', 150, 'brake');
  const brakeSemi = inCorner('semi_pro', 150, 'brake');
  check('a full pedal in a 150 km/h corner: no spin (body slip under 10° on Pro and on the ABS)', brakePro < 10 && brakeSemi < 10, `pro ${fmt(brakePro, 1)}°, semi-pro ${fmt(brakeSemi, 1)}°`);
  // Part braking near the limit, aids off: a steady corner at 60-90 % of the grip, then 30 % or 60 % of the pedal with the
  // wheel held (handling-tests.ts midCorner). With the data's nearly open coast diff (20 %) and 60 % bias it spun from
  // 60 % of the grip at 160 km/h, and on its balance of performance's grip with 64 % slid 13°; the AMG stays under 4°
  let worstPart = 0;
  const partCells: string[] = [];
  for (const kmh of [220, 160]) {
    const ramp = steadyRamp(() => createAstonVantageGteSim(pad), kmh / 3.6);
    for (const [frac, brake] of [[0.6, 0.6], [0.75, 0.3], [0.75, 0.6], [0.9, 0.3]] as const) {
      const r = midCorner(() => createAstonVantageGteSim(pad), kmh / 3.6, steerFor(ramp, frac), { throttle: 0, brake });
      worstPart = Math.max(worstPart, r.peakSlipDeg);
      partCells.push(`${kmh}/${frac * 100}%/${brake}: ${fmt(r.peakSlipDeg, 1)}°`);
    }
  }
  check('part braking near the limit (60-90 % of the grip, 30-60 % pedal, aids off): body slip under 8°', worstPart < 8, partCells.join(', '));
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // The data has no pad temperature curve: the pads grip alike at any temperature
  const temps = [0, 200, 500, 900];
  const pads = temps.map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check('the pads grip alike at any temperature (the data has no pad curve)', pads.every((v) => Math.abs(v - 1) < 0.01), temps.map((t, i) => `${t} °C ${fmt(pads[i])}`).join(' / '));
  const E = ASTON_VANTAGE_GTE_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 15 % (traction_control.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.15, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // No ABS on Pro, as the data has it (electronics.ini ABS PRESENT=0); TC on, at the level nearest its 11 % default
  const dials = ASTON_VANTAGE_GTE_SIM_PROFILE.assistDials.pro;
  check('Pro drives it as the data has it: TC on, no ABS', dials.absLevel === 0 && dials.tcLevel > 0, `TC ${dials.tcLevel}, ABS ${dials.absLevel}`);
  // The fuel model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`): the data's
  // consumption against the engine's speed (car.ini FUEL_CONSUMPTION)
  const sim = createAstonVantageGteSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * ASTON_VANTAGE_GTE_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what FUEL_CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  // The data's change is 85 ms with no clutch on the way up [spec CHANGE_UP_TIME, UPSHIFT_PROFILE NONE], and its heavy
  // engine (0.236 kg·m², [spec INERTIA]) is still ≈ 1500 rpm over second's speed when the gear goes in: the rears flick to
  // ≈ 17 % slip for a few hundredths with the TC off (the GT3s ≈ 7-8 %)
  const u = measureUpshift((t) => createAstonVantageGteSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back with only a flick of wheelspin', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.2,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 150 km/h, under the 7900 rpm limiter, the data's auto-blip filling in the engine's spin-up
  // [spec DOWNSHIFT_PROFILE, AUTOBLIP]
  const d = measureDownshift((t) => createAstonVantageGteSim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
  check(`sixth tops out over 310 km/h at the ${LIMITER} rpm limiter`, rpmAt(310 / 3.6, TOP) < LIMITER, `${fmt(rpmAt(310 / 3.6, TOP), 0)} rpm at 310 km/h`);
}

console.log('\n== Force feedback');
{
  // A steady corner at 150 km/h on a steer ramp peaks well under full force
  const car = makeCar();
  car.reset(0, 0, 0, 150 / 3.6);
  let pedal = 0.5;
  let peak = 0;
  for (let t = 0; t < 5.0; t += DT) {
    const steer = t < 0.5 ? 0 : Math.min(0.55, ((t - 0.5) / 4.0) * 0.55);
    pedal = THREE.MathUtils.clamp(pedal + (car.telemetry.speedKmh < 150 ? 0.04 : -0.04), 0, 1);
    car.step(DT, { throttle: pedal, brake: 0, steer: -steer });
    if (t >= 0.5) peak = Math.max(peak, Math.abs(car.telemetry.ffbTorqueNorm));
  }
  check('a 150 km/h corner on a steer ramp peaks at 0.6–0.95 of full force', peak > 0.6 && peak < 0.95, fmt(peak));
  // An autopilot lap of RISE Motordrome's short lap: the force the wheel spends most of the lap under (p98) beside the
  // GT class's other cars, with no clipping
  activateTrackOrProcedural('rwanda_official_short');
  const track = getActiveTrackData(1200);
  const sim = createAstonVantageGteSim(track, null);
  sim.setSimRealism(SIM_REALISM_FLAGS.standard);
  sim.resetToStartGrid(true);
  sim.aiAutopilot = true;
  const samples: number[] = [];
  let clipped = 0;
  const lap0 = sim.telemetry.lapCount;
  for (let t = 0; t < 240 && sim.telemetry.lapCount < lap0 + 1; t += 1 / 60) {
    sim.step(1 / 60, {});
    const f = Math.abs(sim.telemetry.ffbTorqueNorm ?? 0);
    samples.push(f);
    if (f >= 0.99) clipped++;
  }
  samples.sort((a, b) => a - b);
  const p98 = samples[Math.min(samples.length - 1, Math.floor(0.98 * (samples.length - 1)))];
  const clipPct = (100 * clipped) / Math.max(1, samples.length);
  check('a RISE lap: p98 of the force at 0.5–0.7, under 0.5 % of it clipped', sim.telemetry.lapCount === lap0 + 1 && p98 > 0.5 && p98 < 0.7 && clipPct < 0.5,
    `p98 ${fmt(p98, 3)}, ${fmt(clipPct, 2)} % clipped`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/aston-vantage-gte/model/aston-vantage-gte.glb';
  if (!hasFile(glb)) {
    noteSkip('Vantage ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as
      | { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: { node: string; rpm: number }[] }; mirrors?: unknown[]; extFx?: { windscreen?: { wiperNodes?: string[] } } }
      | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      // The model's tyres are drawn 2-5 mm over the data's 0.340 / 0.3525 m radii
      check("wheelbase and tyre radii the physics' (2.72 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.012 && Math.abs(extras.tyreRadius.LR - RR) < 0.012,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)} (${fmt(RF, 3)}), rear ${fmt(extras.tyreRadius.LR, 3)} m (${fmt(RR, 3)})`);
    }
    // The dash's 32-segment rev bar and the wheel's eight shift lights from 6700 rpm (digital_instruments.ini), and its
    // four mirrors
    const leds = extras?.revLeds?.leds ?? [];
    const bar = leds.filter((l) => l.node.startsWith('RPMBAR_')).length;
    const shift = leds.filter((l) => /^LED\d$/.test(l.node)).map((l) => l.rpm);
    check('its 32-segment rev bar, its eight shift lights and its four mirrors', bar === 32 && shift.length === 8 && shift[0] === 6700 && (extras?.mirrors?.length ?? 0) === 4 && ['MIRROR_0', 'MIRROR_1', 'MIRROR_2', 'MIRROR_3'].every((n) => byName.has(n)),
      `${bar} segments, lights at ${shift.join(' / ')} rpm, ${extras?.mirrors?.length ?? 0} mirrors`);
    const wipers = extras?.extFx?.windscreen?.wiperNodes ?? [];
    check('its wiper is a named node of the model', wipers.length > 0 && wipers.every((n) => byName.has(n)), wipers.join(', '));
    // The add-on inner windscreen layer and the low-detail cockpit are left out (the porter's preset)
    check('no inner windscreen layer, no low-detail cockpit', !byName.has('LOD_A_GLASS_INTERIOR') && !byName.has('COCKPIT_LR'), '');
    const skins = anyCarById('aston-vantage-gte')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/aston-vantage-gte/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('13 liveries, every file present', skins.length === 13 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `${skins.length} liveries`);
  }
}

console.log('\n== Balance of performance (gt-bop.ts)');
{
  // The car that races is its data on the series' spec tyre: every compound's μ × the line's grip, nothing else moved
  const k = GT_BOP['aston-vantage-gte']?.gripScale ?? 1;
  const off: string[] = [];
  for (const [slot, tyre] of Object.entries(C.tyreCompounds)) {
    const data = DATA.tyreCompounds[slot as keyof typeof DATA.tyreCompounds];
    if (!tyre || !data) {
      off.push(slot);
      continue;
    }
    const rear = { ...tyre.modelData, ...tyre.rearOverride?.modelData };
    const dataRear = { ...data.modelData, ...data.rearOverride?.modelData };
    for (const [m, d] of [[tyre.modelData, data.modelData], [rear, dataRear]] as const) {
      if (Math.abs(m.Dy0 / d.Dy0 - k) > 1e-12 || Math.abs(m.Dx0 / d.Dx0 - k) > 1e-12) off.push(slot);
    }
  }
  const withoutMu = (x: unknown) => JSON.stringify(x, (key, v) => (key === 'Dy0' || key === 'Dx0' ? undefined : v));
  check(`every compound's μ the data's × ${k}, sideways and along, front and rear`, k > 1 && off.length === 0, off.length ? `off: ${off.join(', ')}` : `${Object.keys(C.tyreCompounds).length} compounds`);
  // The rack's torque grows with the grip: the wheel's full force with it, so a lap sits on the same share of the wheel
  const ffbRef = (c: CarPhysicsConfig) => c.chassis.ffbReferenceNm ?? 600;
  check(`the wheel's full force the data's × ${k}`, Math.abs(ffbRef(C) / ffbRef(DATA) - k) < 1e-12, `${fmt(ffbRef(DATA), 0)} → ${fmt(ffbRef(C), 1)} Nm`);
  const rest = (c: CarPhysicsConfig) => JSON.stringify({ ...c, tyreCompounds: 0, chassis: { ...c.chassis, ffbReferenceNm: 0 } });
  check("the rest the data's: weight, engine, aero, chassis, the tyres' load sensitivity, heat and wear",
    withoutMu(C.tyreCompounds) === withoutMu(DATA.tyreCompounds) && rest(C) === rest(DATA),
    `${fmt(C.chassis.totalMassKg, 0)} kg, ${fmt(Math.max(...C.engine.powerCurve.map(([, v]) => v)), 0)} kW at the curve's peak`);
}

console.log('\n== Autopilot round Rwanda against the GT cars');
{
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('Vantage Rwanda laps', glb);
  } else {
    const json = JSON.parse(readFileSync('public/tracks/rwanda_official/track_data.json', 'utf8')) as RawTrackJson;
    setActiveTrack('rwanda_official', json);
    const track = getActiveTrackData();
    const root = loadTrackRootOrProcedural(glb);
    const lap = (sim: F12026CarSim, laps = 2) => {
      sim.resetToStartGrid(true);
      sim.aiAutopilot = true;
      sim.aiPaceScale = 1;
      const lap0 = sim.telemetry.lapCount;
      let t = 0;
      const beyond = [-Infinity, -Infinity, -Infinity];
      let maxSlip = 0;
      let bestS = Infinity;
      while (t < 200 * laps && sim.telemetry.lapCount < lap0 + laps) {
        const before = sim.telemetry.lapCount;
        sim.step(1 / 60, {});
        t += 1 / 60;
        const i = Math.min(2, sim.telemetry.lapCount - lap0);
        // Past the edge beyond the own driver's room on the flat kerbs (`ownRangeAt`): it follows the line onto them
        const lat = sim.lateralOffsetM;
        const half = track.getSampleAtDistance(sim.sMeters).width / 2;
        const [lo, hi] = sim.ownRangeAt(sim.sMeters);
        beyond[i] = Math.max(beyond[i], Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
        maxSlip = Math.max(maxSlip, bodySlip(sim));
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const gte = lap(createAstonVantageGteSim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    const lcGt3 = lap(createLcGt3Sim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const mx5 = lap(createMx5Gt4Sim(track, root));
    // Its lap against theirs is printed, not ranged: each car runs on its own data
    check('a flying lap completes, CG within 0.5 m of the edge and its kerb room, body slip under 10°', gte.done &&
      Math.max(gte.beyond[1], gte.beyond[2]) <= 0.5 && gte.beyond[0] <= 1 && gte.maxSlip < 10,
      `best ${fmt(gte.lapS, 2)} s (AMG ${fmt(amg.lapS, 2)}, LC-GT3 ${fmt(lcGt3.lapS, 2)}, M6 ${fmt(m6.lapS, 2)}, MX-5 ${fmt(mx5.lapS, 2)}), top ${fmt(gte.top, 0)} km/h (${fmt(amg.top, 0)}, ${fmt(lcGt3.top, 0)}, ${fmt(m6.top, 0)}, ${fmt(mx5.top, 0)}), CG ${fmt(Math.max(0, gte.beyond[1], gte.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(gte.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Aston Martin V8 Vantage GTE checks passed.');
process.exit(failures.length ? 1 : 0);
