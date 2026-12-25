// Runs the game's DualSense haptics worklet (WORKLET_SOURCE in src/lib/input/dualsense-audio-haptics.ts) in Node with
// a stand-in AudioWorkletProcessor, through a fixed script of parameter changes and pulses, and prints the steps and
// both output channels for tests/haptics_ts.rs. Run from the repository root:
//   node crates/lc-input/tests/ts/dump-haptics.mjs [root]
// Outputs are Float64Array, so the comparison sees the worklet's double-precision values.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const mod = await import(pathToFileURL(join(root, "src/lib/input/dualsense-audio-haptics.ts")).href);

let Processor = null;
globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { onmessage: null };
  }
};
globalThis.registerProcessor = (_name, cls) => {
  Processor = cls;
};
new Function(mod.WORKLET_SOURCE)();
const p = new Processor();

const base = { ...mod.SILENT_HAPTICS };
const steps = [
  { params: { ...base, gain: 1, kerbL: 0.8, kerbHz: 24 } },
  { render: 20 },
  {
    params: {
      ...base, gain: 0.9, kerbL: 0.5, kerbR: 0.7, kerbHz: 50, bumpL: 0.4, bumpR: 0.2, roughL: 0.6, roughR: 0.3,
      lockL: 0.5, lockR: 0.1, spinL: 0.2, spinR: 0.6, scrub: 0.4, slide: 0.3, impact: 0.5, engine: 0.4, engineHz: 120,
    },
  },
  { render: 30 },
  { pulse: { side: "left", seconds: 0.02, hz: 150, amp: 0.6 } },
  { pulse: { side: "both", seconds: 0.005, hz: 80, amp: 0.3 } },
  { pulse: { side: "right", seconds: 0.0101, hz: 200, amp: 0.4 } },
  { render: 20 },
  { params: { ...base, gain: 1.5, kerbL: 1, kerbR: 0.005, kerbHz: 3, engine: 1, engineHz: 5, impact: 1 } },
  { render: 20 },
  { params: { ...base } },
  { render: 20 },
];

const left = [];
const right = [];
for (const s of steps) {
  if (s.params) p.port.onmessage({ data: { type: "params", params: s.params } });
  if (s.pulse) p.port.onmessage({ data: { type: "pulse", ...s.pulse } });
  for (let b = 0; b < (s.render ?? 0); b++) {
    const out = [new Float64Array(128), new Float64Array(128), new Float64Array(128), new Float64Array(128)];
    p.process([], [out]);
    left.push(...out[2]);
    right.push(...out[3]);
  }
}
process.stdout.write(JSON.stringify({ sampleRate: 48000, steps, left, right }));
