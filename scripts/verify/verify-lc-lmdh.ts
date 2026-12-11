/**
 * Headless checks for the LC-LMDH (`src/lib/sim/proto/LcLmdh*`): the f12026-car vehicle model on the LMDh technical
 * regulations' published limits, with estimates where a car's data is not public.
 *
 *   npx tsx scripts/verify/verify-lc-lmdh.ts
 *
 * What the regulations fix (dimensions, the power curve, the gearbox's rules), the car at rest and at its top speed on
 * the engine's 500 Hz tick, the aero against speed, straight line and braking, the regulated power at the driveshafts,
 * the hybrid's energy bookkeeping, the gearbox and its limiter, cornering, the driver aids, the telemetry the sound
 * plays from, the registry's entry, autopilot laps of RISE Motordrome and the body's GLB against the chassis.
 * The ranges are what the car's own data should give (power against drag and mass, grip against load) and the class's
 * published speed-trap figures, not lap times of a real car: none of the circuits with a published benchmark lap is in
 * the track registry.
 */
import '../lib/use-procedural-track';
import * as THREE from 'three';
import { existsSync, readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getActiveTrackData } from '../../src/lib/track-data';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { CarPhysicsConfig, PerformanceModeName } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { LC_LMDH_CONFIG, LC_LMDH_HARDPOINTS, LC_LMDH_LONG_CONFIG, LC_LMDH_POWER } from '../../src/lib/sim/proto/LcLmdhConfig';
import { LC_LMDH_LONG_SIM_PROFILE, LC_LMDH_PROFILE_CAR, LC_LMDH_SIM_PROFILE, createLcLmdhSim } from '../../src/lib/sim/proto/LcLmdhSim';
import { createMtr496rSim } from '../../src/lib/sim/proto/Mtr496rSim';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { portedCarRoot } from '../../src/lib/ported-car-model';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import { Lut } from '../../src/lib/sim/lut';
import { wetnessFromWater } from '../../src/lib/sim/wet-tyres';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { loadGlbGeometry } from '../lib/glb-geometry';
import {  createFlatTestTrack , loadTrackRootOrProcedural } from '../lib/flat-track';
import { absAgainstThreshold, brakeAsTheAi } from '../lib/skilled-driver';
import { downshiftTakenAt, measureDownshift, measureUpshift } from '../lib/upshift-test';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(58)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const DT = 1 / 120;
/** The engine's own tick: 500 Hz, four sub-steps each */
const TICK = VehiclePhysics.FIXED_DT;
const flat = new FlatGroundQuery(0);
const C = LC_LMDH_CONFIG;
const RHO = 1.225;

const makeCar = (cfg: CarPhysicsConfig = C) => new VehiclePhysics({ ground: flat, config: cfg, airDensity: RHO });

function run(car: VehiclePhysics, seconds: number, drive: (car: VehiclePhysics, t: number) => VehicleInputs, stop?: (car: VehiclePhysics, t: number) => boolean, dt = DT): number {
  let t = 0;
  while (t < seconds) {
    car.step(dt, drive(car, t));
    t += dt;
    if (stop?.(car, t)) break;
  }
  return t;
}

/** Power at the driven shafts now (W): each rear wheel's drive torque × its speed */
const shaftPowerW = (car: VehiclePhysics) => car.wheels[2].driveTorqueNm * car.wheels[2].omega + car.wheels[3].driveTorqueNm * car.wheels[3].omega;
const capCurve = new Lut(C.engine.outputPowerCap.curve);
const capShare = new Lut(C.engine.outputPowerCap.vsSpeedKmh);
/** The regulated limit at the shafts at this engine and road speed (W) */
const capW = (rpm: number, kmh: number) => capCurve.evaluate(rpm) * capShare.evaluate(kmh) * 1000;

console.log('\n== Suspension geometry');
{
  const D = 180 / Math.PI;
  for (const front of [true, false]) {
    const spec = front ? C.suspensions.front : C.suspensions.rear;
    const hp = buildDoubleWishboneHardpoints(spec.hardpoints, front, spec.actuation);
    const halfTrack = 0.5 * (front ? C.chassis.trackWidthFront : C.chassis.trackWidthRear);
    const at = (z: number) => solveCornerKinematics3D(hp, z, 0, true, front ? LC_LMDH_HARDPOINTS.wheelRadiusFront : LC_LMDH_HARDPOINTS.wheelRadiusRear);
    const gain = ((at(0.005).uprightCamberRad - at(-0.005).uprightCamberRad) / 0.01) * D;
    const rc = -at(0).contactInboardPerBump * halfTrack;
    check(`${front ? 'Front' : 'Rear'}: the hardpoints give the config's camber gain and roll centre`, Math.abs(gain - spec.camberGainKinematic) < 1 && Math.abs(rc - spec.rollCentreHeight) < 0.003,
      `${fmt(gain, 1)} °/m, roll centre ${fmt(rc * 1000, 1)} mm`);
  }
  // Heave rate a wheel: its corner spring plus half the axle's third spring; ride frequency on the sprung mass
  const sprung = C.chassis.totalMassKg - 2 * C.chassis.unsprungMassFront - 2 * C.chassis.unsprungMassRear;
  const hz = (axle: 'front' | 'rear', share: number) => Math.sqrt((2 * (C.suspensions[axle].springs.wheel_rate + 0.5 * C.suspensions[axle].heave.rate)) / (sprung * share)) / (2 * Math.PI);
  const f = hz('front', C.chassis.frontWeightFraction);
  const r = hz('rear', 1 - C.chassis.frontWeightFraction);
  check('Ride frequencies 4.5–6 Hz on the springs, the front the stiffer', f > r && r > 4.5 && f < 6, `${fmt(f, 1)} / ${fmt(r, 1)} Hz`);
}

console.log('\n== At rest (500 Hz tick)');
{
  const car = makeCar();
  car.reset(0, 0, 0);
  run(car, 4, () => ({ throttle: 0, brake: 1, steer: 0 }));
  const t = car.telemetry;
  const fz = car.wheels.map((w) => w.fz);
  const front = (fz[0] + fz[1]) / fz.reduce((a, b) => a + b, 0);
  check(`Front axle carries ${fmt(C.chassis.frontWeightFraction * 100, 1)} % of the weight`, Math.abs(front - C.chassis.frontWeightFraction) < 0.01, `${fmt(front * 100, 1)} %`);
  check('Rides at 50 / 64 mm', Math.abs(t.aeroHeightFront - 0.05) < 0.003 && Math.abs(t.aeroHeightRear - 0.064) < 0.003,
    `${fmt(t.aeroHeightFront * 1000, 1)} / ${fmt(t.aeroHeightRear * 1000, 1)} mm`);
  // Two seconds of single ticks: nothing may move
  let rhLo = Infinity;
  let rhHi = -Infinity;
  let maxHub = 0;
  let maxVy = 0;
  let maxSpeed = 0;
  let maxSpin = 0;
  run(car, 2, () => ({ throttle: 0, brake: 1, steer: 0 }), (c) => {
    rhLo = Math.min(rhLo, c.telemetry.aeroHeightFront);
    rhHi = Math.max(rhHi, c.telemetry.aeroHeightFront);
    maxHub = Math.max(maxHub, ...c.wheels.map((w) => Math.abs(w.compressionVel)));
    maxVy = Math.max(maxVy, Math.abs(c.velocity.y));
    maxSpeed = Math.max(maxSpeed, Math.hypot(c.velocity.x, c.velocity.z));
    maxSpin = Math.max(maxSpin, c.angularVelocity.length());
    return false;
  }, TICK);
  check('No jitter at rest: body and hubs under 0.1 mm/s', maxVy < 1e-4 && maxHub < 1e-4 && rhHi - rhLo < 1e-5 && maxSpin < 1e-4,
    `body ${fmt(maxVy * 1e6, 1)} µm/s, hubs ${fmt(maxHub * 1e6, 1)} µm/s, ride height ±${fmt(((rhHi - rhLo) / 2) * 1e6, 2)} µm, ${fmt(maxSpin * 1e6, 1)} µrad/s`);
  check('Stands still on the brake', maxSpeed < 1e-3, `${fmt(maxSpeed * 1000, 3)} mm/s`);
}

console.log('\n== Aero against speed (flat, held speed)');
{
  const at = (kmh: number, cfg: CarPhysicsConfig = C) => {
    const car = makeCar(cfg);
    car.reset(0, 0, 0, kmh / 3.6);
    let pedal = 0.5;
    run(car, 8, (c) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.01 : -0.01), 0, 1);
      return { throttle: pedal, brake: 0, steer: 0 };
    });
    const t = car.telemetry;
    const q = 0.5 * RHO * (t.speedKmh / 3.6) ** 2;
    return { clA: t.downforceN / q, cdA: t.dragN / q, bal: t.AERO_BALANCE, front: t.aeroHeightFront, rear: t.aeroHeightRear, downN: t.downforceN };
  };
  const slow = at(100);
  const mid = at(250);
  const fast = at(300);
  // The floor and the splitter gain as the car settles: ≈ 3.9 m² near its static ride height, ≈ 4.3 m² at 300 km/h
  check('CL·A 3.8–4.5 m² from 100 to 300 km/h, growing as it settles', slow.clA > 3.8 && fast.clA < 4.5 && slow.clA < mid.clA && mid.clA < fast.clA,
    `${fmt(slow.clA)} / ${fmt(mid.clA)} / ${fmt(fast.clA)} m² at 100 / 250 / 300 km/h`);
  // The drag the low-drag trim's speed trap holds it to (≈ 0.99 m² on the 1° wing), ≈ 1.1 m² on the sprint's 5.5°
  check('CD·A 1.06–1.13 m²', [slow, mid, fast].every((s) => s.cdA > 1.06 && s.cdA < 1.13), `${fmt(slow.cdA, 3)} / ${fmt(mid.cdA, 3)} / ${fmt(fast.cdA, 3)} m²`);
  check('Downforce over drag 3.85 : 1 at 250 km/h, on 32 / 40 mm', Math.abs(mid.clA / mid.cdA - 3.85) < 0.12 && Math.abs(mid.front - 0.032) < 0.003 && Math.abs(mid.rear - 0.04) < 0.004,
    `${fmt(mid.clA / mid.cdA, 2)} : 1 at ${fmt(mid.front * 1000, 1)} / ${fmt(mid.rear * 1000, 1)} mm`);
  // The nose comes down with speed and the front loads [963]: forward as it settles, but always behind the weight on the
  // front axle, so the car keeps its understeer at speed (an earlier map past the weight at 300 km/h lost the rears)
  const wf = C.chassis.frontWeightFraction * 100;
  check(`Aero balance 42–46 % front, forward as it settles, behind the ${fmt(wf, 1)} % of the weight`,
    slow.bal > 42 && fast.bal < 46 && slow.bal < mid.bal && mid.bal < fast.bal && fast.bal < wf - 0.5,
    `${fmt(slow.bal, 1)} / ${fmt(mid.bal, 1)} / ${fmt(fast.bal, 1)} %`);
  // On the brakes the nose dives and the balance comes forward with it, never past the weight's share [963]
  {
    const car = makeCar();
    car.reset(0, 0, 0, 250 / 3.6);
    let pedal = 0.5;
    run(car, 8, (c) => {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < 250 ? 0.01 : -0.01), 0, 1);
      return { throttle: pedal, brake: 0, steer: 0 };
    });
    const steady = car.telemetry.AERO_BALANCE;
    const steadyFront = car.telemetry.aeroHeightFront;
    let most = steady;
    let lowest = steadyFront;
    run(car, 0.6, () => ({ throttle: 0, brake: 0.6, steer: 0 }), (c) => {
      most = Math.max(most, c.telemetry.AERO_BALANCE);
      lowest = Math.min(lowest, c.telemetry.aeroHeightFront);
      return false;
    });
    check('On the brakes from 250 km/h the nose dives ≥ 4 mm and the balance comes forward 0.6–3 %', lowest < steadyFront - 0.004 && most - steady > 0.6 && most - steady < 3 && most < wf,
      `${fmt(steady, 1)} → ${fmt(most, 1)} %, front ${fmt(steadyFront * 1000, 1)} → ${fmt(lowest * 1000, 1)} mm`);
  }
  check('Floor clear of the ground at 300 km/h', Math.min(fast.front, fast.rear) > 0.015, `${fmt(fast.front * 1000, 1)} / ${fmt(fast.rear * 1000, 1)} mm, ${fmt(fast.downN / 1000, 1)} kN of downforce`);
  // The long-circuit trim: the 1° wing (4.5° less, 0.065 m² of CL·A and 0.022 m² of CD·A a degree) and the front's dive
  // planes off, which shed the front's share of it so the balance stays put
  const low = at(250, LC_LMDH_LONG_CONFIG);
  check('The low-drag trim sheds ≈ 0.10 m² of CD·A and ≈ 0.65 m² of CL·A', Math.abs(mid.cdA - low.cdA - 0.1) < 0.015 && mid.clA - low.clA > 0.5 && mid.clA - low.clA < 0.8,
    `CD·A ${fmt(low.cdA, 3)} m², CL·A ${fmt(low.clA)} m², balance ${fmt(low.bal, 1)} % front`);
  // Each garage package trims the front with the wing: the balance stays within a point of the balanced package's
  const pkgBal = (Object.entries(LC_LMDH_SIM_PROFILE.aeroPackagesDeg) as [string, [number, number]][]).map(([name, [f, r]]) => {
    const cfg = structuredClone(C);
    for (const w of cfg.aero.wings) w.angleDeg += w.name === 'FRONT_WING' ? f : w.name === 'REAR_WING' ? r : 0;
    return { name, b150: at(150, cfg).bal, b250: at(250, cfg).bal, clA: at(250, cfg).clA };
  });
  const ref = pkgBal.find((p) => p.name === 'balanced')!;
  check('Every aero package keeps the balance within 1 % of balanced', pkgBal.every((p) => Math.abs(p.b150 - ref.b150) < 1 && Math.abs(p.b250 - ref.b250) < 1),
    pkgBal.map((p) => `${p.name} ${fmt(p.b150, 1)} / ${fmt(p.b250, 1)} %`).join(', '));
  const hi = pkgBal.find((p) => p.name === 'high_downforce')!;
  const lo = pkgBal.find((p) => p.name === 'low_downforce')!;
  check('High downforce adds CL·A and low drag sheds it', hi.clA > ref.clA + 0.1 && lo.clA < ref.clA - 0.4,
    `${fmt(lo.clA)} / ${fmt(ref.clA)} / ${fmt(hi.clA)} m² at 250 km/h`);
}

const pad = createFlatTestTrack(40_000, 3000);

console.log('\n== Under the most aero load (500 Hz tick)');
{
  // Standing on the brake in a 322 km/h headwind: the downforce of its top speed with no road passing under the tyres
  // (the engine adds a road texture under a moving car), so anything that still moves is the solver's own
  const parked = makeCar();
  parked.reset(0, 0, 0);
  parked.windWorld.set(0, 0, -322 / 3.6).applyQuaternion(parked.quaternion);
  run(parked, 6, () => ({ throttle: 0, brake: 1, steer: 0 }));
  let lo = Infinity;
  let hi = -Infinity;
  let maxHub = 0;
  let maxVy = 0;
  run(parked, 2, () => ({ throttle: 0, brake: 1, steer: 0 }), (c) => {
    lo = Math.min(lo, c.telemetry.aeroHeightFront);
    hi = Math.max(hi, c.telemetry.aeroHeightFront);
    maxHub = Math.max(maxHub, ...c.wheels.map((w) => Math.abs(w.compressionVel)));
    maxVy = Math.max(maxVy, Math.abs(c.velocity.y));
    return false;
  }, TICK);
  check('No jitter under ≈ 19 kN of downforce', parked.telemetry.downforceN > 17_000 && maxVy < 1e-4 && maxHub < 1e-4 && hi - lo < 1e-5,
    `${fmt(parked.telemetry.downforceN / 1000, 1)} kN at ${fmt(parked.telemetry.aeroHeightFront * 1000, 1)} / ${fmt(parked.telemetry.aeroHeightRear * 1000, 1)} mm: body ${fmt(maxVy * 1e6, 1)} µm/s, hubs ${fmt(maxHub * 1e6, 1)} µm/s, ride height ±${fmt(((hi - lo) / 2) * 1e6, 2)} µm`);

  // At its top speed over the road's texture (≈ 0.5 mm rms): the floor moves a fraction of that and stays off its stops
  const car = makeCar();
  car.reset(0, 0, 0, 318 / 3.6);
  run(car, 12, () => ({ throttle: 1, brake: 0, steer: 0 }));
  let rideLo = Infinity;
  let rideHi = -Infinity;
  let sumA = 0;
  let n = 0;
  let prevVy = car.velocity.y;
  let frontTravel = 0;
  let rearTravel = 0;
  run(car, 3, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => {
    rideLo = Math.min(rideLo, c.telemetry.aeroHeightFront);
    rideHi = Math.max(rideHi, c.telemetry.aeroHeightFront);
    const a = (c.velocity.y - prevVy) / TICK;
    prevVy = c.velocity.y;
    sumA += a * a;
    n++;
    frontTravel = Math.max(frontTravel, c.wheels[0].compression, c.wheels[1].compression);
    rearTravel = Math.max(rearTravel, c.wheels[2].compression, c.wheels[3].compression);
    return false;
  }, TICK);
  const rmsG = Math.sqrt(sumA / n) / 9.81;
  check('At top speed the floor rides the road\'s texture within ±0.25 mm', rideHi - rideLo < 5e-4 && rmsG < 0.03 && rideLo > 0.012,
    `${fmt(car.telemetry.speedKmh, 1)} km/h: front ride height ${fmt(rideLo * 1000, 2)}–${fmt(rideHi * 1000, 2)} mm, body ${fmt(rmsG * 1000, 1)} mg rms`);
  // The low-drag trim's 11 / 12 mm third-spring packers hold the floor up at top speed: on them, a few mm into them
  check('On the third-spring packers there, a few mm in', frontTravel < C.suspensions.front.heave.packerGap + 0.006 && rearTravel < C.suspensions.rear.heave.packerGap + 0.006,
    `travel ${fmt(frontTravel * 1000, 1)} of ${C.suspensions.front.heave.packerGap * 1000} mm front, ${fmt(rearTravel * 1000, 1)} of ${C.suspensions.rear.heave.packerGap * 1000} mm rear`);
}

console.log('\n== Straight line through the adapter (its own TC)');
{
  const sprint = (profile = LC_LMDH_SIM_PROFILE) => {
    const sim = createLcLmdhSim(pad, null, profile);
    sim.assistPreset = 'semi_pro';
    sim.teleportToDistance(1000, 0);
    const at: Record<number, number> = {};
    let vmax = 0;
    for (let t = 0; t < 75; t += DT) {
      sim.step(DT, { throttle: 1 });
      const v = sim.telemetry.speedKmh;
      vmax = Math.max(vmax, v);
      for (const mark of [100, 200, 300]) if (at[mark] === undefined && v >= mark) at[mark] = t;
    }
    return { at, vmax, rpm: sim.telemetry.rpm, gear: sim.telemetry.gear };
  };
  const s = sprint();
  // Traction-limited to ≈ 130 km/h (1.0 g at 54 km/h), then 507 kW on 1180 kg with fuel
  check('0-100 km/h 2.8–3.6 s', s.at[100] > 2.8 && s.at[100] < 3.6, `${fmt(s.at[100])} s`);
  check('0-200 km/h 6.2–7.6 s', s.at[200] > 6.2 && s.at[200] < 7.6, `${fmt(s.at[200])} s`);
  // The endurance trim's drag (CD·A ≈ 1.1 m² on the 5.5° wing) takes the last of it toward 20 s
  check('0-300 km/h 15–20.5 s', s.at[300] > 15 && s.at[300] < 20.5, `${fmt(s.at[300])} s`);
  // 506 kW against CD·A 0.99 m² and the tyres' rolling loss under ≈ 17 kN of downforce: seventh runs out past Nmax,
  // where the regulated power falls away
  check('Short set, 5.5° wing: seventh runs out at 304–318 km/h', s.vmax > 304 && s.vmax < 318 && s.gear === 7 && s.rpm > LC_LMDH_POWER.nMax && s.rpm < C.gearbox.gears.redline_rpm,
    `${fmt(s.vmax, 1)} km/h at ${fmt(s.rpm, 0)} rpm`);
  // The class's cars were timed at 322.7–326.7 km/h through the speed trap of a banked oval's road course in
  // qualifying, on the long gear set and little wing. A trap is short of the car's terminal speed, and the long set's
  // rule puts 340 km/h at Nmax: the car must reach the trap's speeds and stay under the rule's
  const l = sprint(LC_LMDH_LONG_SIM_PROFILE);
  // At ρ 1.225: ≈ 325 km/h, the ≈ 330 of the trim's sea-level summer air (scripts/physics/endurance-report.ts)
  check('Long set, 1° wing: terminal speed 320–335 km/h, under Nmax', l.vmax > 320 && l.vmax < 335 && l.rpm <= LC_LMDH_POWER.nMax, `${fmt(l.vmax, 1)} km/h at ${fmt(l.rpm, 0)} rpm`);
  const wing = (cfg: CarPhysicsConfig, deg: number): CarPhysicsConfig => ({ ...cfg, aero: { ...cfg.aero, wings: cfg.aero.wings.map((w) => (w.name === 'REAR_WING' ? { ...w, angleDeg: deg } : w)) } });
  /** Flat out from a corner's exit speed: the speed at each distance (km/h), and where it ends */
  const pullFrom = (cfg: CarPhysicsConfig, kmh: number, marks: number[]) => {
    const car = makeCar(cfg);
    car.reset(0, 0, 0, kmh / 3.6);
    const at: number[] = [];
    let dist = 0;
    run(car, 70, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => {
      dist += (c.telemetry.speedKmh / 3.6) * DT;
      if (at.length < marks.length && dist >= marks[at.length]) at.push(c.telemetry.speedKmh);
      return false;
    });
    return { at, terminal: car.telemetry.speedKmh };
  };
  const longMid = pullFrom(wing(LC_LMDH_LONG_CONFIG, 5.5), 130, [1500]);
  // The same gears on the sprint trim's wing: slower than on the 1° wing, faster than the sprint set's seventh allows
  check('Long set on the 5.5° wing: between the sprint set\'s top speed and the 1° wing\'s', longMid.terminal > s.vmax && longMid.terminal < l.vmax, `${fmt(longMid.terminal, 1)} km/h (trap 322.7–326.7)`);
  // Where the traps stand is not in the timing files: 1.5 km of full throttle from a 130 km/h corner [est]
  const longRun = pullFrom(LC_LMDH_LONG_CONFIG, 130, [1500]);
  check('Long set, 1° wing: 310–330 km/h after 1.5 km from 130 km/h', longRun.at[0] > 310 && longRun.at[0] < 330, `${fmt(longRun.at[0], 1)} km/h (trap 322.7–326.7)`);
  // The sprint circuit's trap, at the end of a straight of about a kilometre: 288–291 km/h, on more wing than 5.5°.
  // From a 100 km/h corner [est] the car passes that between 800 m and 1 km
  const sprintRun = pullFrom(wing(C, 9), 100, [800, 1000]);
  check('Sprint set, 9° wing: 284–304 km/h between 800 m and 1 km from 100 km/h', sprintRun.at[0] > 284 && sprintRun.at[1] < 304, `${fmt(sprintRun.at[0], 1)} km/h at 800 m, ${fmt(sprintRun.at[1], 1)} at 1 km (trap 288–291)`);
}

console.log('\n== The regulated power at the driveshafts');
{
  // Flat out from 60 km/h through the gears, in each hybrid mode, as means over 0.2 s (the regulations' own averaging
  // window for the shafts' torque, Art. 5.4.1). The limit is on what the engine and the motor send to the shafts: the
  // shafts' power plus what the engine's own flywheel takes up or gives back as it changes speed. The flywheel's share
  // is not limited here: after an up-shift and as wheelspin ends, the slowing engine hands its energy to the shafts
  // (≈ 17 kJ a change) on top of the limit, which a real car's controller would trim against its torque sensors
  const pull = (deployKw: number, soc: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, 60 / 3.6);
    car.motorDeployKw = deployKw;
    car.ersEnergyJ = soc * C.ers.ERS_MAX_CHARGE;
    const N = Math.round(0.2 / TICK);
    const sent: number[] = [];
    const limits: number[] = [];
    let sumSent = 0;
    let sumLimit = 0;
    let worst = 0;
    let overJ = 0;
    let changes = 0;
    let gear = car.gear;
    let peakW = 0;
    let peakRpm = 0;
    let deployedJ = 0;
    let shaftOver = 0;
    let t250 = NaN;
    let omega = (car.rpm * Math.PI) / 30;
    const e0 = car.ersEnergyJ;
    run(car, 40, () => ({ throttle: 1, brake: 0, steer: 0 }), (c, t) => {
      const now = (c.rpm * Math.PI) / 30;
      const flywheelW = (C.gearbox.efficiency * 0.5 * C.engine.inertia * (now * now - omega * omega)) / TICK;
      omega = now;
      const p = shaftPowerW(c);
      const limit = capW(c.rpm, c.telemetry.speedKmh);
      sent.push(p + flywheelW);
      limits.push(limit);
      sumSent += p + flywheelW;
      overJ += Math.max(0, p - limit) * TICK;
      if (c.gear > gear) changes++;
      gear = c.gear;
      sumLimit += limit;
      if (sent.length > N) {
        sumSent -= sent.shift()!;
        sumLimit -= limits.shift()!;
      }
      deployedJ += Math.max(0, c.telemetry.MGUK_POWER) * TICK;
      // The torque sensors' own reading: what the engine and motor send into the shafts this tick
      shaftOver = Math.max(shaftOver, c.driveshaftPowerW / limit);
      if (sent.length === N) {
        worst = Math.max(worst, sumSent / sumLimit);
        if (sumSent / N > peakW) {
          peakW = sumSent / N;
          peakRpm = c.rpm;
        }
      }
      if (Number.isNaN(t250) && c.telemetry.speedKmh >= 250) t250 = t;
      return false;
    }, TICK);
    return { worst, overJ, changes, peakW, peakRpm, deployedJ, usedJ: e0 - car.ersEnergyJ, t250, shaftOver };
  };
  const qual = pull(50, 1);
  const none = pull(0, 1);
  // Measured at the wheels, past the halfshafts: their twist stores some of the drive and hands it back after a change,
  // which the 0.2 s mean may show as up to 1 % over
  check('Engine and motor never send more than the limit, deploying or not', qual.worst <= 1.01 && none.worst <= 1.01, `at most ${fmt(qual.worst * 100, 1)} % of it deploying, ${fmt(none.worst * 100, 1)} % without`);
  // The tick's mean against the limit at its last engine speed: on the curve's falling side, up to 1 % apart
  check('The driveshafts\' torque sensors never read over the limit, deploying or not', qual.shaftOver <= 1.01 && none.shaftOver <= 1.01,
    `at most ${fmt(qual.shaftOver * 100, 2)} % deploying, ${fmt(none.shaftOver * 100, 2)} % without (driveshaftPowerW)`);
  // Wet-road 1st-gear wheelspin flare: rapid engine acceleration across the falling flank past Nmax still obeys the cap
  {
    const flare = makeCar();
    flare.reset(0, 0, 0, 55 / 3.6);
    flare.motorDeployKw = 50;
    flare.ersEnergyJ = C.ers.ERS_MAX_CHARGE;
    flare.waterMm = 0.25;
    flare.wheelWaterMm.fill(0.25);
    flare.wetness = wetnessFromWater(0.25);
    let maxOver = 0;
    let maxDpm = 0;
    let prevRpm = flare.rpm;
    run(flare, 2.5, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => {
      const lim = capW(c.rpm, c.telemetry.speedKmh);
      maxOver = Math.max(maxOver, c.driveshaftPowerW / lim);
      if (c.rpm > LC_LMDH_POWER.nMax) maxDpm = Math.max(maxDpm, (c.rpm - prevRpm) / TICK);
      prevRpm = c.rpm;
      return false;
    }, TICK);
    check('Driveshaft torque cap holds under rapid wet wheelspin flare past Nmax', maxOver <= 1.01 && maxDpm > 6000,
      `at most ${fmt(maxOver * 100, 2)} % of cap at ${fmt(maxDpm, 0)} rpm/s flare`);
  }
  check('The car reaches the limit: 507 kW to the shafts', qual.peakW > 500_000 && qual.peakW < 508_500 && none.peakW > 500_000 && none.peakW < 508_500,
    `${fmt(qual.peakW / 1000, 1)} kW at ${fmt(qual.peakRpm, 0)} rpm deploying, ${fmt(none.peakW / 1000, 1)} kW without`);
  // Not modelled: trimming the engine against the flywheel's own energy, which the shafts' sensors would also read
  check('The flywheel hands the shafts under 25 kJ over the limit a change', qual.changes >= 4 && qual.overJ / qual.changes < 25_000 && none.overJ / none.changes < 25_000,
    `${fmt(qual.overJ / qual.changes / 1000, 1)} kJ a change deploying, ${fmt(none.overJ / none.changes / 1000, 1)} kJ without, over ${qual.changes} up-shifts`);
  // The engine gives way to the motor: 50 kW of deployment buys no time
  check('Deploying adds no power: 60–250 km/h within 1 % either way', Math.abs(qual.t250 / none.t250 - 1) < 0.01, `${fmt(qual.t250)} s deploying, ${fmt(none.t250)} s without`);
  check('The store pays for the deployment through its 95 % efficiency', qual.deployedJ > 300_000 && Math.abs(qual.usedJ / (qual.deployedJ / C.ers.deployEfficiency) - 1) < 0.01 && none.usedJ === 0,
    `${fmt(qual.deployedJ / 1e6, 2)} MJ at the crank for ${fmt(qual.usedJ / 1e6, 2)} MJ of charge`);
}

console.log('\n== Hybrid: deployment, regeneration and the store');
{
  // Steady flat out at 200 km/h on the deploy dial's 50 kW and a full store: all 50 kW, never more
  {
    const car = makeCar();
    car.reset(0, 0, 0, 200 / 3.6);
    car.motorDeployKw = 50;
    car.ersEnergyJ = C.ers.ERS_MAX_CHARGE;
    let peak = 0;
    run(car, 3, () => ({ throttle: 1, brake: 0, steer: 0 }), (c, t) => {
      if (t > 1) peak = Math.max(peak, c.telemetry.MGUK_POWER);
      return false;
    });
    check('Deploys 50 kW flat out, never more', peak > 49_000 && peak <= 50_000 * 1.005, `${fmt(peak / 1000, 1)} kW`);
  }
  // No deployment speed: the LMDh regulations have none (the 120 km/h was the LMH cars' front axle)
  {
    const car = makeCar();
    car.reset(0, 0, 0, 70 / 3.6);
    car.motorDeployKw = 50;
    car.ersEnergyJ = 0.8 * C.ers.ERS_MAX_CHARGE;
    let below = 0;
    run(car, 1.5, () => ({ throttle: 0.6, brake: 0, steer: 0 }), (c) => {
      if (c.telemetry.speedKmh < 110) below = Math.max(below, c.telemetry.MGUK_POWER);
      return false;
    });
    check('Deploys under 120 km/h (no deployment speed for an LMDh)', below > 20_000, `${fmt(below / 1000, 1)} kW under 110 km/h`);
  }
  // Art. 5.5.2: below 160 km/h on the throttle the motor's torque demand varies no faster than 50 Hz, so a traction
  // control chattering at every tick reaches it smoothed; the same car without the rule passes the chatter on
  {
    const chatter = (cfg: CarPhysicsConfig) => {
      const car = makeCar(cfg);
      car.reset(0, 0, 0, 120 / 3.6);
      car.motorDeployKw = 50;
      car.ersEnergyJ = 0.8 * C.ers.ERS_MAX_CHARGE;
      let k = 0;
      let last = Number.NaN;
      let worst = 0;
      run(car, 0.6, () => ({ throttle: 1, brake: 0, steer: 0, ignitionCut: k++ % 2 ? 0.02 : 1 }), (c, t) => {
        const tq = c.telemetry.MGUK_POWER / Math.max(1, c.engineOmega);
        if (t > 0.2 && Number.isFinite(last)) worst = Math.max(worst, Math.abs(tq - last));
        last = tq;
        return false;
      }, 0.002);
      return worst;
    };
    const filtered = chatter(C);
    const raw = chatter({ ...C, ers: { ...C.ers, mguDemandFilter: undefined } });
    check('Under 160 km/h a chattering traction control reaches the motor smoothed (Art. 5.5.2)', filtered < 0.5 * raw && raw > 1,
      `motor torque steps of ${fmt(filtered, 1)} Nm a tick, ${fmt(raw, 1)} Nm without the rule`);
  }
  // An empty store deploys nothing; a full one takes no more
  {
    const car = makeCar();
    car.reset(0, 0, 0, 200 / 3.6);
    car.motorDeployKw = 50;
    car.ersEnergyJ = 0;
    let peak = 0;
    run(car, 2, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => {
      peak = Math.max(peak, c.telemetry.MGUK_POWER);
      return false;
    });
    const full = makeCar();
    full.reset(0, 0, 0, 280 / 3.6);
    full.ersEnergyJ = C.ers.ERS_MAX_CHARGE;
    let regen = 0;
    run(full, 2, () => ({ throttle: 0, brake: 0.5, steer: 0 }), (c) => {
      regen = Math.min(regen, c.telemetry.MGUK_POWER);
      return false;
    });
    check('An empty store deploys nothing, a full one takes no more', peak === 0 && regen === 0 && full.ersEnergyJ === C.ers.ERS_MAX_CHARGE, `${fmt(peak / 1000, 1)} kW out, ${fmt(regen / 1000, 1)} kW in`);
  }
  // A stop from 300 km/h at half pedal: up to 200 kW into the store through 90 %, and the rear calipers give way to it
  const stop = (soc: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, 300 / 3.6);
    car.ersEnergyJ = soc * C.ers.ERS_MAX_CHARGE;
    const e0 = car.ersEnergyJ;
    const x0 = car.position.clone();
    let peak = 0;
    let harvested = 0;
    let rearLock = 0;
    run(car, 12, () => ({ throttle: 0, brake: 0.5, steer: 0 }), (c) => {
      peak = Math.min(peak, c.telemetry.MGUK_POWER);
      harvested += Math.max(0, -c.telemetry.MGUK_POWER) * TICK;
      if (c.telemetry.speedKmh > 60) rearLock = Math.max(rearLock, -Math.min(c.wheels[2].slipRatio, c.wheels[3].slipRatio));
      return c.telemetry.speedKmh <= 100;
    }, TICK);
    return { peak, harvested, gained: car.ersEnergyJ - e0, dist: car.position.distanceTo(x0), rearLock };
  };
  const regen = stop(0.2);
  const friction = stop(1);
  check('Regenerates up to 200 kW on the brakes, never more', regen.peak < -150_000 && regen.peak >= -200_000 * 1.01, `${fmt(-regen.peak / 1000, 1)} kW`);
  check('The store gains 90 % of what the motor takes', regen.harvested > 200_000 && Math.abs(regen.gained / (regen.harvested * C.ers.harvestEfficiency) - 1) < 0.01,
    `${fmt(regen.harvested / 1e6, 2)} MJ at the crank, ${fmt(regen.gained / 1e6, 2)} MJ stored (300–100 km/h at half pedal)`);
  // Brake-by-wire: the rear axle brakes what the pedal asks with the motor or without it
  check('Brake-by-wire: the same stop with regeneration as on the calipers alone', Math.abs(regen.dist / friction.dist - 1) < 0.02 && regen.rearLock < 0.12,
    `${fmt(regen.dist, 1)} m regenerating, ${fmt(friction.dist, 1)} m on a full store, rear slip at most ${fmt(regen.rearLock * 100, 1)} %`);
  // The hybrid fills the turbos' lag: off a closed throttle in fourth (it may deploy at any speed), the car pulls harder
  // in the first 0.3 s
  const step = (deployKw: number) => {
    const car = makeCar();
    car.reset(0, 0, 0, 140 / 3.6);
    car.autoShift = false;
    car.motorDeployKw = deployKw;
    car.ersEnergyJ = 0.4 * C.ers.ERS_MAX_CHARGE;
    run(car, 2, (c) => ({ throttle: 0, brake: 0, steer: 0, shiftUp: c.gear < 4, shiftDown: c.gear > 4 }));
    const v0 = car.telemetry.speedKmh;
    run(car, 0.3, () => ({ throttle: 1, brake: 0, steer: 0 }));
    return car.telemetry.speedKmh - v0;
  };
  const filled = step(50);
  const lagging = step(0);
  check('The motor fills the turbos\' lag off a closed throttle', filled > lagging * 1.03, `+${fmt(filled, 2)} km/h in 0.3 s deploying, +${fmt(lagging, 2)} km/h without`);
}

console.log('\n== Braking through the adapter');
{
  /** A stop on a pedal, or as the AI brakes (`pedal` 'ai': the autopilot on its own assisted-preset ABS) */
  const stop = (preset: 'pro' | 'assisted', pedal: number | 'ai' = 1) => {
    const sim = createLcLmdhSim(pad);
    sim.assistPreset = preset;
    sim.teleportToDistance(1000, 300 / 3.6);
    for (let t = 0; t < 0.5; t += DT) sim.step(DT, { throttle: 0.9 });
    if (pedal === 'ai') brakeAsTheAi(sim, true);
    const s0 = sim.sMeters;
    const v0 = sim.telemetry.speedKmh;
    const gs: number[] = [];
    let lockFront = 0;
    let lockRear = 0;
    let time = 0;
    for (; time < 12 && sim.telemetry.speedKmh > 100; time += DT) {
      sim.step(DT, pedal === 'ai' ? {} : { brake: pedal });
      gs.push(-sim.telemetry.longitudinalG);
      const slip = sim.telemetry.wheelSlipRatios;
      lockFront = Math.max(lockFront, -Math.min(slip[0], slip[1]));
      lockRear = Math.max(lockRear, -Math.min(slip[2], slip[3]));
    }
    gs.sort((a, b) => a - b);
    return { dist: sim.sMeters - s0, v0, time, peakG: gs[Math.floor(gs.length * 0.98)], meanG: (v0 - sim.telemetry.speedKmh) / 3.6 / time / 9.81, lockFront, lockRear };
  };
  // The car's braking on threshold ABS, the AI's: the player's Assisted ABS is a driver aid on a car without factory
  // ABS and stops longer by design (checked below)
  const abs = stop('assisted', 'ai');
  const raw = stop('pro');
  const light = stop('pro', 0.6);
  // ≈ 1.5 g of downforce and 0.35 g of drag at 300 km/h, ≈ 1.7 g on the tyres alone at 100
  check('300–100 km/h in 105–130 m with the Assisted preset\'s ABS (the AI\'s)', abs.dist > 105 && abs.dist < 130, `${fmt(abs.dist, 1)} m in ${fmt(abs.time)} s from ${fmt(abs.v0, 0)} km/h`);
  check('Peak 3.2–3.8 g, 2.3–2.8 g over the stop', abs.peakG > 3.2 && abs.peakG < 3.8 && abs.meanG > 2.3 && abs.meanG < 2.8, `peak ${fmt(abs.peakG)} g, mean ${fmt(abs.meanG)} g`);
  check('A stamp locks the wheels without ABS, and stops later', raw.lockFront > 0.5 && raw.dist > abs.dist, `max lock ${fmt(raw.lockFront)}, ${fmt(raw.dist, 1)} m`);
  // The player's Assisted ABS: lock-free and straight on a full pedal, never shorter than a skilled threshold braker
  // (verify-assist-pace.ts)
  const aid = absAgainstThreshold(() => createLcLmdhSim(pad), 'assisted', 300, 100);
  check("The player's Assisted ABS: lock-free, straight, never shorter than threshold braking", aid.ratio > 0.995 && aid.absLock < 0.5 && aid.absSlipDeg < 3,
    `${fmt(aid.absM, 1)} m vs ${fmt(aid.thresholdM, 1)} m threshold (+${fmt((aid.ratio - 1) * 100, 1)} %), max lock ${fmt(aid.absLock)}, ${fmt(aid.absSlipDeg, 1)}°`);
  // 60 % front: as the downforce bleeds off the fronts give first, which keeps the car straight
  check('The fronts give before the rears', light.lockFront > light.lockRear && light.lockRear < 0.3, `at 60 % pedal: front ${fmt(light.lockFront)}, rear ${fmt(light.lockRear)}`);
  // The rears keep a margin past the fronts' lock where they have least grip, slow and loaded off by the braking: at 80
  // and 150 km/h they hold to ≥ 15 points of pedal past the least that locks a front (the brief's 56.4 % gave them 15
  // at 80 and 8 at 150, and a stamp spun the car)
  const lockPedal = (kmh: number, axle: 0 | 1) => {
    const locks = (pedal: number) => {
      const sim = createLcLmdhSim(pad);
      sim.assistPreset = 'pro';
      sim.teleportToDistance(1000, kmh / 3.6);
      for (let t = 0; t < 0.4; t += DT) sim.step(DT, { throttle: 0.4 });
      let lock = 0;
      for (let t = 0; t < 0.6 && sim.telemetry.speedKmh > kmh * 0.8; t += DT) {
        sim.step(DT, { brake: pedal });
        const slip = sim.telemetry.wheelSlipRatios;
        lock = Math.max(lock, -Math.min(slip[axle * 2], slip[axle * 2 + 1]));
      }
      return lock >= 0.25;
    };
    if (!locks(1)) return 1.01;
    let lo = 0.1;
    let hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      if (locks(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const margins = [80, 150].map((kmh) => ({ kmh, front: lockPedal(kmh, 0), rear: lockPedal(kmh, 1) }));
  check('The rears lock ≥ 15 points of pedal after the fronts at 80 and 150 km/h', margins.every((m) => m.rear - m.front >= 0.15),
    margins.map((m) => `${m.kmh} km/h: front ${fmt(m.front * 100, 0)} %, rear ${m.rear > 1 ? 'none' : `${fmt(m.rear * 100, 0)} %`}`).join(', '));
  const pm = LC_LMDH_PROFILE_CAR;
  let planned = 0;
  for (let v = 300 / 3.6; v > 100 / 3.6; v -= 0.05) {
    const grip = pm.muLong * (9.81 + (pm.downforceCoef * v * v) / pm.massKg);
    const decel = Math.min(grip, pm.maxBrakeForceN / pm.massKg) + (pm.dragCoef * v * v) / pm.massKg;
    planned += (v * 0.05) / decel;
  }
  check('Braking line never plans shorter than the car stops', planned >= abs.dist * 0.95, `${fmt(planned, 1)} m planned vs ${fmt(abs.dist, 1)} m stopped`);
}

console.log('\n== Cornering (flat, steer ramp at constant speed)');
// Slicks out of 60 °C: μ ≈ 1.7 across the car at low speed, the downforce adding its share of the weight above it.
// One of the class's cars held about 2.1 g at 115 km/h and 2.3 g at 142 km/h on a race lap (speeds read off its onboard
// footage, radii from an ideal line, each ± 15 %): the peaks here sit around those, not under them
for (const [kmh, lo, hi] of [
  [100, 1.8, 2.2],
  [200, 2.45, 2.95],
  [250, 2.85, 3.4],
] as const) {
  const car = makeCar();
  car.reset(0, 0, 0, kmh / 3.6);
  let maxLat = 0;
  let maxMeanLat = 0;
  const latWin: number[] = [];
  let pedal = 0.3;
  let frontSa = 0;
  let rearSa = 0;
  let outerFrontBands: [number, number, number] = [0, 0, 0];
  run(car, 12, (c, t) => {
    pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.02 : -0.02), 0, 1);
    return { throttle: pedal, brake: 0, steer: -Math.min(1, t / 12) * 0.5 };
  }, (c) => {
    const lat = Math.abs(c.telemetry.latG);
    latWin.push(lat);
    if (latWin.length > 30) latWin.shift();
    if (latWin.length === 30) {
      const m = latWin.reduce((a, b) => a + b, 0) / 30;
      if (m > maxMeanLat) {
        maxMeanLat = m;
        const sh = c.wheels[1].bandLoadShares;
        outerFrontBands = [sh[0], sh[1], sh[2]];
      }
    }
    if (lat > maxLat) {
      maxLat = lat;
      frontSa = 0.5 * (Math.abs(c.wheels[0].slipAngleRad) + Math.abs(c.wheels[1].slipAngleRad));
      rearSa = 0.5 * (Math.abs(c.wheels[2].slipAngleRad) + Math.abs(c.wheels[3].slipAngleRad));
    }
    const beta = Math.atan2(c.velocity.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(c.quaternion)), c.velocity.dot(new THREE.Vector3(0, 0, 1).applyQuaternion(c.quaternion)));
    return Math.abs(beta) > 0.35;
  });
  check(`Peak lateral at ${kmh} km/h ${lo}–${hi} g`, maxLat > lo && maxLat < hi, `${fmt(maxLat, 2)} g (0.25 s mean ${fmt(maxMeanLat, 2)} g)`);
  if (kmh === 100) {
    check('100 km/h outside-front contact patch flattens under lateral load (V3 shift)',
      outerFrontBands[2] >= 0.25 && outerFrontBands[0] <= 0.42 && maxMeanLat >= 1.95 && maxMeanLat <= 2.15,
      `I/M/O=${outerFrontBands.map((b) => fmt(b, 2)).join('/')}, sustained ${fmt(maxMeanLat, 2)} g`);
  }
  check(`Understeers at the limit at ${kmh} km/h`, frontSa > rearSa, `front ${fmt((frontSa * 180) / Math.PI, 1)}°, rear ${fmt((rearSa * 180) / Math.PI, 1)}° slip at the peak`);
}

console.log('\n== Traction control through the adapter');
{
  const damp = { waterMm: 0.3, wetness: wetnessFromWater(0.3), ambientC: 15, rain: 0.3 };
  const exit = (tcOn: boolean) => {
    const sim = createLcLmdhSim(pad, null, LC_LMDH_SIM_PROFILE);
    sim.assistPreset = tcOn ? 'semi_pro' : 'pro';
    // Pro starts on the car's own TC: off here, as a driver can switch it
    if (!tcOn) sim.setLiveTuner({ tcLevel: 0 });
    sim.setWeatherSample(damp);
    sim.teleportToDistance(1000, 80 / 3.6);
    let sum = 0;
    let n = 0;
    for (let t = 0; t < 2; t += DT) {
      sim.setWeatherSample(damp);
      sim.step(DT, { throttle: 1 });
      sum += Math.max(sim.telemetry.wheelSlipRatios[2], sim.telemetry.wheelSlipRatios[3]);
      n++;
    }
    return sum / n;
  };
  const tc = exit(true);
  const raw = exit(false);
  // The semi-pro preset's TC (Pro starts on it too, switched off on the other side): its 6 % target in the two seconds it
  // works on a damp road
  check('The car\'s own TC holds rear wheelspin on a damp road', tc < 0.15 && tc < raw * 0.6, `mean rear slip ${fmt(tc, 2)} with TC, ${fmt(raw, 2)} with it off`);
}

console.log('\n== Gearbox and limiter');
{
  // Held in first, flat out: the limiter keeps the engine at the end of its regulated curve
  const sim = createLcLmdhSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = false;
  sim.teleportToDistance(1000, 30 / 3.6);
  let maxRpm = 0;
  for (let t = 0; t < 8; t += DT) {
    sim.step(DT, { throttle: 1 });
    maxRpm = Math.max(maxRpm, sim.telemetry.rpm);
  }
  const redline = C.gearbox.gears.redline_rpm;
  check('Held in first, the limiter stops the engine at 1.025 Nmax', sim.telemetry.gear === 1 && maxRpm > redline - 150 && maxRpm < redline + 80, `${fmt(maxRpm, 0)} rpm of ${redline}`);
  // The auto box takes every gear on the way to top speed and changes up around Nmax
  const auto = createLcLmdhSim(pad);
  auto.assistPreset = 'semi_pro';
  auto.teleportToDistance(1000, 0);
  const shiftRpm: number[] = [];
  let gear = auto.telemetry.gear;
  let lastRpm = 0;
  for (let t = 0; t < 40; t += DT) {
    auto.step(DT, { throttle: 1 });
    if (auto.telemetry.gear === gear + 1) shiftRpm.push(lastRpm);
    gear = auto.telemetry.gear;
    lastRpm = auto.telemetry.rpm;
  }
  check('The auto box takes all seven gears, changing up near Nmax', gear === 7 && shiftRpm.length === 6 && shiftRpm.slice(1).every((r) => Math.abs(r - LC_LMDH_POWER.nMax) < 250),
    `up-shifts at ${shiftRpm.map((r) => fmt(r, 0)).join(', ')} rpm`);

  const u = measureUpshift((t) => createLcLmdhSim(t), 120);
  check('An up-shift on a light pedal: the drive goes, the wheels slip under 15 %', u.to === u.from + 1 && u.gMin < u.gBefore - 0.05 && u.slipPeak < 0.15,
    `gear ${u.from} → ${u.to}, slip ${(u.slipBefore * 100).toFixed(1)} % → ${(u.slipPeak * 100).toFixed(1)} %, ${u.gBefore.toFixed(2)} g → ${u.gMin.toFixed(2)} … ${u.gPeak.toFixed(2)} g`);
  const d = measureDownshift((t) => createLcLmdhSim(t), 200, 5, 0.4);
  check('A down-shift on the brakes: no wheel slips past 8 %, the car is not tugged 0.3 g harder', d.to === d.from - 1 && d.slipPeak < 0.08 && d.gMin > d.gBefore - 0.3,
    `gear ${d.from} → ${d.to}, ${d.gBefore.toFixed(2)} g → ${d.gMin.toFixed(2)} … ${d.gMax.toFixed(2)} g, slip at most ${(d.slipPeak * 100).toFixed(1)} %`);
  // Over-rev protection (Art. 9.8.4): a shift that would land over the limiter is refused, one well under it is taken
  const g = C.gearbox;
  const taken = downshiftTakenAt((t) => createLcLmdhSim(t), 5, g.ratios, g.gears.redline_rpm, -600);
  const refused = !downshiftTakenAt((t) => createLcLmdhSim(t), 5, g.ratios, g.gears.redline_rpm, 100);
  check('A down-shift that would pass the limiter is refused', taken && refused, `600 rpm under: ${taken ? 'taken' : 'refused'}, 100 over: ${refused ? 'refused' : 'taken'}`);
}

console.log('\n== Fuel and steering');
{
  const sim = createLcLmdhSim(pad);
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  const f0 = sim.telemetry.fuelKg;
  for (let t = 0; t < 30; t += DT) sim.step(DT, { throttle: 1 });
  const burnt = f0 - sim.telemetry.fuelKg;
  // A sprint's fixed 28 kg of ballast: none of it burnt
  check('30 s flat out from rest: the 28 kg of sprint fuel stays aboard', f0 === 28 && burnt === 0, `${fmt(burnt, 3)} kg of ${f0} kg`);
  // Where the fuel is used, it pays for the engine's work [963]: flat out from 200 km/h, the work the shafts carry over the
  // gearbox's efficiency (the motor off), and the engine gives way to the motor's deployment at the shaft limit, so
  // deploying burns less for the same run
  const burn = (deployKw: number) => {
    const car = createLcLmdhSim(pad);
    car.setSimRealism({ ...SIM_REALISM_FLAGS.full, fuelUse: true, coldGarageStart: false });
    car.setLiveTuner({ motorDeployKw: deployKw });
    car.assistPreset = 'semi_pro';
    car.teleportToDistance(1000, 200 / 3.6);
    const start = car.telemetry.fuelKg;
    let work = 0;
    for (let t = 0; t < 12; t += DT) {
      car.step(DT, { throttle: 1 });
      work += (car.vehicle.driveshaftPowerW / C.gearbox.efficiency) * DT;
    }
    return { kg: start - car.telemetry.fuelKg, work, kmh: car.telemetry.speedKmh };
  };
  const on = burn(40);
  const off = burn(0);
  const w = LC_LMDH_SIM_PROFILE.fuelFromEngineWork!;
  const expected = off.work / (w.brakeThermalEfficiency * w.lowerHeatingValueMJPerKg * 1e6);
  check('With fuel use on, the burn pays for the engine\'s work, and deploying 40 kW saves 3–12 %', Math.abs(off.kg / expected - 1) < 0.05 && on.kg < off.kg * 0.97 && on.kg > off.kg * 0.88 && Math.abs(on.kmh - off.kmh) < 3,
    `${fmt(off.kg, 3)} kg without (${fmt(expected, 3)} for its work), ${fmt(on.kg, 3)} kg deploying, ${fmt(on.kmh, 0)} / ${fmt(off.kmh, 0)} km/h`);
  // 194.25° of rim lock at the hands' 900°/s (388.5° lock-to-lock prototype rack)
  const steer = createLcLmdhSim(pad);
  steer.teleportToDistance(1000, 50 / 3.6);
  let tLock = NaN;
  for (let t = 0; t < 1 && Number.isNaN(tLock); t += DT / 4) {
    steer.step(DT / 4, { analogSteer: 1 });
    if (steer.steerAngleNorm >= 0.999) tLock = t + DT / 4;
  }
  check('Full lock from centre in 0.20–0.24 s (194.25° at 900°/s)', tLock > 0.20 && tLock < 0.24, `${fmt(tLock, 3)} s`);
}

console.log('\n== The 963\'s systems: its pedal map, a TC that reads the steering, electric out of the pit box');
{
  // The pedal map: progressive, as the 963's default is
  const pedal = new Lut(C.engine.throttleResponseCurve);
  check('A progressive pedal: half the pedal asks 43–47 % of the torque, full pedal all of it', pedal.evaluate(0.5) > 0.43 && pedal.evaluate(0.5) < 0.47 && pedal.evaluate(1) === 1,
    `${fmt(pedal.evaluate(0.25), 3)} at a quarter, ${fmt(pedal.evaluate(0.5), 3)} at half`);
  // A slow corner's exit at full throttle on 184° of rim, TC on: less wheelspin with the steering term than without
  const exit = (withSteer: boolean) => {
    const electronics = { ...LC_LMDH_SIM_PROFILE.electronics!, tcSteerTightening: withSteer ? LC_LMDH_SIM_PROFILE.electronics!.tcSteerTightening : undefined };
    const sim = createLcLmdhSim(pad, null, { ...LC_LMDH_SIM_PROFILE, electronics });
    sim.assistPreset = 'semi_pro';
    sim.teleportToDistance(1000, 60 / 3.6);
    const h = 1 / 240;
    for (let t = 0; t < 1.5; t += h) sim.step(h, { throttle: 0.25, analogSteer: 0.7 });
    let slip = 0;
    let n = 0;
    for (let t = 0; t < 1.5; t += h) {
      sim.step(h, { throttle: 1, analogSteer: 0.7 });
      slip += Math.max(sim.telemetry.wheelSlipRatios[2], sim.telemetry.wheelSlipRatios[3]);
      n++;
    }
    return slip / n;
  };
  const withSteer = exit(true);
  const without = exit(false);
  check('The TC lets less wheelspin through on full lock, reading the steering', withSteer < without, `rear slip ${fmt(withSteer, 3)} with the steering term, ${fmt(without, 3)} without`);
  // Out of the pit box on the motor alone: the engine off, then firing at the pit limiter's steady speed or past 65 km/h
  const pitCar = (surface: 'pitlane' | 'road', kmh = 0) => {
    const car = new VehiclePhysics({ ground: new FlatGroundQuery(0, surface), config: C, airDensity: RHO });
    car.reset(0, 0, 0, kmh / 3.6);
    car.ersEnergyJ = 0.6 * C.ers.ERS_MAX_CHARGE;
    return car;
  };
  const box = pitCar('pitlane');
  let enginePower = 0;
  let motorKw = 0;
  run(box, 2, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => {
    enginePower = Math.max(enginePower, c.iceMechanicalPowerW);
    motorKw = Math.max(motorKw, c.telemetry.MGUK_POWER / 1000);
    return false;
  });
  const launched = box.telemetry.speedKmh;
  check('Out of the pit box the motor drives alone: no engine power, the motor\'s up to 50 kW', box.electricOnly && enginePower === 0 && motorKw > 10 && motorKw <= 50.5 && launched > 10,
    `${fmt(launched, 0)} km/h in 2 s on ${fmt(motorKw, 0)} kW, engine ${fmt(enginePower / 1000, 1)} kW, ${fmt(box.rpm, 0)} rpm`);
  let firedAt = NaN;
  run(box, 8, (c) => {
    const v = c.telemetry.speedKmh;
    return { throttle: v < 55 ? 1 : Math.max(0, 0.25 - (v - 55) * 0.1), brake: 0, steer: 0 };
  }, (c, t) => {
    if (!c.electricOnly && Number.isNaN(firedAt)) firedAt = t;
    return false;
  });
  check('The engine fires at a steady 55 km/h, and stays on down the pit lane', !box.electricOnly && firedAt > 0 && box.iceMechanicalPowerW > 0, `fired ${fmt(firedAt, 2)} s after the launch's first 2 s`);
  const flatOut = pitCar('pitlane');
  run(flatOut, 12, () => ({ throttle: 1, brake: 0, steer: 0 }), (c) => !c.electricOnly);
  check('Flat out it fires past 65 km/h', !flatOut.electricOnly && flatOut.telemetry.speedKmh > 64 && flatOut.telemetry.speedKmh < 72, `${fmt(flatOut.telemetry.speedKmh, 1)} km/h`);
  const arriving = pitCar('pitlane', 60);
  const road = pitCar('road');
  run(arriving, 0.5, () => ({ throttle: 0.3, brake: 0, steer: 0 }));
  run(road, 1, () => ({ throttle: 1, brake: 0, steer: 0 }));
  check('Arriving down the pit lane at speed, and on the road, the engine runs', !arriving.electricOnly && !road.electricOnly,
    `${fmt(arriving.telemetry.speedKmh, 0)} km/h on the pit lane, ${fmt(road.telemetry.speedKmh, 0)} km/h on the road`);
}

console.log('\n== What the sound hears: driveshaft and motor telemetry');
{
  const sim = createLcLmdhSim(pad, null);
  sim.assistPreset = 'semi_pro';
  sim.teleportToDistance(1000, 0);
  // Off the line the clutch slips: the motor is on the gearbox's side of it, turning with the wheels
  let launch = { rpm: 0, mgu: 0 };
  for (let t = 0; t < 0.4; t += DT) sim.step(DT, { throttle: 1 });
  launch = { rpm: sim.telemetry.rpm, mgu: sim.telemetry.mguRpm ?? NaN };
  for (let t = 0; t < 9; t += DT) sim.step(DT, { throttle: 1 });
  const flat = { ...sim.telemetry };
  const g = sim.vehicle.config.gearbox;
  const overall = g.ratios[flat.gear - 1] * g.finalDrive;
  check('Off the line the motor turns with the gearbox, under the slipping engine', launch.mgu < launch.rpm - 500 && launch.mgu > 0, `motor ${fmt(launch.mgu, 0)} rpm, engine ${fmt(launch.rpm, 0)} rpm`);
  check('In gear the motor turns with the engine', Math.abs((flat.mguRpm ?? NaN) / flat.rpm - 1) < 0.01, `${fmt(flat.mguRpm ?? NaN, 0)} / ${fmt(flat.rpm, 0)} rpm in gear ${flat.gear}`);
  const kmhPerRadS = flat.speedKmh / (flat.driveshaftRadS ?? NaN);
  check('Driveshaft speed is the rear wheels\'', Math.abs((flat.driveshaftRadS ?? NaN) * overall * (30 / Math.PI) / flat.rpm - 1) < 0.01 && kmhPerRadS > 1.2 && kmhPerRadS < 1.3,
    `${fmt(flat.driveshaftRadS ?? NaN, 1)} rad/s at ${fmt(flat.speedKmh, 0)} km/h (${fmt(kmhPerRadS, 3)} km/h a rad/s)`);
  // The shafts carry what the limit allows: torque × speed ≈ 500 kW flat out
  const shaftKw = ((flat.driveshaftTorqueNm ?? NaN) * (flat.driveshaftRadS ?? NaN)) / 1000;
  check('Driveshaft torque flat out is the regulated power over the shafts\' speed', shaftKw > 440 && shaftKw < 512, `${fmt(flat.driveshaftTorqueNm ?? NaN, 0)} Nm, ${fmt(shaftKw, 0)} kW`);
  for (let t = 0; t < 0.6; t += DT) sim.step(DT, { throttle: 0 });
  const lift = { ...sim.telemetry };
  check('Negative on the overrun', (lift.driveshaftTorqueNm ?? 0) < -50, `${fmt(lift.driveshaftTorqueNm ?? NaN, 0)} Nm off the throttle`);
  let regenKw = 0;
  let brakeNm = 0;
  for (let t = 0; t < 0.8; t += DT) {
    sim.step(DT, { throttle: 0, brake: 0.5 });
    regenKw = Math.min(regenKw, sim.telemetry.mgukPowerKw ?? 0);
    brakeNm = Math.min(brakeNm, sim.telemetry.driveshaftTorqueNm ?? 0);
  }
  check('Regenerating: the motor\'s power is negative and the shafts carry it', regenKw < -100 && regenKw >= -202 && brakeNm < (lift.driveshaftTorqueNm ?? 0), `${fmt(regenKw, 0)} kW, shafts ${fmt(brakeNm, 0)} Nm`);
  check('Deploying: the motor\'s power is positive', (flat.mgukPowerKw ?? 0) > 0 || flat.ersBatteryPercent < 1, `${fmt(flat.mgukPowerKw ?? NaN, 1)} kW flat out, store ${fmt(flat.ersBatteryPercent, 0)} %`);
}

console.log('\n== Autopilot round RISE Motordrome against the other prototype');
{
  const track = getActiveTrackData();
  const root = loadTrackRootOrProcedural('public/tracks/rwanda_official/rwanda_official.glb');
  const lap = (sim: F12026CarSim) => {
    sim.resetToStartGrid(true);
    sim.aiAutopilot = true;
    sim.aiPaceScale = 1;
    const lap0 = sim.telemetry.lapCount;
    let t = 0;
    let beyond = -Infinity;
    let maxSlip = 0;
    while (t < 300 && sim.telemetry.lapCount < lap0 + 2) {
      sim.step(1 / 60, {});
      t += 1 / 60;
      beyond = Math.max(beyond, Math.abs(sim.lateralOffsetM) - track.getSampleAtDistance(sim.sMeters).width / 2);
      maxSlip = Math.max(maxSlip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
    }
    return { done: sim.telemetry.lapCount === lap0 + 2, lapS: (sim.telemetry.lastLapTimeMs ?? 0) / 1000, beyond, maxSlip, top: sim.telemetry.allTimeTopSpeedKmh };
  };
  const lmdh = lap(createLcLmdhSim(track, root));
  const other = lap(createMtr496rSim(track, root));
  check('Flying lap completes, CG within 0.5 m of the edge', lmdh.done && lmdh.beyond <= 0.5 && lmdh.maxSlip < 12,
    `lap ${fmt(lmdh.lapS, 2)} s, top ${fmt(lmdh.top, 0)} km/h, CG ${fmt(Math.max(0, lmdh.beyond), 2)} m past the edge, max body slip ${fmt(lmdh.maxSlip, 1)}°`);
  // 150 kg heavier with fuel, with ≈ 95 kW more and more downforce: within a few seconds of it either way
  check('Within 8 s of the 496R', Math.abs(lmdh.lapS - other.lapS) < 8, `${fmt(lmdh.lapS, 2)} s vs the 496R's ${fmt(other.lapS, 2)} s`);
}

/**
 * The body as the browser loads it (three's GLTFLoader, textures left out so it runs in Node) against the physics it
 * sits on: the rig's nodes, the wheels where the chassis has them, the cameras inside or around the car
 */
async function bodyChecks(): Promise<void> {
  console.log('\n== The body (public/cars/lc-lmdh/model/lc-lmdh.glb)');
  const file = 'public/cars/lc-lmdh/model/lc-lmdh.glb';
  if (!existsSync(file)) {
    console.log(`SKIP  (${file} is not in this copy)`);
    return;
  }
  const buf = readFileSync(file);
  const n = buf.readUInt32LE(12);
  const j = JSON.parse(buf.subarray(20, 20 + n).toString('utf8'));
  delete j.images;
  delete j.textures;
  delete j.samplers;
  for (const m of j.materials ?? []) {
    const pbr = m.pbrMetallicRoughness ?? {};
    delete pbr.baseColorTexture;
    delete pbr.metallicRoughnessTexture;
    delete m.normalTexture;
    delete m.occlusionTexture;
    delete m.emissiveTexture;
    for (const e of Object.values(m.extensions ?? {}) as Record<string, unknown>[]) for (const k of Object.keys(e)) if (k.endsWith('Texture')) delete e[k];
  }
  let json = Buffer.from(JSON.stringify(j));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const rest = buf.subarray(20 + n);
  const out = Buffer.alloc(20 + json.length + rest.length);
  out.write('glTF', 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);
  rest.copy(out, 20 + json.length);
  const scene = await new Promise<THREE.Group>((resolve, reject) =>
    new GLTFLoader().parse(out.buffer.slice(out.byteOffset, out.byteOffset + out.length) as ArrayBuffer, '', (g) => resolve(g.scene), reject)
  );
  scene.updateMatrixWorld(true);
  const root = portedCarRoot(scene);
  type Cam = { pos: [number, number, number]; pitchDeg: number; fov: number };
  const x = root.userData as {
    wheelCentres?: Record<string, [number, number, number]>;
    tyreRadius?: Record<string, number>;
    tyreHalfWidth?: Record<string, number>;
    cameras?: Record<string, Cam>;
    steer?: { pivot: [number, number, number] };
  };
  const names = ['BODY', 'STEER', ...['LF', 'RF', 'LR', 'RR'].flatMap((c) => [`WHEEL_${c}`, `WHEEL_${c}_RIM`, `WHEEL_${c}_TYRE`])];
  const missing = names.filter((name) => !scene.getObjectByName(name));
  check('The rig finds its root, body, steering wheel and four wheels', root !== scene && !!x.wheelCentres && missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : `root "${root.name}"`);
  const lf = x.wheelCentres?.WHEEL_LF ?? [0, 0, 0];
  const lr = x.wheelCentres?.WHEEL_LR ?? [0, 0, 0];
  const H = LC_LMDH_HARDPOINTS;
  const mm = (a: number, b: number) => Math.abs(a - b) * 1000;
  check('Wheels where the chassis has them: tracks and wheelbase within 1 mm', mm(2 * lf[0], H.trackWidthFront) < 1 && mm(2 * lr[0], H.trackWidthRear) < 1 && mm(lf[2] - lr[2], C.chassis.wheelbase) < 1,
    `tracks ${fmt(2 * lf[0], 4)} / ${fmt(2 * lr[0], 4)} m, wheelbase ${fmt(lf[2] - lr[2], 4)} m`);
  check('Tyres the size the physics rolls on: radius within 0.5 mm, width within 2 mm',
    mm(x.tyreRadius?.LF ?? 0, H.wheelRadiusFront) < 0.5 && mm(x.tyreRadius?.LR ?? 0, H.wheelRadiusRear) < 0.5 && mm(2 * (x.tyreHalfWidth?.LF ?? 0), H.tyreWidthFront) < 2 && mm(2 * (x.tyreHalfWidth?.LR ?? 0), H.tyreWidthRear) < 2,
    `radius ${x.tyreRadius?.LF} / ${x.tyreRadius?.LR} m, width ${fmt(2 * (x.tyreHalfWidth?.LF ?? 0), 3)} / ${fmt(2 * (x.tyreHalfWidth?.LR ?? 0), 3)} m`);
  const box = new THREE.Box3().setFromObject(scene.getObjectByName('BODY') ?? scene, true).applyMatrix4(root.matrixWorld.clone().invert());
  const size = box.getSize(new THREE.Vector3());
  // 5100 × 2000 mm in the regulations (Art. 3.1.2, 3.1.4); the model is 28 mm wide of it. Nothing stray far from the car
  check('The body is one car: under 5.11 m long, 2.03 m wide, 1.4 m tall', size.z > 4.9 && size.z < 5.11 && size.x > 1.9 && size.x < 2.03 && box.max.y > 1 && box.max.y < 1.4,
    `${fmt(size.z, 3)} × ${fmt(size.x, 3)} m, top ${fmt(box.max.y, 3)} m`);
  const cams = x.cameras ?? {};
  const eye = cams.cockpit?.pos ?? [0, 0, 0];
  const pivot = x.steer?.pivot ?? [0, 0, 0];
  // The driver's eye: on the steering wheel's side, 0.35–0.6 m behind its centre and 0.12–0.3 m above it, under the roof
  check('Cockpit camera at the driver\'s eye, behind and above the steering wheel', Math.abs(eye[0] - pivot[0]) < 0.03 && pivot[2] - eye[2] > 0.35 && pivot[2] - eye[2] < 0.6 && eye[1] - pivot[1] > 0.12 && eye[1] - pivot[1] < 0.3 &&
    box.containsPoint(new THREE.Vector3(...eye)) && eye[1] < box.max.y - 0.15,
    `eye ${eye.join(', ')}; wheel ${pivot.map((v) => fmt(v, 3)).join(', ')}`);
  const near = cams.nearChase?.pos ?? [0, 0, 0];
  const far = cams.farChase?.pos ?? [0, 0, 0];
  const bumper = cams.bumper?.pos ?? [0, 0, 0];
  const tcam = cams.tcam?.pos ?? [0, 0, 0];
  check('Chase cameras 2–6 m behind the tail, the bumper camera in the nose, the T-cam on the roof',
    box.min.z - near[2] > 2 && box.min.z - far[2] > box.min.z - near[2] && box.min.z - far[2] < 6 && bumper[2] > lf[2] && bumper[2] < box.max.z && tcam[1] > 1 && tcam[1] < box.max.y + 0.4,
    `near ${fmt(box.min.z - near[2], 2)} m, far ${fmt(box.min.z - far[2], 2)} m behind; T-cam at ${fmt(tcam[1], 2)} m`);
}

void bodyChecks()
  .catch((e) => {
    failures.push(`body: ${String(e)}`);
  })
  .then(() => {
    console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll LC-LMDH checks passed.');
    if (failures.length) process.exitCode = 1;
  });
