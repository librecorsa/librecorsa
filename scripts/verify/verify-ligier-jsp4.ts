/**
 * Headless checks for the Ligier JS P4 (`src/lib/sim/proto/LigierJsp4*`): the f12026-car vehicle model on the data of
 * iballobar13's car, a small closed-cockpit prototype with a 385 hp naturally aspirated engine behind the driver, a
 * six-speed sequential box, double wishbones on progressive springs, 46 % of its weight on the front and a splitter,
 * flaps and diffuser in ground effect.
 *
 *   npx tsx scripts/verify/verify-ligier-jsp4.ts
 *
 * The config, the engine, at rest, the suspension geometry, the aero against speed, the launch and straight line,
 * braking, cornering against its g-g-v table, the driver aids, the gear changes, the ported body and its liveries (when
 * this copy has them), then autopilot laps of Rwanda against the other prototypes. The ranges are what the mod's data
 * gives (its tables, gearing, brake line pressure and tyre data), not tuned to these numbers.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { LIGIER_JSP4_CONFIG, LIGIER_JSP4_ELECTRONICS } from '../../src/lib/sim/proto/LigierJsp4Config';
import { LIGIER_JSP4_PROFILE_CAR, LIGIER_JSP4_SIM_PROFILE, createLigierJsp4Sim } from '../../src/lib/sim/proto/LigierJsp4Sim';
import { createZondaC12rSim } from '../../src/lib/sim/proto/ZondaC12rSim';
import { createMtr496rSim } from '../../src/lib/sim/proto/Mtr496rSim';
import { createLcLmdhSim } from '../../src/lib/sim/proto/LcLmdhSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak, tcOneShare } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { steadyRamp } from '../lib/handling-tests';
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

const C = LIGIER_JSP4_CONFIG as unknown as CarPhysicsConfig;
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
const PM = LIGIER_JSP4_PROFILE_CAR;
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
  // The floor plane at the ride-height pickups' level (car.ini RIDE) off the ground: the bigger rear tyres give it its
  // rake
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
  // The plan's CL·A 2.8 m² and CD·A 1.08 m² are what the car measures from 160 to 200 km/h. The splitter, the flaps
  // and the diffuser work in ground effect: as the downforce pulls the floor down the CL·A climbs, to 3.2-3.3 m² by
  // 230 km/h, where the splitter nears the cliff in its table
  const planClA = PM.downforceCoef / (0.5 * 1.06);
  const planCdA = PM.dragCoef / (0.5 * 1.06);
  const low = at(120);
  for (const kmh of [160, 200]) {
    const m = at(kmh);
    check(`at ${kmh} km/h CL·A and CD·A within 8 % of the plan's (${fmt(planClA)} / ${fmt(planCdA)} m²)`, Math.abs(m.clA / planClA - 1) < 0.08 && Math.abs(m.cdA / planCdA - 1) < 0.08,
      `CL·A ${fmt(m.clA, 3)} CD·A ${fmt(m.cdA, 3)} at ${fmt(m.front * 1000, 0)} / ${fmt(m.rear * 1000, 0)} mm`);
  }
  const high = at(230);
  check('ground effect: CL·A 20-40 % up from 120 to 230 km/h as the floor comes down, the drag within 5 %', high.clA / low.clA > 1.2 && high.clA / low.clA < 1.4 && Math.abs(high.cdA / low.cdA - 1) < 0.05,
    `CL·A ${fmt(low.clA, 3)} → ${fmt(high.clA, 3)}, CD·A ${fmt(low.cdA, 3)} → ${fmt(high.cdA, 3)}, front floor ${fmt(low.front * 1000, 0)} → ${fmt(high.front * 1000, 0)} mm`);
}

console.log('\n== Launch and straight line through the adapter');
{
  // Flat out from rest on the auto clutch with the TC in (semi-pro)
  const sim = createLigierJsp4Sim(pad);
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
  // 995 kg on 249 kW at the wheels, 0.9 g of traction at 54 km/h (measure-ggv)
  check('0-100 km/h 3.3–4.3 s flat out with the TC (cold tyres)', t100 > 3.3 && t100 < 4.3, `${fmt(t100)} s, 0-200 ${fmt(t200)} s`);
  // Top speed against the power the car has and its drag at the pad's sea-level air
  let vDrag = 0;
  for (let v = 40; v < 120; v += 0.05) {
    const rpm = rpmAt(v, 6);
    const pWheel = (crankNm(Math.min(rpm, LIMITER)) * C.gearbox.efficiency * (rpm * Math.PI)) / 30;
    const resist = CD * v * v + 0.012 * (MASS * 9.81 + CL * v * v);
    if (pWheel < resist * v || rpm > LIMITER) break;
    vDrag = v;
  }
  check('top speed within 4 % of what gearing, power and drag give', Math.abs(vmax / 3.6 / vDrag - 1) < 0.04, `${fmt(vmax, 1)} km/h vs power and drag ${fmt(vDrag * 3.6, 0)}`);
  check("the plan's top speed is above the car's at sea level (power and drag set it, not the cap)", PM.vMaxMs >= (vmax / 3.6) * 0.99, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  /** A full pedal on Pro, or the AI's stop (the autopilot on its own semi-pro ABS) */
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createLigierJsp4Sim(pad);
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
  // 3045 Nm from the line pressure on 995 kg, 57 % of it on the front: the light ABS stops it straight. The car has
  // no ABS: on pro a full pedal locks the wheels it puts too much torque on
  check("200→0 km/h with the ABS (the AI's): 65–95 m, straight (body slip under 3°)", abs200.dist > 65 && abs200.dist < 95 && abs200.slip < 3,
    `${fmt(abs200.dist, 1)} m, ${fmt(abs200.slip, 1)}° (pro, no ABS: ${fmt(raw.dist, 1)} m, slip ratio ${fmt(raw.lock)}, ${fmt(raw.slip, 1)}° of body slip)`);
  // The aid as verify-assist-pace.ts measures it (warm tyres, a stop off a straight into a 60 km/h corner): lock-free and
  // straight on a full pedal, never shorter than a skilled threshold braker and at most the design's 10 % longer
  const aid = absAgainstThreshold(() => createLigierJsp4Sim(pad), 'semi_pro', 200, 60);
  check("the player's semi-pro ABS: lock-free, straight, 0–10 % longer than threshold braking", aid.ratio > 0.995 && aid.ratio <= 1.1 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `200→60 km/h warm: ${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  const p200 = planned(200);
  const p100 = planned(100);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 200 km/h)', p200 >= abs200.dist * 0.97 && p100 >= abs100.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(abs100.dist, 1)} m from 100, ${fmt(p200, 1)} vs ${fmt(abs200.dist, 1)} m from 200`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed, warm tyres)');
{
  const table = GGV_TABLES['ligier-jsp4'];
  for (const kmh of [90, 162, 234]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createLigierJsp4Sim(pad), v, 10).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 4 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.04, `${fmt(g)} g`);
  }
  // The plan's corner grip at sea level never above what the car holds
  const over = table.speedsMs.map((s, i) => {
    const n = 1 + (CL * s * s) / (PM.massKg * 9.81);
    return (plannedMu({ ...PM, downforceCoef: CL }, PM.muLat, s) * n) / table.latG[i];
  });
  check('the plan corners on 91–101 % of the grip the car has at every speed', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log("\n== Brakes, fuel and aids from the car's data");
{
  // The data's pad curve (brake_temp.lut): 37 % at 0 °C, its best from 500 to 700 °C, 64 % at 1000
  const temps = [0, 100, 300, 600, 1000];
  const want = [0.371, 0.775, 0.932, 1, 0.64];
  const pads = temps.map((t) => evaluateBrakePadMuFactor(t, 'endurance-steel', 0, C.brakes.padMuCurve));
  check("the pads grip on the data's temperature curve", pads.every((v, i) => Math.abs(v - want[i]) < 0.01), temps.map((t, i) => `${t} °C ${fmt(pads[i])}`).join(' / '));
  const E = LIGIER_JSP4_ELECTRONICS;
  // Both tables on the shared scale from the slick's peak slips (abs-levels.ts, tc-levels.ts), TC 1 at the data's
  // loosest switch position, 30 % (tc.lut)
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip, tcOneShare(0.3, rear.nominalPeakDriveSlip)).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the slick's own peak slips", absOk && tcOk,
    `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  // The fuel-flow model, burning (the game's sprints run on a fixed load, `SimRealismFlags.fuelUse`)
  const sim = createLigierJsp4Sim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * LIGIER_JSP4_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createLigierJsp4Sim(t), 90);
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  // Fourth to third at 150 km/h lands at 6050 rpm, under the 7000 rpm limiter, the data's auto-blip filling in the
  // engine's spin-up [spec DOWNSHIFT_PROFILE, AUTOBLIP]
  const d = measureDownshift((t) => createLigierJsp4Sim(t), 150, 4, 0.5);
  check('a down-shift on the brakes: no wheel slips past 8 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body and liveries');
{
  const glb = 'public/cars/ligier-jsp4/model/ligier-jsp4.glb';
  if (!hasFile(glb)) {
    noteSkip('JS P4 ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as { wheelbaseM?: number; tyreRadius?: Record<string, number>; revLeds?: { leds?: unknown[] }; mirrors?: unknown[]; extFx?: { animatedNodes?: unknown[] } } | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    // The model's rear tyres are drawn 0.325 m, the front's size; the data's are 0.345 m. The wheels sit on the ground
    // at the model's own size (ported-car-model.ts), so the body rides 2 cm lower at the rear than the physics' does
    if (extras?.wheelbaseM !== undefined && extras.tyreRadius) {
      check("wheelbase and front tyre radius the physics' (2.86 m, 0.325 m)", Math.abs(extras.wheelbaseM - C.chassis.wheelbase) < 0.02 && Math.abs(extras.tyreRadius.LF - RF) < 0.01,
        `${fmt(extras.wheelbaseM, 3)} m, front ${fmt(extras.tyreRadius.LF, 3)}, rear ${fmt(extras.tyreRadius.LR, 3)} m (the data's ${fmt(RR, 3)})`);
    }
    // The dash's nine shift lights (digital_instruments.ini) and the three mirrors
    const leds = extras?.revLeds?.leds?.length ?? 0;
    const mirrors = extras?.mirrors?.length ?? 0;
    check('its 9 shift lights and 3 mirrors', leds === 9 && mirrors === 3 && ['MIRROR_0', 'MIRROR_1', 'MIRROR_2'].every((n) => byName.has(n)), `${leds} lights, ${mirrors} mirrors`);
    // The extension manifest's clips (pedals, wipers) move nodes it names, as the loader looks them up (by name)
    const animated = extras?.extFx?.animatedNodes ?? [];
    check('its animated pedals and wipers are named nodes of the model', animated.length === 4 && animated.every((n) => typeof n === 'string' && byName.has(n)), animated.join(', '));
    const skins = anyCarById('ligier-jsp4')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/ligier-jsp4/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('15 liveries, every file present', skins.length === 15 && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `${skins.length} liveries`);
  }
}

console.log('\n== Autopilot round Rwanda against the other prototypes');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('JS P4 Rwanda laps', glb);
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
    const l = lap(createLigierJsp4Sim(track, root));
    const lmdh = lap(createLcLmdhSim(track, root));
    const zonda = lap(createZondaC12rSim(track, root));
    const mtr = lap(createMtr496rSim(track, root));
    // A smaller car than the other three (385 hp on 995 kg, CL·A 2.5-3.3 m²): its lap against theirs is printed, not
    // ranged
    check('a flying lap completes, CG within 0.5 m of the edge and its kerb room, body slip under 10°', l.done &&
      Math.max(l.beyond[1], l.beyond[2]) <= 0.5 && l.beyond[0] <= 1 && l.maxSlip < 10,
      `best ${fmt(l.lapS, 2)} s (LC-LMDH ${fmt(lmdh.lapS, 2)}, Zonda ${fmt(zonda.lapS, 2)}, 496R ${fmt(mtr.lapS, 2)}), top ${fmt(l.top, 0)} km/h (${fmt(lmdh.top, 0)}, ${fmt(zonda.top, 0)}, ${fmt(mtr.top, 0)}), CG ${fmt(Math.max(0, l.beyond[1], l.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(l.maxSlip, 1)}°`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Ligier JS P4 checks passed.');
process.exit(failures.length ? 1 : 0);
