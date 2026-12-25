/**
 * The live mirrors' glass compiled on WebGL as the cockpit view draws it, so a mirror coming into view mid-drive links
 * no program (a Windows High report: one MeshBasicMaterial program about 6 s after Drive, its key's second flag mask
 * 8389649 -> 8520723, i.e. `useFog` and `opaque` added: the LC26's glass surface, compiled at load on a bare scene).
 *
 * WebGL keys a program on the scene it draws in (fog, lights, their shadows) and on the bound target (the main view
 * draws into the post chain's half-float target: linear output, no tone mapping). The checks:
 *   - WingMirrors' WebGL prewarm compiles the glass with the real scene as its target scene (fog and lights), with the
 *     main view's target bound, and puts the previous target back
 *   - the session hands the mirrors that target on both renderers, and its warm-up's hidden parts (the loading's
 *     draw-ahead, warm-up frame and quality-ladder draws) swap the live glass in on WebGL too
 *
 *   npx tsx scripts/verify/verify-mirror-glass-precompile.ts
 */
import * as THREE from "three";
import { WingMirrors } from "../../src/lib/render/wing-mirrors";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

interface CompileCall {
  root: THREE.Object3D;
  targetScene: THREE.Object3D | null;
  boundTarget: THREE.RenderTarget | null;
}

/** The parts of a WebGLRenderer the mirrors' constructor touches, recording each compile with the target bound then */
function fakeRenderer(parallel: boolean) {
  let bound: THREE.RenderTarget | null = null;
  const calls: CompileCall[] = [];
  const renderer = {
    extensions: { has: (name: string) => parallel && name === "KHR_parallel_shader_compile" },
    getRenderTarget: () => bound,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (bound = t),
    compile: (root: THREE.Object3D, _camera: THREE.Camera, targetScene: THREE.Object3D | null = null) => {
      calls.push({ root, targetScene, boundTarget: bound });
      return new Set<THREE.Material>();
    },
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, calls, bound: () => bound };
}

/** An LC26-like body: two glass meshes with the `mirror_1` / `mirror_2` materials (indexed, as the GLB's are) */
function lc26LikeBody(): THREE.Group {
  const body = new THREE.Group();
  body.name = "LC26_BODY";
  for (const [name, x] of [["mirror_1", 0.6], ["mirror_2", -0.6]] as const) {
    const glass = new THREE.MeshStandardMaterial({ name });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.053), glass);
    mesh.position.set(x, 0.75, 0.44);
    body.add(mesh);
  }
  return body;
}

for (const parallel of [true, false]) {
  const label = parallel ? "parallel compile" : "no parallel compile";
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xffffff, 10, 1000);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.castShadow = true;
  scene.add(sun);
  const body = lc26LikeBody();
  scene.add(body);
  const mainView = new THREE.WebGLRenderTarget(64, 32, { type: THREE.HalfFloatType });
  const canvasTarget = null;
  const fake = fakeRenderer(parallel);
  fake.renderer.setRenderTarget(canvasTarget);
  const mirrors = new WingMirrors(fake.renderer, scene, body, { screenTarget: () => mainView });
  check(`${label}: the LC26-like body has live mirrors`, mirrors.found);

  const surfaces = new Set<THREE.Material>();
  const restore = mirrors.showLiveForWarmUp();
  body.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if ((o as THREE.Mesh).isMesh && m && !m.name.startsWith("mirror_")) surfaces.add(m);
  });
  restore();
  check(`${label}: showLiveForWarmUp swaps the glass surfaces in (and back)`, surfaces.size === 2);

  const glassCompiles = fake.calls.filter((c) => {
    let has = false;
    c.root.traverse((o) => {
      if (surfaces.has((o as THREE.Mesh).material as THREE.Material)) has = true;
    });
    return has;
  });
  check(`${label}: the glass is compiled once at construction`, glassCompiles.length === 1, `${glassCompiles.length} compile(s)`);
  const g = glassCompiles[0];
  check(`${label}: ... lit and fogged by the scene it draws in (fog, lights, shadows in its key)`, g?.targetScene === scene);
  check(`${label}: ... into the main view's target (its output, no tone mapping)`, g?.boundTarget === mainView);
  check(`${label}: the previous target is bound again after it`, fake.bound() === canvasTarget);
  const rearView = fake.calls.filter((c) => c.root === scene);
  check(
    `${label}: the rear view's own compile ${parallel ? "runs into the mirrors' target" : "is left to the session (sliced compile)"}`,
    parallel ? rearView.length === 1 && rearView[0].boundTarget !== null && rearView[0].boundTarget !== mainView : rearView.length === 0
  );
  mirrors.dispose();

  // While the session's loading still has the whole scene to compile (after its material patches), the rear view's
  // programs are left to it: the glass is compiled all the same, as the main view draws it
  const during = fakeRenderer(parallel);
  const loading = new WingMirrors(during.renderer, scene, lc26LikeBody(), { screenTarget: () => mainView, sceneCompileToCome: true });
  check(`${label}, the loading's compile to come: the rear view's programs are left to it`, !during.calls.some((c) => c.root === scene), `${during.calls.length} compile(s)`);
  check(
    `${label}, the loading's compile to come: the glass is still compiled for the main view`,
    during.calls.length === 1 && during.calls[0].targetScene === scene && during.calls[0].boundTarget === mainView
  );
  loading.dispose();
}

// WebGPU: VirtualMirror.prewarm covers the identical half-float off-screen target format once lights/patches/sky are
// ready, so WingMirrors.prewarm must NOT compile `scene` into its own RT; it compiles only the mirror glass proxy
// lit and fogged by `scene`.
async function verifyWebgpu(): Promise<void> {
  const scene = new THREE.Scene();
  const body = lc26LikeBody();
  scene.add(body);
  const mainView = new THREE.RenderTarget(64, 32, { type: THREE.HalfFloatType });
  let bound: THREE.RenderTarget | null = null;
  const asyncCalls: CompileCall[] = [];
  const gpuRenderer = {
    isWebGPURenderer: true,
    depth: true,
    stencil: false,
    getRenderTarget: () => bound,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (bound = t),
    getMRT: () => null,
    setMRT: () => {},
    compileAsync: async (root: THREE.Object3D, _camera: THREE.Camera, targetScene: THREE.Object3D | null = null) => {
      asyncCalls.push({ root, targetScene, boundTarget: bound });
    },
  };
  const mirrors = new WingMirrors(gpuRenderer as unknown as THREE.WebGLRenderer, scene, body, { screenTarget: () => mainView });
  // Drain the microtask queue used by compile-queue's async job wrapper
  await new Promise((r) => setTimeout(r, 10));
  check("webgpu: WingMirrors skips redundant full-scene rear-view precompile", !asyncCalls.some((c) => c.root === scene), `${asyncCalls.length} compileAsync call(s)`);
  check("webgpu: WingMirrors precompiles only the mirror glass proxy", asyncCalls.length === 1 && asyncCalls[0].root !== scene, `${asyncCalls.length} compileAsync call(s)`);
  check("webgpu: ... lit and fogged by the real scene into the main view target", asyncCalls[0]?.targetScene === scene && asyncCalls[0]?.boundTarget === mainView);
  mirrors.dispose();
}

void verifyWebgpu().then(() => {
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall mirror glass precompile checks passed");
});
