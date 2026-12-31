/**
 * V4 runs the Nissan GT-R GT1 on its real 2.780 m wheelbase where its config, and its model, have 2.590 m
 * (src/lib/sim/v4-wheelbase.ts, `wheelbase_m` in crates/lc-ai/src/v4_calibration.rs), so V4 draws it longer by the same
 * share (src/lib/render/body-stretch.ts): the wheels in the middle of the arches, on V4's axles; what is round (wheels,
 * steering wheel) and the mirrors' glass moved, not stretched; the cameras, lamps and the driver's place with the body.
 * The game's own physics draws the model as it is. The model itself is hosted only: without it a made-up car is checked.
 *
 *   npx tsx src/lib/render/body-stretch-test.ts   (from the repository root)
 */
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createPortedCarRig, loadTemplate, portedCarRoot } from "../ported-car-model";
import { CarHeadlights } from "./car-headlights";
import { staticFloorOf } from "./body-floor";
import { OnboardViews } from "./onboard-views";
import { createSharedDriverHands, extractSharedDriverTemplate, SHARED_DRIVER_URL, type SharedDriverTemplate } from "./shared-driver-hands";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { V4_WHEELBASE_M, v4BodyLength, v4RigConfig } from "../sim/v4-wheelbase";
import type { VehicleModelId } from "../../types/f1";
import { hasFile, noteSkip } from "../../../scripts/lib/hosted-files";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed++;
  else failed++;
}
const mm = (m: number) => `${(m * 1000).toFixed(1)} mm`;

const CAR = "nissan-gtr-gt1" as const;
const GLB = `/cars/${CAR}/model/${CAR}.glb`;
const MADE_UP = "/cars/test-v4-body-length.glb";

/** The GLB with its images, textures and samplers dropped (Node has no image decoder); geometry and extras unchanged */
function textureless(buf: Buffer): ArrayBuffer {
  const n = buf.readUInt32LE(12);
  const j = JSON.parse(buf.subarray(20, 20 + n).toString("utf8"));
  delete j.images;
  delete j.textures;
  delete j.samplers;
  for (const m of j.materials ?? []) {
    const p = m.pbrMetallicRoughness ?? {};
    for (const o of [p, m, ...Object.values(m.extensions ?? {})] as Record<string, unknown>[]) {
      for (const k of Object.keys(o)) if (k.endsWith("Texture")) delete o[k];
    }
  }
  let json = Buffer.from(JSON.stringify(j));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const rest = buf.subarray(20 + n);
  const out = Buffer.alloc(20 + json.length + rest.length);
  out.write("glTF", 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);
  rest.copy(out, 20 + json.length);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
}

/** A car of the GT-R's sizes made of boxes: a body with arches cut round its wheels, a wheel, a mirror and a display */
function madeUpCar(): THREE.Group {
  const wheels: Record<string, [number, number, number]> = {
    WHEEL_LF: [0.81, 0.325, 1.283],
    WHEEL_RF: [-0.81, 0.325, 1.283],
    WHEEL_LR: [0.8, 0.325, -1.296],
    WHEEL_RR: [-0.8, 0.325, -1.296],
  };
  const scene = new THREE.Group();
  const car = new THREE.Group();
  car.name = "CAR";
  car.userData = {
    wheelCentres: wheels,
    tyreRadius: { LF: 0.325, RF: 0.325, LR: 0.325, RR: 0.325 },
    tyreHalfWidth: { LF: 0.146, RF: 0.146, LR: 0.146, RR: 0.146 },
    cameras: { cockpit: { pos: [-0.34, 1, -0.34], pitchDeg: -2, fov: 60 }, nearChase: { pos: [0, 2.1, -5.3], pitchDeg: -10, fov: 60 } },
    digitalItems: [{ attach: "BODY", frame: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -0.343, 0.857, 0.187, 1] }],
  };
  scene.add(car);
  const mat = (name: string) => new THREE.MeshStandardMaterial({ name });
  const body = new THREE.Group();
  body.name = "BODY";
  const slab = (material: string, x: number, y: number, z0: number, z1: number, w: number, h: number) => {
    const g = new THREE.BoxGeometry(w, h, z1 - z0);
    g.translate(x, y, 0.5 * (z0 + z1));
    body.add(new THREE.Mesh(g, mat(material)));
  };
  for (const x of [0.9, -0.9]) {
    slab("paint", x, 0.35, 1.667, 2.22, 0.1, 0.4);
    slab("paint", x, 0.35, -0.93, 0.8875, 0.1, 0.4);
    slab("paint", x, 0.35, -2.207, -1.6655, 0.1, 0.4);
  }
  slab("floor", 0, 0.12, -1.9, 1.9, 1.5, 0.02);
  const glass = new THREE.BoxGeometry(0.2, 0.1, 0.02);
  glass.rotateY(0.35);
  glass.translate(0.85, 0.95, 0.6);
  const mirror = new THREE.Mesh(glass, mat("mirror"));
  mirror.name = "MIRROR_1";
  body.add(mirror);
  car.add(body);
  const steer = new THREE.Group();
  steer.name = "STEER";
  steer.position.set(-0.3435, 0.7753, 0.0796);
  steer.rotation.x = 0.1745;
  steer.add(new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.015, 8, 32), mat("rim")));
  car.add(steer);
  for (const [name, at] of Object.entries(wheels)) {
    const wheel = new THREE.Group();
    wheel.name = name;
    wheel.position.set(...at);
    const tyre = new THREE.CylinderGeometry(0.325, 0.325, 0.29, 24);
    tyre.rotateZ(Math.PI / 2);
    const mesh = new THREE.Mesh(tyre, mat("tyre"));
    mesh.name = `${name}_TYRE`;
    wheel.add(mesh);
    car.add(wheel);
  }
  return scene;
}

/** Node has no page: a window and canvases that draw nothing, and models read from disk (or made up) */
function installPage(): void {
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => t[k] ?? (k === "measureText" ? () => ({ width: 10 }) : k.startsWith("create") ? () => ({ addColorStop: () => {} }) : () => {}),
    set: (t, k: string, v) => ((t[k] = v), true),
  });
  const element = (tag: string) => (tag === "canvas" ? { width: 0, height: 0, getContext: (kind: string) => (kind === "2d" ? ctx : null) } : { addEventListener: () => {}, removeEventListener: () => {}, src: "" });
  Object.assign(globalThis, {
    window: { location: { search: "?sim=v4&carmem=full" }, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 },
    document: { referrer: "", createElement: element, createElementNS: (_ns: string, tag: string) => element(tag) },
  });
  GLTFLoader.prototype.loadAsync = function (url: string) {
    if (url === MADE_UP) return Promise.resolve({ scene: madeUpCar(), animations: [] }) as never;
    if (!url.endsWith(GLB)) return Promise.reject(new Error(`${url}: not needed here`));
    return new Promise((resolve, reject) => new GLTFLoader().parse(textureless(readFileSync(`public${GLB}`)), "", resolve, reject)) as never;
  };
}

type Rig = ReturnType<typeof createPortedCarRig>;

async function rigOf(url: string, v4: boolean): Promise<Rig> {
  const given = VEHICLE_MODELS[CAR].rigConfig;
  const config = v4 ? v4RigConfig(CAR, given) : given;
  const rig = createPortedCarRig({
    url,
    chassis: config.chassis,
    bodyLength: v4 ? v4BodyLength(CAR, given.chassis) : undefined,
    steerLockDeg: 320,
    floor: staticFloorOf(config),
  });
  // (settles once the template is cached: the rig puts its body on in the same turn)
  await loadTemplate(url, v4 ? v4BodyLength(CAR, given.chassis) : 1);
  await new Promise((r) => setTimeout(r, 0));
  rig.root.updateMatrixWorld(true);
  return rig;
}

/** The driver's hands every car without a driver of its own shares; null where this copy hasn't the file */
async function driverTemplate(): Promise<SharedDriverTemplate | null> {
  const file = `public${SHARED_DRIVER_URL}`;
  if (!hasFile(file)) return null;
  const gltf = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((resolve, reject) => new GLTFLoader().parse(textureless(readFileSync(file)), "", resolve, reject));
  return extractSharedDriverTemplate(gltf);
}

/** Where the two hands grip, in the steering wheel's frame at rest: straight ahead, then with the wheel 90 deg right */
function gripsOf(rig: Rig, driver: SharedDriverTemplate): THREE.Vector3[] {
  const frame = rig.root.getObjectByName("PORTED_BODY")!;
  const wheel = rig.root.getObjectByName("STEER")!;
  const eye = rig.getCameraAnchors()!.cockpit.pos.clone().sub(frame.position);
  const hands = createSharedDriverHands(driver, { helmet: new THREE.Vector3(eye.x, eye.y + 0.005, eye.z - 0.055), wheel, frame, opponent: true });
  frame.add(hands.group);
  const { boneNames, gripInHandL, gripInHandR } = driver.metadata;
  const at: THREE.Vector3[] = [];
  for (const rim of [0, Math.PI / 2]) {
    for (let i = 0; i < 60; i++) hands.update(rim, null, 1 / 60);
    rig.root.updateMatrixWorld(true);
    for (const [bone, grip] of [[boneNames.handL, gripInHandL], [boneNames.handR, gripInHandR]] as const) {
      at.push(wheel.worldToLocal(hands.group.getObjectByName(bone)!.localToWorld(new THREE.Vector3(...grip))));
    }
  }
  hands.dispose();
  return at;
}

/** A node's meshes' vertices in the car's frame (its origin on the road under the centre of gravity) */
function verticesOf(rig: Rig, name: string, visit: (v: THREE.Vector3) => void): number {
  const node = rig.root.getObjectByName(name);
  let n = 0;
  node?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.getAttribute("position");
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++, n++) visit(v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
  });
  return n;
}
const boxOf = (rig: Rig, name: string) => {
  const box = new THREE.Box3();
  verticesOf(rig, name, (v) => box.expandByPoint(v));
  return box;
};
const sizeOf = (rig: Rig, name: string) => boxOf(rig, name).getSize(new THREE.Vector3());
const centreOf = (rig: Rig, name: string) => boxOf(rig, name).getCenter(new THREE.Vector3());

/** Heights over the hub an arch's middle is read at (m): its two sides, below where its top closes over the tyre */
const ARCH_HEIGHTS = [0, 0.05, 0.1, 0.15, 0.2];

/** Middle of a wheel's arch along the car: between the bodywork's edges ahead of and behind the wheel, over the heights */
function archMiddle(rig: Rig, side: "LF" | "RF" | "LR" | "RR"): number {
  const hub = rig.root.getObjectByName(`PORTED_STEER_${side}`)!.getWorldPosition(new THREE.Vector3());
  return ARCH_HEIGHTS.reduce((sum, up) => sum + archMiddleAt(rig, hub.clone().setY(hub.y + up)), 0) / ARCH_HEIGHTS.length;
}

function archMiddleAt(rig: Rig, hub: THREE.Vector3): number {
  let ahead = Infinity;
  let behind = -Infinity;
  const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  rig.root.getObjectByName("BODY")!.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : pos.count;
    for (let f = 0; f + 2 < count; f += 3) {
      for (let k = 0; k < 3; k++) tri[k].fromBufferAttribute(pos, index ? index.getX(f + k) : f + k).applyMatrix4(mesh.matrixWorld);
      for (let k = 0; k < 3; k++) {
        const a = tri[k];
        const b = tri[(k + 1) % 3];
        if (a.y === b.y || (a.y - hub.y) * (b.y - hub.y) > 0) continue;
        const t = (hub.y - a.y) / (b.y - a.y);
        // The body's outer skin beside the wheel, not the liner inside it
        if (Math.sign(hub.x) * (a.x + t * (b.x - a.x)) < 0.8) continue;
        const z = a.z + t * (b.z - a.z);
        if (Math.abs(z - hub.z) > 0.8) continue;
        if (z > hub.z) ahead = Math.min(ahead, z);
        else behind = Math.max(behind, z);
      }
    }
  });
  return 0.5 * (ahead + behind);
}

async function checkCar(what: string, url: string, real: boolean): Promise<void> {
  console.log(what);
  const chassis = VEHICLE_MODELS[CAR].rigConfig.chassis;
  const k = v4BodyLength(CAR, chassis);
  const v3 = await rigOf(url, false);
  /** Everything V3 draws, by vertex: read again after V4's car was made from the same model */
  const drawn = (rig: Rig) => {
    let sum = 0;
    let n = 0;
    n = verticesOf(rig, "PORTED_CAR_RIG", (v) => (sum = (sum * 31 + v.x * 7 + v.y * 3 + v.z) % 1e6)) || verticesOf(rig, "PORTED_BODY", (v) => (sum = (sum * 31 + v.x * 7 + v.y * 3 + v.z) % 1e6));
    return `${n} ${sum}`;
  };
  const before = drawn(v3);
  const v4 = await rigOf(url, true);
  check("the game's own physics draws the model as it is, V4's car made beside it", drawn(v3) === before && drawn(await rigOf(url, false)) === before);
  const template = (await loadTemplate(url))!;
  const v3Extras = portedCarRoot(template).userData as { wheelCentres: Record<string, number[]> };
  check("the model's own axles are left as they are", Math.abs(v3Extras.wheelCentres.WHEEL_LF[2] - 1.283) < 1e-3, String(v3Extras.wheelCentres.WHEEL_LF[2]));

  // The wheels, on V4's axles and in the middle of the drawn arches
  const l = V4_WHEELBASE_M[CAR]!;
  const axle = { F: l * (1 - chassis.frontWeightFraction), R: -l * chassis.frontWeightFraction };
  for (const side of ["LF", "RF", "LR", "RR"] as const) {
    const wheel = centreOf(v4, `PORTED_SPIN_${side}`).z;
    const physics = side[1] === "F" ? axle.F : axle.R;
    const arch = archMiddle(v4, side);
    check(`${side}: the wheel is within 1 cm of the middle of its arch`, Math.abs(wheel - arch) < 0.01, `wheel ${wheel.toFixed(4)}, arch ${arch.toFixed(4)}: ${mm(wheel - arch)}; V3 ${mm(centreOf(v3, `PORTED_SPIN_${side}`).z - archMiddle(v3, side))}`);
    check(`${side}: ... and of V4's axle`, Math.abs(wheel - physics) < 0.01, `axle ${physics.toFixed(4)}: ${mm(wheel - physics)}`);
    const [a, b] = [sizeOf(v3, `PORTED_SPIN_${side}`), sizeOf(v4, `PORTED_SPIN_${side}`)];
    check(`${side}: the wheel is as round as it was`, a.distanceTo(b) < 1e-5, `${mm(b.y)} high, ${mm(b.z)} long`);
  }

  // The body
  const [was, now] = [boxOf(v3, "BODY"), boxOf(v4, "BODY")];
  const length = now.max.z - now.min.z;
  check("the body is within 3 cm of the real car's 4.73 m", Math.abs(length - 4.73) < 0.03, `${length.toFixed(3)} m, V3 ${(was.max.z - was.min.z).toFixed(3)} m`);
  check("as wide as it was", Math.abs(now.max.x - was.max.x) < 1e-5 && Math.abs(now.min.x - was.min.x) < 1e-5);
  check("at the same height over the road", Math.abs(now.min.y - was.min.y) < 0.002 && Math.abs(now.max.y - was.max.y) < 0.002, mm(now.min.y - was.min.y));

  // The steering wheel and the driver behind it
  const eye = (rig: Rig) => rig.getCameraAnchors()!.cockpit.pos;
  const [rimWas, rimNow] = [sizeOf(v3, "STEER"), sizeOf(v4, "STEER")];
  check("the steering wheel is as round as it was", rimWas.distanceTo(rimNow) < 1e-5);
  const [reachWas, reachNow] = [centreOf(v3, "STEER").z - eye(v3).z, centreOf(v4, "STEER").z - eye(v4).z];
  check("the steering wheel is as much further from the eye as the cabin is longer", Math.abs(reachNow - k * reachWas) < 0.005, `${mm(reachWas)} then ${mm(reachNow)}`);
  check("the eye sits where it did in the cabin", Math.abs(eye(v4).z - k * eye(v3).z) < 1e-6 && Math.abs(eye(v4).x - eye(v3).x) < 1e-9, `${eye(v3).z.toFixed(3)} then ${eye(v4).z.toFixed(3)}`);
  const helmet = (rig: Rig) => {
    const at: THREE.Vector3[] = [];
    rig.root.getObjectByName("PORTED_BODY")!.children.forEach((c) => at.push(c.position.clone()));
    return at.find((p) => Math.abs(p.x - eye(rig).x) < 1e-6 && Math.abs(p.y - (eye(rig).y - rig.root.getObjectByName("PORTED_BODY")!.position.y + 0.005)) < 1e-6);
  };
  const back = eye(v4).z - v4.root.getObjectByName("PORTED_BODY")!.position.z - (helmet(v4)?.z ?? NaN);
  check("the driver's helmet is round the eye", Math.abs(back - 0.055) < 1e-6, mm(back));

  // The driver's hands, where this copy has them: on the rim at the same place, straight ahead and at half a turn
  const driver = await driverTemplate();
  if (driver) {
    const [a, b] = [gripsOf(v3, driver), gripsOf(v4, driver)];
    const off = Math.max(...b.map((p, i) => p.distanceTo(a[i])));
    check("the driver's hands hold the steering wheel where they did", b.length === 4 && off < 0.005, `${mm(off)} apart at most`);
  } else noteSkip("the driver's hands", `public${SHARED_DRIVER_URL}`);

  // The dash view: its lens as far past the wheel, and the chase view as far behind the rear axle
  const lens = (rig: Rig, bodyLength: number) => new OnboardViews().resolve(rig.getCameraAnchors()!, "dash", CAR, undefined, false, bodyLength)!.pos.z;
  const clear = [lens(v3, 1) - boxOf(v3, "STEER").max.z, lens(v4, k) - boxOf(v4, "STEER").max.z];
  check("the dash view's lens is clear of the steering wheel", clear[1] > clear[0], `${mm(clear[0])} then ${mm(clear[1])}`);
  const chase = (rig: Rig) => rig.getCameraAnchors()!.nearChase.pos.z - centreOf(rig, "PORTED_SPIN_LR").z;
  check("the chase view keeps its distance to the rear axle", Math.abs(chase(v4) - chase(v3)) < 1e-4);

  // The mirrors
  for (const name of real ? ["MIRROR_0", "MIRROR_1", "MIRROR_2"] : ["MIRROR_1"]) {
    const [a, b] = [boxOf(v3, name), boxOf(v4, name)];
    const middle = (x: THREE.Box3) => 0.5 * (x.min.z + x.max.z);
    check(`${name}: its glass keeps its shape and angle`, a.getSize(new THREE.Vector3()).distanceTo(b.getSize(new THREE.Vector3())) < 1e-5);
    check(`${name}: ... in its housing`, Math.abs(middle(b) - k * middle(a)) < 0.001, mm(middle(b) - k * middle(a)));
  }

  // The display's texts, on the display
  const items = (rig: Rig) => (rig.root.getObjectByName("STEER")!.userData.digitalItems as { frame: number[] }[]).map((i) => i.frame[14] + rig.root.getObjectByName("PORTED_BODY")!.position.z);
  check("the display's texts move with it", items(v4).length > 0 && items(v4).every((z, i) => Math.abs(z - k * items(v3)[i]) < 1e-6));

  if (real) {
    // The lamps' flares, for an opponent (placed from the profile) and for the player (found from the lit meshes)
    const flares = (rig: Rig, bodyLength: number) => {
      const h = new CarHeadlights(CAR, { spotCount: 0, bodyLength });
      h.attach(rig.chassisGroup);
      const z = h.group.children.filter((c) => (c as THREE.Sprite).isSprite).map((c) => c.position.z);
      return [Math.max(...z), Math.min(...z)];
    };
    const lamps = { front: centreOf(v4, "LIGHTS_FRONT_0").z, rear: centreOf(v4, "LIGHTS_REAR_BRAKE").z };
    const [a, b] = [flares(v3, 1), flares(v4, k)];
    check("the lamps shine from where they are", Math.abs(b[0] - k * a[0]) < 0.001 && Math.abs(b[1] - k * a[1]) < 0.001, `front ${b[0].toFixed(3)} (lamp ${lamps.front.toFixed(3)}), rear ${b[1].toFixed(3)} (lamp ${lamps.rear.toFixed(3)}); V3 ${a.map((z) => z.toFixed(3)).join(", ")}`);
  }
  for (const rig of [v3, v4]) rig.dispose();
}

async function main(): Promise<void> {
  console.log("V4's cars of another wheelbase");
  installPage();
  check("the GT-R GT1 at 2.780 m and the 934 at 2.270 m alone", JSON.stringify(V4_WHEELBASE_M) === JSON.stringify({ [CAR]: 2.78, "porsche-934-rsr": 2.27 }));
  for (const id of Object.keys(VEHICLE_MODELS) as VehicleModelId[]) {
    if (id in V4_WHEELBASE_M) continue;
    const config = VEHICLE_MODELS[id].rigConfig;
    if (v4RigConfig(id, config) !== config || v4BodyLength(id, config.chassis) !== 1) check(`${id} is drawn as it is`, false);
  }
  const given = VEHICLE_MODELS[CAR].rigConfig;
  const own = v4RigConfig(CAR, given);
  check(
    "the config keeps its own wheelbase and everything else",
    given.chassis.wheelbase === 2.59 && own.chassis.wheelbase === 2.78 && JSON.stringify({ ...own, chassis: { ...own.chassis, wheelbase: 2.59 } }) === JSON.stringify(given)
  );

  // The Rust table it goes by
  const rust = readFileSync("crates/lc-ai/src/v4_calibration.rs", "utf8");
  const table = /pub fn wheelbase_m\([\s\S]*?\n}/.exec(rust)?.[0];
  if (table) {
    const rows = [...table.matchAll(/"([\w-]+)" => Some\(([\d.]+)\)/g)].map((m) => [m[1], Number(m[2])]);
    check("as V4's own table has it", JSON.stringify(Object.fromEntries(rows)) === JSON.stringify(V4_WHEELBASE_M), JSON.stringify(rows));
  } else {
    console.log("  SKIP  V4's own table: these crates have no `wheelbase_m` yet");
  }

  await checkCar("A made-up car", MADE_UP, false);
  if (hasFile(`public${GLB}`) && existsSync(`public${GLB}`)) await checkCar("The GT-R GT1", GLB, true);
  else noteSkip(CAR, `public${GLB}`);

  console.log(`\nV4 body length: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

void main();
