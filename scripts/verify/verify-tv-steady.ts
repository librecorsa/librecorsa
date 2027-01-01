/**
 * The replay's trackside TV cameras hold still (src/lib/replay/circuit-cameras.ts, src/lib/render/circuit-tv.ts): on a
 * made-up straight, filmed through long and wide lenses, the operator's hands move the picture by a hair, and the car
 * does not swing to and fro in it; a camera set a player made from the circuit's old cameras loses their bounce, and one
 * whose shake the player set keeps it. And the recording the cameras follow (v4-session-adapter.ts `placedPose`,
 * drive-session.ts): every car at one moment, stamped with it, so uneven frames don't make the car lurch.
 *
 * Run: npx tsx scripts/verify/verify-tv-steady.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { CircuitTv, type TvCar } from "../../src/lib/render/circuit-tv";
import type { CamToolCamera, CamToolDocument } from "../../src/lib/replay/camtool/types";
import { newDocument } from "../../src/lib/replay/camtool/data";
import { withoutOldSway } from "../../src/lib/replay/circuit-cameras";
import { ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import type { BuiltTrackData, TracksideTvCameraDef } from "../../src/lib/track-data";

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

const LENGTH = 4000;
const SPEED = 80;
const samples = Array.from({ length: LENGTH }, (_, x) => ({
  position: new THREE.Vector3(x, 0, 0),
  tangent: new THREE.Vector3(1, 0, 0),
  binormal: new THREE.Vector3(0, 0, 1),
  width: 12,
  optimalSpeedKmh: SPEED * 3.6,
}));
const track = { samples, totalLengthM: LENGTH } as unknown as BuiltTrackData;
const at = (name: string, fromM: number, toM: number, z: number): TracksideTvCameraDef =>
  ({ name, position: [(fromM + toM) / 2, 5, z], minFov: 6, maxFov: 40, inPoint: fromM / LENGTH, outPoint: toM / LENGTH }) as TracksideTvCameraDef;
// Far off through a long lens, and close by
const CAMERAS = [at("Far", 100, 800, -220), at("Near", 800, 1500, -14), at("Middle", 1500, 2200, 90)];

type Place = (t: number, car: TvCar) => void;
const exact: Place = (t, car) => {
  car.position.set(SPEED * t, 0, 0);
  car.velocity.set(SPEED, 0, 0);
};
interface Frame {
  t: number;
  id: number;
  /** The car in the picture, in % of its height */
  x: number;
  y: number;
  fov: number;
  heading: number;
}
/** The cameras' hands: as the plan has them, none, or the old ones */
type Hands = "plan" | "none" | "old";
const HANDS = { none: { camera_shake_strength: 0, camera_offset_shake_strength: 0 }, old: { camera_shake_strength: 0.35, camera_offset_shake_strength: 0.2 } };
function film(place: Place, hands: Hands = "plan"): Frame[] {
  const tv = new CircuitTv(track, CAMERAS);
  tv.setStations([]);
  if (hands !== "plan") for (const camera of tv.document!.pos) Object.assign(camera, HANDS[hands]);
  const view = new THREE.PerspectiveCamera(20, 16 / 9, 0.1, 3000);
  const car: TvCar = { position: new THREE.Vector3(), velocity: new THREE.Vector3(), s: 0 };
  const out: Frame[] = [];
  for (let i = Math.round((60 * 100) / SPEED); i < (60 * 2200) / SPEED; i++) {
    const t = i / 60;
    place(t, car);
    car.s = car.position.x;
    const shot = tv.update(1 / 60, car, t)!;
    view.position.copy(shot.position);
    view.up.copy(shot.up);
    view.lookAt(shot.position.clone().addScaledVector(shot.look, 10));
    view.fov = shot.fovDeg;
    view.updateProjectionMatrix();
    view.updateMatrixWorld(true);
    const p = car.position.clone().setY(0.55).project(view);
    out.push({ t, id: shot.cameraId, x: (p.x * 50 * 16) / 9, y: p.y * 50, fov: shot.fovDeg, heading: Math.atan2(shot.look.x, shot.look.z) });
  }
  return out;
}

console.log("The operator's hands");
{
  const [hands, tripod, old] = [film(exact), film(exact, "none"), film(exact, "old")];
  const fovs = hands.map((f) => f.fov);
  check("long lenses and wide ones are on air", Math.min(...fovs) < 6 && Math.max(...fovs) > 15, `${Math.min(...fovs).toFixed(1)} to ${Math.max(...fovs).toFixed(1)} degrees`);
  const off = hands.map((f, i) => Math.hypot(f.x - tripod[i].x, f.y - tripod[i].y));
  check("they move the car in the picture by under half a percent of its height", Math.max(...off) < 0.5, `at most ${Math.max(...off).toFixed(2)} %`);
  check("but it is a hand, not a tripod", Math.max(...off) > 0.05);
  /** How often the car turns back in the picture, by more than 4 % of its height, in the shot it does so most */
  const turnsBack = (frames: Frame[]) => {
    const turns = new Map<number, number>();
    let [far, way, id] = [0, 0, NaN];
    for (const f of frames) {
      if (f.id !== id) [far, way, id] = [f.x, 0, f.id];
      const back = f.x - far;
      if (way === 0 ? Math.abs(back) > 4 : Math.sign(back) === way) [far, way] = [f.x, way || Math.sign(back)];
      else if (way !== 0 && Math.abs(back) > 4) {
        turns.set(id, (turns.get(id) ?? 0) + 1);
        [far, way] = [f.x, -way];
      }
    }
    return Math.max(0, ...turns.values());
  };
  // (out towards the side as it goes by the camera, and back: once, and a last wave of the lens over it)
  check("the car does not swing to and fro in it", turnsBack(hands) <= 2, `at most ${turnsBack(hands)} turns in a shot`);
  check("with the old hands it did: the check sees it", turnsBack(old) > 8, `${turnsBack(old)}`);
}

console.log("Sets made from the old cameras");
{
  const camera = (shake: number, sway: number, fov: number): CamToolCamera =>
    ({ camera_in: 0, camera_shake_strength: shake, camera_offset_shake_strength: sway, keyframes: [{ keyframe: 0, interpolation: { camera_fov: fov } }, { keyframe: 0.1, interpolation: {} }] }) as unknown as CamToolCamera;
  const doc: CamToolDocument = { ...newDocument(), pos: [camera(0.35, 0.2, 3), camera(0.35, 0.2, 40), camera(0.35, 0.5, 3), camera(0, 0.2, 3)] };
  const [long, wide, swayed, steady] = withoutOldSway(doc).pos;
  check("the bounce is out of a camera nobody set", long.camera_offset_shake_strength === 0 && wide.camera_offset_shake_strength === 0);
  check("a long lens trembles less than a wide one", Math.abs(long.camera_shake_strength! - 0.035) < 1e-9 && wide.camera_shake_strength === 0.35, `${long.camera_shake_strength}, ${wide.camera_shake_strength}`);
  check("the player's own values stay", swayed.camera_shake_strength === 0.35 && swayed.camera_offset_shake_strength === 0.5 && steady.camera_shake_strength === 0 && steady.camera_offset_shake_strength === 0.2);
}

console.log("The recording");
{
  /** A drive recorded 20 times a second at frames of uneven length, each pose `late` (s, given the frame's) before its stamp */
  const recorded = (late: (dt: number) => number): Place => {
    const buffer = new ReplayBuffer({ hz: 20 });
    let seed = 7;
    for (let clock = 0, last = -1; clock < 30; ) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const dt = (seed / 4294967296 < 0.08 ? 2 : 1) / 60;
      clock += dt;
      if (clock - last < 1 / 20) continue;
      last = clock;
      buffer.push(clock, [{ id: "player", x: SPEED * (clock - late(dt)), y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speedKmh: SPEED * 3.6, steer: 0, throttle: 1, brake: 0, gear: 5, rpm: 9000 }]);
    }
    return (t, car) => {
      const c = buffer.frameAt(t)!.cars[0];
      car.position.set(c.x, c.y, c.z);
      buffer.velocityAt(t, "player", car.velocity);
    };
  };
  /** How far the camera's pan is off an even one from frame to frame, in % of the picture's height */
  const lurch = (frames: Frame[]) => {
    const off = frames.slice(1, -1).flatMap((f, i) => (frames[i].id === f.id && frames[i + 2].id === f.id && i > 60 ? [(Math.abs(f.heading - (frames[i].heading + frames[i + 2].heading) / 2) * 180 * 100) / Math.PI / f.fov] : []));
    return off.sort((a, b) => a - b)[Math.floor(off.length * 0.99)];
  };
  const clean = lurch(film(exact));
  const now = lurch(film(recorded(() => 0)));
  const was = lurch(film(recorded((dt) => dt)));
  check("recorded at its own moment, the camera pans as after the car itself", now < clean + 0.05, `${now.toFixed(2)} % a frame, ${clean.toFixed(2)} % after the car itself`);
  check("recorded a frame late it would lurch: the check sees it", was > 3 * now, `${was.toFixed(2)} %`);

  const session = readFileSync(join(__dirname, "../../src/lib/drive-session.ts"), "utf8");
  const has = (line: string) => session.split(line).length === 2;
  check(
    "the game records V4's cars at this frame's time, and stamps them with it",
    has("v4Play.placedPose(replayOwnPos, replayOwnQuat) : NaN;") && has("const aheadS = placedS - v4SimClock.atS;") && has("const recordS = placed ? replayClockS + aheadS : replayClockS;") && has("rp.buffer.push(recordS, pool.cars, pool.count);")
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
