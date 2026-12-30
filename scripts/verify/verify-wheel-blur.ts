/**
 * Wheels at speed (wheel-blur.ts, wheel-blur-rim.ts): the sharp rim gives way to a rim, the car's own blurred one or one
 * worked out from the sharp one.
 *
 *   node scripts/verify/run-verify.mjs wheel-blur   (which lists the hosted cars)
 *
 * - A hand-made wheel (lip, five spokes, hub, a brake disc it doesn't name): what is solid stays solid, the spoke band
 *   is see-through, the colours are the rim's own, the disc stays as it is; flat blurred rims are replaced, pictured ones
 *   used; a picture that can't be read falls back to the car's colour, else a dark metal.
 * - Straightening a wheel's axle leaves a blurred rim of two meshes in its group.
 * - Every listed car (hosted files only): each wheel has a rim to draw at speed; a worked-out one is solid wherever the
 *   sharp rim is solid all round and takes its colours from the rim's materials. Textures are flat magenta stand-ins of
 *   each picture's own size (Node decodes none), so a colour that isn't the rim's shows.
 */
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { CARS } from "../../src/lib/cars/car-registry";
import { carListed } from "../../src/lib/hosted-content";
import { attachLc26Model, loadLc26Template, LC25_MODEL_URL, LC26_MODEL_URL } from "../../src/lib/lc26-car-model";
import { createPortedCarRig, loadTemplate } from "../../src/lib/ported-car-model";
import { imageSize } from "../../src/lib/render/car-texture-budget";
import { attachWheelBlur, updateWheelBlur, type WheelBlur } from "../../src/lib/render/wheel-blur";
import { LC26_CHASSIS } from "../../src/lib/sim/lc26-data";
import { texturelessGlb } from "../lib/gltf-node";
import { noteSkip } from "../lib/hosted-files";

let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) failed++;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

// The page the rigs ask for, as far as they ask
const noop = () => {};
const gradient = { addColorStop: noop };
const context2d: unknown = new Proxy(
  {
    measureText: () => ({ width: 10 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createConicGradient: () => gradient,
    createPattern: () => ({}),
    getLineDash: () => [],
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
  } as Record<string | symbol, unknown>,
  { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => ((t[k] = v), true) }
);
const element = (tag: string) => ({
  width: 0,
  height: 0,
  style: {},
  src: "",
  addEventListener: noop,
  removeEventListener: noop,
  getContext: (kind: string) => (tag === "canvas" && kind === "2d" ? context2d : null),
});
Object.assign(globalThis, {
  window: { location: { search: "" }, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: noop },
  document: { referrer: "", createElement: element, createElementNS: (_ns: string, tag: string) => element(tag) },
  fetch: async () => ({ ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) }),
});
(THREE.TextureLoader.prototype as unknown as { load: () => THREE.Texture }).load = () => new THREE.Texture();
(THREE.TextureLoader.prototype as unknown as { loadAsync: () => Promise<THREE.Texture> }).loadAsync = async () => new THREE.Texture();

/** A square picture of one colour */
function picture(side: number, rgb: readonly [number, number, number]): THREE.DataTexture {
  const data = new Uint8Array(side * side * 4);
  for (let i = 0; i < side * side; i++) data.set([...rgb, 255], i * 4);
  const texture = new THREE.DataTexture(data, side, side);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

const meshesUnder = (o: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh);
  });
  return out;
};

/** Whether vertex `i` of a worked-out rim is on its face: not its barrel, which faces straight across the axle, nor the edge at its inner end, which faces the car */
const onFace = (disc: THREE.Mesh, i: number): boolean => disc.geometry.getAttribute("normal").getX(i) * disc.geometry.getAttribute("normal").getX(0) > 0;

/** The worked-out rim's opacity at radius `r` (read along its spoke at angle 0) */
function opacityAt(disc: THREE.Mesh, r: number): number {
  const position = disc.geometry.getAttribute("position");
  const colour = disc.geometry.getAttribute("color");
  const spoke: [number, number][] = [];
  for (let i = 0; i < position.count; i++) if (Math.abs(position.getZ(i)) < 1e-7 && position.getY(i) >= 0 && onFace(disc, i)) spoke.push([position.getY(i), colour.getW(i)]);
  spoke.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spoke.length; i++) {
    const [ra, a] = spoke[i - 1];
    const [rb, b] = spoke[i];
    if (r <= rb) return a + ((b - a) * Math.max(0, r - ra)) / Math.max(1e-9, rb - ra);
  }
  return 0;
}
const radiusOf = (disc: THREE.Mesh): number => {
  const position = disc.geometry.getAttribute("position");
  let reach = 0;
  for (let i = 0; i < position.count; i++) reach = Math.max(reach, Math.hypot(position.getY(i), position.getZ(i)));
  return reach;
};

// ---------------------------------------------------------------------------------------------------------------------
console.log("=== A hand-made wheel ===");

/** A flat ring across the axle at `x`, facing outwards on the left of the car */
function ring(name: string, inner: number, outer: number, x: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 72).rotateY(Math.PI / 2).translate(x, 0, 0), material);
  mesh.name = name;
  return mesh;
}
const GREEN: [number, number, number] = [40, 220, 40];
const RED: [number, number, number] = [220, 30, 30];
function handWheel(spokeMap: THREE.Texture = picture(32, RED)) {
  const spin = new THREE.Group();
  const lip = new THREE.MeshStandardMaterial({ name: "part_001", map: picture(32, GREEN) });
  const spokes = new THREE.MeshStandardMaterial({ name: "part_002", map: spokeMap });
  spin.add(ring("LIP", 0.21, 0.24, 0.1, lip));
  for (let i = 0; i < 5; i++) {
    const spoke = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.035).rotateY(Math.PI / 2).translate(0, 0, 0).rotateX(Math.PI / 2).translate(0.09, 0.13, 0), spokes);
    const arm = new THREE.Group();
    arm.rotation.x = (i / 5) * Math.PI * 2;
    spoke.name = `SPOKE_${i}`;
    arm.add(spoke);
    spin.add(arm);
  }
  spin.add(ring("CENTRE", 0, 0.055, 0.095, spokes));
  const disc = ring("DISC", 0.07, 0.16, 0.02, new THREE.MeshStandardMaterial({ name: "part_003", color: 0x0000ff }));
  spin.add(disc);
  const tyre = ring("WHEEL_LF_TYRE", 0.24, 0.33, 0.11, new THREE.MeshStandardMaterial({ name: "tyre" }));
  spin.add(tyre);
  return { spin, disc };
}
const attach = (spin: THREE.Object3D, own: boolean, colour?: [number, number, number]) =>
  attachWheelBlur(spin, "WHEEL_LF", { isLeft: true, tyreRadiusM: 0.33, ownMaterials: own, colour });
const discOf = (blur: WheelBlur) => blur.blurred as THREE.Mesh;
const colourAt = (mesh: THREE.Mesh, r: number): THREE.Vector3 => {
  const position = mesh.geometry.getAttribute("position");
  const colour = mesh.geometry.getAttribute("color");
  let best = 0;
  let gap = Infinity;
  for (let i = 0; i < position.count; i++) {
    if (!onFace(mesh, i)) continue;
    const d = Math.abs(position.getY(i) - r) + Math.abs(position.getZ(i));
    if (d < gap) [best, gap] = [i, d];
  }
  return new THREE.Vector3(colour.getX(best), colour.getY(best), colour.getZ(best));
};

{
  const { spin, disc } = handWheel();
  const blur = attach(spin, true)!;
  const rim = discOf(blur);
  check("The wheel gets a worked-out rim", !!blur && rim.isMesh && rim.name === "WHEEL_LF_BLURDISC");
  const material = rim.material as THREE.MeshStandardMaterial;
  updateWheelBlur(blur, 1);
  check("At speed the rim shows and the sharp one goes", rim.visible && !blur.solid.visible && material.opacity === 1);
  updateWheelBlur(blur, 0.5);
  check("Half in, the worked-out rim is whole already (no see-through between the two)", rim.visible && !blur.solid.visible && material.opacity === 1);
  updateWheelBlur(blur, 0);
  check("At rest only the sharp rim", !rim.visible && blur.solid.visible);
  const [hub, spoke, lip] = [opacityAt(rim, 0.02), opacityAt(rim, 0.14), opacityAt(rim, 0.225)];
  check("The hub and the lip stay solid", hub > 0.95 && lip > 0.95, `hub ${hub.toFixed(2)}, lip ${lip.toFixed(2)}`);
  check("The spoke band is see-through", spoke > 0.1 && spoke < 0.4, spoke.toFixed(2));
  const lipColour = colourAt(rim, 0.225);
  const spokeColour = colourAt(rim, 0.14);
  check("The lip is the lip's colour, the spokes theirs", lipColour.y > 4 * lipColour.x && spokeColour.x > 4 * spokeColour.y);
  const across = rim.geometry.getAttribute("normal");
  const barrel = Array.from({ length: across.count }, (_, i) => i).filter((i) => across.getX(i) === 0);
  check("An open rim has a barrel behind it, so the car isn't seen through", barrel.length > 0 && barrel.every((i) => rim.geometry.getAttribute("color").getW(i) === 1), `${barrel.length} vertices`);
  check("The brake disc it doesn't name stays as it is", disc.parent === spin && disc.visible && spokeColour.z < 0.1, `blue ${spokeColour.z.toFixed(3)}`);
  check(
    "The rim doesn't glow and takes one draw",
    material.emissive.getHex() === 0 && material.transparent && material.forceSinglePass && rim.receiveShadow
  );
}
{
  const first = attach(handWheel().spin, false)!;
  // Two rigs of one model: the same geometry and textures on the wheel
  const template = handWheel();
  const one = attach(template.spin.clone(true), false)!;
  const two = attach(template.spin.clone(true), false)!;
  check("Cars of one model share the worked-out rim (the AI field's pool instances it)", discOf(one).geometry === discOf(two).geometry && discOf(one).material === discOf(two).material);
  updateWheelBlur(first, 1);
  check("On a car that shares its materials it is switched in whole", first.blurred.visible && !first.solid.visible);
}
{
  const unread = picture(32, RED);
  (unread as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
  const named = colourAt(discOf(attach(handWheel(unread).spin, false, [0.02, 0.3, 0.5])!), 0.14);
  const other = picture(32, RED);
  (other as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
  const plain = colourAt(discOf(attach(handWheel(other).spin, false)!), 0.14);
  check("A picture that can't be read: the car's colour for its rim", named.z > 0.4 && named.x < 0.1, named.toArray().map((v) => v.toFixed(2)).join(" "));
  check("...else a dark metal", Math.max(plain.x, plain.y, plain.z) < 0.1, plain.toArray().map((v) => v.toFixed(2)).join(" "));
}
/** A deep wheel as a car's is: a tyre with an outside only, and a rim with a barrel, an edge at each end and a cover or spokes */
function deepWheel(isLeft: boolean, closed: boolean): THREE.Group {
  const s = isLeft ? 1 : -1;
  const spin = new THREE.Group();
  const rubber = new THREE.MeshStandardMaterial({ name: "tyre" });
  const metal = new THREE.MeshStandardMaterial({ name: "rim", color: 0x404048 });
  const profile = [[0.251, -0.2], [0.26, -0.203], [0.3, -0.21], [0.36, -0.18], [0.36, 0.18], [0.3, 0.21], [0.26, 0.203], [0.251, 0.2]].map(([r, x]) => new THREE.Vector2(r, x));
  const tyre = new THREE.Mesh(new THREE.LatheGeometry(profile, 96).rotateZ(-Math.PI / 2), rubber);
  tyre.name = "WHEEL_LF_TYRE";
  spin.add(tyre);
  const add = (name: string, geometry: THREE.BufferGeometry, side: THREE.Side = THREE.DoubleSide) => {
    const mesh = new THREE.Mesh(geometry, Object.assign(metal.clone(), { side }));
    mesh.name = name;
    spin.add(mesh);
  };
  add("BARREL", new THREE.CylinderGeometry(0.22, 0.22, 0.4, 96, 1, true).rotateZ(Math.PI / 2));
  // (each edge bulges past where the tyre sits, as the LC26's does)
  for (const x of [-1, 1]) add("EDGE", new THREE.LatheGeometry([[0.22, 0.2], [0.235, 0.203], [0.245, 0.203], [0.2525, 0.2]].map(([r, d]) => new THREE.Vector2(r, x * d)), 96).rotateZ(-Math.PI / 2));
  if (closed) add("COVER", new THREE.CircleGeometry(0.22, 48).rotateY(Math.PI / 2).translate(s * 0.16, 0, 0));
  else for (let i = 0; i < 10; i++) add("SPOKE", new THREE.PlaneGeometry(0.03, 0.2).translate(0, 0.12, 0).rotateY(Math.PI / 2).rotateX((i / 5) * Math.PI).translate(s * 0.16, 0, 0));
  return spin;
}
/** The share of a wheel's opening `x` m along the axle through which one sees what lies behind it from `eye` (both in the wheel's frame): rays in rings, dense where the rim meets the tyre */
function shareSeenThrough(spin: THREE.Object3D, eye: THREE.Vector3, x: number, reach: number, coarse = false): number {
  spin.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  spin.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  const from = spin.localToWorld(eye.clone());
  const ray = new THREE.Raycaster();
  let rays = 0;
  let through = 0;
  const round = coarse ? 16 : 40;
  for (const share of coarse ? [0.8, 0.92, 0.96, 0.98, 0.99, 1] : [0.3, 0.6, 0.8, 0.88, 0.92, 0.95, 0.97, 0.98, 0.99, 1, 1.01]) {
    for (let k = 0; k < round; k++) {
      const a = ((k + 0.37) / round) * Math.PI * 2;
      const to = spin.localToWorld(new THREE.Vector3(x, share * reach * Math.cos(a), share * reach * Math.sin(a)));
      ray.set(from, to.sub(from).normalize());
      let left = 1;
      for (const hit of ray.intersectObjects(meshes, false)) {
        const colour = (hit.object as THREE.Mesh).geometry.getAttribute("color");
        left *= 1 - (hit.object.name.endsWith("_BLURDISC") && hit.face ? (colour.getW(hit.face.a) + colour.getW(hit.face.b) + colour.getW(hit.face.c)) / 3 : 1);
        if (left < 0.01) break;
      }
      rays++;
      if (left > 0.9) through++;
    }
  }
  return through / rays;
}
/** Where one sees a wheel from, in its own frame: the driver's eye, a chase camera, one low beside the other wheel, and one beside the car */
const EYES = [new THREE.Vector3(-0.8, 0.75, -2.3), new THREE.Vector3(-0.8, 1.2, -6), new THREE.Vector3(-2, 0.1, 0.4), new THREE.Vector3(2, 0.6, -2)];

for (const isLeft of [true, false]) {
  for (const closed of [true, false]) {
    const spin = deepWheel(isLeft, closed);
    const blur = attachWheelBlur(spin, "WHEEL_LF", { isLeft, tyreRadiusM: 0.36, ownMaterials: true })!;
    const s = isLeft ? 1 : -1;
    const shares = () => EYES.map((e) => shareSeenThrough(spin, new THREE.Vector3(e.x * s, e.y, e.z), Math.sign(e.x) * s * 0.2, 0.2525));
    updateWheelBlur(blur, 0);
    const rest = shares();
    updateWheelBlur(blur, 1);
    const speed = shares();
    const print = (v: number[]) => v.map((x) => `${(100 * x).toFixed(1)} %`).join(", ");
    check(
      `A ${closed ? "closed" : "spoked"} ${isLeft ? "left" : "right"} wheel at speed is no more see-through than at rest, from the cockpit, behind, across or beside the car`,
      blur.blurred.visible && !blur.solid.visible && speed.every((v, i) => v <= rest[i]),
      `${print(speed)} (at rest ${print(rest)})`
    );
  }
}
for (const [side, kept] of [
  [16, false],
  [64, true],
] as const) {
  const { spin } = handWheel();
  const blurred = new THREE.Group();
  blurred.name = "WHEEL_LF_RIMBLUR";
  blurred.userData.hides = ["part_001", "part_002"];
  blurred.add(ring("BLUR_A", 0, 0.24, 0.1, new THREE.MeshStandardMaterial({ name: "rimblur", map: picture(side, [82, 82, 82]) })));
  spin.add(blurred);
  const blur = attach(spin, true)!;
  check(
    kept ? "A blurred rim with a picture on it is used" : "A blurred rim of flat 16 px squares (the MX-5 Cup's) is replaced by the worked-out one",
    kept ? blur.blurred === blurred : blur.blurred.name === "WHEEL_LF_BLURDISC" && blurred.parent === null,
    blur.blurred.name
  );
}

// ---------------------------------------------------------------------------------------------------------------------
type Made = (url: string) => Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>;
let made: Made;
(GLTFLoader.prototype as unknown as { loadAsync: (url: string) => ReturnType<Made> }).loadAsync = (url) => made(url);

/** A GLB as the game loads it, with each picture a flat magenta one of its own size (no larger than 32 px) */
const fromFile: Made = async (url) => {
  const file = readFileSync(`public${url}`);
  const length = file.readUInt32LE(12);
  const json = JSON.parse(file.subarray(20, 20 + length).toString("utf8")) as {
    materials?: { name: string; pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[];
    textures?: { source?: number }[];
    images?: { bufferView: number }[];
    bufferViews: { byteOffset?: number; byteLength: number }[];
  };
  const binary = file.subarray(20 + length + 8);
  const gltf = await new Promise<Awaited<ReturnType<Made>>>((resolve, reject) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(texturelessGlb(file), "", resolve, reject));
  const maps = new Map<string, THREE.Texture>();
  for (const material of json.materials ?? []) {
    const at = material.pbrMetallicRoughness?.baseColorTexture?.index;
    const source = at === undefined ? undefined : json.textures?.[at].source;
    if (source === undefined) continue;
    const view = json.bufferViews[json.images![source].bufferView];
    const size = imageSize(binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    maps.set(material.name, picture(Math.min(32, size?.width ?? 32), [255, 0, 255]));
  }
  for (const mesh of meshesUnder(gltf.scene)) {
    for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[]) m.map = maps.get(m.name) ?? m.map;
  }
  return gltf;
};

async function main(): Promise<void> {
  console.log("=== Straightening an axle leaves a blurred rim of two meshes in its group ===");
  {
    made = async () => {
      const scene = new THREE.Group();
      const car = new THREE.Group();
      car.name = "CAR";
      car.userData = { wheelCentres: { WHEEL_LF: [0.8, 0.33, 1.3] } };
      scene.add(car);
      const wheel = new THREE.Group();
      wheel.name = "WHEEL_LF";
      wheel.position.set(0.8, 0.33, 1.3);
      // A tyre with 3° of camber baked into it
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 48, 1, true).rotateZ(Math.PI / 2 + THREE.MathUtils.degToRad(3)), new THREE.MeshStandardMaterial());
      tyre.name = "WHEEL_LF_TYRE";
      const blurred = new THREE.Group();
      blurred.name = "WHEEL_LF_RIMBLUR";
      for (let i = 0; i < 2; i++) blurred.add(ring(`part_${i}`, 0.05, 0.22, 0.08 + i * 0.01, new THREE.MeshStandardMaterial()));
      wheel.add(tyre, blurred);
      car.add(wheel);
      return { scene, animations: [] };
    };
    const template = (await loadTemplate("/cars/test-wheel-blur.glb"))!;
    template.updateMatrixWorld(true);
    const group = template.getObjectByName("WHEEL_LF_RIMBLUR")!;
    const at = new THREE.Box3().setFromObject(group, true).getCenter(new THREE.Vector3());
    check("Both meshes still hang from the group", meshesUnder(group).length === 2, `${meshesUnder(group).length}`);
    check("...where they were", at.distanceTo(new THREE.Vector3(0.885, 0.33, 1.3)) < 0.002, at.toArray().map((v) => v.toFixed(3)).join(" "));
  }

  console.log("=== Every listed car ===");
  made = fromFile;
  let cars = 0;
  for (const car of CARS) {
    if (!carListed(car.id)) continue;
    const prototype = car.physics === "lc26" || car.physics === "lc25" ? (car.physics === "lc25" ? LC25_MODEL_URL : LC26_MODEL_URL) : null;
    const urls = car.modelUrl ? [...new Set([car.modelUrl, ...(car.skins ?? []).flatMap((s) => (s.modelUrl ? [s.modelUrl] : []))])] : prototype ? [prototype] : [];
    for (const url of urls) {
      const label = `${car.id} (${url.split("/").pop()})`;
      if (!existsSync(`public${url}`)) {
        noteSkip(label, `public${url}`);
        continue;
      }
      cars++;
      const root = new THREE.Group();
      let dispose = () => {};
      if (car.modelUrl) {
        const rig = createPortedCarRig({
          url,
          chassis: { wheelbase: 2.6, frontWeightFraction: 0.48, maxRoadWheelDeg: 20 },
          steerLockDeg: 270,
          floor: { frontAxleZ: 1.3, rearAxleZ: -1.3, frontY: 0.1, rearY: 0.1 },
        });
        root.add(rig.root);
        dispose = () => rig.dispose?.();
        for (const until = Date.now() + 30000; !root.getObjectByName("PORTED_SPIN_LF") && Date.now() < until; ) await new Promise((r) => setTimeout(r, 10));
      } else {
        const template = await loadLc26Template(url);
        const chassis = new THREE.Group();
        root.add(chassis);
        const rig = attachLc26Model(template!, root, chassis, { chassis: LC26_CHASSIS });
        dispose = () => rig.dispose();
      }
      root.updateMatrixWorld(true);
      const wheels: THREE.Object3D[] = [];
      root.traverse((o) => {
        if (o.name.endsWith("_SOLID")) wheels.push(o);
      });
      const faults: string[] = [];
      let worked = 0;
      for (const solid of wheels) {
        const spin = solid.parent!;
        const wheel = solid.name.replace("_SOLID", "");
        const own = spin.getObjectByName(`${wheel}_RIMBLUR`);
        const disc = spin.getObjectByName(`${wheel}_BLURDISC`) as THREE.Mesh | undefined;
        const drawn = disc ? [disc] : own ? meshesUnder(own) : [];
        if (!drawn.some((m) => (m.geometry.getIndex()?.count ?? m.geometry.getAttribute("position").count) >= 3)) faults.push(`${wheel}: no rim at speed`);
        if (!meshesUnder(solid).length) faults.push(`${wheel}: no sharp rim`);
        if (!disc) continue;
        worked++;
        faults.push(...workedFaults(spin, solid, disc).map((f) => `${wheel}: ${f}`));
        // (one a side and one an axle)
        if (/_(LF|RR)$/.test(wheel)) faults.push(...holes(spin, solid, disc).map((f) => `${wheel}: ${f}`));
      }
      // The LC LMDh's spokes are filed with its body: they turn with the wheels
      if (car.id === "lc-lmdh") faults.push(...wheels.filter((w) => !meshesUnder(w).some((m) => (m.material as THREE.Material).name === "metal_002")).map((w) => `${w.name}: the spokes stand still`));
      // A blurred rim the port gave the model keeps every one of its parts (none left outside its group)
      if (car.modelUrl) faults.push(...(await emptiedBlurs(url)));
      check(`${label}: a rim on all four wheels at speed, solid where its own is, in its colours`, wheels.length === 4 && !faults.length, faults.slice(0, 4).join("; ") || `${worked} worked out, ${wheels.length - worked} the model's own`);
      dispose();
    }
  }
  if (!cars) console.log("  SKIP  every listed car: hosted on librecorsa.org only, not in this copy");

  console.log(failed ? `\n${failed} wheel blur check(s) failed` : "\nAll wheel blur checks passed.");
  if (failed) process.exit(1);
  process.exit(0);
}

/** Where a wheel is seen through at speed and not at rest, from the cockpit and beside the car. Few rays: a car's wheel has many triangles, and there are many cars */
function holes(spin: THREE.Object3D, solid: THREE.Object3D, disc: THREE.Mesh): string[] {
  const tyre = meshesUnder(spin).find((m) => m.name.endsWith("_TYRE"));
  if (!tyre) return [];
  spin.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tyre).applyMatrix4(spin.matrixWorld.clone().invert());
  // (the face looks away from the car)
  const s = Math.sign(disc.geometry.getAttribute("normal").getX(0));
  const share = (e: THREE.Vector3) => shareSeenThrough(spin, new THREE.Vector3(e.x * s, e.y, e.z), e.x * s > 0 ? box.max.x : box.min.x, radiusOf(disc), true);
  const shown = [solid.visible, disc.visible];
  [solid.visible, disc.visible] = [true, false];
  const eyes = [EYES[0], EYES[3]];
  const rest = eyes.map(share);
  [solid.visible, disc.visible] = [false, true];
  const speed = eyes.map(share);
  [solid.visible, disc.visible] = shown;
  return speed.flatMap((v, i) => (v > rest[i] + 0.005 ? [`seen through at speed from ${i ? "beside the car" : "the cockpit"} (${(100 * v).toFixed(1)} %, at rest ${(100 * rest[i]).toFixed(1)} %)`] : []));
}

/** What is wrong with a worked-out rim: see-through where the sharp one is solid all round, or a colour not the rim's */
function workedFaults(spin: THREE.Object3D, solid: THREE.Object3D, disc: THREE.Mesh): string[] {
  const faults: string[] = [];
  const meshes = meshesUnder(solid);
  // Its colours lie between the rim materials' own (a picture here is magenta)
  const low = new THREE.Vector3(Infinity, Infinity, Infinity);
  const high = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of meshes) {
    for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[]) {
      const c = new THREE.Vector3(m.color.r, m.map ? 0 : m.color.g, m.color.b);
      low.min(c);
      high.max(c);
    }
  }
  const colour = disc.geometry.getAttribute("color");
  for (let i = 0; i < colour.count; i++) {
    const c = new THREE.Vector3(colour.getX(i), colour.getY(i), colour.getZ(i));
    if (colour.getW(i) > 0 && (c.x < low.x - 0.01 || c.y < low.y - 0.01 || c.z < low.z - 0.01 || c.x > high.x + 0.01 || c.y > high.y + 0.01 || c.z > high.z + 0.01)) {
      faults.push(`a colour (${c.toArray().map((v) => v.toFixed(2)).join(" ")}) no rim material has`);
      break;
    }
  }
  // Its own sample of the face (12 rings of 90 points), each against every front-facing triangle
  const toSpin = new THREE.Matrix4().copy(spin.matrixWorld).invert();
  const outward = disc.geometry.getAttribute("normal").getX(0);
  const radius = radiusOf(disc);
  const RINGS = 12;
  const ROUND = 90;
  // Each radius with its neighbours a ring of the profile (a 32nd of the face) either side: a mean over a band can't be
  // whole where the band has a gap in it
  const radii = Array.from({ length: RINGS }, (_, k) => ((k + 0.5) / RINGS) * radius);
  const circles = radii.flatMap((r) => [r - radius / 32, r, r + radius / 32]);
  const hit = new Uint8Array(circles.length * ROUND);
  const samples: [number, number][] = [];
  for (const r of circles) {
    for (let a = 0; a < ROUND; a++) {
      const t = ((a + 0.37) / ROUND) * Math.PI * 2;
      samples.push([r * Math.cos(t), r * Math.sin(t)]);
    }
  }
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (const mesh of meshes) {
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (Array.isArray(material) || material.transparent || material.alphaTest > 0) continue;
    const toWheel = new THREE.Matrix4().multiplyMatrices(toSpin, mesh.matrixWorld);
    const turned = toWheel.determinant() < 0 ? -1 : 1;
    const position = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : position.count;
    for (let t = 0; t + 2 < count; t += 3) {
      for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(position, index ? index.getX(t + k) : t + k).applyMatrix4(toWheel);
      const [a, b, c] = v;
      const area = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
      if (area === 0) continue;
      const front = area * outward * turned > 0;
      if (material.side !== THREE.DoubleSide && front !== (material.side === THREE.FrontSide)) continue;
      const inner = Math.min(Math.hypot(a.y, a.z), Math.hypot(b.y, b.z), Math.hypot(c.y, c.z));
      const outer = Math.max(Math.hypot(a.y, a.z), Math.hypot(b.y, b.z), Math.hypot(c.y, c.z));
      const span = Math.max(Math.hypot(b.y - a.y, b.z - a.z), Math.hypot(c.y - a.y, c.z - a.z));
      for (let k = 0; k < circles.length; k++) {
        if (circles[k] < inner - span || circles[k] > outer) continue;
        for (let s = 0; s < ROUND; s++) {
          const n = k * ROUND + s;
          if (hit[n]) continue;
          const [y, z] = samples[n];
          const w1 = ((y - a.y) * (c.z - a.z) - (z - a.z) * (c.y - a.y)) / area;
          const w2 = ((b.y - a.y) * (z - a.z) - (b.z - a.z) * (y - a.y)) / area;
          if (w1 >= -1e-6 && w2 >= -1e-6 && w1 + w2 <= 1 + 1e-6) hit[n] = 1;
        }
      }
    }
  }
  radii.forEach((r, k) => {
    const solidHere = hit.subarray(k * 3 * ROUND, (k + 1) * 3 * ROUND).every((h) => h === 1);
    if (solidHere && opacityAt(disc, r) < 0.85) faults.push(`see-through (${opacityAt(disc, r).toFixed(2)}) at ${(r * 1000).toFixed(0)} mm, solid all round there`);
  });
  return faults;
}

/** The model's blurred rims whose parts no longer all hang from their group once the game has loaded it */
async function emptiedBlurs(url: string): Promise<string[]> {
  const file = readFileSync(`public${url}`);
  const json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString("utf8")) as {
    nodes: { name?: string; mesh?: number }[];
    meshes: { primitives: unknown[] }[];
  };
  const template = (await loadTemplate(url))!;
  const faults: string[] = [];
  for (const node of json.nodes) {
    if (!node.name?.endsWith("_RIMBLUR") || node.mesh === undefined) continue;
    const group = template.getObjectByName(node.name);
    const have = group ? meshesUnder(group).length : 0;
    const want = json.meshes[node.mesh].primitives.length;
    if (have !== want) faults.push(`${node.name}: ${have} of ${want} parts`);
  }
  return faults;
}

void main();
