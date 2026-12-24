import { PARKED_SHARE, type TrafficKind, type TrafficModel } from "./car";
import type { ParkingBays } from "./net";

/**
 * The cars that stand at the kerb: which of a map's parking spaces are taken, and by what. The same ones for the same
 * seed, whoever looks. A car that is hit leaves its space for good (sim.ts makes it one of the traffic's).
 */

const CELL_M = 32;

export class ParkedCars {
  /** 1: a car stands there */
  readonly taken: Uint8Array;
  readonly model: Uint8Array;
  /** 0..1: picks its colour */
  readonly paint: Float32Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly dirX: Float32Array;
  readonly dirZ: Float32Array;
  /** Goes up when a car comes or goes, for whoever draws them */
  version = 0;
  private readonly luck: Float32Array;
  private share = 0;
  private readonly gone = new Set<number>();
  private readonly cells = new Map<number, number[]>();
  private seed = 0;

  constructor(
    readonly bays: ParkingBays,
    private readonly models: readonly TrafficModel[],
    seed: number,
  ) {
    const n = bays.count;
    this.taken = new Uint8Array(n);
    this.model = new Uint8Array(n);
    this.paint = new Float32Array(n);
    this.luck = new Float32Array(n);
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.dirX = new Float32Array(n);
    this.dirZ = new Float32Array(n);
    this.deal(seed);
    this.version = 0;
    for (let i = 0; i < n; i++) {
      const key = keyOf(Math.floor(bays.x[i] / CELL_M), Math.floor(bays.z[i] / CELL_M));
      const cell = this.cells.get(key);
      if (cell) cell.push(i);
      else this.cells.set(key, [i]);
    }
  }

  /** Which cars stand where, by a seed: a room's guest takes its host's (room-guest.ts). None has left, and the spaces are empty until fill() */
  deal(seed: number): void {
    const { bays } = this;
    this.seed = seed;
    this.share = 0;
    this.gone.clear();
    this.taken.fill(0);
    this.version++;
    for (let i = 0; i < bays.count; i++) {
      this.luck[i] = chance(seed, i, 1);
      this.paint[i] = chance(seed, i, 2);
      this.model[i] = pickModel(this.models, PARKED_SHARE, chance(seed, i, 3));
      // Nobody parks quite straight
      const look = bays.look[i] + (chance(seed, i, 4) - 0.5) * 0.05;
      this.dirX[i] = Math.cos(look);
      this.dirZ[i] = Math.sin(look);
      const along = (chance(seed, i, 5) - 0.5) * 0.8;
      const aside = (chance(seed, i, 6) - 0.5) * 0.24;
      this.x[i] = bays.x[i] + this.dirX[i] * along - this.dirZ[i] * aside;
      this.z[i] = bays.z[i] + this.dirZ[i] * along + this.dirX[i] * aside;
    }
  }

  get seededBy(): number {
    return this.seed;
  }

  /** The spaces whose car has left */
  get left(): ReadonlySet<number> {
    return this.gone;
  }

  /** A car that was taken to have left is back in space `i` */
  back(i: number): void {
    if (!this.gone.delete(i)) return;
    this.taken[i] = this.luck[i] < this.share ? 1 : 0;
    this.version++;
  }

  /** How many of the spaces are taken from now on (0..1) */
  fill(share: number): void {
    if (share === this.share) return;
    this.share = share;
    for (let i = 0; i < this.bays.count; i++) this.taken[i] = this.luck[i] < share && !this.gone.has(i) ? 1 : 0;
    this.version++;
  }

  /** The car in space `i` is not there any more */
  leave(i: number): void {
    this.gone.add(i);
    this.taken[i] = 0;
    this.version++;
  }

  /** The taken spaces within `reach` metres of a place, into `out`; returns how many */
  near(x: number, z: number, reach: number, out: number[]): number {
    let n = 0;
    for (let i = Math.floor((x - reach) / CELL_M); i <= Math.floor((x + reach) / CELL_M); i++) {
      for (let k = Math.floor((z - reach) / CELL_M); k <= Math.floor((z + reach) / CELL_M); k++) {
        const cell = this.cells.get(keyOf(i, k));
        if (!cell) continue;
        for (const bay of cell) {
          if (this.taken[bay] && (this.x[bay] - x) ** 2 + (this.z[bay] - z) ** 2 < reach * reach) out[n++] = bay;
        }
      }
    }
    return n;
  }
}

const keyOf = (i: number, k: number) => (i + 512) * 1024 + k + 512;

/** A number from 0 to 1 that belongs to a parking space */
function chance(seed: number, i: number, what: number): number {
  let h = Math.imul(seed ^ Math.imul(i + 1, 0x9e3779b1), 0x85ebca6b) ^ Math.imul(what, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4_294_967_296;
}

/** One of the models, by how often its kind comes; those of one kind share that evenly */
export function pickModel(models: readonly TrafficModel[], shares: Readonly<Record<TrafficKind, number>>, luck: number, fits?: (m: TrafficModel) => boolean): number {
  const weight = (m: TrafficModel) => (fits && !fits(m) ? 0 : shares[m.kind] / models.filter((o) => o.kind === m.kind).length);
  let left = luck * models.reduce((sum, m) => sum + weight(m), 0);
  for (let i = 0; i < models.length; i++) {
    const w = weight(models[i]);
    if (w > 0 && left < w) return i;
    left -= w;
  }
  return Math.max(0, models.findIndex((m) => weight(m) > 0));
}
