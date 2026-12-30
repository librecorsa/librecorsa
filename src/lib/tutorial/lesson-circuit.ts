/**
 * Which circuit the guided first lap is taught on: the player's own where it can be (they learn the road they asked for,
 * and nothing more loads), else the game's first one. No DOM, no three.js.
 */
import { DEFAULT_TRACK_ID, getTrackInfo, LISTED_TRACKS, type TrackInfo } from "@/lib/track-registry";
import { LESSON_MAX_LENGTH_M } from "./lesson-course";

/** Laps go round it: no map of streets, no hill climb. Races can be run on it too */
const hasLaps = (t: Pick<TrackInfo, "type">): boolean => t.type !== "freeroam" && t.type !== "hillclimb";
const teaches = (t: TrackInfo): boolean => hasLaps(t) && t.lengthM <= LESSON_MAX_LENGTH_M;

export const racesOn = (trackId: string): boolean => hasLaps(getTrackInfo(trackId));
/** The lesson can be taught there, as far as the list of circuits says (its corner is found once it is loaded) */
export const teachesOn = (trackId: string): boolean => teaches(getTrackInfo(trackId));

/** The circuit borrowed where the player's own has nothing to teach on: the default one, else the shortest. Null: none */
export function borrowedCircuit(circuits: readonly TrackInfo[] = LISTED_TRACKS): string | null {
  const fits = circuits.filter(teaches);
  if (fits.some((t) => t.id === DEFAULT_TRACK_ID)) return DEFAULT_TRACK_ID;
  return fits.reduce<TrackInfo | null>((a, b) => (a && a.lengthM <= b.lengthM ? a : b), null)?.id ?? null;
}
