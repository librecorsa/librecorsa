/**
 * Headless checks for the Legends Car '34 coupe (`src/lib/sim/stock/LegendsCar*`): the f12026-car vehicle model on the
 * data of David125_ITA's Legends Car mod, a 5/8-scale coupe on a tube frame with a motorcycle triple, a six-speed
 * sequential box, a locked rear axle, treaded Nankangs and no aids.
 *
 *   npx tsx scripts/verify/verify-legends-car.ts
 *
 * The config, at rest, the suspension geometry, the launch and straight line, braking, cornering against its g-g-v
 * table, the step steer, the driver aids and fuel, the gear changes, the ported body and its liveries (when this copy
 * has them), then autopilot laps of Rwanda. The straight line is judged against the real car (135 hp sealed, 123 mph).
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { LEGENDS_CAR_CONFIG, LEGENDS_CAR_ELECTRONICS } from '../../src/lib/sim/stock/LegendsCarConfig';
import { LEGENDS_CAR_PROFILE_CAR, LEGENDS_CAR_SIM_PROFILE, createLegendsCarSim } from '../../src/lib/sim/stock/LegendsCarSim';
import { createCopaMontanaSim } from '../../src/lib/sim/stock/CopaMontanaSim';
import { createSuzukiLianaSim } from '../../src/lib/sim/road/SuzukiLianaSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { GGV_TABLES } from '../../src/lib/sim/ai/ggv';
import { plannedMu } from '../../src/lib/sim/speed-profile';
import { ABS_LEVEL_PEAK_SHARE } from '../../src/lib/sim/abs-levels';
import { tcLevelsForPeak } from '../../src/lib/sim/tc-levels';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { createFlatTestTrack } from '../lib/flat-track';
import { brakeAsTheAi } from '../lib/skilled-driver';
import { stepSteer, steadyRamp, steerFor } from '../lib/handling-tests';
import { measureDownshift, measureUpshift } from '../lib/upshift-test';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { hasFile, noteSkip } from '../lib/hosted-files';
import { anyCarById } from '../../src/lib/cars/car-registry';
import { wiperSpecFor } from '../../src/lib/render/windscreen-water';
import { defaultGtTyreBrand } from '../../src/lib/render/gt-tyre-sidewall';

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

const C = LEGENDS_CAR_CONFIG as unknown as CarPhysicsConfig;
const MASS = C.chassis.totalMassKg;
const DRY = C.tyreCompounds[C.compoundSlots.soft]!;
const R = DRY.rear.radius;
const PM = LEGENDS_CAR_PROFILE_CAR;
const makeCar = () => new VehiclePhysics({ ground: flat, config: C, airDensity: RHO });

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs): void {
  for (let t = 0; t < seconds; t += DT) car.step(DT, drive(car, t));
}

const pad = createFlatTestTrack(30_000, 3000);

console.log('\n== Config');
{
  const car = makeCar();
  check('the engine drives the rear wheels', car.drivenWheels[0] === 2 && car.drivenWheels[1] === 3, `wheels ${car.drivenWheels.join(', ')}`);
  check('590 kg with driver on the real 73 in wheelbase', MASS === 590 && Math.abs(C.chassis.wheelbase - 73 * 0.0254) < 0.005, `${MASS} kg, ${fmt(C.chassis.wheelbase, 3)} m`);
  const kw = Math.max(...C.engine.powerCurve.map(([, p]) => p));
  check('the crank power near the real sealed triple (135 hp, within 12 %)', Math.abs((kw * 1.341) / 135 - 1) < 0.12, `${fmt(kw, 1)} kW = ${fmt(kw * 1.341, 0)} hp`);
  check('the screen has no wiper and the tyres keep their own art', wiperSpecFor('legends-car') === null && defaultGtTyreBrand('legends-car', 'stock') === null, '');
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
  check('the weight split the data gives (49 % of the body front)', Math.abs(front - hubFront) < 0.006 && Math.abs(total - MASS * 9.81) < 5, `${fmt(front * 100, 1)} % front (${fmt(hubFront * 100, 1)} % from the data)`);
  const aero = C.aero as unknown as { front_target_height: number; rear_target_height: number };
  check('it rides where the data sets it (within 3 mm)', Math.abs(t.aeroHeightFront - aero.front_target_height) < 0.003 && Math.abs(t.aeroHeightRear - aero.rear_target_height) < 0.003,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm (data ${fmt(aero.front_target_height * 1000, 1)} / ${fmt(aero.rear_target_height * 1000, 1)})`);
}

console.log('\n== Suspension geometry');
{
  const D = 180 / Math.PI;
  for (const front of [true, false]) {
    const spec = front ? C.suspensions.front : C.suspensions.rear;
    const hp = buildDoubleWishboneHardpoints(spec.hardpoints!, front, spec.actuation);
    const halfTrack = 0.5 * (front ? C.chassis.trackWidthFront : C.chassis.trackWidthRear);
    const at = (z: number) => solveCornerKinematics3D(hp, z, 0, true, R);
    const gain = ((at(0.005).uprightCamberRad - at(-0.005).uprightCamberRad) / 0.01) * D;
    const rc = -at(0).contactInboardPerBump * halfTrack;
    check(`${front ? 'front' : 'rear'}: the hardpoints give the config's camber gain and roll centre`, Math.abs(gain - spec.camberGainKinematic) < 1 && Math.abs(rc - spec.rollCentreHeight) < 0.003,
      `${fmt(gain, 1)} °/m, roll centre ${fmt(rc * 1000, 1)} mm`);
  }
}

console.log('\n== Launch and straight line through the adapter');
{
  const sim = createLegendsCarSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = true;
  sim.teleportToDistance(1000, 0);
  let t100 = NaN;
  let vmax = 0;
  let minRpm = Infinity;
  for (let t = 0; t < 80; t += DT) {
    sim.step(DT, { throttle: 1 });
    const v = sim.telemetry.speedKmh;
    if (t > 0.1 && t < 1.5) minRpm = Math.min(minRpm, sim.telemetry.rpm);
    vmax = Math.max(vmax, v);
    if (Number.isNaN(t100) && v >= 100) t100 = t;
  }
  // 590 kg on ≈ 99 kW at the wheels, on road-legal treaded tyres
  check('0-100 km/h 4.3–5.5 s flat out, the engine kept off its idle', t100 > 4.3 && t100 < 5.5 && minRpm > C.engine.idleRpm, `${fmt(t100)} s, at least ${fmt(minRpm, 0)} rpm`);
  check("top speed within 4 % of the real car's 198 km/h (123 mph)", Math.abs(vmax / 198 - 1) < 0.04, `${fmt(vmax, 1)} km/h`);
  check("the plan's top speed is above the car's (power and drag set it, not the cap)", PM.vMaxMs >= vmax / 3.6, `${fmt(PM.vMaxMs * 3.6, 0)} km/h cap`);
}

console.log('\n== Braking through the adapter');
{
  const stop = (driver: 'pro' | 'ai', kmh: number) => {
    const sim = createLegendsCarSim(pad);
    sim.assistPreset = driver === 'ai' ? 'semi_pro' : 'pro';
    sim.teleportToDistance(1000, kmh / 3.6);
    if (driver === 'ai') brakeAsTheAi(sim);
    const s0 = sim.sMeters;
    let slip = 0;
    for (let t = 0; t < 12 && sim.telemetry.speedKmh > 1; t += DT) {
      sim.step(DT, driver === 'ai' ? {} : { brake: 1 });
      if (sim.telemetry.speedKmh > 30) slip = Math.max(slip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI);
    }
    return { dist: sim.sMeters - s0, slip };
  };
  const planned = (kmh: number) => {
    let d = 0;
    const drag = (PM.dragCoef * RHO) / 1.06;
    for (let v = kmh / 3.6; v > 1; v -= 0.05) {
      const mu = plannedMu({ ...PM, downforceCoef: 0 }, PM.muLong, v);
      d += (v * 0.05) / (Math.min(mu * 9.81, PM.maxBrakeForceN / PM.massKg) + (drag * v * v) / PM.massKg);
    }
    return d;
  };
  const ai100 = stop('ai', 100);
  const ai160 = stop('ai', 160);
  const raw = stop('pro', 160);
  check("100→0 km/h as the AI brakes: 36–47 m, straight", ai100.dist > 36 && ai100.dist < 47 && ai100.slip < 3, `${fmt(ai100.dist, 1)} m, ${fmt(ai100.slip, 1)}°`);
  check('a full pedal with no ABS stays straight', raw.slip < 3, `160→0: ${fmt(raw.dist, 1)} m, ${fmt(raw.slip, 1)}°`);
  const p100 = planned(100);
  const p160 = planned(160);
  check('the braking line never plans shorter than the car stops as the AI brakes (100 and 160 km/h)', p100 >= ai100.dist * 0.97 && p160 >= ai160.dist * 0.97,
    `${fmt(p100, 1)} m planned vs ${fmt(ai100.dist, 1)} m from 100, ${fmt(p160, 1)} vs ${fmt(ai160.dist, 1)} m from 160`);
}

console.log('\n== Cornering against its g-g-v table (flat, steer ramp at constant speed)');
{
  const table = GGV_TABLES['legends-car'];
  for (const kmh of [60, 100, 160]) {
    const v = kmh / 3.6;
    const g = steadyRamp(() => createLegendsCarSim(pad), v, 12).maxG;
    const want = lerp(table.speedsMs.map((s, i) => [s, table.latG[i]] as [number, number]), v);
    check(`${kmh} km/h: within 6 % of the table (${fmt(want)} g)`, Math.abs(g / want - 1) < 0.06, `${fmt(g)} g`);
  }
  const reach = table.speedsMs.filter((s) => s <= 55);
  const over = reach.map((s, i) => plannedMu({ ...PM, downforceCoef: 0 }, PM.muLat, s) / table.latG[i]);
  check('the plan corners on 91–101 % of the grip the car has up to its top speed', over.every((r) => r > 0.91 && r < 1.01), over.map((r) => fmt(r * 100, 1)).join(' / ') + ' %');
}

console.log('\n== Step steer (flat, half its grip, no aids)');
{
  const make = () => createLegendsCarSim(pad);
  for (const kmh of [80, 140]) {
    const ramp = steadyRamp(make, kmh / 3.6);
    const st = stepSteer(make, kmh / 3.6, steerFor(ramp, 0.5));
    check(`${kmh} km/h: a short car answers in 0.04–0.2 s without spinning, overshoot under 30 %`, !st.spun && st.responseTimeS > 0.04 && st.responseTimeS < 0.2 && st.overshootPct < 30,
      `response ${fmt(st.responseTimeS, 3)} s, peak ${fmt(st.peakTimeS, 3)} s, overshoot ${fmt(st.overshootPct, 0)} %`);
  }
}

console.log("\n== Aids and fuel");
{
  const E = LEGENDS_CAR_ELECTRONICS;
  const car = makeCar();
  const rear = car.wheels[2];
  const absOk = E.absLevels.every((x, i) => Math.abs(x - ABS_LEVEL_PEAK_SHARE[11 - i] * rear.nominalPeakBrakeSlip) < 2e-3);
  const tcOk = tcLevelsForPeak(rear.nominalPeakDriveSlip).every((x, i) => Math.abs(x - E.tcLevels[i]) < 2e-3);
  check("both tables on the shared scale from the tyre's own peak slips", absOk && tcOk, `peak brake slip ${fmt(rear.nominalPeakBrakeSlip, 4)}, drive ${fmt(rear.nominalPeakDriveSlip, 4)}`);
  const sim = createLegendsCarSim(pad);
  sim.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true });
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  let expected = 0;
  for (let t = 0; t < 30; t += DT) {
    sim.step(DT, { throttle: 1 });
    expected += (sim.telemetry.rpm / 1000) * LEGENDS_CAR_SIM_PROFILE.fuelLPerS1000Rpm! * 0.74 * DT;
  }
  const burnt = f0 - sim.telemetry.fuelKg;
  check("30 s flat out burns what CONSUMPTION gives at the engine's speed", Math.abs(burnt / expected - 1) < 0.05, `${fmt(burnt, 3)} kg vs ${fmt(expected, 3)} kg`);
}

console.log('\n== Gear changes');
{
  const u = measureUpshift((t) => createLegendsCarSim(t), 60);
  // A bike box bangs the next gear in with 70 ms of ignition cut: the rears chirp, short of the tyre's peak drive slip
  check('an up-shift on a light pedal: the drive goes, then comes back without a slide', u.to === u.from + 1 && u.gMin < u.gBefore - 0.03 && u.slipPeak < 0.2015,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createLegendsCarSim(t), 100, 3, 0.4);
  check('a down-shift on the brakes: no wheel slips past 10 %, the car not tugged 0.5 g harder', d.to === d.from - 1 && d.slipPeak < 0.1 && d.gMin > d.gBefore - 0.5,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
}

console.log('\n== Ported body, liveries and sound');
{
  const glb = 'public/cars/legends-car/model/legends-car.glb';
  if (!hasFile(glb)) {
    noteSkip('Legends Car ported body', glb);
  } else {
    const buf = readFileSync(glb);
    const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as {
      nodes: { name: string; extras?: Record<string, unknown> }[];
    };
    const byName = new Map(json.nodes.map((n) => [n.name, n]));
    const extras = byName.get('CAR')?.extras as
      | { wheelbaseM?: number; tyreRadius?: Record<string, number>; mirrors?: unknown[] }
      | undefined;
    check('CAR / BODY / STEER / WHEEL_xx rig nodes', ['CAR', 'BODY', 'STEER', 'WHEEL_LF', 'WHEEL_RF', 'WHEEL_LR', 'WHEEL_RR'].every((n) => byName.has(n)), '');
    // The model's tyre is drawn at its grown radius (0.283 m, the data's 0.27 m plus the spin's growth at speed)
    check("wheelbase the physics', tyre radius within 15 mm of it, two mirrors", Math.abs((extras?.wheelbaseM ?? 0) - C.chassis.wheelbase) < 0.02 && Math.abs((extras?.tyreRadius?.LF ?? 0) - DRY.front.radius) < 0.015 && (extras?.mirrors?.length ?? 0) === 2,
      `${fmt(extras?.wheelbaseM ?? 0, 3)} m, ${fmt(extras?.tyreRadius?.LF ?? 0, 3)} m`);
    const skins = anyCarById('legends-car')?.skins ?? [];
    const missing = skins.flatMap((s) => (s.files ?? []).map((f) => `public/cars/legends-car/skins/${s.id}/${f}`)).filter((f) => !hasFile(f));
    check('78 liveries, every file present', skins.length === 78 && missing.length === 0, missing.length ? `missing ${missing.slice(0, 5).join(', ')}` : `${skins.length} liveries`);
  }
  const manifest = 'public/cars/legends-car/audio/manifest.json';
  if (!hasFile(manifest)) {
    noteSkip('Legends Car sound', manifest);
  } else {
    const m = JSON.parse(readFileSync(manifest, 'utf8')) as {
      engine: Record<'int' | 'ext', { fsbName: string }[]>;
      oneshots: { fsbName: string }[];
      transmission: unknown[];
      skid?: unknown;
      wind?: unknown;
      tyreRolling?: unknown;
    };
    const names = [...m.engine.int, ...m.engine.ext, ...m.oneshots].map((e) => e.fsbName);
    // Venom34's loops are named by their rpm and load; nothing else of the bank may be in the sound
    const others = names.filter((n) => !/^\d{4}(on|off)(#\d+)?$/.test(n));
    check("only the engine loops' recordings; skid, wind and tyre rolling are the game's", others.length === 0 && !m.skid && !m.wind && !m.tyreRolling, others.length ? others.join(', ') : `${new Set(names).size} recordings`);
  }
}

console.log('\n== Autopilot round Rwanda against the other cars');
{
  const track = getActiveTrackData();
  const glb = 'public/tracks/rwanda_official/rwanda_official.glb';
  if (!hasFile(glb)) {
    noteSkip('Legends Car Rwanda laps', glb);
  } else {
    const root = loadGlbGeometry(glb);
    const lap = (sim: F12026CarSim, laps = 2) => {
      sim.resetToStartGrid(true);
      sim.aiAutopilot = true;
      sim.aiPaceScale = 1;
      const lap0 = sim.telemetry.lapCount;
      let t = 0;
      const beyond = [-Infinity, -Infinity, -Infinity];
      // Body slip per lap, as `beyond`
      const slips = [0, 0, 0];
      let bestS = Infinity;
      while (t < 260 * laps && sim.telemetry.lapCount < lap0 + laps) {
        const before = sim.telemetry.lapCount;
        sim.step(1 / 60, {});
        t += 1 / 60;
        const i = Math.min(2, sim.telemetry.lapCount - lap0);
        const lat = sim.lateralOffsetM;
        const half = track.getSampleAtDistance(sim.sMeters).width / 2;
        const [lo, hi] = sim.ownRangeAt(sim.sMeters);
        beyond[i] = Math.max(beyond[i], Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
        slips[i] = Math.max(slips[i], (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
        if (sim.telemetry.lapCount !== before && sim.telemetry.lapCount - lap0 > 1) bestS = Math.min(bestS, (sim.telemetry.lastLapTimeMs ?? Infinity) / 1000);
      }
      return { done: sim.telemetry.lapCount === lap0 + laps, lapS: bestS, beyond, slips, top: sim.telemetry.allTimeTopSpeedKmh };
    };
    const legend = lap(createLegendsCarSim(track, root));
    const copa = lap(createCopaMontanaSim(track, root));
    const liana = lap(createSuzukiLianaSim(track, root));
    // A short car on a locked axle: trail-braking from 187 km/h in a bend it steps out (13° on flying laps, 17° on the
    // out-lap's cold tyres) and the own driver catches it
    check('a flying lap completes, slower than the Copa Montana and quicker than the Liana, CG within 0.5 m of the edge and its kerb room',
      legend.done && legend.lapS > copa.lapS && legend.lapS < liana.lapS && Math.max(legend.beyond[1], legend.beyond[2]) <= 0.5 && legend.beyond[0] <= 1 && legend.slips[1] < 15 && legend.slips[0] < 20,
      `best ${fmt(legend.lapS, 2)} s (Copa ${fmt(copa.lapS, 2)}, Liana ${fmt(liana.lapS, 2)}), top ${fmt(legend.top, 0)} km/h (${fmt(copa.top, 0)}, ${fmt(liana.top, 0)}), CG ${fmt(Math.max(0, legend.beyond[1], legend.beyond[2]), 2)} m past the edge and its kerb room, max body slip ${fmt(legend.slips[1], 1)}° flying, ${fmt(legend.slips[0], 1)}° on the out-lap`);
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll Legends Car checks passed.');
process.exit(failures.length ? 1 : 0);
