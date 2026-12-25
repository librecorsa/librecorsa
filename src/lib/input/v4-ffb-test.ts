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
import { FFB_SHAPE_KEYS, type FfbShapeSettings } from "./ffb-shaper";
import { V4FfbFeed, V4_FFB_FADE_S, V4_FFB_STALE_MS, V4_FFB_TO_WHEEL, v4FfbEffectsOf, v4FfbFade, v4FfbWanted, type FfbRing, type V4FfbFrame } from "./v4-ffb";
import { WheelFfbClient } from "./wheel-ffb";
import { WorkerFfb } from "../sim/runtime/worker-ffb";
import type { FfbCommand, SimEvent } from "../sim/runtime/sim-protocol";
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
  check("5. no collision protection from the shadow's barrier, no downforce compensation (V4 publishes no front downforce)", guard && df);
  const lastA = a.out.at(-1) as { k: number; a: number };
  check("5. V4 on asphalt, ABS lamp on: no kerb buzz, the ABS effect", lastA.k === 0 && lastA.a === 0.4, JSON.stringify(lastA));
  const c = run(clean, "kerb");
  const lastC = c.out.at(-1) as { k: number };
  check("5. V4's front wheels on a kerb over a shadow on the asphalt: the kerb buzz", lastC.k === 0.5, JSON.stringify(lastC));
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 force feedback checks passed.`);
process.exit(failures ? 1 : 0);
