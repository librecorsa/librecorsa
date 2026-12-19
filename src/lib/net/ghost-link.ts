/**
 * Ghost links: a lap on the online board shared as an address. `/play?track=<id>&car=<id>&ghost=<lap id>` opens the
 * lap's circuit and car (track-registry.ts, car-choice.ts) and races its ghost, downloaded from the board
 * (`fetchRemoteGhost`). A friend who opens it is on the grid against the lap in a few seconds, with nothing to set up.
 *
 * The link names the lap's vehicle model as its car: the first car of each model keeps the model's id, so `?car=`
 * resolves it (car-registry.ts). The board's ids are the Worker's UUIDs; anything that isn't an id is ignored.
 *
 * No DOM at import: `takeLinkedGhostId` reads the address only when it is called.
 */

/** The address parameter that names the lap */
export const GHOST_PARAM = "ghost";

/** A lap id the board could have given: letters, digits, `-` and `_`, as long as the board keeps them */
const LAP_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `id` can be a board lap's id */
export const isLapId = (id: string | null | undefined): id is string => typeof id === "string" && LAP_ID.test(id);

/** The path (before the site's base path) that opens `trackId` in `vehicle` against lap `lapId`'s ghost */
export function ghostLinkPath(trackId: string, vehicle: string, lapId: string): string {
  const q = new URLSearchParams({ track: trackId, car: vehicle, [GHOST_PARAM]: lapId });
  return `/play?${q.toString()}`;
}

/** The lap a query string (`location.search`) names, or null when it names none or one that can't be an id */
export function linkedGhostId(search: string): string | null {
  try {
    const id = new URLSearchParams(search).get(GHOST_PARAM);
    return isLapId(id) ? id : null;
  } catch {
    return null;
  }
}

/** Whether this page has taken its `?ghost=` lap already */
let taken = false;

/**
 * The lap this page's address names, once: the parameter leaves the address as it is taken, so a reload, or the game
 * remounting on another circuit, doesn't race it again. Null on every later call, outside a browser, or without one
 */
export function takeLinkedGhostId(): string | null {
  if (taken || typeof window === "undefined") return null;
  const id = linkedGhostId(window.location.search);
  if (!id) return null;
  taken = true;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete(GHOST_PARAM);
    window.history.replaceState(window.history.state, "", url);
  } catch {
    // An address that can't be rewritten: a reload races the lap again
  }
  return id;
}
