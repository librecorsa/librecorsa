/**
 * Renders a car's sound bank along a drive trace through the game's own player (`Lc26SoundBank` in
 * `src/lib/sim/lc26-audio.ts`) on Chromium's OfflineAudioContext: the loops, the shift and lift envelopes, the
 * one-shots and the per-view tone exactly as the game mixes them, updated at 60 Hz from the trace (as CarAudio does
 * from the physics' telemetry: the revs, the pedal, the gear, the road speed and, where the trace has them, the
 * driveshafts). The player's random choices (which one-shot, pop or not) come from a seeded generator, so two banks
 * rendered with the same seed along the same trace differ only by their files.
 *
 * Needs Playwright's Chromium (npx playwright-core install chromium) and ffmpeg on the PATH for `--mp3`.
 *
 *   npx tsx scripts/audio/render-bank-drive.ts --car lc-gt3 --bank public/cars/lc-gt3/audio \
 *     --csv scripts/audio/engine-sim/lc-gt3-drive.csv --view int --out drive-int.wav [--from 0 --to 40] [--seed 7]
 *     [--fps 60] [--mp3]
 *
 * The trace: `t,rpm,throttle,gear,kmh` every 10 ms (scripts/physics/lc-gt3-drive-trace.ts writes it), with optional
 * `shaftRadS,shaftNm` columns (the driveshafts' mean speed and torque) and `tcActive,tcCut` (the traction control
 * cutting and its cut, scripts/physics/mtr-496r-drive-trace.ts): as CarAudio hands them over, the cut taken off the
 * throttle and the cut's sound under the car's `tcSoundMinKmh`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright-core';
import type { CarSoundSource } from '../../src/lib/sim/CarAudio';
import { AMG_GT3_SOUND } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { BMW_M6_GT3_SOUND } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { LC_GT3_SOUND } from '../../src/lib/sim/gt3/LcGt3Sim';
import { LC26_ENGINE } from '../../src/lib/sim/lc26-data';
import { MTR_496R_SOUND } from '../../src/lib/sim/proto/Mtr496rSim';
import { ZONDA_C12R_SOUND } from '../../src/lib/sim/proto/ZondaC12rSim';
import { AUDI_RS5_DTM_SOUND } from '../../src/lib/sim/rs5-dtm-sound';

const SOUNDS: Record<string, CarSoundSource> = {
  'lc-gt3': LC_GT3_SOUND,
  'amg-gt3': AMG_GT3_SOUND,
  'bmw-m6-gt3': BMW_M6_GT3_SOUND,
  'mtr-496r': MTR_496R_SOUND,
  'audi-rs5-dtm': AUDI_RS5_DTM_SOUND,
  // Other banks, so a change to the player can be rendered against them (the trace's revs as they are)
  lc26: { id: 'lc26', assetDir: '', limiterRpm: LC26_ENGINE.limiterRpm },
  'f12026-ford': { id: 'f12026', assetDir: '', limiterRpm: 12500 },
  'zonda-c12r': ZONDA_C12R_SOUND,
};

const RATE = 48000;
const ROOT = resolve(__dirname, '../..');

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  if (fallback === undefined) throw new Error(`--${name} is required`);
  return fallback;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

interface TraceRow {
  t: number;
  rpm: number;
  throttle: number;
  gear: number;
  kmh: number;
  shaftRadS?: number;
  shaftNm?: number;
  tcActive?: number;
  tcCut?: number;
}

function readTrace(path: string): TraceRow[] {
  const [head, ...lines] = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((line) => {
    const v = line.split(',').map(Number);
    const at = (k: string) => (cols.indexOf(k) >= 0 ? v[cols.indexOf(k)] : undefined);
    return {
      t: at('t')!,
      rpm: at('rpm')!,
      throttle: at('throttle')!,
      gear: at('gear')!,
      kmh: at('kmh')!,
      shaftRadS: at('shaftRadS'),
      shaftNm: at('shaftNm'),
      tcActive: at('tcActive'),
      tcCut: at('tcCut'),
    };
  });
}

/** 32-bit float WAV: the player's mix as it is, peaks over full scale included */
function writeWav(path: string, channels: Float32Array[]): void {
  const n = channels[0].length;
  const ch = channels.length;
  const buf = Buffer.alloc(44 + n * ch * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * ch * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * ch * 4, 28);
  buf.writeUInt16LE(ch * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * ch * 4, 40);
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) buf.writeFloatLE(channels[c][i], 44 + (i * ch + c) * 4);
  writeFileSync(path, buf);
}

/** The player bundled for the page: `Lc26SoundBank` on `window.LC26` */
function bundlePlayer(): string {
  const out = buildSync({
    stdin: {
      contents: "export { Lc26SoundBank } from './src/lib/sim/lc26-audio';",
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'LC26',
    write: false,
    platform: 'browser',
    target: 'es2020',
    alias: { '@': join(ROOT, 'src') },
    define: { 'process.env.NEXT_PUBLIC_BASE_PATH': '""', 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  return out.outputFiles[0].text;
}

/** The browser to render in: `CHROMIUM_PATH`, a Mac's Playwright download, or (undefined) the one Playwright finds */
function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const p = join(
    homedir(),
    'Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
  );
  return existsSync(p) ? p : undefined;
}

const PAGE_ORIGIN = 'http://localhost:4719';

const MIME: Record<string, string> = { '.json': 'application/json', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };

async function main(): Promise<void> {
  const carId = arg('car', 'lc-gt3');
  const sound = SOUNDS[carId];
  if (!sound) throw new Error(`--car: one of ${Object.keys(SOUNDS).join(', ')}`);
  const bankDir = resolve(arg('bank'));
  const trace = readTrace(resolve(arg('csv')));
  const view = arg('view', 'ext') as 'ext' | 'int';
  const out = resolve(arg('out'));
  const from = Number(arg('from', String(trace[0].t)));
  const to = Number(arg('to', String(trace[trace.length - 1].t)));
  const seed = Number(arg('seed', '7'));
  const fps = Number(arg('fps', '60'));
  const tail = 0.6;

  const browser = await chromium.launch({ executablePath: chromiumPath(), args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.log(`[page] ${m.text()}`);
    });
    // (tsx compiles the evaluated function with esbuild's name helper, which the page must have)
    const html = `<!doctype html><meta charset="utf-8"><script>var __name = (f) => f;</script><script>${bundlePlayer().replace(/<\/script/g, '<\\/script')}</script>`;
    // Served from localhost, a secure origin, so the page has an AudioWorklet (a `granular` bank's engine runs in one;
    // on another host it falls back to the loops without a word). Nothing is listening there: the route answers
    await page.route(`${PAGE_ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/' || url.pathname === '/index.html') {
        await route.fulfill({ status: 200, contentType: 'text/html', body: html });
        return;
      }
      const file = join(bankDir, decodeURIComponent(url.pathname.replace(/^\/audio\//, '')));
      if (!url.pathname.startsWith('/audio/') || !existsSync(file)) {
        await route.fulfill({ status: 404, body: '' });
        return;
      }
      await route.fulfill({ status: 200, contentType: MIME[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
    });
    await page.goto(`${PAGE_ORIGIN}/index.html`);

    const rpmScale = sound.physicsLimiterRpm ? sound.limiterRpm / sound.physicsLimiterRpm : 1;
    const frames = Math.floor((to - from) * fps);
    // One input per frame, read off the trace as the game reads its physics once a frame
    const inputs = [];
    let k = 0;
    for (let i = 0; i <= frames; i++) {
      const t = from + i / fps;
      while (k + 1 < trace.length && trace[k + 1].t <= t) k++;
      const a = trace[k];
      const b = trace[Math.min(k + 1, trace.length - 1)];
      const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
      const lerp = (x: number, y: number) => x + (y - x) * f;
      inputs.push({
        rpm: lerp(a.rpm, b.rpm) * rpmScale,
        // (CarAudio's: the pedal less the traction control's cut, whose sound waits for the car's tcSoundMinKmh)
        throttle: a.throttle * (1 - Math.min(1, Math.max(0, a.tcCut ?? 0))),
        pedal: a.throttle,
        tcActive: (a.tcActive ?? 0) > 0 && lerp(a.kmh, b.kmh) >= (sound.tcSoundMinKmh ?? 0),
        gear: a.gear,
        speedKmh: lerp(a.kmh, b.kmh),
        boostBarGauge: 0,
        view,
        limiterRpm: sound.limiterRpm,
        ...(a.shaftRadS !== undefined && b.shaftRadS !== undefined
          ? { driveshaftRadS: lerp(a.shaftRadS, b.shaftRadS), driveshaftTorqueNm: lerp(a.shaftNm ?? 0, b.shaftNm ?? 0) }
          : {}),
      });
    }

    const result = await page.evaluate(
      async ({ inputs, fps, tail, seed, view, popTuning, RATE }) => {
        // mulberry32: the player's one-shot and pop choices, the same for every bank rendered with this seed, and
        // (in place of Math.random) where each loop starts playing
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
        const rng = mulberry(seed);
        Math.random = mulberry(seed + 1);
        const length = Math.ceil(((inputs.length - 1) / fps + tail) * RATE);
        const ctx = new OfflineAudioContext(2, length, RATE);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const Bank = (window as any).LC26.Lc26SoundBank;
        // load() returns once the first view's loops are in; the one-shots, transmission and the other view decode in
        // the background and would land at a different point of the render each run. Count the decodes and wait for
        // all of them (none pending and none started for 1 s) before rendering
        let pending = 0;
        let done = 0;
        const decode = ctx.decodeAudioData.bind(ctx);
        ctx.decodeAudioData = ((data: ArrayBuffer) => {
          pending++;
          return decode(data).finally(() => {
            pending--;
            done++;
          });
        }) as typeof ctx.decodeAudioData;
        const bank = new Bank(ctx, ctx.destination, '/audio/', popTuning, rng);
        const ok = await bank.load(view);
        if (!ok) return { error: 'the bank did not load' };
        for (let last = -1, still = 0, waited = 0; still < 10 && waited < 600; waited++) {
          await new Promise((r) => setTimeout(r, 100));
          still = pending === 0 && done === last ? still + 1 : 0;
          last = done;
        }
        // The player lists each role's one-shots in the order their decodes finish, which varies from run to run, so
        // the seeded pick would land on a different file: put each list in a fixed order (by content) first
        const key = (b: AudioBuffer) => {
          const x = b.getChannelData(0);
          let h = b.length;
          for (let i = 0; i < x.length; i += 7) h = (h * 31 + Math.round(x[i] * 1e6)) % 2147483647;
          return h;
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const list of (bank as any).oneshots.values() as Iterable<AudioBuffer[]>) list.sort((a, b) => key(a) - key(b));
        const dt = 1 / fps;
        bank.update(inputs[0], dt);
        for (let i = 1; i < inputs.length; i++) {
          const at = i / fps;
          ctx.suspend(at).then(() => {
            bank.update(inputs[i], dt);
            ctx.resume();
          });
        }
        const buf = await ctx.startRendering();
        return { channels: [Array.from(buf.getChannelData(0)), Array.from(buf.getChannelData(1))] };
      },
      { inputs, fps, tail, seed, view, popTuning: sound.popTuning ?? {}, RATE }
    );
    if ('error' in result) throw new Error(result.error);
    const channels = result.channels!.map((c) => Float32Array.from(c));
    let peak = 0;
    let sum = 0;
    for (const c of channels) for (const v of c) (peak = Math.max(peak, Math.abs(v))), (sum += v * v);
    writeWav(out, channels);
    const rmsDb = 10 * Math.log10(sum / (channels.length * channels[0].length) + 1e-20);
    console.log(`${out}: ${(channels[0].length / RATE).toFixed(2)} s, peak ${(20 * Math.log10(peak + 1e-12)).toFixed(1)} dBFS, rms ${rmsDb.toFixed(1)} dBFS`);
    if (flag('mp3')) {
      spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', out, '-b:a', '192k', out.replace(/\.wav$/, '.mp3')], { stdio: 'inherit' });
    }
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
