/**
 * Imported first by core physics, AI, and simulation verify suites so they run deterministically against the in-repo
 * procedural closed-loop circuit fixture without requiring hosted files in `public/tracks/`.
 *
 * When `VERIFY_USE_HOSTED_TRACK=1` is set and `public/tracks/rwanda_official_short/track_data.json` is present on disk,
 * `src/lib/track-data.ts` keeps RISE Motordrome active instead.
 */
import { ACTIVE_TRACK_ID } from "../../src/lib/track-data";
import { createProceduralCircuit } from "./procedural-circuit";

if (process.env.VERIFY_USE_HOSTED_TRACK !== "1" || !ACTIVE_TRACK_ID) {
  createProceduralCircuit();
}
