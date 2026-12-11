/**
 * Phones keep car models light (#283; src/lib/render/car-memory.ts, car-texture-budget.ts):
 *  - the switch: phones and tablets on, desktops off, `?carmem=light|full` either way;
 *  - an AI car on a phone wears a livery of the car's own body only (F1 2007: the Ferrari), on a desktop any team's;
 *  - image sizes are read from PNG, JPEG and WebP headers, and the budget halves the largest images first until the
 *    body fits, never below 256 px on the longer side;
 *  - with the hosted F1 2007 files here: every team's body fits the budget, and the GT3 Evo keeps every texture.
 *
 *   npx tsx scripts/verify/verify-phone-car-memory.ts
 */
import { readFileSync } from "node:fs";
import {
  imageSize,
  planTextureBudget,
  PHONE_CAR_TEXTURE_BUDGET,
  textureBytes,
  type ImageSize,
} from "../../src/lib/render/car-texture-budget";
import { opponentCarSkin } from "../../src/lib/sim/visual-fx";
import { carById } from "../../src/lib/cars/car-registry";
import { isXboxBrowser } from "../../src/lib/browser-support";
import { noteRenderer, resetGpuPageState } from "../../src/lib/render/gpu-health";
import { ktx2WorkerLimit } from "../../src/lib/render/ktx2";
import { hasFile, noteSkip } from "../lib/hosted-files";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failed++;
}

// --- AI liveries on a phone -------------------------------------------------------------------------------------
const f107 = carById("f1-2007");
const codes = ["KIG", "MUS", "NYA", "RUB", "HUY"];
for (let i = 0; i < 400; i++) codes.push(String.fromCharCode(65 + (i % 26), 65 + ((i * 7) % 26), 65 + ((i * 13) % 26)));
const bodyOf = (code: string, light: boolean) => opponentCarSkin("f1-2007", code, null, light)?.modelUrl ?? f107.modelUrl;
const lightBodies = new Set(codes.map((c) => bodyOf(c, true)));
const fullBodies = new Set(codes.map((c) => bodyOf(c, false)));
check("phone: every F1 2007 AI car races the Ferrari body", lightBodies.size === 1 && lightBodies.has(f107.modelUrl), [...lightBodies].join(", "));
const lightSkins = new Set(codes.map((c) => opponentCarSkin("f1-2007", c, null, true)?.id));
check("phone: the AI still wear more than one Ferrari livery", lightSkins.size > 1, [...lightSkins].join(", "));
check("desktop: the AI race every team's body", fullBodies.size === 11, `${fullBodies.size} bodies`);
const gt3Same = codes.every((c) => opponentCarSkin("amg-gt3", c, null, true)?.id === opponentCarSkin("amg-gt3", c, null, false)?.id);
check("a car without team bodies (GT3) picks the same liveries on both", gt3Same);

// --- Xbox Edge & software renderer memory-constrained guards ----------------------------------------------------
const desktopEdgeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0";
check(
  "xbox: isXboxBrowser detects Xbox UA, client hints, and gamepadInputEmulation while rejecting desktop Edge",
  isXboxBrowser({ navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series S) AppleWebKit/537.36 Edg/135.0" } } as unknown as typeof globalThis) &&
    isXboxBrowser({ navigator: { userAgent: desktopEdgeUa, gamepadInputEmulation: "mouse" } } as unknown as typeof globalThis) &&
    isXboxBrowser({ navigator: { userAgent: desktopEdgeUa, userAgentData: { platform: "Xbox" } } } as unknown as typeof globalThis) &&
    !isXboxBrowser({ navigator: { userAgent: desktopEdgeUa } } as unknown as typeof globalThis),
);
check(
  "xbox: ktx2WorkerLimit caps every Basis WASM pool to 1 worker on constrained devices even with 16 cores",
  ktx2WorkerLimit("etc1s", 16, true) === 1 &&
    ktx2WorkerLimit("uastc", 16, true) === 1 &&
    ktx2WorkerLimit("phone", 16, true) === 1 &&
    ktx2WorkerLimit("etc1s", 16, false) === 4,
);
noteRenderer("Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11", null);
check(
  "software: ktx2WorkerLimit caps Basis WASM pool to 1 worker when session renderer is software (WARP)",
  ktx2WorkerLimit("etc1s", 16) === 1 && ktx2WorkerLimit("uastc", 16) === 1,
);
resetGpuPageState();

// --- Image headers ----------------------------------------------------------------------------------------------
const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u24le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const png = bytes([0x89], "PNG", [13, 10, 26, 10], u32be(13), "IHDR", u32be(1500), u32be(700), [8, 6, 0, 0, 0]);
// SOI, an APP0 and a Huffman table (C4, not a frame) before the baseline frame
const jpeg = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 6], "JFIF", [0xff, 0xc4, 0, 4, 0, 0], [0xff, 0xc0, 0, 17, 8, 0x03, 0x00, 0x08, 0x00, 3], new Array(12).fill(0));
const vp8x = bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8X", [10, 0, 0, 0, 0x10, 0, 0, 0], u24le(2047), u24le(1023));
const vp8l = (() => {
  const bits = (2048 - 1) | ((512 - 1) << 14);
  return bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8L", [5, 0, 0, 0, 0x2f], [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255], [0, 0, 0, 0, 0]);
})();
const vp8 = bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8 ", [0, 0, 0, 0], [0, 0, 0, 0x9d, 0x01, 0x2a], [0x00, 0x04, 0x00, 0x02], [0, 0]);
const same = (a: ImageSize | null, w: number, h: number) => a?.width === w && a?.height === h;
check("PNG header", same(imageSize(png), 1500, 700), JSON.stringify(imageSize(png)));
check("JPEG header (skips APP0 and DHT)", same(imageSize(jpeg), 2048, 768), JSON.stringify(imageSize(jpeg)));
check("WebP VP8X header", same(imageSize(vp8x), 2048, 1024), JSON.stringify(imageSize(vp8x)));
check("WebP VP8L header", same(imageSize(vp8l), 2048, 512), JSON.stringify(imageSize(vp8l)));
check("WebP VP8 header", same(imageSize(vp8), 1024, 512), JSON.stringify(imageSize(vp8)));
check("anything else: unknown", imageSize(bytes("GIF89a", new Array(30).fill(0))) === null);

// --- The budget -------------------------------------------------------------------------------------------------
const MiB = 1024 * 1024;
const sum = (s: (ImageSize | null)[]) => s.reduce((t, x) => t + (x ? textureBytes(x) : 0), 0);
const light = [{ width: 1024, height: 1024 }, { width: 512, height: 512 }, null];
check("under the budget: nothing changes", JSON.stringify(planTextureBudget(light, 96 * MiB)) === JSON.stringify(light));
const heavy: (ImageSize | null)[] = [
  { width: 4096, height: 4096 },
  { width: 2048, height: 2048 },
  { width: 2048, height: 1024 },
  null,
  ...new Array(20).fill(0).map(() => ({ width: 1024, height: 1024 })),
];
const fitted = planTextureBudget(heavy, 96 * MiB);
check("over the budget: the total fits", sum(fitted) <= 96 * MiB, `${(sum(heavy) / MiB).toFixed(0)} -> ${(sum(fitted) / MiB).toFixed(0)} MiB`);
const once = planTextureBudget(heavy, sum(heavy) - 1);
check("the largest image goes first", once[0]!.width === 2048 && once[1]!.width === 2048 && once[4]!.width === 1024, JSON.stringify(once.slice(0, 5)));
check("unknown sizes stay unknown", fitted[3] === null);
const floor = planTextureBudget([{ width: 512, height: 512 }, { width: 600, height: 300 }], 1);
check("never below 256 px on the longer side", floor.every((s) => Math.max(s!.width, s!.height) >= 256), JSON.stringify(floor));

// --- Real bodies (hosted files) ---------------------------------------------------------------------------------
function glbImageSizes(file: string): ImageSize[] {
  const buf = readFileSync(file);
  const jsonLength = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLength).toString("utf8"));
  const bin = 20 + jsonLength + 8;
  const used = new Set<number>((json.textures ?? []).map((t: { source?: number }) => t.source));
  return (json.images ?? [])
    .map((im: { bufferView?: number }, i: number) => {
      if (im.bufferView === undefined || !used.has(i)) return null;
      const bv = json.bufferViews[im.bufferView];
      const start = bin + (bv.byteOffset ?? 0);
      return imageSize(new Uint8Array(buf.subarray(start, start + bv.byteLength)));
    })
    .filter((s: ImageSize | null): s is ImageSize => s !== null);
}
const teams = ["ferrari", "bmw-sauber", "honda", "mclaren", "red-bull", "renault", "spyker", "super-aguri", "toro-rosso", "toyota", "williams"];
const f107Files = teams.map((t) => `public/cars/f1-2007/model/f1-2007-${t}.glb`);
if (f107Files.every(hasFile)) {
  for (const [i, file] of f107Files.entries()) {
    const sizes = glbImageSizes(file);
    const plan = planTextureBudget(sizes, PHONE_CAR_TEXTURE_BUDGET);
    check(`F1 2007 ${teams[i]}: fits a phone's budget`, sum(plan) <= PHONE_CAR_TEXTURE_BUDGET, `${(sum(sizes) / MiB).toFixed(0)} -> ${(sum(plan) / MiB).toFixed(0)} MiB, ${sizes.length} images`);
  }
} else noteSkip("F1 2007 bodies against the budget", "public/cars/f1-2007/model");
const gt3 = "public/cars/amg-gt3-evo/model/amg-gt3-evo.glb";
if (hasFile(gt3)) {
  const sizes = glbImageSizes(gt3);
  check("GT3 Evo: under the budget, every texture keeps its size", JSON.stringify(planTextureBudget(sizes, PHONE_CAR_TEXTURE_BUDGET)) === JSON.stringify(sizes), `${(sum(sizes) / MiB).toFixed(0)} MiB`);
} else noteSkip("GT3 Evo against the budget", gt3);

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll phone car memory checks passed");
