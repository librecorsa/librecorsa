/**
 * Headless checks for the Mazda MX-5 NE GT4 (`src/lib/sim/gt3/Mx5Gt4*`): the f12026-car vehicle model on the data of
 * iballobar13's mod, a GT4 with a 2.0 L turbo four in the front, a six-speed sequential box, double wishbones on
 * progressive springs and 51 % of its sprung weight on the front wheels.
 *
 *   npx tsx scripts/verify/verify-mx5-gt4.ts
 *
 * The config against the mod's data (when this machine has it, `REALISM_REF`), the engine and its turbo (the boost law
 * through its gas curve, the spool-up and the run-down), at rest, the suspension geometry, the aero against speed, the
 * launch and straight line, braking, cornering against its g-g-v table, the fuel, the gear changes, the ported body and
 * its liveries (when this copy has them), then autopilot laps of Rwanda against the M6 and the AMG (the M4 GT3 drives
 * on the AMG's physics). The ranges are what the mod's data gives, not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, springForce, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { turboBoostAsked, turboSteadyBoost, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { MX5_GT4_CONFIG, MX5_GT4_ELECTRONICS } from '../../src/lib/sim/gt3/Mx5Gt4Config';
import { MX5_GT4_PROFILE_CAR, MX5_GT4_SIM_PROFILE, createMx5Gt4Sim } from '../../src/lib/sim/gt3/Mx5Gt4Sim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { AC_PHYSICS_HZ } from '../../src/lib/sim/ac-physics-rate';
import { CARS } from '../../src/lib/cars/car-registry';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { steadyRamp } from '../lib/handling-tests';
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

const C = MX5_GT4_CONFIG as unknown as CarPhysicsConfig;
const K = MX5_GT4_CONFIG;
const E = MX5_GT4_ELECTRONICS;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const TURBO = K.engine.turbo!;
const LIMITER = C.gearbox.gears.redline_rpm;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The turbo's boost as a share of its 1.1 bar, from the gauge */
const boostOf = (c: VehiclePhysics) => (c.turboBoostBar - 1) / TURBO.displayMaxBoostBar;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs, stop?: (car: VehiclePhysics, t: number) => boolean): number {
  let t = 0;
  while (t < seconds) {
    car.step(DT, drive(car, t));
    t += DT;
    if (stop?.(car, t)) break;
  }
  return t;
}

/** In `gear` at a speed held constant, so the rpm stays put while the turbo works (top gear: the rears never spin) */
function heldIn(gear: number, rpm: number): { car: VehiclePhysics; hold: (c: VehiclePhysics) => false } {
  const v = rpm / rpmAt(1, gear);
  const car = makeCar();
  car.reset(0, 0, 0, v);
  car.gear = gear;
  return { car, hold: (c) => (c.velocity.setLength(v), false) };
}

const pad = createFlatTestTrack(30_000, 3000);

console.log("\n== Against the mod's data");
{
  const mod = new ModData(modDir('ib13_mazda_mx5_ne_gt4'));
  if (!mod.present) {
    console.log("SKIP  the mod's data isn't on this machine (REALISM_REF/mods/ib13_mazda_mx5_ne_gt4)");
  } else {
    const wrong: string[] = [];
    let n = 0;
    const eq = (name: string, ours: number, theirs: number, tol = 1e-6) => {
      n++;
      if (!(Number.isFinite(ours) && Number.isFinite(theirs) && Math.abs(ours - theirs) <= tol * Math.max(1, Math.abs(theirs)))) wrong.push(`${name} (ours ${ours}, the data's ${theirs})`);
    };
    const num = (file: string, sec: string, key: string) => mod.num(file, sec, key);
    eq('TOTALMASS', MASS, num('car.ini', 'BASIC', 'TOTALMASS'));
    eq('STEER_RATIO', MX5_GT4_SIM_PROFILE.steerRatio!, num('car.ini', 'CONTROLS', 'STEER_RATIO'));
    eq('WHEELBASE', C.chassis.wheelbase, num('suspensions.ini', 'BASIC', 'WHEELBASE'));
    eq('CG_LOCATION', C.chassis.frontWeightFraction, num('suspensions.ini', 'BASIC', 'CG_LOCATION'));
    eq('MINIMUM (idle)', C.engine.idleRpm, num('engine.ini', 'ENGINE_DATA', 'MINIMUM'));
    eq('LIMITER', LIMITER, num('engine.ini', 'ENGINE_DATA', 'LIMITER'));
    eq('LIMITER_HZ', 1 / C.engine.limiterCutS!, num('engine.ini', 'ENGINE_DATA', 'LIMITER_HZ'));
    eq('ALTITUDE_SENSITIVITY', C.engine.airDensitySensitivity ?? NaN, num('engine.ini', 'ENGINE_DATA', 'ALTITUDE_SENSITIVITY'));
    // The turbo: its cap is the lower of MAX_BOOST and WASTEGATE; its lags as time constants at the data's 333 Hz
    const t0 = (key: string) => num('engine.ini', 'TURBO_0', key);
    eq('TURBO MAX_BOOST', TURBO.maxBoost, Math.min(t0('MAX_BOOST'), t0('WASTEGATE')));
    eq('TURBO DISPLAY_MAX_BOOST', TURBO.displayMaxBoostBar, t0('DISPLAY_MAX_BOOST'));
    eq('TURBO REFERENCE_RPM', TURBO.referenceRpm, t0('REFERENCE_RPM'));
    eq('TURBO GAMMA', TURBO.gamma, t0('GAMMA'));
    eq('TURBO LAG_DN', TURBO.spoolDownS, 1 / ((1 - t0('LAG_DN')) * AC_PHYSICS_HZ), 1e-3);
    // The boost law reads the throttle through EXT_GAS_CURVE
    const gas = mod.lut(mod.text('engine.ini', 'TURBO_0', 'EXT_GAS_CURVE'));
    for (const p of [0, 0.2, 0.3, 0.5, 0.8, 1]) eq(`TURBO EXT_GAS_CURVE at ${p}`, lutAt(TURBO.gasCurve ?? [], p), lutAt(gas, p), 1e-6);
    // Gearing
    C.gearbox.ratios.forEach((r, i) => eq(`GEAR_${i + 1}`, r, num('drivetrain.ini', 'GEARS', `GEAR_${i + 1}`)));
    eq('GEAR_R', C.gearbox.reverse ?? NaN, Math.abs(num('drivetrain.ini', 'GEARS', 'GEAR_R')));
    eq('FINAL', C.gearbox.finalDrive, num('drivetrain.ini', 'GEARS', 'FINAL'));
    eq('AUTO_SHIFTER UP', C.gearbox.gears.upshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'UP'));
    eq('AUTO_SHIFTER DOWN', C.gearbox.gears.downshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'DOWN'));
    eq('CHANGE_DN_TIME', C.gearbox.downshiftTimeS ?? NaN, num('drivetrain.ini', 'GEARBOX', 'CHANGE_DN_TIME') / 1000);
    // The shifts the control unit makes: the dogs out and the cut on an up-shift, its clutch on both, the blip down
    const ms = (sec: string, key: string) => num('drivetrain.ini', sec, key) / 1000;
    const dn = C.gearbox.downshift!;
    eq('CHANGE_UP_TIME', C.gearbox.upshiftNeutralS ?? NaN, ms('GEARBOX', 'CHANGE_UP_TIME'));
    eq('AUTO_CUTOFF_TIME', C.gearbox.upshiftCutS ?? NaN, ms('GEARBOX', 'AUTO_CUTOFF_TIME'));
    eq('UPSHIFT_PROFILE POINT_1', C.gearbox.upshiftClutch?.releaseS ?? NaN, ms('UPSHIFT_PROFILE', 'POINT_1'));
    eq('UPSHIFT_PROFILE POINT_2', C.gearbox.upshiftClutch?.homeS ?? NaN, ms('UPSHIFT_PROFILE', 'POINT_2'));
    eq('DOWNSHIFT_PROFILE POINT_1', dn.clutchReleaseS, ms('DOWNSHIFT_PROFILE', 'POINT_1'));
    eq('DOWNSHIFT_PROFILE POINT_2', dn.clutchHomeS, ms('DOWNSHIFT_PROFILE', 'POINT_2'));
    eq('AUTOBLIP LEVEL', dn.blip?.level ?? NaN, num('drivetrain.ini', 'AUTOBLIP', 'LEVEL'));
    eq('AUTOBLIP POINT_0', dn.blip?.riseS ?? NaN, ms('AUTOBLIP', 'POINT_0'));
    eq('DOWNSHIFT_PROTECTION OVERREV', dn.overRevRpm ?? NaN, num('drivetrain.ini', 'DOWNSHIFT_PROTECTION', 'OVERREV'));
    eq('CLUTCH MAX_TORQUE', C.clutch.maxTorqueNm, num('drivetrain.ini', 'CLUTCH', 'MAX_TORQUE'));
    // Springs at the wheel and their progression, the anti-roll bars
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const s = C.suspensions[axle];
      eq(`${sec} SPRING_RATE`, s.springs.wheel_rate, num('suspensions.ini', sec, 'SPRING_RATE'));
      // The data's corrected form (FIX_PROGRESSIVE_RATE=1): the shared spring takes half its rate rise
      eq(`${sec} PROGRESSIVE_SPRING_RATE`, 2 * (s.springs.progressiveRate ?? NaN), num('suspensions.ini', sec, 'PROGRESSIVE_SPRING_RATE'));
      eq(`${sec} STATIC_CAMBER`, s.staticCamber, num('suspensions.ini', sec, 'STATIC_CAMBER'));
    }
    eq('ARB FRONT', C.suspensions.front.arb, num('suspensions.ini', 'ARB', 'FRONT'));
    eq('ARB REAR', C.suspensions.rear.arb, num('suspensions.ini', 'ARB', 'REAR'));
    // Brakes
    eq('MAX_TORQUE', C.brakes.maxTorqueNm, num('brakes.ini', 'DATA', 'MAX_TORQUE'));
    eq('FRONT_SHARE', C.brakes.front_bias, num('brakes.ini', 'DATA', 'FRONT_SHARE'));
    // The tyre's peak μ at FZ0 is its load table's there
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const model = axle === 'front' ? DRY.modelData : { ...DRY.modelData, ...DRY.rearOverride?.modelData };
      const fz0 = num('tyres.ini', sec, 'FZ0');
      eq(`tyre ${sec} RADIUS`, DRY[axle].radius, num('tyres.ini', sec, 'RADIUS'));
      eq(`tyre ${sec} WIDTH`, DRY[axle].width, num('tyres.ini', sec, 'WIDTH'));
      eq(`tyre ${sec} FZ0`, model.Fz0, fz0);
      eq(`tyre ${sec} μ at FZ0 from DY_CURVE`, model.Dy0, lutAt(mod.lutOf('tyres.ini', sec, 'DY_CURVE'), fz0), 1e-4);
      eq(`tyre ${sec} μ at FZ0 from DX_CURVE`, model.Dx0, lutAt(mod.lutOf('tyres.ini', sec, 'DX_CURVE'), fz0), 1e-4);
    }
    // The driver aids' defaults and rates
    const el = (sec: string, key: string) => num('electronics.ini', sec, key);
    eq('ABS SLIP_RATIO_LIMIT', E.absDefault, el('ABS', 'SLIP_RATIO_LIMIT'));
    eq('ABS RATE_HZ', E.absRateHz, el('ABS', 'RATE_HZ'));
    eq('TC SLIP_RATIO_LIMIT', E.tcDefault, el('TRACTION_CONTROL', 'SLIP_RATIO_LIMIT'));
    eq('TC RATE_HZ', E.tcRateHz, el('TRACTION_CONTROL', 'RATE_HZ'));
    eq('TC MIN_SPEED_KMH', E.tcMinSpeedKmh, el('TRACTION_CONTROL', 'MIN_SPEED_KMH'));
    // The garage's ranges [setup.ini]
    const st = (sec: string, key: string) => num('setup.ini', sec, key);
    const P = MX5_GT4_SIM_PROFILE;
    eq('setup PRESSURE MIN', P.coldPsiRange[0], st('PRESSURE_LF', 'MIN'));
    eq('setup PRESSURE MAX', P.coldPsiRange[1], st('PRESSURE_LF', 'MAX'));
    eq('setup CAMBER front MIN', P.frontCamberRange[0], st('CAMBER_LF', 'MIN'));
    eq('setup CAMBER front MAX', P.frontCamberRange[1], st('CAMBER_LF', 'MAX'));
    eq('setup CAMBER rear MIN', P.rearCamberRange[0], st('CAMBER_LR', 'MIN'));
    eq('setup CAMBER rear MAX', P.rearCamberRange[1], st('CAMBER_LR', 'MAX'));
    // The rear wing's packages sit on its setup steps and inside its range
    for (const [preset, [, rear]] of Object.entries(P.aeroPackagesDeg)) {
      const pos = C.aero.wings.find((w) => w.name === 'REAR_WING')!.angleDeg + rear;
      const step = st('WING_2', 'STEP');
      eq(`${preset} rear wing on a setup step`, Math.abs(pos / step - Math.round(pos / step)) < 1e-9 && pos >= st('WING_2', 'MIN') && pos <= st('WING_2', 'MAX') ? 1 : 0, 1);
    }
    eq('FUEL CONSUMPTION', P.fuelLPerS1000Rpm!, num('car.ini', 'FUEL', 'CONSUMPTION'));
    check(`${n} values as the data has them`, wrong.length === 0, wrong.length ? wrong.join('; ') : '');
  }
}

console.log('\n== Engine and turbo');
{
  // (throttle through the gas curve × rpm / 2240)^2.3 of the 1.1 bar [TURBO_0, EXT_GAS_CURVE]
  const share = (rpm: number, plate: number) => turboBoostAsked(TURBO, rpm, plate) / TURBO.maxBoost;
  const steady = (rpm: number) => turboSteadyBoost(TURBO, rpm) / TURBO.maxBoost;
  check('boost law: full from 2240 rpm, 0.24 at the 1210 rpm idle, none under 30 % throttle', Math.abs(steady(2240) - 1) < 1e-9 &&
    Math.abs(steady(1210) - 0.243) < 0.005 && share(6000, 0.29) === 0 && share(6000, 1) === 1,
    `${fmt(steady(1210), 3)} at idle, ${fmt(share(6000, 0.29), 3)} at 29 % throttle, ${fmt(share(5000, 0.5), 3)} at half throttle and 5000 rpm`);
  // Floored from a lift at 5000 rpm in sixth: to 63 % of full on the data's spool-up there
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 3, () => ({ throttle: 0, brake: 0, steer: 0 }), hold);
    const b0 = boostOf(car);
    let t63 = NaN;
    run(car, 3, () => ({ throttle: 1, brake: 0, steer: 0 }), (c, t) => {
      hold(c);
      if (Number.isNaN(t63) && boostOf(c) >= b0 + 0.632 * (1 - b0)) t63 = t;
      return !Number.isNaN(t63);
    });
    const up = TURBO.spoolUpS;
    check(`spool-up at 5000 rpm: 63 % of the way to full in ${fmt(0.74 * up)}–${fmt(1.49 * up)} s`, b0 < 0.05 && t63 > 0.74 * up && t63 < 1.49 * up, `${fmt(t63)} s from ${fmt(b0, 2)}, at ${fmt(car.rpm, 0)} rpm`);
  }
  // Steady at 5000 rpm on 30 % pedal (45 % throttle through throttle.lut) the gauge reads what the law asks for through
  // the gas curve: under a fifth of the boost
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 5, () => ({ throttle: 0.3, brake: 0, steer: 0 }), hold);
    const want = share(car.rpm, lerp(C.engine.throttleResponseCurve!, 0.3));
    check("30 % pedal at 5000 rpm: the gauge reads the law's share", Math.abs(car.rpm - 5000) < 150 && want > 0.1 && want < 0.25 && Math.abs(boostOf(car) - want) < 0.03,
      `${fmt(boostOf(car), 3)} vs ${fmt(want, 3)} at ${fmt(car.rpm, 0)} rpm`);
  }
  // Run-down on a lift from full boost: to 37 % of it in the data's 0.40 s (LAG_DN 0.9925 at 333 Hz)
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 4, () => ({ throttle: 1, brake: 0, steer: 0 }), hold);
    const b0 = boostOf(car);
    let t37 = NaN;
    run(car, 2, () => ({ throttle: 0, brake: 0, steer: 0 }), (c, t) => {
      hold(c);
      if (Number.isNaN(t37) && boostOf(c) <= 0.368 * b0) t37 = t;
      return !Number.isNaN(t37);
    });
    const down = TURBO.spoolDownS;
    check(`run-down on a lift: 37 % of full in ${fmt(0.76 * down)}–${fmt(1.33 * down)} s`, b0 > 0.97 && t37 > 0.76 * down && t37 < 1.33 * down, `${fmt(t37)} s from ${fmt(b0, 2)}`);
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
  check('the weight split the data gives (≈ 50.7 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  check("rides at the data's pickup heights (70 / 92 mm)", Math.abs(t.aeroHeightFront - K.aero.front_target_height) < 0.005 && Math.abs(t.aeroHeightRear - K.aero.rear_target_height) < 0.005,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm`);
  // The progressive springs: k·x + ½·p·x² on the rod length and the static offset carries each corner's load
  const sprung = (axle: 'front' | 'rear') => {
    const s = C.suspensions[axle];
    const x = s.springs.wheel_rate > 0 ? (axle === 'front' ? 0.07 : 0.055) : 0;
    return { lin: s.springs.wheel_rate * x, prog: springForce(x, s.springs) };
  };
  const f = sprung('front');
  check('the springs stiffen with travel as PROGRESSIVE_SPRING_RATE gives', f.prog > f.lin && Math.abs(f.prog - f.lin - 0.5 * 123_000 * 0.07 ** 2) < 1, `${fmt(f.prog, 0)} N vs ${fmt(f.lin, 0)} N linear at the 70 mm rod`);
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
    // CL·A ≈ 1.21 and CD·A ≈ 0.87 at rest: the splitter and diffuser gain a little as the car squats
    check(`at ${kmh} km/h CL·A 1.1–1.4 m², CD·A 0.8–0.95 m², 40–50 % on the front`, m.clA > 1.1 && m.clA < 1.4 && m.cdA > 0.8 && m.cdA < 0.95 && m.bal > 40 && m.bal < 50,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}, ${fmt(m.bal, 1)} % front, at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createMx5Gt4Sim(pad);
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
  // 1195 kg on ≈ 233 kW at the wheels, 0.68 g of traction at 54 km/h (measure-ggv): a GT4's 4–5 s
  check('0-100 km/h 4.0–5.0 s flat out with the TC (cold tyres)', t100 > 4.0 && t100 < 5.0, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed: the 7500 rpm limiter in sixth, unless power and drag stop it first
  const cdA = MX5_GT4_PROFILE_CAR.dragCoef / (0.5 * 1.06);
  let vTop = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = 0.5 * RHO * cdA * v * v + 0.012 * (MASS * 9.81 + 0.5 * RHO * 1.21 * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vTop = v;
  }
  check('top speed within 3 % of what gearing, the limiter, power and drag give', Math.abs(vmax / 3.6 / vTop - 1) < 0.03, `${fmt(vmax, 1)} km/h vs ${fmt(vTop * 3.6, 0)}`);
  check("the plan's top speed is the car's (≤ 1 % under it)", MX5_GT4_PROFILE_CAR.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(MX5_GT4_PROFILE_CAR.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (preset: 'pro' | 'semi_pro', kmh: number) => {
    const sim = createMx5Gt4Sim(pad);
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
  const abs = stop('semi_pro', 200);
  const raw = stop('pro', 200);
  check('200→0 km/h with the ABS: 90–130 m', abs.dist > 90 && abs.dist < 130, `${fmt(abs.dist, 1)} m with ABS, ${fmt(raw.dist, 1)} m on the pro dials (max lock ${fmt(raw.lock)})`);
  // The plan's stop from 200 km/h at the pad's air, its μ eased by load as the plan eases it
  const pm = MX5_GT4_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const cd = (pm.dragCoef * RHO) / 1.06;
  let planned = 0;
  for (let v = 200 / 3.6; v > 1; v -= 0.05) {
    const mu = plannedMu({ ...pm, downforceCoef: cl }, pm.muLong, v);
    const grip = mu * (9.81 + (cl * v * v) / pm.massKg);
    const decel = Math.min(grip, pm.maxBrakeForceN / pm.massKg) + (cd * v * v) / pm.massKg;
    planned += (v * 0.05) / decel;
  }
  check('the braking line never plans shorter than the car stops', planned >= abs.dist * 0.97, `${fmt(planned, 1)} m planned vs ${fmt(abs.dist, 1)} m stopped`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['mx5-gt4'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createMx5Gt4Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds it reaches (to 234 km/h)
  const pm = MX5_GT4_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const over = table.speedsMs.flatMap((s, i) => {
    if (s > pm.vMaxMs) return [];
    const n = 1 + (cl * s * s) / (pm.massKg * 9.81);
    return [(plannedMu({ ...pm, downforceCoef: cl }, pm.muLat, s) * n) / table.latG[i]];
  });
  check('the plan corners on 97–100 % of the grip the car has at every speed', over.every((r) => r > 0.97 && r < 1.005), over.map((r) => fmt(r * 100, 0)).join(' / ') + ' %');
}

console.log("\n== Fuel and aids from the car's data");
{
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createMx5Gt4Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * MX5_GT4_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
  // Pro starts on the TC level nearest the data's 15 % and on the loosest ABS level at or under its 14 % (levels index
  // the tables from the most intrusive, 12)
  const P = MX5_GT4_SIM_PROFILE.assistDials.pro;
  const tc = E.tcLevels[12 - P.tcLevel];
  const abs = E.absLevels[12 - P.absLevel];
  const nearest = (table: readonly number[], v: number) => table.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b), table[0]);
  check("Pro's TC is the level nearest the data's, its ABS the loosest at or under the data's", tc === nearest(E.tcLevels, E.tcDefault) && abs === Math.max(...E.absLevels.filter((x) => x <= E.absDefault)),
    `TC ${fmt(tc * 100, 1)} % (data ${fmt(E.tcDefault * 100, 0)} %), ABS ${fmt(abs * 100, 1)} % (data ${fmt(E.absDefault * 100, 0)} %)`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createMx5Gt4Sim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third from 120 km/h lands at ≈ 6400 rpm, as the M6's test lands at 6500 of its 7000. The data's 30 % blip
  // (the M6's is 60 %) leaves the clutch most of the engine to lift, and the light rear axle takes it: the rears slip
  // ≈ 11 % and the car is tugged ≈ 0.4 g, where the M6's slip 2 %
  const d = measureDownshift((t) => createMx5Gt4Sim(t), 120, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 14 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.14 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/mx5-gt4/model/mx5-gt4.glb';
  if (!hasFile(glb)) {
    noteSkip('MX-5 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (2.39 m, 0.318 / 0.325 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = CARS.find((c) => c.id === 'mx5-gt4')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/mx5-gt4/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('7 liveries, every file present', skins.length === 7 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : skins.map((s) => s.id).join(', '));
  }
}

console.log('\n== Autopilot round Rwanda against the M6 and the AMG');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('MX-5 Rwanda laps', glb);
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
    const m = lap(createMx5Gt4Sim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    // A GT4: a third less power for its weight than the GT3s and the grip of a harder slick
    check("a flying lap completes 4–14 % behind the M6's and 10–22 % behind the AMG's, CG within 0.5 m of the edge and its kerb room",
      m.done && m.lapS > m6.lapS * 1.04 && m.lapS < m6.lapS * 1.14 && m.lapS > amg.lapS * 1.1 && m.lapS < amg.lapS * 1.22 &&
      Math.max(m.beyond[1], m.beyond[2]) <= 0.5 && m.beyond[0] <= 1 && m.maxSlip < 10,
      `best ${fmt(m.lapS, 2)} s vs the M6's ${fmt(m6.lapS, 2)} and the AMG's ${fmt(amg.lapS, 2)} s, top ${fmt(m.top, 0)} km/h (M6 ${fmt(m6.top, 0)}, AMG ${fmt(amg.top, 0)}), CG ${fmt(Math.max(0, m.beyond[1], m.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(m.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Mazda MX-5 NE GT4 checks passed.');
process.exit(failures.length ? 1 : 0);
