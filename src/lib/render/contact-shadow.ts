import * as THREE from "three";
import type { VehicleModelId } from "@/types/f1";
import { isCornerRigWebGPU, seatCorner, WEBGL_FAR_OPPONENT_CONTACT_SHORTCUT, type WheelSeating } from "./corner-rig";
import { bodyKindOf, type BodyKind } from "@/lib/cars/body-kind";
import { carFxSlotsOf } from "./car-fx-slots";

/**
 * A soft dark footprint under a car, on every graphics preset: the sun's shadow map is too coarse to darken the road
 * right under the floor (and is off on Low), so cars look pasted onto the track. Racing games ground their cars the
 * same way, with a blurred "contact shadow" decal that moves with them. One texture for every car.
 */
const textures: { wide: THREE.CanvasTexture | null; ultra: THREE.CanvasTexture | null } = { wide: null, ultra: null };

/**
 * The footprint's shape, in texels of a 128 texel square: the rounded rectangle's margin across and along the car, its
 * blur, and its corners. The rectangle stands under the car's own outline, so the road is already dark where the body's
 * edge meets it and light again about 0.3 m out. (It used to end 0.3 m inside the body: from a driving view the car hid
 * all of it, and on Low, with no sun shadow, the car hung over the road.) Ultra keeps that narrow one: its screen-space
 * occlusion and sun shadow darken the road round the body, and its darkness is tuned to it.
 */
const SHAPE = {
  wide: { across: 17, along: 12, blur: 7, radius: 16, grow: 11 },
  ultra: { across: 30, along: 24, blur: 14, radius: 18, grow: 22 },
} as const;

function shadowTexture(shape: keyof typeof SHAPE): THREE.CanvasTexture | null {
  const made = textures[shape];
  if (made) return made;
  if (typeof document === "undefined") return null;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  // A rounded rectangle, blurred into the margin: dark under the car, gone by the edge of the quad
  const { across, along, blur, radius, grow: spread } = SHAPE[shape];
  // Typed as always present, but missing from canvases in older Safari
  if (typeof (ctx as { filter?: unknown }).filter === "string") {
    ctx.filter = `blur(${blur}px)`;
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.roundRect(across, along, size - 2 * across, size - 2 * along, radius);
    ctx.fill();
  } else {
    // No canvas filter (older Safari): build the falloff from stacked, growing, faint rounded rectangles instead
    const steps = 14;
    for (let i = steps; i >= 0; i--) {
      const grow = (i / steps) * spread - spread * 0.36;
      ctx.fillStyle = `rgba(0, 0, 0, ${1.15 / steps})`;
      ctx.beginPath();
      ctx.roundRect(across - grow, along - grow, size - 2 * across + 2 * grow, size - 2 * along + 2 * grow, radius + Math.max(0, grow));
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  textures[shape] = texture;
  return texture;
}

type ShadowKind = BodyKind;
const geometries = new Map<ShadowKind, THREE.PlaneGeometry>();
let material: THREE.MeshBasicMaterial | null = null;

/** Footprint (length, width in m) of each car model, a little larger than its floor */
const FOOTPRINT: Record<ShadowKind, [number, number]> = {
  f1: [6.4, 2.6],
  gt3: [5.6, 2.7],
  road: [5.1, 2.5],
  proto: [5.4, 2.4],
  lmdh: [5.9, 2.6],
  classic: [5.3, 2.5],
  // A Formula Student car: 1.5 m wheelbase, about 2.8 m long and 1.3 m wide over its tyres
  fs: [3.2, 1.6],
  // A sprint kart: 1.05 m wheelbase, about 1.7 m long and 1.3 m wide over its rear tyres
  kart: [2.0, 1.5],
};

/** The shadow sits this far above the road under the car (m), clear of its z-fighting */
const LIFT_M = 0.012;

/** The footprint's darkness on Medium and High, beside the sun's shadow and the ambient occlusion */
const OPACITY = 0.527;
/** Low's: it has neither, so the footprint alone holds the car to the road */
const LOW_OPACITY = 0.7225;
/**
 * Ultra's: its sky lights the road in the car's own shadow more than the other presets do (the sun shadow's core under
 * the car about a quarter lighter, measured with the car drawn invisibly), so the footprint is darker there to ground
 * the car as WebGL's High does
 */
const ULTRA_OPACITY = 0.7055;
/**
 * Under a city's street lamps: they light the road under a car as if it weren't there, and the ambient occlusion only
 * darkens a strip in front of the bumper, so with the day's footprint the car hung over that strip
 */
const LAMPS_OPACITY = 0.93;
export type ContactShadowLook = "low" | "standard" | "ultra";
let look: ContactShadowLook = "standard";
/** How far a city's street lamps are on, 0..1 */
let lamps = 0;
const opacityOf = (l: ContactShadowLook) => THREE.MathUtils.lerp(l === "ultra" ? ULTRA_OPACITY : l === "low" ? LOW_OPACITY : OPACITY, LAMPS_OPACITY, lamps);

/** The footprint of the graphics level (the session's plan; every car's contact shadow shares the material) */
export function setContactShadowLook(next: ContactShadowLook): void {
  look = next;
  if (!material) return;
  material.opacity = opacityOf(next);
  const map = shadowTexture(next === "ultra" ? "ultra" : "wide");
  if (map) material.map = map;
}

/** How far the street lamps of a free-roam city are on (0 on every circuit) */
export function setContactShadowLamps(share: number): void {
  if (share === lamps) return;
  lamps = share;
  if (material) material.opacity = opacityOf(look);
}

/** The material every contact shadow shares (and the AI field's pool); null without a document */
export function contactShadowMaterial(): THREE.MeshBasicMaterial | null {
  const map = shadowTexture(look === "ultra" ? "ultra" : "wide");
  if (!map) return null;
  material ??= new THREE.MeshBasicMaterial({
    map,
    color: 0x000000,
    transparent: true,
    opacity: opacityOf(look),
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    fog: false,
  });
  return material;
}

/** Draw order of the contact shadows: before the other transparent objects */
export const CONTACT_SHADOW_RENDER_ORDER = -1;

/**
 * Adds the contact shadow under a car rig, facing along its +Z, on the rig root's origin plane until
 * `seatContactShadow` puts it on the road. Returns the shadow (removed with the rig): its own mesh, or for a rig
 * drawing through the AI field's pool (`car-fx-slots.ts`) a stand-in scaled to the footprint of a 1 m quad.
 */
export function addContactShadow(root: THREE.Object3D, vehicle: VehicleModelId | undefined): THREE.Object3D | null {
  const mat = contactShadowMaterial();
  if (!mat) return null;
  const kind: ShadowKind = bodyKindOf(vehicle);
  const [len, wid] = FOOTPRINT[kind];
  const slots = carFxSlotsOf(root);
  let shadow: THREE.Object3D;
  if (slots) {
    shadow = new THREE.Object3D();
    shadow.scale.set(wid, len, 1);
    slots.contact = shadow;
  } else {
    // One quad per car model and one material for all of them, rather than a fresh pair per rig
    let geometry = geometries.get(kind);
    if (!geometry) {
      geometry = new THREE.PlaneGeometry(wid, len);
      geometries.set(kind, geometry);
    }
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    shadow = mesh;
  }
  shadow.name = "ContactShadow";
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = LIFT_M;
  root.add(shadow);
  root.userData.contactShadow = shadow;
  return shadow;
}

/**
 * Per frame: puts a rig's contact shadow on the road under the car's centre, as `updateCorners` does its wheels. The
 * rig root is the car frame, which on the rigid-body model rides on the sprung body (its CG less the static CG
 * height): it sinks 20-35 mm under the road with downforce and rises over kerbs, and a shadow left on it went under
 * the asphalt, so the car looked like it hovered. The physics' tyre contacts give the first estimate (their mean
 * height in the car frame), the car's ground the road itself. Without `wheels` (a remote player, the ghost) the
 * shadow stays on the root's origin plane.
 */
export function seatContactShadow(root: THREE.Object3D, wheels?: WheelSeating): void {
  const mesh = root.userData.contactShadow as THREE.Object3D | undefined;
  if (!mesh) return;
  let contactY = 0;
  let hasContacts = false;
  const tyres = wheels?.tyres;
  if (tyres?.length) {
    let n = 0;
    for (const t of tyres) {
      if (!t.contactInCar) continue;
      contactY += t.contactInCar.y;
      n++;
    }
    if (n) {
      contactY /= n;
      hasContacts = true;
    }
  }
  // (WEBGL_FAR_OPPONENT_CONTACT_SHORTCUT: distant opponents sit on their mean physics contact, no ground probe)
  const skipGround = WEBGL_FAR_OPPONENT_CONTACT_SHORTCUT && wheels?.detail === 0 && hasContacts && !isCornerRigWebGPU();
  const roadY = wheels ? (skipGround ? contactY : seatCorner(wheels.ground, wheels.position, wheels.quaternion, 0, 0, contactY, true)) : 0;
  mesh.position.y = roadY + LIFT_M;
}
