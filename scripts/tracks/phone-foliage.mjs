/**
 * Makes a phone's version of a circuit's trees: the same instanced foliage file with fewer, larger tiles, fewer trees
 * in each and no close-up level. A long lap's forest is tens of thousands of small instance lists, and it is the lists
 * that cost memory, not the trees: the Nordschleife's took a gigabyte of a phone's two while it loaded.
 *
 *   node scripts/tracks/phone-foliage.mjs <in.glb> <out dir> [--share 0.5]
 *
 * Reads a foliage file whose nodes are `<root> / tile level (extras) / EXT_mesh_gpu_instancing nodes`, with KTX2
 * textures already in it (ktx2-track-textures.mjs), and writes `<name>.phone.<build>.glb`, `<build>` being the first 8
 * hex digits of its sha256 (src/lib/ktx2-models.ts names it):
 *  - neighbouring tiles of the same levels become one, `CELL_M` across. Their lists are interleaved by rank, so drawing
 *    the first N of a tile still thins all of it out evenly (scenery-instances.ts);
 *  - each list keeps its first `--share`. The root says so (`extras.share`), and the game draws the presets' share of
 *    the whole forest, not of what is left: a phone on Low, which draws half the trees, draws the same ones;
 *  - a tile's `_LOD0` level goes, and the next one starts at the camera; the meshes no level uses go with it.
 * Positions, turns, sizes and tints of the trees that stay keep their bits.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { parseGlb, writeGlb } from "../lib/ktx2-textures.mjs";

/** How far across a merged tile is (m), by the tile name's first letters: near trees small, the woods behind them large */
const CELL_M = { small: 220, tree: 220, tuft: 250, mid: 450, far: 800, woods: 1000 };
const DEFAULT_CELL_M = 400;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args.splice(i, 2)[1];
};
const share = Number(flag("--share", "0.5"));
const [input, outDir] = args;
if (!input || !outDir || !(share > 0 && share <= 1)) {
  console.error("usage: node scripts/tracks/phone-foliage.mjs <in.glb> <out dir> [--share 0.5]");
  process.exit(2);
}
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

const source = readFileSync(input);
const { json, bin } = parseGlb(source);
const INSTANCING = "EXT_mesh_gpu_instancing";
const MESHOPT = "EXT_meshopt_compression";
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/** An accessor's bytes, unpacked and tightly packed */
const read = (index) => {
  const a = json.accessors[index];
  const view = json.bufferViews[a.bufferView];
  const stride = COMPONENTS[a.type] * BYTES[a.componentType];
  const packed = view.extensions?.[MESHOPT];
  if (!packed) {
    if ((view.byteStride ?? stride) !== stride) throw new Error(`accessor ${index}: interleaved`);
    const at = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return { ...a, stride, data: Uint8Array.from(bin.subarray(at, at + a.count * stride)) };
  }
  if (packed.byteStride !== stride || a.byteOffset) throw new Error(`accessor ${index}: a packed view of another stride`);
  const data = new Uint8Array(packed.count * packed.byteStride);
  const from = bin.subarray(packed.byteOffset ?? 0, (packed.byteOffset ?? 0) + packed.byteLength);
  MeshoptDecoder.decodeGltfBuffer(data, packed.count, packed.byteStride, from, packed.mode, packed.filter);
  return { ...a, stride, data };
};

const scene = json.scenes[json.scene ?? 0];
if (scene.nodes.length !== 1) throw new Error(`${scene.nodes.length} roots, want one`);
const root = json.nodes[scene.nodes[0]];
const moved = (n) => n.matrix || n.translation || n.rotation || n.scale;
if (moved(root)) throw new Error("the root is moved");

// --- the tiles as they are: per tile, its levels and its lists, each with the mesh it is drawn as at each level
const tiles = new Map();
for (const index of root.children) {
  const node = json.nodes[index];
  const x = node.extras;
  if (typeof x?.tile !== "string" || typeof x.level !== "number" || moved(node)) throw new Error(`node ${index} is no tile level`);
  let tile = tiles.get(x.tile);
  if (!tile) tiles.set(x.tile, (tile = { levels: new Map(), lists: new Map() }));
  tile.levels.set(x.level, x);
  for (const c of node.children ?? []) {
    const n = json.nodes[c];
    const attributes = n.extensions?.[INSTANCING]?.attributes;
    if (!attributes || n.mesh === undefined || moved(n) || n.children) throw new Error(`node ${c} is no instance list`);
    let list = tile.lists.get(attributes.TRANSLATION);
    if (!list) tile.lists.set(attributes.TRANSLATION, (list = { attributes, meshAt: new Map() }));
    // (bark and leaves are one mesh; the same list twice at one level would be drawn twice)
    if (list.meshAt.has(x.level)) throw new Error(`tile ${x.tile}: a list twice at level ${x.level}`);
    list.meshAt.set(x.level, n.mesh);
  }
}

// --- merged: tiles of the same levels in one square, lists drawn as the same meshes together
const cells = new Map();
let trees = 0;
for (const [name, tile] of tiles) {
  const levels = [...tile.levels.values()].sort((a, b) => a.level - b.level);
  const lists = [...tile.lists.values()].map((l) => ({ ...l, data: Object.fromEntries(Object.entries(l.attributes).map(([k, i]) => [k, read(i)])) }));
  let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { data } of lists) {
    const p = new Float32Array(data.TRANSLATION.data.buffer);
    trees += p.length / 3;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minZ = Math.min(minZ, p[i + 2]);
      maxZ = Math.max(maxZ, p[i + 2]);
    }
  }
  const family = Object.keys(CELL_M).find((f) => name.startsWith(f)) ?? name.replace(/[^a-z]+.*$/i, "");
  const size = CELL_M[family] ?? DEFAULT_CELL_M;
  const shape = JSON.stringify(levels.map(({ tile: _, ...rest }) => rest));
  const key = `${family}|${Math.floor((minX + maxX) / 2 / size)}|${Math.floor((minZ + maxZ) / 2 / size)}|${shape}`;
  let cell = cells.get(key);
  if (!cell) cells.set(key, (cell = { family, levels, lists: new Map() }));
  for (const l of lists) {
    const as = JSON.stringify([...l.meshAt].sort((a, b) => a[0] - b[0]));
    if (!cell.lists.has(as)) cell.lists.set(as, { meshAt: l.meshAt, parts: [] });
    cell.lists.get(as).parts.push(l.data);
  }
}

// --- written: what the kept meshes use, byte for byte, then the new lists
const out = { ...json, accessors: [], bufferViews: [], meshes: [], nodes: [], buffers: [] };
const chunks = [];
let written = 0;
/** The space the packed views unpack into, in the fallback buffer (never in the file) */
let unpacked = 0;
const put = (bytes) => {
  const at = written;
  chunks.push(bytes);
  written += bytes.byteLength;
  const pad = (4 - (written % 4)) % 4;
  if (pad) chunks.push(new Uint8Array(pad));
  written += pad;
  return at;
};
const reserve = (bytes) => {
  const at = unpacked;
  unpacked += Math.ceil(bytes / 4) * 4;
  return at;
};
const views = new Map();
const viewOf = (index) => {
  if (!views.has(index)) {
    const v = structuredClone(json.bufferViews[index]);
    const packed = v.extensions?.[MESHOPT];
    const from = packed ?? v;
    const at = put(bin.subarray(from.byteOffset ?? 0, (from.byteOffset ?? 0) + from.byteLength));
    if (packed) Object.assign(packed, { buffer: 0, byteOffset: at }), Object.assign(v, { buffer: 1, byteOffset: reserve(v.byteLength) });
    else Object.assign(v, { buffer: 0, byteOffset: at });
    views.set(index, out.bufferViews.push(v) - 1);
  }
  return views.get(index);
};
const accessors = new Map();
const accessorOf = (index) => {
  if (!accessors.has(index)) accessors.set(index, out.accessors.push({ ...json.accessors[index], bufferView: viewOf(json.accessors[index].bufferView) }) - 1);
  return accessors.get(index);
};
const meshes = new Map();
const meshOf = (index) => {
  if (!meshes.has(index)) {
    const m = structuredClone(json.meshes[index]);
    for (const p of m.primitives) {
      if (p.targets || p.extensions) throw new Error(`mesh ${index}: more than plain primitives`);
      if (p.indices !== undefined) p.indices = accessorOf(p.indices);
      for (const k of Object.keys(p.attributes)) p.attributes[k] = accessorOf(p.attributes[k]);
    }
    meshes.set(index, out.meshes.push(m) - 1);
  }
  return meshes.get(index);
};
const listAccessor = (like, data) => {
  const count = data.byteLength / like.stride;
  const packed = MeshoptEncoder.encodeGltfBuffer(data, count, like.stride, "ATTRIBUTES");
  const { min: _min, max: _max, stride: _stride, data: _data, byteOffset: _at, ...rest } = like;
  const bufferView = out.bufferViews.push({
    buffer: 1,
    byteOffset: reserve(data.byteLength),
    byteLength: data.byteLength,
    extensions: { [MESHOPT]: { buffer: 0, byteOffset: put(packed), byteLength: packed.byteLength, mode: "ATTRIBUTES", byteStride: like.stride, count } },
  });
  return out.accessors.push({ ...rest, bufferView: bufferView - 1, count }) - 1;
};

// (an image keeps its view)
out.images = (json.images ?? []).map((image) => ({ ...image, bufferView: viewOf(image.bufferView) }));
const levelsOut = [];
let kept = 0;
let lists = 0;
const numbers = new Map();
for (const cell of cells.values()) {
  const number = numbers.get(cell.family) ?? 0;
  numbers.set(cell.family, number + 1);
  // The close-up models are for a big screen: from the camera on, the level after them
  const closeUp = cell.levels.length > 1 && [...cell.lists.values()].some((l) => /_LOD0$/.test(json.meshes[l.meshAt.get(cell.levels[0].level)]?.name ?? ""));
  const levels = closeUp ? cell.levels.slice(1) : cell.levels;
  const children = levels.map(() => []);
  for (const { meshAt, parts } of cell.lists.values()) {
    // Every tree by its place in its own list (0 to 1): the merged list thins out as each of them did
    const order = parts.flatMap((p, part) => Array.from({ length: p.TRANSLATION.count }, (_, i) => ({ part, i, at: (i + 0.5) / p.TRANSLATION.count })));
    order.sort((a, b) => a.at - b.at || a.part - b.part);
    const take = order.slice(0, Math.max(1, Math.round(order.length * share)));
    kept += take.length;
    lists++;
    const attributes = {};
    for (const [k, like] of Object.entries(parts[0])) {
      const data = new Uint8Array(take.length * like.stride);
      take.forEach(({ part, i }, n) => data.set(parts[part][k].data.subarray(i * like.stride, (i + 1) * like.stride), n * like.stride));
      attributes[k] = listAccessor(like, data);
    }
    levels.forEach(({ level }, n) => {
      if (!meshAt.has(level)) return;
      children[n].push(out.nodes.push({ mesh: meshOf(meshAt.get(level)), extensions: { [INSTANCING]: { attributes } } }) - 1);
    });
  }
  levels.forEach((x, n) => {
    const extras = { ...x, tile: `${cell.family}${number}`, level: n, from: n === 0 ? 0 : x.from };
    levelsOut.push(out.nodes.push({ extras, children: children[n] }) - 1);
  });
}
scene.nodes = [out.nodes.push({ ...root, extras: { ...root.extras, share }, children: levelsOut }) - 1];
out.scenes = [scene];
out.scene = 0;
out.asset = {
  ...json.asset,
  extras: { ...json.asset.extras, phone: { tool: "scripts/tracks/phone-foliage.mjs", source: path.basename(input), sourceSha256: createHash("sha256").update(source).digest("hex"), share } },
};
out.buffers = [{ byteLength: written }, { byteLength: unpacked, extensions: { [MESHOPT]: { fallback: true } } }];

const file = writeGlb(out, Buffer.concat(chunks));
const build = createHash("sha256").update(file).digest("hex").slice(0, 8);
const name = path.basename(input).replace(/(\.ktx2(\.[0-9a-f]{8})?)?\.glb$/, "");
mkdirSync(outDir, { recursive: true });
const to = path.join(outDir, `${name}.phone.${build}.glb`);
writeFileSync(to, file);
console.log(`${to}: ${(file.byteLength / 1e6).toFixed(1)} MB (from ${(source.byteLength / 1e6).toFixed(1)}), ${out.nodes.length} nodes (from ${json.nodes.length}), ${kept} trees in ${lists} lists (from ${trees} in ${[...tiles.values()].reduce((n, t) => n + t.lists.size, 0)})`);
