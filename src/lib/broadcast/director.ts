/**
 * The replay's television director: which car the picture is on at every moment of a race, from which camera, and when it
 * cuts. The recording is all there, so the whole coverage is planned at once and a cut lands before the pass or the
 * crash it is for, not after. The plan follows from the recording alone: the same replay is always directed the same
 * way, played, sought or made into a clip. No DOM and no three.js in here.
 */
import type { CameraMode } from "@/types/f1";
import { REPLAY_FIELD, type ReplayBuffer } from "@/lib/sim/replay-buffer";
import type { ReplayHighlight, ReplayHighlightKind } from "@/lib/sim/replay-highlights";
import type { ReplayTiming, TimingRow } from "./replay-timing";

export interface DirectorShot {
  fromS: number;
  toS: number;
  carId: string;
  /** The car it is racing, which the trackside cameras keep in the picture too */
  withId: string | null;
  camera: CameraMode;
  /** 0..1: where the helicopter is for this shot (camera-rig.ts) */
  shot: number;
}

export interface CoverageOptions {
  buffer: ReplayBuffer;
  timing: ReplayTiming;
  /** Every moment worth seeing (replay-highlights.ts), not just the ones the reel has room for */
  highlights: readonly ReplayHighlight[];
  lengthM: number;
  /** Where round the lap the trackside coverage goes from one camera to the next (m) */
  cutsM: readonly number[];
  /** The player's own car: it is given more of the coverage than its place would earn */
  playerId: string | null;
}

/** No shot is shorter than this (s) */
export const SHOT_MIN_S = 3;
/** A trackside shot neither begins nor ends within this of the trackside cameras' own cut (s) */
const CLEAR_OF_CUT_S = 1.6;
/** Two cars this close (s) are one picture */
const TOGETHER_S = 0.9;
/** A car is racing the next one within this (s) */
const RACING_S = 1.3;

/** What a moment is given before and after it (s), and what it is worth against the others */
const MOMENT: Record<ReplayHighlightKind, { before: number; after: number; worth: number }> = {
  contact: { before: 4.5, after: 5, worth: 7 },
  wall: { before: 4.5, after: 6, worth: 7 },
  overtake: { before: 6.5, after: 3.5, worth: 6 },
  offTrack: { before: 3.5, after: 5, worth: 5 },
  slide: { before: 3.5, after: 3.5, worth: 3.5 },
  fastestLap: { before: 8, after: 2.5, worth: 6 },
};

/** The views the coverage goes to between its trackside shots, and how often each against the others */
const INSERTS: readonly { camera: CameraMode; alone: number; racing: number }[] = [
  // Over the driver's head, the car ahead in the picture: the shot for a chase
  { camera: "tv_pod", alone: 2.4, racing: 5 },
  { camera: "helicopter", alone: 2, racing: 2.4 },
  { camera: "cockpit_shoulder", alone: 1.4, racing: 1 },
  { camera: "chase_low", alone: 1.1, racing: 0.8 },
];

interface Story {
  fromS: number;
  toS: number;
  carId: string;
  withId: string | null;
  worth: number;
  /** The one view it must be seen from; null: the director's own choice */
  camera: CameraMode | null;
  /** Something happens in it, and it is filmed in one view: a pass from the car that makes it now and then, the rest from outside */
  moment: "pass" | "other" | null;
}

/** A stream of numbers in [0, 1), the same for the same seed */
function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The shot on air at a moment */
export function shotOnAir(shots: readonly DirectorShot[], tS: number): DirectorShot | null {
  let lo = 0;
  let hi = shots.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (shots[mid].fromS <= tS) lo = mid + 1;
    else hi = mid;
  }
  return shots[Math.max(0, lo - 1)] ?? null;
}

/** The whole recording's coverage: shots end to end, in order */
export function planCoverage(options: CoverageOptions): DirectorShot[] {
  const { buffer } = options;
  if (buffer.frameCount < 2 || buffer.carIds().length === 0) return [];
  return new Coverage(options).shots();
}

class Coverage {
  private readonly startS: number;
  private readonly endS: number;
  private readonly random: () => number;
  private readonly cutsM: readonly number[];
  private lastInsert: CameraMode | null = null;

  constructor(private readonly o: CoverageOptions) {
    this.startS = o.buffer.startS;
    this.endS = o.buffer.endS;
    this.random = numbers(Math.round(this.endS * 20) + o.buffer.frameCount * 31);
    this.cutsM = [...o.cutsM].sort((a, b) => a - b);
  }

  shots(): DirectorShot[] {
    const stories = this.fill(this.moments());
    const shots: DirectorShot[] = [];
    for (const story of stories) this.film(story, shots);
    return this.tidy(shots);
  }

  /** The moments that must be seen, the bigger ones first, none over another */
  private moments(): Story[] {
    const { timing, highlights, playerId } = this.o;
    const wanted: Story[] = [];
    const want = (fromS: number, toS: number, carId: string | undefined, worth: number, camera: CameraMode | null = null, withId: string | null = null, moment: "pass" | "other" = "other") => {
      if (carId) wanted.push({ fromS: Math.max(this.startS, fromS), toS: Math.min(this.endS, toS), carId, withId, worth, camera, moment });
    };
    if (timing.isRace) {
      const go = timing.raceStartS;
      if (go > this.startS + 0.5 || this.startS < 1) {
        const grid = timing.boardAt(go + 0.5)?.rows ?? [];
        // The lights from the trackside, then the pack from the air as it reaches the first corner
        want(go - 6, go + 4.5, grid[0]?.id, 100, "tv_side", grid[1]?.id ?? null);
        want(go + 4.5, go + 12, grid[Math.min(2, grid.length - 1)]?.id, 99, "helicopter");
      }
      if (Number.isFinite(timing.wonS)) {
        const order = timing.boardAt(this.endS)?.rows.filter((r) => r.finished) ?? [];
        want(timing.wonS - 9, timing.wonS + 4, order[0]?.id, 98, "tv_side");
        for (const row of order.slice(1)) {
          const at = timing.finishOf(row.id);
          if (at === null) continue;
          if (row.id === playerId) want(at - 7, at + 4, row.id, 97, "tv_side");
          else if (row.position <= 3) want(at - 4, at + 2.5, row.id, 60, "tv_side");
        }
      }
      for (const id of new Set([playerId, timing.boardAt(this.endS)?.rows[0]?.id])) {
        for (const stop of id ? timing.pitStops(id) : []) want(stop.fromS - 1, Math.min(stop.toS + 2, stop.fromS + 14), id ?? undefined, 24, "helicopter");
      }
    }
    for (const h of highlights) {
      const m = MOMENT[h.kind];
      want(h.tS - m.before, h.tS + m.after, h.carId, m.worth * 3 + h.score * 2, null, h.otherId ?? null, h.kind === "overtake" ? "pass" : "other");
    }
    wanted.sort((a, b) => b.worth - a.worth || a.fromS - b.fromS);
    const kept: Story[] = [];
    for (const story of wanted) {
      if (story.toS - story.fromS < SHOT_MIN_S || !this.present(story.carId, story.fromS)) continue;
      // Cut short where a bigger one begins or ends, and dropped when too little is left
      let { fromS, toS } = story;
      for (const k of kept) {
        if (k.toS <= fromS || k.fromS >= toS) continue;
        if (k.fromS - fromS > toS - k.toS) toS = Math.min(toS, k.fromS);
        else fromS = Math.max(fromS, k.toS);
      }
      const most = story.toS - story.fromS;
      if (toS - fromS < Math.max(SHOT_MIN_S, most * 0.6) || kept.some((k) => k.fromS < toS && k.toS > fromS)) continue;
      kept.push({ ...story, fromS, toS });
    }
    return kept.sort((a, b) => a.fromS - b.fromS);
  }

  /** The rest of the race round those moments: whoever has the best race just then, and nobody for too long */
  private fill(moments: readonly Story[]): Story[] {
    const out: Story[] = [];
    const seen = new Map<string, number>();
    const aired = (id: string, seconds: number) => {
      for (const [other, v] of seen) seen.set(other, v * Math.exp(-seconds / 45));
      seen.set(id, Math.min(0.8, (seen.get(id) ?? 0) + seconds * 0.04));
    };
    let t = this.startS;
    const upTo = (endS: number) => {
      // Too short a gap for a story of its own: the one before it stays on
      if (endS - t < SHOT_MIN_S + 1) {
        const last = out.at(-1);
        if (last) last.toS = endS;
        else if (endS > t) out.push({ ...this.pick(t, seen), fromS: t, toS: endS });
        t = endS;
        return;
      }
      while (t < endS) {
        const story = this.pick(t, seen);
        const wants = (story.withId ? 15 : 9) + this.random() * (story.withId ? 9 : 5);
        const toS = endS - (t + wants) < 6 ? endS : t + wants;
        out.push({ ...story, fromS: t, toS });
        aired(story.carId, toS - t);
        t = toS;
      }
    };
    for (const m of moments) {
      if (m.fromS > t) upTo(m.fromS);
      out.push({ ...m, fromS: t });
      aired(m.carId, m.toS - t);
      t = m.toS;
    }
    if (this.endS > t) upTo(this.endS);
    return out;
  }

  private pick(tS: number, seen: ReadonlyMap<string, number>): Omit<Story, "fromS" | "toS"> {
    const { timing, playerId, buffer } = this.o;
    const base = { worth: 0, camera: null, moment: null } as const;
    if (!timing.isRace) return { ...base, carId: playerId ?? buffer.carIds()[0], withId: null };
    const worth = new Map<string, number>();
    const looks = [1, 4, 8];
    for (const ahead of looks) {
      const rows = timing.boardAt(Math.min(this.endS, tS + ahead))?.rows ?? [];
      rows.forEach((row, i) => worth.set(row.id, (worth.get(row.id) ?? 0) + this.interest(row, rows[i + 1]) / looks.length));
    }
    let best: string | null = null;
    let most = -Infinity;
    for (const [id, w] of worth) {
      const v = w * (1 - (seen.get(id) ?? 0));
      if (v > most && this.present(id, tS)) {
        most = v;
        best = id;
      }
    }
    const carId = best ?? playerId ?? buffer.carIds()[0];
    return { ...base, carId, withId: this.rivalOf(carId, tS + 4) };
  }

  /** What a car's race is worth watching just then */
  private interest(row: TimingRow, behind: TimingRow | undefined): number {
    if (row.out) return 0;
    if (row.finished || row.pit) return 0.12;
    const place = 0.35 + 0.65 / row.position;
    const mine = row.id === this.o.playerId;
    const near = (gap: number | null, laps: number) => (gap === null || laps > 0 ? 0 : Math.max(0, 1 - gap / RACING_S));
    const chasing = near(row.intervalS, row.intervalLaps);
    const chased = behind && !behind.pit && !behind.out ? near(behind.intervalS, behind.intervalLaps) : 0;
    return place + (mine ? 0.55 : 0) + (1.7 * chasing + 1 * chased) * (0.55 + 0.6 / Math.sqrt(row.position) + (mine ? 0.5 : 0));
  }

  private rivalOf(id: string, tS: number): string | null {
    const rows = this.o.timing.boardAt(Math.min(this.endS, tS))?.rows ?? [];
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0 || rows[i].pit || rows[i].out) return null;
    const gap = (r: TimingRow | undefined) => (r && r.intervalS !== null && r.intervalLaps === 0 && !r.pit && !r.out ? r.intervalS : Infinity);
    const ahead = i > 0 ? gap(rows[i]) : Infinity;
    const behind = gap(rows[i + 1]);
    if (Math.min(ahead, behind) > TOGETHER_S) return null;
    return ahead <= behind ? rows[i - 1].id : rows[i + 1].id;
  }

  /** A story in shots: mostly the trackside cameras, with something closer between them */
  private film(story: Story, out: DirectorShot[]): void {
    const { carId, withId } = story;
    const add = (fromS: number, toS: number, camera: CameraMode) => {
      const last = out.at(-1);
      if (last && last.carId === carId && last.camera === camera) last.toS = toS;
      else out.push({ fromS, toS, carId, withId, camera, shot: this.random() });
      if (camera !== "tv_side") this.lastInsert = camera;
    };
    if (story.camera) return add(story.fromS, story.toS, story.camera);
    if (story.moment) {
      const r = this.random();
      return add(story.fromS, story.toS, r < 0.72 ? "tv_side" : story.moment === "pass" && r < 0.86 ? "tv_pod" : "helicopter");
    }
    let t = story.fromS;
    // A new car on the picture is seen from outside first; the same one again is seen from somewhere else
    const last = out.at(-1);
    let trackside = !(last && last.carId === carId && last.camera === "tv_side");
    while (t < story.toS) {
      const left = story.toS - t;
      const wants = trackside ? 9 + this.random() * 7 : 5 + this.random() * 3;
      let toS = left - wants < SHOT_MIN_S + 1 ? story.toS : this.nearCut(carId, t + wants, t + Math.max(SHOT_MIN_S, wants - 3), Math.min(story.toS - SHOT_MIN_S, t + wants + 4));
      if (story.toS - toS < SHOT_MIN_S) toS = story.toS;
      add(t, toS, trackside ? "tv_side" : this.insert(withId !== null));
      trackside = !trackside;
      t = toS;
    }
  }

  private insert(racing: boolean): CameraMode {
    const choices = INSERTS.filter((i) => i.camera !== this.lastInsert);
    const weigh = (i: (typeof INSERTS)[number]) => (racing ? i.racing : i.alone);
    let at = this.random() * choices.reduce((sum, i) => sum + weigh(i), 0);
    return (choices.find((i) => (at -= weigh(i)) < 0) ?? choices[0]).camera;
  }

  /** The trackside cameras' own cut nearest `tS` between two moments; `tS` when there is none */
  private nearCut(id: string, tS: number, fromS: number, toS: number): number {
    let best = tS;
    let off = Infinity;
    for (const cut of this.cutsBetween(id, fromS, toS)) {
      if (Math.abs(cut - tS) >= off) continue;
      off = Math.abs(cut - tS);
      best = cut;
    }
    return best;
  }

  /** When the trackside coverage of a car goes to its next camera, between two moments */
  private cutsBetween(id: string, fromS: number, toS: number): number[] {
    const { cutsM } = this;
    const found: number[] = [];
    const col = this.o.buffer.columnOf(id);
    if (cutsM.length < 2 || col < 0 || !(toS > fromS)) return found;
    const step = 0.2;
    let was = this.lapAt(col, fromS);
    for (let t = fromS + step; t <= toS + 1e-6; t += step) {
      const now = this.lapAt(col, t);
      // (a car placed elsewhere, or going backwards, crosses nothing)
      const moved = (((now - was) % this.o.lengthM) + this.o.lengthM) % this.o.lengthM;
      if (moved > 0 && moved < 40) {
        for (const cut of cutsM) {
          const past = (((now - cut) % this.o.lengthM) + this.o.lengthM) % this.o.lengthM;
          if (past < moved) found.push(t - (step * past) / moved);
        }
      }
      was = now;
    }
    return found.sort((a, b) => a - b);
  }

  /** Where round the lap a car is (m) */
  private lapAt(col: number, tS: number): number {
    const { buffer, lengthM } = this.o;
    const i = buffer.indexAt(tS);
    const read = (k: number) => {
      const s = buffer.field(k, col, REPLAY_FIELD.s);
      return Number.isNaN(s) ? buffer.field(k, col, REPLAY_FIELD.distM) : s;
    };
    const a = read(i);
    if (i + 1 >= buffer.frameCount) return a;
    const t0 = buffer.timeAt(i);
    const t1 = buffer.timeAt(i + 1);
    const step = (((read(i + 1) - a) % lengthM) + lengthM) % lengthM;
    return t1 > t0 && step < 40 ? a + step * Math.min(1, Math.max(0, (tS - t0) / (t1 - t0))) : a;
  }

  private present(id: string, tS: number): boolean {
    const { buffer } = this.o;
    const col = buffer.columnOf(id);
    return col >= 0 && !Number.isNaN(buffer.field(buffer.indexAt(tS), col, REPLAY_FIELD.x));
  }

  /**
   * The joins moved off the trackside cameras' own cuts, so that no picture is up for a blink: a trackside shot begins on
   * the cut it would have had a moment later, and ends on the one it had a moment before
   */
  private tidy(shots: DirectorShot[]): DirectorShot[] {
    for (let i = 1; i < shots.length; i++) {
      const before = shots[i - 1];
      const after = shots[i];
      const join = after.fromS;
      let at = join;
      if (after.camera === "tv_side") {
        const cut = this.cutsBetween(after.carId, join + 0.05, join + CLEAR_OF_CUT_S)[0];
        if (cut !== undefined) at = cut + 0.01;
      }
      if (at === join && before.camera === "tv_side") {
        const cut = this.cutsBetween(before.carId, join - CLEAR_OF_CUT_S, join - 0.05).at(-1);
        if (cut !== undefined) at = cut - 0.01;
      }
      if (at - before.fromS < SHOT_MIN_S * 0.7 || after.toS - at < SHOT_MIN_S * 0.7) continue;
      before.toS = at;
      after.fromS = at;
    }
    return shots;
  }
}
