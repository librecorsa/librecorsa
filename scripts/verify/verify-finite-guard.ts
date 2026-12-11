/**
 * The NaN and infinity guards (src/lib/render/finite-guard.ts, issue #244): a non-finite texel the reflection probe
 * films, or a non-finite pixel of the scene, must never black out the cars or spread into blocks over the screen.
 *
 * - The guards' GLSL tests the exponent bits (which a driver's fast maths can't fold away), and replaces by a select.
 * - Their edits land exactly once on the installed three.js PMREM copy shader and postprocessing's bloom luminance
 *   shader, and the reflection probe, the sky's environment bake and the bloom are built with them.
 * - The bump normals the probe films fall back to the plain normal below a normal-float length.
 * - With a Chromium from Playwright on this machine (or LC_VERIFY_CHROME pointing at one): a headless render with a NaN
 *   and then an infinite texel injected, once where only the probe films it and once in the main view, against a
 *   clean reference picture. The guarded pictures must match it; the controls (three's own prefilter, a bloom without
 *   the guard) must not, or the injection proved nothing. Skipped where there is no such browser (CI).
 *
 *   npx tsx scripts/verify/verify-finite-guard.ts
 */
import * as THREE from 'three';
import { BloomEffect } from 'postprocessing';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  BLOOM_INPUT_PATCHES,
  FINITE_GUARD_GLSL,
  guardBloomInput,
  guardPmremSource,
  PMREM_COPY_PATCHES,
} from '../../src/lib/render/finite-guard';
import { CarReflectionProbe } from '../../src/lib/render/car-reflection-probe';
import type { FiniteGuardReport } from './finite-guard/page';

let passed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ''}`);
}
const count = (source: string, anchor: string) => source.split(anchor).length - 1;
const root = join(__dirname, '..', '..');

// A patch whose anchor went missing only warns at run time (shader-patch.ts): here it fails
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  warnings.push(args.map(String).join(' '));
};

// --- The test itself ---------------------------------------------------------------------------------------------
check('guard tests the exponent bits (NaN and +-Inf in one compare)', FINITE_GUARD_GLSL.includes('floatBitsToUint( c ) & 0x7f800000u'));
check('guard does not rely on isnan / isinf or x != x', !/isnan|isinf|!=/.test(FINITE_GUARD_GLSL));
check('guard replaces by a select, not a multiply (NaN times 0 is NaN)', /\?\s*vec3\( 0\.0 \)\s*:\s*c;/.test(FINITE_GUARD_GLSL) && /\?\s*vec4\( 0\.0 \)\s*:\s*c;/.test(FINITE_GUARD_GLSL));

// --- three's PMREM copy (fromCubemap's first draw) -------------------------------------------------------------------
// The generator only needs a renderer to compile with; the shader source is all that is checked here
const stubRenderer = { compile: () => {} } as unknown as THREE.WebGLRenderer;
const copyMaterial = (pmrem: THREE.PMREMGenerator) =>
  (pmrem as unknown as { _cubemapMaterial: THREE.ShaderMaterial | null })._cubemapMaterial;
const stock = new THREE.PMREMGenerator(stubRenderer);
stock.compileCubemapShader();
const stockCopy = copyMaterial(stock)?.fragmentShader ?? '';
check('three still has a cube copy material to guard', stockCopy.length > 0);
for (const [anchor] of PMREM_COPY_PATCHES) {
  check(`PMREM copy anchor once: ${anchor.slice(0, 56)}`, count(stockCopy, anchor) === 1);
}
const guarded = new THREE.PMREMGenerator(stubRenderer);
guardPmremSource(guarded);
const guardedCopy = copyMaterial(guarded)?.fragmentShader ?? '';
check('PMREM copy writes the filmed texel through lcFinite', guardedCopy.includes('lcFinite( textureCube( envMap') && guardedCopy.includes(FINITE_GUARD_GLSL));
check('PMREM copy material recompiles with the guard', (copyMaterial(guarded)?.version ?? 0) > (copyMaterial(stock)?.version ?? 0));
stock.dispose();
guarded.dispose();

// The reflection probe builds its prefilter with the guard
const probe = new CarReflectionProbe(stubRenderer, new THREE.Scene(), { mobile: false });
const probePmrem = (probe as unknown as { pmrem: THREE.PMREMGenerator }).pmrem;
check('reflection probe prefilters through the guarded copy', (copyMaterial(probePmrem)?.fragmentShader ?? '').includes('lcFinite( textureCube('));

// --- postprocessing's bloom ---------------------------------------------------------------------------------------
const stockBloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: 0.1, intensity: 0.4, radius: 0.7, levels: 5 });
const stockLuminance = stockBloom.luminanceMaterial.fragmentShader;
for (const [anchor] of BLOOM_INPUT_PATCHES) {
  check(`bloom luminance anchor once: ${anchor.slice(0, 56)}`, count(stockLuminance, anchor) === 1);
}
const bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: 0.1, intensity: 0.4, radius: 0.7, levels: 5 });
guardBloomInput(bloom);
// Its settings set defines afterwards; the source must keep the guard
bloom.luminanceMaterial.colorOutput = true;
bloom.luminanceMaterial.threshold = 1.2;
check('bloom reads the scene through lcFinite', bloom.luminanceMaterial.fragmentShader.includes('vec4 texel=lcFinite(texture2D(inputBuffer,vUv));'));
stockBloom.dispose();
bloom.dispose();

check('no shader patch was skipped', warnings.length === 0, warnings.join(' | '));
console.warn = warn;

// --- The headless render ----------------------------------------------------------------------------------------------
function findChromium(): string | null {
  const fromEnv = process.env.LC_VERIFY_CHROME;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const caches = [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')];
  const inside = [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-linux/chrome',
    'chrome-linux64/chrome',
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

async function renderCheck(exe: string): Promise<void> {
  const { build } = await import('esbuild');
  const { chromium } = await import('playwright-core');
  const bundle = await build({
    entryPoints: [join(__dirname, 'finite-guard', 'page.ts')],
    bundle: true,
    format: 'iife',
    write: false,
    tsconfig: join(root, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });
  const angle = process.platform === 'darwin' ? ['--use-angle=metal'] : [];
  const browser = await chromium.launch({ executablePath: exe, args: [...angle, '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text());
    });
    await page.setContent('<!doctype html><body style="margin:0"></body>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const report = (await page.evaluate(() => window.runFiniteGuard!())) as FiniteGuardReport;
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    });
    console.log(`  ..  rendered on ${gpu}`);
    check('page ran without shader or script errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    const [r, g, b] = report.carCentre;
    check('reference car is lit by the probe (not black)', Math.max(r, g, b) > 40, `centre ${report.carCentre.join(',')}`);
    // The box's own pixels may differ (an infinite pixel draws white); nothing beyond them may
    const boxSlack = 64;
    for (const kind of ['nan', 'inf']) {
      const filmed = report.filmed[kind];
      check(`${kind}: the injected box put ${kind === 'nan' ? 'NaN' : 'infinite'} texels in the probe's cube`, (kind === 'nan' ? filmed.nan : filmed.inf) > 100,
        `${filmed.nan} NaN, ${filmed.inf} Inf`);
      const probeControl = report.changed[`probe-${kind}-control`];
      check(`${kind}: control, three's own prefilter of that cube blacks the car out`, probeControl > report.pixels * 0.05, `${probeControl} px changed`);
      const probeGuarded = report.changed[`probe-${kind}`];
      check(`${kind}: through the guarded probe the car matches the reference`, probeGuarded <= 4, `${probeGuarded} px changed`);
      const bloomControl = report.changed[`bloom-${kind}-control`];
      check(`${kind}: control, an unguarded bloom spreads the bad pixel over the screen`, bloomControl > boxSlack * 8, `${bloomControl} px changed`);
      const bloomGuarded = report.changed[`bloom-${kind}`];
      check(`${kind}: through the guarded bloom the bad pixel stays its own size`, bloomGuarded <= boxSlack, `${bloomGuarded} px changed`);
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const exe = findChromium();
  if (exe) await renderCheck(exe);
  else console.log('SKIP  the headless render: no Playwright Chromium here (LC_VERIFY_CHROME names one)');
  console.log(`\nverify-finite-guard: ${passed} checks passed`);
}

main().catch((e: unknown) => {
  console.error(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
