/**
 * The lowest trackside detail (Very Low): the same circuit with less to draw. Loose props go (people, parked cars, bins,
 * furniture), meshes that share a material become one draw per patch of ground, and dense meshes are thinned.
 *
 * Nothing may get a hole. A part is hidden only where its name says it stands alone, never by its size: a converted
 * circuit's windows, doors and roof pieces are small meshes of their own. Thinning holds every open edge, so parts
 * that meet still meet, and leaves alone what a driver reads (road, lines, boards, signs, fences, lights). Physics does
 * not read these meshes.
 *
 * One way: a session that wants them back takes them from the next circuit load.
 */
import * as THREE from "three";
import { mergeStaticMeshesByMaterial } from "./merge-static-meshes";

/** What a driver reads: never hidden */
export const LEAN_KEEP = /board|brake|distance|sign|hoarding|banner|advert|light|lamp|start|semaphore|road|asphalt|kerb|curb|line|paint|mark|barrier|armco|wall|tyre|tire|tecpro|cone|screen|gantry|marshal_?post/i;
/** Loose props, which have nothing behind them to show through: hidden. Nothing else is */
export const LEAN_DECOR = /marshals?|marshall|worker|people|person|crowd|spectator|photograph|vehicle|parked|truck|caravan|camper|(?:^|[^a-z])cars?(?:[^a-z]|$)|rubbish|(?:^|[^a-z])bins?(?:[^a-z]|$)|furniture|bench|chair|umbrella|balloon|blimp/i;
/** Never thinned: the surfaces the car is seen standing on, what a driver reads, and see-through cards (fences, wire) */
const LEAN_EXACT = /road|asphalt|kerb|curb|line|paint|mark|pit|board|brake|distance|sign|hoarding|banner|advert|fence(?!_?post)|mesh|wire|chain|screen|light|lamp|gantry|start|semaphore|cone/i;

const THIN_FROM_TRIS = 2000;
/** How much a thinned mesh keeps of its triangles at best, and how far its surface may move (m) */
const THIN_RATIO = 0.25;
export const LEAN_ERROR_M = 0.04;
/** Merged meshes keep to patches this wide (m), so the camera still leaves out what is behind it */
const PATCH_M = 300;

export type ThinIndices = (positions: Float32Array, indices: Uint32Array, targetIndexCount: number, errorM: number) => Promise<Uint16Array | Uint32Array | null>;

const trisOf = (g: THREE.BufferGeometry) => Math.floor((g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3);

/** The mesh's own name, its material's and its parents' under `root` */
function namesOf(mesh: THREE.Mesh, root: THREE.Object3D): string {
  const names = [(mesh.material as THREE.Material).name ?? ""];
  // The model's own wrapper says nothing about the part ("Track_Model" is every converted circuit's)
  for (let o: THREE.Object3D | null = mesh; o && o !== root; o = o.parent) if (o.name !== "Track_Model") names.push(o.name);
  return names.join(" ");
}

export function leanHides(names: string): boolean {
  return !LEAN_KEEP.test(names) && LEAN_DECOR.test(names);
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
    if (!leanHides(namesOf(m, root))) continue;
    m.visible = false;
    hidden++;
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
    const out = await thin(positions, indices, Math.floor(before * THIN_RATIO) * 3, LEAN_ERROR_M);
    // Taken down while the worker ran, or swapped by something else: leave it
    if (!out || mesh.geometry !== g || !mesh.parent) continue;
    g.setIndex(new THREE.BufferAttribute(out, 1));
    // The index is uploaded again, at its new size
    g.dispose();
    saved += before - out.length / 3;
  }
  return saved;
}
