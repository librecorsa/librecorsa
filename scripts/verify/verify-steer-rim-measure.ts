/**
 * Verify steering-wheel rim measurement (src/lib/render/steer-rim-measure.ts).
 *
 * 1. Synthetic unit tests:
 *    (a) Flat F1 butterfly wheel (r = 0.135, open top/bottom -> isRound = false)
 *    (b) Round GT wheel (r = 0.155, z = -0.02 -> isRound = true)
 *    (c) Deep-dish classic road wheel (r = 0.18, z = -0.09 + column stalk at z = +0.15 -> stalk ignored)
 *    (d) Empty node fallback
 * 2. Real-car audit (skipped gracefully if public/cars/ is absent):
 *    Loads STEER / STEER_BASE from every car GLB under /Users/alpyalay/Documents/GitHub/librecorsa/public/cars/
 *    (direct glTF JSON + binary buffer parse, fast, zero browser required).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { measureSteerRim } from "../../src/lib/render/steer-rim-measure";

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

function approx(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Synthetic unit tests
// ---------------------------------------------------------------------------------------------------------------------

function buildSyntheticTests(): void {
  // (a) Flat F1 butterfly wheel: r = 0.135, tube = 0.016, left/right handles only (open top/bottom)
  {
    const steer = new THREE.Group();
    const gripGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.11, 16, 1);
    const left = new THREE.Mesh(gripGeo);
    left.position.set(0.135, 0.0, -0.02);
    const right = new THREE.Mesh(gripGeo);
    right.position.set(-0.135, 0.0, -0.02);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.11, 0.018));
    plate.position.set(0, 0.0, -0.02);
    steer.add(left, right, plate);

    const m = measureSteerRim(steer);
    check(
      "synthetic (a) F1 butterfly radius",
      approx(m.radiusM, 0.135, 0.008),
      `radiusM=${m.radiusM.toFixed(4)} expected~0.135`
    );
    check(
      "synthetic (a) F1 butterfly gripZ",
      approx(m.gripZ, -0.02, 0.008),
      `gripZ=${m.gripZ.toFixed(4)} expected~-0.02`
    );
    check("synthetic (a) F1 butterfly isRound=false", m.isRound === false, `isRound=${m.isRound}`);
    check(
      "synthetic (a) symmetric left/right grips",
      approx(m.leftGripLocal.x, -m.rightGripLocal.x, 1e-6) && approx(m.leftGripLocal.y, m.gripY, 1e-6),
      `L=${m.leftGripLocal.toArray().map((n) => n.toFixed(3))}`
    );
  }

  // (b) Round GT wheel: r = 0.155, z = -0.02, tube = 0.016
  {
    const steer = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.016, 14, 48));
    rim.position.set(0, 0, -0.02);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 16));
    hub.rotation.x = Math.PI / 2;
    hub.position.set(0, 0, -0.01);
    steer.add(rim, hub);

    const m = measureSteerRim(steer);
    check(
      "synthetic (b) round GT radius",
      approx(m.radiusM, 0.155, 0.008),
      `radiusM=${m.radiusM.toFixed(4)} expected~0.155`
    );
    check("synthetic (b) round GT gripY", approx(m.gripY, 0, 0.008), `gripY=${m.gripY.toFixed(4)}`);
    check("synthetic (b) round GT gripZ", approx(m.gripZ, -0.02, 0.008), `gripZ=${m.gripZ.toFixed(4)}`);
    check("synthetic (b) round GT isRound=true", m.isRound === true, `isRound=${m.isRound}`);
  }

  // (c) Deep-dish classic road wheel: r = 0.18, z = -0.09 + long column stalk at z = +0.15
  {
    const steer = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.014, 14, 48));
    rim.position.set(0, 0.01, -0.09);
    const spokeL = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.025, 0.01));
    spokeL.position.set(0.075, 0.01, -0.045);
    spokeL.rotation.y = Math.PI / 5;
    const spokeR = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.025, 0.01));
    spokeR.position.set(-0.075, 0.01, -0.045);
    spokeR.rotation.y = -Math.PI / 5;
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.30, 12));
    stalk.rotation.x = Math.PI / 2;
    stalk.position.set(0, 0.01, 0.15);
    steer.add(rim, spokeL, spokeR, stalk);

    const m = measureSteerRim(steer);
    check(
      "synthetic (c) deep-dish radius",
      approx(m.radiusM, 0.18, 0.008),
      `radiusM=${m.radiusM.toFixed(4)} expected~0.18`
    );
    check(
      "synthetic (c) deep-dish gripZ ignores stalk",
      approx(m.gripZ, -0.09, 0.008),
      `gripZ=${m.gripZ.toFixed(4)} expected~-0.09`
    );
    check("synthetic (c) deep-dish gripY", approx(m.gripY, 0.01, 0.008), `gripY=${m.gripY.toFixed(4)}`);
    check("synthetic (c) deep-dish isRound=true", m.isRound === true, `isRound=${m.isRound}`);
  }

  // (d) Empty node fallback
  {
    const m = measureSteerRim(new THREE.Group());
    check(
      "synthetic (d) empty fallback",
      approx(m.radiusM, 0.145, 1e-9) &&
        approx(m.gripY, -0.01, 1e-9) &&
        approx(m.gripZ, -0.02, 1e-9) &&
        approx(m.rimTubeRadiusM, 0.016, 1e-9) &&
        m.isRound === true &&
        m.sampleCount === 0,
      `radiusM=${m.radiusM} sampleCount=${m.sampleCount}`
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Real-car GLB audit (direct binary buffer parse, no browser)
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
  }>;
  meshes?: Array<{
    primitives: Array<{ attributes: Record<string, number> }>;
  }>;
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
  extensionsRequired?: string[];
}

function nodeLocalMatrix(n: NonNullable<GltfJson["nodes"]>[number]): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (n.matrix) {
    m.fromArray(n.matrix);
    return m;
  }
  const pos = n.translation ? new THREE.Vector3(n.translation[0], n.translation[1], n.translation[2]) : new THREE.Vector3();
  const quat = n.rotation
    ? new THREE.Quaternion(n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3])
    : new THREE.Quaternion();
  const scl = n.scale ? new THREE.Vector3(n.scale[0], n.scale[1], n.scale[2]) : new THREE.Vector3(1, 1, 1);
  m.compose(pos, quat, scl);
  return m;
}

function compScale(compType: number): number {
  switch (compType) {
    case 5120:
      return 127;
    case 5121:
      return 255;
    case 5122:
      return 32767;
    case 5123:
      return 65535;
    default:
      return 1;
  }
}

function readVec3(dv: DataView, byteOffset: number, compType: number, normalized: boolean): [number, number, number] {
  const s = normalized ? compScale(compType) : 1;
  if (compType === 5126) {
    return [dv.getFloat32(byteOffset, true), dv.getFloat32(byteOffset + 4, true), dv.getFloat32(byteOffset + 8, true)];
  }
  if (compType === 5122) {
    return [
      Math.max(-1, dv.getInt16(byteOffset, true) / s),
      Math.max(-1, dv.getInt16(byteOffset + 2, true) / s),
      Math.max(-1, dv.getInt16(byteOffset + 4, true) / s),
    ];
  }
  if (compType === 5123) {
    return [dv.getUint16(byteOffset, true) / s, dv.getUint16(byteOffset + 2, true) / s, dv.getUint16(byteOffset + 4, true) / s];
  }
  if (compType === 5120) {
    return [
      Math.max(-1, dv.getInt8(byteOffset) / s),
      Math.max(-1, dv.getInt8(byteOffset + 1) / s),
      Math.max(-1, dv.getInt8(byteOffset + 2) / s),
    ];
  }
  if (compType === 5121) {
    return [dv.getUint8(byteOffset) / s, dv.getUint8(byteOffset + 1) / s, dv.getUint8(byteOffset + 2) / s];
  }
  throw new Error(`Unsupported componentType ${compType}`);
}

function compByteSize(compType: number): number {
  switch (compType) {
    case 5120:
    case 5121:
      return 1;
    case 5122:
    case 5123:
      return 2;
    case 5125:
    case 5126:
      return 4;
    default:
      throw new Error(`Unsupported componentType ${compType}`);
  }
}

async function tryLoadMeshoptDecoder(): Promise<any | null> {
  try {
    const mod = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
    const decoder = mod.MeshoptDecoder;
    await decoder.ready;
    return decoder;
  } catch {
    return null;
  }
}

function extractSteerObject(j: GltfJson, binBytes: Uint8Array, meshopt: any | null): THREE.Group | null {
  const nodes = j.nodes ?? [];
  const rootIdx = nodes.findIndex((n) => n.name === "STEER" || n.name === "STEER_BASE");
  if (rootIdx < 0) return null;

  const decodedViews = new Map<number, Uint8Array>();

  const getViewBytes = (bvIdx: number): Uint8Array => {
    const cached = decodedViews.get(bvIdx);
    if (cached) return cached;
    const bv = j.bufferViews![bvIdx];
    const ext = bv.extensions?.EXT_meshopt_compression;
    if (ext) {
      if (!meshopt) throw new Error("EXT_meshopt_compression encountered without decoder");
      const srcOff = ext.byteOffset ?? 0;
      const src = binBytes.subarray(srcOff, srcOff + ext.byteLength);
      const dst = new Uint8Array(ext.count * ext.byteStride);
      meshopt.decodeGltfBuffer(dst, ext.count, ext.byteStride, src, ext.mode, ext.filter ?? "NONE");
      decodedViews.set(bvIdx, dst);
      return dst;
    }
    const off = bv.byteOffset ?? 0;
    const slice = binBytes.subarray(off, off + bv.byteLength);
    decodedViews.set(bvIdx, slice);
    return slice;
  };

  const buildNode = (idx: number): THREE.Object3D => {
    const n = nodes[idx];
    const obj = new THREE.Group();
    obj.name = n.name ?? "";
    const m = nodeLocalMatrix(n);
    obj.matrixAutoUpdate = false;
    obj.matrix.copy(m);

    if (n.mesh !== undefined && j.meshes?.[n.mesh]) {
      for (const prim of j.meshes[n.mesh].primitives) {
        const posAccIdx = prim.attributes.POSITION;
        if (posAccIdx === undefined) continue;
        const acc = j.accessors![posAccIdx];
        if (acc.bufferView === undefined) continue;
        const bv = j.bufferViews![acc.bufferView];
        const raw = getViewBytes(acc.bufferView);
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const elemSize = compByteSize(acc.componentType) * 3;
        const stride = bv.byteStride || elemSize;
        const baseOff = acc.byteOffset ?? 0;
        const positions = new Float32Array(acc.count * 3);
        const norm = Boolean(acc.normalized);
        for (let i = 0; i < acc.count; i++) {
          const [x, y, z] = readVec3(dv, baseOff + i * stride, acc.componentType, norm);
          positions[i * 3] = x;
          positions[i * 3 + 1] = y;
          positions[i * 3 + 2] = z;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        obj.add(new THREE.Mesh(geo));
      }
    }

    for (const c of n.children ?? []) {
      obj.add(buildNode(c));
    }
    return obj;
  };

  const steerRoot = buildNode(rootIdx) as THREE.Group;
  return steerRoot;
}

async function runRealCarAudit(): Promise<void> {
  const carsRoot = "/Users/alpyalay/Documents/GitHub/librecorsa/public/cars";
  if (!existsSync(carsRoot)) {
    console.log(`SKIP  real-car audit (${carsRoot} not present)`);
    return;
  }

  const meshopt = await tryLoadMeshoptDecoder();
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
    radiusM: number;
    gripY: number;
    gripZ: number;
    rimTubeRadiusM: number;
    isRound: boolean;
    sampleCount: number;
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

      const steerNode = extractSteerObject(j, bin, meshopt);
      if (!steerNode) continue;

      const m = measureSteerRim(steerNode);
      rows.push({
        carId,
        radiusM: m.radiusM,
        gripY: m.gripY,
        gripZ: m.gripZ,
        rimTubeRadiusM: m.rimTubeRadiusM,
        isRound: m.isRound,
        sampleCount: m.sampleCount,
      });

      const sane =
        m.radiusM >= 0.1 &&
        m.radiusM <= 0.22 &&
        Number.isFinite(m.gripY) &&
        Number.isFinite(m.gripZ) &&
        m.sampleCount > 0;
      check(
        `real-car ${carId}`,
        sane,
        `r=${m.radiusM.toFixed(4)} y=${m.gripY.toFixed(4)} z=${m.gripZ.toFixed(4)} tube=${m.rimTubeRadiusM.toFixed(4)} round=${m.isRound} n=${m.sampleCount}`
      );
    }
  }

  console.log("\nSteering-rim measurement table:");
  console.log("carId                     | radiusM |  gripY  |  gripZ  | tubeM  | isRound | verts");
  console.log("--------------------------+---------+---------+---------+--------+---------+------");
  for (const r of rows) {
    console.log(
      `${r.carId.padEnd(25)} | ${r.radiusM.toFixed(4).padStart(7)} | ${r.gripY.toFixed(4).padStart(7)} | ${r.gripZ.toFixed(4).padStart(7)} | ${r.rimTubeRadiusM.toFixed(4).padStart(6)} | ${String(r.isRound).padStart(7)} | ${String(r.sampleCount).padStart(5)}`
    );
  }
}

async function main(): Promise<void> {
  buildSyntheticTests();
  await runRealCarAudit();
  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
