/**
 * What the street map of a free-roam map marks besides the cars: the speed traps, the sprints' starts, the finish of the
 * one being driven. Each part of the game sets its own marks here and the map draws them all, so neither knows the other.
 */
export interface StreetMarker {
  id: string;
  kind: "trap" | "sprint" | "finish";
  /** On the ground, in the track's coordinates (m) */
  x: number;
  z: number;
}

const byOwner = new Map<string, readonly StreetMarker[]>();
let all: readonly StreetMarker[] = [];

/** Replaces the marks of one part of the game (none: takes them off) */
export function setStreetMarkers(owner: string, markers: readonly StreetMarker[]): void {
  if (markers.length > 0) byOwner.set(owner, markers);
  else byOwner.delete(owner);
  all = [...byOwner.values()].flat();
}

/** Every mark there is now. The same array until one changes, so a map can tell by identity */
export const streetMarkers = (): readonly StreetMarker[] => all;
