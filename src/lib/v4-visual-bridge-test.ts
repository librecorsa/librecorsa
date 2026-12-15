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
 * 7. No corner mounting points (a TS car without hubInCar): false, nothing drawn from it.
 * 8. Nothing allocated per frame: the same tyre and telemetry objects every update.
 */
import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { PHYSICS_TO_TELEMETRY } from "./render/brake-glow";
import type { TyreVisualState } from "./sim/simulator-car";
import type { GroundHit, GroundQuery } from "./sim/f12026-car/TrackColliderQuery";
import { AERO_MODE } from "./sim/transport/abi";
import { bodyVelocity, steeringOf, VF_ORDER, V4VisualBridge, type V4PoseLike, type V4VisualBase } from "./v4-visual-bridge";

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
  check("7. a TS car without hubInCar: false", !b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, bare, null, 1 / 60) && b.telemetry === null);
  check("7. a TS car without tyreVisuals: false", !b.update(pose([0.36, 0.36, 0.36, 0.36]), { x: 0, y: 0, z: 0 }, ID, { ...base, tyreVisuals: undefined }, null, 1 / 60));
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 visual bridge checks passed.`);
process.exit(failures ? 1 : 0);
