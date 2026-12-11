/**
 * Verifies WebGPU static render-bundle batching (`src/lib/render/webgpu/static-bundles.ts`):
 *  - Eligible static opaque meshes (`matrixAutoUpdate = false`) are recorded once into a `GPURenderBundle`
 *    (`beginBundle` / `finishBundle`) and replayed via `executeBundles` on subsequent frames without re-recording.
 *  - Dynamic meshes (`matrixAutoUpdate = true`), transparent meshes, and `isBatchedMesh` meshes are excluded from the
 *    bundle and left for normal draw submission.
 *  - Handle invalidation (`backend.destroyTexture` for a bound texture and `ro.onDispose` for a bundled render object)
 *    invalidates the bundle epoch and cleanly re-records a fresh bundle on the next render, then resumes replaying.
 *
 *   npx tsx scripts/verify/verify-static-bundles.ts
 */
import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene } from "three/webgpu";
import { installStaticBundles } from "../../src/lib/render/webgpu/static-bundles";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

interface MockBundleGPU {
  id: number;
  objects: Mesh[];
}

interface MockRenderObject {
  object: Mesh;
  material: MeshStandardMaterial;
  geometry: BoxGeometry;
  camera: unknown;
  version: number;
  pipeline: object;
  drawRange: { start: number; count: number };
  group: unknown;
  clippingContext: { cacheKey: string };
  needsGeometryUpdate: boolean;
  onDispose: (() => void) | null;
  getBindings(): { bindings: { isSampledTexture?: boolean; texture?: object }[] }[];
  getVertexBuffers(): object[];
  getIndex(): object | null;
  getDrawParameters(): { vertexCount: number; instanceCount: number };
}

function makeStaticMesh(name: string, material: MeshStandardMaterial): Mesh {
  const mesh = new Mesh(new BoxGeometry(), material);
  mesh.name = name;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

// --- Non-WebGPU backend guard -------------------------------------------------------------------------------------
{
  const nonWebGPU = { backend: { isWebGPUBackend: false } };
  check("installStaticBundles returns null on non-WebGPU backend", installStaticBundles(nonWebGPU) === null);
}

// --- Full mock WebGPU renderer + backend + scene ------------------------------------------------------------------
{
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  const lightsNode = { id: 1 };
  const clippingContext = { cacheKey: "clip-0" };
  const context = {
    id: 1,
    clippingContext,
    depth: true,
    depthTexture: null,
    textures: null,
  };

  // Shared GPU resources bound by bundled static meshes
  const boundTexture = { name: "track-albedo" };
  const boundBindGroup = {
    bindings: [{ isSampledTexture: true, texture: boundTexture }],
  };
  const vertexBuffer = { name: "pos-vb" };
  const indexBuffer = { name: "idx-ib" };
  const pipelineObj = { id: "opaque-std" };

  // Scene meshes: 2 eligible static opaque + 3 ineligible (dynamic, transparent, batched)
  const opaqueMat = new MeshStandardMaterial();
  const transparentMat = new MeshStandardMaterial({ transparent: true, opacity: 0.5 });

  const staticRoad = makeStaticMesh("static-road", opaqueMat);
  const staticWall = makeStaticMesh("static-wall", opaqueMat);

  const dynamicCar = new Mesh(new BoxGeometry(), opaqueMat);
  dynamicCar.name = "dynamic-car";
  dynamicCar.matrixAutoUpdate = true;

  const transparentGlass = makeStaticMesh("transparent-glass", transparentMat);

  const batchedTrees = makeStaticMesh("batched-trees", opaqueMat);
  (batchedTrees as unknown as { isBatchedMesh: boolean }).isBatchedMesh = true;

  scene.add(staticRoad, staticWall, dynamicCar, transparentGlass, batchedTrees);

  // Tracking counters for backend calls
  let bundleSeq = 0;
  let beginBundleCalls = 0;
  let finishBundleCalls = 0;
  let recordingDraws: Mesh[] | null = null;
  const executedBundles: MockBundleGPU[] = [];
  const directOpaqueDraws: Mesh[] = [];
  const infoUpdates: Mesh[] = [];

  const dataMap = new WeakMap<object, Record<string, unknown>>();
  const getData = (obj: object): Record<string, unknown> => {
    let d = dataMap.get(obj);
    if (!d) dataMap.set(obj, (d = {}));
    return d;
  };
  getData(context).currentPass = {
    executeBundles(list: MockBundleGPU[]) {
      for (const b of list) executedBundles.push(b);
    },
  };

  const renderObjects = new Map<Mesh, MockRenderObject>();
  const getRenderObject = (object: Mesh, material: MeshStandardMaterial, geometry: BoxGeometry): MockRenderObject => {
    let ro = renderObjects.get(object);
    if (!ro) {
      ro = {
        object,
        material,
        geometry,
        camera,
        version: material.version,
        pipeline: pipelineObj,
        drawRange: geometry.drawRange,
        group: null,
        clippingContext,
        needsGeometryUpdate: false,
        onDispose: null,
        getBindings: () => [boundBindGroup],
        getVertexBuffers: () => [vertexBuffer],
        getIndex: () => indexBuffer,
        getDrawParameters: () => ({ vertexCount: 36, instanceCount: 1 }),
      };
      renderObjects.set(object, ro);
    }
    return ro;
  };

  const backend = {
    isWebGPUBackend: true,
    get: getData,
    beginBundle(_ctx: unknown) {
      beginBundleCalls++;
      recordingDraws = [];
    },
    finishBundle(_ctx: unknown, handle: object) {
      finishBundleCalls++;
      const gpu: MockBundleGPU = { id: ++bundleSeq, objects: recordingDraws ?? [] };
      getData(handle).bundleGPU = gpu;
      recordingDraws = null;
    },
    draw(ro: MockRenderObject, info: { update(o: unknown, v: number, i: number): void }) {
      recordingDraws?.push(ro.object);
      const p = ro.getDrawParameters();
      info.update(ro.object, p.vertexCount, p.instanceCount);
    },
    utils: {
      getCurrentDepthStencilFormat: () => "depth32float",
      getCurrentColorFormats: () => ["bgra8unorm"],
      getSampleCountRenderContext: () => 1,
      getCurrentColorSpace: () => "srgb",
    },
    bindingUtils: {
      createBindings: (_bindGroup?: unknown) => {},
      deleteBindGroupData: (_bindGroup?: unknown) => {},
    },
    attributeUtils: {
      createAttribute: (_attribute?: unknown, _usage?: number) => {},
      destroyAttribute: (_attribute?: unknown) => {},
    },
    destroyTexture: (_texture?: unknown) => {},
  };

  const renderer = {
    backend,
    info: {
      update(object: Mesh) {
        infoUpdates.push(object);
      },
    },
    opaque: true,
    _renderObjectFunction: null,
    _currentRenderObjectFunction(object: Mesh) {
      directOpaqueDraws.push(object);
    },
    _currentRenderContext: context,
    _currentRenderBundle: null,
    _renderBundles(_bundles: unknown[], _scene: unknown, _lightsNode: unknown) {},
    _renderObjects(list: { object: Mesh }[]) {
      for (const it of list) directOpaqueDraws.push(it.object);
    },
    _objects: {
      get(object: Mesh, material: MeshStandardMaterial, _s: unknown, _c: unknown, _l: unknown, _ctx: unknown) {
        return getRenderObject(object, material, object.geometry as BoxGeometry);
      },
    },
    _nodes: {
      needsRefresh: () => 0,
      updateBefore: () => {},
      updateForRender: () => {},
      updateAfter: () => {},
      getCacheKey: () => 42,
    },
    _geometries: { updateForRender: () => {} },
    _bindings: { updateForRender: () => {}, updateSharedForRender: () => {} },
    _pipelines: { updateForRender: () => {}, isReady: () => true },
    lighting: { enabled: true },
    contextNode: { id: 1, version: 0 },
    xr: { isPresenting: false },
  };

  const bundler = installStaticBundles(renderer);
  check("installStaticBundles installs on WebGPU renderer", bundler !== null);
  check("installStaticBundles is idempotent on same renderer", installStaticBundles(renderer) === bundler);
  if (!bundler) process.exit(1);

  const rejectReasons = new Map<Mesh, string>();
  bundler.stats.rejects = {};
  bundler.stats.onReject = (reason, obj) => {
    rejectReasons.set(obj as Mesh, reason);
  };

  const renderFrame = () => {
    const bundles: unknown[] = [];
    const opaque: {
      object: Mesh;
      geometry: BoxGeometry;
      material: MeshStandardMaterial;
      group: null;
      clippingContext: typeof clippingContext;
      groupOrder: number;
      renderOrder: number;
    }[] = [];
    const renderList = {
      opaque,
      bundles,
      pushBundle(s: unknown) {
        bundles.push(s);
      },
    };
    const entries: { mesh: Mesh; z: number }[] = [
      { mesh: staticWall, z: 25 },
      { mesh: staticRoad, z: 10 },
      { mesh: dynamicCar, z: 15 },
      { mesh: transparentGlass, z: 12 },
      { mesh: batchedTrees, z: 30 },
    ];
    const active = bundler.beginList(renderList, scene, camera, context);
    const takenMeshes: Mesh[] = [];
    for (const { mesh, z } of entries) {
      const mat = mesh.material as MeshStandardMaterial;
      const geom = mesh.geometry as BoxGeometry;
      const taken = active && bundler.take(mesh, geom, mat, 0, z, null, clippingContext);
      if (taken) {
        takenMeshes.push(mesh);
      } else if (!mat.transparent) {
        opaque.push({
          object: mesh,
          geometry: geom,
          material: mat,
          group: null,
          clippingContext,
          groupOrder: 0,
          renderOrder: mesh.renderOrder,
        });
      }
    }
    bundler.finishList(renderList);
    if (renderList.bundles.length > 0) renderer._renderBundles(renderList.bundles, scene, lightsNode);
    if (renderList.opaque.length > 0) renderer._renderObjects(renderList.opaque);
    return { takenMeshes, opaqueMeshes: opaque.map((x) => x.object) };
  };

  // Frame 1: records eligible static opaque meshes into a GPURenderBundle, excludes dynamic/transparent/batched
  const f1 = renderFrame();
  check(
    "eligible static opaque meshes are taken into the bundle",
    f1.takenMeshes.length === 2 && f1.takenMeshes.includes(staticRoad) && f1.takenMeshes.includes(staticWall),
    f1.takenMeshes.map((m) => m.name).join(", ")
  );
  check(
    "dynamic, transparent, and batched meshes are excluded with expected reasons",
    !f1.takenMeshes.includes(dynamicCar) &&
      !f1.takenMeshes.includes(transparentGlass) &&
      !f1.takenMeshes.includes(batchedTrees) &&
      rejectReasons.get(dynamicCar) === "moving" &&
      rejectReasons.get(transparentGlass) === "see-through" &&
      rejectReasons.get(batchedTrees) === "kind",
    `dynamic=${rejectReasons.get(dynamicCar)} transparent=${rejectReasons.get(transparentGlass)} batched=${rejectReasons.get(batchedTrees)}`
  );
  check(
    "frame 1 records one GPURenderBundle front-to-back and executes it",
    beginBundleCalls === 1 &&
      finishBundleCalls === 1 &&
      executedBundles.length === 1 &&
      executedBundles[0].id === 1 &&
      executedBundles[0].objects.length === 2 &&
      executedBundles[0].objects[0] === staticRoad &&
      executedBundles[0].objects[1] === staticWall,
    `begins=${beginBundleCalls} finishes=${finishBundleCalls} order=${executedBundles[0]?.objects.map((m) => m.name).join(" -> ")}`
  );
  check(
    "excluded opaque meshes still draw directly through _currentRenderObjectFunction",
    directOpaqueDraws.length === 2 && directOpaqueDraws.includes(dynamicCar) && directOpaqueDraws.includes(batchedTrees)
  );

  // Frame 2 & Frame 3: replay the recorded GPURenderBundle without re-recording
  renderFrame();
  renderFrame();
  check(
    "subsequent frames replay via executeBundles without calling beginBundle/finishBundle again",
    beginBundleCalls === 1 &&
      finishBundleCalls === 1 &&
      executedBundles.length === 3 &&
      executedBundles[1] === executedBundles[0] &&
      executedBundles[2] === executedBundles[0] &&
      bundler.stats.records === 1 &&
      bundler.stats.runs === 3 &&
      bundler.stats.replayed === 4,
    `begins=${beginBundleCalls} finishes=${finishBundleCalls} execs=${executedBundles.length} replayed=${bundler.stats.replayed}`
  );

  // Handle invalidation 1: backend.destroyTexture on a texture held by a bundled draw
  backend.destroyTexture(boundTexture);
  renderFrame();
  check(
    "destroyTexture invalidates and re-records a new GPURenderBundle on the next frame",
    beginBundleCalls === 2 &&
      finishBundleCalls === 2 &&
      executedBundles.length === 4 &&
      executedBundles[3].id === 2 &&
      bundler.stats.reasons.handles === 1,
    `bundleId=${executedBundles[3]?.id} reasons=${JSON.stringify(bundler.stats.reasons)}`
  );
  renderFrame();
  check(
    "frame after destroyTexture re-record replays without re-recording",
    beginBundleCalls === 2 && finishBundleCalls === 2 && executedBundles[4] === executedBundles[3]
  );

  // Handle invalidation 2: ro.onDispose on a bundled render object
  let customDisposeCalled = false;
  const roadRo = renderObjects.get(staticRoad)!;
  const installedDispose = roadRo.onDispose;
  check("bundled render object has onDispose hook installed", typeof installedDispose === "function");
  // Also verify calling an unrelated texture destroy does not invalidate
  backend.destroyTexture({ name: "unrelated-texture" });
  renderFrame();
  check(
    "destroying an unrelated texture does not invalidate the bundle",
    beginBundleCalls === 2 && finishBundleCalls === 2 && executedBundles[5] === executedBundles[3]
  );

  // Trigger ro.onDispose (preserving chain behavior)
  const prevOnDispose = roadRo.onDispose;
  roadRo.onDispose = () => {
    customDisposeCalled = true;
    prevOnDispose?.();
  };
  roadRo.onDispose();
  renderFrame();
  check(
    "ro.onDispose invalidates and cleanly re-records a new GPURenderBundle",
    customDisposeCalled &&
      beginBundleCalls === 3 &&
      finishBundleCalls === 3 &&
      executedBundles.length === 7 &&
      executedBundles[6].id === 3 &&
      bundler.stats.reasons.handles === 2,
    `bundleId=${executedBundles[6]?.id} reasons=${JSON.stringify(bundler.stats.reasons)}`
  );
  renderFrame();
  check(
    "frame after ro.onDispose re-record replays cleanly without re-recording",
    beginBundleCalls === 3 && finishBundleCalls === 3 && executedBundles[7] === executedBundles[6]
  );
}

console.log(failed === 0 ? "\nAll static bundle checks pass" : `\n${failed} static bundle check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
