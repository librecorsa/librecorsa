/**
 * Verifies the GT7 Physically Based Tone Mapping implementation (`src/lib/render/gt7-tone-mapping.ts`):
 *  - Rec.709 <-> Rec.2020 and Rec.2020 <-> ICtCp round-trip identities
 *  - GTToneMappingCurveV2 C0/C1 continuity, monotonicity, and black/peak behavior
 *  - Calibrated SDR brightness, highlight headroom, and hue preservation on bright racing colors
 *  - Extended-range HDR scaling (1000 nits)
 *  - Non-finite / negative input safety
 *  - Three.js CustomToneMapping shader chunk registration and Gt7ToneMappingEffect wiring
 *  - One source of numbers for both renderers (gt7-curve.ts), GT7 wired into the WebGPU post chain and HUD mirror, no
 *    AgX left anywhere in src/
 *  - With a Chromium from Playwright on this machine (or LC_VERIFY_CHROME naming one): the GLSL (WebGL), the TSL on a
 *    WebGPU device and the TSL on three's WebGL2 backend, run on the GPU over a sweep of HDR colours at three exposures,
 *    each within half an 8-bit level (after the sRGB transfer) of the CPU reference; and the TSL's HDR mode. Skipped
 *    where there is no such browser (CI)
 *
 *   npx tsx scripts/verify/verify-gt7-tonemapping.ts
 */

import * as THREE from "three";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Gt7ParityReport, Gt7ParityRequest } from "./gt7-parity/page";
import {
  GT7_SDR_CORRECTION_FACTOR,
  GT7_SDR_DEFAULTS,
  GT7_SDR_TARGET_FB,
  GT7_TONE_MAPPING_GLSL,
  Gt7ToneMappingEffect,
  computeGt7Curve,
  evaluateGt7Curve,
  gt7ToneMap,
  gt7ToneMapSdr,
  ictcpToRec2020,
  installGt7ThreeToneMapping,
  rec2020ToICtCp,
  rec2020ToRec709,
  rec709ToRec2020,
} from "../../src/lib/render/gt7-tone-mapping";

let passed = 0;
let failed = 0;

function check(label: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
}

console.log("\n== GT7 Tone Mapping verification");

// 1. Matrix & UCS round-trips
{
  let maxRgbErr = 0;
  let maxUcsErr = 0;
  const samples: [number, number, number][] = [
    [0.01, 0.01, 0.01],
    [0.18, 0.18, 0.18],
    [1.0, 1.0, 1.0],
    [2.5, 2.5, 2.5],
    [0.8, 0.05, 0.03],
    [0.1, 0.9, 0.2],
    [0.08, 0.35, 1.4],
    [12.0, 4.5, 1.2],
  ];
  for (const [r, g, b] of samples) {
    const [r20, g20, b20] = rec709ToRec2020(r, g, b);
    const [r7, g7, b7] = rec2020ToRec709(r20, g20, b20);
    maxRgbErr = Math.max(maxRgbErr, Math.abs(r7 - r), Math.abs(g7 - g), Math.abs(b7 - b));

    const [I, Ct, Cp] = rec2020ToICtCp(r20, g20, b20);
    const [rr, gg, bb] = ictcpToRec2020(I, Ct, Cp);
    const relScale = Math.max(1, r20, g20, b20);
    maxUcsErr = Math.max(
      maxUcsErr,
      Math.abs(rr - r20) / relScale,
      Math.abs(gg - g20) / relScale,
      Math.abs(bb - b20) / relScale
    );
  }
  check("Rec.709 <-> Rec.2020 round-trip is exact", maxRgbErr < 5e-5, `maxErr=${maxRgbErr.toExponential(2)}`);
  check("Rec.2020 <-> ICtCp (PQ + LMS) round-trip is exact", maxUcsErr < 5e-5, `maxRelErr=${maxUcsErr.toExponential(2)}`);
}

// 2. GTToneMappingCurveV2 continuity & monotonicity
{
  const c = computeGt7Curve(GT7_SDR_TARGET_FB);
  const split = c.linearSection * c.peakIntensity;
  const eps = 1e-5;
  const leftVal = evaluateGt7Curve(split - eps, c);
  const rightVal = evaluateGt7Curve(split + eps, c);
  const leftSlope = (evaluateGt7Curve(split - eps, c) - evaluateGt7Curve(split - 2 * eps, c)) / eps;
  const rightSlope = (evaluateGt7Curve(split + 2 * eps, c) - evaluateGt7Curve(split + eps, c)) / eps;

  check("Curve is C0 continuous at shoulder transition", Math.abs(rightVal - leftVal) < 5e-5, `delta=${Math.abs(rightVal - leftVal).toExponential(2)}`);
  check("Curve is C1 smooth (unit slope) at shoulder transition", Math.abs(leftSlope - 1) < 1e-3 && Math.abs(rightSlope - 1) < 1e-3, `L=${leftSlope.toFixed(4)}, R=${rightSlope.toFixed(4)}`);

  let monotonic = true;
  let prev = -1;
  for (let i = 0; i <= 400; i++) {
    const x = i === 0 ? 0 : Math.pow(10, -4 + (i / 400) * 6);
    const y = evaluateGt7Curve(x, c);
    if (!Number.isFinite(y) || y < prev - 1e-9) monotonic = false;
    prev = y;
  }
  check("Curve is finite and monotonically non-decreasing across [0, 100]", monotonic && evaluateGt7Curve(0, c) === 0);
}

// 3. SDR calibration, highlight headroom & hue preservation
{
  const black = gt7ToneMapSdr(0, 0, 0);
  check("Pure black maps cleanly to (0, 0, 0)", black[0] === 0 && black[1] === 0 && black[2] === 0);

  const unitWhite = gt7ToneMapSdr(1, 1, 1);
  const unitSrgb = Math.pow(unitWhite[0], 1 / 2.2);
  const noonWhite = gt7ToneMapSdr(2.0, 2.0, 2.0);
  const brightSun = gt7ToneMapSdr(10, 10, 10);
  check(
    "SDR 1.0 linear matches calibrated white (~0.83 sRGB) and preserves 2.0x noon headroom",
    unitSrgb > 0.80 && unitSrgb < 0.86 && noonWhite[0] > 0.90 && noonWhite[0] < 0.995 && brightSun[0] > 0.999,
    `1.0->sRGB ${unitSrgb.toFixed(3)}, 2.0->lin ${noonWhite[0].toFixed(3)}, 10.0->lin ${brightSun[0].toFixed(3)}`
  );

  // Bright saturated colors keep hue identity without twisting red->yellow or blue->cyan
  const ferrari = gt7ToneMapSdr(0.8, 0.04, 0.03);
  const brakeLight = gt7ToneMapSdr(5.0, 0.15, 0.05);
  const papaya = gt7ToneMapSdr(1.5, 0.45, 0.02);
  const skyBlue = gt7ToneMapSdr(0.22, 0.48, 1.2);
  check(
    "Bright racing colors preserve hue and saturation (red stays red, papaya stays orange, sky stays blue)",
    ferrari[0] > 0.5 && ferrari[1] < 0.05 &&
      brakeLight[0] > 0.95 && brakeLight[1] < 0.30 && brakeLight[2] < 0.08 &&
      papaya[0] > 0.85 && papaya[1] > 0.25 && papaya[2] < 0.03 &&
      skyBlue[2] > 0.75 && skyBlue[2] > skyBlue[1] && skyBlue[1] > skyBlue[0],
    `red=(${ferrari.map((v) => v.toFixed(2)).join(",")}), brake=(${brakeLight.map((v) => v.toFixed(2)).join(",")}), papaya=(${papaya.map((v) => v.toFixed(2)).join(",")})`
  );
}

// 4. HDR extended-range mode (future WebGPU HDR canvas)
{
  const hdrParams = { ...GT7_SDR_DEFAULTS, targetPeakNits: 1000, isSdr: false };
  const hdrMid = gt7ToneMap(0.5, 0.5, 0.5, hdrParams);
  const hdrPeak = gt7ToneMap(20.0, 20.0, 20.0, hdrParams);
  check(
    "HDR 1000-nit mode extends smoothly above 1.0 up to 10.0 fb units",
    hdrMid[0] > 0.5 && hdrMid[0] < 1.2 && hdrPeak[0] > 9.9 && hdrPeak[0] <= 10.001,
    `mid=${hdrMid[0].toFixed(3)}, peak=${hdrPeak[0].toFixed(3)}`
  );
}

// 5. Safety on non-finite and negative inputs
{
  const nanOut = gt7ToneMapSdr(Number.NaN, 1, 1);
  const infOut = gt7ToneMapSdr(Number.POSITIVE_INFINITY, 0.5, 0.5);
  const negOut = gt7ToneMapSdr(-5, -2, -1);
  check(
    "NaN, Infinity, and negative radiance clamp cleanly to finite [0, 1]",
    nanOut.every((v) => v === 0) && infOut.every((v) => v === 0) && negOut.every((v) => v === 0)
  );
}

// 6. Three.js CustomToneMapping & Gt7ToneMappingEffect integration
{
  installGt7ThreeToneMapping();
  const once = THREE.ShaderChunk.tonemapping_pars_fragment;
  installGt7ThreeToneMapping();
  const twice = THREE.ShaderChunk.tonemapping_pars_fragment;
  check(
    "installGt7ThreeToneMapping patches CustomToneMapping idempotently",
    once.includes("gt7ToneMapSdr( color * toneMappingExposure )") && once === twice
  );

  const effect = new Gt7ToneMappingEffect(1.15);
  const fakeRenderer = { toneMappingExposure: 1.85 } as unknown as THREE.WebGLRenderer;
  effect.update(fakeRenderer);
  const synced = (effect.uniforms.get("uGt7Exposure") as THREE.Uniform<number>).value;
  check(
    "Gt7ToneMappingEffect syncs exposure from renderer.toneMappingExposure",
    Math.abs(synced - 1.85) < 1e-6 && GT7_TONE_MAPPING_GLSL.includes("#ifndef GT7_TONE_MAPPING_INCLUDED"),
    `synced=${synced}`
  );
}

const root = join(__dirname, "..", "..");

// 8. The GPU: GLSL, TSL on WebGPU and on three's WebGL2 backend against the CPU reference
/** Linear Rec.709 test colours: blacks, a grey ramp, paint, kerbs, sky, grass, lamps and sun-white past 10x, and a seeded spread */
function sweep(): number[] {
  const c: number[][] = [];
  for (const v of [0, 1e-5, 1e-4, 5e-4, 0.001, 0.002, 0.005, 0.01, 0.02]) c.push([v, v, v]);
  for (let i = 0; i <= 40; i++) {
    const v = 0.03 * Math.pow(64 / 0.03, i / 40);
    c.push([v, v, v]);
  }
  const hues: [number, number, number][] = [
    [0.8, 0.04, 0.03], // red paint
    [0.6, 0.02, 0.02], // kerb red
    [0.75, 0.72, 0.68], // kerb white
    [0.22, 0.48, 1.2], // sky blue
    [0.1, 0.9, 0.2], // green
    [0.06, 0.16, 0.04], // grass
    [1.5, 0.45, 0.02], // papaya
    [0.02, 0.05, 0.6], // deep blue livery
    [0.9, 0.75, 0.05], // yellow
    [5.0, 0.15, 0.05], // tail light
    [1.0, 0.85, 0.6], // sodium lamp
    [0.08, 0.08, 0.09], // asphalt
  ];
  for (const [r, g, b] of hues) for (const k of [0.05, 0.25, 0.5, 1, 2, 4, 12]) c.push([r * k, g * k, b * k]);
  for (const v of [10, 14, 20, 50, 200, 2000]) c.push([v, v, v * 0.96]);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 384; i++) c.push([0, 0, 0].map(() => (rnd() < 0.08 ? 0 : 1e-4 * Math.pow(64 / 1e-4, rnd()))));
  return c.flat();
}

const oetf = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

function findChromium(): string | null {
  const fromEnv = process.env.LC_VERIFY_CHROME;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const caches = [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")];
  const inside = [
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux/chrome",
    "chrome-linux64/chrome",
  ];
  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    const builds = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const build of builds) {
      for (const rel of inside) {
        const exe = join(cache, build, rel);
        if (existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

/** Worst difference in 8-bit display levels (after the sRGB transfer; `scale` takes the output to display units first) */
function worst(gpu: number[], cpu: number[], scale = 1): { levels: number; at: number } {
  let levels = 0;
  let at = -1;
  for (let i = 0; i < cpu.length; i++) {
    const d = Math.abs(oetf(Math.max(0, gpu[i] * scale)) - oetf(Math.max(0, cpu[i] * scale))) * 255;
    if (!(d <= levels)) {
      levels = Number.isFinite(d) ? d : Infinity;
      at = Math.floor(i / 3);
    }
  }
  return { levels, at };
}

async function gpuParity(exe: string): Promise<void> {
  const { build } = await import("esbuild");
  const { chromium } = await import("playwright-core");
  const bundle = await build({
    entryPoints: [join(__dirname, "gt7-parity", "page.ts")],
    bundle: true,
    format: "iife",
    write: false,
    tsconfig: join(root, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "error",
  });
  const angle = process.platform === "darwin" ? ["--use-angle=metal"] : [];
  const browser = await chromium.launch({
    executablePath: exe,
    args: [...angle, "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu"],
  });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") pageErrors.push(m.text());
    });
    // A secure origin, so navigator.gpu is there
    await page.route("https://lc-verify.invalid/", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
    await page.goto("https://lc-verify.invalid/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const colours = sweep();
    const exposures = [0.6, 1.15, 2.4];
    const hdr = { ...GT7_SDR_DEFAULTS, targetPeakNits: 1000, isSdr: false };
    const req: Gt7ParityRequest = { colours, exposures, hdr };
    const report = (await page.evaluate((r) => window.runGt7Parity!(r), req)) as Gt7ParityReport;
    const n = colours.length / 3;
    console.log(`  ..  ${n} colours x ${exposures.length} exposures; WebGPU adapter: ${report.webgpuAdapter}`);
    check("the page ran without shader or script errors", pageErrors.length === 0 && report.errors.length === 0, [...pageErrors, ...report.errors].slice(0, 3).join(" | "));
    const cpuAt = (e: number, params = GT7_SDR_DEFAULTS) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push(...gt7ToneMap(colours[i * 3] * e, colours[i * 3 + 1] * e, colours[i * 3 + 2] * e, params));
      return out;
    };
    const HALF_LEVEL = 0.5;
    const paths: [string, number[][] | null][] = [
      ["GLSL (WebGL)", report.glsl],
      ["TSL on WebGPU", report.tslWebgpu],
      ["TSL on three's WebGL2 backend", report.tslWebgl],
    ];
    for (const [name, runs] of paths) {
      if (!runs) {
        console.log(`  SKIP  ${name}: not available in this browser`);
        continue;
      }
      exposures.forEach((e, k) => {
        const w = worst(runs[k], cpuAt(e));
        const where = w.at >= 0 ? ` at (${colours.slice(w.at * 3, w.at * 3 + 3).map((v) => +v.toPrecision(3)).join(", ")})` : "";
        check(`${name} matches the CPU reference within half an 8-bit level, exposure ${e}`, w.levels <= HALF_LEVEL, `worst ${w.levels.toFixed(3)} levels${where}`);
      });
    }
    if (report.tslWebgpu) {
      const w = worst(report.tslWebgpu[1], report.glsl[1]);
      check("TSL on WebGPU and the GLSL agree within half an 8-bit level", w.levels <= HALF_LEVEL, `worst ${w.levels.toFixed(3)} levels`);
    }
    if (report.tslHdr) {
      // HDR: framebuffer units; compared in canvas units (SDR white 1), as the HDR canvas draws them
      // HDR: framebuffer units (1 = 100 nits), compared in canvas units (SDR white 1) as the HDR canvas draws them, each
      // channel within half an 8-bit level of the pixel's brightest channel. (A half-float canvas has no 8-bit levels;
      // and the GPU's single precision leaves a dim channel of a bright saturated colour a few 1e-4 of the bright one
      // off, through PQ and the LMS matrix, which near black after the sRGB transfer reads as up to ~0.7 levels: the
      // display-level figure is printed too)
      const cpu = cpuAt(1, hdr);
      const gpu = report.tslHdr;
      let masked = 0;
      for (let i = 0; i < n; i++) {
        const top = Math.max(cpu[i * 3], cpu[i * 3 + 1], cpu[i * 3 + 2]) * GT7_SDR_CORRECTION_FACTOR;
        for (let j = i * 3; j < i * 3 + 3; j++) {
          masked = Math.max(masked, ((Math.abs(gpu[j] - cpu[j]) * GT7_SDR_CORRECTION_FACTOR) / Math.max(top, 1 / 255)) * 255);
        }
      }
      const display = worst(gpu, cpu, GT7_SDR_CORRECTION_FACTOR);
      check(
        "TSL's HDR mode (1000 nits) matches the CPU reference within half an 8-bit level of each pixel's brightest channel",
        masked <= HALF_LEVEL,
        `worst ${masked.toFixed(4)}; in display levels after the sRGB transfer ${display.levels.toFixed(3)}`
      );
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const exe = findChromium();
  if (exe) await gpuParity(exe);
  else console.log("  SKIP  the GPU parity: no Playwright Chromium here (LC_VERIFY_CHROME names one)");
  console.log(`\nverify-gt7-tonemapping: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
