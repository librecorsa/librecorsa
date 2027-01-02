// Packs a scenery GLB for download (every circuit under 30 MB): welded, positions to 4 mm, WebP pictures, meshopt.
//   node scripts/shanghai/v2/pack_scenery.mjs file.glb [...]
import { statSync, readFileSync } from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { prune, quantize, reorder, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
await MeshoptDecoder.ready; await MeshoptEncoder.ready;
// a site-wide mesh in 16 bits would snap to 3-5 cm steps (wobbly edges, flicker): floats rounded to 1/256 m keep 4 mm and pack nearly as small
const round = (doc) => { for (const a of new Set(doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives().map((p) => p.getAttribute("POSITION"))))) a.setArray(Float32Array.from(a.getArray(), (v) => Math.round(v * 256) / 256)); };
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
for (const f of process.argv.slice(2)) {
  const a = statSync(f).size, doc = await io.read(f); doc.setLogger({ debug() {}, info() {}, warn() {}, error: console.error });
  const inst = doc.getRoot().listExtensionsUsed().some((e) => e.extensionName === "EXT_mesh_gpu_instancing");      // trees: compact and shared already, only their pictures and bytes are packed
  if (inst) await doc.transform(textureCompress({ encoder: sharp, targetFormat: "webp", quality: 82, effort: 5 }));
  else await doc.transform(round, weld(), textureCompress({ encoder: sharp, targetFormat: "webp", quality: 86, effort: 5 }), reorder({ encoder: MeshoptEncoder, target: "size" }),
    quantize({ pattern: /^(NORMAL|TEXCOORD|COLOR)/, quantizeNormal: 8, quantizeTexcoord: 13, quantizeColor: 8, quantizeGeneric: 12 }), prune({ keepAttributes: true }));
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  await io.write(f, doc); console.log(`${f.split("/").pop()}: ${(a / 1e6).toFixed(1)} MB -> ${(statSync(f).size / 1e6).toFixed(1)} MB`);
}
