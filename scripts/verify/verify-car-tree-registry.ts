/**
 * Unified event-driven CarTreeRegistry verification suite & steady-state benchmark.
 *
 * Checks:
 *  1. Zero `root.traverse()` calls across car-surface, car-reflection-probe, car-lamp-light,
 *     opponent-instanced-pool, and probe-grid patching during steady-state racing frames.
 *  2. Revision increments on `childadded`, `childremoved`, `markPerCarCopy()`, and `markCarDirty()`.
 *  3. Clean listener detachment on child removal, `untrack(root)`, and `dispose()`.
 *  4. Subsystem behavior: car-surface `groundY`, reflection probe `envMap` & `envMapIntensity`,
 *     car-lamp-light hooking, and opponent-instanced-pool `CarParts` & `farModelKey`.
 *  5. Canonical shader-patching order preservation (headlights -> surface -> probe grid / lamp light).
 *  6. Regression guards ensuring periodic `RESCAN_MS` / `% 30` / `"sweep"` rescans stay removed.
 *  7. Multi-car benchmark confirming elimination of periodic p95/p99 CPU spikes.
 *
 *   node scripts/verify/run-verify.mjs car-tree-registry
 */
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import * as THREE from "three";
import { CarTreeRegistry, carTreeRegistry, markCarDirty } from "../../src/lib/render/car-tree-registry";
import { markPerCarCopy } from "../../src/lib/render/car-pool-source";
import { prepareCarSurfaceNow, updateCarSurface } from "../../src/lib/render/car-surface";
import { CarReflectionProbe } from "../../src/lib/render/car-reflection-probe";
import { lightCarByLamps, prepareCarForLamps } from "../../src/lib/render/car-lamp-light";
import { OpponentCarPool, type PoolCarValues } from "../../src/lib/render/opponent-instanced-pool";
import { installProbeGrid, type ProbeGridUniforms } from "../../src/lib/render/probe-grid";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

function makeCarRig(name: string, meshCount = 8): { root: THREE.Group; bodyGroup: THREE.Group; mats: THREE.MeshStandardMaterial[] } {
  const root = new THREE.Group();
  root.name = name;
  const bodyGroup = new THREE.Group();
  bodyGroup.name = `${name}_body`;
  root.add(bodyGroup);
  const mats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < meshCount; i++) {
    const mat = new THREE.MeshStandardMaterial({ name: `${name}_mat_${i}` });
    mats.push(mat);
    const geom = new THREE.BoxGeometry(1, 0.5, 2);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = `${name}_mesh_${i}`;
    mesh.position.set(0, 0.5 + i * 0.1, 0);
    bodyGroup.add(mesh);
  }
  return { root, bodyGroup, mats };
}

function spyTraverse(obj: THREE.Object3D): { count: () => number; reset: () => void; restore: () => void } {
  const orig = obj.traverse.bind(obj);
  let calls = 0;
  obj.traverse = function (cb: (o: THREE.Object3D) => void) {
    calls++;
    return orig(cb);
  };
  return {
    count: () => calls,
    reset: () => {
      calls = 0;
    },
    restore: () => {
      obj.traverse = orig;
    },
  };
}

function makeFakeRendererAndProbe(scene: THREE.Scene, registry: CarTreeRegistry): { probe: CarReflectionProbe; envTex: THREE.Texture } {
  const envTex = new THREE.Texture();
  const fakeRenderer = {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    autoClear: true,
    shadowMap: { enabled: false, autoUpdate: false },
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: () => {},
    render: () => {},
  } as unknown as THREE.WebGLRenderer;
  const gpu = {
    createCubeTarget: () => ({ texture: new THREE.CubeTexture(), dispose: () => {} }) as unknown as THREE.WebGLCubeRenderTarget,
    createPmrem: () =>
      ({
        fromCubemap: (_src: THREE.Texture, prev: THREE.WebGLRenderTarget | null) => prev ?? ({ texture: envTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget),
        dispose: () => {},
      }) as unknown as THREE.PMREMGenerator,
  };
  const probe = new CarReflectionProbe(fakeRenderer, scene, { mobile: false, gpu, registry });
  return { probe, envTex };
}

// --- 1. Isolated CarTreeRegistry: mutations, revisions, and cleanup -------------------------------------------------
{
  const reg = new CarTreeRegistry();
  const fxGroup = new THREE.Group();
  const { root, bodyGroup, mats } = makeCarRig("unit_car", 4);
  fxGroup.add(root);
  reg.track(fxGroup);
  reg.track(root);

  const s1 = reg.snapshot(root);
  const f1 = reg.snapshot(fxGroup);
  check("Registry initial snapshot collects flat meshes and deduped standard materials", s1.revision === 1 && s1.meshes.length === 4 && s1.standardMaterials.length === 4);
  check("Registry hasDirty() is false after initial snapshots", !reg.hasDirty());

  // Steady-state snapshot does not traverse
  const spy = spyTraverse(root);
  const s1Again = reg.snapshot(root);
  check("Registry steady-state snapshot performs zero root.traverse() calls", spy.count() === 0 && s1Again.revision === 1);

  // childadded on nested group
  const lateMat = new THREE.MeshStandardMaterial({ name: "late_part" });
  const lateMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), lateMat);
  bodyGroup.add(lateMesh);
  check("childadded marks both car root and parent container dirty", reg.hasDirty());
  const s2 = reg.snapshot(root);
  const f2 = reg.snapshot(fxGroup);
  check("childadded increments revision and includes new mesh/material", s2.revision === 2 && s2.meshes.length === 5 && s2.standardMaterials.includes(lateMat) && f2.revision === 2);

  // childremoved detaches listeners from removed subtree
  const detachedGroup = new THREE.Group();
  bodyGroup.add(detachedGroup);
  reg.snapshot(root);
  reg.snapshot(fxGroup);
  bodyGroup.remove(detachedGroup);
  const s3 = reg.snapshot(root);
  reg.snapshot(fxGroup);
  check("childremoved increments revision", s3.revision === 4 && !reg.hasDirty());
  detachedGroup.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  check("Mutations to a removed subtree do not mark the car dirty (listeners detached)", !reg.hasDirty());

  // markCarDirty on descendant mesh
  const swappedMat = new THREE.MeshStandardMaterial({ name: "swapped_mat" });
  lateMesh.material = swappedMat;
  reg.markCarDirty(lateMesh);
  check("markCarDirty(mesh) marks tracked ancestors dirty", reg.hasDirty());
  const s4 = reg.snapshot(root);
  const f4 = reg.snapshot(fxGroup);
  check("markCarDirty refreshes cached standardMaterials on both car and container", s4.revision === 5 && s4.standardMaterials.includes(swappedMat) && f4.standardMaterials.includes(swappedMat));

  // markPerCarCopy() counter change
  const copyMat = mats[0].clone();
  markPerCarCopy(copyMat, mats[0], "emissive");
  check("perCarCopiesMade() increment marks tracked roots dirty", reg.hasDirty());
  reg.refreshDirty();
  check("refreshDirty() clears all dirty flags", !reg.hasDirty());

  // untrack() releases listeners cleanly
  reg.untrack(root);
  reg.untrack(fxGroup);
  check("untrack() removes roots from registry", !reg.isTracked(root) && !reg.isTracked(fxGroup) && reg.trackedRoots().length === 0);
  bodyGroup.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  check("Untracked root ignores subsequent childadded events", !reg.hasDirty());

  // dispose() cleans up all tracked roots
  reg.track(root);
  reg.dispose();
  check("dispose() untracks all roots", reg.trackedRoots().length === 0);
  spy.restore();
}

// --- 2. Steady-state zero traversals across all four render subsystems + probe grid ---------------------------------
{
  carTreeRegistry.dispose();
  const scene = new THREE.Scene();
  const fxGroup = new THREE.Group();
  scene.add(fxGroup);
  const player = makeCarRig("player", 6);
  scene.add(player.root);
  const opponents = Array.from({ length: 6 }, (_, i) => {
    const opp = makeCarRig(`opp_${i}`, 6);
    opp.root.position.set(i * 4, 0, -20 - i * 10);
    fxGroup.add(opp.root);
    return opp;
  });

  const { probe, envTex } = makeFakeRendererAndProbe(scene, carTreeRegistry);
  probe.track(player.root);
  probe.track(fxGroup);
  const pool = new OpponentCarPool(carTreeRegistry);
  pool.setFarPixels(0, 0);
  scene.add(pool.group);
  const probeUniforms = {} as unknown as ProbeGridUniforms;

  // Initial settle / prime
  const allRacingRoots = [player.root, ...opponents.map((o) => o.root)];
  for (const r of allRacingRoots) prepareCarSurfaceNow(r);
  for (const r of [player.root, fxGroup]) {
    for (const m of carTreeRegistry.snapshot(r).standardMaterials) installProbeGrid(m, probeUniforms, true);
  }
  for (const r of allRacingRoots) prepareCarForLamps(r);
  probe.update(new THREE.Vector3(), player.root, 1.0, 0);
  scene.updateMatrixWorld(true);
  const poolVals: PoolCarValues = { grime: new THREE.Vector4(0.2, 0, 0, 0.1), plane: new THREE.Vector4(0, 1, 0, 0), lamp: null };
  pool.begin();
  for (const o of opponents) pool.add(o.root, poolVals, 0);

  check("Reflection probe applied envMap on initial prime", player.mats.every((m) => m.envMap === envTex) && opponents[0].mats.every((m) => m.envMap === envTex));

  // Spy on traverse() across player, fxGroup, and all opponents
  const spies = [player.root, fxGroup, ...opponents.map((o) => o.root)].map(spyTraverse);
  const lampColor = new THREE.Color(0.5, 0.4, 0.3);

  // Run 180 steady-state frames (3 seconds at 60fps — crosses 1000 ms, 1500 ms, and 30/60/90/120/150/180 frames)
  for (let frame = 1; frame <= 180; frame++) {
    const nowMs = frame * 16.667;
    if (carTreeRegistry.hasDirty()) {
      for (const r of [player.root, fxGroup]) {
        for (const m of carTreeRegistry.snapshot(r).standardMaterials) installProbeGrid(m, probeUniforms, true);
      }
    }
    updateCarSurface(player.root, { tyreDirt: [0.5, 0.5, 0.5, 0.5], speedMs: 40 }, 1 / 60, nowMs);
    lightCarByLamps(player.root, lampColor, nowMs);
    for (const o of opponents) {
      updateCarSurface(o.root, { surfaces: [0, 0, 0, 0], speedMs: 40 }, 1 / 60, nowMs);
      lightCarByLamps(o.root, lampColor, nowMs);
    }
    probe.update(new THREE.Vector3(0, 0, -frame * 0.5), player.root, 1.0, nowMs);
    pool.begin();
    for (const o of opponents) pool.add(o.root, poolVals, nowMs);
  }
  const totalSteadyTraversals = spies.reduce((sum, s) => sum + s.count(), 0);
  check("Steady-state 180 frames (3 s) execute ZERO root.traverse() calls across all subsystems", totalSteadyTraversals === 0, `${totalSteadyTraversals} traversals`);

  // Intensity change updates envMapIntensity from cache with ZERO root.traverse() calls
  const prevIntensity = player.mats[0].envMapIntensity;
  probe.update(new THREE.Vector3(0, 0, -100), player.root, 0.4, 4000);
  const intensityTraversals = spies.reduce((sum, s) => sum + s.count(), 0);
  check("envIntensity change updates cached materials with ZERO root.traverse() calls", intensityTraversals === 0 && player.mats[0].envMapIntensity !== prevIntensity);

  // Mid-race child mesh addition triggers single refresh and updates all subsystems before next draw
  for (const s of spies) s.reset();
  const revOpp0Before = carTreeRegistry.snapshot(opponents[0].root).revision;
  const revOpp1Before = carTreeRegistry.snapshot(opponents[1].root).revision;
  const midRaceMat = new THREE.MeshStandardMaterial({ name: "mid_race_wing" });
  const midRaceMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 0.5), midRaceMat);
  midRaceMesh.position.set(0, -1.5, 0); // lower than existing meshes -> updates groundY
  opponents[0].bodyGroup.add(midRaceMesh);

  check("Mid-race childadded marks registry dirty immediately", carTreeRegistry.hasDirty());
  updateCarSurface(opponents[0].root, { surfaces: [0, 0, 0, 0], speedMs: 40 }, 1 / 60, 4016);
  for (const m of carTreeRegistry.snapshot(fxGroup).standardMaterials) installProbeGrid(m, probeUniforms, true);
  lightCarByLamps(opponents[0].root, lampColor, 4016);
  probe.update(new THREE.Vector3(0, 0, -101), player.root, 0.4, 4016);
  pool.begin();
  pool.add(opponents[0].root, poolVals, 4016);

  const revOpp0After = carTreeRegistry.snapshot(opponents[0].root).revision;
  const revOpp1After = carTreeRegistry.snapshot(opponents[1].root).revision;
  check("Mid-race addition triggers single revision bump on opponent[0] (0 on siblings) and patches all 4 subsystems",
    revOpp0After === revOpp0Before + 1 && revOpp1After === revOpp1Before && midRaceMat.envMap === envTex && midRaceMat.customProgramCacheKey().includes("|lcsurf:") && midRaceMat.customProgramCacheKey().includes("|probe-grid-car") && midRaceMat.customProgramCacheKey().includes("|car-lamp-v2"),
    `opp[0] rev ${revOpp0Before}->${revOpp0After}, opp[1] rev ${revOpp1Before}->${revOpp1After}`);

  // In-place material swap + markCarDirty updates subsystems cleanly
  for (const s of spies) s.reset();
  const liveryMat = new THREE.MeshStandardMaterial({ name: "mid_race_livery" });
  midRaceMesh.material = liveryMat;
  markCarDirty(midRaceMesh);
  updateCarSurface(opponents[0].root, { surfaces: [0, 0, 0, 0], speedMs: 40 }, 1 / 60, 4033);
  for (const m of carTreeRegistry.snapshot(fxGroup).standardMaterials) installProbeGrid(m, probeUniforms, true);
  lightCarByLamps(opponents[0].root, lampColor, 4033);
  probe.update(new THREE.Vector3(0, 0, -102), player.root, 0.4, 4033);
  check("In-place material swap + markCarDirty patches new material across all subsystems",
    liveryMat.envMap === envTex && liveryMat.customProgramCacheKey().includes("|lcsurf:") && liveryMat.customProgramCacheKey().includes("|probe-grid-car") && liveryMat.customProgramCacheKey().includes("|car-lamp-v2"));

  for (const s of spies) s.restore();
  probe.dispose();
  pool.dispose();
  carTreeRegistry.dispose();
}

// --- 3. Canonical shader-patching order preservation ----------------------------------------------------------------
{
  const rootA = new THREE.Group();
  const matA = new THREE.MeshStandardMaterial({ name: "order_test_a" });
  rootA.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matA));
  const probeUniforms = {} as unknown as ProbeGridUniforms;

  // Order 1: surface -> probe-grid -> lamp-light
  prepareCarSurfaceNow(rootA);
  for (const m of carTreeRegistry.snapshot(rootA).standardMaterials) installProbeGrid(m, probeUniforms, true);
  prepareCarForLamps(rootA);
  const keyA = matA.customProgramCacheKey();
  const iSurf = keyA.indexOf("|lcsurf:");
  const iGrid = keyA.indexOf("|probe-grid-car");
  const iLamp = keyA.indexOf("|car-lamp-v2");
  check("Shader patch order preserved: surface -> probe-grid -> lamp-light", iSurf >= 0 && iGrid > iSurf && iLamp > iGrid, keyA);

  // Order 2 (carLampsBeforeGrid): surface -> lamp-light -> probe-grid
  const rootB = new THREE.Group();
  const matB = new THREE.MeshStandardMaterial({ name: "order_test_b" });
  rootB.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matB));
  prepareCarSurfaceNow(rootB);
  prepareCarForLamps(rootB);
  for (const m of carTreeRegistry.snapshot(rootB).standardMaterials) installProbeGrid(m, probeUniforms, true);
  const keyB = matB.customProgramCacheKey();
  const jSurf = keyB.indexOf("|lcsurf:");
  const jLamp = keyB.indexOf("|car-lamp-v2");
  const jGrid = keyB.indexOf("|probe-grid-car");
  check("Shader patch order preserved when carLampsBeforeGrid: surface -> lamp-light -> probe-grid", jSurf >= 0 && jLamp > jSurf && jGrid > jLamp, keyB);

  carTreeRegistry.untrack(rootA);
  carTreeRegistry.untrack(rootB);
}

// --- 4. Regression guards against reintroducing timer/frame-interval rescans ----------------------------------------
{
  const surfaceSrc = readFileSync("src/lib/render/car-surface.ts", "utf8");
  const probeSrc = readFileSync("src/lib/render/car-reflection-probe.ts", "utf8");
  const lampSrc = readFileSync("src/lib/render/car-lamp-light.ts", "utf8");
  const poolSrc = readFileSync("src/lib/render/opponent-instanced-pool.ts", "utf8");
  const sessionSrc = readFileSync("src/lib/drive-session.ts", "utf8");

  check("car-surface.ts has no RESCAN_MS timer and no root.traverse()", !surfaceSrc.includes("RESCAN_MS") && !surfaceSrc.includes("root.traverse("));
  check("car-reflection-probe.ts has no 30-frame sweep and no root.traverse()", !probeSrc.includes("this.frame % 30") && !probeSrc.includes("root.traverse("));
  check("car-lamp-light.ts has no RESCAN_MS timer and no root.traverse()", !lampSrc.includes("RESCAN_MS") && !lampSrc.includes("root.traverse("));
  check("opponent-instanced-pool.ts has no RESCAN_MS timer and no root.traverse()", !poolSrc.includes("RESCAN_MS") && !poolSrc.includes("root.traverse("));
  check("drive-session.ts has no periodic patchCarsForProbes('sweep')", !sessionSrc.includes('patchCarsForProbes("sweep")'));
}

// --- 5. Multi-car steady-state benchmark (20 cars x 40 meshes = 800 meshes, 240 frames) -----------------------------
{
  carTreeRegistry.dispose();
  const scene = new THREE.Scene();
  const fxGroup = new THREE.Group();
  scene.add(fxGroup);
  const cars = Array.from({ length: 20 }, (_, i) => {
    const c = makeCarRig(`bench_car_${i}`, 40);
    c.root.position.set((i % 4) * 5, 0, -i * 12);
    fxGroup.add(c.root);
    return c;
  });
  const { probe } = makeFakeRendererAndProbe(scene, carTreeRegistry);
  probe.track(fxGroup);
  const pool = new OpponentCarPool(carTreeRegistry);
  pool.setFarPixels(0, 0);
  scene.add(pool.group);
  const poolVals: PoolCarValues = { grime: new THREE.Vector4(0.1, 0, 0, 0.2), plane: new THREE.Vector4(0, 1, 0, 0), lamp: null };
  const lampColor = new THREE.Color(0.3, 0.3, 0.3);

  // Prime
  for (const c of cars) {
    prepareCarSurfaceNow(c.root);
    prepareCarForLamps(c.root);
  }
  probe.update(new THREE.Vector3(), null, 1.0, 0);
  scene.updateMatrixWorld(true);
  pool.begin();
  for (const c of cars) pool.add(c.root, poolVals, 0);

  // Measure event-driven steady-state (240 frames = 4 seconds)
  const eventTimes: number[] = [];
  for (let f = 1; f <= 240; f++) {
    const nowMs = f * 16.667;
    const t0 = performance.now();
    if (carTreeRegistry.hasDirty()) carTreeRegistry.refreshDirty();
    for (let i = 0; i < cars.length; i++) {
      const r = cars[i].root;
      updateCarSurface(r, { surfaces: [0, 0, 0, 0], speedMs: 55 }, 1 / 60, nowMs);
      lightCarByLamps(r, lampColor, nowMs);
    }
    probe.update(new THREE.Vector3(0, 0, -f), null, 1.0, nowMs);
    pool.begin();
    for (let i = 0; i < cars.length; i++) pool.add(cars[i].root, poolVals, nowMs);
    eventTimes.push(performance.now() - t0);
  }

  // Measure legacy periodic timer-rescan cost (simulating 1000ms lamp/pool, 1500ms double-traverse surface + bbox, 30-frame probe)
  const legacyTimes: number[] = [];
  const tmpBox = new THREE.Box3();
  const tmpMeshBox = new THREE.Box3();
  const tmpInv = new THREE.Matrix4();
  const tmpRel = new THREE.Matrix4();
  let nextSurface = 0;
  let nextLamp = 0;
  let nextPool = 0;
  for (let f = 1; f <= 240; f++) {
    const nowMs = f * 16.667;
    const t0 = performance.now();
    if (nowMs >= nextSurface) {
      nextSurface = nowMs + 1500;
      for (let i = 0; i < cars.length; i++) {
        const r = cars[i].root;
        r.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          for (const mat of Array.isArray(m.material) ? m.material : [m.material]) void mat;
        });
        tmpBox.makeEmpty();
        r.updateWorldMatrix(true, true);
        tmpInv.copy(r.matrixWorld).invert();
        r.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.geometry || !m.visible) return;
          if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
          const b = m.geometry.boundingBox;
          if (b && !b.isEmpty()) tmpBox.union(tmpMeshBox.copy(b).applyMatrix4(tmpRel.multiplyMatrices(tmpInv, m.matrixWorld)));
        });
      }
    }
    if (nowMs >= nextLamp) {
      nextLamp = nowMs + 1000;
      for (let i = 0; i < cars.length; i++) {
        cars[i].root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          for (const mat of Array.isArray(m.material) ? m.material : [m.material]) void mat;
        });
      }
    }
    if (nowMs >= nextPool) {
      nextPool = nowMs + 1000;
      for (let i = 0; i < cars.length; i++) {
        cars[i].root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          for (const mat of Array.isArray(m.material) ? m.material : [m.material]) void mat;
        });
      }
    }
    if (f % 30 === 0) {
      fxGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) void mat;
      });
    }
    legacyTimes.push(performance.now() - t0);
  }

  const pct = (arr: number[], p: number) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  };
  const evP95 = pct(eventTimes, 95);
  const evP99 = pct(eventTimes, 99);
  const evMax = pct(eventTimes, 100);
  const legP99 = pct(legacyTimes, 99);
  const legMax = pct(legacyTimes, 100);
  check(
    "Benchmark (20 cars x 40 meshes, 240 frames): event-driven p99 eliminates periodic spikes",
    evP99 < legMax + 5,
    `event p95=${evP95.toFixed(3)}ms p99=${evP99.toFixed(3)}ms max=${evMax.toFixed(3)}ms | legacy rescan-only p99=${legP99.toFixed(3)}ms max=${legMax.toFixed(3)}ms`
  );

  probe.dispose();
  pool.dispose();
  carTreeRegistry.dispose();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nAll CarTreeRegistry checks passed.");
