/**
 * Deterministic PRNG (sfc32 seeded via splitmix32) and FNV-1a 32-bit hashing utilities.
 * Zero external imports; full state snapshot/restore for deterministic career savegames.
 */
import type { PrngState } from './types';

function splitmix32Next(seedRef: { s: number }): number {
  seedRef.s = (seedRef.s + 0x9e3779b9) >>> 0;
  let z = seedRef.s;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

/** 32-bit FNV-1a hash formatted as an 8-char lowercase hex string. */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Derives a deterministic unsigned 32-bit sub-seed from a base seed and salt string. */
export function deriveSubSeed(baseSeed: number, salt: string): number {
  let hash = 0x811c9dc5 ^ (baseSeed >>> 0);
  for (let i = 0; i < salt.length; i++) {
    hash ^= salt.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const ref = { s: hash >>> 0 };
  return splitmix32Next(ref);
}

export class DeterministicPrng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    const ref = { s: seed >>> 0 };
    this.a = splitmix32Next(ref);
    this.b = splitmix32Next(ref);
    this.c = splitmix32Next(ref);
    this.d = splitmix32Next(ref);
    // Warm up sfc32 state so low or adjacent seeds disperse thoroughly.
    for (let i = 0; i < 12; i++) {
      this.nextUint32();
    }
  }

  static fromState(state: PrngState): DeterministicPrng {
    const prng = Object.create(DeterministicPrng.prototype) as DeterministicPrng;
    prng.a = state.a >>> 0;
    prng.b = state.b >>> 0;
    prng.c = state.c >>> 0;
    prng.d = state.d >>> 0;
    return prng;
  }

  getState(): PrngState {
    return {
      a: this.a >>> 0,
      b: this.b >>> 0,
      c: this.c >>> 0,
      d: this.d >>> 0,
    };
  }

  nextUint32(): number {
    this.a >>>= 0;
    this.b >>>= 0;
    this.c >>>= 0;
    this.d >>>= 0;
    let t = (this.a + this.b) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.d = (this.d + 1) | 0;
    t = (t + this.d) | 0;
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Uniform float in [0, 1). */
  nextFloat(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Uniform float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + (max - min) * this.nextFloat();
  }

  /** Uniform integer in [min, maxInclusive]. */
  nextInt(min: number, maxInclusive: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(maxInclusive)) {
      throw new RangeError('DeterministicPrng.nextInt bounds must be finite');
    }
    const lo = Math.ceil(min);
    const hi = Math.floor(maxInclusive);
    if (hi < lo) {
      throw new RangeError(`DeterministicPrng.nextInt invalid range [${min}, ${maxInclusive}]`);
    }
    const span = hi - lo + 1;
    return lo + Math.floor(this.nextFloat() * span);
  }

  /** Standard normal sample via Box-Muller transform, clamped to [-6, 6]. */
  nextGaussian(): number {
    const u1 = Math.max(1e-12, this.nextFloat());
    const u2 = this.nextFloat();
    const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return z < -6 ? -6 : z > 6 ? 6 : z;
  }

  pickWeighted<T>(items: readonly { item: T; weight: number }[]): T {
    if (items.length === 0) {
      throw new RangeError('DeterministicPrng.pickWeighted requires at least one item');
    }
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      const w = items[i].weight;
      if (w > 0 && Number.isFinite(w)) total += w;
    }
    if (total <= 0) {
      throw new RangeError('DeterministicPrng.pickWeighted total weight must be > 0');
    }
    let target = this.nextFloat() * total;
    for (let i = 0; i < items.length; i++) {
      const w = items[i].weight;
      if (!(w > 0 && Number.isFinite(w))) continue;
      if (target < w) return items[i].item;
      target -= w;
    }
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].weight > 0 && Number.isFinite(items[i].weight)) return items[i].item;
    }
    return items[items.length - 1].item;
  }
}
