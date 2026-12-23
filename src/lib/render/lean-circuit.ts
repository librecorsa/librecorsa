/**
 * The lowest trackside detail (Very Low): the same circuit with less to draw. Small decoration goes, meshes that share a
 * material become one draw per patch of ground, and the dense meshes are thinned to within a few centimetres.
 *
 * Nothing a driver reads goes: the road, kerbs, lines, barriers, tyre walls, cones, boards, signs, lights and the start
 * gantry are kept, and the road, kerbs and lines are not thinned either. Physics does not read these meshes.
 *
 * One way: a session that wants them back takes them from the next circuit load.
 */
import * as THREE from "three";
import { DETAIL_LAYER } from "./layers";
import { mergeStaticMeshesByMaterial } from "./merge-static-meshes";

/** What a driver reads: never hidden */
export const LEAN_KEEP = /board|brake|distance|sign|light|lamp|start|semaphore|road|asphalt|kerb|curb|line|paint|mark|barrier|armco|wall|tyre|tire|tecpro|cone|screen|gantry|marshal_?post/i;
/** Decoration: hidden whatever its size */
export const LEAN_DECOR = /marshals?|marshall|worker|people|person|crowd|spectator|photograph|vehicle|parked|truck|caravan|camper|(?:^|[^a-z])cars?(?:[^a-z]|$)|rubbish|(?:^|[^a-z])bins?(?:[^a-z]|$)|misc|marquee|tent|portacabin|furniture|bench|chair|umbrella|flag|crane|balloon|blimp|village|fan_?zone|(?:^|[^a-z])kart|papyrus|reed|riprap/i;
/** The shape of the place: kept however small */
export const LEAN_PLACE = /terrain|ground|grass|gravel|sand|earth|runoff|tree|bush|forest|oak|maple|willow|building|stand|facade|pit|paddock|village|house|roof|dome|spire|bridge|tunnel|lake|water|horizon|mountain|city|skid|groove/i;
/** Surfaces the car is seen standing on: never thinned */
const LEAN_EXACT = /road|asphalt|kerb|curb|line|paint|mark|pit|startlight|semaphore/i;

/** What the mirrors still show beside what a driver reads: the lie of the land */
const LEAN_GROUND = /terrain|ground|grass|gravel|sand|earth|runoff|water|lake/i;

/** A mesh of fewer triangles than this is a draw for next to nothing to see */
export const LEAN_SMALL_TRIS = 3000;
const THIN_FROM_TRIS = 2000;
/** How much a thinned mesh keeps of its triangles at best, and how far its surface may move (m): the ground's, then a prop's */
const THIN = { ground: { ratio: 0.35, errorM: 0.04 }, prop: { ratio: 0.2, errorM: 0.06 } };
/** Merged meshes keep to patches this wide (m), so the camera still leaves out what is behind it */
const PATCH_M = 300;

/** `lockEdges`: the mesh's open edges stay put, so the ground's neighbouring meshes still meet */
export type ThinIndices = (positions: Float32Array, indices: Uint32Array, targetIndexCount: number, errorM: number, lockEdges: boolean) => Promise<Uint16Array | Uint32Array | null>;

const trisOf = (g: THREE.BufferGeometry) => Math.floor((g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3);

/** The mesh's own name, its material's and its parents' under `root` */
function namesOf(mesh: THREE.Mesh, root: THREE.Object3D): string {
  const names = [(mesh.material as THREE.Material).name ?? ""];
  // The model's own wrapper says nothing about the part ("Track_Model" is every converted circuit's)
  for (let o: THREE.Object3D | null = mesh; o && o !== root; o = o.parent) if (o.name !== "Track_Model") names.push(o.name);
  return names.join(" ");
}

export function leanHides(names: string, tris: number): boolean {
  if (LEAN_KEEP.test(names)) return false;
  if (LEAN_DECOR.test(names)) return true;
  return tris < LEAN_SMALL_TRIS && !LEAN_PLACE.test(names);
}

export interface LeanCircuitResult {
  hidden: number;
  /** Draws saved by merging */
  merged: number;
  /** Settles when the thinned meshes are in: the triangles they saved */
  thinned: Promise<number>;
}

export function leanCircuit(root: THREE.Object3D, thin: ThinIndices | null): LeanCircuitResult {
  root.updateMatrixWorld(true);
  const plain: THREE.Mesh[] = [];
  root.traverseVisible((o) => {
    const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean };
    if (m.isMesh && !m.isSkinnedMesh && !m.isInstancedMesh && !Array.isArray(m.material)) plain.push(m);
  });

  let hidden = 0;
  for (const m of plain) {
    const names = namesOf(m, root);
    if (leanHides(names, trisOf(m.geometry))) {
      m.visible = false;
      hidden++;
    } else if (!LEAN_KEEP.test(names) && !LEAN_GROUND.test(names)) {
      // The view's own: the mirrors leave it out
      m.layers.set(DETAIL_LAYER);
    }
  }

  const box = new THREE.Box3();
  const centre = new THREE.Vector3();
  const merged = mergeStaticMeshesByMaterial(root, {
    namePrefix: "Lean",
    // Hidden parts and what moves or changes on its own stay as they are
    skip: (o) => !o.visible || Boolean(o.userData?.groove) || /semaphore|startlight|start_light/i.test(o.name),
    bucketKey: (m) => {
      box.setFromObject(m).getCenter(centre);
      return `${Math.floor(centre.x / PATCH_M)},${Math.floor(centre.z / PATCH_M)},${m.name.match(LEAN_EXACT)?.[0] ?? ""}`;
    },
  });

  const thinned = thin ? thinCircuit(root, thin) : Promise.resolve(0);
  return { hidden, merged, thinned };
}

async function thinCircuit(root: THREE.Object3D, thin: ThinIndices): Promise<number> {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverseVisible((o) => {
    const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean };
    if (!m.isMesh || m.isSkinnedMesh || m.isInstancedMesh || Array.isArray(m.material)) return;
    const g = m.geometry;
    if (!g.index || g.groups.length || Object.keys(g.morphAttributes).length || trisOf(g) < THIN_FROM_TRIS) return;
    if (LEAN_EXACT.test(namesOf(m, root))) return;
    meshes.push(m);
  });
  let saved = 0;
  const v = new THREE.Vector3();
  // One at a time: the copies of a circuit's positions are large
  for (const mesh of meshes) {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    // In metres, whatever the mesh's own scale
    const positions = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).toArray(positions, i * 3);
    const indices = new Uint32Array(g.index!.count);
    for (let i = 0; i < indices.length; i++) indices[i] = g.index!.getX(i);
    const before = indices.length / 3;
    // A barrier or a tyre stack is many small closed pieces: holding their edges would keep nearly all of them
    const ground = LEAN_GROUND.test(namesOf(mesh, root));
    const { ratio, errorM } = ground ? THIN.ground : THIN.prop;
    const out = await thin(positions, indices, Math.floor(before * ratio) * 3, errorM, ground);
    // Taken down while the worker ran, or swapped by something else: leave it
    if (!out || mesh.geometry !== g || !mesh.parent) continue;
    g.setIndex(new THREE.BufferAttribute(out, 1));
    // The index is uploaded again, at its new size
    g.dispose();
    saved += before - out.length / 3;
  }
  return saved;
}
