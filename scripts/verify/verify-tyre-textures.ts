/**
 * The car models' tyres draw their tread from a tread picture and their sidewall from a sidewall picture:
 *  - every tyre material in a model is drawn by something (an unused one is a tread or a sidewall picture the port lost);
 *  - a tyre's tread faces don't draw the lettering its sidewall faces draw.
 * The rig draws a tyre as one primitive, so a mod's tread and sidewall materials become one picture of both
 * (scripts/cars/port_ac_car.py `merge_tyre_textures`); when that failed, the tread wore the sidewall's brand lettering.
 *
 *   npx tsx scripts/verify/verify-tyre-textures.ts [model.glb ...]
 *
 * Without arguments: every car body the registry names (and each livery's own body) that this copy has.
 */
import { NodeIO, type Material, type Primitive } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { hasFile, noteSkip } from "../lib/hosted-files";

/** The picture's resolution the faces are compared on (px) */
const GRID = 256;
/** A texel this far from the sidewall's plain rubber in brightness, or this colourful, is lettering (0..255) */
const LETTER_LUMA = 35;
const LETTER_CHROMA = 40;
/** The share of the tread's area that may draw it (shoulder texels the two share) */
const MAX_LETTERED_TREAD = 0.005;

const TYRE_WORD = /tyre|tire|tread|sidewall|gomma|pneu|reifen/i;
const NOT_TYRE = /rim|blur|brake|disc|disk|calip|hub|nut|bolt|valve|spoke|lug/i;

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}

/** A material named (or made from a kn5 material named) as a tyre */
function isTyreMaterial(m: Material): boolean {
  const kn5 = (m.getExtras() as { kn5?: unknown }).kn5;
  return [m.getName(), ...(Array.isArray(kn5) ? kn5.map(String) : [])].some((n) => TYRE_WORD.test(n) && !NOT_TYRE.test(n));
}

interface Picture {
  rgb: Buffer;
  channels: number;
}

async function picture(image: Uint8Array): Promise<Picture> {
  const { data, info } = await sharp(image).removeAlpha().resize(GRID, GRID, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  return { rgb: data, channels: info.channels };
}

const luma = (p: Picture, cell: number) => {
  const i = cell * p.channels;
  return 0.2126 * p.rgb[i] + 0.7152 * p.rgb[i + 1] + 0.0722 * p.rgb[i + 2];
};
const chroma = (p: Picture, cell: number) => {
  const i = cell * p.channels;
  return Math.max(p.rgb[i], p.rgb[i + 1], p.rgb[i + 2]) - Math.min(p.rgb[i], p.rgb[i + 1], p.rgb[i + 2]);
};

/** The tyre's tread and sidewall faces as samples of its picture: grid cells, and each sample's share of its face's area */
function faceSamples(prim: Primitive): { tread: [number, number][]; side: Set<number> } | null {
  const pos = prim.getAttribute("POSITION");
  const uv = prim.getAttribute("TEXCOORD_0");
  const index = prim.getIndices();
  if (!pos || !uv || !index) return null;
  const n = pos.getCount();
  const P: number[][] = [];
  const T: number[][] = [];
  for (let i = 0; i < n; i++) {
    P.push(pos.getElement(i, [0, 0, 0]));
    T.push(uv.getElement(i, [0, 0]));
  }
  const mid = [1, 2].map((a) => (Math.min(...P.map((p) => p[a])) + Math.max(...P.map((p) => p[a]))) / 2);
  const radius = (p: number[]) => Math.hypot(p[1] - mid[0], p[2] - mid[1]);
  const outer = Math.max(...P.map(radius));
  const tread: [number, number][] = [];
  const side = new Set<number>();
  for (let k = 0; k + 2 < index.getCount(); k += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => index.getScalar(k + j));
    const u = [0, 1, 2].map((j) => P[b][j] - P[a][j]);
    const v = [0, 1, 2].map((j) => P[c][j] - P[a][j]);
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (!(length > 0)) continue;
    const axial = Math.abs(nrm[0]) / length;
    const r = radius([0, 1, 2].map((j) => (P[a][j] + P[b][j] + P[c][j]) / 3));
    const isTread = r >= 0.94 * outer && axial <= 0.35;
    const isSide = axial >= 0.8 && r <= 0.95 * outer;
    if (!isTread && !isSide) continue;
    const edge = (i: number, j: number) => Math.hypot(T[i][0] - T[j][0], T[i][1] - T[j][1]) * GRID;
    const steps = Math.min(96, Math.max(1, Math.ceil(Math.max(edge(a, b), edge(b, c), edge(c, a)))));
    const count = ((steps + 1) * (steps + 2)) / 2;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps - i; j++) {
        // (pulled a little inside the triangle: an edge's texel is as much its neighbour's)
        const wa = (i + 1 / 3) / (steps + 1);
        const wb = (j + 1 / 3) / (steps + 1);
        const wc = 1 - wa - wb;
        const at = [0, 1].map((d) => wa * T[a][d] + wb * T[b][d] + wc * T[c][d]);
        const cell = (Math.floor((at[1] - Math.floor(at[1])) * GRID) % GRID) * GRID + (Math.floor((at[0] - Math.floor(at[0])) * GRID) % GRID);
        if (isTread) tread.push([cell, length / 2 / count]);
        else side.add(cell);
      }
    }
  }
  return { tread, side };
}

/** The share of the tread's area that draws lettering the sidewall draws, and the share that draws the sidewall's texels */
function treadOnSidewall(samples: { tread: [number, number][]; side: Set<number> }, p: Picture): { lettered: number; shared: number } {
  const rubber = [...samples.side].map((c) => luma(p, c)).sort((x, y) => x - y);
  const median = rubber[rubber.length >> 1] ?? 0;
  let total = 0;
  let lettered = 0;
  let shared = 0;
  for (const [cell, area] of samples.tread) {
    total += area;
    if (!samples.side.has(cell)) continue;
    shared += area;
    if (Math.abs(luma(p, cell) - median) >= LETTER_LUMA || chroma(p, cell) >= LETTER_CHROMA) lettered += area;
  }
  return total > 0 ? { lettered: lettered / total, shared: shared / total } : { lettered: 0, shared: 0 };
}

async function checkModel(io: NodeIO, label: string, file: string): Promise<void> {
  const doc = await io.read(file);
  const root = doc.getRoot();
  const drawn = new Set<Material>();
  const tyres: { node: string; prim: Primitive }[] = [];
  for (const node of root.listNodes()) {
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const material = prim.getMaterial();
      if (material) drawn.add(material);
      if (/_TYRE$/.test(node.getName())) tyres.push({ node: node.getName(), prim });
    }
  }
  const unused = root.listMaterials().filter((m) => isTyreMaterial(m) && !drawn.has(m));
  check(`${label}: every tyre material is drawn`, unused.length === 0, unused.map((m) => `${m.getName()} ${JSON.stringify((m.getExtras() as { kn5?: unknown }).kn5 ?? [])} unused`).join(", "));

  const worst = { lettered: 0, shared: 0, node: "" };
  let looked = 0;
  for (const { node, prim } of tyres) {
    const image = prim.getMaterial()?.getBaseColorTexture()?.getImage();
    const samples = image ? faceSamples(prim) : null;
    if (!image || !samples || !samples.tread.length || !samples.side.size) continue;
    looked++;
    const got = treadOnSidewall(samples, await picture(image));
    if (got.lettered >= worst.lettered) Object.assign(worst, { ...got, node });
  }
  if (!looked) return;
  check(
    `${label}: no tread face draws the sidewall's lettering`,
    worst.lettered <= MAX_LETTERED_TREAD,
    `${worst.node}: ${(100 * worst.lettered).toFixed(2)} % of the tread on lettering (bound ${100 * MAX_LETTERED_TREAD} %), ${(100 * worst.shared).toFixed(1)} % on the sidewall's texels`,
  );
}

/** Every car body the registry names, and each livery's own, as files under public/ */
async function registryModels(): Promise<[string, string][]> {
  process.env.NEXT_PUBLIC_HOSTED_CONTENT ??= "1";
  const { anyCarById, BUILT_IN_CAR_IDS } = await import("../../src/lib/cars/car-registry");
  const models = new Map<string, string>();
  for (const id of BUILT_IN_CAR_IDS) {
    const car = anyCarById(id as Parameters<typeof anyCarById>[0]);
    for (const url of [car?.modelUrl, ...(car?.skins ?? []).map((s) => s.modelUrl)]) {
      if (url?.endsWith(".glb") && !models.has(`public${url}`)) models.set(`public${url}`, id);
    }
  }
  return [...models].map(([file, id]) => [`${id} (${file.split("/").pop()})`, file]);
}

async function main(): Promise<void> {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const args = process.argv.slice(2);
  const models: [string, string][] = args.length ? args.map((f) => [f.split("/").pop()!, f]) : await registryModels();
  for (const [label, file] of models) {
    if (!hasFile(file)) {
      noteSkip(label, file);
      continue;
    }
    await checkModel(io, label, file);
  }
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll tyre texture checks passed.");
  process.exit(failed ? 1 : 0);
}

void main();
