/**
 * When a free-roam city's traffic lights change: by the clock on the wall, so that every player of a room sees the same
 * ones. The lights themselves are drawn by render/city-signals.ts; the traffic obeys them. No DOM, no three.js.
 */

/** One round of a junction's lights (s): each of its two turns is green, then amber, then all wait a moment */
const GREEN_S = 22;
const AMBER_S = 3.5;
const CLEAR_S = 2;
const TURN_S = GREEN_S + AMBER_S + CLEAR_S;

export const RED = 0;
export const AMBER = 1;
export const GREEN = 2;
export type SignalAspect = typeof RED | typeof AMBER | typeof GREEN;

/** A room's guest goes by its host's clock (room-guest.ts): that is this much ahead of its own (s) */
let aheadS = 0;
export const setLightsAhead = (s: number) => {
  aheadS = Number.isFinite(s) ? s : 0;
};
/** The clock the lights go by (s) */
export const lightsClockS = () => Date.now() / 1000 + aheadS;

/** 0 red, 1 amber, 2 green: what a junction's `turn` (0 or 1) shows at `s` seconds of the clock */
export function signalAspect(s: number, junction: number, turn: number): SignalAspect {
  // the junctions are out of step with each other, by a share of the round that looks like chance
  const at = (((s + ((junction * 0.618034) % 1) * 2 * TURN_S - turn * TURN_S) % (2 * TURN_S)) + 2 * TURN_S) % (2 * TURN_S);
  return at < GREEN_S ? GREEN : at < GREEN_S + AMBER_S ? AMBER : RED;
}
