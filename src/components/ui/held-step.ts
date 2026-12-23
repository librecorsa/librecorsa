/** Repeats of a held direction, key or pad, before a slider takes its big step */
export const ACCEL_AFTER = 6;

/** What one press or repeat of a direction moves a slider by; `big` is the modifier that asks for the big step at once */
export const sliderStepSize = (repeats: number, big: boolean, step: number, bigStep: number): number =>
  big || repeats >= ACCEL_AFTER ? bigStep : step;
