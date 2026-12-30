/**
 * Two laps of one circuit side by side, for the data logger: the gap at equal track position, the corners and sectors
 * where time is won or lost, and what to say plainly when the two can't be compared fairly. Lap A is the one the gap is
 * of (positive: A is behind B). One lap alone works too: its values without a gap. Pure: no DOM, no Three.js.
 */
import type { TurnMetadata } from "@/types/f1";
import { gridOf, timeAtDistance, type LapGrid, type LapTrace } from "./lap-trace";
import { boardChoiceOfLap, isLapOfCurrentPhysics, lapModCar, type LapRecording } from "./lap-types";

/** The distance between two points of the comparison grid (m), and how many points it may have */
const GRID_STEP_M = 2;
const MIN_POINTS = 500;
const MAX_POINTS = 12_000;

/** Braking: this much pedal, held this far */
const BRAKE_ON = 0.2;
const BRAKE_HOLD_M = 6;
/** The braking is looked for from this far before the stretch: one lap may brake just ahead of the fastest point (m) */
const BRAKE_EARLY_M = 60;
/** Back on the throttle: this much pedal, held this far */
const THROTTLE_FULL = 0.95;
const THROTTLE_HOLD_M = 20;
/** The slowest point of a corner is looked for this far either side of its apex (m) */
const APEX_REACH_M = 80;
/** A start straight shorter than this goes with the first corner (m) */
const MIN_START_M = 150;

export interface Segment {
  /** null: the start straight, before the first corner's braking */
  turn: TurnMetadata | null;
  from: number;
  apex: number;
  to: number;
}

export interface LapAtCorner {
  /** The lowest speed around the apex */
  minKmh: number;
  /** Where the braking began (m along the lap), null without braking */
  brakeAtM: number | null;
  /** Where the throttle was back to full after the slowest point, null when never */
  throttleAtM: number | null;
}

export interface CornerRow {
  segment: Segment;
  /** A's time less B's over this stretch (s): positive, A lost it. null with one lap */
  gapChange: number | null;
  a: LapAtCorner | null;
  b: LapAtCorner | null;
}

export interface SectorRow {
  sector: 1 | 2 | 3;
  from: number;
  to: number;
  /** Official sector times (ms), 0 where the recording has none */
  aMs: number;
  bMs: number;
}

export interface ComparedLap {
  trace: LapTrace;
  sectorTimesMs: readonly number[];
}

export interface LapComparison {
  lengthM: number;
  /** Distances along the lap (m), from 0 to the length */
  s: Float64Array;
  a: LapGrid | null;
  b: LapGrid | null;
  /** A's time less B's at each distance (s), ending at the difference of the lap times; null with one lap */
  gap: Float64Array | null;
  corners: CornerRow[];
  sectors: SectorRow[];
}

/** The grid point at or just before `s` */
export const gridIndex = (s: Float64Array, v: number): number => {
  const step = s[1] - s[0];
  return Math.max(0, Math.min(s.length - 1, Math.floor(v / step + 1e-6)));
};

export function compareLaps(
  a: ComparedLap | null,
  b: ComparedLap | null,
  opts: { lengthM: number; turns?: readonly TurnMetadata[]; sectorSplitsM: readonly [number, number] },
): LapComparison {
  const { lengthM } = opts;
  const points = Math.max(MIN_POINTS, Math.min(MAX_POINTS, Math.round(lengthM / GRID_STEP_M) + 1));
  const s = new Float64Array(points);
  for (let i = 0; i < points; i++) s[i] = (i / (points - 1)) * lengthM;
  const gridA = a ? gridOf(a.trace, s) : null;
  const gridB = b ? gridOf(b.trace, s) : null;
  let gap: Float64Array | null = null;
  if (gridA && gridB) {
    gap = new Float64Array(points);
    for (let i = 0; i < points; i++) gap[i] = gridA.t[i] - gridB.t[i];
  }
  const segments = cornerSegments(s, gridA, gridB, opts.turns ?? [], lengthM);
  const corners = segments.map((segment): CornerRow => ({
    segment,
    gapChange:
      a && b
        ? timeAtDistance(a.trace, segment.to) - timeAtDistance(a.trace, segment.from) - (timeAtDistance(b.trace, segment.to) - timeAtDistance(b.trace, segment.from))
        : null,
    a: gridA ? atCorner(s, gridA, segment) : null,
    b: gridB ? atCorner(s, gridB, segment) : null,
  }));
  const [one, two] = opts.sectorSplitsM;
  const edges = [0, one, two, lengthM];
  const sectors = ([0, 1, 2] as const).map((i): SectorRow => ({
    sector: (i + 1) as 1 | 2 | 3,
    from: edges[i],
    to: edges[i + 1],
    aMs: a?.sectorTimesMs[i] ?? 0,
    bMs: b?.sectorTimesMs[i] ?? 0,
  }));
  return { lengthM, s, a: gridA, b: gridB, gap, corners, sectors };
}

/**
 * The lap cut into one stretch per corner, from the fastest point before it (where its braking starts) to the fastest
 * point before the next: a corner's braking, apex and the straight its exit speed carries down all count for it. The
 * run from the line to the first braking is its own stretch where it is long enough to matter
 */
function cornerSegments(s: Float64Array, a: LapGrid | null, b: LapGrid | null, turns: readonly TurnMetadata[], lengthM: number): Segment[] {
  const apexes = turns.filter((t) => t.sApprox > 0 && t.sApprox < lengthM).sort((p, q) => p.sApprox - q.sApprox);
  if (apexes.length === 0 || (!a && !b)) return [];
  const speed = (i: number) => (a && b ? a.speedKmh[i] + b.speedKmh[i] : (a ?? b)!.speedKmh[i]);
  /** The fastest point between two distances: the last of a flat top, where the braking starts */
  const fastest = (from: number, to: number) => {
    let best = gridIndex(s, from);
    for (let i = best; i <= gridIndex(s, to); i++) if (speed(i) >= speed(best)) best = i;
    return s[best];
  };
  const edges: number[] = [fastest(0, apexes[0].sApprox)];
  for (let k = 0; k + 1 < apexes.length; k++) edges.push(fastest(apexes[k].sApprox, apexes[k + 1].sApprox));
  edges.push(lengthM);
  const out: Segment[] = apexes.map((turn, k) => ({ turn, from: edges[k], apex: turn.sApprox, to: edges[k + 1] }));
  if (edges[0] >= MIN_START_M) out.unshift({ turn: null, from: 0, apex: edges[0] / 2, to: edges[0] });
  else out[0].from = 0;
  return out;
}

/** The first point from `from` to `to` where `v` reaches `on` and stays there `holdM` metres; null when none does */
function firstHeld(s: Float64Array, v: Float32Array, from: number, to: number, on: number, holdM: number, rising: boolean): number | null {
  for (let i = from; i <= to; i++) {
    if (v[i] < on || (rising && i > 0 && v[i - 1] >= on)) continue;
    let j = i;
    while (j + 1 < s.length && v[j + 1] >= on && s[j] - s[i] < holdM) j++;
    // Held to the lap's end counts
    if (s[j] - s[i] >= holdM || j === s.length - 1) return s[i];
  }
  return null;
}

function atCorner(s: Float64Array, lap: LapGrid, seg: Segment): LapAtCorner | null {
  if (!seg.turn) return null;
  const from = gridIndex(s, Math.max(seg.from, seg.apex - APEX_REACH_M));
  const to = gridIndex(s, Math.min(seg.to, seg.apex + APEX_REACH_M));
  let slow = from;
  for (let i = from; i <= to; i++) if (lap.speedKmh[i] < lap.speedKmh[slow]) slow = i;
  return {
    minKmh: lap.speedKmh[slow],
    // A braking already under way a little before the stretch belongs to the corner before
    brakeAtM: firstHeld(s, lap.brake, gridIndex(s, seg.from - BRAKE_EARLY_M), slow, BRAKE_ON, BRAKE_HOLD_M, true),
    throttleAtM: firstHeld(s, lap.throttle, slow, gridIndex(s, seg.to), THROTTLE_FULL, THROTTLE_HOLD_M, false),
  };
}

export interface Insight {
  segment: Segment;
  /** A's time less B's (s): positive, A lost it */
  gapChange: number;
  /** How much later A brakes (m), negative earlier; null when either lap doesn't brake there */
  brakeM: number | null;
  /** How much faster A is at the slowest point (km/h) */
  apexKmh: number | null;
  /** How much later A is back on full throttle (m), negative earlier */
  throttleM: number | null;
}

/** Differences smaller than these are not worth a word */
const SAY_GAP_S = 0.03;
const SAY_BRAKE_M = 5;
const SAY_APEX_KMH = 3;
const SAY_THROTTLE_M = 10;

/** The stretches that cost or won the most time, biggest first, with what A did differently there */
export function insightsOf(rows: readonly CornerRow[], max = 3): Insight[] {
  const diff = (a: number | null | undefined, b: number | null | undefined, least: number) =>
    a === null || a === undefined || b === null || b === undefined || Math.abs(a - b) < least ? null : a - b;
  return rows
    .filter((r): r is CornerRow & { gapChange: number } => r.gapChange !== null && Math.abs(r.gapChange) >= SAY_GAP_S)
    .sort((p, q) => Math.abs(q.gapChange) - Math.abs(p.gapChange))
    .slice(0, max)
    .map((r) => ({
      segment: r.segment,
      gapChange: r.gapChange,
      brakeM: diff(r.a?.brakeAtM, r.b?.brakeAtM, SAY_BRAKE_M),
      apexKmh: diff(r.a?.minKmh, r.b?.minKmh, SAY_APEX_KMH),
      throttleM: diff(r.a?.throttleAtM, r.b?.throttleAtM, SAY_THROTTLE_M),
    }));
}

/**
 * Whether two laps of a circuit were ranked on the same physics and circuit (a car's own restart too, between two laps of
 * one car): only then do their times compare. A lap that says no physics is on none
 */
export function sameBoard(a: LapRecording, b: LapRecording): boolean {
  if (!a.conditions || !b.conditions) return false;
  const of = (r: LapRecording) => boardChoiceOfLap(r.trackId, r.vehicle, r.conditions!.physicsVersion);
  const ca = of(a);
  const cb = of(b);
  if (ca === null || cb === null) return a.vehicle === b.vehicle && a.conditions.physicsVersion === b.conditions.physicsVersion;
  // Different cars' own restarts don't separate them
  return a.vehicle === b.vehicle ? ca === cb : ca.replace(/-car\d+$/, "") === cb.replace(/-car\d+$/, "");
}

export type Side = "a" | "b";

export type LapNotice =
  /** Two different cars (or mod cars) */
  | { kind: "cars" }
  /** The two were driven on different versions: their times don't compare */
  | { kind: "versions" }
  /** A lap (or both, on the same version) from before today's physics or circuit */
  | { kind: "old"; side: Side | "both" }
  /** A lap that doesn't say its physics: saved by an older version of the game */
  | { kind: "unknown"; side: Side }
  /** One wet, one dry */
  | { kind: "surface" }
  /** Driven on an earlier layout and fitted onto today's (ghost-align.ts) */
  | { kind: "layout"; side: Side }
  /** Broke track limits, or the autopilot drove some of it */
  | { kind: "invalid"; side: Side };

export interface NoticeLap {
  rec: LapRecording;
  /** Moved onto today's circuit by ghost-align.ts */
  aligned?: boolean;
  invalid?: boolean;
}

/** What to say plainly about these laps, the most important first */
export function lapNotices(a: NoticeLap | null, b: NoticeLap | null): LapNotice[] {
  const out: LapNotice[] = [];
  const sides = ([["a", a], ["b", b]] as const).filter((x): x is readonly [Side, NoticeLap] => x[1] !== null);
  const older = sides.filter(([, l]) => l.rec.conditions && !isLapOfCurrentPhysics(l.rec)).map(([side]) => side);
  const unknown = sides.filter(([, l]) => !l.rec.conditions).map(([side]) => side);
  if (a && b) {
    if (a.rec.vehicle !== b.rec.vehicle || lapModCar(a.rec) !== lapModCar(b.rec)) out.push({ kind: "cars" });
    // With one lap old, saying which says it all
    if (a.rec.conditions && b.rec.conditions && !sameBoard(a.rec, b.rec) && older.length !== 1) out.push({ kind: "versions" });
    if (a.rec.conditions && b.rec.conditions && a.rec.conditions.surface !== b.rec.conditions.surface) out.push({ kind: "surface" });
  }
  if (older.length === 2 && a && b && sameBoard(a.rec, b.rec)) out.push({ kind: "old", side: "both" });
  else for (const side of older) out.push({ kind: "old", side });
  for (const side of unknown) out.push({ kind: "unknown", side });
  for (const [side, lap] of sides) {
    if (lap.aligned) out.push({ kind: "layout", side });
    if (lap.invalid) out.push({ kind: "invalid", side });
  }
  return out;
}
