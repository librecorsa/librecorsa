/**
 * Verifies the Las Vegas / WebGPU Ultra warm-up and renderer-swap speedups:
 *  - `VirtualMirror.prewarm(hooks, root)` skips re-precompiling the HUD quad when given a sub-tree `root`
 *  - `CarReflectionProbe.trackedRoots()` reports the tracked car roots (and updates on untrack)
 *  - `LibreCorsaSimulator` holds `graphics.quality` on the active session while a renderer swap is wanted/pending so
 *    WebGL never spends ~10 s recompiling High shaders right before swapping to WebGPU Ultra
 *  - `webgpu/post.ts` reuses `chain.scenePass` when `scenePassKey` is unchanged so `build(chain, "sky stage")` never
 *    disposes `scenePass.renderTarget` and never forces a synchronous full-scene recompile in `warm-up: frame`
 *  - `drive-session.ts` scopes `"the probe's map"` precompile to `trackedRoots()`, starts WebGPU physical sky during
 *    asset download, skips the redundant sky warm-up frame when the sky was already ready before `frame`, and gates
 *    WebGL `drawAheadOfLinks` on `warmupStarted` so `startMenuWarmup` doesn't race `showroomGarage.end()`
 *
 *   npx tsx scripts/verify/verify-webgpu-switch-warmup.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { VirtualMirror } from "../../src/lib/render/virtual-mirror";
import { CarReflectionProbe } from "../../src/lib/render/car-reflection-probe";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  // 1. VirtualMirror.prewarm(hooks, root) compiles only `root` and skips the HUD quad
  {
    const scene = new THREE.Scene();
    const car = new THREE.Group();
    car.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    scene.add(car);
    let bound: THREE.RenderTarget | null = null;
    const calls: { root: THREE.Object3D; targetScene: THREE.Object3D | null; target: THREE.RenderTarget | null }[] = [];
    const gpuRenderer = {
      isWebGPURenderer: true,
      depth: true,
      stencil: false,
      toneMapping: THREE.NoToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      getRenderTarget: () => bound,
      setRenderTarget: (t: THREE.RenderTarget | null) => void (bound = t),
      getMRT: () => null,
      setMRT: () => {},
      compileAsync: async (root: THREE.Object3D, _cam: THREE.Camera, targetScene: THREE.Object3D | null = null) => {
        calls.push({ root, targetScene, target: bound });
      },
    };
    const vm = new VirtualMirror(gpuRenderer as unknown as THREE.WebGLRenderer, scene, {
      createComposite: () => new THREE.MeshBasicMaterial(),
    });
    await vm.prewarm(undefined, car);
    check(
      "VirtualMirror.prewarm(root) compiles only the sub-tree root (skips HUD quad)",
      calls.length === 1 && calls[0].root === car && calls[0].targetScene === scene && calls[0].target !== null,
      `${calls.length} call(s)`
    );
    calls.length = 0;
    await vm.prewarm();
    check(
      "VirtualMirror.prewarm() without root compiles both the scene and the HUD quad",
      calls.length === 2 && calls[0].root === scene && calls[1].target === null,
      `${calls.length} call(s)`
    );
    vm.dispose();
  }

  // 2. CarReflectionProbe.trackedRoots() tracks and untracks roots
  {
    const scene = new THREE.Scene();
    const fakeRenderer = {
      extensions: { has: () => false },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      capabilities: { isWebGL2: true },
    } as unknown as THREE.WebGLRenderer;
    const probe = new CarReflectionProbe(fakeRenderer, scene, {
      gpu: {
        createCubeTarget: (size) => new THREE.WebGLCubeRenderTarget(size),
        createPmrem: () => ({ fromCubemap: () => new THREE.WebGLRenderTarget(1, 1), dispose: () => {} }) as unknown as THREE.PMREMGenerator,
      },
    });
    const carRoot = new THREE.Group();
    const fxGroup = new THREE.Group();
    probe.track(carRoot);
    probe.track(fxGroup);
    check("CarReflectionProbe.trackedRoots returns all tracked roots", probe.trackedRoots().length === 2 && probe.trackedRoots().includes(carRoot) && probe.trackedRoots().includes(fxGroup));
    probe.untrack(carRoot);
    check("CarReflectionProbe.trackedRoots reflects untrack", probe.trackedRoots().length === 1 && probe.trackedRoots()[0] === fxGroup);
    probe.dispose();
  }

  // 3. Structural source guards for the simulator, session, and WebGPU post chain
  const root = join(__dirname, "..", "..");
  const sim = readFileSync(join(root, "src/components/LibreCorsaSimulator.tsx"), "utf8");
  check(
    "LibreCorsaSimulator holds quality across pending renderer swaps",
    /holdQualityForSwapRef\.current\s*=\s*\(s,\s*next\)\s*=>[\s\S]*?rendererWanted\(next\.graphics\.quality\)\s*!==\s*\(s\.onWebGPU\s*\?\s*"webgpu"\s*:\s*"webgl"\)/.test(sim) &&
      /session\.applySettings\(settings,\s*\{\s*holdQuality:/.test(sim)
  );

  const session = readFileSync(join(root, "src/lib/drive-session.ts"), "utf8");
  check(
    "drive-session applySettings respects holdQuality without dead ultra string checks",
    /opts\?\.holdQuality\s*&&\s*raw\.graphics\.quality\s*!==\s*prev\.graphics\.quality/.test(session) &&
      !/g\.quality !== "ultra" && pg\.quality !== "ultra"/.test(session)
  );
  check(
    "drive-session scopes 'the probe's map' precompile to trackedRoots()",
    /for\s*\(const root of reflectionProbe\.trackedRoots\(\)\)[\s\S]*?precompileSceneViews\("the probe's map",\s*root\)/.test(session)
  );
  check(
    "drive-session starts physical sky early on WebGPU and skips duplicate sky warm-up frame",
    /if\s*\(\(parallelLinks \|\| prepared\) && !gentle\)/.test(session) &&
      /const skyReadyBeforeFrame = env\.physicalSky\?\.ready === true;/.test(session) &&
      /if\s*\(sky && !skyReadyBeforeFrame\)/.test(session) &&
      /precompileSceneViews\("the sky's environment",\s*sky\.mesh\)/.test(session)
  );
  check(
    "drive-session gates drawAheadOfLinks on warmupStarted (skipping startMenuWarmup)",
    /if\s*\(!scope && !gentle && warmupStarted && !warmupSettled && leverOn\("ahead"\)\)/.test(session)
  );

  const post = readFileSync(join(root, "src/lib/render/webgpu/post.ts"), "utf8");
  check(
    "webgpu/post.ts reuses chain.scenePass when scenePassKey is unchanged",
    /const reuseScenePass = chain\.scenePass !== null && chain\.scenePassKey === nextScenePassKey;/.test(post) &&
      /disposeParts\(chain,\s*reuseScenePass\);/.test(post)
  );

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall webgpu switch & warm-up checks passed");
}

void main();
