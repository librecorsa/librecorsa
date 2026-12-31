import * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { createGltfLoader, letGoOfModelFile } from "@/lib/render/gltf-loader";
import { materialNameOf } from "@/lib/render/fit-visual-road";

/**
 * A circuit's road prepared ahead of time (road-bakes.ts): what `fitVisualRoad` and `fillRoadSeams` change, taken from a
 * file instead of worked out while the circuit loads. The file (scripts/tracks/bake-road.ts writes it) holds
 * - one list of height changes, in the steps the model's 16-bit positions count in, for the meshes the fit moves,
 * - the meshes that lie on the ground (`onGround`: no shadow),
 * - the strips that fill the gaps, each drawn as a mesh of the circuit (its material).
 *
 * The colliders are built from the model as it came, before this: some of a circuit's ground rules read its drawn road
 * (sim/drawn-surfaces.ts), and a road moved beforehand would change the physics.
 */
export interface RoadBakeInfo {
  version: 1;
  track: string;
  /** `trackModelMeshes`' count and `geometryCheck` on the model the road was prepared from */
  meshes: number;
  check: number;
  /** Per moved mesh: its number, its vertex count, and its lowest and highest point (its own space) once moved */
  moved: [mesh: number, count: number, minY: number, maxY: number][];
  /** The few whose vertices move out of the box 16 bits reach, with float positions of their own: the same numbers */
  wide: [mesh: number, count: number, minY: number, maxY: number][];
  onGround: number[];
}

/** On each strip's node: the mesh whose surface it carries on, and which of its materials */
export interface RoadStripInfo {
  host: number;
  group: number;
}

export const ROAD_BAKE_VERSION = 1;
/** The height changes' attribute: 16-bit, two vertices to an element */
export const FIT_ATTRIBUTE = "_FIT";
/** The `wide` meshes' positions, one after another */
export const WIDE_ATTRIBUTE = "_WIDE";

/** The drawn meshes of a circuit, one per geometry, in the scene's order: what a road file's mesh numbers count */
export function trackModelMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  const seen = new Set<THREE.BufferGeometry>();
  const visit = (o: THREE.Object3D, inside: boolean) => {
    const drawn = inside || o.name === "Track_Model";
    const mesh = o as THREE.Mesh;
    if (drawn && mesh.isMesh && mesh.geometry?.getAttribute("position") && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      out.push(mesh);
    }
    for (const c of o.children) visit(c, drawn);
  };
  visit(root, false);
  return out;
}

/** Vertices of each mesh `geometryCheck` looks at */
const CHECKED_VERTICES = 12;

/** A number that changes with the meshes' vertex counts, materials' names and (at a few vertices each) positions */
export function geometryCheck(meshes: readonly THREE.Mesh[]): number {
  let h = 17;
  const mix = (n: number) => {
    h = (Math.imul(h, 31) + n) | 0;
  };
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute("position");
    mix(pos.count);
    const name = materialNameOf(mesh);
    for (let i = 0; i < name.length; i++) mix(name.charCodeAt(i));
    const step = Math.max(1, Math.floor(pos.count / CHECKED_VERTICES));
    for (let i = 0; i < pos.count; i += step) {
      mix(Math.round(pos.getX(i) * 8192));
      mix(Math.round(pos.getY(i) * 8192));
      mix(Math.round(pos.getZ(i) * 8192));
    }
  }
  return h;
}

/** A 16-bit position attribute's numbers, and where its first height is and how far apart they are; null: not 16-bit */
export function heightsOf(mesh: THREE.Mesh): { array: Int16Array; first: number; stride: number } | null {
  const pos = mesh.geometry.getAttribute("position");
  const array = pos.array;
  if (!(array instanceof Int16Array) || !pos.normalized) return null;
  const mixed = pos as unknown as THREE.InterleavedBufferAttribute;
  return mixed.isInterleavedBufferAttribute
    ? { array, first: mixed.offset + 1, stride: mixed.data.stride }
    : { array, first: 1, stride: pos.itemSize };
}

/** Loads a road file; null if it isn't there or can't be read (the game then does the work itself) */
export async function loadRoadBake(url: string): Promise<THREE.Group | null> {
  try {
    const gltf = await createGltfLoader().loadAsync(withBasePath(url));
    letGoOfModelFile(gltf);
    return gltf.scene;
  } catch (err) {
    console.warn("Prepared road %s not available, preparing it here:", url, err);
    return null;
  }
}

const trackModelOf = (mesh: THREE.Object3D, root: THREE.Object3D): THREE.Object3D => {
  for (let node: THREE.Object3D | null = mesh; node && node !== root; node = node.parent) if (node.name === "Track_Model") return node;
  return root;
};

/**
 * Puts a prepared road (a road file's scene) into the circuit it was made for. False, with nothing changed, when the
 * circuit's model isn't the one it was made from.
 */
export function applyRoadBake(root: THREE.Object3D, bake: THREE.Object3D, trackId: string): boolean {
  let info: RoadBakeInfo | undefined;
  let changes: ArrayLike<number> | undefined;
  let wide: ArrayLike<number> | undefined;
  const strips: { mesh: THREE.Mesh; at: RoadStripInfo }[] = [];
  bake.traverse((o) => {
    if (o.userData.roadBake) info = o.userData.roadBake as RoadBakeInfo;
    const { geometry } = o as THREE.Points;
    changes ??= geometry?.getAttribute(FIT_ATTRIBUTE.toLowerCase())?.array;
    wide ??= geometry?.getAttribute(WIDE_ATTRIBUTE.toLowerCase())?.array;
    if (o.userData.roadStrip && (o as THREE.Mesh).isMesh) strips.push({ mesh: o as THREE.Mesh, at: o.userData.roadStrip as RoadStripInfo });
  });
  if (!info || info.version !== ROAD_BAKE_VERSION || info.track !== trackId) return false;
  const meshes = trackModelMeshes(root);
  if (meshes.length !== info.meshes || geometryCheck(meshes) !== info.check) return false;
  // Everything it names is there before anything moves
  let count = 0;
  for (const [i, n] of info.moved) {
    if (!meshes[i] || !heightsOf(meshes[i]) || meshes[i].geometry.getAttribute("position").count !== n) return false;
    count += n;
  }
  let wideCount = 0;
  for (const [i, n] of info.wide) {
    if (!meshes[i] || meshes[i].geometry.getAttribute("position").count !== n) return false;
    wideCount += n;
  }
  if (count > (changes?.length ?? 0) || wideCount * 3 > (wide?.length ?? 0)) return false;
  if (info.onGround.some((i) => !meshes[i]) || strips.some((s) => !meshes[s.at.host])) return false;

  const setHeights = ({ boundingBox }: THREE.BufferGeometry, minY: number, maxY: number) => {
    if (!boundingBox) return;
    boundingBox.min.y = minY;
    boundingBox.max.y = maxY;
  };
  let k = 0;
  for (const [i, n, minY, maxY] of info.moved) {
    const { geometry } = meshes[i];
    const { array, first, stride } = heightsOf(meshes[i])!;
    for (let v = 0, at = first; v < n; v++, at += stride) array[at] += changes![k++];
    geometry.getAttribute("position").needsUpdate = true;
    setHeights(geometry, minY, maxY);
  }
  k = 0;
  for (const [i, n, minY, maxY] of info.wide) {
    const { geometry } = meshes[i];
    geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, () => wide![k++]), 3));
    setHeights(geometry, minY, maxY);
  }
  for (const i of info.onGround) meshes[i].userData.onGround = true;
  for (const { mesh, at } of strips) {
    const host = meshes[at.host];
    mesh.name = `${host.name || "surface"}_seam_fill`;
    mesh.material = Array.isArray(host.material) ? host.material[at.group] : host.material;
    mesh.userData = { seamFill: true, onGround: true };
    if (host.userData.materialName) mesh.userData.materialName = host.userData.materialName;
    trackModelOf(host, root).add(mesh);
    mesh.updateMatrixWorld(true);
  }
  return true;
}
