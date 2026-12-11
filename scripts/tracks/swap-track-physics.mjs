/**
 * Puts a circuit's rebuilt physics meshes into its built model, in place: `port_ac_track.py <id> --physics-only` writes
 * them to public/tracks/<id>/<id>.physics.glb, and this compresses that file as a full build would
 * (scripts/tracks/compress-track-glb.mjs), then points each of the model's hidden physics nodes (Track_Collider_*,
 * Track_Surface_*) at its rebuilt mesh. Everything else the model has keeps its bytes: its drawn meshes, textures and
 * their compression, so the WebP model and its KTX2 conversions all take the same swap, and only the ground and
 * barriers the cars meet change. A physics node the rebuild no longer has leaves the scene; a new one joins it. The
 * meshes it replaced stay behind in the file, unused (a few hundred kB). With --keep-others the file may hold some of
 * the physics nodes alone: the model's others stay as they are.
 *
 *   node scripts/tracks/swap-track-physics.mjs <id>.physics.glb <circuit.glb> [<circuit.ktx2.<build>.glb> ...]
 *
 * A KTX2 conversion's name is its sha256 (src/lib/ktx2-models.ts): the new hash is printed for the list, and the file
 * keeps its name until it is renamed for an upload.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { parseGlb, writeGlb } from "../lib/ktx2-textures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MESHOPT = "EXT_meshopt_compression";
const pad4 = (n) => (n + 3) & ~3;
const isPhysicsNode = (n) => /^Track_(Collider|Surface)_/.test(n.name ?? "") && n.extras?.hidden === true;

const argv = process.argv.slice(2);
// --keep-others: the model's physics nodes the file does not have stay as they are (a file of some nodes alone)
const keepOthers = argv.includes("--keep-others");
const [physicsPath, ...circuits] = argv.filter((a) => a !== "--keep-others");
if (!physicsPath || !circuits.length) {
  console.error("usage: node scripts/tracks/swap-track-physics.mjs [--keep-others] <id>.physics.glb <circuit.glb> [more circuit GLBs ...]");
  process.exit(2);
}

// Compressed as a full build compresses its physics: float positions kept, vertices reordered by meshopt
const work = mkdtempSync(path.join(tmpdir(), "swap-physics-"));
const packed = path.join(work, "physics.glb");
writeFileSync(packed, readFileSync(physicsPath));
execFileSync("node", [path.join(ROOT, "scripts/tracks/compress-track-glb.mjs"), packed], { stdio: "inherit" });
const addon = parseGlb(readFileSync(packed), "physics");
rmSync(work, { recursive: true, force: true });

/** The binary chunk's buffer and meshopt's fallback buffer, by index */
function buffers(json, label) {
  const bin = json.buffers.findIndex((b) => !b.uri && !b.extensions?.[MESHOPT]?.fallback);
  const fallback = json.buffers.findIndex((b) => b.extensions?.[MESHOPT]?.fallback);
  if (bin < 0 || fallback < 0 || json.buffers.length !== 2) throw new Error(`${label}: expected a binary chunk and a meshopt fallback buffer`);
  return { bin, fallback };
}

function swap(circuitBytes, label) {
  const base = parseGlb(circuitBytes, label);
  const j = base.json;
  const a = structuredClone(addon.json);
  if (!(j.extensionsUsed ?? []).includes(MESHOPT)) throw new Error(`${label}: not meshopt-compressed`);
  if (a.materials?.length || a.images?.length) throw new Error(`${label}: the physics file should carry no materials or images`);
  const bb = buffers(j, label);
  const ab = buffers(a, "physics");
  const binShift = pad4(base.bin.length);
  const fallbackShift = pad4(j.buffers[bb.fallback].byteLength);
  const viewShift = j.bufferViews.length;
  const accShift = (j.accessors ?? []).length;
  const meshShift = (j.meshes ?? []).length;
  for (const bv of a.bufferViews) {
    if (bv.buffer === ab.bin) {
      bv.buffer = bb.bin;
      bv.byteOffset = (bv.byteOffset ?? 0) + binShift;
    } else if (bv.buffer === ab.fallback) {
      bv.buffer = bb.fallback;
      bv.byteOffset = (bv.byteOffset ?? 0) + fallbackShift;
    } else throw new Error(`${label}: physics buffer view on an unknown buffer`);
    const ext = bv.extensions?.[MESHOPT];
    if (ext) {
      if (ext.buffer !== ab.bin) throw new Error(`${label}: physics compressed data outside its binary chunk`);
      ext.buffer = bb.bin;
      ext.byteOffset = (ext.byteOffset ?? 0) + binShift;
    }
  }
  for (const acc of a.accessors) if (acc.bufferView !== undefined) acc.bufferView += viewShift;
  for (const mesh of a.meshes) {
    for (const prim of mesh.primitives) {
      for (const k of Object.keys(prim.attributes)) prim.attributes[k] += accShift;
      if (prim.indices !== undefined) prim.indices += accShift;
      if (prim.material !== undefined || prim.targets) throw new Error(`${label}: physics primitives carry no material or targets`);
    }
  }
  j.bufferViews.push(...a.bufferViews);
  (j.accessors ??= []).push(...a.accessors);
  (j.meshes ??= []).push(...a.meshes);

  const scene = j.scenes[j.scene ?? 0];
  const byName = new Map(j.nodes.map((n, i) => [n.name, i]).filter(([, i]) => isPhysicsNode(j.nodes[i])));
  const seen = new Set();
  const report = [];
  for (const n of a.nodes) {
    const mesh = n.mesh + meshShift;
    const at = byName.get(n.name);
    if (at !== undefined) {
      const old = j.nodes[at];
      const was = (j.meshes[old.mesh]?.primitives ?? []).reduce((s, p) => s + (j.accessors[p.indices]?.count ?? 0) / 3, 0);
      old.mesh = mesh;
      old.extras = n.extras;
      seen.add(n.name);
      report.push(`${n.name.replace(/^Track_/, "")} ${was} -> ${a.meshes[n.mesh].primitives.reduce((s, p) => s + j.accessors[p.indices].count / 3, 0)}`);
    } else {
      j.nodes.push({ name: n.name, mesh, extras: n.extras });
      scene.nodes.push(j.nodes.length - 1);
      report.push(`${n.name.replace(/^Track_/, "")} new`);
    }
  }
  for (const [name, i] of byName) {
    if (seen.has(name) || keepOthers) continue;
    scene.nodes = scene.nodes.filter((k) => k !== i);
    report.push(`${name.replace(/^Track_/, "")} left out`);
  }
  for (const key of ["extensionsUsed", "extensionsRequired"]) {
    const all = new Set([...(j[key] ?? []), ...(a[key] ?? [])]);
    if (all.size) j[key] = [...all];
  }
  j.buffers[bb.fallback].byteLength = fallbackShift + a.buffers[ab.fallback].byteLength;
  const bin = Buffer.concat([base.bin, Buffer.alloc(binShift - base.bin.length), addon.bin]);
  j.buffers[bb.bin].byteLength = bin.length;
  const glb = writeGlb(j, bin);
  if (!parseGlb(glb, label).bin.subarray(0, base.bin.length).equals(base.bin)) throw new Error(`${label}: the model's own bytes changed`);
  return { glb, report };
}

/**
 * The model with its hidden physics nodes alone: no scenery, materials or textures, so a file glTF-Transform cannot read
 * whole (a venue layout's textures in its shared file, LC_venue_shared) still has its physics read
 */
function physicsOnly(bytes) {
  const { json: j, bin } = parseGlb(bytes, "physics check");
  const nodes = j.scenes[j.scene ?? 0].nodes.map((i) => j.nodes[i]).filter((n) => isPhysicsNode(n) && n.mesh !== undefined);
  const known = new Set(ALL_EXTENSIONS.map((e) => e.EXTENSION_NAME));
  const json = {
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
  };
  return writeGlb(json, bin);
}

/** World-space positions of each hidden physics node, for the check that the swapped model has the rebuilt ones */
async function physicsGeometry(bytes) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const doc = await io.readBinary(new Uint8Array(physicsOnly(bytes)));
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  const out = new Map();
  for (const node of scene.listChildren()) {
    if (!/^Track_(Collider|Surface)_/.test(node.getName()) || node.getExtras()?.hidden !== true || !node.getMesh()) continue;
    const h = createHash("sha256");
    for (const p of node.getMesh().listPrimitives()) {
      h.update(Buffer.from(p.getAttribute("POSITION").getArray().buffer));
      h.update(Buffer.from(p.getIndices().getArray().buffer));
    }
    out.set(node.getName(), h.digest("hex"));
  }
  return out;
}

await MeshoptDecoder.ready;
const want = await physicsGeometry(writeGlb(addon.json, addon.bin));
for (const file of circuits) {
  const label = path.basename(file);
  const before = readFileSync(file);
  const { glb, report } = swap(before, label);
  const got = await physicsGeometry(glb);
  const bad = [...want].filter(([name, sha]) => got.get(name) !== sha).map(([name]) => name);
  const extra = keepOthers ? [] : [...got.keys()].filter((name) => !want.has(name));
  if (bad.length || extra.length) throw new Error(`${label}: physics after the swap differ from the rebuilt ones (${[...bad, ...extra].join(", ")})`);
  writeFileSync(file, glb);
  const sha8 = createHash("sha256").update(glb).digest("hex").slice(0, 8);
  console.log(`${label}: ${report.join(", ")} (${(before.length / 1e6).toFixed(2)} MB -> ${(glb.length / 1e6).toFixed(2)} MB, sha256 ${sha8})`);
}
