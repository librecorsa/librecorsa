import { TIME_OF_DAY_HOURS, type TimeOfDayId, type WeatherPresetId } from "@/lib/sim/weather";
import { path, road, roadPen, skyline, svg } from "./road";
import { type Camera, tone, type Tone } from "./scene";

/**
 * The skies of the Conditions tiles, as SVG text: one road under each hour's light and each weather, in flat bands of
 * the menu's colours. The sun stands where that hour has it.
 */
const W = 360;
const H = 150;
const ROAD = road(6, [{ length: 30, radius: 0 }, { length: 50, radius: 90 }, { length: 60, radius: -110 }, { length: 200, radius: 0 }]);
const CAM: Camera = { at: [0, 2.6, -5], look: [0, 1.6, 10], fov: 38, w: W, h: H, cy: 0.6 };

interface Sky {
  /** The sky, and the band of light over the horizon */
  top: Tone;
  band: Tone;
  hills: Tone;
  grass: Tone;
  asphalt: Tone;
}

/** The road and what lies round it; `wet` pools the sky's band on the asphalt, `dried` is the lane the cars have cleared */
function land(sky: Sky, wet = false, dried = false): { back: string; front: string } {
  const pen = roadPen(ROAD, CAM);
  const y = pen.horizon;
  return {
    back: `<rect width="${W}" height="${H}" fill="${tone(sky.top)}"/><path d="M0 ${y - 26}H${W}V${y + 4}H0Z" fill="${tone(sky.band)}"/>`,
    front:
      path(skyline(W, y + 2, 20, 1.2), tone(sky.hills)) +
      `<rect y="${y}" width="${W}" height="${H - y}" fill="${tone(sky.grass)}"/>` +
      path(pen.strip(-5.2, 5.2), tone(sky.asphalt)) +
      (wet ? path(pen.strip(-4.4, 4.4), tone([sky.band, "line", 0.55])) : "") +
      (dried ? path(pen.strip(-1.7, 1.7), tone(sky.asphalt)) : "") +
      path(pen.strip(-5.2, -5) + pen.strip(5, 5.2) + pen.dashes(-0.1, 0.1, -4, 120, 3, 4), tone("fog")),
  };
}

const TIMES: Record<TimeOfDayId, Sky & { sun: Tone }> = {
  dawn: { top: ["azure", "void", 0.16], band: ["tangerine", "void", 0.42], sun: ["amber", "chalk", 0.5], hills: ["azure", "void", 0.08], grass: "carbon", asphalt: "titanium" },
  morning: { top: ["azure", "void", 0.36], band: ["azure", "slate", 0.3], sun: "chalk", hills: ["azure", "void", 0.18], grass: ["green", "titanium", 0.1], asphalt: "line" },
  noon: { top: ["azure", "void", 0.55], band: ["azure", "slate", 0.6], sun: "chalk", hills: ["azure", "void", 0.26], grass: ["green", "line", 0.16], asphalt: "keyline" },
  midday: { top: ["azure", "void", 0.5], band: ["azure", "slate", 0.5], sun: "chalk", hills: ["azure", "void", 0.24], grass: ["green", "line", 0.15], asphalt: "keyline" },
  afternoon: { top: ["azure", "void", 0.4], band: ["lemon", "slate", 0.18], sun: ["amber", "chalk", 0.25], hills: ["azure", "void", 0.18], grass: ["green", "titanium", 0.12], asphalt: "line" },
  golden_hour: { top: ["tangerine", "void", 0.3], band: ["amber", "void", 0.62], sun: ["amber", "chalk", 0.45], hills: ["tangerine", "void", 0.12], grass: ["tangerine", "carbon", 0.06], asphalt: "titanium" },
  dusk: { top: ["purple", "void", 0.13], band: ["pink", "void", 0.36], sun: ["tangerine", "chalk", 0.75], hills: "carbon", grass: ["carbon", "void", 0.6], asphalt: "titanium" },
  night: { top: "void", band: "carbon", sun: "chalk", hills: ["titanium", "void", 0.7], grass: "well", asphalt: "carbon" },
};

export function timeScene(time: TimeOfDayId): string {
  const sky = TIMES[time];
  const { back, front } = land(sky);
  const horizon = roadPen(ROAD, CAM).horizon;
  if (time === "night") {
    const stars = [[96, 22], [130, 46], [152, 14], [184, 34], [118, 66], [268, 58], [290, 20], [60, 40], [320, 46], [30, 18]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.5"/>`).join("");
    return svg(W, H, `${back}<g fill="${tone("slate")}">${stars}</g><circle cx="232" cy="42" r="14" fill="${tone("chalk")}"/><circle cx="225" cy="38" r="12.5" fill="${tone(sky.top)}"/>${front}`);
  }
  const day = (TIME_OF_DAY_HOURS[time] - 6) / 12;
  const x = 112 + Math.min(1, day) * 136;
  const y = horizon - 10 - Math.sin(Math.PI * Math.min(1, day)) * (horizon - 50);
  return svg(W, H, `${back}<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="14" fill="${tone(sky.sun)}"/>${front}`);
}

const DAY: Sky = TIMES.noon;
const GREY: Sky = { top: ["dim", "line", 0.55], band: "dim", hills: ["keyline", "void", 0.6], grass: ["green", "titanium", 0.07], asphalt: "line" };
const WEATHERS: Record<WeatherPresetId, Sky> = {
  clear: DAY,
  overcast: GREY,
  light_rain: { ...GREY, top: "keyline", band: ["dim", "keyline", 0.5] },
  heavy_rain: { ...GREY, top: ["line", "void", 0.8], band: "keyline", hills: ["line", "void", 0.5], grass: "carbon", asphalt: "titanium" },
  drying: { ...DAY, top: ["azure", "keyline", 0.3], band: ["azure", "slate", 0.3], asphalt: "line" },
  dynamic: { ...DAY, top: ["azure", "keyline", 0.35], band: ["azure", "slate", 0.35], asphalt: "line" },
};

/** A cloud on its flat foot */
const cloud = (x: number, y: number, k: number, fill: Tone) =>
  `<path transform="translate(${x} ${y}) scale(${k})" d="M-34 10A11 11 0 0 1 -33 -12A17 17 0 0 1 -3 -21A14 14 0 0 1 22 -11A10.500 10.500 0 0 1 24 10Z" fill="${tone(fill)}"/>`;

/** Rain between two sides, the same drops every time */
const rain = (x0: number, x1: number, count: number, long: number) => {
  let d = "";
  for (let i = 0; i < count; i++) d += `M${(x0 + ((i * 0.618034) % 1) * (x1 - x0)).toFixed(1)} ${(62 + ((i * 0.7548777) % 1) * 70).toFixed(1)}l${(-long * 0.28).toFixed(1)} ${long}`;
  return `<path d="${d}" stroke="${tone("fog")}" stroke-width="2" stroke-linecap="round"/>`;
};

export function weatherScene(weather: WeatherPresetId): string {
  const { back, front } = land(WEATHERS[weather], weather !== "clear" && weather !== "overcast" && weather !== "dynamic", weather === "drying");
  const sun = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="16" fill="${tone("chalk")}"/>`;
  const parts: Record<WeatherPresetId, [behind: string, before: string]> = {
    clear: [sun(208, 42), ""],
    overcast: [cloud(90, 48, 1.05, "slate") + cloud(262, 46, 1.1, "slate") + cloud(178, 58, 1.25, "fog"), ""],
    light_rain: [cloud(116, 46, 0.9, "dim") + cloud(196, 52, 1.2, "slate"), rain(150, 240, 13, 9)],
    heavy_rain: [cloud(76, 42, 1.2, "keyline") + cloud(284, 40, 1.2, "keyline") + cloud(180, 50, 1.45, "dim"), rain(-10, 380, 64, 15)],
    drying: [sun(150, 42) + cloud(204, 54, 1.1, "fog"), ""],
    dynamic: [sun(132, 42) + cloud(216, 52, 1.15, "slate"), rain(184, 246, 9, 9)],
  };
  return svg(W, H, back + parts[weather][0] + front + parts[weather][1]);
}
