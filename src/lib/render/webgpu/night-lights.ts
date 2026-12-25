import * as THREE from "three/webgpu";
import { If, abs, cameraViewMatrix, cross, dot, float, max, normalize, normalView, positionView, renderGroup, smoothstep, uniform, vec4 } from "three/tsl";
import ClusteredLightsNode from "three/examples/jsm/tsl/lighting/ClusteredLightsNode.js";
import type { HeadlightBeam } from "../car-headlights";
import { BEAM_IRRADIANCE_MAX, HEADLIGHT_BEAM_DECAY, LOW_BEAM_GAIN } from "../car-headlights";
import type { NightLightsGpu } from "../night-lights-gpu";
import { BEAM_CULL_M, CONE_OUTER_RAD, CONE_PENUMBRA } from "../opponent-beams";
import { LAMP_MAP_FILL, type VenueLampLight } from "../venue-night-lighting";
import { lowBeamLite } from "./car-light";
import { markComputeUploaded } from "./static-draws";
import type { F, V3 } from "./world-noise";

/*
 * Ultra's night (night-lights-gpu.ts): the circuit's lamps and the other cars' headlights as real spot lights,
 * clustered (three's ClusteredLightsNode): a compute pass per scene render sorts the lights into screen tiles and depth
 * slices, and each lit fragment loops over its own cluster's lights only, so hundreds of lamps cost about what a few
 * do. Lights with a shadow or a projected map are not clustered (they stay ordinary lights on every material).
 *
 * three's ClusteredLighting (examples/jsm/lighting/ClusteredLighting.js), with one change: a shadow map's render (a
 * nested render with the shadow's override material) gets a plain lights node instead of a clustered one, so the
 * shadow atlases (8192 x 2048 with Ultra's cascades) never size a light grid of their own.
 */

type Clustered = ClusteredLightsNode & {
  isClusteredLightsNode: true;
  clusteredLights: THREE.Light[];
  _bufferSize: THREE.Vector2 | null;
  _lightIndexes: unknown;
  updateSize(): void;
  setSize(width: number, height: number): void;
  _renderer: unknown;
  _isWebGLBackend: boolean;
  _compute: unknown;
  _create(clusterCount: number): void;
};
const ClusteredNode = ClusteredLightsNode as unknown as new (maxLights: number, tileSize: number, zSlices: number, perCluster: number) => Clustered;

const MAX_LIGHTS = 1024;
const TILE = 32;
const Z_SLICES = 24;
const PER_CLUSTER = 64;

class NightLighting extends THREE.Lighting {
  private readonly active = new WeakMap<object, number>();
  private readonly nested = new WeakMap<object, THREE.LightsNode[]>();
  private readonly plain = new WeakMap<object, THREE.LightsNode>();

  createNode(lights: THREE.Light[] = []): THREE.LightsNode {
    const node = new ClusteredNode(MAX_LIGHTS, TILE, Z_SLICES, PER_CLUSTER);
    // Its compute uploads both textures every render, before the draws: a lit static draw needs no refresh for them
    const own = node as unknown as { _lightsTexture?: object; _zSliceRangesTexture?: object };
    markComputeUploaded(own._lightsTexture);
    markComputeUploaded(own._zSliceRangesTexture);
    // A grid that grows replaces its storage and moves the node's version, which is in every lit material's cache key:
    // each growth rebuilds every lit material on the draw path (presize below keeps the main view's from growing)
    const create = node._create.bind(node);
    node._create = (clusterCount: number) => {
      if (node._compute !== null) console.info(`[gpu] clustered light grid grew to ${clusterCount} clusters: every lit material builds again`);
      create(clusterCount);
    };
    reuseLastGrid(node);
    shapeBeams(node);
    return (node as unknown as THREE.LightsNode).setLights(lights);
  }

  /**
   * Allocates `scene`'s light grid for the largest view it will draw, before anything lit is compiled. Sized on first
   * use otherwise (the precompile's target), it grew on the first frames drawn larger: every lit material was built
   * again on the draw path, twice after a switch to Ultra (seconds of frozen page; tens on a slower CPU)
   */
  presize(renderer: unknown, scene: THREE.Scene, width: number, height: number): void {
    const node = this.getNode(scene) as unknown as Partial<Clustered>;
    if (node.isClusteredLightsNode !== true) return;
    const n = node as Clustered;
    n._renderer = renderer;
    n._isWebGLBackend = (renderer as { backend?: { isWebGLBackend?: boolean } }).backend?.isWebGLBackend === true;
    n.setSize(width, height);
  }

  getNode(scene: THREE.Scene): THREE.LightsNode {
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean; overrideMaterial?: THREE.Material | null };
    if (s.isScene !== true && s.isGroup !== true) return super.getNode(scene);
    // A shadow map's render draws depth only: no light grid for it
    if (s.overrideMaterial) {
      let node = this.plain.get(scene);
      if (!node) {
        node = new THREE.LightsNode();
        this.plain.set(scene, node);
        (this as unknown as { _track(n: THREE.LightsNode): void })._track(node);
      }
      return node;
    }
    const depth = (this.active.get(scene) ?? 0) - 1;
    if (depth <= 0) return super.getNode(scene);
    let nodes = this.nested.get(scene);
    if (!nodes) this.nested.set(scene, (nodes = []));
    let node = nodes[depth - 1];
    if (!node) {
      node = this.createNode();
      nodes[depth - 1] = node;
      (this as unknown as { _track(n: THREE.LightsNode): void })._track(node);
    }
    return node;
  }

  beginRender(scene: THREE.Scene): void {
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean };
    if (s.isScene === true || s.isGroup === true) this.active.set(scene, (this.active.get(scene) ?? 0) + 1);
    super.beginRender(scene);
    const node = this.getNode(scene) as unknown as Partial<Clustered>;
    if (node.isClusteredLightsNode === true) node.updateSize!();
  }

  finishRender(scene: THREE.Scene): void {
    super.finishRender(scene);
    const s = scene as THREE.Object3D & { isScene?: boolean; isGroup?: boolean };
    if (s.isScene === true || s.isGroup === true) this.active.set(scene, (this.active.get(scene) ?? 1) - 1);
  }
}

/** What the clustered loop reads of a light (three's _getLightData: view space, the spot's direction towards the lamp, scaled) */
interface ClusteredLight {
  viewPosition: V3;
  color: V3;
  decay: F;
  spotDirection: V3;
}
interface DirectLight {
  lightDirection: V3;
  lightColor: V3;
}
/** What of a material's build `setupDirectLight` adds a light to (three's NodeBuilder) */
interface LitBuilder {
  material?: THREE.Material | null;
  context: { reflectedLight: { directSpecular?: V3 }; lightingModel: { clearcoatSpecularDirect?: V3 | null; sheenSpecularDirect?: V3 | null } };
}
interface ClusteredShading {
  _getLightData(index: unknown): ClusteredLight;
  setupLights(builder: LitBuilder, lightNodes: unknown[]): void;
  setupDirectLight(builder: LitBuilder, lightNode: ClusteredShading, lightData: DirectLight): void;
}

/**
 * The inside of the car the camera rides in (m, each from all of it to none): to the sides of its middle (the outside
 * mirrors and a car alongside lie beyond), ahead of the driver's eye (to the end of the bonnet) and behind it. These
 * lights cast no shadow: one from behind shone through the tail and lit the whole cockpit as by day
 */
const CABIN_SIDE_M = [0.95, 1.1] as const;
const CABIN_AHEAD_M = [2.7, 3.1] as const;
const CABIN_BEHIND_M = [1.3, 1.6] as const;

/** The car the camera rides in (NightLightsGpu.setCabin): none in the chase views, the TV cameras and the free camera */
const cabin: { chassis: THREE.Object3D | null; eye: THREE.Vector3 } = { chassis: null, eye: new THREE.Vector3() };
const cabinAt = new THREE.Vector3();
const cabinWorld = new THREE.Matrix4();
const viewToCabin = new THREE.Matrix4();
/** From the view of the camera being drawn (a mirror's too) to the cabin: x to the left of the car's middle, z ahead of the driver's eye */
const toCabin = uniform(new THREE.Matrix4())
  .setGroup(renderGroup)
  .onRenderUpdate(({ camera }: { camera: THREE.Camera | null }) => {
    if (!cabin.chassis || !camera) return viewToCabin.makeTranslation(0, 0, 1e6);
    cabinWorld.copy(cabin.chassis.matrixWorld).setPosition(cabinAt.set(0, cabin.eye.y, cabin.eye.z).applyMatrix4(cabin.chassis.matrixWorld));
    return viewToCabin.multiplyMatrices(cabinWorld.invert(), camera.matrixWorld);
  });

/**
 * The most all the other cars' beams together put on a car's body. High's light the circuit alone, never a car; held
 * each to BEAM_IRRADIANCE_MAX like a board's, three cars close behind burnt a white car's tail to one flat glare. The
 * limit is on the light, before the surface's angle to it, so the body keeps its shape
 */
export const CAR_BEAMS_MAX = 1.4;

/**
 * A car's body or anything else patched as one (car-surface.ts), and a city's traffic (traffic-cars.ts): a white car at
 * the kerb went all white as the others drove past it. `applyNodePatch` has it in the key a build is kept by
 */
const isCarSurface = (material: THREE.Material | null | undefined): boolean => /\|np:(car-surface|traffic-cars)/.test(material?.customProgramCacheKey() ?? "");

/**
 * The light of another car's beam, as High has it (opponent-beams.ts): the low beam's shape, dark above its cut-off,
 * and never more on a surface than BEAM_IRRADIANCE_MAX. As a bare cone it burnt whatever faced it: a car close behind
 * turned the player's cockpit and tail white, a car ahead the boards and barriers beside the road.
 * `room` (a car's body): the share of CAR_BEAMS_MAX the beams before this one left, which it takes its part of
 */
export function otherBeamLight(light: ClusteredLight, { lightDirection, lightColor }: DirectLight, room: Room | null = null): V3 {
  const ray = lightDirection.negate();
  const fwd = normalize(light.spotDirection).negate();
  const right = normalize(cross(fwd, cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz));
  const up = cross(right, fwd);
  // the point's angles off the beam's axis, right and up (tangents in degrees; the cone keeps it ahead of the lamp)
  const ahead = max(dot(ray, fwd), 0.1);
  const shape = lowBeamLite(dot(ray, right).div(ahead).mul(57.29578) as unknown as F, dot(ray, up).div(ahead).mul(57.29578) as unknown as F);
  const shaped = lightColor.mul(shape.mul(LOW_BEAM_GAIN)).toVar();
  const strongest = max(shaped.x, max(shaped.y, shaped.z));
  // ... and none of one from behind inside the car the camera rides in
  const inCabin = toCabin.mul(vec4(positionView, 1)).xyz.toVar();
  const inside = smoothstep(CABIN_SIDE_M[0], CABIN_SIDE_M[1], abs(inCabin.x))
    .oneMinus()
    .mul(smoothstep(CABIN_AHEAD_M[0], CABIN_AHEAD_M[1], inCabin.z).oneMinus())
    .mul(smoothstep(-CABIN_BEHIND_M[1], -CABIN_BEHIND_M[0], inCabin.z));
  const behind = smoothstep(-1, 0, toCabin.mul(vec4(light.viewPosition, 1)).z).oneMinus();
  const seen = inside.mul(behind).oneMinus();
  const facing = max(dot(normalView, lightDirection), 0);
  if (!room) {
    const falling = strongest.mul(facing);
    return shaped.div(falling.div(BEAM_IRRADIANCE_MAX).add(1)).mul(seen) as unknown as V3;
  }
  const over = strongest.div(CAR_BEAMS_MAX).toVar();
  const lit = shaped.div(over.add(1)).mul(room).mul(seen).toVar();
  // (one the surface faces away from takes no part: a car behind left the nose none of an oncoming one's)
  room.mulAssign(over.div(over.add(1)).mul(seen).mul(smoothstep(0, 0.1, facing)).oneMinus());
  return lit as unknown as V3;
}

/**
 * The light each clustered node read last, whose shading is built next. Kept off the node: three takes a node's
 * properties into its cache key, so a light on it had every lit material built again with each one that was built
 */
const lightRead = new WeakMap<object, ClusteredLight>();
/** What the beams so far leave of CAR_BEAMS_MAX (1 before the first): per car material's build and clustered node */
type Room = F & { mulAssign(by: unknown): void };
const roomLeft = new WeakMap<LitBuilder, Map<object, Room>>();

/**
 * Lights the other cars' beams as `otherBeamLight` in the clustered loop, the circuit's lamps as three does. A beam
 * lights a surface as High's do (opponent-beams.ts): no mirror image of the lamp from the material itself. Looking
 * back at a field, every lamp and the road between are seen at a grazing angle, where that image has no limit: a night
 * race's road and barriers were white, wet or dry. (The wet road's own images of the lamps are asphalt.ts's, held to
 * BEAM_SHEEN_MAX.) A beam is told by its fall-off (HEADLIGHT_BEAM_DECAY; a lamp's is 2), so nothing is built again as
 * cars come and go.
 * three upgrade: check ClusteredLightsNode.setupLights still hands each light it reads to `setupDirectLight` next.
 */
function shapeBeams(node: Clustered): void {
  const own = node as unknown as ClusteredShading;
  const read = own._getLightData.bind(node);
  own._getLightData = (index) => {
    const light = read(index);
    lightRead.set(node, light);
    return light;
  };
  const lit = own.setupLights.bind(node);
  own.setupLights = (builder, lightNodes) => {
    // (before the loop over the lights, which is built next: every beam takes its part of the one sum)
    if (isCarSurface(builder.material)) {
      const rooms = roomLeft.get(builder) ?? new Map<object, Room>();
      roomLeft.set(builder, rooms.set(node, float(1).toVar() as unknown as Room));
    }
    lit(builder, lightNodes);
  };
  const direct = own.setupDirectLight.bind(node);
  // (a material's own lights node hands its lights to the scene's: the light read is on the node that hands it)
  own.setupDirectLight = (builder, lightNode, lightData) => {
    const light = lightRead.get(lightNode);
    if (!light) {
      direct(builder, lightNode, lightData);
      return;
    }
    const lightColor = lightData.lightColor.toVar();
    const isBeam = light.decay.lessThan(BEAM_DECAY_BELOW);
    If(isBeam, () => {
      lightColor.assign(otherBeamLight(light, { lightDirection: lightData.lightDirection, lightColor }, roomLeft.get(builder)?.get(lightNode)));
    });
    const { reflectedLight, lightingModel } = builder.context;
    const mirrored = [reflectedLight.directSpecular, lightingModel.clearcoatSpecularDirect, lightingModel.sheenSpecularDirect]
      .filter((sum): sum is V3 => !!sum)
      .map((sum) => ({ sum, before: sum.toVar() }));
    direct(builder, lightNode, { ...lightData, lightColor: lightColor as unknown as V3 });
    If(isBeam, () => {
      for (const { sum, before } of mirrored) sum.assign(before);
    });
  };
}

/** `?profile`: renders that found the light grid as the compute before them left it, and computes run (A/B switch) */
export const lightGridReuse = { enabled: true, reused: 0, computed: 0 };

/**
 * A render whose light grid the node's last compute already made skips the sort and the compute (three runs both in
 * `updateBefore` of every lit render): same frame, same camera with the same matrices and planes, the same grid and
 * storage, the same lights. Ultra's OIT pass is the case: its see-through render follows the opaque one with the same
 * camera (~0.5 ms of sorting 167 lamps and a compute pass, a frame). The grid's buffer and the lights' textures hold
 * what that compute left (a render with this node and another camera in between would have computed again); the
 * uniforms point at the same camera's matrices.
 * three upgrade: check ClusteredLightsNode.updateBefore still reads only the camera, the grid and the lights.
 */
function reuseLastGrid(node: Clustered): void {
  type Frame = { frameId: number; camera: THREE.Camera | null };
  const own = node as unknown as { updateBefore(frame: Frame): void };
  const updateBefore = own.updateBefore.bind(node);
  const view = new Float64Array(16);
  const proj = new Float64Array(16);
  const lights: THREE.Light[] = [];
  let frameId = -1;
  let camera: THREE.Camera | null = null;
  let near = 0;
  let far = 0;
  let width = -1;
  let height = -1;
  let storage: unknown = null;
  let compute: unknown = null;
  const same = (a: Float64Array, b: ArrayLike<number>) => {
    for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  own.updateBefore = (frame: Frame) => {
    const cam = frame.camera as THREE.PerspectiveCamera;
    const list = node.clusteredLights;
    const size = node._bufferSize;
    let hit =
      lightGridReuse.enabled &&
      frame.frameId === frameId &&
      cam === camera &&
      cam.near === near &&
      cam.far === far &&
      size !== null &&
      size.x === width &&
      size.y === height &&
      node._lightIndexes === storage &&
      node._compute === compute &&
      list.length === lights.length &&
      same(view, cam.matrixWorldInverse.elements) &&
      same(proj, cam.projectionMatrix.elements);
    if (hit) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] !== lights[i]) {
          hit = false;
          break;
        }
      }
    }
    if (hit) {
      lightGridReuse.reused++;
      return;
    }
    updateBefore(frame);
    lightGridReuse.computed++;
    frameId = frame.frameId;
    camera = cam;
    near = cam.near;
    far = cam.far;
    width = node._bufferSize?.x ?? -1;
    height = node._bufferSize?.y ?? -1;
    storage = node._lightIndexes;
    compute = node._compute;
    view.set(cam.matrixWorldInverse.elements);
    proj.set(cam.projectionMatrix.elements);
    lights.length = list.length;
    for (let i = 0; i < list.length; i++) lights[i] = list[i];
  };
}

/**
 * Puts clustered lighting on the renderer (before anything lit is built: the materials' lighting is built with it),
 * its grid for `scene` allocated up front for the largest view `size` says the scene will be drawn at
 */
export function installClusteredLighting(renderer: unknown, scene?: THREE.Scene, size?: { width: number; height: number }): void {
  const lighting = new NightLighting();
  (renderer as unknown as { lighting: THREE.Lighting }).lighting = lighting;
  if (new URLSearchParams(window.location.search).has("profile")) (window as unknown as { __lcLightGrid?: unknown }).__lcLightGrid = lightGridReuse;
  if (!scene || !size || !(size.width > 0 && size.height > 0)) return;
  const buffer = new THREE.Vector2();
  (renderer as { getDrawingBufferSize?(v: THREE.Vector2): THREE.Vector2 }).getDrawingBufferSize?.(buffer);
  const w = Math.ceil(Math.max(buffer.x, size.width));
  const h = Math.ceil(Math.max(buffer.y, size.height));
  lighting.presize(renderer, scene, w, h);
  console.info(`[gpu] clustered light grid sized for ${w}x${h}`);
}

/** How many of the other cars' beams get a light (the nearest; the rest light nothing, as beyond the merged eight) */
const BEAM_LIGHTS = 24;
const BEAM_COLOR = 0xf6f9ff;
/** A clustered light that falls off slower than this is a car's beam (HEADLIGHT_BEAM_DECAY), else a lamp (LAMP_DECAY) */
const BEAM_DECAY_BELOW = 1;
const LAMP_DECAY = 2;

export function createNightLights(scene: THREE.Scene): NightLightsGpu {
  const group = new THREE.Group();
  group.name = "UltraNightLights";
  scene.add(group);
  const lamps: { light: THREE.SpotLight; intensity: number }[] = [];
  const beams: THREE.SpotLight[] = [];
  const order: number[] = [];
  const dist: number[] = [];
  let lit = 0;

  const spot = (): THREE.SpotLight => {
    const l = new THREE.SpotLight();
    l.castShadow = false;
    l.matrixAutoUpdate = true;
    group.add(l, l.target);
    return l;
  };

  const api: NightLightsGpu = {
    setLamps(list: readonly VenueLampLight[]) {
      for (const { light } of lamps) {
        group.remove(light, light.target);
        light.dispose();
      }
      lamps.length = 0;
      for (const v of list.slice(0, MAX_LIGHTS - BEAM_LIGHTS)) {
        const l = spot();
        l.position.set(v.x, v.y, v.z);
        l.target.position.set(v.targetX, v.targetY, v.targetZ);
        l.color.copy(v.color);
        l.distance = v.distance;
        l.angle = v.angle;
        l.penumbra = v.penumbra;
        l.decay = LAMP_DECAY;
        l.intensity = 0;
        l.visible = false;
        // The map keeps a share of the pool as fill (LAMP_MAP_FILL): the light brings the rest
        lamps.push({ light: l, intensity: v.intensity * (1 - LAMP_MAP_FILL) });
      }
      console.info(`[gpu] night lights: ${lamps.length} lamps`);
    },
    update(night, list: readonly HeadlightBeam[], beamCount, camera, on, beamShare = 1) {
      lit = 0;
      const k = on ? Math.max(0, Math.min(1, night)) : 0;
      for (const { light, intensity } of lamps) {
        light.visible = k > 0.02;
        light.intensity = intensity * k;
        if (light.visible) lit++;
      }
      // the other cars' beams: the nearest first
      order.length = 0;
      if (on) {
        for (let i = 0; i < beamCount; i++) {
          const b = list[i];
          if (!(b.intensity > 0)) continue;
          const d = b.pos.distanceTo(camera);
          if (d > BEAM_CULL_M) continue;
          dist[i] = d;
          order.push(i);
        }
        order.sort((a, b) => dist[a] - dist[b]);
      }
      const n = Math.min(order.length, BEAM_LIGHTS);
      while (beams.length < n) {
        const l = spot();
        l.color.set(BEAM_COLOR);
        l.angle = CONE_OUTER_RAD;
        l.penumbra = CONE_PENUMBRA;
        l.decay = HEADLIGHT_BEAM_DECAY;
        beams.push(l);
      }
      for (let i = 0; i < beams.length; i++) {
        const l = beams[i];
        if (i >= n) {
          l.visible = false;
          continue;
        }
        const b = list[order[i]];
        l.visible = true;
        l.position.copy(b.pos);
        l.target.position.copy(b.pos).addScaledVector(b.dir, 10);
        l.intensity = b.intensity * beamShare;
        l.distance = Math.max(1, b.range);
        lit++;
      }
    },
    setCabin(chassis, eye) {
      cabin.chassis = chassis;
      if (eye) cabin.eye.copy(eye);
    },
    get litCount() {
      return lit;
    },
    dispose() {
      cabin.chassis = null;
      group.removeFromParent();
      for (const { light } of lamps) light.dispose();
      for (const l of beams) l.dispose();
    },
  };
  return api;
}
