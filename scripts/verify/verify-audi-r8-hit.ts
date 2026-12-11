/**
 * Headless checks for the Audi R8 Hypercar (`src/lib/sim/proto/AudiR8Hit*`): the f12026-car vehicle model on the data
 * of iballobar13's car, a closed-cockpit hypercar with a 2.1 L single-turbo five behind the driver and a hybrid motor on
 * its seven-speed gearbox, heave springs and packers at both ends, 42 % of its weight on the front and a ride-height
 * aero map with its wings.
 *
 *   npx tsx scripts/verify/verify-audi-r8-hit.ts
 *
 * The config, at rest, the suspension geometry, the aero against speed, the launch and straight line, the hybrid,
 * braking, cornering against its g-g-v table, the driver aids, the gear changes, the ported body and its liveries (when
 * this copy has them), then autopilot laps of Rwanda against the other prototypes. The ranges are what the mod's data
 * gives (its tables, gearing, brake line pressure and tyre data), not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { AUDI_R8_HIT_CONFIG, AUDI_R8_HIT_ELECTRONICS } from '../../src/lib/sim/proto/AudiR8HitConfig';
import { AUDI_R8_HIT_PROFILE_CAR, AUDI_R8_HIT_SIM_PROFILE, createAudiR8HitSim } from '../../src/lib/sim/proto/AudiR8HitSim';
import { createZondaC12rSim } from '../../src/lib/sim/proto/ZondaC12rSim';
import { createMtr496rSim } from '../../src/lib/sim/proto/Mtr496rSim';
import { createLcLmdhSim } from '../../src/lib/sim/proto/LcLmdhSim';
import { createLigierJsp4Sim } from '../../src/lib/sim/proto/LigierJsp4Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { steadyRamp } from '../lib/handling-tests';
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

const C = AUDI_R8_HIT_CONFIG as unknown as CarPhysicsConfig;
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
const PM = AUDI_R8_HIT_PROFILE_CAR;
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;
type Inside = { vehicle: VehiclePhysics };
const telemetryOf = (sim: F12026CarSim) => (sim as unknown as Inside).vehicle.telemetry;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine and the hybrid drive the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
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
  check('the weight split the data gives (42 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The aero map's ride heights at its pickups (aero.ini MAP_0 FRONT_PICKUP / REAR_PICKUP) off the ground, as the
  // data's static ride sets them
  const front0 = C.aero.front_target_height;
  const rear0 = C.aero.rear_target_height;
  check(`the map's pickups ride ${fmt(front0 * 1000, 0)} / ${fmt(rear0 * 1000, 0)} mm off the ground, as the data sets them`, Math.abs(t.aeroHeightFront - front0) < 0.004 && Math.abs(t.aeroHeightRear - rear0) < 0.004,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm`);
}

console.log('\n== Suspension geometry');
{
  const D = 180 / Math.PI;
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
  const all = [120, 160, 200, 250, 300].map((kmh) => ({ kmh, ...at(kmh) }));
  console.log(`      ${all.map((m) => `${m.kmh} km/h CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`).join('\n      ')}`);
  for (const m of all.filter((x) => x.kmh === 160 || x.kmh === 250)) {
    check(`at ${m.kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro), the hybrid on its default Medium map
  const sim = createAudiR8HitSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let t300 = NaN;
  let vmax = 0;
  for (let t = 0; t < 80; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
    if (Number.isNaN(t300) && v >= 300) t300 = t;
  }
  check('0-100 km/h 2.6–3.6 s flat out with the TC (cold tyres)', t100 > 2.6 && t100 < 3.6, `${fmt(t100)} s, 0-200 ${fmt(t200)} s, 0-300 ${fmt(t300)} s`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(vmax, 1)} km/h, ${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== The hybrid: its four maps, push button and battery [ers.ini, ctrl_ers_0–3.ini]');
{
  const ed = C.electricDrive!;
  check('four maps, Medium by default', ed.modes.length === 4 && ed.defaultMode === 2 && ed.modes[2].name === 'MEDIUM OUTPUT', ed.modes.map((m) => m.name).join(' / '));
  /** Flat out on the pad from `kmh` in `mode` for `seconds`, the button held or not: the motor's power and the charge left */
  const drive = (mode: number, kmh: number, seconds: number, button: boolean) => {
    const sim = createAudiR8HitSim(pad);
    sim.assistPreset = 'semi_pro';
    sim.autoGearbox = true;
    sim.setLiveTuner({ driveMode: mode });
    sim.teleportToDistance(1000, kmh / 3.6);
    let kwAt = -1;
    let full = NaN;
    const tel = () => telemetryOf(sim);
    for (let t = 0; t < seconds; t += DT) {
      sim.step(DT, { throttle: 1, manualOverride: button });
      if (t > 1 && kwAt < 0) kwAt = tel().MGUK_POWER / 1000;
      if (Number.isNaN(full) && tel().ERS_CURRENT_CHARGE <= 0.001 * tel().ERS_MAX_CHARGE) full = t;
    }
    return { kw: kwAt, emptyS: full, soc: tel().ERS_CURRENT_CHARGE / tel().ERS_MAX_CHARGE, kmh: sim.telemetry.speedKmh };
  };
  const slow = drive(2, 100, 1.5, false);
  const medium = drive(2, 180, 1.5, false);
  const full = drive(3, 180, 1.5, false);
  const manual = drive(0, 180, 1.5, false);
  const pushed = drive(0, 180, 1.5, true);
  check('Medium: nothing under 140 km/h, ≈ 70 % of the motor above it', Math.abs(slow.kw) < 1 && medium.kw > 0.6 * 200 * 0.7 && medium.kw < 1.1 * 200 * 0.7,
    `${fmt(slow.kw, 1)} kW at ${fmt(slow.kmh, 0)} km/h, ${fmt(medium.kw, 1)} kW at 180+`);
  check('Full gives more than Medium; Manual nothing without the button, all of it with', full.kw > medium.kw * 1.2 && Math.abs(manual.kw) < 1 && pushed.kw > full.kw * 0.95,
    `Full ${fmt(full.kw, 1)}, Manual ${fmt(manual.kw, 1)}, button ${fmt(pushed.kw, 1)} kW`);
  // The button asks for the motor's all: a full battery lasts DISCHARGE_TIME (10 s) at full delivery
  const drain = drive(0, 160, 14, true);
  check('the button empties a full battery in ≈ 10 s [spec DISCHARGE_TIME]', drain.emptyS > 9 && drain.emptyS < 11.5, `${fmt(drain.emptyS, 2)} s, ${fmt(drain.kmh, 0)} km/h at the end`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro (its factory ABS), or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createAudiR8HitSim(pad);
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
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const pro = stop('pro', 200);
  check("200→0 km/h with the ABS (the AI's): 55–85 m, straight (body slip under 3°)", abs200.dist > 55 && abs200.dist < 85 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro on its factory ABS: ${fmt(pro.dist, 1)} m, slip ratio ${fmt(pro.lock)}, ${fmt(pro.slip, 1)}°)`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal. The car has factory ABS, which holds each axle at its own limit: on its 61 % front bias a
  // full pedal keeps the rears at full pressure while the ABS holds the fronts, where the threshold braker has one pedal
  // for both and backs off the rears with the fronts. So it may stop up to 3 % shorter than the threshold braker (the
  // MX-5 GT4's factory ABS does the same, 3-4 % shorter), and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createAudiR8HitSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, from 3 % shorter to 10 % longer than threshold braking", aid.ratio > 0.97 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['audi-r8-hit'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createAudiR8HitSim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds. Where the table sits on the line's lock limit
  // (85 % of the lock's curvature: 1.30 g at 54 km/h, where the tyres hold 1.44 g) the lock, not the plan, sets the
  // corner, so those speeds are left out
  const lockLimited = (s: number, latG: number) => latG >= 0.97 * ((s * s * table.lockKappa * 0.85) / 9.81);
  const tyreSpeeds = table.speedsMs.map((s, i) => i).filter((i) => !lockLimited(table.speedsMs[i], table.latG[i]));
  const over = tyreSpeeds.map((i) => {
    const s = table.speedsMs[i];
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check(`the plan corners on 91–101 % of the grip the car has at every speed its lock doesn't limit (from ${fmt(table.speedsMs[tyreSpeeds[0]] * 3.6, 0)} km/h)`,
    tyreSpeeds.length >= table.speedsMs.length - 1 && over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // The data's front pad curve (brake_temp_F.lut): 75 % at 0 °C, its best from 350 to 450 °C, 80 % at 1500
  const padLut: [number, number][] = [[0, 0.75], [100, 0.8], [350, 1], [450, 1], [900, 0.97], [1100, 0.91], [1500, 0.8], [2000, 0.6]];
  const temps = [0, 100, 400, 900, 1500];
  const pads = temps.map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check("the pads grip on the data's temperature curve", pads.every((v, i) => Math.abs(v - lerp(padLut, temps[i])) < 0.01), temps.map((t, i) => `${t} °C ${fmt(pads[i])}`).join(' / '));
  const E = AUDI_R8_HIT_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 35 % (tc.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.35, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`): the data's flow
  // at the engine's speed (fuel_flow.lut)
  const sim = createAudiR8HitSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += lerp(AUDI_R8_HIT_SIM_PROFILE.fuelFlowCurveKgS!, sim.telemetry.rpm) * sim.telemetry.throttle * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what the data's fuel flow gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createAudiR8HitSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 150 km/h, under the 9500 rpm limiter, the data's auto-blip filling in the engine's spin-up
  // [spec DOWNSHIFT_PROFILE, AUTOBLIP]. The data's change is quick, 40 ms with the clutch home at 35 ms on a 20 % blip,
  // so the engine's spin-up tugs the car ≈ 0.7 g for a moment (the other prototypes' suites hold theirs under 0.25-0.5
  // g); the rears stay under 8 % slip
  const d = measureDownshift((t) => createAudiR8HitSim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.8 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.8,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
  check(`seventh tops out over 340 km/h at the ${LIMITER} rpm limiter`, rpmAt(340 / 3.6, TOP) < LIMITER, `${fmt(rpmAt(340 / 3.6, TOP), 0)} rpm at 340 km/h`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/audi-r8-hit/model/audi-r8-hit.glb';
  if (!hasFile(glb)) {
    noteSkip('R8 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: unknown[] }; mirrors?: unknown[]; extFx?: { animatedNodes?: unknown[] } } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      // The model's tyres are drawn 8-10 mm under the data's 0.355 m radius
      check("wheelbase and tyre radii the physics' (2.65 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.012 && Math.abs(extras.tyreRadius.LR - RR) < 0.012,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)} (${fmt(RF, 3)}), rear ${fmt(extras.tyreRadius.LR, 3)} m (${fmt(RR, 3)})`);
    }
    // The ten shift lights, on the wheel and the dash (digital_instruments.ini LED_0–9), and the two mirrors
    const leds = extras?.revLeds?.leds?.length ?? 0;
    const mirrors = extras?.mirrors?.length ?? 0;
    check('its 10 shift lights and 2 mirrors', leds === 10 && mirrors === 2 && ['MIRROR_0', 'MIRROR_1'].every((n) => byName.has(n)), `${leds} lights, ${mirrors} mirrors`);
    // The extension manifest's clips (reverse light, hybrid paddle, pedals, wipers) move nodes it names, as the loader
    // looks them up (by name)
    const animated = extras?.extFx?.animatedNodes ?? [];
    check('its animated paddle, pedals and wipers are named nodes of the model', animated.length === 6 && animated.every((n) => typeof n === 'string' && byName.has(n)), animated.join(', '));
    // Only the High Downforce kit the physics runs: the Low Drag wing and the duct blanks are left out
    check('only the kit the physics runs: no Low Drag wing, no duct blanks', !byName.has('GEO_LM_REAR_WING') && !json.nodes.some((n) => n.name.startsWith('GEO_DUCTS_B_')), '');
    const skins = anyCarById('audi-r8-hit')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/audi-r8-hit/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('4 liveries, every file present', skins.length === 4 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `${skins.length} liveries`);
  }
}

console.log('\n== Autopilot round Rwanda against the other prototypes');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('R8 Rwanda laps', glb);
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
    const r8 = lap(createAudiR8HitSim(track, root));
    const lmdh = lap(createLcLmdhSim(track, root));
    const zonda = lap(createZondaC12rSim(track, root));
    const mtr = lap(createMtr496rSim(track, root));
    const jsp4 = lap(createLigierJsp4Sim(track, root));
    // Its lap against theirs is printed, not ranged
    check('a flying lap completes, CG within 0.5 m of the edge and its kerb room, body slip under 10°', r8.done &&
      Math.max(r8.beyond[1], r8.beyond[2]) <= 0.5 && r8.beyond[0] <= 1 && r8.maxSlip < 10,
      `best ${fmt(r8.lapS, 2)} s (LC-LMDH ${fmt(lmdh.lapS, 2)}, Zonda ${fmt(zonda.lapS, 2)}, 496R ${fmt(mtr.lapS, 2)}, JS P4 ${fmt(jsp4.lapS, 2)}), top ${fmt(r8.top, 0)} km/h (${fmt(lmdh.top, 0)}, ${fmt(zonda.top, 0)}, ${fmt(mtr.top, 0)}, ${fmt(jsp4.top, 0)}), CG ${fmt(Math.max(0, r8.beyond[1], r8.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(r8.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Audi R8 Hypercar checks passed.');
process.exit(failures.length ? 1 : 0);
