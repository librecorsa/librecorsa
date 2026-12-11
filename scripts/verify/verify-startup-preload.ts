/**
 * Startup preloading, deferred audio, shared Basis transcoder, parallel WAV fallback, and concurrent mod loading:
 *  - glb-prefetch.ts + gltf-loader.ts: streaming progress (X-File-Size / Content-Length), one-shot handoff,
 *    sealed-content opening on prefetched buffers, batch cancellation/eviction, and resolveStartupGlbUrls;
 *  - TrackGate.tsx & drive-session.ts: web host skips mod-loader, prefetches GLBs alongside activateTrack,
 *    cancels unused prefetches on failure/fallback/superseding, and defers prefetchSoundBank until track+car settle;
 *  - DesktopKtx2Loader (ktx2.ts): etc1s, uastc, and any pools share a single basis_transcoder.js + .wasm download;
 *  - prefetchSoundBank (lc26-audio.ts): omits engine loop .ogg files in granular mode, includes them when granular
 *    is unavailable, and bounds concurrent .ogg fetches to <= 6;
 *  - CarAudioEngine.loadRealSamples (CarAudio.ts): parallel fetch/decode preserving F1_SAMPLE_LAYERS order and
 *    sampleGen disposal guards;
 *  - mod-loader.ts: concurrent manifest & car physics reads with deterministic ordering, duplicate-ID precedence,
 *    and identical error reporting.
 *
 *   node scripts/verify/run-verify.mjs startup-preload
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import {
  clearPrefetchedGlbs,
  prefetchedGlbCount,
  prefetchGlb,
  prefetchGlbs,
  resolveStartupGlbUrls,
  takePrefetchedGlb,
} from "../../src/lib/render/glb-prefetch";
import { createGltfLoader } from "../../src/lib/render/gltf-loader";
import { DesktopKtx2Loader } from "../../src/lib/render/ktx2";
import { prefetchSoundBank } from "../../src/lib/sim/lc26-audio";
import { CarAudioEngine, F1_SAMPLE_LAYERS } from "../../src/lib/sim/CarAudio";
import { modsAvailableOn } from "../../src/lib/mods/mod-manifest";
import { readPackages } from "../../src/lib/mods/mod-loader";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failed++;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Minimal valid binary GLB (glTF 2.0 empty scene) */
function makeMinimalGlb(): Uint8Array {
  const jsonText = JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [] }], scene: 0 });
  const pad = (4 - (jsonText.length % 4)) % 4;
  const jsonBytes = new TextEncoder().encode(jsonText + " ".repeat(pad));
  const totalLength = 12 + 8 + jsonBytes.length;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  return out;
}

/** Builds a minimal 48-byte KTX2 header for testing DesktopKtx2Loader routing */
function makeKtx2Header(opts: { width: number; height: number; levels?: number; etc1s: boolean }): ArrayBuffer {
  const buf = new ArrayBuffer(64);
  const view = new DataView(buf);
  view.setUint32(12, 0, true); // vkFormat = 0 (Basis Universal)
  view.setUint32(20, opts.width, true);
  view.setUint32(24, opts.height, true);
  view.setUint32(40, opts.levels ?? 1, true);
  view.setUint32(44, opts.etc1s ? 1 : 0, true); // supercompressionScheme: 1 = BasisLZ (ETC1S)
  return buf;
}

async function testGlbPrefetchAndLoader() {
  clearPrefetchedGlbs();

  // 1. resolveStartupGlbUrls
  {
    const riseKtx2 = resolveStartupGlbUrls({
      trackId: "rwanda_official_short",
      carModelUrl: "/cars/f12026/model/f12026.glb",
      wantsKtx2: true,
      wantsHires: true,
    });
    check(
      "resolveStartupGlbUrls resolves default RISE short KTX2 + foliage + car",
      riseKtx2.length === 3 &&
        riseKtx2[0].includes("/tracks/rwanda_official/rwanda_official.ktx2.") &&
        riseKtx2[1] === "/tracks/rwanda_official/scenery/foliage.glb" &&
        riseKtx2[2] === "/cars/f12026/model/f12026.glb",
      riseKtx2.join(", ")
    );

    const riseWebp = resolveStartupGlbUrls({
      trackId: "rwanda_official_short",
      carModelUrl: "/cars/f12026/model/f12026.glb",
      wantsKtx2: false,
      wantsHires: false,
    });
    check(
      "resolveStartupGlbUrls falls back to WebP GLB when KTX2 is disabled",
      riseWebp[0] === "/tracks/rwanda_official/rwanda_official.glb" &&
        riseWebp[1] === "/tracks/rwanda_official/scenery/foliage.glb",
      riseWebp.join(", ")
    );

    const virSplit = resolveStartupGlbUrls({
      trackId: "vir_north",
      wantsKtx2: true,
      wantsHires: false,
    });
    check(
      "resolveStartupGlbUrls resolves split venue shared + layout KTX2 pair without foliage",
      virSplit.length === 2 &&
        virSplit[0].includes("/tracks/vir/vir.shared.") &&
        virSplit[1].includes("/tracks/vir_north/vir_north.layout.") &&
        !virSplit.some((u) => u.includes("foliage")),
      virSplit.join(", ")
    );

    const grobnik4k = resolveStartupGlbUrls({
      trackId: "grobnik",
      wantsKtx2: true,
      wantsHires: true,
    });
    check(
      "resolveStartupGlbUrls selects 4K KTX2 model when wantsHires is true",
      grobnik4k.length === 1 && grobnik4k[0].includes(".ktx2-4k."),
      grobnik4k.join(", ")
    );

    const modUrls = resolveStartupGlbUrls({
      trackId: "mod:jdoe.pack/ring",
      carModelUrl: "/cars/f12026/model/f12026.glb",
      wantsKtx2: true,
      wantsHires: false,
    });
    check(
      "resolveStartupGlbUrls does not guess circuit GLB URLs for mod tracks",
      modUrls.length === 1 && modUrls[0] === "/cars/f12026/model/f12026.glb",
      modUrls.join(", ")
    );
  }

  // 2. Streaming X-File-Size progress, one-shot handoff via createGltfLoader, and cancellation
  const origFetch = globalThis.fetch;
  try {
    const glbBytes = makeMinimalGlb();
    const half = Math.floor(glbBytes.byteLength / 2);
    let fetchCount = 0;
    const abortedUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCount++;
      if (url.includes("cancel-me")) {
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            abortedUrls.push(url);
            rej(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      if (url.includes("sealed-test")) {
        // Fake LCE1 sealed header (34+ bytes) so SealedGltfLoader.parse triggers openSealed
        const sealed = new Uint8Array(40);
        sealed.set([0x4c, 0x43, 0x45, 0x31, 1, 0], 0);
        return new Response(sealed, { status: 200, headers: { "X-File-Size": String(sealed.byteLength) } });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(glbBytes.subarray(0, half));
          setTimeout(() => {
            controller.enqueue(glbBytes.subarray(half));
            controller.close();
          }, 5);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "X-File-Size": String(glbBytes.byteLength) },
      });
    }) as typeof fetch;

    const url = prefetchGlb("/tracks/test/model.glb");
    check("prefetchGlb caches entry and starts fetch once", fetchCount === 1 && prefetchedGlbCount() === 1);
    prefetchGlb("/tracks/test/model.glb");
    check("duplicate prefetchGlb reuses in-flight entry without a second fetch", fetchCount === 1);

    const progressEvents: { loaded: number; total: number; lengthComputable: boolean }[] = [];
    const gltf = await createGltfLoader().loadAsync(url, (ev) => {
      progressEvents.push({ loaded: ev.loaded, total: ev.total, lengthComputable: ev.lengthComputable });
    });
    check(
      "createGltfLoader consumes prefetched GLB without re-fetching and parses scene",
      fetchCount === 1 && Boolean(gltf.scene) && prefetchedGlbCount() === 0,
      `fetches=${fetchCount}, remaining=${prefetchedGlbCount()}`
    );
    check(
      "prefetched GLB reports X-File-Size streaming progress",
      progressEvents.length >= 1 &&
        progressEvents.every((e) => e.total === glbBytes.byteLength && e.lengthComputable) &&
        progressEvents[progressEvents.length - 1].loaded === glbBytes.byteLength,
      JSON.stringify(progressEvents)
    );
    check("takePrefetchedGlb is one-shot (returns null after handoff)", takePrefetchedGlb(url) === null);

    // Sealed content still flows through SealedGltfLoader.parse
    const sealedUrl = prefetchGlb("/tracks/test/sealed-test.glb");
    let sealedRejected = false;
    try {
      await createGltfLoader().loadAsync(sealedUrl);
    } catch {
      sealedRejected = true;
    }
    check("prefetched sealed GLB still passes through SealedGltfLoader.parse", sealedRejected);

    // Batch cancel aborts unconsumed entries while keeping shared URLs
    const batchA = prefetchGlbs(["/tracks/a/cancel-me-1.glb", "/tracks/shared/cancel-me-shared.glb"]);
    const batchB = prefetchGlbs(["/tracks/shared/cancel-me-shared.glb"]);
    batchA.cancel(new Set(batchB.urls));
    check(
      "batch.cancel(keepUrls) aborts unused entries and preserves shared URLs",
      abortedUrls.length === 1 &&
        abortedUrls[0].includes("cancel-me-1.glb") &&
        prefetchedGlbCount() === 1,
      `aborted=${abortedUrls.join(",")}, remaining=${prefetchedGlbCount()}`
    );
    batchB.cancel();
    check("batch.cancel() aborts remaining unconsumed entries", abortedUrls.length === 2 && prefetchedGlbCount() === 0);
  } finally {
    clearPrefetchedGlbs();
    globalThis.fetch = origFetch;
  }
}

async function testDesktopKtx2SharedTranscoder() {
  const g = globalThis as unknown as {
    fetch: typeof fetch;
    Worker?: typeof Worker;
    ProgressEvent?: unknown;
    URL: typeof URL;
    Blob: typeof Blob;
  };
  const origFetch = g.fetch;
  const origWorker = g.Worker;
  const origProgressEvent = g.ProgressEvent;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const fetchedUrls: string[] = [];
  const createdObjectUrls: string[] = [];
  const revokedObjectUrls: string[] = [];
  const spawnedWorkers: { scriptUrl: string; initConfigs: unknown[]; binarySizes: number[]; terminated: boolean }[] = [];

  class FakeWorker {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    private readonly record: (typeof spawnedWorkers)[number];
    constructor(scriptUrl: string) {
      this.record = { scriptUrl, initConfigs: [], binarySizes: [], terminated: false };
      spawnedWorkers.push(this.record);
    }
    postMessage(msg: { type: string; id?: number; config?: unknown; transcoderBinary?: ArrayBuffer }) {
      if (msg.type === "init") {
        this.record.initConfigs.push(msg.config);
        this.record.binarySizes.push(msg.transcoderBinary?.byteLength ?? 0);
      } else if (msg.type === "transcode") {
        setTimeout(() => {
          this.onmessage?.({
            data: {
              id: msg.id,
              type: "transcode",
              data: {
                faces: [{ mipmaps: [{ data: new Uint8Array(16), width: 4, height: 4 }] }],
                width: 4,
                height: 4,
                format: THREE.RGBAFormat,
                type: THREE.UnsignedByteType,
                dfdFlags: 0,
              },
            },
          });
        }, 0);
      }
    }
    addEventListener(type: string, cb: (ev: { data: unknown }) => void) {
      if (type === "message") this.onmessage = cb;
    }
    removeEventListener() {}
    terminate() {
      this.record.terminated = true;
    }
  }

  try {
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      fetchedUrls.push(url);
      if (url.endsWith("basis_transcoder.js")) {
        return new Response("/* fake basis js */", { status: 200 });
      }
      if (url.endsWith("basis_transcoder.wasm")) {
        return new Response(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    URL.createObjectURL = () => {
      const u = `blob:fake-basis-${createdObjectUrls.length + 1}`;
      createdObjectUrls.push(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      revokedObjectUrls.push(u);
    };
    g.Worker = FakeWorker as unknown as typeof Worker;
    if (typeof g.ProgressEvent === "undefined") {
      g.ProgressEvent = class FakeProgressEvent {
        loaded: number;
        total: number;
        lengthComputable: boolean;
        constructor(_type: string, init?: { loaded?: number; total?: number; lengthComputable?: boolean }) {
          this.loaded = init?.loaded ?? 0;
          this.total = init?.total ?? 0;
          this.lengthComputable = init?.lengthComputable ?? false;
        }
      };
    }

    const loader = new DesktopKtx2Loader(
      {
        astcSupported: true,
        astcHDRSupported: false,
        etc1Supported: false,
        etc2Supported: true,
        dxtSupported: true,
        bptcSupported: true,
        pvrtcSupported: false,
      },
      false,
      false
    ).setTranscoderPath("https://example.test/basis/");

    // Trigger all 3 desktop child pools: etc1s, uastc, and any (non-BC-friendly 5x5 texture)
    await loader.init();
    const internal = loader as unknown as {
      child: (target: "etc1s" | "uastc" | "any") => {
        init: () => Promise<void>;
        workerPool: { postMessage: (msg: unknown, transfer?: Transferable[]) => Promise<unknown> };
      };
    };
    const etc1sChild = internal.child("etc1s");
    const uastcChild = internal.child("uastc");
    const anyChild = internal.child("any");
    await Promise.all([etc1sChild.init(), uastcChild.init(), anyChild.init()]);

    // Exercise worker creation on all 3 pools
    await Promise.all([
      etc1sChild.workerPool.postMessage({ type: "transcode", buffer: makeKtx2Header({ width: 4, height: 4, etc1s: true }) }),
      uastcChild.workerPool.postMessage({ type: "transcode", buffer: makeKtx2Header({ width: 4, height: 4, etc1s: false }) }),
      anyChild.workerPool.postMessage({ type: "transcode", buffer: makeKtx2Header({ width: 5, height: 5, etc1s: true }) }),
    ]);

    const jsFetches = fetchedUrls.filter((u) => u.endsWith("basis_transcoder.js"));
    const wasmFetches = fetchedUrls.filter((u) => u.endsWith("basis_transcoder.wasm"));
    check(
      "DesktopKtx2Loader fetches basis_transcoder.js and basis_transcoder.wasm exactly once across all 3 pools",
      jsFetches.length === 1 && wasmFetches.length === 1,
      `js=${jsFetches.length}, wasm=${wasmFetches.length}`
    );
    check(
      "DesktopKtx2Loader creates a single shared worker blob URL and passes WASM copies to every pool",
      createdObjectUrls.length === 1 &&
        spawnedWorkers.length === 3 &&
        spawnedWorkers.every((w) => w.scriptUrl === createdObjectUrls[0] && w.binarySizes[0] === 8),
      `blobs=${createdObjectUrls.length}, workers=${spawnedWorkers.length}`
    );

    const configs = spawnedWorkers.map((w) => w.initConfigs[0] as { dxtSupported: boolean; bptcSupported: boolean; etc2Supported: boolean });
    check(
      "DesktopKtx2Loader child pools keep distinct GPU target configs (etc1s vs uastc vs any)",
      configs.some((c) => c.dxtSupported && !c.bptcSupported) &&
        configs.some((c) => c.dxtSupported && c.bptcSupported) &&
        configs.some((c) => !c.dxtSupported && !c.bptcSupported && c.etc2Supported)
    );

    loader.dispose();
    check(
      "DesktopKtx2Loader.dispose terminates all child workers and revokes shared blob URL once",
      spawnedWorkers.every((w) => w.terminated) && revokedObjectUrls.length === 1 && revokedObjectUrls[0] === createdObjectUrls[0],
      `revoked=${revokedObjectUrls.length}`
    );
  } finally {
    g.fetch = origFetch;
    g.Worker = origWorker;
    g.ProgressEvent = origProgressEvent;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
}

async function testPrefetchSoundBankGranularAndThrottling() {
  const g = globalThis as unknown as {
    window?: unknown;
    fetch: typeof fetch;
    AudioWorkletNode?: unknown;
    BaseAudioContext?: unknown;
    isSecureContext?: boolean;
  };
  const origWindow = g.window;
  const origFetch = g.fetch;
  const origWorklet = g.AudioWorkletNode;
  const origBaseCtx = g.BaseAudioContext;
  const origSecure = g.isSecureContext;

  const makeManifest = () => ({
    engine: {
      ext: Array.from({ length: 20 }, (_, i) => ({ file: `eng_ext_${i}.ogg`, rpm: 3000 + i * 500, layer: i % 2 === 0 ? "on" : "off" })),
      int: Array.from({ length: 20 }, (_, i) => ({ file: `eng_int_${i}.ogg`, rpm: 3000 + i * 500, layer: i % 2 === 0 ? "on" : "off" })),
    },
    turbo: [{ file: "turbo_on.ogg", boost: 1, layer: "on" }],
    transmission: [{ file: "trans_on.ogg", drivetrainSpeed: 100, layer: "on" }],
    oneshots: Array.from({ length: 10 }, (_, i) => ({ event: `pop_${i}`, file: `pop_${i}.ogg` })),
    granular: {
      tracks: [
        { file: "sweep_on_ext.ogg", layer: "on", view: "ext", samples: 48000, cycles: [] },
        { file: "sweep_off_ext.ogg", layer: "off", view: "ext", samples: 48000, cycles: [] },
      ],
    },
  });

  async function runCase(granularOn: boolean, dir: string) {
    g.window = g.window ?? {};
    g.isSecureContext = granularOn;
    if (granularOn) {
      g.AudioWorkletNode = function FakeAudioWorkletNode() {};
      g.BaseAudioContext = { prototype: { audioWorklet: {} } };
    } else {
      delete g.AudioWorkletNode;
      delete g.BaseAudioContext;
    }

    const fetched: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    g.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) {
        return new Response(JSON.stringify(makeManifest()), { status: 200 });
      }
      fetched.push(url);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 8));
      inFlight--;
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }) as typeof fetch;

    prefetchSoundBank(dir);
    // Wait for bounded pool to drain
    await new Promise((r) => setTimeout(r, 250));
    return { fetched, maxInFlight };
  }

  try {
    const granularRes = await runCase(true, "/cars/test-granular/audio/");
    const engineLoopsFetched = granularRes.fetched.filter((u) => u.includes("eng_ext_") || u.includes("eng_int_"));
    const sweepsFetched = granularRes.fetched.filter((u) => u.includes("sweep_"));
    check(
      "prefetchSoundBank omits all 40 engine loop .ogg files in granular mode",
      engineLoopsFetched.length === 0 && sweepsFetched.length === 2,
      `engineLoops=${engineLoopsFetched.length}, sweeps=${sweepsFetched.length}, total=${granularRes.fetched.length}`
    );
    check(
      "prefetchSoundBank throttles .ogg fetches through a bounded pool (4-6 concurrent)",
      granularRes.maxInFlight >= 2 && granularRes.maxInFlight <= 6,
      `maxInFlight=${granularRes.maxInFlight}`
    );

    const fallbackRes = await runCase(false, "/cars/test-fallback/audio/");
    const fallbackEngineLoops = fallbackRes.fetched.filter((u) => u.includes("eng_ext_") || u.includes("eng_int_"));
    check(
      "prefetchSoundBank includes engine loop .ogg files when granular is unsupported and stays bounded",
      fallbackEngineLoops.length === 40 && fallbackRes.maxInFlight <= 6,
      `engineLoops=${fallbackEngineLoops.length}, maxInFlight=${fallbackRes.maxInFlight}`
    );
  } finally {
    g.window = origWindow;
    g.fetch = origFetch;
    g.AudioWorkletNode = origWorklet;
    g.BaseAudioContext = origBaseCtx;
    g.isSecureContext = origSecure;
  }
}

async function testCarAudioParallelSamplesAndCancellation() {
  const origFetch = globalThis.fetch;
  try {
    // 1. Parallel fetch + decode preserving F1_SAMPLE_LAYERS order even when responses resolve in reverse
    const gates = F1_SAMPLE_LAYERS.map(() => deferred<Response>());
    let startedFetches = 0;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      const idx = F1_SAMPLE_LAYERS.findIndex((l) => url.endsWith(l.url));
      startedFetches++;
      return gates[idx].promise;
    }) as typeof fetch;

    const startedSources: { bufferId: number }[] = [];
    const fakeCtx = {
      decodeAudioData: async (ab: ArrayBuffer) => ({ bufferId: new Uint8Array(ab)[0] }) as unknown as AudioBuffer,
      createBufferSource: () => {
        const node = {
          buffer: null as unknown as { bufferId: number },
          loop: false,
          connect() {},
          start() {
            startedSources.push(node.buffer);
          },
          stop() {},
        };
        return node;
      },
      createGain: () => ({ gain: { value: 0 }, connect() {} }),
    } as unknown as AudioContext;

    const engine = new CarAudioEngine();
    const loadPromise = (engine as unknown as { loadRealSamples: (c: AudioContext, d: AudioNode) => Promise<void> }).loadRealSamples(
      fakeCtx,
      {} as AudioNode
    );
    await Promise.resolve();
    check(
      "CarAudioEngine.loadRealSamples starts all F1_SAMPLE_LAYERS fetches in parallel",
      startedFetches === F1_SAMPLE_LAYERS.length,
      `started=${startedFetches}/${F1_SAMPLE_LAYERS.length}`
    );

    // Resolve in reverse order
    for (let i = gates.length - 1; i >= 0; i--) {
      gates[i].resolve(new Response(new Uint8Array([i]), { status: 200 }));
    }
    await loadPromise;

    const sampleNodes = (engine as unknown as { sampleNodes: { def: { url: string } }[] }).sampleNodes;
    const orderMatches =
      sampleNodes.length === F1_SAMPLE_LAYERS.length &&
      sampleNodes.every((n, i) => n.def.url === F1_SAMPLE_LAYERS[i].url) &&
      startedSources.every((s, i) => s.bufferId === i);
    check("CarAudioEngine.loadRealSamples preserves F1_SAMPLE_LAYERS ordering under out-of-order completion", orderMatches);

    // 2. Disposal / sampleGen cancellation safety
    const cancelGates = F1_SAMPLE_LAYERS.map(() => deferred<Response>());
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      const idx = F1_SAMPLE_LAYERS.findIndex((l) => url.endsWith(l.url));
      return cancelGates[idx].promise;
    }) as typeof fetch;

    let cancelledSourcesCreated = 0;
    const cancelCtx = {
      decodeAudioData: async (ab: ArrayBuffer) => ({ bufferId: new Uint8Array(ab)[0] }) as unknown as AudioBuffer,
      createBufferSource: () => {
        cancelledSourcesCreated++;
        return { buffer: null, loop: false, connect() {}, start() {}, stop() {} };
      },
      createGain: () => ({ gain: { value: 0 }, connect() {} }),
    } as unknown as AudioContext;

    const engine2 = new CarAudioEngine();
    const loadPromise2 = (engine2 as unknown as { loadRealSamples: (c: AudioContext, d: AudioNode) => Promise<void> }).loadRealSamples(
      cancelCtx,
      {} as AudioNode
    );
    engine2.dispose();
    for (let i = 0; i < cancelGates.length; i++) {
      cancelGates[i].resolve(new Response(new Uint8Array([i]), { status: 200 }));
    }
    await loadPromise2;
    const loadedFlag = (engine2 as unknown as { samplesLoaded: boolean }).samplesLoaded;
    check(
      "CarAudioEngine.loadRealSamples aborts cleanly on dispose() without creating source nodes",
      cancelledSourcesCreated === 0 && !loadedFlag,
      `sourcesCreated=${cancelledSourcesCreated}, samplesLoaded=${loadedFlag}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function testModLoaderParallelOrderingAndPrecedence() {
  const g = globalThis as unknown as { window?: unknown; fetch: typeof fetch };
  const origWindow = g.window;
  const origFetch = g.fetch;
  try {
    g.window = { location: { hostname: "localhost", search: "" } };

    const index = {
      packages: [
        { id: "alpha.pack" },
        { id: "beta.pack" },
        { id: "alpha.pack" }, // duplicate: first occurrence must win
        { id: "gamma.pack" },
      ],
    };

    const makeMod = (id: string, name: string, cars?: unknown[]) => ({
      format: 1,
      id,
      name,
      version: "1.0.0",
      credit: { author: "Tester", license: "CC BY 4.0", url: "https://example.org" },
      ...(cars ? { cars } : {}),
    });

    const delays: Record<string, number> = {
      "/mods/alpha.pack/mod.json": 45,
      "/mods/beta.pack/mod.json": 20,
      "/mods/gamma.pack/mod.json": 5,
      "/mods/alpha.pack/car1.json": 30,
      "/mods/alpha.pack/car2.json": 5,
    };

    let inFlight = 0;
    let maxInFlight = 0;

    g.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/mods/_index.json")) {
        return new Response(JSON.stringify(index), { status: 200 });
      }
      if (url.endsWith("/mods/_dev.json")) {
        return new Response("not found", { status: 404 });
      }
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, delays[url] ?? 10));
      inFlight--;

      if (url.endsWith("/mods/alpha.pack/mod.json")) {
        return new Response(
          JSON.stringify(
            makeMod("alpha.pack", "Alpha Pack", [
              {
                id: "car-a",
                title: "Car A",
                sub: "Sub",
                badge: "A",
                classId: "gt3",
                year: 2024,
                physics: { base: "amg-gt3", file: "car1.json" },
                model: "car-a.glb",
                skins: [{ id: "base", name: "Base", swatch: ["#111111", "#222222"] }],
                sound: { dir: "audio", limiterRpm: 7500 },
              },
              {
                id: "car-b",
                title: "Car B",
                sub: "Sub",
                badge: "B",
                classId: "gt3",
                year: 2024,
                physics: { base: "amg-gt3", file: "car2.json" },
                model: "car-b.glb",
                skins: [{ id: "base", name: "Base", swatch: ["#111111", "#222222"] }],
                sound: { dir: "audio", limiterRpm: 7500 },
              },
            ])
          ),
          { status: 200 }
        );
      }
      if (url.endsWith("/mods/alpha.pack/car1.json")) {
        return new Response("missing", { status: 404 });
      }
      if (url.endsWith("/mods/alpha.pack/car2.json")) {
        return new Response("missing", { status: 404 });
      }
      if (url.endsWith("/mods/beta.pack/mod.json")) {
        return new Response(
          JSON.stringify({
            ...makeMod("wrong.id", "Beta Pack"),
            skins: [{ car: "amg-gt3", id: "blue", name: "Blue", swatch: ["#0000ff", "#ffffff"] }],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith("/mods/gamma.pack/mod.json")) {
        return new Response(
          JSON.stringify({
            ...makeMod("gamma.pack", "Gamma Pack"),
            skins: [{ car: "amg-gt3", id: "green", name: "Green", swatch: ["#00ff00", "#ffffff"] }],
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const pkgs = await readPackages();
    check(
      "mod-loader readAll fetches package manifests concurrently",
      maxInFlight >= 2 && maxInFlight <= 6,
      `maxInFlight=${maxInFlight}`
    );
    check(
      "mod-loader readAll preserves deterministic package ordering and duplicate-ID precedence",
      pkgs.map((p) => p.id).join(",") === "alpha.pack,beta.pack,gamma.pack",
      pkgs.map((p) => p.id).join(",")
    );
    const alphaErrors = pkgs[0]?.errors ?? [];
    check(
      "mod-loader readCarProfiles preserves deterministic car physics error ordering",
      alphaErrors.length === 2 && alphaErrors[0].startsWith("car1.json:") && alphaErrors[1].startsWith("car2.json:"),
      alphaErrors.join(" | ")
    );
    check(
      "mod-loader preserves manifest ID mismatch error reporting",
      Boolean(pkgs[1]?.errors?.some((e) => e.includes('installed as "beta.pack"')))
    );
  } finally {
    g.window = origWindow;
    g.fetch = origFetch;
  }
}

function testSourceGuardsAndModGating() {
  check("modsAvailableOn returns false on web hosts", !modsAvailableOn("librecorsa.org") && !modsAvailableOn("play.example.com"));
  check("modsAvailableOn returns true on loopback hosts", modsAvailableOn("localhost") && modsAvailableOn("127.0.0.1"));

  const rootDir = join(__dirname, "..", "..");
  const tg = readFileSync(join(rootDir, "src/components/TrackGate.tsx"), "utf8");
  check(
    "TrackGate gates mod-loader on modsAvailableOn and prefetches GLBs alongside activateTrack",
    /modsAvailableOn\(window\.location\.hostname\)/.test(tg) &&
      /startPrefetchFor\(id,/.test(tg) &&
      /startPrefetchFor\(fallback,/.test(tg) &&
      /batch\.cancel\(/.test(tg)
  );

  const ds = readFileSync(join(rootDir, "src/lib/drive-session.ts"), "utf8");
  const eagerSoundBlock = ds.slice(ds.indexOf('assetProgress.reset(["track", "opponents", "shaders"])'), ds.indexOf("let trackRoot:"));
  check(
    "DriveSession does not call prefetchSoundBank eagerly before primary assets settle",
    !/prefetchSoundBank/.test(eagerSoundBlock) &&
      /tasks\.filter\(\(t\) => t\.id === "track" \|\| t\.id === "car"\)\.every\(settledTask\)/.test(ds)
  );
}

async function main() {
  await testGlbPrefetchAndLoader();
  await testDesktopKtx2SharedTranscoder();
  await testPrefetchSoundBankGranularAndThrottling();
  await testCarAudioParallelSamplesAndCancellation();
  await testModLoaderParallelOrderingAndPrecedence();
  testSourceGuardsAndModGating();

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall startup preload, deferred audio, and shared transcoder checks passed");
}

void main();
