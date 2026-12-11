/**
 * Headless checks for the Oreca 07 (`src/lib/sim/proto/Oreca07*`): the f12026-car vehicle model on the data of
 * Yezhrod's 2022 LMP2, a closed-cockpit prototype with a naturally aspirated Gibson V8 behind the driver, a six-speed
 * gearbox, heave springs at both ends, 46 % of its weight on the front and a rear wing over four diffuser channels.
 *
 *   npx tsx scripts/verify/verify-oreca-07.ts
 *
 * The config, at rest, the suspension geometry, the aero against speed, the launch and straight line, braking, cornering
 * against its g-g-v table, its handling on its own traction control, the driver aids, the gear changes, the ported body
 * and its liveries (when this copy has them), then autopilot laps of Rwanda against the other prototypes. The ranges are
 * what the mod's data gives (its tables, gearing, brake torque and tyre data), not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { ORECA_07_CONFIG, ORECA_07_ELECTRONICS } from '../../src/lib/sim/proto/Oreca07Config';
import { ORECA_07_PROFILE_CAR, ORECA_07_SIM_PROFILE, createOreca07Sim } from '../../src/lib/sim/proto/Oreca07Sim';
import { createAudiR8HitSim } from '../../src/lib/sim/proto/AudiR8HitSim';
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
import { SPIN_SLIP_RAD, steadyRamp, steerFor, stepSteer } from '../lib/handling-tests';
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

const C = ORECA_07_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const TOP = C.gearbox.ratios.length;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's sea-level air (it is written at ρ 1.06) */
const PM = ORECA_07_PROFILE_CAR;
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
  // An LMP2: no hybrid, no turbo, no DRS, traction control and no ABS [spec electronics.ini ABS PRESENT=0, TC PRESENT=1]
  const P = ORECA_07_SIM_PROFILE;
  check('no hybrid, turbo or DRS; Pro on the car\'s own TC and no ABS', !P.hasErs && !P.turbo && !P.hasDrs && P.assistDials!.pro.absLevel === 0 && P.assistDials!.pro.tcLevel > 0,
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
  check('the weight split the data gives (46 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  // The floor plane at the ride-height pickups (car.ini RIDE PICKUP_FRONT_HEIGHT / PICKUP_REAR_HEIGHT) off the ground,
  // as the data's static ride sets it
  const front0 = C.aero.front_target_height;
  const rear0 = C.aero.rear_target_height;
  check(`the floor rides ${fmt(front0 * 1000, 0)} / ${fmt(rear0 * 1000, 0)} mm off the ground, as the data sets it`, Math.abs(t.aeroHeightFront - front0) < 0.004 && Math.abs(t.aeroHeightRear - rear0) < 0.004,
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
    // The rear toe link shares the upper wishbone's rear pivot (suspensions.ini WBCAR_STEER = WBCAR_TOP_REAR): the
    // wheels barely steer through their travel
    const toe = Math.max(...[-0.04, -0.02, 0.02, 0.04].map((z) => Math.abs(at(z).bumpSteerToeInRad * D)));
    check(`${front ? 'front' : 'rear'}: under 0.05° of bump steer over ±40 mm of travel`, toe < 0.05, `${fmt(toe, 3)}°`);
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
  // The plan's CL·A 3.62 m² and CD·A 0.7 m² are the mean of what the car makes from 120 to 300 km/h. As the downforce
  // pulls the floor down its rake flattens and the diffusers lose a little: CL·A falls ≈ 6 % from 120 to 300 km/h
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  const all = [120, 160, 200, 250, 300].map((kmh) => ({ kmh, ...at(kmh) }));
  console.log(`      ${all.map((m) => `${m.kmh} km/h CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`).join('\n      ')}`);
  for (const m of all.filter((x) => x.kmh === 160 || x.kmh === 250)) {
    check(`at ${m.kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
  // The springs, heave springs and packers hold the floor up as the downforce grows
  const lo = all[0];
  const hi = all[all.length - 1];
  check('the floor stays off the ground at 300 km/h', hi.front > 0.015 && hi.rear > 0.015, `${fmt(hi.front * 1000, 0)} / ${fmt(hi.rear * 1000, 0)} mm (${fmt(lo.front * 1000, 0)} / ${fmt(lo.rear * 1000, 0)} at 120)`);
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro). The engine idles at 2600 rpm, over the auto
  // clutch's 1320 rpm lock [spec engine.ini MINIMUM, drivetrain.ini AUTOCLUTCH]: in first the clutch slips at its
  // launch rpm, so the engine pulls away on its torque instead of bogging (the TC is off under 50 km/h)
  const sim = createOreca07Sim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let t300 = NaN;
  let vmax = 0;
  let minRpm = Infinity;
  for (let t = 0; t < 80; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    vmax = Math.max(vmax, v);
    if (t > 0.2 && v < 60) minRpm = Math.min(minRpm, sim.telemetry.rpm);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
    if (Number.isNaN(t300) && v >= 300) t300 = t;
  }
  // 1025 kg on ≈ 384 kW at the wheels, 0.9 g of traction at 54 and 90 km/h (measure-ggv)
  check('0-100 km/h 2.8–3.8 s flat out with the TC (cold tyres), the engine never bogging', t100 > 2.8 && t100 < 3.8 && minRpm > 4000,
    `${fmt(t100)} s, 0-200 ${fmt(t200)} s, 0-300 ${fmt(t300)} s; at least ${fmt(minRpm, 0)} rpm pulling away`);
  // Top speed against the power the car has and its drag at the pad's sea-level air, or sixth's limiter
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, TOP);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's at sea level (the limiter sets it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createOreca07Sim(pad);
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
  // The car's ABS stops are the AI's (its table at the semi-pro preset's level), the stops the braking line is
  // planned for: the player's semi-pro ABS is a driver aid on a car without factory ABS, checked below
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 200);
  // 3900 Nm a corner at full pedal on 1025 kg, 58 % of it on the front: the light ABS stops it straight. The car has no
  // ABS: on pro a full pedal locks the fronts, and it still stops straight
  check("200→0 km/h with the ABS (the AI's): 55–85 m, straight (body slip under 3°)", abs200.dist > 55 && abs200.dist < 85 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, slip ratio ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of body slip)`);
  check('a full pedal with no ABS stops straight (body slip under 3°)', raw.slip < 3, `${fmt(raw.slip, 1)}°`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createOreca07Sim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['oreca-07'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createOreca07Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds. Where the table sits on the line's lock limit
  // (85 % of the lock's curvature: 1.38 g at 54 km/h) the lock, not the plan, sets the corner, so those speeds are left
  // out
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

console.log('\n== Handling on its own traction control (flat, warm tyres)');
{
  // ISO 7401 step steer at 150 km/h to half the steady ramp's grip, the aids off: the yaw rate settles without a big
  // overshoot (the class's other cars 9-19 %)
  const ramp = steadyRamp(() => createOreca07Sim(pad), 150 / 3.6);
  const step = stepSteer(() => createOreca07Sim(pad), 150 / 3.6, steerFor(ramp, 0.5));
  check('150 km/h step steer: settles, its yaw rate overshooting 3–20 %', !step.spun && step.overshootPct > 3 && step.overshootPct < 20,
    `${fmt(step.overshootPct, 1)} % overshoot, response ${fmt(step.responseTimeS * 1000, 0)} ms, ${fmt(step.rSsDegS, 1)}°/s`);
  // Flat out from a held corner at 70 % of its grip, on Pro (TC 4, the dry-race level nearest the data's 7 %): the TC
  // holds the rears, the car doesn't spin
  let worst = 0;
  const rows: string[] = [];
  for (const kmh of [60, 90, 120]) {
    const v = kmh / 3.6;
    const steer = steerFor(steadyRamp(() => createOreca07Sim(pad), v), 0.7);
    const sim = createOreca07Sim(pad);
    sim.assistPreset = 'pro';
    sim.autoGearbox = true;
    sim.teleportToDistance(1500, v, 0);
    let integ = 0.3;
    let beta = 0;
    for (let t = 0; t < 4.5; t += DT) {
      const e = v - sim.vxMs;
      integ = THREE.MathUtils.clamp(integ + 0.4 * e * DT, 0, 1);
      const throttle = t < 3 ? THREE.MathUtils.clamp(integ + 0.6 * e, 0, 1) : 1;
      sim.step(DT, { throttle, brake: 0, analogSteer: Math.min(1, t) * steer });
      if (t > 3) beta = Math.max(beta, Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))));
    }
    worst = Math.max(worst, beta);
    rows.push(`${kmh} km/h ${fmt((beta * 180) / Math.PI, 1)}°`);
  }
  check('power on mid-corner on Pro (its own TC): no spin at 60, 90 or 120 km/h', worst < SPIN_SLIP_RAD, rows.join(', '));
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // No [TEMPS_*] in the data's brakes.ini: the pads grip the same at every temperature
  const temps = [0, 300, 600, 1000];
  const pads = temps.map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check('the pads grip the same at every temperature, as the data has no curve', pads.every((v) => Math.abs(v - pads[0]) < 1e-6), temps.map((t, i) => `${t} °C ${fmt(pads[i])}`).join(' / '));
  const E = ORECA_07_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 15 % (traction_control.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.15, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The data's default, 7 % wheelspin [spec electronics.ini SLIP_RATIO_LIMIT], is a damp-track level on the shared
  // scale: Pro starts on the dry-race level (TC 2–4) nearest it, the autopilot on the level nearest it
  const proTc = ORECA_07_SIM_PROFILE.assistDials!.pro.tcLevel;
  const near = (levels: number[]) => levels.reduce((best, l) => (Math.abs(E.tcLevels[12 - l] - E.tcDefault) < Math.abs(E.tcLevels[12 - best] - E.tcDefault) ? l : best));
  const all = Array.from({ length: 12 }, (_, i) => i + 1);
  check("Pro's TC is the dry-race level nearest the data's 7 % default, the autopilot's the level nearest it",
    Math.abs(E.tcDefault - 0.07) < 1e-9 && proTc === near([2, 3, 4]) && ORECA_07_SIM_PROFILE.autopilotTc!.semi_pro === near(all),
    `Pro TC ${proTc}: ${fmt(E.tcLevels[12 - proTc] * 100, 1)} % slip; autopilot TC ${ORECA_07_SIM_PROFILE.autopilotTc!.semi_pro}: ${fmt(E.tcLevels[12 - ORECA_07_SIM_PROFILE.autopilotTc!.semi_pro] * 100, 1)} %`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createOreca07Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * ORECA_07_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createOreca07Sim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 150 km/h, the data's auto-blip filling in the engine's spin-up [spec DOWNSHIFT_PROFILE, AUTOBLIP]
  const d = measureDownshift((t) => createOreca07Sim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
  check(`sixth tops out at 329 km/h at the ${LIMITER} rpm limiter`, Math.abs(rpmAt(329 / 3.6, TOP) - LIMITER) < 60, `${fmt(rpmAt(329 / 3.6, TOP), 0)} rpm at 329 km/h`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/oreca-07/model/oreca-07.glb';
  if (!hasFile(glb)) {
    noteSkip('Oreca 07 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: unknown[] }; mirrors?: unknown[] } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      // The model draws its fronts 13 mm under the data's 0.355 m radius at both ends (the real car's fronts are the
      // smaller), its rears 3 mm under
      check("wheelbase and tyre radii the physics' (3.005 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.015 && Math.abs(extras.tyreRadius.LR - RR) < 0.012,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)} (${fmt(RF, 3)}), rear ${fmt(extras.tyreRadius.LR, 3)} m (${fmt(RR, 3)})`);
    }
    // The wheel's five shift lights and its limiter light (digital_instruments.ini LED_0–5), and the three mirrors
    const leds = extras?.revLeds?.leds?.length ?? 0;
    const mirrors = extras?.mirrors?.length ?? 0;
    check('its 6 shift lights and 3 mirrors', leds === 6 && mirrors === 3 && ['MIRROR_0', 'MIRROR_1', 'MIRROR_2'].every((n) => byName.has(n)), `${leds} lights, ${mirrors} mirrors`);
    const skins = anyCarById('oreca-07')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/oreca-07/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('70 liveries, every file present', skins.length === 70 && missing.length === 0, missing.length ? `missing ${missing.slice(0, 4).join(', ')}` : `${skins.length} liveries`);
  }
}

console.log('\n== Autopilot round Rwanda against the other prototypes');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('Oreca 07 Rwanda laps', glb);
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
    const oreca = lap(createOreca07Sim(track, root));
    const r8 = lap(createAudiR8HitSim(track, root));
    const lmdh = lap(createLcLmdhSim(track, root));
    const zonda = lap(createZondaC12rSim(track, root));
    const mtr = lap(createMtr496rSim(track, root));
    const jsp4 = lap(createLigierJsp4Sim(track, root));
    // Its lap against theirs is printed, not ranged
    check('a flying lap completes, CG within 0.5 m of the edge and its kerb room, body slip under 10°', oreca.done &&
      Math.max(oreca.beyond[1], oreca.beyond[2]) <= 0.5 && oreca.beyond[0] <= 1 && oreca.maxSlip < 10,
      `best ${fmt(oreca.lapS, 2)} s (R8 Hypercar ${fmt(r8.lapS, 2)}, LC-LMDH ${fmt(lmdh.lapS, 2)}, Zonda ${fmt(zonda.lapS, 2)}, 496R ${fmt(mtr.lapS, 2)}, JS P4 ${fmt(jsp4.lapS, 2)}), top ${fmt(oreca.top, 0)} km/h (${fmt(r8.top, 0)}, ${fmt(lmdh.top, 0)}, ${fmt(zonda.top, 0)}, ${fmt(mtr.top, 0)}, ${fmt(jsp4.top, 0)}), CG ${fmt(Math.max(0, oreca.beyond[1], oreca.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(oreca.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Oreca 07 checks passed.');
process.exit(failures.length ? 1 : 0);
