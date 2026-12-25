/**
 * What the broadcast's graphics show at any moment of a race's replay (components/hud/broadcast draws them): which
 * lower third is up, how far in or out it is, and what the timing pages through. Everything follows from the replay's own
 * clock, so a graphic is the same played, sought or made into a clip. No DOM and no three.js in here.
 */
import type { CarClassId } from "@/lib/cars/car-registry";
import type { ReplayTiming, TimingBattle } from "./replay-timing";

/** The looks: open-wheel cars', prototypes' and mixed grids', and everything else's */
export type BroadcastPackage = "grandPrix" | "endurance" | "sprint";
export const BROADCAST_PACKAGES: readonly BroadcastPackage[] = ["grandPrix", "endurance", "sprint"];
/** The player's choice: off, by the cars on track, or always one of them */
export type BroadcastChoice = "auto" | BroadcastPackage | "off";
export const BROADCAST_CHOICES: readonly BroadcastChoice[] = ["auto", ...BROADCAST_PACKAGES, "off"];
export const isBroadcastChoice = (v: unknown): v is BroadcastChoice => BROADCAST_CHOICES.includes(v as BroadcastChoice);

export interface BroadcastCar {
  id: string;
  /** Three or four letters */
  code: string;
  /** "" when only one name is known */
  first: string;
  last: string;
  number: number | null;
  /** Its own colour ("#rrggbb") */
  color: string;
  isPlayer: boolean;
  classId: CarClassId;
  className: string;
  classColor: string;
  /** The car's name */
  car: string;
}

/** The race a programme is about */
export interface BroadcastEvent {
  timing: ReplayTiming;
  cars: ReadonlyMap<string, BroadcastCar>;
  venue: string;
  lengthM: number;
  totalLaps: number | null;
  /** The centreline, evenly spaced, for the circuit's map */
  outline: readonly { x: number; z: number }[];
  /** The recording's first moment (s), and whether that is the run's own beginning */
  startS: number;
  fromTheStart: boolean;
}

/** The look that suits the cars on track */
export function packageFor(cars: Iterable<BroadcastCar>): BroadcastPackage {
  const classes = new Set<CarClassId>();
  for (const car of cars) classes.add(car.classId);
  if (classes.size > 1 || classes.has("hypercar") || classes.has("proto")) return "endurance";
  return classes.has("f1") || classes.has("fs") ? "grandPrix" : "sprint";
}

/** A graphic's way in and out: how long it has been up and how long it has left (s) */
interface Timed {
  inS: number;
  leftS: number;
}
export type LowerThird = Timed &
  (
    | { kind: "title" }
    | { kind: "winner"; id: string }
    | { kind: "fastest"; id: string; ms: number }
    | { kind: "pit"; id: string; sinceS: number }
    | { kind: "driver"; id: string }
    | { kind: "battle"; battle: TimingBattle }
  );

/** The opening title, from this long after the recording begins, for this long (s) */
export const TITLE_FROM_S = 0.6;
export const TITLE_S = 6.4;
const WINNER_S = 9;
const FASTEST_S = 6;
export const DRIVER_S = 6.5;
/** A fight is shown this long, then left alone this long before it is shown again */
const BATTLE_ON_S = 22;
const BATTLE_OFF_S = 16;
const PIT_AFTER_S = 1.2;

/** The lower third at a moment; one at a time, the bigger news first */
export function lowerThirdAt(event: BroadcastEvent, tS: number, focusId: string, focusForS: number): LowerThird | null {
  const { timing } = event;
  const during = (fromS: number, lengthS: number): Timed | null => {
    const inS = tS - fromS;
    return inS >= 0 && inS < lengthS ? { inS, leftS: lengthS - inS } : null;
  };
  if (timing.isRace && Number.isFinite(timing.wonS)) {
    const won = during(timing.wonS + 0.4, WINNER_S);
    const id = won ? timing.boardAt(timing.wonS + 0.5)?.rows[0]?.id : undefined;
    if (won && id) return { kind: "winner", id, ...won };
  }
  if (event.fromTheStart) {
    const title = during(event.startS + TITLE_FROM_S, TITLE_S);
    if (title) return { kind: "title", ...title };
  }
  if (timing.isRace) {
    for (let i = timing.fastestLaps.length - 1; i >= 0; i--) {
      const lap = timing.fastestLaps[i];
      if (lap.tS > tS) continue;
      const up = during(lap.tS + 0.3, FASTEST_S);
      if (up) return { kind: "fastest", id: lap.id, ms: lap.ms, ...up };
      break;
    }
  }
  const pitS = timing.pitSince(focusId, tS);
  if (pitS !== null && tS - pitS > PIT_AFTER_S && timing.isRace) return { kind: "pit", id: focusId, sinceS: tS - pitS, inS: tS - pitS - PIT_AFTER_S, leftS: Infinity };
  if (focusForS < DRIVER_S) return { kind: "driver", id: focusId, inS: focusForS, leftS: DRIVER_S - focusForS };
  for (const battle of timing.battles()) {
    if (battle.fromS > tS) break;
    if (battle.toS < tS || (battle.ahead !== focusId && battle.behind !== focusId)) continue;
    const phase = (tS - battle.fromS) % (BATTLE_ON_S + BATTLE_OFF_S);
    if (phase >= BATTLE_ON_S) return null;
    return { kind: "battle", battle, inS: Math.min(phase, focusForS - DRIVER_S), leftS: Math.min(BATTLE_ON_S - phase, battle.toS - tS) };
  }
  return null;
}

/** What the tower's last column shows: the gap to the car ahead, and every so often the gap to the leader */
const INTERVAL_S = 24;
const GAP_S = 10;
export function gapMode(tS: number): { mode: "interval" | "gap"; sinceS: number } {
  const phase = ((tS % (INTERVAL_S + GAP_S)) + INTERVAL_S + GAP_S) % (INTERVAL_S + GAP_S);
  return phase < INTERVAL_S ? { mode: "interval", sinceS: phase } : { mode: "gap", sinceS: phase - INTERVAL_S };
}

/** Which rows a list of `count` shows when it has room for `room`: all, or the leader and the ones round the followed car */
export function rowsAround(count: number, room: number, focus: number): number[] {
  if (count <= room) return Array.from({ length: count }, (_, i) => i);
  if (room <= 1) return room === 1 ? [Math.max(0, focus)] : [];
  const window = room - 1;
  const from = Math.min(count - window, Math.max(1, focus - (window >> 1)));
  return [0, ...Array.from({ length: window }, (_, i) => from + i)];
}
