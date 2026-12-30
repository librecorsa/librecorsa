/**
 * A timed run driven alone by an event's rules (the hill climb weekend's), over a practice drive: the marshal holds the
 * car at the line for a 3, 2, 1 and the green light, a car that leaves before it has jumped the start, and the run ends
 * where the event says: a wreck, or the end of the road, is told to it, with no new run started behind its back.
 *
 * Only counts and answers here; the session (drive-session.ts) holds the car, lights the gantry and moves things. No
 * DOM, no three.js.
 */
import type { HillFilmSource } from "@/lib/hillclimb/hill-film";
import type { DamageLevel } from "./car-damage";

/** Driving time the car stands on its spot before the count begins (s): the tyres settle, the driver looks up */
export const STAGED_S = 2;
/** One count's length (s) */
export const COUNT_S = 1;
/** How long the green stays shown (s) */
export const GREEN_S = 1.2;

/** What the event asks of the session while its run is on */
export interface SoloRunRules {
  /** What hits do to the car, over the player's own practice setting */
  readonly damage: DamageLevel;
  /** The ghost may drive along (as the player's own setting has it) */
  readonly ghost: boolean;
  /** A flashback may take the car back (never past a run that is over) */
  readonly flashback: boolean;
  /** The car on the line before this one (a shootout): the player queues behind it and moves up once its run is over */
  readonly ahead?: HillFilmSource | null;
  /** The car is out: put out by a hit, or given up where it stands (the recovery control). Told once a run */
  onOut(): void;
  /** The car has stopped past the finish, or come to the end of its road. Told once a run */
  onRoadEnd(): void;
  /** The car left before the green. Told once a run */
  onJump?(): void;
}

/** What takes a run its time while it is driven */
export type SoloRunLost = "limits" | "wall" | "rewind";

/** What the lights show: standing before the count, 3, 2, 1, the green (0), or nothing */
export type SoloLights = "staged" | 3 | 2 | 1 | 0 | null;

/** Stopped this long past the finish, the run's road is over (s) */
export const SOLO_STOPPED_S = 0.8;
/** The braking counted on past the finish (m/s²), and the road kept in hand (m): any car, in the wet */
const RUN_OFF_DECEL = 5;
const RUN_OFF_SPARE_M = 25;

/** Past the finish, whether the car has to brake now to be stopped before its road ends */
export function stopsPastFinish(road: { finishS: number; endS: number }, s: number, speedMs: number): boolean {
  if (!(s > road.finishS && s <= road.endS)) return false;
  return s + (speedMs * speedMs) / (2 * RUN_OFF_DECEL) + RUN_OFF_SPARE_M >= road.endS;
}

/** The start gantry's five lamps through the count: none as the car stands, all by the 1, then green (null) */
export function soloGantryReds(lights: SoloLights): number | null {
  return lights === "staged" ? 0 : lights === 3 ? 1 : lights === 2 ? 3 : lights === 1 ? 5 : null;
}

export class SoloStart {
  private armed = false;
  private atS = 0;
  private jumpedNow = false;
  private told: Record<"out" | "roadEnd" | "jump", boolean> = { out: false, roadEnd: false, jump: false };

  /** The car stands on its spot and a run is to be started */
  arm(): void {
    this.reset();
    this.armed = true;
  }

  /** No run's start: nothing held, nothing shown */
  reset(): void {
    this.armed = false;
    this.atS = 0;
    this.jumpedNow = false;
    this.told = { out: false, roadEnd: false, jump: false };
  }

  /** The run is over: the car is out, or its road is. It is held where it stands until the event takes it away */
  get over(): boolean {
    return this.armed && (this.told.out || this.told.roadEnd);
  }

  /** The marshal holds the car */
  get held(): boolean {
    return this.armed && this.atS < STAGED_S + 3 * COUNT_S;
  }

  /** The count is on: the driver's reaction is timed from its end */
  get counting(): boolean {
    return this.held && this.atS >= STAGED_S;
  }

  /** The car left before the green: the run counts for nothing */
  get jumped(): boolean {
    return this.jumpedNow;
  }

  get lights(): SoloLights {
    if (!this.armed) return null;
    const t = this.atS - STAGED_S;
    if (t < 0) return "staged";
    if (t < COUNT_S) return 3;
    if (t < 2 * COUNT_S) return 2;
    if (t < 3 * COUNT_S) return 1;
    return t < 3 * COUNT_S + GREEN_S ? 0 : null;
  }

  /** One frame of driving time; `ready`: the car is there to be driven (not under a show, its models in) */
  update(dtS: number, ready: boolean): void {
    if (!this.armed || !ready || !(dtS > 0)) return;
    // A long frame never takes a count with it: each is seen
    this.atS += Math.min(dtS, COUNT_S / 2);
  }

  jump(): void {
    this.jumpedNow = true;
  }

  /** Whether `what` is still to be told of this run: true once */
  once(what: "out" | "roadEnd" | "jump"): boolean {
    if (!this.armed || this.told[what]) return false;
    // (a car that is out doesn't come to the end of its road as well)
    if (what === "roadEnd" && this.told.out) return false;
    this.told[what] = true;
    return true;
  }
}

/**
 * Where the car is on its run, written every frame of one and read by the HUD's run strip on its own clock: a plain
 * object, since a store told of it every frame would render the HUD every frame
 */
export const soloRunAt = {
  /** Along the road from the start line (m): negative short of it */
  s: 0,
  /** The run's clock (ms), and the sectors behind it */
  ms: 0,
  sectorsMs: [0, 0, 0] as [number, number, number],
  /** Under way: past the start line, short of the finish */
  running: false,
  /** It still counts */
  valid: true,
  /** Why it doesn't: all four wheels off, a barrier touched, or the car taken back by a flashback */
  lost: null as SoloRunLost | null,
};

/** What the HUD's start lights show, told only as it changes (as `leadInShown`: V4's HUD takes no frame while held) */
export const soloLightsShown = (() => {
  let shown: SoloLights = null;
  const listeners = new Set<() => void>();
  return {
    set(lights: SoloLights): void {
      if (lights === shown) return;
      shown = lights;
      listeners.forEach((listener) => listener());
    },
    get: (): SoloLights => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();
