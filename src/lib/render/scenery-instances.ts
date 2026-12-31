import * as THREE from "three";
import { setStaticShadowLevelSource } from "./static-shadow-epoch";
import { withBasePath } from "@/lib/base-path";
import { ktx2SceneryUrl, phoneSceneryUrl } from "@/lib/ktx2-models";
import { mobileClassGpu } from "@/lib/vr/headset";
import { createGltfLoader, letGoOfModelFile } from "@/lib/render/gltf-loader";
import { acquireKtx2Loader, ktx2Ready, releaseKtx2Loader } from "@/lib/render/ktx2";
import { DETAIL_LAYER, SHADOW_PROXY_LAYER } from "@/lib/render/layers";
import { applySceneryDetail, sceneryKind } from "@/lib/render/scenery-detail";
import { leafShading } from "./leaf-shading";
import { lodFade, lodFadeM, setLodFadeView } from "./lod-fade";
import { registerCutout } from "./alpha-coverage";
import { attachCityScenery, isCityScenery, resetCityScenery, setCityReach } from "./city-scenery";

/**
 * Trackside scenery that replaces some of a circuit's own (public/tracks/<id>/scenery/*.glb). Each file's root
 * lists in `extras.replaces` the circuit nodes it stands in for; those are hidden once it is in, so if it fails to
 * load the circuit keeps its own.
 *  - Instanced foliage (scripts/tracks/rwanda-official/foliage.mjs): openly licensed trees and shrubs, one EXT_mesh_gpu_instancing
 *    node per 250 m tile, model and level of detail. Each tile's levels go under a THREE.LOD at the tile's centre,
 *    which the renderer switches per camera (main view and mirrors; the shadow pass reuses the main view's pick).
 *    Instances inside a tile are stored in hash order, so drawing the first N of each tile thins it out evenly: that
 *    is how Medium and Low quality draw fewer.
 *  - Generated stands: plain meshes whose concrete and roof materials carry the circuit's
 *    flat scenery names, so they get the same surface detail as its own buildings (scenery-detail.ts).
 */

type Quality = "low" | "medium" | "high";

/** Share of each tile drawn per graphics quality */
const DENSITY: Record<Quality, number> = { high: 1, medium: 0.8, low: 0.5 };
/** How far out a city's models keep their detail per graphics quality (every one is drawn, none thinned out) */
const CITY_REACH: Record<Quality, number> = { high: 1, medium: 0.8, low: 0.6 };

/** Far-level tiles at or beyond this distance sit outside probe (350 m) and mirrors (250-300 m), so they stay on DETAIL_LAYER */
const VIEW_ONLY_FAR_M = 360;
/** Minimum tiles sharing a far-level (geometry, material) before pooling them into one InstancedMesh */
const MIN_BATCH_TILES = 4;
/** Split large pooled buckets into 2x2 spatial quadrants so off-screen halves frustum-cull with tight bounds */
const QUADRANT_SPLIT_TILES = 16;
/**
 * The middle levels are pooled across tiles as well as the far one: one draw per model, level and quadrant instead of
 * one per tile. `?treePool=0` keeps them per tile (checks)
 */
const POOL_MID_LEVELS = typeof window === "undefined" || new URLSearchParams(window.location.search).get("treePool") !== "0";

const MAIN_CAMERA_LAYERS = new THREE.Layers();
MAIN_CAMERA_LAYERS.set(DETAIL_LAYER);

let quality: Quality = "high";
/**
 * Ultra (the `reach` rung): every tile's level switches and its last cut-off pushed this much further out, so the
 * trees keep their near detail and the far ones stay drawn further. The file's tiles hold every tree it has, so this
 * is the furthest density goes without a new foliage file
 */
export const ULTRA_REACH = 1.6;
export const SHORT_SCENERY_REACH = 0.6;
export const SHORT_SCENERY_DENSITY = 0.65;
/** The lowest trackside detail (Very Low) */
export const LEAN_SCENERY_REACH = 0.45;
export const LEAN_SCENERY_DENSITY = 0.35;
let reach = 1;
/** Where `reach` is going: tiles whose levels blend take a new one over a few seconds, or every tree would change at once */
let reachWanted = 1;
const REACH_PER_S = 0.2;
/**
 * High's reach where the levels blend: each tree goes by its own distance there, not by its tile's nearest one, which
 * brought the lighter levels closer than on the other circuits
 */
const BLEND_REACH_HIGH = 1.25;
let blending = false;
let densityScale = 1;
const meshes = new Set<THREE.InstancedMesh>();
const tileLods = new Set<TileLod>();
const farBatches = new Set<FarTileBatch>();

function applyDensity(mesh: THREE.InstancedMesh): void {
  mesh.count = drawnOf(mesh.userData.sceneryFullCount as number, mesh.userData.sceneryShare as number | undefined);
}

/** How many of a list to draw; `share`: how much of the whole one a phone's file holds (scripts/tracks/phone-foliage.mjs) */
function drawnOf(full: number, share = 1): number {
  return Math.max(1, Math.min(full, Math.round((full * DENSITY[quality] * densityScale) / share)));
}

/** Graphics quality: how many of the trees and shrubs to draw (remembered for scenery that loads later) */
export function setSceneryDensity(q: Quality): void {
  quality = q;
  setCityReach(reach * CITY_REACH[q]);
  for (const m of meshes) applyDensity(m);
  for (const b of farBatches) b.dirty = true;
}

/** Auto-quality density multiplier on top of the preset's density (1 normally, SHORT_SCENERY_DENSITY when stepped down) */
export function setSceneryDensityScale(scale: number): void {
  if (scale === densityScale) return;
  densityScale = scale;
  for (const m of meshes) applyDensity(m);
  for (const b of farBatches) b.dirty = true;
}

/** How far out the trees keep their detail: 1, or ULTRA_REACH on Ultra (remembered for scenery that loads later) */
export function setSceneryReach(scale: number): void {
  reachWanted = scale;
  if (!blending) applyReach(scale);
}

function applyReach(scale: number): void {
  if (scale === reach) return;
  reach = scale;
  setCityReach(scale * CITY_REACH[quality]);
  for (const lod of tileLods) lod.applyReach();
}

/** A scenery file with KTX2 textures; the same name without the `.ktx2` holds WebP, for a device that can't take them */
const KTX2_FILE = /\.ktx2\.glb$/;

/**
 * The scenery GLB's root, or null when it is missing or fails to load (the circuit's own scenery stays). The deploy
 * meshopt-compresses the props and stands (scripts/tracks/compress-track-glb.mjs), so the loader takes both kinds.
 */
export async function loadSceneryInstances(url: string, onProgress?: (event: ProgressEvent) => void): Promise<THREE.Object3D | null> {
  // Listed in ktx2-models.ts, or named `.ktx2.glb` by the track data itself
  const ktx2 = ktx2SceneryUrl(url) ?? (KTX2_FILE.test(url) ? url : undefined);
  const phone = mobileClassGpu() ? phoneSceneryUrl(url) : undefined;
  for (const file of [phone, ktx2]) {
    if (!file || !acquireKtx2Loader()) continue;
    try {
      const [gltf] = await Promise.all([createGltfLoader().loadAsync(withBasePath(file), onProgress), ktx2Ready()]);
      letGoOfModelFile(gltf);
      return gltf.scene;
    } catch (err) {
      console.warn("[scenery] %s did not load; trying its next one:", file, err);
    } finally {
      releaseKtx2Loader();
    }
  }
  const plain = url.replace(KTX2_FILE, ".glb");
  try {
    const gltf = await createGltfLoader().loadAsync(withBasePath(plain), onProgress);
    letGoOfModelFile(gltf);
    return gltf.scene;
  } catch (err) {
    console.warn("[scenery] %s did not load; keeping the circuit's own scenery it replaces:", plain, err);
    return null;
  }
}

/**
 * Adds the scenery under the circuit's root and hides what it replaces. Shadows and culling are set per tile:
 * each tile's bounding sphere covers only its own instances, so tiles out of view (or out of the sun's shadow
 * cascades) are skipped. Plain meshes get one copy of each flat scenery material, patched with their own foot
 * height (the stands stand between 20 and 90 m up the hill).
 */
export function attachSceneryInstances(trackRoot: THREE.Object3D, scenery: THREE.Object3D): void {
  if (isCityScenery(scenery)) {
    attachCityScenery(trackRoot, scenery);
    return;
  }
  let replaces: string[] = [];
  let share: number | undefined;
  scenery.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tiles = new Map<string, TileLevel[]>();
  const faded = new Map<string, THREE.Material>();
  /** Where each tile's last level ends */
  const ends = new Map<string, number>();
  scenery.traverse(({ userData: { tile, until, share: kept } }) => {
    if (typeof kept === "number") share = kept;
    if (typeof tile === "string" && typeof until === "number") ends.set(tile, Math.max(until, ends.get(tile) ?? 0));
  });
  scenery.traverse((obj) => {
    const lod = obj.userData as Partial<TileLevel["extras"]>;
    if (typeof lod.tile === "string" && typeof lod.level === "number") {
      if (!tiles.has(lod.tile)) tiles.set(lod.tile, []);
      tiles.get(lod.tile)!.push({ obj, extras: lod as TileLevel["extras"] });
    }
    const r = obj.userData?.replaces;
    if (Array.isArray(r)) replaces = r.filter((x): x is string => typeof x === "string");
    const mesh = obj as THREE.InstancedMesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (!mesh.isInstancedMesh) {
      const baseY = box.setFromObject(mesh).min.y;
      const detail = (mat: THREE.Material) => {
        if (!sceneryKind(mat)) return mat;
        const own = mat.clone();
        applySceneryDetail(own, { baseY });
        return own;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(detail) : detail(mesh.material);
      return;
    }
    mesh.frustumCulled = true;
    mesh.userData.sceneryFullCount = mesh.count;
    mesh.userData.sceneryShare = share;
    mesh.computeBoundingSphere();
    const extras = tileExtras(obj, scenery);
    if (extras?.fade) {
      plainMaterials.set(mesh, mesh.material);
      const last = extras.until === ends.get(extras.tile!);
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => fadedMaterial(m, extras, last, faded)) : fadedMaterial(mesh.material, extras, last, faded);
    }
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      // Leaf cards are alpha-tested and seen from both sides
      mat.side = THREE.DoubleSide;
      leafShading(mat);
      registerCutout(mat);
    }
    meshes.add(mesh);
    applyDensity(mesh);
  });
  const tileLods: { lod: TileLod; levels: TileLevel[] }[] = [];
  for (const levels of tiles.values()) {
    const lod = groupTileLevels(levels);
    if (lod) tileLods.push({ lod, levels });
  }
  groupTileRegions(tileLods.map((x) => x.lod));
  poolTileShadows(scenery, tileLods);
  poolFarTileLevels(scenery, tileLods);
  if (faded.size > 0) {
    blending = true;
    scenery.add(new FadeViewLod());
  }
  for (const name of replaces) {
    const node = trackRoot.getObjectByName(name);
    if (node) node.visible = false;
  }
  scenery.name = scenery.name || "Scenery_Instances";
  trackRoot.add(scenery);
}

/** A blending mesh's material as the file has it: what its shadow is cast with */
const plainMaterials = new WeakMap<THREE.Object3D, THREE.Material | THREE.Material[]>();

/** The tile extras a mesh stands under: its own node's, or the tile's above it (a tree's bark and leaves share a node there) */
function tileExtras(obj: THREE.Object3D, root: THREE.Object3D): Partial<TileLevel["extras"]> | undefined {
  for (let o: THREE.Object3D | null = obj; o && o !== root; o = o.parent) if (typeof o.userData.tile === "string") return o.userData;
  return undefined;
}

/** A material's copy for one level's range of distances (lod-fade.ts), shared by the tiles whose level has the same */
function fadedMaterial(mat: THREE.Material, { from = 0, until }: Partial<TileLevel["extras"]>, last: boolean, made: Map<string, THREE.Material>): THREE.Material {
  const key = `${mat.uuid}|${from}|${until ?? ""}|${last ? 1 : 0}`;
  let own = made.get(key);
  if (!own) {
    own = mat.clone();
    leafShading(own);
    lodFade(own, from, until ?? Infinity, last);
    made.set(key, own);
  }
  return own;
}

/**
 * A circuit's own meshes with the same `tile` / `level` / `from` / `until` node extras as the foliage's: rails, posts and
 * fences of a long lap, drawn in full near the camera, lighter further out and not at all past `until`. Several meshes
 * may share a tile's level. Shadows stay as the circuit's own rules set them.
 */
export function attachCircuitTiles(trackRoot: THREE.Object3D): void {
  const found = new Map<string, Map<number, TileLevel>>();
  const nodes: THREE.Object3D[] = [];
  trackRoot.traverse((o) => {
    const x = o.userData as Partial<TileLevel["extras"]>;
    if (typeof x.tile === "string" && typeof x.level === "number" && typeof x.from === "number") nodes.push(o);
  });
  if (nodes.length === 0) return;
  trackRoot.updateMatrixWorld(true);
  for (const node of nodes) {
    const x = node.userData as TileLevel["extras"];
    let levels = found.get(x.tile);
    if (!levels) found.set(x.tile, (levels = new Map()));
    let level = levels.get(x.level);
    if (!level) {
      const obj = new THREE.Group();
      obj.name = `${x.tile}_L${x.level}`;
      node.parent!.add(obj);
      obj.updateMatrixWorld(true);
      levels.set(x.level, (level = { obj, extras: { ...x, shadow: true } }));
    }
    level.obj.add(node);
  }
  const lods: TileLod[] = [];
  for (const levels of found.values()) {
    const casts = new Map<THREE.Object3D, boolean>();
    for (const { obj } of levels.values()) obj.traverse((o) => casts.set(o, o.castShadow));
    const lod = groupTileLevels([...levels.values()]);
    if (lod) lods.push(lod);
    for (const [o, cast] of casts) o.castShadow = cast;
  }
  groupTileRegions(lods);
}

/** One level of a foliage tile, with its node extras from scripts/tracks/rwanda-official/foliage.mjs */
interface TileLevel {
  obj: THREE.Object3D;
  extras: {
    tile: string;
    level: number;
    from: number;
    until?: number;
    shadow: boolean;
    shadowFrom?: number;
    pool?: boolean;
    /** The levels blend into each other tree by tree (lod-fade.ts); each level then gives its `until` as well as its `from` */
    fade?: boolean;
  };
}

/** One tile's slice inside a pooled far-level InstancedMesh (instances stay in hash order for even density thinning) */
interface FarBatchSlot {
  batch: FarTileBatch;
  fullCount: number;
  share: number | undefined;
  matrices: Float32Array;
  colors: Float32Array | null;
  active: boolean;
}

/**
 * Pools one non-shadow far LOD level shared across many foliage tiles (e.g. RISE's 175 Acacia_LOD3 tiles -> 2 draws,
 * 143 Shrub_LOD1 tiles -> 1 draw) into a single InstancedMesh repacked only when a tile crosses its LOD boundary or
 * graphics density changes. Starts at `count = 0` so pre-frame TV occlusion rays (`SegmentOccluder`) never double-count it.
 */
class FarTileBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly slots: FarBatchSlot[] = [];
  dirty = false;

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
    hasColors: boolean,
    viewOnly: boolean,
    name: string,
    castShadow = false
  ) {
    const pool = new THREE.InstancedMesh(geometry, material, capacity);
    pool.name = name;
    pool.castShadow = castShadow;
    pool.receiveShadow = true;
    pool.frustumCulled = true;
    pool.count = 0;
    // Static usage: the buffers change only when sync() repacks them, which bumps their versions. WebGPU re-uploads a
    // dynamic-usage buffer on every frame (every render, in three) that draws it: ~4 MB a frame for RISE's batches.
    // WebGL takes the usage as a hint only
    if (hasColors) pool.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    if (viewOnly) pool.layers.set(DETAIL_LAYER);
    pool.onBeforeRender = () => this.sync();
    this.mesh = pool;
  }

  sync(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const matDst = this.mesh.instanceMatrix.array as Float32Array;
    const colDst = this.mesh.instanceColor ? (this.mesh.instanceColor.array as Float32Array) : null;
    let written = 0;
    for (const slot of this.slots) {
      if (!slot.active) continue;
      const keep = drawnOf(slot.fullCount, slot.share);
      matDst.set(slot.matrices.subarray(0, keep * 16), written * 16);
      if (colDst) {
        if (slot.colors) {
          colDst.set(slot.colors.subarray(0, keep * 3), written * 3);
        } else {
          colDst.fill(1, written * 3, (written + keep) * 3);
        }
      }
      written += keep;
    }
    this.mesh.count = written;
    if (written > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, written * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.clearUpdateRanges();
        this.mesh.instanceColor.addUpdateRange(0, written * 3);
        this.mesh.instanceColor.needsUpdate = true;
      }
    }
  }
}

/** Hysteresis on the switch distances, so a camera near one doesn't flicker between levels */
const LOD_HYSTERESIS = 0.08;

const _camPos = new THREE.Vector3();

/**
 * A THREE.LOD that measures from the camera to the nearest point of its tile's trees (their box), not to the tile's
 * centre: in a 250 m tile a tree can stand 177 m from the centre, which would keep full detail far out to be sure
 * of it close in. The level pick is THREE.LOD's own, with its hysteresis.
 */
class TileLod extends THREE.LOD {
  readonly box = new THREE.Box3();
  /** The levels drawn through pooled batches (by index in `this.levels`), with this tile's slots in them */
  readonly pooled = new Map<number, FarBatchSlot[]>();
  /** The pooled level the main view last picked (-1: none) */
  private pooledActive = -1;
  /** Levels blend tree by tree (lod-fade.ts): every level some tree of the tile may need is on, more than one at a time */
  fade = false;
  /** A blending tile's shadow casters (`poolTileShadows`) */
  readonly shadowSlots: FarBatchSlot[] = [];
  /** Each level's switch distance as the file sets it (`reach` scales them) */
  baseDistances: number[] = [];

  applyReach(): void {
    for (let i = 0; i < this.levels.length; i++) this.levels[i].distance = (this.baseDistances[i] ?? this.levels[i].distance) * reach;
  }

  /** Per level: whether it holds a shadow caster (found on first use) */
  private castsByLevel: boolean[] = [];
  /** The level the sun's cached static shadows last saw */
  shadowLevel = -1;

  casts(level: number): boolean {
    const object = this.levels[level]?.object;
    if (!object) return false;
    let casts = this.castsByLevel[level];
    if (casts === undefined) {
      casts = false;
      object.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.castShadow) casts = true;
      });
      this.castsByLevel[level] = casts;
    }
    return casts;
  }

  /** The main view's levels, from the nearest and the furthest corner of the tile's trees */
  private updateFading(camera: THREE.Camera): void {
    // The other cameras draw the main view's levels: the trees' own shader measures from it for them too
    if (!camera.layers.test(MAIN_CAMERA_LAYERS)) return;
    _camPos.setFromMatrixPosition(camera.matrixWorld);
    const zoom = (camera as THREE.PerspectiveCamera).zoom ?? 1;
    const { min, max } = this.box;
    const near = this.box.distanceToPoint(_camPos) / zoom;
    const far =
      Math.hypot(
        Math.max(_camPos.x - min.x, max.x - _camPos.x),
        Math.max(_camPos.y - min.y, max.y - _camPos.y),
        Math.max(_camPos.z - min.z, max.z - _camPos.z)
      ) / zoom;
    const levels = this.levels;
    const spread = (i: number) => lodFadeM(this.baseDistances[i]) * reach;
    let picked = 0;
    for (let i = 0; i < levels.length; i++) {
      const { object, distance } = levels[i];
      if (near >= distance) picked = i;
      const on = far > distance - spread(i) && near < (i + 1 < levels.length ? levels[i + 1].distance + spread(i + 1) : Infinity);
      object.visible = on;
      for (const slot of this.pooled.get(i) ?? []) {
        if (slot.active === on) continue;
        slot.active = on;
        slot.batch.dirty = true;
      }
    }
    (this as unknown as { _currentLevel: number })._currentLevel = picked;
    const casts = near * zoom <= shadowReachM * SHADOW_REACH_MARGIN;
    for (const slot of this.shadowSlots) {
      if (slot.active === casts) continue;
      slot.active = casts;
      slot.batch.dirty = true;
    }
  }

  override update(camera: THREE.Camera): void {
    const levels = this.levels;
    if (levels.length <= 1 && this.pooled.size === 0) return;
    // The sun's shadow cascades keep the view's pick (three's WebGPU renderer runs this for each cascade's camera, high
    // above the circuit; WebGL's shadow pass never does)
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) return;
    if (this.fade) return this.updateFading(camera);
    // A tile with pooled levels keeps the view's pick for the mirrors and reflection faces too: its batches hold the
    // view's picks, so another pick there would draw the tile twice or not at all
    if (this.pooled.size > 0 && !camera.layers.test(MAIN_CAMERA_LAYERS)) return;
    _camPos.setFromMatrixPosition(camera.matrixWorld);
    const distance = this.box.distanceToPoint(_camPos) / ((camera as THREE.PerspectiveCamera).zoom ?? 1);
    levels[0].object.visible = true;
    let i = 1;
    for (; i < levels.length; i++) {
      let levelDistance = levels[i].distance;
      if (levels[i].object.visible) levelDistance -= levelDistance * levels[i].hysteresis;
      if (distance < levelDistance) break;
      levels[i - 1].object.visible = false;
      levels[i].object.visible = true;
    }
    const picked = i - 1;
    (this as unknown as { _currentLevel: number })._currentLevel = picked;
    for (; i < levels.length; i++) levels[i].object.visible = false;

    if (this.pooled.size > 0 && camera.layers.test(MAIN_CAMERA_LAYERS)) {
      const next = this.pooled.has(picked) ? picked : -1;
      if (next !== this.pooledActive) {
        for (const slot of this.pooled.get(this.pooledActive) ?? []) {
          slot.active = false;
          slot.batch.dirty = true;
        }
        for (const slot of this.pooled.get(next) ?? []) {
          slot.active = true;
          slot.batch.dirty = true;
        }
        this.pooledActive = next;
      }
    }
  }
}

/** Side of the squares whose tiles share a region (m) */
const REGION_M = 400;

/**
 * A square of tiles that stop drawing at about the same distance, switched off as one past it. A long lap has thousands
 * of tiles, and three walks every visible node for each camera (the Nordschleife: 16,000 of them, now about 3,000).
 */
class TileRegion extends THREE.LOD {
  readonly box = new THREE.Box3();
  private readonly inner = new THREE.Group();

  constructor(private readonly tiles: TileLod[]) {
    super();
    this.name = "Scenery_Region";
    this.add(this.inner);
    for (const t of tiles) {
      this.box.union(t.box);
      this.inner.add(t);
    }
  }

  override update(camera: THREE.Camera): void {
    // The same cameras as the tiles' own switch: never the sun's, and only the view's where tiles are pooled
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) return;
    if (!camera.layers.test(MAIN_CAMERA_LAYERS) && this.tiles.some((t) => t.fade || t.pooled.size > 0)) return;
    let until = 0;
    for (const t of this.tiles) until = Math.max(until, t.levels[t.levels.length - 1].distance);
    _camPos.setFromMatrixPosition(camera.matrixWorld);
    const near = this.box.distanceToPoint(_camPos) / ((camera as THREE.PerspectiveCamera).zoom ?? 1) <= until;
    // On the way out each tile goes to its last, empty level, which also takes it out of its pools
    if (!near && this.inner.visible) for (const t of this.tiles) t.update(camera);
    this.inner.visible = near;
  }
}

/** Tiles with a last distance (`until`), gathered in regions of `REGION_M`. Before pooling: the pools draw after them */
function groupTileRegions(lods: TileLod[]): void {
  const cells = new Map<string, TileLod[]>();
  const centre = new THREE.Vector3();
  for (const lod of lods) {
    const last = lod.levels[lod.levels.length - 1];
    if (!lod.parent || lod.levels.length < 2 || last.object.children.length > 0 || (last.object as THREE.Mesh).isMesh) continue;
    lod.box.getCenter(centre);
    const reachClass = Math.round(2 * Math.log2(Math.max(1, last.distance)));
    const key = `${lod.parent.uuid}|${reachClass}|${Math.floor(centre.x / REGION_M)}|${Math.floor(centre.z / REGION_M)}`;
    const cell = cells.get(key);
    if (cell) cell.push(lod);
    else cells.set(key, [lod]);
  }
  for (const tiles of cells.values()) {
    if (tiles.length < 2) continue;
    const parent = tiles[0].parent!;
    const region = new TileRegion(tiles);
    parent.add(region);
    region.updateMatrixWorld(true);
  }
}

/** How far the sun's shadows reach (m; golden-hour-environment.ts), and how much further a blending tile's trees already cast */
let shadowReachM = 250;
const SHADOW_REACH_MARGIN = 1.4;

export function setSceneryShadowReach(metres: number): void {
  shadowReachM = metres;
}

/** Whether the scenery's levels blend (the sun's shadows then end softly: golden-hour-environment.ts) */
export function sceneryBlends(): boolean {
  return blending;
}

/**
 * The shadows of blending tiles: every tree casts through one level, the lightest that casts, from the camera to past the
 * end of the sun's shadows, whatever level is drawn. Shadows cast by the drawn levels changed shape with each of them,
 * for a whole tile at once, and ended with the last level that casts, 40 m inside the shadows' reach: woods got their
 * shadows in blocks, in full view. Pooled per model for the whole circuit, on the layer only the sun's camera draws.
 */
function poolTileShadows(scenery: THREE.Object3D, tileLods: { lod: TileLod; levels: TileLevel[] }[]): void {
  scenery.updateMatrixWorld(true);
  _invScenery.copy(scenery.matrixWorld).invert();
  const pools = new Map<string, { lod: TileLod; mesh: THREE.InstancedMesh }[]>();
  for (const { lod, levels } of tileLods) {
    if (!lod.fade) continue;
    const caster = levels.filter((l) => l.extras.shadow !== false).pop();
    caster?.obj.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      const plain = plainMaterials.get(m);
      if (!m.isInstancedMesh || !plain || Array.isArray(plain)) return;
      const key = `${m.geometry.uuid}|${plain.uuid}`;
      const pool = pools.get(key);
      if (pool) pool.push({ lod, mesh: m });
      else pools.set(key, [{ lod, mesh: m }]);
    });
    for (const { obj } of levels) obj.traverse((o) => (o.castShadow = false));
  }
  const batches: FarTileBatch[] = [];
  for (const list of pools.values()) {
    const { geometry, name } = list[0].mesh;
    // (seen from the sun, leaf cards have two sides as well)
    const material = plainMaterials.get(list[0].mesh) as THREE.Material;
    material.side = THREE.DoubleSide;
    let capacity = 0;
    for (const { mesh } of list) capacity += (mesh.userData.sceneryFullCount as number) || mesh.count;
    const batch = new FarTileBatch(geometry, material, capacity, false, false, `${name || "Scenery"}_Shadows`, true);
    batch.mesh.receiveShadow = false;
    batch.mesh.layers.set(SHADOW_PROXY_LAYER);
    // Its trees are always the ones round the camera
    batch.mesh.frustumCulled = false;
    for (const { lod, mesh } of list) {
      const slot: FarBatchSlot = { batch, ...instancesIn(mesh, _invScenery), colors: null, active: false };
      batch.slots.push(slot);
      lod.shadowSlots.push(slot);
    }
    farBatches.add(batch);
    batches.push(batch);
  }
  if (batches.length === 0) return;
  scenery.add(new FarBatchSyncLod(batches));
  for (const batch of batches) scenery.add(batch.mesh);
}

/** A tile mesh's instances in the frame whose inverse is `toFrame`, with their box when `box` is given */
function instancesIn(m: THREE.InstancedMesh, toFrame: THREE.Matrix4, box?: THREE.Box3): Pick<FarBatchSlot, "fullCount" | "share" | "matrices"> {
  const fullCount = (m.userData.sceneryFullCount as number) || m.count;
  const matrices = new Float32Array(fullCount * 16);
  _toScenery.multiplyMatrices(toFrame, m.matrixWorld);
  for (let i = 0; i < fullCount; i++) {
    m.getMatrixAt(i, _instMat);
    _worldMat.multiplyMatrices(_toScenery, _instMat);
    _worldMat.toArray(matrices, i * 16);
    if (box && m.geometry.boundingBox) box.union(_instBox.copy(m.geometry.boundingBox).applyMatrix4(_worldMat));
  }
  return { fullCount, share: m.userData.sceneryShare as number | undefined, matrices };
}

/**
 * Puts a tile's levels under a TileLod at the tile's centre (each level offset back, so nothing moves): level 0
 * near, the lighter ones from their `from` distance to the tile's trees, nothing past `until`. Only the levels
 * marked so cast shadows; a level with `shadowFrom` casts through a shadow-only copy of that level's instances.
 * Levels past 0 start hidden, so passes that run before the first frame (the TV cameras' occlusion rays) see the
 * trees once, not once per level.
 */
function groupTileLevels(levels: TileLevel[]): TileLod | null {
  levels.sort((a, b) => a.extras.level - b.extras.level);
  const first = levels[0].obj;
  const parent = first.parent;
  if (!parent) return null;
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  first.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (!m.isMesh) return;
    if (m.isInstancedMesh) m.computeBoundingBox();
    else if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    box.union(part.copy(m.isInstancedMesh ? m.boundingBox! : m.geometry.boundingBox!).applyMatrix4(m.matrixWorld));
  });
  if (box.isEmpty()) return null;
  const centre = box.getCenter(new THREE.Vector3());
  const lod = new TileLod();
  lod.fade = levels.every((l) => l.extras.fade === true);
  lod.box.copy(box);
  lod.name = `Scenery_Tile_${levels[0].extras.tile}`;
  lod.position.copy(centre);
  parent.add(lod);
  for (const { obj, extras } of levels) {
    obj.position.sub(centre);
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.castShadow = extras.shadow !== false;
    });
    if (extras.level > 0) obj.visible = false;
    lod.addLevel(obj, extras.from, LOD_HYSTERESIS);
  }
  for (const { obj, extras } of levels) {
    // (a blending tile's shadows are all `poolTileShadows`'s)
    const source = extras.shadowFrom === undefined || lod.fade ? undefined : levels.find((l) => l.extras.level === extras.shadowFrom);
    if (source) addShadowProxies(obj, source.obj);
  }
  const last = levels[levels.length - 1].extras;
  if (typeof last.until === "number") lod.addLevel(new THREE.Object3D(), last.until, LOD_HYSTERESIS);
  lod.baseDistances = lod.levels.map((l) => l.distance);
  lod.applyReach();
  tileLods.add(lod);
  lod.updateMatrixWorld(true);
  return lod;
}

const _invScenery = new THREE.Matrix4();
const _toScenery = new THREE.Matrix4();
const _instMat = new THREE.Matrix4();
const _worldMat = new THREE.Matrix4();
const _instBox = new THREE.Box3();
const _tileCentre = new THREE.Vector3();

/**
 * Tells the blending levels' shader where the main view is, on each of its passes (a THREE.LOD for its per-camera call),
 * and moves `reach` to the one wanted
 */
class FadeViewLod extends THREE.LOD {
  private last = 0;

  constructor() {
    super();
    this.name = "Scenery_FadeView";
  }

  override update(camera: THREE.Camera): void {
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera || !camera.layers.test(MAIN_CAMERA_LAYERS)) return;
    const now = performance.now();
    const step = (REACH_PER_S * Math.min(100, now - this.last)) / 1000;
    this.last = now;
    const wanted = quality === "high" ? Math.max(BLEND_REACH_HIGH, reachWanted) : reachWanted;
    applyReach(reach + THREE.MathUtils.clamp(wanted - reach, -step, step));
    setLodFadeView(_camPos.setFromMatrixPosition(camera.matrixWorld), 1 / (((camera as THREE.PerspectiveCamera).zoom ?? 1) * reach));
  }
}

/**
 * Zero-geometry LOD node inserted right after all TileLods and right before the pooled FarTileBatch meshes under
 * `scenery`. Three.js calls `LOD.update(camera)` in child order during `projectObject`, before `objects.update(mesh)`
 * uploads `instanceMatrix` / `instanceColor` — so dirty batches repack and upload in the same frame instead of one
 * pass late.
 */
class FarBatchSyncLod extends THREE.LOD {
  constructor(private readonly batches: FarTileBatch[]) {
    super();
    this.name = "Scenery_FarBatchSync";
    this.frustumCulled = false;
  }

  override update(camera: THREE.Camera): void {
    if (!camera.layers.test(MAIN_CAMERA_LAYERS)) return;
    for (const batch of this.batches) batch.sync();
  }
}

/**
 * Collapses non-shadow far-most foliage levels shared across tiles into pooled InstancedMeshes per (geometry, material)
 * pair (split into 2x2 spatial quadrants when >= 16 tiles so behind-camera halves frustum-cull cleanly). Each pooled tile
 * keeps an empty placeholder in its TileLod so LOD switching and hysteresis work identically.
 */
function poolFarTileLevels(scenery: THREE.Object3D, tileLods: { lod: TileLod; levels: TileLevel[] }[]): void {
  scenery.updateMatrixWorld(true);
  _invScenery.copy(scenery.matrixWorld).invert();
  const createdBatches: FarTileBatch[] = [];

  interface Candidate {
    lod: TileLod;
    levelIndex: number;
    mesh: THREE.InstancedMesh;
    from: number;
    cx: number;
    cz: number;
  }
  const buckets = new Map<string, Candidate[]>();

  // Every level but the nearest (and one with shadow proxies of another level): the far one since the start, the
  // middle ones too (POOL_MID_LEVELS), which is most of a circuit's tree draws. A level that casts keeps casting from
  // its batch, and the sun's cached shadows still hear of its tiles' switches (casts() is read before it is stubbed)
  for (const { lod, levels } of tileLods) {
    // `pool`: a tile that is never close (its first level is already a light one), so that level is pooled as well
    const all = levels[0].extras.pool === true;
    if (levels.length < 2 && !all) continue;
    for (let index = all ? 0 : POOL_MID_LEVELS ? 1 : levels.length - 1; index < levels.length; index++) {
      const level = levels[index];
      if (level.extras.shadowFrom !== undefined) continue;
      if (index === levels.length - 1 && level.extras.shadow !== false && !POOL_MID_LEVELS) continue;
      const insts: THREE.InstancedMesh[] = [];
      let eligible = true;
      level.obj.traverse((o) => {
        const m = o as THREE.InstancedMesh;
        if (!m.isMesh) return;
        if (!m.isInstancedMesh || Array.isArray(m.material) || m.layers.mask !== level.obj.layers.mask) {
          eligible = false;
          return;
        }
        insts.push(m);
      });
      if (!eligible || insts.length === 0) continue;
      lod.box.getCenter(_tileCentre);
      const viewOnly = level.extras.from >= VIEW_ONLY_FAR_M;
      const casts = level.extras.shadow !== false && !lod.fade;
      for (const m of insts) {
        const mat = m.material as THREE.Material;
        const key = `${m.geometry.uuid}|${mat.uuid}|${viewOnly ? 1 : 0}|${casts && m.castShadow ? 1 : 0}`;
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push({ lod, levelIndex: index, mesh: m, from: level.extras.from, cx: _tileCentre.x, cz: _tileCentre.z });
      }
    }
  }

  for (const fullList of buckets.values()) {
    if (fullList.length < MIN_BATCH_TILES) continue;

    // Split large tile sets into 2x2 quadrants around their midpoint so off-screen halves frustum-cull with tight bounds
    let groups: Candidate[][];
    if (fullList.length >= QUADRANT_SPLIT_TILES) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const c of fullList) {
        if (c.cx < minX) minX = c.cx;
        if (c.cx > maxX) maxX = c.cx;
        if (c.cz < minZ) minZ = c.cz;
        if (c.cz > maxZ) maxZ = c.cz;
      }
      const midX = 0.5 * (minX + maxX);
      const midZ = 0.5 * (minZ + maxZ);
      const quads: Candidate[][] = [[], [], [], []];
      for (const c of fullList) {
        const q = (c.cx >= midX ? 1 : 0) | (c.cz >= midZ ? 2 : 0);
        quads[q].push(c);
      }
      groups = quads.filter((g) => g.length > 0);
    } else {
      groups = [fullList];
    }

    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const list = groups[gIdx];
      const sample = list[0].mesh;
      const viewOnly = list.every((c) => c.from >= VIEW_ONLY_FAR_M);
      const castShadow = sample.castShadow;
      let capacity = 0;
      let hasColors = false;
      for (const c of list) {
        capacity += (c.mesh.userData.sceneryFullCount as number) || c.mesh.count;
        if (c.mesh.instanceColor) hasColors = true;
      }
      if (capacity === 0) continue;

      if (!sample.geometry.boundingBox) sample.geometry.computeBoundingBox();
      const batchBox = new THREE.Box3();
      const suffix = groups.length > 1 ? `_FarBatch_Q${gIdx}` : "_FarBatch";
      const batch = new FarTileBatch(
        sample.geometry,
        sample.material as THREE.Material,
        capacity,
        hasColors,
        viewOnly,
        `${sample.name || "Scenery"}${suffix}`,
        castShadow
      );

      for (const c of list) {
        const m = c.mesh;
        const { fullCount, share, matrices } = instancesIn(m, _invScenery, batchBox);
        let colors: Float32Array | null = null;
        if (m.instanceColor) {
          colors = new Float32Array(fullCount * 3);
          const src = m.instanceColor.array as Float32Array;
          colors.set(src.subarray(0, fullCount * 3));
        }
        const slot: FarBatchSlot = { batch, fullCount, share, matrices, colors, active: false };
        batch.slots.push(slot);
        // Whether the level casts, found while its meshes are still under it
        c.lod.casts(c.levelIndex);
        let slots = c.lod.pooled.get(c.levelIndex);
        if (!slots) c.lod.pooled.set(c.levelIndex, (slots = []));
        slots.push(slot);

        // Replace the individual tile mesh with nothing (if it was the level root itself, swap in an empty Object3D)
        meshes.delete(m);
        if (c.lod.levels[c.levelIndex].object === m) {
          const stub = new THREE.Object3D();
          stub.name = `${m.name}_Pooled`;
          stub.visible = false;
          c.lod.add(stub);
          c.lod.levels[c.levelIndex].object = stub;
        }
        m.removeFromParent();
      }

      if (!batchBox.isEmpty()) {
        batch.mesh.boundingBox = batchBox;
        batch.mesh.boundingSphere = batchBox.getBoundingSphere(new THREE.Sphere());
      } else {
        batch.mesh.frustumCulled = false;
      }

      farBatches.add(batch);
      createdBatches.push(batch);
    }
  }
  // A level whose meshes all went to the pools keeps no empty nodes for the renderer to walk
  for (const { lod } of tileLods) {
    for (const index of lod.pooled.keys()) {
      const { object } = lod.levels[index];
      let drawn = false;
      object.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) drawn = true;
      });
      if (!drawn) object.clear();
    }
  }
  if (createdBatches.length > 0) {
    // Insert sync node before the batch meshes so projectObject flushes dirty batches before Three uploads their buffers
    scenery.add(new FarBatchSyncLod(createdBatches));
    for (const batch of createdBatches) scenery.add(batch.mesh);
  }
}

/**
 * Shadow-only copies of `source`'s instanced meshes, under `level` (so they show with it): same instances and
 * materials, on the layer only the sun's shadow camera draws.
 */
function addShadowProxies(level: THREE.Object3D, source: THREE.Object3D): void {
  const proxies: THREE.InstancedMesh[] = [];
  source.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (!m.isInstancedMesh) return;
    const proxy = new THREE.InstancedMesh(m.geometry, m.material, m.instanceMatrix.count);
    proxy.name = `${m.name}_ShadowProxy`;
    proxy.instanceMatrix = m.instanceMatrix;
    // Levels share one offset under their LOD: a mesh that is the level itself needs none of its own
    if (m !== source) {
      proxy.position.copy(m.position);
      proxy.quaternion.copy(m.quaternion);
      proxy.scale.copy(m.scale);
    }
    proxy.layers.set(SHADOW_PROXY_LAYER);
    proxy.castShadow = true;
    proxy.receiveShadow = false;
    proxy.frustumCulled = true;
    proxy.userData.sceneryFullCount = m.userData.sceneryFullCount;
    proxy.userData.sceneryShare = m.userData.sceneryShare;
    proxy.computeBoundingSphere();
    meshes.add(proxy);
    applyDensity(proxy);
    proxies.push(proxy);
  });
  for (const p of proxies) level.add(p);
}

/**
 * The sun's cached static shadows (static-shadow-fit.ts), at their shadow pass: each tile whose level has changed since
 * the last one, to or from a level with shadow casters. Compared there, not reported as levels switch: the reflection
 * probe and the mirrors pick levels for their own cameras between the view's passes.
 */
setStaticShadowLevelSource((visit) => {
  for (const lod of tileLods) {
    // (its trees cast the same shadows at every level, from before the shadows reach them)
    if (lod.fade) continue;
    const level = (lod as unknown as { _currentLevel: number })._currentLevel;
    if (level === lod.shadowLevel) continue;
    if (lod.casts(level) || (lod.shadowLevel >= 0 && lod.casts(lod.shadowLevel))) visit(lod.box);
    lod.shadowLevel = level;
  }
});

/** Forget scenery from a previous circuit (its meshes are disposed with the scene) */
export function resetSceneryInstances(): void {
  meshes.clear();
  tileLods.clear();
  farBatches.clear();
  resetCityScenery();
  blending = false;
  applyReach(reachWanted);
}
