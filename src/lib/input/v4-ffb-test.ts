/**
 * The wheel's force from the car V4 drives (npx tsx src/lib/input/v4-ffb-test.ts):
 *
 *  1. `V4FfbFeed`: the ring's samples in the wheel's sign (V4 publishes the opposite, v4-ffb-ab-test.ts), clamped, a
 *     bad one zero; their mean; the torque held while samples are late, zero once none came for 50 ms; reset; the
 *     worker's frame a copy; no allocation a frame
 *  2. `?v4ffb=`: on unless 0 / off / ts / false
 *  3. The page's frame to the worker carries V4's frame only when given one (`prepareStep`, `beforeStep`)
 *  4. The worker (`WorkerFfb`, the lockstep path): a frame with V4's torque shapes it, not the stepped car's; its
 *     samples once (the frame's first step), then their mean; a frame without it is the car's again; a stop zeroes
 *     the wheel and holds it at zero until the page drives again, V4 or not
 *  5. The effects under V4 follow V4, not the stepped car (a shadow under V4 that leaves its line and parks): the same
 *     V4 frame over a clean shadow and over one parked against a barrier on the grass, sliding, gives the same force,
 *     kerb and ABS effects and collision protection, step for step; V4 on a kerb buzzes over a shadow on the asphalt
 */
import { DEFAULT_WHEEL_SETTINGS, type WheelSettings } from "./device-input";
import { FFB_SHAPE_KEYS, FfbShaper, KERB_BUZZ_HZ, type FfbShapeSettings } from "./ffb-shaper";
import { V4FfbFeed, V4_FFB_FADE_S, V4_FFB_STALE_MS, V4_FFB_TO_WHEEL, v4FfbEffectsOf, v4FfbFade, v4FfbWanted, type FfbRing, type V4FfbFrame } from "./v4-ffb";
import { WheelFfbClient } from "./wheel-ffb";
import { WorkerFfb } from "../sim/runtime/worker-ffb";
import { createRemoteCar } from "../sim/runtime/remote-car";
import type { FfbCommand, SimCommand, SimEvent } from "../sim/runtime/sim-protocol";
import type { SimulatorCar } from "../sim/simulator-car";
import { AERO_MODE, HudFrame, HudFrameView, SimSharedBufferView } from "../sim/transport/abi";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4VisualBridge } from "../v4-visual-bridge";
import type { CarTelemetry, SurfaceType } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

/** A ring holding `queue`'s samples, drained as the shared buffer's is */
function ringOf(queue: number[]): FfbRing {
  return {
    ffbDrain(out: Float32Array): number {
      const n = Math.min(out.length, queue.length);
      for (let k = 0; k < n; k++) out[k] = queue[k];
      queue.splice(0, n);
      return n;
    },
  };
}

/** V4's drawn telemetry as the page has it: a straight at `speedKmh`, the front wheels on `surface`, ABS on */
function telOf(speedKmh: number, surface: SurfaceType = "asphalt"): CarTelemetry {
  return {
    speedKmh,
    rpm: 7000,
    gear: 4,
    throttle: 1,
    lateralG: 0,
    longitudinalG: 0,
    wheelSurfaces: [surface, surface, "asphalt", "asphalt"],
    wheelLoadsN: [4000, 4000, 4500, 4500],
    tireSlipRatio: [0.1, 0.1, 0.1, 0.1],
    wheelSlipRatios: [0.01, 0.01, 0.02, 0.02],
    wheelSlipAnglesDeg: [0.5, 0.5, 0.5, 0.5],
    f12026: { tcActive: false, absActive: true, wallContact: false },
  } as unknown as CarTelemetry;
}

// 1. The feed
{
  const q: number[] = [];
  const ring = ringOf(q);
  const feed = new V4FfbFeed();
  check("1. V4_FFB_TO_WHEEL is −1", V4_FFB_TO_WHEEL === -1);
  check("1. a new feed is stale, its torque zero", feed.stale && feed.torque === 0 && feed.samples.length === 0);
  q.push(0.25, 0.5, 2, NaN);
  const n = feed.drain(ring, 1000);
  const want = [-0.25, -0.5, -1, 0];
  check("1. the samples in the wheel's sign, clamped, a bad one zero", n === 4 && feed.samples.length === 4 && feed.samples.every((v, k) => Object.is(v, want[k]) || v === want[k]), feed.samples.join());
  check("1. their mean the torque, no longer stale", Math.abs(feed.torque - -0.4375) < 1e-12 && !feed.stale, `${feed.torque}`);
  check("1. none in the next frame: no samples, the torque held", feed.drain(ring, 1000 + V4_FFB_STALE_MS) === 0 && feed.samples.length === 0 && Math.abs(feed.torque - -0.4375) < 1e-12 && !feed.stale);
  feed.drain(ring, 1000 + V4_FFB_STALE_MS + 1);
  check(`1. none for over ${V4_FFB_STALE_MS} ms: zero, stale`, feed.torque === 0 && feed.stale);
  q.push(-0.2);
  feed.drain(ring, 2000);
  const frame = feed.frame(telOf(152, "kerb"));
  q.push(0.9);
  feed.drain(ring, 2010);
  check("1. the worker's frame is a copy (a later drain leaves it)", frame.samples.length === 1 && frame.samples[0] === Math.fround(0.2) && frame.torque === Math.fround(0.2) && frame.speedKmh === 152 && feed.samples[0] === -Math.fround(0.9), JSON.stringify(frame));
  check("1. a speed that is not a number goes as 0", feed.frame(telOf(NaN)).speedKmh === 0);
  const src = telOf(152, "kerb");
  const fx = v4FfbEffectsOf(src);
  src.wheelSurfaces[0] = "grass";
  check("1. the effects: V4's readings and lamps, copied", fx.wheelSurfaces?.[0] === "kerb" && fx.rpm === 7000 && fx.gear === 4 && fx.absActive && !fx.tcActive && !fx.wallContact && fx.wheelLoadsN?.length === 4);
  feed.reset();
  check("1. reset: no samples, zero, stale", feed.samples.length === 0 && feed.torque === 0 && feed.stale);
  check("1. no ring (no V4 session): nothing, stale", feed.drain(null, 3000) === 0 && feed.stale && feed.torque === 0);
  // No allocation a frame: eight samples a frame (60 fps at 500 Hz), 20,000 frames
  const g = globalThis as { gc?: () => void };
  const eight = { ffbDrain: (out: Float32Array) => (out.fill(0.3, 0, 8), 8) };
  // (warmed up first: the first tens of thousands of calls compile it)
  for (let i = 0; i < 60_000; i++) feed.drain(eight, 4000 + i);
  g.gc?.();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 20_000; i++) feed.drain(eight, 70_000 + i);
  const perFrame = (process.memoryUsage().heapUsed - before) / 20_000;
  check("1. no allocation a frame (eight samples)", perFrame < 2, `${perFrame.toFixed(2)} B/frame${g.gc ? "" : " (run with --expose-gc for a clean figure)"}`);
}

// 1b. After a reset (a respawn) V4's force fades in over 0.3 s of V4's samples, at any frame rate
{
  const fade = (perFrame: number): number[] => {
    const feed = new V4FfbFeed();
    feed.reset();
    const got: number[] = [];
    const ring = { ffbDrain: (out: Float32Array) => (out.fill(-0.5, 0, perFrame), perFrame) };
    for (let i = 0; got.length < 200; i++) {
      feed.drain(ring, 1000 + i * 16);
      got.push(...feed.samples);
    }
    return got.slice(0, 200);
  };
  const at60 = fade(8);
  const at144 = fade(3);
  const new0 = new V4FfbFeed();
  new0.drain({ ffbDrain: (out: Float32Array) => ((out[0] = -0.5), 1) }, 1000);
  check("1b. a new feed: no fade (nothing played before to fade from)", new0.samples[0] === 0.5, String(new0.samples[0]));
  check("1b. the first sample after a reset is a small share of the force", at60[0] > 0 && at60[0] < 0.01, String(at60[0]));
  check("1b. it rises without a step back", at60.every((v, k) => k === 0 || v >= at60[k - 1] - 1e-15));
  const half = Math.round(V4_FFB_FADE_S / 2 / 0.002) - 1;
  check("1b. half way (0.15 s): half the force (smoothstep)", Math.abs(at60[half] - 0.25) < 1e-9, String(at60[half]));
  check("1b. full force from 0.3 s on (the 150th sample)", Math.abs(at60[149] - 0.5) < 1e-12 && at60.slice(150).every((v) => v === 0.5), `${at60[148]} ${at60[149]}`);
  check("1b. the same at 144 fps as at 60 (counted in samples)", at60.every((v, k) => v === at144[k]));
  check("1b. the fade's share: 0 at the reset, 1 from 0.3 s", v4FfbFade(0) === 0 && v4FfbFade(0.3) === 1 && v4FfbFade(1) === 1 && v4FfbFade(NaN) === 0);
}

// 2. The URL switch
check(
  "2. ?v4ffb=: on by default, off for 0 / off / ts / false",
  v4FfbWanted("") && v4FfbWanted("?sim=v4") && v4FfbWanted("?sim=v4&v4ffb=1") && v4FfbWanted(null) && ["0", "off", "TS", "false"].every((v) => !v4FfbWanted(`?sim=v4&v4ffb=${v}`))
);

// 3. The page's frame to the worker
{
  const posted: FfbCommand[] = [];
  const client = new WheelFfbClient();
  client.attachWorker({ post: (c) => posted.push(c as FfbCommand), listen: () => () => undefined, sharedMemory: null });
  const wheel: WheelSettings = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true };
  const v4: V4FfbFrame = { samples: [-0.1, -0.2], torque: -0.15, speedKmh: 120, effects: v4FfbEffectsOf(telOf(120)) };
  const inline = client.prepareStep(wheel, [], 1000, true, "amg-gt3", v4);
  const plain = client.prepareStep(wheel, [], 1016, true, "amg-gt3");
  check("3. prepareStep: V4's frame inline when given, none otherwise", inline?.v4 === v4 && plain !== null && !("v4" in plain));
  posted.length = 0;
  client.beforeStep(wheel, [], 1032, true, "amg-gt3", v4);
  client.beforeStep(wheel, [], 1048, true, "amg-gt3");
  const frames = posted.filter((c) => c.op === "frame") as Extract<FfbCommand, { op: "frame" }>[];
  check("3. beforeStep: the frame message carries it likewise", frames.length === 2 && frames[0].v4 === v4 && frames[1].v4 === undefined);
  client.dispose();
}

// 4. The worker
{
  const out: { f: number; s?: number[] }[] = [];
  const worker = new WorkerFfb((e: SimEvent) => {
    if (e.type === "ffb" && "out" in e) out.push(e.out as { f: number; s?: number[] });
  }, null);
  const wheel = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, ffbGain: 1, ffbDamping: 0, ffbFilterS: 0, ffbDownforceComp: 0 };
  const settings = Object.fromEntries(FFB_SHAPE_KEYS.map((k) => [k, wheel[k as keyof typeof wheel]])) as FfbShapeSettings;
  worker.handle({ type: "ffb", op: "config", settings, vehicle: "amg-gt3", carLockDeg: 360, drive: true });
  // The stepped (TS) car pulls one way, V4 the other
  const tsTel = { speedKmh: 150, rpm: 7000, gear: 4, lateralG: 1, longitudinalG: 0, ffbTorqueNorm: 0.5, ffbSubframeSamples: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], wheelLoadsN: [4000, 4000, 4000, 4000], frontDownforceN: 1000 } as unknown as CarTelemetry;
  const v4: V4FfbFrame = { samples: [-0.4, -0.4, -0.4, -0.4, -0.4, -0.4, -0.4], torque: -0.4, speedKmh: 150, effects: v4FfbEffectsOf(telOf(150)) };
  worker.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4 });
  worker.afterStep(tsTel, 1 / 60, true, true);
  const first = out.at(-1);
  check("4. a frame with V4's torque: the force is V4's (its seven samples, its sign), not the stepped car's", !!first && first.s?.length === 7 && first.s.every((v) => v < 0) && first.f < 0, JSON.stringify(first));
  worker.afterStep(tsTel, 0.002, true, false);
  const later = out.at(-1);
  check("4. a step after the frame's first (the page late): no samples again, V4's torque held", !!later && later !== first && later.s === undefined && later.f < 0, JSON.stringify(later));
  worker.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60 });
  worker.afterStep(tsTel, 1 / 60, true, true);
  const own = out.at(-1);
  check("4. a frame without it: the stepped car's force again", !!own && own.s?.length === 8 && own.s.every((v) => v > 0) && own.f > 0, JSON.stringify(own));
  worker.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4 });
  worker.handle({ type: "ffb", op: "stop" });
  const stopped = out.at(-1);
  check("4. a stop: zero at once", !!stopped && stopped.f === 0 && stopped.s === undefined, JSON.stringify(stopped));
  const n = out.length;
  worker.afterStep(tsTel, 1 / 60, true, true);
  check("4. and zero after it while V4's frames say nothing new", out.length > n && out.slice(n).every((p) => p.f === 0), JSON.stringify(out.slice(n)));
  worker.handle({ type: "ffb", op: "frame", active: false, rimDeg: null, dtS: 1 / 60, v4 });
  worker.afterStep(tsTel, 1 / 60, true, true);
  check("4. a frame not driving: zero, V4's or not", out.at(-1)?.f === 0);
}

// 5. The effects under V4: V4's, never the shadow's
{
  const wheel = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, ffbGain: 1, ffbDamping: 0, ffbFilterS: 0, ffbDownforceComp: 1, ffbCollisionGuard: true, ffbKerb: 0.5, ffbAbs: 0.4 };
  const settings = Object.fromEntries(FFB_SHAPE_KEYS.map((k) => [k, wheel[k as keyof typeof wheel]])) as FfbShapeSettings;
  /** Every packet a worker sends over `steps` 60 fps frames of V4 at 200 km/h (front wheels on `v4Surface`) over `shadow` */
  const run = (shadowOf: (k: number) => CarTelemetry, v4Surface: SurfaceType) => {
    const out: unknown[] = [];
    const meters: unknown[] = [];
    const worker = new WorkerFfb((e: SimEvent) => {
      if (e.type === "ffb" && "out" in e) out.push(e.out);
    }, null);
    worker.handle({ type: "ffb", op: "config", settings, vehicle: "amg-gt3", carLockDeg: 360, drive: true });
    for (let k = 0; k < 120; k++) {
      const torque = -0.3 - 0.1 * Math.sin(k / 7);
      worker.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: { samples: [torque, torque, torque, torque, torque, torque, torque, torque], torque, speedKmh: 200, effects: v4FfbEffectsOf(telOf(200, v4Surface)) } });
      worker.afterStep(shadowOf(k), 1 / 60, true, true);
      meters.push(worker.takeMeter());
    }
    return { out, meters };
  };
  const clean = (): CarTelemetry => ({ ...telOf(200), ffbTorqueNorm: 0.2, ffbSubframeSamples: [0.2, 0.2, 0.2, 0.2], frontDownforceN: 1800 }) as unknown as CarTelemetry;
  // Parked against a barrier on the grass: stopped, its wheels locked and sliding, a crash's g, a new impact each frame
  const parked = (k: number): CarTelemetry =>
    ({
      ...telOf(0, "grass"),
      wheelSurfaces: ["grass", "grass", "gravel", "gravel"],
      wheelLoadsN: [100, 100, 9000, 9000],
      lateralG: 9,
      longitudinalG: -12,
      tireSlipRatio: [3, 3, 3, 3],
      wheelSlipRatios: [-1, -1, -1, -1],
      wheelSlipAnglesDeg: [40, 40, 40, 40],
      rpm: 0,
      gear: 1,
      throttle: 0,
      ffbTorqueNorm: 0.9,
      ffbSubframeSamples: [0.9, 0.9],
      frontDownforceN: 0,
      wheelKerbHit: [1, 1, 1, 1],
      kerbHitHz: [60, 60],
      f12026: { tcActive: true, absActive: false, wallContact: true, wallImpact: { atMs: 1000 + k, speedMs: 30 } },
    }) as unknown as CarTelemetry;
  const a = run(clean, "asphalt");
  const b = run(parked, "asphalt");
  const same = JSON.stringify(a.out) === JSON.stringify(b.out);
  const firstDiff = a.out.findIndex((p, k) => JSON.stringify(p) !== JSON.stringify(b.out[k]));
  check("5. a parked shadow (barrier, grass, sliding, crash g, kerb hits) shapes nothing: the same packets as a clean one", same && a.out.length === 120, same ? `${a.out.length} packets` : `first differs at ${firstDiff}: ${JSON.stringify(a.out[firstDiff])} vs ${JSON.stringify(b.out[firstDiff])}`);
  check("5. and the same meter (force, downforce compensation, collision protection)", JSON.stringify(a.meters) === JSON.stringify(b.meters));
  const guard = (b.meters as { collisionGuard: number }[]).every((m) => m.collisionGuard === 0);
  const df = (b.meters as { downforceMult: number }[]).every((m) => m.downforceMult === 1);
  check("5. no collision protection from the shadow's barrier, neutral downforce compensation when V4 frame omits frontDownforceN", guard && df);
  const lastA = a.out.at(-1) as { k: number; a: number };
  check("5. V4 on asphalt, ABS lamp on: no kerb buzz, the ABS effect", lastA.k === 0 && lastA.a === 0.4, JSON.stringify(lastA));
  const c = run(clean, "kerb");
  const lastC = c.out.at(-1) as { k: number };
  check("5. V4's front wheels on a kerb without physical wheelKerbHit: surface fallback buzz", lastC.k === 0.5, JSON.stringify(lastC));
}

// 6. High 4 end-to-end: HudFrame (SAB) -> SabHudRuntime -> V4VisualBridge -> V4FfbFeed -> WorkerFfb & WheelFfbClient
{
  const sab = SimSharedBufferView.create(false);
  const hudView = new HudFrameView(sab.buffer, sab.hudOffset(0));
  const HF = HudFrame.f;
  const shadowTel = {
    ...telOf(200, "grass"),
    frontDownforceN: 6000,
    rearDownforceN: 6000,
    downforceN: 12000,
    downforceKgf: 1223,
    dragN: 3000,
    wheelLoadsN: [9000, 9000, 9000, 9000],
    wheelKerbHit: [1, 1, 1, 1],
    kerbHitHz: [65, 65],
    ffbTorqueNorm: 0.8,
    ffbSubframeSamples: [0.8, 0.8, 0.8, 0.8],
    f12026: { tcActive: true, absActive: true, wallContact: true, wallImpact: { atMs: 1234, speedMs: 25 } },
  } as unknown as CarTelemetry;
  const hudRt = new SabHudRuntime(sab, shadowTel, { scheduler: null });
  const bridge = new V4VisualBridge();
  const base = { telemetry: shadowTel, maxSteerAngleRad: 0.4 };

  const publishHud = (tick: number, dfFront: number, kerbHit: [number, number, number, number], kerbHz: [number, number]) => {
    const slot = sab.backSlot("hud");
    hudView.at(sab.hudOffset(slot));
    hudView.set(HF.tick_seq, tick);
    hudView.set(HF.sim_time_s, tick / 60);
    hudView.set(HF.speed_kmh, 210);
    hudView.set(HF.rpm, 7800);
    hudView.set(HF.gear, 5);
    hudView.set(HF.throttle, 0.9);
    hudView.set(HF.ffb_norm, 0.5); // V4 +0.5 -> wheel -0.5
    hudView.set(HF.downforce_n, dfFront, 0);
    hudView.set(HF.downforce_n, dfFront * 1.2, 1);
    for (let c = 0; c < 4; c++) {
      hudView.set(HF.normal_load_n, c < 2 ? 4000 : 4500, c);
      hudView.set(HF.wheel_kerb_hit, kerbHit[c], c);
    }
    hudView.set(HF.kerb_hit_hz, kerbHz[0], 0);
    hudView.set(HF.kerb_hit_hz, kerbHz[1], 1);
    sab.publish("hud", slot);
    hudRt.poll();
    bridge.update(
      {
        vel: new Float32Array([0, 0, 210 / 3.6]),
        steerAngle: 0,
        speedKmh: 210,
        rpm: 7800,
        throttle: 0.9,
        brake: 0,
        gear: 5,
        activeAeroMode: AERO_MODE.Z_MODE,
        wheelSpinRad: new Float32Array([0, 0, 0, 0]),
        wheelHubY: new Float32Array([0.34, 0.34, 0.34, 0.34]),
        brakeDiscTempC: new Float32Array([400, 400, 350, 350]),
        surfaceCodes: new Uint8Array([1, 0, 1, 0]), // FL/RL on kerb
        wheelSlipNorm: new Float32Array([0.2, 0.2, 0.2, 0.2]),
      },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      base,
      null,
      1 / 60,
      hudRt.getSnapshot(),
      hudRt.raw
    );
    return bridge.telemetry!;
  };

  // Drain V4 FFB ring (+0.5 in V4 sign -> -0.5 in wheel sign)
  const q = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
  const feed = new V4FfbFeed();
  feed.drain(ringOf(q), 1000);

  const v4Tel = publishHud(1, 3000, [0.6, 0, 0.4, 0], [28, 0]);
  v4Tel.ffbSubframeSamples = feed.samples;
  v4Tel.ffbTorqueNorm = feed.torque;

  // Frame copies frontDownforceN, wheelKerbHit, kerbHitHz (mutating source afterwards does not mutate frame)
  const v4Frame = feed.frame(v4Tel);
  publishHud(2, 500, [0, 0, 0, 0], [0, 0]);
  check(
    "6. V4FfbFrame carries copied frontDownforceN, wheelKerbHit, kerbHitHz",
    v4Frame.effects.frontDownforceN === 3000 &&
      v4Frame.effects.wheelKerbHit?.[0] === Math.fround(0.6) &&
      v4Frame.effects.kerbHitHz?.[0] === 28,
    JSON.stringify(v4Frame.effects)
  );

  // WorkerFfb: DownforceCompensator actively scales torque (preserving sign!) and physical kerb hit scales amplitude
  const wheelComp: WheelSettings = {
    ...DEFAULT_WHEEL_SETTINGS,
    ffbEnabled: true,
    ffbGain: 1,
    ffbMinForce: 0,
    ffbCurve: 1,
    ffbDamping: 0,
    ffbFilterS: 0,
    ffbDownforceComp: 1,
    ffbCollisionGuard: true,
    ffbKerb: 0.5,
    ffbAbs: 0,
    ffbSlip: 0,
    ffbShift: 0,
  };
  const settingsComp = Object.fromEntries(FFB_SHAPE_KEYS.map((k) => [k, wheelComp[k]])) as FfbShapeSettings;
  const outComp: { f: number; k: number; s?: number[] }[] = [];
  const workerComp = new WorkerFfb((e: SimEvent) => {
    if (e.type === "ffb" && "out" in e) outComp.push(e.out as { f: number; k: number; s?: number[] });
  }, null);
  workerComp.handle({ type: "ffb", op: "config", settings: settingsComp, vehicle: "amg-gt3", carLockDeg: 360, drive: true });
  // Prime & run over 30 frames with V4 frontDownforceN = 3000 N on 8000 N front axle (static 5000 N -> mult = 0.625)
  for (let i = 0; i < 30; i++) {
    workerComp.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: v4Frame });
    workerComp.afterStep(shadowTel, 1 / 60, true, true);
  }
  const meterComp = workerComp.takeMeter();
  const pktComp = outComp.at(-1)!;
  check(
    "6. WorkerFfb DownforceCompensator active on V4 frame (mult = 5000/8000 = 0.625), sign preserved (-0.3125), no shadow collision guard",
    !!meterComp &&
      Math.abs(meterComp.downforceMult - 0.625) < 1e-6 &&
      Math.abs(pktComp.f - -0.3125) < 1e-3 &&
      meterComp.collisionGuard === 0,
    JSON.stringify({ meterComp, pktComp })
  );
  check(
    "6. WorkerFfb physical kerb hit amplitude scales with front wheelKerbHit (0.5 * 0.6 = 0.3, not flat 0.5)",
    Math.abs(pktComp.k - 0.3) < 1e-6,
    JSON.stringify(pktComp)
  );

  // Flat painted kerb (wheelSurfaces = "kerb", wheelKerbHit = [0,0,0,0]): k === 0 (matching TS physics, no stale hit)
  const flatTel = publishHud(3, 3000, [0, 0, 0, 0], [0, 0]);
  const flatFrame = feed.frame(flatTel);
  workerComp.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: flatFrame });
  workerComp.afterStep(shadowTel, 1 / 60, true, true);
  check("6. flat kerb (wheelKerbHit=[0,0,0,0]): kerb buzz is 0 (no stale hit or shadow leak)", outComp.at(-1)?.k === 0, JSON.stringify(outComp.at(-1)));

  // DownforceCompensator disabled (ffbDownforceComp = 0): full uncompensated torque (-0.5)
  const settingsNoComp: FfbShapeSettings = { ...settingsComp, ffbDownforceComp: 0 };
  const outNoComp: { f: number; k: number }[] = [];
  const workerNoComp = new WorkerFfb((e: SimEvent) => {
    if (e.type === "ffb" && "out" in e) outNoComp.push(e.out as { f: number; k: number });
  }, null);
  workerNoComp.handle({ type: "ffb", op: "config", settings: settingsNoComp, vehicle: "amg-gt3", carLockDeg: 360, drive: true });
  workerNoComp.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: v4Frame });
  workerNoComp.afterStep(shadowTel, 1 / 60, true, true);
  const meterNoComp = workerNoComp.takeMeter();
  check(
    "6. ffbDownforceComp = 0: mult = 1, full torque -0.5",
    meterNoComp?.downforceMult === 1 && Math.abs((outNoComp.at(-1)?.f ?? 0) - -0.5) < 1e-3,
    JSON.stringify({ meterNoComp, pkt: outNoComp.at(-1) })
  );

  // Direct shaper check on V4 telemetry from SabHudRuntime -> V4VisualBridge: kerbHz tracks physical frequency (clamped 12..70 Hz)
  const shaper = new FfbShaper();
  const ridged28 = publishHud(4, 3000, [0.6, 0, 0.3, 0], [28, 0]);
  ridged28.ffbTorqueNorm = feed.torque;
  ridged28.ffbSubframeSamples = feed.samples;
  const frame28 = feed.frame(ridged28);
  const shaped28 = shaper.shape({ telemetry: ridged28, wheel: settingsComp, dtS: 1 / 60, rimDeg: null, carLockDeg: 360, hwDamper: false });

  // Page-side WheelFfbClient shaping path (no worker driving): same DownforceCompensator + physical kerbHz
  const pageClient = new WheelFfbClient();
  let lastPageKerbHz = 0;
  const origHidPlay = (pageClient as unknown as { hidPlay: (...args: unknown[]) => void }).hidPlay.bind(pageClient);
  (pageClient as unknown as { hidPlay: (...args: unknown[]) => void }).hidPlay = (...args: unknown[]) => {
    lastPageKerbHz = args[4] as number;
    origHidPlay(...args);
  };
  pageClient.hidSink = () => {};
  pageClient.update(ridged28, { ...wheelComp, hidFfb: true }, [], 1000, true, "amg-gt3", false);
  check(
    "6. Page-side WheelFfbClient receives V4 downforceMult (~0.625) and physical kerbHz (28 Hz)",
    Math.abs((pageClient.meter.downforceMult ?? 1) - 0.625) < 1e-6 && lastPageKerbHz === 28,
    JSON.stringify({ downforceMult: pageClient.meter.downforceMult, lastPageKerbHz })
  );
  pageClient.dispose();

  const ridged54 = publishHud(5, 3000, [0.8, 0.2, 0.3, 0], [10, 54]);
  ridged54.ffbTorqueNorm = feed.torque;
  ridged54.ffbSubframeSamples = feed.samples;
  const frame54 = feed.frame(ridged54);
  const shaped54 = shaper.shape({ telemetry: ridged54, wheel: settingsComp, dtS: 1 / 60, rimDeg: null, carLockDeg: 360, hwDamper: false });
  const fallbackTel = telOf(200, "kerb");
  fallbackTel.ffbTorqueNorm = -0.5;
  const shapedFallback = shaper.shape({ telemetry: fallbackTel, wheel: settingsComp, dtS: 1 / 60, rimDeg: null, carLockDeg: 360, hwDamper: false });
  check(
    "6. FfbShaper receives live physical kerbHz (28 Hz -> 54 Hz) and preserves 40 Hz fallback when wheelKerbHit is absent",
    shaped28.kerbHz === 28 &&
      Math.abs(shaped28.kerb - 0.3) < 1e-6 &&
      shaped54.kerbHz === 54 &&
      Math.abs(shaped54.kerb - 0.4) < 1e-6 &&
      shapedFallback.kerbHz === KERB_BUZZ_HZ &&
      shapedFallback.kerb === 0.5,
    JSON.stringify({ shaped28: [shaped28.kerb, shaped28.kerbHz], shaped54: [shaped54.kerb, shaped54.kerbHz], shapedFallback: [shapedFallback.kerb, shapedFallback.kerbHz] })
  );

  // WorkerFfb WebHID shaping path: receives live physical kerbHz (28 Hz vs 54 Hz) and downforceMult
  {
    let workerHidKerbHz = 0;
    let workerHidKerb = 0;
    const wHid = new WorkerFfb(() => {}, null);
    (wHid as unknown as { hidReady: boolean }).hidReady = true;
    (wHid as unknown as { hidDriver: unknown }).hidDriver = {
      hasHardwareDamper: () => false,
      hasHardwareCondition: () => false,
      hasRevLeds: () => false,
      setForce: () => {},
      stop: () => {},
      dispose: async () => {},
    };
    const origWorkerHidPlay = (wHid as unknown as { hidPlay: (...args: unknown[]) => void }).hidPlay.bind(wHid);
    (wHid as unknown as { hidPlay: (...args: unknown[]) => void }).hidPlay = (...args: unknown[]) => {
      workerHidKerb = args[3] as number;
      workerHidKerbHz = args[4] as number;
      origWorkerHidPlay(...args);
    };
    wHid.handle({ type: "ffb", op: "config", settings: settingsComp, vehicle: "amg-gt3", carLockDeg: 360, drive: true });
    wHid.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: frame28 });
    wHid.afterStep(shadowTel, 1 / 60, true, true);
    const hz28 = workerHidKerbHz;
    const k28 = workerHidKerb;
    const m28 = wHid.takeMeter();
    wHid.handle({ type: "ffb", op: "frame", active: true, rimDeg: null, dtS: 1 / 60, v4: frame54 });
    wHid.afterStep(shadowTel, 1 / 60, true, true);
    const hz54 = workerHidKerbHz;
    const k54 = workerHidKerb;
    wHid.dispose();
    check(
      "6. WorkerFfb WebHID path receives live physical kerbHz (28 -> 54 Hz), kerb amplitude, and downforceMult",
      hz28 === 28 && Math.abs(k28 - 0.3) < 1e-6 && Math.abs((m28?.downforceMult ?? 1) - 0.625) < 1e-6 && hz54 === 54 && Math.abs(k54 - 0.4) < 1e-6,
      JSON.stringify({ hz28, k28, mult: m28?.downforceMult, hz54, k54 })
    );
  }

  // Lockstep folded / owed frames in remote-car.ts must preserve v4 (never drop to TS shadow)
  {
    const posted: SimCommand[] = [];
    let nextFfb: { active: boolean; rimDeg: number | null; dtS: number; v4?: V4FfbFrame } | null = null;
    let unanswered = 0;
    const twin = { telemetry: shadowTel, step: () => shadowTel } as unknown as SimulatorCar;
    const remote = createRemoteCar(
      twin,
      {
        post: (cmd) => posted.push(cmd),
        sendColliders: () => {},
        sharedMemory: null,
        lockstep: () => true,
        unanswered: () => unanswered,
        ffbFrame: () => nextFfb,
      },
      () => 1000
    );
    remote.placeTwin(() => {});
    remote.receive({ type: "ready", car: 0 });
    // Owed press (shiftUp: true) on an ordinary frame: enters `else if (heldFrames > 0 || owed > 0)`
    nextFfb = { active: true, rimDeg: 0, dtS: 1 / 60, v4: frame28 };
    remote.car.step(1 / 60, { throttle: 1, shiftUp: true });
    const shiftCmd = posted.at(-1) as Extract<SimCommand, { type: "inputs" }>;
    // Held frames folded together when worker is behind
    unanswered = 10;
    const f1: V4FfbFrame = { ...frame28, samples: [-0.2, -0.3], torque: -0.25 };
    const f2: V4FfbFrame = { ...frame54, samples: [-0.4, -0.5], torque: -0.45 };
    nextFfb = { active: true, rimDeg: 0, dtS: 1 / 60, v4: f1 };
    remote.car.step(1 / 60, { throttle: 1 });
    unanswered = 0;
    nextFfb = { active: true, rimDeg: 0, dtS: 1 / 60, v4: f2 };
    remote.car.step(1 / 60, { throttle: 1 });
    const foldCmd = posted.at(-1) as Extract<SimCommand, { type: "inputs" }>;
    check(
      "6. remote-car lockstep preserves V4FfbFrame across owed presses and folded frames (samples concatenated)",
      shiftCmd?.ffbFrame?.v4?.effects.frontDownforceN === 3000 &&
        shiftCmd?.ffbFrame?.v4?.effects.kerbHitHz?.[0] === 28 &&
        foldCmd?.ffbFrame?.v4?.samples.join() === "-0.2,-0.3,-0.4,-0.5" &&
        foldCmd?.ffbFrame?.v4?.torque === -0.45 &&
        foldCmd?.ffbFrame?.v4?.effects.kerbHitHz?.[1] === 54,
      JSON.stringify({ shift: shiftCmd?.ffbFrame?.v4, fold: foldCmd?.ffbFrame?.v4 })
    );
  }
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 force feedback checks passed.`);
process.exit(failures ? 1 : 0);
