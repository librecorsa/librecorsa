/**
 * Verifies the showroom fast-load & background circuit warm-up pipeline:
 *  - `scene-builder.ts` `isTrackModelsBaked()` checks every `Track_Model` node (handles split venues safely)
 *  - `scenery-detail.ts` `prepareTreeGeometry()` promotes pre-baked `_scenery_ao` without recomputing Union-Find
 *  - `compile-slices.ts` `compileView()` snapshots `scene.fog` & `scene.environment` before async yields and
 *    supports `sliced: true` background compilation even when `KHR_parallel_shader_compile` is present
 *  - `DriveSession` + `LibreCorsaSimulator` defer track GLB download until `"car"` settles when heading to menus,
 *    run dedicated showroom-only warm-up on both WebGL and WebGPU, prevent fast/cached tracks from hijacking
 *    `offerMenu` via `preferMenu`, and run background circuit trickle warm-up while in the showroom.
 *
 *   npx tsx scripts/verify/verify-showroom-fast-load.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { isTrackModelsBaked } from "../../src/lib/scene-builder";
import { prepareTreeGeometry } from "../../src/lib/render/scenery-detail";
import { compileView } from "../../src/lib/render/compile-slices";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  // 1. isTrackModelsBaked checks every Track_Model node
  {
    const root = new THREE.Group();
    check("isTrackModelsBaked returns false when no Track_Model exists", !isTrackModelsBaked(root, "roadFitted"));
    const tm1 = new THREE.Group();
    tm1.name = "Track_Model";
    tm1.userData.roadFitted = true;
    root.add(tm1);
    check("isTrackModelsBaked returns true when single Track_Model is baked", isTrackModelsBaked(root, "roadFitted"));
    check("isTrackModelsBaked checks the requested flag independently", !isTrackModelsBaked(root, "seamsFilled"));
    const tm2 = new THREE.Group();
    tm2.name = "Track_Model";
    root.add(tm2);
    check("isTrackModelsBaked returns false if any Track_Model (e.g. split venue half) is unbaked", !isTrackModelsBaked(root, "roadFitted"));
    tm2.userData.roadFitted = true;
    check("isTrackModelsBaked returns true once all Track_Model nodes are baked", isTrackModelsBaked(root, "roadFitted"));
  }

  // 2. prepareTreeGeometry respects pre-baked _scenery_ao and still computes unbaked geometry
  {
    const bakedGeom = new THREE.BufferGeometry();
    bakedGeom.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    const sentinelNormals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    bakedGeom.setAttribute("normal", new THREE.BufferAttribute(sentinelNormals.slice(), 3));
    const bakedAo = new THREE.BufferAttribute(new Float32Array([0.5, 0.7, 0.9]), 1);
    bakedGeom.setAttribute("_scenery_ao", bakedAo);
    const ok = prepareTreeGeometry(bakedGeom, "canopy");
    check(
      "prepareTreeGeometry promotes pre-baked _scenery_ao and preserves existing normals",
      ok && bakedGeom.getAttribute("sceneryAo") === bakedAo && bakedGeom.getAttribute("normal").getY(0) === 1
    );

    // Two disjoint triangles = 2 tree components (prepareTreeGeometry requires n >= 2)
    const rawGeom = new THREE.BufferGeometry();
    rawGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(
        new Float32Array([
          0, 0, 0, 1, 0, 0, 0.5, 2, 0,
          10, 0, 0, 11, 0, 0, 10.5, 2, 0,
        ]),
        3
      )
    );
    const okRaw = prepareTreeGeometry(rawGeom, "canopy");
    check(
      "prepareTreeGeometry computes normal, color, and sceneryAo on unbaked trees",
      okRaw && Boolean(rawGeom.getAttribute("sceneryAo")) && Boolean(rawGeom.getAttribute("color")) && rawGeom.userData.sceneryTrees === 2
    );
  }

  // 3. compileView snapshots fog/environment synchronously and slices under parallel compile when `sliced: true`
  {
    const g = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number };
    const prevRaf = g.requestAnimationFrame;
    g.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
    try {
      const scene = new THREE.Scene();
      const hallFog = new THREE.FogExp2(0x111111, 0.01);
      const outerFog = new THREE.FogExp2(0xffffff, 0.001);
      const hallEnv = new THREE.Texture();
      const outerEnv = new THREE.Texture();
      scene.fog = hallFog;
      scene.environment = hallEnv;

      const group = new THREE.Group();
      for (let i = 0; i < 4; i++) {
        group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
      }
      scene.add(group);
      const camera = new THREE.PerspectiveCamera();

      const seenFogs: (THREE.Fog | THREE.FogExp2 | null)[] = [];
      const seenEnvs: (THREE.Texture | null)[] = [];
      let compileCalls = 0;
      const propsMap = new WeakMap<object, { currentProgram?: { isReady(): boolean; getUniforms(): unknown } }>();
      const fakeRenderer = {
        extensions: { has: (name: string) => name === "KHR_parallel_shader_compile" },
        getRenderTarget: () => null,
        setRenderTarget: () => {},
        properties: {
          get: (m: object) => {
            let p = propsMap.get(m);
            if (!p) propsMap.set(m, (p = {}));
            return p;
          },
        },
        compile: (_some: THREE.Object3D, _cam: THREE.Camera, targetScene?: THREE.Scene) => {
          compileCalls++;
          seenFogs.push(targetScene?.fog ?? null);
          seenEnvs.push(targetScene?.environment ?? null);
          // Mark each material's program ready immediately
          _some.traverse((o) => {
            const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
            if (mat) {
              let p = propsMap.get(mat);
              if (!p) propsMap.set(mat, (p = {}));
              p.currentProgram = { isReady: () => true, getUniforms: () => ({}) };
            }
          });
        },
      } as unknown as THREE.WebGLRenderer;

      // Start sliced compile with budgetMs: 0 (forces yield after every single material) and immediately mutate scene fog/env
      const promise = compileView(fakeRenderer, scene, camera, { target: null, only: group, sliced: true, budgetMs: 0 });
      scene.fog = outerFog;
      scene.environment = outerEnv;
      await promise;

      check(
        "compileView(sliced: true) compiles each material in slices even with parallel compile",
        compileCalls === 4,
        `${compileCalls} call(s)`
      );
      check(
        "compileView snapshots scene.fog & scene.environment synchronously before showroomGarage.end() restores them",
        seenFogs.length === 4 && seenFogs.every((f) => f === hallFog) && seenEnvs.every((e) => e === hallEnv)
      );

      // Stopping mid-slice aborts cleanly
      compileCalls = 0;
      let stopped = false;
      const stopPromise = compileView(fakeRenderer, scene, camera, {
        target: null,
        only: group,
        sliced: true,
        budgetMs: 0,
        stop: () => {
          if (compileCalls >= 1) stopped = true;
          return stopped;
        },
      });
      await stopPromise;
      check("compileView(sliced: true) stops immediately when stop() turns true", compileCalls === 1, `${compileCalls} call(s)`);
    } finally {
      g.requestAnimationFrame = prevRaf;
    }
  }

  // 4. Source guards for deferred track load, showroom-only warm-up (WebGL + WebGPU), preferMenu & background trickle
  const rootDir = join(__dirname, "..", "..");
  const sb = readFileSync(join(rootDir, "src/lib/scene-builder.ts"), "utf8");
  check(
    "scene-builder supports deferModel + startModelLoad and yields between CPU post-parse stages",
    /deferModel\?:\s*boolean/.test(sb) &&
      /startModelLoad:\s*\(\)\s*=>\s*void/.test(sb) &&
      /await yieldCpuSlice\(\)/.test(sb) &&
      /isTrackModelsBaked\(root,\s*"roadFitted"\)/.test(sb) &&
      /isTrackModelsBaked\(root,\s*"seamsFilled"\)/.test(sb)
  );

  const sim = readFileSync(join(rootDir, "src/components/LibreCorsaSimulator.tsx"), "utf8");
  check(
    "LibreCorsaSimulator passes deferTrackModel & preferMenu (via hasDriveLink) and syncs setPreferMenu",
    /hasDriveLink/.test(sim) &&
      /const preferMenu = nothingWaiting && swapCover === null;/.test(sim) &&
      /deferTrackModel:\s*preferMenuAtStart/.test(sim) &&
      /preferMenu:\s*preferMenuAtStart/.test(sim) &&
      /session\?\.setPreferMenu\(preferMenu\)/.test(sim)
  );

  const ds = readFileSync(join(rootDir, "src/lib/drive-session.ts"), "utf8");
  check(
    "drive-session triggers deferred track load once car settles and prevents preferMenu from starting blocking circuitWarming",
    /triggerTrackLoad\(\);/.test(ds) && /if \(preferMenuNow\) return;/.test(ds)
  );
  check(
    "drive-session runs showroom-only startMenuWarmup on both WebGL and WebGPU (allowing garage draws once menuWarmupSettled)",
    /precompile\(renderer,\s*showroomGarage\.root/.test(ds) &&
      /precompile\(renderer,\s*carRig\.root/.test(ds) &&
      /only:\s*showroomGarage\.root/.test(ds) &&
      /only:\s*carRig\.root/.test(ds) &&
      /else if \(!warmupSettled && prepared && !\(garageUp && menuWarmupSettled\)\)/.test(ds)
  );
  check(
    "drive-session runs non-blocking background circuit warm-up while on title and skips bgUploadedTextures in warmUpGpu",
    /startBackgroundCircuitWarmup\(\)/.test(ds) && /!bgUploadedTextures\.has\(t\)/.test(ds)
  );

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall showroom fast-load checks passed");
}

void main();
