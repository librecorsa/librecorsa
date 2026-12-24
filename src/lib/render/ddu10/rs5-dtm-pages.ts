/**
 * The Audi RS 5 DTM's page set for the DDU 10 (`scripts/cars/audi_rs5_dtm`).
 *
 * The race page follows a photo of a Class 1 car's running display: race control across the top, speed in lime, the
 * gear in the middle, position, push-to-pass and DRS in yellow and orange, the difference in blue, and the lap time
 * between two green boxes. The other pages are LibreCorsa's own, built only from the display's stock elements. Class 1
 * has no ABS and no traction control, so there is nothing here for either.
 *
 * Warning limits and shift points are estimates: teams never published theirs.
 */
import { COLORS, type BarSpec, type ElementColors, type ElementStyle, type GaugeSpec } from "./elements";
import {
  LED_COUNT,
  formatLapTime,
  type Alarm,
  type Corners,
  type Ddu10Config,
  type LedColor,
  type LedRow,
  type LimitRule,
  type PageElement,
  type RaceControl,
  type Readings,
} from "./device";

type Value = NonNullable<PageElement["value"]>;
type Extra = Partial<Omit<PageElement, "rect" | "spec" | "value">>;

const C = COLORS;
const WARN: ElementColors = { value: C.black, title: C.black, box: C.orange, border: C.orange };
const BAD: ElementColors = { value: C.white, title: C.white, box: C.red, border: C.red };

const above = (limit: number, hysteresis: number, colors: ElementColors): { upper: LimitRule } => ({
  upper: { limit, hysteresis, colors },
});
const below = (limit: number, hysteresis: number, colors: ElementColors): { lower: LimitRule } => ({
  lower: { limit, hysteresis, colors },
});

function box(
  [x, y, w, h]: readonly [number, number, number, number],
  title: string,
  value: Value,
  size: number,
  extra: Extra & { style?: ElementStyle; unit?: string; align?: "left" | "center" | "right"; titleSize?: number } = {}
): PageElement {
  const { style = "modern", unit, align, titleSize, ...rest } = extra;
  return { rect: { x, y, w, h }, spec: { kind: "box", style, title, size, unit, align, titleSize }, value, ...rest };
}

function text(
  [x, y, w, h]: readonly [number, number, number, number],
  value: Value | string,
  size: number,
  extra: Extra & { align?: "left" | "center" | "right"; weight?: number } = {}
): PageElement {
  const { align = "center", weight, ...rest } = extra;
  return { rect: { x, y, w, h }, spec: { kind: "text", size, align, weight }, value: typeof value === "string" ? () => value : value, ...rest };
}

function bar(rect: readonly [number, number, number, number], spec: Omit<BarSpec, "kind" | "style">, value: Value, extra: Extra = {}): PageElement {
  const [x, y, w, h] = rect;
  return { rect: { x, y, w, h }, spec: { kind: "bar", style: "modern", ...spec }, value, ...extra };
}

// ---- race control: one strip for each state, stacked, each popping up with its own ---------------------------------

const RACE_CONTROL: readonly [RaceControl, string, string][] = [
  ["off", "RACECONTROL OFF", C.mint],
  ["green", "RACECONTROL GREEN", C.mint],
  ["yellow", "YELLOW FLAG", C.yellow],
  ["doubleYellow", "DOUBLE YELLOW", C.yellow],
  ["safetyCar", "SAFETY CAR", C.orange],
  ["fullCourseYellow", "FULL COURSE YELLOW", C.yellow],
  ["red", "RED FLAG", C.red],
  ["blue", "BLUE FLAG", C.blue],
  ["chequered", "CHEQUERED FLAG", "#e8edf0"],
];
const raceControl = (r: Readings): RaceControl => r.raceControl ?? "off";

const strips = RACE_CONTROL.map(([state, words, color]) =>
  text([0, 0, 800, 44], words, 22, { popup: (r) => raceControl(r) === state, colors: { box: color }, weight: 0.17 })
);
const pitStrip = text([0, 0, 800, 44], "PIT LIMITER", 22, { popup: (r) => !!r.pitLimiter, colors: { box: C.purple }, weight: 0.17 });

// ---- pieces shared by several pages --------------------------------------------------------------------------------

const lapNow = (r: Readings): string => `${r.raceLap ?? r.laps.lap + 1}${r.raceLaps ? `/${r.raceLaps}` : ""}`;
const difference: Value = (r) => r.laps.diffBestMs;
const differenceColors: Extra = {
  format: "difference",
  colors: { value: C.sky },
  ...below(0, 0, { value: "#3df07a" }),
  ...above(0, 0, { value: "#ff6a5a" }),
};
const fuelLaps = (r: Readings): number | null =>
  r.fuelKg !== undefined && r.fuelPerLapKg ? r.fuelKg / r.fuelPerLapKg : null;

const revGauge = (style: GaugeSpec["style"], textSize: number): GaugeSpec => ({
  kind: "gauge",
  style,
  size: "large",
  min: 0,
  max: 10000,
  step: 1000,
  scale: 1000,
  textSize,
  redFrom: 9500,
});

// ---- pages ---------------------------------------------------------------------------------------------------------

/** P2P and DRS: a yellow count under a name that turns when the system may be used, and again when it is in use */
function overtakingBlocks(x: number, y: number): PageElement[] {
  const block = (at: number, name: string, value: Value, ready: (r: Readings) => boolean, on: (r: Readings) => boolean): PageElement[] => {
    const plate = (color: string, popup?: (r: Readings) => boolean) =>
      text([at, y, 112, 52], name, 20, { colors: { box: color }, popup, weight: 0.17 });
    return [
      plate("#4a4f55"),
      plate(C.orange, ready),
      plate(C.green, on),
      text([at, y + 52, 112, 56], value, 34, { colors: { box: C.yellow }, ...below(0.5, 0, { box: "#4a4f55", value: C.white }) }),
    ];
  };
  return [
    ...block(x, "P2P", (r) => r.p2pLeft, (r) => !!r.p2pReady, (r) => !!r.p2pActive),
    ...block(x + 116, "DRS", (r) => r.drsLeft, (r) => !!r.drsReady, (r) => !!r.drsOpen),
  ];
}

const race: PageElement[] = [
  text([20, 74, 220, 92], (r) => r.speedKmh, 84, { colors: { value: C.lime }, weight: 0.14 }),
  box([50, 192, 160, 76], "FUEL LAPS", fuelLaps, 32, { style: "basic", decimals: 1, align: "center", ...below(2, 0.2, WARN) }),
  text([290, 64, 180, 176], (r) => r.gear, 168, { format: "gear", colors: { value: C.cream }, weight: 0.13 }),
  box([510, 60, 112, 62], "", (r) => (r.position ? `P${r.position}` : "P-"), 34, { style: "basic", align: "center" }),
  box([704, 60, 84, 62], "BIAS", (r) => r.biasFrontPct, 22, {
    style: "basic",
    align: "center",
    decimals: 1,
    colors: { box: C.blue, value: C.white, title: C.white },
    zoom: { percent: 90, anchor: [1, 0] },
  }),
  ...overtakingBlocks(534, 130),
  text([560, 262, 140, 60], difference, 38, { ...differenceColors, align: "right" }),
  text([712, 250, 76, 16], "DRS LAP", 9, { colors: { value: C.dim } }),
  text([712, 270, 76, 44], (r) => r.drsLeftLap, 30, { colors: { value: "#3df07a" }, ...below(0.5, 0, { value: C.dim }) }),
  text([330, 262, 100, 20], "LAP", 12, { colors: { value: C.dim } }),
  text([290, 286, 180, 40], lapNow, 30, { colors: { value: C.cream } }),
  box([110, 344, 116, 84], "MAP", (r) => r.map, 36, {
    style: "basic",
    align: "center",
    colors: { box: C.green, value: C.white, title: C.white },
    zoom: { percent: 90, anchor: [0, 1] },
  }),
  text([236, 344, 328, 84], (r) => r.laps.timeMs, 48, { format: "laptime", colors: { value: C.cream } }),
  box([574, 344, 116, 84], "ALS", (r) => (r.antiLag === undefined ? null : Number(r.antiLag)), 30, {
    style: "basic",
    align: "center",
    texts: { 0: "OFF", 1: "ON" },
    colors: { box: C.green, value: C.white, title: C.white },
    ...below(0.5, 0, { box: "#4a4f55" }),
    zoom: { percent: 90, anchor: [1, 1] },
  }),
  text([110, 442, 580, 26], (r) => `LAST ${formatLapTime(r.laps.lastMs)}   BEST ${formatLapTime(r.laps.bestMs)}`, 15, { colors: { value: C.dim } }),
];

const qualifying: PageElement[] = [
  { rect: { x: 215, y: 62, w: 370, h: 370 }, spec: revGauge("modern", 0), value: (r) => r.rpm, colors: { bar: "#3f9bff" }, ...above(8300, 200, { bar: C.red }) },
  text([330, 150, 140, 150], (r) => r.gear, 128, { format: "gear", weight: 0.13 }),
  text([330, 318, 140, 40], (r) => r.speedKmh, 34, { colors: { value: C.lime } }),
  text([330, 362, 140, 16], "KM/H", 11, { colors: { value: C.dim } }),
  box([12, 60, 214, 82], "BEST", (r) => r.laps.bestMs, 26, { format: "laptime", align: "center" }),
  box([12, 152, 196, 82], "LAST", (r) => r.laps.lastMs, 25, { format: "laptime", align: "center" }),
  { rect: { x: 12, y: 256, w: 170, h: 56 }, spec: { kind: "bar", style: "modern", direction: "horizontal", title: "TYRES F", min: 40, max: 120, step: 0 }, value: (r) => mean(r.tyreC, 0, 1), colors: { bar: C.green }, ...below(80, 2, { bar: C.sky }), ...above(105, 2, { bar: C.red }) },
  { rect: { x: 12, y: 316, w: 170, h: 56 }, spec: { kind: "bar", style: "modern", direction: "horizontal", title: "TYRES R", min: 40, max: 120, step: 0 }, value: (r) => mean(r.tyreC, 2, 3), colors: { bar: C.green }, ...below(80, 2, { bar: C.sky }), ...above(105, 2, { bar: C.red }) },
  { rect: { x: 12, y: 376, w: 170, h: 56 }, spec: { kind: "bar", style: "modern", direction: "horizontal", title: "BRAKES F", min: 0, max: 900, step: 0 }, value: (r) => mean(r.brakeC, 0, 1), colors: { bar: C.green }, ...below(300, 20, { bar: C.sky }), ...above(800, 20, { bar: C.red }) },
  box([574, 60, 214, 82], "LAP TIME", (r) => r.laps.timeMs, 26, { format: "laptime", align: "center", style: "classic" }),
  box([592, 152, 196, 82], "PREDICTED", (r) => r.laps.predictedMs, 25, { format: "laptime", align: "center" }),
  box([608, 256, 180, 84], "DIFF BEST", difference, 34, { align: "center", ...differenceColors, colors: { value: C.white } }),
  box([608, 350, 180, 84], "SEGMENT", (r) => r.laps.segmentDiffMs, 34, { align: "center", ...differenceColors, colors: { value: C.white } }),
  box([300, 436, 96, 40], "", (r) => (r.p2pLeft === undefined ? "P2P -" : `P2P ${r.p2pLeft}`), 14, { style: "basic", align: "center", colors: { box: C.yellow } }),
  box([404, 436, 96, 40], "", (r) => (r.drsLeft === undefined ? "DRS -" : `DRS ${r.drsLeft}`), 14, { style: "basic", align: "center", colors: { box: C.orange } }),
];

const engine: PageElement[] = [
  bar([12, 56, 372, 92], { direction: "horizontal", title: "BOOST BAR ABS", min: 0.5, max: 4, step: 0.5 }, (r) => r.boostBar, above(3.55, 0.05, { bar: C.red })),
  bar([12, 156, 372, 92], { direction: "horizontal", title: "FUEL FLOW KG/H", min: 0, max: 120, step: 20 }, (r) => r.fuelFlowKgH, above(100.5, 0.5, { bar: C.red })),
  bar([12, 256, 372, 92], { direction: "horizontal", title: "WATER °C", min: 40, max: 130, step: 10 }, (r) => r.waterC, above(108, 3, { bar: C.red })),
  bar([12, 356, 372, 92], { direction: "horizontal", title: "ENGINE OIL °C", min: 40, max: 160, step: 20 }, (r) => r.oilC, above(135, 3, { bar: C.red })),
  box([400, 60, 188, 92], "RPM", (r) => r.rpm, 34, { align: "center" }),
  box([600, 60, 188, 92], "GEAR", (r) => r.gear, 44, { align: "center", format: "gear" }),
  box([400, 162, 188, 92], "OIL PRESS", (r) => r.oilBar, 34, { decimals: 1, unit: "bar", ...below(2, 0.3, BAD) }),
  box([600, 162, 188, 92], "FUEL PRESS", (r) => r.fuelBar, 34, { decimals: 1, unit: "bar", ...below(4, 0.3, BAD) }),
  box([400, 264, 188, 92], "GEARBOX", (r) => r.gearboxC, 34, { unit: "°C", ...above(140, 3, WARN) }),
  box([600, 264, 188, 92], "BATTERY", (r) => r.batteryV, 34, { decimals: 1, unit: "V", ...below(12, 0.3, WARN) }),
  box([400, 366, 188, 92], "MAP", (r) => r.map, 38, { align: "center" }),
  box([600, 366, 188, 92], "ALS", (r) => (r.antiLag === undefined ? null : Number(r.antiLag)), 34, { align: "center", texts: { 0: "OFF", 1: "ON" } }),
];

function mean(c: Corners | undefined, i: number, j: number): number | null {
  return c ? (c[i] + c[j]) / 2 : null;
}

const chassis: PageElement[] = [
  {
    // The car in plan: body, axles and wheels
    rect: { x: 330, y: 62, w: 140, h: 390 },
    spec: {
      kind: "image",
      paint: (ctx, r) => {
        ctx.strokeStyle = "#2b6f9c";
        ctx.lineWidth = 2;
        const [cx, top, bottom] = [r.x + r.w / 2, r.y, r.y + r.h];
        ctx.beginPath();
        ctx.moveTo(cx - 62, top + 22);
        ctx.quadraticCurveTo(cx, top - 8, cx + 62, top + 22);
        ctx.lineTo(cx + 56, top + 150);
        ctx.lineTo(cx + 64, bottom - 40);
        ctx.lineTo(cx + 58, bottom);
        ctx.lineTo(cx - 58, bottom);
        ctx.lineTo(cx - 64, bottom - 40);
        ctx.lineTo(cx - 56, top + 150);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx - 44, top + 170);
        ctx.quadraticCurveTo(cx, top + 142, cx + 44, top + 170);
        ctx.lineTo(cx + 36, top + 280);
        ctx.quadraticCurveTo(cx, top + 292, cx - 36, top + 280);
        ctx.closePath();
        ctx.stroke();
        ctx.fillStyle = "#14384f";
        for (const y of [top + 74, bottom - 84]) {
          ctx.fillRect(cx - 62, y - 2, 124, 4);
          ctx.fillRect(cx - 70, y - 34, 24, 68);
          ctx.fillRect(cx + 46, y - 34, 24, 68);
        }
      },
    },
  },
  ...(["FL", "FR", "RL", "RR"] as const).flatMap((corner, i) => {
    const x = i % 2 ? 484 : 12;
    const y = i < 2 ? 60 : 262;
    return [
      box([x, y, 304, 88], `${corner} TYRE BAR`, (r) => r.tyreBar?.[i], 46, { decimals: 2, ...below(1.3, 0.02, BAD), ...above(2, 0.02, WARN) }),
      box([x, y + 96, 148, 92], "TYRE °C", (r) => r.tyreC?.[i], 36, { colors: { box: "#0d7a3a" }, ...below(80, 2, { box: "#0a5cb0" }), ...above(105, 2, { box: C.red }) }),
      box([x + 156, y + 96, 148, 92], "BRAKE °C", (r) => r.brakeC?.[i], 36, { colors: { box: "#0d7a3a" }, ...below(300, 20, { box: "#0a5cb0" }), ...above(800, 20, { box: C.red }) }),
    ];
  }),
  box([348, 440, 104, 36], "", (r) => (r.biasFrontPct === undefined ? "F ---" : `F ${r.biasFrontPct.toFixed(1)}`), 15, { style: "basic", align: "center", colors: { box: C.blue } }),
];

const strategy: PageElement[] = [
  { rect: { x: 16, y: 62, w: 230, h: 230 }, spec: { kind: "gauge", style: "modern", size: "small", min: 0, max: 90, step: 0, textSize: 40 }, value: (r) => r.fuelKg, decimals: 1, colors: { bar: "#3f9bff" }, ...below(8, 0.5, { bar: C.orange }) },
  text([16, 278, 230, 18], "FUEL KG", 12, { colors: { value: C.dim } }),
  box([262, 60, 254, 92], "FUEL / LAP KG", (r) => r.fuelPerLapKg, 36, { decimals: 2 }),
  box([262, 162, 254, 92], "LAPS OF FUEL", fuelLaps, 36, { decimals: 1, ...below(2, 0.2, WARN) }),
  box([262, 264, 254, 92], "FUEL TO FLAG KG", fuelMargin, 36, { decimals: 1, colors: { value: "#3df07a" }, ...below(0, 0.1, { value: "#ff6a5a" }) }),
  box([532, 60, 256, 92], "LAP", lapNow, 36),
  ...overtakingBlocks(546, 170),
  box([532, 292, 256, 64], "DRS THIS LAP", (r) => r.drsLeftLap, 24),
  box([16, 372, 250, 92], "LAST", (r) => r.laps.lastMs, 32, { format: "laptime", align: "center" }),
  box([275, 372, 250, 92], "BEST", (r) => r.laps.bestMs, 32, { format: "laptime", align: "center" }),
  box([534, 372, 254, 92], "OUTING", (r) => r.laps.outing, 36, { align: "center" }),
];

/** Fuel left at the flag at the last lap's use, kg */
function fuelMargin(r: Readings): number | null {
  if (r.fuelKg === undefined || !r.fuelPerLapKg || !r.raceLaps) return null;
  return r.fuelKg - r.fuelPerLapKg * (r.raceLaps - (r.raceLap ?? r.laps.lap + 1) + 1);
}

const start: PageElement[] = [
  { rect: { x: 12, y: 56, w: 416, h: 416 }, spec: revGauge("classic", 0), value: (r) => r.rpm },
  text([150, 200, 140, 120], (r) => r.gear, 92, { format: "gear" }),
  box([444, 60, 344, 110], "RPM", (r) => r.rpm, 54, { style: "classic", align: "center", ...below(4300, 100, { box: "#0a5cb0" }), ...above(5200, 100, { box: C.red }), colors: { box: "#0d8a3e" } }),
  box([444, 182, 166, 92], "BOOST", (r) => r.boostBar, 34, { style: "classic", decimals: 2 }),
  box([622, 182, 166, 92], "ALS", (r) => (r.antiLag === undefined ? null : Number(r.antiLag)), 32, { style: "classic", align: "center", texts: { 0: "OFF", 1: "ON" } }),
  box([444, 286, 166, 92], "TYRES R °C", (r) => mean(r.tyreC, 2, 3), 34, { style: "classic", ...below(80, 2, { box: C.orange }) }),
  box([622, 286, 166, 92], "BRAKES F °C", (r) => mean(r.brakeC, 0, 1), 34, { style: "classic", ...below(300, 20, { box: C.orange }) }),
  box([444, 390, 344, 80], "KM/H", (r) => r.speedKmh, 38, { style: "classic", align: "center" }),
];

// ---- alarms: area 0 at the top to 3 at the bottom ------------------------------------------------------------------

const running = (r: Readings): boolean => r.rpm > 3000;

/** Warnings the driver can put away; they come back after half a minute if it happens again */
const PUT_AWAY = { resettable: true, retriggerLockMs: 30_000 } as const;
const CORNERS = ["FL", "FR", "RL", "RR"] as const;

const engineAlarms: Alarm[] = [
  { text: "OIL PRESSURE <value> bar", icon: "oil", color: C.red, blinkHz: 3, minDisplayMs: 2000, decimals: 1, value: (r) => r.oilBar, when: (r) => running(r) && r.oilBar !== undefined && r.oilBar < 2 },
  { text: "FUEL PRESSURE <value> bar", icon: "fuel", color: C.red, blinkHz: 3, minDisplayMs: 2000, decimals: 1, value: (r) => r.fuelBar, when: (r) => running(r) && r.fuelBar !== undefined && r.fuelBar < 4 },
  { text: "WATER <value> °C", icon: "water", color: "#ff5a00", minDisplayMs: 2000, value: (r) => r.waterC, when: (r) => (r.waterC ?? 0) > 108, ...PUT_AWAY },
  { text: "ENGINE OIL <value> °C", icon: "oil", color: "#ff5a00", minDisplayMs: 2000, value: (r) => r.oilC, when: (r) => (r.oilC ?? 0) > 135, ...PUT_AWAY },
  { text: "GEARBOX <value> °C", icon: "warning", color: "#ff5a00", minDisplayMs: 2000, value: (r) => r.gearboxC, when: (r) => (r.gearboxC ?? 0) > 140, ...PUT_AWAY },
  { text: "BATTERY <value> V", icon: "battery", color: "#ff5a00", minDisplayMs: 2000, decimals: 1, value: (r) => r.batteryV, when: (r) => running(r) && r.batteryV !== undefined && r.batteryV < 12, ...PUT_AWAY },
];

const chassisAlarms: Alarm[] = [
  ...CORNERS.map((corner, i): Alarm => ({
    // Well under the 1.3 bar minimum and moving: a puncture
    text: `${corner} PUNCTURE <value> bar`,
    icon: "tyre",
    color: C.red,
    blinkHz: 3,
    minDisplayMs: 3000,
    decimals: 2,
    value: (r) => r.tyreBar?.[i],
    when: (r) => r.speedKmh > 30 && r.tyreBar !== undefined && r.tyreBar[i] < 1,
  })),
  ...CORNERS.map((corner, i): Alarm => ({
    text: `${corner} BRAKE <value> °C`,
    icon: "brake",
    color: "#ff5a00",
    minDisplayMs: 2000,
    value: (r) => r.brakeC?.[i],
    when: (r) => (r.brakeC?.[i] ?? 0) > 950,
    ...PUT_AWAY,
  })),
  { text: "FUEL FOR <value> LAPS", icon: "fuel", color: "#ff5a00", minDisplayMs: 3000, decimals: 1, value: fuelLaps, when: (r) => (fuelLaps(r) ?? 99) < 2, ...PUT_AWAY, autoResetMs: 8000 },
];

// ---- LEDs ----------------------------------------------------------------------------------------------------------

/** A row of twenty: the ten on top, then the left and the right column, each from the top */
const row = (top: readonly (LedColor | null)[], left: readonly (LedColor | null)[] = [], right = left): LedRow =>
  Array.from({ length: LED_COUNT }, (_, i) => (i < 10 ? top[i] : i < 15 ? left[i - 10] : right[i - 15]) ?? null);
const all = (color: LedColor): (LedColor | null)[] => new Array<LedColor>(10).fill(color);
const NONE: readonly null[] = [];

const FILL: readonly LedColor[] = ["green", "green", "green", "green", "yellow", "yellow", "yellow", "yellow", "red", "red"];
const upTo = (n: number): LedRow => row(FILL.slice(0, n));

/** Where the driver should pull the paddle in each gear, rpm; sixth has nothing after it */
export const RS5_DTM_SHIFT_RPM = [8700, 8500, 8400, 8300, 8300, 9200] as const;
const LIMITER_RPM = 9400;

export const RS5_DTM_DDU10: Ddu10Config = {
  pages: [
    { name: "RACE", elements: race },
    { name: "QUALIFYING", elements: qualifying },
    { name: "ENGINE", elements: engine },
    { name: "TYRES + BRAKES", elements: chassis },
    { name: "STRATEGY", elements: strategy },
    { name: "START", elements: start },
  ],
  pageSets: [
    { name: "RACE", pages: [0, 1, 2, 3, 4, 5] },
    { name: "QUALIFYING", pages: [1, 3, 2] },
  ],
  allPages: [...strips, pitStrip],
  alarms: [[], chassisAlarms, [], engineAlarms],
  leds: [
    { when: (r) => running(r) && r.oilBar !== undefined && r.oilBar < 2, on: row(all("red"), all("red")), blinkHz: 4 },
    { when: (r) => !!r.pitLimiter, on: row(NONE, ["blue", null, "blue", null, "blue"]), off: row(NONE, [null, "blue", null, "blue", null]), blinkHz: 3 },
    { when: (r) => raceControl(r) === "red", on: row(NONE, all("red")), blinkHz: 3 },
    { when: (r) => ["yellow", "doubleYellow", "safetyCar", "fullCourseYellow"].includes(raceControl(r)), on: row(NONE, all("yellow")), blinkHz: 3 },
    { when: (r) => raceControl(r) === "blue", on: row(NONE, all("blue")), blinkHz: 3 },
    "shift",
    // In use: solid. May be used: the lower three, as on the photographed car
    { when: (r) => !!r.p2pActive, on: row(NONE, all("purple"), NONE) },
    { when: (r) => !!r.drsOpen, on: row(NONE, NONE, all("green")) },
    { when: (r) => !!r.p2pReady, on: row(NONE, [null, null, "purple", "purple", "purple"], NONE) },
    { when: (r) => !!r.drsReady, on: row(NONE, NONE, [null, null, "green", "green", "green"]) },
  ],
  shiftLights: {
    steps: [
      { leds: upTo(2) },
      { leds: upTo(4) },
      { leds: upTo(6) },
      { leds: upTo(8) },
      { leds: upTo(10) },
      { leds: row(all("blue")), blinkHz: 8 },
      { leds: row(all("red")), blinkHz: 12 },
    ],
    thresholds: RS5_DTM_SHIFT_RPM.map((shift) => [shift - 1500, shift - 1150, shift - 800, shift - 450, shift - 150, shift, LIMITER_RPM]),
    hysteresisRpm: 60,
  },
  brightness: [
    [15, 5],
    [30, 15],
    [45, 30],
    [60, 50],
    [80, 75],
    [100, 100],
  ],
  menu: {
    title: "MENU",
    items: [
      {
        name: "OUTING",
        page: {
          title: "OUTING",
          items: [
            { name: "OUTING", label: (r) => String(r.laps.outing) },
            { name: "NEXT OUTING", run: "outingIncrement" },
            { name: "RESET OUTING COUNTER", run: "outingReset" },
          ],
        },
      },
      {
        name: "LAPS",
        page: {
          title: "LAPS",
          items: [
            { name: "LAPS DONE", label: (r) => String(r.laps.lap) },
            { name: "ADD A LAP", run: "lapCounterIncrement" },
            { name: "RESET LAP COUNTER", run: "lapCounterReset" },
            { name: "RESET LAP DISTANCE", run: "lapDistanceReset" },
          ],
        },
      },
      {
        name: "LAP TIMES",
        page: {
          title: "LAP TIMES",
          items: [
            { name: "BEST", label: (r) => formatLapTime(r.laps.bestMs) },
            { name: "LAST", label: (r) => formatLapTime(r.laps.lastMs) },
            { name: "RESET BEST LAP", run: "bestLapReset" },
            { name: "RESET SEGMENT TIMES", run: "segmentTimesReset" },
          ],
        },
      },
      {
        name: "PAGE SET",
        page: {
          title: "PAGE SET",
          items: [
            { name: "RACE", pageSet: 0 },
            { name: "QUALIFYING", pageSet: 1 },
          ],
        },
      },
      { name: "ZERO SENSORS", event: "zeroSensors" },
    ],
  },
  // The manual's own example: no menu once the engine turns faster than 300 rpm. Here a stationary car may open it too
  menuBlocked: (r) => r.rpm > 300 && r.speedKmh > 5,
};
