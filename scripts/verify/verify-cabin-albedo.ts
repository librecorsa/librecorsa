/**
 * An AC port's cabin trim darker than any real material is raised to real black, and nothing else is
 * (cabin-albedo-floor.ts, ported-car-materials.ts): the statistics skip an atlas's black background and transparent
 * texels, or count only the texels a material's triangles cover; a material at the floor already keeps its colour; the
 * brightest texels never pass the cap; displays, lamps and shadows are never trim. Then, for every AC-ported model on
 * disk (hosted models are not in a clone), each cabin trim material's median and open surface (90th percentile texel), measured where
 * its triangles cover its texture: the Scirocco's, Zonda's, Chaparrals' and M6 GT3's reach the floor.
 *
 *   node scripts/verify/run-verify.mjs cabin-albedo
 */
import { existsSync, readdirSync } from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { albedoStats, cabinAlbedoGain, CABIN_ALBEDO_FLOOR, MEASURE_PX, OPEN_CEILING, rasterizeUvCoverage } from "../../src/lib/render/cabin-albedo-floor";
import { isCabinTrimNamed } from "../../src/lib/render/ported-car-materials";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const texels = (...px: [number, number, number, number][]) => Uint8Array.from(px.flat());

// Statistics
const atlas = albedoStats(texels([0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [30, 30, 30, 255], [30, 30, 30, 255], [30, 30, 30, 255]));
check("an atlas's black background is not the material", atlas !== null && atlas.median > 0.01, atlas?.median.toFixed(4));
const clear = albedoStats(texels([200, 200, 200, 0], [10, 10, 10, 255]));
check("a transparent texel is not the material", clear !== null && clear.p99 < 0.01, clear?.p99.toFixed(4));
const allDark = albedoStats(texels([1, 1, 1, 255], [1, 1, 1, 255], [0, 0, 0, 255]));
check("a texture that is all near-black is measured whole", allDark !== null && allDark.median > 0 && allDark.median < 0.001);
check("a texture with no opaque texel can't be measured", albedoStats(texels([90, 90, 90, 0])) === null);

// Coverage: a triangle over the left half of a 4 x 4 texture marks only texels there
const mask = new Uint8Array(16);
rasterizeUvCoverage(4, [0, 0.5, 0], [0, 0, 1], mask);
check("a triangle marks the texels it covers and no others", mask[0] === 1 && mask[3] === 0 && mask[15] === 0, [...mask].join(""));
const masked = albedoStats(texels([250, 250, 250, 255], [5, 5, 5, 255]), [0, 1]);
check("with coverage, only the covered texels count", masked !== null && masked.p99 < 0.01);
const tiled = new Uint8Array(16);
rasterizeUvCoverage(4, [0, 3, 0], [0, 0, 3], tiled);
check("a triangle tiling the texture covers it all", tiled.every((x) => x === 1));

// Gain
check("trim at real black already keeps its colour", cabinAlbedoGain({ median: 0.025, p90: 0.04, p99: 0.2 }, 1, 1) === 1);
check("trim whose open surface is dark grey already keeps it, creases and all", cabinAlbedoGain({ median: 0.003, p90: 0.07, p99: 0.2 }, 1, 1) === 1);
const g = cabinAlbedoGain({ median: 0.001, p90: 0.002, p99: 0.01 }, 1, 1);
check("even trim at 0.1 % is raised until its median is real black", Math.abs(0.001 * g - CABIN_ALBEDO_FLOOR) < 1e-9, g.toFixed(2));
const creased = cabinAlbedoGain({ median: 0.0006, p90: 0.004, p99: 0.0065 }, 1, 1);
check("baked creases (a low median) stop at a dark grey open surface", Math.abs(0.004 * creased - OPEN_CEILING) < 1e-9, creased.toFixed(2));
const capped = cabinAlbedoGain({ median: 0.001, p90: 0.002, p99: 0.2 }, 1, 1);
check("its brightest texels never pass 0.8", 0.2 * capped <= 0.8 + 1e-9 && capped > 1, capped.toFixed(2));
check("a black texture's raise is bounded", cabinAlbedoGain({ median: 1e-7, p90: 1e-7, p99: 1e-7 }, 1, 1) <= 32);
const plain = cabinAlbedoGain({ median: 1, p90: 1, p99: 1 }, 0.005, 0.005);
check("an untextured part's colour is raised the same way", Math.abs(0.005 * plain - CABIN_ALBEDO_FLOOR) < 1e-9, plain.toFixed(2));

// Names
check("INT_Dash, Dashboard, Seat_Leather, mat_int_carbon, fabric_008 are trim", ["INT_Dash", "Dashboard", "Seat_Leather", "mat_int_carbon", "fabric_008"].every((n) => isCabinTrimNamed(["part_001", n])));
check("INT_LCD, INT_gauges, Screen_Shadow, INT_symbols_emissive, pleds are not", ["INT_LCD", "INT_gauges", "Screen_Shadow", "INT_symbols_emissive", "pleds"].every((n) => !isCabinTrimNamed(["part_001", n])));
check("exterior parts are not", ["Ext_Plastic", "mat_ext_carbon", "EXT_Rim", "tire"].every((n) => !isCabinTrimNamed(["part_001", n])));

// The models on disk
const TARGETS = new Set(["vw-scirocco-gtx", "zonda-c12r", "chaparral-2d", "chaparral-2d-67", "bmw-m6-gt3"]);
type Sharp = (input: Buffer) => { resize(w: number, h: number, o: { fit: "fill" }): { ensureAlpha(): { raw(): { toBuffer(): Promise<Buffer> } } } };
async function models() {
  let sharp: Sharp | null = null;
  try {
    sharp = ((await import("sharp")) as unknown as { default: Sharp }).default;
  } catch {
    console.log("SKIP  the models: sharp is not installed");
    return;
  }
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const root = "public/cars";
  if (!existsSync(root)) {
    console.log("SKIP  the models: public/cars is not here (hosted models are not in a clone)");
    return;
  }
  for (const car of readdirSync(root).sort()) {
    const file = `${root}/${car}/model/${car}.glb`;
    if (!existsSync(file)) continue;
    let doc;
    try {
      doc = await io.read(file);
    } catch {
      console.log(`SKIP  ${car}: not readable here (a sealed model)`);
      continue;
    }
    const before: number[] = [];
    const after: number[] = [];
    const openAfter: number[] = [];
    let lifted = 0;
    let trim = 0;
    const prims = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
    for (const m of doc.getRoot().listMaterials()) {
      const kn5 = m.getExtras()?.kn5;
      if (!Array.isArray(kn5) || m.getAlphaMode() === "BLEND" || m.getEmissiveTexture() || m.getEmissiveFactor().some((v) => v > 0)) continue;
      if (!isCabinTrimNamed([m.getName(), ...kn5.filter((s): s is string => typeof s === "string")])) continue;
      trim++;
      const f = m.getBaseColorFactor();
      const lum = 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
      const max = Math.max(f[0], f[1], f[2]);
      const t = m.getBaseColorTexture();
      let stats: { median: number; p90: number; p99: number } | null = { median: 1, p90: 1, p99: 1 };
      if (t?.getImage()) {
        const raw = await sharp(Buffer.from(t.getImage()!)).resize(MEASURE_PX, MEASURE_PX, { fit: "fill" }).ensureAlpha().raw().toBuffer();
        // Where its triangles cover it, through the texture's transform (as three applies it)
        const info = m.getBaseColorTextureInfo();
        const tr = info?.getExtension("KHR_texture_transform") as unknown as { getOffset(): number[]; getScale(): number[]; getRotation(): number } | null;
        const [ox, oy] = tr?.getOffset() ?? [0, 0];
        const [sx, sy] = tr?.getScale() ?? [1, 1];
        const r = tr?.getRotation() ?? 0;
        const c = Math.cos(r);
        const sn = Math.sin(r);
        const us: number[] = [];
        const vs: number[] = [];
        for (const p of prims) {
          if (p.getMaterial() !== m) continue;
          const uv = p.getAttribute(`TEXCOORD_${info?.getTexCoord() ?? 0}`);
          if (!uv) continue;
          const idx = p.getIndices();
          const n = idx ? idx.getCount() : uv.getCount();
          const e = [0, 0];
          for (let i = 0; i < n; i++) {
            uv.getElement(idx ? idx.getScalar(i) : i, e);
            us.push(sx * c * e[0] + sx * sn * e[1] + ox);
            vs.push(-sy * sn * e[0] + sy * c * e[1] + oy);
          }
        }
        const cover = new Uint8Array(MEASURE_PX * MEASURE_PX);
        rasterizeUvCoverage(MEASURE_PX, us, vs, cover);
        stats = albedoStats(raw, cover) ?? albedoStats(raw);
      }
      if (!stats) continue;
      const gain = cabinAlbedoGain(stats, lum, max);
      before.push(stats.median * lum);
      after.push(stats.median * lum * gain);
      openAfter.push(stats.p90 * lum * gain);
      if (gain > 1) lifted++;
    }
    if (trim === 0) continue;
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const line = `${trim} trim, ${lifted} raised; median ${(med(before) * 100).toFixed(2)} % -> ${(med(after) * 100).toFixed(2)} %, open surface ${(med(openAfter) * 100).toFixed(1)} %`;
    // Raised until the median is real black or the open surface dark grey, and never a light grey
    const reached = med(after) >= CABIN_ALBEDO_FLOOR * 0.9 || med(openAfter) >= OPEN_CEILING * 0.9;
    if (TARGETS.has(car)) check(`${car}: its cabin trim reaches real black`, med(before) < CABIN_ALBEDO_FLOOR && reached && med(openAfter) <= 0.1, line);
    else console.log(`INFO  ${car.padEnd(20)} ${line}`);
  }
}

models().then(() => {
  if (failures.length > 0) {
    console.log(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll cabin albedo checks passed.");
});
