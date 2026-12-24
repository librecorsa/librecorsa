/**
 * The depth pre-pass (src/lib/render/depth-prepass.ts) writes depth only where the picture's own draw then puts a
 * surface: its levels of detail are the ones this camera picks, whichever camera picked last (a mirror's or the
 * reflection probe's eye is the car, a TV camera's may be 2 km from it).
 *
 *   node scripts/verify/run-verify.mjs depth-prepass-picture
 */
import * as THREE from "three";
import { createDepthPrepass } from "../../src/lib/render/depth-prepass";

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

if (failures.length) {
  console.error(`\n${failures.length} depth pre-pass picture check(s) failed`);
  process.exit(1);
}
console.log("\nAll depth pre-pass picture checks passed.");
