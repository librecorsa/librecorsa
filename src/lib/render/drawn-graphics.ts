/**
 * What a session draws, feature by feature. The drawing code asks this object and never the preset's name: a preset
 * fills it here, on top of the plan automatic quality has lowered (adaptive-quality.ts), so what a rung takes away is
 * gone from it too. A player's own choice of features would be another way to fill the same object.
 */
import type { RenderPlan } from "./adaptive-quality";
import type { CrowdTier } from "./crowds";
import { renderQuality, type GraphicsQuality } from "./graphics-preset";
import { MEDIUM_TRACK_STATE_QUALITY, type TrackStateQuality } from "./track-state-map";

/** The level a feature draws at, named after the preset that draws it (Very Low draws Low's) */
export type DrawLevel = Exclude<GraphicsQuality, "verylow">;

/**
 * The plan's own fields say the rest (its Ultra switches keep their names, so the levels here end in Level): `quality` (the sky, its clouds and the post chain), `shadows`, `reflections`,
 * `msaa` and `sharpen` (edges), `bloom`, `ao` and `softShadows` (finishing), `halfMirrors`, `farCars`,
 * `shortScenery` (detail distance) and Ultra's extras
 */
export interface DrawnGraphics extends RenderPlan {
  /** Straight to the screen, with no post chain */
  straight: boolean;
  /** The lamps on the cars and of a night circuit, the headlights, the other cars' beams and the wet road's lamps */
  lightLevel: DrawLevel;
  /** Rain streaks, the drops on the glass and their water map */
  rainLevel: DrawLevel;
  /** Tyre smoke, spray and marks */
  smokeLevel: "low" | "medium" | "high";
  /** Trackside detail: the circuit screens' video */
  sceneryLevel: DrawLevel;
  /** The scanned surface detail of the road and walls */
  surfaceLevel: "low" | "medium" | "high" | "ultra";
  /** Rubber, marbles and the drying line on the road */
  trackState: TrackStateQuality;
  /** The cars' live reflections */
  reflectionLevel: "off" | "medium" | "high";
  /** Roofs, tunnels and garages look covered (probe-grid.ts): "faded" has the grid made and not shown */
  coveredPlaces: "off" | "faded" | "on";
  /** Grandstand crowds, marshals and camera flashes */
  crowdTier: CrowdTier;
  /** How many other cars are drawn in full where the player left it on automatic */
  carsLevel: DrawLevel;
  /** The outside views have live mirrors on the other cars' side too */
  chaseMirrors: boolean;
  /** The rigid bodywork casts its shadow through a simpler twin (WebGL, where there are shadows) */
  shadowTwins: boolean;
}

/**
 * The object for a preset and its plan. `quality` is the session's own copy of the choice (High for Ultra on WebGL);
 * the plan's lowered rungs are folded in
 */
export function drawnGraphics(quality: GraphicsQuality, plan: RenderPlan, opts: { touch: boolean; straight: boolean }): DrawnGraphics {
  const level: DrawLevel = quality === "verylow" ? "low" : quality;
  const drawn = renderQuality(quality);
  const low = drawn === "low";
  return {
    ...plan,
    straight: opts.straight,
    lightLevel: level,
    rainLevel: level,
    smokeLevel: drawn,
    sceneryLevel: level,
    surfaceLevel: plan.quality === "high" && level === "ultra" ? "ultra" : plan.quality,
    trackState: opts.touch || low ? "off" : level === "ultra" ? "ultra" : drawn === "medium" ? MEDIUM_TRACK_STATE_QUALITY : "high",
    reflectionLevel: plan.reflections && !low ? drawn : "off",
    coveredPlaces: low ? "off" : level === "ultra" && plan.probes === false ? "faded" : "on",
    crowdTier: low || plan.shortScenery ? "off" : level === "ultra" ? (plan.crowds === false ? "high" : "ultra") : drawn,
    carsLevel: level,
    chaseMirrors: level === "high" || level === "ultra",
    shadowTwins: !low,
  };
}
