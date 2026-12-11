/**
 * Takes a rebuilt circuit's physics in some stretches of the lap only, and its built model's everywhere else: for a fix
 * in a few corners that must leave the rest of the lap as it was. `port_ac_track.py <id> --physics-only
 * --shipped-samples` rebuilds the whole lap's physics meshes on the shipped track data's rows, but a porter that has
 * changed since the model was built finds the lap's other corners a little differently too. This keeps the model's
 * triangles (Track_Collider_*, Track_Surface_*) outside the stretches and the rebuilt file's inside them, and writes a
 * physics file for scripts/tracks/swap-track-physics.mjs to put into the model and its conversions.
 *
 *   node scripts/tracks/merge-track-physics.mjs --track-data <track_data.json> --between <from>-<to>[,<from>-<to>...] \
 *     <circuit.glb> <rebuilt.physics.glb> <out.physics.glb>
 *
 * The stretches are metres along the lap, the circuit entry's `remeasureEdgesAt` (sample i at i x lengthMeters / n).
 * A triangle goes by where its centre falls on the track data's centreline. Each stretch is widened to the rows just
 * outside it, whose edges the rebuild kept, so the two meshes meet on rows they share and the seams have no holes.
 * A physics node the rebuild adds (Track_Surface_Apron for `validRunoff`) brings its triangles inside the stretches,
 * and the script fails if it has any outside them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { parseGlb, writeGlb } from "../lib/ktx2-textures.mjs";

const isPhysicsName = (name) => /^Track_(Collider|Surface)_/.test(name ?? "");

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const [v] = argv.splice(i, 2).slice(1);
  return v;
};
const trackDataPath = opt("--track-data");
const between = opt("--between");
const [modelPath, rebuiltPath, outPath] = argv;
if (!trackDataPath || !between || !outPath) {
  console.error("usage: node scripts/tracks/merge-track-physics.mjs --track-data <track_data.json> --between <from>-<to>[,...] <circuit.glb> <rebuilt.physics.glb> <out.physics.glb>");
  process.exit(2);
}

/** The file's hidden physics nodes alone, so a venue layout file (its textures in the shared file) still reads */
function physicsOnly(bytes, label) {
  const { json: j, bin } = parseGlb(bytes, label);
  const nodes = j.scenes[j.scene ?? 0].nodes.map((i) => j.nodes[i]).filter((n) => isPhysicsName(n.name) && n.mesh !== undefined);
  for (const n of nodes) {
    if (n.matrix || n.translation || n.rotation || n.scale) throw new Error(`${label}: ${n.name} has a transform`);
  }
  const known = new Set(ALL_EXTENSIONS.map((e) => e.EXTENSION_NAME));
  return writeGlb(
    {
      asset: j.asset,
      buffers: j.buffers,
      bufferViews: j.bufferViews,
      accessors: j.accessors,
      meshes: nodes.map((n) => ({ ...j.meshes[n.mesh], primitives: j.meshes[n.mesh].primitives.map(({ material, ...p }) => p) })),
      nodes: nodes.map((n, i) => ({ name: n.name, mesh: i, extras: n.extras })),
      scenes: [{ nodes: nodes.map((_, i) => i) }],
      scene: 0,
      extensionsUsed: (j.extensionsUsed ?? []).filter((e) => known.has(e)),
      extensionsRequired: (j.extensionsRequired ?? []).filter((e) => known.has(e)),
    },
    bin,
  );
}

/** name -> { extras, tris: [{ pos: Float32Array(9), nrm, uv }] } */
async function readPhysics(path) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const doc = await io.readBinary(new Uint8Array(physicsOnly(readFileSync(path), path)));
  const out = new Map();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || !isPhysicsName(node.getName())) continue;
    const tris = [];
    let hasUv = null;
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) throw new Error(`${path}: ${node.getName()} is not triangles`);
      const P = prim.getAttribute("POSITION"), N = prim.getAttribute("NORMAL"), T = prim.getAttribute("TEXCOORD_0");
      if (hasUv !== null && hasUv !== !!T) throw new Error(`${path}: ${node.getName()} mixes primitives with and without UVs`);
      hasUv = !!T;
      const idx = prim.getIndices();
      const count = idx ? idx.getCount() : P.getCount();
      const p = [], n = [], t = [];
      for (let k = 0; k < count; k += 3) {
        const pos = new Float32Array(9), nrm = new Float32Array(9), uv = T ? new Float32Array(6) : null;
        for (let c = 0; c < 3; c++) {
          const v = idx ? idx.getScalar(k + c) : k + c;
          pos.set(P.getElement(v, p), c * 3);
          nrm.set(N ? N.getElement(v, n) : [0, 1, 0], c * 3);
          if (T) uv.set(T.getElement(v, t), c * 2);
        }
        tris.push({ pos, nrm, uv });
      }
    }
    out.set(node.getName(), { extras: node.getExtras(), hasUv: !!hasUv, tris });
  }
  return out;
}

// The centreline, as fractional sample indices: a triangle's centre goes to the nearest point on it
const td = JSON.parse(readFileSync(trackDataPath, "utf8"));
const S = td.samples;
const n = S.length;
const ds = td.metadata.lengthMeters / n;
const windows = between.split(",").map((w) => {
  const m = /^(-?[\d.]+)-([\d.]+)$/.exec(w.trim());
  if (!m) throw new Error(`--between: ${w} is not <from>-<to>`);
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (!(a < b)) throw new Error(`--between: ${w} runs backwards`);
  // the rows in it, widened to the shipped rows just outside
  const i0 = Math.ceil(a / ds - 1e-9), i1 = Math.floor(b / ds + 1e-9);
  return { a, b, lo: i0 - 1, hi: i1 + 1 };
});
const CELL = 20;
const pts = []; // [x, z, u]
for (let i = 0; i < n; i++) {
  const p = S[i].p, q = S[(i + 1) % n].p;
  const len = Math.hypot(q[0] - p[0], q[2] - p[2]);
  const steps = Math.max(1, Math.ceil(len / 0.5));
  for (let k = 0; k < steps; k++) {
    const f = k / steps;
    pts.push([p[0] + (q[0] - p[0]) * f, p[2] + (q[2] - p[2]) * f, i + f]);
  }
}
const grid = new Map();
const key = (cx, cz) => `${cx},${cz}`;
for (const pt of pts) {
  const k = key(Math.floor(pt[0] / CELL), Math.floor(pt[1] / CELL));
  (grid.get(k) ?? grid.set(k, []).get(k)).push(pt);
}
function nearestU(x, z) {
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  let best = Infinity, bu = -1;
  for (let r = 0; r < 200; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const pt of grid.get(key(cx + dx, cz + dz)) ?? []) {
          const d = (pt[0] - x) ** 2 + (pt[1] - z) ** 2;
          if (d < best) [best, bu] = [d, pt[2]];
        }
      }
    }
    if (bu >= 0 && (r * CELL) ** 2 > best) break;
  }
  return bu;
}
const inStretch = (tri) => {
  const x = (tri.pos[0] + tri.pos[3] + tri.pos[6]) / 3, z = (tri.pos[2] + tri.pos[5] + tri.pos[8]) / 3;
  const u = nearestU(x, z);
  return windows.some((w) => (w.lo <= w.hi ? u > w.lo && u < w.hi : u > w.lo || u < w.hi));
};

await MeshoptDecoder.ready;
const model = await readPhysics(modelPath);
const rebuilt = await readPhysics(rebuiltPath);

// The check that the coordinates agree: the model's road lies on the track data's centreline
const road = model.get("Track_Surface_Road") ?? model.get("Track_Collider_Road");
if (road) {
  let far = 0;
  for (const tri of road.tris.slice(0, 2000)) {
    const x = (tri.pos[0] + tri.pos[3] + tri.pos[6]) / 3, z = (tri.pos[2] + tri.pos[5] + tri.pos[8]) / 3;
    const u = nearestU(x, z), i = Math.floor(u) % n;
    if (Math.hypot(S[i].p[0] - x, S[i].p[2] - z) > S[i].w + 10) far++;
  }
  if (far > 20) throw new Error(`${modelPath}: its road does not lie on ${trackDataPath}'s centreline (${far} of 2000 triangles off it)`);
}

const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene();
doc.getRoot().setDefaultScene(scene);
const names = [...new Set([...model.keys(), ...rebuilt.keys()])];
const report = [];
for (const name of names) {
  const a = model.get(name), b = rebuilt.get(name);
  if (a && b && a.hasUv !== b.hasUv) throw new Error(`${name}: UVs in one file and not the other`);
  const keepA = a ? a.tris.filter((t) => !inStretch(t)) : [];
  const takeB = b ? b.tris.filter((t) => inStretch(t)) : [];
  if (!a && b && takeB.length !== b.tris.length) {
    throw new Error(`${name}: new in the rebuild, with ${b.tris.length - takeB.length} of its ${b.tris.length} triangles outside the stretches`);
  }
  const tris = [...keepA, ...takeB];
  report.push(`${name.replace(/^Track_/, "")} ${a ? a.tris.length : "-"} -> ${tris.length} (${a ? a.tris.length - keepA.length : 0} out, ${takeB.length} in)`);
  if (!tris.length) continue;
  // vertices shared again where both files' corners are the same bits
  const hasUv = (a ?? b).hasUv;
  const verts = new Map();
  const P = [], N = [], T = [];
  const idx = new Uint32Array(tris.length * 3);
  tris.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = [...t.pos.subarray(c * 3, c * 3 + 3), ...t.nrm.subarray(c * 3, c * 3 + 3), ...(hasUv ? t.uv.subarray(c * 2, c * 2 + 2) : [])];
      const id = v.join(",");
      let at = verts.get(id);
      if (at === undefined) {
        at = verts.size;
        verts.set(id, at);
        P.push(...v.slice(0, 3));
        N.push(...v.slice(3, 6));
        if (hasUv) T.push(...v.slice(6, 8));
      }
      idx[k * 3 + c] = at;
    }
  });
  const pos = new Float32Array(P), nrm = new Float32Array(N), uv = hasUv ? new Float32Array(T) : null;
  const prim = doc
    .createPrimitive()
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(pos).setBuffer(buffer))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(nrm).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType("SCALAR").setArray(idx).setBuffer(buffer));
  if (uv) prim.setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(uv).setBuffer(buffer));
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setExtras({ ...((b ?? a).extras ?? {}) });
  scene.addChild(node);
}
writeFileSync(outPath, await new NodeIO().writeBinary(doc));
console.log(`stretches (sample rows): ${windows.map((w) => `${w.a}-${w.b} m (rows ${w.lo}..${w.hi})`).join(", ")}`);
console.log(report.join("\n"));
console.log(`wrote ${outPath}`);
