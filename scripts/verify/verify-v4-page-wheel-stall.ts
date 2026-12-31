/**
 * The wheel when the page plays V4's car itself (practice, online and AI races: drive-session.ts `beforeStep`, then
 * `update`): the worker holds a WebHID wheel and gets each frame's force, and a page that stalls lets go of it.
 *
 *   node scripts/verify/run-verify.mjs v4-page-wheel-stall
 *
 * The frames are the page's own calls, to a Logitech G29 that records its constant-force commands (the rig of
 * verify-page-car-ffb, which proves this force the same as the worker's own stepping gave).
 */
import assert from "node:assert/strict";
import { DEFAULT_WHEEL_SETTINGS, type WheelSettings } from "../../src/lib/input/device-input";
import { v4FfbEffectsOf, type V4FfbFrame } from "../../src/lib/input/v4-ffb";
import { WebHidFfb, type FfbDeps, type HidApiLike, type HidDeviceLike } from "../../src/lib/input/webhid-ffb";
import { HID_WATCHDOG_MS, linkHidSink, WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import type { SimEvent } from "../../src/lib/sim/runtime/sim-protocol";
import { WorkerFfb } from "../../src/lib/sim/runtime/worker-ffb";
import type { PacedTimer } from "../../src/lib/sim/runtime/worker-pacer";
import type { CarTelemetry } from "../../src/types/f1";

const VEHICLE = "f12026-car";
const FRAME_MS = 16;

/** One clock for the 500 Hz player's timers, stepped by hand */
function makeClock() {
  let nowMs = 1000;
  let nextId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();
  let paced: { due: number; fn: () => void } | null = null;
  const settle = async () => {
    for (let i = 0; i < 128; i++) await Promise.resolve();
  };
  const deps: FfbDeps = {
    now: () => nowMs,
    setTimer: (fn, ms) => {
      timers.set(nextId, { due: nowMs + Math.max(0, ms), fn });
      return nextId++;
    },
    clearTimer: (h) => void timers.delete(h as number),
    sleep: async () => {},
  };
  const pacedTimer: PacedTimer = {
    at: (due, fn) => void (paced = { due, fn }),
    after: (ms, fn) => void (paced = { due: nowMs + ms, fn }),
    cancel: () => void (paced = null),
    get pending() {
      return paced !== null;
    },
  };
  const advance = async (ms: number) => {
    const target = nowMs + ms;
    for (;;) {
      let due = paced && paced.due <= target ? paced.due : Infinity;
      let id: number | null = null;
      for (const [i, t] of timers) if (t.due <= target && t.due < due) [due, id] = [t.due, i];
      if (due === Infinity) break;
      nowMs = Math.max(nowMs, due);
      const fn = id === null ? paced!.fn : timers.get(id)!.fn;
      if (id === null) paced = null;
      else timers.delete(id);
      fn();
      await settle();
    }
    nowMs = target;
  };
  return { now: () => nowMs, deps, pacedTimer, advance, settle };
}

/** A G29 as WebHID sees it: `forces` are its constant-force commands, −127..127 (0: the force off) */
function g29(forces: number[]): HidDeviceLike {
  const item = (usage: number, size: number, count: number, max: number) => ({
    isRange: false,
    isArray: false,
    isAbsolute: true,
    isConstant: false,
    usages: [usage],
    reportSize: size,
    reportCount: count,
    logicalMinimum: 0,
    logicalMaximum: max,
  });
  const dev = {
    opened: false,
    vendorId: 0x046d,
    productId: 0xc24f,
    productName: "G29 Driving Force Racing Wheel",
    collections: [
      {
        usagePage: 1,
        usage: 4,
        children: [],
        inputReports: [{ reportId: 0, items: [item(0x00010030, 16, 1, 65535)] }],
        outputReports: [{ reportId: 0, items: [item(0xff000001, 8, 7, 255)] }],
        featureReports: [],
      },
    ],
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
    },
    async sendReport(_id: number, data: Uint8Array) {
      if (data[0] === 0x11 && data[1] === 0x08) forces.push(data[2] - 0x80);
      else if (data[0] === 0x13) forces.push(0);
    },
    async sendFeatureReport() {},
    async receiveFeatureReport() {
      return new DataView(new ArrayBuffer(8));
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return dev as unknown as HidDeviceLike;
}

const hidApi = (dev: HidDeviceLike): HidApiLike => ({
  requestDevice: async () => [dev],
  getDevices: async () => [dev],
  addEventListener() {},
  removeEventListener() {},
});

/** V4's drawn car in a corner, `i` frames in */
function v4Car(i: number): CarTelemetry {
  const torque = 0.3 + 0.2 * Math.sin(i / 3);
  return {
    speedKmh: 160,
    rpm: 9000,
    gear: 4,
    throttle: 0.7,
    brake: 0,
    lateralG: 1.4,
    longitudinalG: 0.1,
    ffbTorqueNorm: torque,
    ffbSubframeSamples: Array.from({ length: 8 }, (_, k) => torque + k * 0.004),
    wheelLoadsN: [3000, 4200, 3300, 4500],
  } as unknown as CarTelemetry;
}

const frameOf = (t: CarTelemetry): V4FfbFrame => ({
  samples: t.ffbSubframeSamples!.slice(),
  torque: t.ffbTorqueNorm!,
  speedKmh: t.speedKmh,
  effects: v4FfbEffectsOf(t),
});

/** A page's client with its wheel handed to a worker, and that worker */
async function rig() {
  const clock = makeClock();
  const forces: number[] = [];
  const pageHid = new WebHidFfb(hidApi(g29([])), clock.deps);
  const client = new WheelFfbClient();
  const unlink = linkHidSink(client, pageHid);
  await pageHid.connect();
  const listeners = new Set<(e: SimEvent) => void>();
  const worker = new WorkerFfb(
    (e) => {
      for (const l of listeners) l(e);
    },
    null,
    { hid: hidApi(g29(forces)), timer: clock.pacedTimer, hidDeps: clock.deps, now: clock.now }
  );
  client.attachWorker({
    post: (command) => {
      if (command.type === "ffb") worker.handle(command);
    },
    listen: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });
  await clock.settle();
  assert.equal(worker.hidActive, true);
  forces.length = 0;
  const cfg: WheelSettings = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: true };
  /** A frame the page plays itself, as drive-session.ts sends it */
  const pageFrame = async (i: number) => {
    const car = v4Car(i);
    client.beforeStep(cfg, [], clock.now(), true, VEHICLE, frameOf(car));
    client.update(car, cfg, [], clock.now(), true, VEHICLE, false);
    await clock.advance(FRAME_MS);
  };
  const done = async () => {
    client.attachWorker(null);
    unlink();
    await pageHid.dispose();
    worker.dispose();
  };
  return { clock, forces, pageFrame, done };
}

async function main(): Promise<void> {
  let failed = false;
  try {
    const page = await rig();
    for (let i = 0; i < 60; i++) await page.pageFrame(i);
    assert.ok(page.forces.slice(-20).some((f) => Math.abs(f) > 20), "driving: the wheel has its force");
    console.log("PASS  driving: the wheel has its force");
    // Nothing from the page from here on: its clock runs, its frames do not come
    const before = page.forces.length;
    await page.clock.advance(HID_WATCHDOG_MS + FRAME_MS);
    assert.equal(page.forces[page.forces.length - 1], 0, `after ${HID_WATCHDOG_MS + FRAME_MS} ms: ${page.forces.slice(before).slice(-4).join()}`);
    console.log(`PASS  the page stalls: the wheel is let go within ${HID_WATCHDOG_MS + FRAME_MS} ms`);
    const stalled = page.forces.length;
    await page.clock.advance(2000);
    assert.deepEqual(page.forces.slice(stalled).filter((f) => f !== 0), [], "and stays let go");
    console.log("PASS  and stays let go");
    for (let i = 0; i < 60; i++) await page.pageFrame(i);
    assert.ok(page.forces.slice(stalled).some((f) => Math.abs(f) > 20), "the page back: the force back");
    console.log("PASS  the page back: the force back");
    await page.done();
  } catch (err) {
    failed = true;
    console.log(`FAIL  ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!failed) console.log("\nA stalled page lets go of the wheel.");
  process.exit(failed ? 1 : 0);
}
void main();
