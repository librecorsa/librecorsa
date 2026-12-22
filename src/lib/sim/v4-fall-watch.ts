/**
 * The player's car fell through a gap in the ground under V4 with no field on the circuit (practice, a time trial, a
 * qualifying run, an online room). V4 then puts it back where it last stood, which is at the edge of the same gap, and
 * counts it (`lost_recoveries` of its HUD frame); in a race against AI cars, whose road V4 knows, it puts it on the road
 * itself. So the page watches the count and puts the car on the middle of the road, as the game always has
 * (`recoverIfLost`, F12026CarSim), at the lap distance it had before the fall. No DOM, no three.js.
 */
export class V4FallWatch {
  /** The count last read, and the car (V4's spawns so far) it was read of; NaN: none yet */
  private count = NaN;
  private car = NaN;
  /** Where the car last had all four wheels on the ground (m along the lap); NaN: not since it was spawned */
  private groundS = NaN;

  /**
   * Every driving frame, once V4's newest HUD frame is in: true when the car fell since the last one. `live`: the car is
   * the one V4 last spawned (no spawn on its way). A new car's count, or a new session's, is only noted
   */
  step(live: boolean, spawns: number, count: number): boolean {
    if (!live || !Number.isFinite(count)) {
      this.count = this.car = this.groundS = NaN;
      return false;
    }
    const known = spawns === this.car;
    const fell = known && count > this.count;
    if (!known) this.groundS = NaN;
    this.car = spawns;
    this.count = count;
    return fell;
  }

  /**
   * Every drawn frame: the car's place on the lap (m), its wheels' loads (N) and the count of the same HUD frame. A
   * frame with a wheel in the air, or with a fall `step()` has yet to tell of, is no place to go back to
   */
  drawn(s: number, wheelLoadsN: ArrayLike<number>, count: number): void {
    if (count !== this.count || !Number.isFinite(s)) return;
    for (let i = 0; i < 4; i++) if (!(wheelLoadsN[i] > 0)) return;
    this.groundS = s;
  }

  /** Where along the lap a fallen car goes back (m): before the fall, else (it never stood) `nowS` */
  placeS(nowS: number): number {
    return Number.isFinite(this.groundS) ? this.groundS : nowS;
  }
}
