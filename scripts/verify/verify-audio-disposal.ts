/**
 * Verification suite for explicit audio disposal hooks and bounded opponent bank caching across all six subsystems:
 *   1. Lc26SoundBank.dispose() (grids, voices, viewBus, active playOneshot tracking)
 *   2. OpponentVoice.dispose() (frontOnGrid/frontOffGrid); OpponentAudio keeps each session's banks (no mid-race refetch)
 *   3. ContactAcousticsRig.dispose() (all 6 continuous sources and intermediate nodes)
 *   4. CarAudioEngine.dispose() (continuous nodes, sampleNodes, ContactAcousticsRig, safe ctx.close, loadRealSamples abort)
 *   5. SpotterEngine context switch and dispose() (4-node radio chain disconnect, active speech/squelch stop, buffer clear)
 *   6. DualSenseAudioHaptics start cancellation across await boundaries; DualSenseDriver.stop() keeps the shared context
 *   7. sharedMusic() left alone on pagehide (bfcache); an explicit AudioBGMController.dispose() cleans up
 *
 * Run with: npx tsx scripts/verify/verify-audio-disposal.ts
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { Lc26SoundBank } from "../../src/lib/sim/lc26-audio";
import { OpponentAudio } from "../../src/lib/sim/opponent-audio";
import { ContactAcousticsRig } from "../../src/lib/sim/contact-acoustics";
import { CarAudioEngine, type CarSoundSource } from "../../src/lib/sim/CarAudio";
import { SpotterEngine, type SpotterConfig } from "../../src/lib/sim/spotter";
import { DualSenseAudioHaptics, dualSenseAudioHaptics } from "../../src/lib/input/dualsense-audio-haptics";
import { DualSenseDriver } from "../../src/lib/input/dualsense-driver";
import { dualSenseBtHaptics } from "../../src/lib/input/dualsense-bt-haptics";
import { dualSenseHid } from "../../src/lib/input/webhid-dualsense";
import { sharedMusic } from "../../src/lib/audio/bgm-controller";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Mock Web Audio graph that tracks every node's connections, starts, stops, and context close calls
// ---------------------------------------------------------------------------------------------------------------

class MockParam {
  value: number;
  constructor(v = 0) {
    this.value = v;
  }
  setValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  setTargetAtTime(v: number) {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
  cancelAndHoldAtTime() {
    return this;
  }
  setValueCurveAtTime(curve: Float32Array) {
    this.value = curve[curve.length - 1];
    return this;
  }
}

class MockNode {
  readonly outs: unknown[] = [];
  disconnectCalls = 0;
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "speakers";
  constructor(readonly ctx: MockAudioContext, readonly kind: string) {
    ctx.nodes.push(this);
  }
  connect<T>(dest: T): T {
    this.outs.push(dest);
    return dest;
  }
  disconnect(): void {
    this.outs.length = 0;
    this.disconnectCalls++;
  }
}

class MockGain extends MockNode {
  readonly gain = new MockParam(1);
  constructor(ctx: MockAudioContext) {
    super(ctx, "gain");
  }
}

class MockFilter extends MockNode {
  type = "lowpass";
  readonly frequency = new MockParam(350);
  readonly Q = new MockParam(1);
  readonly gain = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, "filter");
  }
}

class MockCompressor extends MockNode {
  readonly threshold = new MockParam(-24);
  readonly knee = new MockParam(30);
  readonly ratio = new MockParam(12);
  readonly attack = new MockParam(0.003);
  readonly release = new MockParam(0.25);
  constructor(ctx: MockAudioContext) {
    super(ctx, "compressor");
  }
}

class MockStereoPanner extends MockNode {
  readonly pan = new MockParam(0);
  constructor(ctx: MockAudioContext) {
    super(ctx, "stereoPanner");
  }
}

class MockPanner extends MockNode {
  panningModel = "equalpower";
  distanceModel = "inverse";
  refDistance = 1;
  rolloffFactor = 1;
  maxDistance = 10000;
  readonly positionX = new MockParam(0);
  readonly positionY = new MockParam(0);
  readonly positionZ = new MockParam(0);
  setPosition() {}
  constructor(ctx: MockAudioContext) {
    super(ctx, "panner");
  }
}

class MockSource extends MockNode {
  type = "sine";
  buffer: MockBuffer | null = null;
  loop = false;
  started = false;
  stopped = false;
  onended: (() => void) | null = null;
  readonly frequency = new MockParam(440);
  readonly playbackRate = new MockParam(1);
  constructor(ctx: MockAudioContext, kind: "osc" | "buffer") {
    super(ctx, kind);
    ctx.sources.push(this);
  }
  setPeriodicWave() {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    if (this.stopped) throw new DOMException("already stopped", "InvalidStateError");
    this.stopped = true;
  }
}

class MockBuffer {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly ch: Float32Array;
  constructor(length: number, sampleRate = 48000) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.ch = new Float32Array(length);
  }
  getChannelData(): Float32Array {
    return this.ch;
  }
}

class MockAudioContext {
  state: "running" | "suspended" | "closed" = "running";
  sampleRate = 48000;
  currentTime = 1;
  readonly destination = { maxChannelCount: 4, channelCount: 2, channelCountMode: "max", channelInterpretation: "speakers" };
  readonly listener = {
    positionX: new MockParam(0),
    positionY: new MockParam(0),
    positionZ: new MockParam(0),
    forwardX: new MockParam(0),
    forwardY: new MockParam(0),
    forwardZ: new MockParam(-1),
    upX: new MockParam(0),
    upY: new MockParam(1),
    upZ: new MockParam(0),
    setPosition() {},
    setOrientation() {},
  };
  readonly nodes: MockNode[] = [];
  readonly sources: MockSource[] = [];
  closedCount = 0;
  failClose: "sync" | "async" | null = null;

  createGain() {
    return new MockGain(this);
  }
  createBiquadFilter() {
    return new MockFilter(this);
  }
  createDynamicsCompressor() {
    return new MockCompressor(this);
  }
  createStereoPanner() {
    return new MockStereoPanner(this);
  }
  createPanner() {
    return new MockPanner(this);
  }
  createOscillator() {
    return new MockSource(this, "osc");
  }
  createBufferSource() {
    return new MockSource(this, "buffer");
  }
  createMediaElementSource() {
    return new MockNode(this, "mediaElementSource");
  }
  createPeriodicWave() {
    return {};
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    return new MockBuffer(length, sampleRate);
  }
  async decodeAudioData() {
    return new MockBuffer(4800, this.sampleRate);
  }
  async resume() {
    this.state = "running";
  }
  close(): Promise<void> {
    this.closedCount++;
    this.state = "closed";
    if (this.failClose === "sync") throw new Error("close failed synchronously");
    if (this.failClose === "async") return Promise.reject(new Error("close failed asynchronously"));
    return Promise.resolve();
  }
}

function liveConnectedNodes(ctx: MockAudioContext): MockNode[] {
  return ctx.nodes.filter((n) => n.outs.length > 0);
}

function unstoppedSources(ctx: MockAudioContext): MockSource[] {
  return ctx.sources.filter((s) => s.started && !s.stopped);
}

// ---------------------------------------------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log("Audio disposal");

  await check("Lc26SoundBank.dispose() disposes all grids/voices, disconnects viewBus, and stops/disconnects active oneshots", async () => {
    const ctx = new MockAudioContext();
    const dest = ctx.createGain();
    const bank = new Lc26SoundBank(ctx as unknown as AudioContext, dest as unknown as AudioNode, "/audio/test-bank/");

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) {
        return {
          ok: true,
          json: async () => ({
            engine: {
              ext: [
                { layer: "on", rpm: 4000, file: "on_4000.ogg" },
                { layer: "off", rpm: 4000, file: "off_4000.ogg" },
              ],
              int: [
                { layer: "on", rpm: 4000, file: "int_on_4000.ogg" },
                { layer: "off", rpm: 4000, file: "int_off_4000.ogg" },
              ],
            },
            turbo: [{ layer: "on", boost: 1, file: "turbo_on.ogg" }],
            transmission: [{ layer: "on", drivetrainSpeed: 100, file: "trans_on.ogg" }],
            skid: { ext: { file: "skid_ext.ogg" } },
            wind: { file: "wind.ogg" },
            oneshots: [{ role: "pop_ext", file: "pop1.ogg" }],
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(16),
      } as unknown as Response;
    }) as typeof fetch;

    try {
      const ok = await bank.load("ext");
      assert.equal(ok, true, "bank should load");
      // Let background pool decode oneshots and remaining loops
      await new Promise((r) => setTimeout(r, 20));

      // Trigger two oneshots: finish one via onended, leave one active
      const playOneshot = (bank as unknown as { playOneshot: (role: string, gain: number) => MockGain | null }).playOneshot.bind(bank);
      const g1 = playOneshot("pop_ext", 0.5);
      const g2 = playOneshot("pop_ext", 0.6);
      assert.ok(g1 && g2, "both oneshots should start");
      const oneshotSources = ctx.sources.filter((s) => s.kind === "buffer");
      assert.equal(oneshotSources.length, 2, "two oneshot buffer sources created");

      // First oneshot ends naturally
      oneshotSources[0].stopped = true;
      oneshotSources[0].onended?.();
      assert.equal(oneshotSources[0].outs.length, 0, "ended oneshot source disconnected");
      assert.equal(g1.outs.length, 0, "ended oneshot gain disconnected");

      // Second oneshot is still active when dispose() runs
      assert.ok(g2.outs.length > 0, "active oneshot gain still connected before dispose");
      bank.dispose();
      // Idempotent second call
      bank.dispose();

      assert.equal(oneshotSources[1].stopped, true, "active oneshot source stopped on dispose");
      assert.equal(oneshotSources[1].outs.length, 0, "active oneshot source disconnected on dispose");
      assert.equal(g2.outs.length, 0, "active oneshot gain disconnected on dispose");

      // Every node created by Lc26SoundBank (excluding test destination) must be disconnected
      const remaining = liveConnectedNodes(ctx).filter((n) => n !== dest);
      assert.equal(remaining.length, 0, `expected 0 connected nodes after dispose, found ${remaining.length}`);
      assert.equal(unstoppedSources(ctx).length, 0, "expected 0 unstopped sources after dispose");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await check("OpponentVoice.dispose() disposes frontOnGrid/frontOffGrid; OpponentAudio keeps every bank of the session", async () => {
    const ctx = new MockAudioContext();
    const out = ctx.createGain();
    const origFetch = globalThis.fetch;
    const manifestFetches = new Map<string, number>();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) {
        manifestFetches.set(url, (manifestFetches.get(url) ?? 0) + 1);
        return {
          ok: true,
          json: async () => ({
            engine: {
              ext: [
                { layer: "on", rpm: 5000, file: "on.ogg" },
                { layer: "off", rpm: 5000, file: "off.ogg" },
              ],
              extFront: [
                { layer: "on", rpm: 5000, file: "fon.ogg" },
                { layer: "off", rpm: 5000, file: "foff.ogg" },
              ],
              int: [],
            },
          }),
        } as unknown as Response;
      }
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(16) } as unknown as Response;
    }) as typeof fetch;

    try {
      const opp = new OpponentAudio();
      const cam = new THREE.PerspectiveCamera();
      const makePeer = (id: string, x: number): InterpolatedPeerState =>
        ({
          peerId: id,
          position: new THREE.Vector3(x, 0, -5),
          quaternion: new THREE.Quaternion(),
          linearVelocity: new THREE.Vector3(0, 0, 20),
          speedKmh: 72,
          throttle: 0.6,
          brake: 0,
          wheelRPMs: [600, 600, 600, 600],
          ghost: false,
        }) as unknown as InterpolatedPeerState;
      const soundFor = (p: InterpolatedPeerState): CarSoundSource =>
        ({ id: p.peerId, assetDir: `/audio/${p.peerId}/`, limiterRpm: 8000 }) as unknown as CarSoundSource;

      // 1. Load 3 banks one by one, one car heard at a time: every bank stays (the roster bounds the session's map)
      const hearOne = (id: string) =>
        opp.update({
          context: ctx as unknown as AudioContext,
          output: out as unknown as AudioNode,
          active: true,
          camera: cam,
          cameraMode: "chase",
          peers: [makePeer(id, 0)],
          soundFor,
          dt: 0.016,
        });
      for (const id of ["carA", "carB", "carC"]) hearOne(id);
      assert.equal(opp.footprint.banks, 3, "every bank loaded this session is kept");
      await new Promise((r) => setTimeout(r, 25));
      // Hearing the first car again reuses its decoded bank: no second fetch mid-race
      hearOne("carA");
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(opp.footprint.banks, 3);
      assert.equal(manifestFetches.get("/audio/carA/manifest.json"), 1, "carA's bank is fetched once, not again after other cars");

      // 2. Activate 3 peers simultaneously with 3 more banks
      opp.update({
        context: ctx as unknown as AudioContext,
        output: out as unknown as AudioNode,
        active: true,
        camera: cam,
        cameraMode: "chase",
        peers: [makePeer("car1", -2), makePeer("car2", 0), makePeer("car3", 2)],
        soundFor,
        dt: 0.016,
      });
      await new Promise((r) => setTimeout(r, 25));
      // Drive another frame so voices rebind once banks become ready (creating frontOnGrid/frontOffGrid)
      opp.update({
        context: ctx as unknown as AudioContext,
        output: out as unknown as AudioNode,
        active: true,
        camera: cam,
        cameraMode: "chase",
        peers: [makePeer("car1", -2), makePeer("car2", 0), makePeer("car3", 2)],
        soundFor,
        dt: 0.016,
      });
      assert.equal(opp.footprint.banks, 6, "all 6 banks kept while 3 are bound");

      // 3. reset() frees the voices; the decoded banks are kept for the next race
      opp.reset();
      assert.equal(opp.footprint.banks, 6, "reset() keeps the decoded banks");
      assert.equal(opp.footprint.busy, 0, "reset() frees every voice");

      // 4. dispose() tears down every voice including frontOnGrid & frontOffGrid
      opp.dispose();
      const remaining = liveConnectedNodes(ctx).filter((n) => n !== out);
      assert.equal(remaining.length, 0, `expected 0 connected nodes after OpponentAudio.dispose(), found ${remaining.length}`);
      assert.equal(unstoppedSources(ctx).length, 0, "expected 0 unstopped sources after OpponentAudio.dispose()");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await check("ContactAcousticsRig.dispose() stops all 6 continuous sources and disconnects all nodes idempotently", () => {
    const ctx = new MockAudioContext();
    const dest = ctx.createGain();
    const noise = ctx.createBuffer(1, 48000, 48000);
    const rig = new ContactAcousticsRig(ctx as unknown as AudioContext, dest as unknown as AudioNode, noise as unknown as AudioBuffer);
    assert.equal(ctx.sources.length, 6, "ContactAcousticsRig starts 6 continuous sources");
    assert.ok(liveConnectedNodes(ctx).length > 6, "nodes are connected before dispose");

    rig.dispose();
    rig.dispose(); // idempotent

    assert.equal(unstoppedSources(ctx).length, 0, "all 6 sources stopped");
    const remaining = liveConnectedNodes(ctx).filter((n) => n !== dest);
    assert.equal(remaining.length, 0, `all rig nodes disconnected (remaining: ${remaining.length})`);
  });

  await check("CarAudioEngine.dispose() disposes ContactAcousticsRig, stops/disconnects all continuous nodes, and handles ctx.close() errors", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWin = g.window;
    const prevFetch = globalThis.fetch;
    let createdCtx: MockAudioContext | null = null;
    class TestCtx extends MockAudioContext {
      constructor() {
        super();
        createdCtx = this;
        this.failClose = "sync";
      }
    }
    g.window = { AudioContext: TestCtx };
    globalThis.fetch = (async () => ({ ok: false }) as Response) as typeof fetch;

    try {
      const engine = new CarAudioEngine();
      // Safe before init
      engine.dispose();
      engine.init();
      assert.ok(createdCtx, "AudioContext created");
      const ctx = createdCtx as MockAudioContext;
      assert.ok(ctx.sources.length >= 16, "CarAudioEngine + ContactAcousticsRig continuous sources started");

      engine.dispose();
      engine.dispose(); // idempotent

      assert.equal(ctx.closedCount, 1, "AudioContext closed once");
      assert.equal(unstoppedSources(ctx).length, 0, "all continuous sources stopped");
      assert.equal(liveConnectedNodes(ctx).length, 0, `all graph nodes disconnected (remaining: ${liveConnectedNodes(ctx).length})`);
    } finally {
      g.window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });

  await check("CarAudioEngine.loadRealSamples() mid-load abort stops and disconnects both source and gain", async () => {
    const ctx = new MockAudioContext();
    const dest = ctx.createGain();
    const engine = new CarAudioEngine();
    const origFetch = globalThis.fetch;
    let callCount = 0;
    let releaseSecond!: () => void;
    const secondBlocked = new Promise<void>((r) => {
      releaseSecond = r;
    });

    globalThis.fetch = (async () => {
      callCount++;
      if (callCount === 2) await secondBlocked;
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(16),
      } as unknown as Response;
    }) as typeof fetch;

    try {
      const loadPromise = (
        engine as unknown as { loadRealSamples: (c: AudioContext, d: AudioNode) => Promise<void> }
      ).loadRealSamples(ctx as unknown as AudioContext, dest as unknown as AudioNode);

      // Wait until first layer is decoded and started, and second layer is awaiting
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(ctx.sources.length, 1, "first sample layer started");
      assert.ok(liveConnectedNodes(ctx).length >= 2, "first sample source and gain connected");

      // Abort mid-load via dispose()
      engine.dispose();
      releaseSecond();
      await loadPromise;

      assert.equal(ctx.sources[0].stopped, true, "aborted sample source stopped");
      const remaining = liveConnectedNodes(ctx).filter((n) => n !== dest);
      assert.equal(remaining.length, 0, `aborted sample source and gain disconnected (remaining: ${remaining.length})`);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await check("SpotterEngine disconnects all 4 radio nodes on context switch and dispose(), stops active speech/squelch, and clears buffers", () => {
    const ctx1 = new MockAudioContext();
    const out1 = ctx1.createGain();
    const ctx2 = new MockAudioContext();
    const out2 = ctx2.createGain();
    const spotter = new SpotterEngine();
    const cfg: SpotterConfig = { enabled: true, volume: 0.8, voice: "jim", radioFilter: true };

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: false }) as Response) as typeof fetch;
    try {
      // Attach to ctx1, inject a cached buffer, and play a radio-filtered call
      spotter.say("blue_flag", cfg, { context: ctx1 as unknown as AudioContext, output: out1 as unknown as AudioNode });
      const buffers = (spotter as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
      buffers.set("/audio/spotter/blue_flag.wav", new MockBuffer(4800) as unknown as AudioBuffer);
      spotter.say("blue_flag", cfg, { context: ctx1 as unknown as AudioContext, output: out1 as unknown as AudioNode });

      assert.equal(ctx1.sources.length, 2, "speech + squelch sources started on ctx1");
      assert.ok(liveConnectedNodes(ctx1).length >= 6, "4 radio nodes + speech/squelch connected on ctx1");

      // Switch to ctx2: must disconnect all 4 radio nodes and stop/disconnect active speech + squelch on ctx1
      spotter.say("blue_flag", cfg, { context: ctx2 as unknown as AudioContext, output: out2 as unknown as AudioNode });
      assert.equal(unstoppedSources(ctx1).length, 0, "ctx1 active speech and squelch stopped on context switch");
      assert.equal(
        liveConnectedNodes(ctx1).filter((n) => n !== out1).length,
        0,
        "all 4 radio nodes + speech/squelch disconnected on ctx1"
      );

      // Inject buffer on ctx2, play, then dispose()
      buffers.set("/audio/spotter/blue_flag.wav", new MockBuffer(4800) as unknown as AudioBuffer);
      spotter.say("blue_flag", cfg, { context: ctx2 as unknown as AudioContext, output: out2 as unknown as AudioNode });
      assert.equal(ctx2.sources.length, 2, "speech + squelch started on ctx2");

      spotter.dispose();
      spotter.dispose(); // idempotent

      assert.equal(unstoppedSources(ctx2).length, 0, "ctx2 speech and squelch stopped on dispose");
      assert.equal(
        liveConnectedNodes(ctx2).filter((n) => n !== out2).length,
        0,
        "all 4 radio nodes + active clips disconnected on dispose"
      );
      assert.equal(buffers.size, 0, "cached buffers cleared on dispose");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await check("DualSenseAudioHaptics.stop() cancels in-flight doStart() across every await boundary and closes AudioContext", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWin = g.window;
    const prevAC = g.AudioContext;
    const prevAWN = g.AudioWorkletNode;
    const prevNav = g.navigator;
    const prevCreateObj = URL.createObjectURL;
    const prevRevokeObj = URL.revokeObjectURL;

    type Gate = { promise: Promise<void>; release: () => void };
    const gate = (): Gate => {
      let release!: () => void;
      const promise = new Promise<void>((r) => {
        release = r;
      });
      return { promise, release };
    };

    try {
      for (const stage of ["findDevice", "setSinkId", "addModule", "resume"] as const) {
        const gStage = gate();
        const createdCtxs: { closed: boolean }[] = [];
        const createdNodes: { disconnected: boolean }[] = [];

        class MockHapticsCtx {
          state = "suspended";
          destination = { maxChannelCount: 4, channelCount: 2, channelCountMode: "max", channelInterpretation: "speakers" };
          closed = false;
          audioWorklet = {
            addModule: async () => {
              if (stage === "addModule") await gStage.promise;
            },
          };
          constructor() {
            createdCtxs.push(this);
          }
          async setSinkId() {
            if (stage === "setSinkId") await gStage.promise;
          }
          async resume() {
            if (stage === "resume") await gStage.promise;
            this.state = "running";
          }
          async close() {
            this.closed = true;
            this.state = "closed";
          }
        }

        class MockWorkletNode {
          disconnected = false;
          port = { postMessage() {} };
          constructor() {
            createdNodes.push(this);
          }
          connect() {}
          disconnect() {
            this.disconnected = true;
          }
        }

        g.window = {};
        g.AudioContext = MockHapticsCtx;
        g.AudioWorkletNode = MockWorkletNode;
        Object.defineProperty(g, "navigator", {
          configurable: true,
          value: {
            mediaDevices: {
              enumerateDevices: async () => {
                if (stage === "findDevice") await gStage.promise;
                return [{ kind: "audiooutput", deviceId: "ds-1", label: "DualSense Wireless Controller" }];
              },
            },
          },
        });
        URL.createObjectURL = () => "blob:mock";
        URL.revokeObjectURL = () => {};

        const haptics = new DualSenseAudioHaptics();
        const startPromise = haptics.start(false);
        // Yield so doStart reaches the gated await boundary
        await new Promise((r) => setTimeout(r, 10));
        await haptics.stop();
        gStage.release();
        const ok = await startPromise;

        assert.equal(ok, false, `stage=${stage}: start() must resolve false when cancelled`);
        assert.equal(haptics.running(), false, `stage=${stage}: running() must stay false`);
        assert.equal(haptics.getStatus().state, "off", `stage=${stage}: status must stay off`);
        for (const c of createdCtxs) {
          assert.equal(c.closed, true, `stage=${stage}: created AudioContext must be closed`);
        }
        for (const n of createdNodes) {
          assert.equal(n.disconnected, true, `stage=${stage}: created AudioWorkletNode must be disconnected`);
        }
      }
    } finally {
      g.window = prevWin;
      g.AudioContext = prevAC;
      g.AudioWorkletNode = prevAWN;
      if (prevNav !== undefined) Object.defineProperty(g, "navigator", { configurable: true, value: prevNav });
      URL.createObjectURL = prevCreateObj;
      URL.revokeObjectURL = prevRevokeObj;
    }
  });

  await check("DualSenseDriver.stop() (session teardown) silences HD haptics without closing the page-wide context", () => {
    const h = dualSenseAudioHaptics as unknown as Record<string, unknown>;
    const bt = dualSenseBtHaptics as unknown as Record<string, unknown>;
    const hid = dualSenseHid as unknown as Record<string, unknown>;
    const orig = {
      silence: h.silence,
      stop: h.stop,
      btSilence: bt.silence,
      btRunning: bt.running,
      btStop: bt.stop,
      quiet: hid.quiet,
    };
    let silences = 0;
    let stops = 0;
    let btStops = 0;
    h.silence = () => silences++;
    h.stop = async () => stops++;
    bt.silence = () => {};
    bt.running = () => true;
    bt.stop = () => btStops++;
    hid.quiet = () => {};

    try {
      const driver = new DualSenseDriver();
      driver.stop();
      assert.equal(silences, 1, "stop() silences audio haptics");
      assert.equal(stops, 0, "stop() does not close the shared audio haptics context");
      assert.equal(btStops, 0, "stop() does not stop bt haptics");
      assert.equal(
        (driver as unknown as { dispose?: unknown }).dispose,
        undefined,
        "no dispose(): the next session reuses the page's HD-haptics context"
      );
    } finally {
      h.silence = orig.silence;
      h.stop = orig.stop;
      bt.silence = orig.btSilence;
      bt.running = orig.btRunning;
      bt.stop = orig.btStop;
      hid.quiet = orig.quiet;
    }
  });

  await check("sharedMusic() survives pagehide (bfcache); an explicit dispose() removes listeners, disconnects BGM nodes, closes AudioContext, releases singleton", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWin = g.window;
    const prevDoc = g.document;
    const prevAudio = g.Audio;
    delete g.__lcMusic;

    const winListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    let bgmCtx: MockAudioContext | null = null;

    class BgmCtx extends MockAudioContext {
      constructor() {
        super();
        bgmCtx = this;
      }
    }

    class MockHtmlAudio {
      preload = "";
      crossOrigin: string | null = null;
      paused = true;
      currentTime = 0;
      src = "";
      readonly listeners = new Map<string, Set<() => void>>();
      addEventListener(type: string, fn: () => void) {
        let s = this.listeners.get(type);
        if (!s) this.listeners.set(type, (s = new Set()));
        s.add(fn);
      }
      removeEventListener(type: string, fn: () => void) {
        this.listeners.get(type)?.delete(fn);
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      removeAttribute() {}
      load() {}
    }

    g.window = {
      AudioContext: BgmCtx,
      addEventListener(type: string, fn: () => void) {
        let s = winListeners.get(type);
        if (!s) winListeners.set(type, (s = new Set()));
        s.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        winListeners.get(type)?.delete(fn);
      },
    };
    g.document = {
      hidden: false,
      addEventListener(type: string, fn: () => void) {
        let s = docListeners.get(type);
        if (!s) docListeners.set(type, (s = new Set()));
        s.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
    };
    g.Audio = MockHtmlAudio;

    try {
      const music = sharedMusic();
      music.unlock();
      music.subscribe(() => {});
      assert.ok(bgmCtx, "BGM AudioContext created");
      const ctx = bgmCtx as MockAudioContext;
      assert.equal(docListeners.get("visibilitychange")?.size, 1, "visibilitychange listener registered");
      assert.ok(liveConnectedNodes(ctx).length >= 17, "deck + master BGM nodes connected");

      // Leaving the page (possibly into the back-forward cache) does not tear the player down: a restored page keeps
      // the one player and its now-playing subscribers
      assert.equal(winListeners.get("pagehide")?.size ?? 0, 0, "no pagehide listener registered");
      for (const fn of [...(winListeners.get("pagehide") ?? [])]) fn();
      assert.equal(sharedMusic(), music, "sharedMusic() still returns the same player after pagehide");
      assert.equal(g.__lcMusic, music);
      assert.equal(ctx.closedCount, 0, "BGM AudioContext left open");

      // An explicit dispose() still cleans up everything
      music.dispose();
      assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 0, "visibilitychange listener removed");
      assert.equal(liveConnectedNodes(ctx).length, 0, `all BGM nodes disconnected (remaining: ${liveConnectedNodes(ctx).length})`);
      assert.equal(ctx.closedCount, 1, "BGM AudioContext closed");
      assert.equal(g.__lcMusic, undefined, "sharedMusic singleton reference released");

      // Idempotent second dispose
      music.dispose();
      assert.equal(ctx.closedCount, 1, "second dispose() does not close again");
      // Subsequent sharedMusic() returns a fresh instance
      const next = sharedMusic();
      assert.notEqual(next, music, "sharedMusic() creates a fresh instance after dispose");
      next.dispose();
    } finally {
      delete g.__lcMusic;
      g.window = prevWin;
      g.document = prevDoc;
      g.Audio = prevAudio;
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
