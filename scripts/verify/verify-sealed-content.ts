/**
 * Sealed hosted models (docs/HOSTED-CONTENT.md): the container scripts/lib/content-seal.mjs seals (what
 * upload-hosted.mjs sends to R2) must open in the game (src/lib/sealed-content.ts, WebCrypto and DecompressionStream,
 * here as Node has them) to the same bytes, and the game's GLTFLoader (render/gltf-loader.ts) must load a sealed model
 * as it loads the plain one.
 *
 * 1. Round trip: random bytes, an empty file, a 5 MB file (several decompression slices) and a GLB (MODEL), sealed
 *    by the Node side and opened by the game's side, byte for byte; and the Node side opens its own.
 * 2. Plain passthrough: a file without the seal's magic comes back as the same buffer, untouched.
 * 3. Wrong key, no key, damaged files (a flipped ciphertext byte, a flipped IV byte, a flipped key id, a cut-off end) and a
 *    newer format each fail with their SealedContentError, never with a wrong result.
 * 4. The key's mask (next.config.ts to the bundle) gives the keys back and doesn't carry them as written; a key of the
 *    wrong size stops the build.
 * 5. The loader: the GLB sealed and plain load to the same scene (nodes, vertices); a sealed model in a build without
 *    the key fails its load with the reason.
 * 6. Browsers without DecompressionStream (three's fflate) open it the same.
 *
 *   npx tsx scripts/verify/verify-sealed-content.ts
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { anyCarById, BUILT_IN_CAR_IDS, type CarDefinition, type CarId } from "../../src/lib/cars/car-registry";
import { maskContentKeys, unmaskContentKeys } from "../../src/lib/content-key-mask";
import { importContentKeys, isSealed, openSealed, SealedContentError, type SealedProblem } from "../../src/lib/sealed-content";
// The Node side, as upload-hosted.mjs uses it
import * as node from "../lib/content-seal.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}

const ROOT = path.join(__dirname, "..", "..");
/**
 * The model the checks seal and load: the LC25's, a meshopt-compressed car as the site serves it, where this copy has it
 * (it is hosted on librecorsa.org, with the car), else the AM26 steering wheel's source model, in the repository
 */
const LC25 = path.join(ROOT, "public/cars/lc25-r2/model/lc25.glb");
const MODEL = existsSync(LC25) ? { file: LC25, what: "the LC25's GLB" } : { file: path.join(ROOT, "scripts/cars/sources/am26-steering-wheel.glb"), what: "the AM26 wheel's GLB" };

/** A fresh ArrayBuffer holding just these bytes, as a download arrives (a Buffer's own slice() shares its pool) */
const arrayBufferOf = (b: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return copy.buffer;
};
const same = (a: ArrayBuffer | Uint8Array, b: ArrayBuffer | Uint8Array): boolean => Buffer.from(a as ArrayBuffer).equals(Buffer.from(b as ArrayBuffer));

/** The SealedContentError reason a promise fails with ("ok" when it doesn't fail, "other" for any other error) */
async function reason(p: Promise<unknown>): Promise<SealedProblem | "ok" | "other"> {
  try {
    await p;
    return "ok";
  } catch (err) {
    return err instanceof SealedContentError ? err.problem : "other";
  }
}

/** A key whose id byte (first byte of its SHA-256) is `id`: another key the container can't tell apart by its id */
function keyWithId(id: number, not: Buffer): Buffer {
  for (;;) {
    const k = randomBytes(32);
    if (node.keyId(k) === id && !k.equals(not)) return k;
  }
}

/** A key whose id byte is none of these keys' */
function keyApartFrom(...keys: Buffer[]): Buffer {
  const ids = new Set(keys.map((k) => node.keyId(k)));
  for (;;) {
    const k = randomBytes(32);
    if (!ids.has(node.keyId(k))) return k;
  }
}

// three's GLTFLoader reads the image URL helpers from `self`
(globalThis as unknown as { self?: unknown }).self ??= globalThis;

/** Images replaced by small stand-ins (Node has no image decoder) */
const standInImages = (parser: GLTFParser) => {
  (parser as unknown as { textureLoader: unknown }).textureLoader = {
    isImageBitmapLoader: false,
    load(_url: string, onLoad: (t: THREE.Texture) => void) {
      const tex = new THREE.Texture();
      tex.image = { width: 4, height: 4 };
      onLoad(tex);
    },
  };
  return { name: "verify_stand_in_images" };
};

/** Node names in order and the total vertex count of a scene */
function shape(root: THREE.Object3D): { names: string; vertices: number } {
  const names: string[] = [];
  let vertices = 0;
  root.traverse((o) => {
    names.push(o.name);
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g?.attributes?.position) vertices += g.attributes.position.count;
  });
  return { names: names.join("|"), vertices };
}

async function main(): Promise<void> {
  const key = randomBytes(32);
  const otherKey = randomBytes(32);
  // The build's key, as next.config.ts hands it to the bundle: the loader below opens with it
  process.env.LC_CONTENT_SEAL = maskContentKeys(`${otherKey.toString("base64")},${key.toString("base64")}`);
  const ring = await importContentKeys([new Uint8Array(key)]);

  // 1. Round trip
  console.log(`The model: ${path.relative(ROOT, MODEL.file)}`);
  const glb = readFileSync(MODEL.file);
  const compressible = Buffer.alloc(5 * 1024 * 1024);
  for (let i = 0; i < compressible.length; i++) compressible[i] = (i * 7 + (i >> 9)) & 0xff;
  const samples: [string, Buffer][] = [
    ["random bytes (64 KB)", randomBytes(64 * 1024)],
    ["an empty file", Buffer.alloc(0)],
    ["5 MB, several decompression slices", compressible],
    [MODEL.what, glb],
  ];
  for (const [what, plain] of samples) {
    const sealed = node.seal(plain, key);
    const opened = await openSealed(arrayBufferOf(sealed), ring);
    check(`Round trip, ${what}: the game opens the Node side's seal to the same bytes`, same(opened, plain), `${plain.length} B, sealed ${sealed.length} B`);
    check(`Round trip, ${what}: the Node side opens it too`, node.open(sealed, [key]).equals(plain));
    check(`Round trip, ${what}: --dry-run's size is the sealed size`, node.sealedSize(plain) === sealed.length);
  }
  const sealedGlb = node.seal(glb, key);
  check("A sealed GLB carries no glTF header or JSON a tool could read", !sealedGlb.includes(Buffer.from("glTF")) && !sealedGlb.includes(Buffer.from('"asset"')));
  check("A sealed GLB is smaller than the GLB (compressed before it is encrypted)", sealedGlb.length < glb.length, `${glb.length} → ${sealedGlb.length} B`);
  check("Two seals of one file differ (a new IV each time)", !node.seal(glb, key).equals(sealedGlb));
  check("Both sides tell a sealed file by its magic", isSealed(sealedGlb) && node.isSealed(sealedGlb) && !isSealed(glb) && !node.isSealed(glb));

  // 2. Plain passthrough
  const plainBuffer = arrayBufferOf(glb);
  const passed = await openSealed(plainBuffer, []);
  check("A plain GLB passes through as the same buffer, with no key at all", passed === plainBuffer && same(passed, glb));
  const short = arrayBufferOf(Buffer.from("LCE1"));
  check("A file too short to be a container passes through", (await openSealed(short, [])) === short);

  // 3. Failures
  check("No key in the build: no-key", (await reason(openSealed(arrayBufferOf(sealedGlb), []))) === "no-key");
  const strangers = await importContentKeys([new Uint8Array(keyApartFrom(key))]);
  check("Only a key with another id: wrong-key", (await reason(openSealed(arrayBufferOf(sealedGlb), strangers))) === "wrong-key");
  const lookalike = await importContentKeys([new Uint8Array(keyWithId(node.keyId(key), key))]);
  check("A different key with the same id byte: damaged (the tag doesn't match), not a wrong result", (await reason(openSealed(arrayBufferOf(sealedGlb), lookalike))) === "damaged");
  const withLookalike = await importContentKeys([new Uint8Array(keyWithId(node.keyId(key), key)), new Uint8Array(key)]);
  check("Two keys with the same id byte: the right one still opens it", (await reason(openSealed(arrayBufferOf(sealedGlb), withLookalike))) === "ok");
  const flip = (at: number) => {
    const b = Buffer.from(sealedGlb);
    b[at] ^= 0x01;
    return arrayBufferOf(b);
  };
  check("A flipped ciphertext byte: damaged", (await reason(openSealed(flip(sealedGlb.length >> 1), ring))) === "damaged");
  check("A flipped IV byte: damaged", (await reason(openSealed(flip(9), ring))) === "damaged");
  check("A flipped tag byte: damaged", (await reason(openSealed(flip(sealedGlb.length - 1), ring))) === "damaged");
  check("A flipped key id: wrong-key", (await reason(openSealed(flip(5), ring))) === "wrong-key");
  check("A cut-off download: damaged", (await reason(openSealed(arrayBufferOf(sealedGlb.subarray(0, sealedGlb.length - 1000)), ring))) === "damaged");
  const newer = Buffer.from(sealedGlb);
  newer[4] = 2;
  check("A newer format: format", (await reason(openSealed(arrayBufferOf(newer), ring))) === "format");
  let nodeRefused = 0;
  for (const bad of [flip(sealedGlb.length >> 1), flip(9), arrayBufferOf(sealedGlb.subarray(0, sealedGlb.length - 1000))]) {
    try {
      node.open(Buffer.from(bad), [key]);
    } catch {
      nodeRefused++;
    }
  }
  check("The Node side refuses the damaged files too", nodeRefused === 3);
  let refusedStranger = false;
  try {
    node.open(sealedGlb, [otherKey]);
  } catch {
    refusedStranger = true;
  }
  check("The Node side refuses another key", refusedStranger);

  // 4. The key's mask
  const masked = maskContentKeys(`${key.toString("base64")}, ${otherKey.toString("base64url")}`);
  const unmasked = unmaskContentKeys(masked);
  check("The mask gives both keys back, in order", unmasked.length === 2 && same(unmasked[0], key) && same(unmasked[1], otherKey));
  check("The masked form doesn't carry a key as written (base64 or hex)", ![key, otherKey].some((k) => masked.includes(k.toString("base64").slice(0, 16)) || masked.includes(k.toString("hex").slice(0, 16))));
  check("No key: an empty mask, and no keys from it", maskContentKeys(undefined) === "" && maskContentKeys("  ") === "" && unmaskContentKeys("").length === 0);
  let refusedShort = false;
  try {
    maskContentKeys(randomBytes(16).toString("base64"));
  } catch {
    refusedShort = true;
  }
  check("A 16-byte key stops the build", refusedShort);
  check("The Node side reads the same key list", node.parseKeys(`${key.toString("base64")},${otherKey.toString("base64url")}`).every((k, i) => k.equals([key, otherKey][i])));

  // 5. The loader
  const { createGltfLoader } = await import("../../src/lib/render/gltf-loader");
  const plainScene = (await createGltfLoader().register(standInImages).parseAsync(arrayBufferOf(glb), "")).scene;
  const sealedScene = (await createGltfLoader().register(standInImages).parseAsync(arrayBufferOf(sealedGlb), "")).scene;
  const a = shape(plainScene);
  const b = shape(sealedScene);
  check(`The loader loads ${MODEL.what} sealed to the same scene as the plain one`, a.names === b.names && a.vertices === b.vertices && a.vertices > 0, `${a.vertices} vertices`);
  const foreign = node.seal(glb, keyApartFrom(key, otherKey));
  const foreignLoad = await reason(createGltfLoader().register(standInImages).parseAsync(arrayBufferOf(foreign), ""));
  check("A model sealed with a key the build doesn't have fails its load with the reason", foreignLoad === "wrong-key");

  // 6. Without DecompressionStream
  const g = globalThis as { DecompressionStream?: unknown };
  const saved = g.DecompressionStream;
  delete g.DecompressionStream;
  try {
    const opened = await openSealed(arrayBufferOf(sealedGlb), ring);
    check("Without DecompressionStream (three's fflate), the same bytes", same(opened, glb));
  } finally {
    g.DecompressionStream = saved;
  }

  // 7. Models made from Creative Commons models stay plain: a CC 4.0 licence doesn't allow sealing them
  // A car without its own model wears the LC26's body, or the LC25's (as drive-session.ts picks it)
  const modelOf = (car: CarDefinition): string =>
    (car.modelUrl ?? (car.physics === "lc25" ? "/cars/lc25-r2/model/lc25.glb" : "/cars/f12026/model/f12026.glb")).replace(/^\//, "");
  const ccFolders = new Set<string>();
  // Every car of the game's own, listed in this copy or not: each is hosted
  for (const car of [...BUILT_IN_CAR_IDS].map((id) => anyCarById(id as CarId)!)) {
    const model = modelOf(car);
    const cc = [car.credit.license, car.modelSource?.license].some((l) => l?.startsWith("CC BY"));
    if (cc) ccFolders.add(`${model.split("/").slice(0, 2).join("/")}/`);
    check(
      `${car.id}: its model ${cc ? "stays plain (Creative Commons)" : "is sealed"}`,
      node.staysPlain(model) === cc,
      `${model}, ${car.modelSource?.license ?? car.credit.license}`
    );
  }
  for (const entry of node.PLAIN_MODELS.filter((p) => p.startsWith("cars/"))) {
    check(`${entry} in PLAIN_MODELS is a Creative Commons car's folder`, ccFolders.has(entry));
  }
  check("RISE Motordrome's trees (CC BY 4.0) stay plain", node.staysPlain("tracks/rwanda_official/scenery/foliage.glb"));
  check("RISE Motordrome itself (all rights reserved) is sealed", !node.staysPlain("tracks/rwanda_official/rwanda_official.glb"));
  check("the SpeedVegas kart circuit (CC BY 4.0 props) stays plain", node.staysPlain("tracks/speedvegas_kart/speedvegas_kart.glb"));
  check(
    "Shanghai and its layouts (CC BY-NC-SA 4.0) stay plain",
    ["shanghai/shanghai.shared.0.glb", "shanghai/scenery/trees.glb", "shanghai_east3/shanghai_east3.layout.0.glb"].every((f) => node.staysPlain(`tracks/${f}`))
  );

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll sealed-content checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
