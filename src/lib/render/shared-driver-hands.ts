import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { CarTelemetry } from "@/types/f1";
import { withBasePath } from "@/lib/base-path";
import { createGltfLoader } from "./gltf-loader";
import { carTextureBudget } from "./car-texture-budget";
import { lightCarMemory } from "./car-memory";
import { sharpenCarMaps } from "./ported-car-materials";
import { singlePassTransparency } from "./static-scene";
import { whenNodePatchesStart } from "./node-patches";
import { governDriverBody } from "./driver-figure";
import { measureSteerRim, type SteerRimMeasurement } from "./steer-rim-measure";

/**
 * Shared skinned F1 2007 gloved hands, arms, and suit (`/cars/shared/driver/f1-2007-driver.glb`) driven at runtime
 * by analytical 2-bone IK locked to each car's measured steering-wheel rim, plus additive paddle-shift finger clips.
 *
 * Replaces the procedural `DriverFigure` across all cars that lack a built-in `DRIVER` node (`lc26`, `lc25`, ported
 * cars, GT3 fallback, and user mods). When the shared GLB is unavailable (offline forks or tests without hosted
 * assets), `loadSharedDriverTemplate()` resolves to `null` so callers keep `DriverFigure` automatically.
 *
 * WebGPU & WebGL safe: sets `frustumCulled = false` on skinned meshes, ensures every geometry has a `uv` attribute,
 * and uses zero `onBeforeRender` hooks and zero per-frame heap allocations.
 */
export const SHARED_DRIVER_URL = "/cars/shared/driver/f1-2007-driver.glb";

export interface SharedHandsBoneNames {
  center: string;
  hips: string;
  chest: string;
  neck: string;
  head: string;
  clavicleL: string;
  clavicleR: string;
  armL: string;
  armR: string;
  forearmL: string;
  forearmR: string;
  forearmEndL: string;
  forearmEndR: string;
  handL: string;
  handR: string;
}

export interface SharedHandsMetadata {
  boneNames: SharedHandsBoneNames;
  armLengthsM: { upperL: number; upperR: number; forearmL: number; forearmR: number };
  shoulderInChest: { left: [number, number, number]; right: [number, number, number] };
  headInChest: [number, number, number];
  gripInHandL: [number, number, number];
  rimAxisInHandL: [number, number, number];
  radialInHandL: [number, number, number];
  columnInHandL: [number, number, number];
  gripInHandR: [number, number, number];
  rimAxisInHandR: [number, number, number];
  radialInHandR: [number, number, number];
  columnInHandR: [number, number, number];
  shift?: {
    blendMs?: number | null;
    positiveMs?: number | null;
    staticMs?: number | null;
    negativeMs?: number | null;
    invertHands?: boolean;
    shift_up?: string[];
    shift_dw?: string[];
  } | null;
}

export interface SharedDriverTemplate {
  root: THREE.Group;
  animations: THREE.AnimationClip[];
  metadata: SharedHandsMetadata;
}

export interface WheelPoseInFrame {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

/**
 * Captures `wheel`'s straight-ahead bind-pose transform in `frame` coordinates.
 * Call synchronously when attaching a car body so async shared-driver upgrades still lock
 * to the wheel's true bind pose even if steering has already turned `wheel`.
 */
export function captureWheelPoseInFrame(wheel: THREE.Object3D, frame: THREE.Object3D): WheelPoseInFrame {
  const m = new THREE.Matrix4();
  for (let o: THREE.Object3D | null = wheel; o && o !== frame; o = o.parent) {
    if (o.matrixAutoUpdate) o.updateMatrix();
    m.premultiply(o.matrix);
  }
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  m.decompose(position, quaternion, scale);
  quaternion.normalize();
  return { position, quaternion };
}

export interface SharedDriverHandsOptions {
  /** Helmet centre in `frame` (`bodyGroup`) coordinates */
  helmet: THREE.Vector3;
  /** Steering wheel node at bind pose (turns about its local +Z) */
  wheel: THREE.Object3D;
  /** Frame the driver is mounted in (an ancestor of `wheel`, e.g. `bodyGroup`) */
  frame: THREE.Object3D;
  /** Measured rim geometry; computed via `measureSteerRim(wheel)` when omitted */
  rim?: SteerRimMeasurement;
  /** Pre-captured bind-pose transform of `wheel` in `frame`; read from `wheel` if omitted */
  wheelPose?: WheelPoseInFrame;
  /** Opponent car: bypasses player "Driver hands" visibility toggle and uses coarse step updates */
  opponent?: boolean;
  /** Narrow open-cockpit tub (formula / prototype): tighter lateral elbow clamp */
  openCockpit?: boolean;
}

export interface SharedDriverHands {
  group: THREE.Group;
  /** Skinned meshes (`DRV_GLOVES`, `DRV_SUIT`) for LOD / shadow helpers */
  readonly meshes: readonly THREE.SkinnedMesh[];
  /** Pose arms to `rimRad` (+ = right) and drive paddle-shift finger animations from `telemetry` */
  update: (rimRad: number, telemetry: CarTelemetry | null, dtSeconds: number) => void;
  dispose: () => void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Template extraction & singleton loader
// ---------------------------------------------------------------------------------------------------------------------

function isSharedHandsMetadata(v: unknown): v is SharedHandsMetadata {
  if (!v || typeof v !== "object") return false;
  const m = v as Partial<SharedHandsMetadata>;
  return Boolean(
    m.boneNames &&
      typeof m.boneNames.chest === "string" &&
      typeof m.boneNames.armL === "string" &&
      typeof m.boneNames.handL === "string" &&
      Array.isArray(m.headInChest) &&
      Array.isArray(m.gripInHandL) &&
      Array.isArray(m.gripInHandR) &&
      Array.isArray(m.rimAxisInHandL) &&
      Array.isArray(m.radialInHandL) &&
      Array.isArray(m.columnInHandL)
  );
}

/**
 * Extracts and prepares a reusable `SharedDriverTemplate` from a parsed glTF scene + clips.
 * Exported so headless verification tests can construct templates directly from local GLB bytes.
 */
export function extractSharedDriverTemplate(gltf: {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}): SharedDriverTemplate | null {
  const scene = gltf.scene;
  const driverNode = scene.getObjectByName("DRIVER") ?? scene;
  const rawMeta = (driverNode.userData as { sharedHands?: unknown } | undefined)?.sharedHands;
  if (!isSharedHandsMetadata(rawMeta)) return null;

  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      mesh.frustumCulled = false;
    }
    const geo = mesh.geometry as THREE.BufferGeometry | undefined;
    if (geo && !geo.getAttribute("uv") && geo.getAttribute("position")) {
      geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geo.getAttribute("position").count * 2), 2));
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      const std = m as THREE.MeshStandardMaterial;
      sharpenCarMaps(m);
      if (std.transparent) std.depthWrite = false;
      singlePassTransparency(std);
    }
  });
  scene.updateMatrixWorld(true);

  return {
    root: scene,
    animations: gltf.animations ?? [],
    metadata: rawMeta,
  };
}

let templatePromise: Promise<SharedDriverTemplate | null> | null = null;
let templateSettled = false;
whenNodePatchesStart(() => {
  if (templateSettled) {
    templatePromise = null;
    templateSettled = false;
  }
});

/**
 * Fetches `/cars/shared/driver/f1-2007-driver.glb` once and caches the parsed template across all cars.
 * Resolves cleanly to `null` when unavailable (SSR, 404, offline fork without hosted assets).
 */
export function loadSharedDriverTemplate(): Promise<SharedDriverTemplate | null> {
  if (!templatePromise) {
    templatePromise = (async () => {
      if (typeof window === "undefined") return null;
      const url = withBasePath(SHARED_DRIVER_URL);
      try {
        const loader = createGltfLoader();
        if (lightCarMemory()) loader.register(carTextureBudget());
        const gltf = await loader.loadAsync(url);
        return extractSharedDriverTemplate(gltf);
      } catch (err) {
        console.warn("Shared driver hands GLB not loaded, keeping procedural driver figure", err);
        return null;
      }
    })();
    void templatePromise.then(() => {
      templateSettled = true;
    });
  }
  return templatePromise;
}

// ---------------------------------------------------------------------------------------------------------------------
// Constants & zero-allocation scratch storage
// ---------------------------------------------------------------------------------------------------------------------

const DEG = Math.PI / 180;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const BACK = new THREE.Vector3(0, 0, -1);

/** Head-pivot vertical offset below the helmet visor/centre so the suit collar sits well below the cockpit eye */
const HEAD_PIVOT_BELOW_HELMET_M = 0.08;
/** Minimum vertical clearance between suit neck joint and cockpit helmet/eye centre */
const MIN_NECK_BELOW_HELMET_M = 0.115;
/** Maximum upright torso pitch delta from the reclined F1 2007 bind pose */
const MAX_UPRIGHT_PITCH_RAD = 24 * DEG;
/** Ideal shoulder-to-wheel axial distance window (m) */
const MIN_COMFORT_REACH_Z = 0.24;
const MAX_COMFORT_REACH_Z = 0.39;
const MAX_SEAT_FORWARD_SHIFT_M = 0.26;
const MAX_SEAT_BACK_SHIFT_M = 0.08;

/** Arm reach clamping & clavicle protraction */
const MAX_ARM_REACH_FRAC = 0.985;
const CLAVICLE_ENGAGE_FRAC = 0.88;
const MAX_CLAVICLE_SWING_RAD = 24 * DEG;

/** Elbow pole swivel angles (rad) */
const SWIVEL_REST = 18 * DEG;
const SWIVEL_UNDER = 48 * DEG;
const ELBOW_MAX_X_OPEN = 0.235;
const ELBOW_MAX_X_CLOSED = 0.34;

/** Hand-over-hand regrip thresholds */
const ROUND_REGRIP_AT = 150 * DEG;
const ROUND_REGRIP_BACK = 90 * DEG;
const ROUND_HAND_MAX = 165 * DEG;
const YOKE_REGRIP_AT = 165 * DEG;
const YOKE_REGRIP_BACK = 105 * DEG;
const YOKE_HAND_MAX = 175 * DEG;
const REGRIP_S = 0.26;
const REGRIP_LIFT_M = 0.03;
const COARSE_STEP = 2 * DEG;

/** Forearm pronation/supination twist split across ForeArm and ForeArm_END */
const FOREARM_TWIST_SHARE = 0.35;
const FOREARM_END_TWIST_SHARE = 0.5;
const MAX_FOREARM_TWIST_RAD = 110 * DEG;

// Pre-allocated scratch math objects (single-threaded synchronous `update`, never escape)
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _shoulder = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _grip = new THREE.Vector3();
const _chord = new THREE.Vector3();
const _down = new THREE.Vector3();
const _out = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _dUpper = new THREE.Vector3();
const _dFore = new THREE.Vector3();
const _hinge = new THREE.Vector3();
const _ortho = new THREE.Vector3();
const _qTurn = new THREE.Quaternion();
const _qSteer = new THREE.Quaternion();
const _qHandTarget = new THREE.Quaternion();
const _qClavFrame = new THREE.Quaternion();
const _qArmFrame = new THREE.Quaternion();
const _qForeBase = new THREE.Quaternion();
const _qForeFrame = new THREE.Quaternion();
const _qForeEndFrame = new THREE.Quaternion();
const _qHandNeutral = new THREE.Quaternion();
const _qDiff = new THREE.Quaternion();
const _qTwist = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _mBasis = new THREE.Matrix4();

// ---------------------------------------------------------------------------------------------------------------------
// Math helpers (zero allocation)
// ---------------------------------------------------------------------------------------------------------------------

function swivelFor(over: number): number {
  if (over >= 0) return SWIVEL_REST * (1 - THREE.MathUtils.smoothstep(over, 0, 70 * DEG));
  return SWIVEL_REST + (SWIVEL_UNDER - SWIVEL_REST) * THREE.MathUtils.smoothstep(-over, 0, 80 * DEG);
}

/** Build a proper right-handed basis quaternion from unit columns `(x, y, z)` into `out`. */
function quatFromBasis(
  x: THREE.Vector3,
  y: THREE.Vector3,
  z: THREE.Vector3,
  out: THREE.Quaternion
): THREE.Quaternion {
  _mBasis.makeBasis(x, y, z);
  return out.setFromRotationMatrix(_mBasis);
}

/**
 * Decomposes `q` into `q = outSwing * outTwist` where `outTwist` is a pure rotation about unit axis `axis`.
 * Returns the signed twist angle in `[-pi, pi]`.
 */
function swingTwistAboutAxis(
  q: THREE.Quaternion,
  axis: THREE.Vector3,
  outSwing: THREE.Quaternion,
  outTwist: THREE.Quaternion
): number {
  const dot = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  outTwist.set(axis.x * dot, axis.y * dot, axis.z * dot, q.w);
  const lenSq = outTwist.lengthSq();
  if (lenSq < 1e-12) {
    outTwist.identity();
    outSwing.copy(q);
    return 0;
  }
  outTwist.normalize();
  if (outTwist.w < 0) {
    outTwist.set(-outTwist.x, -outTwist.y, -outTwist.z, -outTwist.w);
  }
  outSwing.copy(q).multiply(_qInv.copy(outTwist).invert());
  const sinHalf = outTwist.x * axis.x + outTwist.y * axis.y + outTwist.z * axis.z;
  let angle = 2 * Math.atan2(sinHalf, outTwist.w);
  if (angle > Math.PI) angle -= 2 * Math.PI;
  else if (angle < -Math.PI) angle += 2 * Math.PI;
  return angle;
}

/** Extracts the signed twist angle in `[-pi, pi]` of quaternion `q` about unit axis `axis`. */
function twistAngleAboutAxis(q: THREE.Quaternion, axis: THREE.Vector3): number {
  const dot = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  const w = q.w;
  const len = Math.hypot(dot, w);
  if (len < 1e-10) return 0;
  const sinHalf = (w < 0 ? -dot : dot) / len;
  const cosHalf = (w < 0 ? -w : w) / len;
  let angle = 2 * Math.atan2(sinHalf, cosHalf);
  if (angle > Math.PI) angle -= 2 * Math.PI;
  else if (angle < -Math.PI) angle += 2 * Math.PI;
  return angle;
}

/**
 * Builds the constant hand-in-steer quaternion from the metadata basis vectors so that
 * `targetHandQuat = qSteerTarget * qHandInSteer` maps:
 *   - `radialInHand -> side * steerX`
 *   - `rimAxisInHand -> steerY`
 *   - `columnInHand -> steerZ`
 */
function buildHandInSteerQuat(
  side: 1 | -1,
  radial: readonly [number, number, number],
  rimAxis: readonly [number, number, number],
  column: readonly [number, number, number]
): THREE.Quaternion {
  const bx = new THREE.Vector3(radial[0] * side, radial[1] * side, radial[2] * side).normalize();
  const by = new THREE.Vector3(rimAxis[0], rimAxis[1], rimAxis[2]).normalize();
  // Re-orthonormalize via Gram-Schmidt + cross product to guarantee det = +1
  by.addScaledVector(bx, -by.dot(bx)).normalize();
  const bz = new THREE.Vector3().crossVectors(bx, by).normalize();
  // Ensure bz agrees with authored column vector
  const colAuth = new THREE.Vector3(column[0], column[1], column[2]);
  if (bz.dot(colAuth) < 0) bz.negate();
  // M_hand_to_steer has columns [bx, by, bz]; we want its transpose (inverse) as a quaternion
  const m = new THREE.Matrix4().makeBasis(bx, by, bz).transpose();
  return new THREE.Quaternion().setFromRotationMatrix(m).normalize();
}

// ---------------------------------------------------------------------------------------------------------------------
// Per-arm IK rig data
// ---------------------------------------------------------------------------------------------------------------------

interface ArmIkData {
  side: 1 | -1;
  clavicle: THREE.Object3D;
  arm: THREE.Object3D;
  foreArm: THREE.Object3D;
  foreArmEnd: THREE.Object3D;
  hand: THREE.Object3D;
  /** Length of upper arm (Arm -> ForeArm) in metres */
  upperLen: number;
  /** Length of forearm (ForeArm -> HAND) in metres, invariant under ForeArm_END twist */
  foreLen: number;
  /** Clavicle length (Clave -> Arm) in metres */
  clavLen: number;
  /** Clavicle joint position in `frame` coordinates (fixed after cockpit fitting) */
  clavPosFrame: THREE.Vector3;
  /** Rest clavicle orientation in `frame` coordinates (fixed after cockpit fitting) */
  clavRestFrame: THREE.Quaternion;
  /** Rest unit direction from clavicle to shoulder in `frame` coordinates */
  clavRestDirFrame: THREE.Vector3;
  /** Rest shoulder position in `frame` coordinates */
  shoulderRestFrame: THREE.Vector3;
  /** Inverse of the local orthonormal frame `[uUpper, uHinge, uUpper x uHinge]` in Arm local space */
  armBasisInv: THREE.Quaternion;
  /** Inverse of the local orthonormal frame `[uFore, uHinge, uFore x uHinge]` in ForeArm local space */
  foreBasisInv: THREE.Quaternion;
  /** Unit forearm bone axis in ForeArm local space */
  uForeLocal: THREE.Vector3;
  /** Unit wrist-offset axis in ForeArm_END local space */
  uHandLocal: THREE.Vector3;
  /** Non-twist swing component of ForeArm_END bind rotation */
  foreEndSwing: THREE.Quaternion;
  /** Rest twist angle (rad) of ForeArm_END about `uHandLocal` */
  foreEndTwistRest: number;
  /** Rest local rotation of ForeArm_END */
  foreEndRest: THREE.Quaternion;
  /** Rest local rotation of HAND */
  handRestLocal: THREE.Quaternion;
  /** Palm grip offset from wrist (`DRV_RIG_HAND`) in hand-local coordinates */
  gripInHand: THREE.Vector3;
  /** Constant rotation mapping steering-wheel target frame to hand frame */
  handInSteer: THREE.Quaternion;
}

// ---------------------------------------------------------------------------------------------------------------------
// Factory & runtime IK controller
// ---------------------------------------------------------------------------------------------------------------------

export function createSharedDriverHands(
  template: SharedDriverTemplate,
  options: SharedDriverHandsOptions
): SharedDriverHands {
  const { metadata } = template;
  const bn = metadata.boneNames;
  const opponent = options.opponent === true;

  const cloned = cloneSkinned(template.root) as THREE.Group;
  cloned.name = "SHARED_DRIVER_HANDS";
  const group = cloned;

  const meshes: THREE.SkinnedMesh[] = [];
  const skeletons = new Set<THREE.Skeleton>();
  group.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    sm.frustumCulled = false;
    sm.castShadow = !opponent;
    sm.receiveShadow = true;
    meshes.push(sm);
    if (sm.skeleton) skeletons.add(sm.skeleton);
  });

  // 1. Steering wheel bind pose in `frame` coordinates
  const capturedPose = options.wheelPose ?? captureWheelPoseInFrame(options.wheel, options.frame);
  const wheelPos = capturedPose.position.clone();
  const wheelQuat = capturedPose.quaternion.clone().normalize();
  const rim = options.rim ?? measureSteerRim(options.wheel);

  // Locate required bones
  const hips = group.getObjectByName(bn.hips);
  const chest = group.getObjectByName(bn.chest);
  const neck = group.getObjectByName(bn.neck);
  const claveL = group.getObjectByName(bn.clavicleL);
  const claveR = group.getObjectByName(bn.clavicleR);
  const armL = group.getObjectByName(bn.armL);
  const armR = group.getObjectByName(bn.armR);
  const foreL = group.getObjectByName(bn.forearmL);
  const foreR = group.getObjectByName(bn.forearmR);
  const foreEndL = group.getObjectByName(bn.forearmEndL);
  const foreEndR = group.getObjectByName(bn.forearmEndR);
  const handL = group.getObjectByName(bn.handL);
  const handR = group.getObjectByName(bn.handR);

  // 2. Capture bind-pose elbow hinge axes in Arm and ForeArm local spaces BEFORE seating/pitching
  group.updateMatrixWorld(true);
  const captureBindHinge = (
    arm: THREE.Object3D,
    fore: THREE.Object3D,
    foreEnd: THREE.Object3D,
    hand: THREE.Object3D,
    side: 1 | -1
  ) => {
    const pArm = new THREE.Vector3().setFromMatrixPosition(arm.matrixWorld);
    const pFore = new THREE.Vector3().setFromMatrixPosition(fore.matrixWorld);
    const pHand = new THREE.Vector3().setFromMatrixPosition(hand.matrixWorld);
    const qArm = new THREE.Quaternion().setFromRotationMatrix(arm.matrixWorld);
    const qFore = new THREE.Quaternion().setFromRotationMatrix(fore.matrixWorld);

    const dUp = pFore.clone().sub(pArm).normalize();
    const dFo = pHand.clone().sub(pFore).normalize();
    const nBind = new THREE.Vector3().crossVectors(dUp, dFo);
    if (nBind.lengthSq() < 1e-8) {
      // Fallback hinge pointing laterally outward/inward matching the natural downward elbow bend
      nBind.set(-side, 0, 0);
    } else {
      nBind.normalize();
    }

    // Upper arm local frame: x = uUpper, y = uHingeInArm, z = x cross y
    const uUpper = fore.position.clone().normalize();
    const uHingeArm = nBind.clone().applyQuaternion(qArm.clone().invert());
    uHingeArm.addScaledVector(uUpper, -uHingeArm.dot(uUpper)).normalize();
    const uThirdArm = new THREE.Vector3().crossVectors(uUpper, uHingeArm).normalize();
    const armBasisInv = new THREE.Quaternion()
      .setFromRotationMatrix(new THREE.Matrix4().makeBasis(uUpper, uHingeArm, uThirdArm))
      .invert();

    // ForeArm_END swing-twist decomposition about uHandLocal
    const uHandLocal = hand.position.clone().normalize();
    const foreEndSwing = new THREE.Quaternion();
    const foreEndTwist = new THREE.Quaternion();
    const foreEndTwistRest = swingTwistAboutAxis(foreEnd.quaternion, uHandLocal, foreEndSwing, foreEndTwist);
    const foreEndRest = foreEnd.quaternion.clone();

    // Invariant vector from ForeArm to HAND in ForeArm local space
    const vForeLocal = foreEnd.position.clone().add(hand.position.clone().applyQuaternion(foreEndSwing));
    const foreLen = vForeLocal.length();
    const uForeLocal = vForeLocal.clone().normalize();

    const uHingeFore = nBind.clone().applyQuaternion(qFore.clone().invert());
    uHingeFore.addScaledVector(uForeLocal, -uHingeFore.dot(uForeLocal)).normalize();
    const uThirdFore = new THREE.Vector3().crossVectors(uForeLocal, uHingeFore).normalize();
    const foreBasisInv = new THREE.Quaternion()
      .setFromRotationMatrix(new THREE.Matrix4().makeBasis(uForeLocal, uHingeFore, uThirdFore))
      .invert();

    return {
      upperLen: fore.position.length(),
      foreLen,
      armBasisInv,
      foreBasisInv,
      uForeLocal,
      uHandLocal,
      foreEndSwing,
      foreEndTwistRest,
      foreEndRest,
      handRestLocal: hand.quaternion.clone(),
    };
  };

  const bindL = armL && foreL && foreEndL && handL ? captureBindHinge(armL, foreL, foreEndL, handL, 1) : null;
  const bindR = armR && foreR && foreEndR && handR ? captureBindHinge(armR, foreR, foreEndR, handR, -1) : null;

  // 3. Fit driver torso & seat into the cockpit (`fitDriverToCockpit`)
  const gripMid = new THREE.Vector3(0, rim.gripY, rim.gripZ).applyQuaternion(wheelQuat).add(wheelPos);
  const helmet = options.helmet.clone();
  const seatX = helmet.x + THREE.MathUtils.clamp(gripMid.x - helmet.x, -0.03, 0.03);

  // Smoothly pitch Hips + Chest upright for GT / road / classic cockpits where the wheel sits well below the helmet
  const dropY = gripMid.y - helmet.y;
  const uprightFrac = THREE.MathUtils.clamp((-dropY - 0.14) / 0.14, 0, 1);
  const uprightRad = uprightFrac * MAX_UPRIGHT_PITCH_RAD;
  if (hips && uprightRad > 1e-4) {
    hips.quaternion.multiply(_qTurn.setFromAxisAngle(X_AXIS, uprightRad * 0.45));
  }
  if (chest && uprightRad > 1e-4) {
    chest.quaternion.multiply(_qTurn.setFromAxisAngle(X_AXIS, uprightRad * 0.55));
  }
  if (neck && uprightRad > 1e-4) {
    neck.quaternion.multiply(_qTurn.setFromAxisAngle(X_AXIS, -uprightRad * 0.5));
  }

  // Seat DRIVER so DRV_RIG_Head (via headInChest) aligns below the helmet centre without poking into the eye camera
  group.position.set(0, 0, 0);
  group.updateMatrixWorld(true);

  const headInChest = new THREE.Vector3().fromArray(metadata.headInChest);
  const headNow = chest ? headInChest.clone().applyMatrix4(chest.matrixWorld) : new THREE.Vector3(0, 0.62, -0.035);
  group.position.set(
    seatX - headNow.x,
    helmet.y - HEAD_PIVOT_BELOW_HELMET_M - headNow.y,
    helmet.z - 0.01 - headNow.z
  );
  group.updateMatrixWorld(true);

  // Verify natural arm reach and camera clearance; slide seat gently if a car's cockpit camera sits unusually far back
  if (armL && armR) {
    const sL = new THREE.Vector3().setFromMatrixPosition(armL.matrixWorld);
    const sR = new THREE.Vector3().setFromMatrixPosition(armR.matrixWorld);
    const shoulderMid = sL.add(sR).multiplyScalar(0.5);
    const axialToGrip = gripMid.z - shoulderMid.z;
    if (axialToGrip > MAX_COMFORT_REACH_Z) {
      const shiftZ = Math.min(axialToGrip - MAX_COMFORT_REACH_Z, MAX_SEAT_FORWARD_SHIFT_M);
      group.position.z += shiftZ;
    } else if (axialToGrip < MIN_COMFORT_REACH_Z) {
      const shiftZ = Math.min(MIN_COMFORT_REACH_Z - axialToGrip, MAX_SEAT_BACK_SHIFT_M);
      group.position.z -= shiftZ;
    }

    // Mild vertical seat trim if wheel is unusually high/low relative to shoulders, preserving eye clearance
    const vertToGrip = gripMid.y - shoulderMid.y;
    if (vertToGrip < -0.12) {
      group.position.y -= Math.min(-0.12 - vertToGrip, 0.06);
    } else if (vertToGrip > 0.18) {
      group.position.y += Math.min(vertToGrip - 0.18, 0.05);
    }

    group.updateMatrixWorld(true);
    if (neck) {
      const neckY = new THREE.Vector3().setFromMatrixPosition(neck.matrixWorld).y;
      const maxNeckY = helmet.y - MIN_NECK_BELOW_HELMET_M;
      if (neckY > maxNeckY) {
        group.position.y -= neckY - maxNeckY;
        group.updateMatrixWorld(true);
      }
    }
  }

  // 4. Freeze fitted chest/clavicle reference frames and assemble per-arm IK structures
  const chestQuatFrame = new THREE.Quaternion();
  const chestQuatFrameInv = new THREE.Quaternion();
  if (chest) {
    chestQuatFrame.setFromRotationMatrix(chest.matrixWorld).normalize();
    chestQuatFrameInv.copy(chestQuatFrame).invert();
  }

  const buildArmData = (
    side: 1 | -1,
    clavicle: THREE.Object3D | undefined,
    arm: THREE.Object3D | undefined,
    foreArm: THREE.Object3D | undefined,
    foreArmEnd: THREE.Object3D | undefined,
    hand: THREE.Object3D | undefined,
    bind: ReturnType<typeof captureBindHinge> | null
  ): ArmIkData | null => {
    if (!clavicle || !arm || !foreArm || !foreArmEnd || !hand || !bind) return null;
    const clavPosFrame = new THREE.Vector3().setFromMatrixPosition(clavicle.matrixWorld);
    const clavRestFrame = new THREE.Quaternion().setFromRotationMatrix(clavicle.matrixWorld).normalize();
    const shoulderRestFrame = new THREE.Vector3().setFromMatrixPosition(arm.matrixWorld);
    const clavVec = shoulderRestFrame.clone().sub(clavPosFrame);
    const clavLen = clavVec.length();
    const clavRestDirFrame = clavLen > 1e-6 ? clavVec.divideScalar(clavLen) : new THREE.Vector3(side, 0, 0);

    const gripInHand = new THREE.Vector3().fromArray(side > 0 ? metadata.gripInHandL : metadata.gripInHandR);
    const handInSteer = buildHandInSteerQuat(
      side,
      side > 0 ? metadata.radialInHandL : metadata.radialInHandR,
      side > 0 ? metadata.rimAxisInHandL : metadata.rimAxisInHandR,
      side > 0 ? metadata.columnInHandL : metadata.columnInHandR
    );

    return {
      side,
      clavicle,
      arm,
      foreArm,
      foreArmEnd,
      hand,
      upperLen: bind.upperLen,
      foreLen: bind.foreLen,
      clavLen,
      clavPosFrame,
      clavRestFrame,
      clavRestDirFrame,
      shoulderRestFrame,
      armBasisInv: bind.armBasisInv,
      foreBasisInv: bind.foreBasisInv,
      uForeLocal: bind.uForeLocal,
      uHandLocal: bind.uHandLocal,
      foreEndSwing: bind.foreEndSwing,
      foreEndTwistRest: bind.foreEndTwistRest,
      foreEndRest: bind.foreEndRest,
      handRestLocal: bind.handRestLocal,
      gripInHand,
      handInSteer,
    };
  };

  const arms: ArmIkData[] = [];
  const leftArm = buildArmData(1, claveL, armL, foreL, foreEndL, handL, bindL);
  const rightArm = buildArmData(-1, claveR, armR, foreR, foreEndR, handR, bindR);
  if (leftArm) arms.push(leftArm);
  if (rightArm) arms.push(rightArm);

  const elbowMaxX = options.openCockpit ? ELBOW_MAX_X_OPEN : ELBOW_MAX_X_CLOSED;
  const regripAt = rim.isRound ? ROUND_REGRIP_AT : YOKE_REGRIP_AT;
  const regripBack = rim.isRound ? ROUND_REGRIP_BACK : YOKE_REGRIP_BACK;
  const handMax = rim.isRound ? ROUND_HAND_MAX : YOKE_HAND_MAX;

  // 5. Paddle-shift additive finger animations (never touches arm/hand IK bones)
  const mixer = new THREE.AnimationMixer(group);
  const makeShiftAction = (clipName: string): THREE.AnimationAction | null => {
    const clip = template.animations.find((c) => c.name === clipName);
    if (!clip) return null;
    const action = mixer.clipAction(clip, undefined, THREE.AdditiveAnimationBlendMode);
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    action.paused = true;
    action.time = 0;
    action.weight = 0;
    return action;
  };
  const shiftUpAction = makeShiftAction("shift_up");
  const shiftDownAction = makeShiftAction("shift_dw");
  const shiftPositiveMs = metadata.shift?.positiveMs ?? 150;
  const shiftStaticMs = metadata.shift?.staticMs ?? 10;
  const shiftNegativeMs = metadata.shift?.negativeMs ?? 150;
  const shiftTotalMs = Math.max(1, shiftPositiveMs + shiftStaticMs + shiftNegativeMs);
  const shiftInvertHands = metadata.shift?.invertHands === true;

  let shifting: { action: THREE.AnimationAction; t: number } | null = null;
  let lastGear: number | null = null;

  // 6. Analytical 2-bone IK solver for one arm (zero allocations)
  const solveArm = (a: ArmIkData, handRad: number, liftM: number) => {
    const side = a.side;
    const c = Math.cos(handRad);
    const s = Math.sin(handRad);

    // Target 3D grip centre on the steering rim in `frame` space
    const gx = side * rim.radiusM;
    const gy = rim.gripY;
    const gz = rim.gripZ - liftM;
    _grip.set(gx * c - gy * s, gx * s + gy * c, gz).applyQuaternion(wheelQuat).add(wheelPos);

    // Target hand orientation in `frame` space: wheelQuat * rotZ(handRad) * handInSteer
    _qSteer.copy(wheelQuat).multiply(_qTurn.setFromAxisAngle(Z_AXIS, handRad));
    _qHandTarget.copy(_qSteer).multiply(a.handInSteer);

    // Target wrist joint position: gripPos - R(targetHandQuat) * gripInHand
    _v0.copy(a.gripInHand).applyQuaternion(_qHandTarget);
    _wrist.copy(_grip).sub(_v0);

    // Clavicle protraction when target wrist approaches full arm extension
    const fullArm = a.upperLen + a.foreLen;
    const maxArmReach = MAX_ARM_REACH_FRAC * fullArm;
    const minArmReach = Math.max(Math.abs(a.upperLen - a.foreLen) + 0.02, 0.12);
    const distRest = a.shoulderRestFrame.distanceTo(_wrist);
    const clavEngage = CLAVICLE_ENGAGE_FRAC * fullArm;

    if (distRest > clavEngage && a.clavLen > 1e-4) {
      const excess = distRest - clavEngage;
      const swingRad = THREE.MathUtils.clamp(excess / a.clavLen, 0, MAX_CLAVICLE_SWING_RAD);
      _v1.subVectors(_wrist, a.clavPosFrame).normalize();
      _v2.crossVectors(a.clavRestDirFrame, _v1);
      const sinA = _v2.length();
      if (sinA > 1e-5) {
        _v2.divideScalar(sinA);
        const angleToTarget = Math.atan2(sinA, a.clavRestDirFrame.dot(_v1));
        const clampedSwing = Math.min(swingRad, angleToTarget);
        _qSwing.setFromAxisAngle(_v2, clampedSwing);
        _qClavFrame.copy(_qSwing).multiply(a.clavRestFrame);
      } else {
        _qClavFrame.copy(a.clavRestFrame);
      }
    } else {
      _qClavFrame.copy(a.clavRestFrame);
    }

    // Apply clavicle local rotation and compute updated shoulder joint position in `frame`
    a.clavicle.quaternion.copy(chestQuatFrameInv).multiply(_qClavFrame);
    _shoulder.copy(a.arm.position).applyQuaternion(_qClavFrame).add(a.clavPosFrame);

    // Clamp shoulder-to-wrist reach cleanly within physical arm bounds
    _chord.subVectors(_wrist, _shoulder);
    let reach = _chord.length();
    if (reach < 1e-5) {
      _chord.set(0, 0, 1);
      reach = minArmReach;
    } else {
      _chord.divideScalar(reach);
    }
    if (reach > maxArmReach) {
      reach = maxArmReach;
      _wrist.copy(_shoulder).addScaledVector(_chord, reach);
    } else if (reach < minArmReach) {
      reach = minArmReach;
      _wrist.copy(_shoulder).addScaledVector(_chord, reach);
    }

    // Analytical 2-bone triangle: elbow distance along chord and perpendicular radius
    const L1 = a.upperLen;
    const L2 = a.foreLen;
    const toElbow = (L1 * L1 - L2 * L2 + reach * reach) / (2 * reach);
    const bendR = Math.sqrt(Math.max(0, L1 * L1 - toElbow * toElbow));

    // Elbow pole vector: naturally down-and-outward, clamped inside cockpit tub/door
    _down.copy(DOWN).addScaledVector(_chord, -DOWN.dot(_chord));
    if (_down.lengthSq() < 1e-6) {
      _down.copy(BACK).addScaledVector(_chord, -BACK.dot(_chord));
    }
    _down.normalize();
    _out.crossVectors(_chord, _down).multiplyScalar(side).normalize();

    let swivel = swivelFor(side * handRad);
    const centreX = side * (_shoulder.x + toElbow * _chord.x - seatX);
    const downX = bendR * side * _down.x;
    const outX = bendR * side * _out.x;
    if (centreX + downX * Math.cos(swivel) + outX * Math.sin(swivel) > elbowMaxX) {
      const span = Math.hypot(downX, outX);
      if (span > 1e-6) {
        swivel =
          Math.atan2(outX, downX) - Math.acos(THREE.MathUtils.clamp((elbowMaxX - centreX) / span, -1, 1));
      }
    }

    const cs = Math.cos(swivel);
    const ss = Math.sin(swivel);
    _pole.set(
      _down.x * cs + _out.x * ss,
      _down.y * cs + _out.y * ss,
      _down.z * cs + _out.z * ss
    ).normalize();

    _elbow.copy(_shoulder).addScaledVector(_chord, toElbow).addScaledVector(_pole, bendR);

    // Exact singularity-free elbow hinge axis: pole x chord agrees with dUpper x dFore everywhere
    _dUpper.subVectors(_elbow, _shoulder).normalize();
    _dFore.subVectors(_wrist, _elbow).normalize();
    _hinge.crossVectors(_pole, _chord).normalize();

    // Upper arm orientation in `frame` -> local quaternion
    _ortho.crossVectors(_dUpper, _hinge).normalize();
    quatFromBasis(_dUpper, _hinge, _ortho, _qArmFrame).multiply(a.armBasisInv);
    a.arm.quaternion.copy(_qClavFrame).invert().multiply(_qArmFrame);

    // Untwisted forearm orientation in `frame`
    _ortho.crossVectors(_dFore, _hinge).normalize();
    quatFromBasis(_dFore, _hinge, _ortho, _qForeBase).multiply(a.foreBasisInv);

    // Distribute forearm pronation/supination twist across ForeArm and ForeArm_END without moving the wrist
    _qHandNeutral.copy(_qForeBase).multiply(a.foreEndRest).multiply(a.handRestLocal);
    _qDiff
      .copy(_qForeBase)
      .invert()
      .multiply(_qHandTarget)
      .multiply(_qInv.copy(_qHandNeutral).invert())
      .multiply(_qForeBase);
    const totalTwist = THREE.MathUtils.clamp(
      twistAngleAboutAxis(_qDiff, a.uForeLocal),
      -MAX_FOREARM_TWIST_RAD,
      MAX_FOREARM_TWIST_RAD
    );

    const foreTwist = totalTwist * FOREARM_TWIST_SHARE;
    const endTwist = totalTwist * FOREARM_END_TWIST_SHARE;

    _qForeFrame.copy(_qForeBase).multiply(_qTwist.setFromAxisAngle(a.uForeLocal, foreTwist));
    a.foreArm.quaternion.copy(_qArmFrame).invert().multiply(_qForeFrame);

    a.foreArmEnd.quaternion
      .copy(a.foreEndSwing)
      .multiply(_qTwist.setFromAxisAngle(a.uHandLocal, a.foreEndTwistRest + endTwist));

    // Exact hand local quaternion locking palm orientation to the steering wheel rim
    _qForeEndFrame.copy(_qForeFrame).multiply(a.foreArmEnd.quaternion);
    a.hand.quaternion.copy(_qForeEndFrame).invert().multiply(_qHandTarget);
  };

  // 7. Regrip state & frame update
  let grips = 0;
  let regrip = 0;
  let posedSteer = NaN;
  let posedRegrip = NaN;

  const updateShift = (t: CarTelemetry | null, dt: number): boolean => {
    let dirty = false;
    if (t && (shiftUpAction || shiftDownAction)) {
      if (lastGear !== null && t.gear !== lastGear) {
        const up = t.gear > lastGear;
        const action = (shiftInvertHands ? !up : up) ? shiftUpAction : shiftDownAction;
        if (action) {
          if (shifting && shifting.action !== action) shifting.action.weight = 0;
          shifting = { action, t: 0 };
          dirty = true;
        }
      }
      lastGear = t.gear;
    }
    if (shifting) {
      shifting.t += dt;
      const ms = shifting.t * 1000;
      if (ms >= shiftTotalMs) {
        shifting.action.weight = 0;
        shifting = null;
      } else {
        const pos =
          ms < shiftPositiveMs
            ? shiftPositiveMs > 0
              ? ms / shiftPositiveMs
              : 1
            : ms < shiftPositiveMs + shiftStaticMs
              ? 1
              : shiftNegativeMs > 0
                ? 1 - (ms - shiftPositiveMs - shiftStaticMs) / shiftNegativeMs
                : 0;
        shifting.action.weight = 1;
        shifting.action.time = THREE.MathUtils.clamp(pos, 0, 1) * shifting.action.getClip().duration;
      }
      dirty = true;
    }
    if (dirty) mixer.update(0);
    return dirty;
  };

  const isAnyMeshVisible = (): boolean => {
    if (!group.visible) return false;
    for (let i = 0; i < meshes.length; i++) {
      if (meshes[i].visible) return true;
    }
    return false;
  };

  const update = (rimRad: number, telemetry: CarTelemetry | null, dtSeconds: number) => {
    if (!isAnyMeshVisible()) {
      // Keep gear tracking synced so re-showing hands doesn't trigger a stale shift pulse
      if (telemetry) lastGear = telemetry.gear;
      return;
    }
    if (!Number.isFinite(rimRad)) return;
    const dt = Math.min(0.1, Math.max(0, Number.isFinite(dtSeconds) ? dtSeconds : 0));

    updateShift(telemetry, dt);

    const onGrips = rimRad - Math.PI * grips;
    if (onGrips > regripAt || (grips < 0 && onGrips > regripBack)) grips++;
    else if (onGrips < -regripAt || (grips > 0 && onGrips < -regripBack)) grips--;

    if (opponent) {
      regrip = grips;
      if (regrip === posedRegrip && Math.abs(rimRad - posedSteer) < COARSE_STEP) return;
    } else {
      const step = dt / REGRIP_S;
      regrip += THREE.MathUtils.clamp(grips - regrip, -step, step);
      if (regrip === posedRegrip && rimRad === posedSteer) return;
    }
    posedSteer = rimRad;
    posedRegrip = regrip;

    const held = Math.floor(regrip);
    const frac = regrip - held;
    const eased = frac * frac * (3 - 2 * frac);
    const handRad = THREE.MathUtils.clamp(rimRad - Math.PI * (held + eased), -handMax, handMax);
    const liftM = REGRIP_LIFT_M * 4 * eased * (1 - eased);

    for (let i = 0; i < arms.length; i++) {
      solveArm(arms[i], handRad, liftM);
    }
  };

  // Pose once straight ahead BEFORE governing visibility so hidden player hands start in a valid pose
  for (let i = 0; i < arms.length; i++) {
    solveArm(arms[i], 0, 0);
  }
  posedSteer = 0;
  posedRegrip = 0;

  // 8. Player visibility governance (matches ported-driver.ts); opponents stay visible
  const releases: (() => void)[] = [];
  if (opponent) {
    group.visible = true;
    for (const m of meshes) m.visible = true;
  } else {
    for (const m of meshes) releases.push(governDriverBody(m));
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const release of releases) release();
    releases.length = 0;
    mixer.stopAllAction();
    mixer.uncacheRoot(group);
    for (const s of skeletons) s.dispose();
    skeletons.clear();
    group.removeFromParent();
  };

  return {
    group,
    meshes,
    update,
    dispose,
  };
}
