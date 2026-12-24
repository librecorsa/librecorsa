/**
 * The depth pre-pass (src/lib/render/depth-prepass.ts) writes depth only where the picture's own draw then puts a
 * surface: its levels of detail are the ones this camera picks, whichever camera picked last (a mirror's or the
 * reflection probe's eye is the car, a TV camera's may be 2 km from it); and a leaf's stand-in cuts its own picture
 * out, with the leaf's own code, a little tighter than the leaf.
 *
 *   node scripts/verify/run-verify.mjs depth-prepass-picture
 */
import * as THREE from "three";
import { registerCutout, setAlphaToCoverage } from "../../src/lib/render/alpha-coverage";
import { createDepthPrepass, markMovesVertices } from "../../src/lib/render/depth-prepass";
import { leafShading } from "../../src/lib/render/leaf-shading";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const box = new THREE.BoxGeometry(1, 1, 1);
const mesh = (name: string, m: THREE.Material = new THREE.MeshStandardMaterial()) => {
  const o = new THREE.Mesh(box, m);
  o.name = name;
  return o;
};

// A renderer that picks levels of detail as three's does (for the shown LODs on the camera's layers) and records what
// it draws
let drawn: { name: string; material: THREE.Material | THREE.Material[] }[] = [];
const renderer = {
  shadowMap: { autoUpdate: true },
  render(root: THREE.Object3D, camera: THREE.Camera) {
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return;
      if (o.layers.test(camera.layers)) {
        const lod = o as THREE.LOD;
        if (lod.isLOD && lod.autoUpdate) lod.update(camera);
        if ((o as THREE.Mesh).isMesh) drawn.push({ name: o.name, material: (o as THREE.Mesh).material });
      }
      for (const c of o.children) walk(c);
    };
    walk(root);
  },
} as unknown as THREE.WebGLRenderer;
const names = () => drawn.map((d) => d.name).sort().join(",");

/** A level of detail at `x`: `name`_near up to 100 m, `name`_far past it */
const lodAt = (name: string, x: number) => {
  const lod = new THREE.LOD();
  lod.position.x = x;
  lod.addLevel(mesh(`${name}_near`), 0);
  lod.addLevel(mesh(`${name}_far`), 100);
  return lod;
};

{
  const circuit = new THREE.Group();
  const atCar = lodAt("atCar", 0);
  const atTv = lodAt("atTv", 2000);
  // Past 100 m nothing of the group, with a level of detail of its own inside
  const nested = new THREE.LOD();
  nested.position.x = 2000;
  const inner = lodAt("inner", 0);
  nested.addLevel(inner, 0);
  nested.addLevel(new THREE.Group(), 100);
  const hidden = lodAt("hidden", 2000);
  hidden.visible = false;
  const held = lodAt("held", 2000);
  held.autoUpdate = false;
  circuit.add(atCar, atTv, nested, hidden, held);
  const scene = new THREE.Scene();
  scene.add(circuit);
  const probe = new THREE.PerspectiveCamera();
  const tv = new THREE.PerspectiveCamera();
  tv.position.x = 2000;
  tv.updateMatrixWorld();
  scene.updateMatrixWorld();

  const prepass = createDepthPrepass(() => false);
  prepass.setRoot(circuit);
  for (const [label, last, view] of [
    ["TV camera after the car's reflections", probe, tv],
    ["car's camera after a TV picture", tv, probe],
  ] as const) {
    renderer.render(scene, last);
    drawn = [];
    prepass.draw(renderer, scene, view);
    const pre = names();
    const standIns = drawn.every((d) => (d.material as THREE.Material).colorWrite === false);
    drawn = [];
    renderer.render(scene, view);
    check(`${label}: depth from the levels the picture draws`, pre === names() && standIns, `${pre} | ${names()}`);
  }
  check("a hidden level of detail keeps its pick", hidden.getCurrentLevel() === 0 && hidden.levels.every((l) => l.object.visible));
  check("one that is switched by hand is left alone", held.levels.every((l) => l.object.visible));
  prepass.dispose();
}

{
  const texture = () => new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const cutout = (p: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
    new THREE.MeshStandardMaterial({ map: texture(), alphaTest: 0.5, side: THREE.DoubleSide, ...p });
  const leafy = (p: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
    const m = cutout(p);
    leafShading(m);
    registerCutout(m);
    return m;
  };
  const moving = leafy();
  markMovesVertices(moving);
  const leaf = leafy({ vertexColors: true });
  const circuit = new THREE.Group();
  circuit.add(
    mesh("leaf", leaf),
    mesh("otherLeaf", leafy()),
    mesh("fence", cutout()),
    mesh("movingLeaf", moving),
    mesh("seeThroughLeaf", leafy({ opacity: 0.5 })),
    mesh("maskedLeaf", leafy({ alphaMap: texture() }))
  );
  const scene = new THREE.Scene();
  scene.add(circuit);
  const view = new THREE.PerspectiveCamera();
  const prepass = createDepthPrepass(() => false);
  prepass.setRoot(circuit);
  const draw = () => {
    drawn = [];
    prepass.draw(renderer, scene, view);
    return drawn.find((d) => d.name === "leaf")?.material as THREE.MeshBasicMaterial;
  };
  const standIn = draw();
  check("leaves take part; other cut-outs, moving, see-through and masked leaves don't", names() === "leaf,otherLeaf", names());
  check(
    "a leaf's stand-in: depth only, its picture, both sides, its vertex colours",
    standIn.colorWrite === false && standIn.map === leaf.map && standIn.side === THREE.DoubleSide && standIn.vertexColors
  );
  check("cut a little tighter than the leaf", standIn.alphaTest > leaf.alphaTest && standIn.alphaTest < leaf.alphaTest + 0.15, `${standIn.alphaTest} > ${leaf.alphaTest}`);

  // Both programs work the leaf's share of a pixel out with the same code, up to the alpha test
  const alphaCode = (m: THREE.Material, lib: { vertexShader: string; fragmentShader: string }) => {
    const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
    m.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, renderer);
    const from = shader.fragmentShader.indexOf("leafTexel");
    return from < 0 ? "" : shader.fragmentShader.slice(from, shader.fragmentShader.indexOf("#include <alphatest_fragment>"));
  };
  const own = alphaCode(leaf, THREE.ShaderLib.physical);
  check("the stand-in has the leaf's own code for its alpha", own.length > 50 && own === alphaCode(standIn, THREE.ShaderLib.basic));
  check("and a program of its own", standIn.customProgramCacheKey() !== new THREE.MeshBasicMaterial().customProgramCacheKey());

  // The graphics settings switch alpha-to-coverage and its cut-off
  setAlphaToCoverage(true);
  const soft = draw();
  check("follows the leaf's coverage and cut-off", soft === standIn && soft.alphaToCoverage && soft.alphaTest > leaf.alphaTest && soft.alphaTest < 0.5, `${soft.alphaTest} > ${leaf.alphaTest}`);
  setAlphaToCoverage(false);

  let disposed = 0;
  standIn.addEventListener("dispose", () => disposed++);
  leaf.dispose();
  check("a disposed leaf takes its stand-in with it", disposed === 1);
  draw();
  prepass.dispose();
}

if (failures.length) {
  console.error(`\n${failures.length} depth pre-pass picture check(s) failed`);
  process.exit(1);
}
console.log("\nAll depth pre-pass picture checks passed.");
