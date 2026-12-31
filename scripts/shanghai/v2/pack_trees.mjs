// Packs the tree placements of trees.glb for download (every circuit under 30 MB): places to 1.6 cm, sizes and tints to 1/256, meshopt, no names (the game reads tile and level only). Meshes and pictures untouched.
//   node scripts/shanghai/v2/pack_trees.mjs file.glb [...]
import { readFileSync, writeFileSync } from "node:fs";
import { MeshoptEncoder } from "meshoptimizer";
await MeshoptEncoder.ready;
const EXT = "EXT_meshopt_compression", STEP = { TRANSLATION: 64, SCALE: 256, _COLOR_0: 256 }, pad = (b, c = 0) => Buffer.concat([b, Buffer.alloc(-b.length & 3, c)]);
for (const f of process.argv.slice(2)) {
  const b = readFileSync(f), n = b.readUInt32LE(12), g = JSON.parse(b.subarray(20, 20 + n)), bin = b.subarray(28 + n, 28 + n + b.readUInt32LE(20 + n));
  if (g.extensionsUsed.includes(EXT)) { console.log(`${f}: packed already`); continue; }
  const what = new Map();                                                        // data block -> what it holds, its step size
  for (const nd of g.nodes) for (const [k, a] of Object.entries(nd.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {})) {
    const ac = g.accessors[a], size = (ac.type === "VEC4" ? 4 : 3) * (ac.componentType === 5126 ? 4 : 2); what.set(ac.bufferView, { k, size, float: ac.componentType === 5126 });
    if ((ac.byteOffset ?? 0) % size) throw new Error("placements not on whole steps");
  }
  for (const nd of g.nodes) if (nd.extensions || nd.extras?.tile) delete nd.name;
  const parts = []; let at = 0, fall = 0;
  g.bufferViews = g.bufferViews.map((v, i) => {
    let d = Buffer.from(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)); const w = what.get(i); let out = v;
    if (w) {
      if (w.float) { const x = new Float32Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.length)), s = STEP[w.k]; x.forEach((q, j) => { x[j] = Math.round(q * s) / s; }); d = Buffer.from(x.buffer); }
      const count = d.length / w.size, e = Buffer.from(MeshoptEncoder.encodeVertexBuffer(new Uint8Array(d), count, w.size));
      out = { buffer: 1, byteOffset: fall, byteLength: d.length, extensions: { [EXT]: { buffer: 0, byteOffset: at, byteLength: e.length, mode: "ATTRIBUTES", byteStride: w.size, count } } }; fall += d.length; d = e;
    } else out = { ...v, byteOffset: at };
    d = pad(d); parts.push(d); at += d.length; return out;
  });
  g.buffers = [{ byteLength: at }, { byteLength: fall, extensions: { [EXT]: { fallback: true } } }];
  g.extensionsUsed.push(EXT); g.extensionsRequired = [...(g.extensionsRequired ?? []), EXT];
  const js = pad(Buffer.from(JSON.stringify(g)), 32), h = Buffer.alloc(20), c = Buffer.alloc(8);
  h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + js.length + at, 8); h.writeUInt32LE(js.length, 12); h.writeUInt32LE(0x4e4f534a, 16); c.writeUInt32LE(at, 0); c.writeUInt32LE(0x004e4942, 4);
  writeFileSync(f, Buffer.concat([h, js, c, ...parts])); console.log(`${f.split("/").pop()}: ${(b.length / 1e6).toFixed(2)} -> ${((28 + js.length + at) / 1e6).toFixed(2)} MB`);
}
