/**
 * Where a circuit's own racing line asks more of a car than it can do on V4, how far V4's driver moves off it (m,
 * + right), every `LINE_MOVE_STEP_M` of the stretch; 0 at both ends. The line the player is shown moves with it
 * (shown-line.ts). V3's driver keeps the line as it is.
 */
import type { RacingLineId, TrackSamplePoint } from "@/types/f1";

export interface V4LineMove {
  line: RacingLineId;
  /** Lap distance of the first move (m) */
  from: number;
  /** The moves (m, + right) from `from` on */
  moves: readonly number[];
  /** It makes up for how V4's driver follows a line, and is no better a line: the one the player is shown keeps the circuit's */
  driverOnly?: true;
}

export const LINE_MOVE_STEP_M = 10;

export const V4_LINE_MOVES: Readonly<Record<string, readonly V4LineMove[]>> = {
  bridgehampton: [
    // The long right-hander at 3275 m (Light Bulb). The GT3s' line swings across to the left edge and turns in at 210 km/h where the cars
    // brake: their rear stepped out there, and they left the road by 25 m or more on the left at 3100-3150 m. Moved to the
    // line of least sideways g, and least change of it, at the speed a GT3 has on the way in: straighter while it brakes
    {
      line: "gt3",
      from: 2820,
      moves: [0, -0.03, -0.19, -0.49, -0.76, -0.96, -1.09, -1.11, -1.04, -0.89, -0.68, -0.46, -0.23, 0.08, 0.49, 0.87, 1.28, 1.6, 1.77, 1.74, 1.53, 1.17, 0.77, 0.38, 0, -0.34, -0.61, -0.87, -1.11, -1.22, -1.14, -0.89, -0.52, -0.13, 0.24, 0.47, 0.56, 0.48, 0.29, -0.04, -0.48, -1, -1.47, -1.87, -2.05, -1.99, -1.72, -1.32, -0.9, -0.49, -0.15, 0, 0],
    },
  ],
  korea_national: [
    // The left-hander at 620 m. The line runs up to 0.8 m outside the road on the inside: the left wheels crossed the kerb onto
    // the grass as the car turned in, and about half the cars slid at 650 m, every lap. Held on the road, up to 1.5 m off the line
    { line: "f1", from: 590, moves: [0, 0.3, 0.9, 1.5, 1.4, 0.6, 0.1, 0] },
    { line: "gt3", from: 590, moves: [0, 0.3, 0.9, 1.5, 1.4, 0.6, 0.1, 0] },
  ],
  monaco: [
    // The exit at 2615-2621 m, before the line. The car runs up to 1.5 m outside its own line here and brushed the left
    // barrier: the LC26 lost 9 km/h and a GT3 4 km/h. Held further from that side over the exit. The driver's own: told
    // this line, it drives 0.3 m from the circuit's, which is the one to show
    { line: "f1", from: 2560, moves: [0, 0.1, 0.35, 0.6, 0.8, 0.9, 0.9, 0.8, 0.6, 0.35, 0.1, 0, 0], driverOnly: true },
    { line: "gt3", from: 2560, moves: [0, 0.1, 0.35, 0.6, 0.8, 0.9, 0.9, 0.8, 0.6, 0.35, 0.1, 0, 0], driverOnly: true },
  ],
  norisring: [
    // The left-hander at 960 m. The GT3s' line swings from the right side to hard left within 40 m, where the AMG still had to
    // brake: its rear stepped out, every lap. Moved to the line of least curvature, and least change of it
    { line: "gt3", from: 860, moves: [0, 0.1, 0.29, 0.46, 0.53, 0.47, 0.09, -0.52, -0.97, -1.1, -1.01, -0.75, -0.41, -0.07, 0.03, 0] },
  ],
  riverside: [
    // The esses at 930-1040 m. The GT3s' line all but straightens at 936 m and turns its hardest 20 m on: the Chaparrals,
    // the 934 and the M1 slid off by 7-20 m on the left. Moved to the line of least sideways g, and least change of it,
    // at the speed they have on the way in
    {
      line: "gt3",
      from: 760,
      moves: [0, 0.03, 0.15, 0.33, 0.56, 0.78, 0.89, 0.86, 0.59, 0.19, -0.24, -0.69, -1.07, -1.37, -1.52, -1.45, -1.1, -0.46, 0.32, 1.06, 1.38, 1.23, 0.79, 0.25, -0.15, -0.35, -0.4, -0.41, -0.28, -0.15, -0.05, 0.05, 0.13, 0.21, 0.27, 0.25, 0.2, 0.12, 0.05, 0, -0.04, -0.04, -0.02, 0, 0],
    },
  ],
  riverside_short: [
    // The same esses, on the short circuit's own line: the Chaparrals were off by 4-10 m there
    {
      line: "gt3",
      from: 760,
      moves: [0, 0.03, 0.15, 0.35, 0.56, 0.7, 0.7, 0.62, 0.45, 0.16, -0.28, -0.75, -1.13, -1.36, -1.45, -1.36, -1.01, -0.44, 0.29, 0.96, 1.33, 1.33, 1.06, 0.79, 0.45, 0.09, -0.18, -0.36, -0.45, -0.45, -0.43, -0.39, -0.29, -0.09, 0.12, 0.24, 0.3, 0.29, 0.25, 0.16, 0.06, 0, -0.01, 0, 0],
    },
  ],
  spielberg: [
    // Turn 3. The GT3s' line runs over the raised kerb inside it at 1265-1271 m: it threw the cars into the air and they
    // landed sliding, every lap. Held inside the kerb, up to 2 m off the line
    { line: "gt3", from: 1230, moves: [0, -0.5, -1.3, -2, -2, -1.3, -0.5, 0] },
  ],
  vir: [
    // The climbing esses. The GT3s' line turns from right to left within 20 m and then holds the left side for the last
    // right-hander. At 230 km/h the cars were 4 m right of it out of the left-hander, came back across it and left the
    // road by up to 4 m on the left at 2236 m, every lap. Moved to the line of least curvature, and least change of it,
    // within 3 m of it and 1.2 m inside the road's edges
    {
      line: "gt3",
      from: 1930,
      moves: [0, 0.02, 0.12, 0.22, 0.32, 0.38, 0.32, 0.19, 0.01, -0.1, -0.11, -0.01, 0.07, -0.09, -0.41, -0.53, -0.54, -0.36, -0.04, 0.44, 1, 1.67, 2.3, 2.76, 2.98, 2.97, 2.83, 2.66, 2.46, 2.26, 2.08, 1.92, 1.8, 1.67, 1.59, 1.67, 1.92, 2.25, 2.45, 2.31, 1.69, 0.92, 0.43, 0.17, 0.04, 0, 0],
    },
  ],
};

const NONE: readonly V4LineMove[] = [];

/** A circuit's stretches */
export function v4LineMovesOf(trackId: string | undefined): readonly V4LineMove[] {
  return trackId !== undefined && Object.hasOwn(V4_LINE_MOVES, trackId) ? V4_LINE_MOVES[trackId] : NONE;
}

/** The line whose moves a car on `line` takes: the road cars drive the GT3s' line where a circuit has none of theirs */
export function v4MovedLine(sample: Pick<TrackSamplePoint, "racingLineOffsetRoad">, line: RacingLineId): RacingLineId {
  return line === "road" && sample.racingLineOffsetRoad === undefined ? "gt3" : line;
}

/**
 * V4's move off `line` at lap distance `s` (m, + right), smooth between the stretch's moves; 0 off every stretch.
 * `shown`: the move of the line the player is shown, without the stretches for V4's driver alone
 */
export function v4LineMoveAt(trackId: string | undefined, line: RacingLineId, s: number, shown = false): number {
  for (const { line: of, from, moves, driverOnly } of v4LineMovesOf(trackId)) {
    const u = (s - from) / LINE_MOVE_STEP_M;
    if (of !== line || u < 0 || u >= moves.length - 1 || (shown && driverOnly)) continue;
    const i = Math.floor(u);
    const t = u - i;
    // (Catmull-Rom: the line's curvature is what this is for, so no corners at the moves)
    const [a, b, c, d] = [moves[i - 1] ?? 0, moves[i], moves[i + 1], moves[i + 2] ?? 0];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }
  return 0;
}
