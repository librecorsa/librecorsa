/**
 * Checks how the podium shot parks its cars (`src/lib/render/podium-shot.ts`), on a synthetic straight and synthetic
 * ground, so it runs in a clone without the hosted circuits (verify-podium-shot.ts, which needs RISE Motordrome's
 * model, checks the flow, the framing and the cars drawn).
 *
 * Banking and gradient: on a banked start/finish straight (Daytona's tri-oval) the podium moves to the nearest flat
 * stretch; with none, and on any slope, each car stands on the ground under it (roll and pitch from ground samples)
 * and the camera stays over the road. On level ground nothing changes.
 *
 * The player's car at rest: the drive poses the player's rig from the cool-down lap and the podium poses it again,
 * parked, in the same frame. The parked pose has to leave nothing of the first on the car: no speed, force or gear in
 * the telemetry the rig is given, and the tyres written at rest (on the LC26's own wheels, by the real `updateCorners`).
 *
 * Run: npx tsx scripts/verify/verify-podium-park.ts
 */
import { existsSync } from "node:fs";
import * as THREE from "three";
import type { CarTelemetry, RaceResultEntry, RaceStatus } from "../../src/types/f1";
import type { BuiltTrackData } from "../../src/lib/track-data";
import type { SimCarRig } from "../../src/lib/car-builder-2026";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";
import type { TyreVisualState } from "../../src/lib/sim/simulator-car";
import { updateCorners, type WheelSeating } from "../../src/lib/render/corner-rig";
import type { GroundHit, GroundQuery } from "../../src/lib/sim/f12026-car/TrackColliderQuery";
import { PODIUM_SHOT_S, PodiumDirector, liftOverGround, podiumCameraAt, podiumDistance, podiumSet, podiumStillTelemetry, podiumStretch, type PodiumSet } from "../../src/lib/render/podium-shot";
import { LC26_GLB, buildLc26Rig } from "../lib/wheel-hub-seating";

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

/** A level straight along +Z, 14 m wide, the pole 100 m along it */
const straight = {
  totalLengthM: 2000,
  spawnGrid: [{ s: 100 }],
  getSampleAtDistance: (s: number) => ({
    position: new THREE.Vector3(0, 0, s),
    tangent: new THREE.Vector3(0, 0, 1),
    binormal: new THREE.Vector3(-1, 0, 0),
    width: 14,
  }),
} as unknown as BuiltTrackData;

const row = (position: number, code: string): RaceResultEntry => ({
  position,
  driverCode: code,
  name: code,
  teamColorHex: "#fff",
  isPlayer: code === "YOU",
  finishTimeS: 300 + position,
  gapS: null,
  lapsDown: 0,
  lapsCompleted: 2,
  bestLapMs: null,
  dnf: false,
});
const race = { phase: "finished", lightsOn: 0, position: 1, fieldSize: 3, lap: 2, standings: [], results: [row(1, "YOU"), row(2, "B"), row(3, "C")] } as unknown as RaceStatus;
const peer = (id: string, code: string): InterpolatedPeerState =>
  ({ peerId: id, driverCode: code, teamColorHex: "#fff", position: new THREE.Vector3(50, 0, 50), quaternion: new THREE.Quaternion(), linearVelocity: new THREE.Vector3(), wheelRPMs: [0, 0, 0, 0], speedKmh: 90 }) as unknown as InterpolatedPeerState;
const peers = [peer("b", "B"), peer("c", "C")];

/** The cool-down lap's telemetry at frame `k`: at speed, steering, braking, changing gear */
const live = (k: number): CarTelemetry =>
  ({
    speedKmh: 144,
    speedMs: 40,
    rpm: 9000 + 800 * Math.sin(k),
    gear: 3 + (k % 3),
    throttle: 0.4,
    brake: k % 2 ? 0.6 : 0,
    clutch: 1,
    steering: 0.5 * Math.sin(k * 0.7),
    steerInput: 0.5 * Math.sin(k * 0.7),
    longitudinalG: -1.2 * (k % 2),
    lateralG: 1.8 * Math.sin(k * 0.7),
    verticalG: 1 + 0.3 * Math.sin(k * 2.1),
    chassisVerticalG: 1 + 0.2 * Math.sin(k * 1.3),
    driveshaftRadS: 120,
    mgukPowerKw: -80,
    icePowerKw: 200,
    totalPowerKw: 120,
    turboBoostBar: 0.8,
    manualOverrideActive: true,
    activeAeroMode: "Z_MODE",
    tireSlipRatio: [0.4, 0.3, 0.2, 0.1],
    wheelSlipRatios: [0.05, -0.05, 0.1, -0.1],
    wheelSlipAnglesDeg: [3, -3, 2, -2],
    suspensionVelocityMs: [0.2, -0.2, 0.1, -0.1],
    suspensionTravelMm: [10, 12, 8, 9],
    frontSlipAngleDeg: 3,
    rearSlipAngleDeg: 2,
    ffbTorqueNorm: 0.4,
    onKerbLeft: true,
    onKerbRight: false,
    tireWearPct: [12, 13, 14, 15],
    tireTempsC: [90, 91, 92, 93],
    brakeTempsC: [400, 410, 300, 310],
    fuelKg: 20,
  }) as unknown as CarTelemetry;

/** Ground whose height is `h(x, z)` (the straight runs along +Z, the cars' left is +X); `hole`: no ground there */
const groundOf = (h: (x: number, z: number) => number, hole?: (x: number, z: number) => boolean): GroundQuery => ({
  query(x: number, z: number, probeY: number, out: GroundHit): boolean {
    const y = h(x, z);
    if (hole?.(x, z) || y > probeY) return false;
    out.height = y;
    return true;
  },
});
const tan = (deg: number) => Math.tan(THREE.MathUtils.degToRad(deg));
const Y = new THREE.Vector3(0, 1, 0);
const upOf = (q: THREE.Quaternion) => new THREE.Vector3(0, 1, 0).applyQuaternion(q);
const tiltDeg = (q: THREE.Quaternion) => THREE.MathUtils.radToDeg(upOf(q).angleTo(Y));
/** How far the car's wheels (its four corners in its own frame) are from the ground under them, at most (m) */
const wheelGap = (set: PodiumSet, h: (x: number, z: number) => number) =>
  Math.max(
    ...set.slots.flatMap((s) =>
      [-0.8, 0.8].flatMap((x) =>
        [-1.4, 1.4].map((z) => {
          const p = new THREE.Vector3(x, 0, z).applyQuaternion(s.quaternion).add(s.position);
          return Math.abs(p.y - h(p.x, p.z));
        })
      )
    )
  );
const level = podiumSet(straight, null)!;

console.log("Parked on level ground: as before");
{
  const h = () => 0.3;
  const set = podiumSet(straight, groundOf(h));
  check("three places at the pole", !!set && set.slots.length === 3 && Math.abs(set.centre.z - 100) < 1e-9, `z ${set?.centre.z}`);
  if (set) {
    check("where they are without a collider, on the ground", set.slots.every((s, i) => Math.abs(s.position.x - level.slots[i].position.x) < 1e-9 && Math.abs(s.position.z - level.slots[i].position.z) < 1e-9 && Math.abs(s.position.y - 0.3) < 1e-9));
    check("turned the same way, level", set.slots.every((s, i) => s.quaternion.angleTo(level.slots[i].quaternion) < 1e-9));
    check("the shot's forward and left the level ones", set.forward.distanceTo(level.forward) < 1e-9 && set.left.distanceTo(level.left) < 1e-9);
  }
}

console.log("A banked start/finish straight with no flat stretch near (18 degrees all the way)");
{
  const h = (x: number) => tan(18) * x;
  const ground = groundOf(h);
  const set = podiumSet(straight, ground);
  check("the podium stays at the pole", !!set && Math.abs(set.centre.z - 100) < 1e-9, `z ${set?.centre.z}`);
  if (set) {
    const normal = new THREE.Vector3(-tan(18), 1, 0).normalize();
    const off = Math.max(...set.slots.map((s) => THREE.MathUtils.radToDeg(upOf(s.quaternion).angleTo(normal))));
    check("each car stands square on the banking (its up is the surface's normal)", off < 0.1, `${off.toFixed(3)} deg off; tilted ${tiltDeg(set.slots[0].quaternion).toFixed(1)} deg`);
    check("its wheels on the surface, not over or under it", wheelGap(set, h) < 0.01, `${(wheelGap(set, h) * 1000).toFixed(1)} mm at most`);
    check("P3 up the banking, P2 down it, side by side", set.slots[2].position.y > set.slots[0].position.y + 1 && set.slots[1].position.y < set.slots[0].position.y - 1 && Math.abs(set.slots[1].position.z - 100) < 1e-9);
    check("still facing down the straight", set.slots.every((s) => new THREE.Vector3(0, 0, 1).applyQuaternion(s.quaternion).dot(set.forward) > 0.999));
    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();
    let lowest = Infinity;
    for (const aspect of [16 / 9, 9 / 19.5]) {
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        podiumCameraAt(set, u, aspect, pos, look);
        lowest = Math.min(lowest, pos.y - h(pos.x));
      }
    }
    check("the camera's drift across follows the banking: never at or under the road", lowest > 1, `${lowest.toFixed(2)} m over it at its lowest`);
  }
}

console.log("A banked start/finish straight with a flat stretch after it");
{
  // 18 degrees up to 380 m and from 1500 m on, level between 400 m and 1500 m
  const bank = (z: number) => (z < 380 || z > 1500 ? 18 : z < 400 ? 18 * ((400 - z) / 20) : 0);
  const h = (x: number, z: number) => tan(bank(z)) * x;
  const ground = groundOf(h);
  const here = podiumStretch(straight, ground, 100);
  check("the pole's place measures as banked", !!here && Math.abs(here.bankDeg - 18) < 0.1 && here.tiltDeg > 17.9, JSON.stringify(here));
  const s = podiumDistance(straight, ground, 100);
  check("the podium moves to the nearest flat stretch, cars and camera clear of the banking", s >= 403 && s <= 420, `to ${s} m`);
  const set = podiumSet(straight, ground);
  check("the cars park there", !!set && Math.abs(set.centre.z - s) < 1e-9, `z ${set?.centre.z}`);
  if (set) {
    check("level, on the ground", set.slots.every((sl) => tiltDeg(sl.quaternion) < 0.01) && wheelGap(set, h) < 0.001, `${tiltDeg(set.slots[0].quaternion).toFixed(3)} deg`);
    check("side by side across the road, as on any straight", Math.abs(set.slots[1].position.x + 4.2) < 1e-9 && Math.abs(set.slots[2].position.x - 4.2) < 1e-9);
  }
  // The flat stretch before the line instead
  const before = (x: number, z: number) => tan(z > 1700 && z < 1990 ? 0 : 18) * x;
  const back = podiumDistance(straight, groundOf(before), 100);
  check("a flat stretch before the line is found too (round the lap's end)", back < 0 && back >= -100, `to ${back} m`);
  check("a search that finds nothing flat within reach leaves the pole", podiumDistance(straight, groundOf((x, z) => tan(z > 1000 && z < 1200 ? 0 : 18) * x), 100) === 100);
}

console.log("Nothing flat, but something flatter");
{
  const some = (deg: number) => groundOf((x, z) => tan(z > 300 && z < 400 ? deg : 18) * x);
  const s5 = podiumDistance(straight, some(5), 100);
  check("a 5 degree stretch beside an 18 degree pole: taken", s5 > 300 && s5 < 400, `to ${s5} m`);
  const set = podiumSet(straight, some(5));
  check("and the cars stand on its 5 degrees", !!set && Math.abs(tiltDeg(set.slots[0].quaternion) - 5) < 0.1, set ? `${tiltDeg(set.slots[0].quaternion).toFixed(2)} deg` : "");
  check("a 12 degree stretch is not worth the move", podiumDistance(straight, some(12), 100) === 100);
}

console.log("A slight bank, a gradient, a hole");
{
  const slight = podiumSet(straight, groundOf((x) => tan(2) * x));
  check("2 degrees of bank at the pole: the podium stays", !!slight && Math.abs(slight.centre.z - 100) < 1e-9);
  check("the cars leaning with it", !!slight && Math.abs(tiltDeg(slight.slots[0].quaternion) - 2) < 0.05, slight ? `${tiltDeg(slight.slots[0].quaternion).toFixed(2)} deg` : "");
  const hill = (_x: number, z: number) => 0.06 * (z - 100);
  const up = podiumSet(straight, groundOf(hill));
  const nose = up ? new THREE.Vector3(0, 0, 1).applyQuaternion(up.slots[0].quaternion) : null;
  check("a 6 % climb with no bank: the podium stays, the cars' noses up the hill", !!up && !!nose && Math.abs(up.centre.z - 100) < 1e-9 && Math.abs(nose.y - Math.sin(Math.atan(0.06))) < 1e-3 && wheelGap(up, hill) < 0.005, nose ? `nose ${nose.y.toFixed(4)}` : "");
  const holed = podiumSet(straight, groundOf(() => 0, (x) => x > 4.5));
  check("no ground under one side of a car: it stays level where the road's sample puts it, the shot still set", !!holed && tiltDeg(holed.slots[2].quaternion) < 1e-6 && Math.abs(holed.slots[2].position.y) < 1e-9);
  const cliff = podiumSet(straight, groundOf((x) => (x > 4.5 ? 3 : 0)));
  check("a step under a car (a wall's top) does not tip it over", !!cliff && tiltDeg(cliff.slots[2].quaternion) < 1e-6);
}

console.log("The camera over rising ground");
{
  // Level at the cars, then a 30 % ramp from 8 m ahead of them
  const h = (_x: number, z: number) => Math.max(0, 0.3 * (z - 108));
  const ground = groundOf(h);
  const p = new THREE.Vector3(1, 1.3, 116);
  liftOverGround(p, ground);
  check("a camera the road rises past is lifted clear of it", Math.abs(p.y - (h(1, 116) + 0.6)) < 1e-9, `y ${p.y.toFixed(2)}`);
  const clear = new THREE.Vector3(1, 9, 116);
  check("one already clear is left", liftOverGround(clear, ground).y === 9 && liftOverGround(new THREE.Vector3(0, 1.3, 0), null).y === 1.3);
  const director = new PodiumDirector(straight, () => {});
  director.update({ race, dt: 0.1, allowed: true, peers, ground });
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  let lowest = Infinity;
  for (let t = 0; t < PODIUM_SHOT_S - 0.3; t += 0.1) {
    director.update({ race, dt: 0.1, allowed: true, peers, ground });
    if (!director.placeCamera(cam)) break;
    lowest = Math.min(lowest, cam.position.y - h(cam.position.x, cam.position.z));
  }
  check("through the shot the camera stays over the road", director.shot && lowest >= 0.6 - 1e-9, `${lowest.toFixed(2)} m over it at its lowest`);
}

console.log("The telemetry the parked car is posed with");
{
  const t = live(3);
  const s = podiumStillTelemetry(t);
  const zero = (a: readonly number[]) => a.every((v) => v === 0);
  check("no speed, in either unit (the rigs spin and blur the wheels by speedMs)", s.speedKmh === 0 && s.speedMs === 0, `${s.speedKmh} km/h, ${s.speedMs} m/s`);
  check("no steering, no pedal", s.steering === 0 && s.steerInput === 0 && s.throttle === 0 && s.brake === 0);
  check("no cornering or braking force (the driver's head leans by them), the car's weight alone", s.lateralG === 0 && s.longitudinalG === 0 && s.verticalG === 1 && s.chassisVerticalG === 1, `${s.lateralG} / ${s.longitudinalG} / ${s.verticalG}`);
  check("the driveshaft not turning", s.driveshaftRadS === 0);
  check("the gear and the engine speed as the drive's own pose has them (a gear that differs between the two poses of a frame plays the driver's shift on each)", s.gear === t.gear && s.rpm === t.rpm);
  check("no slip, no suspension movement, no steering torque", zero(s.tireSlipRatio) && zero(s.wheelSlipRatios) && zero(s.wheelSlipAnglesDeg) && zero(s.suspensionVelocityMs) && s.frontSlipAngleDeg === 0 && s.rearSlipAngleDeg === 0 && s.ffbTorqueNorm === 0);
  check("no power, boost or kerb", s.mgukPowerKw === 0 && s.icePowerKw === 0 && s.totalPowerKw === 0 && s.turboBoostBar === 0 && !s.manualOverrideActive && !s.onKerbLeft && !s.onKerbRight);
  check("the car as it is kept: tyre wear and heat, brake heat, fuel", s.tireWearPct === t.tireWearPct && s.tireTempsC === t.tireTempsC && s.brakeTempsC === t.brakeTempsC && s.fuelKg === 20);
  check("the car's own telemetry untouched", t.speedMs === 40 && t.lateralG !== 0);
  const bare = podiumStillTelemetry({ ...t, steerInput: undefined, chassisVerticalG: undefined, driveshaftRadS: undefined, ffbTorqueNorm: undefined } as CarTelemetry);
  check("channels a car does not have stay absent", bare.steerInput === undefined && bare.chassisVerticalG === undefined && bare.driveshaftRadS === undefined && bare.ffbTorqueNorm === undefined);
}

console.log("The player's rig, posed twice a frame");
if (!existsSync(LC26_GLB)) {
  console.log(`  SKIP: the LC26's model is not in this copy (${LC26_GLB}): npm run fetch-dev-content fetches it`);
} else {
  // 60 fps frames on a clock of the suite's own: the drawn spin is timed by performance.now()
  let clockMs = 1000;
  const realNow = performance.now.bind(performance);
  performance.now = () => clockMs;

  /** The cool-down lap's tyres at frame `k`, in rig order (FR, FL, RR, RL): loaded, pushed sideways, turning */
  const liveTyres = (k: number): TyreVisualState[] =>
    [0, 1, 2, 3].map((i) => ({
      loadedRadiusM: 0.33,
      verticalDeflectionM: 0.012 + 0.01 * Math.abs(Math.sin(k * 0.7 + i)),
      lateralForceN: 6000 * Math.sin(k * 0.7 + i),
      camberRad: 0,
      onRoad: true,
      spinRad: k * 2.3 + i,
      spinVelRadS: 120,
    }));

  /** One run of `frames` frames; `drivePoses`: the drive poses the rig from the cool-down lap before the podium does */
  const run = (drivePoses: boolean, frames = 40) => {
    const lc26 = buildLc26Rig();
    const seen: { t: CarTelemetry; wheels?: WheelSeating }[] = [];
    const rig = {
      root: lc26.root,
      chassisGroup: lc26.root.children[0] as THREE.Group,
      updateFromTelemetry: (t: CarTelemetry, _pitch: number, _roll: number, wheelRotationRad: number, _dt?: number, wheels?: WheelSeating) => {
        seen.push({ t, wheels });
        updateCorners(lc26.corners, -t.steering * 0.3, wheelRotationRad, wheels, t.speedMs);
      },
    } as unknown as SimCarRig;
    const director = new PodiumDirector(straight, () => {});
    director.update({ race, dt: 1 / 60, allowed: true, peers, ground: null });
    const carPos = new THREE.Vector3(300, 0, 900);
    const carQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4);
    const driveWheels: WheelSeating = { ground: null, position: carPos, quaternion: carQuat, hubs: true };
    const fronts = lc26.corners.filter((c) => c.isFront);
    const all = lc26.corners;
    const rows: { drop: number[]; plane: number[]; hub: number[]; steer: number[]; spin: number[] }[] = [];
    for (let k = 0; k < frames; k++) {
      clockMs += 1000 / 60;
      const t = live(k);
      if (drivePoses) {
        rig.root.position.copy(carPos);
        rig.root.quaternion.copy(carQuat);
        driveWheels.tyres = liveTyres(k);
        driveWheels.timeS = clockMs / 1000;
        rig.updateFromTelemetry(t, 0.01, 0.02, k * 2.3, 1 / 60, driveWheels);
      }
      clockMs += 0.05;
      director.drawPlayer(rig, t, null, 1 / 60);
      rows.push({
        drop: all.map((c) => c.tyre!.axleDropM),
        plane: all.map((c) => c.tyre!.road.plane.w),
        hub: all.map((c) => c.steer.position.y),
        steer: fronts.map((c) => c.steer.rotation.y),
        spin: all.map((c) => c.spin.rotation.x),
      });
    }
    const spread = (key: keyof (typeof rows)[number]) =>
      Math.max(...rows[0][key].map((_, i) => Math.max(...rows.map((r) => r[key][i])) - Math.min(...rows.map((r) => r[key][i]))));
    return { director, rig, seen, rows, spread, shot: director.shot, parked: rig.root.position.clone() };
  };

  const twice = run(true);
  const last = twice.seen[twice.seen.length - 1];
  check("the shot is on, the player's car on its place (P1, on the centre line at the pole)", twice.shot && twice.parked.distanceTo(new THREE.Vector3(0, 0, 100)) < 1e-6, twice.parked.toArray().join(", "));
  check("the parked pose gets the telemetry at rest", last.t.speedMs === 0 && last.t.lateralG === 0 && last.t.steering === 0);
  check("and four tyres at rest, seated on the road (not on the physics' hubs)", last.wheels?.tyres?.length === 4 && last.wheels.tyres.every((s) => s.onRoad && s.lateralForceN === 0 && s.verticalDeflectionM === 0) && !last.wheels.hubs);
  check("the front wheels straight", twice.spread("steer") === 0 && twice.rows.every((r) => r.steer.every((a) => a === 0)));
  check(
    "every tyre's squash is the parked car's own, the same every frame (not the cool-down lap's load)",
    twice.spread("drop") < 1e-9,
    `varies by ${(twice.spread("drop") * 1000).toFixed(3)} mm over ${twice.rows.length} frames`
  );
  check(
    "and the road plane it flattens on",
    twice.spread("plane") < 1e-9 && twice.spread("hub") < 1e-9,
    `plane by ${(twice.spread("plane") * 1000).toFixed(3)} mm, hub by ${(twice.spread("hub") * 1000).toFixed(3)} mm`
  );
  // Not checked: with the drive's pose still made, the drawn spin is fed the lap's angle and then 0 each frame, and
  // above ~8 m/s it does not come back to where it was (corner-rig.ts `drawnSpin`). The drive has to leave its pose out
  console.log(`  note  with the drive's own pose still made, the wheels' drawn spin moves by up to ${twice.spread("spin").toFixed(3)} rad between frames of the shot`);

  const once = run(false);
  check("posed by the podium alone (the drive leaving its pose out while `shot` is true): the wheels do not turn", once.shot && once.spread("spin") === 0, `${once.spread("spin")} rad`);
  check("nor move", once.spread("drop") < 1e-9 && once.spread("plane") < 1e-9 && once.spread("hub") < 1e-9 && once.spread("steer") === 0);
  check("the same parked tyres either way", Math.abs(once.rows[5].drop[0] - twice.rows[5].drop[0]) < 1e-9 && Math.abs(once.rows[5].hub[0] - twice.rows[5].hub[0]) < 1e-9);

  performance.now = realNow;
}

console.log(failed ? `\n${failed} check(s) failed, ${passed} passed` : `\n${passed} checks passed`);
process.exit(failed ? 1 : 0);
