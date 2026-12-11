/**
 * Headless checks for the BMW M6 GT3 (`src/lib/sim/gt3/BmwM6Gt3*`): the f12026-car vehicle model on the data of
 * vityaz's Assetto Corsa car, a 2016 GT3 with a 4.4 L twin-turbo V8 in the front, a six-speed sequential box, double
 * wishbones and 52.5 % of its weight on the front wheels.
 *
 *   npx tsx scripts/verify/verify-bmw-m6-gt3.ts
 *
 * The config, the engine and its turbos (the boost law, the spool-up, the run-down and the anti-lag), at rest, the
 * suspension geometry, the aero against speed, the launch and straight line, braking, cornering against its g-g-v
 * table, the driver aids, the gear changes, the ported body and its liveries (when this copy has them), then autopilot
 * laps of Rwanda against the AMG's. The ranges are what the mod's data gives (its tables, gearing, turbos, brake
 * torque and tyre data), not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { turboBoostAsked, turboSteadyBoost, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { BMW_M6_GT3_CONFIG } from '../../src/lib/sim/gt3/BmwM6Gt3Config';
import { BMW_M6_GT3_PROFILE_CAR, BMW_M6_GT3_SIM_PROFILE, createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { steadyRamp } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { BMW_M6_GT3_SKINS } from '../../src/lib/cars/gt3-skins';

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

const C = BMW_M6_GT3_CONFIG as unknown as CarPhysicsConfig;
const K = BMW_M6_GT3_CONFIG;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RF = DRY.front.radius;
const RR = DRY.rear.radius;
const TURBO = K.engine.turbo;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The turbos' boost (0–1 of the 1.0 bar) from the gauge */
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

console.log('\n== Engine and turbos');
{
  // Each turbo: 0.5 × (throttle × rpm / 2300)^0.8, held to its 0.5 wastegate [TURBO_0, TURBO_1]
  check('boost law: full from 2300 rpm, 0.93 at the 2100 rpm idle, 0.71 at half throttle and 3000', Math.abs(turboSteadyBoost(TURBO, 2300) - 1) < 1e-9 &&
    Math.abs(turboSteadyBoost(TURBO, 2100) - 0.93) < 0.005 && Math.abs(turboBoostAsked(TURBO, 3000, 0.5) - 0.71) < 0.005,
    `${fmt(turboSteadyBoost(TURBO, 2100), 3)} at idle, ${fmt(turboBoostAsked(TURBO, 3000, 0.5), 3)} at half throttle`);

  // Lifted in sixth at 5000 rpm: the anti-lag holds the turbos at 0.2 of their 1.0 [script.lua baseBoost 0.1 each]
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 3, () => ({ throttle: 0, brake: 0, steer: 0 }), hold);
    const lifted = boostOf(car);
    car.gear = 0;
    run(car, 3, () => ({ throttle: 0, brake: 0, steer: 0 }), hold);
    check('anti-lag: lifted in gear the turbos hold 0.2; in neutral they empty', Math.abs(lifted - 0.2) < 0.02 && boostOf(car) < 0.02,
      `${fmt(lifted, 3)} lifted in gear, ${fmt(boostOf(car), 3)} in neutral`);
  }
  // Floored from that lift: the boost climbs from the anti-lag's 0.2 on the data's 0.25 s at 5000 rpm (LAG_UP 0.988 at
  // AC's 333 Hz), quicker as the rpm rises on the way
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 3, () => ({ throttle: 0, brake: 0, steer: 0 }), hold);
    const b0 = boostOf(car);
    let t63 = NaN;
    run(car, 2, () => ({ throttle: 1, brake: 0, steer: 0 }), (c, t) => {
      hold(c);
      if (Number.isNaN(t63) && boostOf(c) >= b0 + 0.632 * (1 - b0)) t63 = t;
      return !Number.isNaN(t63);
    });
    const up = TURBO.spoolUpS;
    check(`spool-up at 5000 rpm: 63 % of the way from the anti-lag to full in ${fmt(0.74 * up)}–${fmt(1.49 * up)} s`, t63 > 0.74 * up && t63 < 1.49 * up, `${fmt(t63)} s from ${fmt(b0, 2)}, at ${fmt(car.rpm, 0)} rpm`);
  }
  // Steady at 4000 rpm (over the 3800 where the box shifts down itself) on 22 % pedal the gauge reads what the law asks
  // for: under half the boost
  {
    const { car, hold } = heldIn(6, 4000);
    run(car, 4, () => ({ throttle: 0.22, brake: 0, steer: 0 }), hold);
    const want = turboBoostAsked(TURBO, car.rpm, 0.22);
    check('22 % pedal at 4000 rpm: the gauge reads the law\'s 0.46', Math.abs(car.rpm - 4000) < 100 && Math.abs(want - 0.46) < 0.02 && Math.abs(boostOf(car) - want) < 0.03,
      `${fmt(boostOf(car), 3)} vs ${fmt(want, 3)} at ${fmt(car.rpm, 0)} rpm`);
  }
  // Run-down on a lift from full boost: to 37 % of the way down to the anti-lag's 0.2 in the data's 0.30 s (LAG_DN 0.99
  // at AC's 333 Hz)
  {
    const { car, hold } = heldIn(6, 5000);
    run(car, 3, () => ({ throttle: 1, brake: 0, steer: 0 }), hold);
    const b0 = boostOf(car);
    let t37 = NaN;
    run(car, 2, () => ({ throttle: 0, brake: 0, steer: 0 }), (c, t) => {
      hold(c);
      if (Number.isNaN(t37) && boostOf(c) <= 0.2 + 0.368 * (b0 - 0.2)) t37 = t;
      return !Number.isNaN(t37);
    });
    const down = TURBO.spoolDownS;
    check(`run-down on a lift: 37 % of the way to the anti-lag's 0.2 in ${fmt(0.76 * down)}–${fmt(1.33 * down)} s`, t37 > 0.76 * down && t37 < 1.33 * down, `${fmt(t37)} s from ${fmt(b0, 2)}`);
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
  check('the weight split the data gives (≈ 52.5 % front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  check("rides at the data's pickup heights (62 / 74 mm)", Math.abs(t.aeroHeightFront - 0.062) < 0.005 && Math.abs(t.aeroHeightRear - 0.074) < 0.005,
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
  for (const kmh of [120, 250]) {
    const m = at(kmh);
    // CL·A ≈ 3.17 at rest; the floors gain a little as the car squats, the front floor short of its stall
    check(`at ${kmh} km/h CL·A 2.9–3.6 m², CD·A 1.15–1.35 m² (≈ 3.17 / 1.26 at rest)`, m.clA > 2.9 && m.clA < 3.6 && m.cdA > 1.15 && m.cdA < 1.35,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createBmwM6Gt3Sim(pad);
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
  // 1395 kg on 380 kW at the wheels, 0.85 g of traction at 54 km/h (measure-ggv): a GT3's 3.3–4.5 s
  check('0-100 km/h 3.3–4.5 s flat out with the TC (cold tyres)', t100 > 3.3 && t100 < 4.5, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed against the power the car has and its drag at the pad's sea-level air
  const cdA = BMW_M6_GT3_PROFILE_CAR.dragCoef / (0.5 * 1.06);
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, 7000)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = 0.5 * RHO * cdA * v * v + 0.012 * (MASS * 9.81 + 0.5 * RHO * 3.17 * v * v);
    if (pWheel < resist * v || rpm > 7000) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs power and drag ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", BMW_M6_GT3_PROFILE_CAR.vMaxMs >= vmax / 3.6 * 0.99, `${fmt(BMW_M6_GT3_PROFILE_CAR.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (preset: 'pro' | 'semi_pro') => {
    const sim = createBmwM6Gt3Sim(pad);
    sim.assistPreset = preset;
    sim.teleportToDistance(1000, 200 / 3.6);
    const s0 = sim.sMeters;
    let lock = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, { brake: 1 });
      if (sim.telemetry.speedKmh > 30) lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
    }
    return { dist: sim.sMeters - s0, lock };
  };
  const raw = stop('pro');
  const abs = stop('semi_pro');
  check('200→0 km/h with the ABS: 80–130 m, no longer than pedal alone', abs.dist < raw.dist * 1.03 && abs.dist > 80 && abs.dist < 130,
    `${fmt(abs.dist, 1)} m with ABS, ${fmt(raw.dist, 1)} m without (max lock ${fmt(raw.lock)})`);
  // The plan's stop from 200 km/h at the pad's air, its μ eased by load as the plan eases it
  const pm = BMW_M6_GT3_PROFILE_CAR;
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
  const table = GGV_TABLES['bmw-m6-gt3'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createBmwM6Gt3Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds
  const pm = BMW_M6_GT3_PROFILE_CAR;
  const cl = (pm.downforceCoef * RHO) / 1.06;
  const over = table.speedsMs.map((s, i) => {
    const n = 1 + (cl * s * s) / (pm.massKg * 9.81);
    return (plannedMu({ ...pm, downforceCoef: cl }, pm.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 92–101 % of the grip the car has at every speed', over.every((r) => r > 0.92 && r < 1.01), over.map((r) => fmt(r * 100, 0)).join(' / ') + ' %');
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createBmwM6Gt3Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * BMW_M6_GT3_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createBmwM6Gt3Sim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createBmwM6Gt3Sim(t), 150, 3, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.25 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.25,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/bmw-m6-gt3/model/bmw-m6-gt3.glb';
  if (!hasFile(glb)) {
    noteSkip('M6 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; partVariants?: Record<string, unknown> } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      // The model wears the rear's tyre at all four corners: its fronts are 15 mm taller than the data's 0.3375 m, and
      // the rig seats each hub at the model's own radius
      check("wheelbase and tyre radii near the physics' (2.9 m, 0.338 / 0.353 m; the model's fronts as its rears)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.02 && Math.abs(extras.tyreRadius.LR - RR) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m`);
    }
    // Both liveries name a body variant the model has; the endurance one brings its dash decal
    const variants = [...new Set(Object.values((extras?.partVariants ?? {}) as Record<string, string[]>).flat())];
    const missing = BMW_M6_GT3_SKINS.flatMap((s) => (s.files ?? []).map((f) => `public/cars/bmw-m6-gt3/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('2 liveries, each on a body variant the model has, every file present', BMW_M6_GT3_SKINS.length === 2 && BMW_M6_GT3_SKINS.every((s) => s.variant && variants.includes(s.variant)) && missing.length === 0,
      missing.length ? `missing ${missing.join(', ')}` : `variants ${variants.join(', ')}`);
  }
}

console.log('\n== Autopilot round Rwanda against the AMG');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('M6 Rwanda laps', glb);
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
    const m = lap(createBmwM6Gt3Sim(track, root));
    const gt3 = lap(createAmgGt3Sim(track, root));
    // The mod's tyres give 15-20 % less grip than the AMG's fitted ones: a few seconds a lap, not a different class
    check('a flying lap completes within 2–8 % of the AMG\'s, CG within 0.5 m of the edge and its kerb room', m.done && m.lapS > gt3.lapS * 1.02 && m.lapS < gt3.lapS * 1.08 &&
      Math.max(m.beyond[1], m.beyond[2]) <= 0.5 && m.beyond[0] <= 1 && m.maxSlip < 10,
      `best ${fmt(m.lapS, 2)} s vs the AMG's ${fmt(gt3.lapS, 2)} s, top ${fmt(m.top, 0)} km/h (AMG ${fmt(gt3.top, 0)}), CG ${fmt(Math.max(0, m.beyond[1], m.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(m.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll BMW M6 GT3 checks passed.');
process.exit(failures.length ? 1 : 0);
