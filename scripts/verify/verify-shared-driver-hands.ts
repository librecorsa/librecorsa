/**
 * Headless verification of runtime skinned F1 2007 shared driver hands IK controller
 * (`src/lib/render/shared-driver-hands.ts`):
 *
 *   npx tsx scripts/verify/verify-shared-driver-hands.ts
 *
 * 1. Parses the real `f1-2007-driver.glb` into Three.js in Node (stripping image/texture entries
 *    only for headless parsing so no DOM Image decoder is needed).
 * 2. Tests synthetic rigs:
 *    - F1 reclined butterfly (±180°)
 *    - GT3 LHD (±270°)
 *    - Classic RHD deep-dish (±540° with 180° hand-over-hand regrip)
 *    - bmw-m6-gt3-style -0.43 m wheel offset
 *    Checks grip accuracy (<= 0.025 m), exact bone lengths (< 1e-4 m), zero NaN/Inf,
 *    paddle-shift finger animation deltas, player vs opponent visibility governance, and disposal.
 * 3. Real-car audit (skipped gracefully if public/cars/ is absent):
 *    Fits SharedDriverHands onto every non-DRIVER car GLB under
 *    `/Users/alpyalay/Documents/GitHub/librecorsa/public/cars/` and verifies left/right palm
 *    grip accuracy <= 0.03 m at 0°, ±45°, ±90° with zero NaN/Inf.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { CarTelemetry } from "../../src/types/f1";
import { setDriverBodyOutsideView, setDriverBodyShown } from "../../src/lib/render/driver-figure";
import { measureSteerRim, type SteerRimMeasurement } from "../../src/lib/render/steer-rim-measure";
import {
  createSharedDriverHands,
  extractSharedDriverTemplate,
  type SharedDriverHands,
  type SharedDriverTemplate,
} from "../../src/lib/render/shared-driver-hands";

const DEG = Math.PI / 180;
const Z_AXIS = new THREE.Vector3(0, 0, 1);

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail?: string): void {
  if (ok) {
    passed++;
    console.log(`PASS  ${label}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Headless GLB loader (strips image/texture references from the JSON chunk so Node parses without DOM)
// ---------------------------------------------------------------------------------------------------------------------

function stripImagesFromGlb(buf: Buffer): ArrayBuffer {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB file");
  const jsonLen = dv.getUint32(12, true);
  const jsonText = new TextDecoder().decode(new Uint8Array(buf.buffer, buf.byteOffset + 20, jsonLen));
  const j = JSON.parse(jsonText) as Record<string, any>;

  delete j.images;
  delete j.textures;
  delete j.samplers;
  if (Array.isArray(j.materials)) {
    for (const m of j.materials) {
      if (m.pbrMetallicRoughness) {
        delete m.pbrMetallicRoughness.baseColorTexture;
        delete m.pbrMetallicRoughness.metallicRoughnessTexture;
      }
      delete m.normalTexture;
      delete m.occlusionTexture;
      delete m.emissiveTexture;
    }
  }

  const binHeaderOff = 20 + jsonLen;
  const binLen = dv.getUint32(binHeaderOff, true);
  const binChunk = new Uint8Array(buf.buffer, buf.byteOffset + binHeaderOff + 8, binLen);

  const newJsonRaw = new TextEncoder().encode(JSON.stringify(j));
  const pad = (4 - (newJsonRaw.length % 4)) % 4;
  const newJsonLen = newJsonRaw.length + pad;
  const totalLen = 12 + 8 + newJsonLen + 8 + binLen;

  const out = new Uint8Array(totalLen);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, 0x46546c67, true);
  odv.setUint32(4, 2, true);
  odv.setUint32(8, totalLen, true);
  odv.setUint32(12, newJsonLen, true);
  odv.setUint32(16, 0x4e4f534a, true);
  out.set(newJsonRaw, 20);
  for (let i = 0; i < pad; i++) out[20 + newJsonRaw.length + i] = 0x20;
  const newBinOff = 20 + newJsonLen;
  odv.setUint32(newBinOff, binLen, true);
  odv.setUint32(newBinOff + 4, 0x004e4942, true);
  out.set(binChunk, newBinOff + 8);
  return out.buffer;
}

async function loadLocalSharedDriverTemplate(): Promise<SharedDriverTemplate> {
  const candidates = [
    join(process.cwd(), "public/cars/shared/driver/f1-2007-driver.glb"),
    "/Users/alpyalay/Documents/GitHub/lc-wt-circ/public/cars/shared/driver/f1-2007-driver.glb",
    "/Users/alpyalay/Documents/GitHub/librecorsa/public/cars/shared/driver/f1-2007-driver.glb",
  ];
  const path = candidates.find((p) => existsSync(p));
  if (!path) throw new Error(`Shared driver GLB not found in any of: ${candidates.join(", ")}`);
  const stripped = stripImagesFromGlb(readFileSync(path));
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(stripped, "");
  const tpl = extractSharedDriverTemplate({ scene: gltf.scene, animations: gltf.animations });
  if (!tpl) throw new Error("extractSharedDriverTemplate returned null");
  return tpl;
}

// ---------------------------------------------------------------------------------------------------------------------
// Verification helpers
// ---------------------------------------------------------------------------------------------------------------------

function makeTelemetry(gear: number): CarTelemetry {
  return { gear } as unknown as CarTelemetry;
}

/** Advances the hands at `deg` long enough for any 180° regrip blend to settle completely. */
function settle(hands: SharedDriverHands, deg: number, telemetry: CarTelemetry | null = null): void {
  for (let i = 0; i < 40; i++) {
    hands.update(deg * DEG, telemetry, 0.05);
  }
}

/** Expected wrapped angle the hands hold after settling at `deg` (matches regrip half-turns). */
function targetGripWorld(
  wheelPos: THREE.Vector3,
  wheelQuat: THREE.Quaternion,
  rim: SteerRimMeasurement,
  side: 1 | -1,
  angleRad: number
): THREE.Vector3 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const x = side * rim.radiusM;
  const y = rim.gripY;
  return new THREE.Vector3(x * c - y * s, x * s + y * c, rim.gripZ).applyQuaternion(wheelQuat).add(wheelPos);
}

/** Minimum distance from `actual` to the grip at `deg`, `deg ± 180°`, or `deg ± 360°` (handles wrapped regrip turns). */
function minWrappedGripError(
  actual: THREE.Vector3,
  wheelPos: THREE.Vector3,
  wheelQuat: THREE.Quaternion,
  rim: SteerRimMeasurement,
  side: 1 | -1,
  deg: number,
  allowHalfTurns: boolean
): number {
  const baseRad = deg * DEG;
  if (!allowHalfTurns) {
    return actual.distanceTo(targetGripWorld(wheelPos, wheelQuat, rim, side, baseRad));
  }
  let best = Infinity;
  for (let k = -4; k <= 4; k++) {
    const d = actual.distanceTo(targetGripWorld(wheelPos, wheelQuat, rim, side, baseRad - k * Math.PI));
    if (d < best) best = d;
  }
  return best;
}

function checkAllMatricesFinite(root: THREE.Object3D): boolean {
  let ok = true;
  root.traverse((o) => {
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(o.matrix.elements[i]) || !Number.isFinite(o.matrixWorld.elements[i])) {
        ok = false;
      }
    }
  });
  return ok;
}

interface RigMetrics {
  errL: number;
  errR: number;
  boneLenErr: number;
  maxEndToHandDeg: number;
  maxWristBendDeg: number;
  minSeamRadiusMm: number;
  seamVertCount: number;
  finite: boolean;
}

/**
 * Computes minimum 3D distance from the wrist-seam centroid across the 75 shared glove wrist-cuff vertices
 * (`w(ForeArm_END) > 0.15 && w(HAND) > 0.15`) skinned with `DRV_GLOVES` bind matrices and bone weights.
 */
function measureWristSeamMinRadiusMm(
  gloves: THREE.SkinnedMesh,
  endBoneName: string,
  handBoneName: string
): { count: number; minRMm: number } {
  const skel = gloves.skeleton;
  skel.update();
  const endIdx = skel.bones.findIndex((b) => b.name === endBoneName);
  const handIdx = skel.bones.findIndex((b) => b.name === handBoneName);
  if (endIdx < 0 || handIdx < 0) return { count: 0, minRMm: 0 };

  const posAttr = gloves.geometry.getAttribute("position");
  const jIdxAttr = gloves.geometry.getAttribute("skinIndex");
  const jWtAttr = gloves.geometry.getAttribute("skinWeight");
  const boneMats = skel.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skel.boneInverses[i]));

  const verts: THREE.Vector3[] = [];
  const v = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    const j0 = jIdxAttr.getX(i), j1 = jIdxAttr.getY(i), j2 = jIdxAttr.getZ(i), j3 = jIdxAttr.getW(i);
    const w0 = jWtAttr.getX(i), w1 = jWtAttr.getY(i), w2 = jWtAttr.getZ(i), w3 = jWtAttr.getW(i);
    let wEnd = 0;
    let wHand = 0;
    if (j0 === endIdx) wEnd += w0;
    if (j1 === endIdx) wEnd += w1;
    if (j2 === endIdx) wEnd += w2;
    if (j3 === endIdx) wEnd += w3;
    if (j0 === handIdx) wHand += w0;
    if (j1 === handIdx) wHand += w1;
    if (j2 === handIdx) wHand += w2;
    if (j3 === handIdx) wHand += w3;
    if (wEnd > 0.15 && wHand > 0.15) {
      v.set(0, 0, 0);
      if (w0 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j0]); v.addScaledVector(tmp, w0); }
      if (w1 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j1]); v.addScaledVector(tmp, w1); }
      if (w2 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j2]); v.addScaledVector(tmp, w2); }
      if (w3 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j3]); v.addScaledVector(tmp, w3); }
      verts.push(v.clone());
    }
  }
  if (verts.length === 0) return { count: 0, minRMm: 0 };
  const centroid = new THREE.Vector3();
  for (const p of verts) centroid.add(p);
  centroid.divideScalar(verts.length);
  let minR = Infinity;
  for (const p of verts) {
    const r = p.distanceTo(centroid);
    if (r < minR) minR = r;
  }
  return { count: verts.length, minRMm: minR * 1000 };
}

/**
 * Computes maximum skinned world `Y` across all `DRV_SUIT` knee/shin/heel/foot vertices
 * (combined weight >= 0.2 on `DRV_RIG_Shin_*`, `DRV_RIG_Hill_*`, `DRV_RIG_Foot_*`).
 */
function measureMaxSkinnedKneeFootY(suit: THREE.SkinnedMesh): number {
  const skel = suit.skeleton;
  skel.update();
  const lowerLegBones = new Set<number>();
  skel.bones.forEach((b, i) => {
    if (b.name.includes("Shin_") || b.name.includes("Hill_") || b.name.includes("Foot_")) {
      lowerLegBones.add(i);
    }
  });
  const posAttr = suit.geometry.getAttribute("position");
  const jIdxAttr = suit.geometry.getAttribute("skinIndex");
  const jWtAttr = suit.geometry.getAttribute("skinWeight");
  const boneMats = skel.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skel.boneInverses[i]));
  const v = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  let maxY = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const j0 = jIdxAttr.getX(i), j1 = jIdxAttr.getY(i), j2 = jIdxAttr.getZ(i), j3 = jIdxAttr.getW(i);
    const w0 = jWtAttr.getX(i), w1 = jWtAttr.getY(i), w2 = jWtAttr.getZ(i), w3 = jWtAttr.getW(i);
    let wLeg = 0;
    if (lowerLegBones.has(j0)) wLeg += w0;
    if (lowerLegBones.has(j1)) wLeg += w1;
    if (lowerLegBones.has(j2)) wLeg += w2;
    if (lowerLegBones.has(j3)) wLeg += w3;
    if (wLeg < 0.2) continue;
    v.set(0, 0, 0);
    if (w0 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(suit.bindMatrix).applyMatrix4(boneMats[j0]); v.addScaledVector(tmp, w0); }
    if (w1 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(suit.bindMatrix).applyMatrix4(boneMats[j1]); v.addScaledVector(tmp, w1); }
    if (w2 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(suit.bindMatrix).applyMatrix4(boneMats[j2]); v.addScaledVector(tmp, w2); }
    if (w3 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(suit.bindMatrix).applyMatrix4(boneMats[j3]); v.addScaledVector(tmp, w3); }
    if (v.y > maxY) maxY = v.y;
  }
  return maxY;
}

const CURLED_FINGERS_L = new Set([
  "DRV_HAND_Index1", "DRV_HAND_Index2", "DRV_HAND_Index3",
  "DRV_HAND_Middle1", "DRV_HAND_Middle2", "DRV_HAND_Middle3",
  "DRV_HAND_Ring1", "DRV_HAND_Ring2", "DRV_HAND_Ring3",
  "DRV_HAND_Pinkie1", "DRV_HAND_Pinkie2", "DRV_HAND_Pinkie3",
]);
const CURLED_FINGERS_R = new Set([
  "DRV_HAND_Index4", "DRV_HAND_Index5", "DRV_HAND_Index6",
  "DRV_HAND_Middle4", "DRV_HAND_Middle5", "DRV_HAND_Middle6",
  "DRV_HAND_Ring4", "DRV_HAND_Ring5", "DRV_HAND_Ring6",
  "DRV_HAND_Pinkie4", "DRV_HAND_Pinkie5", "DRV_HAND_Pinkie6",
]);
const IMR_FINGERS_ALL = new Set([
  "DRV_HAND_Index1", "DRV_HAND_Index2", "DRV_HAND_Index3",
  "DRV_HAND_Middle1", "DRV_HAND_Middle2", "DRV_HAND_Middle3",
  "DRV_HAND_Ring1", "DRV_HAND_Ring2", "DRV_HAND_Ring3",
  "DRV_HAND_Index4", "DRV_HAND_Index5", "DRV_HAND_Index6",
  "DRV_HAND_Middle4", "DRV_HAND_Middle5", "DRV_HAND_Middle6",
  "DRV_HAND_Ring4", "DRV_HAND_Ring5", "DRV_HAND_Ring6",
]);

interface SkinnedFistMetrics {
  fistOffsetLMm: THREE.Vector3;
  fistOffsetRMm: THREE.Vector3;
  maxFistDistMm: number;
  maxFistZMm: number;
  fistLRAsymYMm: number;
  fingMedDistMm: number;
}

/**
 * Evaluates actual skinned `DRV_GLOVES` curled-finger geometry directly against the car's `STEER`
 * wheel-local grip targets and actual `STEER` mesh vertices at straight-ahead (0°).
 */
function measureSkinnedFistToSteer(
  gloves: THREE.SkinnedMesh,
  invSteerWorld: THREE.Matrix4,
  rim: SteerRimMeasurement,
  steerVertsLocal: readonly THREE.Vector3[] | null
): SkinnedFistMetrics {
  const skel = gloves.skeleton;
  skel.update();
  const boneMats = skel.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skel.boneInverses[i]));
  const idxL = new Set<number>();
  const idxR = new Set<number>();
  const idxImr = new Set<number>();
  skel.bones.forEach((b, i) => {
    if (CURLED_FINGERS_L.has(b.name)) idxL.add(i);
    if (CURLED_FINGERS_R.has(b.name)) idxR.add(i);
    if (IMR_FINGERS_ALL.has(b.name)) idxImr.add(i);
  });

  const posAttr = gloves.geometry.getAttribute("position");
  const jIdxAttr = gloves.geometry.getAttribute("skinIndex");
  const jWtAttr = gloves.geometry.getAttribute("skinWeight");
  const sumL = new THREE.Vector3();
  const sumR = new THREE.Vector3();
  let nL = 0;
  let nR = 0;
  const imrDistsMm: number[] = [];
  const v = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    const j0 = jIdxAttr.getX(i), j1 = jIdxAttr.getY(i), j2 = jIdxAttr.getZ(i), j3 = jIdxAttr.getW(i);
    const w0 = jWtAttr.getX(i), w1 = jWtAttr.getY(i), w2 = jWtAttr.getZ(i), w3 = jWtAttr.getW(i);
    let wL = 0;
    let wR = 0;
    let wImr = 0;
    if (idxL.has(j0)) wL += w0;
    if (idxL.has(j1)) wL += w1;
    if (idxL.has(j2)) wL += w2;
    if (idxL.has(j3)) wL += w3;
    if (idxR.has(j0)) wR += w0;
    if (idxR.has(j1)) wR += w1;
    if (idxR.has(j2)) wR += w2;
    if (idxR.has(j3)) wR += w3;
    if (idxImr.has(j0)) wImr += w0;
    if (idxImr.has(j1)) wImr += w1;
    if (idxImr.has(j2)) wImr += w2;
    if (idxImr.has(j3)) wImr += w3;
    if (wL < 0.5 && wR < 0.5) continue;

    v.set(0, 0, 0);
    if (w0 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j0]); v.addScaledVector(tmp, w0); }
    if (w1 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j1]); v.addScaledVector(tmp, w1); }
    if (w2 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j2]); v.addScaledVector(tmp, w2); }
    if (w3 > 0) { tmp.fromBufferAttribute(posAttr, i).applyMatrix4(gloves.bindMatrix).applyMatrix4(boneMats[j3]); v.addScaledVector(tmp, w3); }
    v.applyMatrix4(invSteerWorld);

    if (wL >= 0.5) {
      sumL.add(v);
      nL++;
    }
    if (wR >= 0.5) {
      sumR.add(v);
      nR++;
    }
    if (wImr >= 0.5 && steerVertsLocal && steerVertsLocal.length > 0) {
      let bestSq = Infinity;
      for (let k = 0; k < steerVertsLocal.length; k++) {
        const dSq = v.distanceToSquared(steerVertsLocal[k]);
        if (dSq < bestSq) bestSq = dSq;
      }
      imrDistsMm.push(Math.sqrt(bestSq) * 1000);
    }
  }

  const fistL = nL > 0 ? sumL.divideScalar(nL) : new THREE.Vector3();
  const fistR = nR > 0 ? sumR.divideScalar(nR) : new THREE.Vector3();
  const gripL = new THREE.Vector3(rim.radiusM, rim.gripY, rim.gripZ);
  const gripR = new THREE.Vector3(-rim.radiusM, rim.gripY, rim.gripZ);
  const fistOffsetLMm = fistL.clone().sub(gripL).multiplyScalar(1000);
  const fistOffsetRMm = fistR.clone().sub(gripR).multiplyScalar(1000);
  imrDistsMm.sort((a, b) => a - b);
  const fingMedDistMm = imrDistsMm.length > 0 ? imrDistsMm[Math.floor(imrDistsMm.length / 2)] : 0;

  return {
    fistOffsetLMm,
    fistOffsetRMm,
    maxFistDistMm: Math.max(fistOffsetLMm.length(), fistOffsetRMm.length()),
    maxFistZMm: Math.max(Math.abs(fistOffsetLMm.z), Math.abs(fistOffsetRMm.z)),
    fistLRAsymYMm: Math.abs(fistOffsetLMm.y - fistOffsetRMm.y),
    fingMedDistMm,
  };
}

function measurePose(
  frame: THREE.Group,
  hands: SharedDriverHands,
  tpl: SharedDriverTemplate,
  wheelPos: THREE.Vector3,
  wheelQuat: THREE.Quaternion,
  rim: SteerRimMeasurement,
  deg: number,
  allowHalfTurns: boolean
): RigMetrics {
  frame.updateMatrixWorld(true);
  const bn = tpl.metadata.boneNames;
  const armL = hands.group.getObjectByName(bn.armL)!;
  const armR = hands.group.getObjectByName(bn.armR)!;
  const foreL = hands.group.getObjectByName(bn.forearmL)!;
  const foreR = hands.group.getObjectByName(bn.forearmR)!;
  const endL = hands.group.getObjectByName(bn.forearmEndL)!;
  const endR = hands.group.getObjectByName(bn.forearmEndR)!;
  const handL = hands.group.getObjectByName(bn.handL)!;
  const handR = hands.group.getObjectByName(bn.handR)!;
  const gloves = hands.group.getObjectByName("DRV_GLOVES") as THREE.SkinnedMesh;

  const pArmL = new THREE.Vector3().setFromMatrixPosition(armL.matrixWorld);
  const pForeL = new THREE.Vector3().setFromMatrixPosition(foreL.matrixWorld);
  const pHandL = new THREE.Vector3().setFromMatrixPosition(handL.matrixWorld);
  const pArmR = new THREE.Vector3().setFromMatrixPosition(armR.matrixWorld);
  const pForeR = new THREE.Vector3().setFromMatrixPosition(foreR.matrixWorld);
  const pHandR = new THREE.Vector3().setFromMatrixPosition(handR.matrixWorld);

  const gripInHandL = new THREE.Vector3().fromArray(tpl.metadata.gripInHandL);
  const gripInHandR = new THREE.Vector3().fromArray(tpl.metadata.gripInHandR);
  const actualGripL = gripInHandL.clone().applyMatrix4(handL.matrixWorld);
  const actualGripR = gripInHandR.clone().applyMatrix4(handR.matrixWorld);

  const errL = minWrappedGripError(actualGripL, wheelPos, wheelQuat, rim, 1, deg, allowHalfTurns);
  const errR = minWrappedGripError(actualGripR, wheelPos, wheelQuat, rim, -1, deg, allowHalfTurns);

  const boneLenErr = Math.max(
    Math.abs(pArmL.distanceTo(pForeL) - tpl.metadata.armLengthsM.upperL),
    Math.abs(pForeL.distanceTo(pHandL) - tpl.metadata.armLengthsM.forearmL),
    Math.abs(pArmR.distanceTo(pForeR) - tpl.metadata.armLengthsM.upperR),
    Math.abs(pForeR.distanceTo(pHandR) - tpl.metadata.armLengthsM.forearmR)
  );

  // Anatomical wrist angles: END -> HAND relative rotation and angle(foreDir, hand -Y)
  const foreDirL = pHandL.clone().sub(pForeL).normalize();
  const foreDirR = pHandR.clone().sub(pForeR).normalize();
  const qEndL = new THREE.Quaternion().setFromRotationMatrix(endL.matrixWorld).normalize();
  const qHandL = new THREE.Quaternion().setFromRotationMatrix(handL.matrixWorld).normalize();
  const qEndR = new THREE.Quaternion().setFromRotationMatrix(endR.matrixWorld).normalize();
  const qHandR = new THREE.Quaternion().setFromRotationMatrix(handR.matrixWorld).normalize();
  const maxEndToHandDeg = Math.max(qEndL.angleTo(qHandL), qEndR.angleTo(qHandR)) / DEG;
  const handMinusYL = new THREE.Vector3(0, -1, 0).applyQuaternion(qHandL).normalize();
  const handMinusYR = new THREE.Vector3(0, -1, 0).applyQuaternion(qHandR).normalize();
  const maxWristBendDeg =
    Math.max(
      Math.acos(THREE.MathUtils.clamp(foreDirL.dot(handMinusYL), -1, 1)),
      Math.acos(THREE.MathUtils.clamp(foreDirR.dot(handMinusYR), -1, 1))
    ) / DEG;

  const seamL = measureWristSeamMinRadiusMm(gloves, bn.forearmEndL, bn.handL);
  const seamR = measureWristSeamMinRadiusMm(gloves, bn.forearmEndR, bn.handR);
  const minSeamRadiusMm = Math.min(seamL.minRMm, seamR.minRMm);
  const seamVertCount = Math.min(seamL.count, seamR.count);

  return {
    errL,
    errR,
    boneLenErr,
    maxEndToHandDeg,
    maxWristBendDeg,
    minSeamRadiusMm,
    seamVertCount,
    finite: checkAllMatricesFinite(hands.group),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Synthetic rig tests
// ---------------------------------------------------------------------------------------------------------------------

function buildSyntheticWheel(radiusM: number, gripY: number, gripZ: number, isRound: boolean): THREE.Group {
  const steer = new THREE.Group();
  if (isRound) {
    const rim = new THREE.Mesh(new THREE.TorusGeometry(radiusM, 0.015, 12, 48));
    rim.position.set(0, gripY, gripZ);
    steer.add(rim);
  } else {
    const gripGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.11, 14, 1);
    const left = new THREE.Mesh(gripGeo);
    left.position.set(radiusM, gripY, gripZ);
    const right = new THREE.Mesh(gripGeo);
    right.position.set(-radiusM, gripY, gripZ);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(radiusM * 1.5, 0.1, 0.016));
    plate.position.set(0, gripY, gripZ);
    steer.add(left, right, plate);
  }
  return steer;
}

function runSyntheticSuite(tpl: SharedDriverTemplate): void {
  setDriverBodyShown(true);
  setDriverBodyOutsideView(false);

  const rigs: Array<{
    name: string;
    helmet: THREE.Vector3;
    wheelPos: THREE.Vector3;
    wheelPitchDeg: number;
    radiusM: number;
    gripY: number;
    gripZ: number;
    isRound: boolean;
    openCockpit: boolean;
    anglesDeg: number[];
  }> = [
    {
      name: "F1 reclined butterfly (±180°)",
      helmet: new THREE.Vector3(0, 0.745, -0.055),
      wheelPos: new THREE.Vector3(0, 0.596, 0.474),
      wheelPitchDeg: 0,
      radiusM: 0.13,
      gripY: 0.02,
      gripZ: -0.045,
      isRound: false,
      openCockpit: true,
      anglesDeg: [0, 45, -45, 90, -90, 135, -135, 180, -180],
    },
    {
      name: "GT3 LHD (±270°)",
      helmet: new THREE.Vector3(0.4, 0.95, -0.62),
      wheelPos: new THREE.Vector3(0.4, 0.73, -0.14),
      wheelPitchDeg: -10,
      radiusM: 0.145,
      gripY: 0.008,
      gripZ: -0.003,
      isRound: false,
      openCockpit: false,
      anglesDeg: [0, 45, -45, 90, -90, 135, -135, 180, -180, 270, -270],
    },
    {
      name: "Classic RHD deep-dish (±540° regrip)",
      helmet: new THREE.Vector3(-0.35, 1.0, -0.25),
      wheelPos: new THREE.Vector3(-0.35, 0.75, 0.34),
      wheelPitchDeg: -18,
      radiusM: 0.175,
      gripY: -0.01,
      gripZ: -0.1,
      isRound: true,
      openCockpit: false,
      anglesDeg: [0, 45, -45, 90, -90, 135, -135, 180, -180, 360, -360, 540, -540],
    },
    {
      name: "bmw-m6-gt3 -0.43 m gripZ offset",
      helmet: new THREE.Vector3(0.27, 0.97, -0.52),
      wheelPos: new THREE.Vector3(0.27, 0.71, 0.44),
      wheelPitchDeg: -4.6,
      radiusM: 0.138,
      gripY: -0.006,
      gripZ: -0.43,
      isRound: false,
      openCockpit: false,
      anglesDeg: [0, 45, -45, 90, -90, 135, -135, 180, -180],
    },
  ];

  for (const cfg of rigs) {
    const frame = new THREE.Group();
    const wheel = buildSyntheticWheel(cfg.radiusM, cfg.gripY, cfg.gripZ, cfg.isRound);
    wheel.position.copy(cfg.wheelPos);
    wheel.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -cfg.wheelPitchDeg * DEG);
    frame.add(wheel);

    const rim = measureSteerRim(wheel);
    const hands = createSharedDriverHands(tpl, {
      helmet: cfg.helmet,
      wheel,
      frame,
      rim,
      openCockpit: cfg.openCockpit,
    });
    frame.add(hands.group);

    let maxGripErr = 0;
    let maxBoneErr = 0;
    let maxEndToHandDeg = 0;
    let maxWristBendDeg = 0;
    let minSeamRadiusMm = Infinity;
    let allFinite = true;

    // Also test smooth mid-regrip transition (non-settled ramp) on the round wheel
    if (cfg.isRound) {
      let midFinite = true;
      for (let d = 0; d <= 360; d += 10) {
        hands.update(d * DEG, null, 1 / 60);
        frame.updateMatrixWorld(true);
        if (!checkAllMatricesFinite(hands.group)) midFinite = false;
      }
      check(`synthetic ${cfg.name} mid-regrip finite`, midFinite);
    }

    for (const deg of cfg.anglesDeg) {
      settle(hands, deg);
      const allowHalf = Math.abs(deg) > 145;
      const m = measurePose(frame, hands, tpl, wheel.position, wheel.quaternion, rim, deg, allowHalf);
      maxGripErr = Math.max(maxGripErr, m.errL, m.errR);
      maxBoneErr = Math.max(maxBoneErr, m.boneLenErr);
      if (Math.abs(deg) <= 90) {
        maxEndToHandDeg = Math.max(maxEndToHandDeg, m.maxEndToHandDeg);
        maxWristBendDeg = Math.max(maxWristBendDeg, m.maxWristBendDeg);
        minSeamRadiusMm = Math.min(minSeamRadiusMm, m.minSeamRadiusMm);
      }
      if (!m.finite) allFinite = false;
    }

    // Check skinned fist-to-rim pocket alignment at straight-ahead (0°), neck clearance, and knees/feet below wheel
    settle(hands, 0);
    frame.updateMatrixWorld(true);
    const gloves = hands.group.getObjectByName("DRV_GLOVES") as THREE.SkinnedMesh;
    const invWheelWorld = wheel.matrixWorld.clone().invert();
    const fist = measureSkinnedFistToSteer(gloves, invWheelWorld, rim, null);
    const neck = hands.group.getObjectByName(tpl.metadata.boneNames.neck)!;
    const neckY = new THREE.Vector3().setFromMatrixPosition(neck.matrixWorld).y;
    const neckClearance = cfg.helmet.y - neckY;
    const suit = hands.group.getObjectByName("DRV_SUIT") as THREE.SkinnedMesh;
    const maxKneeFootY = measureMaxSkinnedKneeFootY(suit);
    const wheelBottomY = wheel.position.y - rim.radiusM;
    const kneeFootClearanceMm = (wheelBottomY - maxKneeFootY) * 1000;

    check(
      `synthetic ${cfg.name} grip <= 0.010 m`,
      maxGripErr <= 0.01,
      `maxGripErr=${(maxGripErr * 1000).toFixed(2)} mm`
    );
    check(
      `synthetic ${cfg.name} skinned fist pocket <= 24 mm, |dz| <= 22 mm & L/R dy <= 6 mm`,
      fist.maxFistDistMm <= 24 && fist.maxFistZMm <= 22 && fist.fistLRAsymYMm <= 6,
      `fistL=(${fist.fistOffsetLMm.x.toFixed(1)},${fist.fistOffsetLMm.y.toFixed(1)},${fist.fistOffsetLMm.z.toFixed(1)}) mm |fist|=${fist.maxFistDistMm.toFixed(1)} mm dyLR=${fist.fistLRAsymYMm.toFixed(1)} mm`
    );
    check(
      `synthetic ${cfg.name} bone lengths < 1e-4 m`,
      maxBoneErr < 1e-4,
      `maxBoneErr=${maxBoneErr.toExponential(2)} m`
    );
    check(
      `synthetic ${cfg.name} wrist angles <= 70° & seam >= 18.5 mm`,
      maxEndToHandDeg <= 70 && maxWristBendDeg <= 70 && minSeamRadiusMm >= 18.5,
      `E->H=${maxEndToHandDeg.toFixed(1)}° bend=${maxWristBendDeg.toFixed(1)}° minSeam=${minSeamRadiusMm.toFixed(1)} mm`
    );
    check(
      `synthetic ${cfg.name} knees/feet below steering wheel (>= 50 mm)`,
      kneeFootClearanceMm >= 50,
      `belowWheelBot=${kneeFootClearanceMm.toFixed(1)} mm`
    );
    check(`synthetic ${cfg.name} all matrices finite`, allFinite);
    check(
      `synthetic ${cfg.name} suit neck clears eye`,
      neckClearance >= 0.1,
      `neckBelowHelmet=${(neckClearance * 1000).toFixed(1)} mm`
    );

    hands.dispose();
  }

  // Paddle-shift animation test
  {
    const frame = new THREE.Group();
    const wheel = buildSyntheticWheel(0.135, 0, -0.02, false);
    wheel.position.set(0, 0.6, 0.45);
    frame.add(wheel);
    const hands = createSharedDriverHands(tpl, {
      helmet: new THREE.Vector3(0, 0.75, -0.05),
      wheel,
      frame,
      openCockpit: true,
    });
    frame.add(hands.group);

    const idx4 = hands.group.getObjectByName("DRV_HAND_Index4")!;
    const idx2 = hands.group.getObjectByName("DRV_HAND_Index2")!;
    const restUp = idx4.quaternion.clone();
    const restDw = idx2.quaternion.clone();

    // Prime gear 3
    hands.update(0, makeTelemetry(3), 1 / 60);
    // Upshift 3 -> 4, advance ~75 ms (halfway into positiveMs = 150 ms -> mid keyframe of shift_up!)
    hands.update(0, makeTelemetry(4), 0.075);
    const deltaUp = restUp.angleTo(idx4.quaternion);
    // Let shift finish (> 310 ms)
    for (let i = 0; i < 10; i++) hands.update(0, makeTelemetry(4), 0.05);
    const afterUp = restUp.angleTo(idx4.quaternion);

    // Downshift 4 -> 3, advance 150 ms (peak of shift_dw!)
    hands.update(0, makeTelemetry(3), 0.15);
    const deltaDw = restDw.angleTo(idx2.quaternion);
    for (let i = 0; i < 10; i++) hands.update(0, makeTelemetry(3), 0.05);
    const afterDw = restDw.angleTo(idx2.quaternion);

    check(
      "paddle shift_up flexes finger bone and returns to rest",
      deltaUp > 0.05 && afterUp < 1e-3,
      `peak=${(deltaUp / DEG).toFixed(1)}° rest=${(afterUp / DEG).toFixed(3)}°`
    );
    check(
      "paddle shift_dw flexes finger bone and returns to rest",
      deltaDw > 0.1 && afterDw < 1e-3,
      `peak=${(deltaDw / DEG).toFixed(1)}° rest=${(afterDw / DEG).toFixed(3)}°`
    );
    hands.dispose();
  }

  // Visibility governance & disposal test
  {
    setDriverBodyShown(false);
    setDriverBodyOutsideView(false);

    const frame = new THREE.Group();
    const wheel = buildSyntheticWheel(0.14, 0, -0.02, true);
    wheel.position.set(0.35, 0.72, 0.05);
    frame.add(wheel);

    const player = createSharedDriverHands(tpl, {
      helmet: new THREE.Vector3(0.35, 0.94, -0.45),
      wheel,
      frame,
      opponent: false,
    });
    const opp = createSharedDriverHands(tpl, {
      helmet: new THREE.Vector3(0.35, 0.94, -0.45),
      wheel,
      frame,
      opponent: true,
    });
    frame.add(player.group, opp.group);

    check(
      "player hands hidden onboard when Driver hands = false",
      player.meshes.length === 2 && player.meshes.every((m) => m.visible === false),
      `meshes=${player.meshes.length}`
    );
    check("opponent hands stay visible when Driver hands = false", opp.meshes.every((m) => m.visible === true));

    setDriverBodyOutsideView(true);
    check("player hands shown in exterior view even with toggle off", player.meshes.every((m) => m.visible === true));

    setDriverBodyOutsideView(false);
    check("player hands hidden again back onboard", player.meshes.every((m) => m.visible === false));

    setDriverBodyShown(true);
    check("player hands shown onboard when Driver hands = true", player.meshes.every((m) => m.visible === true));

    // Dispose releases governDriverBody handles
    const playerMeshes = [...player.meshes];
    player.dispose();
    check("dispose detaches group from parent", player.group.parent === null);
    setDriverBodyShown(false);
    check(
      "dispose releases visibility registry handles",
      playerMeshes.every((m) => m.visible === true)
    );
    opp.dispose();
    setDriverBodyShown(true);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Real-car GLB audit (every non-DRIVER car under /Users/alpyalay/Documents/GitHub/librecorsa/public/cars/)
// ---------------------------------------------------------------------------------------------------------------------

interface GltfJson {
  nodes?: Array<{
    name?: string;
    children?: number[];
    mesh?: number;
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
    extras?: Record<string, any>;
  }>;
  meshes?: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: string;
    normalized?: boolean;
  }>;
  bufferViews?: Array<{
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
    extensions?: {
      EXT_meshopt_compression?: {
        buffer: number;
        byteOffset?: number;
        byteLength: number;
        byteStride: number;
        count: number;
        mode: "ATTRIBUTES" | "TRIANGLES" | "INDICES";
        filter?: "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL";
      };
    };
  }>;
}

function nodeLocalMatrix(n: NonNullable<GltfJson["nodes"]>[number]): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (n.matrix) return m.fromArray(n.matrix);
  const pos = n.translation ? new THREE.Vector3(n.translation[0], n.translation[1], n.translation[2]) : new THREE.Vector3();
  const quat = n.rotation
    ? new THREE.Quaternion(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3])
    : new THREE.Quaternion();
  const scl = n.scale ? new THREE.Vector3(n.scale[0], n.scale[1], n.scale[2]) : new THREE.Vector3(1, 1, 1);
  return m.compose(pos, quat, scl);
}

function compScale(ct: number): number {
  if (ct === 5120) return 127;
  if (ct === 5121) return 255;
  if (ct === 5122) return 32767;
  if (ct === 5123) return 65535;
  return 1;
}

function compByteSize(ct: number): number {
  if (ct === 5120 || ct === 5121) return 1;
  if (ct === 5122 || ct === 5123) return 2;
  return 4;
}

function readVec3(dv: DataView, off: number, ct: number, norm: boolean): [number, number, number] {
  const s = norm ? compScale(ct) : 1;
  if (ct === 5126) return [dv.getFloat32(off, true), dv.getFloat32(off + 4, true), dv.getFloat32(off + 8, true)];
  if (ct === 5122)
    return [
      Math.max(-1, dv.getInt16(off, true) / s),
      Math.max(-1, dv.getInt16(off + 2, true) / s),
      Math.max(-1, dv.getInt16(off + 4, true) / s),
    ];
  if (ct === 5123) return [dv.getUint16(off, true) / s, dv.getUint16(off + 2, true) / s, dv.getUint16(off + 4, true) / s];
  if (ct === 5120)
    return [Math.max(-1, dv.getInt8(off) / s), Math.max(-1, dv.getInt8(off + 1) / s), Math.max(-1, dv.getInt8(off + 2) / s)];
  return [dv.getUint8(off) / s, dv.getUint8(off + 1) / s, dv.getUint8(off + 2) / s];
}

async function runRealCarAudit(tpl: SharedDriverTemplate): Promise<void> {
  const carsRoot = "/Users/alpyalay/Documents/GitHub/librecorsa/public/cars";
  if (!existsSync(carsRoot)) {
    console.log(`SKIP  real-car audit (${carsRoot} not present)`);
    return;
  }

  setDriverBodyShown(true);
  setDriverBodyOutsideView(false);

  const meshoptMod = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  const meshopt = meshoptMod.MeshoptDecoder;
  await meshopt.ready;

  const carDirs = readdirSync(carsRoot)
    .filter((d) => {
      if (d === "shared") return false;
      try {
        return statSync(join(carsRoot, d, "model")).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();

  const rows: Array<{
    carId: string;
    err0Mm: number;
    err45Mm: number;
    err90Mm: number;
    maxErrMm: number;
    fistOffsetLMm: [number, number, number];
    maxFistDistMm: number;
    maxFistZMm: number;
    fistLRAsymYMm: number;
    fingMedDistMm: number;
    maxEndToHandDeg: number;
    maxWristBendDeg: number;
    minSeamRadiusMm: number;
    kneeFootBelowMm: number;
    boneErrMm: number;
    neckBelowMm: number;
  }> = [];

  for (const dir of carDirs) {
    const mdir = join(carsRoot, dir, "model");
    const glbs = readdirSync(mdir)
      .filter((f) => f.endsWith(".glb"))
      .sort();
    for (const file of glbs) {
      const carId = file.replace(/\.glb$/, "");
      const buf = readFileSync(join(mdir, file));
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      if (dv.getUint32(0, true) !== 0x46546c67) continue;
      const jLen = dv.getUint32(12, true);
      const j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf.buffer, buf.byteOffset + 20, jLen))) as GltfJson;
      const bLen = dv.getUint32(20 + jLen, true);
      const bin = new Uint8Array(buf.buffer, buf.byteOffset + 28 + jLen, bLen);
      const nodes = j.nodes ?? [];

      // Skip cars with built-in DRIVER nodes except f1-2007-honda (included as reference baseline)
      if (nodes.some((n) => n.name === "DRIVER") && carId !== "f1-2007-honda") continue;
      const steerIdx = nodes.findIndex((n) => n.name === "STEER" || n.name === "STEER_BASE");
      if (steerIdx < 0) continue;

      const parentOf = new Map<number, number>();
      nodes.forEach((n, idx) => {
        for (const c of n.children ?? []) parentOf.set(c, idx);
      });

      // Compute STEER transform in car-body frame
      const steerWorld = new THREE.Matrix4();
      for (let idx: number | undefined = steerIdx; idx !== undefined; idx = parentOf.get(idx)) {
        steerWorld.premultiply(nodeLocalMatrix(nodes[idx]));
      }
      const wheelPos = new THREE.Vector3();
      const wheelQuat = new THREE.Quaternion();
      steerWorld.decompose(wheelPos, wheelQuat, new THREE.Vector3());
      wheelQuat.normalize();

      // Helmet position matching lc26-car-model.ts / ported-car-model.ts
      const carNode = nodes.find((n) => n.extras?.cameras || n.extras?.helmet || n.extras?.wheelCentres);
      const extras = carNode?.extras ?? {};
      let helmet: THREE.Vector3;
      if (extras.helmet?.pos) {
        helmet = new THREE.Vector3(...extras.helmet.pos);
      } else if (extras.cameras?.cockpit?.pos) {
        const e = extras.cameras.cockpit.pos as [number, number, number];
        helmet = new THREE.Vector3(e[0], e[1] + 0.005, e[2] - 0.055);
      } else {
        helmet = new THREE.Vector3(wheelPos.x, wheelPos.y + 0.22, wheelPos.z - 0.5);
      }

      // Build steer mesh hierarchy to measure real rim
      const decodedViews = new Map<number, Uint8Array>();
      const getViewBytes = (bvIdx: number): Uint8Array => {
        const cached = decodedViews.get(bvIdx);
        if (cached) return cached;
        const bv = j.bufferViews![bvIdx];
        const ext = bv.extensions?.EXT_meshopt_compression;
        if (ext) {
          const srcOff = ext.byteOffset ?? 0;
          const src = bin.subarray(srcOff, srcOff + ext.byteLength);
          const dst = new Uint8Array(ext.count * ext.byteStride);
          meshopt.decodeGltfBuffer(dst, ext.count, ext.byteStride, src, ext.mode, ext.filter ?? "NONE");
          decodedViews.set(bvIdx, dst);
          return dst;
        }
        const off = bv.byteOffset ?? 0;
        const slice = bin.subarray(off, off + bv.byteLength);
        decodedViews.set(bvIdx, slice);
        return slice;
      };
      const buildNode = (idx: number): THREE.Object3D => {
        const n = nodes[idx];
        const obj = new THREE.Group();
        obj.matrixAutoUpdate = false;
        obj.matrix.copy(nodeLocalMatrix(n));
        if (n.mesh !== undefined && j.meshes?.[n.mesh]) {
          for (const prim of j.meshes[n.mesh].primitives) {
            const posAccIdx = prim.attributes.POSITION;
            if (posAccIdx === undefined) continue;
            const acc = j.accessors![posAccIdx];
            if (acc.bufferView === undefined) continue;
            const bv = j.bufferViews![acc.bufferView];
            const raw = getViewBytes(acc.bufferView);
            const dv2 = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
            const elemSize = compByteSize(acc.componentType) * 3;
            const stride = bv.byteStride || elemSize;
            const baseOff = acc.byteOffset ?? 0;
            const positions = new Float32Array(acc.count * 3);
            const norm = Boolean(acc.normalized);
            for (let i = 0; i < acc.count; i++) {
              const [x, y, z] = readVec3(dv2, baseOff + i * stride, acc.componentType, norm);
              positions[i * 3] = x;
              positions[i * 3 + 1] = y;
              positions[i * 3 + 2] = z;
            }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
            obj.add(new THREE.Mesh(geo));
          }
        }
        for (const c of n.children ?? []) obj.add(buildNode(c));
        return obj;
      };

      const steerNode = buildNode(steerIdx);
      const rim = measureSteerRim(steerNode);

      // Collect actual STEER mesh vertices in wheel-local space for direct skinned-finger-to-STEER distance checks
      steerNode.updateMatrixWorld(true);
      const invSteerNodeRoot = steerNode.matrixWorld.clone().invert();
      const steerVertsLocal: THREE.Vector3[] = [];
      steerNode.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const posAttr = mesh.geometry.getAttribute("position");
        if (!posAttr) return;
        const toWheel = new THREE.Matrix4().multiplyMatrices(invSteerNodeRoot, mesh.matrixWorld);
        for (let i = 0; i < posAttr.count; i++) {
          steerVertsLocal.push(new THREE.Vector3().fromBufferAttribute(posAttr, i).applyMatrix4(toWheel));
        }
      });

      const frame = new THREE.Group();
      const wheelProxy = new THREE.Group();
      wheelProxy.position.copy(wheelPos);
      wheelProxy.quaternion.copy(wheelQuat);
      frame.add(wheelProxy);

      const openCockpit = Math.abs(helmet.x) < 0.08 && helmet.y < 0.85;
      const hands = createSharedDriverHands(tpl, {
        helmet,
        wheel: wheelProxy,
        frame,
        rim,
        openCockpit,
      });
      frame.add(hands.group);

      const testDegs = [0, 45, -45, 90, -90];
      let err0 = 0;
      let err45 = 0;
      let err90 = 0;
      let maxEndToHandDeg = 0;
      let maxWristBendDeg = 0;
      let minSeamRadiusMm = Infinity;
      let seamVertCount = 0;
      let maxBoneErr = 0;
      let allFinite = true;
      let fistMetrics: SkinnedFistMetrics | null = null;
      const gloves = hands.group.getObjectByName("DRV_GLOVES") as THREE.SkinnedMesh;
      const invSteerWorld = steerWorld.clone().invert();

      for (const deg of testDegs) {
        settle(hands, deg);
        const m = measurePose(frame, hands, tpl, wheelPos, wheelQuat, rim, deg, false);
        const e = Math.max(m.errL, m.errR);
        if (deg === 0) {
          err0 = Math.max(err0, e);
          fistMetrics = measureSkinnedFistToSteer(gloves, invSteerWorld, rim, steerVertsLocal);
        } else if (Math.abs(deg) === 45) err45 = Math.max(err45, e);
        else if (Math.abs(deg) === 90) err90 = Math.max(err90, e);
        maxEndToHandDeg = Math.max(maxEndToHandDeg, m.maxEndToHandDeg);
        maxWristBendDeg = Math.max(maxWristBendDeg, m.maxWristBendDeg);
        minSeamRadiusMm = Math.min(minSeamRadiusMm, m.minSeamRadiusMm);
        seamVertCount = m.seamVertCount;
        maxBoneErr = Math.max(maxBoneErr, m.boneLenErr);
        if (!m.finite) allFinite = false;
      }

      const fist = fistMetrics!;
      const maxErr = Math.max(err0, err45, err90);
      frame.updateMatrixWorld(true);
      const neck = hands.group.getObjectByName(tpl.metadata.boneNames.neck)!;
      const neckBelowMm = (helmet.y - new THREE.Vector3().setFromMatrixPosition(neck.matrixWorld).y) * 1000;
      const suit = hands.group.getObjectByName("DRV_SUIT") as THREE.SkinnedMesh;
      const maxKneeFootY = measureMaxSkinnedKneeFootY(suit);
      const wheelBottomY = wheelPos.y - rim.radiusM;
      const kneeFootBelowMm = (wheelBottomY - maxKneeFootY) * 1000;

      rows.push({
        carId,
        err0Mm: err0 * 1000,
        err45Mm: err45 * 1000,
        err90Mm: err90 * 1000,
        maxErrMm: maxErr * 1000,
        fistOffsetLMm: [fist.fistOffsetLMm.x, fist.fistOffsetLMm.y, fist.fistOffsetLMm.z],
        maxFistDistMm: fist.maxFistDistMm,
        maxFistZMm: fist.maxFistZMm,
        fistLRAsymYMm: fist.fistLRAsymYMm,
        fingMedDistMm: fist.fingMedDistMm,
        maxEndToHandDeg,
        maxWristBendDeg,
        minSeamRadiusMm,
        kneeFootBelowMm,
        boneErrMm: maxBoneErr * 1000,
        neckBelowMm,
      });

      const ok =
        maxErr <= 0.01 &&
        fist.maxFistDistMm <= 24 &&
        fist.maxFistZMm <= 22 &&
        fist.fistLRAsymYMm <= 6 &&
        fist.fingMedDistMm <= 22 &&
        maxEndToHandDeg <= 70 &&
        maxWristBendDeg <= 70 &&
        seamVertCount === 75 &&
        minSeamRadiusMm >= 18.5 &&
        kneeFootBelowMm >= 50 &&
        maxBoneErr < 1e-4 &&
        allFinite &&
        neckBelowMm >= 95;
      check(
        `real-car ${carId}`,
        ok,
        `grip=${(maxErr * 1000).toFixed(2)} mm fistL=(${fist.fistOffsetLMm.x.toFixed(1)},${fist.fistOffsetLMm.y.toFixed(1)},${fist.fistOffsetLMm.z.toFixed(1)}) mm |fist|=${fist.maxFistDistMm.toFixed(1)} mm dyLR=${fist.fistLRAsymYMm.toFixed(1)} mm fingMed=${fist.fingMedDistMm.toFixed(1)} mm E->H=${maxEndToHandDeg.toFixed(1)}° bend=${maxWristBendDeg.toFixed(1)}° seamMin=${minSeamRadiusMm.toFixed(1)} mm(n=${seamVertCount}) kfBelowWheel=${kneeFootBelowMm.toFixed(0)} mm`
      );

      hands.dispose();
    }
  }

  console.log("\nReal-car shared-driver-hands audit table:");
  console.log(
    "carId                | fistL (dx,dy,dz) mm | |fist| | dyLR | fingMed | E->H deg | bend deg | seamMin | kfBelow"
  );
  console.log(
    "---------------------+---------------------+--------+------+---------+----------+----------+---------+--------"
  );
  for (const r of rows) {
    const [fx, fy, fz] = r.fistOffsetLMm;
    const fStr = `(${fx.toFixed(1).padStart(5)},${fy.toFixed(1).padStart(5)},${fz.toFixed(1).padStart(5)})`;
    console.log(
      `${r.carId.padEnd(20)} | ${fStr} | ${r.maxFistDistMm.toFixed(1).padStart(6)} | ${r.fistLRAsymYMm.toFixed(1).padStart(4)} | ${r.fingMedDistMm.toFixed(1).padStart(7)} | ${r.maxEndToHandDeg.toFixed(1).padStart(8)} | ${r.maxWristBendDeg.toFixed(1).padStart(8)} | ${r.minSeamRadiusMm.toFixed(1).padStart(7)} | ${r.kneeFootBelowMm.toFixed(1).padStart(7)}`
    );
  }
}

async function main(): Promise<void> {
  const tpl = await loadLocalSharedDriverTemplate();
  runSyntheticSuite(tpl);
  await runRealCarAudit(tpl);
  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
