/**
 * Where the guided first lap is taught, and how fast its timed lap has to be: worked out from the circuit's own data and
 * the car's own braking guide, so it fits any car on any circuit. No DOM, no three.js.
 */
import type { AssistPreset } from "@/types/f1";
import { aheadM, type LessonCorner, type LessonCourse } from "./guided-lap";

/** A circuit's data, as the lesson reads it (`BuiltTrackData`) */
export interface CourseTrack {
  totalLengthM: number;
  getSampleAtDistance(s: number): { turnNumber: number; curvature: number };
}
/** The car's braking guide round it (`SimulatorCar.brakingGuide`), evenly spaced: what the racing line is coloured by */
export interface CourseGuide {
  speedMs: ArrayLike<number>;
  /** 1 red, 0.5 amber, 0 green */
  brakingZone: ArrayLike<number>;
}

/** The longest circuit the lesson is taught on (m): beyond it the timed lap is no short drive (the Nordschleife) */
export const LESSON_MAX_LENGTH_M = 7500;

/**
 * What makes a corner teach braking, the best first: a clear drop in speed, a red stretch long enough to see and act on,
 * and enough road from the grid to get up to speed. A slow car on a fast circuit has none of the first kind
 */
const KINDS = [
  { drop: 0.75, redM: 40, fromGridM: 250, entryMs: 22 },
  { drop: 0.86, redM: 20, fromGridM: 150, entryMs: 14 },
  { drop: 0.94, redM: 8, fromGridM: 80, entryMs: 8 },
] as const;
const RED = 0.9;
/** The road is straight again once it bends this much less than at the apex, or this gently (1/m) */
const EXIT_SHARE = 0.3;
const EXIT_CURV = 1 / 400;
const EXIT_MIN_M = 40;
const EXIT_MAX_M = 220;

interface Braking extends LessonCorner {
  fromGridM: number;
  redM: number;
  entryMs: number;
}

/** Every corner braked for on a lap from the grid, in the order they come */
function corners(track: CourseTrack, guide: CourseGuide, gridS: number): Braking[] {
  const n = guide.speedMs.length;
  const L = track.totalLengthM;
  if (!(n > 8) || !(L > 0)) return [];
  const ds = L / n;
  const at = (i: number) => ((i % n) + n) % n;
  const first = Math.floor((((gridS % L) + L) % L) / ds);
  const out: Braking[] = [];
  for (let i = first + 1; i < first + n; i++) {
    if (!(guide.brakingZone[at(i)] >= RED) || guide.brakingZone[at(i - 1)] >= RED) continue;
    let end = i;
    while (end < i + n && guide.brakingZone[at(end)] >= RED) end++;
    // The slowest point from there: the speed stops falling
    let apex = end;
    while (apex < end + n / 4 && guide.speedMs[at(apex + 1)] <= guide.speedMs[at(apex)] + 0.01) apex++;
    const apexS = at(apex) * ds;
    const sample = track.getSampleAtDistance(apexS);
    const bend = Math.abs(sample.curvature);
    let exitM = EXIT_MIN_M;
    while (exitM < EXIT_MAX_M && Math.abs(track.getSampleAtDistance((apexS + exitM) % L).curvature) > Math.max(EXIT_CURV, bend * EXIT_SHARE)) exitM += 5;
    out.push({
      turn: sample.turnNumber,
      side: sample.curvature < 0 ? -1 : 1,
      brakeS: at(i) * ds,
      turnInS: at(end) * ds,
      turnInMs: guide.speedMs[at(end)],
      apexS,
      exitS: (apexS + exitM) % L,
      fromGridM: (i - first) * ds,
      redM: (end - i) * ds,
      entryMs: guide.speedMs[at(i)],
    });
  }
  return out;
}

/**
 * The corner to teach on: the first from the grid that is braked for plainly. `runUpS`: where practising a corner puts
 * the car down. Null where the car brakes for nothing (an oval flat out)
 */
export function lessonCourse(track: CourseTrack, guide: CourseGuide | null | undefined, gridS: number, runUpS: (turn: number) => number): LessonCourse | null {
  if (!guide) return null;
  const all = corners(track, guide, gridS);
  const L = track.totalLengthM;
  for (const kind of KINDS) {
    for (const c of all) {
      if (c.turn <= 0 || c.redM < kind.redM || c.fromGridM < kind.fromGridM || c.entryMs < kind.entryMs) continue;
      const apexMs = guide.speedMs[Math.round((c.apexS / L) * guide.speedMs.length) % guide.speedMs.length];
      if (apexMs > c.entryMs * kind.drop) continue;
      // The run-up must leave the braking still to do
      const runUpM = aheadM(runUpS(c.turn), c.brakeS, L);
      if (runUpM < 30) continue;
      const { turn, side, brakeS, turnInS, turnInMs, apexS, exitS } = c;
      return { lengthM: L, corner: { turn, side, brakeS, turnInS, turnInMs, apexS, exitS }, approachM: Math.min(L * 0.48, Math.max(c.fromGridM, runUpM) + 200) };
    }
  }
  return null;
}

/** A lap at the guide's own speeds (ms): the pace of a car the AI has no plan for (a mod's) */
export function guideLapMs(track: Pick<CourseTrack, "totalLengthM">, guide: CourseGuide | null | undefined): number | null {
  const n = guide?.speedMs.length ?? 0;
  if (!guide || n === 0) return null;
  let s = 0;
  for (let i = 0; i < n; i++) s += track.totalLengthM / n / Math.max(5, guide.speedMs[i]);
  return Math.round(s * 1000);
}

/**
 * How much slower than the AI's lap the target is. Easy on purpose: a first clean lap with a corner or two gone slowly
 * is inside it, one with a trip over the grass is not. The less the car helps, and the coarser the controls, the easier
 */
const EASY: Record<AssistPreset, number> = { assisted: 1.35, semi_pro: 1.4, pro: 1.45 };
const COARSE_CONTROLS = 0.05;

/** The timed lap's target (ms), a whole second. Null without a lap of the AI's to go by */
export function lessonTargetMs(aiLapMs: number | null, assists: AssistPreset, device: "keyboard" | "controller" | "wheel" | "touch"): number | null {
  if (aiLapMs === null || !(aiLapMs > 0)) return null;
  const factor = EASY[assists] + (device === "keyboard" || device === "touch" ? COARSE_CONTROLS : 0);
  return Math.ceil((aiLapMs * factor) / 1000) * 1000;
}
