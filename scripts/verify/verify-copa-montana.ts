/**
 * Headless checks for the Chevrolet Copa Montana (`src/lib/sim/stock/CopaMontana*`): the f12026-car vehicle model on
 * the data of iballobar13's Assetto Corsa car, a stock-car silhouette on a steel tube frame with a V8 in front, a
 * five-speed box to the rear wheels, double wishbones on progressive springs and slicks with no blankets.
 *
 *   npx tsx scripts/verify/verify-copa-montana.ts
 *
 * The config, at rest, the progressive springs, the suspension geometry, the aero against speed, the launch and
 * straight line, braking, cornering against its g-g-v table, the step steer, the driver aids, the gear changes, the
 * ported body and its liveries (when this copy has them), then autopilot laps of Rwanda against the GT cars. The ranges
 * are what the mod's data gives (its tables, gearing, brake torque and tyre data), not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { COPA_MONTANA_CONFIG, COPA_MONTANA_ELECTRONICS } from '../../src/lib/sim/stock/CopaMontanaConfig';
import { COPA_MONTANA_PROFILE_CAR, COPA_MONTANA_SIM_PROFILE, createCopaMontanaSim } from '../../src/lib/sim/stock/CopaMontanaSim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createPorsche934RsrSim } from '../../src/lib/sim/classic/Porsche934RsrSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { modCornerStops } from '../../src/lib/sim/mod-suspension';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { stepSteer, steadyRamp, steerFor } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { evaluateBrakePadMuFactor } from '../../src/lib/sim/brake-physics';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { anyCarById } from '../../src/lib/cars/car-registry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const DT = 1 / 120;
const flat = new FlatGroundQuery(0);
const RHO = 1.225;
const lerp = (lut: readonly (readonly [number, number])[], x: number) => {
  if (x <= lut[0][0]) return lut[0][1];
  for (let i = 1; i < lut.length; i++) {
    if (x <= lut[i][0]) return lut[i - 1][1] + ((lut[i][1] - lut[i - 1][1]) * (x - lut[i - 1][0])) / (lut[i][0] - lut[i - 1][0]);
  }
  return lut[lut.length - 1][1];
};

const C = COPA_MONTANA_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's sea-level air (it is written at ρ 1.06) */
const PM = COPA_MONTANA_PROFILE_CAR;
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine drives the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
  const g = C.gearbox.gears;
  check('5800 rpm up-shift under the 6000 rpm limiter [spec AUTO_SHIFTER UP, LIMITER]', g.upshift_rpm === 5800 && LIMITER === 6000, `${g.upshift_rpm} / ${LIMITER} rpm`);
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
  check('the weight split the data gives (50.6 % of the body front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The floor plane (the splitter's and the diffuser's ground-height datum) off the ground at static ride
  const aero = C.aero as unknown as { front_target_height: number; rear_target_height: number };
  check('the floor rides where the data sets it (within 2 mm)', Math.abs(t.aeroHeightFront - aero.front_target_height) < 0.002 && Math.abs(t.aeroHeightRear - aero.rear_target_height) < 0.002,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm (data ${fmt(aero.front_target_height * 1000, 1)} / ${fmt(aero.rear_target_height * 1000, 1)})`);
}

console.log('\n== Progressive springs');
{
  // The data's springs stiffen with their own compression: F = (SPRING_RATE + PROGRESSIVE_SPRING_RATE·x)·x, x = d + rod
  const k = 54_000;
  const p = 256_000;
  const rod = 0.02;
  const load = 2900;
  const s = modCornerStops({ staticLoadN: load, springRate: k, rodLength: rod, progressiveRate: p, packerRange: 0.075, bumpStopUp: 0.06, bumpStopDn: 0.04 });
  const x = s.staticOffsetM + rod;
  check("static ride solves the data's progressive spring law", Math.abs((k + p * x) * x - load) < 0.5, `x ${fmt(x * 1000, 2)} mm carries ${fmt((k + p * x) * x, 1)} N of ${load}`);
  const lin = modCornerStops({ staticLoadN: load, springRate: k, rodLength: rod, packerRange: 0.075, bumpStopUp: 0.06, bumpStopDn: 0.04 });
  check('without the progressive rate the old linear solution is unchanged', Math.abs(lin.staticOffsetM - (load / k - rod)) < 1e-12, `${fmt(lin.staticOffsetM * 1000, 3)} mm`);
}

console.log('\n== Suspension geometry');
{
  const D = 180 / Math.PI;
  for (const front of [true, false]) {
    const spec = front ? C.suspensions.front : C.suspensions.rear;
    const hp = buildDoubleWishboneHardpoints(spec.hardpoints!, front, spec.actuation);
    const halfTrack = 0.5 * (front ? C.chassis.trackWidthFront : C.chassis.trackWidthRear);
    const at = (z: number) => solveCornerKinematics3D(hp, z, 0, true, front ? DRY.front.radius : RR);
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
  // The plan's CL·A 1.62 m² and CD·A 1.19 m² are what the car measures: the splitter, the dive planes, the wing and
  // the diffuser with their ride-height tables, and the body's drag
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  for (const kmh of [120, 200]) {
    const m = at(kmh);
    check(`at ${kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch, its window moved up to 4500 rpm in first
  const sim = createCopaMontanaSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  let minRpm = Infinity;
  for (let t = 0; t < 70; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    if (t > 0.1 && t < 1.5) minRpm = Math.min(minRpm, sim.telemetry.rpm);
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  // 1280 kg on ≈ 239 kW at the wheels through a 550 Nm clutch, on slicks at 30 °C
  check('0-100 km/h 4.0–5.0 s flat out, the engine kept off its idle', t100 > 4.0 && t100 < 5.0 && minRpm > C.engine.idleRpm, `${fmt(t100)} s, 0-200 ${fmt(t200)} s, at least ${fmt(minRpm, 0)} rpm`);
  // Top speed against the power the car has and its drag at the pad's sea-level air
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 5);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs power and drag ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createCopaMontanaSim(pad);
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
        slip = Math.max(slip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI);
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
  // The car's ABS stops are the AI's (its table at the presets' levels), the stops the braking line is planned for:
  // the player's semi-pro ABS is a driver aid on a car without factory ABS, checked against a skilled driver below
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 200);
  // 79 % of the torque on the fronts: a full pedal with no ABS locks the fronts first and the car goes straight on
  check("200→0 km/h with the ABS (the AI's): 130–148 m, straight (body slip under 3°)", abs200.dist > 130 && abs200.dist < 148 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, wheels locked to ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of slip)`);
  check('without the ABS a locked stop stays straight', raw.slip < 3, `${fmt(raw.slip, 1)}°`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer. On
  // warm slicks the 2221 Nm brakes can't lock a wheel, so neither driver reaches the tyres' limit and the aid costs
  // next to nothing here; cold, where a full pedal locks the fronts, it costs its share
  const aid = absAgainstThreshold(() => createCopaMontanaSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed)');
{
  const table = GGV_TABLES['copa-montana'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createCopaMontanaSim(pad), v, 12).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds the car reaches
  const reach = table.speedsMs.filter((s) => s <= PM.vMaxMs);
  const over = reach.map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 91–101 % of the grip the car has up to its top speed', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log('\n== Step steer (flat, half its grip, no aids)');
{
  // The yaw inertia from the body's outer box (the data's box is the size of a much smaller car): the yaw rate answers
  // the wheel about as the M6's does
  const make = () => createCopaMontanaSim(pad);
  for (const [kmh, maxOver] of [[110, 15], [200, 45]] as const) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`${kmh} km/h: yaw rate within 0.07–0.2 s, overshoot under ${maxOver} %`, !st.spun && st.responseTimeS > 0.07 && st.responseTimeS < 0.2 && st.overshootPct < maxOver,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %`);
  }
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  const pads = [0, 200, 400, 700].map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check('the pads grip as brake_temp.lut gives (57 % cold, full at 400 °C, 85 % at 700)', Math.abs(pads[0] - 0.571) < 0.01 && Math.abs(pads[2] - 1) < 0.01 && Math.abs(pads[3] - 0.854) < 0.01,
    pads.map((v) => fmt(v)).join(' / '));
  const E = COPA_MONTANA_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createCopaMontanaSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * COPA_MONTANA_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createCopaMontanaSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Third to second at 120 km/h. The data's down-change takes 150 ms with a 30 % blip and the clutch home by 230 ms
  // [spec CHANGE_DN_TIME, AUTOBLIP, DOWNSHIFT_PROFILE]
  const d = measureDownshift((t) => createCopaMontanaSim(t), 120, 3, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/copa-montana/model/copa-montana.glb';
  if (!hasFile(glb)) {
    noteSkip('Copa Montana ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as
      | { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: { node: string; rpm: number }[] }; mirrors?: unknown[]; extFx?: { animatedNodes?: unknown[] } }
      | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii the physics' (2.669 m, 0.325 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - DRY.front.radius) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    // The dash's 60-segment rev bar and its five shift LEDs, and the three mirrors
    const leds = extras?.revLeds?.leds ?? [];
    const bar = leds.filter((l) => l.node.startsWith('RPM_')).length;
    const shift = leds.filter((l) => l.node.startsWith('GEO_Dash_LEDs_')).map((l) => l.rpm);
    check('its 60-segment rev bar, its five shift LEDs and its three mirrors', bar === 60 && shift.join() === '4900,5100,5300,5550,5800' && ['MIRROR_0', 'MIRROR_1', 'MIRROR_2'].every((n) => byName.has(n)) && (extras?.mirrors?.length ?? 0) === 3,
      `${bar} segments, LEDs at ${shift.join(' / ')} rpm`);
    // The wiper's and pedals' clips move nodes the extension manifest names, as the loader looks them up (by name)
    const animated = extras?.extFx?.animatedNodes ?? [];
    check('its animated wiper and pedals are named nodes of the model', animated.length === 4 && animated.every((n) => typeof n === 'string' && byName.has(n)), animated.join(', '));
    const skins = anyCarById('copa-montana')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/copa-montana/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('23 liveries, every file present', skins.length === 23 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `${skins.length} liveries`);
  }
}

console.log('\n== Autopilot round Rwanda against the GT cars');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('Copa Montana Rwanda laps', glb);
  } else {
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
        maxSlip = Math.max(maxSlip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const copa = lap(createCopaMontanaSim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    const p934 = lap(createPorsche934RsrSim(track, root));
    // Less grip, downforce and power than a GT3: slower than both, and quicker than the 934 on its bias-ply-era slicks
    check('a flying lap completes, slower than the GT3s and quicker than the 934, CG within 0.5 m of the edge and its kerb room',
      copa.done && copa.lapS > Math.max(m6.lapS, amg.lapS) && copa.lapS < p934.lapS && Math.max(copa.beyond[1], copa.beyond[2]) <= 0.5 && copa.beyond[0] <= 1 && copa.maxSlip < 10,
      `best ${fmt(copa.lapS, 2)} s (M6 ${fmt(m6.lapS, 2)}, AMG ${fmt(amg.lapS, 2)}, 934 ${fmt(p934.lapS, 2)}), top ${fmt(copa.top, 0)} km/h (${fmt(m6.top, 0)}, ${fmt(amg.top, 0)}, ${fmt(p934.top, 0)}), CG ${fmt(Math.max(0, copa.beyond[1], copa.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(copa.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Chevrolet Copa Montana checks passed.');
process.exit(failures.length ? 1 : 0);
