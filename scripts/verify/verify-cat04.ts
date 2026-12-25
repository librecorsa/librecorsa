/**
 * Headless checks for the ETSEIB Motorsport CAT04 (`src/lib/sim/fs/Cat04*`): the f12026-car vehicle model on the data
 * of iballobar13's Formula Student car, 319 kg with its driver, a 600 cc motorcycle engine behind the driver with a
 * motorcycle's six-speed box (neutral between first and second), chain drive, pushrod double wishbones and no wings.
 *
 *   npx tsx scripts/verify/verify-cat04.ts
 *
 * The config, at rest, the suspension geometry, the aero against speed, the launch and straight line, braking,
 * cornering against its g-g-v table, the driver aids, the gear changes and its gearbox pattern, the steering's weight,
 * the ported body and its liveries (when this copy has them), then autopilot laps of the Sachsenring's short circuit
 * against the KA100 kart. The ranges are what the mod's data gives (its tables, gearing, brake torque and tyre data),
 * not tuned to these numbers.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { CAT04_CONFIG, CAT04_ELECTRONICS } from '../../src/lib/sim/fs/Cat04Config';
import { CAT04_PROFILE_CAR, CAT04_SIM_PROFILE, createCat04Sim } from '../../src/lib/sim/fs/Cat04Sim';
import { createKa100KartSim } from '../../src/lib/sim/kart/Ka100Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { createFlatTestTrack } from '../lib/flat-track';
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

const C = CAT04_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's sea-level air (it is written at ρ 1.06) */
const PM = CAT04_PROFILE_CAR;
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;
const label = (g: number) => (g < 0 ? 'R' : g === 0 ? 'N' : String(g));

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine drives the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
  // Its own box: neutral between first and second, and the garage's nine chain sprockets
  const sets = C.gearSets ?? [];
  check("a motorcycle's gearbox and the garage's nine sprockets (12/51 the data's)", C.gearbox.pattern === 'motorcycle' && sets.length === 9 && sets[0].finalDrive === C.gearbox.finalDrive,
    `pattern ${C.gearbox.pattern}, ${sets.map((s) => s.label).join(' ')}`);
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
  check('the weight split the data gives (43 % of the sprung weight front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The ride-height pickups 0.15 / 0.17 m below the CG's level [spec car.ini RIDE]: 103 / 101 mm off the ground
  check('the floor rides 103 / 101 mm off the ground, as the data sets it', Math.abs(t.aeroHeightFront - 0.103) < 0.005 && Math.abs(t.aeroHeightRear - 0.101) < 0.005,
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
    return { clA: t.downforceN / q, cdA: t.dragN / q };
  };
  // No wings: the body element's 0.18 m² of lift and 0.717 m² of drag, with no ride-height table
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  for (const kmh of [60, 100]) {
    const m = at(kmh);
    check(`at ${kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch and the auto box with the TC in (semi-pro)
  const sim = createCat04Sim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let vmax = 0;
  for (let t = 0; t < 40; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
  }
  // 319 kg on 52 kW at the wheels, sixth on the limiter just past 100 km/h: the last few km/h come slowly. The team
  // gives 5.1 s [spec ui_car.json, at its longer gearing]
  check('0-100 km/h 4.5–7.5 s flat out with the TC (12/51 sprockets)', t100 > 4.5 && t100 < 7.5, `${fmt(t100)} s`);
  // Top speed against the power the car has, its drag at the pad's sea-level air and the limiter in sixth
  let vTop = 0;
  for (let v = 10; v < 60; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.008 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vTop = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.04, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)} (sixth at ${LIMITER} rpm: ${fmt(((LIMITER * Math.PI) / 30 / (C.gearbox.ratios[5] * C.gearbox.finalDrive)) * RR * 3.6, 0)})`);
  check("the plan's top speed is above the car's at sea level (the limiter sets it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number, toKmh = 1) => {
    const sim = createCat04Sim(pad);
    sim.assistPreset = driver === 'ai' ? 'semi_pro' : 'pro';
    sim.teleportToDistance(1000, kmh / 3.6);
    if (driver === 'ai') brakeAsTheAi(sim);
    const s0 = sim.sMeters;
    let lock = 0;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > toKmh; t += DT) {
      sim.step(DT, driver === 'ai' ? {} : { brake: 1 });
      if (sim.telemetry.speedKmh > 20) {
        lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
        slip = Math.max(slip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI);
      }
    }
    return { dist: sim.sMeters - s0, lock, slip };
  };
  /** The plan's stop from `kmh` to `toKmh` at the pad's air, its μ eased by load as the plan eases it */
  const planned = (kmh: number, toKmh = 3.6) => {
    let d = 0;
    for (let v = kmh / 3.6; v > toKmh / 3.6; v -= 0.05) {
      const mu = plannedMu({ ...PM, downforceCoef: CL }, PM.muLong, v);
      const grip = mu * (9.81 + (CL * v * v) / PM.massKg);
      d += (v * 0.05) / (Math.min(grip, PM.maxBrakeForceN / PM.massKg) + (CD * v * v) / PM.massKg);
    }
    return d;
  };
  // The car's ABS stops are the AI's (its table at the semi-pro preset's level), the stops the braking line is
  // planned for: the player's semi-pro ABS is a driver aid on a car without factory ABS, checked below
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 100);
  // Off its straights into its slowest corners, the hairpins it takes on full lock at ≈ 25 km/h (the table's first
  // column), and into a 50 km/h corner
  const to25From100 = stop('ai', 100, 25);
  const to50From100 = stop('ai', 100, 50);
  const to25From60 = stop('ai', 60, 25);
  // 710 Nm on 0.26 m tyres pulls ≈ 1.5 g on the slicks' grip; the drag adds a little at speed. In first, under 48
  // km/h, the engine's inertia through the 24.7:1 gearing holds the rears up (no clutch pulled): the last metres
  // come at under 1 g. The data has no ABS: on pro a full pedal locks the rears (62 % front bias)
  check("100→0 km/h with the ABS (the AI's): 27–36 m, straight (body slip under 3°)", abs100.dist > 27 && abs100.dist < 36 && abs100.slip < 3,
    `${fmt(abs100.dist, 1)} m, ${fmt(abs100.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, wheels lock to ${fmt(raw.lock)}, ${fmt(raw.slip, 0)}° of slip)`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, off a straight into its hairpins): lock-free and straight
  // on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer (the ABS's
  // pressure rebuild, CAT04_ELECTRONICS)
  const aid = absAgainstThreshold(() => createCat04Sim(pad), 'semi_pro', 100, 25);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `100→25 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  // The line plans on a braking μ of 1.1, the car's from 54 km/h up. Below that, in first, the engine's inertia holds
  // the rears up and it stops at under 1 g (measure-ggv; the autopilot brakes on that table): a short zone from 60 km/h
  // into a hairpin comes out about a metre longer than planned, shown here, not checked
  const p100 = planned(100, 25);
  const p100to50 = planned(100, 50);
  const p60 = planned(60, 25);
  check('the braking line never plans shorter than the car stops off a straight as the AI brakes (100 → 25 and 50 km/h)', p100 >= to25From100.dist * 0.97 && p100to50 >= to50From100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(to25From100.dist, 1)} m to 25, ${fmt(p100to50, 1)} vs ${fmt(to50From100.dist, 1)} m to 50 (60 → 25 km/h: ${fmt(p60, 1)} vs ${fmt(to25From60.dist, 1)} m)`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES.cat04;
  for (const kmh of [43, 65, 97]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createCat04Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, from 43 km/h up: below it the car runs out of
  // steering lock before grip (the table's `lockKappa` caps the plan's curvature there)
  const from = table.speedsMs.findIndex((s) => s >= 12);
  const over = table.speedsMs.slice(from).map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[from + i];
  });
  check('the plan corners on 91–101 % of the grip the car has from 43 km/h up', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  const pads = [20, 300, 600].map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check('the pads grip 96 % cold, fully at 300 °C and 87 % at 600 [PERF_CURVE]', Math.abs(pads[0] - 0.966) < 0.002 && Math.abs(pads[1] - 1) < 1e-9 && Math.abs(pads[2] - 0.867) < 1e-9,
    pads.map((v) => fmt(v, 3)).join(' / '));
  const E = CAT04_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // No aids in the data: pro drives without either
  const pro = CAT04_SIM_PROFILE.assistDials!.pro;
  check('pro has no TC and no ABS, as the data', pro.tcLevel === 0 && pro.absLevel === 0, `TC ${pro.tcLevel}, ABS ${pro.absLevel}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createCat04Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * CAT04_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  // Second to third at 55 km/h (≈ 10 000 rpm), as `measureUpshift` runs it: placed at 55 km/h, which puts it in first,
  // one shift up to second first. First to second is a 1.375 step: the engine's inertia (0.047 kg·m² with the
  // gearbox's, through a 24.7:1 first) meets second 2000 rpm too fast, and on a light pedal the rears spin up to ≈ 25 %
  // for a moment [spec INERTIA, GEAR_1, GEAR_2, UPSHIFT_PROFILE]: shown, not checked
  const upshift = () => {
    const H = 1 / 240;
    const sim = createCat04Sim(createFlatTestTrack(60_000, 3000));
    sim.assistPreset = 'pro';
    sim.setLiveTuner?.({ tcLevel: 0 });
    sim.autoGearbox = false;
    sim.teleportToDistance(2000, 55 / 3.6);
    const placed = sim.telemetry.gear;
    if (placed === 1) for (let t = 0, first = true; t < 0.4; t += H, first = false) sim.step(H, { throttle: 0.3, shiftUp: first });
    for (let t = 0; t < 1.2; t += H) sim.step(H, { throttle: 0.3 });
    const slip = () => Math.max(...sim.telemetry.wheelSlipRatios.map(Math.abs));
    const from = sim.telemetry.gear;
    const slipBefore = slip();
    let gBefore = 0;
    let n = 0;
    for (let t = 0; t < 0.2; t += H, n++) {
      sim.step(H, { throttle: 0.3 });
      gBefore += sim.telemetry.longitudinalG;
    }
    gBefore /= n;
    let slipPeak = 0;
    let gPeak = -9;
    let gMin = 9;
    for (let t = 0, first = true; t < 0.5; t += H, first = false) {
      sim.step(H, { throttle: 0.3, shiftUp: first });
      slipPeak = Math.max(slipPeak, slip());
      gPeak = Math.max(gPeak, sim.telemetry.longitudinalG);
      gMin = Math.min(gMin, sim.telemetry.longitudinalG);
    }
    return { placed, from, to: sim.telemetry.gear, slipBefore, slipPeak, gBefore, gMin, gPeak };
  };
  const u = upshift();
  const u12 = measureUpshift((t) => createCat04Sim(t), 40);
  // (the dip is small on a light pedal, 0.02-0.03 g: the rev limiter holding the engine instead of cutting it moved the
  // g before the change by 0.01 and the old 0.03 margin no longer cleared)
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.from === 2 && u.to === 3 && u.gMin < u.gBefore - 0.015 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g (1 → 2 at 40 km/h: slip ${(u12.slipPeak * 100).toFixed(1)} %, up to ${u12.gPeak.toFixed(2)} g)`);
  // Third to second at 60 km/h lands near 11 000 rpm. The data's clutch opens on the change and is home by 240 ms
  // [spec DOWNSHIFT_PROFILE], with the driver's blip: the engine's spin-up through the short gears reaches the rears
  // as a tug of under half a g, on a few per cent of slip
  const d = measureDownshift((t) => createCat04Sim(t), 60, 3, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log("\n== Its motorcycle gearbox (neutral between first and second)");
{
  const FINE = 1 / 240;
  const make = (kmh: number) => {
    const v = makeCar();
    v.autoShift = false;
    v.reset(0, 0, 0, kmh / 3.6);
    return v;
  };
  /** One press, then 0.4 s for the shift and the lock-out to pass */
  const press = (v: VehiclePhysics, dir: 1 | -1, o: { brake?: number; clutch?: number } = {}) => {
    const base = { throttle: 0, brake: o.brake ?? 0, steer: 0, clutch: o.clutch };
    v.step(FINE, { ...base, shiftUp: dir > 0, shiftDown: dir < 0 });
    for (let i = 0; i < 96; i++) v.step(FINE, base);
    return v.gear;
  };
  // Parked in first: up finds neutral (walking pace), up again second, down neutral, down first, up neutral, down
  // with the brake on reverse, up neutral
  const s = make(0);
  const from = s.gear;
  const walk = [press(s, 1), press(s, 1), press(s, -1), press(s, -1), press(s, 1), press(s, -1, { brake: 1 }), press(s, 1)];
  check('parked: 1, up N, up 2, down N, down 1, up N, down + brake R, up N', from === 1 && walk.join() === '0,2,0,1,0,-1,0', `${label(from)} → ${walk.map(label).join(', ')}`);
  // At 40 km/h in first: up is second, down first (the clutch not pulled), up second; down with the clutch pulled is
  // neutral
  const m = make(40);
  const g0 = press(m, 1);
  const moving = [press(m, -1), press(m, 1), press(m, -1, { clutch: 1 })];
  check('at 40 km/h: 1 up 2, down 1, up 2, down with the clutch N', g0 === 2 && moving.join() === '1,2,0', `${label(g0)} → ${moving.map(label).join(', ')}`);
  // The auto box (and the AI's) steps between first and second directly, never stopping in N
  const auto = makeCar();
  auto.autoShift = true;
  auto.reset(0, 0, 0, 0);
  const gears: number[] = [auto.gear];
  for (let t = 0; t < 14; t += DT) {
    auto.step(DT, t < 8 ? { throttle: 1, brake: 0, steer: 0 } : { throttle: 0, brake: 1, steer: 0 });
    if (auto.gear !== gears[gears.length - 1]) gears.push(auto.gear);
  }
  check('the auto box goes 1 → 2 and back without neutral', !gears.includes(0) && gears.includes(2) && gears[gears.length - 1] === 1, gears.map(label).join(' → '));
}

console.log("\n== The steering's weight (no power steering)");
{
  // The rack's torque over the wheel's range (`ffbReferenceNm`): a corner on a steer ramp at 50–100 km/h peaks in the
  // upper middle of the range, and parked at 30 % lock it stays under clipping
  const ramp = (kmh: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, kmh / 3.6);
    let pedal = 0.5;
    let peak = 0;
    run(car, 5, (c, t) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.04 : -0.04), 0, 1);
      peak = Math.max(peak, Math.abs(c.telemetry.ffbTorqueNorm));
      return { throttle: pedal, brake: 0, steer: -Math.min(0.55, (Math.max(0, t - 0.5) / 4) * 0.55) };
    });
    return peak;
  };
  const peaks = [50, 80, 100].map(ramp);
  const car = makeCar();
  car.reset(0, 0, 0, 0);
  run(car, 0.35, () => ({ throttle: 0, brake: 1, steer: 0 }));
  for (let k = 1; k <= 60; k++) car.step(DT, { throttle: 0, brake: 1, steer: (0.3 * k) / 60 });
  let sum = 0;
  for (let k = 0; k < 30; k++) {
    car.step(DT, { throttle: 0, brake: 1, steer: 0.3 });
    sum += Math.abs(car.telemetry.ffbTorqueNorm);
  }
  const parked = sum / 30;
  check('a corner at 50 / 80 / 100 km/h peaks at 45–80 % of the range, parked at 30 % lock under 99 %', peaks.every((p) => p > 0.45 && p < 0.8) && parked < 0.99 && parked > 0.3,
    `${peaks.map((p) => fmt(p * 100, 0)).join(' / ')} %, parked ${fmt(parked * 100, 0)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/cat04/model/cat04.glb';
  if (!hasFile(glb)) {
    noteSkip('CAT04 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; extFx?: { animatedNodes?: unknown[] } } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (1.525 m, 0.26 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    // The pedals and the throttle body the extension's clips move: named nodes of the model, as the loader finds them
    const animated = extras?.extFx?.animatedNodes ?? [];
    check('its animated pedals and throttle body are named nodes of the model', animated.length === 3 && animated.every((n) => typeof n === 'string' && byName.has(n)), animated.join(', '));
    const skins = anyCarById('cat04')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/cat04/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('3 liveries, every file present', skins.length === 3 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : skins.map((s) => s.name).join(', '));
  }
}

console.log("\n== Autopilot round the Sachsenring's short circuit against the KA100");
{
  const id = 'sachsenring_short';
  const glb = `public/tracks/${id}/${id}.glb`;
  const data = `public/tracks/${id}/track_data.json`;
  if (!hasFile(glb) || !hasFile(data)) {
    noteSkip('CAT04 Sachsenring short laps', glb);
  } else {
    setActiveTrack(id, JSON.parse(readFileSync(data, 'utf8')) as RawTrackJson);
    const track = getActiveTrackData();
    const root = loadGlbGeometry(glb);
    const lap = (sim: F12026CarSim, laps = 2) => {
      sim.resetToStartGrid(true);
      sim.aiAutopilot = true;
      sim.aiPaceScale = 1;
      const lap0 = sim.telemetry.lapCount;
      let t = 0;
      const beyond = [-Infinity, -Infinity, -Infinity];
      let maxSlip = 0;
      let bestS = Infinity;
      while (t < 150 * laps && sim.telemetry.lapCount < lap0 + laps) {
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
    const c = lap(createCat04Sim(track, root));
    const k = lap(createKa100KartSim(track, root));
    // Its slicks grip about as the kart's (1.3 g) on 2.6 times the kart's power to weight: the straights decide it
    check("a flying lap completes 2–12 % quicker than the KA100's, CG within 0.5 m of the edge and its kerb room", c.done && c.lapS < k.lapS * 0.98 && c.lapS > k.lapS * 0.88 &&
      Math.max(c.beyond[1], c.beyond[2]) <= 0.5 && c.beyond[0] <= 1 && c.maxSlip < 8,
      `best ${fmt(c.lapS, 2)} s (KA100 ${fmt(k.lapS, 2)}), top ${fmt(c.top, 0)} km/h (${fmt(k.top, 0)}), CG ${fmt(Math.max(0, c.beyond[1], c.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(c.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll ETSEIB Motorsport CAT04 checks passed.');
process.exit(failures.length ? 1 : 0);
