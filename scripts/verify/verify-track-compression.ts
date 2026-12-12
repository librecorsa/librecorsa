/**
 * Verifies that track GLB simplification (scripts/tracks/simplify-ac-glb.mjs) and meshopt compression
 * (scripts/tracks/compress-track-glb.mjs) preserve exact positions, TEXCOORD_0 (the kerb ripple's u), indices and
 * triangle winding on every physics mesh: Track_Collider_*, Track_Surface_*, extras.surface,
 * extras.collider/hidden/keepShape, and visual barriers named in sibling track_data.json (exact names and _chunk<N>
 * parts). Normals and tangents are not checked: physics works its normals out from the positions.
 *
 * Also checks winding/topology rejection in comparePhysicsTriangles, shared-accessor safety during
 * simplification and compression, and that compression keeps meshopt's octahedral filter on the visual normals.
 *
 *   npx tsx scripts/verify/verify-track-compression.ts
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO, type Accessor, type Material, type Mesh } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import {
  collectPhysicsTriangles,
  comparePhysicsTriangles,
  loadBarrierNames,
} from "../tracks/physics-nodes.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failed++;
}

const repo = join(__dirname, "..", "..");
const compressScript = join(repo, "scripts", "tracks", "compress-track-glb.mjs");
const simplifyScript = join(repo, "scripts", "tracks", "simplify-ac-glb.mjs");

function runNode(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

/** Builds an indexed grid mesh with deterministic high-precision positions, UVs, normals, and tangents. */
function buildGridGeometry(
  nx: number,
  nz: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  sizeX = 40,
  sizeZ = 40,
  tileUv = false,
): {
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  uvs: Float32Array<ArrayBuffer>;
  tangents: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
} {
  const vx = nx + 1;
  const vz = nz + 1;
  const count = vx * vz;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const tangents = new Float32Array(count * 4);

  for (let iz = 0; iz < vz; iz++) {
    for (let ix = 0; ix < vx; ix++) {
      const i = iz * vx + ix;
      const u = ix / nx;
      const v = iz / nz;
      const x = offsetX + u * sizeX + 0.0001234 * ((ix % 5) - 2);
      const y = offsetY + Math.sin(u * 3.1 + v * 2.3) * 0.00317;
      const z = offsetZ + v * sizeZ + 0.0002345 * ((iz % 7) - 3);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      // Non-axis-aligned unit normal that 8-bit quantization / octahedral filtering would visibly perturb
      const nxVal = 0.137219 + 0.011 * u;
      const nyVal = 0.981347;
      const nzVal = -0.133841 + 0.013 * v;
      const nLen = Math.hypot(nxVal, nyVal, nzVal);
      normals[i * 3] = nxVal / nLen;
      normals[i * 3 + 1] = nyVal / nLen;
      normals[i * 3 + 2] = nzVal / nLen;

      // High-precision UVs inside [0, 1] (which quantize() would otherwise quantize to 14-bit) or tiled
      uvs[i * 2] = tileUv ? u * 7.318291 + 0.013579 : 0.013579 + u * 0.931729;
      uvs[i * 2 + 1] = tileUv ? v * 5.192837 + 0.024681 : 0.024681 + v * 0.918273;

      const tx = 0.987654;
      const ty = -0.123456;
      const tz = 0.098765;
      const tLen = Math.hypot(tx, ty, tz);
      tangents[i * 4] = tx / tLen;
      tangents[i * 4 + 1] = ty / tLen;
      tangents[i * 4 + 2] = tz / tLen;
      tangents[i * 4 + 3] = 1;
    }
  }

  const indices = new Uint32Array(nx * nz * 6);
  let k = 0;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * vx + ix;
      const b = a + 1;
      const c = a + vx;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = d;
    }
  }

  return { positions, normals, uvs, tangents, indices };
}

function addMeshNode(
  doc: Document,
  name: string,
  geom: ReturnType<typeof buildGridGeometry>,
  opts: {
    material?: Material;
    extras?: Record<string, unknown>;
    translation?: [number, number, number];
  } = {},
): Mesh {
  const buf = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const prim = doc
    .createPrimitive()
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(geom.positions).setBuffer(buf))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(geom.normals).setBuffer(buf))
    .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(geom.uvs).setBuffer(buf))
    .setAttribute("TANGENT", doc.createAccessor().setType("VEC4").setArray(geom.tangents).setBuffer(buf))
    .setIndices(doc.createAccessor().setType("SCALAR").setArray(geom.indices).setBuffer(buf));
  if (opts.material) prim.setMaterial(opts.material);
  const mesh = doc.createMesh(name).addPrimitive(prim);
  const node = doc.createNode(name).setMesh(mesh);
  if (opts.extras) node.setExtras(opts.extras);
  if (opts.translation) node.setTranslation(opts.translation);
  const scene = doc.getRoot().listScenes()[0] ?? doc.createScene("Scene");
  scene.addChild(node);
  return mesh;
}

function triangleCountOfNode(doc: Document, nodeName: string): number {
  const node = doc.getRoot().listNodes().find((n) => n.getName() === nodeName);
  const prim = node?.getMesh()?.listPrimitives()[0];
  if (!prim) return 0;
  const idx = prim.getIndices();
  if (idx) return Math.floor(idx.getCount() / 3);
  return Math.floor((prim.getAttribute("POSITION")?.getCount() ?? 0) / 3);
}

function componentTypeOfAttr(doc: Document, nodeName: string, semantic: string): number | null {
  const node = doc.getRoot().listNodes().find((n) => n.getName() === nodeName);
  const acc = node?.getMesh()?.listPrimitives()[0]?.getAttribute(semantic);
  return acc ? acc.getComponentType() : null;
}

async function main(): Promise<void> {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

  const tmp = mkdtempSync(join(tmpdir(), "track-compression-"));
  try {
    // -------------------------------------------------------------------------
    // 1. extras.surface + barrier meshes + exact kerb positions/UVs. Kerb_Mat samples no texture, so prune() in
    //    simplify-ac-glb counts the kerb's TEXCOORD_0 as unused: physics reads it all the same
    // -------------------------------------------------------------------------
    const trackDir = join(tmp, "track_full");
    const glbPath = join(trackDir, "test_track.glb");
    const trackDataPath = join(trackDir, "track_data.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(trackDir, { recursive: true });

    writeFileSync(
      trackDataPath,
      JSON.stringify(
        {
          metadata: {
            mesh: {
              barrierMeshes: ["Guardrail_Main"],
              barrierAreas: [{ meshes: ["TyreWall_T1"], within: [[0, 0], [10, 0], [10, 10]] }],
            },
          },
        },
        null,
        2,
      ),
    );

    const doc1 = new Document();
    doc1.createBuffer();
    doc1.createScene("Scene");
    const matSimplify = doc1.createMaterial("Barrier_Fence_Mat");
    const matKerb = doc1.createMaterial("Kerb_Mat");

    // 26x26 grid = 1352 triangles (> 1200 threshold in simplify-ac-glb.mjs)
    addMeshNode(doc1, "Visual_Kerb_Surface", buildGridGeometry(26, 26, 0, 0, 0, 30, 30, false), {
      material: matKerb,
      extras: { surface: "kerb" },
      translation: [12.5, 0.25, -4.75],
    });
    addMeshNode(doc1, "Guardrail_Main", buildGridGeometry(26, 26, 50, 0, 0), {
      material: matSimplify,
    });
    addMeshNode(doc1, "Guardrail_Main_chunk0", buildGridGeometry(26, 26, 100, 0, 0), {
      material: matSimplify,
    });
    addMeshNode(doc1, "TyreWall_T1_chunk2", buildGridGeometry(26, 26, 150, 0, 0), {
      material: matSimplify,
    });
    addMeshNode(doc1, "Track_Collider_Road", buildGridGeometry(4, 4, -50, 0, 0, 20, 20, true), {
      extras: { collider: "road", hidden: true },
    });
    addMeshNode(doc1, "Visual_Grandstand_Fence", buildGridGeometry(26, 26, 200, 0, 0), {
      material: matSimplify,
    });

    await io.write(glbPath, doc1);
    const barriers1 = loadBarrierNames(glbPath);
    check(
      "loadBarrierNames reads barrierMeshes and barrierAreas from sibling track_data.json",
      barriers1.includes("Guardrail_Main") && barriers1.includes("TyreWall_T1"),
      barriers1.join(", "),
    );

    const beforeDoc1 = await io.read(glbPath);
    const beforePhysics1 = collectPhysicsTriangles(beforeDoc1, barriers1);
    const visualTrisBefore = triangleCountOfNode(beforeDoc1, "Visual_Grandstand_Fence");

    // Run simplify-ac-glb.mjs targeting both Barrier_Fence_Mat and Kerb_Mat
    const simp1 = runNode([simplifyScript, glbPath, JSON.stringify([["Barrier_Fence_Mat|Kerb_Mat", 0.25, 0.5]])]);
    check("simplify-ac-glb exits 0 on track with sibling track_data.json", simp1.status === 0, (simp1.stderr || simp1.stdout).trim());

    const afterSimp1 = await io.read(glbPath);
    const diffAfterSimp1 = comparePhysicsTriangles(beforePhysics1, collectPhysicsTriangles(afterSimp1, barriers1));
    check(
      "simplify-ac-glb preserves extras.surface, barrierMeshes, barrierAreas, and _chunk<N> parts",
      diffAfterSimp1.ok,
      diffAfterSimp1.reason || `${beforePhysics1.size} protected primitives unchanged`,
    );
    const visualTrisAfterSimp = triangleCountOfNode(afterSimp1, "Visual_Grandstand_Fence");
    check(
      "simplify-ac-glb still simplifies non-barrier visual meshes",
      visualTrisAfterSimp < visualTrisBefore,
      `${visualTrisBefore} -> ${visualTrisAfterSimp} tris`,
    );

    // Run compress-track-glb.mjs on the simplified GLB
    const comp1 = runNode([compressScript, glbPath]);
    check("compress-track-glb exits 0 and passes internal topology check", comp1.status === 0, (comp1.stderr || comp1.stdout).trim());

    const afterComp1 = await io.read(glbPath);
    const diffAfterComp1 = comparePhysicsTriangles(beforePhysics1, collectPhysicsTriangles(afterComp1, barriers1));
    check(
      "compress-track-glb preserves bit-exact positions, TEXCOORD_0, indices, and winding",
      diffAfterComp1.ok,
      diffAfterComp1.reason || `${beforePhysics1.size} protected primitives bit-exact`,
    );

    // Float32 = 5126 (Accessor.ComponentType.FLOAT)
    const FLOAT32 = 5126;
    const kerbPosType = componentTypeOfAttr(afterComp1, "Visual_Kerb_Surface", "POSITION");
    const kerbUvType = componentTypeOfAttr(afterComp1, "Visual_Kerb_Surface", "TEXCOORD_0");
    check(
      "extras.surface kerb keeps float32 POSITION and TEXCOORD_0",
      kerbPosType === FLOAT32 && kerbUvType === FLOAT32,
      `types: pos=${kerbPosType} uv=${kerbUvType}`,
    );

    // EncoderMethod.FILTER: the visual normals go out through meshopt's octahedral filter (QUANTIZE would store them
    // unfiltered and bigger)
    const glbBytes = readFileSync(glbPath);
    const glbJson = JSON.parse(glbBytes.subarray(20, 20 + glbBytes.readUInt32LE(12)).toString("utf8")) as {
      bufferViews?: { extensions?: { EXT_meshopt_compression?: { filter?: string } } }[];
    };
    const filters = (glbJson.bufferViews ?? []).map((v) => v.extensions?.EXT_meshopt_compression?.filter ?? "NONE");
    check(
      "compress-track-glb keeps meshopt's octahedral filter on visual normals",
      filters.includes("OCTAHEDRAL"),
      `bufferView filters: ${[...new Set(filters)].join(", ")}`,
    );

    const visualPosType = componentTypeOfAttr(afterComp1, "Visual_Grandstand_Fence", "POSITION");
    const visualNrmType = componentTypeOfAttr(afterComp1, "Visual_Grandstand_Fence", "NORMAL");
    check(
      "non-physics visual mesh is still quantized during compression",
      visualPosType !== null && visualPosType !== FLOAT32 && visualNrmType !== null && visualNrmType !== FLOAT32,
      `visual types: pos=${visualPosType} nrm=${visualNrmType}`,
    );

    // -------------------------------------------------------------------------
    // 2. Standalone GLB without sibling track_data.json
    // -------------------------------------------------------------------------
    const standalonePath = join(tmp, "standalone.glb");
    const docStandalone = new Document();
    docStandalone.createBuffer();
    docStandalone.createScene("Scene");
    addMeshNode(docStandalone, "Track_Surface_Road", buildGridGeometry(4, 4, 0, 0, 0), {
      extras: { surface: "road" },
    });
    addMeshNode(docStandalone, "Visual_Tree", buildGridGeometry(4, 4, 30, 0, 0));
    await io.write(standalonePath, docStandalone);

    const standaloneBefore = collectPhysicsTriangles(await io.read(standalonePath), []);
    const compStandalone = runNode([compressScript, standalonePath]);
    check("compress-track-glb handles standalone GLB with no track_data.json", compStandalone.status === 0, (compStandalone.stderr || compStandalone.stdout).trim());
    const standaloneDiff = comparePhysicsTriangles(standaloneBefore, collectPhysicsTriangles(await io.read(standalonePath), []));
    check("standalone GLB physics surface stays bit-exact", standaloneDiff.ok, standaloneDiff.reason);

    // -------------------------------------------------------------------------
    // 3. Winding flip, cyclic rotation, dropped face, UV/position perturbation checks
    // -------------------------------------------------------------------------
    const makeTriDoc = (indices: number[], uvMut = 0, posMut = 0): Document => {
      const d = new Document();
      const buf = d.createBuffer();
      const pos = new Float32Array([
        0, 0, 0,
        1, posMut, 0,
        0, 0, 1,
        1, 0, 1,
      ]);
      const uv = new Float32Array([
        0.1, 0.2,
        0.7, 0.2 + uvMut,
        0.1, 0.8,
        0.7, 0.8,
      ]);
      const prim = d
        .createPrimitive()
        .setAttribute("POSITION", d.createAccessor().setType("VEC3").setArray(pos).setBuffer(buf))
        .setAttribute("TEXCOORD_0", d.createAccessor().setType("VEC2").setArray(uv).setBuffer(buf))
        .setIndices(d.createAccessor().setType("SCALAR").setArray(new Uint16Array(indices)).setBuffer(buf));
      const mesh = d.createMesh("Kerb").addPrimitive(prim);
      const node = d.createNode("Kerb").setMesh(mesh).setExtras({ surface: "kerb" });
      d.createScene("Scene").addChild(node);
      return d;
    };

    const refTris = collectPhysicsTriangles(makeTriDoc([0, 1, 2, 1, 3, 2]), []);
    // Cyclic rotation (1,2,0) & swapped triangle order: same oriented topology -> MUST PASS
    const cyclicDiff = comparePhysicsTriangles(refTris, collectPhysicsTriangles(makeTriDoc([3, 2, 1, 1, 2, 0]), []));
    check("comparePhysicsTriangles allows cyclic vertex rotation and triangle reordering", cyclicDiff.ok, cyclicDiff.reason);

    // Flipped winding on first triangle (0,2,1 instead of 0,1,2) -> MUST FAIL
    const flipDiff = comparePhysicsTriangles(refTris, collectPhysicsTriangles(makeTriDoc([0, 2, 1, 1, 3, 2]), []));
    check("comparePhysicsTriangles rejects a flipped-winding triangle", !flipDiff.ok, flipDiff.reason);

    // Dropped face -> MUST FAIL
    const dropDiff = comparePhysicsTriangles(refTris, collectPhysicsTriangles(makeTriDoc([0, 1, 2]), []));
    check("comparePhysicsTriangles rejects a dropped face", !dropDiff.ok, dropDiff.reason);

    // Altered UV -> MUST FAIL
    const uvDiff = comparePhysicsTriangles(refTris, collectPhysicsTriangles(makeTriDoc([0, 1, 2, 1, 3, 2], 1e-4, 0), []));
    check("comparePhysicsTriangles rejects altered TEXCOORD_0", !uvDiff.ok, uvDiff.reason);

    // Vertex moved 0.1 mm -> MUST FAIL
    const posDiff = comparePhysicsTriangles(refTris, collectPhysicsTriangles(makeTriDoc([0, 1, 2, 1, 3, 2], 0, 1e-4), []));
    check("comparePhysicsTriangles rejects a moved vertex", !posDiff.ok, posDiff.reason);

    // A kerb whose material samples only TEXCOORD_1: prune() would drop its TEXCOORD_0 and move TEXCOORD_1 there, so
    // physics would read the other set. simplify-ac-glb must refuse and leave the file as it was
    const uv1Path = join(tmp, "kerb_uv1.glb");
    const docUv1 = new Document();
    docUv1.createBuffer();
    docUv1.createScene("Scene");
    const uv1Tex = docUv1.createTexture("kerb_detail").setImage(new Uint8Array([1, 2, 3, 4])).setMimeType("image/png");
    const uv1Mat = docUv1.createMaterial("Kerb_Uv1_Mat").setBaseColorTexture(uv1Tex);
    uv1Mat.getBaseColorTextureInfo()?.setTexCoord(1);
    const uv1Mesh = addMeshNode(docUv1, "Kerb_Uv1", buildGridGeometry(4, 4, 0, 0, 0), {
      material: uv1Mat,
      extras: { surface: "kerb" },
    });
    const uv1Set = buildGridGeometry(4, 4, 0, 0, 0, 40, 40, true).uvs;
    uv1Mesh
      .listPrimitives()[0]
      .setAttribute("TEXCOORD_1", docUv1.createAccessor().setType("VEC2").setArray(uv1Set).setBuffer(docUv1.getRoot().listBuffers()[0]));
    await io.write(uv1Path, docUv1);
    const uv1Bytes = readFileSync(uv1Path);
    const simpUv1 = runNode([simplifyScript, uv1Path, "[]"]);
    check(
      "simplify-ac-glb refuses to renumber a protected kerb's UV sets",
      simpUv1.status === 1 && /renumbered/.test(simpUv1.stderr) && readFileSync(uv1Path).equals(uv1Bytes),
      `exit ${simpUv1.status}: ${simpUv1.stderr.trim()}`,
    );

    // -------------------------------------------------------------------------
    // 4. Shared-accessor simplification & compression safety
    // -------------------------------------------------------------------------
    const sharedPath = join(tmp, "shared_accessors.glb");
    const docShared = new Document();
    const sharedBuf = docShared.createBuffer();
    const sharedScene = docShared.createScene("Scene");
    const sharedMat = docShared.createMaterial("Shared_Fence_Mat");

    const sharedGeom = buildGridGeometry(26, 26, 0, 0, 0);
    const sharedPos: Accessor = docShared.createAccessor().setType("VEC3").setArray(sharedGeom.positions).setBuffer(sharedBuf);
    const sharedNrm: Accessor = docShared.createAccessor().setType("VEC3").setArray(sharedGeom.normals).setBuffer(sharedBuf);
    const sharedUv: Accessor = docShared.createAccessor().setType("VEC2").setArray(sharedGeom.uvs).setBuffer(sharedBuf);
    const sharedTan: Accessor = docShared.createAccessor().setType("VEC4").setArray(sharedGeom.tangents).setBuffer(sharedBuf);
    const sharedIdx: Accessor = docShared.createAccessor().setType("SCALAR").setArray(sharedGeom.indices).setBuffer(sharedBuf);

    const visualPrim = docShared
      .createPrimitive()
      .setAttribute("POSITION", sharedPos)
      .setAttribute("NORMAL", sharedNrm)
      .setAttribute("TEXCOORD_0", sharedUv)
      .setAttribute("TANGENT", sharedTan)
      .setIndices(sharedIdx)
      .setMaterial(sharedMat);
    const physicsPrim = docShared
      .createPrimitive()
      .setAttribute("POSITION", sharedPos)
      .setAttribute("NORMAL", sharedNrm)
      .setAttribute("TEXCOORD_0", sharedUv)
      .setAttribute("TANGENT", sharedTan)
      .setIndices(sharedIdx);

    const visualMesh = docShared.createMesh("Visual_Shared").addPrimitive(visualPrim);
    const physicsMesh = docShared.createMesh("Physics_Shared").addPrimitive(physicsPrim);
    sharedScene.addChild(docShared.createNode("Visual_Shared").setMesh(visualMesh));
    sharedScene.addChild(docShared.createNode("Physics_Shared").setMesh(physicsMesh).setExtras({ surface: "road" }));
    await io.write(sharedPath, docShared);

    const sharedBeforeDoc = await io.read(sharedPath);
    const sharedBeforePhysics = collectPhysicsTriangles(sharedBeforeDoc, []);
    const sharedVisualTrisBefore = triangleCountOfNode(sharedBeforeDoc, "Visual_Shared");

    const simpShared = runNode([simplifyScript, sharedPath, JSON.stringify([["Shared_Fence_Mat", 0.25, 0.5]])]);
    check("simplify-ac-glb exits 0 with shared accessors", simpShared.status === 0, (simpShared.stderr || simpShared.stdout).trim());

    const sharedAfterSimpDoc = await io.read(sharedPath);
    const sharedVisualTrisAfter = triangleCountOfNode(sharedAfterSimpDoc, "Visual_Shared");
    const sharedSimpDiff = comparePhysicsTriangles(sharedBeforePhysics, collectPhysicsTriangles(sharedAfterSimpDoc, []));
    check(
      "simplify-ac-glb simplifies visual primitive without mutating shared physics accessors",
      sharedVisualTrisAfter < sharedVisualTrisBefore && sharedSimpDiff.ok,
      sharedSimpDiff.reason || `visual ${sharedVisualTrisBefore} -> ${sharedVisualTrisAfter} tris; physics bit-exact`,
    );

    // Also test compress-track-glb on a fresh shared-accessor GLB (where visual & physics still share accessors)
    const sharedCompPath = join(tmp, "shared_compress.glb");
    await io.write(sharedCompPath, docShared);
    const sharedCompBefore = collectPhysicsTriangles(await io.read(sharedCompPath), []);
    const compShared = runNode([compressScript, sharedCompPath]);
    check("compress-track-glb exits 0 with shared accessors", compShared.status === 0, (compShared.stderr || compShared.stdout).trim());
    const sharedCompAfterDoc = await io.read(sharedCompPath);
    const sharedCompDiff = comparePhysicsTriangles(sharedCompBefore, collectPhysicsTriangles(sharedCompAfterDoc, []));
    const sharedVisualPosType = componentTypeOfAttr(sharedCompAfterDoc, "Visual_Shared", "POSITION");
    const sharedPhysicsPosType = componentTypeOfAttr(sharedCompAfterDoc, "Physics_Shared", "POSITION");
    check(
      "compress-track-glb quantizes visual primitive without mutating shared physics accessors",
      sharedCompDiff.ok && sharedVisualPosType !== FLOAT32 && sharedPhysicsPosType === FLOAT32,
      sharedCompDiff.reason || `visual pos=${sharedVisualPosType}, physics pos=${sharedPhysicsPosType}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  console.log(failed ? `\n${failed} track compression check(s) failed` : "\nAll track compression checks passed");
  process.exit(failed ? 1 : 0);
}

void main();
