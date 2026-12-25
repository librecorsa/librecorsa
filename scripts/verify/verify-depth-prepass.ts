/**
 * The depth pre-pass (src/lib/render/depth-prepass.ts): which meshes draw depth-only first (opaque, written depth, no
 * cut-out, offset, displacement or moved vertices, shown on the camera's layers; the circuit's and the player's car's),
 * with a depth-only stand-in per face side pushed back by a polygon offset, drawn through the circuit's and the car's own
 * roots (not the scene: its render state's lights stay the scene's), a hidden root left out; materials, layers and the
 * shadow maps' update put back after; nothing drawn while a draw is a compile, when switched off, or without a circuit.
 *
 *   node scripts/verify/run-verify.mjs depth-prepass
 */
import * as THREE from "three";
import { createDepthPrepass, markMovesVertices } from "../../src/lib/render/depth-prepass";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const box = new THREE.BoxGeometry(1, 1, 1);
const mesh = (name: string, m: THREE.Material | THREE.Material[]) => {
  const o = new THREE.Mesh(box, m);
  o.name = name;
  return o;
};
const std = (p: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial(p);
const moved = std();
markMovesVertices(moved);

const circuit = new THREE.Group();
const parts: Record<string, THREE.Mesh> = {
  road: mesh("road", std()),
  wall: mesh("wall", std({ side: THREE.DoubleSide })),
  glass: mesh("glass", std({ transparent: true, opacity: 0.4 })),
  leaves: mesh("leaves", std({ alphaTest: 0.5 })),
  fence: mesh("fence", std({ alphaToCoverage: true })),
  decal: mesh("decal", std({ polygonOffset: true, polygonOffsetFactor: -1 })),
  sky: mesh("sky", std({ depthWrite: false })),
  crowd: mesh("crowd", moved),
  custom: mesh("custom", new THREE.ShaderMaterial()),
  multi: mesh("multi", [std(), std()]),
  multiCut: mesh("multiCut", [std(), std({ alphaTest: 0.3 })]),
  otherLayer: mesh("otherLayer", std()),
};
parts.otherLayer.layers.set(5);
for (const o of Object.values(parts)) circuit.add(o);
const car = new THREE.Group();
const body = mesh("body", std());
car.add(body);
const scene = new THREE.Scene();
scene.add(circuit, car);
scene.background = new THREE.Color(0x123456);
const camera = new THREE.PerspectiveCamera();
const original = new Map(Object.values(parts).concat(body).map((o) => [o, o.material]));

// A renderer that records what one render call would draw: the shown meshes on the camera's layers, as drawn
interface Drawn {
  name: string;
  material: THREE.Material | THREE.Material[];
}
let calls: Drawn[][] = [];
let state: { root: THREE.Object3D; autoUpdate: boolean; mask: number }[] = [];
const shadowMap = { autoUpdate: true };
const renderer = {
  shadowMap,
  render(s: THREE.Scene, c: THREE.Camera) {
    const drawn: Drawn[] = [];
    s.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh && o.layers.test(c.layers)) drawn.push({ name: o.name, material: (o as THREE.Mesh).material });
    });
    calls.push(drawn);
    state.push({ root: s, autoUpdate: shadowMap.autoUpdate, mask: c.layers.mask });
  },
} as unknown as THREE.WebGLRenderer;

let compiling = false;
const prepass = createDepthPrepass(() => compiling);

calls = [];
check("no circuit: nothing drawn", prepass.draw(renderer, scene, camera) === false && calls.length === 0);

prepass.setRoot(circuit);
prepass.setCar(car);
calls = [];
state = [];
const drew = prepass.draw(renderer, scene, camera);
const all = calls.flat();
const names = all.map((d) => d.name).sort();
check("drawn through the circuit's and the car's roots, not the scene", drew && calls.length === 2 && state[0].root === circuit && state[1].root === car);
check(
  "takes the opaque meshes the camera shows, the car too",
  JSON.stringify(names) === JSON.stringify(["body", "multi", "road", "wall"]),
  names.join(",")
);
const standIn = (name: string) => all.find((d) => d.name === name)?.material as THREE.MeshBasicMaterial | undefined;
const road = standIn("road");
check(
  "stand-in: depth only, no fog, pushed back by a polygon offset",
  !!road && road.colorWrite === false && road.fog === false && road.polygonOffset && road.polygonOffsetFactor > 0 && road.polygonOffsetUnits > 0
);
check("stand-in keeps the face side", standIn("road")?.side === THREE.FrontSide && standIn("wall")?.side === THREE.DoubleSide);
const multi = all.find((d) => d.name === "multi")?.material;
check("a multi-material mesh takes a stand-in per group", Array.isArray(multi) && multi.length === 2 && multi.every((m) => m.colorWrite === false));
check("drawn without the shadow maps' update, on its own layer", state.every((x) => x.autoUpdate === false && x.mask !== camera.layers.mask));
check(
  "materials, shadow maps and the camera's layers put back",
  [...original].every(([o, m]) => o.material === m) && renderer.shadowMap.autoUpdate && camera.layers.mask === 1
);
calls = [];
renderer.render(scene, camera);
check("the scene's own render draws every mesh as before", calls[0].length === Object.keys(parts).length);

prepass.withCar = false;
calls = [];
prepass.draw(renderer, scene, camera);
check("without the car", calls.length === 1 && !calls.flat().some((d) => d.name === "body") && calls.flat().some((d) => d.name === "road"));
prepass.withCar = true;

// A hidden car (its parent hidden): the root drawn on its own must not show it
car.visible = false;
calls = [];
prepass.draw(renderer, scene, camera);
check("a hidden root is left out", calls.length === 1 && !calls.flat().some((d) => d.name === "body"));
car.visible = true;

// A cut-out switched on later (the quality ladder's alpha coverage) leaves at the next frame, without a rescan
(parts.road.material as THREE.MeshStandardMaterial).alphaToCoverage = true;
calls = [];
prepass.draw(renderer, scene, camera);
check("a material changed since leaves at once", !calls.flat().some((d) => d.name === "road"));
(parts.road.material as THREE.MeshStandardMaterial).alphaToCoverage = false;

compiling = true;
calls = [];
check("nothing while a draw is a compile", prepass.draw(renderer, scene, camera) === false && calls.length === 0);
compiling = false;

prepass.enabled = false;
calls = [];
check("nothing when switched off", prepass.draw(renderer, scene, camera) === false && calls.length === 0);
prepass.enabled = true;

// A level of detail last picked for another eye (a mirror's or the reflection probe's, at the car) while the camera is
// far off: the pre-pass draws the level the scene's draw is about to show, or the hidden one's depth is left behind
const lod = new THREE.LOD();
lod.addLevel(mesh("lodNear", std()), 0);
lod.addLevel(mesh("lodFar", std()), 100);
const wood = new THREE.Group();
wood.add(lod);
const atCar = new THREE.PerspectiveCamera();
atCar.position.z = 5;
const trackside = new THREE.PerspectiveCamera();
trackside.position.z = 500;
atCar.updateMatrixWorld();
wood.updateMatrixWorld();
lod.update(atCar);
prepass.setRoot(wood);
prepass.setCar(null);
calls = [];
prepass.draw(renderer, new THREE.Scene().add(wood) as THREE.Scene, trackside);
const levels = calls.flat().map((d) => d.name);
check("a level of detail is the camera's own, not the last view's", levels.join(",") === "lodFar", levels.join(","));

prepass.dispose();
check("dispose leaves no mesh on the pre-pass layer", Object.values(parts).concat(body).every((o) => !o.layers.isEnabled(30)));

if (failures.length) {
  console.error(`\n${failures.length} depth pre-pass check(s) failed`);
  process.exit(1);
}
console.log("\nAll depth pre-pass checks passed.");
