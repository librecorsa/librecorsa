/** The performance overlay's levels (Settings > Display > Graphics), and what older saves meant by theirs */

export const PERF_OVERLAY_LEVELS = ["off", "basic", "medium", "advanced"] as const;
export type PerfOverlayLevel = (typeof PERF_OVERLAY_LEVELS)[number];

/**
 * A save's level. A save from before the levels has `showFps`, the frame rate counter's switch: on is Basic, off is
 * `fallback` (Off)
 */
export function parsePerfOverlay(level: unknown, showFps: unknown, fallback: PerfOverlayLevel): PerfOverlayLevel {
  if (PERF_OVERLAY_LEVELS.includes(level as PerfOverlayLevel)) return level as PerfOverlayLevel;
  return showFps === true ? "basic" : fallback;
}
