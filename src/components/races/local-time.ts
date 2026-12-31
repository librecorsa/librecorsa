/** The device's own time zone: a race's start is said in the player's time (the app's formats default to UTC) */
export const LOCAL_TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
})();

/**
 * A start or a change of races as the date to show: always on a whole minute by the server's clock, and up to a second
 * off it once put on this device's (the answer's way here), which would read as a minute early
 */
export const minuteDate = (ms: number): Date => new Date(Math.round(ms / 60_000) * 60_000);
