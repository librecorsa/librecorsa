/**
 * What a race holds on the player's car: from the first start light to the flag the setup is the one it started on. No
 * workshop change reaches it: tyres (another set at the crew's stop only), starting fuel, springs, bars, dampers,
 * differential, gearing, ride height, toe, caster, brake ducts, aero package and wings. What the driver changes from the
 * seat (the electronics' dials: TC, ABS, brake bias, engine map and the rest) stays theirs, as do assists and livery.
 * The grid before the lights (and its countdown), practice, qualifying, free roam and the time after the flag are the
 * Garage's; a setup can be looked at and saved at any time.
 */
import type { RaceStatus } from "@/types/f1";

export function raceHoldsSetup(race: Pick<RaceStatus, "phase" | "lightsOn"> | null | undefined): boolean {
  if (!race) return false;
  return race.phase === "racing" || (race.phase === "lights" && race.lightsOn > 0);
}
