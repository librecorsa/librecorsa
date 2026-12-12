/**
 * Verifies WebGPU renderer lifecycle contracts, GpuLayer listener cleanup, and KTX2 post-loss re-hydration:
 *  1. PreparedRenderer.onDeviceLost supports multiple subscribers, returns unsubscribe callbacks, and clears on release.
 *  2. GpuLayer.onLost / onRestored return unsubscribe callbacks and GpuLayer.dispose() unbinds all WebGL & WebGPU listeners.
 *  3. WebGPU internal-reset contract: validates all 9 required Three.js internal managers at creation time,
 *     drops & disposes the kept renderer if validation fails or any manager dispose() throws during release(),
 *     and verifies package.json pins three at 0.187.0 while node_modules/three/build/three.webgpu.js still uses them.
 *  4. KTX2 CPU mipmap release & post-loss re-hydration: ktx2ReleaseTexels attaches userData.lcKtx2Source while still
 *     releasing CPU mipmaps on upload, and rehydrateKtx2Textures re-fetches/transcodes from a GLB with balanced
 *     acquire/release loader calls and clean error propagation on failure.
 *
 *   npx tsx scripts/verify/verify-gpu-lifecycle.ts
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import {
  WEBGPU_REQUIRED_INTERNAL_MANAGERS,
  validateWebGPURendererInternals,
  rendererState,
  createPreparedWebGPULifecycle,
  type PreparedRenderer,
} from "../../src/lib/render/webgpu-renderer";
import { createGpuLayer } from "../../src/lib/render/gpu-layer";
import { ktx2ReleaseTexels, rehydrateKtx2Textures, type Ktx2RehydrateRef } from "../../src/lib/render/ktx2";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

type FakeRenderer = Record<string, unknown> & {
  shadowMap: Record<string, unknown>;
  xr: { enabled: boolean };
  info: { autoReset: boolean };
  dispose(): void;
};

function makeFakeWebGPURenderer(overrides: Partial<Record<string, unknown>> = {}) {
  const disposedManagers: string[] = [];
  let fullDisposeCalls = 0;
  const renderer: FakeRenderer = {
    domElement: {
      width: 1280,
      height: 720,
      style: { cursor: "", touchAction: "" },
      addEventListener: () => {},
      removeEventListener: () => {},
      remove: () => {},
    },
    backend: { trackTimestamp: false },
    shadowMap: { enabled: true, type: 2, autoUpdate: true },
    xr: { enabled: false },
    info: { autoReset: true },
    toneMapping: 0,
    toneMappingExposure: 1,
    outputColorSpace: "srgb",
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: true,
    sortObjects: true,
    localClippingEnabled: false,
    contextNode: null,
    inspector: null,
    getClearColor: (c: { copy(src: { r: number; g: number; b: number }): unknown }) => c.copy({ r: 0, g: 0, b: 0 }),
    getClearAlpha: () => 1,
    setAnimationLoop: () => {},
    setRenderTarget: () => {},
    setMRT: () => {},
    setClearColor: () => {},
    dispose: () => {
      fullDisposeCalls++;
    },
  };
  for (const key of WEBGPU_REQUIRED_INTERNAL_MANAGERS) {
    renderer[key] = {
      dispose: () => {
        disposedManagers.push(key);
      },
    };
  }
  Object.assign(renderer, overrides);
  return {
    renderer,
    disposedManagers,
    get fullDisposeCalls() {
      return fullDisposeCalls;
    },
  };
}

/** Builds a minimal valid GLB binary with one bufferView containing `payload` */
function buildSyntheticGlb(payload: Uint8Array): ArrayBuffer {
  const jsonObj = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: payload.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: payload.byteLength }],
    images: [{ bufferView: 0, mimeType: "image/ktx2" }],
  };
  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonBytesRaw.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytesRaw.byteLength + jsonPad;

  const binPad = (4 - (payload.byteLength % 4)) % 4;
  const binChunkLen = payload.byteLength + binPad;

  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);

  // Header
  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  // JSON chunk
  let off = 12;
  view.setUint32(off, jsonChunkLen, true);
  view.setUint32(off + 4, 0x4e4f534a, true); // JSON
  bytes.set(jsonBytesRaw, off + 8);
  for (let i = 0; i < jsonPad; i++) bytes[off + 8 + jsonBytesRaw.byteLength + i] = 0x20;
  off += 8 + jsonChunkLen;

  // BIN chunk
  view.setUint32(off, binChunkLen, true);
  view.setUint32(off + 4, 0x004e4942, true); // BIN\0
  bytes.set(payload, off + 8);
  return out;
}

async function main() {
  // ---------------------------------------------------------------------------
  // 1. Three.js version pin & internal manager contract in node_modules
  // ---------------------------------------------------------------------------
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  check("package.json pins three to 0.187.0", pkg.dependencies?.three === "0.187.0", `found ${pkg.dependencies?.three}`);

  const threeWebgpuSrc = readFileSync(join(repoRoot, "node_modules/three/build/three.webgpu.js"), "utf8");
  const missingInThree = WEBGPU_REQUIRED_INTERNAL_MANAGERS.filter(
    (key) => !threeWebgpuSrc.includes(`this.${key}.dispose()`)
  );
  check(
    "three.webgpu.js WebGPURenderer.dispose() calls all 9 required internal managers",
    missingInThree.length === 0,
    missingInThree.length ? `missing: ${missingInThree.join(", ")}` : `${WEBGPU_REQUIRED_INTERNAL_MANAGERS.length}/9 present`
  );

  // ---------------------------------------------------------------------------
  // 2. validateWebGPURendererInternals & rendererState strict disposal
  // ---------------------------------------------------------------------------
  {
    const fake = makeFakeWebGPURenderer();
    let threw = false;
    try {
      validateWebGPURendererInternals(fake.renderer);
    } catch {
      threw = true;
    }
    check("validateWebGPURendererInternals accepts renderer with all 9 managers", !threw);

    const reset = rendererState(fake.renderer);
    reset();
    check(
      "rendererState reset() disposes every required internal manager",
      WEBGPU_REQUIRED_INTERNAL_MANAGERS.every((k) => fake.disposedManagers.includes(k)),
      `disposed ${fake.disposedManagers.length}/${WEBGPU_REQUIRED_INTERNAL_MANAGERS.length}`
    );

    // Missing manager fails at creation time
    for (const missingKey of ["_textures", "lighting", "_bindings"] as const) {
      const broken = makeFakeWebGPURenderer({ [missingKey]: undefined });
      let errMsg = "";
      try {
        validateWebGPURendererInternals(broken.renderer);
      } catch (err) {
        errMsg = err instanceof Error ? err.message : String(err);
      }
      check(
        `validateWebGPURendererInternals throws when ${missingKey} is missing`,
        errMsg.includes(missingKey),
        errMsg.slice(0, 72)
      );
    }

    // Non-callable dispose fails at creation time
    const nonCallable = makeFakeWebGPURenderer({ _nodes: { dispose: "nope" } });
    let nonCallableErr = "";
    try {
      validateWebGPURendererInternals(nonCallable.renderer);
    } catch (err) {
      nonCallableErr = err instanceof Error ? err.message : String(err);
    }
    check(
      "validateWebGPURendererInternals throws when manager.dispose is not a function",
      nonCallableErr.includes("_nodes"),
      nonCallableErr.slice(0, 72)
    );
  }

  // ---------------------------------------------------------------------------
  // 3. PreparedRenderer.onDeviceLost Set subscribers, unsubscribe, & release()
  // ---------------------------------------------------------------------------
  {
    let lostMessage: string | null = null;
    const fake = makeFakeWebGPURenderer();
    const { prepared, notifyDeviceLost } = createPreparedWebGPULifecycle({
      key: "test-lost",
      renderer: fake.renderer,
      backend: "webgpu",
      gpuName: "test-gpu",
      features: [],
      kit: {} as never,
      queueDone: async () => {},
      getLostMessage: () => lostMessage,
    });

    const hits: string[] = [];
    const unsubA = prepared.onDeviceLost((reason) => hits.push(`a:${reason}`));
    const unsubB = prepared.onDeviceLost((reason) => hits.push(`b:${reason}`));
    // Unsubscribe A before device loss; calling unsubA twice is idempotent
    unsubA();
    unsubA();

    lostMessage = "simulated GPU reset";
    notifyDeviceLost(lostMessage);
    check(
      "PreparedRenderer.onDeviceLost notifies remaining subscribers and skips unsubscribed",
      hits.length === 1 && hits[0] === "b:simulated GPU reset",
      `hits=${JSON.stringify(hits)}`
    );

    // Late subscriber after device already lost is notified immediately
    const lateHits: string[] = [];
    const unsubLate = prepared.onDeviceLost((reason) => lateHits.push(reason));
    check(
      "PreparedRenderer.onDeviceLost notifies late subscriber after device already lost",
      lateHits.length === 1 && lateHits[0] === "simulated GPU reset",
      `lateHits=${JSON.stringify(lateHits)}`
    );
    unsubB();
    unsubLate();

    // Release after device lost drops kept renderer and disposes completely
    prepared.release();
    check(
      "release() after device lost disposes renderer completely instead of keeping",
      fake.fullDisposeCalls === 1,
      `fullDispose=${fake.fullDisposeCalls}`
    );
  }

  // Happy-path release() resets kept renderer and clears subscribers
  {
    const fake = makeFakeWebGPURenderer();
    const { prepared, notifyDeviceLost } = createPreparedWebGPULifecycle({
      key: "test-healthy",
      renderer: fake.renderer,
      backend: "webgpu",
      gpuName: "test-gpu",
      features: [],
      kit: {} as never,
      queueDone: async () => {},
      getLostMessage: () => null,
    });
    let staleCalled = false;
    prepared.onDeviceLost(() => {
      staleCalled = true;
    });
    prepared.release();
    check(
      "healthy release() resets all 9 internal managers without full dispose()",
      fake.fullDisposeCalls === 0 && fake.disposedManagers.length === WEBGPU_REQUIRED_INTERNAL_MANAGERS.length,
      `fullDispose=${fake.fullDisposeCalls} managers=${fake.disposedManagers.length}`
    );

    // Device lost firing after release must not invoke cleared session subscribers
    notifyDeviceLost("late loss");
    check("release() clears device-lost subscribers so stale listeners are not called", !staleCalled);
  }

  // Missing manager at creation time logs warning and disposes completely on release()
  {
    const fake = makeFakeWebGPURenderer({ _bindings: undefined });
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const { prepared } = createPreparedWebGPULifecycle({
        key: "test-missing-mgr",
        renderer: fake.renderer,
        backend: "webgpu",
        gpuName: "test-gpu",
        features: [],
        kit: {} as never,
        queueDone: async () => {},
        getLostMessage: () => null,
      });
      prepared.release();
    } finally {
      console.warn = origWarn;
    }
    check(
      "missing internal manager at creation logs warning and disposes completely on release()",
      fake.fullDisposeCalls === 1 && warnings.some((w) => w.includes("_bindings")),
      `fullDispose=${fake.fullDisposeCalls} warnings=${warnings.length}`
    );
  }

  // Throwing manager dispose() during release() logs warning, drops kept renderer, and disposes completely
  {
    const fake = makeFakeWebGPURenderer({
      _textures: {
        dispose: () => {
          throw new Error("boom in _textures.dispose");
        },
      },
    });
    const { prepared } = createPreparedWebGPULifecycle({
      key: "test-throw-dispose",
      renderer: fake.renderer,
      backend: "webgpu",
      gpuName: "test-gpu",
      features: [],
      kit: {} as never,
      queueDone: async () => {},
      getLostMessage: () => null,
    });
    const origWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      prepared.release();
    } finally {
      console.warn = origWarn;
    }
    check(
      "throwing internal manager dispose() drops kept renderer, disposes completely, and logs warning",
      fake.fullDisposeCalls === 1 && warnings.some((w) => w.includes("boom in _textures.dispose")),
      `fullDispose=${fake.fullDisposeCalls} warnings=${warnings.length}`
    );
  }

  // ---------------------------------------------------------------------------
  // 4. GpuLayer.onLost / onRestored unsubscribe & dispose() cleanup
  // ---------------------------------------------------------------------------
  {
    // WebGL path
    const listeners = new Map<string, Set<EventListener>>();
    const fakeCanvas = {
      addEventListener(type: string, fn: EventListener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn);
      },
    };
    const fakeGlRenderer = {
      domElement: fakeCanvas,
      getContext: () => ({
        getExtension: () => null,
        isContextLost: () => false,
      }),
    } as unknown as THREE.WebGLRenderer;

    const layer = createGpuLayer(fakeGlRenderer, null, { gpuName: "test", timing: false });
    const offLost1 = layer.onLost(() => {});
    layer.onLost(() => {});
    const offRestored1 = layer.onRestored(() => {});
    layer.onRestored(() => {});

    check(
      "GpuLayer WebGL registers lost and restored listeners on canvas",
      (listeners.get("webglcontextlost")?.size ?? 0) === 2 && (listeners.get("webglcontextrestored")?.size ?? 0) === 2
    );

    offLost1();
    offLost1(); // idempotent
    offRestored1();
    check(
      "GpuLayer WebGL unsubscribe removes only the targeted listener",
      (listeners.get("webglcontextlost")?.size ?? 0) === 1 && (listeners.get("webglcontextrestored")?.size ?? 0) === 1
    );

    layer.dispose();
    check(
      "GpuLayer WebGL dispose() unbinds all remaining canvas listeners",
      (listeners.get("webglcontextlost")?.size ?? 0) === 0 && (listeners.get("webglcontextrestored")?.size ?? 0) === 0
    );
  }

  {
    // WebGPU path: repeated session create/dispose cycles leave 0 leaked listeners on a kept PreparedRenderer
    const activeWebGpuListeners = new Set<(reason: string) => void>();
    const fakePrepared = {
      backend: "webgpu" as const,
      kit: { createGpuTimer: () => null },
      renderer: {
        domElement: {
          addEventListener: () => {},
          removeEventListener: () => {},
        },
        backend: { device: null },
      },
      onDeviceLost: (fn: (reason: string) => void) => {
        activeWebGpuListeners.add(fn);
        return () => {
          activeWebGpuListeners.delete(fn);
        };
      },
      release: () => {},
    } as unknown as PreparedRenderer;

    for (let i = 0; i < 5; i++) {
      const layer = createGpuLayer(fakePrepared.renderer, fakePrepared, { gpuName: "test", timing: false });
      const offA = layer.onLost(() => {});
      layer.onLost(() => {});
      offA();
      layer.dispose();
    }
    check(
      "GpuLayer WebGPU dispose() unbinds onDeviceLost across 5 session cycles with 0 leaks",
      activeWebGpuListeners.size === 0,
      `remaining=${activeWebGpuListeners.size}`
    );
  }

  // ---------------------------------------------------------------------------
  // 5. KTX2 CPU mipmap release & post-loss re-hydration
  // ---------------------------------------------------------------------------
  {
    const ktxPayload = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 1, 2, 3, 4]);
    const tex2 = new THREE.CompressedTexture(
      [{ data: new Uint8Array(64), width: 4, height: 4 } as unknown as ImageData],
      4,
      4,
      THREE.RGBA_BPTC_Format
    );
    tex2.userData.mimeType = "image/ktx2";
    const tex2Mat = new THREE.MeshStandardMaterial({ map: tex2 });
    const tex2Mesh = new THREE.Mesh(new THREE.BoxGeometry(), tex2Mat);
    const tex2Root = new THREE.Group();
    tex2Root.add(tex2Mesh);
    const parserStub = {
      json: {
        textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
        images: [{ bufferView: 0, mimeType: "image/ktx2" }],
      },
      associations: new Map([[tex2, { textures: 0 }]]),
    };
    const p = ktx2ReleaseTexels(parserStub as never, () => "/models/test-car.glb");
    await p.afterRoot?.({ scenes: [tex2Root] } as never);

    const ref = tex2.userData.lcKtx2Source as Ktx2RehydrateRef | undefined;
    check(
      "ktx2ReleaseTexels attaches userData.lcKtx2Source with URL and bufferView",
      ref?.url === "/models/test-car.glb" && ref.bufferView === 0 && ref.imageIndex === 0,
      JSON.stringify(ref)
    );

    // Trigger onUpdate (simulating WebGL upload) -> mipmaps must be released to 0 bytes
    tex2.onUpdate?.(tex2);
    check(
      "ktx2ReleaseTexels still releases CPU mipmaps after upload (zero heap retention)",
      tex2.mipmaps[0].data.byteLength === 0 && tex2.userData.lcKtx2Released === true,
      `byteLength=${tex2.mipmaps[0].data.byteLength} released=${String(tex2.userData.lcKtx2Released)}`
    );

    // Re-hydrate from synthetic GLB using injected fetch + KTX2 loader hooks
    const syntheticGlb = buildSyntheticGlb(ktxPayload);
    let acquires = 0;
    let releases = 0;
    let receivedPayloadLen = 0;
    const fakeLoader = {
      parse: (buf: ArrayBuffer, onLoad: (t: THREE.CompressedTexture) => void) => {
        receivedPayloadLen = buf.byteLength;
        const fresh = new THREE.CompressedTexture(
          [{ data: new Uint8Array(128), width: 4, height: 4 } as unknown as ImageData],
          4,
          4,
          THREE.RGBA_BPTC_Format
        );
        onLoad(fresh);
      },
    };

    const rehydratedCount = await rehydrateKtx2Textures(tex2Root, {
      fetchBuffer: async () => syntheticGlb,
      waitReady: async () => {},
      acquireLoader: () => {
        acquires++;
        return fakeLoader as never;
      },
      releaseLoader: () => {
        releases++;
      },
    });
    check(
      "rehydrateKtx2Textures restores mipmaps, balances acquire/release, and re-arms releaseTexels",
      rehydratedCount === 1 &&
        acquires === 1 &&
        releases === 1 &&
        receivedPayloadLen === ktxPayload.byteLength &&
        tex2.mipmaps[0].data.byteLength === 128 &&
        tex2.userData.lcKtx2Released === false,
      `count=${rehydratedCount} acquires=${acquires} releases=${releases} bytes=${tex2.mipmaps[0].data.byteLength}`
    );

    // Simulate upload on the restored WebGL2 context -> mipmaps released again
    tex2.onUpdate?.(tex2);
    check(
      "rehydrated KTX2 texture releases CPU mipmaps again after re-upload",
      tex2.mipmaps[0].data.byteLength === 0 && tex2.userData.lcKtx2Released === true
    );

    // Failure path: fetch error rejects cleanly and still calls releaseLoader symmetrically
    let failAcquires = 0;
    let failReleases = 0;
    let threw = false;
    try {
      await rehydrateKtx2Textures(tex2Root, {
        fetchBuffer: async () => {
          throw new Error("network offline");
        },
        waitReady: async () => {},
        acquireLoader: () => {
          failAcquires++;
          return fakeLoader as never;
        },
        releaseLoader: () => {
          failReleases++;
        },
      });
    } catch {
      threw = true;
    }
    check(
      "rehydrateKtx2Textures rejects cleanly on fetch error and still releases KTX2 loader",
      threw && failAcquires === 1 && failReleases === 1,
      `threw=${threw} acquires=${failAcquires} releases=${failReleases}`
    );
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll GPU lifecycle checks passed.");
}

void main();
