/**
 * The AI field's instance buffers across the renders of one frame (src/lib/render/opponent-instanced-pool.ts).
 *
 * A frame draws the scene several times over (the view and its see-through pass, the two mirrors, a face of the
 * reflection probe, each screen of three), and every one of those renders used to pack all of this frame's cars into
 * the pool's instance buffers again and mark every buffer for upload. A render now keeps what the render before it in
 * the same frame wrote when its cars and their far-level handover come out exactly the same, and writes as before
 * when they don't.
 *
 * What is checked: renders of one frame that draw the same cars keep the buffers and bump no version; a render that
 * sees other cars, finds a car at another point of its handover, runs with another `all`, or belongs to another frame
 * writes again; what a kept render leaves in the buffers is float-for-float what a render that writes would have put
 * there (counts, matrices, per-instance values, instance colours, bounding spheres); and nothing of a frame, a car
 * that left the field or a disposed pool is kept into the next.
 *
 *   node scripts/verify/run-verify.mjs car-pool-passes
 */
import * as THREE from "three";
import { OpponentCarPool, type PoolCarValues } from "../../src/lib/render/opponent-instanced-pool";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

// --- A field of cars ------------------------------------------------------------------------------------------------

/** Parts per car: each its own geometry and material, shared by every car, so one bucket holds that part of the field */
const PART_GEOMETRIES = [
  new THREE.BoxGeometry(4.2, 1.1, 1.8),
  new THREE.BoxGeometry(1.6, 0.5, 0.4),
  new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12),
  new THREE.CylinderGeometry(0.33, 0.33, 0.25, 12),
  new THREE.SphereGeometry(0.3, 8, 6),
  new THREE.BoxGeometry(0.4, 0.2, 0.1),
];
const PART_MATERIALS = PART_GEOMETRIES.map(() => new THREE.MeshStandardMaterial());
const PARTS = PART_GEOMETRIES.length;
/** Where the field stands: four cars down the road ahead and four behind, so a camera sees half of it */
const PLACES = [-20, -45.25, -80, -160, 20, 45.25, 80, 160];

interface Car {
  root: THREE.Object3D;
  z: number;
}

interface Field {
  scene: THREE.Scene;
  cars: Car[];
  pool: OpponentCarPool;
}

const VALUES: PoolCarValues = { grime: new THREE.Vector4(0.3, 0, 0.1, 0.4), plane: new THREE.Vector4(0, 1, 0, 0.02), lamp: null };

/**
 * A far level that is ready without a bake. The real one (car-far-lod.ts) simplifies the car's mesh in a worker,
 * which a Node run has none of, so no car would ever reach its handover here and the levels could not be checked
 */
function readyFarLevel(): unknown {
  return {
    ready: true,
    failed: false,
    size: 4.5,
    geometry: new THREE.BoxGeometry(4.2, 1.1, 1.8),
    material: new THREE.MeshStandardMaterial(),
    tick: () => {},
    rowOf: () => 0,
    release: () => {},
  };
}

/**
 * A field of its own with a pool over it, the cars' far level ready and their handover set as the game sets it.
 * Each check builds one: a pool takes the rig's meshes out of every camera while it draws them, so two pools over
 * one field would see the other's hidden parts
 */
function makeField(): Field {
  const scene = new THREE.Scene();
  const cars = PLACES.map((z, i) => {
    const root = new THREE.Group();
    root.name = `car@${z}`;
    for (let p = 0; p < PARTS; p++) {
      const mesh = new THREE.Mesh(PART_GEOMETRIES[p], PART_MATERIALS[p]);
      mesh.position.set((p % 3) - 1, 0.3 * p, 0.4 * p);
      mesh.rotation.set(0.1 * p, 0.2 * p, 0.3 * p);
      root.add(mesh);
    }
    root.position.set(((i % 3) - 1) * 2.5, 0, z);
    root.rotation.y = z * 0.01;
    scene.add(root);
    return { root, z };
  });
  const pool = new OpponentCarPool();
  scene.add(pool.group);
  const field: Field = { scene, cars, pool };
  // Read once with the handover off, so no car starts a bake, and given a ready far level instead
  pool.setFarPixels(0, 0);
  frame(field);
  const parts = (pool as unknown as { cars: WeakMap<THREE.Object3D, { far: unknown }> }).cars;
  const model = readyFarLevel();
  for (const car of cars) {
    const entry = parts.get(car.root);
    if (!entry) throw new Error(`the pool never read ${car.root.name}`);
    entry.far = model;
  }
  pool.setFarPixels(72, 52);
  return field;
}

/** One frame's cars, as the visual-fx manager reads them before the frame's first render */
function frame(field: Field, cars: readonly Car[] = field.cars, nowMs = 0): void {
  field.scene.updateMatrixWorld(true);
  field.pool.begin();
  for (const car of cars) field.pool.add(car.root, VALUES, nowMs);
}

// --- Cameras --------------------------------------------------------------------------------------------------------

/** A camera looking down the road or back up it from the driver's eye, as the view, a mirror or a reflection face has it */
function camera(dir: -1 | 1, fov = 60, far = 500): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, far);
  cam.position.set(0, 1, 0);
  cam.lookAt(0, 1, dir * 100);
  cam.updateMatrixWorld(true);
  return cam;
}

const view = camera(-1);
const mirror = camera(1);
const shortSighted = camera(-1, 60, 60);

// --- What a render leaves in the buffers --------------------------------------------------------------------------

interface BucketSnap {
  id: string;
  count: number;
  visible: boolean;
  matrix: number[];
  color: number[] | null;
  data: number[];
  sphere: number[];
  /** instanceMatrix, instanceColor and the interleaved per-instance buffer: a version that moved is an upload */
  versions: number[];
}

/** Every instanced draw the pool holds and the instances in it (the live ones: what is past `count` is never drawn) */
function snapshot(pool: OpponentCarPool): BucketSnap[] {
  return pool.group.children.map((child) => {
    const mesh = child as THREE.InstancedMesh;
    const grime = mesh.geometry.getAttribute("aLcGrime") as THREE.InterleavedBufferAttribute;
    const buffer = grime.data;
    const n = mesh.count;
    const sphere = mesh.boundingSphere;
    return {
      id: mesh.uuid,
      count: n,
      visible: mesh.visible,
      matrix: Array.from((mesh.instanceMatrix.array as Float32Array).subarray(0, n * 16)),
      color: mesh.instanceColor ? Array.from((mesh.instanceColor.array as Float32Array).subarray(0, n * 3)) : null,
      data: Array.from((buffer.array as Float32Array).subarray(0, n * buffer.stride)),
      sphere: sphere ? [sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius] : [],
      versions: [mesh.instanceMatrix.version, mesh.instanceColor?.version ?? -1, buffer.version],
    };
  });
}

/**
 * What the GPU would draw from a snapshot: every instance of every draw that is shown, by draw, and nothing of the
 * upload versions. A bucket holding no instances draws nothing, so one a render never reached reads the same as one
 * that does not exist yet
 */
const drawn = (snaps: readonly BucketSnap[]) =>
  snaps
    .filter((s) => s.visible && s.count > 0)
    .map((s) => JSON.stringify([s.id, s.count, s.matrix, s.color, s.data, s.sphere]))
    .sort()
    .join("|");

/** Buffers marked for upload between two snapshots (three uploads an attribute whose version moved) */
function uploads(before: readonly BucketSnap[], after: readonly BucketSnap[]): number {
  const was = new Map(before.map((s) => [s.id, s.versions]));
  let n = 0;
  for (const now of after) {
    const then = was.get(now.id);
    if (!then) {
      n += now.versions.filter((v) => v > 0).length;
      continue;
    }
    for (let k = 0; k < now.versions.length; k++) if (now.versions[k] !== then[k]) n++;
  }
  return n;
}

/** Instances the pool holds: one push of a matrix and its own values each, which is what a render that writes packs */
const instances = (snaps: readonly BucketSnap[]) => snaps.reduce((sum, s) => sum + s.count, 0);
/** Instanced draws the pool would make */
const draws = (snaps: readonly BucketSnap[]) => snaps.filter((s) => s.count > 0 && s.visible).length;

// --- Renders of one frame that draw the same cars -------------------------------------------------------------------

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const first = snapshot(pool);
  const wrote = { ...pool.fills };
  pool.draw(view, false, 720);
  const second = snapshot(pool);
  pool.draw(view, false, 720);
  const third = snapshot(pool);
  check("the same render three times over writes the buffers once", pool.fills.written === wrote.written && pool.fills.kept === wrote.kept + 2, `${instances(first)} instances in ${draws(first)} draws`);
  check("the two renders that kept them marked nothing for upload", uploads(first, second) === 0 && uploads(second, third) === 0);
  check("and left the buffers drawing exactly what the first render put there", drawn(first) === drawn(second) && drawn(second) === drawn(third));
}

// --- A render that sees other cars ------------------------------------------------------------------------------------

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const ahead = snapshot(pool);
  const wrote = pool.fills.written;
  pool.draw(mirror, false, 256);
  const behind = snapshot(pool);
  check("a mirror that sees the other half of the field writes again", pool.fills.written === wrote + 1);
  check("the view's cars and the mirror's are not the same instances", drawn(ahead) !== drawn(behind), `${instances(ahead)} instances, then ${instances(behind)}`);
  check("the mirror's render marked its buffers for upload", uploads(ahead, behind) > 0, `${uploads(ahead, behind)} buffers`);
  const again = pool.fills.written;
  pool.draw(view, false, 720);
  pool.draw(view, false, 720);
  check("and the view after it packs its own cars again, not the fill before last", pool.fills.written === again + 1 && drawn(snapshot(pool)) === drawn(ahead));
}

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const whole = snapshot(pool);
  const wrote = pool.fills.written;
  // The same way down the road, a mirror's reach: the cars past it fall out of view
  pool.draw(shortSighted, false, 720);
  const near = snapshot(pool);
  check("a render whose far plane drops the distant cars writes again", pool.fills.written === wrote + 1 && instances(near) < instances(whole), `${instances(whole)} instances, then ${instances(near)}`);
}

// --- A render that finds a car at another point of its handover --------------------------------------------------------

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const big = snapshot(pool);
  const wrote = pool.fills.written;
  // The same cars on a mirror's small target: each is short enough there to be wholly on its far level
  pool.draw(view, false, 128);
  const small = snapshot(pool);
  check("the same cars on a smaller target hand over to their far level", pool.fills.written === wrote + 1 && drawn(big) !== drawn(small));
  check("where their parts are no longer drawn", draws(small) < draws(big), `${draws(big)} draws, then ${draws(small)}`);
  const wroteAgain = pool.fills.written;
  pool.draw(view, false, 320);
  const mid = snapshot(pool);
  check("a target between the two, where they dither in, writes again", pool.fills.written === wroteAgain + 1 && drawn(mid) !== drawn(big) && drawn(mid) !== drawn(small));
  pool.draw(view, false, 320);
  check("while that same target twice over keeps them", pool.fills.written === wroteAgain + 1 && drawn(snapshot(pool)) === drawn(mid) && uploads(mid, snapshot(pool)) === 0);
}

// --- The frame and the render's own options -----------------------------------------------------------------------------

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const wrote = pool.fills.written;
  pool.draw(view, false, 720);
  check("a second render of the same frame keeps the buffers", pool.fills.written === wrote);
  for (const car of field.cars) car.root.position.z += 0.4;
  frame(field);
  pool.draw(view, false, 720);
  check("the frame after it, with the cars moved on, writes them again", pool.fills.written === wrote + 1);
  const moved = snapshot(pool);
  for (const car of field.cars) car.root.position.z -= 0.4;
  frame(field);
  pool.draw(view, false, 720);
  check("and the cars back where they were are not the moved frame's instances", drawn(snapshot(pool)) !== drawn(moved));
  // `all` is the warm-up's option: every car, seen or not, and its far level with its parts
  const before = pool.fills.written;
  pool.draw(view, true, 720);
  const everything = snapshot(pool);
  check("a render with the warm-up's `all` packs its own instances", pool.fills.written === before + 1 && instances(everything) > instances(moved), `${instances(moved)} instances, then ${instances(everything)}`);
  pool.draw(view, true, 720);
  check("the same again keeps them", pool.fills.written === before + 1 && drawn(snapshot(pool)) === drawn(everything));
  pool.draw(view, false, 720);
  check("and dropping `all` writes again", pool.fills.written === before + 2);
}

// --- Nothing kept across a car leaving, or a teardown ---------------------------------------------------------------

{
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 720);
  const full = snapshot(pool);
  const wrote = pool.fills.written;
  // A car the field no longer holds (Max visible cars hid it, or it left the race): it was the nearest, on its parts
  const gone = field.cars[0];
  const rest = field.cars.filter((c) => c !== gone);
  pool.release(gone.root);
  frame(field, rest);
  pool.draw(view, false, 720);
  const fewer = snapshot(pool);
  check("a car that left the field is not drawn by the frame after it", pool.fills.written === wrote + 1 && instances(fewer) === instances(full) - PARTS, `${instances(full)} instances, then ${instances(fewer)}`);
  pool.forget(gone.root);
  frame(field, rest);
  pool.draw(view, false, 720);
  check("and a forgotten car's instances never come back", instances(snapshot(pool)) === instances(fewer));
  pool.dispose();
  check("a disposed pool holds no draws", pool.group.children.length === 0);
}

// --- A draw made part-way through a render ------------------------------------------------------------------------

{
  // A far level's instanced draw is made by the first render that puts a car on it, after that render has already
  // emptied the draws it found: its reach has to come out as the next render's, which finds it there
  const field = makeField();
  const pool = field.pool;
  frame(field);
  pool.draw(view, false, 128);
  const made = snapshot(pool);
  frame(field);
  pool.draw(view, false, 128);
  check("a far level's draw reaches as far the render that makes it as the next", drawn(made) === drawn(snapshot(pool)), `${instances(made)} instances in ${draws(made)} draws`);
}

// --- Zero drift against a pool that writes on every render ------------------------------------------------------------

{
  // One frame's renders as a cockpit frame makes them
  const passes: { what: string; camera: THREE.PerspectiveCamera; height: number }[] = [
    { what: "a reflection face", camera: camera(-1, 90, 350), height: 256 },
    { what: "the virtual mirror", camera: mirror, height: 256 },
    { what: "the wing mirrors", camera: mirror, height: 128 },
    { what: "the view", camera: view, height: 720 },
    { what: "the view's see-through pass", camera: view, height: 720 },
    { what: "a screen of three", camera: camera(-1, 48, 500), height: 720 },
    { what: "the centre screen", camera: view, height: 720 },
  ];
  const field = makeField();
  const pool = field.pool;

  // Each render on a frame of its own: every one of them writes, as the pool did before
  const apart: BucketSnap[][] = [];
  let packedApart = 0;
  let markedApart = 0;
  for (const pass of passes) {
    const before = snapshot(pool);
    frame(field);
    pool.draw(pass.camera, false, pass.height);
    const after = snapshot(pool);
    packedApart += instances(after);
    markedApart += uploads(before, after);
    apart.push(after);
  }
  const wroteApart = pool.fills.written;

  // The same renders in one frame
  frame(field);
  const together: BucketSnap[][] = [];
  let packedTogether = 0;
  let markedTogether = 0;
  let keptAndMarked = 0;
  let last = snapshot(pool);
  const wroteBefore = pool.fills.written;
  for (const pass of passes) {
    const wrote = pool.fills.written;
    pool.draw(pass.camera, false, pass.height);
    const now = snapshot(pool);
    const marked = uploads(last, now);
    if (pool.fills.written > wrote) packedTogether += instances(now);
    else if (marked > 0) keptAndMarked++;
    markedTogether += marked;
    together.push(now);
    last = now;
  }
  const wroteTogether = pool.fills.written - wroteBefore;

  let drift = "";
  for (let i = 0; i < passes.length; i++) if (drawn(apart[i]) !== drawn(together[i])) drift += `${drift ? ", " : ""}${passes[i].what}`;
  check("every render of one frame draws what a render that writes would", drift === "", drift ? `drifted: ${drift}` : `${passes.length} renders`);
  check("no render that kept the buffers marked one for upload", keptAndMarked === 0);
  check(
    "a frame's renders pack fewer instances and mark fewer buffers",
    packedTogether < packedApart && markedTogether < markedApart && wroteTogether < wroteApart,
    `${wroteTogether} of ${passes.length} renders wrote: ${packedTogether} instances and ${markedTogether} buffers, against ${packedApart} and ${markedApart}`
  );
  pool.dispose();
}

console.log(failures.length === 0 ? `\nAll checks passed.` : `\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
process.exit(failures.length === 0 ? 0 : 1);
