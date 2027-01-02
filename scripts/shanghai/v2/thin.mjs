// Thins triangle meshes with meshoptimizer (called by thin.py): fd 0 carries the jobs, stdout the new index lists.
// Outer edges are locked, so surfaces that share an edge keep the same points along it (no cracks).
import { readFileSync, writeSync } from "node:fs";
import { MeshoptSimplifier as S } from "meshoptimizer";
await S.ready;
const b = readFileSync(0); let o = 0; const u32 = () => { const v = b.readUInt32LE(o); o += 4; return v; }; const f32 = () => { const v = b.readFloatLE(o); o += 4; return v; };
const arr = (T, n) => { const a = new T(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + n * T.BYTES_PER_ELEMENT)); o += n * T.BYTES_PER_ELEMENT; return a; };
const send = (u8) => { let p = 0; while (p < u8.length) p += writeSync(1, u8, p); };
for (let jobs = u32(); jobs > 0; jobs--) {
  const nv = u32(), ni = u32(), na = u32(), border = u32(), passes = u32(), P = arr(Float32Array, nv * 3), A = arr(Float32Array, nv * na); let I = arr(Uint32Array, ni);
  for (let k = 0; k < passes; k++) {
    const err = f32(), target = u32(), w = arr(Float32Array, na), lock = arr(Uint8Array, nv + ((4 - (nv % 4)) % 4)).slice(0, nv), flags = ["ErrorAbsolute", ...(border ? ["LockBorder"] : [])];
    I = na ? S.simplifyWithAttributes(I, P, 3, A, na, Array.from(w), lock, target * 3, err, flags)[0] : S.simplifyWithAttributes(I, P, 3, new Float32Array(nv), 1, [0], lock, target * 3, err, flags)[0];
  }
  send(new Uint8Array(new Uint32Array([I.length]).buffer)); send(new Uint8Array(I.buffer, I.byteOffset, I.byteLength));
}
