/**
 * What a circuit keeps in memory once it is loaded (iPhones closed the page on Las Vegas, #633).
 *
 *   npx tsx scripts/verify/verify-circuit-memory.ts [--tracks a,b]
 *
 * - The TV cameras' sight lines read the circuit's triangles in place (segment-occluder.ts `inPlace`): every answer the
 *   copied index gives, holes in textures and the nearest face included, for a fraction of its memory.
 * - A circuit's file goes once it is loaded (gltf-loader.ts `letGoOfModelFile`), and a download that has settled holds
 *   nothing until its worker stops (loading/downloads.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createGltfLoader, letGoOfModelFile } from "../../src/lib/render/gltf-loader";
import { SegmentOccluder, type Cutout, type Holed, type NearestHit } from "../../src/lib/render/segment-occluder";
import { getActiveTrackData, setActiveTrack, type BuiltTrackData } from "../../src/lib/track-data";
import { loadGlbGeometry } from "../lib/glb-geometry";
import { missingCircuitFile, noteSkip } from "../lib/hosted-files";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const SIDES = [THREE.FrontSide, THREE.DoubleSide, THREE.BackSide] as const;

/** Leaves: a chequered cut-out, on every fourth material */
const leaves: Cutout = {
  alpha: Uint8Array.from({ length: 64 * 64 }, (_, i) => (((i >> 3) ^ (i >> 9)) & 1 ? 255 : 20)),
  size: 64,
  cutoff: 128,
  channel: 0,
  wrapS: THREE.RepeatWrapping,
  wrapT: THREE.MirroredRepeatWrapping,
};

/** Positions as a compressed circuit has them: 16-bit, normalized, on their own or four numbers to a corner */
function quantize(g: THREE.BufferGeometry, interleaved: boolean): void {
  const pos = g.getAttribute("position");
  g.scale(0.05, 0.05, 0.05);
  const stride = interleaved ? 4 : 3;
  const data = new Int16Array(pos.count * stride);
  for (let i = 0; i < pos.count; i++) [pos.getX(i), pos.getY(i), pos.getZ(i)].forEach((x, k) => (data[i * stride + k] = Math.round(x * 32767)));
  g.setAttribute("position", interleaved ? new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 4), 3, 0, true) : new THREE.BufferAttribute(data, 3, true));
}

function compare(name: string, root: THREE.Object3D, lines: readonly [THREE.Vector3, THREE.Vector3, number][]): void {
  root.updateMatrixWorld(true);
  const meshes: THREE.Object3D[] = [];
  root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o);
  });
  const cutoutOf = (m: THREE.Material) => (m.name === "leaves" ? leaves : null);
  const accept = (m: THREE.Material) => m.name !== "glass";
  const build = (inPlace: boolean) => {
    const occ = new SegmentOccluder(inPlace);
    const t0 = performance.now();
    for (const _ of occ.build(meshes, accept, cutoutOf)) void _;
    return { occ, ms: performance.now() - t0 };
  };
  const copied = build(false);
  const placed = build(true);
  let differ = 0;
  let blocked = 0;
  let through = 0;
  const time = [0, 0];
  const near: NearestHit[] = [0, 1].map(() => ({ normal: new THREE.Vector3(), back: false, culled: false }));
  for (const [from, dir, far] of lines) {
    for (const holed of ["holes", "solid", "wire"] as Holed[]) {
      const [a, b] = [copied.occ, placed.occ].map((occ, k) => {
        const t0 = performance.now();
        const hit = occ.blocked(from, dir, far, holed);
        time[k] += performance.now() - t0;
        return { hit, hole: occ.throughHole };
      });
      if (a.hit !== b.hit || a.hole !== b.hole) differ++;
      if (a.hit) blocked++;
      if (a.hole) through++;
    }
    const d = copied.occ.nearestHit(from, dir, far, near[0]);
    const e = placed.occ.nearestHit(from, dir, far, near[1]);
    if (d !== e || (d < Infinity && (!near[0].normal.equals(near[1].normal) || near[0].back !== near[1].back || near[0].culled !== near[1].culled))) differ++;
  }
  const n = lines.length * 3;
  check(
    `${name}: sight lines read in place answer as from the copy`,
    differ === 0 && blocked > 0,
    `${lines.length} lines, ${blocked} of ${n} blocked, ${through} through a hole, ${differ} differ`
  );
  check(
    `${name}: for less than a quarter of the memory`,
    placed.occ.byteLength * 4 < copied.occ.byteLength,
    `${mb(placed.occ.byteLength)}, not ${mb(copied.occ.byteLength)}; built in ${placed.ms.toFixed(0)} ms (copy ${copied.ms.toFixed(0)}), ` +
      `${(time[1] / n).toFixed(3)} ms a line (${(time[0] / n).toFixed(3)})`
  );
}

console.log("Sight lines");
{
  // Slabs in every direction, indexed and not, each turned and stretched, one with a hole texture, one see-through, one compressed
  const root = new THREE.Group();
  const material = (k: number) => new THREE.MeshBasicMaterial({ side: SIDES[k % 3], name: k % 4 === 1 ? "leaves" : k % 7 === 6 ? "glass" : "wall" });
  for (let k = 0; k < 60; k++) {
    const box = new THREE.BoxGeometry(4 + 6 * rnd(), 3 + 5 * rnd(), 1 + 3 * rnd(), 6, 6, 6);
    const geometry = k % 2 ? box : box.toNonIndexed();
    if (k % 3 === 0) quantize(geometry, k % 2 === 0);
    const mesh = new THREE.Mesh(geometry, material(k));
    mesh.position.set(200 * rnd() - 100, 4 * rnd(), 200 * rnd() - 100);
    mesh.rotation.set(rnd(), 6 * rnd(), rnd());
    mesh.scale.set(1 + rnd(), 1 + rnd(), 0.5 + rnd()).multiplyScalar(k % 3 === 0 ? 20 : 1);
    root.add(mesh);
  }
  const lines = Array.from({ length: 1500 }, () => {
    const from = new THREE.Vector3(240 * rnd() - 120, 8 * rnd(), 240 * rnd() - 120);
    const dir = new THREE.Vector3(240 * rnd() - 120, 4 * rnd(), 240 * rnd() - 120).sub(from);
    const far = dir.length();
    return [from, dir.divideScalar(far), far] as [THREE.Vector3, THREE.Vector3, number];
  });
  compare("made-up slabs", root, lines);
}

const only = process.argv.includes("--tracks") ? process.argv[process.argv.indexOf("--tracks") + 1].split(",") : ["monaco", "rwanda_official", "las_vegas"];
for (const id of only) {
  const missing = missingCircuitFile(id);
  if (missing) {
    noteSkip(id, missing);
    continue;
  }
  const raw = JSON.parse(readFileSync(`public/tracks/${id}/track_data.json`, "utf8"));
  setActiveTrack(id, raw);
  const track: BuiltTrackData = getActiveTrackData(1200);
  const root = loadGlbGeometry(`public${raw.metadata?.mesh?.url ?? `/tracks/${id}/${id}.glb`}`);
  let k = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = new THREE.MeshBasicMaterial({ side: SIDES[k % 3], name: k % 4 === 1 && mesh.geometry.getAttribute("uv") ? "leaves" : "wall" });
    k++;
  });
  const L = track.totalLengthM;
  const lines: [THREE.Vector3, THREE.Vector3, number][] = [];
  for (let s = 0; s < L; s += 25) {
    const p = track.getSampleAtDistance(s);
    const from = p.position.clone().addScaledVector(p.binormal, (rnd() < 0.5 ? -1 : 1) * (15 + 30 * rnd()));
    from.y += 4 + 4 * rnd();
    const to = track.getSampleAtDistance((s + (rnd() < 0.5 ? -1 : 1) * (30 + 90 * rnd()) + L) % L).position.clone();
    to.y += 0.6;
    const dir = to.sub(from);
    const far = dir.length();
    lines.push([from, dir.divideScalar(far), far - 6]);
  }
  compare(id, root, lines);
}

console.log("\nFiles");
async function files(): Promise<void> {
  // A small model of our own, as a binary glTF: one triangle
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  });
  const text = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4, " "));
  const file = new ArrayBuffer(12 + 8 + text.length + 8 + 36);
  const v = new DataView(file);
  [0x46546c67, 2, file.byteLength, text.length, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true));
  new Uint8Array(file, 20).set(text);
  v.setUint32(20 + text.length, 36, true);
  v.setUint32(24 + text.length, 0x004e4942, true);
  new Uint8Array(file, 28 + text.length).set(new Uint8Array(positions.buffer));
  const gltf: GLTF = await createGltfLoader().parseAsync(file, "");
  const binary = gltf.parser.extensions.KHR_binary_glTF as { body: ArrayBuffer | null };
  const held = binary.body?.byteLength ?? 0;
  letGoOfModelFile(gltf);
  const mesh = gltf.scene.children[0] as THREE.Mesh;
  check("a loaded circuit lets go of its file and keeps its scene", held >= 36 && binary.body === null && mesh.geometry.getAttribute("position").getX(1) === 1, `${held} bytes held before`);

  const read = (p: string) => readFileSync(path.resolve(__dirname, "../../src/lib", p), "utf8");
  check("circuits, whole and split, use it", /const sceneOf = \(gltf: GLTF\) => \{\s*letGoOfModelFile\(gltf\)/.test(read("scene-builder.ts")) && !/gltf\) => gltf\.scene\b/.test(read("scene-builder.ts")) && (read("render/venue-model.ts").match(/letGoOfModelFile\((layout|shared)\)/g) ?? []).length === 2);
  check("the download worker's idle stop holds no file", /setTimeout\(stopIdle, IDLE_MS\)/.test(read("loading/downloads.ts")));
  check("the TV cameras read in place and drop their index when done", /new SegmentOccluder\(true\)/.test(read("render/camera-rig.ts")) && /occlusion = null;/.test(read("drive-session.ts")));
}

files().then(() => {
  if (failures.length) {
    console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll circuit memory checks passed");
});
