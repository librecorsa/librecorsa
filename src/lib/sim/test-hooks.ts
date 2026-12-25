/**
 * `?profile` in the address opens the page to test scripts: `window.__lcSim` and `window.__lcV4` hand out the running
 * session, the car and calls that move it. Anybody can type that address, so a session opened with it keeps no laps:
 * none is handed on once driven (`onLapCompleted`, drive-session.ts), so none is uploaded, saved as a record or a
 * ghost, or counted for a week or a career.
 *
 * No DOM, no three.js.
 */
export const testHooksOn = (search: string | null | undefined): boolean => new URLSearchParams(search ?? "").has("profile");
