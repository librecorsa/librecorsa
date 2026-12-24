/**
 * Encodes the soundtrack's light copies (music-catalog.ts musicLiteUrl): each MP3 in public/music as HE-AAC at 64 kbps
 * in public/music/lite/<id>.m4a, about half its size, for phones, data saving and slow connections (bgm-controller.ts
 * preferLiteMusic). Apple's encoder (afconvert, macOS) does it: the best HE-AAC encoder there is, and the one the iPhones
 * playing these files decode against. A copy already newer than its MP3 is kept. Each copy is checked against its MP3:
 * the same length (within 0.3 s) and loudness (within 0.5 LU), so the catalogue's trims hold for both.
 * Upload the copies with the MP3s: node scripts/site/upload-hosted.mjs public/music/lite
 * Run: npx tsx scripts/audio/music-lite.ts [--force]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MUSIC_TRACKS } from '../../src/lib/audio/music-catalog';

const DIR = join(__dirname, '../../public/music');
const OUT = join(DIR, 'lite');
const BITRATE = 64000;
const force = process.argv.includes('--force');

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).slice(-400)}`);
  return `${r.stdout}${r.stderr}`;
}

const durationS = (file: string) => Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).trim());

function lufs(file: string): number {
  const out = run('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-af', 'ebur128', '-f', 'null', '-']);
  const summary = out.slice(out.lastIndexOf('Summary:'));
  return Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1]);
}

if (process.platform !== 'darwin') {
  console.error('music-lite needs macOS (afconvert, Apple\'s HE-AAC encoder)');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });
let before = 0;
let after = 0;
let bad = 0;
for (const track of MUSIC_TRACKS) {
  const src = join(DIR, `${track.id}.mp3`);
  const dst = join(OUT, `${track.id}.m4a`);
  if (!existsSync(src)) {
    console.warn(`  --  ${track.id}: no MP3 in public/music (hosted, not committed): skipped`);
    continue;
  }
  if (force || !existsSync(dst) || statSync(dst).mtimeMs < statSync(src).mtimeMs) {
    run('afconvert', ['-f', 'm4af', '-d', 'aach', '-b', String(BITRATE), '-q', '127', '-s', '3', src, dst]);
  }
  const dLen = Math.abs(durationS(dst) - durationS(src));
  const dLoud = Math.abs(lufs(dst) - lufs(src));
  const ok = dLen <= 0.3 && dLoud <= 0.5;
  if (!ok) bad++;
  const a = statSync(src).size;
  const b = statSync(dst).size;
  before += a;
  after += b;
  console.log(
    `  ${ok ? 'ok' : 'BAD'}  ${track.id.padEnd(28)} ${(a / 1e6).toFixed(1).padStart(5)} MB -> ${(b / 1e6).toFixed(1).padStart(4)} MB` +
      `  (length ${dLen.toFixed(2)} s off, loudness ${dLoud.toFixed(2)} LU off)`
  );
}
console.log(`\n${(before / 1e6).toFixed(0)} MB of MP3s -> ${(after / 1e6).toFixed(0)} MB of light copies (${((100 * after) / Math.max(1, before)).toFixed(0)}%)`);
if (bad) {
  console.error(`${bad} light copies differ from their MP3s`);
  process.exit(1);
}
