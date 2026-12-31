/** Run the browser entry without a car, a simulation clock or a page. */
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import type { CarTelemetry } from "@/types/f1";
import type { SimCommand, SimEvent } from "../sim/runtime/sim-protocol";
import { DEFAULT_WHEEL_SETTINGS } from "./device-input";
import { v4FfbEffectsOf } from "./v4-ffb";
import { WheelFfbClient } from "./wheel-ffb";

const bundle = buildSync({
  entryPoints: ["src/lib/sim/runtime/ffb-worker.ts"],
  platform: "browser",
  define: { "process.env.NEXT_PUBLIC_TEST_BUILD": "undefined" },
  bundle: true,
  write: false,
  metafile: true,
});
const modules = Object.keys(bundle.metafile.inputs);
assert.deepEqual(modules.filter((m) => /sim-runtime|sim-shared|vehicle-?physics|F12026CarSim|track-collider|\/ai[-/]|field-frame|three\/build/i.test(m)), []);
console.log("PASS  browser dependency graph excludes car, circuit, field and simulation state");

const events: SimEvent[] = [];
const packets: { f: number; s?: number[] }[] = [];
const sockets: Bridge[] = [];
class Bridge {
  readyState = 0;
  onopen!: () => void;
  constructor() { sockets.push(this); }
  send(data: string) { packets.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}
const scope = {
  onmessage: (_e: { data: SimCommand }) => {},
  postMessage(event: SimEvent) { events.push(structuredClone(event)); },
};
runInNewContext(bundle.outputFiles[0].text, { self: scope, navigator: {}, WebSocket: Bridge, performance, setTimeout, clearTimeout });
const post = (data: SimCommand) => scope.onmessage({ data: structuredClone(data) });
post({ type: "ping", id: 12 });
assert.deepEqual(events.pop(), { type: "pong", id: 12 });
post({ type: "ffb", op: "hidConnect" });
assert.ok(events.some((e) => e.type === "ffb" && "hidFallback" in e));
post({ type: "ffb", op: "connect", on: true });
const bridge = sockets[0];
bridge.readyState = 1;
bridge.onopen();
assert.ok(events.some((e) => e.type === "ffb" && "status" in e && e.status.connection === "connected"));
console.log("PASS  startup, unavailable WebHID and bridge connection");

const client = new WheelFfbClient();
let receive!: (event: SimEvent) => void;
client.attachWorker({
  post,
  listen: (listener) => {
    receive = listener;
    return () => {};
  },
});
const settings = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: false, ffbGain: 1, ffbFilterS: 0, ffbDamping: 0 };
const car = { speedKmh: 150, rpm: 6000, gear: 4, wheelLoadsN: [4000, 4000, 4000, 4000] } as CarTelemetry;
const frame = { samples: [-0.4, -0.4, -0.4], torque: -0.4, speedKmh: 150, effects: v4FfbEffectsOf(car) };
events.length = 0;
client.beforeStep(settings, [], 1000, true, "amg-gt3", frame);
assert.equal(packets.length, 1);
assert.ok(packets[0].f < 0 && packets[0].s?.length === 3);
assert.equal(events.length, 1);
receive(events[0]);
const originalSocket = globalThis.WebSocket;
try {
  globalThis.WebSocket = Bridge as unknown as typeof WebSocket;
  client.update(car, settings, [], 1000, true, "amg-gt3", true);
} finally {
  globalThis.WebSocket = originalSocket;
}
assert.equal(client.meter.force, packets[0].f);
post({ type: "ffb", op: "pageStep" });
assert.equal(packets.length, 1);
console.log("PASS  one signed frame and meter immediately, with no second playback");

post({ type: "ffb", op: "emergencyStop" });
assert.equal(packets.at(-1)?.f, 0);
post({ type: "ffb", op: "connect", on: false });
assert.equal(bridge.readyState, 3);
client.beforeStep(settings, [], 1016, true, "amg-gt3", frame);
assert.ok(events.some((e) => e.type === "ffb" && "out" in e));
client.dispose();
console.log("PASS  emergency zero, disconnect and forwarding to the page socket");
