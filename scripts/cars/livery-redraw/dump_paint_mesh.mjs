/**
 * Writes the triangles of a car GLB's meshes whose base-colour texture matches a pattern, in world space with their
 * UVs, for redraw_porsche_911_rsr.py:
 *
 *   node scripts/cars/livery-redraw/dump_paint_mesh.mjs public/cars/porsche-911-rsr/model/porsche-911-rsr.glb out.json mm_ext
 */
import fs from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";

const [, , glbPath, outPath, pattern = "."] = process.argv;
if (!glbPath || !outPath) {
  console.error("usage: dump_paint_mesh.mjs <model.glb> <out.json> [texture pattern]");
  process.exit(1);
}
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(glbPath);
const match = new RegExp(pattern);
const out = [];
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const M = node.getWorldMatrix();
  for (const prim of mesh.listPrimitives()) {
    const mat = prim.getMaterial();
    const tex = mat?.getBaseColorTexture();
    const texture = tex ? tex.getName() || tex.getURI() : "";
    const pos = prim.getAttribute("POSITION");
    const uv = prim.getAttribute("TEXCOORD_0");
    if (!uv || !match.test(texture)) continue;
    const idx = prim.getIndices() ? Array.from(prim.getIndices().getArray()) : [...Array(pos.getCount()).keys()];
    const P = [];
    const U = [];
    const p = [0, 0, 0];
    const u = [0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, p);
      P.push(
        M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12],
        M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13],
        M[2] * p[0] + M[6] * p[1] + M[10] * p[2] + M[14],
      );
      uv.getElement(i, u);
      U.push(u[0], u[1]);
    }
    out.push({ node: node.getName(), material: mat?.getName() ?? "", texture, idx, P, U });
  }
}
fs.writeFileSync(outPath, JSON.stringify(out));
console.log(`${out.length} primitive(s) → ${outPath}`);
