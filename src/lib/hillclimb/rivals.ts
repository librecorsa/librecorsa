/**
 * The drivers of a hill climb weekend: the career's made-up people (career/rivals.ts), drawn anew from each weekend's
 * seed. Five of them are its regulars, who enter every batch the player enters and so score against them for Driver of
 * the Festival; each is strong in some batches and weaker in others. The rest are specialists of one batch.
 *
 * No React, DOM or three.js.
 */
import { makeRivals, rivalCode, type CareerRival } from "@/lib/career/rivals";
import { seededRng } from "@/lib/sim/ai-tuning";
import { HILL_BATCH_IDS, type HillBatchId } from "./batches";

/** Entries of a batch, the player's among them, and how many of them qualify for its shootout */
export const BATCH_ENTRIES = 12;
export const SHOOTOUT_ENTRIES = 8;
export const REGULARS = 5;

export interface HillDriver {
  /** The career rival's id ("r7"): names, codes and numbers come from it and the weekend's seed */
  id: string;
  name: string;
  code: string;
  number: number;
  color: string;
  /** -0.1 … +0.1: how alike their runs are */
  consistency: number;
}

export interface FieldDriver {
  driver: HillDriver;
  regular: boolean;
  /** 0 the batch's best … 1 its slowest */
  form: number;
}

const driverOf = (r: CareerRival, playerCode: string): HillDriver => ({
  id: r.id,
  name: `${r.first} ${r.last}`,
  code: rivalCode(r, playerCode),
  number: r.number,
  color: r.color,
  consistency: r.consistency,
});

/** Every driver of a weekend by id (a save keeps the ids) */
export const hillDrivers = (seed: number, playerCode: string): Map<string, HillDriver> =>
  new Map(makeRivals(seed).map((r) => [r.id, driverOf(r, playerCode)]));

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The rivals of each batch. `mine` are the player's batches: they hold one entry fewer (the player's) and the regulars;
 * the others are full fields of specialists, some of whom enter two of them
 */
export function dealDrivers(seed: number, playerCode: string, mine: readonly HillBatchId[]): Record<HillBatchId, FieldDriver[]> {
  const rng = seededRng(seed ^ 0x1f83d9ab);
  const all = [...makeRivals(seed)].sort((a, b) => b.rating - a.rating);
  // The regulars come from the quicker half: people who win batches
  const regulars = shuffled(all.slice(0, 24), rng).slice(0, REGULARS);
  // Each regular's strength per batch (0 best): a spread of its own over the batches, so nobody is best in all of them
  const strength = regulars.map((_, k) => {
    const order = shuffled(HILL_BATCH_IDS, rng);
    return (b: HillBatchId) => Math.min(0.85, Math.max(0, 0.04 * k + (order.indexOf(b) / (HILL_BATCH_IDS.length - 1)) * 0.6 + 0.12 * (rng() - 0.5)));
  });
  const free = shuffled(
    all.filter((r) => !regulars.includes(r)),
    rng,
  );
  const out = {} as Record<HillBatchId, FieldDriver[]>;
  let next = 0;
  for (const batch of HILL_BATCH_IDS) {
    const field: FieldDriver[] = [];
    const isMine = mine.includes(batch);
    if (isMine) regulars.forEach((r, k) => field.push({ driver: driverOf(r, playerCode), regular: true, form: strength[k](batch) }));
    const n = (isMine ? BATCH_ENTRIES - 1 : BATCH_ENTRIES) - field.length;
    for (let i = 0; i < n; i++) {
      const r = free[next++ % free.length];
      // Evenly over the field, a little out of step
      const form = Math.min(1, Math.max(0, (i + 0.5) / n + 0.16 * (rng() - 0.5)));
      field.push({ driver: driverOf(r, playerCode), regular: false, form });
    }
    out[batch] = field;
  }
  return out;
}
