/**
 * The car reflection probe's map leaves with its session. The car models stay loaded for the next one, so a map left on
 * their materials reached the next renderer: after a switch away from Ultra, WebGL was handed a WebGPU cube map, threw
 * on every frame and the picture stayed black.
 *
 * Run: node --import tsx scripts/verify/verify-probe-handback.ts
 */
import * as THREE from "three";
import { CarReflectionProbe } from "../../src/lib/render/car-reflection-probe";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const renderer = { capabilities: { isWebGL2: true } } as unknown as THREE.WebGLRenderer;
/** A probe past its first turn, its prefiltered map made */
function probe() {
  const p = new CarReflectionProbe(renderer, new THREE.Scene(), {
    mobile: false,
    gpu: {
      createCubeTarget: (size) => new THREE.WebGLCubeRenderTarget(size),
      createPmrem: () => {
        const target = new THREE.WebGLRenderTarget(1, 1);
        return { fromCubemap: () => target, dispose: () => {} } as unknown as THREE.PMREMGenerator;
      },
    },
  });
  const inner = p as unknown as { filter(): void; primed: boolean };
  inner.filter();
  inner.primed = true;
  return p;
}
function car(envMap: THREE.Texture | null = null) {
  const material = new THREE.MeshStandardMaterial({ envMap });
  const root = new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  return { root, material };
}

const player = car();
const mirror = new THREE.Texture();
const owned = car(mirror);
const first = probe();
first.track(player.root);
first.track(owned.root);
first.applyNow(1);
const map = player.material.envMap;
check("the tracked car takes the probe's map", map !== null);
check("a material's own map is left alone", owned.material.envMap === mirror);
// A liveried copy carries the map with it; the probe sees it on the car at its next turn
const clone = player.material.clone();
player.root.add(new THREE.Mesh(new THREE.BufferGeometry(), clone));
first.applyNow(1);
const unseen = player.material.clone();
// Garages go through dozens of cars: the probe must not be what keeps them (no collector needed to see that)
const held = (p: object, m: THREE.Material) =>
  Object.values(p).some((v) => (v instanceof Set || v instanceof Map || Array.isArray(v)) && [...(v as Iterable<unknown>)].includes(m));
const wearers = (first as unknown as { wearers: unknown[] }).wearers;
check("the probe holds none of the materials it handed its map", !held(first, player.material) && !held(first, clone));
check("...only weak references, one a material however often it is seen", wearers.every((w) => w instanceof WeakRef) && wearers.length === 2, `${wearers.length}`);
// As the session's end does it: the player's car is untracked, then the probe disposed
first.untrack(player.root);
first.dispose();
check("an untracked car gives the map back at dispose", player.material.envMap === null);
check("...and so does a copy of its material", clone.envMap === null);
check("a material's own map survives dispose", owned.material.envMap === mirror);

const next = probe();
const copied = car();
copied.root.clear();
copied.root.add(new THREE.Mesh(new THREE.BufferGeometry(), unseen));
check("(a copy never drawn still carries the old map)", unseen.envMap === map);
next.track(copied.root);
next.track(player.root);
next.applyNow(1);
check("the next probe replaces an earlier probe's map", unseen.envMap !== map && unseen.envMap !== null);
check("...and hands the player's car its own", player.material.envMap === unseen.envMap);
next.dispose();
check("nothing of either probe is left on the cars", player.material.envMap === null && clone.envMap === null && unseen.envMap === null);

if (failures.length) {
  console.error(`\n${failures.length} probe handback check(s) failed`);
  process.exit(1);
}
console.log("\nAll probe handback checks passed");
