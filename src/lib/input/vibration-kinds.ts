/**
 * What the vibration tells the player, in the groups they choose from (Settings > Controls > Controller, and > Touch for
 * a phone's own motor). Every cue of gamepad-haptics.ts and dualsense-feedback.ts is in one of them:
 *
 * - brakes: ABS working, a wheel locking, and the warning before it locks
 * - traction: traction control cutting, the driven wheels spinning, and the buzz as they near it
 * - slides: the front tyres past their grip, the rear stepping out, and the load in the steering
 * - ground: kerbs, grass, run-off, bumps and the road's texture
 * - hits: walls, other cars and hard landings
 *
 * The DualSense's gear changes and limiters are its own switch (`DualSenseSettings.gearEffects`), and its engine
 * vibration has a slider. No DOM.
 */
export const VIBRATION_KINDS = ["brakes", "traction", "slides", "ground", "hits"] as const;
export type VibrationKind = (typeof VIBRATION_KINDS)[number];
export type VibrationKinds = Readonly<Record<VibrationKind, boolean>>;

/** A controller's: everything, as before there was a choice */
export const ALL_VIBRATION_KINDS: VibrationKinds = { brakes: true, traction: true, slides: true, ground: true, hits: true };

/**
 * A phone's: ABS and lock-ups alone. Its one motor plays one thing at a time, in the hands that steer and brake, and the
 * brakes are what a finger on glass can't feel
 */
export const PHONE_VIBRATION_KINDS: VibrationKinds = { brakes: true, traction: false, slides: false, ground: false, hits: false };

/** Saved kinds; one that is missing or broken takes its default */
export function parseVibrationKinds(v: unknown, d: VibrationKinds): VibrationKinds {
  const saved = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  const out = { ...d } as Record<VibrationKind, boolean>;
  for (const k of VIBRATION_KINDS) {
    const on = saved[k];
    if (typeof on === "boolean") out[k] = on;
  }
  return out;
}
