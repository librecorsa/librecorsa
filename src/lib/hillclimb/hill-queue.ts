/**
 * The queue at the start of a shootout run: the player sits in their car behind the one before them, sees it go, sees
 * the rest of its run on the TV cameras, and is waved up to the line for the marshal's count. The sim has the player's
 * car on its start spot all the while; it is only drawn further back (LeadInPose), so the run starts as any other.
 *
 * No React, DOM or three.js.
 */
import { COUNT_S, GREEN_S, type SoloLights } from "@/lib/sim/solo-run";

/** From the car on the line to the one behind it, middle to middle (m) */
export const QUEUE_GAP_M = 9;
/** Road behind the queueing car's middle there has to be (m): half the longest car and some more */
const QUEUE_TAIL_M = 5;
/** Moving up to the line takes this long (s) */
export const MOVE_UP_S = 4.6;
/** Once its run is over the picture stays on the car this long, longer on one that is out: the road is cleared (s) */
const DWELL_S = 1.4;
const CLEAR_S = 3.4;

/**
 * No queue; the car ahead on its way in; it stands on the line and goes; its run on the cameras; the player moves up
 */
export type HillQueuePhase = "loading" | "ahead" | "away" | "up";

/** What the film of the car ahead is at this frame */
export interface QueueFilm {
  state: "loading" | "playing" | "over" | "none";
  /** It is seen from the player's own car, not by the cameras */
  fromCar: boolean;
  /** The car didn't get to the finish */
  out: boolean;
}

/** Whether the road behind the start line is long enough to queue on: it begins `startS` m along the lap */
export function queueFits(road: { startS: number; lengthM: number; runUpM: number }): boolean {
  return road.startS < road.lengthM && road.lengthM - road.startS >= road.runUpM + QUEUE_GAP_M + QUEUE_TAIL_M;
}

/** The start gantry for the car ahead, `ms` on its run's clock where `goMs` is when it leaves */
export function queueLights(ms: number, goMs: number): SoloLights {
  const s = (ms - goMs) / 1000;
  if (s >= GREEN_S) return null;
  if (s >= 0) return 0;
  const left = Math.ceil(-s / COUNT_S);
  return left > 3 ? "staged" : (left as 1 | 2 | 3);
}

export class HillQueue {
  phase: HillQueuePhase | null = null;
  private overS = 0;
  private upS = 0;

  /** A car is ahead of the player on the line */
  begin(): void {
    this.phase = "loading";
    this.overS = 0;
    this.upS = 0;
  }

  /** Nobody ahead (any more): the car is on its start spot */
  end(): void {
    this.phase = null;
  }

  /** The road is the player's: to the line now, whatever the film is at */
  moveUp(): void {
    if (this.phase === null) return;
    this.phase = "up";
    this.upS = 0;
  }

  get active(): boolean {
    return this.phase !== null;
  }

  /** One frame of driving time, with what the film of the car ahead is at */
  update(dtS: number, film: QueueFilm): void {
    if (this.phase === null || !(dtS >= 0)) return;
    if (this.phase === "up") {
      this.upS += dtS;
      if (this.upS >= MOVE_UP_S) this.phase = null;
      return;
    }
    // (its car can't be shown: the player is on the line at once)
    if (film.state === "none") this.phase = null;
    else if (film.state === "loading") this.phase = "loading";
    else if (film.state === "playing") this.phase = film.fromCar ? "ahead" : "away";
    else {
      this.phase = "away";
      this.overS += dtS;
      if (this.overS >= (film.out ? CLEAR_S : DWELL_S)) this.moveUp();
    }
  }

  /** How far short of its start spot the player's car is drawn (m) */
  get backM(): number {
    if (this.phase === null) return 0;
    if (this.phase !== "up") return QUEUE_GAP_M;
    const u = Math.min(1, this.upS / MOVE_UP_S);
    return QUEUE_GAP_M * (1 - u * u * u * (10 - 15 * u + 6 * u * u));
  }

  /** How fast it is drawn moving up (m/s) */
  get speedMs(): number {
    if (this.phase !== "up") return 0;
    const u = Math.min(1, this.upS / MOVE_UP_S);
    return (QUEUE_GAP_M / MOVE_UP_S) * 30 * u * u * (1 - u) * (1 - u);
  }
}

/** What the HUD is told of the queue: only as it changes */
export const hillQueueShown = (() => {
  let shown: HillQueuePhase | null = null;
  const listeners = new Set<() => void>();
  return {
    set(next: HillQueuePhase | null): void {
      if (next === shown) return;
      shown = next;
      listeners.forEach((listener) => listener());
    },
    get: (): HillQueuePhase | null => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();
