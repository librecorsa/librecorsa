/**
 * Whether the followed car is in the pit lane, for the pit cameras. A file with a recorded track path and pit path
 * decides by which the car is nearer; without them the game says. Ported from CamTool 3's core/pitlane.lua (GPL v3, see
 * types.ts).
 */
import { interpolateLinear } from "./interpolation";
import type { CamToolDocument, CamToolSpline } from "./types";

const recorded = (spline: CamToolSpline | undefined): spline is CamToolSpline =>
  Boolean(spline?.the_x?.length && spline.loc_x?.length && spline.loc_y?.length);

/** `carX`, `carY`: the car on the ground plane, in CamTool space */
export function isCarInPitLane(doc: CamToolDocument, trackPos: number, carX: number, carY: number, gameSays: boolean): boolean {
  const { track_spline: track, pit_spline: pit } = doc;
  if (!recorded(track) || !recorded(pit)) return gameSays;
  const trackX = interpolateLinear(trackPos, track.the_x, track.loc_x, true);
  const trackY = interpolateLinear(trackPos, track.the_x, track.loc_y, true);
  // The pit path is recorded across the start line, so its positions run past 1
  const pitPos = trackPos < 0.5 ? trackPos + 1 : trackPos;
  const pitX = interpolateLinear(pitPos, pit.the_x, pit.loc_x);
  const pitY = interpolateLinear(pitPos, pit.the_x, pit.loc_y);
  if (trackX === null || trackY === null || pitX === null || pitY === null) return gameSays;
  return (carX - pitX) ** 2 + (carY - pitY) ** 2 < (carX - trackX) ** 2 + (carY - trackY) ** 2;
}
