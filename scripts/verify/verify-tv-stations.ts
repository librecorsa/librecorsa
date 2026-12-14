/**
 * Checks where the trackside TV cameras end up once the occlusion pass has run (`TracksideBroadcastDirector
 * .occlusionSteps`, src/lib/render/camera-rig.ts), on a synthetic ring with synthetic scenery, so it runs in a clone
 * without the hosted circuits (verify-tv-occlusion.ts checks the sight-line index itself against three's Raycaster).
 *
 * A station with an open view stays as built. A wall between a station and the track moves it; so does a wall over
 * only part of the stretch it films, and ground over the camera (an embankment it stands inside). A station no
 * placement helps is dropped, and the director cuts between its neighbours. What counts as in the way: drawn meshes,
 * a level-of-detail group's nearest level even while it is hidden, not hidden objects or see-through materials.
 *
 * Run: npx tsx scripts/verify/verify-tv-stations.ts
 */
import * as THREE from "three";
import type { BuiltTrackData } from "../../src/lib/track-data";
import type { TrackSamplePoint } from "../../src/types/f1";
import * as cameraRig from "../../src/lib/render/camera-rig";
import { TracksideBroadcastDirector } from "../../src/lib/render/camera-rig";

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

// A level ring of constant right-hand curvature: every station is built on the inside, 32 m in, 4.5 to 6.5 m up
const R = 640;
const L = 2 * Math.PI * R;
const N = 2000;
const samples = Array.from({ length: N }, (_, i) => {
  const a = (i / N) * 2 * Math.PI;
  const outward = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  return { position: outward.clone().multiplyScalar(R), binormal: outward, curvature: 1 / R } as unknown as TrackSamplePoint;
});
const track = { samples, totalLengthM: L } as unknown as BuiltTrackData;
const STEP_M = 10;

interface Shot {
  s: number;
  index: number;
  cut: boolean;
  radius: number;
  y: number;
  pos: THREE.Vector3;
}

/** One lap of the car, 10 m a frame: the station on air and where its camera is at each place */
function lap(director: TracksideBroadcastDirector): Shot[] {
  director.reset();
  const shots: Shot[] = [];
  const vel = new THREE.Vector3();
  for (let s = 0; s < L; s += STEP_M) {
    const a = (s / L) * 2 * Math.PI;
    vel.set(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(60);
    const out = director.update(1 / 6, new THREE.Vector3(Math.cos(a) * R, 0, Math.sin(a) * R), s, vel, false);
    shots.push({ s, index: out.cameraIndex, cut: out.cut, radius: Math.hypot(out.position.x, out.position.z), y: out.position.y, pos: out.position.clone() });
  }
  return shots;
}

/** Runs the occlusion pass to its end: the count it reports, and how many steps it took */
function occlude(director: TracksideBroadcastDirector, root: THREE.Object3D): { changed: number; steps: number } {
  root.updateMatrixWorld(true);
  let changed = 0;
  let steps = 0;
  for (const m of director.occlusionSteps(root)) {
    changed = m;
    steps++;
  }
  return { changed, steps };
}
const dropped = (d: TracksideBroadcastDirector): number => (d as unknown as { droppedStations?: number }).droppedStations ?? 0;

/** An upright wall along the ring at `radius`, from lap distance `s0` to `s1`, `height` tall from the ground */
function wall(radius: number, s0: number, s1: number, height: number, material: THREE.Material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })): THREE.Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = Math.max(2, Math.ceil((s1 - s0) / 5));
  for (let i = 0; i <= n; i++) {
    const a = ((s0 + ((s1 - s0) * i) / n) / L) * 2 * Math.PI;
    pos.push(Math.cos(a) * radius, 0, Math.sin(a) * radius, Math.cos(a) * radius, height, Math.sin(a) * radius);
    if (i < n) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return new THREE.Mesh(g, material);
}

/** Level ground at height `y` between two radii from `s0` to `s1`, drawn from above only (as terrain is) */
function lid(r0: number, r1: number, s0: number, s1: number, y: number, side: THREE.Side = THREE.FrontSide): THREE.Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = Math.max(2, Math.ceil((s1 - s0) / 5));
  for (let i = 0; i <= n; i++) {
    const a = ((s0 + ((s1 - s0) * i) / n) / L) * 2 * Math.PI;
    pos.push(Math.cos(a) * r0, y, Math.sin(a) * r0, Math.cos(a) * r1, y, Math.sin(a) * r1);
    // Wound to face up (+Y)
    if (i < n) idx.push(2 * i, 2 * i + 2, 2 * i + 1, 2 * i + 1, 2 * i + 2, 2 * i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side }));
}

// The stations as built, and the stretch each films
const built = lap(new TracksideBroadcastDirector(track));
const stations = [...new Set(built.map((b) => b.index))];
const stretch = (k: number) => {
  const own = built.filter((b) => b.index === k).map((b) => b.s);
  return { from: Math.min(...own), to: Math.max(...own), mid: (Math.min(...own) + Math.max(...own)) / 2 };
};
/** A station in the middle of the lap (its stretch does not wrap round the line) */
const K = stations[Math.floor(stations.length / 2)];
const own = stretch(K);
const sameAsBuilt = (shots: Shot[], except: number[] = []) =>
  shots.every((sh, i) => except.includes(built[i].index) || (sh.index === built[i].index && sh.pos.distanceTo(built[i].pos) < 1e-9));
const at = (shots: Shot[], k: number) => shots.filter((sh, i) => built[i].index === k);

console.log("The stations as built");
check("the lap is filmed by 14 to 20 stations, from the inside of the ring", stations.length >= 14 && stations.length <= 20 && built.every((b) => b.radius < R - 20), `${stations.length} stations`);

console.log("An open view");
{
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  // Scenery that hides nothing: a wall behind the cameras and one far outside the ring
  root.add(wall(R - 60, 0, L, 30), wall(R + 80, 0, L, 30));
  const run = occlude(d, root);
  check("no station moved or dropped", run.changed === 0 && dropped(d) === 0, `${run.changed} changed`);
  check("every camera where it was built", sameAsBuilt(lap(d)));
}

console.log("A wall between one station and the track");
{
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  root.add(wall(R - 26, own.from - 40, own.to + 40, 40));
  const run = occlude(d, root);
  const after = lap(d);
  const moved = at(after, K);
  check("the station is moved, not dropped", run.changed >= 1 && dropped(d) === 0 && moved.every((sh) => sh.index === K), `${run.changed} changed`);
  check("to the other side of the wall or over it", moved.every((sh) => sh.radius > R - 26 || sh.y > 40), `radius ${moved[0]?.radius.toFixed(1)} m, ${moved[0]?.y.toFixed(1)} m up`);
  const far = stations.filter((k) => Math.abs(stretch(k).mid - own.mid) > 3 * (own.to - own.from));
  check("stations away from the wall stay as built", far.length > 5 && far.every((k) => at(after, k).every((sh, i) => sh.pos.distanceTo(at(built, k)[i].pos) < 1e-9)), `${far.length} stations`);
}

console.log("A wall over the end of the stretch only");
{
  // The last third of the station's stretch is behind a wall: its middle, which a nearest-point test looks at, is open
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  const third = (own.to - own.from) / 3;
  root.add(wall(R - 12, own.to - third, own.to + 10, 40));
  const run = occlude(d, root);
  const moved = at(lap(d), K);
  check("the station is moved to see the whole stretch", run.changed >= 1 && moved.some((sh, i) => sh.pos.distanceTo(at(built, K)[i].pos) > 1), `${run.changed} changed`);
  check("and ends up past the wall (outside it, or over it)", moved.every((sh) => sh.index === K && (sh.radius > R - 12 || sh.y > 40)), `radius ${moved[0]?.radius.toFixed(1)} m, ${moved[0]?.y.toFixed(1)} m up`);
}

console.log("A camera inside an embankment");
{
  // Ground 10 m up over the inside of the ring, drawn from above: from under it the faces are culled, so every sight
  // line to the track reads as clear
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  root.add(lid(R - 60, R - 8, own.from - 40, own.to + 40, 10));
  const run = occlude(d, root);
  const moved = at(lap(d), K);
  check("a station under the ground is moved", run.changed >= 1 && moved.every((sh) => sh.index === K), `${run.changed} changed`);
  check("out from under it (off the bank, or over it)", moved.every((sh) => sh.radius > R - 8 || sh.radius < R - 60 || sh.y > 10), `radius ${moved[0]?.radius.toFixed(1)} m, ${moved[0]?.y.toFixed(1)} m up`);
}

console.log("A canopy over a camera");
{
  // The same sheet seen from both sides (leaf cards, an awning): the camera under it is in the open
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  root.add(lid(R - 60, R - 8, own.from - 40, own.to + 40, 10, THREE.DoubleSide));
  const run = occlude(d, root);
  check("a two-sided sheet overhead is not the ground: the station stays as built", run.changed === 0 && sameAsBuilt(lap(d)), `${run.changed} changed`);
}

console.log("A station nothing helps");
{
  // Walls 60 m tall close on both sides of the road along the station's stretch: no camera sees over or round them
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  root.add(wall(R - 5, own.from - 150, own.to + 150, 60), wall(R + 5, own.from - 150, own.to + 150, 60));
  occlude(d, root);
  const after = lap(d);
  check("it is dropped", dropped(d) >= 1 && !after.some((sh) => sh.index === K), `${dropped(d)} dropped`);
  const there = at(after, K);
  const neighbours = new Set(there.map((sh) => sh.index));
  check("its stretch goes to its neighbours", there.length > 0 && [...neighbours].every((k) => stations.includes(k) && k !== K), [...neighbours].join(", "));
  check("with a cut where they hand over, as between any two stations", after.every((sh, i) => sh.cut === (i === 0 || sh.index !== after[i - 1].index)), `${after.filter((sh) => sh.cut).length} cuts`);
  const open = stations.filter((k) => Math.abs(stretch(k).mid - own.mid) > 4 * (own.to - own.from));
  check("open stations elsewhere stay as built", open.length > 3 && open.every((k) => at(after, k).every((sh, i) => sh.index === k && sh.pos.distanceTo(at(built, k)[i].pos) < 1e-9)), `${open.length} stations`);

  // Dropped while on air: the next frame cuts to a neighbour
  const live = new TracksideBroadcastDirector(track);
  const a = (own.mid / L) * 2 * Math.PI;
  const carPos = new THREE.Vector3(Math.cos(a) * R, 0, Math.sin(a) * R);
  const vel = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(60);
  const before = live.update(1 / 60, carPos, own.mid, vel, false).cameraIndex;
  occlude(live, root);
  const next = live.update(1 / 60, carPos.clone().addScaledVector(vel, 1 / 60), own.mid + 1, vel, false);
  check("dropped while it is on air: the next frame cuts to a neighbour", before === K && next.cameraIndex !== K && next.cut, `${before} -> ${next.cameraIndex}`);

  const all = new TracksideBroadcastDirector(track);
  const boxed = new THREE.Group();
  boxed.add(wall(R - 5, 0, L, 60), wall(R + 5, 0, L, 60));
  occlude(all, boxed);
  const shots = lap(all);
  check("walled in all round: one station is kept, so the view always has a camera", dropped(all) === stations.length - 1 && new Set(shots.map((sh) => sh.index)).size === 1, `${dropped(all)} of ${stations.length} dropped`);
}

console.log("What counts as in the way");
{
  const block = () => wall(R - 26, own.from - 40, own.to + 40, 40);
  const unchanged = (root: THREE.Object3D) => {
    const d = new TracksideBroadcastDirector(track);
    return occlude(d, root).changed === 0 && sameAsBuilt(lap(d));
  };
  const hidden = new THREE.Group();
  hidden.add(block());
  hidden.children[0].visible = false;
  check("a hidden object is not", unchanged(hidden));
  const collider = new THREE.Group();
  collider.add(wall(R - 26, own.from - 40, own.to + 40, 40, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, visible: false })));
  check("nor a mesh whose material is not drawn (a collider)", unchanged(collider));
  const glass = new THREE.Group();
  glass.add(wall(R - 26, own.from - 40, own.to + 40, 40, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.1 })));
  check("nor one all but clear (glass)", unchanged(glass));
  const fence = new THREE.Group();
  fence.add(wall(R - 26, own.from - 40, own.to + 40, 40, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 })));
  check("an alpha-tested mesh is (a fence, a hoarding, leaf cards)", !unchanged(fence));

  // A forest tile as scenery-instances.ts leaves it far from the camera: the near level hidden, the far one shown
  const forest = new THREE.Group();
  const lod = new THREE.LOD();
  const near = block();
  near.visible = false;
  lod.addLevel(near, 0);
  lod.addLevel(new THREE.Object3D(), 200);
  forest.add(lod);
  check("a level-of-detail group's nearest level is, even while a further one is shown", !unchanged(forest));
  const occluders = (cameraRig as unknown as { sightLineOccluders?: (root: THREE.Object3D) => THREE.Object3D[] }).sightLineOccluders;
  const drifting = block();
  drifting.geometry.setAttribute("_drift", new THREE.Float32BufferAttribute(new Float32Array(drifting.geometry.attributes.position.count), 1));
  const mixed = new THREE.Group();
  mixed.add(drifting, block(), lod);
  check("the list: the plain mesh and the group's near level, not the drifting object", !!occluders && occluders(mixed).length === 2 && occluders(mixed).includes(near) && !occluders(mixed).includes(drifting));
}

console.log("The cost");
{
  const d = new TracksideBroadcastDirector(track);
  const root = new THREE.Group();
  root.add(wall(R - 5, 0, L, 60), wall(R + 5, 0, L, 60));
  const t0 = performance.now();
  const run = occlude(d, root);
  const ms = performance.now() - t0;
  // The worst case: every placement of every station tried. One sight line a step, for the idle slices
  check("walled in all round, the whole pass is a few thousand sight lines", run.steps < 12000 && ms < 3000, `${run.steps} steps, ${ms.toFixed(0)} ms`);
}

console.log(failed ? `\n${failed} check(s) failed, ${passed} passed` : `\n${passed} checks passed`);
process.exit(failed ? 1 : 0);
