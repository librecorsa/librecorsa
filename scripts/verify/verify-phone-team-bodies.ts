/**
 * Trying on the teams of a season (F1 2007: each driver's livery brings their team's car) doesn't pile the bodies up in
 * a phone's memory: a body no car wears is let go of, all but the last one taken off (ported-car-model.ts). The car
 * always ends up in the body it was last given, the car's own body and those other cars wear stay, and a desktop keeps
 * them all, as before.
 *
 *   node scripts/verify/run-verify.mjs phone-team-bodies
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { SimCarRig } from "../../src/lib/car-builder-2026";
import { createPortedCarRig } from "../../src/lib/ported-car-model";
import { disposeTree } from "../../src/lib/render/dispose-tree";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failed++;
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// --- A browser with enough in it to build a car, and a loader that makes the bodies up ---

const page = { location: { search: "" }, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
(globalThis as { window?: unknown }).window = page;
// A canvas that takes every call and draws nothing
const nothing = () => ({ width: 10, data: new Uint8ClampedArray(4), addColorStop() {} });
const context = new Proxy({}, { get: () => nothing, set: () => true });
const element = () => ({ addEventListener() {}, removeEventListener() {}, style: {}, width: 0, height: 0, getContext: (kind: string) => (kind === "2d" ? context : null) });
(globalThis as { document?: unknown }).document = { referrer: "", createElement: element, createElementNS: element };

const SIDE = 1024;
const PICTURE_MB = (SIDE * SIDE * 4) / 1e6;
/** Each body's picture, by its file: gone once nothing holds it */
const pictures: { url: string; data: WeakRef<Uint8Array> }[] = [];
let loads: string[] = [];
let slow: Record<string, number> = {};

function bodyScene(url: string): THREE.Group {
  const data = new Uint8Array(SIDE * SIDE * 4);
  pictures.push({ url, data: new WeakRef(data) });
  const scene = new THREE.Group();
  const car = new THREE.Group();
  car.name = "CAR";
  const at = { WHEEL_LF: [0.8, 0.35, 1.4], WHEEL_RF: [-0.8, 0.35, 1.4], WHEEL_LR: [0.8, 0.35, -1.4], WHEEL_RR: [-0.8, 0.35, -1.4] };
  car.userData = { wheelCentres: at, tyreRadius: { LF: 0.35, RF: 0.35, LR: 0.35, RR: 0.35 }, tyreHalfWidth: { LF: 0.15, RF: 0.15, LR: 0.15, RR: 0.15 } };
  const body = new THREE.Group();
  body.name = "BODY";
  const paint = new THREE.MeshStandardMaterial({ name: `PAINT ${url}`, map: new THREE.DataTexture(data, SIDE, SIDE) });
  body.add(new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 4), paint));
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
GLTFLoader.prototype.loadAsync = (async (url: string) => {
  loads.push(url);
  await tick(slow[url] ?? 0);
  return { scene: bodyScene(url), animations: [] };
}) as never;

/** The bodies whose pictures are still in memory */
async function held(): Promise<string[]> {
  for (let i = 0; i < 4; i++) {
    await tick(5);
    gc();
  }
  return pictures.filter((p) => p.data.deref() !== undefined).map((p) => p.url);
}

// --- A season under one entry ---

function season(name: string, bodyLength?: number) {
  const own = `/cars/${name}/own.glb`;
  const team = (i: number) => `/cars/${name}/team-${i}.glb`;
  const rig = (body: string | null, opponent = false): SimCarRig =>
    createPortedCarRig({
      url: own,
      chassis: { wheelbase: 2.8, frontWeightFraction: 0.5, maxRoadWheelDeg: 22 },
      steerLockDeg: 360,
      floor: { frontAxleZ: 1.4, rearAxleZ: -1.4, frontY: 0, rearY: 0 },
      bodyLength,
      skin: body ? { baseUrl: "", files: [], modelUrl: body } : null,
      opponent,
    });
  return { own, team, rig };
}
/** The body on a car, by its paint; its picture must still be there */
function wears(r: SimCarRig): string {
  let on = "none";
  r.root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m?.name?.startsWith("PAINT ")) on = (m.map?.image as { data?: unknown } | undefined)?.data ? m.name.slice(6) : "a body without its picture";
  });
  return on;
}
/** As the session takes a car off the page for another (`swapCarRig` in drive-session.ts) */
function takeAway(r: SimCarRig): void {
  r.dispose();
  disposeTree(r.root);
}

const TEAMS = 10;
async function browse(name: string, bodyLength?: number) {
  pictures.length = 0;
  loads = [];
  const s = season(name, bodyLength);
  const rival = s.rig(null, true);
  let car = s.rig(null);
  await tick(20);
  let right = wears(car) === s.own && wears(rival) === s.own;
  for (let i = 0; i < TEAMS; i++) {
    takeAway(car);
    car = s.rig(s.team(i));
    await tick(5);
    right &&= wears(car) === s.team(i);
  }
  // (`car` is changed by the checks after: a car they took away must not be held by them)
  return { ...s, rival, car, right, left: await held() };
}

async function main(): Promise<void> {
  page.location.search = "?carmem=full";
  {
    const { right, left, rival, car } = await browse("desktop");
    check("desktop: each of 10 teams' bodies is on the car when it is picked", right);
    check("desktop: they all stay, as before", left.length === TEAMS + 1 && loads.length === TEAMS + 1, `${left.length} bodies, ${(left.length * PICTURE_MB).toFixed(0)} MB of pictures`);
    takeAway(car);
    takeAway(rival);
  }

  page.location.search = "?carmem=light";
  for (const [name, length] of [["phone", undefined], ["phone, a body made longer", 1.02]] as const) {
    const s = await browse(name.replace(/\W+/g, "-"), length);
    check(`${name}: each of 10 teams' bodies is on the car when it is picked`, s.right);
    check(
      `${name}: the car's own body, the one on the car and the one before it are left`,
      s.left.sort().join() === [s.own, s.team(8), s.team(9)].sort().join(),
      `${s.left.length} bodies, ${(s.left.length * PICTURE_MB).toFixed(0)} MB of pictures`
    );
    check(`${name}: the other car keeps the car's own body through it`, wears(s.rival) === s.own);

    loads = [];
    takeAway(s.car);
    s.car = s.rig(s.team(8));
    await tick(5);
    check(`${name}: back to the body before needs no load`, loads.length === 0 && wears(s.car) === s.team(8), `${loads.length} loads`);
    takeAway(s.car);
    s.car = s.rig(s.team(2));
    await tick(5);
    check(`${name}: back to one let go of loads it again`, loads.join() === s.team(2) && wears(s.car) === s.team(2), loads.join(" "));

    // Flicked through, the files slower or faster than the picks
    slow = Object.fromEntries(Array.from({ length: TEAMS }, (_, i) => [s.team(i), (i * 7) % 20]));
    for (let i = 0; i < TEAMS; i++) {
      takeAway(s.car);
      s.car = s.rig(s.team(i));
      if (i % 3 === 0) await tick(4);
    }
    await tick(60);
    slow = {};
    let left = await held();
    check(`${name}: flicked through, the last one picked is on the car`, wears(s.car) === s.team(TEAMS - 1), wears(s.car));
    check(`${name}: and no more than three bodies are left`, left.length <= 3 && left.includes(s.own) && left.includes(s.team(TEAMS - 1)), `${left.length} bodies`);

    // The same car, given other liveries without being built again
    const steps = [3, 4, 5, 4, 6];
    let right = true;
    for (const i of steps) {
      await s.car.setSkin?.({ baseUrl: "", files: [], modelUrl: s.team(i) });
      right &&= wears(s.car) === s.team(i);
    }
    await Promise.all([1, 2, 7].map((i) => s.car.setSkin?.({ baseUrl: "", files: [], modelUrl: s.team(i) })));
    right &&= wears(s.car) === s.team(7);
    check(`${name}: one car through other liveries ends up in each`, right, wears(s.car));

    // Two cars in a team's body: it stays while either wears it
    const twin = s.rig(s.team(7), true);
    await tick(5);
    for (const i of [0, 1, 2, 3]) {
      await s.car.setSkin?.({ baseUrl: "", files: [], modelUrl: s.team(i) });
    }
    left = await held();
    check(`${name}: a body another car wears stays`, wears(twin) === s.team(7) && left.includes(s.team(7)), `${left.length} bodies`);
    await s.car.setSkin?.(null);
    check(`${name}: no livery gives the car's own body back`, wears(s.car) === s.own);
    takeAway(twin);
    takeAway(s.car);
    takeAway(s.rival);
  }

  console.log(failed ? `\n${failed} check(s) failed` : "\nAll phone team body checks passed");
  process.exit(failed ? 1 : 0);
}
void main();
