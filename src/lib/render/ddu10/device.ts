/**
 * The DDU 10 itself: pages, alarms, LEDs, brightness and the setting menu, as the operation manual describes them.
 *
 * It knows nothing of the physics or of Three.js. Each frame it is given a plain object of channels (`Ddu10Channels`)
 * and the time; `draw` then paints the 800 x 480 screen onto any 2D canvas, and `leds` holds the twenty LEDs' colours.
 */
import { LapTrigger, type LapChannels, type LapInput } from "./lap-trigger";
import {
  COLORS,
  drawAlarmIcon,
  drawBoxShape,
  drawElement,
  inkOn,
  type AlarmIcon,
  type ElementColors,
  type ElementLook,
  type ElementSpec,
  type ElementStyle,
  type Rect,
} from "./elements";
import { strokeText, type Ctx2D } from "./stroke-font";

export const DDU10_WIDTH = 800;
export const DDU10_HEIGHT = 480;

export type RaceControl =
  | "off"
  | "green"
  | "yellow"
  | "doubleYellow"
  | "safetyCar"
  | "fullCourseYellow"
  | "red"
  | "blue"
  | "chequered";

/** Front left, front right, rear left, rear right */
export type Corners = readonly [number, number, number, number];

/**
 * Everything the display can show. Only the first block is needed; a page shows "---" for a channel left out.
 * Pressures are gauge pressures, except the boost.
 */
export interface Ddu10Channels extends LapInput {
  rpm: number;
  /** -1 reverse, 0 neutral, 1 to 6 */
  gear: number;
  speedKmh: number;

  raceLap?: number;
  raceLaps?: number;
  position?: number;
  raceControl?: RaceControl;
  pitLimiter?: boolean;

  /** Push-to-pass: uses left, in use now, may be used now */
  p2pLeft?: number;
  p2pActive?: boolean;
  p2pReady?: boolean;
  /** DRS: openings left this lap and in the race, wing open, may be opened now */
  drsLeftLap?: number;
  drsLeft?: number;
  drsOpen?: boolean;
  drsReady?: boolean;

  /** Engine map, 1 to 4 (the regulations allow four) */
  map?: number;
  antiLag?: boolean;
  /** Front brake balance, percent */
  biasFrontPct?: number;
  /** Manifold pressure, bar absolute */
  boostBar?: number;
  waterC?: number;
  oilC?: number;
  oilBar?: number;
  fuelBar?: number;
  gearboxC?: number;
  batteryV?: number;
  fuelFlowKgH?: number;
  fuelKg?: number;
  tyreBar?: Corners;
  tyreC?: Corners;
  brakeC?: Corners;
}

/** The driver's buttons. Each acts when it goes from false to true; up and down change page while the menu is shut */
export interface Ddu10Buttons {
  pageDown?: boolean;
  pageUp?: boolean;
  menu?: boolean;
  select?: boolean;
  alarmReset?: boolean;
}

/** What an element or a condition reads: the car's channels and the display's own lap trigger and fuel sums */
export interface Readings extends Ddu10Channels {
  laps: LapChannels;
  /** Fuel used on the last whole lap, kg */
  fuelPerLapKg: number | null;
  /** Events fired from the menu: true for 100 ms */
  events: ReadonlySet<string>;
}

export type Condition = (r: Readings) => boolean;

/** Conditional formatting: past `limit` the colours change, and change back once the value is `hysteresis` inside it */
export interface LimitRule {
  limit: number;
  hysteresis: number;
  colors: ElementColors;
}

export interface PageElement {
  rect: Rect;
  spec: ElementSpec;
  /** The channel. A string is shown as it is */
  value?: (r: Readings) => number | string | null | undefined;
  decimals?: number;
  /** Enumeration: the text for each whole number */
  texts?: Readonly<Record<number, string>>;
  format?: "value" | "gear" | "laptime" | "difference";
  colors?: ElementColors;
  lower?: LimitRule;
  upper?: LimitRule;
  /** The element grows by `percent` for a moment after its value changes; `anchor` (0..1 across and down) stays put */
  zoom?: { percent: number; anchor: readonly [number, number] };
  /** Popup condition: the element is only there while this is true */
  popup?: Condition;
}

export interface Alarm {
  /** Shown in the message; `<value>` is replaced by the value channel */
  text: string;
  when: Condition;
  value?: (r: Readings) => number | null | undefined;
  decimals?: number;
  icon?: AlarmIcon;
  style?: ElementStyle;
  color: string;
  blinkHz?: number;
  minDisplayMs?: number;
  /** The driver can put it away with the alarm reset button */
  resettable?: boolean;
  /** Resettable alarms only: put away by itself after this long */
  autoResetMs?: number;
  /** After a reset, a new alarm is accepted once this has passed (without it: only after a page change) */
  retriggerLockMs?: number;
}

export type LedColor = keyof typeof LED_RGB;

/** The LEDs' colours, 0..1 sRGB */
export const LED_RGB = {
  green: [0.1, 1, 0.16],
  yellow: [1, 0.78, 0.02],
  orange: [1, 0.4, 0.02],
  red: [1, 0.05, 0.04],
  blue: [0.05, 0.42, 1],
  purple: [0.72, 0.12, 1],
  white: [1, 1, 1],
} as const;

/** Twenty LEDs: ten on top from the left, five on the left from the top, five on the right from the top */
export type LedRow = readonly (LedColor | null)[];
export const LED_COUNT = 20;

/** Lit while `when` is true. A null LED is transparent: patterns further down the list show through it */
export interface LedPattern {
  when: Condition;
  on: LedRow;
  /** With `blinkHz`, shown in turn with `on`; without it the LEDs go dark in between */
  off?: LedRow;
  blinkHz?: number;
}

export interface ShiftLights {
  /** Ten top LEDs for each step of the thresholds */
  steps: readonly { leds: LedRow; blinkHz?: number }[];
  /** For each gear, the rpm at which each step comes on; gears without a row use the last one */
  thresholds: readonly (readonly number[])[];
  hysteresisRpm: number;
}

export type MenuItem =
  | { name: string; page: MenuPage }
  /** Shows a channel */
  | { name: string; label: (r: Readings) => string }
  | {
      name: string;
      run:
        | "lapCounterReset"
        | "lapCounterIncrement"
        | "outingReset"
        | "outingIncrement"
        | "lapDistanceReset"
        | "bestLapReset"
        | "segmentTimesReset";
    }
  | { name: string; pageSet: number }
  /** A menu-triggered event: `Readings.events` has it for 100 ms */
  | { name: string; event: string };

export interface MenuPage {
  title: string;
  items: MenuItem[];
}

export interface Ddu10Config {
  /** Up to twelve pages, each a list of elements drawn in order */
  pages: readonly { name: string; elements: readonly PageElement[] }[];
  /** Page sets: the pages the driver can turn through, as indices into `pages` */
  pageSets: readonly { name: string; pages: readonly number[] }[];
  /** The "All Pages" layer, in front of every page */
  allPages: readonly PageElement[];
  /** Four areas down the screen; one message at a time in each */
  alarms: readonly [readonly Alarm[], readonly Alarm[], readonly Alarm[], readonly Alarm[]];
  /** Highest priority first; "shift" is where the shift lights come in the order */
  leds: readonly (LedPattern | "shift")[];
  shiftLights: ShiftLights;
  /** Six switch positions: screen and LED brightness, percent */
  brightness: readonly (readonly [screen: number, leds: number])[];
  menu: MenuPage;
  /** While this is true the menu can't be opened, and an open one closes */
  menuBlocked: Condition;
}

const ALARM_SHOWN_MS = 1500;
const ZOOM_MS = 900;
const EVENT_MS = 100;
/** How long the screen is dark after a page set change, which restarts the real display */
const RESTART_MS = 1200;
const ALARM_AREA_H = DDU10_HEIGHT / 4;

interface ElementState {
  below: boolean;
  above: boolean;
  text: string | null;
  zoomUntil: number;
}

interface AlarmState {
  /** The condition as it was on the last frame */
  was: boolean;
  active: boolean;
  since: number;
  /** When it was put away; null: it wasn't */
  resetAt: number | null;
}

const blinkOn = (now: number, hz: number | undefined): boolean => !hz || Math.floor((now / 1000) * hz * 2) % 2 === 0;

/** Switch position for a channel value, as the manual rounds it: n - 0.5 up to n + 0.5 is position n */
export const switchPosition = (value: number, positions: number): number =>
  Math.min(positions, Math.max(1, Math.floor(value + 0.5)));

export function formatLapTime(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !(ms > 0)) return "-:--.---";
  const total = Math.round(ms);
  const s = (total % 60000) / 1000;
  return `${Math.floor(total / 60000)}:${s.toFixed(3).padStart(6, "0")}`;
}

function formatValue(e: PageElement, v: number | string | null | undefined): string {
  if (typeof v === "string") return v;
  if (e.format === "laptime") return formatLapTime(v);
  if (typeof v !== "number" || !Number.isFinite(v)) return "---";
  if (e.texts) return e.texts[Math.round(v)] ?? "---";
  if (e.format === "gear") return v < 0 ? "R" : v === 0 ? "N" : String(v);
  if (e.format === "difference") {
    const s = (v / 1000).toFixed(e.decimals ?? 2);
    return Number(s) > 0 ? `+${s}` : Number(s) === 0 ? s.replace("-", "") : s;
  }
  return v.toFixed(e.decimals ?? 0).replace(/^-(0(\.0+)?)$/, "$1");
}

export class Ddu10 {
  readonly laps = new LapTrigger();
  /** Each LED's colour, or null while it is dark */
  readonly leds: (LedColor | null)[] = new Array(LED_COUNT).fill(null);
  /** Brightness of the LEDs and the screen, 0..1 */
  ledLevel = 1;
  screenLevel = 1;

  private readings: Readings | null = null;
  private now = 0;
  private pageSet = 0;
  private pageAt = 0;
  private brightnessAt: number;
  private held: Ddu10Buttons = {};
  private menuPath: MenuPage[] = [];
  private menuRow = 0;
  private restartUntil = -Infinity;
  private shiftStep = 0;
  private readonly events = new Map<string, number>();
  private readonly elementStates = new Map<PageElement, ElementState>();
  private alarmStates = new Map<Alarm, AlarmState>();
  private fuelAtLapStart = NaN;
  private fuelLap = -1;
  private fuelPerLapKg: number | null = null;

  constructor(readonly config: Ddu10Config) {
    this.brightnessAt = config.brightness.length;
    this.setBrightness(this.brightnessAt);
  }

  get pageName(): string {
    return this.page.name;
  }

  get menuOpen(): boolean {
    return this.menuPath.length > 0;
  }

  private get page() {
    return this.config.pages[this.config.pageSets[this.pageSet].pages[this.pageAt]];
  }

  /** Page switch: 1 for the first page of the set. Positions past the last page stay on it */
  setPage(position: number): void {
    const at = switchPosition(position, this.config.pageSets[this.pageSet].pages.length) - 1;
    if (at === this.pageAt) return;
    this.pageAt = at;
    // A page change lets alarms that were put away come back
    for (const s of this.alarmStates.values()) s.resetAt = null;
  }

  /** Brightness switch, 1 to 6 */
  setBrightness(position: number): void {
    this.brightnessAt = switchPosition(position, this.config.brightness.length);
    const [screen, leds] = this.config.brightness[this.brightnessAt - 1];
    this.screenLevel = screen / 100;
    this.ledLevel = leds / 100;
  }

  /** Every frame, so that no press, lap or alarm is missed between redraws */
  update(channels: Ddu10Channels, nowMs: number, buttons: Ddu10Buttons = {}): void {
    this.now = nowMs;
    this.laps.update(channels);
    this.trackFuel(channels);
    for (const [name, until] of this.events) if (nowMs >= until) this.events.delete(name);
    const r: Readings = {
      ...channels,
      laps: this.laps.out,
      fuelPerLapKg: this.fuelPerLapKg,
      events: new Set(this.events.keys()),
    };
    this.readings = r;
    this.press(r, buttons);
    this.config.alarms.forEach((area) => area.forEach((alarm) => this.trackAlarm(alarm, r)));
    for (const e of this.config.allPages) this.trackElement(e, r);
    for (const e of this.page.elements) this.trackElement(e, r);
    this.lightLeds(r);
  }

  private trackFuel(c: Ddu10Channels): void {
    if (c.lapCount === this.fuelLap) return;
    if (c.fuelKg === undefined) return;
    const used = this.fuelAtLapStart - c.fuelKg;
    if (c.lapCount === this.fuelLap + 1 && used > 0) this.fuelPerLapKg = used;
    else if (c.lapCount !== this.fuelLap + 1) this.fuelPerLapKg = null;
    this.fuelLap = c.lapCount;
    this.fuelAtLapStart = c.fuelKg;
  }

  // ---- buttons and menu --------------------------------------------------------------------------------------------

  private press(r: Readings, buttons: Ddu10Buttons): void {
    const hit = (key: keyof Ddu10Buttons) => !!buttons[key] && !this.held[key];
    const [up, down, menu, select, reset] = [hit("pageUp"), hit("pageDown"), hit("menu"), hit("select"), hit("alarmReset")];
    this.held = { ...buttons };
    if (this.menuOpen && this.config.menuBlocked(r)) this.menuPath = [];
    if (reset) this.resetAlarms();
    if (menu) {
      // Opens the menu, then steps back out of it a page at a time
      if (this.menuOpen) this.menuPath.pop();
      else if (!this.config.menuBlocked(r)) this.menuPath = [this.config.menu];
      this.menuRow = 0;
      return;
    }
    if (!this.menuOpen) {
      const count = this.config.pageSets[this.pageSet].pages.length;
      if (up) this.setPage(((this.pageAt + 1) % count) + 1);
      if (down) this.setPage(((this.pageAt + count - 1) % count) + 1);
      return;
    }
    const items = this.menuPath[this.menuPath.length - 1].items;
    if (up) this.menuRow = (this.menuRow + items.length - 1) % items.length;
    if (down) this.menuRow = (this.menuRow + 1) % items.length;
    if (select) this.choose(items[this.menuRow]);
  }

  private choose(item: MenuItem): void {
    if ("page" in item) {
      this.menuPath.push(item.page);
      this.menuRow = 0;
    } else if ("pageSet" in item) {
      this.pageSet = item.pageSet;
      this.pageAt = 0;
      this.menuPath = [];
      this.alarmStates = new Map();
      this.restartUntil = this.now + RESTART_MS;
    } else if ("event" in item) {
      this.events.set(item.event, this.now + EVENT_MS);
    } else if ("run" in item) {
      const { laps } = this;
      switch (item.run) {
        case "lapCounterReset":
          laps.out.lap = 0;
          break;
        case "lapCounterIncrement":
          laps.out.lap++;
          break;
        case "outingReset":
          laps.out.outing = 1;
          break;
        case "outingIncrement":
          laps.out.outing++;
          break;
        case "lapDistanceReset":
          laps.resetDistance();
          break;
        case "bestLapReset":
          laps.resetBest();
          break;
        case "segmentTimesReset":
          laps.resetSegments();
          break;
      }
    }
  }

  // ---- alarms ------------------------------------------------------------------------------------------------------

  private trackAlarm(alarm: Alarm, r: Readings): void {
    let s = this.alarmStates.get(alarm);
    if (!s) this.alarmStates.set(alarm, (s = { was: false, active: false, since: 0, resetAt: null }));
    const is = alarm.when(r);
    if (s.resetAt !== null && alarm.retriggerLockMs !== undefined && this.now - s.resetAt >= alarm.retriggerLockMs) {
      // The lock is over: the next time the condition comes true counts again
      if (!is || !s.was) s.resetAt = null;
    }
    if (is && !s.active && s.resetAt === null) {
      s.active = true;
      s.since = this.now;
    } else if (!is && s.active && this.now - s.since >= (alarm.minDisplayMs ?? 0)) s.active = false;
    if (s.active && alarm.resettable && alarm.autoResetMs !== undefined && this.now - s.since >= alarm.autoResetMs) this.putAway(s);
    s.was = is;
  }

  private putAway(s: AlarmState): void {
    s.active = false;
    s.resetAt = this.now;
  }

  /** The message on show in an area: active ones take turns */
  private shownAlarm(area: number): Alarm | null {
    const active = this.config.alarms[area].filter((a) => this.alarmStates.get(a)?.active);
    return active.length ? active[Math.floor(this.now / ALARM_SHOWN_MS) % active.length] : null;
  }

  /** Text on show in each of the four areas */
  get alarmTexts(): (string | null)[] {
    return [0, 1, 2, 3].map((area) => {
      const alarm = this.shownAlarm(area);
      return alarm ? this.alarmText(alarm) : null;
    });
  }

  /** Only alarms that are on show can be put away */
  private resetAlarms(): void {
    for (let area = 0; area < 4; area++) {
      const alarm = this.shownAlarm(area);
      if (alarm?.resettable) this.putAway(this.alarmStates.get(alarm)!);
    }
  }

  private alarmText(alarm: Alarm): string {
    const v = this.readings && alarm.value?.(this.readings);
    return alarm.text.replace("<value>", typeof v === "number" ? v.toFixed(alarm.decimals ?? 0) : "---");
  }

  // ---- elements ----------------------------------------------------------------------------------------------------

  private trackElement(e: PageElement, r: Readings): void {
    let s = this.elementStates.get(e);
    if (!s) this.elementStates.set(e, (s = { below: false, above: false, text: null, zoomUntil: -Infinity }));
    const v = e.value?.(r);
    if (typeof v === "number") {
      if (e.lower) s.below = v < e.lower.limit + (s.below ? e.lower.hysteresis : 0);
      if (e.upper) s.above = v > e.upper.limit - (s.above ? e.upper.hysteresis : 0);
    } else s.below = s.above = false;
    if (!e.zoom) return;
    const text = formatValue(e, v);
    if (s.text !== null && text !== s.text) s.zoomUntil = this.now + ZOOM_MS;
    s.text = text;
  }

  private look(e: PageElement, r: Readings): ElementLook {
    const s = this.elementStates.get(e);
    const v = e.value?.(r);
    let rect = e.rect;
    if (e.zoom && s && this.now < s.zoomUntil) {
      const k = e.zoom.percent / 100;
      const [ax, ay] = e.zoom.anchor;
      rect = { x: rect.x - rect.w * k * ax, y: rect.y - rect.h * k * ay, w: rect.w * (1 + k), h: rect.h * (1 + k) };
    }
    return {
      rect,
      colors: { ...e.colors, ...(s?.below ? e.lower?.colors : undefined), ...(s?.above ? e.upper?.colors : undefined) },
      text: formatValue(e, v),
      value: typeof v === "number" ? v : null,
    };
  }

  private zoomed(e: PageElement): boolean {
    return !!e.zoom && this.now < (this.elementStates.get(e)?.zoomUntil ?? -Infinity);
  }

  // ---- LEDs --------------------------------------------------------------------------------------------------------

  private lightLeds(r: Readings): void {
    const { shiftLights, leds: order } = this.config;
    const rows = shiftLights.thresholds;
    const row = rows[Math.min(rows.length, Math.max(1, r.gear)) - 1];
    while (this.shiftStep < row.length && r.rpm >= row[this.shiftStep]) this.shiftStep++;
    while (this.shiftStep > 0 && r.rpm < row[this.shiftStep - 1] - shiftLights.hysteresisRpm) this.shiftStep--;

    this.leds.fill(null);
    if (this.restarting) return;
    const settled = new Array<boolean>(LED_COUNT).fill(false);
    const lay = (on: LedRow, off: LedRow | undefined, hz: number | undefined) => {
      const lit = blinkOn(this.now, hz) ? on : off;
      for (let i = 0; i < LED_COUNT; i++) {
        if (settled[i] || !(on[i] || off?.[i])) continue;
        this.leds[i] = lit?.[i] ?? null;
        settled[i] = true;
      }
    };
    for (const entry of order) {
      if (entry !== "shift") {
        if (entry.when(r)) lay(entry.on, entry.off, entry.blinkHz);
      } else if (this.shiftStep > 0) {
        const step = shiftLights.steps[this.shiftStep - 1];
        lay(step.leds, undefined, step.blinkHz);
      }
    }
  }

  // ---- drawing -----------------------------------------------------------------------------------------------------

  private get restarting(): boolean {
    return this.now < this.restartUntil;
  }

  /** Paints the screen; the context's units are the display's 800 x 480 pixels */
  draw(ctx: Ctx2D): void {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, DDU10_WIDTH, DDU10_HEIGHT);
    const r = this.readings;
    if (!r || this.restarting) return;
    if (this.menuOpen) this.drawMenu(ctx, r);
    else {
      const layers = [...this.page.elements, ...this.config.allPages].filter((e) => !e.popup || e.popup(r));
      // An element that has just grown lies over its neighbours
      for (const e of layers) if (!this.zoomed(e)) drawElement(ctx, e.spec, this.look(e, r));
      for (const e of layers) if (this.zoomed(e)) this.drawZoomed(ctx, e, r);
    }
    for (let area = 0; area < 4; area++) {
      const alarm = this.shownAlarm(area);
      if (alarm) this.drawAlarm(ctx, alarm, area);
    }
  }

  private drawZoomed(ctx: Ctx2D, e: PageElement, r: Readings): void {
    const look = this.look(e, r);
    const k = look.rect.w / e.rect.w;
    ctx.save();
    ctx.translate(look.rect.x, look.rect.y);
    ctx.scale(k, k);
    const rect = { x: 0, y: 0, w: e.rect.w, h: e.rect.h };
    ctx.fillStyle = "#000000";
    ctx.fillRect(-2, -2, rect.w + 4, rect.h + 4);
    drawElement(ctx, e.spec, { ...look, rect });
    ctx.restore();
  }

  private drawAlarm(ctx: Ctx2D, alarm: Alarm, area: number): void {
    const s = this.alarmStates.get(alarm)!;
    if (!blinkOn(this.now - s.since, alarm.blinkHz)) return;
    const rect: Rect = { x: 60, y: area * ALARM_AREA_H + 14, w: DDU10_WIDTH - 120, h: ALARM_AREA_H - 28 };
    ctx.fillStyle = "#000000";
    ctx.fillRect(rect.x - 4, rect.y - 4, rect.w + 8, rect.h + 8);
    drawBoxShape(ctx, alarm.style ?? "classic", rect, { box: alarm.color }, 0);
    const ink = alarm.style === "basic" ? inkOn(alarm.color) : COLORS.white;
    const cy = rect.y + rect.h / 2;
    let left = rect.x + 24;
    if (alarm.icon) {
      drawAlarmIcon(ctx, alarm.icon, rect.x + 58, cy, 58, ink);
      left = rect.x + 116;
    }
    strokeText(ctx, this.alarmText(alarm), left, cy, 36, ink, { maxWidth: rect.x + rect.w - 34 - left });
    if (!alarm.resettable) return;
    // The little cross of an alarm the driver can put away
    const [x, y] = [rect.x + rect.w - 16, rect.y + 16];
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x - 6, y - 6);
    ctx.lineTo(x + 6, y + 6);
    ctx.moveTo(x + 6, y - 6);
    ctx.lineTo(x - 6, y + 6);
    ctx.stroke();
  }

  private drawMenu(ctx: Ctx2D, r: Readings): void {
    const page = this.menuPath[this.menuPath.length - 1];
    const path = this.menuPath.map((p) => p.title).join(" > ");
    drawBoxShape(ctx, "modern", { x: 20, y: 16, w: DDU10_WIDTH - 40, h: 52 }, {}, 0);
    strokeText(ctx, path, 40, 42, 20, COLORS.white, { maxWidth: DDU10_WIDTH - 80 });
    const rowH = 50;
    // Seven rows fit; the list scrolls to keep the chosen one in view
    const first = Math.max(0, Math.min(this.menuRow - 3, page.items.length - 7));
    page.items.slice(first, first + 7).forEach((item, k) => {
      const rect = { x: 20, y: 80 + k * (rowH + 4), w: DDU10_WIDTH - 40, h: rowH };
      const chosen = first + k === this.menuRow;
      if (chosen) drawBoxShape(ctx, "classic", rect, {}, 0);
      else {
        ctx.fillStyle = "#0a141b";
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      }
      const y = rect.y + rowH / 2;
      strokeText(ctx, item.name, rect.x + 20, y, 18, chosen ? COLORS.white : COLORS.dim, { maxWidth: 440 });
      const right = "label" in item ? item.label(r) : "page" in item ? ">" : "pageSet" in item && item.pageSet === this.pageSet ? "ACTIVE" : "";
      if (right) strokeText(ctx, right, rect.x + rect.w - 20, y, 18, COLORS.lime, { align: "right", maxWidth: 250 });
    });
  }
}
