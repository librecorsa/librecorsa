/**
 * The PMREM's GGX loop kept a loop on Direct3D (src/lib/render/pmrem-loops.ts): three's GGX convolution loops to a
 * constant, which Microsoft's shader compiler (ANGLE's Direct3D 11 backend: Chrome and Edge on Windows) unrolls.
 *
 * - The patch's anchors land exactly once on the installed three.js GGX shader, and the uniform holds its sample count.
 * - The sky's environment bake and the reflection probe build their generators with it (WebGL only).
 * - With a Chromium from Playwright on this machine (or LC_VERIFY_CHROME pointing at one): a cube prefiltered by three's
 *   own generator and by the patched one lights metal spheres of four roughnesses the same. Skipped where there is no
 *   such browser (CI).
 *
 *   npx tsx scripts/verify/verify-pmrem-loops.ts
 */
import * as THREE from 'three';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ggxSampleCount, loopGgxMaterial, loopPmremGgx, PMREM_GGX_LOOP_PATCHES } from '../../src/lib/render/pmrem-loops';
import type { PmremLoopsReport } from './pmrem-loops/page';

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
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  warnings.push(args.map(String).join(' '));
};

// --- The installed three's GGX shader (private: its template read from the source, then made the way three makes it)
const pmremSource = readFileSync(require.resolve('three/src/extras/PMREMGenerator.js'), 'utf8');
const ggxBody = /function _getGGXMaterial\(\) \{[\s\S]*?\/\* glsl \*\/`([\s\S]*?)` \);/.exec(pmremSource)?.[1] ?? '';
const samplesConst = Number(/const GGX_SAMPLES = (\d+);/.exec(pmremSource)?.[1] ?? NaN);
check('three still has its GGX convolution material', ggxBody.length > 0 && Number.isFinite(samplesConst), `GGX_SAMPLES ${samplesConst}`);
const ggxShader = ggxBody.replace('${ GGX_SAMPLES }', String(samplesConst));
for (const [anchor] of PMREM_GGX_LOOP_PATCHES) {
  check(`GGX anchor once: ${anchor.slice(0, 60)}`, count(ggxShader, anchor) === 1);
}
check('the sample count is read from the shader', ggxSampleCount(ggxShader) === samplesConst);
const material = new THREE.ShaderMaterial({ uniforms: { envMap: { value: null }, roughness: { value: 0 }, lodBias: { value: 0 } }, fragmentShader: ggxShader });
const versionBefore = material.version;
check('the GGX material is patched', loopGgxMaterial(material));
check('it loops to the uniform', material.fragmentShader.includes('for ( uint i = 0u; i < uint( lcGgxSamples ); i ++ ) {') && !material.fragmentShader.includes('i < GGX_SAMPLES;'));
check('the uniform holds three\'s sample count', material.uniforms.lcGgxSamples?.value === samplesConst);
check('the samples\' sequence is three\'s (hammersley over GGX_SAMPLES)', material.fragmentShader.includes('hammersley( i, GGX_SAMPLES )'));
check('the material recompiles', material.version > versionBefore);

// A generator patched before its first prefilter: three's own assignment of the material goes through the patch
const stubRenderer = { compile: () => {} } as unknown as THREE.WebGLRenderer;
const pmrem = new THREE.PMREMGenerator(stubRenderer);
loopPmremGgx(pmrem);
const fresh = new THREE.ShaderMaterial({ uniforms: { envMap: { value: null }, roughness: { value: 0 }, lodBias: { value: 0 } }, fragmentShader: ggxShader });
(pmrem as unknown as { _ggxMaterial: THREE.ShaderMaterial | null })._ggxMaterial = fresh;
check('a GGX material three stores later is patched as it lands', fresh.fragmentShader.includes('uint( lcGgxSamples )'));
pmrem.dispose();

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
    entryPoints: [join(__dirname, 'pmrem-loops', 'page.ts')],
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
    const report = (await page.evaluate(() => window.runPmremLoops!())) as PmremLoopsReport;
    check('page ran without shader or script errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    check('the patched generator\'s GGX shader loops to the uniform', report.patchedSource);
    check('the spheres are lit by the map', report.peak > 60, `peak ${report.peak}`);
    check('the patched prefilter lights them as three\'s own does', report.changed === 0, `${report.changed} of ${report.pixels} px over 2/255, largest ${report.maxDiff}`);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const exe = findChromium();
  if (exe) await renderCheck(exe);
  else console.log('SKIP  the headless render: no Playwright Chromium here (LC_VERIFY_CHROME names one)');
  console.log(`\nverify-pmrem-loops: ${passed} checks passed`);
}

main().catch((e: unknown) => {
  console.error(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
