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
 */
import { DEFAULT_WHEEL_SETTINGS, type WheelSettings } from "./device-input";
import { FFB_SHAPE_KEYS, type FfbShapeSettings } from "./ffb-shaper";
import { V4FfbFeed, V4_FFB_STALE_MS, V4_FFB_TO_WHEEL, v4FfbWanted, type FfbRing } from "./v4-ffb";
import { WheelFfbClient } from "./wheel-ffb";
import { WorkerFfb } from "../sim/runtime/worker-ffb";
import type { FfbCommand, SimEvent } from "../sim/runtime/sim-protocol";
import type { CarTelemetry } from "@/types/f1";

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
  const frame = feed.frame(152);
  q.push(0.9);
  feed.drain(ring, 2010);
  check("1. the worker's frame is a copy (a later drain leaves it)", frame.samples.length === 1 && frame.samples[0] === Math.fround(0.2) && frame.torque === Math.fround(0.2) && frame.speedKmh === 152 && feed.samples[0] === -Math.fround(0.9), JSON.stringify(frame));
  check("1. a speed that is not a number goes as 0", feed.frame(NaN).speedKmh === 0);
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
  const v4 = { samples: [-0.1, -0.2], torque: -0.15, speedKmh: 120 };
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
  const v4 = { samples: [-0.4, -0.4, -0.4, -0.4, -0.4, -0.4, -0.4], torque: -0.4, speedKmh: 150 };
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

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 force feedback checks passed.`);
process.exit(failures ? 1 : 0);
