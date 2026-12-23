/**
 * High, Medium and Low look the same after an Ultra session as in a page that never had one, and a session takes nothing
 * of the circuit before it (src/lib/render/).
 *
 * A switch away from Ultra builds a new session on WebGL in the same page. The WebGPU patches stay registered and the
 * cars' and circuits' materials are kept, so whatever asked "are there WebGPU patches?" for "do we draw on WebGPU?", or
 * held on to a value of the Ultra session, was wrong from then on: the cars stayed clean, and the far fences flickered.
 * The same goes for the grid of covered places (probe-grid.ts): a car model's materials are kept too, and read the first
 * circuit's tunnels on every circuit after it.
 *
 *   node scripts/verify/run-verify.mjs webgl-after-ultra
 */
import * as THREE from "three";
import { registerCutout, setAlphaToCoverage } from "../../src/lib/render/alpha-coverage";
import { registerFinishLobe, setCarSurfaceQuality, updateCarSurface } from "../../src/lib/render/car-surface";
import { nodeSessionActive, registerNodePatch, setNodeSession } from "../../src/lib/render/node-patches";
import { placeholderMaterial } from "../../src/lib/render/placeholder-material";
import { installProbeGrid, setProbeGrid } from "../../src/lib/render/probe-grid";
import { ProbeGrid } from "../../src/lib/render/probe-grid-host";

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

const boxOfMedium = placeholderMaterial();

// ... goes to Ultra: the patches register, the session draws on WebGPU. The circuit's materials stay in the page
registerNodePatch("a-patch-of-ultra", () => {});
setNodeSession(true);
setAlphaToCoverage(false, false);
const kept = fence();
check("on Ultra without its temporal resolve the fence is cut (the far blend is WebGL's)", nodeSessionActive() && fenceDraw(kept) === "cut", fenceDraw(kept));

check("a car's stand-in is made again for Ultra's patches", placeholderMaterial() !== boxOfMedium && placeholderMaterial() === placeholderMaterial());

// ... and back to Medium
setNodeSession(false);
setAlphaToCoverage(false, false);
const after = { dirt: dirtDrawn(paint()), fence: fenceDraw(fence()) };
check("after Ultra a dirty car's paint is drawn as dirty as before", Math.abs(after.dirt - before.dirt) < 1e-6, `dirt ${after.dirt.toFixed(2)}`);
check("after Ultra a new circuit's far fences are blended as before", after.fence === before.fence, after.fence);
check("...and those of a circuit kept from Ultra", fenceDraw(kept) === before.fence, fenceDraw(kept));

// --- The finishes three draws itself (carbon, brushed metal, seats, the visor), on a car whose materials the page keeps:
// the session that ends lets go of them (disposeTree), the next one draws them again
{
  const carbon = new THREE.MeshPhysicalMaterial();
  registerFinishLobe(carbon, (on) => {
    carbon.anisotropy = on ? 0.6 : 0;
  });
  const onHigh = carbon.anisotropy;
  carbon.dispose();
  setCarSurfaceQuality("low");
  const onLow = carbon.anisotropy;
  carbon.dispose();
  setCarSurfaceQuality("high");
  check("a kept car's carbon follows the quality from session to session", onHigh === 0.6 && onLow === 0 && carbon.anisotropy === 0.6, `High ${onHigh}, Low ${onLow}, High ${carbon.anisotropy}`);
}

// --- The next circuit's covered places, on a car whose materials the page keeps
{
  const straight = (x: number) => ({ xyz: Array.from({ length: 20 }, (_, i) => [x, 0, i * 10]).flat(), halfWidth: 6, marginM: 10 });
  const car = paint();
  const first = new ProbeGrid([straight(0)]);
  setProbeGrid(first.uniforms);
  installProbeGrid(car, true);
  const program = built(car);
  const strength = () => program.uniforms.uLcProbeStrength.value as number;
  first.uniforms.uLcProbeStrength.value = 1;
  const inFirst = strength();
  // (in either order: a session that ends must not take the next one's with it)
  const second = new ProbeGrid([straight(1000)]);
  setProbeGrid(second.uniforms);
  installProbeGrid(car, true);
  first.dispose();
  check("on the next circuit a car reads that circuit's covered places", inFirst === 1 && program.uniforms.uLcProbeBox.value === second.uniforms.uLcProbeBox.value && program.uniforms.uLcProbeA.value === second.uniforms.uLcProbeA.value);
  check("...and none before they are baked", strength() === 0, `strength ${strength()}`);
  second.uniforms.uLcProbeStrength.value = 1;
  second.dispose();
  check("without a grid (Low, a phone) it reads none", strength() === 0 && (program.uniforms.uLcProbeA.value as THREE.Texture).isTexture, `strength ${strength()}`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll checks passed");
