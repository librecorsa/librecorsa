/**
 * Headless checks for the Ferrari 488 GTE Evo (`src/lib/sim/gt3/Ferrari488Gte*`): the f12026-car vehicle model on the
 * data of Yezhrod's mod, a 2018 GTE with a twin-turbo 3.9 L V8 behind the driver, a six-speed sequential box, double
 * wishbones all round, 46 % of its weight on the front wheels, traction control and no ABS.
 *
 *   npx tsx scripts/verify/verify-ferrari-488-gte.ts
 *
 * The config against the mod's data (when this machine has it, `REALISM_REF`), the engine and its turbos (the boost law,
 * the spool-up and the run-down), at rest, the suspension geometry, the aero against speed, the launch and straight
 * line (sixth to 290 km/h on the 11:35 final drive), braking (the AI's stops, and the player's ABS aid on a car without one), cornering against its g-g-v table, the
 * brakes, fuel and aids, the gear changes, the ported body and its liveries (when this copy has them), then autopilot
 * laps of Rwanda against the M6 and the AMG (the M4 GT3 drives on the AMG's physics). The ranges are what the mod's data
 * gives, not tuned to these numbers.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { turboBoostAsked, turboSteadyBoost, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { FERRARI_488_GTE_CONFIG, FERRARI_488_GTE_ELECTRONICS } from '../../src/lib/sim/gt3/Ferrari488GteConfig';
import { FERRARI_488_GTE_PROFILE_CAR, FERRARI_488_GTE_SIM_PROFILE, createFerrari488GteSim } from '../../src/lib/sim/gt3/Ferrari488GteSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { FACTORY_PRO_DIALS } from '../../src/lib/sim/effective-assists';
import { AC_PHYSICS_HZ } from '../../src/lib/sim/ac-physics-rate';
import { CARS } from '../../src/lib/cars/car-registry';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { createFlatTestTrack } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { steadyRamp } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { evaluateBrakePadMuFactor } from '../../src/lib/sim/brake-physics';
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

const C = FERRARI_488_GTE_CONFIG as unknown as CarPhysicsConfig;
const K = FERRARI_488_GTE_CONFIG;
const E = FERRARI_488_GTE_ELECTRONICS;
const P = FERRARI_488_GTE_SIM_PROFILE;
const PM = FERRARI_488_GTE_PROFILE_CAR;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const TURBO = K.engine.turbo!;
const LIMITER = C.gearbox.gears.redline_rpm;
/** The plan's downforce and drag per (m/s)² at the pad's sea-level air */
const CL = (PM.downforceCoef * RHO) / 1.06;
const CD = (PM.dragCoef * RHO) / 1.06;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The turbos' boost as a share of their 1.0 bar together, from the gauge */
const boostOf = (c: VehiclePhysics) => ((c.turboBoostBar - 1) * TURBO.maxBoost) / TURBO.displayMaxBoostBar;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs, stop?: (car: VehiclePhysics, t: number) => boolean): number {
  let t = 0;
  while (t < seconds) {
    car.step(DT, drive(car, t));
    t += DT;
    if (stop?.(car, t)) break;
  }
  return t;
}

/** In `gear` at a speed held constant, so the rpm stays put while the turbos work (top gear: the rears never spin) */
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
  const mod = new ModData(modDir('yzd_ferrari_488_gte_evo'));
  if (!mod.present) {
    console.log("SKIP  the mod's data isn't on this machine (REALISM_REF/mods/yzd_ferrari_488_gte_evo)");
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
    eq('WHEELBASE', C.chassis.wheelbase, num('suspensions.ini', 'BASIC', 'WHEELBASE'));
    eq('CG_LOCATION', C.chassis.frontWeightFraction, num('suspensions.ini', 'BASIC', 'CG_LOCATION'));
    eq('MINIMUM (idle)', C.engine.idleRpm, num('engine.ini', 'ENGINE_DATA', 'MINIMUM'));
    eq('LIMITER', LIMITER, num('engine.ini', 'ENGINE_DATA', 'LIMITER'));
    // One cycle of the data's limiter: how long the limiter counts as at work (it no longer shuts the throttle for it)
    eq('LIMITER_HZ', 1 / C.engine.limiterCutS!, num('engine.ini', 'ENGINE_DATA', 'LIMITER_HZ'));
    eq('ALTITUDE_SENSITIVITY', C.engine.airDensitySensitivity ?? NaN, num('engine.ini', 'ENGINE_DATA', 'ALTITUDE_SENSITIVITY'));
    // The two turbos as one: each boosts MAX_BOOST × (throttle × rpm / REFERENCE_RPM)^GAMMA up to its wastegate, so
    // together they reach the sum of their caps where each meets its own; their lags as time constants at 333 Hz
    let cap = 0;
    for (const sec of ['TURBO_0', 'TURBO_1']) {
      const t = (key: string) => num('engine.ini', sec, key);
      const own = Math.min(t('MAX_BOOST'), t('WASTEGATE'));
      cap += own;
      eq(`${sec} full at the combined law's reference rpm`, TURBO.referenceRpm, t('REFERENCE_RPM') * (own / t('MAX_BOOST')) ** (1 / t('GAMMA')), 1e-5);
      eq(`${sec} GAMMA`, TURBO.gamma, t('GAMMA'));
      eq(`${sec} LAG_UP`, TURBO.spoolUpS, 1 / ((1 - t('LAG_UP')) * AC_PHYSICS_HZ), 1e-3);
      eq(`${sec} LAG_DN`, TURBO.spoolDownS, 1 / ((1 - t('LAG_DN')) * AC_PHYSICS_HZ), 1e-3);
    }
    eq('TURBO_0 + TURBO_1 boost', TURBO.maxBoost, cap);
    eq('TURBO_0 + TURBO_1 DISPLAY_MAX_BOOST', TURBO.displayMaxBoostBar, num('engine.ini', 'TURBO_0', 'DISPLAY_MAX_BOOST') + num('engine.ini', 'TURBO_1', 'DISPLAY_MAX_BOOST'));
    // Gearing
    C.gearbox.ratios.forEach((r, i) => eq(`GEAR_${i + 1}`, r, num('drivetrain.ini', 'GEARS', `GEAR_${i + 1}`)));
    eq('GEAR_R', C.gearbox.reverse ?? NaN, Math.abs(num('drivetrain.ini', 'GEARS', 'GEAR_R')));
    // The data's 14:48 ran out of revs at 269 km/h: the game runs the longer 11:35 (290 km/h, checked below)
    eq("FINAL: the data's 14:48, which the game lengthens to 11:35", (C.gearbox.finalDrive * 11 * 48) / (35 * 14), num('drivetrain.ini', 'GEARS', 'FINAL'), 1e-4);
    eq('AUTO_SHIFTER UP', C.gearbox.gears.upshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'UP'));
    eq('AUTO_SHIFTER DOWN', C.gearbox.gears.downshift_rpm, num('drivetrain.ini', 'AUTO_SHIFTER', 'DOWN'));
    eq('CHANGE_DN_TIME', C.gearbox.downshiftTimeS ?? NaN, num('drivetrain.ini', 'GEARBOX', 'CHANGE_DN_TIME') / 1000);
    // The shifts the control unit makes: the dogs out and the cut on an up-shift (no clutch: UPSHIFT_PROFILE NONE), its
    // clutch and blip down
    const ms = (sec: string, key: string) => num('drivetrain.ini', sec, key) / 1000;
    const dn = C.gearbox.downshift!;
    eq('CHANGE_UP_TIME', C.gearbox.upshiftNeutralS ?? NaN, ms('GEARBOX', 'CHANGE_UP_TIME'));
    eq('AUTO_CUTOFF_TIME', C.gearbox.upshiftCutS ?? NaN, ms('GEARBOX', 'AUTO_CUTOFF_TIME'));
    eq('UPSHIFT_PROFILE NONE: no clutch on an up-shift', C.gearbox.upshiftClutch === undefined ? 1 : 0, mod.text('drivetrain.ini', 'AUTOCLUTCH', 'UPSHIFT_PROFILE') === 'NONE' ? 1 : 0);
    eq('DOWNSHIFT_PROFILE POINT_1', dn.clutchReleaseS, ms('DOWNSHIFT_PROFILE', 'POINT_1'));
    eq('DOWNSHIFT_PROFILE POINT_2', dn.clutchHomeS, ms('DOWNSHIFT_PROFILE', 'POINT_2'));
    eq('AUTOBLIP LEVEL', dn.blip?.level ?? NaN, num('drivetrain.ini', 'AUTOBLIP', 'LEVEL'));
    eq('AUTOBLIP POINT_0', dn.blip?.riseS ?? NaN, ms('AUTOBLIP', 'POINT_0'));
    eq('DOWNSHIFT_PROTECTION OVERREV', dn.overRevRpm ?? NaN, num('drivetrain.ini', 'DOWNSHIFT_PROTECTION', 'OVERREV'));
    eq('CLUTCH MAX_TORQUE', C.clutch.maxTorqueNm, num('drivetrain.ini', 'CLUTCH', 'MAX_TORQUE'));
    // The differential's ramps and preload
    const diff = C.differential.settings as { power: number; coast: number; preload: number };
    eq('DIFFERENTIAL POWER', diff.power, num('drivetrain.ini', 'DIFFERENTIAL', 'POWER'));
    eq('DIFFERENTIAL COAST', diff.coast, num('drivetrain.ini', 'DIFFERENTIAL', 'COAST'));
    eq('DIFFERENTIAL PRELOAD', diff.preload, num('drivetrain.ini', 'DIFFERENTIAL', 'PRELOAD'));
    // Springs at the wheel, camber, the anti-roll bars
    for (const [axle, sec] of [['front', 'FRONT'], ['rear', 'REAR']] as const) {
      const s = C.suspensions[axle];
      eq(`${sec} SPRING_RATE`, s.springs.wheel_rate, num('suspensions.ini', sec, 'SPRING_RATE'));
      eq(`${sec} PROGRESSIVE_SPRING_RATE`, s.springs.progressiveRate ?? 0, num('suspensions.ini', sec, 'PROGRESSIVE_SPRING_RATE'));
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
    // The driver aids: traction control as the data sets it, and an ABS unit that isn't fitted (PRESENT=0)
    const el = (sec: string, key: string) => num('electronics.ini', sec, key);
    eq('ABS PRESENT (none: pro has no ABS)', FACTORY_PRO_DIALS['ferrari-488-gte'].absLevel, el('ABS', 'PRESENT'));
    eq('TC PRESENT (pro starts on it)', FACTORY_PRO_DIALS['ferrari-488-gte'].tcLevel > 0 ? 1 : 0, el('TRACTION_CONTROL', 'PRESENT'));
    eq('ABS SLIP_RATIO_LIMIT', E.absDefault, el('ABS', 'SLIP_RATIO_LIMIT'));
    eq('ABS RATE_HZ', E.absRateHz, el('ABS', 'RATE_HZ'));
    eq('TC SLIP_RATIO_LIMIT', E.tcDefault, el('TRACTION_CONTROL', 'SLIP_RATIO_LIMIT'));
    eq('TC RATE_HZ', E.tcRateHz, el('TRACTION_CONTROL', 'RATE_HZ'));
    eq('TC MIN_SPEED_KMH', E.tcMinSpeedKmh, el('TRACTION_CONTROL', 'MIN_SPEED_KMH'));
    // The garage's ranges [setup.ini]
    const st = (sec: string, key: string) => num('setup.ini', sec, key);
    eq('setup PRESSURE MIN', P.coldPsiRange[0], st('PRESSURE_LF', 'MIN'));
    eq('setup PRESSURE MAX', P.coldPsiRange[1], st('PRESSURE_LF', 'MAX'));
    eq('setup CAMBER front MIN', P.frontCamberRange[0], st('CAMBER_LF', 'MIN'));
    eq('setup CAMBER front MAX', P.frontCamberRange[1], st('CAMBER_LF', 'MAX'));
    eq('setup CAMBER rear MIN', P.rearCamberRange[0], st('CAMBER_LR', 'MIN'));
    eq('setup CAMBER rear MAX', P.rearCamberRange[1], st('CAMBER_LR', 'MAX'));
    // The aero packages put the front element and the rear wing on their setup steps, inside their ranges
    for (const [preset, [front, rear]] of Object.entries(P.aeroPackagesDeg)) {
      for (const [name, sec, delta] of [['FRONT_WING', 'WING_1', front], ['REAR_WING', 'WING_2', rear]] as const) {
        const pos = C.aero.wings.find((w) => w.name === name)!.angleDeg + delta;
        const lo = st(sec, 'MIN');
        const step = st(sec, 'STEP');
        eq(`${preset} ${name} on a setup step`, Math.abs((pos - lo) / step - Math.round((pos - lo) / step)) < 1e-9 && pos >= lo && pos <= st(sec, 'MAX') ? 1 : 0, 1);
      }
    }
    eq('FUEL CONSUMPTION', P.fuelLPerS1000Rpm!, num('car.ini', 'FUEL', 'CONSUMPTION'));
    check(`${n} values as the data has them`, wrong.length === 0, wrong.length ? wrong.join('; ') : '');
  }
}

console.log('\n== Engine and turbos');
{
  // Together: 1.0 × (throttle × rpm / 2475)², each turbo's 0.5 wastegate met at 3500 / √2 rpm [TURBO_0, TURBO_1]
  check('boost law: full from 2475 rpm, 0.86 at the 2300 rpm idle, 0.37 at half throttle and 3000', Math.abs(turboSteadyBoost(TURBO, 2475) - 1) < 1e-3 &&
    Math.abs(turboSteadyBoost(TURBO, 2300) - 0.864) < 0.005 && Math.abs(turboBoostAsked(TURBO, 3000, 0.5) - 0.367) < 0.005,
    `${fmt(turboSteadyBoost(TURBO, 2300), 3)} at idle, ${fmt(turboBoostAsked(TURBO, 3000, 0.5), 3)} at half throttle`);
  // Floored from a long lift at 5000 rpm in sixth (the boost takes 4.3 s to fall to 37 %): to 63 % of full on the
  // data's 0.23 s there (LAG_UP 0.987 at 333 Hz)
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 15, () => ({ throttle: 0, brake: 0, steer: 0 }), hold);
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
  // Run-down on a lift from full boost: to 37 % of it in the data's 4.3 s (LAG_DN 0.9993 at 333 Hz), so the boost
  // outlasts a lift through a fast corner
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 4, () => ({ throttle: 1, brake: 0, steer: 0 }), hold);
    const b0 = boostOf(car);
    let t37 = NaN;
    run(car, 10, () => ({ throttle: 0, brake: 0, steer: 0 }), (c, t) => {
      hold(c);
      if (Number.isNaN(t37) && boostOf(c) <= 0.368 * b0) t37 = t;
      return !Number.isNaN(t37);
    });
    const down = TURBO.spoolDownS;
    check(`run-down on a lift: 37 % of full in ${fmt(0.76 * down)}–${fmt(1.33 * down)} s`, b0 > 0.97 && t37 > 0.76 * down && t37 < 1.33 * down, `${fmt(t37)} s from ${fmt(b0, 2)}`);
  }
  // The crank's peak: power.lut's 350 Nm at the wheels before the boost, doubled by the full 1.0 bar, through 92 %
  const peak = Math.max(...C.engine.powerCurve.filter(([rpm]) => rpm > 0).map(([rpm]) => crankNm(rpm)));
  check('crank torque peaks near 760 Nm (350 Nm at the wheels × 2 / 0.92)', Math.abs(peak - 761) < 15, `${fmt(peak, 0)} Nm, ${fmt(Math.max(...C.engine.powerCurve.map(([, kw]) => kw)), 0)} kW`);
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
  check("rides at the data's pickup heights (60 / 57 mm)", Math.abs(t.aeroHeightFront - K.aero.front_target_height) < 0.005 && Math.abs(t.aeroHeightRear - K.aero.rear_target_height) < 0.005,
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
    return { clA: t.downforceN / q, cdA: t.dragN / q, front: t.aeroHeightFront, rear: t.aeroHeightRear, bal: t.AERO_BALANCE };
  };
  // The plan's CL·A 3.63 m² and CD·A 1.10 m² are the car's mean from 120 to 270 km/h. The mod's aero carries most of it
  // on the rear wing and diffusers: 36-39 % on the front
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  for (const kmh of [120, 230]) {
    const m = at(kmh);
    check(`at ${kmh} km/h CL·A and CD·A within 5 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²), 34–40 % front`,
      Math.abs(m.clA / planClA - 1) < 0.05 && Math.abs(m.cdA / planCdA - 1) < 0.05 && m.bal > 34 && m.bal < 40,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)}, ${fmt(m.bal, 1)} % front, at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createFerrari488GteSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  for (let t = 0; t < 70; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  // 1315 kg on ≈ 400 kW at the wheels, 1.1 g of traction at 54 km/h (measure-ggv)
  check('0-100 km/h 2.8–3.8 s flat out with the TC (cold tyres)', t100 > 2.8 && t100 < 3.8, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed: the 6810 rpm limiter in sixth, unless power and drag stop it first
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
  // The 11:35 final drive (35 / 11 = 3.1818): sixth runs to 290 km/h at the limiter, which the car reaches in still air
  // on its power and drag and holds there (it ran out of revs at 269 km/h on the data's 14:48)
  check('the 11:35 final drive: flat out in sixth it tops out at 288–291 km/h, on the limiter', Math.abs(C.gearbox.finalDrive - 35 / 11) < 1e-4 && vmax > 288 && vmax < 291 && sim.telemetry.gear === 6 && sim.telemetry.rpm > LIMITER * 0.995 && sim.telemetry.rpm <= LIMITER * 1.005,
    `${fmt(vmax, 1)} km/h, ${fmt(sim.telemetry.rpm, 0)} rpm of ${LIMITER} in gear ${sim.telemetry.gear}`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createFerrari488GteSim(pad);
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
  // The AI's stops (its table at the semi-pro preset's level), the stops the braking line is planned for: the player's
  // semi-pro ABS is a driver aid on a car without one, checked below
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 200);
  // 3800 Nm on 1315 kg, 61 % of it on the front [spec brakes.ini]. The car has no ABS: on pro a full pedal locks the
  // wheels it puts too much torque on
  check("200→0 km/h with the ABS (the AI's): 85–115 m, straight (body slip under 3°)", abs200.dist > 85 && abs200.dist < 115 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, slip ratio ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of body slip)`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createFerrari488GteSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['ferrari-488-gte'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createFerrari488GteSim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds, at the speeds it reaches (to 270 km/h)
  const over = table.speedsMs.flatMap((s, i) => {
    if (s > PM.vMaxMs) return [];
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return [(plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i]];
  });
  check('the plan corners on 93–100 % of the grip the car has at every speed', over.every((r) => r > 0.93 && r < 1.005), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // The data's pad curve (TEMPS_FRONT PERF_CURVE): 80 % cold, 98 % at 150 °C, its best from 300 to 680 °C, 70 % at 1000
  const temps = [0, 150, 300, 680, 1000];
  const want = [0.8, 0.98, 1, 1, 0.7];
  const pads = temps.map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check("the pads grip on the data's temperature curve", pads.every((v, i) => Math.abs(v - want[i]) < 0.01), temps.map((t, i) => `${t} °C ${fmt(pads[i])}`).join(' / '));
  // Both tables on the shared scale from the slick's own peak slips (abs-levels.ts, tc-levels.ts): the ABS on the
  // front's brake peak, the TC on the driven rear's, TC 1 at the data's loosest switch position, 18 % (traction_control.lut)
  const car = makeCar();
  const [front, , rear] = car.wheels;
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * front.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.18, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(front.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createFerrari488GteSim(pad);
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
  // Pro starts on the TC level nearest the data's 11 % and without ABS (levels index the tables from the most intrusive,
  // 12)
  const pro = P.assistDials.pro;
  const tc = E.tcLevels[12 - pro.tcLevel];
  const nearest = (table: readonly number[], v: number) => table.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b), table[0]);
  check("Pro's TC is the level nearest the data's, and it has no ABS", tc === nearest(E.tcLevels, E.tcDefault) && pro.absLevel === 0 && FACTORY_PRO_DIALS['ferrari-488-gte'].tcLevel === pro.tcLevel,
    `TC ${pro.tcLevel}: ${fmt(tc * 100, 1)} % (data ${fmt(E.tcDefault * 100, 0)} %), ABS ${pro.absLevel}`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createFerrari488GteSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createFerrari488GteSim(t), 120, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 14 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.14 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/ferrari-488-gte/model/ferrari-488-gte.glb';
  if (!hasFile(glb)) {
    noteSkip('488 GTE ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; partVariants?: Record<string, string[]> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii near the physics' (2.70 m, 0.340 / 0.355 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    const skins = CARS.find((c) => c.id === 'ferrari-488-gte')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/ferrari-488-gte/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('80 liveries, every file present', skins.length === 80 && missing.length === 0, missing.length ? `missing ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}` : `${skins.length} liveries`);
    // The 2018-2020 cars ran without the later roof antenna: their skins hide it, the model shows it on the others
    const wec = skins.filter((s) => s.variant === 'wec').map((s) => s.id);
    const antenna = extras?.partVariants?.PART_488_gte_antenna_j_2_main;
    check('the 2018-2020 liveries (21) wear the car without the later antenna', wec.length === 21 && wec.every((id) => /^20(18|19|20)_/.test(id)) && antenna?.join() === 'base',
      `${wec.length} liveries on "wec", the antenna on ${antenna?.join(', ') ?? 'nothing'}`);
  }
}

console.log('\n== Autopilot round Rwanda against the M6 and the AMG');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('488 GTE Rwanda laps', glb);
  } else {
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
    const f = lap(createFerrari488GteSim(track, root));
    const m6 = lap(createBmwM6Gt3Sim(track, root));
    const amg = lap(createAmgGt3Sim(track, root));
    check("a flying lap completes within 4 % of the M6's and the AMG's, CG within 0.5 m of the edge and its kerb room",
      f.done && Math.abs(f.lapS / m6.lapS - 1) < 0.04 && Math.abs(f.lapS / amg.lapS - 1) < 0.04 &&
      Math.max(f.beyond[1], f.beyond[2]) <= 0.5 && f.beyond[0] <= 1 && f.maxSlip < 10,
      `best ${fmt(f.lapS, 2)} s vs the M6's ${fmt(m6.lapS, 2)} and the AMG's ${fmt(amg.lapS, 2)} s, top ${fmt(f.top, 0)} km/h (M6 ${fmt(m6.top, 0)}, AMG ${fmt(amg.top, 0)}), CG ${fmt(Math.max(0, f.beyond[1], f.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(f.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Ferrari 488 GTE Evo checks passed.');
process.exit(failures.length ? 1 : 0);
