/**
 * Tilt steering through a tap. Chrome for Android holds back every motion reading from the moment a finger lands until
 * the page has answered that touch (up to 100 ms), so with tilt steering the car each tap stopped the steering while
 * the finger was down, and tapping again and again kept it stopped. Chrome counts a `touchstart` the page cancels as
 * answered at once, so while tilt steers the drive cancels the ones it can: on the road itself and on the touch
 * controls, which all act on pointer events (those still come). A cancelled touch sends no `click` and cannot scroll,
 * so the rest of the page (menus, the HUD's cards and boards) is left alone, and nothing listens while tilt is not
 * steering.
 *
 * In Chromium: `deviceorientation` is fired by a timer on TaskType::kSensor, a deferrable queue, which the scheduler
 * blocks while a touchstart waits for its response (main_thread_scheduler_impl.cc, UseCase::kTouchstart), and
 * DidHandleInputEventOnMainThread ends that wait for a prevented touchstart.
 */

/** A touch the drive may cancel: one on a driving surface (the canvas and its box) or on the touch controls */
export function touchMayBeCancelled(target: EventTarget | null, surfaces: readonly EventTarget[]): boolean {
  if (!target) return false;
  if (surfaces.includes(target)) return true;
  const el = target as { closest?: (selector: string) => unknown };
  return typeof el.closest === "function" && Boolean(el.closest("[data-touch-controls]"));
}

export class TiltTouchGuard {
  private listening = false;

  constructor(
    private readonly win: Pick<Window, "addEventListener" | "removeEventListener"> | null,
    private readonly surfaces: readonly EventTarget[],
  ) {}

  private readonly onTouchStart = (e: TouchEvent) => {
    if (e.cancelable && touchMayBeCancelled(e.target, this.surfaces)) e.preventDefault();
  };

  /** On while tilt steers the car, off otherwise (every frame's call is cheap) */
  set(on: boolean): void {
    if (on === this.listening || !this.win) return;
    this.listening = on;
    if (on) this.win.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    else this.win.removeEventListener("touchstart", this.onTouchStart, { capture: true });
  }
}
