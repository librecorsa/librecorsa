/**
 * A hill climb's standing start (a point-to-point course): a run counts only when the car came to rest between its
 * start spot (the grid's first slot, a few metres before the line) and the line, and did not back up behind the spot
 * before it set off. Backing up lengthens the run-up: 4 m of it cross the line 6 to 13 km/h faster, worth 0.2 to 0.4 s
 * over the first 60 m. V4's lap clock (v4-lap-clock.ts) holds a run to it; no DOM, no three.js.
 */

/** At rest: slower than this (m/s) */
export const RUN_START_REST_MS = 0.5;
/** How far behind its start spot a car may stand (m): a car settles within 1 cm of it, this lets it rock on its tyres */
export const RUN_START_SLACK_M = 0.25;
/** The first slot's distance from the line (m) on a course that has no grid: where the car is put then */
const NO_GRID_START_M = 12;

/** How far before the start line a car may stand for a standing start (m), from the course's own start spot */
export function runStartBoxM(track: { totalLengthM: number; spawnGrid: ArrayLike<{ s: number }> }): number {
  const slot = track.spawnGrid.length > 0 ? track.spawnGrid[0] : undefined;
  return (slot ? Math.max(0, track.totalLengthM - slot.s) : NO_GRID_START_M) + RUN_START_SLACK_M;
}

/** Watches a hill climb's start for what the player is told: that the car backed up, and that a run began on the move */
export class RunStartWatch {
  /** The run under way, or the last one, crossed the start line without a standing start: the lap card says so */
  rolling = false;
  private inBox = false;
  private prevS = NaN;

  constructor(
    private readonly lapLengthM: number,
    private readonly boxM: number
  ) {}

  /** The car is put somewhere else */
  reset(): void {
    this.rolling = false;
    this.inBox = false;
    this.prevS = NaN;
  }

  /**
   * The car's distance along the course (m) and whether the run under way is invalid, each frame. True on the frame the
   * car backs up behind its start spot
   */
  update(s: number, runInvalid: boolean): boolean {
    const L = this.lapLengthM;
    const wasIn = this.inBox;
    const crossed = this.prevS > L * 0.85 && s < L * 0.15;
    this.prevS = s;
    this.inBox = s >= L - this.boxM;
    if (crossed) this.rolling = runInvalid;
    return wasIn && !this.inBox && s > L / 2;
  }
}
