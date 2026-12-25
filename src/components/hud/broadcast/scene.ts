/** What the three looks of the broadcast's graphics share: the moment they draw, the words, and how a value reads */
import type { BroadcastCar, BroadcastEvent, LowerThird } from "@/lib/broadcast/programme";
import type { TimingBoard, TimingRow } from "@/lib/broadcast/replay-timing";
import { BOARD_STEP_S } from "@/lib/broadcast/replay-timing";
import { formatGap, formatLapTime } from "../hud-format";
import { inOutCubic, isStill, lerp, type Kit } from "./kit";

export interface BroadcastWords {
  lap: string;
  finalLap: string;
  interval: string;
  gap: string;
  leader: string;
  pit: string;
  out: string;
  finished: string;
  winner: string;
  fastestLap: string;
  pitLane: string;
  best: string;
  last: string;
  race: string;
  practice: string;
  battleFor: (position: number) => string;
  laps: (count: number) => string;
  lapsDown: (count: number) => string;
  /** Capitals the language's own way */
  upper: (text: string) => string;
}

export interface BroadcastGauge {
  /** In the player's unit */
  speed: number;
  unit: string;
  /** "N", "R", "1"…; null when it isn't known */
  gear: string | null;
  /** 0..1 up to the limiter; null when it isn't known */
  revs: number | null;
  throttle: number;
  brake: number;
}

export interface BroadcastMoment {
  tS: number;
  /** The car the picture follows, and for how long it has (s, on the viewer's clock) */
  focusId: string;
  focusForS: number;
  gauge: BroadcastGauge | null;
  /** Every car's place on the ground, for the map: car id, x, z */
  places: readonly { id: string; x: number; z: number }[];
  /** How far up from the picture's bottom the graphics stay (units): the replay's controls are there */
  bottom: number;
  /** The lower third that is up, and how far ahead of the replay's time the rest comes in (s; programme.ts HoldClock) */
  card: LowerThird | null;
  introS: number;
}

export interface Scene {
  k: Kit;
  event: BroadcastEvent;
  words: BroadcastWords;
  now: BroadcastMoment;
  board: TimingBoard | null;
  /** Where a row is in the list just now: rows trade places by sliding past each other */
  slot: (row: TimingRow) => number;
  /** The timing is up (it comes in after the title) (0..1) */
  timingIn: number;
  /** …and the dial, which waits until the opening title has left the picture's foot */
  gaugeIn: number;
}

/** Where every row sits while the order changes under it */
export function slotsOf(event: BroadcastEvent, board: TimingBoard | null, tS: number): Scene["slot"] {
  if (!board) return () => 0;
  const before = event.timing.boardAt(board.tS - BOARD_STEP_S);
  const k = isStill() ? 1 : inOutCubic((tS - board.tS) / (BOARD_STEP_S * 0.92));
  const was = new Map(before?.rows.map((r) => [r.id, r.position - 1]) ?? []);
  return (row) => lerp(was.get(row.id) ?? row.position - 1, row.position - 1, k);
}

export const carOf = (s: Scene, id: string): BroadcastCar | null => s.event.cars.get(id) ?? null;

/** A row's last column: how far behind, or what else there is to say of it */
export function rowNote(row: TimingRow, mode: "interval" | "gap", words: BroadcastWords): { text: string; kind: "word" | "time" | "tag" } {
  if (row.out) return { text: words.upper(words.out), kind: "tag" };
  if (row.pit && !row.finished) return { text: words.upper(words.pit), kind: "tag" };
  if (row.position === 1) return { text: words.upper(mode === "interval" ? words.interval : words.leader), kind: "word" };
  const laps = mode === "interval" ? row.intervalLaps : row.lapsDown;
  if (laps > 0) return { text: words.lapsDown(laps), kind: "time" };
  const s = mode === "interval" ? row.intervalS : row.gapS;
  return { text: s === null ? "" : `+${formatGap(s)}`, kind: "time" };
}

export const lapTime = (ms: number | null) => (ms === null ? "" : formatLapTime(ms));

/** "3" and "12": the lap the race is on, held at its last */
export function raceLap(s: Scene): { lap: number; total: number | null; final: boolean; over: boolean } {
  const total = s.event.totalLaps;
  const lap = Math.max(1, s.board?.lap ?? 1);
  const over = s.now.tS >= s.event.timing.wonS;
  return { lap: total ? Math.min(total, lap) : lap, total, final: total !== null && total > 1 && lap >= total && !over, over };
}

/** The race's clock from the lights (s) */
export const raceClock = (s: Scene) => Math.max(0, Math.min(s.now.tS, s.event.timing.wonS) - s.event.timing.raceStartS);
export function clockText(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** The gap between two cars over the last while, oldest first; nulls left out */
export function gapTrace(s: Scene, ahead: string, behind: string, seconds: number, step = 0.5): number[] {
  const out: number[] = [];
  for (let t = s.now.tS - seconds; t <= s.now.tS + 1e-6; t += step) {
    const gap = s.event.timing.gapBetween(ahead, behind, t) ?? s.event.timing.gapBetween(behind, ahead, t);
    if (gap !== null) out.push(gap);
  }
  return out;
}

/** The circuit's outline fitted into a box, kept per event and size */
const fitted = new WeakMap<object, Map<string, { points: [number, number][]; at: (x: number, z: number) => [number, number] }>>();
export function mapIn(event: BroadcastEvent, w: number, h: number) {
  let sizes = fitted.get(event);
  if (!sizes) fitted.set(event, (sizes = new Map()));
  const key = `${w}x${h}`;
  let map = sizes.get(key);
  if (!map) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const p of event.outline) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
    }
    // Turned on its side when that fills the box better
    const turn = (x1 - x0 > z1 - z0) !== w > h;
    const dx = turn ? z1 - z0 : x1 - x0;
    const dz = turn ? x1 - x0 : z1 - z0;
    const scale = Math.min(w / Math.max(1, dx), h / Math.max(1, dz));
    const ox = (w - dx * scale) / 2;
    const oz = (h - dz * scale) / 2;
    const at = (x: number, z: number): [number, number] => (turn ? [ox + (z1 - z) * scale, oz + (x - x0) * scale] : [ox + (x - x0) * scale, oz + (z - z0) * scale]);
    map = { points: event.outline.map((p) => at(p.x, p.z)), at };
    sizes.set(key, map);
  }
  return map;
}

/** The circuit drawn from its start line on, `drawn` of the way round (0..1) */
export function strokeMap(s: Scene, x: number, y: number, w: number, h: number, drawn: number, layers: readonly { width: number; color: string }[]): void {
  const { g } = s.k;
  const { points } = mapIn(s.event, w, h);
  if (points.length < 2 || drawn <= 0) return;
  const n = Math.max(2, Math.ceil(points.length * Math.min(1, drawn)));
  g.beginPath();
  g.moveTo(x + points[0][0], y + points[0][1]);
  for (let i = 1; i < n; i++) g.lineTo(x + points[i][0], y + points[i][1]);
  if (drawn >= 1 && !s.event.oneWay) g.closePath();
  g.lineJoin = "round";
  g.lineCap = "round";
  for (const layer of layers) {
    g.lineWidth = layer.width;
    g.strokeStyle = layer.color;
    g.stroke();
  }
}
