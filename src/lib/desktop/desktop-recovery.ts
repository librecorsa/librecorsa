/**
 * The desktop app opened its window again after the browser crashed or the page stopped responding: lc-desktop
 * (crates/lc-desktop/src/window.rs) sends the new window to `/play?recovered=crash` or `?recovered=hang`. The page
 * then says so plainly and starts on the safe path that already exists for a lost GPU context: WebGL instead of
 * WebGPU, the gentle start, and the Low preset once (gpu-health.ts recordWindowRecovery).
 */
import { recordWindowRecovery, type KeyValueStore } from "@/lib/render/gpu-health";

export type Recovered = "crash" | "hang";

/** The flag in a query string, when it is one lc-desktop sends */
export function recoveredFlag(search: string): Recovered | null {
  const v = new URLSearchParams(search).get("recovered");
  return v === "crash" || v === "hang" ? v : null;
}

/** The address without the flag, so a reload starts as usual */
export function withoutRecoveredFlag(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("recovered");
  return `${url.pathname}${url.search}${url.hash}`;
}

/** lc-desktop serves the game on the loopback address only: a link elsewhere with the flag changes nothing */
const onLoopback = (hostname: string): boolean => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(hostname);

let taken: { kind: Recovered | null } | null = null;

/**
 * Once per page, before anything reads the graphics settings (TrackGate's start): whether lc-desktop opened this
 * window again, and why. The first call records the safe start and takes the flag off the address; later calls give
 * the same answer.
 */
export function takeDesktopRecovery(
  store: KeyValueStore | null,
  nowMs: number,
  loc: Pick<Location, "search" | "href" | "hostname"> = window.location,
  hist: Pick<History, "replaceState" | "state"> = window.history,
): Recovered | null {
  if (taken) return taken.kind;
  const kind = onLoopback(loc.hostname) ? recoveredFlag(loc.search) : null;
  taken = { kind };
  if (kind) {
    recordWindowRecovery(store, nowMs);
    try {
      hist.replaceState(hist.state, "", withoutRecoveredFlag(loc.href));
    } catch {
      // A sandboxed page can't: the flag stays, and the memory above is already taken
    }
  }
  return kind;
}

/** Test hook: the next call reads the address again */
export function resetDesktopRecovery(): void {
  taken = null;
}
