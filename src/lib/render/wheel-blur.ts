import * as THREE from "three";
import { whenNodePatchesStart } from "./node-patches";
import { behindRim, rimLook, rimReach, type RimLook, type RimOptions, type RimPart } from "./wheel-blur-rim";

/*
 * Wheels at speed. A wheel turns about 200° per frame at 250 km/h, so its spokes strobe: they stand still, crawl or
 * turn backwards. Two things stop it (driven from corner-rig.ts `updateCorners`):
 *  - the spin drawn each frame is capped (SPIN_CAP_RAD, under half the spacing of a seven-spoke wheel), so spokes
 *    never jump far enough to read as turning backwards;
 *  - above about 30 km/h the solid rim gives way to a blurred one: the car's own blurred rim where its model has one
 *    (`WHEEL_xx_RIMBLUR`, ported from the mod's RIM_BLUR meshes, which the mod shows above 30 km/h), else one worked
 *    out from the rim itself, averaged round its axle (wheel-blur-rim.ts).
 * The player's car (and any car with its own materials) crossfades: the blurred rim fades in from BLUR_ON_MS to
 * BLUR_FULL_MS, and the solid rim goes once it is half in. The AI field's cars share their materials (one instanced
 * draw for all of them), so they switch at the middle of that range, with a little hysteresis.
 * Brake discs, callipers and hubs stay as they are. `?wheelblur=off` leaves wheels as they were (no cap, no blur).
 */

/** Rim speed (m/s at the tyre's radius) where the blurred rim starts to show, and where it is fully in */
export const BLUR_ON_MS = 6.5;
export const BLUR_FULL_MS = 10.5;
/** The most a wheel's drawn spin moves in one frame (rad) */
export const SPIN_CAP_RAD = 0.4;
/** What stays when the rim blurs (discs, callipers, hubs but not hubcaps, nuts) */
const KEEP_RE = /disc|disk|brake|rotor|calip|(^|[^a-z])hub(?!cap)|nut|bolt|valve|upright|susp/i;
/** A blurred rim whose pictures are no larger than this (px) has only flat colour on it: the MX-5 Cup's are 16 */
const FLAT_PICTURE_PX = 16;

export function wheelBlurRequested(): boolean {
  return typeof window === "undefined" || new URLSearchParams(window.location.search).get("wheelblur") !== "off";
}

export interface WheelBlur {
  /** The rim parts that go at speed (a group made for them in the spin group) */
  solid: THREE.Object3D;
  /** The blurred rim: the model's own, or the one worked out from the rim */
  blurred: THREE.Object3D;
  /**
   * Materials whose opacity follows the blur (the car's own copies), with their own opacity, and the amount of blur at
   * which they reach it (1 where not given); empty: switched whole
   */
  fade: { material: THREE.Material; opacity: number; fullAt?: number }[];
  /** The blurred rim's opaque layers (its base and lip, under the blended spokes): switched with the solid rim */
  switched: THREE.Object3D[];
  /** The solid rim goes at speed: the blurred one stands in for it */
  hideSolid: boolean;
  /** The rim the blurred one was worked out from (absent: the model's own), to work it out again in another livery */
  rim?: { parts: RimPart[]; options: RimOptions };
  /** Shown now (the switched kind's state, for its hysteresis) */
  on: boolean;
}

const names = (o: THREE.Object3D) => {
  const m = (o as THREE.Mesh).material;
  return [o.name, ...(Array.isArray(m) ? m : m ? [m] : []).map((x) => x.name ?? "")].join(" ");
};

/** Shared materials of the worked-out rims for cars that share their materials, by finish */
const sharedRims = new Map<string, THREE.MeshStandardMaterial>();
// Those made before a WebGPU session carry none of its patches: made again for it
whenNodePatchesStart(() => sharedRims.clear());

function rimMaterial(look: RimLook, own: boolean): THREE.MeshStandardMaterial {
  const key = `${look.metalness}:${look.roughness}`;
  const cached = own ? null : sharedRims.get(key);
  if (cached) return cached;
  // Colour and opacity are the geometry's, so one material serves every rim of a finish. It writes depth and is drawn
  // ahead of the other see-through things (RIM_RENDER_ORDER), which then lie over it where they are nearer
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true,
    metalness: look.metalness,
    roughness: look.roughness,
    transparent: true,
    opacity: own ? 0 : 1,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });
  m.name = "lc-wheel-blur-disc";
  if (!own) sharedRims.set(key, m);
  return m;
}

/** After the ground's contact shadows (-1), before glass, smoke, spray and the lines drawn on the road */
const RIM_RENDER_ORDER = -0.5;

/** Whether a model's blurred rim has a picture on it, not only flat colour */
function pictured(node: THREE.Object3D): boolean {
  let found = false;
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[]) {
      const image = m.map?.image as { width?: number; height?: number } | undefined;
      if (m.map && !(image && (image.width ?? 0) <= FLAT_PICTURE_PX && (image.height ?? 0) <= FLAT_PICTURE_PX)) found = true;
    }
  });
  return found;
}

/**
 * Sets up a corner's blur: the solid rim's parts are gathered into a group of their own inside `spin`, and the blurred
 * rim is the model's `<wheelName>_RIMBLUR` or one worked out from those parts. `ownMaterials`: the car's materials are
 * its own (not shared with the AI field's pool), so the blur can fade. `colour`: the rim's colour where the car's file
 * gives it, for a picture that can't be read. Null: nothing to blur.
 */
export function attachWheelBlur(
  spin: THREE.Object3D,
  wheelName: string,
  opts: { isLeft: boolean; tyreRadiusM: number; ownMaterials: boolean; colour?: readonly [number, number, number]; ownBlur?: boolean }
): WheelBlur | null {
  let blurNode = spin.getObjectByName(`${wheelName}_RIMBLUR`) ?? null;
  // The model's blurred rim never draws at rest, nor at all with the blur off
  if (blurNode) blurNode.visible = false;
  if (!wheelBlurRequested()) return null;
  spin.updateWorldMatrix(true, true);
  // The rim materials the model's blurred rim stands in for (the port's `hides`: the parts under the mod's RIM_xx);
  // without the list, every rim part but the discs, callipers and hubs
  const hides = blurNode?.userData?.hides as string[] | undefined;
  const hidden = Array.isArray(hides) && hides.length > 0 ? new Set(hides) : null;
  // A flat disc is not this rim spinning: worked out from the rim instead, over the same parts
  if (blurNode && (opts.ownBlur === false || !pictured(blurNode))) {
    blurNode.removeFromParent();
    blurNode = null;
  }
  const solidMeshes: THREE.Mesh[] = [];
  const kept: THREE.Mesh[] = [];
  spin.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.name.endsWith("_TYRE")) return;
    for (let p: THREE.Object3D | null = o; p && p !== spin; p = p.parent) if (p === blurNode) return;
    if (hidden) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (!mats.every((m) => hidden.has(m.name))) return;
    } else if (KEEP_RE.test(names(o))) {
      kept.push(mesh);
      return;
    }
    solidMeshes.push(mesh);
  });
  const toSpin = new THREE.Matrix4().copy(spin.matrixWorld).invert();
  const partOf = (mesh: THREE.Mesh): RimPart => ({ mesh, toSpin: new THREE.Matrix4().multiplyMatrices(toSpin, mesh.matrixWorld) });
  // A rim that goes by a hub's name is all there is (the BMW M4 GT3's `Tire_Hub`): what reaches as far as a rim does
  if (solidMeshes.length === 0 && !hidden) {
    solidMeshes.push(...kept.filter((m) => !/disc|disk|brake|rotor|calip/i.test(names(m)) && rimReach([partOf(m)]) > 0.55 * opts.tyreRadiusM));
  }
  if (solidMeshes.length === 0) return null;
  // Without the model's own list, a brake disc it doesn't name is told by its shape
  if (!blurNode && !hidden) {
    const parts = solidMeshes.map(partOf);
    const behind = behindRim(parts, opts.isLeft);
    if (behind.size) solidMeshes.splice(0, solidMeshes.length, ...parts.filter((p) => !behind.has(p)).map((p) => p.mesh));
  }
  const solid = new THREE.Group();
  solid.name = `${wheelName}_SOLID`;
  spin.add(solid);
  solid.updateWorldMatrix(true, false);
  for (const m of solidMeshes) solid.attach(m);

  const fade: WheelBlur["fade"] = [];
  const switched: THREE.Object3D[] = [];
  let blurred: THREE.Object3D;
  let rim: WheelBlur["rim"];
  if (blurNode) {
    blurred = blurNode;
    blurNode.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      // An opaque layer is switched; a blended one fades on a car with its own materials
      if (!mats.some((m) => m.transparent)) {
        switched.push(mesh);
        return;
      }
      if (!opts.ownMaterials) return;
      const own = mats.map((m) => {
        const c = m.clone();
        fade.push({ material: c, opacity: m.opacity });
        return c;
      });
      mesh.material = Array.isArray(mesh.material) ? own : own[0];
    });
  } else {
    const parts = solidMeshes.map(partOf);
    const options: RimOptions = { isLeft: opts.isLeft, limitM: 0.9 * opts.tyreRadiusM, colour: opts.colour };
    const look = rimLook(parts, options);
    if (!look) {
      solid.parent?.remove(solid);
      for (const m of solidMeshes) spin.attach(m);
      return null;
    }
    const material = rimMaterial(look, opts.ownMaterials);
    const disc = new THREE.Mesh(look.geometry, material);
    disc.name = `${wheelName}_BLURDISC`;
    disc.renderOrder = RIM_RENDER_ORDER;
    // Shaded as the rim it stands in for: without it the disc stayed sunlit in another car's shadow
    disc.receiveShadow = true;
    spin.add(disc);
    blurred = disc;
    // Fully in by the time the solid rim goes, or the wheel would be see-through between the two
    if (opts.ownMaterials) fade.push({ material, opacity: 1, fullAt: 0.5 });
    rim = { parts, options };
  }
  blurred.visible = false;
  return { solid, blurred, fade, switched, hideSolid: true, rim, on: false };
}

/** Works the blurred rim out again where the car's own rim has been repainted (a livery put on) */
export function recolourWheelBlur(blur: WheelBlur): void {
  if (!blur.rim) return;
  const look = rimLook(blur.rim.parts, blur.rim.options);
  if (look) (blur.blurred as THREE.Mesh).geometry = look.geometry;
}

/** Releases what the blur made for this car alone (its own materials; the shared ones and the rims' geometry stay) */
export function disposeWheelBlur(blur: WheelBlur): void {
  for (const f of blur.fade) f.material.dispose();
}

/** Shows the blur at `amount` (0 still .. 1 at speed) */
export function updateWheelBlur(blur: WheelBlur, amount: number): void {
  if (blur.fade.length > 0) {
    const half = amount >= 0.5;
    blur.blurred.visible = amount > 0.01;
    blur.solid.visible = !blur.hideSolid || !half;
    for (const s of blur.switched) s.visible = half;
    for (const f of blur.fade) f.material.opacity = f.opacity * Math.min(1, amount / (f.fullAt ?? 1));
    return;
  }
  const on = blur.on ? amount > 0.4 : amount > 0.6;
  if (on === blur.on) return;
  blur.on = on;
  blur.blurred.visible = on;
  blur.solid.visible = !blur.hideSolid || !on;
}
