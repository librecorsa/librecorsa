/** Players' laps on the AI grid as scripts/ai/fetch-player-laps.ts keeps them: no names, no lap ids, local only. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REALISM_REF } from './references';

export const PLAYER_LAPS_DIR = join(REALISM_REF, 'player-laps');

export interface PlayerLap {
  car: string;
  /** The physics version it was driven on (`PHYSICS_VERSION` then) */
  version: number;
  lapS: number;
  input: string;
  /** Across the road at each grid point (m, + right); NaN where the lap has a gap */
  n: Float64Array;
  /** m/s */
  v: Float64Array;
  /** 0..1 */
  throttle: Float64Array;
  brake: Float64Array;
}

const GAP = -32768;
const pack = (a: Float64Array, scale: number) => Buffer.from(Int16Array.from(a, (x) => (Number.isFinite(x) ? Math.max(-32767, Math.min(32767, Math.round(x * scale))) : GAP)).buffer).toString('base64');
const unpack = (s: string, scale: number) => {
  const b = Buffer.from(s, 'base64');
  return Float64Array.from(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), (x) => (x === GAP ? NaN : x / scale));
};
const pack8 = (a: Float64Array) => Buffer.from(Uint8Array.from(a, (x) => (Number.isFinite(x) ? Math.max(0, Math.min(200, Math.round(x * 200))) : 255))).toString('base64');
const unpack8 = (s: string) => Float64Array.from(Buffer.from(s, 'base64'), (x) => (x === 255 ? NaN : x / 200));

export const encodeLap = (l: PlayerLap): string => JSON.stringify({ car: l.car, ver: l.version, lapS: l.lapS, input: l.input, n: pack(l.n, 1000), v: pack(l.v, 200), th: pack8(l.throttle), br: pack8(l.brake) });

/** Every lap kept of a circuit, fastest first; none where it was not fetched */
export function playerLaps(trackId: string): PlayerLap[] {
  const file = join(PLAYER_LAPS_DIR, `${trackId}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const r = JSON.parse(row) as { car: string; ver: number; lapS: number; input: string; n: string; v: string; th: string; br: string };
      return { car: r.car, version: r.ver, lapS: r.lapS, input: r.input, n: unpack(r.n, 1000), v: unpack(r.v, 200), throttle: unpack8(r.th), brake: unpack8(r.br) };
    })
    .sort((a, b) => a.lapS - b.lapS);
}
