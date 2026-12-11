/**
 * Headless checks for the Porsche 911 RSR (`src/lib/sim/gt3/Porsche911Rsr*`): the f12026-car vehicle model on the data
 * of Yezhrod's 2018 911 RSR GTE, a naturally aspirated 4.0 L flat-six ahead of the rear axle, a six-speed sequential
 * box, double wishbones on linear springs and 46 % of its sprung weight on the front wheels. It has traction control
 * and no ABS.
 *
 *   npx tsx scripts/verify/verify-porsche-911-rsr.ts
 *
 * The config against the mod's data (when this machine has it, `REALISM_REF`), at rest, the suspension geometry, the
 * aero against speed, the launch and straight line, braking, cornering against its g-g-v table, its handling (step
 * steer, power on, lift and brake in a corner), the fuel and aids, the gear changes, the ported body and its liveries
 * (when this copy has them), then autopilot laps of Rwanda against the M6 and the AMG and its force feedback on a RISE
 * lap. The ranges are what the mod's data gives, not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig, TyresCompoundData } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { PORSCHE_911_RSR_CONFIG, PORSCHE_911_RSR_DATA_CONFIG, PORSCHE_911_RSR_ELECTRONICS } from '../../src/lib/sim/gt3/Porsche911RsrConfig';
import { GT_BOP } from '../../src/lib/sim/gt3/gt-bop';
import { PORSCHE_911_RSR_PROFILE_CAR, PORSCHE_911_RSR_SIM_PROFILE, createPorsche911RsrSim } from '../../src/lib/sim/gt3/Porsche911RsrSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { anyCarById } from '../../src/lib/cars/car-registry';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { TCAM_CLEAR_OF_AERIALS } from '../../src/lib/ported-car-model';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { midCorner, stepSteer, steadyRamp, steerFor } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { absAgainstThreshold, brakeAsTheAi, thresholdBraker } from '../lib/skilled-driver';
import { lutAt, modDir, ModData } from '../lib/mod-data';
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

const C = PORSCHE_911_RSR_CONFIG as unknown as CarPhysicsConfig;
/** The car as its mod's data has it, before its balance of performance (gt-bop.ts) */
const D = PORSCHE_911_RSR_DATA_CONFIG as unknown as CarPhysicsConfig;
const K = PORSCHE_911_RSR_CONFIG;
const E = PORSCHE_911_RSR_ELECTRONICS;
const P = PORSCHE_911_RSR_SIM_PROFILE;
const PM = PORSCHE_911_RSR_PROFILE_CAR;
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
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log("\n== Against the mod's data");
{
  const mod = new ModData(modDir('yzd_porsche_911_rsr_gte_2018'));
  if (!mod.present) {
    console.log("SKIP  the mod's data isn't on this machine (REALISM_REF/mods/yzd_porsche_911_rsr_gte_2018)");
  } else {
    const wrong: string[] = [];
    let n = 0;
    const eq = (name: string, ours: number, theirs: number, tol = 1e-6) => {
      n++;
      if (!(Number.isFinite(ours) && Number.isFinite(theirs) && Math.abs(ours - theirs) <= tol * Math.max(1, Math.abs(theirs)))) wrong.push(`${name} (ours ${ours}, the data's ${theirs})`);
    };
    const num = (file: string, sec: string, key: string) => mod.num(file, sec, key);
    eq('TOTALMASS', MASS, num('car.ini', 'BASIC', 'TOTALMASS'));
    eq('STEER_RATIO', P.steerRatio!, num('car.ini', 'CONTROLS', 'STEER_RATIO'));
    eq('STEER_LOCK', C.chassis.maxRoadWheelDeg! * P.steerRatio!, num('car.ini', 'CONTROLS', 'STEER_LOCK'));
    eq('WHEELBASE', C.chassis.wheelbase, num('suspensions.ini', 'BASIC', 'WHEELBASE'));
    eq('CG_LOCATION', C.chassis.frontWeightFraction, num('suspensions.ini', 'BASIC', 'CG_LOCATION'));
    eq('MINIMUM (idle)', C.engine.idleRpm, num('engine.ini', 'ENGINE_DATA', 'MINIMUM'));
    eq('LIMITER', LIMITER, num('engine.ini', 'ENGINE_DATA', 'LIMITER'));
    eq('LIMITER_HZ', 1 / C.engine.limiterCutS!, num('engine.ini', 'ENGINE_DATA', 'LIMITER_HZ'));
    eq('ALTITUDE_SENSITIVITY', C.engine.airDensitySensitivity ?? NaN, num('engine.ini', 'ENGINE_DATA', 'ALTITUDE_SENSITIVITY'));
    eq('engine + gearbox INERTIA', C.engine.inertia, num('engine.ini', 'ENGINE_DATA', 'INERTIA') + num('drivetrain.ini', 'GEARBOX', 'INERTIA'));
    eq('COAST_REF TORQUE', lutAt(C.engine.coastCurve ?? [], num('engine.ini', 'COAST_REF', 'RPM')), num('engine.ini', 'COAST_REF', 'TORQUE'));
    // The wheel torque the data gives, through the driveline efficiency, at each of its points to the limiter
    const wheel = mod.lut('power.lut');
    let worst = 0;
    for (const [rpm, nm] of wheel) if (rpm > 0 && rpm <= LIMITER) worst = Math.max(worst, Math.abs((crankNm(rpm) * C.gearbox.efficiency) / nm - 1));
    eq('power.lut at the wheels, to 0.1 %', worst < 1e-3 ? 1 : worst, 1);
    // Gearing
    C.gearbox.ratios.forEach((r, i) => eq(`GEAR_${i + 1}`, r, num('drivetrain.ini', 'GEARS', `GEAR_${i + 1}`)));
    eq('GEAR_R', C.gearbox.reverse ?? NaN, Math.abs(num('drivetrain.ini', 'GEARS', 'GEAR_R')));
    eq('FINAL', C.gearbox.finalDrive, num('drivetrain.ini', 'GEARS', 'FINAL'));
    eq('AUTO_SHIFTER UP', C.gearbox.gears.upshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'UP'));
    eq('AUTO_SHIFTER DOWN', C.gearbox.gears.downshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'DOWN'));
    eq('CHANGE_DN_TIME', C.gearbox.downshiftTimeS ?? NaN, num('drivetrain.ini', 'GEARBOX', 'CHANGE_DN_TIME') / 1000);
    // The shifts the control unit makes: the dogs out and the cut on an up-shift, its clutch and blip down
    const ms = (sec: string, key: string) => num('drivetrain.ini', sec, key) / 1000;
    const dn = C.gearbox.downshift!;
    eq('CHANGE_UP_TIME', C.gearbox.upshiftNeutralS ?? NaN, ms('GEARBOX', 'CHANGE_UP_TIME'));
    eq('AUTO_CUTOFF_TIME', C.gearbox.upshiftCutS ?? NaN, ms('GEARBOX', 'AUTO_CUTOFF_TIME'));
    eq('no up-shift clutch (UPSHIFT_PROFILE NONE)', C.gearbox.upshiftClutch === undefined && mod.text('drivetrain.ini', 'AUTOCLUTCH', 'UPSHIFT_PROFILE') === 'NONE' ? 1 : 0, 1);
    eq('DOWNSHIFT_PROFILE POINT_1', dn.clutchReleaseS, ms('DOWNSHIFT_PROFILE', 'POINT_1'));
    eq('DOWNSHIFT_PROFILE POINT_2', dn.clutchHomeS, ms('DOWNSHIFT_PROFILE', 'POINT_2'));
    eq('AUTOBLIP LEVEL', dn.blip?.level ?? NaN, num('drivetrain.ini', 'AUTOBLIP', 'LEVEL'));
    eq('AUTOBLIP POINT_0', dn.blip?.riseS ?? NaN, ms('AUTOBLIP', 'POINT_0'));
    eq('DOWNSHIFT_PROTECTION OVERREV', dn.overRevRpm ?? NaN, num('drivetrain.ini', 'DOWNSHIFT_PROTECTION', 'OVERREV'));
    eq('CLUTCH MAX_TORQUE', C.clutch.maxTorqueNm, num('drivetrain.ini', 'CLUTCH', 'MAX_TORQUE'));
    eq('AUTOCLUTCH MIN_RPM', C.clutch.biteRpm ?? NaN, num('drivetrain.ini', 'AUTOCLUTCH', 'MIN_RPM'));
    eq('AUTOCLUTCH MAX_RPM', C.clutch.lockRpm ?? NaN, num('drivetrain.ini', 'AUTOCLUTCH', 'MAX_RPM'));
    eq('DIFFERENTIAL POWER', C.differential.settings.power, num('drivetrain.ini', 'DIFFERENTIAL', 'POWER'));
    eq('DIFFERENTIAL COAST', C.differential.settings.coast, num('drivetrain.ini', 'DIFFERENTIAL', 'COAST'));
    eq('DIFFERENTIAL PRELOAD', C.differential.settings.preload, num('drivetrain.ini', 'DIFFERENTIAL', 'PRELOAD'));
    // Suspension: wheel rates, stops, dampers, tracks and hubs, the anti-roll bars
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const s = C.suspensions[axle];
      const d = C.suspensions.dampers_controller[axle].base;
      eq(`${sec} SPRING_RATE`, s.springs.wheel_rate, num('suspensions.ini', sec, 'SPRING_RATE'));
      eq(`${sec} PROGRESSIVE_SPRING_RATE`, 0, num('suspensions.ini', sec, 'PROGRESSIVE_SPRING_RATE'));
      eq(`${sec} BUMP_STOP_RATE`, s.bumpStop.rate, num('suspensions.ini', sec, 'BUMP_STOP_RATE'));
      eq(`${sec} STATIC_CAMBER`, s.staticCamber, num('suspensions.ini', sec, 'STATIC_CAMBER'));
      eq(`${sec} TRACK`, axle === 'front' ? C.chassis.trackWidthFront : C.chassis.trackWidthRear, num('suspensions.ini', sec, 'TRACK'));
      eq(`${sec} HUB_MASS`, axle === 'front' ? C.chassis.unsprungMassFront : C.chassis.unsprungMassRear, num('suspensions.ini', sec, 'HUB_MASS'));
      eq(`${sec} DAMP_BUMP`, d.slow_bump, num('suspensions.ini', sec, 'DAMP_BUMP'));
      eq(`${sec} DAMP_FAST_BUMP`, d.fast_bump, num('suspensions.ini', sec, 'DAMP_FAST_BUMP'));
      eq(`${sec} DAMP_REBOUND`, d.slow_rebound, num('suspensions.ini', sec, 'DAMP_REBOUND'));
      eq(`${sec} DAMP_FAST_REBOUND`, d.fast_rebound, num('suspensions.ini', sec, 'DAMP_FAST_REBOUND'));
    }
    eq('ARB FRONT', C.suspensions.front.arb, num('suspensions.ini', 'ARB', 'FRONT'));
    eq('ARB REAR', C.suspensions.rear.arb, num('suspensions.ini', 'ARB', 'REAR'));
    // Brakes
    eq('MAX_TORQUE', C.brakes.maxTorqueNm, num('brakes.ini', 'DATA', 'MAX_TORQUE'));
    // The bias is a setup item: the car runs 67 %, the data's 64 % plus three, inside the setup's range (the config says why)
    eq('FRONT_SHARE + 0.03', C.brakes.front_bias, num('brakes.ini', 'DATA', 'FRONT_SHARE') + 0.03);
    eq('bias inside setup FRONT_BIAS', C.brakes.front_bias * 100 >= num('setup.ini', 'FRONT_BIAS', 'MIN') && C.brakes.front_bias * 100 <= num('setup.ini', 'FRONT_BIAS', 'MAX') ? 1 : 0, 1);
    // The data's 200 Nm handbrake isn't carried: a GTE car has none for the driver (the config says why)
    eq('HANDBRAKE_TORQUE 200, not carried', C.brakes.handbrakeTorqueNm ?? NaN, num('brakes.ini', 'DATA', 'HANDBRAKE_TORQUE') === 200 ? 0 : NaN);
    // The three slicks in their slots: the data's Soft, Medium and Hard (FRONT_1-3 / REAR_1-3), the Medium its default
    eq('COMPOUND_DEFAULT is the Medium', num('tyres.ini', 'COMPOUND_DEFAULT', 'INDEX'), 2);
    const slots: [TyresCompoundData, number][] = [
      [D.tyreCompounds[D.compoundSlots.soft]!, 1],
      [D.tyreCompounds[D.compoundSlots.medium]!, 2],
      [D.tyreCompounds[D.compoundSlots.hard]!, 3],
    ];
    for (const [tyre, i] of slots) {
      for (const [axle, base] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
        const sec = `${base}_${i}`;
        const model = axle === 'front' ? tyre.modelData : { ...tyre.modelData, ...tyre.rearOverride?.modelData };
        eq(`${sec} NAME`, mod.text('tyres.ini', sec, 'NAME') === tyre.name ? 1 : 0, 1);
        eq(`${sec} RADIUS`, tyre[axle].radius, num('tyres.ini', sec, 'RADIUS'));
        eq(`${sec} WIDTH`, tyre[axle].width, num('tyres.ini', sec, 'WIDTH'));
        eq(`${sec} RIM_RADIUS`, tyre[axle].rimRadius, num('tyres.ini', sec, 'RIM_RADIUS'));
        eq(`${sec} FZ0`, model.Fz0, num('tyres.ini', sec, 'FZ0'));
        eq(`${sec} DY_REF`, model.Dy0, num('tyres.ini', sec, 'DY_REF'));
        eq(`${sec} DX_REF`, model.Dx0, num('tyres.ini', sec, 'DX_REF'));
        eq(`${sec} LS_EXPY`, model.lsExpY, num('tyres.ini', sec, 'LS_EXPY'));
        eq(`${sec} LS_EXPX`, model.lsExpX, num('tyres.ini', sec, 'LS_EXPX'));
        eq(`${sec} FRICTION_LIMIT_ANGLE`, model.friction_limit_angle ?? NaN, num('tyres.ini', sec, 'FRICTION_LIMIT_ANGLE'));
        eq(`${sec} CX_MULT`, model.longStiffnessMult ?? NaN, num('tyres.ini', sec, 'CX_MULT'));
        eq(`${sec} SPEED_SENSITIVITY`, model.speedSensitivity ?? NaN, num('tyres.ini', sec, 'SPEED_SENSITIVITY'));
        eq(`${sec} RELAXATION_LENGTH`, model.relaxationLengthY ?? NaN, num('tyres.ini', sec, 'RELAXATION_LENGTH'));
        eq(`${sec} PRESSURE_IDEAL`, tyre.pressureData.optimalPsi, num('tyres.ini', sec, 'PRESSURE_IDEAL'));
        eq(`${sec} PRESSURE_STATIC`, tyre.pressureData.setPsi ?? NaN, num('tyres.ini', sec, 'PRESSURE_STATIC'));
        // Grip against tread temperature and wear, as the data's tables have them
        const thermal = mod.lut(mod.text('tyres.ini', `THERMAL_${sec}`, 'PERFORMANCE_CURVE'));
        for (const [x, y] of thermal) eq(`THERMAL_${sec} at ${x} °C`, lutAt(tyre.thermalData.thermalPerformanceCurve, x), y);
        const wear = mod.lut(mod.text('tyres.ini', sec, 'WEAR_CURVE'));
        for (const [x, y] of wear) eq(`${sec} WEAR_CURVE at ${x} km`, lutAt(tyre.wear?.curve ?? [], x), y);
      }
    }
    // The driver aids: traction control at the data's default and rates, no ABS
    const el = (sec: string, key: string) => num('electronics.ini', sec, key);
    eq('ABS PRESENT 0: none on pro', P.assistDials.pro.absLevel, el('ABS', 'PRESENT'));
    eq('ABS SLIP_RATIO_LIMIT', E.absDefault, el('ABS', 'SLIP_RATIO_LIMIT'));
    eq('ABS RATE_HZ', E.absRateHz, el('ABS', 'RATE_HZ'));
    eq('TC PRESENT', P.assistDials.pro.tcLevel > 0 ? 1 : 0, el('TRACTION_CONTROL', 'PRESENT'));
    eq('TC SLIP_RATIO_LIMIT', E.tcDefault, el('TRACTION_CONTROL', 'SLIP_RATIO_LIMIT'));
    eq('TC RATE_HZ', E.tcRateHz, el('TRACTION_CONTROL', 'RATE_HZ'));
    eq('TC MIN_SPEED_KMH', E.tcMinSpeedKmh, el('TRACTION_CONTROL', 'MIN_SPEED_KMH'));
    eq('TC 1 at the loosest switch position', E.tcLevels[11], Math.max(...mod.lut('traction_control.lut').map(([, v]) => v)), 1e-3);
    // The aero elements: size, place and angle [aero.ini]
    const names = ['VENTURI_FLOOR', 'FRONT_WING', 'REAR_WING', 'VENTURI_FLOOR'];
    C.aero.wings.forEach((w, i) => {
      const sec = `WING_${i}`;
      const pos = mod.vec('aero.ini', sec, 'POSITION');
      eq(`${sec} element`, w.name === names[i] ? 1 : 0, 1);
      eq(`${sec} CHORD × SPAN`, w.area, num('aero.ini', sec, 'CHORD') * num('aero.ini', sec, 'SPAN'));
      eq(`${sec} POSITION z`, w.positionZ, pos[2]);
      eq(`${sec} ANGLE`, w.angleDeg, num('aero.ini', sec, 'ANGLE'));
    });
    // The garage's ranges [setup.ini]
    const st = (sec: string, key: string) => num('setup.ini', sec, key);
    eq('setup PRESSURE MIN', P.coldPsiRange[0], st('PRESSURE_LF', 'MIN'));
    eq('setup PRESSURE MAX', P.coldPsiRange[1], st('PRESSURE_LF', 'MAX'));
    eq('setup CAMBER front MIN', P.frontCamberRange[0], st('CAMBER_LF', 'MIN'));
    eq('setup CAMBER front MAX', P.frontCamberRange[1], st('CAMBER_LF', 'MAX'));
    eq('setup CAMBER rear MIN', P.rearCamberRange[0], st('CAMBER_LR', 'MIN'));
    eq('setup CAMBER rear MAX', P.rearCamberRange[1], st('CAMBER_LR', 'MAX'));
    // The splitter's and the rear wing's packages sit on their setup steps and inside their ranges
    for (const [preset, [front, rear]] of Object.entries(P.aeroPackagesDeg)) {
      for (const [name, sec, delta] of [['FRONT_WING', 'WING_1', front], ['REAR_WING', 'WING_2', rear]] as const) {
        const pos = C.aero.wings.find((w) => w.name === name)!.angleDeg + delta;
        const step = st(sec, 'STEP');
        eq(`${preset} ${sec} on a setup step`, Math.abs(pos / step - Math.round(pos / step)) < 1e-9 && pos >= st(sec, 'MIN') && pos <= st(sec, 'MAX') ? 1 : 0, 1);
      }
    }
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
  check('the weight split the data gives (≈ 46 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  check("rides at the data's pickup heights (66 / 77 mm)", Math.abs(t.aeroHeightFront - K.aero.front_target_height) < 0.004 && Math.abs(t.aeroHeightRear - K.aero.rear_target_height) < 0.004,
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
  // The mechanical trail the force feedback reads: where the kingpin (the upright's ball joints) meets the ground
  const [top, bottom] = [C.suspensions.front.hardpoints![4], C.suspensions.front.hardpoints![5]];
  const loaded = RF - 0.0066;
  const trail = bottom[2] + ((-loaded - bottom[1]) / (top[1] - bottom[1])) * (top[2] - bottom[2]);
  check("the front kingpin meets the ground at the config's mechanical trail", Math.abs(trail - C.chassis.ffbMechanicalTrailM!) < 0.002, `${fmt(trail * 1000, 1)} mm ahead of the contact patch`);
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
    return { clA: t.downforceN / q, cdA: t.dragN / q, front: t.aeroHeightFront, rear: t.aeroHeightRear, bal: t.AERO_BALANCE };
  };
  for (const kmh of [120, 250]) {
    const m = at(kmh);
    // CL·A ≈ 2.8 and CD·A ≈ 0.99 at rest, 46 % on the front: the splitter gains as the nose settles
    check(`at ${kmh} km/h CL·A 2.75–3.1 m², CD·A 0.95–1.05 m², 44–51 % on the front`, m.clA > 2.75 && m.clA < 3.1 && m.cdA > 0.95 && m.cdA < 1.05 && m.bal > 44 && m.bal < 51,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}, ${fmt(m.bal, 1)} % front, at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
    check(`at ${kmh} km/h the plan's CL·A and CD·A within 4 % of the car's`, Math.abs(CL / (0.5 * RHO) / m.clA - 1) < 0.04 && Math.abs(CD / (0.5 * RHO) / m.cdA - 1) < 0.04,
      `plan CL·A ${fmt(CL / (0.5 * RHO), 3)}, CD·A ${fmt(CD / (0.5 * RHO), 3)}`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createPorsche911RsrSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  for (let t = 0; t < 90; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  // 1325 kg on ≈ 343 kW at the wheels with no turbo lag, its 0.88 g of traction at 54 km/h (measure-ggv): a GTE's 4 s
  check('0-100 km/h 3.8–4.8 s flat out with the TC', t100 > 3.8 && t100 < 4.8, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed: the 9000 rpm limiter in sixth, unless power and drag stop it first
  let vTop = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vTop = v;
  }
  check('top speed within 3 % of what gearing, the limiter, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.03, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)}`);
  check("the plan's top speed is the car's (≤ 1 % under it)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro (no aids), the skilled driver's threshold braking, or the AI's stop (its semi-pro ABS) */
  const stop = (driver: 'pro' | 'threshold' | 'ai', kmh: number) => {
    const sim = createPorsche911RsrSim(pad);
    sim.assistPreset = driver === 'ai' ? 'semi_pro' : 'pro';
    if (driver !== 'ai') sim.setLiveTuner({ tcLevel: 0, absLevel: 0 });
    sim.teleportToDistance(1000, kmh / 3.6);
    if (driver === 'ai') brakeAsTheAi(sim);
    const pedal = thresholdBraker();
    const s0 = sim.sMeters;
    let lock = 0;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, driver === 'ai' ? {} : { brake: driver === 'pro' ? 1 : pedal(sim, DT), analogSteer: 0 });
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
  const ai200 = stop('ai', 200);
  const ai100 = stop('ai', 100);
  const thr = stop('threshold', 200);
  const raw = stop('pro', 200);
  // 3900 Nm on 1325 kg, 64 % on the front: the AI's ABS and a skilled driver stop it straight. The car has no ABS: on
  // pro a full pedal locks the fronts, and the car still stops straight
  check("200→0 km/h as the AI brakes: 80–100 m, straight (body slip under 3°)", ai200.dist > 80 && ai200.dist < 100 && ai200.slip < 3,
    `${fmt(ai200.dist, 1)} m, ${fmt(ai200.slip, 1)}° (threshold braking ${fmt(thr.dist, 1)} m, ${fmt(thr.slip, 1)}°)`);
  check('no spin under braking: a locked full pedal on pro stays within 3° of straight', raw.slip < 3 && thr.slip < 3,
    `pro full pedal ${fmt(raw.dist, 1)} m, slip ratio ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of body slip`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createPorsche911RsrSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= ai200.dist * 0.97 && p100 >= ai100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(ai100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(ai200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['porsche-911-rsr'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createPorsche911RsrSim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds it reaches
  const over = table.speedsMs.flatMap((s, i) => {
    if (s > PM.vMaxMs) return [];
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return [(plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i]];
  });
  check('the plan corners on 97–100 % of the grip the car has at every speed', over.every((r) => r > 0.97 && r < 1.005), over.map((r) => fmt(r * 100, 0)).join(' / ') + ' %');
}

console.log('\n== Handling (flat, no aids unless named)');
{
  const make = () => createPorsche911RsrSim(pad);
  // ISO step steer to half its grip: the GT class answers in 0.04–0.12 s and overshoots 26–47 % at 200 km/h (the M6
  // the least, the MX-5 the most); the rear-engined RSR, with the class's least understeer, sits among them
  for (const [kmh, maxOver] of [[120, 20], [200, 47]] as const) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`${kmh} km/h step steer: yaw rate within 0.03–0.15 s, overshoot under ${maxOver} %`, !st.spun && st.responseTimeS > 0.03 && st.responseTimeS < 0.15 && st.overshootPct < maxOver,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %, understeer ${fmt(ramp.understeerDegPerG, 2)}°/g`);
  }
  // Lift and brake in a fast corner: it holds its line
  const r200 = steadyRamp(make, 200 / 3.6, 10);
  const lift = midCorner(make, 200 / 3.6, steerFor(r200, 0.85), { throttle: 0, brake: 0 });
  const r120 = steadyRamp(make, 120 / 3.6, 10);
  const brake = midCorner(make, 120 / 3.6, steerFor(r120, 0.7), { throttle: 0, brake: 0.5 });
  check('lift at 200 km/h and half a pedal at 120 km/h mid-corner: no spin, under 6° of body slip', !lift.spun && !brake.spun && lift.peakSlipDeg < 6 && brake.peakSlipDeg < 6,
    `lift ${fmt(lift.peakSlipDeg, 1)}°, brake ${fmt(brake.peakSlipDeg, 1)}°`);
  // Part braking near the limit, aids off: a steady corner at 60-90 % of the grip, then 30 % or 60 % of the pedal with the
  // wheel held. At the data's 64 % bias light braking at 90 % of the grip slid it 9-13°; the AMG stays under 4°
  let worstPart = 0;
  const partCells: string[] = [];
  for (const kmh of [220, 160]) {
    const ramp = steadyRamp(make, kmh / 3.6);
    for (const [frac, b] of [[0.6, 0.6], [0.75, 0.3], [0.75, 0.6], [0.9, 0.3]] as const) {
      const r = midCorner(make, kmh / 3.6, steerFor(ramp, frac), { throttle: 0, brake: b });
      worstPart = Math.max(worstPart, r.peakSlipDeg);
      partCells.push(`${kmh}/${frac * 100}%/${b}: ${fmt(r.peakSlipDeg, 1)}°`);
    }
  }
  check('part braking near the limit (60-90 % of the grip, 30-60 % pedal, aids off): body slip under 8°', worstPart < 8, partCells.join(', '));
  // Floored out of an 80 km/h corner on its own traction control (pro keeps it): the rear steps out and the TC catches
  // it; with it off the rear-engined car spins, as a GT3 does
  const powerOn = (tcOff: boolean) => {
    const sim = createPorsche911RsrSim(pad);
    sim.assistPreset = 'pro';
    if (tcOff) sim.setLiveTuner({ tcLevel: 0, absLevel: 0 });
    sim.teleportToDistance(1500, 80 / 3.6, 0);
    let thr = 0.3;
    for (let i = 0; i < 360; i++) {
      thr = THREE.MathUtils.clamp(thr + (sim.telemetry.speedKmh < 80 ? 0.01 : -0.01), 0, 1);
      sim.step(DT, { throttle: thr, analogSteer: Math.min(1, i / 240) * 0.35 });
    }
    let peak = 0;
    for (let i = 0; i < 180; i++) {
      sim.step(DT, { throttle: 1, analogSteer: 0.35 });
      peak = Math.max(peak, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI);
    }
    return peak;
  };
  const withTc = powerOn(false);
  const noTc = powerOn(true);
  check('no spin on power: its TC catches a floored exit at 80 km/h under 12°', withTc > 1 && withTc < 12 && noTc > 25, `peak body slip ${fmt(withTc, 1)}° with its TC, ${fmt(noTc, 1)}° without`);
}

console.log("\n== Fuel and aids from the car's data");
{
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 20 % (traction_control.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.2, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // Pro starts on the TC level nearest the data's 10 % and no ABS (levels index the tables from the most intrusive, 12)
  const pro = P.assistDials.pro;
  const tc = E.tcLevels[12 - pro.tcLevel];
  const nearest = E.tcLevels.reduce((b, x) => (Math.abs(x - E.tcDefault) < Math.abs(b - E.tcDefault) ? x : b), E.tcLevels[0]);
  check("Pro's TC is the level nearest the data's, and no ABS", tc === nearest && pro.absLevel === 0, `TC ${pro.tcLevel}: ${fmt(tc * 100, 1)} % (data ${fmt(E.tcDefault * 100, 0)} %), ABS ${pro.absLevel}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createPorsche911RsrSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * P.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  // Second to third at 130 km/h, from 8200 rpm: as the class's changes
  const u = measureUpshift((t) => createPorsche911RsrSim(t), 130);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // First to second at 90 km/h, from 7900 rpm: the change drops the engine 2200 rpm, and with no clutch on an up-shift
  // [spec UPSHIFT_PROFILE NONE] the dogs take the engine's spin down through the rear tyres, which flare ≈ 19 % (the
  // GT3s' first gears, longer, flare 7–8 %). The car stays straight
  const u1 = measureUpshift((t) => createPorsche911RsrSim(t), 90);
  check('first to second at 90 km/h: the rears flare under 25 %, the drive back by 0.5 s', u1.from === 1 && u1.to === 2 && u1.slipPeak < 0.25 && u1.gPeak > u1.gBefore,
    `slip ${(u1.slipBefore * 100).toFixed(1)} % → ${(u1.slipPeak * 100).toFixed(1)} %, ${u1.gBefore.toFixed(2)} g → ${u1.gMin.toFixed(2)} … ${u1.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createPorsche911RsrSim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 10 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.1 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/porsche-911-rsr/model/porsche-911-rsr.glb';
  if (!hasFile(glb)) {
    noteSkip('911 RSR ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; partVariants?: Record<string, unknown> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (2.52 m, 0.34 / 0.355 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = anyCarById('porsche-911-rsr')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/porsche-911-rsr/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    // The Le Mans cars (`lm24`) leave out the parts the model shows only on the others (`partVariants`: part → the
    // variants that show it)
    const parts = Object.entries((extras?.partVariants ?? {}) as Record<string, string[]>);
    const lm24 = skins.filter((s) => s.variant === 'lm24').length;
    const hidden = parts.filter(([, shownOn]) => !shownOn.includes('lm24')).map(([part]) => part);
    check('52 liveries, every file present, the Le Mans cars without the parts they leave out', skins.length === 52 && missing.length === 0 && lm24 > 0 && hidden.length > 0,
      missing.length ? `missing ${missing.join(', ')}` : `${lm24} Le Mans cars, without ${hidden.join(', ')}`);

    // The T-cam the game uses (the GLB's sits 22 cm over the tip of a roof aerial, ported-car-model.ts says why): over
    // the roof under it as the other ports' (22 cm), and nothing standing over the roof (the aerials, a post) in its
    // frame (pitch and FOV the GLB's, 16:9)
    const cams = (extras as { cameras?: Record<string, { pos: number[]; pitchDeg: number; fov: number }> } | undefined)?.cameras;
    const tcamPos = TCAM_CLEAR_OF_AERIALS['porsche-911-rsr.glb'];
    if (cams?.tcam && cams.cockpit) {
      const [cx, cy, cz] = tcamPos;
      const body: THREE.Vector3[] = [];
      const model = loadGlbGeometry(glb);
      model.updateMatrixWorld(true);
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.name.startsWith('BODY')) return;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) body.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
      });
      const roof = Math.max(...body.filter((v) => Math.abs(v.x - cx) < 0.2 && Math.abs(v.z - cz) < 0.05).map((v) => v.y));
      const pitch = (cams.tcam.pitchDeg * Math.PI) / 180;
      const tanV = Math.tan(((cams.tcam.fov / 2) * Math.PI) / 180);
      const inView = body.filter((v) => {
        if (v.y < roof + 0.05 || Math.abs(v.z - cz) > 1) return false;
        const fwd = (v.y - cy) * Math.sin(pitch) + (v.z - cz) * Math.cos(pitch);
        const up = (v.y - cy) * Math.cos(pitch) - (v.z - cz) * Math.sin(pitch);
        return fwd > 0.01 && Math.abs(up / fwd) < tanV && Math.abs((v.x - cx) / fwd) < (tanV * 16) / 9;
      });
      check("T-cam 15-30 cm over the roof under it, nothing standing over the roof in its view (the GLB's over an aerial's tip)",
        cy - roof >= 0.15 && cy - roof <= 0.3 && inView.length === 0,
        `${fmt(cy - roof, 3)} m over the roof at ${fmt(roof, 3)} m, ${inView.length} vertices in view; the GLB's at ${fmt(cams.tcam.pos[1], 3)} m`);
    }
  }
}

console.log('\n== Balance of performance (gt-bop.ts)');
{
  // The car that races is its data on the series' spec tyre: every compound's μ × the line's grip, nothing else moved
  const k = GT_BOP['porsche-911-rsr']?.gripScale ?? 1;
  const off: string[] = [];
  for (const [slot, tyre] of Object.entries(C.tyreCompounds)) {
    const data = D.tyreCompounds[slot as keyof typeof D.tyreCompounds];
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
  check(`the wheel's full force the data's × ${k}`, Math.abs(ffbRef(C) / ffbRef(D) - k) < 1e-12, `${fmt(ffbRef(D), 0)} → ${fmt(ffbRef(C), 1)} Nm`);
  const rest = (c: CarPhysicsConfig) => JSON.stringify({ ...c, tyreCompounds: 0, chassis: { ...c.chassis, ffbReferenceNm: 0 } });
  check("the rest the data's: weight, engine, aero, chassis, the tyres' load sensitivity, heat and wear",
    withoutMu(C.tyreCompounds) === withoutMu(D.tyreCompounds) && rest(C) === rest(D),
    `${fmt(C.chassis.totalMassKg, 0)} kg, ${fmt(Math.max(...C.engine.powerCurve.map(([, v]) => v)), 0)} kW at the curve's peak`);
}

console.log('\n== Autopilot round Rwanda against the M6 and the AMG');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('911 RSR Rwanda laps', glb);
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
    const r = lap(createPorsche911RsrSim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    // On the mod's tyres it ran the M6's pace, 5 % behind the AMG. Its balance of performance (gt-bop.ts) gives a driver
    // the AMG's pace; the autopilot trails it by more, and by more in some cars than others, so the window is the
    // class's: never ahead of the AMG, under 6 % behind it (2.5 % on its 13 % more grip, 5 % without)
    check("a flying lap completes 0–6 % behind the AMG's, CG within 0.5 m of the edge and its kerb room",
      r.done && r.lapS > amg.lapS && r.lapS < amg.lapS * 1.06 &&
      Math.max(r.beyond[1], r.beyond[2]) <= 0.5 && r.beyond[0] <= 1 && r.maxSlip < 10,
      `best ${fmt(r.lapS, 2)} s vs the M6's ${fmt(m6.lapS, 2)} and the AMG's ${fmt(amg.lapS, 2)} s, top ${fmt(r.top, 0)} km/h (M6 ${fmt(m6.top, 0)}, AMG ${fmt(amg.top, 0)}), CG ${fmt(Math.max(0, r.beyond[1], r.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(r.maxSlip, 1)}°`);
  }
}

console.log('\n== Force feedback on a RISE lap');
{
  // As verify-fleet-parity.ts reads it: the autopilot's lap of the short circuit, the 98th percentile of the force
  // asked of the wheel. The class's other cars read 0.62–0.74 (the M6 0.66, the MX-5 0.62, the AMG 0.74). The band was
  // 0.55–0.65 when they read 0.57–0.62: the autopilot now corners on the grip drivers find (`AP_OWN_LAT_GAIN`), 2.7 %
  // quicker round, and this car's p98 went from 0.61 to 0.66 with it
  const riseFile = 'public/tracks/rwanda_official_short/track_data.json';
  if (!hasFile(riseFile)) {
    noteSkip('911 RSR RISE force feedback', riseFile);
  } else {
    setActiveTrack('rwanda_official_short', JSON.parse(readFileSync(riseFile, 'utf8')) as RawTrackJson);
    const sim = createPorsche911RsrSim(getActiveTrackData(1200));
    sim.setSimRealism(SIM_REALISM_FLAGS.standard);
    sim.resetToStartGrid(true);
    sim.aiAutopilot = true;
    const samples: number[] = [];
    const lap0 = sim.telemetry.lapCount;
    for (let t = 0; t < 240 && sim.telemetry.lapCount < lap0 + 1; t += 1 / 60) {
      sim.step(1 / 60, {});
      samples.push(Math.abs(sim.telemetry.ffbTorqueNorm ?? 0));
    }
    samples.sort((a, b) => a - b);
    const p98 = samples[Math.floor(0.98 * (samples.length - 1))];
    const clipped = samples.filter((f) => f >= 0.99).length / Math.max(1, samples.length);
    check('the lap p98 of the wheel force sits with the class (0.58–0.70), no clipping', sim.telemetry.lapCount === lap0 + 1 && p98 > 0.58 && p98 < 0.7 && clipped < 0.005,
      `p98 ${fmt(p98, 3)} at ${fmt(C.chassis.ffbReferenceNm!, 0)} Nm, ${fmt(clipped * 100, 2)} % clipped`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Porsche 911 RSR checks passed.');
process.exit(failures.length ? 1 : 0);
