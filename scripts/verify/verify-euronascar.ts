/**
 * Headless checks for the Euro NASCAR (`src/lib/sim/stock/EuroNascar*`): the f12026-car vehicle model on the data of
 * Pessio Garage's Assetto Corsa car, a V8 in front through a four-speed H-pattern box to a live rear axle, double
 * wishbones in front, slicks, no driver aids, and four bodies on the one chassis.
 *
 *   npx tsx scripts/verify/verify-euronascar.ts
 *
 * The config, at rest, the suspension geometry (the live axle carried as a swing axle), the aero against speed, the
 * launch and straight line, braking, cornering against its g-g-v table, the step steer, the brakes, fuel and aids, the
 * gear changes, the four ported bodies and their liveries (when this copy has them), then autopilot laps of Rwanda
 * against the Copa Montana, its class's other car. The ranges are what the mod's data gives (its tables, gearing, brake
 * torque and tyre data), not tuned to these numbers.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { EURO_NASCAR_CONFIG, EURO_NASCAR_ELECTRONICS } from '../../src/lib/sim/stock/EuroNascarConfig';
import { EURO_NASCAR_PROFILE_CAR, EURO_NASCAR_SIM_PROFILE, createEuroNascarSim } from '../../src/lib/sim/stock/EuroNascarSim';
import { createCopaMontanaSim } from '../../src/lib/sim/stock/CopaMontanaSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { FUEL_KG_PER_L } from '../../src/lib/sim/car-setup';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { createFlatTestTrack } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { stepSteer, steadyRamp, steerFor } from '../lib/handling-tests';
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

const C = EURO_NASCAR_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const RR = DRY.rear.radius;
const LIMITER = C.gearbox.gears.redline_rpm;
const TOP = C.gearbox.ratios.length;
const crankNm = (rpm: number) => (lerp(C.engine.powerCurve, rpm) * 1000 * 30) / (Math.PI * rpm);
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });
/** Rpm of the engine at `v` m/s in gear `g` (1-based) */
const rpmAt = (v: number, g: number) => ((v / RR) * C.gearbox.ratios[g - 1] * C.gearbox.finalDrive * 30) / Math.PI;
/** The plan's aero at the pad's sea-level air (it is written at ρ 1.06) */
const PM = EURO_NASCAR_PROFILE_CAR;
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
  const g = C.gearbox.gears;
  check('four forward gears, 5800 rpm up-shift under the 6000 rpm limiter [spec GEARS, AUTO_SHIFTER UP, LIMITER]', TOP === 4 && g.upshift_rpm === 5800 && LIMITER === 6000,
    `${TOP} gears, ${g.upshift_rpm} / ${LIMITER} rpm`);
  // An H-pattern box: the drive goes through neutral for the data's 200 ms, with no ignition-cut shift
  const box = C.gearbox as unknown as { upshiftNeutralS?: number; upshiftCutS?: number };
  check('an H-pattern change: 0.2 s through neutral [spec CHANGE_UP_TIME]', Math.abs((box.upshiftNeutralS ?? 0) - 0.2) < 1e-9, `${box.upshiftNeutralS} s`);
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
  check('the weight split the data gives (52 % of the body front, the axle shared)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5,
    `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  const aero = C.aero as unknown as { front_target_height: number; rear_target_height: number };
  check('the floor rides where the data sets it (within 2 mm)', Math.abs(t.aeroHeightFront - aero.front_target_height) < 0.002 && Math.abs(t.aeroHeightRear - aero.rear_target_height) < 0.002,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm (data ${fmt(aero.front_target_height * 1000, 1)} / ${fmt(aero.rear_target_height * 1000, 1)})`);
}

console.log('\n== Suspension geometry');
{
  const D = 180 / Math.PI;
  for (const front of [true, false]) {
    const spec = front ? C.suspensions.front : C.suspensions.rear;
    const hp = buildDoubleWishboneHardpoints(spec.hardpoints!, front, spec.actuation);
    const halfTrack = 0.5 * (front ? C.chassis.trackWidthFront : C.chassis.trackWidthRear);
    const at = (z: number) => solveCornerKinematics3D(hp, z, 0, true, front ? DRY.front.radius : RR);
    const gain = ((at(0.005).uprightCamberRad - at(-0.005).uprightCamberRad) / 0.01) * D;
    const rc = -at(0).contactInboardPerBump * halfTrack;
    check(`${front ? 'front' : 'rear'}: the hardpoints give the config's camber gain and roll centre`, Math.abs(gain - spec.camberGainKinematic) < 1 && Math.abs(rc - spec.rollCentreHeight) < 0.003,
      `${fmt(gain, 1)} °/m, roll centre ${fmt(rc * 1000, 1)} mm`);
  }
  // The live axle as a swing axle: in roll the wheel leans with the body as a rigid axle's does (one radian per half
  // track of wheel travel, within 10 %: the arms swing from the lateral link's height, not the contact patch's), and
  // the roll centre is the link's height, 0.08 m under the axle's centre [spec suspensions.ini AXLE J3; derived]
  const r = C.suspensions.rear;
  const lean = (1 / (0.5 * C.chassis.trackWidthRear)) * D;
  const link = RR - 0.08;
  check('rear: a swing axle about the lateral link (camber with the axle, roll centre at the link)', Math.abs(-r.camberGainKinematic / lean - 1) < 0.1 && Math.abs(r.rollCentreHeight - link) < 0.01,
    `${fmt(r.camberGainKinematic, 1)} °/m vs ${fmt(-lean, 1)} for a rigid axle, roll centre ${fmt(r.rollCentreHeight * 1000, 0)} mm (link ${fmt(link * 1000, 0)} mm)`);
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
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  for (const kmh of [120, 200]) {
    const m = at(kmh);
    check(`at ${kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  const sim = createEuroNascarSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let t200 = NaN;
  let vmax = 0;
  let minRpm = Infinity;
  for (let t = 0; t < 70; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    if (t > 0.1 && t < 1.5) minRpm = Math.min(minRpm, sim.telemetry.rpm);
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
    if (Number.isNaN(t200) && v >= 200) t200 = t;
  }
  // 1300 kg on ≈ 251 kW at the wheels through a 900 Nm clutch and 200 ms H-pattern changes, on slicks
  check('0-100 km/h 4.5–6.0 s flat out, the engine kept off its idle', t100 > 4.5 && t100 < 6.0 && minRpm > C.engine.idleRpm, `${fmt(t100)} s, 0-200 ${fmt(t200)} s, at least ${fmt(minRpm, 0)} rpm`);
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, TOP);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs power, drag and the limiter ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createEuroNascarSim(pad);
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
  const planned = (kmh: number) => {
    let d = 0;
    for (let v = kmh / 3.6; v > 1; v -= 0.05) {
      const mu = plannedMu({ ...PM, downforceCoef: CL }, PM.muLong, v);
      const grip = mu * (9.81 + (CL * v * v) / PM.massKg);
      d += (v * 0.05) / (Math.min(grip, PM.maxBrakeForceN / PM.massKg) + (CD * v * v) / PM.massKg);
    }
    return d;
  };
  const abs200 = stop('ai', 200);
  const abs100 = stop('ai', 100);
  const raw = stop('pro', 200);
  // 2600 Nm, 68 % on the fronts [spec brakes.ini]: on warm slicks the torque, not the tyres, sets the stop
  check("200→0 km/h as the AI brakes: 130–150 m, straight (body slip under 3°)", abs200.dist > 130 && abs200.dist < 150 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, full pedal: ${fmt(raw.dist, 1)} m, wheels locked to ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of slip)`);
  check('a full pedal with no ABS stays straight', raw.slip < 3, `${fmt(raw.slip, 1)}°`);
  const aid = absAgainstThreshold(() => createEuroNascarSim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed)');
{
  const table = GGV_TABLES.euronascar;
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createEuroNascarSim(pad), v, 12).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  const reach = table.speedsMs.filter((s) => s <= PM.vMaxMs);
  const over = reach.map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 91–101 % of the grip the car has up to its top speed', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log('\n== Step steer (flat, half its grip, no aids)');
{
  const make = () => createEuroNascarSim(pad);
  for (const [kmh, maxOver] of [[110, 15], [200, 45]] as const) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`${kmh} km/h: yaw rate within 0.07–0.2 s, overshoot under ${maxOver} %`, !st.spun && st.responseTimeS > 0.07 && st.responseTimeS < 0.2 && st.overshootPct < maxOver,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %`);
  }
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  const pads = [0, 300, 500, 800].map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check("the pads grip as the data's curve gives (90 % cold, full at 500 °C, 90 % at 800)", Math.abs(pads[0] - 0.9) < 0.01 && Math.abs(pads[2] - 1) < 0.01 && Math.abs(pads[3] - 0.9) < 0.01,
    pads.map((v) => fmt(v)).join(' / '));
  const E = EURO_NASCAR_ELECTRONICS;
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both aid tables on the shared scale from the slick's own peak slips", absOk && tcOk, `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  const sim = createEuroNascarSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * EURO_NASCAR_SIM_PROFILE.fuelLPerS1000Rpm! * FUEL_KG_PER_L * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  // First to second near the up-shift point. The data has no auto clutch on up-shifts [spec AUTOCLUTCH UPSHIFT_PROFILE
  // NONE]: after 0.2 s in neutral the engine is still ≈ 1000 rpm over second's speed (a 1.48 step between the gears),
  // and the rears take that excess as a short slip as the clutch bites
  const u = measureUpshift((t) => createEuroNascarSim(t), 90);
  check("an up-shift on a light pedal: the drive goes, then the rears take the engine's excess, under 25 % of slip", u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.25,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Third to second at 120 km/h: 220 ms with the driver's 80 % blip, the clutch home by 900 ms [spec CHANGE_DN_TIME,
  // AUTOBLIP, DOWNSHIFT_PROFILE]
  const d = measureDownshift((t) => createEuroNascarSim(t), 120, 3, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported bodies and liveries');
{
  const bodies = ['euronascar', 'euronascar-ford', 'euronascar-fj', 'euronascar-shadow'].map((b) => `public/cars/euronascar/model/${b}.glb`);
  const absent = bodies.filter((b) => !hasFile(b));
  if (absent.length) {
    noteSkip('Euro NASCAR ported bodies', absent[0]);
  } else {
    for (const glb of bodies) {
      const buf = readFileSync(glb);
      const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as { nodes: { name: string; extras?: Record<string, unknown> }[] };
      const byName = new Map(json.nodes.map((n) => [n.name, n]));
      const extras = byName.get('CAR')?.extras as
        | { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: { node: string; rpm: number }[] }; mirrors?: unknown[]; extFx?: { animatedNodes?: unknown[] } }
        | undefined;
      const leds = (extras?.revLeds?.leds ?? []).map((l) => l.rpm);
      const rig = ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n));
      const wheels = extras?.wheelbaseM !== undefined && extras.tyreRadius !== undefined
        && Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - DRY.front.radius) < 0.01 && Math.abs(extras.tyreRadius.LR - RR) < 0.01;
      // The five shift LEDs [spec digital_instruments.ini LED_0–4], the three mirrors and the wiper its clip moves
      const fittings = leds.join() === '5000,5300,5500,5700,5800' && (extras?.mirrors?.length ?? 0) === 3 && (extras?.extFx?.animatedNodes ?? []).length === 2;
      check(`${glb.split('/').pop()}: the rig, the physics' wheelbase and tyres, its LEDs, mirrors and wiper`, rig && wheels && fittings,
        `${fmt(extras?.wheelbaseM ?? NaN, 3)} m, tyres ${fmt(extras?.tyreRadius?.LF ?? NaN, 3)} m, LEDs at ${leds.join(' / ')} rpm`);
    }
    const skins = anyCarById('euronascar')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/euronascar/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    const bodyOf = (url: string | undefined) => (url ?? 'public/cars/euronascar/model/euronascar.glb').replace(/^\//, 'public/');
    const perBody = bodies.map((b) => skins.filter((s) => (s.modelUrl ? bodyOf(s.modelUrl) : bodies[0]) === b).length);
    check('16 liveries over the four bodies (5 / 6 / 3 / 2), every file present', skins.length === 16 && perBody.join() === '5,6,3,2' && missing.length === 0,
      missing.length ? `missing ${missing.join(', ')}` : `${perBody.join(' / ')} liveries`);
  }
}

console.log('\n== Autopilot round Rwanda against the Copa Montana');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('Euro NASCAR Rwanda laps', glb);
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
        const lat = sim.lateralOffsetM;
        const half = track.getSampleAtDistance(sim.sMeters).width / 2;
        const [lo, hi] = sim.ownRangeAt(sim.sMeters);
        beyond[i] = Math.max(beyond[i], Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
        maxSlip = Math.max(maxSlip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const en = lap(createEuroNascarSim(track, root));
    const copa = lap(createCopaMontanaSim(track, root));
    // The same class on less downforce (no wing) and a slower box: within 6 % of the Copa Montana's lap
    check('a flying lap completes within 6 % of the Copa Montana, CG within 0.5 m of the edge and its kerb room',
      en.done && Math.abs(en.lapS / copa.lapS - 1) < 0.06 && Math.max(en.beyond[1], en.beyond[2]) <= 0.5 && en.beyond[0] <= 1 && en.maxSlip < 10,
      `best ${fmt(en.lapS, 2)} s (Copa Montana ${fmt(copa.lapS, 2)}), top ${fmt(en.top, 0)} km/h (${fmt(copa.top, 0)}), CG ${fmt(Math.max(0, en.beyond[1], en.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(en.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Euro NASCAR checks passed.');
process.exit(failures.length ? 1 : 0);
