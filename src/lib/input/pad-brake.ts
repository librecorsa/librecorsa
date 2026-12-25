/**
 * The brake pedal from the controller's trigger or stick: on the car's own curve, or on one the player set. Worker-safe:
 * no DOM.
 */

/** The standard curve, for every car on the game's own physics: `pedal = trigger ^ 1.8` */
export const PAD_BRAKE_GAMMA = 1.8;

/** Pedal (0..1) from trigger (0..1) */
export type PedalCurve = (trigger: number) => number;

/** Which curve the brake is on: the car's, or the player's own (`brakeGamma`) */
export const PAD_BRAKE_CURVES = ["car", "custom"] as const;
export type PadBrakeCurve = (typeof PAD_BRAKE_CURVES)[number];

/** What the brake reads of the controller's settings (`PadTuning`) */
export interface PadBrakeTuning {
  brakeCurve: PadBrakeCurve;
  brakeGamma: number;
}

/**
 * The brake pedal (0..1) at `trigger` (0..1). `car`: the driven car's curve while V4 drives it (v4-brake-map.ts); null on
 * the game's own physics, where "Car" is the standard curve for every car
 */
export function padBrakePedal(trigger: number, tuning: PadBrakeTuning, car: PedalCurve | null): number {
  if (tuning.brakeCurve === "custom") return Math.pow(trigger, tuning.brakeGamma);
  return car ? car(trigger) : Math.pow(trigger, PAD_BRAKE_GAMMA);
}
