import { withBasePath } from "@/lib/base-path";

/**
 * The recordings a free-roam city is heard with (public/audio/city/, made by scripts/audio/build_city_sounds.py): each
 * is fetched the first time something wants it, so a day in the city never downloads its night.
 */
export type CitySample = "day" | "night" | "people" | "roll" | "horn" | CrashLayer;
/** Heard once from its start, not round and round */
export type CrashLayer = "thud" | "crunch" | "glass";
const ONCE: ReadonlySet<CitySample> = new Set<CrashLayer>(["thud", "crunch", "glass"]);

/**
 * The loops are files with more at both ends than is played: a compressed file's first and last moments differ from one
 * browser's decoder to the next, so the seam is made here. `EDGE_S` is cut off either end, and the last `FOLD_S` of what
 * is left fade into its first.
 */
export const EDGE_S = 0.15;
export const FOLD_S = 1.5;

/** The horn is a plain wav: this part of it (s) repeats while the driver presses, and what comes after is its echo */
export const HORN_LOOP = { start: 0.08548, end: 0.15502 };

/** A recording that did not come is asked for again after this long (s of the context) */
const RETRY_S = 20;

type Held = { buffer: AudioBuffer | null; retryAt: number };

export class CitySamples {
  private readonly held = new Map<CitySample, Held>();

  /** The recording, ready to play, or null until it is in */
  want(ctx: BaseAudioContext, name: CitySample): AudioBuffer | null {
    const held = this.held.get(name);
    if (held && (held.buffer || ctx.currentTime < held.retryAt)) return held.buffer;
    const now: Held = { buffer: null, retryAt: Infinity };
    this.held.set(name, now);
    void load(ctx, name).then(
      (buffer) => void (now.buffer = buffer),
      () => void (now.retryAt = ctx.currentTime + RETRY_S)
    );
    return null;
  }
}

async function load(ctx: BaseAudioContext, name: CitySample): Promise<AudioBuffer> {
  const bytes = async (ext: string) => {
    const res = await fetch(withBasePath(`/audio/city/${name}.${ext}`));
    if (!res.ok) throw new Error(`${res.status} for ${name}.${ext}`);
    return ctx.decodeAudioData(await res.arrayBuffer());
  };
  if (name === "horn") return bytes("wav");
  // Opus in Ogg where the browser reads it, else MP3 (Safari before 18.4)
  const buffer = await bytes("ogg").catch(() => bytes("mp3"));
  return ONCE.has(name) ? buffer : seamless(ctx, buffer);
}

/** The recording with its end faded into its start (equal power): played round and round it has no seam */
export function seamless(ctx: BaseAudioContext, from: AudioBuffer): AudioBuffer {
  const edge = Math.round(EDGE_S * from.sampleRate);
  const fold = Math.round(FOLD_S * from.sampleRate);
  const length = from.length - 2 * edge - fold;
  if (length <= fold) return from;
  const out = ctx.createBuffer(from.numberOfChannels, length, from.sampleRate);
  for (let c = 0; c < from.numberOfChannels; c++) {
    const [a, b] = [from.getChannelData(c), out.getChannelData(c)];
    b.set(a.subarray(edge, edge + length));
    for (let i = 0; i < fold; i++) {
      const t = ((i / fold) * Math.PI) / 2;
      b[i] = a[edge + i] * Math.sin(t) + a[edge + length + i] * Math.cos(t);
    }
  }
  return out;
}
