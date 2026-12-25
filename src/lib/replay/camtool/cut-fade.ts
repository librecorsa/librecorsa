/**
 * The sound of a cut: whenever the camera on air or the followed car changes, the sound drops to nothing and comes back
 * over half a second on a square curve, quiet for longer and then quickly back. Ported from CamTool 3's
 * core/cutfade.lua (GPL v3, see types.ts).
 */

/** How long the sound takes to come back (s) */
export const CUT_FADE_S = 0.5;

export class CutFade {
  private clock = 1;
  private camera: unknown = undefined;
  private car: unknown = undefined;
  private primed = false;

  /** Forget what was on screen: the next frame is a first frame, not a cut */
  reset(): void {
    this.clock = 1;
    this.camera = undefined;
    this.car = undefined;
    this.primed = false;
  }

  /** One frame of `dt` real seconds: the volume to multiply by, 0..1. The frame of the cut is silent */
  update(dt: number, camera: unknown, car: unknown): number {
    if (this.primed && (camera !== this.camera || car !== this.car)) this.clock = 0;
    this.primed = true;
    this.camera = camera;
    this.car = car;
    const volume = this.clock * this.clock;
    this.clock = Math.min(1, this.clock + dt / CUT_FADE_S);
    return volume;
  }
}
