/**
 * Free roam: a map of open roads (`type: "freeroam"`, track-registry.ts) to drive about on, alone or with the players
 * of a private room. No races, no lap or sector times, no track limits or wrong-way warning, and no racing line.
 *
 * These read the map that is loaded now; `isFreeRoamMap(id)` answers for any map.
 */
import { text as tx } from "@/lib/text";
import { ACTIVE_TRACK_ID, getActivePointToPoint } from "@/lib/track-data";
import { isFreeRoamMap } from "@/lib/track-registry";

/** The map on screen is a free-roam one */
export const onFreeRoamMap = (): boolean => isFreeRoamMap(ACTIVE_TRACK_ID);

/** No race starts here: free roam, or a hill climb (one car at a time, from the start to the finish) */
export const noRacesHere = (): boolean => onFreeRoamMap() || getActivePointToPoint() !== null;

/** What the HUD says where the lap goes while no lap is timed: "Free roam" on a free-roam map, else `outLap` as given */
export const untimedLapWord = (outLap: string): string => (onFreeRoamMap() ? tx("game.circuitType.freeroam") : outLap);
