/**
 * Each car's racing line out of the quickest players' laps (scripts/ai/player-lines.ts).
 *
 * Top players differ from each other by more than a metre through a corner, so a car's own dozen laps give a line no
 * nearer to the next good lap than the circuit's own line is. The laps of every car together do, the more alike the
 * cars' corner speeds the more they say about each other. So a car's line is the mean of all the laps, each by its
 * pace, its car's likeness and whether it is the car's own, with a share of the circuit's own line left in. Then it is
 * smoothed in what a driver feels, how fast the path's curvature changes.
 *
 * Measured on laps kept out of the fit (648 halves of cars' laps on 49 circuits, 28 Dec 2026): 1.24 m from the quick
 * laps in the corners against 1.36 m for the circuits' own lines, nearer in 595 of the 648, where the laps are 1.06 m
 * from their own median. `heldOut` does that check for the circuit in hand.
 */
import type { AiTrack } from '../../../src/lib/sim/ai/ai-track';
import type { PlayerLap } from './player-laps';

/** A lap this share slower than the fastest of its car and physics version counts e⁻¹ as much */
const PACE_SHARE = 0.012;
/** A lap slower than this share over the fastest is left out where there are enough without it */
const PACE_MAX_SHARE = 0.035;
const ENOUGH_LAPS = 5;
/** Cars whose corner speeds are this far apart (mean of |ln|) count e^-½ as much for each other */
const LIKENESS = 0.12;
/** A car's own lap counts as this many of a car just like it */
const OWN_LAP_COUNTS = 20;
/** The circuit's own line's share: this much, and more with few laps */
const STORED_SHARE = 0.2;
const STORED_LAPS = { share: 3, from: 4 };
/** Weight of the curvature's rate of change against the distance from the laps (m⁴·m²) */
const SMOOTHNESS = 3e5;
/** A corner, for the cars' likeness: sideways acceleration over this (m/s²) */
const CORNER_MS2 = 5;

/** The laps a line is made from: quick enough for their car and physics version, each with the weight its time gives it */
export function chosenLaps(laps: readonly PlayerLap[]): { lap: PlayerLap; w: number }[] {
  const best = new Map<string, number>();
  const key = (l: PlayerLap) => `${l.car}|${l.version}`;
  for (const l of laps) best.set(key(l), Math.min(best.get(key(l)) ?? Infinity, l.lapS));
  const all = laps.map((lap) => ({ lap, slow: lap.lapS / best.get(key(lap))! - 1 }));
  const quick = all.filter((l) => l.slow <= PACE_MAX_SHARE);
  return (quick.length >= ENOUGH_LAPS ? quick : all).map(({ lap, slow }) => ({ lap, w: Math.exp(-slow / PACE_SHARE) + 0.05 }));
}

interface CarLaps {
  /** Laps kept */
  laps: number;
  /** Their weighted offsets (m) and weights at each grid point, over the mean weight of a lap */
  sum: Float64Array;
  weight: Float64Array;
  /** Mean speed of its quickest laps (m/s; NaN in a gap) */
  v: Float64Array;
}

/** One circuit's laps, summed up once for the lines of all its cars */
export class PlayersLaps {
  private readonly cars = new Map<string, CarLaps>();

  constructor(
    private readonly t: AiTrack,
    laps: readonly PlayerLap[]
  ) {
    const N = t.n;
    const perCar = new Map<string, PlayerLap[]>();
    for (const l of laps) {
      if (l.n.length !== N) continue;
      const list = perCar.get(l.car);
      if (list) list.push(l);
      else perCar.set(l.car, [l]);
    }
    for (const [car, own] of perCar) {
      const used = chosenLaps(own);
      const mean = used.reduce((s, l) => s + l.w, 0) / used.length;
      const sum = new Float64Array(N), weight = new Float64Array(N);
      for (const { lap, w } of used)
        for (let i = 0; i < N; i++)
          if (Number.isFinite(lap.n[i])) {
            sum[i] += (w / mean) * lap.n[i];
            weight[i] += w / mean;
          }
      this.cars.set(car, { laps: used.length, sum, weight, v: meanSpeed(own.slice().sort((a, b) => a.lapS - b.lapS).slice(0, 5), N) });
    }
  }

  lapsOf(car: string): number {
    return this.cars.get(car)?.laps ?? 0;
  }

  /**
   * `car`'s line across the road on the grid (m, + right), or null with no lap to go by. `stored` is the circuit's own
   * line for it. A car with no lap here has the corner speeds of `like` (its class); without those either, or for
   * no car in particular, every car of `among` counts the same
   */
  lineOf(car: string | null, stored: Float64Array, among: readonly string[], like: readonly string[] = [], clamp?: (i: number, n: number) => number): { n: Float64Array; laps: number } | null {
    const N = this.t.n;
    const own = car === null ? undefined : this.cars.get(car);
    const v = own?.v ?? this.speedOf(like);
    const sum = new Float64Array(N), weight = new Float64Array(N);
    let laps = 0;
    for (const id of among) {
      const c = this.cars.get(id);
      if (!c) continue;
      const alike = c === own ? OWN_LAP_COUNTS : v ? this.likeness(v, c.v) : 1;
      laps += (c === own ? 1 : alike) * c.laps;
      for (let i = 0; i < N; i++) {
        sum[i] += alike * c.sum[i];
        weight[i] += alike * c.weight[i];
      }
    }
    if (laps < 1) return null;
    const share = Math.min(1, STORED_SHARE + STORED_LAPS.share / (laps + STORED_LAPS.from));
    const keep = (i: number, x: number) => (clamp ? clamp(i, x) : x);
    const target = stored.map((own, i) => keep(i, weight[i] > 0 ? (sum[i] / weight[i]) * (1 - share) + own * share : own));
    const n = smoothPath(this.t, target, SMOOTHNESS);
    return { n: n.map((x, i) => keep(i, x)), laps };
  }

  private speedOf(cars: readonly string[]): Float64Array | null {
    const of = cars.flatMap((id) => this.cars.get(id) ?? []);
    if (!of.length) return null;
    return Float64Array.from({ length: this.t.n }, (_, i) => of.reduce((s, c) => s + c.v[i], 0) / of.length);
  }

  private likeness(a: Float64Array, b: Float64Array): number {
    let sum = 0, count = 0;
    for (let i = 0; i < this.t.n; i++) {
      if (!(Math.abs(this.t.kappa[i]) * a[i] * a[i] > CORNER_MS2) || !(b[i] > 0)) continue;
      sum += Math.abs(Math.log(b[i] / a[i]));
      count++;
    }
    return count ? Math.exp(-0.5 * (sum / count / LIKENESS) ** 2) : 1;
  }
}

function meanSpeed(laps: readonly PlayerLap[], N: number): Float64Array {
  return Float64Array.from({ length: N }, (_, i) => {
    let sum = 0, count = 0;
    for (const l of laps)
      if (Number.isFinite(l.v[i])) {
        sum += l.v[i];
        count++;
      }
    return count ? sum / count : NaN;
  });
}

/** Curvature is read over ±this many grid points */
const K = 2;
/** The curvature of the path `n` across the road at grid point `i` (1/m, Menger, + turning right) */
export function pathKappa(t: AiTrack, n: ArrayLike<number>, i: number): number {
  const N = t.n, a = (i - K + N) % N, b = (i + K) % N;
  const xa = t.x[a] + t.rx[a] * n[a], za = t.z[a] + t.rz[a] * n[a];
  const x = t.x[i] + t.rx[i] * n[i], z = t.z[i] + t.rz[i] * n[i];
  const xb = t.x[b] + t.rx[b] * n[b], zb = t.z[b] + t.rz[b] * n[b];
  const ux = x - xa, uz = z - za, vx = xb - x, vz = zb - z;
  return (2 * (ux * vz - uz * vx)) / (Math.hypot(ux, uz) * Math.hypot(vx, vz) * Math.hypot(xb - xa, zb - za) || 1);
}

/**
 * The path nearest to `target` with little change of curvature: Σ (n − target)² + λ Σ (dκ/ds)², solved by Gauss-Newton
 * on the path's real curvature. The lap is closed by running the band solver over it with an overlap at both ends
 */
export function smoothPath(t: AiTrack, target: Float64Array, lambda: number, steps = 6): Float64Array {
  const N = t.n;
  const n = target.slice();
  const pad = Math.min(N, Math.round(300 / t.ds));
  const M = N + 2 * pad;
  /** dκ/ds between points i and i+1 reaches from i−K to i+1+K: that many unknowns a row */
  const W = 2 * K + 2;
  const row = new Float64Array(N * W), res = new Float64Array(N);
  const H = 0.05;
  const kappa = new Float64Array(N), dk = new Float64Array(N * (2 * K + 1));
  const cost = (at: Float64Array) => {
    let sum = 0, k0 = pathKappa(t, at, 0);
    for (let i = 0; i < N; i++) {
      const k1 = pathKappa(t, at, (i + 1) % N);
      sum += (at[i] - target[i]) ** 2 + lambda * ((k1 - k0) / t.ds) ** 2;
      k0 = k1;
    }
    return sum;
  };
  let now = cost(n);
  for (let step = 0; step < steps; step++) {
    for (let i = 0; i < N; i++) kappa[i] = pathKappa(t, n, i);
    // (Menger's curvature at i depends on n at i−K, i and i+K only)
    for (let i = 0; i < N; i++)
      for (const q of [-K, 0, K]) {
        const j = (i + q + N) % N, was = n[j];
        n[j] = was + H;
        dk[i * (2 * K + 1) + q + K] = (pathKappa(t, n, i) - kappa[i]) / H;
        n[j] = was;
      }
    row.fill(0);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      res[i] = (kappa[j] - kappa[i]) / t.ds;
      for (let q = 0; q <= 2 * K; q++) {
        row[i * W + q] -= dk[i * (2 * K + 1) + q] / t.ds;
        row[i * W + q + 1] += dk[j * (2 * K + 1) + q] / t.ds;
      }
    }
    // Normal equations, lower band
    const B = W - 1;
    const A = new Float64Array(M * (B + 1)), g = new Float64Array(M);
    for (let m = 0; m < M; m++) {
      const i = (((m - pad) % N) + N) % N;
      A[m * (B + 1)] += 1;
      g[m] += target[i] - n[i];
      const first = m - K;
      if (first < 0 || first + W > M) continue;
      for (let p = 0; p < W; p++) {
        const rp = row[i * W + p];
        if (rp === 0) continue;
        g[first + p] -= lambda * rp * res[i];
        for (let q = 0; q <= p; q++) A[(first + p) * (B + 1) + (p - q)] += lambda * rp * row[i * W + q];
      }
    }
    // Cholesky in place, then the two sweeps
    for (let m = 0; m < M; m++) {
      for (let d = Math.min(B, m); d >= 0; d--) {
        const c = m - d;
        let sum = A[m * (B + 1) + d];
        for (let e = Math.max(0, m - B, c - B); e < c; e++) sum -= A[m * (B + 1) + (m - e)] * A[c * (B + 1) + (c - e)];
        A[m * (B + 1) + d] = d === 0 ? Math.sqrt(Math.max(1e-12, sum)) : sum / A[c * (B + 1)];
      }
    }
    for (let m = 0; m < M; m++) {
      let sum = g[m];
      for (let d = 1; d <= Math.min(B, m); d++) sum -= A[m * (B + 1) + d] * g[m - d];
      g[m] = sum / A[m * (B + 1)];
    }
    for (let m = M - 1; m >= 0; m--) {
      let sum = g[m];
      for (let d = 1; d <= Math.min(B, M - 1 - m); d++) sum -= A[(m + d) * (B + 1) + d] * g[m + d];
      g[m] = sum / A[m * (B + 1)];
    }
    // The whole step where it helps, else less of it (at a kink of the road's centre the curvature is far from linear)
    let part = 1, next = n, then = now;
    for (; part > 1e-3; part /= 2) {
      next = n.map((x, i) => x + part * g[i + pad]);
      then = cost(next);
      if (then < now) break;
    }
    if (!(then < now)) break;
    n.set(next);
    const gained = now - then;
    now = then;
    if (gained < 1e-6 * now) break;
  }
  return n;
}

/**
 * How far quick laps kept out of the lines are from them in the corners, and from the circuit's own line (m): half of
 * every car's laps against the lines of the other half, and the other way round
 */
export function heldOut(t: AiTrack, laps: readonly PlayerLap[], cars: readonly string[], storedOf: (car: string) => Float64Array, clamp?: (i: number, n: number) => number): { stored: number; players: number } {
  const place = new Map<string, number>();
  const half = laps.map((l) => {
    const k = place.get(l.car) ?? 0;
    place.set(l.car, k + 1);
    return k % 2;
  });
  let stored = 0, players = 0, count = 0;
  for (const f of [0, 1]) {
    const lines = new PlayersLaps(t, laps.filter((_, i) => half[i] === f));
    for (const car of cars) {
      const test = laps.filter((l, i) => half[i] !== f && l.car === car);
      const own = storedOf(car);
      const made = test.length ? lines.lineOf(car, own, cars, [], clamp) : null;
      if (!made) continue;
      for (const lap of test)
        for (let i = 0; i < t.n; i += 3) {
          if (!(Math.abs(t.kappa[i]) * lap.v[i] * lap.v[i] > CORNER_MS2) || !Number.isFinite(lap.n[i])) continue;
          // (a lap that went another way altogether says no more than that)
          stored += Math.min(4, Math.abs(lap.n[i] - own[i]));
          players += Math.min(4, Math.abs(lap.n[i] - made.n[i]));
          count++;
        }
    }
  }
  return { stored: stored / count, players: players / count };
}
