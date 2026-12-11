/**
 * Headless checks for the Nissan GT-R NISMO GT1 (`src/lib/sim/gt3/NissanGtrGt1*`): the f12026-car vehicle model on the
 * data of Yezhrod's 2010 car, a 5.6 L V8 in the front driving the rear wheels through a six-speed sequential box, on
 * double wishbones and GT1 slicks, with traction control and no ABS.
 *
 *   npx tsx scripts/verify/verify-nissan-gtr-gt1.ts
 *
 * The config against the mod's data (when this machine has it, `REALISM_REF`), at rest, the suspension geometry, the
 * aero against speed, the launch and straight line, braking (no spin with the rears locked on the pro dials), cornering
 * against its g-g-v table, its answer to the wheel and to the throttle mid-corner, the fuel and aids, the gear changes,
 * the ported body and its liveries (when this copy has them), then autopilot laps of Rwanda against the M6 and the AMG,
 * the Zonda's printed beside them. The ranges are what the mod's data gives, not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { NISSAN_GTR_GT1_CONFIG, NISSAN_GTR_GT1_DATA_CONFIG, NISSAN_GTR_GT1_ELECTRONICS } from '../../src/lib/sim/gt3/NissanGtrGt1Config';
import { GT_BOP } from '../../src/lib/sim/gt3/gt-bop';
import { NISSAN_GTR_GT1_PROFILE_CAR, NISSAN_GTR_GT1_SIM_PROFILE, createNissanGtrGt1Sim } from '../../src/lib/sim/gt3/NissanGtrGt1Sim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createZondaC12rSim } from '../../src/lib/sim/proto/ZondaC12rSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { anyCarById } from '../../src/lib/cars/car-registry';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { midCorner, steadyRamp, steerFor, stepSteer } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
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

const C = NISSAN_GTR_GT1_CONFIG as unknown as CarPhysicsConfig;
/** The car as its mod's data has it, before its balance of performance (gt-bop.ts) */
const D = NISSAN_GTR_GT1_DATA_CONFIG as unknown as CarPhysicsConfig;
const K = NISSAN_GTR_GT1_CONFIG;
const E = NISSAN_GTR_GT1_ELECTRONICS;
const P = NISSAN_GTR_GT1_SIM_PROFILE;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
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
  const mod = new ModData(modDir('Yzd_Nissan_GTR_R35_GT1'));
  if (!mod.present) {
    console.log("SKIP  the mod's data isn't on this machine (REALISM_REF/mods/Yzd_Nissan_GTR_R35_GT1)");
  } else {
    const wrong: string[] = [];
    let n = 0;
    const eq = (name: string, ours: number, theirs: number, tol = 1e-6) => {
      n++;
      if (!(Number.isFinite(ours) && Number.isFinite(theirs) && Math.abs(ours - theirs) <= tol * Math.max(1, Math.abs(theirs)))) wrong.push(`${name} (ours ${ours}, the data's ${theirs})`);
    };
    const num = (file: string, sec: string, key: string) => mod.num(file, sec, key);
    eq('TOTALMASS', MASS, num('car.ini', 'BASIC', 'TOTALMASS'));
    eq('STEER_RATIO', P.steerRatio!, Math.abs(num('car.ini', 'CONTROLS', 'STEER_RATIO')));
    eq('STEER_LOCK', C.chassis.maxRoadWheelDeg * P.steerRatio!, num('car.ini', 'CONTROLS', 'STEER_LOCK'));
    eq('WHEELBASE', C.chassis.wheelbase, num('suspensions.ini', 'BASIC', 'WHEELBASE'));
    eq('CG_LOCATION', C.chassis.frontWeightFraction, num('suspensions.ini', 'BASIC', 'CG_LOCATION'));
    eq('TRACK FRONT', C.chassis.trackWidthFront, num('suspensions.ini', 'FRONT', 'TRACK'));
    eq('TRACK REAR', C.chassis.trackWidthRear, num('suspensions.ini', 'REAR', 'TRACK'));
    eq('HUB_MASS FRONT', C.chassis.unsprungMassFront, num('suspensions.ini', 'FRONT', 'HUB_MASS'));
    eq('HUB_MASS REAR', C.chassis.unsprungMassRear, num('suspensions.ini', 'REAR', 'HUB_MASS'));
    eq('MINIMUM (idle)', C.engine.idleRpm, num('engine.ini', 'ENGINE_DATA', 'MINIMUM'));
    eq('LIMITER', LIMITER, num('engine.ini', 'ENGINE_DATA', 'LIMITER'));
    eq('LIMITER_HZ', 1 / C.engine.limiterCutS!, num('engine.ini', 'ENGINE_DATA', 'LIMITER_HZ'));
    eq('ALTITUDE_SENSITIVITY', C.engine.airDensitySensitivity ?? NaN, num('engine.ini', 'ENGINE_DATA', 'ALTITUDE_SENSITIVITY'));
    eq('engine + gearbox INERTIA', C.engine.inertia, num('engine.ini', 'ENGINE_DATA', 'INERTIA') + num('drivetrain.ini', 'GEARBOX', 'INERTIA'));
    eq('COAST_REF TORQUE at RPM', lutAt(C.engine.coastCurve, num('engine.ini', 'COAST_REF', 'RPM')), num('engine.ini', 'COAST_REF', 'TORQUE'));
    // The wheel torque the curve gives back through the driveline, at every point of power.lut
    const power = mod.lut('power.lut');
    for (const [rpm, nm] of power) if (rpm > 0) eq(`power.lut at ${rpm} rpm`, crankNm(rpm) * C.gearbox.efficiency, nm, 1e-3);
    // Gearing
    C.gearbox.ratios.forEach((r, i) => eq(`GEAR_${i + 1}`, r, num('drivetrain.ini', 'GEARS', `GEAR_${i + 1}`)));
    eq('GEAR_R', C.gearbox.reverse ?? NaN, Math.abs(num('drivetrain.ini', 'GEARS', 'GEAR_R')));
    eq('FINAL', C.gearbox.finalDrive, num('drivetrain.ini', 'GEARS', 'FINAL'));
    // Up where its AI goes up: the auto-shifter's 7900 is past the limiter
    eq('ai.ini GEARS UP', C.gearbox.gears.upshift_rpm, num('ai.ini', 'GEARS', 'UP'));
    eq('AUTO_SHIFTER DOWN', C.gearbox.gears.downshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'DOWN'));
    const ms = (sec: string, key: string) => num('drivetrain.ini', sec, key) / 1000;
    const dn = C.gearbox.downshift!;
    eq('CHANGE_DN_TIME', C.gearbox.downshiftTimeS ?? NaN, ms('GEARBOX', 'CHANGE_DN_TIME'));
    eq('CHANGE_UP_TIME', C.gearbox.upshiftNeutralS ?? NaN, ms('GEARBOX', 'CHANGE_UP_TIME'));
    eq('AUTO_CUTOFF_TIME', C.gearbox.upshiftCutS ?? NaN, ms('GEARBOX', 'AUTO_CUTOFF_TIME'));
    eq('DOWNSHIFT_PROFILE POINT_1', dn.clutchReleaseS, ms('DOWNSHIFT_PROFILE', 'POINT_1'));
    eq('DOWNSHIFT_PROFILE POINT_2', dn.clutchHomeS, ms('DOWNSHIFT_PROFILE', 'POINT_2'));
    eq('AUTOBLIP LEVEL', dn.blip?.level ?? NaN, num('drivetrain.ini', 'AUTOBLIP', 'LEVEL'));
    eq('AUTOBLIP POINT_0', dn.blip?.riseS ?? NaN, ms('AUTOBLIP', 'POINT_0'));
    eq('DOWNSHIFT_PROTECTION OVERREV', dn.overRevRpm ?? NaN, num('drivetrain.ini', 'DOWNSHIFT_PROTECTION', 'OVERREV'));
    eq('CLUTCH MAX_TORQUE', C.clutch.maxTorqueNm, num('drivetrain.ini', 'CLUTCH', 'MAX_TORQUE'));
    eq('AUTOCLUTCH MIN_RPM', C.clutch.biteRpm ?? NaN, num('drivetrain.ini', 'AUTOCLUTCH', 'MIN_RPM'));
    eq('AUTOCLUTCH MAX_RPM', C.clutch.lockRpm ?? NaN, num('drivetrain.ini', 'AUTOCLUTCH', 'MAX_RPM'));
    const diff = C.differential.settings as { power: number; coast: number; preload: number };
    eq('DIFFERENTIAL POWER', diff.power, num('drivetrain.ini', 'DIFFERENTIAL', 'POWER'));
    eq('DIFFERENTIAL COAST', diff.coast, num('drivetrain.ini', 'DIFFERENTIAL', 'COAST'));
    eq('DIFFERENTIAL PRELOAD', diff.preload, num('drivetrain.ini', 'DIFFERENTIAL', 'PRELOAD'));
    // Springs, camber, dampers and the anti-roll bars
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const s = C.suspensions[axle];
      const d = C.suspensions.dampers_controller[axle];
      eq(`${sec} SPRING_RATE`, s.springs.wheel_rate, num('suspensions.ini', sec, 'SPRING_RATE'));
      eq(`${sec} STATIC_CAMBER`, s.staticCamber, num('suspensions.ini', sec, 'STATIC_CAMBER'));
      eq(`${sec} BUMP_STOP_RATE`, s.bumpStop.rate, num('suspensions.ini', sec, 'BUMP_STOP_RATE'));
      eq(`${sec} DAMP_BUMP`, d.base.slow_bump, num('suspensions.ini', sec, 'DAMP_BUMP'));
      eq(`${sec} DAMP_FAST_BUMP`, d.base.fast_bump, num('suspensions.ini', sec, 'DAMP_FAST_BUMP'));
      eq(`${sec} DAMP_REBOUND`, d.base.slow_rebound, num('suspensions.ini', sec, 'DAMP_REBOUND'));
      eq(`${sec} DAMP_FAST_REBOUND`, d.base.fast_rebound, num('suspensions.ini', sec, 'DAMP_FAST_REBOUND'));
      eq(`${sec} DAMP_FAST_BUMPTHRESHOLD`, d.fastThresholdMs ?? NaN, num('suspensions.ini', sec, 'DAMP_FAST_BUMPTHRESHOLD'));
      eq(`${sec} DAMP_FAST_REBOUNDTHRESHOLD`, d.fastReboundThresholdMs ?? NaN, num('suspensions.ini', sec, 'DAMP_FAST_REBOUNDTHRESHOLD'));
    }
    eq('ARB FRONT', C.suspensions.front.arb, num('suspensions.ini', 'ARB', 'FRONT'));
    eq('ARB REAR', C.suspensions.rear.arb, num('suspensions.ini', 'ARB', 'REAR'));
    // Brakes
    eq('MAX_TORQUE', C.brakes.maxTorqueNm, num('brakes.ini', 'DATA', 'MAX_TORQUE'));
    eq('FRONT_SHARE', C.brakes.front_bias, num('brakes.ini', 'DATA', 'FRONT_SHARE'));
    eq('ADJUST_STEP', (C.brakes.ebbStep ?? NaN) * 100, num('brakes.ini', 'DATA', 'ADJUST_STEP'));
    // The three carried compounds: the data's Soft (its default), Medium and Hard
    for (const [slot, idx] of [['soft', 1], ['medium', 2], ['hard', 3]] as const) {
      const tyre = D.tyreCompounds[D.compoundSlots[slot]]!;
      for (const [axle, base] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
        const sec = `${base}_${idx}`;
        const model = axle === 'front' ? tyre.modelData : { ...tyre.modelData, ...tyre.rearOverride?.modelData };
        const camber = axle === 'front' ? tyre.camberData : { ...tyre.camberData, ...tyre.rearOverride?.camberData };
        const t = (key: string) => num('tyres.ini', sec, key);
        eq(`${sec} RADIUS`, tyre[axle].radius, t('RADIUS'));
        eq(`${sec} WIDTH`, tyre[axle].width, t('WIDTH'));
        eq(`${sec} RIM_RADIUS`, tyre[axle].rimRadius ?? NaN, t('RIM_RADIUS'));
        eq(`${sec} FZ0`, model.Fz0, t('FZ0'));
        eq(`${sec} DY_REF`, model.Dy0, t('DY_REF'));
        eq(`${sec} DX_REF`, model.Dx0, t('DX_REF'));
        eq(`${sec} LS_EXPY`, model.lsExpY ?? NaN, t('LS_EXPY'));
        eq(`${sec} LS_EXPX`, model.lsExpX ?? NaN, t('LS_EXPX'));
        eq(`${sec} FRICTION_LIMIT_ANGLE`, model.friction_limit_angle ?? NaN, t('FRICTION_LIMIT_ANGLE'));
        eq(`${sec} XMU`, model.curveFullness ?? NaN, t('XMU'));
        eq(`${sec} FLEX_GAIN`, model.peakSlipLoadGain ?? NaN, t('FLEX_GAIN'));
        eq(`${sec} CX_MULT`, model.longStiffnessMult ?? NaN, t('CX_MULT'));
        eq(`${sec} FALLOFF_LEVEL`, model.falloff_level ?? NaN, t('FALLOFF_LEVEL'));
        eq(`${sec} FALLOFF_SPEED`, model.falloff_slope ?? NaN, t('FALLOFF_SPEED'));
        eq(`${sec} RELAXATION_LENGTH`, model.relaxationLengthY ?? NaN, t('RELAXATION_LENGTH'));
        eq(`${sec} SPEED_SENSITIVITY`, model.speedSensitivity ?? NaN, t('SPEED_SENSITIVITY'));
        eq(`${sec} CAMBER_GAIN`, camber?.camberGain ?? NaN, t('CAMBER_GAIN'));
        eq(`${sec} DCAMBER_0`, camber?.dcamber0 ?? NaN, t('DCAMBER_0'));
        eq(`${sec} DCAMBER_1`, camber?.dcamber1 ?? NaN, t('DCAMBER_1'));
        eq(`${sec} PRESSURE_STATIC`, tyre.pressureData?.setPsi ?? NaN, t('PRESSURE_STATIC'));
        eq(`${sec} PRESSURE_IDEAL`, tyre.pressureData?.optimalPsi ?? NaN, t('PRESSURE_IDEAL'));
      }
    }
    eq('COMPOUND_DEFAULT is the soft', 1, num('tyres.ini', 'COMPOUND_DEFAULT', 'INDEX'));
    // Each aero element where the data puts it, at its angle; the rear wing's tables as the data has them
    const wings = C.aero.wings;
    for (let i = 0; i < 4; i++) {
      const w = wings[i];
      const [, y, z] = mod.vec('aero.ini', `WING_${i}`, 'POSITION');
      eq(`WING_${i} POSITION z`, w.positionZ, z);
      eq(`WING_${i} POSITION y`, w.dragY ?? NaN, y);
      eq(`WING_${i} ANGLE`, w.angleDeg, num('aero.ini', `WING_${i}`, 'ANGLE'));
      eq(`WING_${i} area`, w.area, num('aero.ini', `WING_${i}`, 'CHORD') * num('aero.ini', `WING_${i}`, 'SPAN'));
    }
    const rearWing = wings.find((w) => w.name === 'REAR_WING')!;
    for (const a of [0, 4, 8, 9, 12, 16]) {
      eq(`rear wing CL at ${a}°`, lutAt(rearWing.lutAOA_CL, a), lutAt(mod.lut('wing_rear_aoa_cl.lut'), a) * num('aero.ini', 'WING_2', 'CL_GAIN'));
      eq(`rear wing CD at ${a}°`, lutAt(rearWing.lutAOA_CD, a), lutAt(mod.lut('wing_rear_aoa_cd.lut'), a) * num('aero.ini', 'WING_2', 'CD_GAIN'));
    }
    // The driver aids: TC as the data has it, and the ABS it doesn't have
    const el = (sec: string, key: string) => num('electronics.ini', sec, key);
    eq('ABS PRESENT (none)', 0, el('ABS', 'PRESENT'));
    eq('ABS SLIP_RATIO_LIMIT', E.absDefault, el('ABS', 'SLIP_RATIO_LIMIT'));
    eq('ABS RATE_HZ', E.absRateHz, el('ABS', 'RATE_HZ'));
    eq('TC PRESENT', 1, el('TRACTION_CONTROL', 'PRESENT'));
    eq('TC SLIP_RATIO_LIMIT', E.tcDefault, el('TRACTION_CONTROL', 'SLIP_RATIO_LIMIT'));
    eq('TC RATE_HZ', E.tcRateHz, el('TRACTION_CONTROL', 'RATE_HZ'));
    eq('TC MIN_SPEED_KMH', E.tcMinSpeedKmh, el('TRACTION_CONTROL', 'MIN_SPEED_KMH'));
    // TC 1 is the data's loosest switch position [traction_control.lut]
    const positions = mod.lut('traction_control.lut').map(([, v]) => v);
    eq('TC 1 at the loosest position', E.tcLevels[11], Math.max(...positions), 1e-3);
    // The garage's ranges [setup.ini]
    const st = (sec: string, key: string) => num('setup.ini', sec, key);
    eq('setup PRESSURE MIN', P.coldPsiRange[0], st('PRESSURE_LF', 'MIN'));
    eq('setup PRESSURE MAX', P.coldPsiRange[1], st('PRESSURE_LF', 'MAX'));
    eq('setup CAMBER front MIN', P.frontCamberRange[0], st('CAMBER_LF', 'MIN'));
    eq('setup CAMBER front MAX', P.frontCamberRange[1], st('CAMBER_LF', 'MAX'));
    eq('setup CAMBER rear MIN', P.rearCamberRange[0], st('CAMBER_LR', 'MIN'));
    // Up to the static camber, which the data sets outside its own setup range [est]
    eq('setup CAMBER rear MAX (its static camber)', P.rearCamberRange[1], Math.max(st('CAMBER_LR', 'MAX'), num('suspensions.ini', 'REAR', 'STATIC_CAMBER')));
    eq('FUEL CONSUMPTION', P.fuelLPerS1000Rpm!, num('car.ini', 'FUEL', 'CONSUMPTION'));
    eq('FUELTANK POSITION z', C.chassis.fuelTank?.z ?? NaN, mod.vec('car.ini', 'FUELTANK', 'POSITION')[2]);
    eq('FUELTANK POSITION y', C.chassis.fuelTank?.y ?? NaN, mod.vec('car.ini', 'FUELTANK', 'POSITION')[1]);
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
  check('the weight split the data gives (≈ 53.6 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  check("rides at the data's pickup heights (94 / 126 mm)", Math.abs(t.aeroHeightFront - K.aero.front_target_height) < 0.005 && Math.abs(t.aeroHeightRear - K.aero.rear_target_height) < 0.005,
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
    return { clA: t.downforceN / q, cdA: t.dragN / q, front: t.aeroHeightFront, rear: t.aeroHeightRear, bal: t.AERO_BALANCE };
  };
  for (const kmh of [120, 230]) {
    const m = at(kmh);
    // CL·A ≈ 2.09 and CD·A ≈ 0.54 at rest, 34 % on the front (the elements' sum at the pickup heights)
    check(`at ${kmh} km/h CL·A 1.95–2.25 m², CD·A 0.5–0.58 m², 31–38 % on the front`, m.clA > 1.95 && m.clA < 2.25 && m.cdA > 0.5 && m.cdA < 0.58 && m.bal > 31 && m.bal < 38,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}, ${fmt(m.bal, 1)} % front, at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the data's TC in (semi-pro)
  const sim = createNissanGtrGt1Sim(pad);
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
  // 1325 kg on ≈ 393 kW at the wheels, 0.9 g of traction at 54 km/h (measure-ggv): a GT car's 3–4 s
  check('0-100 km/h 3.0–4.0 s flat out with the TC', t100 > 3.0 && t100 < 4.0, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed: the 7250 rpm limiter in sixth, unless power and drag stop it first
  const cdA = NISSAN_GTR_GT1_PROFILE_CAR.dragCoef / (0.5 * 1.06);
  const clA = NISSAN_GTR_GT1_PROFILE_CAR.downforceCoef / (0.5 * 1.06);
  let vTop = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = 0.5 * RHO * cdA * v * v + 0.012 * (MASS * 9.81 + 0.5 * RHO * clA * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vTop = v;
  }
  check('top speed within 3 % of what gearing, the limiter, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.03, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)}`);
  check("the plan's top speed is the car's (≤ 1 % under it)", NISSAN_GTR_GT1_PROFILE_CAR.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(NISSAN_GTR_GT1_PROFILE_CAR.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (preset: 'pro' | 'semi_pro', kmh: number) => {
    const sim = createNissanGtrGt1Sim(pad);
    sim.assistPreset = preset;
    sim.teleportToDistance(1000, kmh / 3.6);
    const s0 = sim.sMeters;
    let lock = 0;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, { brake: 1 });
      if (sim.telemetry.speedKmh > 30) {
        lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
        slip = Math.max(slip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
      }
    }
    return { dist: sim.sMeters - s0, lock, slip, lateral: Math.abs(sim.lateralOffsetM) };
  };
  const abs = stop('semi_pro', 200);
  const raw = stop('pro', 200);
  // 111 m on the mod's tyres, 106 m on its balance of performance's 9 % more grip (gt-bop.ts)
  check('200→0 km/h with the ABS: 100–130 m', abs.dist > 100 && abs.dist < 130, `${fmt(abs.dist, 1)} m with ABS, ${fmt(raw.dist, 1)} m on the pro dials (max lock ${fmt(raw.lock)})`);
  // No ABS in the data: the 65 % front bias locks the rears first at low speed, and the car must still stop straight
  check('a stamp on the brakes with no ABS: straight, body slip under 3°, within 1 m of its line', raw.slip < 3 && raw.lateral < 1,
    `body slip at most ${fmt(raw.slip, 2)}°, ${fmt(raw.lateral, 2)} m off its line, ${fmt(raw.dist, 1)} m`);
  // The plan's stop from 200 km/h at the pad's air, its μ eased by load as the plan eases it
  const pm = NISSAN_GTR_GT1_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const cd = (pm.dragCoef * RHO) / 1.06;
  let planned = 0;
  for (let v = 200 / 3.6; v > 1; v -= 0.05) {
    const mu = plannedMu({ ...pm, downforceCoef: cl }, pm.muLong, v);
    const grip = mu * (9.81 + (cl * v * v) / pm.massKg);
    const decel = Math.min(grip, pm.maxBrakeForceN / pm.massKg) + (cd * v * v) / pm.massKg;
    planned += (v * 0.05) / decel;
  }
  check('the braking line never plans shorter than the car stops', planned >= Math.max(abs.dist, raw.dist) * 0.97, `${fmt(planned, 1)} m planned vs ${fmt(abs.dist, 1)} m stopped`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed)');
{
  const table = GGV_TABLES['nissan-gtr-gt1'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createNissanGtrGt1Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds it reaches
  const pm = NISSAN_GTR_GT1_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const over = table.speedsMs.flatMap((s, i) => {
    if (s > pm.vMaxMs) return [];
    const n = 1 + (cl * s * s) / (pm.massKg * 9.81);
    return [(plannedMu({ ...pm, downforceCoef: cl }, pm.muLat, s) * n) / table.latG[i]];
  });
  check('the plan corners on 97–100.5 % of the grip the car has at every speed', over.every((r) => r > 0.97 && r < 1.005), over.map((r) => fmt(r * 100, 0)).join(' / ') + ' %');
}

console.log('\n== Answer to the wheel (no aids) and to the throttle (its own TC), on the flat');
{
  const make = () => createNissanGtrGt1Sim(pad);
  // The same steps take the M6 to 6 / 26 % over its steady yaw rate and the AMG to 9 / 34 %
  for (const [kmh, minResp, maxOver] of [[110, 0.07, 15], [200, 0.04, 40]] as const) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`step steer at ${kmh} km/h: yaw rate within ${minResp}–0.2 s, overshoot under ${maxOver} %`, !st.spun && st.responseTimeS > minResp && st.responseTimeS < 0.2 && st.overshootPct < maxOver,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %`);
  }
  // Flat out at 70 % of its grip in a 70 km/h corner, the steering held, on its own TC. Pro runs TC 2 (13.1 %), the dry
  // race level nearest the data's 17 %, and holds it under 10°. TC 1 (18 %, the data's loosest switch position) on the
  // one scale lets a slide be (the slide term fades in by TC 3, F12026CarSim): the rear steps out and the TC brings it
  // back. The M6 on its TC 1 slides to ≈ 50°, the AMG to ≈ 12°. On the mod's tyres it slid to 18° 1.5 s in and was
  // back under 10° 0.9 s later; on its balance of performance's grip it holds a 9-11° drift that peaks 3 s in
  const slow = 70 / 3.6;
  const slowSteer = steerFor(steadyRamp(make, slow), 0.7);
  const powerOn = (tcLevel?: number) => {
    const sim = make();
    sim.assistPreset = 'pro';
    if (tcLevel !== undefined) sim.setLiveTuner({ tcLevel });
    sim.teleportToDistance(1500, slow, 0);
    let integ = 0.3;
    let peak = 0;
    let peakT = 0;
    let back = NaN;
    for (let t = 0; t < 7; t += DT) {
      const e = slow - sim.vxMs;
      integ = THREE.MathUtils.clamp(integ + 0.4 * e * DT, 0, 1);
      const throttle = t < 3 ? THREE.MathUtils.clamp(integ + 0.6 * e, 0, 1) : 1;
      sim.step(DT, { throttle, brake: 0, analogSteer: Math.min(1, t) * slowSteer });
      const slip = (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI;
      if (t < 3) continue;
      if (slip > peak) (peak = slip), (peakT = t), (back = NaN);
      if (peak > 10 && Number.isNaN(back) && slip < 10) back = t - peakT;
    }
    return { peak, back };
  };
  const tc2 = powerOn();
  const tc1 = powerOn(1);
  check(`power-on at 70 km/h: pro's TC ${P.assistDials.pro.tcLevel} holds it under 10°, TC 1 slides and comes back (under 25°, under 10° again within 3 s of its peak)`,
    tc2.peak < 10 && tc1.peak < 25 && (tc1.peak < 10 || tc1.back < 3),
    `TC ${P.assistDials.pro.tcLevel} peak ${fmt(tc2.peak, 1)}°; TC 1 peak ${fmt(tc1.peak, 1)}°${tc1.peak > 10 ? `, under 10° again ${fmt(tc1.back, 2)} s after it` : ''}`);
  // Lift-off and the brakes in a fast corner: it tightens its line without letting go
  const fast = 160 / 3.6;
  const fastRamp = steadyRamp(make, fast);
  const lift = midCorner(make, fast, steerFor(fastRamp, 0.7), { throttle: 0, brake: 0 });
  const trail = midCorner(make, fast, steerFor(fastRamp, 0.5), { throttle: 0, brake: 0.4 });
  check('lift-off and trail-braking at 160 km/h: no spin', !lift.spun && !trail.spun,
    `lift-off peak slip ${fmt(lift.peakSlipDeg, 1)}° (curvature ×${fmt(lift.curvatureRatio, 2)}), trail-braking ${fmt(trail.peakSlipDeg, 1)}° (×${fmt(trail.curvatureRatio, 2)})`);
}

console.log("\n== Fuel and aids from the car's data");
{
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createNissanGtrGt1Sim(pad);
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
  // Pro starts on the dry race level (TC 2-4, tc-levels.ts) nearest the data's 17 % and with no ABS, as the car has
  // none (levels index the tables from the most intrusive, 12)
  const pro = P.assistDials.pro;
  const tc = E.tcLevels[12 - pro.tcLevel];
  const race = [2, 3, 4].map((l) => E.tcLevels[12 - l]);
  const nearest = (table: readonly number[], v: number) => table.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b), table[0]);
  check("Pro's TC is the race level nearest the data's, and it has no ABS", tc === nearest(race, E.tcDefault) && pro.absLevel === 0,
    `TC ${pro.tcLevel} = ${fmt(tc * 100, 1)} % (data ${fmt(E.tcDefault * 100, 0)} %), ABS ${pro.absLevel}`);
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 18 % (traction_control.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.18, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createNissanGtrGt1Sim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third from 120 km/h lands near 5900 rpm; the data's 80 % blip spins the engine up to meet the gear
  const d = measureDownshift((t) => createNissanGtrGt1Sim(t), 120, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 14 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.14 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/nissan-gtr-gt1/model/nissan-gtr-gt1.glb';
  if (!hasFile(glb)) {
    noteSkip('GT-R GT1 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (2.59 m, 0.335 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.012 && Math.abs(extras.tyreRadius.LR - RR) < 0.012,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = anyCarById('nissan-gtr-gt1')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/nissan-gtr-gt1/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('8 liveries, every file present', skins.length === 8 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : skins.map((s) => s.id).join(', '));
  }
}

console.log('\n== Balance of performance (gt-bop.ts)');
{
  // The car that races is its data on the series' spec tyre: every compound's μ × the line's grip, nothing else moved
  const k = GT_BOP['nissan-gtr-gt1']?.gripScale ?? 1;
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
    noteSkip('GT-R GT1 Rwanda laps', glb);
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
    const g = lap(createNissanGtrGt1Sim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    const zonda = lap(createZondaC12rSim(track, root));
    // Its data gives it a third less downforce than the M6's (CL·A 2.09 m² against ≈ 3.2) and less tyre grip: it
    // corners well under the M6, for under half its drag (CD·A 0.54 m² against ≈ 1.25), so it loses in the corners what
    // it gains on the straights. Its balance of performance (gt-bop.ts) gives a driver the AMG's pace; the autopilot
    // trails it by more, and by more in some cars than others, so the window is the class's: never ahead of the AMG,
    // under 6 % behind it (4 % on its 9 % more grip)
    check("a flying lap completes 0–6 % behind the AMG's, CG within 0.5 m of the edge and its kerb room",
      g.done && g.lapS > amg.lapS && g.lapS < amg.lapS * 1.06 &&
      Math.max(g.beyond[1], g.beyond[2]) <= 0.5 && g.beyond[0] <= 1 && g.maxSlip < 10,
      `best ${fmt(g.lapS, 2)} s vs the M6's ${fmt(m6.lapS, 2)}, the AMG's ${fmt(amg.lapS, 2)} and the Zonda's ${fmt(zonda.lapS, 2)} s, top ${fmt(g.top, 0)} km/h (M6 ${fmt(m6.top, 0)}, AMG ${fmt(amg.top, 0)}, Zonda ${fmt(zonda.top, 0)}), CG ${fmt(Math.max(0, g.beyond[1], g.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(g.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Nissan GT-R NISMO GT1 checks passed.');
process.exit(failures.length ? 1 : 0);
