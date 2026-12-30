/**
 * What the people of a hill climb weekend sound like (src/lib/audio/hill-crowd.ts): the murmur grows with the crowd and
 * with what goes by, and is silent where nobody stands; a cheer is thick and then thins out; the sounds made in code are
 * what they are meant to be (their pitch, their band, how they swell and beat), at one level, with no offset and no click
 * at their ends; and on a Web Audio of our own, that nothing sounds or is fetched where it could not be heard, that a
 * frozen tab piles nothing up, and that nothing stays behind.
 *
 *   npx tsx scripts/verify/verify-hill-crowd-sound.ts
 */
import { readFileSync } from "node:fs";
import {
  all,
  BLASTS,
  cheerSeconds,
  cheerShares,
  CHIME,
  chimeWork,
  CLAPS_S,
  clapSchedule,
  clapsWork,
  heardFrom,
  HillCrowdSound,
  HillCues,
  HillMenuCues,
  LOUD,
  loudest,
  MURMUR_S,
  murmurGain,
  murmurHz,
  murmurWork,
  passingBy,
  RATE,
  roarWork,
  shoutsPerS,
  shoutsWork,
  stirred,
  whistleWork,
  type HillCrowdFrame,
} from "../../src/lib/audio/hill-crowd";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}
const TENTHS = Array.from({ length: 11 }, (_, i) => i / 10);
const rises = (f: (v: number) => number, strictly = true) => TENTHS.slice(1).every((v, i) => (strictly ? f(v) > f(TENTHS[i]) : f(v) >= f(TENTHS[i])));

// --- How loud ---------------------------------------------------------------------------------------------------------
check("nobody there is silence, whatever goes by", TENTHS.every((v) => murmurGain(0, v, 0) === 0 && shoutsPerS(0, v, 0) === 0));
check("the murmur grows with the crowd and with what goes by", rises((v) => murmurGain(v, 0.5, 0)) && rises((v) => murmurGain(0.5, v, 0)) && rises((v) => murmurHz(v)));
check("... to three times its calm at the most, and less in the rain", Math.max(...TENTHS.map((v) => murmurGain(9, 9 * v, -1))) < 3 && rises((v) => -murmurGain(0.8, 0.4, v)) && murmurGain(1, 0, 1) > 0);
check("a frame of nonsense is a quiet one", [murmurGain(NaN, NaN, NaN), shoutsPerS(NaN, 1, 0), stirred(NaN, NaN, 0.1)].every((v) => v === 0) && Number.isFinite(murmurHz(NaN)));
check("shouts are rare while nothing goes by, several a second as a car does", shoutsPerS(1, 0, 0) < 0.1 && shoutsPerS(1, 1, 0) > 2 && shoutsPerS(1, 1, 0) < 5 && rises((v) => shoutsPerS(0.7, v, 0)) && shoutsPerS(1, 1, 1) < shoutsPerS(1, 1, 0) / 2);
check("a car goes by the more, the nearer and the faster it is", rises((v) => passingBy(5 + 35 * v, 3)) && rises((v) => -passingBy(40, 60 * v)) && passingBy(0, 0) === 0 && passingBy(80, 0) === 1);
{
  const up = stirred(0, 1, 0.3);
  const down = 1 - stirred(1, 0, 0.3);
  let steps = 0;
  for (let i = 0; i < 30; i++) steps = stirred(steps, 1, 0.01);
  check("the people turn to a car at once and settle slowly, at any frame rate", up > 0.8 && down < 0.3 && Math.abs(steps - up) < 1e-9, `${up.toFixed(2)} and ${down.toFixed(2)} after 0.3 s`);
}
const [inside, outside] = [heardFrom(true), heardFrom(false)];
check("from inside a car the crowd is quieter and duller, the marshal beside it less so", inside.crowd.gain < 0.7 * outside.crowd.gain && inside.crowd.hz < outside.crowd.hz / 4 && inside.near.gain > inside.crowd.gain && inside.near.hz > 3000 && inside.near.hz < outside.near.hz);
check("a cheer lasts 3 to 6 s by its level", cheerSeconds(0) === 3 && cheerSeconds(1) === 6 && cheerSeconds(5) === 6 && rises(cheerSeconds));
check("... a small one is a few hands, a big one everybody's hands and voices", cheerShares(0).claps === 0 && cheerShares(0.2).roar === 0 && cheerShares(1).claps === 1 && cheerShares(1).roar === 1 && rises((v) => cheerShares(v).claps) && rises((v) => cheerShares(v).roar, false));

// --- The hands --------------------------------------------------------------------------------------------------------
{
  const claps = clapSchedule();
  const between = (from: number, to: number) => claps.filter((c) => c.at >= from && c.at < to).length / (to - from);
  const pace = [0.6, 1.6, 2.6, 3.6, 4.6].map((s) => Math.round(between(s, s + 0.8)));
  check("applause is thick at first, then thins out to the last few", pace[0] > 400 && pace.every((n, i) => i === 0 || n < pace[i - 1]) && pace[4] > 0 && pace[4] < pace[0] / 10, `${pace.join(", ")} claps a second`);
  check("... within its length, in order, and no more claps than a frame's share can lay", claps.every((c, i) => c.at >= 0 && c.at < CLAPS_S - 0.1 && (i === 0 || c.at >= claps[i - 1].at)) && claps.length < 2500, `${claps.length} claps`);
  const one = claps.filter((c) => c.who === claps[0].who).map((c) => c.at);
  const gaps = one.slice(1).map((t, i) => t - one[i]);
  check("... and each person claps in a time of their own, not to the millisecond", Math.min(...gaps) > 0.15 && Math.max(...gaps) < 0.36 && Math.max(...gaps) > 1.05 * Math.min(...gaps));
}

// --- The sounds -------------------------------------------------------------------------------------------------------
const shouts = all(shoutsWork());
const sounds = { shouts, roar: all(roarWork(shouts)), murmur: all(murmurWork()), claps: all(clapsWork()), whistle: all(whistleWork()), chime: all(chimeWork()) };

/** The power of a stretch of a sound at each frequency (a Hann window, radix 2): [power, Hz a bin] */
function spectrum(x: Float32Array | number[], fromS = 0, toS = Infinity, rate = RATE): [Float64Array, number] {
  const from = Math.round(fromS * rate);
  const n = Math.min(x.length, Math.round(Math.min(toS, 1e6) * rate)) - from;
  const size = 2 ** Math.ceil(Math.log2(n));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) re[i] = x[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= size; len *= 2) {
    for (let k = 0; k < len / 2; k++) {
      const [c, s] = [Math.cos((-2 * Math.PI * k) / len), Math.sin((-2 * Math.PI * k) / len)];
      for (let a = k; a < size; a += len) {
        const b = a + len / 2;
        const [x1, y1] = [re[b] * c - im[b] * s, re[b] * s + im[b] * c];
        [re[b], im[b]] = [re[a] - x1, im[a] - y1];
        [re[a], im[a]] = [re[a] + x1, im[a] + y1];
      }
    }
  }
  const power = new Float64Array(size / 2);
  for (let i = 0; i < power.length; i++) power[i] = re[i] ** 2 + im[i] ** 2;
  return [power, rate / size];
}
/** How much of it lies between two frequencies (0..1) */
function inBand([power, binHz]: [Float64Array, number], from: number, to: number): number {
  let [band, sum] = [0, 0];
  power.forEach((p, i) => {
    sum += p;
    if (i * binHz >= from && i * binHz < to) band += p;
  });
  return band / sum;
}
function strongest([power, binHz]: [Float64Array, number], from: number, to: number): number {
  let best = Math.ceil(from / binHz);
  for (let i = best; i * binHz < to; i++) if (power[i] > power[best]) best = i;
  return best * binHz;
}
/** Its loudness over time: the rms of each `stepS` */
function envelope(x: Float32Array, stepS: number): number[] {
  const n = Math.round(stepS * RATE);
  return Array.from({ length: Math.floor(x.length / n) }, (_, k) => Math.sqrt(x.subarray(k * n, (k + 1) * n).reduce((sum, v) => sum + v * v, 0) / n));
}

const once = { ...sounds, shouts: [] as Float32Array[] };
const each: [string, Float32Array[]][] = [...Object.entries(once).filter(([, sides]) => sides.length > 0), ...shouts.map((x, i): [string, Float32Array[]] => [`shout ${i}`, [x]])];
const peaks = each.map(([name, sides]) => [name, Math.max(...sides.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)))] as const);
check("every sound has the same level, and none comes near clipping", each.every(([, sides]) => Math.abs(loudest(sides) / LOUD - 1) < 0.1) && peaks.every(([, p]) => p < 0.55), `highest: ${peaks.reduce((a, b) => (b[1] > a[1] ? b : a)).join(" ")}`);
check("... no offset, and nothing that isn't a number", each.every(([, sides]) => sides.every((x) => Math.abs(x.reduce((a, v) => a + v, 0) / x.length) < 1e-4)));
check("... and starts and ends in silence, without a click", each.every(([name, sides]) => name === "murmur" || sides.every((x) => Math.abs(x[0]) < 1e-3 && x.subarray(-24).every((v) => Math.abs(v) < 1e-3))));
{
  const [x] = sounds.murmur;
  let step = 0;
  for (let i = 1; i < x.length; i++) step = Math.max(step, Math.abs(x[i] - x[i - 1]));
  const band = spectrum(x);
  check("the murmur goes round without a seam", Math.abs(x[0] - x[x.length - 1]) <= step && Math.abs(x.length / RATE - MURMUR_S) < 0.01);
  const env = envelope(x, 0.02);
  const mean = env.reduce((a, v) => a + v, 0) / env.length;
  const uneven = Math.sqrt(env.reduce((a, v) => a + (v - mean) ** 2, 0) / env.length) / mean;
  check("... is speech by its band, and many people's: never still, never one voice alone", inBand(band, 200, 3000) > 0.85 && uneven > 0.12 && uneven < 0.45 && Math.min(...env) > mean / 5, `${(100 * inBand(band, 200, 3000)).toFixed(0)}% in 200..3000 Hz, uneven by ${uneven.toFixed(2)}`);
}
{
  const [left, right] = sounds.claps;
  const band = spectrum(left);
  const wide = [800, 1600, 3000, 6000].map((hz, i, at) => (i ? inBand(band, at[i - 1], hz) : 0)).slice(1);
  check("applause is broad, 0.8 to 6 kHz", inBand(band, 800, 6000) > 0.9 && wide.every((v) => v > 0.12), wide.map((v) => `${(100 * v).toFixed(0)}%`).join(" + "));
  const env = envelope(left, 0.005);
  const thick = env.slice(100, 260);
  const mean = thick.reduce((a, v) => a + v, 0) / thick.length;
  check("... dense but uneven while everybody claps, single claps with silence between at its end", Math.min(...thick) > mean / 6 && Math.max(...thick) > 1.6 * mean && env.slice(-220, -40).filter((v) => v < mean / 30).length > 20);
  const alike = left.reduce((a, v, i) => a + v * right[i], 0) / Math.sqrt(left.reduce((a, v) => a + v * v, 0) * right.reduce((a, v) => a + v * v, 0));
  check("... and all round the listener", alike < 0.8, `left and right ${alike.toFixed(2)} alike`);
}
{
  const [x] = sounds.whistle;
  const [short, long] = BLASTS;
  const band = spectrum(x, long.at, long.at + long.long);
  const hz = strongest(band, 500, 9000);
  check("the whistle is one narrow tone of about 3 kHz", hz > 2900 && hz < 3300 && inBand(band, 2800, 3400) > 0.93, `${hz.toFixed(0)} Hz, ${(100 * inBand(band, 2800, 3400)).toFixed(0)}% in 2.8..3.4 kHz`);
  const env = envelope(x.subarray(Math.round((long.at + 0.1) * RATE), Math.round((long.at + long.long - 0.1) * RATE)), 0.002);
  const mean = env.reduce((a, v) => a + v, 0) / env.length;
  const beat = strongest(spectrum(env.map((v) => v - mean), 0, Infinity, 500), 8, 120);
  check("... that the pea chops 20 to 30 times a second", beat >= 20 && beat <= 30 && Math.min(...env) < 0.65 * Math.max(...env), `${beat.toFixed(1)} Hz`);
  const loud = envelope(x, 0.01).map((v) => v > LOUD / 3);
  const blasts = loud.reduce<number[]>((runs, on, i) => (on ? (i && loud[i - 1] ? runs.with(-1, runs[runs.length - 1] + 0.01) : [...runs, 0.01]) : runs), []);
  check("... one short blast and one long", blasts.length === 2 && Math.abs(blasts[0] - short.long) < 0.06 && Math.abs(blasts[1] - long.long) < 0.08, blasts.map((s) => `${s.toFixed(2)} s`).join(", "));
}
{
  const [x] = sounds.chime;
  const notes = CHIME.map(({ at, hz }) => strongest(spectrum(x, at + 0.02, at + 0.48), 0.7 * hz, 1.4 * hz));
  check("the chime is its three notes, through a loudspeaker", CHIME.length === 3 && notes.every((hz, i) => Math.abs(hz / CHIME[i].hz - 1) < 0.01) && inBand(spectrum(x), 300, 4000) > 0.98, notes.map((hz) => `${hz.toFixed(0)} Hz`).join(", "));
}
check("voices are where voices are", [...shouts, ...sounds.roar].every((x) => inBand(spectrum(x), 200, 4000) > 0.9));

// --- A Web Audio of our own: what is made, connected and playing, on a clock that ends what is over ---------------------
class Param {
  constructor(public value = 0) {}
  private set(v: number, at: number): void {
    if (!Number.isFinite(v) || !Number.isFinite(at)) throw new Error(`a parameter set to ${v} at ${at}`);
    this.value = v;
  }
  setTargetAtTime(v: number, at: number, tau: number): void {
    if (!(tau > 0)) throw new Error("no time constant");
    this.set(v, at);
  }
  setValueAtTime(v: number, at: number): void {
    this.set(v, at);
  }
  linearRampToValueAtTime(v: number, at: number): void {
    this.set(v, at);
  }
  cancelScheduledValues(): void {}
}
interface Sound {
  duration: number;
  length: number;
  numberOfChannels: number;
  sampleRate: number;
  file: boolean;
  getChannelData(c: number): Float32Array;
}
const nodes: Node[] = [];
class Node {
  readonly to: Node[] = [];
  readonly gain: Param;
  readonly pan: Param;
  readonly frequency: Param;
  readonly playbackRate: Param;
  readonly buffer: Sound | null;
  readonly loop: boolean;
  onended: (() => void) | null = null;
  endsAt = Infinity;
  playing = false;
  /** Connected to something, or not yet played */
  held = true;
  constructor(_ctx?: unknown, o: { gain?: number; pan?: number; frequency?: number; playbackRate?: number; buffer?: Sound; loop?: boolean } = {}) {
    this.gain = new Param(o.gain ?? 1);
    this.pan = new Param(o.pan ?? 0);
    this.frequency = new Param(o.frequency ?? 350);
    this.playbackRate = new Param(o.playbackRate ?? 1);
    this.buffer = o.buffer ?? null;
    this.loop = o.loop ?? false;
    nodes.push(this);
  }
  connect(n: Node): Node {
    this.to.push(n);
    return n;
  }
  disconnect(): void {
    this.to.length = 0;
    this.held = false;
  }
  start(at: number, offset = 0): void {
    if (offset < 0 || offset >= this.buffer!.duration) throw new Error(`started ${offset} s into ${this.buffer!.duration} s`);
    this.playing = true;
    if (!this.loop) this.endsAt = at + (this.buffer!.duration - offset) / this.playbackRate.value;
  }
  stop(at = ctx.currentTime): void {
    this.endsAt = Math.min(this.endsAt, at);
  }
}
const make = (numberOfChannels: number, length: number, sampleRate: number, file = false): Sound => {
  const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  return { numberOfChannels, length, sampleRate, duration: length / sampleRate, file, getChannelData: (c) => data[c] };
};
let buffers = 0;
const ctx = {
  currentTime: 0,
  state: "running",
  destination: null as unknown as Node,
  createBuffer: (c: number, n: number, rate: number) => (buffers++, make(c, n, rate, rate !== RATE)),
  decodeAudioData: async () => make(2, 27 * 8000, 8000, true),
};
ctx.destination = new Node();
const fetched: string[] = [];
let network = true;
Object.assign(globalThis, {
  AudioBufferSourceNode: Node,
  GainNode: Node,
  BiquadFilterNode: Node,
  StereoPannerNode: Node,
  fetch: async (url: string) => {
    fetched.push(url);
    return { ok: network, status: network ? 200 : 503, arrayBuffer: async () => new ArrayBuffer(0) };
  },
});
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const advance = (dt: number) => {
  ctx.currentTime += dt;
  for (const n of nodes) {
    if (!n.playing || n.endsAt > ctx.currentTime) continue;
    n.playing = false;
    n.onended?.();
  }
};
const playing = () => nodes.filter((n) => n.playing);
const levelOf = (n: Node): number => {
  let level = n.gain.value;
  for (let at: Node | undefined = n.to[0]; at; at = at.to[0]) level *= at.gain.value;
  return level;
};
/** Of a sound on its way out: the lowest filter it goes through (Hz) */
const heardTo = (n: Node): number => {
  let hz = Infinity;
  for (let at: Node | undefined = n; at; at = at.to[0]) if (at.frequency.value > 350) hz = Math.min(hz, at.frequency.value);
  return hz;
};

const DT = 1 / 60;
const context = ctx as unknown as AudioContext;
const output = new Node();
const base: HillCrowdFrame = { context, output: output as unknown as AudioNode, active: true, density: 1, passing: 0, inside: false, rain: 0, dt: DT };
let seed = 11;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const run = async (sound: HillCrowdSound, seconds: number, o: Partial<HillCrowdFrame> = {}, eachFrame?: () => void) => {
  for (let t = 0; t < seconds; t += DT) {
    eachFrame?.();
    sound.update({ ...base, ...o });
    await settle();
    advance(DT);
  }
};

async function drive(): Promise<void> {
  const sound = new HillCrowdSound(random);
  const before = nodes.length;
  sound.cheer(1);
  sound.whistle();
  sound.update({ ...base, context: null, output: null });
  await run(sound, 0.5, { active: false });
  ctx.state = "suspended";
  await run(sound, 0.2);
  ctx.state = "running";
  check("before the hill is on the screen, or without sound, nothing is made or fetched", nodes.length === before && fetched.length === 0 && buffers === 0);

  await run(sound, 3, { density: 0 });
  check("on an empty road the sounds are got ready and nothing plays", playing().length === 0 && fetched.length === 0 && buffers > 5, `${buffers} buffers`);
  const ready = buffers;
  await run(sound, 3);
  const loops = () => playing().filter((n) => n.loop);
  const murmur = () => loops().filter((n) => !n.buffer!.file);
  const recording = () => loops().filter((n) => n.buffer!.file);
  check("by the crowd its murmur is two of ours and the pavements' recording, asked for once", murmur().length === 2 && recording().length === 1 && fetched.length === 1 && fetched[0].includes("/audio/city/people."), fetched.join(" "));
  const calm = { level: levelOf(murmur()[0]), hz: heardTo(murmur()[0]), recording: levelOf(recording()[0]) };
  await run(sound, 1, { passing: 1 });
  const passed = { level: levelOf(murmur()[0]), hz: heardTo(murmur()[0]), recording: levelOf(recording()[0]) };
  check("a car that goes by makes it louder and brighter", calm.level > 0 && passed.level > 2 * calm.level && passed.hz > 2 * calm.hz && passed.recording > 1.3 * calm.recording, `${(20 * Math.log10(passed.level / calm.level)).toFixed(1)} dB`);
  await run(sound, 0.2, { passing: 1, inside: true });
  check("... less so from inside", levelOf(murmur()[0]) < 0.7 * passed.level && heardTo(murmur()[0]) < calm.hz);
  await run(sound, 1, { density: 0 });
  check("... and past the last of them there is nothing", loops().every((n) => levelOf(n) < 1e-9));
  check("everything of it stays well under the engine (0.18 rms)", passed.level * LOUD * Math.SQRT2 + passed.recording * 0.035 < 0.18 / 2.5, `${(passed.level * LOUD * Math.SQRT2 + passed.recording * 0.035).toFixed(3)} rms at the most`);

  // A minute of cars
  let [most, heard] = [0, 0];
  const from = nodes.length;
  await run(sound, 60, { passing: 1 }, () => void (most = Math.max(most, playing().filter((n) => !n.loop).length)));
  heard = nodes.slice(from).filter((n) => n.buffer && !n.loop).length;
  check("a minute of cars: shouts and clapping, a handful at a time", heard > 60 && heard < 250 && most > 1 && most <= 7, `${heard} heard, ${most} at once at the most`);
  await run(sound, 8, { density: 0 });
  check("... each let go once it is over", nodes.slice(from).every((n) => !n.held), `${nodes.slice(from).length} nodes made and released`);
  await run(sound, 1);
  const frozen = nodes.length;
  sound.update({ ...base, passing: 1, dt: 40 });
  check("a frozen tab comes back to one frame's worth", nodes.length - frozen <= 3 + 2, `${nodes.length - frozen} nodes`);
  await run(sound, 8, { density: 0 });

  // What is heard once
  const cue = async (play: () => void, o: Partial<HillCrowdFrame> = {}) => {
    await run(sound, 0.3, { density: 0, ...o });
    const first = nodes.length;
    play();
    await run(sound, DT / 2, { density: 0, ...o });
    const sources = nodes.slice(first).filter((n) => n.buffer);
    const [level, at] = [Math.max(0, ...sources.map(levelOf)), ctx.currentTime];
    const ends = Math.max(at, ...sources.map((n) => n.endsAt)) - at;
    await run(sound, 8, { density: 0, ...o });
    return { sources: sources.length, level, ends, gone: nodes.slice(first).every((n) => !n.held && !n.playing), made: nodes.length - first };
  };
  const [big, small, none] = [await cue(() => sound.cheer(1)), await cue(() => sound.cheer(0.2)), await cue(() => sound.cheer(0))];
  check("a big cheer is hands and voices for 6 s, a small one a few hands for 4, none is none", big.sources === 2 && small.sources === 1 && none.sources === 0 && big.level > 2 * small.level && Math.abs(big.ends - 6) < 0.4 && Math.abs(small.ends - 3.6) < 0.3, `${big.ends.toFixed(1)} s, ${small.ends.toFixed(1)} s`);
  const [whistle, chime] = [await cue(() => sound.whistle()), await cue(() => sound.chime())];
  check("the whistle and the chime are heard once", whistle.sources === 1 && chime.sources === 1 && whistle.ends < 2 && chime.ends < 4);
  check("... and all of them leave nothing behind", [big, small, whistle, chime].every((c) => c.gone), [big, small, whistle, chime].map((c) => c.made).join(" + ") + " nodes");
  const wet = await cue(() => sound.cheer(1), { rain: 1 });
  check("in the rain fewer cheer", wet.level < big.level && wet.level > small.level);
  const many = nodes.length;
  let atOnce = 0;
  await run(sound, 5, { density: 0 }, () => {
    sound.cheer(1);
    sound.whistle();
    sound.chime();
    atOnce = Math.max(atOnce, playing().filter((n) => !n.loop).length);
  });
  check("asked for on every frame they replace each other, two of a kind at the most", atOnce <= 4 * 2 && nodes.length > many, `${atOnce} at once`);
  check("every buffer is made once", buffers - ready <= 1, `${buffers} buffers`); // (the recording's loop)

  await run(sound, 1);
  const rest = nodes.length;
  await run(sound, 10, { active: false }, () => {
    sound.cheer(1);
    sound.whistle();
  });
  check("paused or left, the murmur stops and nothing new is made", playing().length === 0 && nodes.length === rest);
  sound.whistle();
  sound.update(base);
  check("... a whistle asked for on the frame the hill is back is heard on it", playing().filter((n) => !n.loop).length === 1);
  await run(sound, 2);
  check("... and so is the murmur", murmur().length === 2 && recording().length === 1 && fetched.length === 1);
  await run(sound, 2, { passing: 1 }, () => sound.cheer(0.8));
  sound.dispose();
  sound.dispose();
  advance(0);
  check("the end of the drive leaves nothing playing or connected", nodes.slice(before).every((n) => !n.held && !n.playing), `${nodes.length - before} nodes in all`);

  // The menus': an output of their own
  const cues = new HillMenuCues(context, 0.5);
  const quiet = buffers;
  const start = nodes.length - 1;
  cues.whistle();
  const blown = playing();
  check("the menus' cues share the buffers and go straight to the speakers, at the player's volume", buffers === quiet && blown.length === 1 && blown[0].to[0].to[0].to[0] === ctx.destination && blown[0].to[0].to[0].gain.value === 0.2);
  cues.setVolume(0);
  check("... silent while muted", levelOf(blown[0]) === 0);
  cues.hush();
  advance(1);
  check("... and hushed as the screen is left", playing().length === 0);
  ctx.state = "suspended";
  cues.cheer(1);
  ctx.state = "running";
  check("a cue asked for while no sound runs does not come late", playing().length === 0);
  cues.cheer(1);
  cues.dispose();
  advance(0);
  check("... nothing of them stays either", nodes.slice(start).every((n) => !n.held && !n.playing));
  // A context of its own, without a frame to get ready in
  const other = { ...ctx, currentTime: 0 } as unknown as AudioContext;
  const early = new HillCues(other, output as unknown as AudioNode);
  early.chime();
  check("a cue nobody got ready for is made as it is asked for", playing().length === 1);
  let frames = 1;
  while (!early.prepare() && frames < 5000) frames++;
  check("... and the rest is made a little a frame", frames > 5 && frames < 5000, `${frames} frames`);
  early.dispose();

  // The network away
  network = false;
  fetched.length = 0;
  const alone = new HillCrowdSound(random);
  await run(alone, 4);
  check("without the recording the murmur is ours alone, and the file isn't asked for every frame", loops().length === 2 && fetched.length <= 2, `${fetched.length} requests`);
  alone.dispose();
}

const credits = readFileSync("CREDITS.md", "utf8");
check("the recording is credited", credits.split("\n").some((l) => l.includes("(`people`)") && l.includes("OGsoundFX") && l.includes("CC BY 4.0")));
check("no circuit downloads the crowd's sound with its own code", !/^import (?!type).*audio\/hill-crowd/m.test(readFileSync("src/lib/drive-session.ts", "utf8")));

void drive().then(() => {
  console.log(failed ? `\n${failed} hill crowd sound check(s) failed` : "\nall hill crowd sound checks passed");
  if (failed) process.exit(1);
});
