/**
 * Custom graphics (Settings > Graphics): the player's own choice per feature, on top of a preset.
 *
 * Saved in `graphics.custom` beside `graphics.quality`, which stays the preset it was made from. A row not set follows
 * that preset, so picking Custom changes nothing until a row is moved. It applies only while `base` is still the preset
 * in use: anything that picks another preset (the menu, a notice offering lower graphics, an older copy) leaves it
 * behind without having to know about it. Automatic quality lowers what the rows fill, as it does a preset.
 *
 * Plain data and rules only, no three or DOM: adaptive-quality.ts and drawn-graphics.ts apply it.
 */
import type { GraphicsQuality } from "./graphics-preset";

export const CUSTOM_CHOICES = {
  /** Off: straight to the screen, with no post-processing chain (takes the session being built again) */
  screenEffects: [true, false],
  smoothing: ["basic", "2x", "4x"],
  shadows: ["off", "hard", "soft"],
  sky: ["simple", "real", "clouds"],
  reflections: ["off", "medium", "high"],
  /** Ambient occlusion ("shading"), and bloom on top of it ("on") */
  glow: ["off", "shading", "on"],
  crowds: [true, false],
  trackside: ["minimum", "low", "medium", "high"],
} as const;

export type CustomRow = keyof typeof CUSTOM_CHOICES;
export const CUSTOM_ROWS = Object.keys(CUSTOM_CHOICES) as CustomRow[];
export type CustomValues = { [K in CustomRow]: (typeof CUSTOM_CHOICES)[K][number] };
export type CustomGraphics = { base: GraphicsQuality } & Partial<CustomValues>;

/** The player's rows in force: those saved for the preset now in use */
export function customInUse(graphics: { quality: GraphicsQuality; custom?: CustomGraphics | null }): CustomGraphics | null {
  return graphics.custom && graphics.custom.base === graphics.quality ? graphics.custom : null;
}

/** What each row stands at on a preset. Touch screens have no MSAA, ambient occlusion or soft shadows */
export function presetRows(quality: GraphicsQuality, touch: boolean): CustomValues {
  const low = quality === "verylow" || quality === "low";
  const high = quality === "high" || quality === "ultra";
  return {
    screenEffects: quality !== "verylow",
    smoothing: high && !touch ? "4x" : "basic",
    shadows: low ? "off" : high && !touch ? "soft" : "hard",
    sky: low ? "simple" : high ? "clouds" : "real",
    reflections: low ? "off" : quality === "medium" ? "medium" : "high",
    glow: high ? "on" : low || touch ? "off" : "shading",
    crowds: !low,
    trackside: quality === "verylow" ? "minimum" : low ? "low" : quality === "medium" ? "medium" : "high",
  };
}

/** The values a device can draw for a row: what it can't is not offered */
export function rowChoices<K extends CustomRow>(row: K, touch: boolean): readonly CustomValues[K][] {
  const all = CUSTOM_CHOICES[row] as unknown as readonly CustomValues[K][];
  if (!touch) return all;
  const never: Partial<Record<CustomRow, readonly string[]>> = { smoothing: ["2x", "4x"], shadows: ["soft"], glow: ["shading"] };
  return all.filter((v) => !never[row]?.includes(String(v)));
}

/** Rows that need the post-processing chain: without it they stand at their lowest */
export const NEEDS_SCREEN_EFFECTS: readonly CustomRow[] = ["smoothing", "sky", "glow"];

/** A row moved: kept only where it differs from the preset */
export function withRow<K extends CustomRow>(custom: CustomGraphics, row: K, value: CustomValues[K], touch: boolean): CustomGraphics {
  const next: CustomGraphics = { ...custom };
  if (presetRows(custom.base, touch)[row] === value) delete next[row];
  else Object.assign(next, { [row]: value });
  return next;
}

/** A saved value, with whatever is not a known row or choice left out */
export function sanitizeCustom(value: unknown, presets: readonly GraphicsQuality[]): CustomGraphics | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!presets.includes(v.base as GraphicsQuality)) return null;
  const out: CustomGraphics = { base: v.base as GraphicsQuality };
  for (const row of CUSTOM_ROWS) {
    if ((CUSTOM_CHOICES[row] as readonly unknown[]).includes(v[row])) Object.assign(out, { [row]: v[row] });
  }
  return out;
}
