/**
 * Which HUD runtime the page has: V4's (`SabHudRuntime`), or none (it shows the page's own car then) while an AI race's
 * grid waits for its cars (`V4AiField.startWaits`). V4's time stands during that wait, so its newest HUD frame is the one
 * before the restart: the last race's speed, gear, tyres and place. The page's car stands on the grid, and the steering
 * wheel's screen reads it too until V4 has a reading of the new car (drive-session.ts `drivenTel`).
 *
 * Only what is shown: V4's runtime keeps its session source and its lap clock through the wait.
 */
export class V4HudWait<Hud> {
  private hud: Hud | null = null;
  private waits = false;

  /** `show`: tells the page the runtime to read, null for its own car */
  constructor(private readonly show: (hud: Hud | null) => void) {}

  /** V4's runtime, once it drives the drawn car; null when it doesn't */
  tell(hud: Hud | null): void {
    this.hud = hud;
    this.show(this.waits ? null : hud);
  }

  /**
   * Once a driving frame, after V4 has read its HUD buffer. A wait starts with the grid's and lasts until V4's car is
   * read; a car put back, or a run started again without a grid to wait for, starts none
   */
  frame(gridWaits: boolean, v4Reads: boolean): void {
    const waits = !v4Reads && (gridWaits || this.waits);
    if (waits === this.waits) return;
    this.waits = waits;
    if (this.hud !== null) this.show(waits ? null : this.hud);
  }
}
