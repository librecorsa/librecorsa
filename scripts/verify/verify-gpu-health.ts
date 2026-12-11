/**
 * The GPU memory behind the context-loss handling (src/lib/render/gpu-health.ts, issue #123): which renderer strings
 * count as a CPU rasteriser or an older Intel chip, what a remembered loss does to the next start (gentle loading,
 * Low once), that a loss in a hidden page is not remembered, that the memory runs out, and the bug form's GPU line.
 * Also the room side of a lost context (a client with no car to send keeps its room going but sends no state), and the
 * loading warm-up in pieces (src/lib/render/gpu-pace.ts): texture sizes, runs by bytes, the fence wait.
 *
 *   npx tsx scripts/verify/verify-gpu-health.ts
 */
import {
  beginTrackLoad,
  clearWebGPUFailure,
  finishTrackLoad,
  readWebGPUFailure,
  recordWebGPUFailure,
  takeCrashedTrackLoad,
  takeWebGPUFailureNotice,
  TRACK_LOAD_CRASH_MS,
  TRACK_LOAD_KEY,
  WEBGPU_FAIL_KEY,
  WEBGPU_FAIL_MEMORY_MS,
  classifyRenderer,
  GPU_LOSS_KEY,
  GPU_NAME_KEY,
  gpuReportLine,
  LOSS_MEMORY_MS,
  lostRecently,
  noteRenderer,
  readLossMemory,
  recordContextLoss,
  resetGpuPageState,
  safeStartPlan,
  settleLoss,
  takeSafeStart,
  takeWeakGpuStart,
  WEAK_GPU_START_KEY,
  weakGpuStartOpen,
  weakGpuStartPreset,
  pageStartRenderer,
  deviceGpuClass,
  type KeyValueStore,
} from "../../src/lib/render/gpu-health";
import { biggestFirst, gpuFinished, nextRunBytes, partsByNewKeys, runEnd, slicesByBytes, textureBytes, texturesOf } from "../../src/lib/render/gpu-pace";
import { MultiplayerSyncManager, type NetworkVehiclePacket } from "../../src/lib/sim/multiplayer-sync";
import {
  adviceOpen,
  browserFamily,
  integratedGpu,
  LOW_FPS,
  LOW_FPS_WINDOW_MS,
  LowFpsWatch,
  markAdviceSaid,
  preferredBrowserNote,
} from "../../src/lib/render/browser-advice";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

class MapStore implements KeyValueStore {
  readonly map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}
/** Storage that throws on every call (Safari private mode used to) */
const brokenStore: KeyValueStore = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

// --- Renderer strings ---
const cases: [string | null, ReturnType<typeof classifyRenderer>][] = [
  // The reporter's laptop, as Chrome on Linux shows it (ANGLE's wrapper taken off by rendererName)
  ["Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6", "weak"],
  ["Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11", "weak"],
  ["Intel(R) HD Graphics 520", "weak"],
  ["Intel HD Graphics 4000 OpenGL Engine", "weak"],
  ["Intel(R) Iris(TM) Plus Graphics 655", "weak"],
  ["Intel(R) Iris(R) Graphics 540", "weak"],
  ["Mesa DRI Intel(R) Haswell Mobile", "weak"],
  ["Intel(R) Iris(R) Xe Graphics", "ok"],
  ["Intel(R) Arc(TM) A770 Graphics", "ok"],
  ["Intel(R) Graphics (0x00007D55)", "ok"],
  ["Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver", "software"],
  ["llvmpipe (LLVM 15.0.7, 256 bits)", "software"],
  ["Microsoft Basic Render Driver", "software"],
  ["NVIDIA GeForce RTX 3060/PCIe/SSE2", "ok"],
  ["AMD Radeon RX 6600 (radeonsi, navi23, LLVM 15.0.7, DRM 3.49, 6.1.0)", "ok"],
  ["Apple M2", "ok"],
  ["Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU (0x36334330) Direct3D11 vs_5_0 ps_5_0, D3D11", "weak"],
  ["Qualcomm, Adreno (TM) 740, OpenGL ES 3.2", "ok"],
  ["Apple GPU", "unknown"],
  ["WebKit WebGL", "unknown"],
  ["", "unknown"],
  [null, "unknown"],
];
for (const [name, want] of cases) {
  const got = classifyRenderer(name);
  check(`classify "${(name ?? "null").slice(0, 60)}"`, got === want, `${got}${got === want ? "" : ` (want ${want})`}`);
}

// --- Remembered losses ---
const T0 = 1_800_000_000_000;
{
  const store = new MapStore();
  check("nothing remembered at first", readLossMemory(store, T0) === null);
  const plan0 = safeStartPlan(readLossMemory(store, T0), "ok");
  check("no loss, a capable GPU: normal start", !plan0.gentle && !plan0.switchToLow);
  check("no loss, an older Intel chip: gentle, preset kept", safeStartPlan(null, "weak").gentle && !safeStartPlan(null, "weak").switchToLow);
  check("no loss, a CPU rasteriser: gentle", safeStartPlan(null, "software").gentle);
  check("no loss, unknown GPU: normal start (no guessing)", !safeStartPlan(null, "unknown").gentle);

  // A loss the player saw
  const loss = recordContextLoss(store, T0, false);
  check("a seen loss is remembered", loss !== null && loss.count === 1 && !loss.settled);
  const next = takeSafeStart(store, T0 + 60_000);
  check("the next start goes gentle and switches to Low", next.gentle && next.switchToLow);
  const after = takeSafeStart(store, T0 + 120_000);
  check("…only once: the start after keeps the player's preset, still gentle", after.gentle && !after.switchToLow);

  // A second loss within the memory counts on and asks again
  const second = recordContextLoss(store, T0 + 3600_000, false);
  check("a second loss counts on and is unsettled again", second?.count === 2 && second.settled === false);
  settleLoss(store, T0 + 3600_000 + 1000);
  const chose = takeSafeStart(store, T0 + 3600_000 + 2000);
  check("the player chose on the notice: no Low switch, still gentle", chose.gentle && !chose.switchToLow);

  // The memory runs out
  const late = T0 + 3600_000 + LOSS_MEMORY_MS + 1;
  check("forgotten after LOSS_MEMORY_MS", readLossMemory(store, late) === null && !store.map.has(GPU_LOSS_KEY));
  const plan = takeSafeStart(store, late);
  check("…and the start is normal again", !plan.gentle && !plan.switchToLow);
}
{
  const store = new MapStore();
  const hidden = recordContextLoss(store, T0, true);
  check("a loss in a hidden page is not remembered", hidden === null && !store.map.has(GPU_LOSS_KEY));
  store.setItem(GPU_LOSS_KEY, "{not json");
  check("a corrupt entry reads as nothing", readLossMemory(store, T0) === null);
  store.setItem(GPU_LOSS_KEY, JSON.stringify({ atMs: T0 + 3600_000, count: 1, settled: false }));
  check("an entry from the future (clock set back) is dropped", readLossMemory(store, T0) === null && !store.map.has(GPU_LOSS_KEY));
}
// --- A weak GPU's first start (#278): Low with automatic quality, once, only over the desktop defaults ---
{
  const desktopDefault = { quality: "high" as const, renderScale: 1, autoQuality: false };
  const store = new MapStore();
  check("weak start: open on a fresh device", weakGpuStartOpen(store));
  check("weak start: a capable GPU is left alone", !takeWeakGpuStart(store, "ok", desktopDefault, false) && weakGpuStartOpen(store));
  check("weak start: an unknown GPU is left alone", !takeWeakGpuStart(store, "unknown", desktopDefault, false) && weakGpuStartOpen(store));
  check("weak start: a phone is left alone (it starts on Medium already)", !takeWeakGpuStart(store, "weak", desktopDefault, true));
  check("weak start: an older Intel chip on the desktop defaults switches", takeWeakGpuStart(store, "weak", desktopDefault, false));
  check("weak start: …once per device", store.map.has(WEAK_GPU_START_KEY) && !takeWeakGpuStart(store, "weak", desktopDefault, false));
  const sw = new MapStore();
  check("weak start: a CPU rasteriser switches too", takeWeakGpuStart(sw, "software", desktopDefault, false));
  const picked = new MapStore();
  check("weak start: a preset the player changed is kept", !takeWeakGpuStart(picked, "weak", { ...desktopDefault, quality: "low" }, false));
  check("weak start: …and the look is spent", !weakGpuStartOpen(picked));
  check("weak start: a changed resolution is kept", !takeWeakGpuStart(new MapStore(), "weak", { ...desktopDefault, renderScale: 0.75 }, false));
  // Automatic quality is on by default since 30 Nov 2026: it no longer tells a default save from a chosen one
  check("weak start: automatic quality on (the new default) still switches", takeWeakGpuStart(new MapStore(), "weak", { ...desktopDefault, autoQuality: true }, false));
  check("weak start: no storage, no switch (it could not be kept)", !takeWeakGpuStart(null, "weak", desktopDefault, false) && !weakGpuStartOpen(null));
  check("weak start: an older Intel chip and a CPU rasteriser go to Low", weakGpuStartPreset("weak") === "low" && weakGpuStartPreset("software") === "low");
}
// --- The renderer at the page's start (before the circuit loads) and in the menus ---
{
  const UHD = "Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11";
  const SWIFT = "Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver";
  let probes = 0;
  const probe = (name: string | null) => () => {
    probes++;
    return name;
  };
  const known = new MapStore();
  known.setItem(GPU_NAME_KEY, UHD);
  check("page start: the GPU drawn with last time, no probe", pageStartRenderer(known, probe(SWIFT)) === UHD && probes === 0);
  check("page start: a first visit probes", pageStartRenderer(new MapStore(), probe(SWIFT)) === SWIFT && probes === 1);
  const wasSoftware = new MapStore();
  wasSoftware.setItem(GPU_NAME_KEY, SWIFT);
  check("page start: a CPU rasteriser last time probes again (acceleration may be on now)", pageStartRenderer(wasSoftware, probe(UHD)) === UHD && probes === 2);
  check("page start: …and keeps the last one when WebGL is refused now", pageStartRenderer(wasSoftware, probe(null)) === SWIFT);
  check("page start: a probe that throws reads as refused", pageStartRenderer(new MapStore(), () => { throw new Error("no"); }) === null);
  resetGpuPageState();
  check("menus: the GPU recorded last time, without a probe", deviceGpuClass(known) === "weak" && deviceGpuClass(new MapStore()) === "unknown");
  noteRenderer(SWIFT, new MapStore());
  check("menus: the running session's renderer first", deviceGpuClass(known) === "software");
  resetGpuPageState();
}
{
  // Blocked storage never throws out of the module
  let threw = false;
  try {
    recordContextLoss(brokenStore, T0, false);
    takeSafeStart(brokenStore, T0);
    takeWeakGpuStart(brokenStore, "weak", { quality: "high", renderScale: 1, autoQuality: false }, false);
    settleLoss(brokenStore, T0);
    noteRenderer("Intel(R) UHD Graphics 620", brokenStore);
    gpuReportLine(() => null, brokenStore);
  } catch {
    threw = true;
  }
  check("blocked storage: nothing throws", !threw);
  check("blocked storage: nothing remembered", readLossMemory(brokenStore, T0) === null);
  check("no storage at all: a normal start", !takeSafeStart(null, T0).gentle);
}

{
  resetGpuPageState();
  const store = new MapStore();
  check("a refused context with no loss before it is not taken for a reset", !lostRecently(store));
  recordContextLoss(store, Date.now(), true);
  check("…after a loss on this page (even a hidden one) it is", lostRecently(store));
  resetGpuPageState();
  check("…and on a new page while a loss is remembered", (recordContextLoss(store, Date.now(), false), resetGpuPageState(), lostRecently(store)));
}

// --- The room with a lost context (multiplayer-sync update(now, null)) ---
{
  let t = 0;
  const host = new MultiplayerSyncManager({ clock: () => t });
  const posts: { state: number; control: number; lastStateMs: number; lastControlMs: number } = { state: 0, control: 0, lastStateMs: -1, lastControlMs: -1 };
  // The same-browser transport, watched: control messages are envelopes ({ ctl }), car states are bare packets
  (host as unknown as { channel: { postMessage(m: unknown): void; close(): void } }).channel = {
    postMessage: (m) => {
      if (m && typeof m === "object" && "ctl" in m) {
        posts.control++;
        posts.lastControlMs = t;
      } else {
        posts.state++;
        posts.lastStateMs = t;
      }
    },
    close: () => {},
  };
  host.hostLocal();
  const car: Omit<NetworkVehiclePacket, "peerId" | "timestampMs"> = {
    driverCode: "LCX",
    teamColorHex: "#ffffff",
    pos: [0, 0, 0],
    quat: [0, 0, 0, 1],
    linVel: [0, 0, 0],
    angVel: [0, 0, 0],
    steerAngle: 0,
    wheelRPMs: [0, 0, 0, 0],
    throttle: 0,
    brake: 0,
    trackS: 0,
    speedKmh: 0,
  };
  const LOST_AT = 2000;
  for (t = 0; t <= 12_000; t += 1000 / 60) host.update(t, t < LOST_AT ? car : null);
  check("before the loss the car's state goes out", posts.state > 30, `${posts.state} packets`);
  check("after it no state goes out", posts.lastStateMs < LOST_AT, `last at ${posts.lastStateMs.toFixed(0)} ms`);
  check("the host's room keeps running (its lobby still goes out)", posts.lastControlMs > LOST_AT + 6000, `last control at ${posts.lastControlMs.toFixed(0)} ms`);
}

// --- The loading warm-up in pieces (gpu-pace.ts) ---
{
  const img = (w: number, h: number) => ({ image: { width: w, height: h } });
  check("an RGBA image with its mip chain", textureBytes(img(1024, 1024)) === Math.round((1024 * 1024 * 4 * 4) / 3));
  check("…without mips", textureBytes({ ...img(1024, 1024), generateMipmaps: false }) === 1024 * 1024 * 4);
  check("a texture's source data wins over its image", textureBytes({ source: { data: { width: 2, height: 2 } }, image: { width: 4096, height: 4096 } }) === Math.round((16 * 4) / 3));
  check(
    "a compressed texture: its mip levels' bytes",
    textureBytes({ isCompressedTexture: true, mipmaps: [{ data: new Uint8Array(1000) }, { data: new Uint8Array(250) }] }) === 1250
  );
  check("a data texture: its buffer", textureBytes({ image: { data: new Float32Array(256), width: 8, height: 8 }, generateMipmaps: false }) === 1024);
  check("a cube's six faces", textureBytes({ image: Array.from({ length: 6 }, () => ({ width: 16, height: 16 })), generateMipmaps: false }) === 6 * 16 * 16 * 4);
  check("no image yet: nothing", textureBytes({}) === 0);

  const sizes = [40, 40, 40, 200, 10, 10];
  const runs = slicesByBytes(sizes, (b) => b, 100);
  check("runs stay within the budget", JSON.stringify(runs) === JSON.stringify([[40, 40], [40], [200], [10, 10]]), JSON.stringify(runs));
  check("every item once, in order", runs.flat().join() === sizes.join());
  check("nothing to cut: no runs", slicesByBytes([], (b: number) => b, 100).length === 0);
  check("biggest first, equal ones in their order", JSON.stringify(biggestFirst(["a", "bb", "c", "ddd", "e"], (x) => x.length)) === JSON.stringify(["ddd", "bb", "a", "c", "e"]));
  check("…cut into runs, the big one alone", JSON.stringify(slicesByBytes(biggestFirst(sizes, (b) => b), (b) => b, 100)) === JSON.stringify([[200], [40, 40], [40, 10, 10]]));
  // A run at a time (the warm-up's runs sized by time): the same cut as slicesByBytes at a fixed budget
  {
    const cut: number[][] = [];
    for (let i = 0; i < sizes.length; ) {
      const end = runEnd(sizes, i, (b) => b, 100);
      cut.push(sizes.slice(i, end));
      i = end;
    }
    check("a run at a time cuts as slicesByBytes does", JSON.stringify(cut) === JSON.stringify(slicesByBytes(sizes, (b) => b, 100)), JSON.stringify(cut));
    check("…an item over the budget alone, and every run takes one at least", runEnd([200, 10], 0, (b) => b, 100) === 1 && runEnd([200], 0, (b) => b, 0) === 1 && runEnd([], 0, (b: number) => b, 100) === 0);
  }
  const MB = 1024 * 1024;
  check("a run done well inside the time doubles the next", nextRunBytes(32 * MB, 10, 50, 4 * MB, 128 * MB) === 64 * MB);
  check("…up to the cap (the biggest texture's size)", nextRunBytes(64 * MB, 10, 50, 4 * MB, 67 * MB) === 67 * MB);
  check("a run over the time halves the next, down to the floor", nextRunBytes(32 * MB, 80, 50, 4 * MB, 67 * MB) === 16 * MB && nextRunBytes(6 * MB, 500, 50, 4 * MB, 67 * MB) === 4 * MB);
  check("a run in between keeps it", nextRunBytes(32 * MB, 40, 50, 4 * MB, 67 * MB) === 32 * MB);
  check("a cap below the floor gives the floor", nextRunBytes(8 * MB, 1, 50, 4 * MB, 2 * MB) === 4 * MB);

  // A material's textures: its own, its shader uniforms', and its compiled program's (a patch's onBeforeCompile)
  class Tex {}
  const isTex = (v: unknown): v is Tex => v instanceof Tex;
  const map = new Tex(), atlas = new Tex(), sheet = new Tex(), mask = new Tex(), arr = [new Tex(), new Tex()];
  const mat = { map, normalMap: null, color: 1, uniforms: { uMask: { value: mask } } };
  const found = texturesOf(mat, isTex, { map: { value: map }, uAtlas: { value: atlas }, uSheet: { value: sheet }, uArr: { value: arr }, uNum: { value: 2 }, uNone: null });
  check("a material's own, its uniforms' and its program's textures, once each", found.size === 6 && [map, atlas, sheet, mask, ...arr].every((t) => found.has(t)), `${found.size}`);
  check("no program uniforms: its own only", texturesOf({ map }, isTex, null).size === 1);

  // Objects by their materials: at most two first uses of a material per part
  const objs: [string, string[]][] = [
    ["road", ["asphalt"]],
    ["kerb", ["paint", "asphalt"]],
    ["wall", ["concrete"]],
    ["road2", ["asphalt"]],
    ["car", ["body", "glass", "rubber"]],
    ["tree", ["leaf"]],
    ["tree2", ["leaf"]],
  ];
  const parts = partsByNewKeys(objs, (o) => o[1], 2).map((p) => p.map((o) => o[0]));
  check(
    "parts hold at most two new materials (one with more stands alone)",
    JSON.stringify(parts) === JSON.stringify([["road", "kerb"], ["wall", "road2"], ["car"], ["tree", "tree2"]]),
    JSON.stringify(parts)
  );
  check("every object in one part, in order", parts.flat().join() === objs.map((o) => o[0]).join());
}

async function fenceChecks(): Promise<void> {
  const SIGNALED = 0x911a;
  const TIMEOUT = 0x911b;
  const WAIT_FAILED = 0x911d;
  const fakeGl = (polls: number, lostAfter = Infinity) => {
    let n = 0;
    let deleted = 0;
    const gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
      TIMEOUT_EXPIRED: TIMEOUT,
      WAIT_FAILED,
      isContextLost: () => n >= lostAfter,
      flush: () => {},
      fenceSync: () => ({}),
      clientWaitSync: () => (++n > polls ? SIGNALED : TIMEOUT),
      deleteSync: () => deleted++,
    };
    return { gl: gl as unknown as WebGL2RenderingContext, polls: () => n, deleted: () => deleted };
  };
  const a = fakeGl(3);
  await gpuFinished(a.gl);
  check("waits for the fence: polled until signalled", a.polls() === 4 && a.deleted() === 1, `${a.polls()} polls`);
  const b = fakeGl(Infinity, 2);
  await gpuFinished(b.gl);
  check("a context lost while waiting ends the wait", b.polls() === 2);
  const c = fakeGl(Infinity);
  const t0 = performance.now();
  await gpuFinished(c.gl, 60);
  const waited = performance.now() - t0;
  check("a fence that never signals is given up on at the timeout", waited >= 55 && waited < 1000, `${waited.toFixed(0)} ms`);
  const lost = fakeGl(0, 0);
  await gpuFinished(lost.gl);
  check("no wait at all on a lost context", lost.polls() === 0);
  const hiddenPage = fakeGl(Infinity);
  await gpuFinished(hiddenPage.gl, 4000, () => true);
  check("no wait in a hidden page (its timers run once a second)", hiddenPage.polls() === 0);
}

// WebGPU failures (Ultra): remembered for a while, told once, apart from the WebGL losses, forgotten on a new pick
{
  const store = new MapStore();
  check("no WebGPU failure remembered at first", readWebGPUFailure(store, T0) === null);
  recordWebGPUFailure(store, T0, "init");
  check("a WebGPU failure is remembered", readWebGPUFailure(store, T0 + 1000)?.kind === "init");
  check("it leaves the WebGL loss memory alone", store.map.get(GPU_LOSS_KEY) === undefined && readLossMemory(store, T0 + 1000) === null);
  check("its notice shows once", takeWebGPUFailureNotice(store, T0 + 1000) && !takeWebGPUFailureNotice(store, T0 + 2000));
  check("still remembered after the notice", readWebGPUFailure(store, T0 + 3000)?.told === true);
  check("forgotten after the memory runs out", readWebGPUFailure(store, T0 + WEBGPU_FAIL_MEMORY_MS + 1) === null);
  recordWebGPUFailure(store, T0 + 5000, "lost");
  check("a new failure is told again", readWebGPUFailure(store, T0 + 5000)?.kind === "lost" && takeWebGPUFailureNotice(store, T0 + 6000));
  clearWebGPUFailure(store);
  check("picking Ultra again forgets it", readWebGPUFailure(store, T0 + 7000) === null && !store.map.has(WEBGPU_FAIL_KEY));
  store.map.set(WEBGPU_FAIL_KEY, "{not json");
  check("a damaged record reads as none", readWebGPUFailure(store, T0) === null);
  recordWebGPUFailure(brokenStore, T0, "init");
  check("blocked storage: no memory, no throw", readWebGPUFailure(brokenStore, T0) === null && !takeWebGPUFailureNotice(brokenStore, T0));
}

// Track load crash-loop guard (discussion #369): OOM kill mid-load recovers on next visit
{
  const store = new MapStore();
  check("track load guard: clean by default", takeCrashedTrackLoad(store, T0) === null);
  beginTrackLoad(store, "las_vegas", T0);
  check("track load guard: finish for another track leaves marker intact", (finishTrackLoad(store, "spielberg"), store.map.has(TRACK_LOAD_KEY)));
  finishTrackLoad(store, "las_vegas");
  check("track load guard: finish for matching track clears marker", !store.map.has(TRACK_LOAD_KEY) && takeCrashedTrackLoad(store, T0 + 1000) === null);

  beginTrackLoad(store, "las_vegas", T0);
  const crashed = takeCrashedTrackLoad(store, T0 + 15_000);
  check("track load guard: interrupted load is detected once and consumed", crashed?.id === "las_vegas" && takeCrashedTrackLoad(store, T0 + 16_000) === null);

  beginTrackLoad(store, "las_vegas", T0);
  check("track load guard: expired marker is ignored", takeCrashedTrackLoad(store, T0 + TRACK_LOAD_CRASH_MS + 1) === null && !store.map.has(TRACK_LOAD_KEY));

  beginTrackLoad(store, "las_vegas", T0 + 120_000);
  check("track load guard: future timestamp (clock setback) is ignored", takeCrashedTrackLoad(store, T0) === null && !store.map.has(TRACK_LOAD_KEY));

  store.map.set(TRACK_LOAD_KEY, "{bad json");
  check("track load guard: corrupt entry reads as none and clears", takeCrashedTrackLoad(store, T0) === null && !store.map.has(TRACK_LOAD_KEY));

  beginTrackLoad(brokenStore, "las_vegas", T0);
  finishTrackLoad(brokenStore, "las_vegas");
  check("track load guard: blocked storage never throws", takeCrashedTrackLoad(brokenStore, T0) === null);
}

// --- The browser is why it runs slowly (browser-advice.ts) ---
{
  const integrated: [string, boolean][] = [
    ["Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["Intel, Intel(R) Graphics (0x00007D67) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11", false],
    ["AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["AMD, AMD Radeon(TM) Vega 8 Graphics (0x000015D8) Direct3D11 vs_5_0 ps_5_0, D3D11", true],
    ["AMD, AMD Radeon RX 6800 XT (0x000073BF) Direct3D11 vs_5_0 ps_5_0, D3D11", false],
    ["AMD, AMD Radeon RX 7600M XT (0x00007480) Direct3D11 vs_5_0 ps_5_0, D3D11", false],
    ["NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028E0) Direct3D11 vs_5_0 ps_5_0, D3D11", false],
    ["Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver", false],
    ["Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11", false],
    ["Apple M4 Max", false],
  ];
  for (const [name, want] of integrated) check(`integrated GPU: ${name.slice(0, 60)}`, integratedGpu(name) === want);
  check("software renderers are software, not integrated", classifyRenderer("Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver") === "software" && classifyRenderer("Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11") === "software");

  const store = new MapStore();
  check("advice: open on a fresh device", adviceOpen(store, "software") && adviceOpen(store, "integrated") && adviceOpen(store, "shaders"));
  markAdviceSaid(store, "software", T0);
  check("advice: said once, then never again, each kind on its own", !adviceOpen(store, "software") && adviceOpen(store, "integrated"));
  check("advice: blocked or missing storage says nothing (it couldn't be kept to once)", !adviceOpen(brokenStore, "software") && !adviceOpen(null, "shaders"));
  markAdviceSaid(brokenStore, "software", T0);

  check("advice: the browser note is a kind of its own", adviceOpen(store, "browser"));

  const UA = {
    chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
    opera: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 OPR/126.0.0.0",
    firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
    firefoxLinux: "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0",
    safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
    // A WebKit view in an app (the App Store app's window) names no Safari
    webView: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    // Brave and others send Chrome's user agent; the brands say Chromium
    unknown: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  };
  check("browser: Chrome, Edge and Opera are Chromium", ["chrome", "edge", "opera"].every((k) => browserFamily(UA[k as keyof typeof UA]) === "chromium"));
  check("browser: Firefox and Safari by name", browserFamily(UA.firefox) === "firefox" && browserFamily(UA.firefoxLinux) === "firefox" && browserFamily(UA.safari) === "safari");
  check("browser: a WebKit view names no Safari", browserFamily(UA.webView) === "other");
  check("browser: Chromium's brands win over a Safari-looking agent", browserFamily(UA.unknown, [{ brand: "Not_A Brand" }, { brand: "Chromium" }]) === "chromium");
  const note = (userAgent: string, o: { touch?: boolean; shell?: boolean } = {}) =>
    preferredBrowserNote({ userAgent, touch: o.touch ?? false, shell: o.shell ?? false });
  check("browser note: Firefox and Safari on a computer", note(UA.firefox) === "firefox" && note(UA.safari) === "safari");
  check("browser note: none in Chrome, Edge or a WebKit view", note(UA.chrome) === null && note(UA.edge) === null && note(UA.webView) === null);
  check("browser note: none on touch screens or in an app's window", note(UA.safari, { touch: true }) === null && note(UA.firefox, { shell: true }) === null);

  const fps = (rate: number, opts: { cap?: number; displayMs?: number } = {}) => {
    const w = new LowFpsWatch();
    const dt = 1000 / rate;
    for (let t = 0; t < 20_000 + LOW_FPS_WINDOW_MS + 2000; t += dt) if (w.frame(t, t, 20_000, opts.cap ?? 0, opts.displayMs ?? 1000 / 60)) return true;
    return false;
  };
  check(`low fps: ${LOW_FPS - 8} fps after the warm-up is said`, fps(LOW_FPS - 8));
  check(`low fps: ${LOW_FPS + 15} fps is not`, !fps(LOW_FPS + 15));
  check("low fps: not under the 30 fps cap, nor on a screen held at 30 Hz", !fps(29, { cap: 30 }) && !fps(29, { displayMs: 1000 / 30 }));
  const w = new LowFpsWatch();
  check("low fps: nothing judged in the warm-up", !Array.from({ length: 600 }, (_, i) => w.frame(i * 33, i * 33, 20_000, 0, 16.7)).some(Boolean));
}

// The fence wait runs on timers
void fenceChecks().then(() => {
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll GPU health checks passed.");
});
