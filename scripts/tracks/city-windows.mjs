/**
 * Where the rooms are behind the facades of a city's buildings (src/lib/render/city-windows.json), for the lit windows
 * at night (src/lib/render/city-night.ts): each building model's floors, and the rooms along each of its four faces.
 *
 *     node scripts/tracks/city-windows.mjs public/tracks/<id>/scenery/<file>.glb
 *
 * The model has no rooms, only a facade texture, but the texture tells its glass from its wall: smooth and dark (the
 * same test the shader makes, `glassShare` there). So each face is drawn flat, its glass counted per height and per
 * place along it, and the walls between rooms put where there is the least glass, at a storey's or a room's spacing.
 * A lit room then ends at a wall or a window's frame, never in the middle of a pane.
 *
 * The file is needed again only when a building model changes or a new one comes (the names are the models' own). It
 * reads the scenery with WebP or PNG textures (sharp cannot read KTX2).
 *
 * Numbers in the file: decimetres. `y` from the model's foot up; `px`, `nx` (the faces that look along +x and -x, so
 * places along z) and `pz`, `nz` (places along x) from the middle of the model's bounding box.
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { writeFileSync } from "node:fs";

const [file, out = "src/lib/render/city-windows.json"] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/tracks/city-windows.mjs <scenery.glb> [out.json]");
  process.exit(1);
}
const BUILDING = /^SM_(Apt|Skysc|House)/;
/** Pixels a metre in the flat pictures of the faces */
const PPM = 10;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const toLinear = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : Math.pow((i / 255 + 0.055) / 1.055, 2.4)));

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(file);

const images = new Map();
async function pixels(texture) {
  if (!texture) return null;
  if (!images.has(texture)) {
    images.set(
      texture,
      sharp(Buffer.from(texture.getImage()))
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
        .then(({ data, info }) => ({ data, w: info.width, h: info.height, n: info.channels }))
    );
  }
  return images.get(texture);
}
const texel = (img, u, v) => {
  const x = Math.min(img.w - 1, Math.floor((u - Math.floor(u)) * img.w));
  const y = Math.min(img.h - 1, Math.floor((v - Math.floor(v)) * img.h));
  return (y * img.w + x) * img.n;
};

/** 0 wall .. 1 glass at a texel: city-night-glsl.ts has the same numbers */
function glassAt(map, orm, u, v) {
  const c = texel(map, u, v);
  const l = 0.3 * toLinear[map.data[c]] + 0.6 * toLinear[map.data[c + 1]] + 0.1 * toLinear[map.data[c + 2]];
  const rough = orm ? orm.data[texel(orm, u, v) + 1] / 255 : 1;
  return (1 - smooth(0.18, 0.42, rough)) * (1 - smooth(0.06, 0.2, l));
}

/**
 * Walls along a profile of glass (0..1 a pixel): the set of cuts with the least glass on them whose gaps are near `want`
 * metres and within [min, max]. Dynamic programming over the profile
 */
function cuts(profile, want, min, max, stiff) {
  const n = profile.length;
  const lo = Math.round(min * PPM);
  const hi = Math.round(max * PPM);
  const cost = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1).fill(-1);
  cost[0] = 0;
  for (let i = 1; i <= n; i++) {
    // a cut a little into the wall beats one at the glass's edge
    const here = i === n ? 0 : (profile[i] * 2 + profile[Math.max(0, i - 2)] + profile[Math.min(n - 1, i + 2)]) / 4;
    for (let j = Math.max(0, i - hi); j <= i - lo; j++) {
      if (cost[j] === Infinity) continue;
      const gap = (i - j) / PPM / want - 1;
      const c = cost[j] + here + stiff * gap * gap;
      if (c < cost[i]) {
        cost[i] = c;
        from[i] = j;
      }
    }
  }
  if (cost[n] === Infinity) return [0, n];
  const list = [];
  for (let i = n; i >= 0; i = from[i]) {
    list.unshift(i);
    if (i === 0) break;
  }
  return list;
}

/** The spacing (m) at which a profile repeats, between two bounds; `other` where it doesn't */
function period(profile, min, max, other) {
  const n = profile.length;
  const mean = profile.reduce((a, b) => a + b, 0) / n;
  let zero = 0;
  for (const v of profile) zero += (v - mean) ** 2;
  zero /= n;
  if (zero < 1e-5) return other;
  let best = other;
  let top = 0.25;
  for (let lag = Math.round(min * PPM); lag <= Math.min(n / 2, max * PPM); lag++) {
    let c = 0;
    for (let i = 0; i + lag < n; i++) c += (profile[i] - mean) * (profile[i + lag] - mean);
    c /= (n - lag) * zero;
    if (c > top + 0.02) {
      top = c;
      best = lag / PPM;
    }
  }
  return best;
}

const result = {};
const done = new Set();
for (const node of doc.getRoot().listNodes()) {
  const extras = node.getExtras();
  if (extras.citySet === undefined || extras.level !== 0) continue;
  const mesh = node.getMesh();
  const name = mesh.getName();
  if (!BUILDING.test(name) || done.has(name)) continue;
  done.add(name);
  const scale = node.getExtension("EXT_mesh_gpu_instancing").getAttribute("SCALE")?.getElement(0, [])[0] ?? 1;
  const prims = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute("POSITION");
    const uv = prim.getAttribute("TEXCOORD_0");
    const idx = prim.getIndices().getArray();
    const p = new Float32Array(pos.getCount() * 3);
    const t = new Float32Array(pos.getCount() * 2);
    const e = [];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, e);
      for (let k = 0; k < 3; k++) {
        p[i * 3 + k] = e[k] * scale;
        min[k] = Math.min(min[k], e[k] * scale);
        max[k] = Math.max(max[k], e[k] * scale);
      }
      uv.getElement(i, e);
      t[i * 2] = e[0];
      t[i * 2 + 1] = e[1];
    }
    const mat = prim.getMaterial();
    prims.push({ p, t, idx, pane: /glass/i.test(mat.getName()) || /MaterialInstanceDynamic/.test(mat.getName()), map: await pixels(mat.getBaseColorTexture()), orm: await pixels(mat.getMetallicRoughnessTexture()), wall: /Facade/.test(mat.getName()) });
  }
  const mid = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
  const H = Math.ceil((max[1] - min[1]) * PPM);
  // the four faces as flat pictures of their glass
  const faces = ["px", "nx", "pz", "nz"].map((key) => {
    const axis = key[1] === "x" ? 0 : 2;
    const along = 2 - axis;
    const W = Math.ceil((max[along] - min[along]) * PPM);
    return { key, axis, along, sign: key[0] === "p" ? 1 : -1, W, glass: new Float32Array(W * H), depth: new Float32Array(W * H).fill(-Infinity) };
  });
  for (const { p, t, idx, pane, map, orm, wall } of prims) {
    for (let i = 0; i < idx.length; i += 3) {
      const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
      const v = (q, k) => p[q * 3 + k];
      const ab = [0, 1, 2].map((k) => v(b, k) - v(a, k));
      const ac = [0, 1, 2].map((k) => v(c, k) - v(a, k));
      const nrm = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      const len = Math.hypot(...nrm);
      if (!(len > 0)) continue;
      for (const f of faces) {
        if ((nrm[f.axis] * f.sign) / len < 0.5) continue;
        const px = [a, b, c].map((q) => (v(q, f.along) - min[f.along]) * PPM);
        const py = [a, b, c].map((q) => (v(q, 1) - min[1]) * PPM);
        const area = (px[1] - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (py[1] - py[0]);
        if (Math.abs(area) < 1e-6) continue;
        const x0 = Math.max(0, Math.floor(Math.min(...px))), x1 = Math.min(f.W - 1, Math.ceil(Math.max(...px)));
        const y0 = Math.max(0, Math.floor(Math.min(...py))), y1 = Math.min(H - 1, Math.ceil(Math.max(...py)));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const qx = x + 0.5, qy = y + 0.5;
            const w1 = ((qx - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (qy - py[0])) / area;
            const w2 = ((px[1] - px[0]) * (qy - py[0]) - (qx - px[0]) * (py[1] - py[0])) / area;
            const w0 = 1 - w1 - w2;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const d = (w0 * v(a, f.axis) + w1 * v(b, f.axis) + w2 * v(c, f.axis)) * f.sign;
            const o = y * f.W + x;
            if (d <= f.depth[o]) continue;
            f.depth[o] = d;
            f.glass[o] = pane ? 1 : wall || !map ? 0 : glassAt(map, orm, w0 * t[a * 2] + w1 * t[b * 2] + w2 * t[c * 2], w0 * t[a * 2 + 1] + w1 * t[b * 2 + 1] + w2 * t[c * 2 + 1]);
          }
        }
      }
    }
  }
  const rows = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    let sum = 0;
    let n = 0;
    for (const f of faces) for (let x = 0; x < f.W; x++) if (f.depth[y * f.W + x] > -Infinity) (sum += f.glass[y * f.W + x]), n++;
    rows[y] = n ? sum / n : 0;
  }
  const norm = (q) => {
    const top = Math.max(...q);
    return top > 0 ? q.map((v) => v / top) : q;
  };
  const storey = period(rows, 2.7, 5.2, 3.6);
  const entry = { y: cuts(norm(rows), storey, 2.5, 6.5, 1.5) };
  const spacing = {};
  for (const f of faces) {
    const cols = new Float32Array(f.W);
    for (let x = 0; x < f.W; x++) {
      let sum = 0;
      let n = 0;
      // above the shops: they have their own spacing
      for (let y = Math.round(entry.y[1] ?? 0); y < H; y++) if (f.depth[y * f.W + x] > -Infinity) (sum += f.glass[y * f.W + x]), n++;
      cols[x] = n ? sum / n : 0;
    }
    let room = period(cols, 1.2, 7, 4.2);
    while (room < 3) room += period(cols, 1.2, 7, 4.2);
    spacing[f.key] = room;
    entry[f.key] = cuts(norm(cols), room, 2.2, 8, 0.6).map((v) => v - Math.round((mid[f.along] - min[f.along]) * PPM));
  }
  result[name] = entry;
  console.log(name.padEnd(16), `${(max[0] - min[0]).toFixed(1)} x ${(max[1] - min[1]).toFixed(1)} x ${(max[2] - min[2]).toFixed(1)} m`, `storey ${storey.toFixed(1)}`, `${entry.y.length - 1} floors`, Object.entries(spacing).map(([k, v]) => `${k} ${v.toFixed(1)}/${entry[k].length - 1}`).join("  "));
}
const names = Object.keys(result).sort();
writeFileSync(out, `{\n${names.map((n) => `  ${JSON.stringify(n)}: ${JSON.stringify(result[n])}`).join(",\n")}\n}\n`);
console.log(`${names.length} buildings -> ${out}`);
