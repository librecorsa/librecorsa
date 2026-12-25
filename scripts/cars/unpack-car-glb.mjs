/**
 * Unpacks a car model compressed by compress-car-glb.mjs, so scripts outside three.js (build_lc25_cockpit.py) can read it.
 *
 *   node scripts/cars/unpack-car-glb.mjs <in.glb> <out.glb>
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dequantize } from "@gltf-transform/functions";
import { MeshoptDecoder } from "meshoptimizer";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/cars/unpack-car-glb.mjs <in.glb> <out.glb>");
  process.exit(1);
}
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(input);
await doc.transform(dequantize());
for (const extension of doc.getRoot().listExtensionsUsed()) {
  if (/meshopt|quantization/i.test(extension.extensionName)) extension.dispose();
}
await io.write(output, doc);
