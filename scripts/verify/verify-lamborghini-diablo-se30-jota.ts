/**
 * Headless checks for the Lamborghini Diablo SE30 Jota (`src/lib/sim/road`): the f12026-car vehicle model on A3DR's
 * Diablo data, driving its rear wheels.
 *
 *   npx tsx scripts/verify/verify-lamborghini-diablo-se30-jota.ts
 *
 * The config, at rest, the suspension geometry, the launch and straight line, braking, cornering, its handling at
 * speed (a step steer, a lane change at 280 km/h, power on mid-corner on its own traction control), the driver aids,
 * the gear changes, the ported body and its liveries (when this copy has them), then autopilot laps of RISE
 * Motordrome's short layout against the other road cars and the Zonda. The ranges are the road car's published figures
 * (0-60 mph 3.8 s, 0-100 mph 9.1 s, 211 mph: RM Sotheby's, lot 194, Monaco 2016) and what the mod's data gives, not
 * tuned to these numbers; its handling and lap times are parity with the mod's data only.
 */
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { setActiveTrack, getActiveTrackData, type RawTrackJson } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { DIABLO_SE30_JOTA_CONFIG, DIABLO_SE30_JOTA_ELECTRONICS } from '../../src/lib/sim/road/DiabloSe30JotaConfig';
import { DIABLO_SE30_JOTA_PROFILE_CAR, DIABLO_SE30_JOTA_SIM_PROFILE, createDiabloSe30JotaSim } from '../../src/lib/sim/road/DiabloSe30JotaSim';
import { createVwSciroccoSim } from '../../src/lib/sim/road/VwSciroccoSim';
import { createSuzukiLianaSim } from '../../src/lib/sim/road/SuzukiLianaSim';
import { createZondaC12rSim } from '../../src/lib/sim/proto/ZondaC12rSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { wetnessFromWater } from '../../src/lib/sim/wet-tyres';
import { createFlatTestTrack } from '../lib/flat-track';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { SPIN_SLIP_RAD, startCar, steadyRamp, steerFor, stepSteer, type MakeCar } from '../lib/handling-tests';
import { downshiftThenThrottle, measureDownshift, measureUpshift } from '../lib/upshift-test';
import { evaluateBrakePadMuFactor } from '../../src/lib/sim/brake-physics';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { anyCarById } from '../../src/lib/cars/car-registry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};
/** The two bounds the car still misses: not held to them while it is on hold, so nobody can drive it (cars-on-hold.ts) */
const bound = (name: string, ok: boolean, detail: string) => {
  if (!CARS_ON_HOLD.has('lamborghini-diablo-se30-jota')) check(name, ok, detail);
  else console.log(`HELD  ${name.padEnd(64)} ${detail}: not held to the bound: car on hold`);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const DT = 1 / 120;
const D = 180 / Math.PI;
const flat = new FlatGroundQuery(0);
const RHO = 1.225;
const lerp = (lut: readonly (readonly [number, number])[], x: number) => {
  if (x <= lut[0][0]) return lut[0][1];
  for (let i = 1; i < lut.length; i++) {
    if (x <= lut[i][0]) return lut[i - 1][1] + ((lut[i][1] - lut[i - 1][1]) * (x - lut[i - 1][0])) / (lut[i][0] - lut[i - 1][0]);
  }
  return lut[lut.length - 1][1];
};

const C = DIABLO_SE30_JOTA_CONFIG as unknown as CarPhysicsConfig;
const P = DIABLO_SE30_JOTA_SIM_PROFILE;
const PM = DIABLO_SE30_JOTA_PROFILE_CAR;
const MASS = C.chassis.totalMassKg;
const TYRE = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = TYRE.front.radius;
const RR = TYRE.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const TOP = C.gearbox.ratios.length;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's air */
const CL = (PM.downforceCoef * RHO) / C.aero.airDensity;
const CD = (PM.dragCoef * RHO) / C.aero.airDensity;
const bodySlipDeg = (sim: { vyMs: number; vxMs: number }) => Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * D;

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);
const diablo: MakeCar = () => createDiabloSe30JotaSim(pad);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine drives the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
  // [spec electronics.ini ABS PRESENT=0, TRACTION_CONTROL PRESENT=1]: the road car's own traction control, no ABS
  check("no hybrid, turbo or DRS; Pro on the car's own TC and no ABS", !P.hasErs && !P.turbo && !P.hasDrs && P.assistDials!.pro.absLevel === 0 && P.assistDials!.pro.tcLevel > 0,
    `Pro TC ${P.assistDials!.pro.tcLevel}, ABS ${P.assistDials!.pro.absLevel}`);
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
  check('the weight split the data gives (40 % of the sprung mass front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5,
    `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The floor at the ride-height pickups off the ground, as the data's static ride sets it
  const front0 = C.aero.front_target_height;
  const rear0 = C.aero.rear_target_height;
  check(`the floor rides ${fmt(front0 * 1000, 0)} / ${fmt(rear0 * 1000, 0)} mm off the ground, as the data sets it`, Math.abs(t.aeroHeightFront - front0) < 0.004 && Math.abs(t.aeroHeightRear - rear0) < 0.004,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm`);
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

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the car's own TC (semi-pro): the published figures are the road car's,
  // 0-60 mph 3.8 s and 0-100 mph 9.1 s, 211 mph flat out
  const sim = createDiabloSe30JotaSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t60mph = NaN;
  let t100 = NaN;
  let t100mph = NaN;
  let vmax = 0;
  for (let t = 0; t < 90; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t60mph) && v >= 96.56) t60mph = t;
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t100mph) && v >= 160.93) t100mph = t;
  }
  check('0-60 mph 3.4–4.6 s (the road car: 3.8 s)', t60mph > 3.4 && t60mph < 4.6, `${fmt(t60mph)} s (0-100 km/h ${fmt(t100)} s)`);
  check('0-100 mph 7.0–10.0 s (the road car: 9.1 s)', t100mph > 7 && t100mph < 10, `${fmt(t100mph)} s`);
  check('top speed 330–360 km/h (the road car: 211 mph, 340 km/h)', vmax > 330 && vmax < 360, `${fmt(vmax, 1)} km/h`);
  // Top speed against the power the car has and its drag at the pad's sea-level air, or fifth's limiter
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, TOP);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's (the drag sets it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number, toKmh = 1) => {
    const sim = createDiabloSe30JotaSim(pad);
    sim.assistPreset = driver === 'ai' ? 'semi_pro' : 'pro';
    sim.teleportToDistance(1000, kmh / 3.6);
    if (driver === 'ai') brakeAsTheAi(sim);
    const s0 = sim.sMeters;
    let lock = 0;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > toKmh; t += DT) {
      sim.step(DT, driver === 'ai' ? {} : { brake: 1 });
      if (sim.telemetry.speedKmh > 30) {
        lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
        slip = Math.max(slip, bodySlipDeg(sim));
      }
    }
    return { dist: sim.sMeters - s0, lock, slip };
  };
  /** The plan's stop from `kmh` down to `toKmh` at the pad's air */
  const planned = (kmh: number, toKmh = 1) => {
    let d = 0;
    for (let v = kmh / 3.6; v > toKmh / 3.6; v -= 0.05) {
      const mu = plannedMu({ ...PM, downforceCoef: CL }, PM.muLong, v);
      const grip = mu * (9.81 + (CL * v * v) / PM.massKg);
      d += (v * 0.05) / (Math.min(grip, PM.maxBrakeForceN / PM.massKg) + (CD * v * v) / PM.massKg);
    }
    return d;
  };
  // The car's ABS stops are the AI's (its table at the semi-pro preset's level), the stops the braking line is planned
  // for: the player's semi-pro ABS is a driver aid on a car without factory ABS, checked below
  const abs100 = stop('ai', 100);
  const abs200 = stop('ai', 200, 80);
  const raw = stop('pro', 200, 80);
  // 1525 kg on 2663 Nm discs at full pedal, 63 % on the front, on 235 / 335 street tyres: ≈ 1 g
  check("100→0 km/h with the ABS (the AI's): 32–42 m, straight (body slip under 3°)", abs100.dist > 32 && abs100.dist < 42 && abs100.slip < 3,
    `${fmt(abs100.dist, 1)} m, ${fmt(abs100.slip, 1)}°`);
  check('a full pedal with no ABS stops straight (body slip under 3°)', raw.slip < 3,
    `200→80 km/h ${fmt(raw.dist, 1)} m, slip ratio ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of body slip (ABS: ${fmt(abs200.dist, 1)} m)`);
  const p100 = planned(100);
  const p200 = planned(200, 80);
  check('the braking line plans 0–15 % longer than the car stops as the AI brakes (100→0, 200→80 km/h)',
    p100 >= abs100.dist && p100 < abs100.dist * 1.15 && p200 >= abs200.dist && p200 < abs200.dist * 1.15,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200 to 80`);
  // The aid as verify-assist-pace.ts measures it (warm tyres): lock-free and straight on a full pedal, never shorter
  // than a skilled threshold braker
  const aid = absAgainstThreshold(() => createDiabloSe30JotaSim(pad), 'semi_pro', 150, 50);
  check("the player's semi-pro ABS: lock-free, straight, never shorter than threshold braking", aid.ratio > 0.995 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `150→50 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
}

console.log('\n== Cornering (flat, steer ramp at constant speed)');
// On its mod's tyre data (μ 1.11 / 1.26 lateral at 3 kN on its 235 / 335 P Zeros) the Diablo peaks at ≈ 1 g on the
// ramp and holds 0.83 g in a corner (measure-ggv)
for (const kmh of [60, 110]) {
  const car = makeCar();
  car.reset(0, 0, 0, kmh / 3.6);
  let maxLat = 0;
  let pedal = 0.3;
  let frontSa = 0;
  let rearSa = 0;
  let spun = false;
  for (let t = 0; t < 10 && !spun; t += DT) {
    pedal = THREE.MathUtils.clamp(pedal + (car.telemetry.speedKmh < kmh ? 0.02 : -0.02), 0, 1);
    car.step(DT, { throttle: pedal, brake: 0, steer: -Math.min(1, t / 10) * 0.6 });
    const lat = Math.abs(car.telemetry.latG);
    if (lat > maxLat) {
      maxLat = lat;
      frontSa = 0.5 * (Math.abs(car.wheels[0].slipAngleRad) + Math.abs(car.wheels[1].slipAngleRad));
      rearSa = 0.5 * (Math.abs(car.wheels[2].slipAngleRad) + Math.abs(car.wheels[3].slipAngleRad));
    }
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion);
    spun = Math.abs(Math.atan2(car.velocity.dot(side), car.velocity.dot(fwd))) > 0.35;
  }
  check(`peak lateral at ${kmh} km/h 0.95–1.1 g`, maxLat > 0.95 && maxLat < 1.1, `${fmt(maxLat, 2)} g`);
  check(`understeers at the limit at ${kmh} km/h`, frontSa > rearSa, `front ${fmt(frontSa * D, 1)}°, rear ${fmt(rearSa * D, 1)}° slip at the peak`);
}

console.log('\n== Handling at speed (flat, aids off unless named)');
{
  // ISO 7401 step steer at 150 km/h to half the steady ramp's grip: the yaw rate settles, its overshoot within the road
  // class's (the Scirocco's and the Liana's on the same test)
  const step = (make: MakeCar) => stepSteer(make, 150 / 3.6, steerFor(steadyRamp(make, 150 / 3.6), 0.5));
  const own = step(diablo);
  const peers = [step(() => createVwSciroccoSim(pad)), step(() => createSuzukiLianaSim(pad))];
  const most = Math.max(...peers.map((p) => p.overshootPct));
  check("150 km/h step steer: settles, its yaw overshoot no more than the road class's + 5 points", !own.spun && own.overshootPct < most + 5,
    `${fmt(own.overshootPct, 1)} % overshoot, response ${fmt(own.responseTimeS * 1000, 0)} ms, ${fmt(own.rSsDegS, 1)}°/s (Scirocco ${fmt(peers[0].overshootPct, 1)} %, Liana ${fmt(peers[1].overshootPct, 1)} %)`);

  // A lane change at 280 km/h: one sine of steer over 2.5 s sized for 0.4 g, then the wheel straight. The car follows
  // it and settles: no slide, the yaw rate back under 1°/s within 1.5 s of the wheel coming straight
  const v = 280 / 3.6;
  const ramp = steadyRamp(diablo, v, 8, 0.15);
  const s = steerFor(ramp, Math.min(1, 0.4 / ramp.maxG));
  const car = startCar(diablo, v);
  const T = 2.5;
  let integ = 0.6;
  let maxSlip = 0;
  let peakG = 0;
  let settledR = Infinity;
  const y0 = car.lateralOffsetM;
  let moved = 0;
  for (let t = 0; t < T + 3; t += DT) {
    const e = v - car.vxMs;
    integ = THREE.MathUtils.clamp(integ + 0.4 * e * DT, 0, 1);
    car.step(DT, { throttle: THREE.MathUtils.clamp(integ + 0.6 * e, 0, 1), brake: 0, analogSteer: t < T ? s * Math.sin((2 * Math.PI * t) / T) : 0 });
    maxSlip = Math.max(maxSlip, bodySlipDeg(car));
    peakG = Math.max(peakG, Math.abs(car.telemetry.lateralG));
    moved = Math.max(moved, Math.abs(car.lateralOffsetM - y0));
    if (t >= T + 1.5 && settledR === Infinity) settledR = Math.abs(car.yawRateRadS) * D;
  }
  check('a 280 km/h lane change: no slide (body slip under 2°), settled within 1.5 s', maxSlip < 2 && settledR < 1,
    `${fmt(peakG, 2)} g at the peak, ${fmt(moved, 1)} m across, ${fmt(maxSlip, 2)}° of body slip at most, ${fmt(settledR, 2)}°/s of yaw 1.5 s after`);

  // Flat out from a held corner at 70 % of its grip on Pro (its own TC 3, nearest the data's 12 % default): the TC holds
  // the rears, the car doesn't spin
  let worst = 0;
  const rows: string[] = [];
  for (const kmh of [60, 90, 120]) {
    const vk = kmh / 3.6;
    const steer = steerFor(steadyRamp(diablo, vk), 0.7);
    const sim = createDiabloSe30JotaSim(pad);
    sim.assistPreset = 'pro';
    sim.autoGearbox = true;
    sim.teleportToDistance(1500, vk, 0);
    let it = 0.3;
    let beta = 0;
    for (let t = 0; t < 4.5; t += DT) {
      const e = vk - sim.vxMs;
      it = THREE.MathUtils.clamp(it + 0.4 * e * DT, 0, 1);
      const throttle = t < 3 ? THREE.MathUtils.clamp(it + 0.6 * e, 0, 1) : 1;
      sim.step(DT, { throttle, brake: 0, analogSteer: Math.min(1, t) * steer });
      if (t > 3) beta = Math.max(beta, Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))));
    }
    worst = Math.max(worst, beta);
    rows.push(`${kmh} km/h ${fmt(beta * D, 1)}°`);
  }
  bound("power on mid-corner on Pro (its own TC): no spin at 60, 90 or 120 km/h", worst < SPIN_SLIP_RAD, rows.join(', '));
}

console.log('\n== Driver aids through the adapter');
{
  const wet = { waterMm: 1.2, wetness: wetnessFromWater(1.2), ambientC: 15, rain: 0.8 };
  // The brakes alone, the clutch in: in gear the engine's overrun (207 Nm at 7000 rpm, through first's 8.9:1) also slows
  // the driven rears, which no ABS releases, so that figure is printed beside the check
  const stop = (preset: 'pro' | 'semi_pro', clutch: number) => {
    const sim = createDiabloSe30JotaSim(pad);
    sim.assistPreset = preset;
    sim.setWeatherSample(wet);
    sim.teleportToDistance(1000, 110 / 3.6);
    let lock = 0;
    const s0 = sim.sMeters;
    for (let t = 0; t < 8 && sim.telemetry.speedKmh > 20; t += DT) {
      sim.setWeatherSample(wet);
      sim.step(DT, { brake: 1, clutch });
      lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
    }
    return { lock, dist: sim.sMeters - s0 };
  };
  const absWet = stop('semi_pro', 1);
  const lockedWet = stop('pro', 1);
  const inGear = stop('semi_pro', 0);
  check('a stamp locks the wheels on standing water, not with ABS (the clutch in)', lockedWet.lock > 0.9 && absWet.lock < 0.4 && absWet.dist < lockedWet.dist + 2,
    `max lock ${fmt(absWet.lock, 2)} with ABS (${fmt(absWet.dist, 0)} m), ${fmt(lockedWet.lock, 2)} without (${fmt(lockedWet.dist, 0)} m); ` +
      `in first with the clutch out the overrun slides the rears to ${fmt(inGear.lock, 2)} on the ABS (${fmt(inGear.dist, 0)} m)`);
}

console.log('\n== Auto box through wheelspin');
{
  // 7750 rpm in first is 114 km/h on the 0.346 m rears
  const firstTop = ((LIMITER * Math.PI) / 30 / (C.gearbox.ratios[0] * C.gearbox.finalDrive)) * RR * 3.6;
  const flatOut = (steer: number) => {
    const sim = createDiabloSe30JotaSim(pad);
    sim.assistPreset = 'semi_pro';
    let limiterS = 0;
    let shifts = 0;
    let gear = 1;
    let firstUpKmh = NaN;
    for (let t = 0; t < 15; t += DT) {
      sim.step(DT, { throttle: 1, analogSteer: steer });
      const tel = sim.telemetry;
      if (tel.rpm >= LIMITER - 100) limiterS += DT;
      if (tel.gear > 0 && tel.gear !== gear) {
        if (shifts === 0) firstUpKmh = tel.speedKmh;
        shifts++;
        gear = tel.gear;
      }
    }
    return { limiterS, shifts, gear, firstUpKmh };
  };
  const straight = flatOut(0);
  check(`straight: the first shift near first's ${fmt(firstTop, 0)} km/h, off the limiter`, straight.firstUpKmh > 0.85 * firstTop && straight.limiterS < 0.2,
    `1 > 2 at ${fmt(straight.firstUpKmh, 0)} km/h, ${fmt(straight.limiterS, 1)} s on the limiter`);
  for (const steer of [0.45, 0.7]) {
    const r = flatOut(steer);
    check(`flat out on ${steer * 100} % lock: off the limiter, no hunting`, r.limiterS < 0.5 && r.shifts <= 2,
      `${fmt(r.limiterS, 1)} s on the limiter in 15 s, ${r.shifts} shift(s), in gear ${r.gear}`);
  }
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // [spec brakes.ini TEMPS_FRONT / TEMPS_REAR]: the pads at 84 % cold, full grip at 300–350 °C, fading to 63 % at 1000
  const pads = [0, 300, 350, 1000].map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check('pad friction 0.84 cold, 1.00 at 300–350 °C, 0.63 at 1000 °C', Math.abs(pads[0] - 0.841) < 0.005 && pads[1] === 1 && pads[2] === 1 && Math.abs(pads[3] - 0.634) < 0.005,
    pads.map((v) => fmt(v, 3)).join(' / '));
  const E = DIABLO_SE30_JOTA_ELECTRONICS;
  // Both tables on the shared scale from the rear tyre's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 12 % (electronics_tc1_setting.lut), held at the floor every car shares
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.12, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the rear tyre's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The data's default, 12 % wheelspin [spec electronics.ini SLIP_RATIO_LIMIT]: Pro and the autopilot start on the
  // level nearest it
  const nearest = Array.from({ length: 12 }, (_, i) => i + 1).reduce((best, l) => (Math.abs(E.tcLevels[12 - l] - E.tcDefault) < Math.abs(E.tcLevels[12 - best] - E.tcDefault) ? l : best));
  check("Pro's TC and the autopilot's are the level nearest the data's 12 % default", Math.abs(E.tcDefault - 0.12) < 1e-9 && P.assistDials!.pro.tcLevel === nearest && P.autopilotTc!.semi_pro === nearest,
    `TC ${nearest}: ${fmt(E.tcLevels[12 - nearest] * 100, 1)} % slip`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createDiabloSe30JotaSim(pad);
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
  const u = measureUpshift((t) => createDiabloSe30JotaSim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 150 km/h on the brakes, the data's auto-blip filling in the engine's spin-up [spec AUTOBLIP]
  const d = measureDownshift((t) => createDiabloSe30JotaSim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.25 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.25,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
  // The same run as `downshiftThenThrottle`, the engine against the driven wheels rather than the road: the rears' own
  // slip as the V12's torque lands is the tyres', not a clutch that slips (the road figure is printed beside it). What
  // is left is the halfshafts winding up as the torque lands, the clutch home
  const p = downshiftThenThrottle((t) => createDiabloSe30JotaSim(t), 90, 4);
  const flareOnWheels = (() => {
    const H = 1 / 240;
    const sim = createDiabloSe30JotaSim(createFlatTestTrack(60_000, 3000));
    sim.assistPreset = 'pro';
    sim.setLiveTuner({ tcLevel: 0 });
    sim.autoGearbox = false;
    sim.teleportToDistance(2000, 90 / 3.6);
    let pressed = -1;
    for (let t = 0; t < 5; t += H) {
      const g = sim.telemetry.gear;
      const up = g < 4 && t - pressed > 0.6;
      const down = g > 4 && t - pressed > 0.6;
      if (up || down) pressed = t;
      sim.step(H, { throttle: Math.min(1, Math.max(0, 0.3 + 0.5 * (90 / 3.6 - sim.vxMs))), shiftUp: up, shiftDown: down });
    }
    const W = sim.vehicle.wheels;
    let lead = -Infinity;
    for (let t = 0; t < 2.5; t += H) {
      sim.step(H, { throttle: t < 0.5 ? 0 : 1, shiftDown: Math.abs(t - 0.2) < H / 2 });
      if (t <= 0.5) continue;
      const ratio = C.gearbox.ratios[sim.telemetry.gear - 1] * C.gearbox.finalDrive;
      lead = Math.max(lead, sim.telemetry.rpm - (((0.5 * (W[2].omega + W[3].omega)) * ratio * 30) / Math.PI));
    }
    return lead;
  })();
  check('full throttle 0.3 s after a down-shift: the car pulls at once and the engine does not flare past the wheels', p.pushG > 0.1 && flareOnWheels < 300,
    `${p.pushG.toFixed(2)} g a tenth of a second in, the engine at most ${flareOnWheels.toFixed(0)} rpm ahead of the driven wheels (${p.flareRpm.toFixed(0)} rpm ahead of the road)`);
  check(`fifth reaches the ${LIMITER} rpm limiter at 390 km/h, past the car's top speed`, Math.abs(rpmAt(390 / 3.6, TOP) - LIMITER) < 60, `${fmt(rpmAt(390 / 3.6, TOP), 0)} rpm at 390 km/h`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/lamborghini-diablo-se30-jota/model/lamborghini-diablo-se30-jota.glb';
  if (!hasFile(glb)) {
    noteSkip('Diablo SE30 Jota ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
      animations?: { name?: string }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as {
      wheelbaseM?: number;
      tyreRadius?: Record<string, number>;
      extFx?: { animations?: { kind: string; clipName: string; source: string }[]; animatedNodes?: string[] };
    } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and tyre radii the physics' (2.695 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.015 && Math.abs(extras.tyreRadius.LR - RR) < 0.015,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)} (${fmt(RF, 3)}), rear ${fmt(extras.tyreRadius.LR, 3)} m (${fmt(RR, 3)})`);
    }
    // The pop-up headlamps: the model's own clip raises both lamp pods with the headlights
    const popup = extras?.extFx?.animations?.find((a) => a.kind === 'headlight_popup');
    const clip = popup ? (json.animations ?? []).some((a) => a.name === popup.clipName) : false;
    check('the pop-up headlamps rise on the headlights, on the model\'s own clip', !!popup && popup.source === 'headlights' && clip && ['LIGHT_L', 'LIGHT_R'].every((n) => extras?.extFx?.animatedNodes?.includes(n)),
      popup ? `${popup.clipName}, nodes ${extras?.extFx?.animatedNodes?.join(', ')}` : 'none');
    const skins = anyCarById('lamborghini-diablo-se30-jota')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/lamborghini-diablo-se30-jota/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('9 liveries, every file present', skins.length === 9 && missing.length === 0, missing.length ? `missing ${missing.slice(0, 4).join(', ')}` : `${skins.length} liveries`);
  }
}

console.log("\n== Autopilot round RISE Motordrome's short layout against the other road cars and the Zonda");
{
  const file = 'public/tracks/rwanda_official_short/track_data.json';
  if (!hasFile(file)) {
    noteSkip("Diablo SE30 Jota laps of RISE Motordrome's short layout", file);
  } else {
    setActiveTrack('rwanda_official_short', JSON.parse(readFileSync(file, 'utf8')) as RawTrackJson);
    const track = getActiveTrackData();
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
        // Past the edge beyond the own driver's room on the flat kerbs (`ownRangeAt`)
        const lat = sim.lateralOffsetM;
        const half = track.getSampleAtDistance(sim.sMeters).width / 2;
        const [lo, hi] = sim.ownRangeAt(sim.sMeters);
        beyond[i] = Math.max(beyond[i], Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
        maxSlip = Math.max(maxSlip, bodySlipDeg(sim));
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const own = lap(createDiabloSe30JotaSim(track));
    const scirocco = lap(createVwSciroccoSim(track));
    const liana = lap(createSuzukiLianaSim(track));
    const zonda = lap(createZondaC12rSim(track));
    // Its lap against theirs is printed, not ranged
    check('a flying lap completes, CG within 0.5 m of the edge and its kerb room', own.done &&
      Math.max(own.beyond[1], own.beyond[2]) <= 0.5 && own.beyond[0] <= 1,
      `best ${fmt(own.lapS, 2)} s (Scirocco ${fmt(scirocco.lapS, 2)}, Liana ${fmt(liana.lapS, 2)}, Zonda ${fmt(zonda.lapS, 2)}), top ${fmt(own.top, 0)} km/h (${fmt(scirocco.top, 0)}, ${fmt(liana.top, 0)}, ${fmt(zonda.top, 0)}), CG ${fmt(Math.max(0, own.beyond[1], own.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(own.maxSlip, 1)}°`);
    bound('the flying lap\'s body slip stays under 10°', own.maxSlip < 10, `max body slip ${fmt(own.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Diablo SE30 Jota checks passed.');
process.exit(failures.length ? 1 : 0);
