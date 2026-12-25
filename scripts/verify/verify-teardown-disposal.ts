/**
 * Verifies DriveSession, BuiltCircuitScene, and SimVisualFxManager teardown disposal and async load cancellation:
 *   - BuiltCircuitScene.dispose() detaches sceneGroup, disposes geometries/materials/textures, respects lcKeep and
 *     isRenderTargetTexture guards, and cleans up alpha-coverage cutout entries.
 *   - Tearing down BuiltCircuitScene while loadTrackGlb() is in flight disposes late-arriving track geometry without
 *     attaching it to glbGroup or throwing errors.
 *   - SimVisualFxManager.dispose() disposes active opponentCars (including spares), parked rigs in pool, fieldGhosts,
 *     and warmingGhost, clears headlights/FX pools/spray, and disposes skid and particle buffers/materials.
 *   - Tearing down SimVisualFxManager while prewarm() is in flight aborts rig creation without populating pool or
 *     leaking driver-figure entries or throwing errors.
 *   - DriveSession.teardown() disposes carRig, calls visualFx.dispose() and builtCircuit.dispose(), and clears the
 *     scene.
 *
 *   npx tsx scripts/verify/verify-teardown-disposal.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { buildCircuitScene } from '../../src/lib/scene-builder';
import { SimVisualFxManager } from '../../src/lib/sim/visual-fx';
import { registerCutout, setAlphaToCoverage } from '../../src/lib/render/alpha-coverage';
import { createDriverFigure, setDriverBodyShown } from '../../src/lib/render/driver-figure';
import type { BuiltTrackData } from '../../src/lib/track-data';
import type { TrackSamplePoint } from '../../src/types/f1';

type SimCarRig = NonNullable<ReturnType<SimVisualFxManager['getOpponentRig']>>;

function makeSyntheticTrack(meshUrl?: string): BuiltTrackData {
  const n = 32;
  const radius = 120;
  const totalLengthM = 2 * Math.PI * radius;
  const samples: TrackSamplePoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const position = new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    const tangent = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).normalize();
    const normal = new THREE.Vector3(0, 1, 0);
    const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize();
    samples.push({
      s: (i / n) * totalLengthM,
      t: i / n,
      position,
      tangent,
      normal,
      binormal,
      width: 12,
      curvature: 1 / radius,
      bankingRad: 0,
      elevation: 0,
      kerbLeft: i % 4 === 0,
      kerbRight: i % 4 === 2,
      runoffStyle: 'main_straight',
      optimalLateralOffset: 0,
      racingLineOffset: 0,
    } as unknown as TrackSamplePoint);
  }
  const getSampleAtDistance = (s: number): TrackSamplePoint => {
    const wrapped = ((s % totalLengthM) + totalLengthM) % totalLengthM;
    const idx = Math.floor((wrapped / totalLengthM) * n) % n;
    return samples[idx];
  };
  return {
    meshUrl,
    spawnGrid: [],
    samples,
    totalLengthM,
    spline: new THREE.CatmullRomCurve3(samples.map((p) => p.position), true),
    getSampleAtDistance,
    projectWorldToTrack: () => ({
      s: 0,
      lateralOffset: 0,
      distanceSq: 0,
      sample: samples[0],
    }),
    drsZones: [],
    turns: [],
    brakingGuide: {
      speedKmh: new Float32Array(n).fill(180),
      brake01: new Float32Array(n).fill(0),
      throttle01: new Float32Array(n).fill(1),
      stepM: totalLengthM / n,
      lengthM: totalLengthM,
      sample: () => ({ speedKmh: 180, brake01: 0, throttle01: 1 }),
    },
  } as unknown as BuiltTrackData;
}

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
};

/** Minimal valid binary GLB 2.0 with one triangle mesh + PBR material (zero external buffer fetches) */
function minimalGlbBuffer(): ArrayBuffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const binRaw = new Uint8Array(positions.buffer);
  const binPad = (4 - (binRaw.byteLength % 4)) % 4;
  const binLen = binRaw.byteLength + binPad;

  const jsonStr = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Track_Asphalt_Road', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ name: 'Fence_Cutout', alphaMode: 'MASK', alphaCutoff: 0.5 }],
    buffers: [{ byteLength: binRaw.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binRaw.byteLength, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  });
  const jsonRaw = Buffer.from(jsonStr, 'utf8');
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonLen = jsonRaw.byteLength + jsonPad;

  const totalLen = 12 + 8 + jsonLen + 8 + binLen;
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  // Header: magic 'glTF', version 2, total length
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  // JSON chunk
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonRaw, 20);
  bytes.fill(0x20, 20 + jsonRaw.byteLength, 20 + jsonLen);
  // BIN chunk
  const binOff = 20 + jsonLen;
  view.setUint32(binOff, binLen, true);
  view.setUint32(binOff + 4, 0x004e4942, true);
  bytes.set(binRaw, binOff + 8);
  return out;
}

function makeFakeRig(name: string): {
  rig: SimCarRig;
  rigDisposed: () => number;
  geomDisposed: () => number;
  matDisposed: () => number;
  figureGroup: THREE.Group;
} {
  const root = new THREE.Group();
  root.name = name;
  const chassisGroup = new THREE.Group();
  root.add(chassisGroup);
  const wheel = new THREE.Group();
  chassisGroup.add(wheel);
  const figure = createDriverFigure({
    helmet: new THREE.Vector3(0, 0.74, -0.05),
    wheel,
    frame: chassisGroup,
    coarse: true,
  });
  chassisGroup.add(figure.group);

  const geom = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshStandardMaterial();
  let gCount = 0;
  let mCount = 0;
  let rCount = 0;
  geom.addEventListener('dispose', () => gCount++);
  mat.addEventListener('dispose', () => mCount++);
  chassisGroup.add(new THREE.Mesh(geom, mat));

  const rig = {
    root,
    chassisGroup,
    update: () => {},
    dispose: () => {
      rCount++;
      figure.dispose();
    },
  } as unknown as SimCarRig;

  return {
    rig,
    rigDisposed: () => rCount,
    geomDisposed: () => gCount,
    matDisposed: () => mCount,
    figureGroup: figure.group,
  };
}

async function main() {
  const prevDocGlobal = (globalThis as { document?: unknown }).document;
  const prevProgressEvent = (globalThis as { ProgressEvent?: unknown }).ProgressEvent;
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
  if (prevProgressEvent === undefined) {
    (globalThis as { ProgressEvent?: unknown }).ProgressEvent = class ProgressEvent {
      type: string;
      lengthComputable: boolean;
      loaded: number;
      total: number;
      constructor(type: string, init?: { lengthComputable?: boolean; loaded?: number; total?: number }) {
        this.type = type;
        this.lengthComputable = init?.lengthComputable ?? false;
        this.loaded = init?.loaded ?? 0;
        this.total = init?.total ?? 0;
      }
    };
  }
  try {
  // 1. BuiltCircuitScene.dispose() + disposeTree guards + alpha-coverage cleanup
  {
    const track = makeSyntheticTrack();
    const scene = new THREE.Scene();
    const built = buildCircuitScene(track, { deferModel: true });
    scene.add(built.sceneGroup);

    let geomDisposed = 0;
    let matDisposed = 0;
    let texDisposed = 0;
    let keepMatDisposed = 0;
    let rtTexDisposed = 0;

    const geom = new THREE.PlaneGeometry(2, 2);
    geom.addEventListener('dispose', () => geomDisposed++);

    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    tex.addEventListener('dispose', () => texDisposed++);

    const rtTex = new THREE.DataTexture(new Uint8Array(4), 1, 1) as THREE.Texture & { isRenderTargetTexture?: boolean };
    rtTex.isRenderTargetTexture = true;
    rtTex.addEventListener('dispose', () => rtTexDisposed++);

    const mat = new THREE.MeshStandardMaterial({ map: tex, alphaMap: rtTex, alphaTest: 0.5 });
    mat.addEventListener('dispose', () => matDisposed++);
    registerCutout(mat, true);

    const keepMat = new THREE.MeshBasicMaterial({ color: 0x112233 });
    keepMat.userData.lcKeep = true;
    keepMat.addEventListener('dispose', () => keepMatDisposed++);

    built.sceneGroup.add(new THREE.Mesh(geom, mat));
    built.sceneGroup.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), keepMat));

    built.dispose();
    // Idempotent second call
    built.dispose();

    check('BuiltCircuitScene.dispose() detaches sceneGroup from parent', built.sceneGroup.parent === null);
    check('BuiltCircuitScene.dispose() disposes circuit geometry', geomDisposed === 1, `${geomDisposed}`);
    check('BuiltCircuitScene.dispose() disposes circuit material', matDisposed === 1, `${matDisposed}`);
    check('BuiltCircuitScene.dispose() disposes regular texture', texDisposed === 1, `${texDisposed}`);
    check('BuiltCircuitScene.dispose() preserves lcKeep material', keepMatDisposed === 0, `${keepMatDisposed}`);
    check('BuiltCircuitScene.dispose() preserves isRenderTargetTexture', rtTexDisposed === 0, `${rtTexDisposed}`);

    // Verify alpha-coverage dropped the disposed cutout material (toggling mode must not touch it)
    const prevAlphaToCoverage = mat.alphaToCoverage;
    setAlphaToCoverage(true, false);
    const unchanged = mat.alphaToCoverage === prevAlphaToCoverage;
    setAlphaToCoverage(false, false);
    check('BuiltCircuitScene.dispose() removes cutout from alpha-coverage registry', unchanged);
  }

  // 2. Async loadTrackGlb cancellation when BuiltCircuitScene.dispose() runs while fetch is in flight
  {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    const prevRequest = globalThis.Request;
    let resolveFetch!: (res: Response) => void;
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });

    // The whole load (`?earlycircuit=0`): three's loader parses as the bytes arrive, so a late model is parsed and must
    // be disposed. With early bytes a disposed load is not parsed at all (case 2b)
    (globalThis as { window?: unknown }).window = {
      location: { search: '?earlycircuit=0', href: 'http://localhost/?earlycircuit=0' },
    };
    const OrigRequest = globalThis.Request;
    globalThis.Request = class PatchedRequest extends OrigRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const resolved = typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input;
        super(resolved, init);
      }
    };
    globalThis.fetch = (async () => fetchPromise) as typeof fetch;

    const disposedObjects: string[] = [];
    const origGeoDispose = THREE.BufferGeometry.prototype.dispose;
    const origMatDispose = THREE.Material.prototype.dispose;
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedObjects.push('geo');
      return origGeoDispose.call(this);
    };
    THREE.Material.prototype.dispose = function () {
      disposedObjects.push(`mat:${this.name}`);
      return origMatDispose.call(this);
    };

    try {
      const track = makeSyntheticTrack('/tracks/test_circuit.gltf');
      const built = buildCircuitScene(track, { deferModel: true });
      const glbGroup = built.sceneGroup.getObjectByName('CircuitGlbGroup') as THREE.Group;
      assert.ok(glbGroup, 'CircuitGlbGroup exists');

      built.startModelLoad();
      // Dispose the circuit BEFORE the GLB fetch resolves
      built.dispose();
      disposedObjects.length = 0;

      let settledRoot = false;
      void built.trackRoot.then(() => {
        settledRoot = true;
      });

      const body = minimalGlbBuffer();
      resolveFetch(new Response(body, { status: 200, headers: { 'content-type': 'model/gltf-binary' } }));

      // Wait for async GLTFLoader parse + promise chain to settle
      await new Promise((r) => setTimeout(r, 80));

      check('in-flight loadTrackGlb after dispose does not attach root to glbGroup', glbGroup.children.length === 0, `${glbGroup.children.length}`);
      check('in-flight loadTrackGlb after dispose does not resolve trackRoot', !settledRoot);
      check(
        'in-flight loadTrackGlb after dispose disposes late-arriving geometry and material',
        disposedObjects.includes('geo') && disposedObjects.includes('mat:Fence_Cutout'),
        disposedObjects.join(',')
      );
    } finally {
      THREE.BufferGeometry.prototype.dispose = origGeoDispose;
      THREE.Material.prototype.dispose = origMatDispose;
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      globalThis.Request = prevRequest;
      globalThis.fetch = prevFetch;
    }
  }

  // 2b. Early bytes (deferModel where a fetch's priority is honoured): the load takes the KTX2 loader as its bytes
  // start, and every early wait also waits for the parse gate. A circuit disposed before the gate opened left the load
  // waiting for ever and the KTX2 loader held for the page's life; dispose now opens the gate, and a load no longer
  // current stops there: nothing parsed or attached, and the KTX2 loader let go
  {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    const prevRequest = globalThis.Request;
    let fetched = 0;
    let letBytesIn!: () => void;
    const bytesIn = new Promise<void>((resolve) => {
      letBytesIn = resolve;
    });
    const setSearch = (search: string) => {
      (globalThis as { window?: unknown }).window = { location: { search, href: `http://localhost/${search}` } };
    };
    setSearch('');
    const OrigRequest = globalThis.Request;
    globalThis.Request = class PatchedRequest extends OrigRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const resolved = typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input;
        super(resolved, init);
      }
    };
    // Each model fetch answers once the test lets the bytes in, with a body of its own; the KTX2 transcoder's files
    // never answer, so its probe never runs (no workers in Node) and the loader stays with the load that took it
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/basis/')) return new Promise<Response>(() => {});
      fetched++;
      await bytesIn;
      return new Response(minimalGlbBuffer(), { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    }) as typeof fetch;
    const { activeKtx2Loader, setKtx2Renderer } = await import('../../src/lib/render/ktx2');
    // The loader class the circuit load really uses (a plain import of GLTFLoader here can be another copy of it)
    const { createGltfLoader } = await import('../../src/lib/render/gltf-loader');
    const gltfProto = Object.getPrototypeOf(createGltfLoader()) as { parse: (...args: unknown[]) => unknown };
    const origParse = gltfProto.parse;
    let parsed = 0;
    gltfProto.parse = function (this: unknown, ...args: unknown[]) {
      parsed++;
      return origParse.apply(this, args);
    };
    const settle = () => new Promise((r) => setTimeout(r, 80));

    try {
      // Disposed before the gate opened
      const track = makeSyntheticTrack('/tracks/test_circuit.gltf');
      const built = buildCircuitScene(track, { deferModel: true });
      const glbGroup = built.sceneGroup.getObjectByName('CircuitGlbGroup') as THREE.Group;
      check('early bytes: this runtime takes the early way', built.modelBytesEarly);
      built.startModelBytes();
      await new Promise((r) => setTimeout(r, 0));
      check('early bytes: the bytes start before the gate opens', fetched === 1, `${fetched}`);
      built.dispose();
      let settledRoot = false;
      void built.trackRoot.then(() => {
        settledRoot = true;
      });
      letBytesIn();
      await settle();
      check('early bytes disposed before the gate: the model is not parsed', parsed === 0, `${parsed}`);
      check('early bytes disposed before the gate: nothing attached to glbGroup', glbGroup.children.length === 0, `${glbGroup.children.length}`);
      check('early bytes disposed before the gate: trackRoot does not resolve', !settledRoot);
      built.startModelLoad();
      await settle();
      check('early bytes disposed before the gate: startModelLoad after dispose starts nothing', parsed === 0 && fetched === 1, `${parsed} ${fetched}`);

      // Gate open, bytes still coming, then disposed: the late bytes are not parsed for a circuit that is gone
      {
        const open = buildCircuitScene(makeSyntheticTrack('/tracks/test_circuit.gltf'), { deferModel: true });
        const openGroup = open.sceneGroup.getObjectByName('CircuitGlbGroup') as THREE.Group;
        open.startModelLoad();
        open.dispose();
        await settle();
        check('early bytes, gate open, disposed while the bytes come: the model is not parsed', parsed === 0, `${parsed}`);
        check('early bytes, gate open, disposed while the bytes come: nothing attached', openGroup.children.length === 0, `${openGroup.children.length}`);
      }

      // The KTX2 loader: a circuit with a KTX2 build (desktop way forced, a stand-in renderer that has BC)
      {
        setSearch('?ktx2=bc');
        setKtx2Renderer({
          extensions: { has: (name: string) => name !== 'WEBGL_compressed_texture_astc', get: () => ({ getSupportedProfiles: () => [] }) },
        } as unknown as THREE.WebGLRenderer);
        const parsedBefore = parsed;
        const ktx = buildCircuitScene(makeSyntheticTrack('/tracks/barbagallo/barbagallo.glb'), { deferModel: true });
        check('early bytes, KTX2: the early way', ktx.modelBytesEarly);
        ktx.startModelBytes();
        check('early bytes, KTX2: the load takes the KTX2 loader as its bytes start', activeKtx2Loader() !== null);
        ktx.dispose();
        await settle();
        check('early bytes, KTX2: disposed before the gate, the load lets the KTX2 loader go', activeKtx2Loader() === null);
        check('early bytes, KTX2: nothing parsed', parsed === parsedBefore, `${parsed - parsedBefore}`);
      }
    } finally {
      setKtx2Renderer(null);
      gltfProto.parse = origParse;
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      globalThis.Request = prevRequest;
      globalThis.fetch = prevFetch;
    }
  }

  // 3. SimVisualFxManager.dispose() cleans active opponentCars, pool, fieldGhosts, warmingGhost, and own buffers
  {
    const scene = new THREE.Scene();
    const fx = new SimVisualFxManager();
    scene.add(fx.group);

    type VisualFxInside = {
      disposed: boolean;
      opponentCars: Map<string, { rig: SimCarRig; spare?: SimCarRig }>;
      pool: Map<string, SimCarRig[]>;
      fieldGhosts: { rig: SimCarRig; builtFrame: number; madeFrame: number }[];
      warmingGhost: { rig: SimCarRig; mats: THREE.Material[] } | null;
      rigHeadlights: Map<SimCarRig, { dispose: () => void }>;
      skidGeom: THREE.BufferGeometry;
      skidMesh: THREE.Mesh;
      particleMesh: THREE.InstancedMesh;
      particleMat: THREE.Material;
    };
    const inside = fx as unknown as VisualFxInside;

    const activePrimary = makeFakeRig('activePrimary');
    const activeSpare = makeFakeRig('activeSpare');
    const pooledRig = makeFakeRig('pooledRig');
    const fieldGhostRig = makeFakeRig('fieldGhostRig');
    const warmingGhostRig = makeFakeRig('warmingGhostRig');

    for (const r of [activePrimary, activeSpare, pooledRig, fieldGhostRig, warmingGhostRig]) {
      fx.group.add(r.rig.root);
    }

    inside.opponentCars.set('p1', { rig: activePrimary.rig, spare: activeSpare.rig });
    inside.pool.set('f1:solid', [pooledRig.rig]);
    inside.pool.set('f1:ghost', [fieldGhostRig.rig]); // shared between pool and fieldGhosts
    inside.fieldGhosts.push({ rig: fieldGhostRig.rig, builtFrame: 1, madeFrame: -1 });
    inside.warmingGhost = { rig: warmingGhostRig.rig, mats: [] };

    let hlDisposed = 0;
    inside.rigHeadlights.set(activePrimary.rig, { dispose: () => hlDisposed++ });

    let skidGeomDisposed = 0;
    let skidMatDisposed = 0;
    let puffGeomDisposed = 0;
    let puffMatDisposed = 0;
    inside.skidGeom.addEventListener('dispose', () => skidGeomDisposed++);
    (inside.skidMesh.material as THREE.Material).addEventListener('dispose', () => skidMatDisposed++);
    inside.particleMesh.geometry.addEventListener('dispose', () => puffGeomDisposed++);
    inside.particleMat.addEventListener('dispose', () => puffMatDisposed++);

    fx.dispose();
    // Idempotent second call
    fx.dispose();

    check('SimVisualFxManager.dispose() sets disposed flag', inside.disposed === true);
    check('SimVisualFxManager.dispose() clears opponentCars', inside.opponentCars.size === 0);
    check('SimVisualFxManager.dispose() clears pool', inside.pool.size === 0);
    check('SimVisualFxManager.dispose() clears fieldGhosts and warmingGhost', inside.fieldGhosts.length === 0 && inside.warmingGhost === null);
    check('SimVisualFxManager.dispose() clears rigHeadlights and disposes them', inside.rigHeadlights.size === 0 && hlDisposed === 1);
    check('SimVisualFxManager.dispose() disposes active primary + spare rigs', activePrimary.rigDisposed() === 1 && activeSpare.rigDisposed() === 1);
    check(
      'SimVisualFxManager.dispose() disposes pooled, fieldGhost, and warmingGhost rigs once each',
      pooledRig.rigDisposed() === 1 && fieldGhostRig.rigDisposed() === 1 && warmingGhostRig.rigDisposed() === 1,
      `pooled=${pooledRig.rigDisposed()} field=${fieldGhostRig.rigDisposed()} warming=${warmingGhostRig.rigDisposed()}`
    );
    check(
      'SimVisualFxManager.dispose() disposes rig GPU trees',
      activePrimary.geomDisposed() === 1 && pooledRig.matDisposed() === 1 && warmingGhostRig.geomDisposed() === 1
    );
    check(
      'SimVisualFxManager.dispose() disposes skid and particle geometries/materials',
      skidGeomDisposed === 1 && skidMatDisposed === 1 && puffGeomDisposed === 1 && puffMatDisposed === 1,
      `skidG=${skidGeomDisposed} skidM=${skidMatDisposed} puffG=${puffGeomDisposed} puffM=${puffMatDisposed}`
    );
    check('SimVisualFxManager.dispose() detaches and clears group', fx.group.parent === null && fx.group.children.length === 0);

    // Verify opponent driver figures stay visible (never registered in player toggle Set) and disposed player figures leave the registry
    setDriverBodyShown(false);
    check('opponent rig figures remain visible when Driver hands is off', activePrimary.figureGroup.visible === true);
    setDriverBodyShown(true);
    setDriverBodyShown(false);
    check('opponent rig figures stay unaffected by Driver hands toggle after dispose', activePrimary.figureGroup.visible === true);

    const playerWheel = new THREE.Group();
    const playerFrame = new THREE.Group();
    playerFrame.add(playerWheel);
    const playerFigure = createDriverFigure({
      helmet: new THREE.Vector3(0, 0.74, -0.05),
      wheel: playerWheel,
      frame: playerFrame,
      coarse: false,
    });
    assert.equal(playerFigure.group.visible, false);
    setDriverBodyShown(true);
    assert.equal(playerFigure.group.visible, true);
    playerFigure.dispose();
    setDriverBodyShown(false);
    check('disposed player figures are removed from driver-figure figures registry', playerFigure.group.visible === true);
  }

  // 4. Async SimVisualFxManager.prewarm() cancellation when dispose() runs while template loading is in flight
  {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    const prevRequest = globalThis.Request;
    let resolveFetch!: (res: Response) => void;
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });

    (globalThis as { window?: unknown }).window = {
      location: { search: '', href: 'http://localhost/' },
    };
    const OrigRequest = globalThis.Request;
    globalThis.Request = class PatchedRequest extends OrigRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const resolved = typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input;
        super(resolved, init);
      }
    };
    globalThis.fetch = (async () => fetchPromise) as typeof fetch;

    try {
      const fx = new SimVisualFxManager();
      const inside = fx as unknown as { pool: Map<string, SimCarRig[]> };

      const prewarmPromise = fx.prewarm(undefined);
      // Dispose BEFORE template fetch resolves
      fx.dispose();

      const body = minimalGlbBuffer();
      resolveFetch(new Response(body, { status: 200, headers: { 'content-type': 'model/gltf-binary' } }));

      let threw = false;
      try {
        await prewarmPromise;
        await new Promise((r) => setTimeout(r, 30));
      } catch {
        threw = true;
      }

      check('in-flight prewarm() after dispose does not throw', !threw);
      check('in-flight prewarm() after dispose skips rig creation and leaves pool empty', inside.pool.size === 0, `${inside.pool.size}`);
      check('in-flight prewarm() after dispose adds no children to visualFx.group', fx.group.children.length === 0, `${fx.group.children.length}`);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      globalThis.Request = prevRequest;
      globalThis.fetch = prevFetch;
    }
  }

  // 5. DriveSession.teardown() contract checks
  {
    const src = readFileSync(join(process.cwd(), 'src/lib/drive-session.ts'), 'utf8');
    const teardownIdx = src.indexOf('this.teardown = () => {');
    assert.ok(teardownIdx > 0, 'found this.teardown');
    const teardownBody = src.slice(teardownIdx, src.indexOf('private publish(', teardownIdx));
    check('teardown disposes player carRig and detaches carRig.root', teardownBody.includes('carRig.dispose()') && teardownBody.includes('disposeTree(carRig.root)') && teardownBody.includes('carRig.root.removeFromParent()'));
    check('teardown calls visualFx.dispose(), builtCircuit.dispose(), and scene.clear()', teardownBody.includes('visualFx.dispose()') && teardownBody.includes('builtCircuit.dispose()') && teardownBody.includes('scene.clear()'));
  }
  } finally {
    if (prevDocGlobal === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDocGlobal;
    if (prevProgressEvent === undefined) delete (globalThis as { ProgressEvent?: unknown }).ProgressEvent;
    else (globalThis as { ProgressEvent?: unknown }).ProgressEvent = prevProgressEvent;
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll teardown disposal checks passed.');
}

void main();
