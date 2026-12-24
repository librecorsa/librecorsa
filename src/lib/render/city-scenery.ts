import * as THREE from "three";
import { getActiveTrackSource } from "@/lib/track-data";
import { registerCutout } from "./alpha-coverage";
import { layRoadTextures } from "./city-road-texture";
import { createCitySignals, type CitySignals } from "./city-signals";
import { CITY_AROUND_LAYER, DETAIL_LAYER, SHADOW_PROXY_LAYER } from "./layers";
import { leafShading } from "./leaf-shading";
import { buildRoadClosures } from "./road-closures";
import { applyNodePatch } from "./node-patches";

/**
 * A city's scenery: tens of thousands of placements of a few hundred models. One THREE.LOD per model and tile, as the
 * trackside trees have (scenery-instances.ts), was 42,000 objects for 2 km of CARLA's Town13, and walking them for the
 * view, the ambient occlusion and each shadow cascade took most of the frame. Here a model's level of detail is one
 * InstancedMesh, and a pass over typed arrays picks each placement's own level and drops the ones out of view.
 *
 * The file: a scenery GLB whose root carries `extras.city` (public/tracks/<id>/scenery/*.glb), with
 *  - one EXT_mesh_gpu_instancing node per model and level, extras `{ citySet, level, from, until? }`: distances in m from
 *    the camera to the placement's bounding sphere;
 *  - `extras.cityShadow` meshes: what casts a shadow in each block, merged and light. The drawn models cast none, so the
 *    sun's cached static shadows never change with the level of detail. `cover`: they also hide the sky from the street
 *    (probe-grid.ts).
 *
 * Three sets of cameras, three sets of meshes: the view's (DETAIL_LAYER) hold only what it sees; the mirrors' and the
 * reflection probe's (CITY_AROUND_LAYER) hold what stands near the car all round, a level lighter; the sun's shadow
 * camera draws the merged blocks (SHADOW_PROXY_LAYER).
 */

/** The view's selection is made again once the camera has moved this far (m) or turned this much (cosine: 1.5 degrees) */
const VIEW_MOVE_M = 1.5;
const VIEW_TURN_COS = Math.cos((1.5 * Math.PI) / 180);
/** Room round the view for what the camera does between two selections (m, and as a share of the distance) */
const VIEW_PAD_M = 4;
const VIEW_PAD_SHARE = 0.05;
/** The mirrors' and probe's set: how far it reaches (m), the smallest model in it (radius, m), and when it is made again */
const AROUND_M = 170;
const AROUND_MIN_RADIUS_M = 2.2;
const AROUND_MOVE_M = 10;
/** A placement keeps its level until this much past the switch, so it doesn't flicker between two */
const HYSTERESIS = 0.06;

/** One level of one model: every placement's matrix, and the meshes (one a material) that draw the picked ones */
interface CityLevel {
  from: number;
  until: number;
  matrices: Float32Array;
  view: Batch;
  around: Batch | null;
}

/** An instance buffer shared by a level's meshes */
interface Batch {
  attribute: THREE.InstancedBufferAttribute;
  meshes: THREE.InstancedMesh[];
  count: number;
}

export interface CitySet {
  /** The model's name in the source ("SM_Apt28_A") */
  name: string;
  count: number;
  /** Each placement's bounding sphere: x, y, z, radius */
  spheres: Float32Array;
  /** The level each placement had last (255: none) */
  last: Uint8Array;
  levels: CityLevel[];
  maxRadius: number;
}

interface CityExtras {
  citySet?: string;
  level?: number;
  from?: number;
  until?: number;
  cityShadow?: boolean;
  cover?: boolean;
}

let sets: CitySet[] = [];
let signals: CitySignals | null = null;
let covered = false;
let reach = 1;
let dirty = true;
const viewAt = new THREE.Vector3(Infinity, 0, 0);
const viewDir = new THREE.Vector3();
let viewProjection = 0;
const aroundAt = new THREE.Vector3(Infinity, 0, 0);

const _eye = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _planes = new Float32Array(24);

/** How far out the levels switch and the small models end, 1 as built (graphics quality) */
export function setCityReach(scale: number): void {
  if (scale === reach) return;
  reach = scale;
  dirty = true;
}

/** Whether the circuit has a city whose buildings hide the sky from its streets */
export const cityCoversSky = (): boolean => covered;

/** The city's models and where each one stands: what its night is made from (city-night.ts). Empty without a city */
export const citySets = (): readonly Readonly<CitySet>[] => sets;

/** The city's traffic lights, if the map has any */
export const citySignals = (): CitySignals | null => signals;

/** Whether this scenery file is a city's */
export const isCityScenery = (scenery: THREE.Object3D): boolean => {
  let city = false;
  scenery.traverse((o) => {
    if (o.userData.city) city = true;
  });
  return city;
};

function batchOf(source: THREE.InstancedMesh[], capacity: number, layer: number, name: string): Batch {
  const attribute = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16);
  attribute.array.set((source[0].instanceMatrix.array as Float32Array).subarray(0, capacity * 16));
  const meshes = source.map((m) => {
    const mesh = new THREE.InstancedMesh(m.geometry, m.material, 0);
    mesh.instanceMatrix = attribute;
    // One placement drawn until the first selection, so the loading warm-up builds every material
    mesh.count = 1;
    mesh.name = `${m.name || source[0].name}${name}`;
    mesh.layers.set(layer);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    // The selection has already dropped what is out of view
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
  });
  return { attribute, meshes, count: 1 };
}

/** Takes a city's scenery under the circuit's root */
export function attachCityScenery(trackRoot: THREE.Object3D, scenery: THREE.Object3D): void {
  layRoadTextures(trackRoot);
  scenery.updateMatrixWorld(true);
  const byId = new Map<string, { name: string; extras: CityExtras; meshes: THREE.InstancedMesh[] }[]>();
  const taken: THREE.Object3D[] = [];
  const cutouts = new Set<THREE.Material>();
  scenery.traverse((o) => {
    const e = o.userData as CityExtras;
    if (e.cityShadow) {
      o.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.layers.set(SHADOW_PROXY_LAYER);
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        mesh.matrixAutoUpdate = false;
        if (e.cover) {
          mesh.userData.skyCover = true;
          covered = true;
        }
      });
      return;
    }
    if (typeof e.citySet !== "string" || typeof e.level !== "number") return;
    const meshes: THREE.InstancedMesh[] = [];
    o.traverse((c) => {
      const mesh = c as THREE.InstancedMesh;
      if (mesh.isInstancedMesh) meshes.push(mesh);
    });
    if (!meshes.length) return;
    if (!byId.has(e.citySet)) byId.set(e.citySet, []);
    // "City_SM_Apt28_A_189": the model's own name, between the prefix and the set's number (and level)
    byId.get(e.citySet)!.push({ name: o.name.replace(/^City_/, "").replace(/_\d+(_LOD\d+)?$/, ""), extras: e, meshes });
    taken.push(o);
  });

  const group = new THREE.Group();
  group.name = "City";
  group.matrixAutoUpdate = false;
  const m = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const part = new THREE.Sphere();
  for (const levels of byId.values()) {
    levels.sort((a, b) => a.extras.level! - b.extras.level!);
    const first = levels[0].meshes;
    const count = first[0].count;
    // The model's sphere, from its nearest level's own geometry (each level's matrices fit that level's geometry)
    sphere.makeEmpty();
    for (const mesh of first) {
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      sphere.union(part.copy(mesh.geometry.boundingSphere!));
    }
    const spheres = new Float32Array(count * 4);
    let maxRadius = 0;
    for (let i = 0; i < count; i++) {
      first[0].getMatrixAt(i, m);
      part.copy(sphere).applyMatrix4(m.premultiply(first[0].matrixWorld));
      spheres.set([part.center.x, part.center.y, part.center.z, part.radius], i * 4);
      maxRadius = Math.max(maxRadius, part.radius);
    }
    const set: CitySet = { name: levels[0].name, count, spheres, last: new Uint8Array(count).fill(255), levels: [], maxRadius };
    levels.forEach(({ extras, meshes }, k) => {
      const matrices = new Float32Array(count * 16);
      for (let i = 0; i < count; i++) {
        meshes[0].getMatrixAt(i, m);
        m.premultiply(meshes[0].matrixWorld).toArray(matrices, i * 16);
      }
      (meshes[0].instanceMatrix.array as Float32Array).set(matrices);
      const view = batchOf(meshes, count, DETAIL_LAYER, "");
      const around = maxRadius >= AROUND_MIN_RADIUS_M ? batchOf(meshes, count, CITY_AROUND_LAYER, "_Around") : null;
      group.add(...view.meshes, ...(around?.meshes ?? []));
      set.levels.push({
        from: extras.from ?? 0,
        // A level ends where the next begins; the last one where the model stops being drawn
        until: levels[k + 1]?.extras.from ?? extras.until ?? Infinity,
        matrices,
        view,
        around,
      });
      for (const mesh of meshes) {
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (mat.alphaTest > 0) cutouts.add(mat);
      }
    });
    sets.push(set);
  }
  for (const mat of cutouts) {
    if (/leaf|bush|tree|poppy|dandelion|_imp/i.test(mat.name)) {
      mat.side = THREE.DoubleSide;
      leafShading(mat);
    }
    registerCutout(mat);
  }
  for (const o of taken) o.removeFromParent();
  scenery.name = "City_Scenery";
  trackRoot.add(scenery);
  const lights = getActiveTrackSource().raw.signals;
  if (lights?.length) {
    signals = createCitySignals(lights);
    group.add(signals.group);
  }
  // Ultra's motion vectors (WebGPU): a selection moves the placements about in the buffers, none of them moves
  const materials = new Set<THREE.Material>();
  group.traverse((o) => {
    for (const mat of [(o as THREE.Mesh).material ?? []].flat()) materials.add(mat);
  });
  for (const mat of materials) applyNodePatch("city-still", mat);
  trackRoot.add(group);
  group.updateMatrixWorld(true);
  const closures = buildRoadClosures();
  if (closures) trackRoot.add(closures);
  dirty = true;
}

/** The level for a placement `d` m away that had `last`: -1 where it isn't drawn */
export function cityLevelAt(levels: readonly { from: number; until: number }[], d: number, last: number, scale: number): number {
  if (last < levels.length) {
    const l = levels[last];
    if (d >= l.from * scale * (1 - HYSTERESIS) && d < l.until * scale * (1 + HYSTERESIS)) return last;
  }
  for (let k = levels.length - 1; k >= 0; k--) {
    if (d >= levels[k].from * scale) return d < levels[k].until * scale ? k : -1;
  }
  return -1;
}

function flush(batch: Batch, count: number): void {
  if (count > 0) {
    batch.attribute.clearUpdateRanges();
    batch.attribute.addUpdateRange(0, count * 16);
    batch.attribute.needsUpdate = true;
  }
  if (count === batch.count) return;
  batch.count = count;
  for (const mesh of batch.meshes) {
    mesh.count = count;
    mesh.visible = count > 0;
  }
}

const counts = new Int32Array(8);

/** `planes`: the view's frustum (4 floats a plane), or null for all round */
function select(set: CitySet, eye: THREE.Vector3, planes: Float32Array | null, scale: number): void {
  const { spheres, levels, last } = set;
  counts.fill(0);
  const far = levels[levels.length - 1].until * scale * (1 + HYSTERESIS);
  for (let i = 0, o = 0; i < set.count; i++, o += 4) {
    const x = spheres[o], y = spheres[o + 1], z = spheres[o + 2], r = spheres[o + 3];
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    const d = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - r);
    if (d >= far) {
      last[i] = 255;
      continue;
    }
    if (planes) {
      const pad = -(r + VIEW_PAD_M + d * VIEW_PAD_SHARE);
      let out = false;
      for (let p = 0; p < 24; p += 4) {
        if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < pad) {
          out = true;
          break;
        }
      }
      if (out) continue;
    }
    const k = cityLevelAt(levels, d, last[i], scale);
    last[i] = k < 0 ? 255 : k;
    if (k < 0) continue;
    const src = levels[k].matrices;
    const dst = levels[k].view.attribute.array as Float32Array;
    const s = i * 16, t = counts[k]++ * 16;
    for (let e = 0; e < 16; e++) dst[t + e] = src[s + e];
  }
  for (let k = 0; k < levels.length; k++) flush(levels[k].view, counts[k]);
}

/** What stands near the car, all round, a level lighter than the view has it: the mirrors and the reflection probe */
function selectAround(set: CitySet, eye: THREE.Vector3): void {
  const { spheres, levels } = set;
  if (!levels[0].around) return;
  counts.fill(0);
  for (let i = 0, o = 0; i < set.count; i++, o += 4) {
    const dx = spheres[o] - eye.x, dy = spheres[o + 1] - eye.y, dz = spheres[o + 2] - eye.z;
    const d = Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - spheres[o + 3]);
    if (d >= AROUND_M) continue;
    let k = cityLevelAt(levels, d, 255, 1);
    if (k < 0) continue;
    k = Math.min(levels.length - 1, k + 1);
    const src = levels[k].matrices;
    const dst = levels[k].around!.attribute.array as Float32Array;
    const s = i * 16, t = counts[k]++ * 16;
    for (let e = 0; e < 16; e++) dst[t + e] = src[s + e];
  }
  for (let k = 0; k < levels.length; k++) flush(levels[k].around!, counts[k]);
}

/**
 * Picks what the next frame draws. Once a frame, before any of its passes, with the frame's camera placed.
 * `allRound`: several views are drawn from here (a headset, triple screens), so nothing is dropped for being out of view
 */
export function updateCityScenery(camera: THREE.PerspectiveCamera, allRound = false): void {
  if (!sets.length) return;
  camera.updateMatrixWorld();
  _eye.setFromMatrixPosition(camera.matrixWorld);
  signals?.update(_eye);
  camera.getWorldDirection(_dir);
  const projection = camera.projectionMatrix.elements[0] + camera.projectionMatrix.elements[5] * 7 + (allRound ? 1000 : 0);
  if (dirty || projection !== viewProjection || _eye.distanceToSquared(viewAt) > VIEW_MOVE_M * VIEW_MOVE_M || _dir.dot(viewDir) < VIEW_TURN_COS) {
    viewAt.copy(_eye);
    viewDir.copy(_dir);
    viewProjection = projection;
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse.copy(camera.matrixWorld).invert());
    _frustum.setFromProjectionMatrix(_projScreen, camera.coordinateSystem, camera.reversedDepth);
    _frustum.planes.forEach((p, i) => _planes.set([p.normal.x, p.normal.y, p.normal.z, p.constant], i * 4));
    for (const set of sets) select(set, _eye, allRound ? null : _planes, reach);
  }
  if (dirty || _eye.distanceToSquared(aroundAt) > AROUND_MOVE_M * AROUND_MOVE_M) {
    aroundAt.copy(_eye);
    for (const set of sets) selectAround(set, _eye);
  }
  dirty = false;
}

/** Forgets the city of a previous circuit (its meshes are disposed with the scene) */
export function resetCityScenery(): void {
  sets = [];
  signals = null;
  covered = false;
  dirty = true;
  viewAt.set(Infinity, 0, 0);
  aroundAt.set(Infinity, 0, 0);
}

/** For checks: how many placements the view draws, and of how many */
export function cityCounts(): { sets: number; placements: number; drawn: number } {
  let placements = 0, drawn = 0;
  for (const s of sets) {
    placements += s.count;
    for (const l of s.levels) drawn += l.view.count;
  }
  return { sets: sets.length, placements, drawn };
}
