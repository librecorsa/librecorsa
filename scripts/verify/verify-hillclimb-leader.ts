/**
 * The leader's spot of a shootout: the player's car parked on the road past the finish with its driver standing clear
 * of it, both in the picture whatever the screen's shape, and a driver whose joints hold together in every bearing.
 *
 *   npx tsx scripts/verify/verify-hillclimb-leader.ts
 */
import * as THREE from "three";
import { LeaderSpot, leaderCameraAt, leaderPlace } from "../../src/lib/render/leader-spot";
import { StandingDriver, type DriverMood } from "../../src/lib/render/standing-driver";
import type { BuiltTrackData } from "../../src/lib/track-data";
import type { TrackSamplePoint } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

/** A straight road up a 6 % hill, heading `yaw`, `width` m wide */
const hill = (width: number, yaw: number, road = { startS: 2540, finishS: 1888, endS: 2138 }) => {
  const dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const tangent = dir.clone().setY(0.06).normalize();
  const binormal = new THREE.Vector3(-dir.z, 0, dir.x);
  const at = (s: number) => ({ s, position: dir.clone().multiplyScalar(s).setY(s * 0.06), tangent, binormal, normal: tangent.clone().cross(binormal).negate(), width }) as unknown as TrackSamplePoint;
  return { totalLengthM: 2600, getSampleAtDistance: at, spawnGrid: [], pointToPoint: road } as unknown as Pick<BuiltTrackData, "totalLengthM" | "getSampleAtDistance" | "spawnGrid" | "pointToPoint">;
};

// ── Where it is ────────────────────────────────────────────────────────────────────────────────────────────────────
let onRoad = true;
let clear = Infinity;
let framed = true;
let worst = "";
for (const width of [4.6, 6, 9, 14]) {
  for (const yaw of [0, 1.1, -2.4]) {
    const track = hill(width, yaw);
    const place = leaderPlace(track, null)!;
    const dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const along = (p: THREE.Vector3) => p.x * dir.x + p.z * dir.z;
    const across = (p: THREE.Vector3) => p.x * dir.z - p.z * dir.x;
    if (!(along(place.car.position) > 1888 && along(place.driver) < 2138 - 10) || Math.abs(across(place.car.position)) > width / 2 || Math.abs(across(place.driver)) > width / 2) onRoad = false;
    // The driver from the car's side: a car 2.1 m wide
    const local = place.driver.clone().sub(place.car.position).applyQuaternion(place.car.quaternion.clone().invert());
    clear = Math.min(clear, Math.abs(local.x) - 1.05);
    for (const aspect of [16 / 9, 2.16, 4 / 3, 0.6]) {
      for (const t of [0, 5]) {
        const camera = new THREE.PerspectiveCamera(30, aspect, 0.1, 100);
        const look = new THREE.Vector3();
        leaderCameraAt(place, t, aspect, camera.position, look);
        camera.lookAt(look);
        camera.updateMatrixWorld();
        const seen = (p: THREE.Vector3) => p.clone().project(camera);
        const head = seen(place.driver.clone().setY(place.driver.y + 1.85));
        const arms = seen(place.driver.clone().setY(place.driver.y + 2.25));
        const car = seen(place.car.position);
        if (Math.abs(head.x) > 0.9 || head.y > 0.9 || arms.y > 1.02 || Math.abs(car.x) > 0.95 || Math.abs(car.y) > 0.95 || car.z > 1) {
          framed = false;
          worst = `width ${width}, aspect ${aspect.toFixed(2)}, ${t} s: head ${head.x.toFixed(2)} ${head.y.toFixed(2)}, hands ${arms.y.toFixed(2)}, car ${car.x.toFixed(2)} ${car.y.toFixed(2)}`;
        }
      }
    }
  }
}
check("the car and its driver stand on the road past the finish", onRoad);
check("the driver stands beside the car, not in it", clear > 0.25, `${clear.toFixed(2)} m clear`);
check("driver, raised arms and car are in the picture on every screen", framed, worst);
check("a short run-off still has room for them", leaderPlace(hill(7, 0, { startS: 2540, finishS: 1888, endS: 1930 }), null)!.car.position.z < 1920);
check("a circuit has no such place", leaderPlace({ ...hill(7, 0), pointToPoint: undefined }, null) === null);

// ── The driver ─────────────────────────────────────────────────────────────────────────────────────────────────────
const driver = new StandingDriver();
const mesh = driver.group.getObjectByName("LC_StandingDriver") as THREE.Mesh;
const position = mesh.geometry.getAttribute("position");
const index = mesh.geometry.getIndex()!;
const edge = (k: number, a = new THREE.Vector3(), b = new THREE.Vector3()) =>
  a.fromBufferAttribute(position, index.getX(k)).distanceTo(b.fromBufferAttribute(position, index.getX(k - (k % 3) + ((k + 1) % 3))));
const stood = Array.from({ length: index.count }, (_, k) => edge(k));
check("it wears what a driver does: a body of a few hundred corners", position.count > 200 && position.count < 1400, position.count);
let finite = true;
let stretch = 0;
let quick = 0;
const tops: Record<string, number> = {};
for (const mood of ["waits", "holds", "waits", "falls", "waits", "wins"] as DriverMood[]) {
  driver.pose(mood);
  let top = 0;
  let was: Float32Array | null = null;
  for (let t = 0; t < 5; t += 1 / 60) {
    driver.update(1 / 60);
    let low = Infinity;
    for (let i = 0; i < position.count; i++) {
      const y = position.getY(i);
      if (!Number.isFinite(position.getX(i) + y + position.getZ(i))) finite = false;
      top = Math.max(top, y);
      low = Math.min(low, y);
      if (was) quick = Math.max(quick, Math.hypot(position.getX(i) - was[i * 3], y - was[i * 3 + 1], position.getZ(i) - was[i * 3 + 2]));
    }
    if (low < -0.06 || low > 0.2) finite = false;
    was = (position.array as Float32Array).slice();
    for (let k = 0; k < index.count; k += 7) stretch = Math.max(stretch, edge(k) - stood[k]);
  }
  tops[mood] = Math.max(tops[mood] ?? 0, top);
}
check("every corner stays with the body, the feet by the ground", finite);
check("no joint pulls the suit apart", stretch < 0.2, `${(stretch * 100).toFixed(0)} cm at most`);
check("it moves as a person does, never in a jump", quick < 0.16, `${(quick * 60).toFixed(1)} m/s at most`);
check("the arms go up for a lead kept and for the win, and not for one lost", tops.holds > 1.9 && tops.wins > 1.9 && tops.falls < 1.75 && tops.waits < 1.75, Object.entries(tops).map(([k, y]) => `${k} ${y.toFixed(2)} m`).join(", "));
const helmet = driver.group.children.find((c) => c !== mesh)!;
check("the helmet sits on the shoulders", helmet.position.y > 1.6 && helmet.position.y < 1.9 && Math.hypot(helmet.position.x, helmet.position.z) < 0.2, helmet.position.toArray().map((x) => x.toFixed(2)).join(" "));
driver.dispose();

// ── When it is on ──────────────────────────────────────────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
const spot = new LeaderSpot(hill(7, 0.4));
const colours = { primary: "#ff0000", secondary: "#000000", accent: "#ffffff" };
const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
check("nothing is there until it is asked for", !spot.update(true, scene, 0.016, null, colours) && scene.children.length === 0 && !spot.placeCamera(camera, false));
spot.show("waits");
check("it waits for the hill to be up", !spot.update(false, scene, 0.016, null, colours) && spot.update(true, scene, 0.016, null, colours) && spot.placeCamera(camera, false) && camera.fov === 30);
spot.show(null);
spot.update(true, scene, 0.016, null, colours);
check("and leaves the road as it was", !spot.on && spot.focus === null && scene.children.every((c) => !c.visible));
spot.dispose();
check("its driver goes with it", scene.children.length === 0);

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll hill climb leader's spot checks passed");
