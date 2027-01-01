/** The player's own trackside cameras, one set per circuit, on this device (they are made in replay/camera-desk.ts) */
import { loadDocument, toJson } from "./camtool/data";
import type { CamToolDocument } from "./camtool/types";
import { withoutOldSway } from "./circuit-cameras";

const KEY = "librecorsa.tvCameras.";
/** A drag writes the set once it has been still this long (ms) */
const WRITE_AFTER_MS = 400;

const waiting = new Map<string, number>();

export function keptCameraSet(circuit: string): CamToolDocument | null {
  try {
    const text = window.localStorage.getItem(KEY + circuit);
    return text ? withoutOldSway(loadDocument(JSON.parse(text))) : null;
  } catch {
    // Storage off, or something in it that is no camera set: the circuit's own cameras play
    return null;
  }
}

/** Keeps a set; null forgets it */
export function keepCameraSet(circuit: string, doc: CamToolDocument | null): void {
  window.clearTimeout(waiting.get(circuit));
  waiting.set(
    circuit,
    window.setTimeout(() => {
      waiting.delete(circuit);
      try {
        if (doc) window.localStorage.setItem(KEY + circuit, toJson(doc));
        else window.localStorage.removeItem(KEY + circuit);
      } catch {
        // Storage off or full: the set plays until the page is closed, and can be saved as a file
      }
    }, WRITE_AFTER_MS)
  );
}
