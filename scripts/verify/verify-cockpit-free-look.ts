/**
 * Looking around with the right stick and the helmet cam (#255): the stick-to-look mapping, the "right stick is busy"
 * rule, the head's response to synthetic g-force traces (bounded, smooth, zero when off), the open-cockpit gate, and
 * what the view camera does with both:
 *   npx tsx scripts/verify/verify-cockpit-free-look.ts
 */
import '../lib/use-procedural-track';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FREE_LOOK_LIMITS_DEG,
  FREE_LOOK_STICK,
  lookPad,
  rightStickBusy,
  stickToLook,
  type FreeLookTuning,
  type LookAngles,
} from '../../src/lib/input/free-look';
import { DEFAULT_PAD_PEDAL_SOURCES, PAD_PEDAL_SETS, type PadPedalSources } from '../../src/lib/input/bindings';
import { DEFAULT_WHEEL_SETTINGS, type PadLike } from '../../src/lib/input/device-input';
import {
  FREE_LOOK_TOP_SPEED_RAD_S,
  FreeLookHead,
  HELMET_CAM,
  HELMET_CAM_STRENGTH_MAX,
  HelmetCam,
  type HeadMotionSource,
  type HeadPose,
} from '../../src/lib/render/head-motion';
import { getActiveTrackData } from '../../src/lib/track-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { CameraRig, type CameraRigFrame } from '../../src/lib/render/camera-rig';
import { ALL_CAMERA_MODES, CAMERA_MODES } from '../../src/lib/render/camera-modes';
import { DEFAULT_PLAYER_SETTINGS } from '../../src/lib/settings/player-settings';
import type { CameraMode } from '../../src/types/f1';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const DEG = Math.PI / 180;
const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);
const TUNE: FreeLookTuning = { range: 1, invertY: false };
const look = (x: number, y: number, tuning: FreeLookTuning = TUNE): LookAngles => stickToLook(x, y, tuning, { yawRad: 0, pitchRad: 0 });

// ---- The stick

check('a centred, drifting or barely touched stick looks straight ahead, exactly', () => {
  for (const [x, y] of [[0, 0], [0.05, -0.04], [0.08, 0.08], [-0.11, 0], [0, FREE_LOOK_STICK.deadzone]]) {
    const a = look(x, y);
    assert.equal(a.yawRad, 0, `yaw for ${x},${y}`);
    assert.equal(a.pitchRad, 0, `pitch for ${x},${y}`);
  }
  const bad = look(Number.NaN, 0.5);
  assert.equal(bad.yawRad, 0);
  assert.equal(bad.pitchRad, 0);
});

check('full deflection turns the head 110° to the side, 30° up and 40° down; invert flips up and down', () => {
  near(look(1, 0).yawRad, -110 * DEG, 1e-9, 'stick right looks right (negative yaw)');
  near(look(-1, 0).yawRad, 110 * DEG, 1e-9, 'stick left looks left');
  near(look(0, -1).pitchRad, 30 * DEG, 1e-9, 'stick up looks up');
  near(look(0, 1).pitchRad, -40 * DEG, 1e-9, 'stick down looks down');
  near(look(0, -1, { range: 1, invertY: true }).pitchRad, -40 * DEG, 1e-9, 'inverted: stick up looks down');
  near(look(0, 1, { range: 1, invertY: true }).pitchRad, 30 * DEG, 1e-9, 'inverted: stick down looks up');
  assert.equal(look(1, 0).pitchRad, 0);
  assert.equal(look(0, -1).yawRad, 0);
});

check('the range scales the angles and never turns the head past its limits', () => {
  near(look(1, 0, { range: 0.5, invertY: false }).yawRad, -55 * DEG, 1e-9, 'half range');
  near(look(-1, 0, { range: 1.5, invertY: false }).yawRad, FREE_LOOK_LIMITS_DEG.yaw * DEG, 1e-9, '1.5x capped at the yaw limit');
  near(look(0, -1, { range: 1.5, invertY: false }).pitchRad, 45 * DEG, 1e-9, '1.5x up');
  near(look(0, 1, { range: 1.5, invertY: false }).pitchRad, -FREE_LOOK_LIMITS_DEG.down * DEG, 1e-9, '1.5x down capped');
  near(look(1, 0, { range: 9, invertY: false }).yawRad, -FREE_LOOK_LIMITS_DEG.yaw * DEG, 1e-9, 'an out-of-range save is clamped');
  // A pad whose square gate reports (1, 1) in the corner turns no further than full deflection
  const corner = look(1, 1);
  assert.ok(Math.abs(corner.yawRad) <= 110 * DEG + 1e-9 && Math.abs(corner.pitchRad) <= 40 * DEG + 1e-9);
});

check('every direction of the stick turns the head that way: no snapping to four directions', () => {
  let prev: LookAngles | null = null;
  let maxStep = 0;
  for (let deg = 0; deg <= 360; deg += 2) {
    const x = Math.cos(deg * DEG) * 0.8;
    const y = Math.sin(deg * DEG) * 0.8;
    const a = look(x, y);
    // Each component follows its own axis of the stick, on every diagonal
    if (Math.abs(x) > 0.05) assert.equal(Math.sign(a.yawRad), -Math.sign(x), `yaw sign at ${deg}°`);
    if (Math.abs(y) > 0.05) assert.equal(Math.sign(a.pitchRad), -Math.sign(y), `pitch sign at ${deg}°`);
    if (Math.abs(x) > 0.2 && Math.abs(y) > 0.2) assert.ok(a.yawRad !== 0 && a.pitchRad !== 0, `diagonal ${deg}° moves both`);
    if (prev) maxStep = Math.max(maxStep, Math.hypot(a.yawRad - prev.yawRad, a.pitchRad - prev.pitchRad));
    prev = a;
  }
  // 2° of stick direction never jumps the look by more than a few degrees
  assert.ok(maxStep < 4 * DEG, `largest jump between neighbouring directions: ${(maxStep / DEG).toFixed(2)}°`);
});

check('the head turns more the further the stick is pushed, finer near the centre', () => {
  let last = 0;
  for (let m = 0; m <= 1.0001; m += 0.05) {
    const yaw = -look(m, 0).yawRad;
    assert.ok(yaw >= last - 1e-12, `monotonic at ${m.toFixed(2)}`);
    last = yaw;
  }
  // Half way out turns the head well under half way (the curve keeps small movements small)
  assert.ok(-look(0.5, 0).yawRad < 0.5 * 110 * DEG);
});

// ---- Is the stick free

const sources = (over: Partial<PadPedalSources>): PadPedalSources => ({ ...DEFAULT_PAD_PEDAL_SOURCES, ...over });

check('the right stick is busy with pedals on it, a clutch on it, or a wheel binding on its axes; R3 alone is not', () => {
  assert.equal(rightStickBusy(DEFAULT_PAD_PEDAL_SOURCES), false, 'trigger pedals leave it free');
  assert.equal(rightStickBusy(sources(PAD_PEDAL_SETS.stick)), true, 'right-stick pedals');
  assert.equal(rightStickBusy(sources({ clutch: { kind: 'axis', axis: 2, sign: -1 } })), true, 'a clutch on the right stick');
  assert.equal(rightStickBusy(sources({ clutch: { kind: 'axis', axis: 1, sign: 1 } })), false, 'a clutch on the left stick');
  assert.equal(rightStickBusy(sources({ clutch: { kind: 'button', button: 11 } })), false, 'a clutch on R3 is a button');
  // The default GT layout puts boost on R3 (button 11): the stick's deflection is still free
  assert.equal(DEFAULT_PLAYER_SETTINGS.padButtons.boost, 11);
  assert.equal(rightStickBusy(DEFAULT_PLAYER_SETTINGS.padTuning.pedalSources), false, 'the default setup can look around');
  const id = 'Xbox Wireless Controller (STANDARD GAMEPAD)';
  const wheel = { ...DEFAULT_WHEEL_SETTINGS };
  assert.equal(rightStickBusy(DEFAULT_PAD_PEDAL_SOURCES, wheel, id), false);
  assert.equal(
    rightStickBusy(DEFAULT_PAD_PEDAL_SOURCES, { ...wheel, throttle: { padId: id, axis: 3, idle: 0, full: -1 } }, id),
    true,
    'a pedal calibrated onto this pad\'s right stick'
  );
  assert.equal(
    rightStickBusy(DEFAULT_PAD_PEDAL_SOURCES, { ...wheel, throttle: { padId: 'Pedals', axis: 3, idle: 0, full: -1 } }, id),
    false,
    'axis 3 of another device'
  );
  assert.equal(
    rightStickBusy(
      DEFAULT_PAD_PEDAL_SOURCES,
      { ...wheel, buttons: { ...wheel.buttons, camera: { padId: id, button: 0, hat: { axis: 2, dir: 'left' } } } },
      id
    ),
    true,
    'a hat direction read from its axes'
  );
});

check('only a standard pad that is not a wheel looks around, and never while driving a wheel', () => {
  const pad = (id: string, mapping = 'standard'): PadLike => ({ id, index: 0, mapping, axes: [0, 0, 0, 0], buttons: [] });
  const xbox = pad('Xbox Wireless Controller');
  const g29 = pad('Logitech G29 Driving Force Racing Wheel');
  const raw = pad('Generic USB Joystick', '');
  assert.equal(lookPad([g29, raw, xbox], 'controller'), xbox);
  assert.equal(lookPad([xbox], 'keyboard'), xbox);
  assert.equal(lookPad([xbox], 'wheel'), undefined);
  assert.equal(lookPad([g29, raw], 'controller'), undefined);
});

// ---- The head following the stick

check('the head eases to the stick and back to exactly straight ahead, never faster than its top speed', () => {
  const head = new FreeLookHead();
  const dt = 1 / 60;
  let prevYaw = 0;
  for (let i = 0; i < 60; i++) {
    head.update(dt, -100 * DEG, 20 * DEG);
    assert.ok(Math.abs(head.yawRad - prevYaw) <= FREE_LOOK_TOP_SPEED_RAD_S * dt + 1e-9, `top speed at frame ${i}`);
    prevYaw = head.yawRad;
  }
  near(head.yawRad, -100 * DEG, 0.5 * DEG, 'there after a second');
  near(head.pitchRad, 20 * DEG, 0.5 * DEG, 'pitch there');
  for (let i = 0; i < 90; i++) head.update(dt, 0, 0);
  assert.equal(head.yawRad, 0, 'back on centre, exactly');
  assert.equal(head.pitchRad, 0);
  assert.equal(head.turned, false);
});

check('the head turn is the same at 30, 60 and 144 fps, and through a hitch', () => {
  const at = (fps: number, hitch = false) => {
    const head = new FreeLookHead();
    let t = 0;
    while (t < 0.5 - 1e-9) {
      const dt = hitch && t > 0.1 && t < 0.11 ? 0.1 : 1 / fps;
      head.update(dt, 30 * DEG, -10 * DEG);
      t += dt;
    }
    return head.yawRad;
  };
  const ref = at(144);
  near(at(30), ref, 0.5 * DEG, '30 fps');
  near(at(60), ref, 0.5 * DEG, '60 fps');
  near(at(60, true), ref, 1 * DEG, 'a 0.1 s hitch');
});

// ---- The helmet cam

const src = (over: Partial<HeadMotionSource> = {}): HeadMotionSource => ({ longitudinalG: 0, lateralG: 0, chassisVerticalG: 1, speedKmh: 0, ...over });
const copyPose = (p: HeadPose): HeadPose => ({ ...p });
/** Runs a trace (g as a function of time) and returns every pose */
function trace(fn: (t: number) => HeadMotionSource, seconds: number, dt: number, strength = 1, open = false): HeadPose[] {
  const cam = new HelmetCam();
  const out: HeadPose[] = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) out.push(copyPose(cam.update(dt, fn(t), strength, open)));
  return out;
}
const last = <T>(a: T[]) => a[a.length - 1];

check('strength 0 leaves the head exactly where it is, whatever the car does', () => {
  for (const p of trace((t) => src({ longitudinalG: -5 * Math.sin(t * 3), lateralG: 4, chassisVerticalG: 1 + Math.sin(t * 40), speedKmh: 320 }), 2, 1 / 60, 0, true)) {
    for (const v of Object.values(p)) assert.ok(v === 0, `${v}`);
  }
});

check('braking throws the head forward and down; power pushes it back and up', () => {
  const brake = last(trace(() => src({ longitudinalG: -5 }), 2, 1 / 60));
  assert.ok(brake.zM > 0.03, `forward under 5 g of braking: ${brake.zM}`);
  assert.ok(brake.pitchRad < -2 * DEG, `looks down: ${brake.pitchRad / DEG}°`);
  assert.ok(brake.zM <= HELMET_CAM.longitudinal.offsetCapM && -brake.pitchRad <= HELMET_CAM.longitudinal.pitchCapDeg * DEG);
  const power = last(trace(() => src({ longitudinalG: 1.5 }), 2, 1 / 60));
  assert.ok(power.zM < -0.01 && power.pitchRad > 0.5 * DEG, `back and up under power: ${power.zM}, ${power.pitchRad / DEG}°`);
  assert.ok(brake.xM === 0, 'nothing sideways');
  assert.ok(brake.yawRad === 0, 'no yaw from g (the neck already looks to the apex)');
});

check('the brakes going on lurch the head a little past where it settles', () => {
  const poses = trace((t) => src({ longitudinalG: t > 0.2 ? -4 : 0 }), 3, 1 / 120);
  const settled = last(poses).zM;
  const peak = Math.max(...poses.map((p) => p.zM));
  assert.ok(peak > settled * 1.03, `overshoot: peak ${peak}, settled ${settled}`);
  assert.ok(peak < settled * 1.4, 'but only a little');
});

check('in a right-hander the head goes out to the left and tilts that way', () => {
  const p = last(trace(() => src({ lateralG: 4 }), 2, 1 / 60));
  assert.ok(p.xM < -0.015, `out to the left: ${p.xM}`);
  assert.ok(p.rollRad < -1.5 * DEG, `top of the head to the left: ${p.rollRad / DEG}°`);
  const left = last(trace(() => src({ lateralG: -4 }), 2, 1 / 60));
  near(left.xM, -p.xM, 1e-12, 'mirrored in a left-hander');
});

check('a bump drops the head for a moment, and it settles back', () => {
  const poses = trace((t) => src({ chassisVerticalG: t > 0.5 && t < 0.55 ? 3.5 : 1 }), 2, 1 / 120);
  const low = Math.min(...poses.map((p) => p.yM));
  assert.ok(low < -0.003, `head drops: ${low}`);
  assert.ok(Math.abs(last(poses).yM) < 0.001, `and comes back: ${last(poses).yM}`);
});

check('the head stays inside its limits whatever the input (a crash, a reset, nonsense)', () => {
  const k = HELMET_CAM_STRENGTH_MAX;
  const L = HELMET_CAM;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const poses = trace(
    (t) => src({
      longitudinalG: t > 1 && t < 1.02 ? Number.NaN : rnd() * 60,
      lateralG: rnd() * 60,
      chassisVerticalG: t > 2 && t < 2.02 ? undefined : rnd() * 40,
      speedKmh: 400,
    }),
    4,
    1 / 60,
    k,
    true
  );
  const buffetPitch = L.buffet.pitchDeg * L.buffet.maxQ * 1.2 * DEG;
  for (const p of poses) {
    for (const v of Object.values(p)) assert.ok(Number.isFinite(v), 'finite');
    assert.ok(Math.abs(p.zM) <= L.longitudinal.offsetCapM * k + 1e-9, `z ${p.zM}`);
    assert.ok(Math.abs(p.xM) <= L.lateral.offsetCapM * k + 1e-9, `x ${p.xM}`);
    assert.ok(Math.abs(p.yM) <= (L.vertical.offsetCapM + L.buffet.heaveM * L.buffet.maxQ * 1.2) * k + 1e-9, `y ${p.yM}`);
    assert.ok(Math.abs(p.rollRad) <= (L.lateral.rollCapDeg + L.buffet.rollDeg * L.buffet.maxQ * 1.2) * DEG * k + 1e-9, `roll ${p.rollRad}`);
    assert.ok(
      Math.abs(p.pitchRad) <= (L.longitudinal.pitchCapDeg + L.vertical.nodCapDeg) * DEG * k + buffetPitch * k + 1e-9,
      `pitch ${p.pitchRad}`
    );
  }
});

check('the g-force motion is smooth and the same at 30, 60 and 144 fps, and through a 0.1 s hitch', () => {
  const brakeThenCorner = (t: number) => src({ longitudinalG: t > 0.3 && t < 1.2 ? -4.5 : 0.8, lateralG: t > 1.0 ? 3.5 : 0 });
  const sampleAt = (fps: number, hitch: boolean) => {
    const cam = new HelmetCam();
    let t = 0;
    let prev: HeadPose | null = null;
    let maxStepZ = 0;
    while (t < 1.6 - 1e-9) {
      const dt = hitch && t > 0.6 && t < 0.61 ? 0.1 : 1 / fps;
      const p = copyPose(cam.update(dt, brakeThenCorner(t), 1, false));
      if (prev) maxStepZ = Math.max(maxStepZ, Math.abs(p.zM - prev.zM) / dt);
      prev = p;
      t += dt;
    }
    return { pose: prev!, maxSpeedZ: maxStepZ };
  };
  const ref = sampleAt(144, false);
  for (const [fps, hitch] of [[30, false], [60, false], [60, true]] as const) {
    const r = sampleAt(fps, hitch);
    near(r.pose.zM, ref.pose.zM, 0.004, `${fps} fps${hitch ? ' + hitch' : ''} z`);
    near(r.pose.xM, ref.pose.xM, 0.004, `${fps} fps${hitch ? ' + hitch' : ''} x`);
    near(r.pose.pitchRad, ref.pose.pitchRad, 0.3 * DEG, `${fps} fps pitch`);
    // The head never moves faster than a head does (well under 1 m/s)
    assert.ok(r.maxSpeedZ < 0.6, `${fps} fps head speed ${r.maxSpeedZ} m/s`);
  }
});

check('the buffet: only in an open cockpit, growing with speed, small, and the same every run', () => {
  const rms = (speedKmh: number, open: boolean) => {
    const poses = trace(() => src({ speedKmh }), 3, 1 / 60, 1, open);
    let s = 0;
    for (const p of poses) s += p.pitchRad * p.pitchRad;
    return Math.sqrt(s / poses.length);
  };
  assert.equal(rms(300, false), 0, 'a closed cockpit does not buffet');
  const fast = rms(300, true);
  const slow = rms(80, true);
  assert.ok(fast > 0.03 * DEG && fast < 0.3 * DEG, `at 300 km/h: ${(fast / DEG).toFixed(3)}° rms`);
  assert.ok(slow < fast / 10, `at 80 km/h much less: ${(slow / DEG).toFixed(4)}°`);
  const a = trace(() => src({ speedKmh: 250 }), 1, 1 / 60, 1, true);
  const b = trace(() => src({ speedKmh: 250 }), 1, 1 / 60, 1, true);
  assert.deepEqual(a, b, 'deterministic');
  // At 30 fps the shake that the frame rate cannot show is left out instead of aliasing into a slow wobble
  const at30 = trace(() => src({ speedKmh: 300 }), 3, 1 / 30, 1, true);
  for (const p of at30) assert.ok(Math.abs(p.pitchRad) < 0.4 * DEG);
});

// ---- The view camera

const track = getActiveTrackData(1200);

function setup() {
  const car = new F1Physics2026(track);
  car.resetToStartGrid(false);
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.12, 5500);
  const rig = new CameraRig(camera, track);
  const chassis = new THREE.Group();
  chassis.position.copy(car.worldPosition);
  chassis.quaternion.copy(car.worldQuaternion);
  const anchor = { pos: new THREE.Vector3(0, 0.8, -0.3), pitchRad: 0.02, fovDeg: 62 };
  const frame = (mode: CameraMode, over: Partial<CameraRigFrame> = {}): CameraRigFrame => ({
    dt: 1 / 60,
    nowMs: 1000,
    mode,
    car,
    carPos: car.worldPosition.clone(),
    carVelocity: new THREE.Vector3(),
    anchor: CAMERA_MODES[mode].anchor === 'cockpit' ? anchor : null,
    chassis,
    onboardFovShift: 0,
    headMovement: 'natural',
    driving: true,
    inVr: false,
    menu: null,
    ...over,
  });
  const run = (mode: CameraMode, over: Partial<CameraRigFrame> = {}, n = 90) => {
    for (let i = 0; i < n; i++) rig.update(frame(mode, over));
    return { q: camera.quaternion.clone(), p: camera.position.clone() };
  };
  const basis = () => ({
    right: new THREE.Vector3(-1, 0, 0).applyQuaternion(car.worldQuaternion),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(car.worldQuaternion),
    forward: new THREE.Vector3(0, 0, 1).applyQuaternion(car.worldQuaternion),
  });
  return { car, camera, rig, frame, run, basis };
}
const viewDir = (q: THREE.Quaternion) => new THREE.Vector3(0, 0, -1).applyQuaternion(q);
/** The same rotation, component by component (angleTo's acos is noisy near 0) */
const sameQ = (a: THREE.Quaternion, b: THREE.Quaternion) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z), Math.abs(a.w - b.w)) < 1e-12;

check('in the cockpit, the stick turns the view right, left, up and down in the world', () => {
  const ahead = setup().run('cockpit');
  const right = setup();
  const r = right.run('cockpit', { freeLook: look(1, 0) });
  const b = right.basis();
  assert.ok(viewDir(r.q).dot(b.right) > 0.85, `stick right looks to the car's right: ${viewDir(r.q).dot(b.right)}`);
  const l = setup().run('cockpit', { freeLook: look(-1, 0) });
  assert.ok(viewDir(l.q).dot(b.right) < -0.85, 'stick left looks to the left');
  const u = setup().run('cockpit', { freeLook: look(0, -1) });
  assert.ok(viewDir(u.q).dot(b.up) > viewDir(ahead.q).dot(b.up) + Math.sin(20 * DEG), 'stick up looks up');
  const d = setup().run('cockpit', { freeLook: look(0, -1, { range: 1, invertY: true }) });
  assert.ok(viewDir(d.q).dot(b.up) < viewDir(ahead.q).dot(b.up) - Math.sin(20 * DEG), 'inverted, stick up looks down');
  // Turned to the side and tilted up, the horizon stays level: the tilt is about the lens' own axis
  const side = setup().run('cockpit', { freeLook: { yawRad: -90 * DEG, pitchRad: 20 * DEG } });
  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(side.q);
  assert.ok(Math.abs(camRight.dot(b.up)) < 0.2, `no roll when looking sideways and up: ${camRight.dot(b.up)}`);
});

check('let go, and the view is back to exactly what it was with no stick at all', () => {
  const none = setup().run('cockpit', {}, 150);
  const s = setup();
  s.run('cockpit', { freeLook: look(1, -0.4) }, 60);
  const back = s.run('cockpit', { freeLook: null }, 90);
  assert.ok(sameQ(back.q, none.q), `the same view: ${back.q.angleTo(none.q)}`);
  const centred = setup().run('cockpit', { freeLook: look(0.03, 0.05) }, 150);
  assert.ok(sameQ(centred.q, none.q), 'a resting stick changes nothing');
});

check('the stick looks around only from inside the car, and never in a headset', () => {
  for (const mode of ALL_CAMERA_MODES) {
    const expect = mode === 'cockpit' || mode === 'cockpit_shoulder' || mode === 'dash';
    assert.equal(CAMERA_MODES[mode].freeLook, expect, `${mode} freeLook flag`);
  }
  for (const mode of ['chase', 'tv_pod', 'nose', 'helicopter'] as const) {
    const plain = setup().run(mode);
    const looked = setup().run(mode, { freeLook: look(1, 0) });
    assert.ok(sameQ(looked.q, plain.q), `${mode} ignores the stick`);
  }
  const vrPlain = setup().run('cockpit', { inVr: true });
  const vrLooked = setup().run('cockpit', { inVr: true, freeLook: look(1, 0) });
  assert.ok(sameQ(vrLooked.q, vrPlain.q), 'VR ignores the stick');
  const dashLooked = setup().run('dash', { freeLook: look(-1, 0) });
  const dashPlain = setup().run('dash');
  assert.ok(dashLooked.q.angleTo(dashPlain.q) > 60 * DEG, 'the dash view looks around');
});

check('the helmet cam moves the cockpit view under braking, and nothing when off, locked, paused or in VR', () => {
  const brakeRun = (over: Partial<CameraRigFrame>) => {
    const s = setup();
    s.car.telemetry.longitudinalG = -5;
    s.car.telemetry.speedKmh = 0;
    return { ...s.run('cockpit', over), b: s.basis() };
  };
  const helmet = { strength: 1, openCockpit: true };
  const off = brakeRun({});
  const on = brakeRun({ helmetCam: helmet });
  const moved = on.p.clone().sub(off.p);
  assert.ok(moved.dot(on.b.forward) > 0.02, `head forward under braking: ${moved.dot(on.b.forward)} m`);
  assert.ok(viewDir(on.q).dot(on.b.up) < viewDir(off.q).dot(off.b.up) - Math.sin(1.5 * DEG), 'and looking down');
  for (const [what, over] of [
    ['absent', {}],
    ['locked head', { headMovement: 'static' as const }],
    ['not driving', { driving: false }],
    ['in VR', { inVr: true }],
  ] as const) {
    const base = brakeRun(over);
    const with_ = brakeRun({ ...over, helmetCam: what === 'absent' ? null : helmet });
    assert.ok(sameQ(with_.q, base.q) && with_.p.distanceTo(base.p) < 1e-12, `${what}: untouched`);
  }
  const chaseOff = (() => {
    const s = setup();
    s.car.telemetry.longitudinalG = -5;
    return s.run('chase', {});
  })();
  const chaseOn = (() => {
    const s = setup();
    s.car.telemetry.longitudinalG = -5;
    return s.run('chase', { helmetCam: helmet });
  })();
  assert.ok(sameQ(chaseOn.q, chaseOff.q) && chaseOn.p.distanceTo(chaseOff.p) < 1e-12, 'outside views ignore it');
});

console.log(`\n${passed} cockpit free look and helmet cam checks passed`);
