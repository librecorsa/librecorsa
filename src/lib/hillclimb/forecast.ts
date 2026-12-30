/**
 * The weather of a hill climb weekend: drawn once from the weekend's seed when it starts, one state of the road per run,
 * so the paddock can show it ahead of time and the rivals' times can be worked out on the same road the player drives.
 *
 * The road rubbers in from Friday to Sunday; rain on the way washes part of it off again.
 *
 * No React, DOM or three.js.
 */
import { seededRng } from "@/lib/sim/ai-tuning";
import { SURFACE_GRIP_PRESET_RUBBER, type SurfaceGripPresetId } from "@/lib/sim/track-evolution";
import { presetLineWaterMm, type TimeOfDayId, type WeatherPresetId } from "@/lib/sim/weather";
import type { HillRoad } from "./hill-solver";

export const HILL_WEATHERS = ["classic", "dry", "british"] as const;
export type HillWeatherId = (typeof HILL_WEATHERS)[number];

/** The weekend's timed sessions, in order: practice, the two qualifying runs, the shootout */
export const HILL_SESSIONS = ["practice", "quali1", "quali2", "final"] as const;
export type HillSessionId = (typeof HILL_SESSIONS)[number];

type FixedWeather = Exclude<WeatherPresetId, "dynamic">;

export interface HillSky {
  weather: FixedWeather;
  timeOfDay: TimeOfDayId;
  rubber: SurfaceGripPresetId;
  /** What the forecast said the day before (%): the weather that came keeps to it loosely */
  rainChance: number;
}

export type HillForecast = Record<HillSessionId, HillSky>;

/** Share of each weather in a day's draw. British summer changes between Saturday's two runs as well */
const DRAWS: Record<HillWeatherId, readonly (readonly [FixedWeather, number])[]> = {
  dry: [
    ["clear", 0.7],
    ["overcast", 0.3],
  ],
  classic: [
    ["clear", 0.5],
    ["overcast", 0.26],
    ["light_rain", 0.13],
    ["drying", 0.08],
    ["heavy_rain", 0.03],
  ],
  british: [
    ["clear", 0.12],
    ["overcast", 0.23],
    ["light_rain", 0.3],
    ["drying", 0.25],
    ["heavy_rain", 0.1],
  ],
};

const RAIN_CHANCE: Record<FixedWeather, readonly [number, number]> = {
  clear: [0, 15],
  overcast: [15, 45],
  drying: [40, 70],
  light_rain: [55, 85],
  heavy_rain: [75, 100],
};

export const isWet = (w: WeatherPresetId): boolean => w === "light_rain" || w === "heavy_rain" || w === "drying";
const rains = (w: WeatherPresetId): boolean => w === "light_rain" || w === "heavy_rain";

const RUBBER_STEPS: readonly SurfaceGripPresetId[] = ["green", "light", "medium", "natural", "heavy"];
const TIME: Record<HillSessionId, TimeOfDayId> = { practice: "morning", quali1: "midday", quali2: "midday", final: "afternoon" };

function draw(rng: () => number, from: readonly (readonly [FixedWeather, number])[]): FixedWeather {
  let x = rng() * from.reduce((n, [, share]) => n + share, 0);
  for (const [w, share] of from) if ((x -= share) <= 0) return w;
  return from[from.length - 1][0];
}

/** What follows `w` a couple of hours later: rain eases to a drying road, a drying road dries */
function later(w: FixedWeather, rng: () => number, id: HillWeatherId): FixedWeather {
  const changes = id === "british" ? 0.65 : id === "classic" ? 0.3 : 0;
  if (rng() >= changes) return w;
  if (w === "heavy_rain") return "light_rain";
  if (w === "light_rain") return "drying";
  if (w === "drying") return "overcast";
  return w === "overcast" ? "light_rain" : "overcast";
}

export function makeForecast(seed: number, id: HillWeatherId): HillForecast {
  const rng = seededRng(seed ^ 0x3c6ef372);
  const practice = draw(rng, DRAWS[id]);
  const quali1 = draw(rng, DRAWS[id]);
  const quali2 = later(quali1, rng, id);
  const final = draw(rng, DRAWS[id]);
  const weather: Record<HillSessionId, FixedWeather> = { practice, quali1, quali2, final };
  // Steps up the rubber table: a session's cars lay one, the night between two days another (sweeping, more runs)
  let step = 0;
  const out = {} as HillForecast;
  for (const s of HILL_SESSIONS) {
    if (s === "quali1" || s === "final") step += 1;
    const [lo, hi] = RAIN_CHANCE[weather[s]];
    out[s] = {
      weather: weather[s],
      timeOfDay: TIME[s],
      rubber: RUBBER_STEPS[Math.max(0, Math.min(RUBBER_STEPS.length - 1, step))],
      rainChance: Math.round((lo + (hi - lo) * rng()) / 5) * 5,
    };
    step += rains(weather[s]) ? -1 : 1;
    step = Math.max(0, step);
  }
  return out;
}

/** Sunday's last batches run into the evening light */
export const finalTimeOfDay = (batchIndex: number, batches: number): TimeOfDayId =>
  batches > 1 && batchIndex === batches - 1 ? "golden_hour" : "afternoon";

/** Dry grip of a road at this rubber level: track-evolution.ts's groove, 1 at the level every reference time is set on */
export function rubberGrip(preset: SurfaceGripPresetId): number {
  const dr = SURFACE_GRIP_PRESET_RUBBER[preset] - SURFACE_GRIP_PRESET_RUBBER.natural;
  return 1 + 0.072 * dr - 0.015 * dr * Math.abs(dr);
}

export function roadOf(sky: HillSky): HillRoad {
  const waterMm = presetLineWaterMm(sky.weather);
  // On a wet road the rubber hardly helps (track-evolution.ts takes 75 % of the groove away)
  return { waterMm, rubber: waterMm > 0 ? 1 + (rubberGrip(sky.rubber) - 1) * 0.25 : rubberGrip(sky.rubber) };
}
