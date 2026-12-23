/**
 * High, Medium and Low look the same after an Ultra session as in a page that never had one (src/lib/render/).
 *
 * A switch away from Ultra builds a new session on WebGL in the same page. The WebGPU patches stay registered and the
 * cars' and circuits' materials are kept, so whatever asked "are there WebGPU patches?" for "do we draw on WebGPU?", or
 * held on to a value of the Ultra session, was wrong from then on: the cars stayed clean, and the far fences flickered.
 *
 *   node scripts/verify/run-verify.mjs webgl-after-ultra
 */
import * as THREE from "three";
import { registerCutout, setAlphaToCoverage } from "../../src/lib/render/alpha-coverage";
import { setCarSurfaceQuality, updateCarSurface } from "../../src/lib/render/car-surface";
import { nodeSessionActive, registerNodePatch, setNodeSession } from "../../src/lib/render/node-patches";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failures.push(name);
};

type Shader = { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string };
const renderer = { state: { useProgram() {} }, info: { render: { calls: 0 } } } as unknown as THREE.WebGLRenderer;
/** The material's program as three's WebGL renderer builds it: the uniforms its hooks put in */
function built(material: THREE.Material): Shader {
  const lib = THREE.ShaderLib.physical;
  const shader: Shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
  material.onBeforeCompile(shader as never, renderer);
  return shader;
}

/** A car that ran through gravel for a while, drawn on WebGL: the dirt its paint's draw is given */
function dirtDrawn(material: THREE.MeshPhysicalMaterial): number {
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(4, 1, 2), material);
  body.name = "body";
  root.add(body);
  root.updateMatrixWorld(true);
  for (let i = 0; i < 200; i++) updateCarSurface(root, { surfaces: [4, 4, 4, 4], speedMs: 40 }, 0.1, i * 100);
  const shader = built(material);
  const camera = new THREE.PerspectiveCamera();
  let seen = 0;
  body.onBeforeRender(renderer, new THREE.Scene(), camera, body.geometry, material, null as never);
  seen = (shader.uniforms.uLcGrime?.value as THREE.Vector4 | undefined)?.x ?? NaN;
  body.onAfterRender(renderer, new THREE.Scene(), camera, body.geometry, material, null as never);
  return seen;
}
const paint = (): THREE.MeshPhysicalMaterial => {
  const m = new THREE.MeshPhysicalMaterial({ color: 0xaa2211 });
  m.name = "Livery";
  m.userData.lcPaint = { flake: 0.4, peel: 0.2 };
  return m;
};
/** A circuit's wire fence: thin, cut out by its texture's alpha */
const fence = (): THREE.MeshStandardMaterial => {
  const m = new THREE.MeshStandardMaterial({ alphaTest: 0.5, map: new THREE.Texture() });
  m.name = "fence";
  registerCutout(m, true);
  return m;
};
/** What decides how a far fence is drawn: blended by its coverage, or cut */
const fenceDraw = (m: THREE.MeshStandardMaterial): string => (m.transparent ? "blended" : m.alphaHash ? "hashed" : m.alphaToCoverage ? "coverage" : "cut");

setCarSurfaceQuality("high");

// A page that opens on Medium
setNodeSession(false);
setAlphaToCoverage(false, false);
const before = { dirt: dirtDrawn(paint()), fence: fenceDraw(fence()) };
check("a dirty car's paint is drawn dirty, a far fence blended", before.dirt > 0.2 && before.fence === "blended", `dirt ${before.dirt.toFixed(2)}, ${before.fence}`);

// ... goes to Ultra: the patches register, the session draws on WebGPU. The circuit's materials stay in the page
registerNodePatch("a-patch-of-ultra", () => {});
setNodeSession(true);
setAlphaToCoverage(false, false);
const kept = fence();
check("on Ultra without its temporal resolve the fence is cut (the far blend is WebGL's)", nodeSessionActive() && fenceDraw(kept) === "cut", fenceDraw(kept));

// ... and back to Medium
setNodeSession(false);
setAlphaToCoverage(false, false);
const after = { dirt: dirtDrawn(paint()), fence: fenceDraw(fence()) };
check("after Ultra a dirty car's paint is drawn as dirty as before", Math.abs(after.dirt - before.dirt) < 1e-6, `dirt ${after.dirt.toFixed(2)}`);
check("after Ultra a new circuit's far fences are blended as before", after.fence === before.fence, after.fence);
check("...and those of a circuit kept from Ultra", fenceDraw(kept) === before.fence, fenceDraw(kept));

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll checks passed");
