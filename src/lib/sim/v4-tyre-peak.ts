/**
 * Where a V4 tyre's braking force really peaks, as a share of the slip V4 calls its peak (normalised slip 1).
 *
 * V4's brush curve with a fullness `f` over 0 has its highest force at u = (1 + f) / (1 + 3f) of the published peak:
 * the maximum of (1 + f)·3θ(1 − θ)² + θ²(3 − 2θ), the curve in crates/lc-sim/src/v4/brush_v4.rs. The slip V4 reports is
 * still normalised to the published peak, so a cue that builds toward 1 comes after the grip has gone.
 *
 * REMOVE THIS FILE when V4 publishes the true peak (then normalised slip 1 is the peak): give `BrakePeaks` [1, 1] at its
 * one use in drive-session.ts, and drop `fullness` from the brake table (scripts/lib/v4-brake-windows.ts).
 *
 * Worker-safe: no DOM.
 */
import { V4_BRAKE_WINDOWS } from "../input/v4-brake-map-table";

/** The front and rear tyres' true peaks, in normalised slip */
export type BrakePeaks = readonly [number, number];

const peakAt = (fullness: number) => (1 + fullness) / (1 + 3 * fullness);
const made = new Map<string, BrakePeaks>();

/** The true peaks of a car's tyres (its vehicle model); a car V4 was not measured on: the published ones */
export function v4BrakePeaks(vehicle: string): BrakePeaks {
  let peaks = made.get(vehicle);
  if (!peaks) {
    const f = V4_BRAKE_WINDOWS[vehicle]?.fullness ?? [0, 0];
    peaks = [peakAt(f[0]), peakAt(f[1])];
    made.set(vehicle, peaks);
  }
  return peaks;
}
