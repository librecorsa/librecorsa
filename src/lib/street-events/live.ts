/**
 * What the HUD shows of a free-roam map's speed traps and sprints (hud/StreetEventsHud.tsx). The runtime (runtime.ts)
 * writes it each frame; the HUD renders when `getState()` gives another object, and its moving numbers read `sprintLive`
 * as they are drawn, with no render at all.
 */
import type { SprintBest } from "./bests";
import type { Sprint } from "./data";
import type { SprintEnd } from "./rules";

/** The sprint under way */
export interface SprintPanelState {
  /** Another number for each run */
  key: number;
  sprint: Sprint;
  best: SprintBest | null;
  /** The last split time taken: which, and how far off the best it was (s, + slower; null without a best) */
  split: { index: number; deltaS: number | null } | null;
}

/** What stays on screen for a moment after it happened */
export type StreetNotice =
  | { kind: "trap"; key: number; name: string; kmh: number; /** The best before it */ bestKmh: number | null; newBest: boolean; autopilot: boolean }
  | { kind: "started"; key: number; sprint: Sprint; best: SprintBest | null }
  | { kind: "finished"; key: number; name: string; timeS: number; /** The best before it (s) */ bestS: number | null; newBest: boolean; autopilot: boolean }
  | { kind: "ended"; key: number; name: string; why: SprintEnd };

export interface StreetHudState {
  sprint: SprintPanelState | null;
  notice: StreetNotice | null;
}

const NOTHING: StreetHudState = { sprint: null, notice: null };
let state = NOTHING;
const listeners = new Set<() => void>();

/** The running sprint's numbers, written in place each frame: its clock (s), the way left and to the next turn (m) */
export const sprintLive = { timeS: 0, leftM: 0, turnM: 0, /** The next turn (degrees, + right); null: only the finish is left */ turnDeg: null as number | null };

export const streetHud = {
  getState: (): StreetHudState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  set(next: Partial<StreetHudState>): void {
    const sprint = next.sprint === undefined ? state.sprint : next.sprint;
    const notice = next.notice === undefined ? state.notice : next.notice;
    if (sprint === state.sprint && notice === state.notice) return;
    state = sprint === null && notice === null ? NOTHING : { sprint, notice };
    for (const listener of listeners) listener();
  },
};
