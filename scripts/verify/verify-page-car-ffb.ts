/**
 * The wheel's force in a race the page steps (#669):
 *
 *   node scripts/verify/run-verify.mjs page-car-ffb
 *
 * A wheel WebHID plays belongs to the simulation worker, which writes to it for the car it steps (practice, online).
 * V4's AI field is the page's, so in an AI race the worker steps no car: the page has to have it play that car's
 * force, or the wheel gets nothing while the HUD's meter moves. The frames here are the ones `drive-session.ts` sends,
 * to a Logitech G29 that records its constant-force commands.
 */
import assert from "node:assert/strict";
import { DEFAULT_WHEEL_SETTINGS, type WheelSettings } from "../../src/lib/input/device-input";
import { v4FfbEffectsOf, type V4FfbFrame } from "../../src/lib/input/v4-ffb";
import { WebHidFfb, type FfbDeps, type HidApiLike, type HidDeviceLike } from "../../src/lib/input/webhid-ffb";
import { linkHidSink, WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import type { SimCommand, SimEvent } from "../../src/lib/sim/runtime/sim-protocol";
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
async function rig(standalone = false) {
  const clock = makeClock();
  const forces: number[] = [];
  const pageHid = new WebHidFfb(hidApi(g29([])), clock.deps);
  const client = new WheelFfbClient();
  const unlink = linkHidSink(client, pageHid);
  await pageHid.connect();
  const listeners = new Set<(e: SimEvent) => void>();
  const posted: SimCommand[] = [];
  const worker = new WorkerFfb(
    (e) => {
      for (const l of listeners) l(e);
    },
    null,
    { hid: hidApi(g29(forces)), timer: clock.pacedTimer, hidDeps: clock.deps, now: clock.now }
  );
  client.attachWorker({
    post: (command) => {
      posted.push(command);
      if (standalone) worker.handleStandalone(command);
      else worker.handle(command);
    },
    listen: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });
  await clock.settle();
  assert.equal(client.hidOnPage, false, "the worker holds the wheel");
  assert.equal(worker.hidActive, true);
  forces.length = 0;
  const cfg: WheelSettings = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: true };
  /** A frame of a car the worker steps (practice, online): the force's frame rides on its `inputs` */
  const workerFrame = async (i: number, driving = true) => {
    const car = v4Car(i);
    const frame = driving ? client.prepareStep(cfg, [], clock.now(), true, VEHICLE, frameOf(car)) : null;
    if (frame) {
      worker.handle({ type: "ffb", op: "frame", ...frame });
      // (the worker's own car is a shadow of V4's: its torque is not the one played)
      worker.afterStep({ ...v4Car(0), ffbTorqueNorm: 0, ffbSubframeSamples: [0] }, FRAME_MS / 1000, true, true);
    }
    client.update(car, cfg, [], clock.now(), driving, VEHICLE, frame !== null);
    await clock.advance(FRAME_MS);
  };
  /** A frame of a car the page steps (an AI race: V4's field); `stepped` false: held still */
  const pageFrame = async (i: number, stepped = true) => {
    const car = v4Car(i);
    client.beforeStep(cfg, [], clock.now(), standalone ? stepped : true, VEHICLE, frameOf(car));
    client.update(car, cfg, [], clock.now(), stepped, VEHICLE, standalone);
    await clock.advance(FRAME_MS);
  };
  const done = async () => {
    client.attachWorker(null);
    unlink();
    await pageHid.dispose();
    worker.dispose();
  };
  return { clock, client, forces, posted, worker, workerFrame, pageFrame, done };
}

const failures: string[] = [];
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
    failures.push(name);
  }
}

async function main(): Promise<void> {
  const FRAMES = 60;

  await check("the standalone worker plays each V4 frame once and releases WebHID on shutdown", async () => {
    const wheel = await rig(true);
    const practice = await rig();
    for (let i = 0; i < FRAMES; i++) {
      await practice.workerFrame(i);
      await wheel.pageFrame(i);
    }
    assert.deepEqual(wheel.forces, practice.forces);
    assert.ok(Math.abs(wheel.client.meter.force) > 0);
    assert.ok(!wheel.posted.some((c) => c.type === "ffb" && c.op === "pageStep"));
    await wheel.pageFrame(FRAMES, false);
    assert.equal(wheel.forces.at(-1), 0);
    await wheel.pageFrame(FRAMES + 1);
    wheel.worker.handleStandalone({ type: "ffb", op: "emergencyStop" });
    await wheel.clock.advance(20);
    assert.equal(wheel.forces.at(-1), 0);
    await wheel.done();
    assert.equal(wheel.worker.hidActive, false);
    await practice.done();
  });

  await check("a race the page steps plays on the wheel the worker holds, command for command as practice does", async () => {
    const practice = await rig();
    for (let i = 0; i < FRAMES; i++) await practice.workerFrame(i);
    const race = await rig();
    for (let i = 0; i < FRAMES; i++) await race.pageFrame(i);
    assert.ok(Math.max(...practice.forces.map(Math.abs)) > 20, `practice reaches the wheel: ${practice.forces.length} commands`);
    assert.ok(
      race.forces.some((f) => Math.abs(f) > 20),
      `the race reaches the wheel: ${race.forces.length} commands, the meter at ${race.client.meter.force.toFixed(2)}`
    );
    assert.deepEqual(race.forces, practice.forces);
    await practice.done();
    await race.done();
  });

  await check("the race's force ends when the car is held, after a pause it comes back", async () => {
    const race = await rig();
    for (let i = 0; i < FRAMES; i++) await race.pageFrame(i);
    for (let i = 0; i < 15; i++) await race.pageFrame(i, false);
    assert.equal(race.forces[race.forces.length - 1], 0, "held still: the wheel is let go");
    const held = race.forces.length;
    for (let i = 0; i < 15; i++) await race.pageFrame(i, false);
    assert.deepEqual(race.forces.slice(held).filter((f) => f !== 0), [], "and stays let go");
    race.client.stop();
    await race.clock.settle();
    for (let i = 0; i < FRAMES; i++) await race.pageFrame(i);
    assert.ok(race.forces.slice(held).some((f) => Math.abs(f) > 20), "driving again after a pause");
    await race.done();
  });

  await check("a car the worker steps sends no page-stepped message, driving or paused", async () => {
    const practice = await rig();
    for (let i = 0; i < 10; i++) await practice.workerFrame(i);
    practice.client.stop();
    for (let i = 0; i < 10; i++) await practice.workerFrame(i, false);
    const ops = new Set(practice.posted.map((c) => (c.type === "ffb" ? c.op : c.type)));
    assert.ok(!ops.has("pageStep"), [...ops].join(", "));
    await practice.done();
  });

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nThe wheel gets the force of a car the page steps.");
  process.exit(0);
}
void main();
