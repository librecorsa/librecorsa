/**
 * Where hill climb weekends are held: Goodwood's Festival of Speed, and a Hill Climb Weekend at any other hill climb in
 * the game, a mod's included.
 */
import { circuitType, getTrackInfo, LISTED_TRACKS, type TrackInfo } from "@/lib/track-registry";

export const FESTIVAL_TRACK = "goodwood";

/** The festival's name and words are Goodwood's; every other hill has a plain weekend */
export const isFestival = (trackId: string): boolean => trackId === FESTIVAL_TRACK;

export const isHillClimb = (t: TrackInfo): boolean => circuitType(t) === "hillclimb";

/** The hills in this copy of the game, Goodwood first */
export const hillVenues = (tracks: readonly TrackInfo[] = LISTED_TRACKS): TrackInfo[] =>
  tracks.filter(isHillClimb).sort((a, b) => Number(isFestival(b.id)) - Number(isFestival(a.id)));

/** Where the title menu's weekend entry leads: the hill that is loaded, else the festival, else any hill; null: none here */
export function weekendVenue(trackId: string, tracks: readonly TrackInfo[] = LISTED_TRACKS): string | null {
  if (isHillClimb(getTrackInfo(trackId))) return trackId;
  return hillVenues(tracks)[0]?.id ?? null;
}
