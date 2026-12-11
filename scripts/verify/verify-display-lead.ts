/**
 * Predict display time (render/display-lead.ts): off draws every car as before; on, the drawn copies move by their own
 * velocity and nothing the simulation, the contact or the timing reads is touched:
 *   npx tsx scripts/verify/verify-display-lead.ts
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { LedPlayer, leadPeers } from "../../src/lib/render/display-lead";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";
import type { SimulatorWheel } from "../../src/lib/sim/simulator-car";
import type { CarTelemetry } from "../../src/types/f1";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const peer = (id: string, x: number, vx: number, extra: Partial<InterpolatedPeerState> = {}): InterpolatedPeerState =>
  ({
    peerId: id,
    driverCode: id,
    teamColorHex: "#fff",
    position: new THREE.Vector3(x, 0, 0),
    quaternion: new THREE.Quaternion(),
    linearVelocity: new THREE.Vector3(vx, 0, 0),
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 0,
    brake: 0,
    trackS: x,
    speedKmh: vx * 3.6,
    isAiPeer: true,
    ...extra,
  }) as InterpolatedPeerState;

check("on: copies move by their own velocity, the originals don't, the ghost is left to its own sampling", () => {
  const a = peer("A", 10, 80);
  const still = peer("B", 5, 0);
  const ghost = peer("ghost", 20, 70, { ghost: true });
  const before = [a.position.clone(), still.position.clone(), ghost.position.clone()];
  const out = leadPeers([a, still, ghost], 0.025, []);
  assert.notEqual(out[0], a);
  assert.ok(Math.abs(out[0].position.x - 12) < 1e-9, `led to ${out[0].position.x}`);
  assert.equal(out[0].peerId, "A");
  assert.equal(out[0].trackS, a.trackS, "the lap position (timing, gaps) is the real one");
  assert.equal(out[1], still, "a car standing still is itself");
  assert.equal(out[2], ghost, "the ghost is sampled at the led lap time by the session instead");
  assert.deepEqual([a.position, still.position, ghost.position], before, "the real cars never move");
});

check("the player's effects see the car's wheels moved with it, the rest read through", () => {
  const wheels = [0, 1, 2, 3].map((i) => ({ worldPos: new THREE.Vector3(i, 0.3, 0), zRoad: 0.01 * i, fzN: 1000 + i, combinedSlipNorm: 0.5, slideSpeedMs: 1, lockShare: 0, surfaceType: 0, surfaceKind: "asphalt", spinVel: 50 })) as unknown as SimulatorWheel[];
  const car = {
    wheels,
    worldPosition: new THREE.Vector3(1, 2, 3),
    worldQuaternion: new THREE.Quaternion(),
    yawRateRadS: 0.2,
    vxMs: 70,
    telemetry: { brake: 0.4 } as unknown as CarTelemetry,
  };
  const led = new LedPlayer().from(car, new THREE.Vector3(0, 0, 2.3));
  assert.equal(led.wheels.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(led.wheels[i].worldPos.z - 2.3) < 1e-12 && led.wheels[i].worldPos.x === i);
    assert.equal(led.wheels[i].fzN, 1000 + i, "other wheel fields read through");
    assert.equal(wheels[i].worldPos.z, 0, "the car's own wheel never moves");
  }
  assert.ok(led.worldPosition.equals(new THREE.Vector3(1, 2, 5.3)));
  assert.equal(car.worldPosition.z, 3);
  assert.equal(led.vxMs, 70);
  assert.equal(led.telemetry, car.telemetry);
  // The next frame's wheel state is followed
  (wheels[0].worldPos as THREE.Vector3).set(9, 0, 9);
  led.from(car, new THREE.Vector3(1, 0, 0));
  const p0 = led.wheels[0].worldPos;
  assert.deepEqual([p0.x, p0.y, p0.z], [10, 0, 9]);
});

console.log(`${passed} display lead checks passed`);
