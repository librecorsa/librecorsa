/**
 * Headless checks for the McLaren MP4-13 (`src/lib/sim/formula/McLarenMp413*`): the f12026-car vehicle model on the
 * data of Virtua Simulazioni's 1998 Formula One car, 600 kg with its driver, a 3.0 L V10 to 17 000 rpm behind the driver,
 * a six-speed sequential box, a ramp differential, grooved tyres and no driver aids.
 *
 *   npx tsx scripts/verify/verify-mclaren-mp4-13.ts
 *
 * The config, at rest, the suspension geometry, the aero against speed, the launch and straight line, braking,
 * cornering against its g-g-v table, the driver aids, the gear changes, the steering's weight, the ported body and its
 * liveries (when this copy has them), then autopilot laps of the Red Bull Ring against the F1 2007. The ranges are what
 * the mod's data gives (its tables, gearing, brake torque and tyre data), not tuned to these numbers. Judged on parity
 * only: no published figure of the real car's is checked here.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { MCLAREN_MP4_13_CONFIG, MCLAREN_MP4_13_ELECTRONICS } from '../../src/lib/sim/formula/McLarenMp413Config';
import { MCLAREN_MP4_13_PROFILE_CAR, MCLAREN_MP4_13_SIM_PROFILE, createMcLarenMp413Sim } from '../../src/lib/sim/formula/McLarenMp413Sim';
import { createF12007Sim } from '../../src/lib/sim/f1-2007/F12007Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { createFlatTestTrack } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi, warmTyres } from '../lib/skilled-driver';
import { steadyRamp } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { DEFAULT_CHASSIS_SETUP } from '../../src/lib/sim/car-setup';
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

const C = MCLAREN_MP4_13_CONFIG as unknown as CarPhysicsConfig;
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
const PM = MCLAREN_MP4_13_PROFILE_CAR;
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
  // A sequential box and the garage's three final drives, 12/64 the data's [spec setup.ini FINAL_GEAR_RATIO]
  const sets = C.gearSets ?? [];
  check("a sequential box and the garage's three final drives (12/64 the data's)", C.gearbox.pattern === undefined && sets.length === 3 && sets[0].finalDrive === C.gearbox.finalDrive,
    `${sets.map((s) => `${s.label} ${s.finalDrive}`).join(', ')}`);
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
  // The floor plane midway between the data's ride-height pickups [spec car.ini RIDE]: 50 / 60 mm off the ground
  check('the floor plane rides 50 / 60 mm off the ground, as the data sets it', Math.abs(t.aeroHeightFront - 0.05) < 0.005 && Math.abs(t.aeroHeightRear - 0.06) < 0.005,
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

console.log('\n== Aero against speed (flat, held speed, wings on 18 / 18)');
{
  const at = (kmh: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, kmh / 3.6);
    let pedal = 0.5;
    let n = 0;
    let df = 0;
    let dr = 0;
    run(car, 6, (c, t) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.01 : -0.01), 0, 1);
      if (t > 4) {
        df += c.telemetry.downforceN;
        dr += c.telemetry.dragN;
        n++;
      }
      return { throttle: pedal, brake: 0, steer: 0 };
    });
    const q = 0.5 * RHO * (kmh / 3.6) ** 2;
    return { clA: df / n / q, cdA: dr / n / q };
  };
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  const m = [100, 200, 300].map(at);
  // The floors work in ground effect: as the car squats with speed its downforce grows. The plan states it at the top
  // of its range, where the corners that decide a lap are taken, and the drag holds within a few per cent throughout
  check(`CL·A rises with speed (the floors nearer the road), the plan's ${fmt(planClA)} m² within 5 % of it at 300 km/h`, m[0].clA < m[1].clA && m[1].clA < m[2].clA && Math.abs(m[2].clA / planClA - 1) < 0.05,
    m.map((x, i) => `${[100, 200, 300][i]}: ${fmt(x.clA, 3)}`).join(', ') + ' m²');
  check(`CD·A within 5 % of the plan's (${fmt(planCdA, 3)} m²) at 100 / 200 / 300 km/h`, m.every((x) => Math.abs(x.cdA / planCdA - 1) < 0.05), m.map((x) => fmt(x.cdA, 3)).join(' / ') + ' m²');
}

console.log('\n== Launch and straight line through the adapter');
{
  // The game applies the garage's setup at a session's start: the data's own toe sits under its offsets
  const own = createMcLarenMp413Sim(pad);
  own.applyChassisSetup(DEFAULT_CHASSIS_SETUP);
  const deg = (rad: number) => (rad * 180) / Math.PI;
  const toe = own.vehicle.staticToeRad;
  check("the data's TOE_OUT: 0.07° toe-out front, 0.1° toe-in rear", Math.abs(deg(toe.front) + 0.07) < 1e-9 && Math.abs(deg(toe.rear) - 0.1) < 1e-9,
    `${fmt(deg(toe.front), 2)}° / ${fmt(deg(toe.rear), 2)}° (+ = toe-in)`);
}
{
  // Flat out from rest on the auto clutch and the auto box with the TC in (semi-pro)
  const sim = createMcLarenMp413Sim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  for (let t = 0; t < 45; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  // 600 kg on ≈ 400 kW at the wheels: the rears' grip, not the power, holds it to 160 km/h on a light TC
  check('0-100 km/h 2.8–4.0 s and 0-200 km/h 5.5–8.0 s flat out with the TC', t100 > 2.8 && t100 < 4 && t200 > 5.5 && t200 < 8, `${fmt(t100)} s, ${fmt(t200)} s`);
  // Top speed against the power the car has, its drag at the pad's sea-level air and the limiter in sixth
  let vTop = 0;
  for (let v = 30; v < 110; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.013 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vTop = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.04, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)} (sixth at ${LIMITER} rpm: ${fmt(((LIMITER * Math.PI) / 30 / (C.gearbox.ratios[5] * C.gearbox.finalDrive)) * RR * 3.6, 0)})`);
  check("the plan's top speed is above the car's at sea level (drag sets it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number, toKmh = 1) => {
    const sim = createMcLarenMp413Sim(pad);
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
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 100);
  const to80From300 = stop('ai', 300, 80);
  const to100From200 = stop('ai', 200, 100);
  // 2 × 3600 Nm on 0.3275 m tyres is ≈ 3.7 g of brake on 600 kg, so the grooved tyres' grip, 1.56-1.91 g to 126 km/h,
  // is the limit there (100 → 0 km/h in 21-26 m), the downforce and drag raising it to ≈ 4 g at 300. The data has no ABS:
  // on pro a full pedal locks the fronts (55 % front bias on 43 % of the weight)
  check("100→0 km/h with the ABS (the AI's): 21–26 m, straight (body slip under 3°)", abs100.dist > 21 && abs100.dist < 26 && abs100.slip < 3,
    `${fmt(abs100.dist, 1)} m, ${fmt(abs100.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, wheels lock to ${fmt(raw.lock)}, ${fmt(raw.slip, 0)}° of slip)`);
  // The aid as verify-assist-pace.ts measures it (lock-free and straight on a full pedal, at most the design's 10 %
  // longer), never shorter than the best a driver stops without it. This tyre data has no falloff past the peak, so a
  // locked full pedal stops the car shorter than a threshold braker, who gives up one axle's braking to keep the other
  // from locking: the best unassisted stop is the shorter of the two, found to about 1 % by the threshold search
  const aid = absAgainstThreshold(() => createMcLarenMp413Sim(pad), 'semi_pro', 200, 80);
  const locked = (() => {
    const sim = createMcLarenMp413Sim(pad);
    sim.assistPreset = 'pro';
    sim.setLiveTuner({ tcLevel: 0, absLevel: 0 });
    sim.teleportToDistance(1500, 200 / 3.6);
    warmTyres(sim);
    let cruise = 0.4;
    for (let t = 0; t < 0.25; t += DT) {
      cruise = THREE.MathUtils.clamp(cruise + (200 / 3.6 - sim.vxMs) * 0.5 * DT, 0, 1);
      sim.step(DT, { throttle: cruise, brake: 0, analogSteer: 0, steerRim: true });
    }
    const s0 = sim.sMeters;
    for (let t = 0; t < 15 && sim.telemetry.speedKmh > 80; t += DT) sim.step(DT, { throttle: 0, brake: 1, analogSteer: 0, steerRim: true });
    return sim.sMeters - s0;
  })();
  const ratio = aid.absM / Math.min(aid.thresholdM, locked);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than the best unassisted stop", ratio > 0.98 && ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→80 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold, ${fmt(locked, 1)} m locked (+${fmt((ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p300 = planned(300, 80);
  const p200 = planned(200, 100);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (300 → 80, 200 → 100, 100 → 0 km/h)',
    p300 >= to80From300.dist * 0.97 && p200 >= to100From200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p300, 1)} m planned vs ${fmt(to80From300.dist, 1)} m, ${fmt(p200, 1)} vs ${fmt(to100From200.dist, 1)} m, ${fmt(p100, 1)} vs ${fmt(abs100.dist, 1)} m`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['mclaren-mp4-13'];
  for (const kmh of [90, 162, 270]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createMcLarenMp413Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds
  const over = table.speedsMs.map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 85–101 % of the grip the car has at every speed of the table', over.every((r) => r > 0.85 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log("\n== Fuel and aids from the car's data");
{
  const E = MCLAREN_MP4_13_ELECTRONICS;
  // Both tables on the shared scale from the grooved tyre's peak slips (abs-levels.ts, tc-levels.ts)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the tyre's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // No aids in the data [spec electronics.ini PRESENT 0]: pro drives without either
  const pro = MCLAREN_MP4_13_SIM_PROFILE.assistDials!.pro;
  check('pro has no TC and no ABS, as the data', pro.tcLevel === 0 && pro.absLevel === 0, `TC ${pro.tcLevel}, ABS ${pro.absLevel}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createMcLarenMp413Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * MCLAREN_MP4_13_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  // Third to fourth at 180 km/h on a light pedal (≈ 14 000 rpm): 70 ms of cut with the clutch left in [spec
  // CHANGE_UP_TIME, AUTO_CUTOFF_TIME]; the step to fourth (1.17) meets the engine within 2000 rpm
  const u = measureUpshift((t) => createMcLarenMp413Sim(t), 180);
  check('an up-shift on a light pedal: the drive dips, then comes back without a slide', u.to === u.from + 1 && u.slipPeak < 0.12,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, up to ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 180 km/h on the brakes lands near 14 500 rpm: the data's clutch slips on the change and is home
  // by 140 ms, with the control unit's blip [spec DOWNSHIFT_PROFILE, AUTOBLIP]
  const d = measureDownshift((t) => createMcLarenMp413Sim(t), 180, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log("\n== The steering's weight (no power steering)");
{
  // The rack's torque over the wheel's range (`ffbReferenceNm`): a corner on a steer ramp at 100–200 km/h peaks in the
  // upper middle of the range, and parked at 30 % lock it stays under clipping
  const ramp = (kmh: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, kmh / 3.6);
    let pedal = 0.5;
    let peak = 0;
    run(car, 5, (c, t) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.04 : -0.04), 0, 1);
      peak = Math.max(peak, Math.abs(c.telemetry.ffbTorqueNorm));
      return { throttle: pedal, brake: 0, steer: -Math.min(0.3, (Math.max(0, t - 0.5) / 4) * 0.3) };
    });
    return peak;
  };
  const peaks = [100, 150, 200].map(ramp);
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
  check('a corner at 100 / 150 / 200 km/h peaks at 40–90 % of the range, parked at 30 % lock under 99 %', peaks.every((p) => p > 0.4 && p < 0.9) && parked < 0.99,
    `${peaks.map((p) => fmt(p * 100, 0)).join(' / ')} %, parked ${fmt(parked * 100, 0)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/mclaren-mp4-13/model/mclaren-mp4-13.glb';
  if (!hasFile(glb)) {
    noteSkip('MP4-13 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
      images?: { name?: string; uri?: string }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      // The model's wheels sit 37 mm further apart than the data's 2.985 m wheelbase
      check("wheelbase and tyre radii near the physics' (2.985 m, 0.3275 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.05 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = anyCarById('mclaren-mp4-13')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/mclaren-mp4-13/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('5 liveries, every file present', skins.length === 5 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : skins.map((s) => s.name).join(', '));
    // No tobacco sponsor's livery or texture is shipped
    const tobacco = /west|marlboro|tobacco|cigar/i;
    const named = [...skins.map((s) => `${s.id} ${s.name} ${(s.files ?? []).join(' ')}`), ...(json.images ?? []).map((i) => `${i.name ?? ''} ${i.uri ?? ''}`)].filter((n) => tobacco.test(n));
    check('no livery or texture named after a tobacco sponsor', named.length === 0, named.join(', '));
  }
}

console.log('\n== Autopilot round the Red Bull Ring against the F1 2007');
{
  const id = 'spielberg';
  const glb = `public/tracks/${id}/${id}.glb`;
  const data = `public/tracks/${id}/track_data.json`;
  if (!hasFile(glb) || !hasFile(data)) {
    noteSkip('MP4-13 Red Bull Ring laps', glb);
  } else {
    setActiveTrack(id, JSON.parse(readFileSync(data, 'utf8')) as RawTrackJson);
    const track = getActiveTrackData();
    const root = loadGlbGeometry(glb);
    const lap = (sim: F12026CarSim, laps = 2) => {
      sim.applyChassisSetup(DEFAULT_CHASSIS_SETUP);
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
        // Past the edge beyond the own driver's room (`ownRangeAt`: the asphalt, `aiOwnKerbShare` 0)
        const lat = sim.lateralOffsetM;
        const half = track.getSampleAtDistance(sim.sMeters).width / 2;
        const [lo, hi] = sim.ownRangeAt(sim.sMeters);
        beyond[i] = Math.max(beyond[i], Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
        maxSlip = Math.max(maxSlip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const m = lap(createMcLarenMp413Sim(track, root));
    const f = lap(createF12007Sim(track, root));
    // A third less downforce and three quarters of the drag of the F1 2007's on 85 % of its power to weight. The
    // autopilot brakes into turn 3 down to first, the overrun sliding the grooved rears to 11°, and runs 1.3 m past the
    // asphalt on the way out as it changes up with the wheels spinning (the F1 2007 stays on): these bounds catch a spin
    // or a lost car, not a tidy line
    // 12° and 1.5 m, wider than the FR3.5's 10° and 0.75 m, for the mod's coast torque (120 Nm, COAST_REF): not slack
    check("a flying lap completes 0–5 % slower than the F1 2007's, CG within 1.5 m of the edge, body slip under 12°", m.done && m.lapS > f.lapS && m.lapS < f.lapS * 1.05 &&
      Math.max(m.beyond[0], m.beyond[1], m.beyond[2]) <= 1.5 && m.maxSlip < 12,
      `best ${fmt(m.lapS, 2)} s (F1 2007 ${fmt(f.lapS, 2)}), top ${fmt(m.top, 0)} km/h (${fmt(f.top, 0)}), CG ${fmt(Math.max(0, m.beyond[1], m.beyond[2]), 2)} m past the edge, max body slip ${fmt(m.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll McLaren MP4-13 checks passed.');
process.exit(failures.length ? 1 : 0);
