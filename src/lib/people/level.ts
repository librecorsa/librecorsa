/**
 * How many people a free-roam city's pavements have: the traffic setting (none, light, normal, heavy), the hour, the
 * weather and what the graphics can draw. No DOM, no three.js.
 */
import type { GraphicsQuality } from "@/lib/render/graphics-preset";
import { DEFAULT_TRAFFIC_LEVEL, type TrafficLevel } from "@/lib/traffic/level";

/** People on a kilometre of walkway at the busiest hour */
const PER_KM: Readonly<Record<TrafficLevel, number>> = { off: 0, light: 16, normal: 40, heavy: 72, time: 40 };

/** How busy the pavements are by the hour: the share of the busiest */
const DAY: readonly (readonly [hour: number, share: number])[] = [
  [0, 0.1],
  [2, 0.04],
  [5, 0.05],
  [6.5, 0.3],
  [8.5, 0.85],
  [10, 0.7],
  [12.5, 1],
  [14, 0.8],
  [17.5, 1],
  [19.5, 0.75],
  [21.5, 0.4],
  [23, 0.18],
  [24, 0.1],
];

export function hourShare(hour: number): number {
  let i = 1;
  while (i < DAY.length - 1 && DAY[i][0] < hour) i++;
  const [h0, n0] = DAY[i - 1];
  const [h1, n1] = DAY[i];
  return n0 + ((n1 - n0) * Math.min(Math.max(hour - h0, 0), h1 - h0)) / (h1 - h0);
}

/** People on a kilometre of walkway; `rain`: 0..1 */
export function peoplePerKm(level: TrafficLevel = DEFAULT_TRAFFIC_LEVEL, hour: number, rain: number): number {
  return PER_KM[level] * hourShare(hour) * (1 - 0.8 * Math.min(Math.max(rain * 2, 0), 1));
}

/** The most that are drawn at once; phones and Low have far fewer, or none */
export const MOST_DRAWN = 120;

/** What the graphics leave of the people (0..1): 0 on Low and Very Low, where nothing of them is even loaded */
export function peopleShare(quality: GraphicsQuality, touch: boolean): number {
  if (quality === "low" || quality === "verylow") return 0;
  if (touch) return quality === "medium" ? 0.2 : 0.3;
  return quality === "medium" ? 0.7 : 1;
}
