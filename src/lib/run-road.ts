/**
 * Whether a car on the loaded hill climb is still short of its start line, for what must not load the circuits' code (the
 * HUD's number formats, which the start page uses too). track-data.ts says where the road ends as it makes a circuit
 * the active one: past there along the lap is only the piece of road behind the start.
 */
let roadEndS = Infinity;

/** The active circuit's `pointToPoint.endS` (m), or nothing on one that laps */
export function setRunRoadEnd(endS: number | undefined): void {
  roadEndS = endS ?? Infinity;
}

export const shortOfRunStart = (trackDistanceM: number): boolean => trackDistanceM > roadEndS;
