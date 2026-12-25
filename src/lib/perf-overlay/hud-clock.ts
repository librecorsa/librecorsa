/**
 * The time the HUD's own per-frame drawing takes (the hot-value writer and the canvas layouts), for the performance
 * overlay's Advanced level. Off, a call is one test of a flag. React's redraws of the HUD are not in it.
 */
export const hudClock = { on: false, ms: 0 };

/** The start of a piece of HUD drawing: 0 while nothing is measured */
export const hudStart = (): number => (hudClock.on ? performance.now() : 0);

export const hudEnd = (startMs: number): void => {
  if (startMs) hudClock.ms += performance.now() - startMs;
};
