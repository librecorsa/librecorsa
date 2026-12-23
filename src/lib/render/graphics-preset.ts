/**
 * The graphics presets and what each one draws. No imports: player-settings.ts, on the home page's bundle, reads it.
 *
 * "verylow" is Low drawn straight to the screen: everything Low has off is off, and the full-screen effects pass is left
 * out too, the tone mapping done in the materials. "ultra" is High with the WebGPU renderer's extras.
 */
export type GraphicsQuality = "verylow" | "low" | "medium" | "high" | "ultra";

/** Every preset, the lightest first */
export const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ["verylow", "low", "medium", "high", "ultra"];

/** The preset the render code draws: Very Low draws Low's, Ultra draws High's (the extras ride on the plan's own fields) */
export type RenderQuality = Exclude<GraphicsQuality, "ultra" | "verylow">;

/** The preset the render code draws for a player's choice. Ask this, not the choice, whether something is off on Low */
export function renderQuality(quality: GraphicsQuality): RenderQuality {
  if (quality === "ultra") return "high";
  return quality === "verylow" ? "low" : quality;
}

/**
 * Whether the frame goes straight to the screen: Very Low, with one view. Three screens and a headset need the post
 * chain's side views and eye handling, so they draw Low's.
 */
export function straightToScreen(quality: GraphicsQuality, views: { triple?: boolean; headset?: boolean } = {}, screenEffects?: boolean): boolean {
  // Custom graphics' "Screen effects" row where set, else the preset's own
  return !(screenEffects ?? quality !== "verylow") && !views.triple && !views.headset;
}

/** The preset's English name, for reports and the console (players see the translated label) */
export function presetName(quality: GraphicsQuality): string {
  return quality === "verylow" ? "Very Low" : quality[0].toUpperCase() + quality.slice(1);
}
