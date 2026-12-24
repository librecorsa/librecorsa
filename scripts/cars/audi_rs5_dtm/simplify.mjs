/** mesher.py's simplifier: meshoptimizer's simplifyWithAttributes on raw buffers in the folder given as argument. */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MeshoptSimplifier } from "meshoptimizer";

const dir = process.argv[2];
const buf = (name) => {
  const b = readFileSync(path.join(dir, name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const job = JSON.parse(readFileSync(path.join(dir, "job.json"), "utf8"));
await MeshoptSimplifier.ready;
const indices = new Uint32Array(buf("t.bin"));
const [out, error] = MeshoptSimplifier.simplifyWithAttributes(
  indices,
  new Float32Array(buf("v.bin")),
  3,
  new Float32Array(buf("n.bin")),
  3,
  job.weights,
  new Uint8Array(buf("l.bin")),
  job.target,
  job.error,
  job.flags,
);
writeFileSync(path.join(dir, "out.bin"), out);
console.log(JSON.stringify({ from: indices.length / 3, to: out.length / 3, error }));
