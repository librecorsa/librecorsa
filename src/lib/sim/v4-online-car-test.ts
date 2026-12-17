/**
 * The player's car as an online room reads it (npx tsx src/lib/sim/v4-online-car-test.ts, v4-online-car.ts): the TS
 * car read exactly as the state packet read it before (its pose, velocity, yaw rate, steer, wheel spin, pedals, speed,
 * off-track flag, place on the lap), and V4's car, while it drives the drawn one, read whole from V4: its pose slot
 * (yaw rate turned to the TS car's sign), its drawn telemetry and its place on the lap, with nothing of the TS shadow.
 */
import { newOnlineCarReading, readOnlineCar, type OnlineTsCar, type OnlineV4Car } from "./v4-online-car";
import { steerAngleOf, wheelRpmAtSpeed, wheelRpmOf } from "./car-pose";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}
const near = (a: number, b: number, tol = 1e-9): boolean => Math.abs(a - b) <= tol;

// A TS car heading 30° from +z toward +x (its left: a car's local +x is its left), at 40 m/s with 1.5 m/s of slip to its left (vyMs is + left)
const yaw = (30 * Math.PI) / 180;
const tsQuat = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
const ts: OnlineTsCar = {
  worldPosition: { x: 101, y: 2, z: -55 },
  worldQuaternion: tsQuat,
  worldVelocity: null,
  vxMs: 40,
  vyMs: 1.5,
  yawRateRadS: 0.21,
  steerAngleNorm: 0.33,
  wheels: [{ spinVel: 120 }, { spinVel: 121 }, { spinVel: 119 }, { spinVel: 122 }],
  sMeters: 1234.5,
  telemetry: { speedKmh: 144.3, throttle: 0.8, brake: 0, offTrack: false },
};

// 1. The TS car: as the packet read it
{
  const r = readOnlineCar(newOnlineCarReading(), ts, null);
  check("1. not from V4", !r.fromV4);
  check("1. its pose", r.pos.x === 101 && r.pos.y === 2 && r.pos.z === -55 && r.quat.y === tsQuat.y && r.quat.w === tsQuat.w);
  // (vyMs, 0, vxMs) turned by its heading, as drive-session's `applyQuaternion` turned it
  const ex = 1.5 * Math.cos(yaw) + 40 * Math.sin(yaw);
  const ez = -1.5 * Math.sin(yaw) + 40 * Math.cos(yaw);
  check("1. its velocity, from its body speeds when it gives none in the world", near(r.vel.x, ex, 1e-9) && near(r.vel.z, ez, 1e-9) && near(r.vel.y, 0), `${r.vel.x} ${r.vel.z} vs ${ex} ${ez}`);
  const withVel = readOnlineCar(newOnlineCarReading(), { ...ts, worldVelocity: { x: 3, y: 0.5, z: 7 } }, null);
  check("1. its world velocity when it gives one", withVel.vel.x === 3 && withVel.vel.y === 0.5 && withVel.vel.z === 7);
  check("1. its yaw rate, steer, forward speed", r.yawRateRadS === 0.21 && r.steerNorm === 0.33 && r.vxMs === 40);
  check("1. its wheels' rpm", r.wheelRpms.every((v, i) => v === wheelRpmOf(ts.wheels[i].spinVel)));
  check("1. its pedals, speed, off-track flag, place on the lap", r.throttle === 0.8 && r.brake === 0 && r.speedKmh === 144.3 && r.offTrack === false && r.trackS === 1234.5);
}

// 2. V4's car: all of it from V4
const v4Yaw = (-50 * Math.PI) / 180;
const v4: OnlineV4Car = {
  pose: {
    valid: true,
    pos: Float64Array.from([-20, 1.1, 330]),
    quat: Float64Array.from([0, Math.sin(v4Yaw / 2), 0, Math.cos(v4Yaw / 2)]),
    vel: Float32Array.from([-30, 0.25, 25]),
    yawRate: 0.4,
  },
  telemetry: { speedKmh: 140.6, throttle: 0.15, brake: 0.9, offTrack: true, steering: -0.42 },
  trackS: 4321.25,
  wheelSpinRadS: Float32Array.from([100, 101, 102, 103]),
};
{
  const out = newOnlineCarReading();
  readOnlineCar(out, ts, null);
  const r = readOnlineCar(out, ts, v4);
  check("2. from V4", r.fromV4);
  check("2. V4's pose", r.pos.x === -20 && r.pos.y === 1.1 && r.pos.z === 330 && near(r.quat.y, Math.sin(v4Yaw / 2)) && near(r.quat.w, Math.cos(v4Yaw / 2)));
  check("2. V4's velocity", r.vel.x === -30 && r.vel.y === 0.25 && r.vel.z === 25);
  check("2. V4's yaw rate on the TS car's sign (+ right; V4's is + left)", r.yawRateRadS === -0.4);
  // its heading: -50°, so forward is (sin -50°, 0, cos -50°)
  const fwd = -30 * Math.sin(v4Yaw) + 25 * Math.cos(v4Yaw);
  check("2. its forward speed along its heading", near(r.vxMs, fwd, 1e-6), `${r.vxMs} vs ${fwd}`);
  check("2. its steer (the drawn telemetry's, the TS car's sign)", r.steerNorm === -0.42 && near(steerAngleOf(r.steerNorm), steerAngleOf(-0.42)));
  check("2. its pedals, speed, off-track flag", r.throttle === 0.15 && r.brake === 0.9 && near(r.speedKmh, 140.6, 1e-6) && r.offTrack === true);
  check("2. its place on the lap", r.trackS === 4321.25);
  check("2. its wheels' rpm, from its spin rates", r.wheelRpms.every((v, i) => near(v, wheelRpmOf(v4.wheelSpinRadS![i]), 1e-3)));
  const rolling = readOnlineCar(newOnlineCarReading(), ts, { ...v4, wheelSpinRadS: null });
  check("2. with no tyres drawn its wheels roll at its speed", rolling.wheelRpms.every((v) => near(v, wheelRpmAtSpeed(rolling.speedKmh), 1e-6)));
  check("2. nothing of the TS shadow", r.pos.x !== ts.worldPosition.x && r.trackS !== ts.sMeters && r.yawRateRadS !== ts.yawRateRadS && r.steerNorm !== ts.steerAngleNorm);
}

// 3. A V4 pose not to be read: the TS car, as before
{
  const bad = readOnlineCar(newOnlineCarReading(), ts, { ...v4, pose: { ...v4.pose, valid: false } });
  check("3. an invalid pose slot: the TS car", !bad.fromV4 && bad.pos.x === 101 && bad.trackS === 1234.5);
  const nan = readOnlineCar(newOnlineCarReading(), ts, { ...v4, pose: { ...v4.pose, pos: Float64Array.from([NaN, 0, 0]) } });
  check("3. a pose not finite: the TS car", !nan.fromV4 && nan.pos.x === 101);
  const odd = readOnlineCar(newOnlineCarReading(), ts, { ...v4, telemetry: { ...v4.telemetry, steering: 3, throttle: NaN }, pose: { ...v4.pose, vel: Float32Array.from([NaN, 0, 1]), yawRate: NaN } });
  check("3. V4's odd readings kept finite and in range", odd.fromV4 && odd.steerNorm === 1 && odd.throttle === 0 && odd.vel.x === 0 && odd.yawRateRadS === 0);
}

// 4. Read into one record each frame: nothing allocated per read
{
  const out = newOnlineCarReading();
  const a = readOnlineCar(out, ts, v4);
  const b = readOnlineCar(out, ts, null);
  check("4. the same record filled in place", a === out && b === out && a.pos === out.pos && !b.fromV4);
}

console.log(failures === 0 ? `All ${checks} V4 online car checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
