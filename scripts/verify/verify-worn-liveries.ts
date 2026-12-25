/**
 * Trying on liveries doesn't pile them up in memory: a ported car's livery textures (ported-car-model.ts) and the
 * LC-GT3's paint map pictures (paint-map-livery.ts) are let go once no car wears them, all but the last ones taken off
 * (render/worn-textures.ts), and a car always ends up in the livery it was last given.
 *
 *   node scripts/verify/run-verify.mjs worn-liveries
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clearSkinTextureCache, createPortedCarRig } from "../../src/lib/ported-car-model";
import { installPaintMap } from "../../src/lib/render/paint-map-livery";
import { WornTextures } from "../../src/lib/render/worn-textures";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** The textures made and not disposed, by what they were loaded from */
const live = new Map<THREE.Texture, string>();
function made<T extends THREE.Texture>(tex: T, from: string): T {
  live.set(tex, from);
  tex.addEventListener("dispose", () => live.delete(tex));
  return tex;
}
const isLive = (from: string) => [...live.values()].includes(from);

async function checkShelf(): Promise<void> {
  const shelf = new WornTextures(2);
  let loads = 0;
  const source = (key: string) => ({
    key,
    load: async () => {
      loads++;
      return made(new THREE.Texture(), key);
    },
  });
  const [a, again] = await Promise.all([shelf.putOn(source("a")), shelf.putOn(source("a"))]);
  check("two cars in one livery share its texture", a === again && loads === 1);
  shelf.takeOff("a");
  for (const key of ["b", "c", "d", "e"]) {
    await shelf.putOn(source(key));
    shelf.takeOff(key);
  }
  await tick();
  check("one a car still wears stays, however many others come and go", isLive("a"));
  check("of the others the last two taken off stay", !isLive("b") && !isLive("c") && isLive("d") && isLive("e") && shelf.size === 3, [...live.values()].join(" "));
  loads = 0;
  await shelf.putOn(source("d"));
  await shelf.putOn(source("b"));
  check("one of the last two goes back on without a load, an older one is loaded again", loads === 1 && isLive("b"));
  shelf.takeOff("nothing");
  shelf.takeOff("e");
  check("taking off what isn't worn changes nothing", shelf.size === 4);
  await shelf.clear();
  check("cleared: nothing is left", live.size === 0 && shelf.size === 0);
}

// --- The LC-GT3's paint map: a picture of the colours and one of the finish a livery ---

async function checkPaintMap(): Promise<void> {
  let delay: (url: string) => number = () => 0;
  globalThis.fetch = (async (url: string) => {
    await tick(delay(String(url)));
    return { ok: true, blob: async () => ({ url: String(url) }) };
  }) as unknown as typeof fetch;
  (globalThis as { createImageBitmap?: unknown }).createImageBitmap = async (blob: { url: string }, o: { resizeWidth: number; resizeHeight: number }) => ({
    from: blob.url,
    width: o.resizeWidth,
    height: o.resizeHeight,
  });
  const from = (t: THREE.Texture | null) => (t?.image as { from?: string } | undefined)?.from;
  const livery = (i: number) => ({ picture: `/l${i}.webp`, finishPicture: `/l${i}_finish.webp` });
  const material = () => new THREE.MeshPhysicalMaterial({ name: "body_paint_primary" });
  const mats = [material(), material()];
  const other = [material()];
  const car = installPaintMap(mats, false);
  // Another car in the first of the liveries: it shares the pictures
  const twin = installPaintMap(other, false);
  const seen = new Set<THREE.Texture>();
  const gone = new Set<THREE.Texture>();
  const note = (materials: THREE.MeshPhysicalMaterial[]) => {
    for (const t of materials.flatMap((m) => [m.map, m.roughnessMap])) {
      if (!t || seen.has(t)) continue;
      seen.add(t);
      t.addEventListener("dispose", () => gone.add(t));
    }
  };
  let right = true;
  await twin.set(livery(0));
  note(other);
  for (let i = 0; i < 10; i++) {
    await car.set(livery(i));
    note(mats);
    right &&= mats.every((m) => from(m.map) === `/l${i}.webp` && from(m.roughnessMap) === `/l${i}_finish.webp`);
  }
  await tick();
  check("LC-GT3: each of 10 liveries is on the car when it is picked", right && seen.size === 20, `${seen.size} pictures`);
  check("LC-GT3: after them the car's own, the one before it and another car's are left", seen.size - gone.size === 6 && !gone.has(other[0].map!), `${seen.size - gone.size} of ${seen.size} pictures`);
  // Two picks in a row, the first one slower to load
  delay = (url) => (url.includes("l3") ? 20 : 0);
  const slow = car.set(livery(3));
  await car.set(livery(4));
  await slow;
  check("LC-GT3: of two quick picks the last one stays on", mats.every((m) => from(m.map) === "/l4.webp"));
  await car.set(null);
  check("LC-GT3: no livery gives the model's own paint back", mats.every((m) => m.map === null && m.roughnessMap === null));
  car.dispose();
  twin.dispose();
}

// --- A ported car: its livery's files on the materials the model's `skinMaps` name ---

const FILES = 4;
function carScene(): THREE.Group {
  const scene = new THREE.Group();
  const car = new THREE.Group();
  car.name = "CAR";
  const at = { WHEEL_LF: [0.8, 0.35, 1.4], WHEEL_RF: [-0.8, 0.35, 1.4], WHEEL_LR: [0.8, 0.35, -1.4], WHEEL_RR: [-0.8, 0.35, -1.4] };
  car.userData = { wheelCentres: at, tyreRadius: { LF: 0.35, RF: 0.35, LR: 0.35, RR: 0.35 }, tyreHalfWidth: { LF: 0.15, RF: 0.15, LR: 0.15, RR: 0.15 } };
  car.userData.skinMaps = Object.fromEntries(Array.from({ length: FILES }, (_, i) => [`PAINT_${i}`, `f${i}.webp`]));
  const body = new THREE.Group();
  body.name = "BODY";
  for (let i = 0; i < FILES; i++) body.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ name: `PAINT_${i}` })));
  car.add(body);
  for (const [name, [x, y, z]] of Object.entries(at)) {
    const wheel = new THREE.Group();
    wheel.name = name;
    wheel.position.set(x, y, z);
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.25, 16).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ name: `${name}_TYRE_MAT` }));
    tyre.name = `${name}_TYRE`;
    wheel.add(tyre);
    car.add(wheel);
  }
  scene.add(car);
  return scene;
}

async function checkPortedCar(): Promise<void> {
  (globalThis as { window?: unknown }).window = { location: { search: "?carmem=full" }, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  // A canvas that takes every call and draws nothing
  const nothing = () => ({ width: 10, data: new Uint8ClampedArray(4), addColorStop() {} });
  const context = new Proxy({}, { get: () => nothing, set: () => true });
  const element = () => ({ addEventListener() {}, removeEventListener() {}, style: {}, width: 0, height: 0, getContext: (kind: string) => (kind === "2d" ? context : null) });
  (globalThis as { document?: unknown }).document = { referrer: "", createElement: element, createElementNS: element };
  GLTFLoader.prototype.loadAsync = (async () => ({ scene: carScene(), animations: [] })) as never;
  let loads = 0;
  THREE.TextureLoader.prototype.loadAsync = async (url: string) => {
    loads++;
    if (url.includes("missing")) throw new Error("HTTP 404");
    return made(new THREE.Texture(), url) as never;
  };
  const rig = (skin: string | null, opponent = false) =>
    createPortedCarRig({
      url: "/cars/test-worn.glb",
      chassis: { wheelbase: 2.8, frontWeightFraction: 0.5, maxRoadWheelDeg: 22 },
      steerLockDeg: 360,
      floor: { frontAxleZ: 1.4, rearAxleZ: -1.4, frontY: 0, rearY: 0 },
      skin: skin ? { baseUrl: skin } : null,
      opponent,
    });
  /** The livery each of a car's painted materials shows */
  const shows = (r: ReturnType<typeof rig>) => {
    const out = new Set<string>();
    r.root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.name?.startsWith("PAINT_")) out.add(m.map ? (live.get(m.map) ?? "a texture that was let go") : "own paint");
    });
    return [...out].sort().join(" ");
  };
  const all = (skin: string) => Array.from({ length: FILES }, (_, i) => `${skin}/f${i}.webp`).join(" ");

  live.clear();
  const player = rig(null);
  const rival = rig("/skins/0", true);
  await tick(30);
  let right = shows(player) === "own paint" && shows(rival) === all("/skins/0");
  for (let i = 0; i < 30; i++) {
    await player.setSkin?.({ baseUrl: `/skins/${i}` });
    right &&= shows(player) === all(`/skins/${i}`);
  }
  await tick();
  check("ported car: each of 30 liveries is on the car when it is picked", right, shows(player));
  // The player's 4 files, the rival's 4 and the last 10 taken off
  check("ported car: 120 files later 18 are left", live.size === 18 && loads === 120, `${live.size} of ${loads}`);
  check("ported car: another car keeps its livery through it", shows(rival) === all("/skins/0"));
  loads = 0;
  await player.setSkin?.({ baseUrl: "/skins/28" });
  check("ported car: back to the livery before needs no load", loads === 0 && shows(player) === all("/skins/28"), `${loads} loads`);
  await Promise.all([player.setSkin?.({ baseUrl: "/skins/3" }), player.setSkin?.({ baseUrl: "/skins/4" }), player.setSkin?.({ baseUrl: "/skins/5" })]);
  check("ported car: of three quick picks the last one stays on", shows(player) === all("/skins/5"), shows(player));
  await player.setSkin?.({ baseUrl: "/missing" });
  check("ported car: a livery that doesn't load leaves the one before on", shows(player) === all("/skins/5"), shows(player));
  await player.setSkin?.(null);
  check("ported car: no livery gives the model's own paint back", shows(player) === "own paint");
  player.dispose();
  rival.dispose();
  await tick();
  check("ported car: both cars gone, no more than the last 10 taken off are left", live.size > 0 && live.size <= 10, `${live.size}`);
  await clearSkinTextureCache();
  check("ported car: cleared, none is", live.size === 0, `${live.size}`);
}

async function main(): Promise<void> {
  await checkShelf();
  await checkPaintMap();
  await checkPortedCar();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll worn livery checks passed");
  process.exit(failed ? 1 : 0);
}
void main();
