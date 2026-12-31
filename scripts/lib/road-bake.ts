/**
 * Prepares a circuit's road outside the game (src/lib/road-bakes.ts) and compares it with the game's own steps.
 * scripts/tracks/bake-road.ts writes the files with this, scripts/verify/verify-road-bakes.ts checks them.
 */
import * as THREE from "three";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MeshoptEncoder } from "meshoptimizer";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ktx2HiresModelUrl, ktx2ModelUrl } from "../../src/lib/ktx2-models";
import { modelBuildUrl } from "../../src/lib/model-builds";
import { fitVisualRoad } from "../../src/lib/render/fit-visual-road";
import { createGltfLoader } from "../../src/lib/render/gltf-loader";
import { FIT_ATTRIBUTE, ROAD_BAKE_VERSION, WIDE_ATTRIBUTE, geometryCheck, heightsOf, trackModelMeshes, type RoadBakeInfo, type RoadStripInfo } from "../../src/lib/render/road-bake";
import { fillRoadSeams } from "../../src/lib/render/seam-fill";
import { createVenueLoaders, mergeVenueLayout } from "../../src/lib/render/venue-model";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import { getActiveTrackData, setActiveTrack } from "../../src/lib/track-data";
import { venueModelFiles } from "../../src/lib/venue-models";
import { BinWriter, MESHOPT, writeGlbBytes } from "./glb-raw.mjs";

// three's GLTFLoader reads the image URL helpers from `self`
(globalThis as unknown as { self?: unknown }).self ??= globalThis;

/** Images replaced by empty textures: Node has no image decoder, and the road doesn't need them */
const noImages = (parser: GLTFParser) => {
  const empty = { isImageBitmapLoader: false, load: (_url: string, onLoad: (t: THREE.Texture) => void) => onLoad(new THREE.Texture()) };
  (parser as unknown as { textureLoader: unknown }).textureLoader = empty;
  return { name: "KHR_texture_basisu", loadTexture: () => Promise.resolve(new THREE.Texture()) };
};

const bytesOf = (file: string): ArrayBuffer => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

const parse = async (data: ArrayBuffer) => {
  const loader = createGltfLoader();
  loader.register(noImages);
  return loader.parseAsync(data, "");
};

/** A circuit's road file's scene, from its bytes */
export const readRoadFile = async (data: ArrayBuffer): Promise<THREE.Group> => (await parse(data)).scene;

/** The files one model of a circuit comes in: its own, or a venue's pair */
export interface CircuitModel {
  label: string;
  files: string[];
}

/** Makes a circuit the active one from this copy's files */
export function activate(publicDir: string, id: string): { modelUrl: string } {
  const raw = JSON.parse(readFileSync(path.join(publicDir, "tracks", id, "track_data.json"), "utf8"));
  setActiveTrack(id, raw);
  return { modelUrl: raw.metadata?.mesh?.url ?? `/tracks/${id}/${id}.glb` };
}

/** Every model of a circuit this copy has, the one the game loads first in front (each may be what a player gets) */
export function circuitModels(publicDir: string, id: string, modelUrl: string): CircuitModel[] {
  const venue = venueModelFiles(id);
  const wanted: [string, (string | undefined)[]][] = [
    ["venue pair", venue ? [venue.layoutUrl, venue.sharedUrl] : [undefined]],
    ["venue pair, KTX2", venue?.ktx2 ? [venue.ktx2.layoutUrl, venue.ktx2.sharedUrl] : [undefined]],
    ["rebuilt model", [modelBuildUrl(modelUrl)]],
    ["KTX2", [ktx2ModelUrl(modelUrl)]],
    ["KTX2, 4K", [ktx2HiresModelUrl(modelUrl)]],
    ["track data's model", [modelUrl]],
  ];
  return wanted.flatMap(([label, urls]) => {
    const files = urls.map((u) => (u ? path.join(publicDir, u) : ""));
    return files.every((f) => f && existsSync(f)) ? [{ label, files }] : [];
  });
}

/** A circuit's model as the game has it before its road is touched, colliders built; null: its road isn't fitted */
export async function loadCircuit(model: CircuitModel) {
  let root: THREE.Group;
  if (model.files.length === 2) {
    const loaders = createVenueLoaders();
    loaders.shared.register(noImages);
    loaders.layout.register(noImages);
    const shared = loaders.sharedLoaded(loaders.shared.parseAsync(bytesOf(model.files[1]), ""));
    root = mergeVenueLayout(await loaders.layout.parseAsync(bytesOf(model.files[0]), ""), await shared);
  } else root = (await parse(bytesOf(model.files[0]))).scene;
  root.name = "CircuitTrack";
  root.updateMatrixWorld(true);
  const { ground, conformSurfaces } = trackColliders(root);
  return conformSurfaces && ground ? { root, ground } : null;
}

/** The two steps as the game does them (scene-builder.ts) */
export function prepareRoad(root: THREE.Object3D, ground: Parameters<typeof fitVisualRoad>[1]): void {
  const track = getActiveTrackData();
  const roadMaterials = track.roadMaterials ?? [];
  fitVisualRoad(root, ground, roadMaterials);
  const lap = track.samples.map((p) => ({ x: p.position.x, z: p.position.z, reach: p.width / 2 + 15 }));
  fillRoadSeams(root, roadMaterials, { lap });
}

/** Every number of a mesh's geometry that is drawn, by attribute */
export function geometryNumbers(mesh: THREE.Mesh): Map<string, ArrayLike<number>> {
  const out = new Map<string, ArrayLike<number>>();
  for (const [name, attr] of Object.entries(mesh.geometry.attributes)) out.set(name, attr.array as ArrayLike<number>);
  if (mesh.geometry.index) out.set("index", mesh.geometry.index.array as ArrayLike<number>);
  return out;
}

const stripsOf = (root: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o.userData.seamFill && (o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
};

export interface RoadFile {
  bytes: Buffer;
  moved: number;
  /** Of those, the ones moved out of the box their 16-bit positions reach */
  wide: number;
  vertices: number;
  strips: number;
  stripVertices: number;
}

/** Runs the two steps on a loaded circuit and writes what they changed as a road file */
export async function buildRoadFile(id: string, circuit: { root: THREE.Object3D; ground: Parameters<typeof fitVisualRoad>[1] }): Promise<RoadFile> {
  await MeshoptEncoder.ready;
  const { root, ground } = circuit;
  const meshes = trackModelMeshes(root);
  const check = geometryCheck(meshes);
  const before = meshes.map((m) => (m.geometry.getAttribute("position").array as Int16Array).slice());
  prepareRoad(root, ground);

  const info: RoadBakeInfo = { version: ROAD_BAKE_VERSION, track: id, meshes: meshes.length, check, moved: [], wide: [], onGround: [] };
  const changes: number[] = [];
  const wide: number[] = [];
  meshes.forEach((mesh, i) => {
    if (mesh.userData.onGround) info.onGround.push(i);
    const after = mesh.geometry.getAttribute("position").array;
    const was = before[i];
    let same = true;
    for (let k = 0; k < was.length && same; k++) same = was[k] === after[k];
    if (same) return;
    const { geometry } = mesh;
    const { count } = geometry.getAttribute("position");
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    const heights = heightsOf(mesh);
    if (!heights) {
      if (!(after instanceof Float32Array) || after.length !== count * 3) throw new Error(`${id}: ${mesh.name}'s positions are of an unknown kind`);
      for (const n of after) wide.push(n);
      info.wide.push([i, count, min.y, max.y]);
      return;
    }
    const isHeight = new Uint8Array(was.length);
    for (let v = 0, at = heights.first; v < count; v++, at += heights.stride) {
      const d = heights.array[at] - was[at];
      if (d !== (d << 16) >> 16) throw new Error(`${id}: ${mesh.name} moved further than 16 bits hold`);
      changes.push(d);
      isHeight[at] = 1;
    }
    for (let k = 0; k < was.length; k++) if (!isHeight[k] && was[k] !== after[k]) throw new Error(`${id}: ${mesh.name} moved sideways`);
    info.moved.push([i, count, min.y, max.y]);
  });

  const writer = new BinWriter();
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  /** An array of `size` numbers an element, meshopt-encoded; returns its accessor */
  const add = (data: Int16Array | Float32Array | Uint16Array | Uint32Array, size: number, mode: "ATTRIBUTES" | "INDICES", more: object = {}) => {
    const stride = data.BYTES_PER_ELEMENT * size;
    const count = data.length / size;
    const plain = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const encoded = MeshoptEncoder.encodeGltfBuffer(plain, count, stride, mode);
    const byteOffset = writer.add(encoded);
    bufferViews.push({
      buffer: 1,
      byteOffset: writer.reserveFallback(data.byteLength),
      byteLength: data.byteLength,
      ...(mode === "ATTRIBUTES" ? { byteStride: stride, target: 34962 } : { target: 34963 }),
      extensions: { [MESHOPT]: { buffer: 0, byteOffset, byteLength: encoded.length, byteStride: stride, count, mode } },
    });
    const componentType = data instanceof Int16Array ? 5122 : data instanceof Uint16Array ? 5123 : data instanceof Uint32Array ? 5125 : 5126;
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count, type: ["SCALAR", "VEC2", "VEC3", "VEC4"][size - 1], ...more });
    return accessors.length - 1;
  };

  const nodes: object[] = [{ name: "Road", extras: { roadBake: info }, children: [] as number[] }];
  const gltfMeshes: object[] = [];
  const child = (node: object) => {
    nodes.push(node);
    (nodes[0] as { children: number[] }).children.push(nodes.length - 1);
  };
  if (changes.length) {
    const pairs = new Int16Array(changes.length + (changes.length % 2));
    pairs.set(changes);
    gltfMeshes.push({ primitives: [{ mode: 0, attributes: { [FIT_ATTRIBUTE]: add(pairs, 2, "ATTRIBUTES") } }] });
    child({ name: "Road_Fit", mesh: gltfMeshes.length - 1 });
  }
  if (wide.length) {
    gltfMeshes.push({ primitives: [{ mode: 0, attributes: { [WIDE_ATTRIBUTE]: add(new Float32Array(wide), 3, "ATTRIBUTES") } }] });
    child({ name: "Road_Wide", mesh: gltfMeshes.length - 1 });
  }
  const strips = stripsOf(root);
  let stripVertices = 0;
  for (const strip of strips) {
    const material = strip.material as THREE.Material;
    const name = strip.name.replace(/_seam_fill$/, "");
    const host = meshes.findIndex((m) => (m.name || "surface") === name && (Array.isArray(m.material) ? m.material : [m.material]).includes(material));
    if (host < 0) throw new Error(`${id}: no surface for the strip ${strip.name}`);
    const hostMaterial = meshes[host].material;
    const at: RoadStripInfo = { host, group: Array.isArray(hostMaterial) ? hostMaterial.indexOf(material) : 0 };
    const attributes: Record<string, number> = {};
    for (const [key, attr] of Object.entries(strip.geometry.attributes)) {
      const gltfName = GLTF_NAMES[key] ?? key.toUpperCase();
      if (!GLTF_NAMES[key] && !key.startsWith("_")) throw new Error(`${id}: a strip's ${key} has no glTF name`);
      let more = {};
      if (key === "position") {
        strip.geometry.computeBoundingBox();
        const b = strip.geometry.boundingBox!;
        more = { min: b.min.toArray(), max: b.max.toArray() };
      }
      attributes[gltfName] = add(attr.array as Float32Array, attr.itemSize, "ATTRIBUTES", more);
    }
    const vertices = strip.geometry.getAttribute("position").count;
    stripVertices += vertices;
    const index = strip.geometry.index!.array as Uint16Array | Uint32Array;
    gltfMeshes.push({ primitives: [{ attributes, indices: add(index, 1, "INDICES") }] });
    child({ mesh: gltfMeshes.length - 1, extras: { roadStrip: at } });
  }
  const bin = writer.bin();
  const json = {
    asset: { version: "2.0", generator: "librecorsa scripts/tracks/bake-road.ts" },
    extensionsUsed: [MESHOPT],
    extensionsRequired: [MESHOPT],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    ...(gltfMeshes.length ? { meshes: gltfMeshes, accessors, bufferViews } : {}),
    buffers: [{ byteLength: bin.length }, { byteLength: writer.fallbackLength, extensions: { [MESHOPT]: { fallback: true } } }],
  };
  return { bytes: writeGlbBytes(json, bin), moved: info.moved.length + info.wide.length, wide: info.wide.length, vertices: changes.length + wide.length / 3, strips: strips.length, stripVertices };
}

/** three's attribute names, as glTF calls them */
const GLTF_NAMES: Record<string, string> = {
  position: "POSITION",
  normal: "NORMAL",
  tangent: "TANGENT",
  uv: "TEXCOORD_0",
  uv1: "TEXCOORD_1",
  uv2: "TEXCOORD_2",
  uv3: "TEXCOORD_3",
  color: "COLOR_0",
};

/** The drawn scene below a circuit's root, for a comparison: what each mesh is, wears and is made of */
export function drawnMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

/** The first difference between two copies of a circuit, one with its road prepared by the game and one from a file */
export function firstDifference(game: THREE.Object3D, file: THREE.Object3D): string | null {
  const a = drawnMeshes(game);
  const b = drawnMeshes(file);
  if (a.length !== b.length) return `${a.length} meshes against ${b.length}`;
  const materials = new Map<THREE.Material, THREE.Material>();
  for (let i = 0; i < a.length; i++) {
    const [m, n] = [a[i], b[i]];
    if (m.name !== n.name) return `mesh ${i} is ${m.name} against ${n.name}`;
    if (m.parent?.name !== n.parent?.name) return `${m.name} is under ${m.parent?.name} against ${n.parent?.name}`;
    if (JSON.stringify(m.userData) !== JSON.stringify(n.userData)) return `${m.name}: ${JSON.stringify(m.userData)} against ${JSON.stringify(n.userData)}`;
    const [ma, mb] = [m.material as THREE.Material, n.material as THREE.Material];
    // The same meshes share a material in both
    if (ma.name !== mb.name || (materials.has(ma) && materials.get(ma) !== mb)) return `${m.name} wears ${ma.name} against ${mb.name}`;
    materials.set(ma, mb);
    const [x, y] = [geometryNumbers(m), geometryNumbers(n)];
    if ([...x.keys()].sort().join() !== [...y.keys()].sort().join()) return `${m.name} has ${[...x.keys()]} against ${[...y.keys()]}`;
    for (const [key, p] of x) {
      const q = y.get(key)!;
      if (p.length !== q.length) return `${m.name}'s ${key}: ${p.length} numbers against ${q.length}`;
      for (let k = 0; k < p.length; k++) if (p[k] !== q[k] && !(Number.isNaN(p[k]) && Number.isNaN(q[k]))) return `${m.name}'s ${key} at ${k}: ${p[k]} against ${q[k]}`;
    }
  }
  return null;
}
