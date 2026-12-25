// Prints DualSense output reports built by the game's src/lib/input/dualsense-protocol.ts, with the inputs that made
// them, for tests/dualsense_ts.rs to rebuild in Rust and compare byte for byte. Run from the repository root:
//   node crates/lc-input/tests/ts/dump-dualsense.mjs [root]
// The cases come from a fixed-seed generator plus hand-picked edges, so the output is the same on every run.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const ds = await import(pathToFileURL(join(root, "src/lib/input/dualsense-protocol.ts")).href);

let seed = 12345;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) >>> 0;
  return seed / 4294967296;
};
const pick = (list) => list[Math.floor(rnd() * list.length)];
// Numbers past the clamps, halves (JS rounds them up) and plain values
const num = (lo, hi) => pick([lo - 3, hi + 7, lo, hi, (lo + hi) / 2, Math.round(lo + rnd() * (hi - lo)) + 0.5, lo + rnd() * (hi - lo)]);
const effect = () =>
  pick([
    () => ({ mode: "off" }),
    () => ({ mode: "feedback", position: num(0, 9), strength: num(0, 8) }),
    () => ({ mode: "zones", strengths: Array.from({ length: 10 }, () => num(0, 8)) }),
    () => ({ mode: "zones", strengths: ds.slopeZones(num(0, 8), num(0, 9), num(0, 8), num(0, 8)) }),
    () => ({ mode: "vibration", position: num(0, 9), amplitude: num(0, 8), frequencyHz: num(0, 255) }),
  ])();
const maybe = (f) => (rnd() < 0.5 ? null : f());

const reports = [];
for (let i = 0; i < 300; i++) {
  const output = {
    rumble: maybe(() => ({ low: num(0, 1), high: num(0, 1) })),
    rightTrigger: maybe(effect),
    leftTrigger: maybe(effect),
    lightbar: maybe(() => [num(0, 255), num(0, 255), num(0, 255)]),
    playerLeds: maybe(() => Math.floor(rnd() * 256)),
    ledBrightness: maybe(() => pick(["high", "medium", "low"])),
    micLed: maybe(() => pick(["off", "on", "pulse"])),
  };
  const options = { vibrationV2: rnd() < 0.5, lightbarSetup: rnd() < 0.3, btHapticsInit: rnd() < 0.3 };
  const transport = rnd() < 0.5 ? "usb" : "bluetooth";
  const seq = Math.floor(rnd() * 40);
  const length = pick([null, null, 47, 64, 77, 78, 100]);
  const common = ds.buildCommonBlock(output, options);
  const r = ds.buildOutputReport(common, transport, seq, length ?? undefined);
  reports.push({ output, options, transport, seq, length, reportId: r.reportId, data: Array.from(r.data) });
}

const slopes = [];
for (let i = 0; i < 100; i++) {
  const args = [num(0, 8), num(0, 9), num(0, 8), num(0, 8)];
  slopes.push({ args, zones: ds.slopeZones(...args) });
}

const haptics = [];
for (let i = 0; i < 40; i++) {
  const seq = Math.floor(rnd() * 300);
  const samples = Array.from({ length: pick([0, 10, 64, 80]) }, () => Math.floor(rnd() * 256));
  const length = pick([null, 141, 160]);
  const r = ds.buildBtHapticsReport(seq, new Uint8Array(samples), length ?? undefined);
  haptics.push({ seq, samples, length, reportId: r.reportId, data: Array.from(r.data) });
}

process.stdout.write(JSON.stringify({ reports, slopes, haptics }));
