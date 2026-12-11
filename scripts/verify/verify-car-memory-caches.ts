/**
 * Unit tests for bounded per-module LRU caches, ImageBitmap/canvas texture disposal,
 * carTextureBudget() registration under `?carmem=light`, and complete car rig disposal.
 *
 *   node scripts/verify/run-verify.mjs car-memory-caches
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  clearTextureCache,
  disposeTemplate,
  disposeTexture,
  disposeTree,
  evictTextureLru,
  isTextureRetained,
  releaseTexture,
  retainTexture,
} from "../../src/lib/render/dispose-tree";
import { clearLmdhLiveryCache, getLmdhLiveryAtlasTexture, LMDH_LIVERIES } from "../../src/lib/render/lmdh-livery-painter";
import { clearLcGt3LiveryCache, getLcGt3LiveryAtlasTexture, LC_GT3_LIVERIES } from "../../src/lib/render/lc-gt3-livery-painter";
import { clearLianaLiveryCache, getLianaLiveryAtlasTexture, LIANA_LIVERIES } from "../../src/lib/render/liana-livery-painter";
import { clearGt3LiveryCache, getGt3LiveryAtlasTexture, GT3_LIVERIES } from "../../src/lib/render/gt3-livery-painter";
import {
  clearPortedTemplateCache,
  clearSkinTextureCache,
  createPortedCarRig,
  loadTemplate as loadPortedTemplate,
} from "../../src/lib/ported-car-model";
import {
  attachLc26Model,
  clearLc26TemplateCache,
  evictLc26Template,
  loadLc26Template,
} from "../../src/lib/lc26-car-model";
import {
  clearGt3TemplateCache,
  createGt3CarRig,
  loadGt3Cockpit,
  loadGt3Template,
} from "../../src/lib/gt3-car-model";
import { LC26_CHASSIS } from "../../src/lib/sim/lc26-data";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

/** Minimal mock 2D canvas + context sufficient for procedural livery painters in Node */
function makeMockCanvas() {
  const noop = () => {};
  const grad = { addColorStop: noop };
  const ctx: Record<string, unknown> = {
    canvas: null,
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    measureText: () => ({ width: 10 }),
    setLineDash: noop,
    getLineDash: () => [],
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    createConicGradient: () => grad,
    createPattern: () => ({}),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: (kind: string) => (kind === "2d" ? ctx : null),
  };
  ctx.canvas = canvas;
  return canvas;
}

function setWindowSearch(search: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { search },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
  };
}

function installMockDocument(): void {
  const makeEl = (tag: string) => {
    if (tag === "canvas") return makeMockCanvas();
    return {
      addEventListener: () => {},
      removeEventListener: () => {},
      src: "",
    };
  };
  (globalThis as unknown as { document: unknown }).document = {
    referrer: "",
    createElement: makeEl,
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
  };
}

function makeFakeBitmap(width = 512, height = 512) {
  let closed = false;
  return {
    width,
    height,
    get closed() {
      return closed;
    },
    close() {
      closed = true;
    },
  };
}

function trackDispose<T extends { dispose: () => void }>(obj: T): { obj: T; count: () => number } {
  let calls = 0;
  const orig = obj.dispose.bind(obj);
  obj.dispose = () => {
    calls++;
    orig();
  };
  return { obj, count: () => calls };
}

/** Builds a minimal ported car GLB scene with tilted wheel geometry, skin material, and ImageBitmap texture */
function makeSyntheticPortedScene(tag: string, tiltWheel = false) {
  const scene = new THREE.Group();
  const car = new THREE.Group();
  car.name = "CAR";
  car.userData = {
    wheelCentres: {
      WHEEL_LF: [0.8, 0.35, 1.4],
      WHEEL_RF: [-0.8, 0.35, 1.4],
      WHEEL_LR: [0.8, 0.35, -1.4],
      WHEEL_RR: [-0.8, 0.35, -1.4],
    },
    tyreRadius: { LF: 0.35, RF: 0.35, LR: 0.35, RR: 0.35 },
    tyreHalfWidth: { LF: 0.15, RF: 0.15, LR: 0.15, RR: 0.15 },
    cameras: {
      cockpit: { pos: [0, 0.9, 0.1], pitchDeg: -4, fov: 58 },
    },
    skinMaps: { BODY_PAINT: "skin.png" },
  };
  scene.add(car);

  const bitmap = makeFakeBitmap(1024, 1024);
  const map = new THREE.Texture(bitmap as unknown as TexImageSource);
  const mapTracker = trackDispose(map);

  const body = new THREE.Group();
  body.name = "BODY";
  const bodyGeo = new THREE.BoxGeometry(1.6, 0.6, 4.0);
  const bodyGeoTracker = trackDispose(bodyGeo);
  const bodyMat = new THREE.MeshStandardMaterial({ name: "BODY_PAINT", map });
  const bodyMatTracker = trackDispose(bodyMat);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.name = `BODY_SHELL_${tag}`;
  body.add(bodyMesh);

  const steer = new THREE.Group();
  steer.name = "STEER";
  const steerMesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.1), new THREE.MeshStandardMaterial({ name: "STEER_MAT" }));
  steer.add(steerMesh);
  body.add(steer);
  car.add(body);

  let replacedWheelGeoTracker: { count: () => number } | null = null;
  for (const [name, pos] of Object.entries(car.userData.wheelCentres as Record<string, [number, number, number]>)) {
    const wheel = new THREE.Group();
    wheel.name = name;
    wheel.position.set(...pos);
    // Cylinder oriented along X (tyre axle)
    const tyreGeo = new THREE.CylinderGeometry(0.35, 0.35, 0.25, 16);
    tyreGeo.rotateZ(Math.PI / 2);
    if (tiltWheel && name === "WHEEL_LF") {
      // Bake 5 deg camber tilt so alignWheelAxles clones and replaces this geometry
      tyreGeo.rotateZ(THREE.MathUtils.degToRad(5));
      replacedWheelGeoTracker = trackDispose(tyreGeo);
    }
    const tyreMesh = new THREE.Mesh(tyreGeo, new THREE.MeshStandardMaterial({ name: `${name}_TYRE_MAT` }));
    tyreMesh.name = `${name}_TYRE`;
    wheel.add(tyreMesh);
    car.add(wheel);
  }

  return { scene, bitmap, mapTracker, bodyGeoTracker, bodyMatTracker, replacedWheelGeoTracker };
}

/** Builds a minimal LC26 scene with brake discs and LED_RPM_0 shift lights */
function makeSyntheticLc26Scene() {
  const scene = new THREE.Group();
  const root = new THREE.Group();
  root.name = "LC26";
  root.userData = {
    wheelCentres: {
      WHEEL_LF: [0.8, 0.36, 1.8],
      WHEEL_RF: [-0.8, 0.36, 1.8],
      WHEEL_LR: [0.8, 0.36, -1.8],
      WHEEL_RR: [-0.8, 0.36, -1.8],
    },
    tyreRadius: { LF: 0.36, RF: 0.36, LR: 0.36, RR: 0.36 },
  };
  scene.add(root);

  const body = new THREE.Group();
  body.name = "BODY";
  const bodyGeo = new THREE.BoxGeometry(1.4, 0.5, 4.5);
  const bodyGeoTracker = trackDispose(bodyGeo);
  const bitmap = makeFakeBitmap(512, 512);
  const bodyTex = new THREE.Texture(bitmap as unknown as TexImageSource);
  const bodyTexTracker = trackDispose(bodyTex);
  const bodyMat = new THREE.MeshStandardMaterial({ name: "EXT_PAINT_PRIMARY", map: bodyTex });
  const bodyMatTracker = trackDispose(bodyMat);
  body.add(new THREE.Mesh(bodyGeo, bodyMat));

  const ledGroup = new THREE.Group();
  ledGroup.name = "LED_RPM_0";
  for (let i = 0; i < 3; i++) {
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), new THREE.MeshStandardMaterial({ name: `LED_${i}` }));
    led.name = `LED_${i}`;
    ledGroup.add(led);
  }
  body.add(ledGroup);
  root.add(body);

  for (const side of ["LF", "RF", "LR", "RR"] as const) {
    const wheel = new THREE.Group();
    wheel.name = `WHEEL_${side}`;
    const pos = root.userData.wheelCentres[`WHEEL_${side}`] as [number, number, number];
    wheel.position.set(...pos);
    const tyre = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.72, 0.72), new THREE.MeshStandardMaterial({ name: `TYRE_${side}` }));
    tyre.name = `WHEEL_${side}_TYRE`;
    wheel.add(tyre);
    root.add(wheel);

    const disc = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.3), new THREE.MeshStandardMaterial({ name: `DISC_${side}_MAT` }));
    disc.name = `DISC_${side}`;
    disc.position.set(...pos);
    root.add(disc);
  }

  return { scene, bitmap, bodyGeoTracker, bodyMatTracker, bodyTexTracker };
}

/** Builds minimal GT3 exterior + cockpit scenes with shift LEDs, TC LED, and limiter LED */
function makeSyntheticGt3Scenes() {
  const exterior = new THREE.Group();
  const gt3 = new THREE.Group();
  gt3.name = "GT3";
  gt3.userData = {
    wheelCentres: {
      WHEEL_LF: [0.85, 0.34, 1.35],
      WHEEL_RF: [-0.85, 0.34, 1.35],
      WHEEL_LR: [0.85, 0.34, -1.35],
      WHEEL_RR: [-0.85, 0.34, -1.35],
    },
    tyreRadius: { LF: 0.34, RF: 0.34, LR: 0.34, RR: 0.34 },
    tyreHalfWidth: { LF: 0.16, RF: 0.16, LR: 0.16, RR: 0.16 },
  };
  exterior.add(gt3);

  const extBitmap = makeFakeBitmap(512, 512);
  const extTex = new THREE.Texture(extBitmap as unknown as TexImageSource);
  const body = new THREE.Group();
  body.name = "BODY";
  body.add(new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.4), new THREE.MeshStandardMaterial({ map: extTex })));
  gt3.add(body);

  for (const side of ["LF", "RF", "LR", "RR"] as const) {
    const wheel = new THREE.Group();
    wheel.name = `WHEEL_${side}`;
    wheel.position.set(...(gt3.userData.wheelCentres[`WHEEL_${side}`] as [number, number, number]));
    const tyre = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.68, 0.68), new THREE.MeshStandardMaterial());
    tyre.name = `WHEEL_${side}_TYRE`;
    wheel.add(tyre);
    gt3.add(wheel);
  }

  const cockpit = new THREE.Group();
  const cockpitRoot = new THREE.Group();
  cockpitRoot.name = "COCKPIT";
  cockpitRoot.userData = {
    leds: [
      { name: "LED_1", rpm: 5000, emissive: [0, 1, 0] },
      { name: "LED_2", rpm: 6000, emissive: [1, 0, 0] },
    ],
    ledBlinkRpm: 7200,
    steerLockDeg: 320,
  };
  cockpit.add(cockpitRoot);

  const cockpitBitmap = makeFakeBitmap(256, 256);
  const cockpitTex = new THREE.Texture(cockpitBitmap as unknown as TexImageSource);
  for (const name of ["LED_1", "LED_2", "LED_RPM_TC", "LED_RPM_LIMITER"]) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(0.02, 0.02, 0.02),
      new THREE.MeshStandardMaterial({ name: `${name}_MAT`, map: name === "LED_1" ? cockpitTex : null })
    );
    m.name = name;
    cockpitRoot.add(m);
  }
  return { exterior, cockpit, extBitmap, cockpitBitmap };
}

async function main(): Promise<void> {
  console.log("Car memory caches, texture budget & rig disposal");

  await check("disposeTexture calls tex.dispose(), closes ImageBitmap, zeroes canvas, and skips render targets", () => {
    const bm = makeFakeBitmap(512, 512);
    const bmTex = new THREE.Texture(bm as unknown as TexImageSource);
    const bmDisp = trackDispose(bmTex);
    disposeTexture(bmTex);
    assert.equal(bmDisp.count(), 1, "ImageBitmap texture must be disposed");
    assert.equal(bm.closed, true, "ImageBitmap.close() must be invoked");

    const canvas = makeMockCanvas();
    canvas.width = 1024;
    canvas.height = 1024;
    const canvasTex = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
    const canvasDisp = trackDispose(canvasTex);
    disposeTexture(canvasTex);
    assert.equal(canvasDisp.count(), 1, "CanvasTexture must be disposed");
    assert.equal(canvas.width, 0, "evicted canvas width must be zeroed");
    assert.equal(canvas.height, 0, "evicted canvas height must be zeroed");

    const rtTex = new THREE.Texture();
    (rtTex as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture = true;
    const rtDisp = trackDispose(rtTex);
    disposeTexture(rtTex);
    assert.equal(rtDisp.count(), 0, "render target texture must not be disposed");
  });

  await check("disposeTemplate disposes geometries, non-lcKeep materials, textures (with ImageBitmap.close), and preserves lcKeep", () => {
    const root = new THREE.Group();
    const bm = makeFakeBitmap(256, 256);
    const tex = new THREE.Texture(bm as unknown as TexImageSource);
    const texDisp = trackDispose(tex);
    const mat = new THREE.MeshStandardMaterial({ map: tex });
    const matDisp = trackDispose(mat);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const geoDisp = trackDispose(geo);
    root.add(new THREE.Mesh(geo, mat));

    const keepBm = makeFakeBitmap(128, 128);
    const keepTex = new THREE.Texture(keepBm as unknown as TexImageSource);
    const keepTexDisp = trackDispose(keepTex);
    const keepMat = new THREE.MeshStandardMaterial({ map: keepTex });
    keepMat.userData.lcKeep = true;
    const keepMatDisp = trackDispose(keepMat);
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), keepMat));

    const extraBm = makeFakeBitmap(64, 64);
    const extraTex = new THREE.Texture(extraBm as unknown as TexImageSource);
    const extraTexDisp = trackDispose(extraTex);

    disposeTemplate(root, [extraTex]);
    assert.equal(geoDisp.count(), 1, "template geometry must be disposed");
    assert.equal(matDisp.count(), 1, "template material must be disposed");
    assert.equal(texDisp.count(), 1, "template texture must be disposed");
    assert.equal(bm.closed, true, "template ImageBitmap must be closed");
    assert.equal(extraTexDisp.count(), 1, "extra texture must be disposed");
    assert.equal(extraBm.closed, true, "extra texture ImageBitmap must be closed");
    assert.equal(keepMatDisp.count(), 0, "lcKeep material must NOT be disposed");
    assert.equal(keepTexDisp.count(), 0, "lcKeep material texture must NOT be disposed");
    assert.equal(keepBm.closed, false, "lcKeep ImageBitmap must NOT be closed");
  });

  await check("disposeTree remains GPU-only and does not close ImageBitmap or zero canvases", () => {
    const root = new THREE.Group();
    const bm = makeFakeBitmap(256, 256);
    const tex = new THREE.Texture(bm as unknown as TexImageSource);
    const canvas = makeMockCanvas();
    canvas.width = 512;
    canvas.height = 512;
    const cTex = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: tex, roughnessMap: cTex })));
    disposeTree(root);
    assert.equal(bm.closed, false, "disposeTree must leave shared ImageBitmap open");
    assert.equal(canvas.width, 512, "disposeTree must leave shared canvas intact");
  });

  await check("evictTextureLru & clearTextureCache respect LRU order and retainTexture protection", () => {
    const cache = new Map<string, THREE.Texture>();
    const b1 = makeFakeBitmap();
    const b2 = makeFakeBitmap();
    const b3 = makeFakeBitmap();
    const t1 = new THREE.Texture(b1 as unknown as TexImageSource);
    const t2 = new THREE.Texture(b2 as unknown as TexImageSource);
    const t3 = new THREE.Texture(b3 as unknown as TexImageSource);
    cache.set("a", t1);
    cache.set("b", t2);
    cache.set("c", t3);

    retainTexture(t1);
    assert.equal(isTextureRetained(t1), true);
    evictTextureLru(cache, 2);
    assert.equal(cache.has("a"), true, "retained oldest entry must not be evicted");
    assert.equal(b1.closed, false, "retained entry bitmap must stay open");
    assert.equal(cache.has("b"), false, "oldest non-retained entry must be evicted");
    assert.equal(b2.closed, true, "evicted entry bitmap must be closed");

    clearTextureCache(cache);
    assert.equal(cache.has("a"), true, "clearTextureCache must not clear retained texture");
    assert.equal(cache.has("c"), false, "clearTextureCache must clear non-retained texture");
    assert.equal(b3.closed, true);

    releaseTexture(t1);
    clearTextureCache(cache);
    assert.equal(cache.size, 0);
    assert.equal(b1.closed, true);
  });

  await check("lmdh, lc-gt3, liana, and gt3 livery painters enforce bounded LRU caps and zero evicted canvases under ?carmem=light", () => {
    installMockDocument();
    setWindowSearch("?carmem=light");

    // Helper to test any procedural livery painter with >= 5 liveries (light cap = 4)
    const testPainter = (
      label: string,
      ids: string[],
      getAtlas: (id: string) => THREE.CanvasTexture | null,
      clear: () => void
    ) => {
      clear();
      assert.ok(ids.length >= 5, `${label}: need at least 5 liveries to test cap=4 (got ${ids.length})`);
      const created: THREE.CanvasTexture[] = [];
      for (let i = 0; i < 4; i++) {
        const tex = getAtlas(ids[i]);
        assert.ok(tex, `${label}: atlas ${ids[i]} should render`);
        created.push(tex);
      }
      // Touch entry 0 so entry 1 becomes the true LRU
      const hit0 = getAtlas(ids[0]);
      assert.equal(hit0, created[0], `${label}: entry 0 should be a cache hit`);

      // Load 5th livery -> should evict entry 1 (LRU), NOT entry 0
      const tex4 = getAtlas(ids[4]);
      assert.ok(tex4, `${label}: 5th atlas should render`);

      const c0 = created[0].image as { width: number; height: number };
      const c1 = created[1].image as { width: number; height: number };
      assert.ok(c0.width > 0 && c0.height > 0, `${label}: touched entry 0 must stay live`);
      assert.equal(c1.width, 0, `${label}: evicted LRU entry 1 canvas width must be zeroed`);
      assert.equal(c1.height, 0, `${label}: evicted LRU entry 1 canvas height must be zeroed`);

      // Re-fetching entry 1 should create a new texture instance
      const reloaded1 = getAtlas(ids[1]);
      assert.ok(reloaded1 && reloaded1 !== created[1], `${label}: evicted entry 1 must regenerate on next access`);

      clear();
      const c4 = tex4.image as { width: number; height: number };
      assert.equal(c4.width, 0, `${label}: clear() must zero remaining canvases`);
    };

    testPainter("lmdh", LMDH_LIVERIES.map((l) => l.id), getLmdhLiveryAtlasTexture, clearLmdhLiveryCache);
    testPainter("lc-gt3", LC_GT3_LIVERIES.map((l) => l.id), getLcGt3LiveryAtlasTexture, clearLcGt3LiveryCache);
    testPainter("gt3", GT3_LIVERIES.map((l) => l.id), getGt3LiveryAtlasTexture, clearGt3LiveryCache);

    // Liana may have fewer than 5 liveries; test caching + canvas zeroing on clear
    clearLianaLiveryCache();
    const lianaIds = LIANA_LIVERIES.map((l) => l.id);
    if (lianaIds.length >= 5) {
      testPainter("liana", lianaIds, getLianaLiveryAtlasTexture, clearLianaLiveryCache);
    } else {
      assert.ok(lianaIds.length >= 1, "liana must have at least 1 livery");
      const tex = getLianaLiveryAtlasTexture(lianaIds[0]);
      assert.ok(tex, "liana atlas should render");
      assert.equal(getLianaLiveryAtlasTexture(lianaIds[0]), tex, "liana atlas should hit cache");
      clearLianaLiveryCache();
      const c = tex.image as { width: number; height: number };
      assert.equal(c.width, 0, "liana clear() must zero canvas width");
      assert.equal(c.height, 0, "liana clear() must zero canvas height");
    }
  });

  // --- Patch GLTFLoader.prototype.register and loadAsync to test loaders, budgets, LRU, and rig disposal ---
  const origRegister = GLTFLoader.prototype.register;
  const origLoadAsync = GLTFLoader.prototype.loadAsync;
  const origFetch = globalThis.fetch;
  const origTextureLoadAsync = THREE.TextureLoader.prototype.loadAsync;

  const registeredPluginNames = new Map<string, string[]>();
  const sceneFactory = new Map<string, () => { scene: THREE.Group; animations: THREE.AnimationClip[]; parser?: unknown }>();
  const loadCalls: string[] = [];

  GLTFLoader.prototype.register = function (callback: unknown) {
    const list = ((this as unknown as { __testPlugins?: string[] }).__testPlugins ??= []);
    try {
      const plugin = (callback as (parser: unknown) => { name?: string })({ json: {} });
      if (plugin?.name) list.push(plugin.name);
    } catch {
      // ignore
    }
    return origRegister.call(this, callback as never);
  };

  GLTFLoader.prototype.loadAsync = async function (url: string) {
    loadCalls.push(url);
    const plugins = (this as unknown as { __testPlugins?: string[] }).__testPlugins ?? [];
    registeredPluginNames.set(url, [...plugins]);
    const factory = sceneFactory.get(url);
    if (!factory) throw new Error(`No synthetic scene registered for ${url}`);
    return factory() as never;
  };

  (globalThis as unknown as { fetch: unknown }).fetch = async () => ({ ok: true });

  try {
    await check("carTextureBudget() is registered on GT3 exterior, GT3 cockpit, and LC26 loaders under ?carmem=light only", async () => {
      await clearGt3TemplateCache();
      await clearLc26TemplateCache();

      const gt3Url = "/gt3/model/amg_gt3.glb";
      const cockpitUrl = "/gt3/model/amg_gt3_cockpit.glb";
      const lc26Url = "/cars/f12026/model/f12026.glb";

      sceneFactory.set(gt3Url, () => ({ scene: makeSyntheticGt3Scenes().exterior, animations: [] }));
      sceneFactory.set(cockpitUrl, () => ({ scene: makeSyntheticGt3Scenes().cockpit, animations: [] }));
      sceneFactory.set(lc26Url, () => ({ scene: makeSyntheticLc26Scene().scene, animations: [] }));

      setWindowSearch("?carmem=light");
      registeredPluginNames.clear();
      await loadGt3Template();
      await loadGt3Cockpit();
      await loadLc26Template(lc26Url);

      assert.ok(
        registeredPluginNames.get(gt3Url)?.includes("librecorsa_car_texture_budget"),
        `GT3 exterior must register carTextureBudget() under ?carmem=light (got ${JSON.stringify(registeredPluginNames.get(gt3Url))})`
      );
      assert.ok(
        registeredPluginNames.get(cockpitUrl)?.includes("librecorsa_car_texture_budget"),
        `GT3 cockpit must register carTextureBudget() under ?carmem=light (got ${JSON.stringify(registeredPluginNames.get(cockpitUrl))})`
      );
      assert.ok(
        registeredPluginNames.get(lc26Url)?.includes("librecorsa_car_texture_budget"),
        `LC26 loader must register carTextureBudget() under ?carmem=light (got ${JSON.stringify(registeredPluginNames.get(lc26Url))})`
      );

      await clearGt3TemplateCache();
      await clearLc26TemplateCache();

      setWindowSearch("?carmem=full");
      registeredPluginNames.clear();
      await loadGt3Template();
      await loadGt3Cockpit();
      await loadLc26Template(lc26Url);

      assert.ok(
        !registeredPluginNames.get(gt3Url)?.includes("librecorsa_car_texture_budget"),
        "GT3 exterior must NOT register carTextureBudget() under ?carmem=full"
      );
      assert.ok(
        !registeredPluginNames.get(cockpitUrl)?.includes("librecorsa_car_texture_budget"),
        "GT3 cockpit must NOT register carTextureBudget() under ?carmem=full"
      );
      assert.ok(
        !registeredPluginNames.get(lc26Url)?.includes("librecorsa_car_texture_budget"),
        "LC26 loader must NOT register carTextureBudget() under ?carmem=full"
      );

      await clearGt3TemplateCache();
      await clearLc26TemplateCache();
    });

    await check("ported-car-model templates enforce light LRU cap=2, close evicted ImageBitmaps, and dispose replaced wheel geometry", async () => {
      await clearPortedTemplateCache();
      setWindowSearch("?carmem=light");

      const sA = makeSyntheticPortedScene("A", true);
      const sB = makeSyntheticPortedScene("B", false);
      const sC = makeSyntheticPortedScene("C", false);
      sceneFactory.set("/cars/test-a.glb", () => ({ scene: sA.scene, animations: [] }));
      sceneFactory.set("/cars/test-b.glb", () => ({ scene: sB.scene, animations: [] }));
      sceneFactory.set("/cars/test-c.glb", () => ({ scene: sC.scene, animations: [] }));

      await loadPortedTemplate("/cars/test-a.glb");
      assert.equal(sA.replacedWheelGeoTracker?.count(), 1, "alignWheelAxles must dispose replaced wheel geometry");

      await loadPortedTemplate("/cars/test-b.glb");
      // Touch A so B is LRU
      await loadPortedTemplate("/cars/test-a.glb");
      // Loading C exceeds light cap=2 -> B should be evicted and its ImageBitmap closed
      await loadPortedTemplate("/cars/test-c.glb");
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(sB.bitmap.closed, true, "evicted LRU ported template B must close its ImageBitmap");
      assert.equal(sB.mapTracker.count(), 1, "evicted LRU ported template B must dispose its texture");
      assert.equal(sA.bitmap.closed, false, "recently touched template A must remain live");
      assert.equal(sC.bitmap.closed, false, "newest template C must remain live");

      await clearPortedTemplateCache();
      assert.equal(sA.bitmap.closed, true, "clearPortedTemplateCache must close template A ImageBitmap");
      assert.equal(sC.bitmap.closed, true, "clearPortedTemplateCache must close template C ImageBitmap");
    });

    await check("ported-car-model skinTextures enforce light LRU cap=8 and close evicted ImageBitmaps", async () => {
      await clearSkinTextureCache();
      await clearPortedTemplateCache();
      setWindowSearch("?carmem=light");

      const bitmaps: ReturnType<typeof makeFakeBitmap>[] = [];
      THREE.TextureLoader.prototype.loadAsync = async function () {
        const bm = makeFakeBitmap(512, 512);
        bitmaps.push(bm);
        return new THREE.Texture(bm as unknown as TexImageSource) as unknown as THREE.Texture<HTMLImageElement>;
      };

      const s = makeSyntheticPortedScene("SKIN", false);
      sceneFactory.set("/cars/test-skin.glb", () => ({ scene: s.scene, animations: [] }));
      const rig = createPortedCarRig({
        url: "/cars/test-skin.glb",
        chassis: {
          wheelbase: LC26_CHASSIS.wheelbase,
          frontWeightFraction: LC26_CHASSIS.frontWeightFraction,
          maxRoadWheelDeg: 22,
        },
        steerLockDeg: 360,
        floor: { frontAxleZ: 1.4, rearAxleZ: -1.4, frontY: 0, rearY: 0 },
        skin: { baseUrl: "/skins/s0" },
        shadowTwin: true,
      });
      // Wait for initial body + skin load
      await new Promise((r) => setTimeout(r, 15));
      for (let i = 1; i <= 9; i++) {
        await rig.setSkin?.({ baseUrl: `/skins/s${i}` });
      }
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(bitmaps.length, 10, "expected 10 skin textures loaded");
      assert.equal(bitmaps[0].closed, true, "oldest skin texture (s0) must be evicted and closed");
      assert.equal(bitmaps[1].closed, true, "second oldest skin texture (s1) must be evicted and closed");
      assert.equal(bitmaps[9].closed, false, "currently active skin texture (s9) must remain open");

      // Verify standInHelmet, standInFigure, and shadowTwin were attached before dispose()
      const bodyGroup = rig.chassisGroup.getObjectByName("PORTED_BODY");
      assert.ok(bodyGroup, "PORTED_BODY should be attached");
      assert.ok(bodyGroup.children.length >= 2, "stand-in helmet/figure/shadowTwin should be attached to bodyGroup");

      // Disposing the rig must delegate to clearBody(), detaching bodyGroup and releasing active template & skin refs
      rig.dispose();
      assert.equal(rig.chassisGroup.getObjectByName("PORTED_BODY"), undefined, "dispose() must detach PORTED_BODY via clearBody()");
      await clearSkinTextureCache();
      await clearPortedTemplateCache();
      assert.equal(bitmaps[9].closed, true, "after rig.dispose() + clearSkinTextureCache(), s9 must close");
      assert.equal(s.bitmap.closed, true, "after rig.dispose() + clearPortedTemplateCache(), template must close");
    });

    await check("lc26-car-model LRU eviction, evictLc26Template(), and attachLc26Model().dispose() release discMat and ledMats", async () => {
      await clearLc26TemplateCache();
      setWindowSearch("?carmem=light");

      const lc26 = makeSyntheticLc26Scene();
      const lc25 = makeSyntheticLc26Scene();
      sceneFactory.set("/cars/lc26.glb", () => ({ scene: lc26.scene, animations: [] }));
      sceneFactory.set("/cars/lc25.glb", () => ({ scene: lc25.scene, animations: [] }));

      const tpl26 = await loadLc26Template("/cars/lc26.glb");
      assert.ok(tpl26, "LC26 template should load");

      const root = new THREE.Group();
      const chassisGroup = new THREE.Group();
      root.add(chassisGroup);
      const inst = attachLc26Model(tpl26, root, chassisGroup, { chassis: LC26_CHASSIS });

      // Collect cloned discMat and ledMats created by attachLc26Model()
      const clonedDiscMats: { count: () => number }[] = [];
      const clonedLedMats: { count: () => number }[] = [];
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.name.startsWith("DISC_")) clonedDiscMats.push(trackDispose(mesh.material as THREE.Material));
        if (mesh.name.startsWith("LED_")) clonedLedMats.push(trackDispose(mesh.material as THREE.Material));
      });
      assert.equal(clonedDiscMats.length, 4, "expected 4 cloned brake disc materials");
      assert.equal(clonedLedMats.length, 3, "expected 3 cloned steering-wheel LED materials");

      // Loading LC25 while LC26 rig is active must NOT dispose LC26 template!
      await loadLc26Template("/cars/lc25.glb");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(lc26.bitmap.closed, false, "active LC26 template must not be evicted while rig is alive");

      // Disposing LC26 rig must dispose all cloned discMat and ledMats
      inst.dispose();
      assert.ok(clonedDiscMats.every((m) => m.count() === 1), "every cloned discMat must be disposed");
      assert.ok(clonedLedMats.every((m) => m.count() === 1), "every cloned ledMat must be disposed");

      // Now evicting LC26 template must succeed and close its ImageBitmap
      await evictLc26Template("/cars/lc26.glb");
      assert.equal(lc26.bitmap.closed, true, "evictLc26Template must dispose inactive LC26 template");

      await clearLc26TemplateCache();
      assert.equal(lc25.bitmap.closed, true, "clearLc26TemplateCache must dispose inactive LC25 template");
    });

    await check("createGt3CarRig().dispose() disposes cloned shift LEDs, TC LED, and limiter LED materials, and clearGt3TemplateCache() protects active rigs", async () => {
      await clearGt3TemplateCache();
      setWindowSearch("?carmem=light");

      const gt3 = makeSyntheticGt3Scenes();
      sceneFactory.set("/gt3/model/amg_gt3.glb", () => ({ scene: gt3.exterior, animations: [] }));
      sceneFactory.set("/gt3/model/amg_gt3_cockpit.glb", () => ({ scene: gt3.cockpit, animations: [] }));

      const rig = createGt3CarRig();
      await new Promise((r) => setTimeout(r, 20));

      const ledTrackers: { name: string; count: () => number }[] = [];
      rig.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (["LED_1", "LED_2", "LED_RPM_TC", "LED_RPM_LIMITER"].includes(mesh.name)) {
          ledTrackers.push({ name: mesh.name, ...trackDispose(mesh.material as THREE.Material) });
        }
      });
      assert.equal(ledTrackers.length, 4, "expected 4 cloned GT3 cockpit LED materials (2 shift + TC + limiter)");

      // Active rig must prevent template cache clear from disposing templates
      await clearGt3TemplateCache();
      assert.equal(gt3.extBitmap.closed, false, "active GT3 rig must protect exterior template from eviction");
      assert.equal(gt3.cockpitBitmap.closed, false, "active GT3 rig must protect cockpit template from eviction");

      rig.dispose();
      for (const t of ledTrackers) {
        assert.equal(t.count(), 1, `GT3 cloned material ${t.name} must be disposed`);
      }

      // After rig disposal, cache clear disposes both exterior and cockpit templates
      await clearGt3TemplateCache();
      assert.equal(gt3.extBitmap.closed, true, "clearGt3TemplateCache must dispose exterior template once inactive");
      assert.equal(gt3.cockpitBitmap.closed, true, "clearGt3TemplateCache must dispose cockpit template once inactive");
    });
  } finally {
    GLTFLoader.prototype.register = origRegister;
    GLTFLoader.prototype.loadAsync = origLoadAsync;
    THREE.TextureLoader.prototype.loadAsync = origTextureLoadAsync;
    globalThis.fetch = origFetch;
  }

  console.log(`\nAll ${passed} car memory cache & rig disposal checks passed.`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
