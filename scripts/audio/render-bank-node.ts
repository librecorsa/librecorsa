/**
 * Renders a car's sound bank through the game's own player (`Lc26SoundBank` in `src/lib/sim/lc26-audio.ts`) in Node, on
 * a small stand-in for the parts of Web Audio the player uses: no browser is started. `render-bank-drive.ts` does the
 * same on Chromium's OfflineAudioContext and is the reference; this one is for measuring and listening while a bank is
 * being worked on, and for machines without a browser.
 *
 * What it stands in for: gains, biquads, looped and one-shot buffer sources (linear interpolation between samples, as
 * Chromium's), `setTargetAtTime`. No AudioWorklet, so a `granular` bank plays its loops.
 *
 *   npx tsx scripts/audio/render-bank-node.ts --bank <dir> --limiter 8000 --view int --out x.wav \
 *     (--csv <trace.csv> [--from 0 --to 40] | --steady <rpm>:<throttle>:<seconds>[:gear[:kmh]][,...])
 *     [--seed 7] [--pops amg] [--channel 0|1]
 *
 * `--steady` holds each state in turn, a hard step between them; the trace is `render-bank-drive.ts`'s. The output is
 * mono (a stereo file mixed down); `--channel` renders one side of the stereo files instead, so two runs of one seed
 * are the left and the right of a stereo render (every node is the same for both).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Lc26SoundBank, type SoundBankPopTuning } from '../../src/lib/sim/lc26-audio';

const RATE = 48000;
/** Ten blocks to a 60 Hz frame */
const BLOCK = 80;

/** `AMG_GT3_POP_TUNING`, which the LC-GT3 shares (its module pulls the whole simulation in) */
const AMG_POPS: Partial<SoundBankPopTuning> = {
  downshiftGain: 0.19,
  liftGain: 0.2,
  crackleGain: 0.14,
  gainJitter: [0.76, 1.12],
  pitchRange: [0.91, 1.09],
  downshiftChance: 0.35,
  downshiftDelayRangeS: [0.035, 0.105],
  cooldownRangeS: [0.24, 0.44],
  liftCooldownS: 0.38,
  maxLiftBurstCount: 2,
  liftBurstGapRangeS: [0.11, 0.24],
  crackleRatePerS: 1.4,
  liftTimerOnDownshiftS: 0.4,
};

class Param {
  private v: number;
  private target: number;
  private tau = 0;
  constructor(v: number) {
    this.v = this.target = v;
  }
  get value(): number {
    return this.v;
  }
  set value(x: number) {
    this.v = this.target = x;
  }
  setTargetAtTime(x: number, _t: number, tau: number): void {
    this.target = x;
    this.tau = Math.max(1e-6, tau);
  }
  setValueAtTime(x: number): void {
    this.value = x;
  }
  cancelScheduledValues(): void {
    this.target = this.v;
  }
  /** Fills a block with the value sample by sample, and moves on */
  fill(out: Float64Array): void {
    if (this.v === this.target) {
      out.fill(this.v);
      return;
    }
    const k = Math.exp(-1 / (this.tau * RATE));
    let d = this.v - this.target;
    for (let i = 0; i < BLOCK; i++) {
      out[i] = this.target + d;
      d *= k;
    }
    this.v = Math.abs(d) < 1e-9 ? this.target : this.target + d;
  }
}

class Ctx {
  sampleRate = RATE;
  frame = 0;
  state = 'running';
  sources = new Set<Source>();
  destination = new Node_(this);
  get currentTime(): number {
    return this.frame / RATE;
  }
  createGain() {
    return new Gain(this);
  }
  createBiquadFilter() {
    return new Biquad(this);
  }
  createBufferSource() {
    return new Source(this);
  }
  async decodeAudioData(data: ArrayBuffer) {
    const file = Buffer.from(data);
    // The channel count in the Vorbis identification header (0: not a Vorbis file, left to ffmpeg)
    const head = file.indexOf('\x01vorbis');
    const channels = head < 0 ? 0 : file[head + 11];
    // (ffmpeg's own down-mix of floats adds the two sides at 0.707 each, 3 dB louder than either: mixed here instead)
    const mix = channels ? [] : ['-ac', '1'];
    const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', ...mix, '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], {
      input: file,
      maxBuffer: 1 << 28,
    });
    if (r.status !== 0) throw new Error(String(r.stderr));
    let pcm = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.byteLength));
    if (channels > 1) {
      const sides = pcm;
      pcm = new Float32Array(sides.length / channels);
      for (let i = 0; i < pcm.length; i++) {
        const at = i * channels;
        pcm[i] = channel < 0 ? (sides[at] + sides[at + 1]) / 2 : sides[at + Math.min(channel, channels - 1)];
      }
    }
    return { duration: pcm.length / RATE, length: pcm.length, sampleRate: RATE, numberOfChannels: 1, getChannelData: () => pcm };
  }
  render(out: Float32Array, at: number): void {
    const y = this.destination.pull();
    for (let i = 0; i < BLOCK; i++) out[at + i] = y[i];
    this.frame += BLOCK;
    for (const s of [...this.sources]) if (s.ended) {
      this.sources.delete(s);
      s.onended?.();
    }
  }
}

class Node_ {
  protected inputs = new Set<Node_>();
  protected outs = new Set<Node_>();
  protected buf = new Float64Array(BLOCK);
  private at = -1;
  constructor(protected ctx: Ctx) {}
  connect(n: Node_) {
    n.inputs.add(this);
    this.outs.add(n);
    return n;
  }
  disconnect() {
    for (const o of this.outs) o.inputs.delete(this);
    this.outs.clear();
  }
  protected mixed(): Float64Array {
    const y = this.buf.fill(0);
    for (const n of this.inputs) {
      const x = n.pull();
      for (let i = 0; i < BLOCK; i++) y[i] += x[i];
    }
    return y;
  }
  protected process(): Float64Array {
    return this.mixed();
  }
  pull(): Float64Array {
    if (this.at !== this.ctx.frame) {
      this.at = this.ctx.frame;
      this.process();
    }
    return this.buf;
  }
}

const scratch = new Float64Array(BLOCK);
/** `--channel`: the side of the stereo files rendered; -1, their average */
let channel = -1;

class Gain extends Node_ {
  gain = new Param(1);
  protected process() {
    const y = this.mixed();
    this.gain.fill(scratch);
    for (let i = 0; i < BLOCK; i++) y[i] *= scratch[i];
    return y;
  }
}

class Biquad extends Node_ {
  type = 'lowpass';
  frequency = new Param(350);
  Q = new Param(1);
  gain = new Param(0);
  private s = [0, 0, 0, 0];
  protected process() {
    const y = this.mixed();
    this.frequency.fill(scratch);
    const hz = Math.min(RATE / 2, Math.max(1, scratch[BLOCK - 1]));
    this.Q.fill(scratch);
    const Q = scratch[BLOCK - 1];
    this.gain.fill(scratch);
    const A = Math.pow(10, scratch[BLOCK - 1] / 40);
    const w = (2 * Math.PI * hz) / RATE;
    const c = Math.cos(w);
    const sn = Math.sin(w);
    let b: number[];
    let a: number[];
    if (this.type === 'lowpass' || this.type === 'highpass') {
      if (hz >= RATE / 2) return y; // (Web Audio: a low-pass at Nyquist passes everything)
      const al = sn / (2 * Math.pow(10, Q / 20));
      const k = this.type === 'lowpass' ? 1 - c : 1 + c;
      b = this.type === 'lowpass' ? [k / 2, k, k / 2] : [k / 2, -k, k / 2];
      a = [1 + al, -2 * c, 1 - al];
    } else if (this.type === 'peaking') {
      const al = sn / (2 * Q);
      b = [1 + al * A, -2 * c, 1 - al * A];
      a = [1 + al / A, -2 * c, 1 - al / A];
    } else if (this.type === 'highshelf') {
      const al = (sn / 2) * Math.SQRT2;
      const r = 2 * Math.sqrt(A) * al;
      b = [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r)];
      a = [A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r];
    } else throw new Error(`biquad ${this.type}`);
    const [b0, b1, b2] = b.map((v) => v / a[0]);
    const a1 = a[1] / a[0];
    const a2 = a[2] / a[0];
    let [x1, x2, y1, y2] = this.s;
    for (let i = 0; i < BLOCK; i++) {
      const x = y[i];
      const o = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = o;
      y[i] = o;
    }
    this.s = [x1, x2, y1, y2];
    return y;
  }
}

class Source extends Node_ {
  buffer: { getChannelData(c: number): Float32Array; duration: number } | null = null;
  loop = false;
  playbackRate = new Param(1);
  onended: (() => void) | null = null;
  ended = false;
  private pos = 0;
  private from = Infinity;
  private until = Infinity;
  start(when = 0, offset = 0) {
    this.from = Math.max(when, this.ctx.currentTime);
    this.pos = offset * RATE;
    this.ctx.sources.add(this);
  }
  stop(when = 0) {
    this.until = Math.max(when, this.ctx.currentTime);
  }
  protected process() {
    const y = this.buf.fill(0);
    this.playbackRate.fill(scratch);
    const x = this.buffer?.getChannelData(0);
    if (!x || this.ended) return y;
    const n = x.length;
    for (let i = 0; i < BLOCK; i++) {
      const t = (this.ctx.frame + i) / RATE;
      if (t < this.from) continue;
      if (t >= this.until || (!this.loop && this.pos >= n - 1)) {
        this.ended = true;
        break;
      }
      const k = Math.floor(this.pos);
      const f = this.pos - k;
      y[i] = x[k % n] * (1 - f) + x[(k + 1) % n] * f;
      this.pos += scratch[i];
      if (this.loop && this.pos >= n) this.pos -= n;
    }
    return y;
  }
}

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  if (fallback === undefined) throw new Error(`--${name} is required`);
  return fallback;
}

const mulberry = (seed0: number) => {
  let s = seed0 >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Row {
  rpm: number;
  throttle: number;
  gear: number;
  kmh: number;
  shaftRadS?: number;
  shaftNm?: number;
}

function inputsFromTrace(path: string): Row[] {
  const [head, ...lines] = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  const rows = lines.map((l) => l.split(',').map(Number));
  const col = (k: string) => cols.indexOf(k);
  const from = Number(arg('from', String(rows[0][0])));
  const to = Number(arg('to', String(rows[rows.length - 1][0])));
  const out: Row[] = [];
  let k = 0;
  for (let i = 0; i <= Math.floor((to - from) * 60); i++) {
    const t = from + i / 60;
    while (k + 1 < rows.length && rows[k + 1][0] <= t) k++;
    const a = rows[k];
    const b = rows[Math.min(k + 1, rows.length - 1)];
    const f = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
    const at = (c: string) => a[col(c)] + (b[col(c)] - a[col(c)]) * f;
    out.push({
      rpm: at('rpm'),
      throttle: a[col('throttle')],
      gear: a[col('gear')],
      kmh: at('kmh'),
      ...(col('shaftRadS') >= 0 ? { shaftRadS: at('shaftRadS'), shaftNm: at('shaftNm') } : {}),
    });
  }
  return out;
}

const inputsFromStates = (spec: string): Row[] =>
  spec.split(',').flatMap((s) => {
    const [rpm, throttle, seconds, gear = 3, kmh = 0] = s.split(':').map(Number);
    return Array.from({ length: Math.round(seconds * 60) }, () => ({ rpm, throttle, gear, kmh }));
  });

function writeWav(path: string, x: Float32Array): void {
  const buf = Buffer.alloc(44 + x.length * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + x.length * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(x.length * 4, 40);
  Buffer.from(x.buffer).copy(buf, 44);
  writeFileSync(path, buf);
}

async function main(): Promise<void> {
  const dir = resolve(arg('bank'));
  const view = arg('view', 'ext') as 'ext' | 'int';
  const limiterRpm = Number(arg('limiter', '8000'));
  channel = Number(arg('channel', '-1'));
  const seed = Number(arg('seed', '7'));
  const steady = arg('steady', '');
  const rows = steady ? inputsFromStates(steady) : inputsFromTrace(resolve(arg('csv')));
  let loading = 0;
  globalThis.fetch = (async (url: string) => {
    const file = join(dir, String(url).replace(/^.*\/audio\//, ''));
    if (!existsSync(file)) return { ok: false, status: 404 };
    const data = readFileSync(file);
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(data.toString('utf8')),
      arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    };
  }) as unknown as typeof fetch;
  const ctx = new Ctx();
  const decode = ctx.decodeAudioData.bind(ctx);
  ctx.decodeAudioData = async (d) => {
    loading++;
    try {
      return await decode(d);
    } finally {
      loading--;
    }
  };
  Math.random = mulberry(seed + 1);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bank = new Lc26SoundBank(ctx as any, ctx.destination as any, '/audio/', arg('pops', '') === 'amg' ? AMG_POPS : {}, mulberry(seed));
  if (!(await bank.load(view))) throw new Error('the bank did not load');
  // The one-shots, the transmission and the other view follow in the background
  for (let still = 0; still < 20; still = loading === 0 ? still + 1 : 0) await new Promise((r) => setTimeout(r, 10));
  const PER_FRAME = RATE / 60;
  const out = new Float32Array(rows.length * PER_FRAME + Math.ceil((0.6 * RATE) / BLOCK) * BLOCK);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    bank.update(
      {
        rpm: r.rpm,
        throttle: r.throttle,
        pedal: r.throttle,
        gear: r.gear,
        speedKmh: r.kmh,
        boostBarGauge: 0,
        view,
        limiterRpm,
        ...(r.shaftRadS !== undefined ? { driveshaftRadS: r.shaftRadS, driveshaftTorqueNm: r.shaftNm } : {}),
      },
      1 / 60
    );
    for (let b = 0; b < PER_FRAME; b += BLOCK) ctx.render(out, i * PER_FRAME + b);
  }
  for (let b = rows.length * PER_FRAME; b + BLOCK <= out.length; b += BLOCK) ctx.render(out, b);
  writeWav(resolve(arg('out')), out);
  let peak = 0;
  let sum = 0;
  for (const v of out) {
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  console.log(`${arg('out')}: ${(out.length / RATE).toFixed(1)} s, peak ${(20 * Math.log10(peak + 1e-12)).toFixed(1)}, rms ${(10 * Math.log10(sum / out.length + 1e-20)).toFixed(1)} dBFS`);
}

void main();
