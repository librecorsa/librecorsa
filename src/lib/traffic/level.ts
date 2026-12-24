/** How much traffic a free-roam map has: the player's setting, and what it comes to at an hour of the day. No DOM, no three.js */
export const TRAFFIC_LEVELS = ["off", "light", "normal", "heavy", "time"] as const;
export type TrafficLevel = (typeof TRAFFIC_LEVELS)[number];

export const DEFAULT_TRAFFIC_LEVEL: TrafficLevel = "normal";

export const parseTrafficLevel = (v: unknown): TrafficLevel => (TRAFFIC_LEVELS.includes(v as TrafficLevel) ? (v as TrafficLevel) : DEFAULT_TRAFFIC_LEVEL);

/** Cars on a kilometre of lane, and how many of the parking spaces are taken (0..1) */
const PER_KM = { off: 0, light: 5, normal: 12, heavy: 22 } as const;
const PARKED = { off: 0, light: 0.45, normal: 0.62, heavy: 0.75, time: 0.62 } as const;

/** The day of "by the time of day": from this hour on, so much of it; in between it goes from one to the next */
const DAY: readonly (readonly [hour: number, perKm: number])[] = [
  [0, PER_KM.light],
  [5.5, PER_KM.light],
  [7, PER_KM.heavy],
  [9, PER_KM.heavy],
  [10, PER_KM.normal],
  [15, PER_KM.normal],
  [16.5, PER_KM.heavy],
  [18.5, PER_KM.heavy],
  [20, PER_KM.normal],
  [22, PER_KM.light],
  [24, PER_KM.light],
];

/** Cars on a kilometre of lane at an hour of the day (0..24) */
export function trafficPerKm(level: TrafficLevel, hour: number): number {
  if (level !== "time") return PER_KM[level];
  let i = 1;
  while (i < DAY.length - 1 && DAY[i][0] < hour) i++;
  const [h0, n0] = DAY[i - 1];
  const [h1, n1] = DAY[i];
  return n0 + ((n1 - n0) * Math.min(Math.max(hour - h0, 0), h1 - h0)) / (h1 - h0);
}

/** How many of the parking spaces are taken (0..1): the same all day, so that no parked car comes or goes in view */
export const parkedShare = (level: TrafficLevel): number => PARKED[level];
