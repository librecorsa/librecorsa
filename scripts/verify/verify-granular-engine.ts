/**
 * Verification for the granular engine (`src/lib/sim/granular-engine.ts`): the processor's own source, run here with a
 * stand-in for the AudioWorklet scope, and the sound bank's use of it.
 *
 * 1. A synthetic sweep (a cycle-locked waveform whose revs rise over 8 s): held revs come out at their exact pitch
 *    with no click where the heads cross, wandering through the recording rather than looping it; revs that follow
 *    the recording play it on with hardly a jump; revs outside the recording still sound at their pitch. With
 *    `lockstep` a silent layer's head turns with the playing one's.
 * 2. The LC26's hosted Red Bull Ford bank (when this copy has it, and ffmpeg): its sweeps decode to the lengths their
 *    cycle positions are counted in, cover the car's revs, and play at the firing pitch with both microphones in both
 *    views.
 * 3. The bank on a mock Web Audio graph: with an AudioWorklet it plays its engine from the sweeps (no engine loop
 *    decoded) and drives the layer weights from the throttle and the view; without one it plays its loops.
 *
 * Run with: npx tsx scripts/verify/verify-granular-engine.ts
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_GRANULAR_OPTIONS, GRANULAR_PROCESSOR, GRANULAR_WORKLET_SOURCE } from "../../src/lib/sim/granular-engine";
import { Lc26SoundBank, type Lc26AudioInputs, type Lc26AudioManifest } from "../../src/lib/sim/lc26-audio";
import { noteSkip } from "../lib/hosted-files";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "ok  " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const SR = 48000;
const BLOCK = 128;

// The worklet scope: a processor base with a message port, registerProcessor and the context's sample rate
interface Player {
  rs: Float64Array;
  n: number;
  a: number;
  b: number;
  phase: number;
  pick(r: number, not: number): number;
}
interface Processor {
  tracks: { player: Player }[];
  process(inputs: unknown[], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean;
}
type ProcessorClass = (new (options: { processorOptions: unknown }) => Processor) & {
  parameterDescriptors: { name: string; defaultValue: number }[];
};
function loadProcessor(sampleRate: number): { name: string; cls: ProcessorClass } {
  let name = "";
  let cls: ProcessorClass | null = null;
  class AudioWorkletProcessor {
    port = { onmessage: null as unknown, postMessage() {} };
  }
  const register = (n: string, c: ProcessorClass) => {
    name = n;
    cls = c;
  };
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", GRANULAR_WORKLET_SOURCE)(AudioWorkletProcessor, register, sampleRate);
  if (!cls) throw new Error("the worklet source registered no processor");
  return { name, cls };
}
const { name: registered, cls: GranularProcessor } = loadProcessor(SR);

interface TrackIn {
  pcm: Float32Array;
  grains: Float64Array;
  layer: "on" | "off";
  ext: number;
  int: number;
}
/** Runs the processor over an rpm trace (one value per sample) at fixed layer weights; returns both outputs */
function render(tracks: TrackIn[], rpm: (i: number) => number, n: number, w: Partial<Record<"onExt" | "offExt" | "onInt" | "offInt", number>>) {
  const proc = new GranularProcessor({ processorOptions: { tracks, options: DEFAULT_GRANULAR_OPTIONS } });
  const ext = new Float32Array(n);
  const int = new Float32Array(n);
  const params: Record<string, Float32Array> = {
    rpm: new Float32Array(BLOCK),
    onExt: Float32Array.of(w.onExt ?? 0),
    offExt: Float32Array.of(w.offExt ?? 0),
    onInt: Float32Array.of(w.onInt ?? 0),
    offInt: Float32Array.of(w.offInt ?? 0),
  };
  for (let s = 0; s < n; s += BLOCK) {
    const len = Math.min(BLOCK, n - s);
    const out = [[new Float32Array(len)], [new Float32Array(len)]];
    for (let k = 0; k < len; k++) params.rpm[k] = rpm(s + k);
    proc.process([], out, len === BLOCK ? params : { ...params, rpm: params.rpm.subarray(0, len) });
    ext.set(out[0][0], s);
    int.set(out[1][0], s);
  }
  return { ext, int, proc };
}

/** Frequency of the strongest spectral peak within ±4 % of `f` (Hz), by an FFT-free Goertzel scan at 0.05 Hz */
function peakNear(x: Float32Array, f: number): number {
  let best = 0;
  let bestF = f;
  for (let g = f * 0.96; g <= f * 1.04; g += 0.05) {
    const w = (2 * Math.PI * g) / SR;
    const c = 2 * Math.cos(w);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < x.length; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1));
      const s0 = x[i] * hann + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const p = s1 * s1 + s2 * s2 - c * s1 * s2;
    if (p > best) {
      best = p;
      bestF = g;
    }
  }
  return bestF;
}
const cents = (f: number, ref: number) => 1200 * Math.log2(f / ref);
const rmsOf = (x: Float32Array, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
};
const maxStep = (x: Float32Array, a = 1, b = x.length) => {
  let m = 0;
  for (let i = Math.max(1, a); i < b; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
};
/** Counts the cycles the player crosses into (each pick after the first) */
function countJumps(proc: Processor): () => number {
  const p = proc.tracks[0].player;
  let picks = 0;
  const pick = p.pick.bind(p);
  p.pick = (r: number, not: number) => {
    picks++;
    return pick(r, not);
  };
  return () => picks;
}

console.log("1. A synthetic sweep");
check("the source registers the processor under the name the node asks for", registered === GRANULAR_PROCESSOR, registered);
check(
  "rpm and the four layer weights are its parameters",
  ["rpm", "onExt", "offExt", "onInt", "offInt"].every((k) => GranularProcessor.parameterDescriptors.some((d) => d.name === k))
);
// Revs rising 4000 -> 13000 over 8 s; each cycle a V6's firing (3 a turn, 6 a cycle) over its cycle tone
const SWEEP_S = 8;
const srcRpm = (t: number) => 4000 + (9000 * t) / SWEEP_S;
const synth = (() => {
  const n = SWEEP_S * SR;
  const pcm = new Float32Array(n);
  const grains: number[] = [0];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const r = srcRpm(i / SR);
    pcm[i] = 0.5 * Math.sin(2 * Math.PI * 6 * phase) + 0.25 * Math.sin(2 * Math.PI * 12 * phase + 0.7) + 0.15 * Math.sin(2 * Math.PI * phase);
    const next = phase + r / (120 * SR);
    if (Math.floor(next) > Math.floor(phase)) grains.push(i + (Math.floor(next) - phase) / (next - phase));
    phase = next;
  }
  return { pcm, grains: Float64Array.from(grains) };
})();
const synthTrack: TrackIn = { ...synth, layer: "on", ext: 1, int: 1 };
const srcStep = maxStep(synth.pcm);

for (const rpm of [5200, 9000, 12500]) {
  const n = 3 * SR;
  const { int, proc } = render([synthTrack], () => rpm, n, { onInt: 1 });
  const fire = (6 * rpm) / 120;
  const err = cents(peakNear(int.subarray(SR / 2), fire), fire);
  check(`${rpm} rpm held: the firing tone at its pitch`, Math.abs(err) < 2, `${err.toFixed(2)} cents`);
  // The steepest step the clean waveform takes at this pitch: the source's at its top revs (13 000), scaled down
  const step = maxStep(int, SR / 10);
  const clean = (srcStep * rpm) / 13000;
  check(`${rpm} rpm held: no click where the heads cross (steepest step within 5 % of the clean waveform's)`, step <= clean * 1.05, `${step.toFixed(4)} vs ${clean.toFixed(4)}`);
  const p = proc.tracks[0].player;
  const near = Math.abs(p.rs[p.a] / rpm - 1);
  check(`${rpm} rpm held: it plays cycles recorded within 3 % of the revs`, near <= 0.03 + 1e-9, `${(near * 100).toFixed(2)} %`);
}
{
  // Held revs: the cycles visited never settle into one repeating run
  const proc = new GranularProcessor({ processorOptions: { tracks: [synthTrack], options: DEFAULT_GRANULAR_OPTIONS } });
  const p = proc.tracks[0].player;
  const seq: number[] = [];
  const params = { rpm: Float32Array.of(8000), onExt: Float32Array.of(1), offExt: Float32Array.of(0), onInt: Float32Array.of(0), offInt: Float32Array.of(0) };
  let last = -1;
  for (let s = 0; s < 6 * SR; s += BLOCK) {
    proc.process([], [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]], params);
    if (p.a !== last) seq.push((last = p.a));
  }
  let worst = 0;
  for (let lag = 4; lag < seq.length / 3; lag++) {
    let same = 0;
    for (let i = 0; i + lag < seq.length; i++) if (seq[i] === seq[i + lag]) same++;
    worst = Math.max(worst, same / (seq.length - lag));
  }
  check("8000 rpm held for 6 s: the walk through the recording never repeats itself", worst < 0.35, `${seq.length} cycles, at most ${(worst * 100).toFixed(0)} % alike at any lag`);
  check("8000 rpm held: it visits many recorded cycles, not a handful", new Set(seq).size >= 20, `${new Set(seq).size} distinct`);
}
{
  // Revs that follow the recording (from where its first pick lands): played on as recorded
  const proc0 = new GranularProcessor({ processorOptions: { tracks: [synthTrack], options: DEFAULT_GRANULAR_OPTIONS } });
  void proc0;
  const n = 6 * SR;
  const { proc } = (() => {
    const proc = new GranularProcessor({ processorOptions: { tracks: [synthTrack], options: DEFAULT_GRANULAR_OPTIONS } });
    const jumps = countJumps(proc);
    const params = { rpm: new Float32Array(BLOCK), onExt: Float32Array.of(1), offExt: Float32Array.of(0), onInt: Float32Array.of(0), offInt: Float32Array.of(0) };
    for (let s = 0; s < n; s += BLOCK) {
      for (let k = 0; k < BLOCK; k++) params.rpm[k] = srcRpm(1 + (s + k) / SR);
      proc.process([], [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]], params);
    }
    check("revs rising as the recording's did: played on as recorded, hardly a jump in 6 s", jumps() <= 3, `${jumps()} picks`);
    return { proc };
  })();
  void proc;
  // Revs rising twice as fast: it skips ahead through the recording, still at the revs' pitch
  const fast = render([synthTrack], (i) => 5000 + (2 * 9000 * i) / (SWEEP_S * SR), 3 * SR, { onExt: 1 });
  const at = Math.round(1.5 * SR);
  const seg = fast.ext.subarray(at - 2048, at + 2048);
  const rAt = 5000 + (2 * 9000 * at) / (SWEEP_S * SR);
  const err = cents(peakNear(seg, (6 * rAt) / 120), (6 * rAt) / 120);
  check("revs rising twice as fast: still at the revs' pitch mid-sweep", Math.abs(err) < 25, `${err.toFixed(1)} cents over a 85 ms window`);
  check("revs rising twice as fast: no click", maxStep(fast.ext, SR / 10) <= srcStep * 1.03);
  // An upshift: the revs fall 2000 in 20 ms
  const shift = render([synthTrack], (i) => (i < SR ? 12000 : i < SR + 960 ? 12000 - (2000 * (i - SR)) / 960 : 10000), 2 * SR, { onExt: 1 });
  check("an upshift's drop of 2000 rpm in 20 ms: no click", maxStep(shift.ext, SR / 10) <= srcStep * 1.03);
  // Out of the recording's range: the nearest cycles, pitched to the revs
  for (const rpm of [3000, 15000]) {
    const { ext } = render([synthTrack], () => rpm, 2 * SR, { onExt: 1 });
    const fire = (6 * rpm) / 120;
    const e = cents(peakNear(ext.subarray(SR / 2), fire), fire);
    check(`${rpm} rpm, outside the recording: at its pitch, sounding`, Math.abs(e) < 2 && rmsOf(ext) > 0.1, `${e.toFixed(2)} cents, rms ${rmsOf(ext).toFixed(3)}`);
  }
  // A silent layer is not played; the view weights reach their outputs
  const views = render([synthTrack], () => 9000, SR, { onExt: 0.5, onInt: 1 });
  check("the layer weights set each view's level", Math.abs(rmsOf(views.ext) / rmsOf(views.int) - 0.5) < 0.01);
  const silent = render([{ ...synthTrack, layer: "off" }], () => 9000, SR, { onExt: 1, onInt: 1 });
  check("an overrun sweep stays out of the on-load weights", rmsOf(silent.ext) === 0 && rmsOf(silent.int) === 0);
}
{
  // Lockstep: the on-load head turns with the overrun one while silent, so when the throttle opens they read the same
  // point of the turn; without it the silent head has not started
  const pair = (lockstep: boolean) => {
    const proc = new GranularProcessor({
      processorOptions: { tracks: [synthTrack, { ...synthTrack, layer: "off" }], options: { ...DEFAULT_GRANULAR_OPTIONS, lockstep } },
    });
    const rpm = new Float32Array(BLOCK);
    const closed = { onExt: Float32Array.of(0), offExt: Float32Array.of(1), onInt: Float32Array.of(0), offInt: Float32Array.of(0) };
    for (let s = 0; s < SR; s += BLOCK) {
      for (let k = 0; k < BLOCK; k++) rpm[k] = 6000 + (3000 * (s + k)) / SR;
      proc.process([], [[new Float32Array(BLOCK)], [new Float32Array(BLOCK)]], { ...closed, rpm });
    }
    return proc.tracks.map((t) => t.player);
  };
  const [onL, offL] = pair(true);
  check("lockstep: a silent layer's head turns with the playing one (same point of the cycle)", onL.a >= 0 && Math.abs(onL.phase - offL.phase) < 1e-9, `${onL.phase.toFixed(6)} vs ${offL.phase.toFixed(6)}`);
  const [onW] = pair(false);
  check("without lockstep a silent layer's head waits (as before)", onW.a === -1);
}

// 2. The hosted bank
console.log("\n2. The LC26's hosted Red Bull Ford [F1 26] bank");
const FORD_DIR = join("public", "cars", "f12026-ford", "audio");
const FORD_MANIFEST = join(FORD_DIR, "manifest.json");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
if (!existsSync(FORD_MANIFEST)) noteSkip("the LC26's granular engine", FORD_MANIFEST);
else {
  const m = JSON.parse(readFileSync(FORD_MANIFEST, "utf8")) as Lc26AudioManifest;
  const g = m.granular;
  check("a granular section with the four sweeps: engine and exhaust, on-load and overrun", !!g && g.tracks.length === 4 && ["engine", "exhaust"].every((s) => ["on", "off"].every((l) => g.tracks.some((t) => t.source === s && t.layer === l))));
  check("both microphones heard in both views", !!g && (["ext", "int"] as const).every((v) => ["engine", "exhaust"].every((s) => (g.mix[v]?.[s] ?? 0) > 0.1)));
  check("the cockpit leans to the engine microphone, the outside to the exhaust", !!g && g.mix.int.engine > g.mix.int.exhaust && g.mix.ext.exhaust > g.mix.ext.engine);
  check("the engine is heard as the modder mixed it (no filter or shelf of the player's on top)", m.flatEngine === true);
  if (!g) {
    // nothing more to check
  } else if (!hasFfmpeg) console.log("  SKIP  the sweeps' audio: ffmpeg is not installed");
  else {
    const decoded = new Map<string, TrackIn>();
    for (const t of g.tracks) {
      const dec = spawnSync("ffmpeg", ["-v", "error", "-i", join(FORD_DIR, t.file), "-f", "f32le", "-ac", "1", "-ar", String(SR), "-"], { maxBuffer: 64 << 20 });
      const pcm = new Float32Array(new Uint8Array(dec.stdout).buffer);
      const grains = Float64Array.from(t.grains);
      const rising = grains.every((x, i) => i === 0 || x > grains[i - 1]);
      check(`${t.file}: decodes to the ${t.samples} samples its cycles are counted in, cycle positions rising inside it`, pcm.length === t.samples && rising && grains[grains.length - 1] <= pcm.length, `${pcm.length} samples, ${grains.length - 1} cycles`);
      decoded.set(`${t.source}_${t.layer}`, { pcm, grains, layer: t.layer, ext: g.mix.ext[t.source], int: g.mix.int[t.source] });
    }
    const on = ["engine_on", "exhaust_on"].map((k) => decoded.get(k)!).filter(Boolean);
    const off = ["engine_off", "exhaust_off"].map((k) => decoded.get(k)!).filter(Boolean);
    const probe = loadProcessor(SR).cls;
    const ranges = [...on, ...off].map((t) => {
      const p = new probe({ processorOptions: { tracks: [t], options: DEFAULT_GRANULAR_OPTIONS } }).tracks[0].player;
      return [Math.min(...p.rs), Math.max(...p.rs)];
    });
    check("the sweeps cover the car's revs (4500 to its 12 500 limiter) within 5 %", ranges.every(([lo, hi]) => lo <= 4500 * 1.05 && hi >= 12500 * 0.98), ranges.map(([a, b]) => `${a.toFixed(0)}-${b.toFixed(0)}`).join(", "));
    for (const rpm of [6000, 9500, 12000]) {
      const full = render([...on, ...off], () => rpm, 2 * SR, { onExt: 1, onInt: 1 });
      const fire = rpm / 20;
      const e = cents(peakNear(full.int.subarray(SR / 2), fire), fire);
      check(`${rpm} rpm on load, the cockpit: the V6's firing tone at its pitch`, Math.abs(e) < 5, `${e.toFixed(2)} cents`);
      const ri = rmsOf(full.int, SR / 2);
      const re = rmsOf(full.ext, SR / 2);
      check(`${rpm} rpm on load: a level like the bank's other engines in both views`, ri > 0.08 && ri < 0.4 && re > 0.08 && re < 0.4, `cockpit ${ri.toFixed(3)}, outside ${re.toFixed(3)}`);
    }
    const lift = render([...on, ...off], () => 7000, 2 * SR, { offExt: 1, offInt: 1 });
    const onLevel = rmsOf(render([...on, ...off], () => 7000, 2 * SR, { onInt: 1 }).int, SR / 2);
    check("7000 rpm on the overrun: quieter than on load, as recorded", rmsOf(lift.int, SR / 2) < onLevel && rmsOf(lift.int, SR / 2) > 0.01, `${rmsOf(lift.int, SR / 2).toFixed(3)} vs ${onLevel.toFixed(3)}`);
  }
}

// 3. The bank on a mock graph
console.log("\n3. The sound bank's use of it");
class Param {
  value = 0;
  setTargetAtTime(x: number) {
    this.value = x;
    return this;
  }
  setValueAtTime(x: number) {
    this.value = x;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}
class Node {
  readonly gain = new Param();
  readonly frequency = new Param();
  readonly Q = new Param();
  readonly playbackRate = new Param();
  type = "";
  buffer: unknown = null;
  loop = false;
  outputs: unknown[] = [];
  connect<T>(dest: T): T {
    this.outputs.push(dest);
    return dest;
  }
  disconnect() {
    this.outputs = [];
  }
  start() {}
  stop() {}
}
const worklets: { name: string; options: { processorOptions: { tracks: TrackIn[] } }; parameters: Map<string, Param>; outputs: [unknown, number][] }[] = [];
class FakeWorkletNode {
  parameters = new Map(["rpm", "onExt", "offExt", "onInt", "offInt"].map((k) => [k, new Param()]));
  port = { postMessage() {} };
  outputs: [unknown, number][] = [];
  constructor(_ctx: unknown, public name: string, public options: { processorOptions: { tracks: TrackIn[] } }) {
    worklets.push(this);
  }
  connect(dest: unknown, output = 0) {
    this.outputs.push([dest, output]);
    return dest;
  }
  disconnect() {
    this.outputs = [];
  }
}
let decoded: string[] = [];
function mockCtx(worklet: boolean) {
  return {
    currentTime: 0,
    sampleRate: 44100,
    destination: new Node(),
    createGain: () => new Node(),
    createBiquadFilter: () => new Node(),
    createBufferSource: () => new Node(),
    audioWorklet: worklet ? { addModule: async () => {} } : undefined,
    decodeAudioData: async (b: ArrayBuffer & { file?: string; samples?: number }) => {
      decoded.push(b.file ?? "");
      // Decoded at the context's 44.1 kHz: a sweep's samples scale by 44100 / 48000
      const length = b.samples ? Math.round((b.samples * 44100) / 48000) : 96000;
      return { duration: length / 44100, length, sampleRate: 44100, getChannelData: () => new Float32Array(length) };
    },
  };
}
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
  const rel = url.replace(/^\/+/, "");
  const path = join(process.cwd(), "public", rel);
  try {
    const bytes = await readFile(path);
    const file = rel.split("/").pop() ?? "";
    // The mock decoder learns the sweep's length from the manifest
    const sweep = JSON.parse(readFileSync(FORD_MANIFEST, "utf8")).granular?.tracks?.find((t: { file: string }) => t.file === file);
    const buf = Object.assign(bytes.buffer.slice(0), { file, samples: sweep?.samples });
    return { ok: true, status: 200, json: async () => JSON.parse(bytes.toString("utf8")), arrayBuffer: async () => buf };
  } catch {
    return { ok: false, status: 404 };
  }
};
(globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeWorkletNode;

async function bankUsesIt(): Promise<void> {
  if (!existsSync(FORD_MANIFEST)) {
    noteSkip("the bank's granular engine", FORD_MANIFEST);
    return;
  }
  const m = JSON.parse(readFileSync(FORD_MANIFEST, "utf8")) as Lc26AudioManifest;
  const ctx = mockCtx(true);
  const bank = new Lc26SoundBank(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, "/cars/f12026-ford/audio/");
  decoded = [];
  const loaded = await bank.load("int");
  await new Promise((r) => setTimeout(r, 150));
  const node = worklets[worklets.length - 1];
  const engineLoops = new Set([...m.engine.ext, ...m.engine.int].map((e) => e.file));
  check("with an AudioWorklet: the bank loads and starts the granular engine", loaded && !!node && node.name === GRANULAR_PROCESSOR);
  check("no engine loop is decoded for it", !decoded.some((f) => engineLoops.has(f)), decoded.filter((f) => engineLoops.has(f)).join(", "));
  const inside = bank as unknown as { viewBus: Record<"ext" | "int", Node> };
  check("its outputs feed the outside (0) and cockpit (1) buses", node.outputs.some(([d, o]) => d === inside.viewBus.ext && o === 0) && node.outputs.some(([d, o]) => d === inside.viewBus.int && o === 1));
  const t0 = node.options.processorOptions.tracks[0];
  const spec0 = m.granular!.tracks[0];
  // By the decoded length over the recorded one (here rounded to whole samples)
  check("cycle positions scaled to the context's rate", Math.abs(t0.grains[100] - (spec0.grains[100] * 44100) / 48000) < 0.5);
  const base: Lc26AudioInputs = { rpm: 11000, throttle: 1, pedal: 1, gear: 6, speedKmh: 250, boostBarGauge: 0, view: "int", limiterRpm: 12500 };
  const settle = (inp: Lc26AudioInputs, seconds = 0.6) => {
    for (let t = 0; t < seconds; t += 1 / 120) {
      ctx.currentTime += 1 / 120;
      bank.update(inp, 1 / 120);
    }
    return Object.fromEntries([...node.parameters].map(([k, p]) => [k, p.value]));
  };
  const full = settle(base, 1);
  check("full throttle in the cockpit: the on-load sweeps up, the overrun and the outside down", full.onInt > 0.99 && full.offInt < 0.01 && full.onExt === 0 && full.offExt === 0, JSON.stringify(full));
  check("the revs reach the engine", Math.abs(full.rpm - 11000) < 1);
  const lift = settle({ ...base, throttle: 0, pedal: 0, rpm: 9000 });
  check("lifted: the overrun sweeps up, the on-load down", lift.offInt > 0.99 && lift.onInt < 0.01, JSON.stringify(lift));
  const outside = settle({ ...base, view: "ext" }, 1.5);
  check("from outside: the outside weights take over", outside.onExt > 0.99 && outside.onInt === 0);
  bank.dispose();
  check("disposing the bank disconnects the engine", node.outputs.length === 0);

  // No AudioWorklet (an insecure page, an old browser): the loops
  const plain = mockCtx(false);
  const before = worklets.length;
  decoded = [];
  const loopBank = new Lc26SoundBank(plain as unknown as AudioContext, plain.destination as unknown as AudioNode, "/cars/f12026-ford/audio/");
  const ok = await loopBank.load("int");
  check("without an AudioWorklet: the loops play, no engine on the audio thread", ok && worklets.length === before && m.engine.int.every((e) => decoded.includes(e.file)));
  loopBank.dispose();
}

void bankUsesIt().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
});
