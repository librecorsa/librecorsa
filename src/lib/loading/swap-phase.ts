import type { AppPhase } from "@/lib/drive-session";

/**
 * The phase a session is told. One rebuilt in the menus (a renderer swap) stays "loading" while the cover is up over
 * it: told "title", its circuit warm-up only trickles behind the garage and never reports ready, and the cover waits
 * for that report
 */
export function sessionPhase(phase: AppPhase, underSwapCover: boolean): AppPhase {
  return underSwapCover && (phase === "title" || phase === "wizard") ? "loading" : phase;
}
