/** Count actual worker starts and messages through the session's host, including delayed adoption. */
import assert from "node:assert/strict";
import { Object3D } from "three";
import { vehicleModelSpec } from "@/lib/cars/vehicle-models";
import type { FfbWorkerLink } from "@/lib/input/wheel-ffb";
import { followPlacements } from "../v4-field-car";
import { getActiveTrackData } from "@/lib/track-data";
import { SessionWorkers } from "./session-workers";
import { createSimHost, loopbackTransport } from "./sim-host";
import type { SimCommand, SimEvent } from "./sim-protocol";

const starts: RecordedWorker[] = [];
class RecordedWorker {
  commands: SimCommand[] = [];
  terminated = 0;
  onmessage!: (event: { data: SimEvent }) => void;
  onerror!: (event: { message: string }) => void;
  constructor(readonly url: URL) {
    starts.push(this);
  }
  postMessage(command: SimCommand) {
    this.commands.push(structuredClone(command));
    if (command.type === "ping") this.onmessage({ data: { type: "pong", id: command.id } });
  }
  terminate() { this.terminated++; }
}

const track = getActiveTrackData(1200);
const car = vehicleModelSpec("lc26").createSim(track, null);
car.resetToStartGrid(false);
const root = new Object3D();
const original = globalThis.Worker;
const isolated = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
function session(v4 = true, v4Ffb = true, enabled = true) {
  starts.length = 0;
  const wheel = {
    link: null as FfbWorkerLink | null,
    attachWorker(link: FfbWorkerLink | null) { this.link = link; },
    stop() { this.link?.post({ type: "ffb", op: "stop" }); },
  };
  const workers = new SessionWorkers(enabled, v4, v4Ffb, wheel, () => 0);
  workers.onSimStart = (host) => {
    host.adopt(car, "lc26", root, undefined, undefined, () => ({ x: 1, z: 2, yawRad: 0, speedMs: 5 }));
  };
  const expect = (sim: number, ffb: number, copies: number) => {
    assert.equal(starts.filter((w) => w.url.pathname.endsWith("/sim-worker.ts")).length, sim);
    assert.equal(starts.filter((w) => w.url.pathname.endsWith("/ffb-worker.ts")).length, ffb);
    const commands = starts.flatMap((w) => w.commands);
    assert.equal(commands.filter((c) => c.type === "colliders").length, copies);
    assert.equal(commands.filter((c) => c.type === "init" && c.track).length, copies);
    assert.equal(commands.filter((c) => c.type === "init").length, sim);
  };
  return { workers, wheel, expect };
}

try {
  globalThis.Worker = RecordedWorker as unknown as typeof Worker;
  Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
  for (const device of ["pad", "keyboard", "mouse", "touch"]) {
    const { workers, expect } = session();
    workers.select(device === "wheel");
    expect(0, 0, 0);
    workers.dispose();
    console.log("PASS  V4", device, "uses no TS worker or circuit copy");
  }
  {
    const { workers, wheel, expect } = session();
    workers.select(false);
    workers.select(true);
    workers.select(true);
    expect(0, 1, 0);
    assert.ok(workers.standalone && wheel.link);
    const first = starts[0].commands[0];
    assert.ok(first.type === "shared" && first.words.byteLength === 8 && !first.zeroCopy);
    workers.emergencyStop();
    assert.ok(starts[0].commands.some((c) => c.type === "ffb" && c.op === "emergencyStop"));
    workers.select(false);
    assert.equal(wheel.link, null);
    assert.equal(starts[0].terminated, 1);
    workers.dispose();
    workers.select(true);
    expect(0, 1, 0);
    console.log("PASS  hot wheel selection, timer-only memory, stop, deselection and disposal");
  }
  for (const route of ["TS", "V4 failed", "TS force", "legacy race"]) {
    const { workers, wheel, expect } = session(route !== "TS", route !== "TS force");
    workers.select(false);
    if (route !== "TS") expect(0, 0, 0);
    if (route === "TS force") workers.select(true);
    if (route === "V4 failed") workers.ensureSimWorker();
    if (route === "legacy race") assert.ok(workers.ensureSimWorker()?.raceLink());
    assert.ok(workers.simHost);
    assert.equal(workers.ensureSimWorker(), workers.simHost);
    assert.equal(wheel.link, workers.simWorker);
    expect(1, 0, 1);
    workers.simHost.adopt(car, "lc26", root);
    assert.equal(starts[0].commands.filter((c) => c.type === "colliders").length, 1);
    assert.equal(starts[0].commands.filter((c) => c.type === "init" && c.track).length, 1);
    workers.dispose();
    workers.dispose();
    assert.equal(starts[0].terminated, 1);
    console.log("PASS ", route, "adopts once and reuses the circuit on car change");
  }
  {
    const { workers, wheel, expect } = session();
    workers.select(true);
    workers.ensureSimWorker();
    workers.ensureSimWorker();
    expect(1, 1, 1);
    assert.equal(starts[0].terminated, 1);
    assert.equal(wheel.link, workers.simWorker);
    assert.ok(!workers.standalone);
    workers.dispose();
    console.log("PASS  failure hands the wheel to one simulation worker");
  }
  {
    const { workers, expect } = session();
    workers.select(true);
    starts[0].onerror({ message: "test wheel failure" });
    assert.ok(!workers.standalone);
    workers.select(true);
    expect(0, 1, 0);
    workers.dispose();
    assert.equal(starts[0].terminated, 1);
    console.log("PASS  failed wheel worker returns shaping to the page without retrying each frame");
  }
  {
    const { workers, expect } = session(false, false, false);
    workers.select(true);
    workers.ensureSimWorker();
    expect(0, 0, 0);
    workers.dispose();
    console.log("PASS  page mode keeps both workers off");
  }
} finally {
  globalThis.Worker = original;
  if (isolated) Object.defineProperty(globalThis, "crossOriginIsolated", isolated);
  else Reflect.deleteProperty(globalThis, "crossOriginIsolated");
}

const loop = loopbackTransport();
const host = createSimHost(loop.transport, loop.wallNowMs);
car.autoGearbox = false;
car.assistPreset = "semi_pro";
let reads = 0;
const at = track.getSampleAtDistance(120);
let placements = 0;
const placed = () => { placements++; };
const detach = followPlacements(car, placed);
detach();
const adopted = host.adopt(car, "lc26", null, undefined, undefined, () => {
  reads++;
  return { x: at.position.x, z: at.position.z, yawRad: Math.atan2(at.tangent.x, at.tangent.z), speedMs: 15, s: 120 };
});
followPlacements(adopted, placed);
host.endFrame(false);
assert.equal(reads, 0);
host.endFrame(true);
host.endFrame(true);
assert.ok(host.remote);
assert.equal(reads, 1);
assert.equal(loop.runtime.simulatedCar?.autoGearbox, false);
assert.equal(loop.runtime.simulatedCar?.assistPreset, "semi_pro");
assert.ok(Math.abs(adopted.sMeters - 120) < 1);
assert.ok(Math.abs(car.sMeters - 120) > 1);
host.endFrame(false);
assert.equal(placements, 0);
adopted.teleportToDistance(150);
assert.equal(placements, 1);
host.dispose();
console.log("PASS  late adoption takes current pose and settings without resetting the page car");
