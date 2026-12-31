/**
 * The V4 visual bridge (v4-visual-bridge.ts): V4's pose as the rig's tyres and telemetry.
 *
 *   npx tsx src/lib/v4-visual-bridge-test.ts
 *
 * 1. Order: the rig's tyre k reads the sim's wheel VF_ORDER[k] (FR, FL, RR, RL from FL, FR, RL, RR), as F12026CarSim's
 *    tyreVisuals; brake temperatures keep the sim's order in telemetry (FL, FR, RL, RR), so the rigs' corner k reads
 *    the disc of the sim's wheel VF_ORDER[k] through PHYSICS_TO_TELEMETRY.
 * 2. Heights at the model position: a car drawn at its model position (y ≈ 0.017 m over a road at 0) with its hubs at
 *    0.357 m has each hub 0.34 m over the car frame, its tyre's bottom on the road (−0.017 m), on the road (the hub
 *    within the tyre's 0.365 m undeflected radius); a hub past that radius is in the air.
 * 3. A tilted, turned pose: hub and contact heights as F12026CarSim's syncTyreVisuals makes them with three.js (the
 *    mounting point rotated by the pose, the height difference over the car's up), within 1e-12 m.
 * 4. Steer (+ right from the sim's + left road-wheel angle), aero mode, pedals, speed, rpm, gear, the HUD's ERS
 *    readings; every other field the TS car's as it is now (read through); the TS car's telemetry and tyres never
 *    written; a new TS car (a new telemetry object) is read from then on.
 * 5. Spin: each wheel's own angle, its rate from frame to frame across the 2π wrap; started over by reset().
 * 6. Body speeds from a world velocity (+Z forward, +X left), against three.js.
 * 7. No corner mounting points (a TS car without hubInCar): false, no tyres drawn from it; its telemetry still V4's.
 * 8. Nothing allocated per frame: the same tyre and telemetry objects every update.
 * 9. What the drawn car's listeners read (engine and kerb audio, pad rumble, the camera, the UDP feed) is V4's, not
 *    the TS car's (a shadow on the same inputs that went off and stopped): each wheel's surface from V4's codes and
 *    from them the kerb sides, the surface and off the track; combined slip; lateral g (+ right: the sim's is + left),
 *    longitudinal g, loads, slips, suspension travel and its rate by the sim's clock, the stall, the lap's distance,
 *    validity, offset, count and times, fuel, tyre temperatures, wear and pressures and the FFB torque from the HUD frame; the driven wheels' speed from its wheel rpm (rear, or front on a
 *    front-wheel-drive car); vertical g from the loads over the weight (1 + downforce / weight slowly, the chassis's
 *    1 g plus a bump); TC / ABS lamps from its flag bits; turbo, shaft torque, MGU speed, ICE off, kerb ridge hits,
 *    car contacts, tyre dirt and the TC's cut neutral; the TS car's telemetry, tuner state and channels never written; still
 *    nothing allocated a frame with all of it (measured in 8, which runs first, --expose-gc).
 * 10. The wheels the skid marks, smoke and spray read (FR, FL, RR, RL): V4's load, combined slip and surface; a locked
 *     wheel locked and sliding at the road's speed, the slide from slip ratio and angle, none for a wheel in the air;
 *     each contact under its corner on the road.
 */
import { spawnSync } from "node:child_process";
import * as THREE from "three";
// (loaded as on the page: it changes how `{ x, y, z }` literals and array destructuring compile, see measureFull)
import "three/webgpu";
import type { CarTelemetry } from "@/types/f1";
import { PHYSICS_TO_TELEMETRY } from "./render/brake-glow";
import { readDashProp, type DashFrame } from "./render/simhub-dash/props";
import type { TyreVisualState } from "./sim/simulator-car";
import type { GroundHit, GroundQuery } from "./sim/f12026-car/TrackColliderQuery";
import { AERO_QUEUE_FLAG, AERO_MODE, HUD_FLAG, HUD_TRACK_LIMIT_FLAG } from "./sim/transport/abi";
import { bodyVelocity, steeringOf, VF_ORDER, V4VisualBridge, type V4HudRaw, type V4HudReadings, type V4PoseLike, type V4VisualBase } from "./v4-visual-bridge";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

/** Flat road at `h` */
const flat = (h: number): GroundQuery =>
  ({
    query(_x: number, _z: number, _y: number, out: GroundHit) {
      out.height = h;
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
      return true;
    },
  }) as unknown as GroundQuery;

/** The TS car: hardpoints of a 3.6 m car, 1.6 m track (rig order FR, FL, RR, RL: +X is left) */
function tsBase(): V4VisualBase & { tyreVisuals: TyreVisualState[] } {
  const hp = [
    [-0.8, 1.6],
    [0.8, 1.6],
    [-0.8, -2.0],
    [0.8, -2.0],
  ];
  return {
    telemetry: { speedKmh: 1, speedMs: 1, rpm: 1, gear: 1, throttle: 0, brake: 0, steering: 0, activeAeroMode: "Z_MODE", brakeTempsC: [1, 1, 1, 1], mgukPowerKw: 0, ersBatteryPercent: 50, lateralG: 0.5 } as unknown as CarTelemetry,
    tyreVisuals: hp.map(([x, z]) => ({
      loadedRadiusM: 0.35,
      verticalDeflectionM: 0.015,
      lateralForceN: 1234,
      camberRad: -0.05,
      hubInCar: { x, y: 0.3, z },
      contactInCar: { x, y: 0, z },
      onRoad: true,
    })),
    maxSteerAngleRad: 0.4,
  };
}

function pose(hubY: number[], extra: Partial<V4PoseLike> = {}): V4PoseLike {
  return {
    vel: new Float32Array([0, 0, 50]),
    steerAngle: 0,
    speedKmh: 180,
    rpm: 11000,
    throttle: 0.75,
    brake: 0.25,
    gear: 6,
    activeAeroMode: AERO_MODE.Z_MODE,
    wheelSpinRad: new Float32Array([0.1, 0.2, 0.3, 0.4]),
    wheelHubY: new Float32Array(hubY),
    brakeDiscTempC: new Float32Array([400.4, 410.6, 300, 310]),
    ...extra,
  };
}

const ID = { x: 0, y: 0, z: 0, w: 1 };

/**
 * update() with all of V4's readings a frame (bytes on the heap, --expose-gc): run alone (`V4VB_ALLOC=full`), with
 * three.js's node builder loaded as on the page (above) and readings that change each frame as the sim's do, warmed
 * past the optimising compiler's start (about 20,000 frames)
 */
function measureFull(gc: () => void): number {
  const N = 4000;
  const pos = { x: 0, y: 0, z: 0 };
  const full = tsBase();
  const fullTel = full.telemetry as unknown as Record<string, unknown>;
  fullTel.guideMassKg = 1300;
  fullTel.f12026 = { tcActive: false, absActive: true, drsAvailable: true };
  // The HUD runtime's arrays as the page makes them (sab-hud-source.ts `doubles`: fractions from the start, so their
  // elements are doubles before the first poll writes them; integer literals here would read as another kind)
  const page4 = (v: readonly number[]): number[] => {
    const out = [0.5, 0.5, 0.5, 0.5];
    for (let j = 0; j < 4; j++) out[j] = v[j];
    return out;
  };
  const hud = {
    mgukPowerKw: 100,
    ersBatteryPercent: 40,
    lateralG: 0.6,
    longitudinalG: 0.3,
    wheelSlipRatios: page4([0.01, 0.02, 0.03, 0.04]),
    wheelSlipAnglesDeg: page4([1, 2, 3, 4]),
    wheelLoadsN: page4([4000, 4000, 5000, 5000]),
    suspensionTravelMm: page4([10, 10, 10, 10]),
    frontDownforceN: 1600.25,
    wheelKerbHit: page4([0.2, 0, 0.1, 0]),
    kerbHitHz: [25.5, 0.5],
    engineStalled: false,
    lapInvalid: false,
    trackDistanceM: 2800,
    trackProgress: 0.52,
    lateralOffsetM: -1.5,
    ffbTorqueNorm: -0.3,
    fuelKg: 40,
    tireTempsC: [90, 91, 92, 93],
    tireBandTempsC: [[88, 90, 92], [93, 91, 89], [90, 92, 94], [95, 93, 91]],
    tireWearPct: [1, 2, 3, 4],
    tirePressuresPsi: [26, 26, 25, 25],
    lapCount: 3,
    currentLapTimeMs: 12345.5,
    lastLapTimeMs: 100000.25,
    bestLapTimeMs: 99000.5,
  } as unknown as V4HudReadings;
  const p8 = pose([0.36, 0.36, 0.36, 0.36], { surfaceCodes: new Uint8Array([1, 0, 2, 5]), wheelSlipNorm: new Float32Array([0.1, 0.2, 0.3, 0.4]) });
  const r8 = { simTimeS: 0, flagBits: HUD_FLAG.ABS_ACTIVE, wheelRpm: new Float32Array([100, 100, 600, 600]) };
  const spin = p8.wheelSpinRad as Float32Array;
  const hubY = p8.wheelHubY as Float32Array;
  const loads = hud.wheelLoadsN as number[];
  const travel = hud.suspensionTravelMm as number[];
  const kerbHits = hud.wheelKerbHit as number[];
  const kerbHz = hud.kerbHitHz as number[];
  let f = 0;
  // The TS car makes a new tuner state each step: made outside the measured loop, as its sim does
  const tuners = Array.from({ length: N }, (_, i) => ({ tcLevel: i % 5, tcCutFraction: 0.1 }));
  // ...and the worker-hosted one takes new channels with every other state (structured clones)
  const channels = Array.from({ length: N / 2 }, (_, i) => ({ tcActive: false, absActive: true, drsAvailable: i % 2 === 0 }));
  const b8 = new V4VisualBridge();
  const batch = (doUpdate: boolean): number => {
    gc();
    const h0 = process.memoryUsage().heapUsed;
    for (let i = 0; i < N; i++) {
      fullTel.liveTuner = tuners[i];
      fullTel.f12026 = channels[i >> 1];
      r8.simTimeS += 0.002;
      f++;
      const wave = Math.sin(f * 0.01);
      for (let j = 0; j < 4; j++) {
        spin[j] = (f * 0.37 * (j + 1)) % 1000;
        hubY[j] = 0.36 + 0.004 * wave;
        r8.wheelRpm[j] = 600 + 10 * wave;
        loads[j] = 4500 + 300 * wave;
        travel[j] = 10 + 2 * wave;
        kerbHits[j] = 0.2 + 0.1 * wave;
      }
      kerbHz[0] = 25.5 + 4 * wave;
      kerbHz[1] = 12.5 - 2 * wave;
      p8.speedKmh = 180 + 5 * wave;
      p8.steerAngle = 0.02 * wave;
      (hud as { frontDownforceN: number }).frontDownforceN = 1600.25 + 200 * wave;
      (hud as { currentLapTimeMs: number }).currentLapTimeMs += 2.5;
      (hud as { fuelKg: number }).fuelKg -= 1e-4;
      if (doUpdate) b8.update(p8, pos, ID, full, null, 1 / 60, hud, r8);
    }
    return process.memoryUsage().heapUsed - h0;
  };
  for (let i = 0; i < 8; i++) batch(true);
  let best = Infinity;
  let none = Infinity;
  for (let i = 0; i < 7; i++) {
    best = Math.min(best, batch(true));
    none = Math.min(none, batch(false));
  }
  return (best - none) / N;
}
const allocGc = (globalThis as { gc?: () => void }).gc;
if (process.env.V4VB_ALLOC === "full" && allocGc) {
  console.log(`ALLOC ${measureFull(allocGc)}`);
  process.exit(0);
}

// 8. Nothing allocated per frame (run first: a session feeds update() one pose and one car shape, as here)
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const p = pose([0.36, 0.36, 0.36, 0.36]);
  b.update(p, { x: 0, y: 0, z: 0 }, ID, base, flat(0), 1 / 60);
  const tyres = b.tyres.map((t) => [t, t.hubInCar, t.contactInCar]);
  const tel = b.telemetry;
  const temps = tel!.brakeTempsC;
  const g = globalThis as { gc?: () => void };
  const pos = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 10000; i++) b.update(p, pos, ID, base, flat(0), 1 / 60);
  check("8. the same tyre, hub, contact, telemetry and brake objects after 10,000 updates (same TS car)", b.tyres.every((t, k) => t === tyres[k][0] && t.hubInCar === tyres[k][1] && t.contactInCar === tyres[k][2]) && b.telemetry === tel && tel!.brakeTempsC === temps);
  if (g.gc) {
    const gc = g.gc;
    const ground = flat(0);
    // The TS car's telemetry as its sim writes it: a field's value changes each frame (no field added)
    const tel = base.telemetry as unknown as Record<string, number>;
    const N = 4000;
    const batch = (doUpdate: boolean): number => {
      gc();
      const h0 = process.memoryUsage().heapUsed;
      for (let i = 0; i < N; i++) {
        tel.lateralG = i * 0.37;
        if (doUpdate) b.update(p, pos, ID, base, ground, 1 / 60);
      }
      return process.memoryUsage().heapUsed - h0;
    };
    for (let i = 0; i < 3; i++) batch(true);
    let best = Infinity;
    let none = Infinity;
    for (let i = 0; i < 7; i++) {
      best = Math.min(best, batch(true));
      none = Math.min(none, batch(false));
    }
    const per = (best - none) / N;
    console.log(`      update(): ${per.toFixed(2)} B a frame`);
    check("8. update(): < 2 B a frame on the heap (--expose-gc)", per < 2, per.toFixed(2));
  }
  // With everything V4 hands the bridge in a session (9's readings), in a process of its own: what a session's JIT sees
  // (one bridge, one TS car), not the shapes the other checks here feed update()
  if (g.gc) {
    const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1]], { env: { ...process.env, V4VB_ALLOC: "full" }, encoding: "utf8" });
    const per = Number(/ALLOC (\S+)/.exec(child.stdout ?? "")?.[1]);
    console.log(`      update() with the HUD frame, surfaces, tuner and channels: ${per.toFixed(2)} B a frame`);
    check("8. update() with V4's readings (9): < 2 B a frame on the heap (--expose-gc, own process)", per < 2, `${per} ${child.stderr ?? ""}`.trim());
  }
}

// 1. Order
{
  const b = new V4VisualBridge();
  const base = tsBase();
  // The sim's wheels FL, FR, RL, RR at distinct heights
  const ok = b.update(pose([0.361, 0.362, 0.363, 0.364]), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60);
  check("1. updated", ok);
  check("1. VF_ORDER is F12026CarSim's [1, 0, 3, 2]", VF_ORDER.join() === "1,0,3,2");
  const hubs = b.tyres.map((t) => t.hubInCar!.y.toFixed(3)).join();
  check("1. rig tyre k = the sim's wheel VF_ORDER[k]: FR, FL, RR, RL", hubs === "0.362,0.361,0.364,0.363", hubs);
  check("1. each tyre at its own corner's mounting point", b.tyres.every((t, k) => t.hubInCar!.x === base.tyreVisuals[k].hubInCar!.x && t.hubInCar!.z === base.tyreVisuals[k].hubInCar!.z));
  const t = b.telemetry!;
  check("1. telemetry's brake temperatures in the sim's order (FL, FR, RL, RR), rounded", t.brakeTempsC.join() === "400,411,300,310", t.brakeTempsC.join());
  // The rig's corner k (FR, FL, RR, RL) reads telemetry[PHYSICS_TO_TELEMETRY[k]]: the sim's wheel VF_ORDER[k]
  const rigDiscs = [0, 1, 2, 3].map((k) => t.brakeTempsC[PHYSICS_TO_TELEMETRY[k]]);
  check("1. the rigs' corner k glows with the disc of the sim's wheel VF_ORDER[k]", rigDiscs.every((c, k) => c === Math.round([400.4, 410.6, 300, 310][VF_ORDER[k]])), rigDiscs.join());
  check("1. spin per wheel in the same order", b.tyres.map((x) => x.spinRad!.toFixed(1)).join() === "0.2,0.1,0.4,0.3");
}

// 2. Heights at the model position
{
  const b = new V4VisualBridge();
  b.update(pose([0.357, 0.357, 0.357, 0.357]), { x: 10, y: 0.017, z: -4 }, ID, tsBase(), flat(0), 1 / 60);
  check("2. hubs 0.34 m over the car frame", b.tyres.every((t) => near(t.hubInCar!.y, 0.34, 1e-6)), b.tyres.map((t) => t.hubInCar!.y).join());
  check("2. each tyre's bottom on the road (−0.017 m), on the road", b.tyres.every((t) => near(t.contactInCar!.y, -0.017, 1e-9) && t.onRoad));
  check("2. loaded radius the hub's height over the road, deflection the rest of the TS tyre's 0.365 m", b.tyres.every((t) => near(t.loadedRadiusM, 0.357, 1e-6) && near(t.verticalDeflectionM, 0.008, 1e-6)));
  // A hub over its radius off the road: in the air, its bottom the hub less the radius
  const air = new V4VisualBridge();
  air.update(pose([0.6, 0.6, 0.6, 0.6]), { x: 0, y: 0.017, z: 0 }, ID, tsBase(), flat(0), 1 / 60);
  check("2. a wheel off the road: not on the road, bottom the hub less its radius", air.tyres.every((t) => !t.onRoad && near(t.contactInCar!.y, 0.6 - 0.365 - 0.017, 1e-6)));
  // No ground: the hub less the radius, not on the road (the rig probes the road itself)
  const none = new V4VisualBridge();
  none.update(pose([0.357, 0.357, 0.357, 0.357]), { x: 0, y: 0.017, z: 0 }, ID, tsBase(), null, 1 / 60);
  check("2. no ground: the hub less the radius", none.tyres.every((t) => !t.onRoad && near(t.contactInCar!.y, 0.357 - 0.365 - 0.017, 1e-6)));
  check("2. without V4's tyre size: no r0M, NaN (the rigs draw the model's tyre as before)", b.tyres.every((t) => Number.isNaN(t.r0M)));
  // V4's tyre size (`tyre_radii_m`: front 0.37, rear 0.36): the radius the tyre is drawn and squashed at
  const v4 = new V4VisualBridge();
  v4.tyreR0 = [0.37, 0.36];
  v4.update(pose([0.357, 0.357, 0.357, 0.357]), { x: 10, y: 0.017, z: -4 }, ID, tsBase(), flat(0), 1 / 60);
  check("2. V4's tyre size: each axle's on its tyres (r0M)", v4.tyres.slice(0, 2).every((t) => t.r0M === 0.37) && v4.tyres.slice(2).every((t) => t.r0M === 0.36), v4.tyres.map((t) => t.r0M).join());
  check("2. V4's tyre size: deflection the rest of it, loaded + deflection = r0M", v4.tyres.every((t) => near(t.loadedRadiusM, 0.357, 1e-6) && near(t.loadedRadiusM + t.verticalDeflectionM, t.r0M!, 1e-9)));
}

// 3. A tilted, turned pose against three.js and F12026CarSim's formula
{
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.03, 1.1, -0.05, "YXZ"));
  const pos = new THREE.Vector3(120.5, 7.25, -33.75);
  const hubY = [7.6, 7.61, 7.55, 7.57];
  const b = new V4VisualBridge();
  const base = tsBase();
  b.update(pose(hubY), pos, q, base, flat(7.3), 1 / 60);
  const ey = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const upY = Math.max(0.5, ey.y);
  let worst = 0;
  for (let k = 0; k < 4; k++) {
    const hp = base.tyreVisuals[k].hubInCar!;
    const v = new THREE.Vector3(hp.x, 0, hp.z).applyQuaternion(q).add(pos);
    // (the pose's hub heights are f32)
    const want = (Math.fround(hubY[VF_ORDER[k]]) - v.y) / upY;
    worst = Math.max(worst, Math.abs(b.tyres[k].hubInCar!.y - want));
  }
  check("3. hubs as syncTyreVisuals makes them (three.js), within 1e-12 m", worst < 1e-12, String(worst));
  let worstC = 0;
  for (let k = 0; k < 4; k++) {
    const hp = base.tyreVisuals[k].hubInCar!;
    const v = new THREE.Vector3(hp.x, 0, hp.z).applyQuaternion(q).add(pos);
    worstC = Math.max(worstC, Math.abs(b.tyres[k].contactInCar!.y - (7.3 - v.y) / upY));
  }
  check("3. bottoms on the road under each hub, as syncTyreVisuals", worstC < 1e-12 && b.tyres.every((t) => t.onRoad), String(worstC));
}

// 4. Telemetry
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const tsTel = base.telemetry;
  const tsTemps = tsTel.brakeTempsC;
  const before = JSON.stringify({ tsTel, tv: base.tyreVisuals });
  b.update(pose([0.36, 0.36, 0.36, 0.36], { steerAngle: -0.1, activeAeroMode: AERO_MODE.X_MODE }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, { mgukPowerKw: 350, ersBatteryPercent: 12 });
  const t = b.telemetry!;
  check("4. steer: the sim's −0.1 rad (right) at a 0.4 rad lock is +0.25 (right)", near(t.steering, 0.25));
  check("4. steeringOf: + left is − steering, clamped, 0 without a lock", steeringOf(0.2, 0.4) === -0.5 && steeringOf(1, 0.4) === -1 && steeringOf(0.1, 0) === 0 && steeringOf(Number.NaN, 0.4) === 0);
  check("4. aero mode, speed, rpm, gear, pedals from V4", t.activeAeroMode === "X_MODE" && t.speedKmh === 180 && near(t.speedMs, 50) && t.rpm === 11000 && t.gear === 6 && t.throttle === 0.75 && t.brake === 0.25);
  check("4. ERS from the HUD runtime; the rest the TS car's", t.mgukPowerKw === 350 && t.ersBatteryPercent === 12 && t.lateralG === 0.5);
  check("4. the TS car's telemetry and tyres untouched (its brake array not shared)", JSON.stringify({ tsTel, tv: base.tyreVisuals }) === before && t.brakeTempsC !== tsTemps && t !== tsTel);
  b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60);
  check("4. Z mode again; no HUD readings: the TS car's ERS", b.telemetry!.activeAeroMode === "Z_MODE" && b.telemetry!.mgukPowerKw === 0 && b.telemetry!.ersBatteryPercent === 50);
  (tsTel as { lateralG: number }).lateralG = 1.25;
  check("4. the TS car's other fields as they are now (read through, not a copy)", b.telemetry!.lateralG === 1.25);
  const other = tsBase();
  (other.telemetry as { lateralG: number }).lateralG = -2;
  b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, other, null, 1 / 60);
  check("4. a new TS car: its telemetry read from then on", b.telemetry!.lateralG === -2 && b.telemetry!.speedKmh === 180);
  check("4. the drawn tyres carry no TS lateral force or carcass wind-up", b.tyres.every((x) => x.lateralForceN === 0 && x.carcassDeflectionXM === 0 && x.carcassDeflectionYM === 0 && x.camberRad === -0.05));
}

// 5. Spin
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const spin = new Float32Array([0, 0, 0, 0]);
  const p = pose([0.36, 0.36, 0.36, 0.36], { wheelSpinRad: spin });
  b.update(p, { x: 0, y: 0, z: 0 }, ID, base, null, 0.01);
  check("5. the first frame: no rate yet", b.tyres.every((t) => t.spinVelRadS === 0));
  spin.set([0.5, 0.6, Math.PI * 2 - 0.1, 0.8]);
  b.update(p, { x: 0, y: 0, z: 0 }, ID, base, null, 0.01);
  const w = b.tyres.map((t) => t.spinVelRadS!);
  // Rig tyre k = wheel VF_ORDER[k]; wheel 2's −0.1 rad across the wrap is −10 rad/s
  check("5. rates from frame to frame, across the 2π wrap", near(w[0], 60, 1e-4) && near(w[1], 50, 1e-4) && near(w[2], 80, 1e-4) && near(w[3], -10, 1e-4), w.join());
  check("5. the car's spin is the rear left's", b.wheelRotationRad === spin[2]);
  b.reset();
  spin.set([1, 1, 1, 1]);
  b.update(p, { x: 0, y: 0, z: 0 }, ID, base, null, 0.01);
  check("5. reset(): no rate across a respawn", b.tyres.every((t) => t.spinVelRadS === 0));
  // A drawn frame the sim has not stepped for hands over the same pose: the wheel's rate is the HUD's, never the
  // angle's change (0 there and double on the next, and the rim's blur fell out for a frame: wheel-blur.ts)
  const raw = { flagBits: 0, wheelRpm: [600, 600, 900, 900] } as unknown as V4HudRaw;
  for (const step of [0.6, 0, 1.2, 0, 0]) {
    for (let k = 0; k < 4; k++) spin[k] += step;
    b.update(p, { x: 0, y: 0, z: 0 }, ID, base, null, 0.008, null, raw);
    const r = b.tyres.map((t) => t.spinVelRadS!);
    check(`5. the sim's wheel speed, the pose ${step ? "moved" : "held"} (${step})`, near(r[0], 20 * Math.PI, 1e-6) && near(r[2], 30 * Math.PI, 1e-6), r.join());
  }
}

// 6. Body speeds
{
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.02, -2.3, 0.04, "YXZ"));
  const vel = new Float32Array([13, -0.5, -21]);
  const out = { vxMs: 0, vyMs: 0 };
  bodyVelocity(vel, q, out);
  const v = new THREE.Vector3(vel[0], vel[1], vel[2]);
  const fwd = v.dot(new THREE.Vector3(0, 0, 1).applyQuaternion(q));
  const left = v.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(q));
  check("6. forward (+Z) and left (+X) speeds as three.js has them", near(out.vxMs, fwd, 1e-6) && near(out.vyMs, left, 1e-6), `${out.vxMs} ${fwd} ${out.vyMs} ${left}`);
}

// 7. No mounting points
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const bare = { ...base, tyreVisuals: base.tyreVisuals.map((t) => ({ ...t, hubInCar: undefined })) };
  check("7. a TS car without hubInCar: false (no tyres), the telemetry V4's all the same", !b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, bare, null, 1 / 60) && b.telemetry !== null && b.telemetry.rpm === 11000 && b.telemetry.gear === 6);
  check("7. a TS car without tyreVisuals: false", !b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, { ...base, tyreVisuals: undefined }, null, 1 / 60));
}

// 9. The listeners' readings are V4's
{
  // The shadow: in the grass, stopped in first, everything it reports wrong for the car V4 drives
  const shadow = (): V4VisualBase & { tyreVisuals: TyreVisualState[] } => {
    const b = tsBase();
    Object.assign(b.telemetry, {
      wheelSurfaces: ["grass", "grass", "grass", "grass"],
      onKerbLeft: true,
      onKerbRight: true,
      surface: "grass",
      offTrack: true,
      tireSlipRatio: [0.9, 0.9, 0.9, 0.9],
      wheelSlipRatios: [0.5, 0.5, 0.5, 0.5],
      wheelSlipAnglesDeg: [9, 9, 9, 9],
      lateralG: 0.8,
      longitudinalG: -1,
      verticalG: 2.5,
      chassisVerticalG: 1.4,
      wheelLoadsN: [9999, 9999, 9999, 9999],
      suspensionTravelMm: [50, 50, 50, 50],
      suspensionVelocityMs: [0.7, 0.7, 0.7, 0.7],
      driveshaftRadS: 0,
      driveshaftTorqueNm: 500,
      mguRpm: 1234,
      turboBoostBar: 2.1,
      iceOff: true,
      engineStalled: true,
      wheelKerbHit: [1, 1, 1, 1],
      kerbHitHz: [30, 30],
      carContact: { speedMs: 3, seq: 9 },
      trackDistanceM: 968,
      trackProgress: 0.18,
      lateralOffsetM: 16,
      lapInvalid: true,
      guideMassKg: 1300,
      liveTuner: { tcLevel: 3, absLevel: 2, tcCutFraction: 0.6 },
      f12026: { tcActive: false, absActive: true, drsAvailable: true, wallContact: true, wallImpact: { atMs: 5, speedMs: 20 } },
      frontDownforceN: 2400,
      tireDirtyLevel: [0.8, 0.8, 0.8, 0.8],
      ffbTorqueNorm: 0.9,
      fuelKg: 99,
      tireTempsC: [50, 50, 50, 50],
      tireWearPct: [0, 0, 0, 0],
      lapCount: 1,
      currentLapTimeMs: 5,
      lastLapTimeMs: null,
      bestLapTimeMs: 90000,
    });
    return b;
  };
  const base = shadow();
  const tsTel = base.telemetry;
  const before = JSON.stringify(tsTel);
  const travel = [10, 10, 10, 10];
  const hud = {
    mgukPowerKw: 100,
    ersBatteryPercent: 40,
    // (as the HUD runtime gives it, + turning right: the sim's +0.6 toward the left)
    lateralG: -0.6,
    longitudinalG: 0.3,
    wheelSlipRatios: [0.01, 0.02, 0.03, 0.04],
    wheelSlipAnglesDeg: [1, 2, 3, 4],
    wheelLoadsN: [4000, 4000, 5000, 5000],
    suspensionTravelMm: travel,
    engineStalled: false,
    lapInvalid: false,
    trackDistanceM: 2800,
    trackProgress: 0.52,
    lateralOffsetM: -1.5,
    ffbTorqueNorm: -0.3,
    fuelKg: 40,
    tireTempsC: [90, 91, 92, 93],
    tireBandTempsC: [[88, 90, 92], [93, 91, 89], [90, 92, 94], [95, 93, 91]],
    tireWearPct: [1, 2, 3, 4],
    tirePressuresPsi: [26, 26, 25, 25],
    lapCount: 3,
    currentLapTimeMs: 12345,
    lastLapTimeMs: 100000,
    bestLapTimeMs: 99000,
    sectorTimesMs: [31000, 33000, 36000],
    bestSectorTimesMs: [30500, null, 35000],
    lastLapValid: false,
    outLap: false,
  } as unknown as V4HudReadings;
  const raw = { simTimeS: 10, flagBits: HUD_FLAG.TC_ACTIVE, wheelRpm: new Float32Array([100, 100, 600, 600]) };
  const b = new V4VisualBridge();
  const at = (codes: number[], r: V4HudRaw = raw, bs: V4VisualBase = base) =>
    b.update(pose([0.36, 0.36, 0.36, 0.36], { surfaceCodes: new Uint8Array(codes), wheelSlipNorm: new Float32Array([0.1, 0.2, 0.3, 0.4]) }), { x: 0, y: 0, z: 0 }, ID, bs, null, 1 / 60, hud, r);
  at([1, 0, 2, 5]);
  const t = b.telemetry!;
  check("9. surfaces from V4's codes (kerb, road, sausage, grass): kerb asphalt kerb grass", t.wheelSurfaces.join() === "kerb,asphalt,kerb,grass");
  check("9. a kerb under the left wheels only: kerb left, not right, the surface a kerb, on the track", t.onKerbLeft && !t.onKerbRight && t.surface === "kerb" && !t.offTrack);
  at([0, 0, 0, 0]);
  check("9. all on the road: asphalt, no kerbs, on the track (the shadow's grass and kerbs not read)", t.wheelSurfaces.join() === "asphalt,asphalt,asphalt,asphalt" && !t.onKerbLeft && !t.onKerbRight && t.surface === "asphalt" && !t.offTrack);
  at([3, 5, 6, 5]);
  check("9. run-off, grass, gravel, grass: off the track, the surface grass (a front wheel on it)", t.offTrack && t.surface === "grass" && t.wheelSurfaces.join() === "runoff,grass,runoff,grass");
  at([0, 4, 0, 0]);
  check("9. the pit lane is road: asphalt, on the track", t.wheelSurfaces[1] === "asphalt" && !t.offTrack);
  check("9. combined slip from the pose", near(t.tireSlipRatio[0], 0.1, 1e-6) && near(t.tireSlipRatio[3], 0.4, 1e-6));
  check("9. lateral g as the HUD runtime gives it (+ right: the sim's +0.6 toward the left is −0.6), longitudinal g, slips, loads from the HUD", t.lateralG === -0.6 && t.longitudinalG === 0.3 && t.wheelSlipRatios[3] === 0.04 && t.wheelSlipAnglesDeg[2] === 3 && t.wheelLoadsN[2] === 5000);
  check("9. the stall, the lap's distance, progress, validity and lateral offset from the HUD", t.engineStalled === false && t.trackDistanceM === 2800 && t.trackProgress === 0.52 && t.lapInvalid === false && t.lateralOffsetM === -1.5);
  check("9. the lap count and times, fuel, tyre temperatures, wear and pressures, the force feedback's torque from the HUD", t.lapCount === 3 && t.currentLapTimeMs === 12345 && t.lastLapTimeMs === 100000 && t.bestLapTimeMs === 99000 && t.fuelKg === 40 && t.tireTempsC[3] === 93 && t.tireWearPct[1] === 2 && t.tirePressuresPsi![2] === 25 && t.ffbTorqueNorm === -0.3);
  const inner = (corner: string) => readDashProp({ t, packet: { tyreTempC: [0, 0, 0, 0] } } as unknown as DashFrame, `DataCorePlugin.GameData.NewData.TyreTemperature${corner}Inner`);
  check("9. the screen on the wheel reads V4's inner tyre strips (the right one on the left tyres), not the TS car's", ["FrontLeft", "FrontRight", "RearLeft", "RearRight"].map(inner).join() === "92,93,94,95");
  check("9. the sectors, best sectors, the last lap's validity and the out lap from the HUD (V4's lap clock)", t.sectorTimesMs[2] === 36000 && t.bestSectorTimesMs[0] === 30500 && t.bestSectorTimesMs[1] === null && t.lastLapValid === false && t.outLap === false);
  check("9. the shaft: the rear wheels' 600 rpm (62.83 rad/s), not the stopped shadow's 0", near(t.driveshaftRadS!, (600 * Math.PI) / 30, 1e-9));
  const fwd = { ...shadow(), drivenWheels: [0, 1] as const };
  at([0, 0, 0, 0], raw, fwd);
  check("9. a front-wheel-drive car: the front wheels' 100 rpm", near(b.telemetry!.driveshaftRadS!, (100 * Math.PI) / 30, 1e-9));
  at([0, 0, 0, 0]);
  const t2 = b.telemetry!;
  check("9. neutral where only the TS car has it: turbo 1 bar, no shaft torque, MGU speed, ICE off, kerb ridge hits, car contact, tyre dirt", t2.turboBoostBar === 1 && t2.driveshaftTorqueNm === undefined && t2.mguRpm === undefined && t2.iceOff === false && t2.wheelKerbHit === undefined && t2.kerbHitHz === undefined && t2.carContact === undefined && t2.tireDirtyLevel!.every((d) => d === 0));
  b.contactSource = () => ({ speedMs: 4, seq: 2 });
  at([0, 0, 0, 0]);
  check("9. car contact V4's (a V4 field's count of car 0), not the TS car's", b.telemetry!.carContact?.seq === 2 && b.telemetry!.carContact?.speedMs === 4, JSON.stringify(b.telemetry!.carContact));
  b.contactSource = () => undefined;
  at([0, 0, 0, 0]);
  check("9. none counted: none", b.telemetry!.carContact === undefined);
  b.contactSource = null;
  check("9. the TC / ABS lamps and barrier contact V4's (TC on, ABS off, no contact), the channels' other fields the TS car's", t2.f12026!.tcActive === true && t2.f12026!.absActive === false && t2.f12026!.wallContact === false && t2.f12026!.drsAvailable === true);
  at([0, 0, 0, 0], { ...raw, flagBits: HUD_FLAG.WALL_CONTACT });
  check("9. no barrier impact or front downforce of the TS car's (the shadow's): none, NaN", t2.f12026!.wallImpact === undefined && Number.isNaN(t2.frontDownforceN));
  check("9. V4's body against a barrier: wallContact", b.telemetry!.f12026!.wallContact === true);
  // When the HUD frame carries V4's front downforce and physical kerb hits, they flow through (never the shadow's)
  const hudLive: V4HudReadings = { ...hud, frontDownforceN: 1650, wheelKerbHit: [0.45, 0, 0.25, 0], kerbHitHz: [29, 0] };
  b.update(pose([0.36, 0.36, 0.36, 0.36], { surfaceCodes: new Uint8Array([1, 0, 1, 0]) }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, hudLive, raw);
  check(
    "9. front downforce and physical kerb hits from V4's HUD frame (not the shadow's 2400 N / [1,1,1,1] / [30,30])",
    b.telemetry!.frontDownforceN === 1650 &&
      b.telemetry!.wheelKerbHit?.[0] === 0.45 &&
      b.telemetry!.wheelKerbHit?.[1] === 0 &&
      b.telemetry!.kerbHitHz?.[0] === 29 &&
      b.telemetry!.kerbHitHz?.[1] === 0
  );
  // Back to no HUD frame: returns to neutral (NaN / undefined), never leaking the shadow's values
  b.update(pose([0.36, 0.36, 0.36, 0.36], { surfaceCodes: new Uint8Array([0, 0, 0, 0]) }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, null, raw);
  check("9. without a HUD frame: front downforce and kerb hits revert to neutral (no shadow leak)", Number.isNaN(b.telemetry!.frontDownforceN) && b.telemetry!.wheelKerbHit === undefined && b.telemetry!.kerbHitHz === undefined);
  at([0, 0, 0, 0], { ...raw, aeroQueueBits: AERO_QUEUE_FLAG.OPEN | AERO_QUEUE_FLAG.ZONE });
  const flaps = b.telemetry!.f12026!;
  check("9. the flaps, their zone and whether they may open V4's where the frame gives them", flaps.CHANGED_DRS_OPEN === true && flaps.drsZone === true && flaps.drsAvailable === false && flaps.drsQueued === false);
  check("9. the tuner's levels the TS car's (the sim was given them), no TC throttle cut of its own", t2.liveTuner!.tcLevel === 3 && t2.liveTuner!.absLevel === 2 && t2.liveTuner!.tcCutFraction === 0);
  check("9. the TS car's telemetry, tuner state and channels never written", JSON.stringify(tsTel) === before && t2 !== tsTel);
  // Suspension rate and the vertical g's by the sim's clock
  const b2 = new V4VisualBridge();
  const frame = (simT: number, loads: number[], tr: number[]) => {
    (hud.wheelLoadsN as number[]).splice(0, 4, ...loads);
    travel.splice(0, 4, ...tr);
    b2.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, hud, { simTimeS: simT, flagBits: 0 });
    return b2.telemetry!;
  };
  const steady = [4000, 4000, 5000, 5000];
  const ratio = 18000 / (1300 * 9.81);
  let tv = frame(20, steady, [10, 10, 10, 10]);
  check("9. the first frame: vertical g the loads over the weight, the chassis's 1 g, the rate 0", near(tv.verticalG, ratio, 1e-9) && tv.chassisVerticalG === 1 && tv.suspensionVelocityMs.every((v) => v === 0));
  tv = frame(20.01, steady, [12, 10, 8, 10]);
  check("9. suspension rate from travel by the sim's clock: +2 mm, −2 mm in 10 ms = ±0.2 m/s", near(tv.suspensionVelocityMs[0], 0.2, 1e-9) && near(tv.suspensionVelocityMs[2], -0.2, 1e-9) && tv.suspensionVelocityMs[1] === 0);
  tv = frame(20.01, steady, [20, 20, 20, 20]);
  check("9. the same sim time again: the rate held", near(tv.suspensionVelocityMs[0], 0.2, 1e-9));
  for (let k = 2; k < 300; k++) tv = frame(20 + k * 0.01, steady, [12, 10, 8, 10]);
  check("9. steady loads: vertical g settles on the ratio (1 + downforce / weight), the chassis on 1 g", near(tv.verticalG, ratio, 1e-6) && near(tv.chassisVerticalG!, 1, 1e-6));
  tv = frame(23.01, [6000, 6000, 7000, 7000], [12, 10, 8, 10]);
  check("9. a bump (loads up 8 kN): the chassis over 1 g, vertical g barely moved", tv.chassisVerticalG! > 1.1 && Math.abs(tv.verticalG - ratio) < 0.05, `${tv.chassisVerticalG} ${tv.verticalG}`);
}

// 10. The effects' wheels (skid marks, smoke, spray): FR, FL, RR, RL from the sim's FL, FR, RL, RR
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const hud = {
    mgukPowerKw: 0,
    ersBatteryPercent: 0,
    // (sim order: FL locked, FR in the air, RL sliding sideways, RR spinning up a little)
    wheelLoadsN: [4000, 0, 5000, 5000],
    wheelSlipRatios: [-1, 0.5, 0, 0.02],
    wheelSlipAnglesDeg: [0, 10, 5, 0],
  } as unknown as V4HudReadings;
  const p = pose([0.357, 0.357, 0.357, 0.357], { wheelSlipNorm: new Float32Array([0.1, 0.2, 0.3, 0.4]), surfaceCodes: new Uint8Array([0, 5, 1, 3]) });
  b.update(p, { x: 0, y: 0.017, z: 0 }, ID, base, flat(0), 1 / 60, hud);
  const w = b.wheels;
  check("10. heading speed from V4's velocity on the drawn forward (50 m/s)", Math.abs(b.forwardSpeedMs - 50) < 1e-9, `${b.forwardSpeedMs}`);
  check("10. loads in the rigs' order (FR in the air: 0)", w.map((x) => x.fzN).join() === "0,4000,5000,5000", w.map((x) => x.fzN).join());
  check("10. combined slip in the rigs' order", w.map((x) => x.combinedSlipNorm.toFixed(1)).join() === "0.2,0.1,0.4,0.3", w.map((x) => x.combinedSlipNorm).join());
  check("10. surfaces in the rigs' order (V4's codes)", w.map((x) => x.surfaceType).join() === "grass,asphalt,runoff,kerb", w.map((x) => x.surfaceType).join());
  check("10. the wheel in the air (FR) slides and locks nothing, its slip ratio and angle notwithstanding", w[0].slideSpeedMs === 0 && w[0].lockShare === 0);
  check("10. the locked wheel (FL, slip ratio −1): locked, sliding at the road's speed", w[1].lockShare === 1 && Math.abs(w[1].slideSpeedMs - 50) < 1e-9, `${w[1].lockShare} ${w[1].slideSpeedMs}`);
  check("10. RR spinning up (slip ratio 0.02): slides 1 m/s, no lock", Math.abs(w[2].slideSpeedMs - 1) < 1e-9 && w[2].lockShare === 0, `${w[2].slideSpeedMs}`);
  check("10. RL at 5° slip angle: slides 50 sin 5° across, no lock", Math.abs(w[3].slideSpeedMs - 50 * Math.sin((5 * Math.PI) / 180)) < 1e-9 && w[3].lockShare === 0, `${w[3].slideSpeedMs}`);
  check("10. each contact under its own corner, on the road", w.every((x, k) => Math.abs(x.worldPos.x - base.tyreVisuals[k].hubInCar!.x) < 1e-12 && Math.abs(x.worldPos.z - base.tyreVisuals[k].hubInCar!.z) < 1e-12 && Math.abs(x.worldPos.y) < 1e-12 && x.zRoad === 0), w.map((x) => `${x.worldPos.x},${x.worldPos.y},${x.worldPos.z},${x.zRoad}`).join(" "));
  check("10. spin rates the tyres' own", w.every((x, k) => x.spinVel === b.tyres[k].spinVelRadS));
  b.update(p, { x: 0, y: 0.017, z: 0 }, ID, base, flat(0), 1 / 60, null);
  check("10. no HUD frame: no load, so nothing slides", b.wheels.every((x) => x.fzN === 0 && x.slideSpeedMs === 0 && x.lockShare === 0));
}

// 11. V4's barrier time: sim time against a barrier while moving, summed as the TS car's `wallContactS`
{
  const b = new V4VisualBridge();
  const base = tsBase();
  // (every game car's telemetry has its channels, the TS car's own barrier time among them: never read under V4)
  (base.telemetry as { f12026?: unknown }).f12026 = { wallContact: true, wallContactS: 99 };
  const raw = { simTimeS: 100, flagBits: 0 };
  const frame = (dtSim: number, wall: boolean, kmh = 180): number => {
    raw.simTimeS += dtSim;
    raw.flagBits = wall ? HUD_FLAG.WALL_CONTACT : 0;
    b.update(pose([0.36, 0.36, 0.36, 0.36], { speedKmh: kmh }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, null, raw);
    return b.telemetry!.f12026!.wallContactS;
  };
  frame(0.016, false);
  check("11. no barrier: none", frame(0.016, false) === 0);
  frame(0.016, true);
  frame(0.016, true);
  check("11. two frames against a barrier at speed: their sim time (32 ms)", near(frame(0, true), 0.032, 1e-9), String(b.telemetry!.f12026!.wallContactS));
  check("11. a paused sim (no sim time): nothing more", near(frame(0, true), 0.032, 1e-9));
  check("11. parked against it (1 m/s, under 2 m/s): nothing more", near(frame(0.016, true, 3.6), 0.032, 1e-9));
  check("11. a sim-time gap over 0.25 s (a stall): not counted", near(frame(0.5, true), 0.032, 1e-9));
  b.resetWallContact();
  check("11. put down again (a respawn): starts over", frame(0.016, false) === 0);
  check("11. after it, counted from the next frame on", near(frame(0.016, true), 0.016, 1e-9), String(b.telemetry!.f12026!.wallContactS));
}

// 12. From 693ec1962 the sim sums its own barrier time each 500 Hz step (HudFrame `wall_contact_s`): taken as it is,
// whatever the frame's flag says, and back to 0 when the sim puts the car down
{
  const b = new V4VisualBridge();
  const base = tsBase();
  (base.telemetry as { f12026?: unknown }).f12026 = { wallContact: false, wallContactS: 99 };
  const raw = { simTimeS: 200, flagBits: 0, wallContactS: 0 };
  const frame = (dtSim: number, wallS: number, flag = false): number => {
    raw.simTimeS += dtSim;
    raw.wallContactS = wallS;
    raw.flagBits = flag ? HUD_FLAG.WALL_CONTACT : 0;
    b.update(pose([0.36, 0.36, 0.36, 0.36], { speedKmh: 180 }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, null, raw);
    return b.telemetry!.f12026!.wallContactS;
  };
  check("12. none yet: 0 (not the TS shadow's 99)", frame(0.016, 0) === 0);
  check("12. the sim's sum, as it is (a touch shorter than a frame)", near(frame(0.016, 0.004), 0.004, 1e-7), String(b.telemetry!.f12026!.wallContactS));
  check("12. not the frame's flag times its sim time", near(frame(0.016, 0.004, true), 0.004, 1e-7));
  check("12. the sim's sum grows on", near(frame(0.016, 0.02, true), 0.02, 1e-7));
  check("12. placed again: the sim's 0", frame(0.016, 0) === 0);
}

// 13. Latched track limits (HudFrame `track_limit_flags`) and Rust valid sector times
{
  const b = new V4VisualBridge();
  const base = tsBase();
  const hud = {
    mgukPowerKw: 0,
    ersBatteryPercent: 0,
    sectorTimesMs: [1000, 2000, 3000],
    bestSectorTimesMs: [900, 1900, 2900],
  } as unknown as V4HudReadings;
  const run = (codes: number[], raw: V4HudRaw | null) => {
    b.update(pose([0.36, 0.36, 0.36, 0.36], { surfaceCodes: new Uint8Array(codes) }), { x: 0, y: 0, z: 0 }, ID, base, null, 1 / 60, hud, raw);
    return b.telemetry!;
  };
  // Inboard tread still on kerb/asphalt: centre points are all off, but ALL_FOUR_OFF is clear -> on-track!
  let t = run([5, 5, 5, 5], { simTimeS: 1, flagBits: 0, trackLimitFlags: HUD_TRACK_LIMIT_FLAG.WHEEL_OFF_FL | HUD_TRACK_LIMIT_FLAG.WHEEL_OFF_FR | HUD_TRACK_LIMIT_FLAG.WHEEL_OFF_RL });
  check("13. latched trackLimitFlags clear overrides centre-point OFF_CODES (inboard tread still on kerb)", t.offTrack === false && t.surface === "grass");
  // Brief 2 ms excursion latched by Rust: end-of-frame centre points are all asphalt, but ALL_FOUR_OFF is set -> off-track!
  t = run([0, 0, 0, 0], { simTimeS: 1.016, flagBits: 0, trackLimitFlags: HUD_TRACK_LIMIT_FLAG.ALL_FOUR_OFF });
  check("13. latched ALL_FOUR_OFF catches brief excursion even when end-of-frame codes are asphalt", t.offTrack === true && t.surface === "asphalt");
  // Fallback when no HudFrame trackLimitFlags is attached
  t = run([5, 5, 5, 5], null);
  check("13. no HudFrame attached: falls back to centre-point OFF_CODES", t.offTrack === true);
  // Sector times: when sectorTimesMsValid is 0, preserves hud (V4LapClock) sectors
  t = run([0, 0, 0, 0], { simTimeS: 2, flagBits: 0, trackLimitFlags: 0, sectorTimesMsValid: 0, sectorTimesMs: new Float32Array([999, 888, 777]), bestSectorTimesMs: new Float32Array([111, 222, 333]) });
  check("13. sectorTimesMsValid === 0 preserves fallback HUD sectors", t.sectorTimesMs[0] === 1000 && t.bestSectorTimesMs[0] === 900);
  // When sectorTimesMsValid !== 0, exposes Rust's valid sector times (zeroing invalid bits) and best sectors (null when 0)
  t = run([0, 0, 0, 0], { simTimeS: 2.016, flagBits: 0, trackLimitFlags: 0, sectorTimesMsValid: 0b101, sectorTimesMs: new Float32Array([31200, 33400, 35600]), bestSectorTimesMs: new Float32Array([31000, 0, 35000]) });
  check("13. sectorTimesMsValid !== 0 exposes Rust valid sectors and best sectors", t.sectorTimesMs[0] === 31200 && t.sectorTimesMs[1] === 0 && t.sectorTimesMs[2] === 35600 && t.bestSectorTimesMs[0] === 31000 && t.bestSectorTimesMs[1] === null && t.bestSectorTimesMs[2] === 35000);
}

// 14. Slope/grade extrapolation invariance: climbing and descending a 6% slope at 60 m/s (`vel.y = ±3.6 m/s`)
//     across `leadS = 0, 0.015, 0.035, 0.05` leaves `hubInCar.y` completely invariant (`Δ < 1e-6 m`).
{
  const grade = 0.06;
  const speedZ = 60;
  const leads = [0, 0.015, 0.035, 0.05];
  const base = tsBase();

  for (const dir of [1, -1] as const) {
    const label = dir > 0 ? "climbing +6% slope" : "descending -6% slope";
    const slope = dir * grade;
    const vy = speedZ * slope; // ±3.6 m/s
    // Pitch car along slope (`-atan(slope)` about +X tips +Z upward for positive slope)
    const pitchRad = -Math.atan(slope);
    const yawRate = 0.25 * dir;
    const qBase = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchRad);
    const pBase = new THREE.Vector3(12, 10 + slope * 40, 40);
    // Exact road height at world (x, z): y = 10 + slope * z, car model sits 0.02 m above road
    const ny = 1 / Math.sqrt(1 + slope * slope);
    const slopedGround: GroundQuery = {
      query(_x: number, z: number, _y: number, out: GroundHit) {
        out.height = 10 + slope * z;
        out.nx = 0;
        out.ny = ny;
        out.nz = -slope * ny;
        return true;
      },
    } as unknown as GroundQuery;

    // Place each wheel hub 0.345 m along car up from its mounting point at the un-extrapolated pose
    const upBase = new THREE.Vector3(0, 1, 0).applyQuaternion(qBase);
    const hubWorldYSim = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const hp = base.tyreVisuals[k].hubInCar!;
      const cornerW = new THREE.Vector3(hp.x, 0, hp.z).applyQuaternion(qBase).add(pBase);
      hubWorldYSim[VF_ORDER[k]] = cornerW.y + upBase.y * (0.34 + 0.002 * k);
    }

    const pSlope = pose(hubWorldYSim, {
      pos: new Float64Array([pBase.x, pBase.y, pBase.z]),
      quat: new Float64Array([qBase.x, qBase.y, qBase.z, qBase.w]),
      vel: new Float32Array([0, vy, speedZ]),
    });

    const b = new V4VisualBridge();
    let refHubs: number[] | null = null;
    let maxHubDelta = 0;
    let allOnRoad = true;
    for (const leadS of leads) {
      const extPos = {
        x: pBase.x,
        y: pBase.y + vy * leadS,
        z: pBase.z + speedZ * leadS,
      };
      // Match `v4-session-adapter.ts:drawnPose` yaw-rate lead extrapolation
      const h = 0.5 * yawRate * leadS;
      const s = Math.sin(h), c = Math.cos(h);
      const extQuat = {
        x: qBase.x * c - qBase.z * s,
        y: qBase.w * s + qBase.y * c,
        z: qBase.x * s + qBase.z * c,
        w: qBase.w * c - qBase.y * s,
      };
      b.update(pSlope, extPos, extQuat, base, slopedGround, 1 / 60);
      const hubs = b.tyres.map((t) => t.hubInCar!.y);
      if (refHubs === null) {
        refHubs = hubs;
      } else {
        for (let k = 0; k < 4; k++) {
          maxHubDelta = Math.max(maxHubDelta, Math.abs(hubs[k] - refHubs[k]));
        }
      }
      if (!b.tyres.every((t) => t.onRoad)) allOnRoad = false;
    }
    check(`14. ${label}: hubInCar.y invariant across leadS=0..0.05 (Δ < 1e-6 m)`, maxHubDelta < 1e-6, `maxDelta=${maxHubDelta.toExponential(2)}`);
    check(`14. ${label}: all 4 tyres remain onRoad across leadS=0..0.05`, allOnRoad);
  }
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 visual bridge checks passed.`);
process.exit(failures ? 1 : 0);
