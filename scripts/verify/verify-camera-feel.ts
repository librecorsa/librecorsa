/**
 * The camera effects at speed (render/camera-feel.ts): off by default, the views exactly as before at 0, only where they
 * apply (the views on the car; the chase cameras when asked), never in a headset, on three screens or in the menus:
 *   npx tsx scripts/verify/verify-camera-feel.ts
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { getActiveTrackData } from "../../src/lib/track-data";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { CameraRig, type CameraRigFrame } from "../../src/lib/render/camera-rig";
import { ALL_CAMERA_MODES } from "../../src/lib/render/camera-modes";
import { NO_CAMERA_FEEL, type CameraFeelFrame } from "../../src/lib/render/camera-feel";
import type { CameraMode } from "../../src/types/f1";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const track = getActiveTrackData(1200);

/** One rig per run, the same frames: the camera's pose and FOV after each */
function run(mode: CameraMode, feel: CameraFeelFrame | undefined, over: Partial<CameraRigFrame> = {}) {
  const car = new F1Physics2026(track);
  car.resetToStartGrid(false);
  car.telemetry.speedKmh = 280;
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.12, 5500);
  const rig = new CameraRig(camera, track);
  const chassis = new THREE.Group();
  chassis.position.copy(car.worldPosition);
  chassis.quaternion.copy(car.worldQuaternion);
  const poses: number[][] = [];
  for (let i = 0; i < 40; i++) {
    for (let k = 0; k < 4; k++) car.telemetry.suspensionTravelMm[k] = Math.sin(i * 0.7 + k) * 6;
    rig.update({
      dt: 1 / 60,
      nowMs: 1000 + i * 16.7,
      mode,
      car,
      carPos: car.worldPosition.clone(),
      carVelocity: new THREE.Vector3(0, 0, 70),
      anchor: null,
      chassis,
      onboardFovShift: 0,
      headMovement: "natural",
      driving: true,
      inVr: false,
      menu: null,
      feel,
      ...over,
    });
    poses.push([...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov]);
  }
  return poses;
}

check("a zero frame places every view exactly as no frame at all (anchored cockpit too)", () => {
  const anchor = { pos: new THREE.Vector3(0.1, 0.8, -0.3), pitchRad: 0.05, fovDeg: 70 };
  for (const mode of ALL_CAMERA_MODES) {
    assert.deepEqual(run(mode, { ...NO_CAMERA_FEEL }), run(mode, undefined), mode);
  }
  for (const mode of ["cockpit", "dash", "tv_pod"] as CameraMode[]) {
    assert.deepEqual(run(mode, { ...NO_CAMERA_FEEL }, { anchor }), run(mode, undefined, { anchor }), `${mode} anchored`);
    assert.deepEqual(run(mode, { ...NO_CAMERA_FEEL }, { anchor, headMovement: "static" }), run(mode, undefined, { anchor, headMovement: "static" }), `${mode} locked`);
  }
});

check("turned up, the view widens and shakes; in a headset the rig ignores it", () => {
  const anchor = { pos: new THREE.Vector3(0.1, 0.8, -0.3), pitchRad: 0.05, fovDeg: 70 };
  const feel = { fovAddDeg: 8, shake: 1, vignette: 0, radialBlur: 0 };
  const plain = run("cockpit", undefined, { anchor });
  const felt = run("cockpit", feel, { anchor });
  assert.ok(Math.abs(felt[39][7] - plain[39][7] - 8) < 1e-9, "fov +8");
  assert.notDeepEqual(felt.map((p) => p.slice(3, 7)), plain.map((p) => p.slice(3, 7)), "the shake turns the lens");
  assert.deepEqual(run("cockpit", feel, { anchor, inVr: true }), run("cockpit", undefined, { anchor, inVr: true }), "VR untouched");
  const chase = run("chase", feel);
  const chasePlain = run("chase", undefined);
  assert.ok(Math.abs(chase[39][7] - chasePlain[39][7] - 8) < 1e-9, "chase fov +8 on top of its own widening");
});

console.log(`${passed} camera feel checks passed`);
