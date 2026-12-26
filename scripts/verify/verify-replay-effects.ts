/**
 * What a replay keeps of a car's wheels and plank, and what it makes of them again: the four wheels and the sparks fit
 * the frame's flags field beside the bits already there and come back whole, a clean car takes nothing, and in a replay a
 * locked wheel smokes and a car on gravel throws stones on the replay's own clock, which stands still when it is paused.
 *
 * Run: npx tsx scripts/verify/verify-replay-effects.ts
 */
import * as THREE from "three";
import type { ReplayCarState } from "../../src/lib/sim/lap-types";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";
import { ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import { packWheelFx, SURFACE_CODE, unpackWheelFx, WHEEL_FX_BITS, type WheelFx } from "../../src/lib/sim/tyre-slide-fx";
import { slidingPlank } from "../../src/lib/render/floor-sparks";
import { SimVisualFxManager } from "../../src/lib/sim/visual-fx";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}

console.log("Recorded");
let worst = 0;
let grounds = true;
let largest = 0;
const codes = [SURFACE_CODE.road, SURFACE_CODE.grass, SURFACE_CODE.gravel, SURFACE_CODE.air];
for (let i = 0; i < 4000; i++) {
  const fx: WheelFx = { mark: [0, 1, 2, 3].map(() => Math.random()) as WheelFx["mark"], surface: [0, 1, 2, 3].map(() => codes[Math.floor(Math.random() * 4)]) as WheelFx["surface"] };
  const bits = packWheelFx(fx);
  largest = Math.max(largest, bits);
  const back = unpackWheelFx(bits);
  for (let k = 0; k < 4; k++) {
    worst = Math.max(worst, Math.abs(back.mark[k] - fx.mark[k]));
    if (back.surface[k] !== fx.surface[k]) grounds = false;
  }
}
check("each wheel comes back to a fourteenth of its mark, on the ground it stood on", worst <= 1 / 14 + 1e-9 && grounds, `${worst.toFixed(3)}`);
check("in the bits it is given", largest < 2 ** WHEEL_FX_BITS && Math.fround(largest * 16 + 15) === largest * 16 + 15);
check("a car rolling cleanly takes none", packWheelFx({ mark: [0, 0, 0, 0], surface: [0, 0, 0, 0] }) === 0);
check("the kerb is one with the road", unpackWheelFx(packWheelFx({ mark: [1, 0, 0, 0], surface: [SURFACE_CODE.kerb, 0, 0, 0] })).surface[0] === SURFACE_CODE.road);

const car = (over: Partial<ReplayCarState>): ReplayCarState => ({
  id: "player", x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speedKmh: 200, rpm: 9000, gear: 5, throttle: 1, brake: 0, steer: 0, ...over,
});
const buffer = new ReplayBuffer({ maxSeconds: 60, hz: 20 });
const fx: WheelFx = { mark: [1, 0, 3 / 7, 0], surface: [0, SURFACE_CODE.grass, SURFACE_CODE.gravel, SURFACE_CODE.air] };
buffer.push(0, [car({ pit: true, offTrack: true, sparks: true, wheelFx: fx })]);
buffer.push(0.05, [car({ gearEstimated: true })]);
buffer.push(0.1, [car({ wheelFx: fx })]);
const [first, second, third] = [0, 0.05, 0.1].map((t) => buffer.frameAt(t)!.cars[0]);
check("a frame keeps them beside its other marks", first.pit === true && first.offTrack === true && first.gearEstimated === undefined && first.sparks === true && JSON.stringify(first.wheelFx) === JSON.stringify(fx));
check("and none of them leaks into the others", second.pit === undefined && second.sparks === undefined && second.wheelFx === undefined && second.gearEstimated === true && third.pit === undefined && third.sparks === undefined && JSON.stringify(third.wheelFx) === JSON.stringify(fx));

console.log("Played");
const wheels = [0, 1, 2, 3].map((i) => ({
  worldPos: new THREE.Vector3(i, 0, 0), zRoad: 0, fzN: 0, spinVel: 0, combinedSlipNorm: 0, slideSpeedMs: 0, lockShare: 0, surfaceType: "asphalt",
})) as never;
const identity = new THREE.Quaternion();
const own = (wheelFx: WheelFx, speedKmh = 140): InterpolatedPeerState =>
  ({
    peerId: "player", driverCode: "YOU", teamColorHex: "#fff", position: new THREE.Vector3(0, 0.3, 0), quaternion: new THREE.Quaternion(), linearVelocity: new THREE.Vector3(0, 0, speedKmh / 3.6),
    steerAngle: 0, wheelRPMs: [0, 0, 0, 0], throttle: 0, brake: 1, trackS: 0, speedKmh, isAiPeer: false, wheelFx,
  }) as InterpolatedPeerState;
const run = (state: InterpolatedPeerState, dt: number, frames: number, manager = new SimVisualFxManager()) => {
  manager.setGraphicsQuality("high");
  for (let i = 0; i < frames; i++) manager.update(1 / 60, identity, 0, wheels, [], false, { dt, own: state });
  return manager;
};
const clean: WheelFx = { mark: [0, 0, 0, 0], surface: [0, 0, 0, 0] };
const locked: WheelFx = { mark: [1, 1, 0, 0], surface: [0, 0, 0, 0] };
const smoking = run(own(locked), 1 / 60, 30);
check("locked wheels smoke", smoking.activeParticleCount > 15, `${smoking.activeParticleCount} puffs`);
check("a car rolling cleanly leaves nothing", run(own(clean), 1 / 60, 30).activeParticleCount === 0);
check("nor does a locked wheel in the air", run(own({ mark: [1, 1, 1, 1], surface: [-1, -1, -1, -1] }), 1 / 60, 30).activeParticleCount === 0);
const before = smoking.activeParticleCount;
run(own(locked), 0, 600, smoking);
check("paused, the smoke hangs where it was", smoking.activeParticleCount === before, `${smoking.activeParticleCount} after ten seconds`);
run(own(clean), 1 / 60, 300, smoking);
check("and clears once it plays on", smoking.activeParticleCount === 0);
const plank = slidingPlank(0.05, 24_000);
check("a recorded strike has the plank on the road for that long", plank.count === 2 && plank.contactS[1] === 0.05 && plank.workJ[1] === 1200 && plank.spanS === 0.05);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
