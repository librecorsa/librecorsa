/**
 * Verifies deterministic GPU resource teardown and WebGL2 context loss cleanup:
 *  - `program-retention.ts`: `retainWebGLPrograms` exposes `release()` that decrements retained `usedTimes` and clears tracking
 *  - `showroom-garage.ts`: `ShowroomGarage` retains the PMREM `WebGLRenderTarget` and disposes the render target on `dispose()`
 *  - `webgpu/atmosphere.ts`: `createAtmosphere` exposes `dispose()` that disposes and clears the lazy `idle` `THREE.RenderTarget`
 *  - `webgpu/post.ts`: scopes `dirtTexture` per post instance and disposes `atmo` and `dirtTexture` in `dispose()`
 *  - `drive-session.ts`: disposes `darkSpots`, calls `programsKept?.release()` before `renderer.dispose()`, calls
 *    `renderer.forceContextLoss()` after `gpuLayer.dispose()` and `renderer.dispose()`, detaches `renderer.domElement`,
 *    and preserves `prepared.release()` for WebGPU renderer pooling.
 *
 *   node scripts/verify/run-verify.mjs teardown-cleanup
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { retainWebGLPrograms } from "../../src/lib/render/program-retention";
import { ShowroomGarage } from "../../src/lib/render/showroom-garage";
import { createAtmosphere } from "../../src/lib/render/webgpu/atmosphere";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

function makeFakeCanvas() {
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
    globalCompositeOperation: "",
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    arc() {},
    stroke() {},
    fill() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fillText() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };
  return {
    width: 0,
    height: 0,
    getContext: () => ctx,
  };
}

async function main() {
  // 1. retainWebGLPrograms: tick() increments usedTimes once per program up to max, release() decrements and clears
  {
    const p1 = { usedTimes: 1 };
    const p2 = { usedTimes: 3 };
    const p3 = { usedTimes: 2 };
    const programs: Array<{ usedTimes: number }> = [p1, p2];
    const fakeRenderer = { info: { programs } } as unknown as THREE.WebGLRenderer;

    const keeper = retainWebGLPrograms(fakeRenderer, 2);
    keeper.tick();
    keeper.tick(); // idempotent while list unchanged
    check(
      "retainWebGLPrograms.tick increments usedTimes once per program",
      p1.usedTimes === 2 && p2.usedTimes === 4,
      `usedTimes=[${p1.usedTimes}, ${p2.usedTimes}]`
    );

    // Past max=2, p3 should not be retained
    programs.push(p3);
    keeper.tick();
    check(
      "retainWebGLPrograms.tick respects max limit",
      p3.usedTimes === 2,
      `p3.usedTimes=${p3.usedTimes}`
    );

    keeper.release();
    check(
      "retainWebGLPrograms.release decrements extra usedTimes on retained programs",
      p1.usedTimes === 1 && p2.usedTimes === 3 && p3.usedTimes === 2,
      `usedTimes=[${p1.usedTimes}, ${p2.usedTimes}, ${p3.usedTimes}]`
    );

    // Calling release() again is a safe no-op
    keeper.release();
    check(
      "retainWebGLPrograms.release is idempotent",
      p1.usedTimes === 1 && p2.usedTimes === 3,
      `usedTimes=[${p1.usedTimes}, ${p2.usedTimes}]`
    );
  }

  // 2. ShowroomGarage retains and disposes PMREM WebGLRenderTarget
  {
    const g = globalThis as unknown as {
      document?: unknown;
      window?: unknown;
      getComputedStyle?: unknown;
    };
    const prevDoc = g.document;
    const prevWin = g.window;
    const prevCss = g.getComputedStyle;
    g.document = {
      documentElement: { dataset: {} },
      createElement: (tag: string) => (tag === "canvas" ? makeFakeCanvas() : {}),
      createElementNS: (_ns: string, tag: string) =>
        tag === "img" ? { addEventListener() {}, removeEventListener() {}, src: "" } : makeFakeCanvas(),
    };
    g.window = { location: { search: "" } };
    g.getComputedStyle = () => ({ getPropertyValue: () => "" });

    try {
      const scene = new THREE.Scene();
      const fakeRenderer = { toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer;
      let rtDisposed = 0;
      let texDisposed = 0;
      const fakeTex = new THREE.Texture();
      const origTexDispose = fakeTex.dispose.bind(fakeTex);
      fakeTex.dispose = () => {
        texDisposed++;
        origTexDispose();
      };
      const fakeTarget = {
        texture: fakeTex,
        dispose() {
          rtDisposed++;
          fakeTex.dispose();
        },
      } as unknown as THREE.WebGLRenderTarget;

      const garage = new ShowroomGarage(scene, fakeRenderer, () => ({
        fromScene: () => fakeTarget,
        dispose() {},
      }) as unknown as THREE.PMREMGenerator);

      garage.ensureBuilt();
      garage.dispose();
      check(
        "ShowroomGarage.dispose disposes the PMREM WebGLRenderTarget",
        rtDisposed === 1 && texDisposed === 1,
        `rtDisposed=${rtDisposed}, texDisposed=${texDisposed}`
      );

      // Idempotent second dispose
      garage.dispose();
      check(
        "ShowroomGarage.dispose is idempotent on repeated calls",
        rtDisposed === 1,
        `rtDisposed=${rtDisposed}`
      );
    } finally {
      g.document = prevDoc;
      g.window = prevWin;
      g.getComputedStyle = prevCss;
    }
  }

  // 3. createAtmosphere.dispose() disposes lazy idle THREE.RenderTarget and is safe when unused
  {
    const g = globalThis as unknown as { window?: unknown };
    const prevWin = g.window;
    g.window = { location: { search: "" } };
    try {
      const air = {
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunColor: { value: new THREE.Color(1, 1, 1) },
        fogDensity: { value: 0 },
        fogHeightM: { value: 30 },
        fogGroundY: { value: 0 },
      } as unknown as Parameters<typeof createAtmosphere>[0];

      const unused = createAtmosphere(air, { reversedDepth: false });
      unused.dispose();
      check("createAtmosphere.dispose is safe when stage() was never called", true);

      const used = createAtmosphere(air, { reversedDepth: false });
      const origDispose = THREE.RenderTarget.prototype.dispose;
      let rtDisposeCount = 0;
      THREE.RenderTarget.prototype.dispose = function (this: THREE.RenderTarget) {
        rtDisposeCount++;
        return origDispose.call(this);
      };
      try {
        const fakeTex = {} as unknown as Parameters<typeof used.stage>[0];
        const fakeCam = new THREE.PerspectiveCamera();
        used.stage(fakeTex, fakeTex, fakeCam, { volumetric: false, sunrays: false, flash: false, mist: false }, [], () => {});
        used.dispose();
        const afterFirst = rtDisposeCount;
        used.dispose();
        check(
          "createAtmosphere.dispose disposes lazy idle THREE.RenderTarget once and clears it",
          afterFirst === 1 && rtDisposeCount === 1,
          `rtDisposeCount=${rtDisposeCount}`
        );
      } finally {
        THREE.RenderTarget.prototype.dispose = origDispose;
      }
    } finally {
      g.window = prevWin;
    }
  }

  // 4. Source contract checks for drive-session.ts and webgpu/post.ts
  const rootDir = join(__dirname, "..", "..");
  const ds = readFileSync(join(rootDir, "src/lib/drive-session.ts"), "utf8");
  const tdStart = ds.indexOf("this.teardown = () => {");
  const tdEnd = ds.indexOf("private publish(", tdStart);
  const teardown = tdStart >= 0 && tdEnd > tdStart ? ds.slice(tdStart, tdEnd) : "";

  const idxGpuDispose = teardown.indexOf("gpuLayer.dispose();");
  const idxDarkSpots = teardown.indexOf("for (const spot of darkSpots)");
  const idxProgramsRelease = teardown.indexOf("programsKept?.release();");
  const idxRendererDispose = teardown.indexOf("renderer.dispose();");
  const idxForceLoss = teardown.indexOf("renderer.forceContextLoss();");
  const idxDomRemove = teardown.indexOf("renderer.domElement.remove();");

  check(
    "DriveSession.teardown disposes every darkSpot, removes light/target, calls forgetOffscreen, and empties darkSpots",
    idxDarkSpots >= 0 &&
      /for \(const spot of darkSpots\)[\s\S]*?forgetOffscreen\(spot\);[\s\S]*?spot\.removeFromParent\(\);[\s\S]*?spot\.target\.removeFromParent\(\);[\s\S]*?spot\.dispose\(\);[\s\S]*?darkSpots\.length = 0;/.test(
        teardown
      )
  );
  check(
    "DriveSession.teardown orders gpuLayer.dispose -> programsKept?.release -> renderer.dispose -> forceContextLoss -> domElement.remove",
    idxGpuDispose >= 0 &&
      idxGpuDispose < idxProgramsRelease &&
      idxProgramsRelease < idxRendererDispose &&
      idxRendererDispose < idxForceLoss &&
      idxForceLoss < idxDomRemove,
    `indices=[${idxGpuDispose}, ${idxProgramsRelease}, ${idxRendererDispose}, ${idxForceLoss}, ${idxDomRemove}]`
  );
  check(
    "DriveSession.teardown preserves prepared.release() without WebGL context loss on WebGPU sessions",
    /if \(prepared\)\s*\{\s*prepared\.release\(\);\s*\}\s*else\s*\{[\s\S]*?programsKept\?\.release\(\);[\s\S]*?renderer\.dispose\(\);[\s\S]*?if \(!gl\?\.isContextLost\(\)\) renderer\.forceContextLoss\(\);[\s\S]*?renderer\.domElement\.remove\(\);\s*\}/.test(
      teardown
    )
  );

  const post = readFileSync(join(rootDir, "src/lib/render/webgpu/post.ts"), "utf8");
  check(
    "webgpu/post.ts scopes dirtTexture inside createWebGpuPost and disposes atmo and dirtTexture in dispose()",
    !/^let dirtTexture:/m.test(post) &&
      /atmo\.dispose\(\);/.test(post) &&
      /dirtTexture\?\.dispose\(\);\s*dirtTexture = null;/.test(post)
  );

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall teardown cleanup checks passed");
}

void main();
