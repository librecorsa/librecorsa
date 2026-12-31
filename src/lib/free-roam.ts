/**
 * Free roam: a map of open roads (`type: "freeroam"`, track-registry.ts) to drive about on, alone or with the players
 * of a private room. No races, no lap or sector times, no track limits or wrong-way warning, and no racing line.
 *
 * These read the map that is loaded now; `isFreeRoamMap(id)` answers for any map.
 */
import { text as tx } from "@/lib/text";
import { ACTIVE_TRACK_ID, getActivePointToPoint } from "@/lib/track-data";
import { isFreeRoamMap } from "@/lib/track-registry";
import { isStandaloneHeadset } from "@/lib/vr/headset";

/** The map on screen is a free-roam one */
export const onFreeRoamMap = (): boolean => isFreeRoamMap(ACTIVE_TRACK_ID);

/**
 * Whether this device can hold the free-roam map `trackId` (any other map: yes). A city's models and pictures are more
 * than the browser of a standalone headset gives a page. Phones and tablets may start it: a browser that closes the
 * page while it loads opens on the default circuit next time (gpu-health.ts `beginTrackLoad`)
 */
export const freeRoamFits = (trackId: string): boolean => !(isFreeRoamMap(trackId) && isStandaloneHeadset());

/** No race starts here: free roam, or a hill climb (one car at a time, from the start to the finish) */
export const noRacesHere = (): boolean => onFreeRoamMap() || getActivePointToPoint() !== null;

/** What the HUD says where the lap goes while no lap is timed: "Free roam" on a free-roam map, else `outLap` as given */
export const untimedLapWord = (outLap: string): string => (onFreeRoamMap() ? tx("game.circuitType.freeroam") : outLap);
