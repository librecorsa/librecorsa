/**
 * Headless checks for the Global Mazda MX-5 Cup (`src/lib/sim/gt3/Mx5Cup*`): the f12026-car vehicle model on the data
 * of PedroW.C's mod, a cup car with a 2.0 L four in the front, a six-speed sequential box, double wishbones on
 * coilovers, no wing and no traction control.
 *
 *   npx tsx scripts/verify/verify-mx5-cup.ts
 *
 * The config against the mod's data (when this machine has it, `REALISM_REF`), at rest, the suspension geometry, the
 * aero against speed, the launch and straight line, braking, cornering against its g-g-v table, the fuel and aids, the
 * gear changes, the ported body and its liveries (when this copy has them), then an autopilot lap of RISE Motordrome's
 * short lap against the MX-5 GT4 and the M6 GT3, with its force feedback. Parity only: no published figure of the car
 * is checked; the ranges are what the mod's data gives, but for the lap's body slip (see there).
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { MX5_CUP_CONFIG, MX5_CUP_ELECTRONICS } from '../../src/lib/sim/gt3/Mx5CupConfig';
import { MX5_CUP_PROFILE_CAR, MX5_CUP_SIM_PROFILE, createMx5CupSim } from '../../src/lib/sim/gt3/Mx5CupSim';
import { createMx5Gt4Sim } from '../../src/lib/sim/gt3/Mx5Gt4Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { CARS } from '../../src/lib/cars/car-registry';
import { createVehicleSim } from '../../src/lib/cars/vehicle-models';
import { VEHICLE_MODEL_IDS } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';
import { steadyRamp } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { modDir, ModData } from '../lib/mod-data';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';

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

const C = MX5_CUP_CONFIG as unknown as CarPhysicsConfig;
const K = MX5_CUP_CONFIG;
const E = MX5_CUP_ELECTRONICS;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
/** The coilovers' motion ratios, solved from the hardpoints in Mx5CupConfig.ts [derived] */
const MOTION_RATIO = { front: 0.9964, rear: 0.983 } as const;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): number {
  let t = 0;
  while (t < seconds) {
    car.step(DT, drive(car, t));
    t += DT;
  }
  return t;
}

const pad = createFlatTestTrack(30_000, 3000);

console.log("\n== Against the mod's data");
{
  const mod = new ModData(modDir('ks_mazda_mx5_cup_pwc'));
  if (!mod.present) {
    console.log("SKIP  the mod's data isn't on this machine (REALISM_REF/mods/ks_mazda_mx5_cup_pwc)");
  } else {
    const wrong: string[] = [];
    let n = 0;
    const eq = (name: string, ours: number, theirs: number, tol = 1e-6) => {
      n++;
      if (!(Number.isFinite(ours) && Number.isFinite(theirs) && Math.abs(ours - theirs) <= tol * Math.max(1, Math.abs(theirs)))) wrong.push(`${name} (ours ${ours}, the data's ${theirs})`);
    };
    const num = (file: string, sec: string, key: string) => mod.num(file, sec, key);
    eq('TOTALMASS', MASS, num('car.ini', 'BASIC', 'TOTALMASS'));
    eq('STEER_RATIO', MX5_CUP_SIM_PROFILE.steerRatio!, num('car.ini', 'CONTROLS', 'STEER_RATIO'));
    eq('WHEELBASE', C.chassis.wheelbase, num('suspensions.ini', 'BASIC', 'WHEELBASE'));
    eq('CG_LOCATION', C.chassis.frontWeightFraction, num('suspensions.ini', 'BASIC', 'CG_LOCATION'));
    eq('MINIMUM (idle)', C.engine.idleRpm, num('engine.ini', 'ENGINE_DATA', 'MINIMUM'));
    eq('LIMITER', LIMITER, num('engine.ini', 'ENGINE_DATA', 'LIMITER'));
    eq('LIMITER_HZ', 1 / C.engine.limiterCutS!, num('engine.ini', 'ENGINE_DATA', 'LIMITER_HZ'));
    eq('ALTITUDE_SENSITIVITY', C.engine.airDensitySensitivity ?? NaN, num('engine.ini', 'ENGINE_DATA', 'ALTITUDE_SENSITIVITY'));
    // Gearing
    C.gearbox.ratios.forEach((r, i) => eq(`GEAR_${i + 1}`, r, num('drivetrain.ini', 'GEARS', `GEAR_${i + 1}`)));
    eq('GEAR_R', C.gearbox.reverse ?? NaN, Math.abs(num('drivetrain.ini', 'GEARS', 'GEAR_R')));
    eq('FINAL', C.gearbox.finalDrive, num('drivetrain.ini', 'GEARS', 'FINAL'));
    eq('AUTO_SHIFTER DOWN', C.gearbox.gears.downshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'DOWN'));
    eq('CHANGE_DN_TIME', C.gearbox.downshiftTimeS ?? NaN, num('drivetrain.ini', 'GEARBOX', 'CHANGE_DN_TIME') / 1000);
    // The shifts: the dogs out and the cut on an up-shift, its clutch on a down-shift, the blip down
    const ms = (sec: string, key: string) => num('drivetrain.ini', sec, key) / 1000;
    const dn = C.gearbox.downshift!;
    eq('CHANGE_UP_TIME', C.gearbox.upshiftNeutralS ?? NaN, ms('GEARBOX', 'CHANGE_UP_TIME'));
    eq('AUTO_CUTOFF_TIME', C.gearbox.upshiftCutS ?? NaN, ms('GEARBOX', 'AUTO_CUTOFF_TIME'));
    eq('DOWNSHIFT_PROFILE POINT_1', dn.clutchReleaseS, ms('DOWNSHIFT_PROFILE', 'POINT_1'));
    eq('DOWNSHIFT_PROFILE POINT_2', dn.clutchHomeS, ms('DOWNSHIFT_PROFILE', 'POINT_2'));
    eq('AUTOBLIP LEVEL', dn.blip?.level ?? NaN, num('drivetrain.ini', 'AUTOBLIP', 'LEVEL'));
    eq('AUTOBLIP POINT_0', dn.blip?.riseS ?? NaN, ms('AUTOBLIP', 'POINT_0'));
    eq('CLUTCH MAX_TORQUE', C.clutch.maxTorqueNm, num('drivetrain.ini', 'CLUTCH', 'MAX_TORQUE'));
    eq('DIFFERENTIAL POWER', C.differential.settings.power, num('drivetrain.ini', 'DIFFERENTIAL', 'POWER'));
    eq('DIFFERENTIAL COAST', C.differential.settings.coast, num('drivetrain.ini', 'DIFFERENTIAL', 'COAST'));
    eq('DIFFERENTIAL PRELOAD', C.differential.settings.preload, num('drivetrain.ini', 'DIFFERENTIAL', 'PRELOAD'));
    // The coilovers at the wheel: RATE × MR², their end stops at END_RATE × MR²
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const s = C.suspensions[axle];
      const mr = MOTION_RATIO[axle];
      eq(`${sec}_COILOVER_0 RATE × MR²`, s.springs.wheel_rate, num('suspensions.ini', `${sec}_COILOVER_0`, 'RATE') * mr * mr, 1e-3);
      eq(`${sec}_COILOVER_0 END_RATE × MR²`, s.bumpStop.rate, num('suspensions.ini', `${sec}_COILOVER_0`, 'END_RATE') * mr * mr, 1e-3);
      eq(`${sec} STATIC_CAMBER`, s.staticCamber, num('suspensions.ini', sec, 'STATIC_CAMBER'));
    }
    eq('ARB FRONT', C.suspensions.front.arb, num('suspensions.ini', 'ARB', 'FRONT'));
    eq('ARB REAR', C.suspensions.rear.arb, num('suspensions.ini', 'ARB', 'REAR'));
    // Brakes
    eq('MAX_TORQUE', C.brakes.maxTorqueNm, num('brakes.ini', 'DATA', 'MAX_TORQUE'));
    eq('FRONT_SHARE', C.brakes.front_bias, num('brakes.ini', 'DATA', 'FRONT_SHARE'));
    // The tyre's μ at FZ0 is its DY_REF / DX_REF
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const model = axle === 'front' ? DRY.modelData : { ...DRY.modelData, ...DRY.rearOverride?.modelData };
      eq(`tyre ${sec} RADIUS`, DRY[axle].radius, num('tyres.ini', sec, 'RADIUS'));
      eq(`tyre ${sec} WIDTH`, DRY[axle].width, num('tyres.ini', sec, 'WIDTH'));
      eq(`tyre ${sec} FZ0`, model.Fz0, num('tyres.ini', sec, 'FZ0'));
      eq(`tyre ${sec} DY_REF`, model.Dy0, num('tyres.ini', sec, 'DY_REF'));
      eq(`tyre ${sec} DX_REF`, model.Dx0, num('tyres.ini', sec, 'DX_REF'));
    }
    // The driver aids: the ABS's default and rate; no traction control
    const el = (sec: string, key: string) => num('electronics.ini', sec, key);
    eq('ABS SLIP_RATIO_LIMIT', E.absDefault, el('ABS', 'SLIP_RATIO_LIMIT'));
    eq('ABS RATE_HZ', E.absRateHz, el('ABS', 'RATE_HZ'));
    eq('TRACTION_CONTROL PRESENT (none: Pro races without it)', MX5_CUP_SIM_PROFILE.assistDials.pro.tcLevel, el('TRACTION_CONTROL', 'PRESENT'));
    // The garage's ranges [setup.ini]
    const st = (sec: string, key: string) => num('setup.ini', sec, key);
    const P = MX5_CUP_SIM_PROFILE;
    eq('setup PRESSURE MIN', P.coldPsiRange[0], st('PRESSURE_LF', 'MIN'));
    eq('setup PRESSURE MAX', P.coldPsiRange[1], st('PRESSURE_LF', 'MAX'));
    eq('setup CAMBER front MIN', P.frontCamberRange[0], st('CAMBER_LF', 'MIN'));
    eq('setup CAMBER front MAX', P.frontCamberRange[1], st('CAMBER_LF', 'MAX'));
    // The rear's floor reaches down to its static camber, which sits under setup.ini's
    eq('setup CAMBER rear MIN (or the static camber under it)', P.rearCamberRange[0], Math.min(st('CAMBER_LR', 'MIN'), num('suspensions.ini', 'REAR', 'STATIC_CAMBER')));
    eq('setup CAMBER rear MAX', P.rearCamberRange[1], st('CAMBER_LR', 'MAX'));
    eq('FUEL CONSUMPTION', P.fuelLPerS1000Rpm!, num('car.ini', 'FUEL', 'CONSUMPTION'));
    check(`${n} values as the data has them`, wrong.length === 0, wrong.length ? wrong.join('; ') : '');
  }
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
  check('the weight split the data gives', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  check("rides at the data's pickup heights", Math.abs(t.aeroHeightFront - K.aero.front_target_height) < 0.005 && Math.abs(t.aeroHeightRear - K.aero.rear_target_height) < 0.005,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm (${fmt(K.aero.front_target_height * 1000, 1)} / ${fmt(K.aero.rear_target_height * 1000, 1)})`);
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
  for (const kmh of [120, 200]) {
    const m = at(kmh);
    // CD·A ≈ 0.85 m² and next to no lift at rest: a road car's body with no wing or splitter
    check(`at ${kmh} km/h CD·A 0.8–0.9 m², |CL·A| under 0.05 m²`, m.cdA > 0.8 && m.cdA < 0.9 && Math.abs(m.clA) < 0.05, `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch, the semi-pro dials (no TC)
  const sim = createMx5CupSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let vmax = 0;
  for (let t = 0; t < 90; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
  }
  // 1043 kg on ≈ 140 kW at the wheels, 0.43 g of traction at 54 km/h (measure-ggv), 100 km/h in first
  check('0-100 km/h 6.8–8.2 s flat out (cold tyres)', t100 > 6.8 && t100 < 8.2, `${fmt(t100)} s`);
  // Top speed: where power meets drag and rolling resistance, or the limiter, in its best gear
  const cdA = MX5_CUP_PROFILE_CAR.dragCoef / (0.5 * 1.06);
  let vTop = 0;
  for (const g of [5, 6]) {
    for (let v = 40; v < 100; v += 0.05) {
      const rpm = rpmAt(v, g);
      const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
      const resist = 0.5 * RHO * cdA * v * v + 0.012 * MASS * 9.81;
      if (pWheel < resist * v || rpm > LIMITER) break;
      vTop = Math.max(vTop, v);
    }
  }
  check('top speed within 3 % of what gearing, the limiter, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.03, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)}`);
  check("the plan's top speed is the car's (≤ 1 % under it)", MX5_CUP_PROFILE_CAR.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(MX5_CUP_PROFILE_CAR.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (preset: 'pro' | 'assisted', kmh: number) => {
    const sim = createMx5CupSim(pad);
    sim.assistPreset = preset;
    sim.teleportToDistance(1000, kmh / 3.6);
    const s0 = sim.sMeters;
    let lock = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, { brake: 1 });
      if (sim.telemetry.speedKmh > 30) lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
    }
    return { dist: sim.sMeters - s0, lock };
  };
  // Pro has the data's ABS: 160 km/h to rest at 1.2–1.45 g is 69–84 m
  const pro = stop('pro', 160);
  check('160→0 km/h on the data\'s ABS (Pro): 69–84 m, no wheel locked', pro.dist > 69 && pro.dist < 84 && pro.lock < 0.3, `${fmt(pro.dist, 1)} m, max lock slip ${fmt(pro.lock)}`);
  // The plan's stop from 160 km/h at the pad's air, its μ eased by load as the plan eases it
  const pm = MX5_CUP_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const cd = (pm.dragCoef * RHO) / 1.06;
  let planned = 0;
  for (let v = 160 / 3.6; v > 1; v -= 0.05) {
    const mu = plannedMu({ ...pm, downforceCoef: cl }, pm.muLong, v);
    const grip = mu * (9.81 + (cl * v * v) / pm.massKg);
    const decel = Math.min(grip, pm.maxBrakeForceN / pm.massKg) + (cd * v * v) / pm.massKg;
    planned += (v * 0.05) / decel;
  }
  check('the braking line never plans shorter than the car stops', planned >= pro.dist * 0.97, `${fmt(planned, 1)} m planned vs ${fmt(pro.dist, 1)} m stopped`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['mx5-cup'];
  for (const kmh of [90, 162, 198]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createMx5CupSim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds it reaches
  const pm = MX5_CUP_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const over = table.speedsMs.flatMap((s, i) => {
    if (s > pm.vMaxMs) return [];
    const n = 1 + (cl * s * s) / (pm.massKg * 9.81);
    return [(plannedMu({ ...pm, downforceCoef: cl }, pm.muLat, s) * n) / table.latG[i]];
  });
  check('the plan corners on 95–100 % of the grip the car has at every speed', over.every((r) => r > 0.95 && r < 1.005), over.map((r) => fmt(r * 100, 0)).join(' / ') + ' %');
}

console.log("\n== Fuel and aids from the car's data");
{
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createMx5CupSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * MX5_CUP_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
  // Pro races with no TC and on the loosest ABS level at or under the data's 10.5 % (levels index the tables from the
  // most intrusive, 12)
  const P = MX5_CUP_SIM_PROFILE.assistDials.pro;
  const abs = E.absLevels[12 - P.absLevel];
  check("Pro has no TC, its ABS the loosest level at or under the data's", P.tcLevel === 0 && abs === Math.max(...E.absLevels.filter((x) => x <= E.absDefault)),
    `TC ${P.tcLevel}, ABS ${fmt(abs * 100, 1)} % (data ${fmt(E.absDefault * 100, 1)} %)`);
  // The TC's axle-mean reading (`tcAxleMeanSlip`) is this car's alone: every other car's TC reads as it did
  const axleMean = VEHICLE_MODEL_IDS.filter(
    (id) => (createVehicleSim(id, pad, null) as F12026CarSim).profile.electronics?.tcAxleMeanSlip === true,
  );
  check("the TC reads the axle's mean slip on this car, and on no other", axleMean.length === 1 && axleMean[0] === 'mx5-cup',
    `${axleMean.join(', ') || 'none'} of ${VEHICLE_MODEL_IDS.length} cars`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createMx5CupSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createMx5CupSim(t), 120, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 14 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.14 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/mx5-cup/model/mx5-cup.glb';
  if (!hasFile(glb)) {
    noteSkip('MX-5 Cup ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (2.31 m, 0.305 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = CARS.find((c) => c.id === 'mx5-cup')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/mx5-cup/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('16 liveries, every file present', skins.length === 16 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `${skins.length} liveries`);
  }
}

console.log("\n== Autopilot round RISE Motordrome's short lap against the MX-5 GT4 and the M6 GT3");
{
  const trackJson = 'public/tracks/rwanda_official_short/track_data.json';
  if (!hasFile(trackJson)) {
    noteSkip('MX-5 Cup RISE laps', trackJson);
  } else {
    setActiveTrack('rwanda_official_short', JSON.parse(readFileSync(trackJson, 'utf8')) as RawTrackJson);
    const track = getActiveTrackData(1200);
    const lap = (sim: F12026CarSim, laps = 2) => {
      sim.setSimRealism(SIM_REALISM_FLAGS.standard);
      sim.resetToStartGrid(true);
      sim.aiAutopilot = true;
      sim.aiPaceScale = 1;
      const lap0 = sim.telemetry.lapCount;
      let t = 0;
      const beyond = [-Infinity, -Infinity, -Infinity];
      let maxSlip = 0;
      let bestS = Infinity;
      while (t < 240 * laps && sim.telemetry.lapCount < lap0 + laps) {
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
    const m = lap(createMx5CupSim(track, null));
    const gt4 = lap(createMx5Gt4Sim(track, null));
    const m6 = lap(createBmwM6Gt3Sim(track, null));
    // A cup car: two thirds of the GT4's power for its weight, no downforce and a road-based race tyre. Its data frees
    // the rear on a trail brake on purpose (COAST 0.12, PRELOAD 1 and a fixed 64 % front share, brakes.ini and
    // drivetrain.ini say so): into the fast kink after the back straight it turns to about 13° of body slip and is
    // caught, where the GT4 stays near 9°. The GT cars' 10° bound was raised to 15° for it after that lap was measured
    check("a flying lap completes 6–16 % behind the GT4's and 14–25 % behind the M6's, CG within 0.5 m of the edge and its kerb room",
      m.done && m.lapS > gt4.lapS * 1.06 && m.lapS < gt4.lapS * 1.16 && m.lapS > m6.lapS * 1.14 && m.lapS < m6.lapS * 1.25 &&
      Math.max(m.beyond[1], m.beyond[2]) <= 0.5 && m.beyond[0] <= 1 && m.maxSlip < 15,
      `best ${fmt(m.lapS, 2)} s vs the GT4's ${fmt(gt4.lapS, 2)} and the M6's ${fmt(m6.lapS, 2)} s, top ${fmt(m.top, 0)} km/h (GT4 ${fmt(gt4.top, 0)}, M6 ${fmt(m6.top, 0)}), CG ${fmt(Math.max(0, m.beyond[1], m.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(m.maxSlip, 1)}°`);
    // The force the wheel spends most of an autopilot lap under (p98) beside the GT class's other cars, with no
    // clipping: the GT cars' harness (the AI's own pace, the lap from the grid)
    {
      const sim = createMx5CupSim(track, null);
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
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Global Mazda MX-5 Cup checks passed.');
process.exit(failures.length ? 1 : 0);
