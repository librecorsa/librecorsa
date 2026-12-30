/**
 * What the people of a hill climb weekend sound like: a murmur beside the road that swells as a car goes by, with a shout
 * here and there and a few hands; applause and a cheer at the finish; the marshal's whistle before the count, and the
 * chime of the loudspeakers.
 *
 * Only the murmur has a recording in it (the pavements' `people`, city/samples.ts). Everything else is worked out here,
 * sample by sample, into buffers made once per context, a slice a frame: people who each clap in a time of their own, and
 * voices from a throat's pulses through a mouth's resonances. Playing one is then a source and a gain or two.
 *
 * `HillCrowdSound` is the drive's, on the car audio's output. `HillCues` plays the cheer, the whistle and the chime into
 * any output, and `HillMenuCues` straight to the speakers, for the screens the car audio is gated shut behind.
 */
import { CitySamples } from "./city/samples";

const clamp01 = (v: number): number => (v > 0 ? Math.min(v, 1) : 0);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => (t >= 1 ? 1 : t > 0 ? t * t * (3 - 2 * t) : 0);

// --- Levels -------------------------------------------------------------------------------------------------------------
// At the car audio's output, where the engine at full throttle is about 0.18 rms.

/** Every sound made here has this level (rms) over its loudest `LOUD_S`; the gains below are over it */
export const LOUD = 0.1;
export const LOUD_S = 0.3;

const LEVEL = {
  /** The murmur made here, where the crowd is thickest and nothing goes by */
  murmur: 0.11,
  /** The recording over it (its file is at 0.035 rms). It swells half as far: what stands out in it comes round again */
  recording: 0.4,
  /** One shout as a car goes by, at the nearest */
  shout: 0.6,
  /** The few who clap a car on its way */
  patter: 0.24,
  /** A full cheer: its hands and its voices */
  claps: 0.7,
  roar: 0.62,
  whistle: 0.7,
  chime: 0.55,
} as const;

/** The cues' gain in the menus, over the player's volume: about what the car audio's own gate leaves of them in the drive */
const MENU_GAIN = 0.4;

/** What a car's windows and helmet leave of it: how much, and up to where (Hz). The marshal stands beside the car */
const OUTSIDE = { gain: 1, hz: 16000 };
const CROWD_INSIDE = { gain: 0.68, hz: 1500 };
const NEAR_INSIDE = { gain: 0.7, hz: 3200 };

/** How much louder the murmur is with a car going by, and up to where it is heard (Hz): a crowd that shouts is brighter */
const SWELL = 1.9;
const CALM_HZ = 2200;
const STIRRED_HZ = 7000;
/** What the rain leaves of the crowd's noise and of its shouts: fewer came, and under umbrellas */
const RAIN_LEVEL = 0.45;
const RAIN_SHOUTS = 0.35;
/** The people turn to a car at once, and settle after it (s) */
const STIR_S = 0.14;
const SETTLE_S = 1.3;

/** Shouts a second, in the thickest crowd: with nothing going by, and as a car does */
const CALM_SHOUTS = 0.04;
const PASSING_SHOUTS = 3.2;
/** Shouts at once at the most */
const SHOUTS = 5;
/** Between two rounds of clapping for the cars going by (s) */
const PATTER_EVERY_S = [3.5, 7] as const;
/** The same cue again sooner than this (s) is one cue */
const CUE_GAP_S = 0.3;

/**
 * How near and how fast a car goes by, or the people go by the car (0..1): full at 40 m/s right beside the road, half of
 * that 14 m from it
 */
export const passingBy = (speedMs: number, distanceM: number): number => clamp01((speedMs - 5) / 35) / (1 + (distanceM / 14) ** 2);

/** How far the people are stirred after `dt` s of `passing` */
export function stirred(was: number, passing: number, dt: number): number {
  const to = clamp01(passing);
  return to + (clamp01(was) - to) * Math.exp(-Math.max(dt, 0) / (to > was ? STIR_S : SETTLE_S));
}

/** The murmur's gain: 0 with nobody there, else more with the crowd, and with what goes by */
export const murmurGain = (density: number, stir: number, rain: number): number =>
  clamp01(density) ** 0.7 * (1 + SWELL * clamp01(stir) ** 1.3) * mix(1, RAIN_LEVEL, clamp01(rain));

/** Up to where the crowd is heard (Hz) */
export const murmurHz = (stir: number): number => CALM_HZ * (STIRRED_HZ / CALM_HZ) ** clamp01(stir);

export const shoutsPerS = (density: number, stir: number, rain: number): number =>
  clamp01(density) * mix(CALM_SHOUTS, PASSING_SHOUTS, clamp01(stir) ** 2) * mix(1, RAIN_SHOUTS, clamp01(rain));

/** What is heard of the crowd, and of what is close by, from inside a car or out of it */
export const heardFrom = (inside: boolean) => (inside ? { crowd: CROWD_INSIDE, near: NEAR_INSIDE } : { crowd: OUTSIDE, near: OUTSIDE });

/** The longest applause (s); a smaller cheer comes in later on it, when fewer still clap */
export const CLAPS_S = 6;
export const cheerSeconds = (level: number): number => mix(3, CLAPS_S, clamp01(level));
/** A cheer's hands and voices, as shares of their levels: a few hands for a small one, everybody for a big one */
export function cheerShares(level: number): { claps: number; roar: number } {
  const l = clamp01(level);
  return { claps: l === 0 ? 0 : mix(0.25, 1, l), roar: clamp01((l - 0.25) / 0.75) ** 1.2 };
}

// --- Making a sound -----------------------------------------------------------------------------------------------------

/** What is made here is at this rate (Hz): it all ends below 10 kHz, and every browser plays a buffer of it */
export const RATE = 24000;

type Rng = () => number;
/** Work done a slice at a time, each a millisecond or two: every `yield` may be the end of a frame's share */
type Work<T> = Generator<void, T>;
/** A long sound's samples are gone through this many at a time */
const SLICE = 1 << 14;

function rngOf(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One resonance, a formant of a mouth: what is far below it passes unchanged, what is above it dies away */
class Resonance {
  private a = 0;
  private b = 0;
  private c = 0;
  private y1 = 0;
  private y2 = 0;
  tune(hz: number, widthHz: number): void {
    const r = Math.exp((-Math.PI * widthHz) / RATE);
    this.b = 2 * r * Math.cos((2 * Math.PI * hz) / RATE);
    this.c = -r * r;
    this.a = 1 - this.b - this.c;
  }
  step(x: number): number {
    const y = this.a * x + this.b * this.y1 + this.c * this.y2;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** A second-order filter, as Web Audio's of the same name */
class Filter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(type: "lowpass" | "highpass" | "bandpass" | "peaking", hz: number, q = 0.707, db = 0) {
    const w = (2 * Math.PI * hz) / RATE;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const g = type === "peaking" ? 10 ** (db / 40) : 1;
    const a0 = 1 + alpha / g;
    const [b0, b1, b2] =
      type === "lowpass"
        ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
        : type === "highpass"
          ? [(1 + cos) / 2, -1 - cos, (1 + cos) / 2]
          : type === "bandpass"
            ? [alpha, 0, -alpha]
            : [1 + alpha * g, -2 * cos, 1 - alpha * g];
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha / g) / a0;
  }
  step(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

const seconds = (s: number): Float32Array => new Float32Array(Math.round(s * RATE));

/** Adds a sound to `out` from `atS` on, played at `rate`; past the end it goes on at the start if `round` */
function lay(out: Float32Array, sound: Float32Array, atS: number, rate: number, gain: number, round = false): void {
  let at = Math.max(0, Math.round(atS * RATE));
  if (round) at %= out.length;
  const n = Math.floor((sound.length - 1) / rate);
  for (let i = 0; i < n; i++, at++) {
    if (at >= out.length) {
      if (!round) return;
      at = 0;
    }
    const x = i * rate;
    const k = x | 0;
    out[at] += gain * (sound[k] + (sound[k + 1] - sound[k]) * (x - k));
  }
}

/** The level (rms, of the louder side) of its loudest `LOUD_S`, looked for in steps of a hundredth of a second */
export function loudest(sides: readonly Float32Array[]): number {
  const hop = RATE / 100;
  const hops = Math.max(1, Math.min(Math.round(LOUD_S * 100), Math.floor(sides[0].length / hop)));
  let most = 0;
  for (const x of sides) {
    const energy = new Float64Array(Math.floor(x.length / hop));
    for (let h = 0; h < energy.length; h++) {
      let sum = 0;
      for (let i = h * hop, end = i + hop; i < end; i++) sum += x[i] * x[i];
      energy[h] = sum;
    }
    for (let h = 0, sum = 0; h < energy.length; h++) {
      sum += energy[h] - (h >= hops ? energy[h - hops] : 0);
      most = Math.max(most, sum);
    }
  }
  return Math.sqrt(most / (hops * hop));
}

/** To `LOUD`, its two sides together */
function* levelled<T extends readonly Float32Array[]>(sides: T): Work<T> {
  const k = LOUD / (loudest(sides) || 1);
  for (const x of sides) {
    if (x.length > SLICE) yield;
    for (let i = 0; i < x.length; i++) x[i] *= k;
  }
  return sides;
}

/** A sound heard once: no rumble or offset in it, and silence at both its ends */
function* finished<T extends readonly Float32Array[]>(sides: T, outS: number): Work<T> {
  for (const x of sides) {
    const still = new Filter("highpass", 90);
    const n = x.length;
    const [first, last] = [0.002 * RATE, outS * RATE];
    for (let i = 0; i < n; i++) {
      x[i] = still.step(x[i]) * ease(i / first) * ease((n - 1 - i) / last);
      if (i % SLICE === SLICE - 1) yield;
    }
  }
  return yield* levelled(sides);
}

/** All of it at once */
export function all<T>(work: Work<T>): T {
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}

// --- Voices -------------------------------------------------------------------------------------------------------------

/** The first three resonances of a man's mouth (Hz) */
const VOWEL = {
  oo: [340, 850, 2300],
  oh: [500, 900, 2450],
  ah: [760, 1250, 2550],
  a: [700, 1650, 2500],
  eh: [570, 1800, 2520],
  ee: [310, 2200, 2950],
} as const;
type Vowel = keyof typeof VOWEL;
const VOWELS = Object.keys(VOWEL) as Vowel[];
const WIDTHS = [110, 140, 230] as const;

interface Say {
  /** (s) */
  long: number;
  /** The pitch at its start, its height and its end (Hz) */
  hz: readonly [number, number, number];
  from: Vowel;
  to: Vowel;
  /** How much of it is breath (0..1) */
  breath: number;
  /** How hard the throat shuts: spoken about 0.75, shouted 0.9, which carries further up */
  effort: number;
  /** A smaller mouth resonates higher */
  size: number;
}

/** One voice, saying one syllable */
function voice(say: Say, rng: Rng): Float32Array {
  const out = seconds(say.long);
  const formants = Array.from({ length: 5 }, () => new Resonance());
  const [a, b] = [VOWEL[say.from], VOWEL[say.to]];
  let phase = rng();
  let hz = say.hz[0];
  let waver = 0;
  let last = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / out.length;
    if (i % 48 === 0) {
      waver += (rng() - 0.5) * 0.02 - waver * 0.12;
      hz = (t < 0.35 ? mix(say.hz[0], say.hz[1], ease(t / 0.35)) : mix(say.hz[1], say.hz[2], ease((t - 0.35) / 0.65))) * (1 + waver);
      const said = ease(t / 0.45);
      for (let k = 0; k < 3; k++) {
        // (sung above its first resonance, a mouth opens until it is the pitch's again)
        const at = mix(a[k], b[k], said) * say.size;
        formants[k].tune(k === 0 ? Math.max(at, hz * 1.05) : at, WIDTHS[k]);
      }
      formants[3].tune(3500 * say.size, 350);
      formants[4].tune(4600 * say.size, 600);
    }
    phase += hz / RATE;
    phase -= Math.floor(phase);
    // The air that leaves the throat: it opens slowly and shuts at once, and the breath goes through it while it is open
    const open = phase / 0.6;
    const pulse = open < 1 ? 2 * open - 3 * open * open : 0;
    const air = (1 - say.breath) * pulse + say.breath * (rng() * 2 - 1) * (open < 1 ? 0.9 : 0.35);
    let x = air - say.effort * last;
    last = air;
    for (const f of formants) x = f.step(x);
    out[i] = x * ease((t * say.long) / 0.05) * ease(((1 - t) * say.long) / Math.min(0.2, say.long / 2));
  }
  return all(finished([out], 0.01))[0];
}

/** What people shout at a car: whoops, yeahs, heys and ohs, men's and women's, and two that are more breath than voice */
const SHOUTED: readonly Say[] = [
  { long: 0.75, hz: [230, 480, 330], from: "oo", to: "oo", breath: 0.12, effort: 0.9, size: 1 },
  { long: 0.85, hz: [400, 760, 540], from: "oo", to: "oo", breath: 0.15, effort: 0.9, size: 1.16 },
  { long: 0.6, hz: [200, 290, 175], from: "ee", to: "ah", breath: 0.14, effort: 0.9, size: 1 },
  { long: 0.65, hz: [330, 460, 290], from: "ee", to: "a", breath: 0.16, effort: 0.9, size: 1.17 },
  { long: 0.4, hz: [220, 290, 200], from: "eh", to: "ee", breath: 0.2, effort: 0.75, size: 0.98 },
  { long: 0.9, hz: [165, 235, 135], from: "oh", to: "oh", breath: 0.16, effort: 0.9, size: 1 },
  { long: 0.95, hz: [290, 390, 230], from: "oh", to: "oo", breath: 0.2, effort: 0.9, size: 1.15 },
  { long: 0.7, hz: [250, 330, 230], from: "ah", to: "ah", breath: 0.2, effort: 0.9, size: 1.04 },
  { long: 0.8, hz: [360, 430, 330], from: "a", to: "ah", breath: 0.3, effort: 0.9, size: 1.18 },
  { long: 0.55, hz: [185, 240, 160], from: "oh", to: "eh", breath: 0.18, effort: 0.9, size: 0.96 },
  { long: 1.1, hz: [200, 220, 180], from: "ah", to: "ah", breath: 0.94, effort: 0.9, size: 1.05 },
  { long: 1.1, hz: [180, 220, 160], from: "oh", to: "ah", breath: 0.9, effort: 0.9, size: 1 },
];

export function* shoutsWork(seed = 1): Work<Float32Array[]> {
  const rng = rngOf(seed);
  const out: Float32Array[] = [];
  for (const say of SHOUTED) {
    const mouth = voice(say, rng);
    yield;
    // Heard across a road, off the grass and the people round them: the throat's pulses run into each other
    const heard = seconds(say.long + 0.05);
    lay(heard, mouth, 0, 1, 1);
    for (let i = 1; i <= 8; i++) lay(heard, mouth, 0.006 * (i - 0.8 * rng()), 1, (rng() < 0.5 ? -1 : 1) * (0.35 + 0.35 * rng()));
    out.push((yield* finished([heard], 0.04))[0]);
    yield;
  }
  return out;
}

/** Many throats at once: most as the car crosses the line, the rest as they see it */
export function* roarWork(shouts: readonly Float32Array[], seed = 2): Work<Float32Array[]> {
  const rng = rngOf(seed);
  const sides = [seconds(3.6), seconds(3.6)];
  for (let i = 0; i < 90; i++) {
    const late = i % 5 === 0;
    const at = late ? 0.5 + 1.8 * rng() : 0.6 * rng() ** 1.3;
    const pan = (rng() * Math.PI) / 2;
    const gain = (late ? 0.5 : 0.3) + 0.5 * rng() ** 3;
    const [shout, rate] = [shouts[Math.floor(rng() * shouts.length)], 0.74 + 0.4 * rng()];
    lay(sides[0], shout, at, rate, gain * Math.cos(pan));
    lay(sides[1], shout, at, rate, gain * Math.sin(pan));
    if (i % 3 === 2) yield;
  }
  return yield* finished(sides, 1.1);
}

/** The murmur's length (s): two are heard at once, each at its own pace, so what repeats is never the same twice */
export const MURMUR_S = 11;

/** People who talk among themselves, a sentence and a pause each: it goes round without a seam */
export function* murmurWork(seed = 3): Work<Float32Array[]> {
  const rng = rngOf(seed);
  const syllables: Float32Array[] = [];
  for (let i = 0; i < 20; i++) {
    const woman = i % 2 === 1;
    const hz = woman ? 175 + 55 * rng() : 92 + 40 * rng();
    const [from, to] = [VOWELS[Math.floor(rng() * VOWELS.length)], VOWELS[Math.floor(rng() * VOWELS.length)]];
    syllables.push(voice({ long: 0.13 + 0.13 * rng(), hz: [hz, hz * (1.02 + 0.12 * rng()), hz * 0.92], from, to, breath: 0.16 + 0.1 * rng(), effort: 0.75, size: woman ? 1.16 : 1 }, rng));
    yield;
  }
  // An s here and there
  for (let i = 0; i < 2; i++) {
    const s = seconds(0.09);
    const [high, top] = [new Filter("highpass", 3300 + 600 * i), new Filter("lowpass", 6500)];
    for (let k = 0; k < s.length; k++) s[k] = top.step(high.step(rng() * 2 - 1)) * Math.sin((Math.PI * k) / s.length) ** 2;
    syllables.push(all(finished([s], 0.01))[0]);
  }
  const out = seconds(MURMUR_S);
  for (let talker = 0; talker < 28; talker++) {
    const own = talker % 2;
    const pace = 0.88 + 0.22 * rng();
    const loud = 0.2 + 0.8 * rng() ** 2;
    for (let t = MURMUR_S * rng(), end = t + MURMUR_S; t < end; t += 0.25 + 2 * rng() ** 2) {
      const words = 4 + Math.floor(10 * rng());
      for (let k = 0; k < words && t < end; k++) {
        const hiss = rng() < 0.14;
        const which = hiss ? 20 + Math.floor(2 * rng()) : own + 2 * Math.floor(10 * rng());
        lay(out, syllables[which], t, pace * (1.1 - (0.2 * k) / words) * (0.92 + 0.16 * rng()), loud * (hiss ? 0.22 : 0.45 + 0.55 * rng()), true);
        t += 0.11 + 0.13 * rng();
      }
      yield;
    }
  }
  return yield* levelled([out]);
}

// --- Hands --------------------------------------------------------------------------------------------------------------

/** One pair of hands: when they start and stop (s), how often they meet, how loud and where they are heard */
interface Clapper {
  from: number;
  until: number;
  every: number;
  loud: number;
  /** 0 left .. 1 right */
  side: number;
  /** Which of the claps made is theirs */
  hands: number;
}

export interface Clap {
  at: number;
  who: Clapper;
  loud: number;
}

/** The loudest a clap is, over `LOUD` */
const CLAP_PEAK = 4.2 * LOUD;
const PEOPLE = 170;
const HANDS = 28;

/** The full applause, clap by clap: everybody is in within half a second, and from 1.2 s on they stop one by one */
export function clapSchedule(rng: Rng = rngOf(4)): Clap[] {
  const claps: Clap[] = [];
  for (let i = 0; i < PEOPLE; i++) {
    const near = i < 24;
    const who: Clapper = {
      from: 0.55 * rng() ** 1.6,
      until: 1.2 + (CLAPS_S - 1.35) * rng() ** 2.1,
      every: 1 / (3.4 + 1.9 * rng()),
      loud: near ? 0.35 + 0.3 * rng() : 0.12 + 0.2 * rng(),
      side: rng(),
      hands: Math.floor(rng() * HANDS),
    };
    // (nobody keeps time to the millisecond, or hits as hard each time)
    for (let t = who.from; t < who.until; t += who.every * (0.9 + 0.2 * rng())) claps.push({ at: t, who, loud: who.loud * (0.7 + 0.3 * rng()) });
  }
  return claps.sort((a, b) => a.at - b.at);
}

/** A clap: 10 to 20 ms of noise, round the pitch of the hollow between the hands */
function clapOf(rng: Rng): Float32Array {
  const out = seconds(0.01 + 0.01 * rng());
  const hollow = new Filter("bandpass", 1050 * 2.6 ** rng(), 0.8 + 0.9 * rng());
  const [low, top] = [new Filter("highpass", 700), new Filter("lowpass", 5000)];
  for (let i = 0; i < out.length; i++) {
    const t = i / out.length;
    const x = (rng() * 2 - 1) * Math.min(1, i / 16) * Math.exp(-4 * t) * ease((1 - t) / 0.25);
    out[i] = low.step(top.step(hollow.step(x) + 0.25 * x));
  }
  let sum = 0;
  for (const x of out) sum += x * x;
  const k = 1 / Math.sqrt(sum || 1);
  return out.map((x) => x * k);
}

export function* clapsWork(seed = 5): Work<Float32Array[]> {
  const rng = rngOf(seed);
  const hands = Array.from({ length: HANDS }, () => clapOf(rng));
  yield;
  const sides = [seconds(CLAPS_S), seconds(CLAPS_S)];
  const claps = clapSchedule(rng);
  yield;
  let n = 0;
  for (const { at, who, loud } of claps) {
    const pan = (who.side * Math.PI) / 2;
    lay(sides[0], hands[who.hands], at, 1, loud * Math.cos(pan));
    lay(sides[1], hands[who.hands], at, 1, loud * Math.sin(pan));
    if (++n % 60 === 0) yield;
  }
  yield* finished(sides, 0.25);
  // (where several near hands meet at once, no louder than an ear or a microphone lets them be)
  for (const x of sides) {
    yield;
    for (let i = 0; i < x.length; i++) {
      const over = Math.abs(x[i]) - CLAP_PEAK / 2;
      if (over > 0) x[i] = Math.sign(x[i]) * (CLAP_PEAK / 2) * (1 + Math.tanh((2 * over) / CLAP_PEAK));
    }
  }
  return sides;
}

// --- The marshal and the loudspeakers -----------------------------------------------------------------------------------

/** One short blast, one long: when each starts and how long it is (s) */
export const BLASTS = [
  { at: 0.02, long: 0.2 },
  { at: 0.36, long: 0.75 },
] as const;
const WHISTLE_HZ = 3060;

/** A pea whistle: a tone the pea chops as it goes round, with the breath that blows it, and a little of it back from the trees */
export function* whistleWork(seed = 6): Work<Float32Array[]> {
  const rng = rngOf(seed);
  const dry = seconds(1.75);
  for (const { at, long } of BLASTS) {
    const breath = new Filter("bandpass", WHISTLE_HZ, 4);
    let [tone, pea, slip] = [0, 0.5, 0];
    const from = Math.round(at * RATE);
    const n = Math.round(long * RATE);
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      const left = long - t;
      const blown = ease(t / 0.03) * ease(left / 0.05);
      if (i % 240 === 0) slip += (rng() - 0.5) * 0.3 - slip * 0.2;
      // The pea takes a moment to get going
      pea += (mix(20, 26, ease(t / 0.15)) * (1 + 0.12 * slip)) / RATE;
      const swing = 0.5 + 0.5 * Math.cos(2 * Math.PI * pea);
      tone += (WHISTLE_HZ * (0.955 + 0.045 * blown) * (1 + 0.022 * (swing - 0.5))) / RATE;
      const x = Math.sin(2 * Math.PI * tone) + 0.05 * Math.sin(4 * Math.PI * tone) + 1.1 * breath.step(rng() * 2 - 1);
      dry[from + i] = x * blown * (0.42 + 0.58 * swing * Math.sqrt(swing));
      if (i % 4000 === 3999) yield;
    }
  }
  const out = new Float32Array(dry);
  for (const [atS, gain, hz] of [[0.17, 0.13, 3200], [0.31, 0.07, 2600]] as const) {
    const far = new Filter("lowpass", hz);
    const from = Math.round(atS * RATE);
    for (let i = from; i < out.length; i++) out[i] += gain * far.step(dry[i - from]);
    yield;
  }
  return yield* finished([out], 0.15);
}

/** The gong of the loudspeakers, high to low: the notes (Hz), and when each is struck (s) */
export const CHIME = [
  { hz: 660, at: 0.02 },
  { hz: 550, at: 0.52 },
  { hz: 440, at: 1.02 },
] as const;
const CHIME_S = 3.6;

/** The chime through a loudspeaker on a pole, and through the next two up the road, each later and duller */
export function* chimeWork(): Work<Float32Array[]> {
  const dry = seconds(CHIME_S);
  for (const { hz, at } of CHIME) {
    for (const [ratio, gain, t60] of [[1, 1, 2.2], [2, 0.3, 1.2], [3.01, 0.12, 0.6], [5.4, 0.05, 0.2]] as const) {
      // (a pointer that turns and shrinks: a sine that dies away)
      const w = (2 * Math.PI * hz * ratio) / RATE;
      const fade = 10 ** (-3 / (t60 * RATE));
      const [turnX, turnY] = [fade * Math.cos(w), fade * Math.sin(w)];
      let x: number = gain;
      let y = 0;
      const from = Math.round(at * RATE);
      const to = Math.min(dry.length, from + Math.round(1.4 * t60 * RATE));
      for (let i = from; i < to; i++) {
        dry[i] += i < from + 96 ? (y * (i - from)) / 96 : y;
        const next = x * turnX - y * turnY;
        y = x * turnY + y * turnX;
        x = next;
      }
      yield;
    }
  }
  const [low, high, horn] = [new Filter("highpass", 380, 0.8), new Filter("lowpass", 3400, 0.8), new Filter("peaking", 1500, 1.1, 5)];
  for (let i = 0; i < dry.length; i++) {
    dry[i] = high.step(horn.step(Math.tanh(1.1 * low.step(dry[i]))));
    if (i % SLICE === SLICE - 1) yield;
  }
  const out = new Float32Array(dry);
  for (const [atS, gain, hz] of [[0.13, 0.36, 2400], [0.29, 0.2, 1600]] as const) {
    const far = new Filter("lowpass", hz);
    const from = Math.round(atS * RATE);
    for (let i = from; i < out.length; i++) out[i] += gain * far.step(dry[i - from]);
    yield;
  }
  return yield* finished([out], 0.5);
}

// --- The buffers --------------------------------------------------------------------------------------------------------

/** What a frame gives to it (ms) until everything is made: a second or two in all */
const SHARE_MS = 1;

/** Something made a slice at a time, or at once if it is wanted before it is done */
class Made<T> {
  private value: T | null = null;
  private work: Work<T> | null = null;
  constructor(private readonly start: () => Work<T>) {}
  /** True once it is made */
  step(): boolean {
    if (this.value !== null) return true;
    this.work ??= this.start();
    const { done, value } = this.work.next();
    if (!done) return false;
    this.value = value;
    this.work = null;
    return true;
  }
  get ready(): T | null {
    return this.value;
  }
  now(): T {
    while (!this.step());
    return this.value!;
  }
}

function bufferOf(ctx: BaseAudioContext, sides: readonly Float32Array[]): AudioBuffer {
  const buffer = ctx.createBuffer(sides.length, sides[0].length, RATE);
  sides.forEach((x, c) => buffer.getChannelData(c).set(x));
  return buffer;
}

/** Every sound of the hill for one context, shared by all that plays into it */
class HillSounds {
  private readonly voices = new Made(shoutsWork);
  readonly whistle: Made<AudioBuffer>;
  readonly chime: Made<AudioBuffer>;
  readonly shouts: Made<AudioBuffer[]>;
  readonly murmur: Made<AudioBuffer>;
  readonly claps: Made<AudioBuffer>;
  readonly roar: Made<AudioBuffer>;
  private readonly order: readonly Made<unknown>[];
  private at = 0;

  constructor(ctx: BaseAudioContext) {
    const { voices } = this;
    const made = (work: () => Work<Float32Array[]>) =>
      new Made(function* (): Work<AudioBuffer> {
        return bufferOf(ctx, yield* work());
      });
    this.whistle = made(whistleWork);
    this.chime = made(chimeWork);
    this.murmur = made(murmurWork);
    this.claps = made(clapsWork);
    this.roar = made(() => roarWork(voices.now()));
    this.shouts = new Made(function* (): Work<AudioBuffer[]> {
      return voices.now().map((x) => bufferOf(ctx, [x]));
    });
    this.order = [this.whistle, this.chime, this.murmur, voices, this.shouts, this.roar, this.claps];
  }

  /** A frame's share of what is still to be made; true when all of it is */
  step(): boolean {
    for (const until = performance.now() + SHARE_MS; ; ) {
      while (this.at < this.order.length && this.order[this.at].ready) this.at++;
      if (this.at === this.order.length) return true;
      this.order[this.at].step();
      if (performance.now() >= until) return false;
    }
  }
}

const made = new WeakMap<BaseAudioContext, HillSounds>();
function soundsOf(ctx: BaseAudioContext): HillSounds {
  let sounds = made.get(ctx);
  if (!sounds) made.set(ctx, (sounds = new HillSounds(ctx)));
  return sounds;
}

// --- What is played once ------------------------------------------------------------------------------------------------

type Cue = "claps" | "roar" | "patter" | "whistle" | "chime";
interface Playing {
  cue: Cue;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * The cheer, the whistle and the chime, into any output: `HillCrowdSound` has one for the drive. Asked for while the
 * context does not run, nothing sounds, then or later.
 */
export class HillCues {
  private readonly sounds: HillSounds;
  private readonly playing = new Set<Playing>();
  private readonly lastAt = new Map<Cue, number>();

  /** `near`: where the marshal and the loudspeakers go, if not where the crowd does */
  constructor(
    private readonly ctx: AudioContext,
    private readonly crowd: AudioNode,
    private readonly near: AudioNode = crowd,
    private readonly random: Rng = Math.random
  ) {
    this.sounds = soundsOf(ctx);
  }

  /**
   * A millisecond's work on the sounds; true when they are all there. Called each frame for a second or two ahead of the
   * first cue, it saves that one the wait; without it a cue makes what it needs as it is asked for
   */
  prepare(): boolean {
    return this.sounds.step();
  }

  /** Applause for 3 to 6 s, and from about a third up the voices with it (0..1) */
  cheer(level: number): void {
    const shares = cheerShares(level);
    if (shares.claps === 0) return;
    const rate = 0.97 + 0.08 * this.random();
    // (the voices first: hands take longer)
    if (shares.roar > 0) this.play("roar", this.crowd, LEVEL.roar * shares.roar, rate);
    this.play("claps", this.crowd, LEVEL.claps * shares.claps, rate, CLAPS_S - cheerSeconds(level), 0.12);
  }

  /** The few who clap a car on its way */
  patter(level: number): void {
    if (!(level > 0)) return;
    this.play("patter", this.crowd, LEVEL.patter * clamp01(level), 0.94 + 0.14 * this.random(), 2.4 + 1.2 * this.random(), 0.2);
  }

  /** The marshal's: one short blast and one long */
  whistle(): void {
    this.play("whistle", this.near, LEVEL.whistle, 0.99 + 0.02 * this.random());
  }

  /** The loudspeakers', before something is said */
  chime(): void {
    this.play("chime", this.near, LEVEL.chime, 1);
  }

  /** `fromS`: how far into it it starts; `inS`: how long it takes to come in */
  private play(cue: Cue, to: AudioNode, level: number, rate: number, fromS = 0, inS = 0): void {
    const { ctx, sounds, playing } = this;
    const now = ctx.currentTime;
    if (ctx.state !== "running" || now - (this.lastAt.get(cue) ?? -Infinity) < CUE_GAP_S) return;
    this.lastAt.set(cue, now);
    // One of a kind: the last one gives way
    for (const p of playing) if (p.cue === cue) this.end(p, 0.05);
    const source = new AudioBufferSourceNode(ctx, { buffer: sounds[cue === "patter" ? "claps" : cue].now(), playbackRate: rate });
    const gain = new GainNode(ctx, { gain: inS > 0 ? 0 : level });
    if (inS > 0) {
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(level, now + inS);
    }
    source.connect(gain).connect(to);
    const p: Playing = { cue, source, gain };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      playing.delete(p);
    };
    source.start(now, fromS);
    playing.add(p);
  }

  private end({ source, gain }: Playing, tau: number): void {
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, tau);
    source.stop(now + 5 * tau);
  }

  /** What plays fades away (a screen left) */
  hush(): void {
    for (const p of this.playing) this.end(p, 0.08);
  }

  dispose(): void {
    for (const { source, gain } of this.playing) {
      source.onended = null;
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.playing.clear();
  }
}

/** The weekend's screens' own: the same cues, past the car audio's gate, at the player's volume (0..1; 0 while muted) */
export class HillMenuCues extends HillCues {
  private readonly level: GainNode;

  constructor(ctx: AudioContext, volume: number) {
    const level = new GainNode(ctx, { gain: MENU_GAIN * clamp01(volume) });
    level.connect(ctx.destination);
    super(ctx, level);
    this.level = level;
  }

  setVolume(volume: number): void {
    this.level.gain.value = MENU_GAIN * clamp01(volume);
  }

  override dispose(): void {
    super.dispose();
    this.level.disconnect();
  }
}

// --- The drive's --------------------------------------------------------------------------------------------------------

export interface HillCrowdFrame {
  /** The car audio's, whose volume, mute and pause count here too; null before it runs */
  context: AudioContext | null;
  output: AudioNode | null;
  /** The hill is on the screen and time runs on it */
  active: boolean;
  /** How many people stand near the listener (0..1) */
  density: number;
  /** How near and how fast a car goes by the listener, or the listener by the people (0..1, `passingBy`) */
  passing: number;
  /** Heard from inside a closed car */
  inside: boolean;
  /** 0..1 */
  rain: number;
  dt: number;
}

/** The murmur while it plays: two of the one made here, a side each, and the recording once it is in */
interface Bed {
  made: { source: AudioBufferSourceNode; pan: StereoPannerNode }[];
  murmur: GainNode;
  recording: { source: AudioBufferSourceNode; voices: BiquadFilterNode; gain: GainNode } | null;
}

interface Built {
  ctx: AudioContext;
  output: AudioNode;
  sounds: HillSounds;
  /** The crowd: what is heard of it, then the windows. `tone` opens as it is stirred */
  crowd: GainNode;
  crowdMuffle: BiquadFilterNode;
  near: GainNode;
  nearMuffle: BiquadFilterNode;
  tone: BiquadFilterNode;
  /** The shouts, which come from a way off */
  far: BiquadFilterNode;
  cues: HillCues;
  bed: Bed | null;
  shouts: Set<{ source: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode }>;
}

export class HillCrowdSound {
  private readonly samples = new CitySamples();
  private built: Built | null = null;
  private stir = 0;
  /** Of the shouts due by now, how much is left to the next one; and the time to the next round of clapping (s) */
  private shoutDue = 1;
  private patterIn = 0;
  /** Asked for since the last frame: a cheer's level, the whistle, the chime */
  private readonly asked = { cheer: 0, whistle: false, chime: false };

  constructor(private readonly random: Rng = Math.random) {}

  // Each is heard with the next `update`, the same frame's if it comes after; if nobody hears the hill then, not at all

  /** The finish: applause, and from about a third up a cheer (0..1). The crowd beside the road joins in */
  cheer(level: number): void {
    this.asked.cheer = Math.max(this.asked.cheer, clamp01(level));
  }

  /** The marshal's whistle, before the count */
  whistle(): void {
    this.asked.whistle = true;
  }

  /** The loudspeakers' chime */
  chime(): void {
    this.asked.chime = true;
  }

  /** Once a drawn frame */
  update(frame: HillCrowdFrame): void {
    const { context: ctx, output } = frame;
    const { cheer, whistle, chime } = this.asked;
    this.asked.cheer = 0;
    this.asked.whistle = this.asked.chime = false;
    if (!ctx || !output || ctx.state !== "running") return;
    if (!frame.active) {
      if (this.built) this.rest(this.built);
      return;
    }
    if (this.built?.ctx !== ctx || this.built.output !== output) this.build(ctx, output);
    const b = this.built!;
    b.sounds.step();
    // (a frozen tab comes back as one frame)
    const dt = Math.min(Math.max(frame.dt, 0) || 0, 0.1);
    const density = clamp01(frame.density);
    const rain = clamp01(frame.rain);
    this.stir = Math.max(stirred(this.stir, frame.passing, dt), cheer);
    if (cheer > 0) b.cues.cheer(cheer * mix(1, 0.7, rain));
    if (whistle) b.cues.whistle();
    if (chime) b.cues.chime();
    const now = ctx.currentTime;
    const heard = heardFrom(frame.inside);
    b.crowd.gain.setTargetAtTime(heard.crowd.gain, now, 0.05);
    b.crowdMuffle.frequency.setTargetAtTime(heard.crowd.hz, now, 0.05);
    b.near.gain.setTargetAtTime(heard.near.gain, now, 0.05);
    b.nearMuffle.frequency.setTargetAtTime(heard.near.hz, now, 0.05);
    this.murmur(b, density, rain, now);
    this.shouts(b, density, rain, dt);
    this.patterIn -= dt;
    if (this.patterIn <= 0 && this.stir > 0.45 && density > 0.25 && b.sounds.claps.ready) {
      this.patterIn = mix(...PATTER_EVERY_S, this.random());
      b.cues.patter(density * this.stir * mix(1, RAIN_LEVEL, rain));
    }
  }

  private murmur(b: Built, density: number, rain: number, now: number): void {
    const { ctx, sounds, tone } = b;
    const buffer = sounds.murmur.ready;
    if (!b.bed) {
      if (!buffer || density < 0.01) return;
      const murmur = new GainNode(ctx, { gain: 0 });
      murmur.connect(tone);
      // (at two paces and from two places in it, the sides are two crowds)
      const sides = [-1, 1].map((side) => {
        const source = new AudioBufferSourceNode(ctx, { buffer, loop: true, playbackRate: 1 + 0.035 * side });
        const pan = new StereoPannerNode(ctx, { pan: 0.7 * side });
        source.connect(pan).connect(murmur);
        source.start(now, this.random() * buffer.duration);
        return { source, pan };
      });
      b.bed = { made: sides, murmur, recording: null };
    }
    const { bed } = b;
    if (!bed.recording && density > 0.02) {
      const people = this.samples.want(ctx, "people");
      if (people) {
        const source = new AudioBufferSourceNode(ctx, { buffer: people, loop: true });
        // (its voices only: the street under them and what clatters on it stay in the city)
        const voices = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 750, Q: 0.5 });
        const gain = new GainNode(ctx, { gain: 0 });
        source.connect(voices).connect(gain).connect(tone);
        source.start(now, this.random() * people.duration);
        bed.recording = { source, voices, gain };
      }
    }
    bed.murmur.gain.setTargetAtTime(LEVEL.murmur * murmurGain(density, this.stir, rain), now, 0.12);
    bed.recording?.gain.gain.setTargetAtTime(LEVEL.recording * murmurGain(density, this.stir / 2, rain), now, 0.4);
    // Stirred, everybody speaks a little higher
    bed.made.forEach(({ source }, i) => source.playbackRate.setTargetAtTime((i ? 1.035 : 0.965) * (1 + 0.07 * this.stir), now, 0.2));
    tone.frequency.setTargetAtTime(murmurHz(this.stir), now, 0.12);
  }

  private shouts(b: Built, density: number, rain: number, dt: number): void {
    const { ctx, shouts, sounds } = b;
    this.shoutDue -= shoutsPerS(density, this.stir, rain) * dt;
    if (this.shoutDue > 0) return;
    this.shoutDue = -Math.log(1 - 0.98 * this.random());
    const takes = sounds.shouts.ready;
    if (!takes || shouts.size >= SHOUTS) return;
    const now = ctx.currentTime;
    const buffer = takes[Math.min(Math.floor(this.random() * takes.length), takes.length - 1)];
    const rate = 0.9 + 0.2 * this.random();
    const long = buffer.duration / rate;
    const near = this.random();
    const side = this.random() < 0.5 ? -1 : 1;
    const source = new AudioBufferSourceNode(ctx, { buffer, playbackRate: rate * (1 + 0.04 * this.stir) });
    // Going by, they come from ahead, are beside the car, and fall behind it, a little lower
    source.playbackRate.setValueAtTime(rate * (1 + 0.04 * this.stir), now);
    source.playbackRate.linearRampToValueAtTime(rate * (1 - 0.05 * this.stir), now + long);
    const pan = new StereoPannerNode(ctx, { pan: side * (0.6 - 0.45 * this.stir) });
    pan.pan.setValueAtTime(side * (0.6 - 0.45 * this.stir), now);
    pan.pan.linearRampToValueAtTime(side * (0.6 + 0.3 * this.stir), now + 0.6 * long);
    const gain = new GainNode(ctx, { gain: LEVEL.shout * mix(0.25, 1, near * near) * mix(0.5, 1, this.stir) });
    source.connect(gain).connect(pan).connect(b.far);
    const shout = { source, gain, pan };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      pan.disconnect();
      shouts.delete(shout);
    };
    source.start(now);
    shouts.add(shout);
  }

  /** Nobody hears the hill now: its murmur stops, and what else sounds comes to its end */
  private rest(b: Built): void {
    this.stir = 0;
    const { bed, ctx } = b;
    if (!bed) return;
    b.bed = null;
    const now = ctx.currentTime;
    for (const gain of [bed.murmur, ...(bed.recording ? [bed.recording.gain] : [])]) {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, 0.08);
    }
    bed.made[0].source.onended = () => unplug(bed);
    for (const { source } of [...bed.made, ...(bed.recording ? [bed.recording] : [])]) source.stop(now + 0.5);
  }

  private build(ctx: AudioContext, output: AudioNode): void {
    this.silence();
    const windows = () => new BiquadFilterNode(ctx, { type: "lowpass", frequency: OUTSIDE.hz, Q: 0 });
    const [crowd, near, crowdMuffle, nearMuffle] = [new GainNode(ctx), new GainNode(ctx), windows(), windows()];
    crowd.connect(crowdMuffle).connect(output);
    near.connect(nearMuffle).connect(output);
    const tone = new BiquadFilterNode(ctx, { type: "lowpass", frequency: CALM_HZ, Q: 0 });
    const far = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 2800, Q: 0 });
    tone.connect(crowd);
    far.connect(crowd);
    this.built = { ctx, output, sounds: soundsOf(ctx), crowd, crowdMuffle, near, nearMuffle, tone, far, cues: new HillCues(ctx, crowd, near, this.random), bed: null, shouts: new Set() };
  }

  private silence(): void {
    const b = this.built;
    if (!b) return;
    this.built = null;
    b.cues.dispose();
    for (const { source, gain, pan } of b.shouts) {
      source.onended = null;
      source.stop();
      for (const node of [source, gain, pan]) node.disconnect();
    }
    if (b.bed) {
      for (const { source } of [...b.bed.made, ...(b.bed.recording ? [b.bed.recording] : [])]) source.stop();
      unplug(b.bed);
    }
    for (const node of [b.tone, b.far, b.crowd, b.crowdMuffle, b.near, b.nearMuffle]) node.disconnect();
  }

  dispose(): void {
    this.silence();
  }
}

function unplug({ made: sides, murmur, recording }: Bed): void {
  for (const { source, pan } of sides) {
    source.disconnect();
    pan.disconnect();
  }
  murmur.disconnect();
  if (!recording) return;
  recording.source.disconnect();
  recording.voices.disconnect();
  recording.gain.disconnect();
}
