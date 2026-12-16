/**
 * The driving HUD's continuous gauges, drawn on one Canvas 2D context from `SabHudRuntime` with no React render:
 *
 *  1. the RPM shift-light LED strip (green, red, blue up to the shift point, all flashing past the redline)
 *  2. a 4 s rolling trace of throttle, brake and steering
 *  3. the 20-car proximity radar (only `RADAR_FLAG.VALID` slots; lapped / lapping / blue-flagged cars coloured)
 *  4. the four tyres as inner / middle / outer thermal strips over a brake-disc glow
 *  5. a G-force friction circle with its last second's trail
 *
 * Takes a `CanvasRenderingContext2D`, an `OffscreenCanvasRenderingContext2D` or anything with the same calls
 * (`Canvas2DLike`), so it runs in a worker and headless. Numbers are drawn left-to-right whatever the page's
 * direction (`direction = "ltr"`, fixed alignment), so an Arabic UI never mirrors a reading.
 *
 * No DOM at import, no three.js, no allocation per frame beyond the labels' strings.
 */
import { RADAR_CONTACTS, TRACE_LEN, type SabHudRuntime } from "./sab-hud-source";
import { tyreHeatColor } from "./hud-format";
import { tokenColor } from "@/components/ui/token-color";

/**
 * What the layer draws from: a V4 `SabHudRuntime`, or anything that keeps the same snapshot and readings (the
 * Telemetry layout's source for the TS physics, sim-telemetry-source.ts)
 */
export type HudCanvasSource = Pick<SabHudRuntime, "raw" | "getSnapshot" | "subscribe">;

/** The Canvas 2D calls the layer makes */
export interface Canvas2DLike {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  direction?: string;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
}

/** A widget's box in canvas pixels */
export interface HudRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Each widget's box; a null one is not drawn */
export interface HudCanvasLayout {
  leds: HudRect | null;
  trace: HudRect | null;
  radar: HudRect | null;
  tyres: HudRect | null;
  gMeter: HudRect | null;
}

/** A default arrangement for a canvas of `w` × `h` pixels */
export function defaultHudCanvasLayout(w: number, h: number): HudCanvasLayout {
  const pad = Math.round(Math.min(w, h) * 0.02);
  const ledH = Math.round(h * 0.06);
  const lowerY = Math.round(h * 0.55);
  const lowerH = h - lowerY - pad;
  const col = (w - pad * 5) / 4;
  return {
    leds: { x: w * 0.25, y: pad, w: w * 0.5, h: ledH },
    trace: { x: pad, y: lowerY, w: col, h: lowerH },
    radar: { x: pad * 2 + col, y: lowerY, w: col, h: lowerH },
    tyres: { x: pad * 3 + col * 2, y: lowerY, w: col, h: lowerH },
    gMeter: { x: pad * 4 + col * 3, y: lowerY, w: col, h: lowerH },
  };
}

export const LED_COUNT = 15;
/** The G meter's rim (g) */
const G_RANGE = 5;
/** G trail samples (1 s at 60 Hz) */
const G_TRAIL = 60;
/** Radar range ahead / behind and to the side (m) */
const RADAR_RANGE_M = 40;
const CAR_LEN_M = 5;
const CAR_W_M = 2;

const COLOR = {
  bg: "rgba(10,12,16,0.55)",
  frame: "rgba(255,255,255,0.18)",
  ledOff: "rgba(255,255,255,0.08)",
  ledGreen: "#2bd46b",
  ledRed: "#ff3b3b",
  ledBlue: "#3b8bff",
  throttle: "#2bd46b",
  brake: "#ff3b3b",
  steer: "#e6e6e6",
  text: "#ffffff",
  dim: "rgba(255,255,255,0.55)",
  player: "#ffffff",
  car: "#ffd23b",
  lapped: "#8a8f98",
  lapping: "#3b8bff",
  blue: "#3bd1ff",
  ahead: "#ffa53b",
  gDot: "#ffd23b",
  gTrail: "rgba(255,210,59,0.35)",
} as const;

/** The window `tyreHeatColor` colours against when the telemetry gives none (its own default) */
const TYRE_WINDOW_FALLBACK: readonly [number, number] = [85, 105];
/**
 * Each whole degree 0..160 °C's tread colour against the fitted compound's working window, as the other tyre widgets
 * colour it (hud-format.ts `tyreHeatColor`: cold below the window, ideal in it, caution then hot above it, in the
 * palette's tokens). Made again only when the window or the palette changes, so no string is built per frame
 */
export class TyreColours {
  private lo = Number.NaN;
  private hi = Number.NaN;
  private readonly tokens: string[] = ["", "", "", ""];
  private readonly table: string[] = new Array<string>(161).fill("");

  /** The table for this frame's window; `of` then reads it */
  use(range: readonly [number, number] | undefined): void {
    const [lo, hi] = range ?? TYRE_WINDOW_FALLBACK;
    const tk = this.tokens;
    const cold = tokenColor("cold");
    const ideal = tokenColor("ideal");
    const caution = tokenColor("caution");
    const hot = tokenColor("hot");
    if (lo === this.lo && hi === this.hi && cold === tk[0] && ideal === tk[1] && caution === tk[2] && hot === tk[3]) return;
    this.lo = lo;
    this.hi = hi;
    tk[0] = cold;
    tk[1] = ideal;
    tk[2] = caution;
    tk[3] = hot;
    const w: [number, number] = [lo, hi];
    for (let t = 0; t <= 160; t++) this.table[t] = tyreHeatColor(t, w);
  }

  of(tempC: number): string {
    return this.table[Math.min(160, Math.max(0, Math.round(Number.isFinite(tempC) ? tempC : 0)))];
  }
}
/** Brake glow alpha steps (disc 200..1000 °C) */
const BRAKE_GLOW: string[] = Array.from({ length: 21 }, (_, i) => `rgba(255,${Math.round(120 - i * 4)},40,${(i / 20) * 0.85})`);
const brakeGlow = (c: number) => BRAKE_GLOW[Math.min(20, Math.max(0, Math.round(((c - 200) / 800) * 20)))];

/** What the layer did, for tests and the perf bench */
export interface HudCanvasStats {
  frames: number;
  /** Frames drawn because the runtime had a new tick (the rest were skipped) */
  drawn: number;
}

export class HudCanvasLayer {
  readonly stats: HudCanvasStats = { frames: 0, drawn: 0 };
  layout: HudCanvasLayout;
  private readonly gx = new Float32Array(G_TRAIL);
  private readonly gy = new Float32Array(G_TRAIL);
  private gHead = 0;
  private gCount = 0;
  private lastTick = -1;
  private off: (() => void) | null = null;

  constructor(
    private readonly ctx: Canvas2DLike,
    private readonly runtime: HudCanvasSource,
    readonly width: number,
    readonly height: number,
    layout?: HudCanvasLayout
  ) {
    this.layout = layout ?? defaultHudCanvasLayout(width, height);
  }

  /** Draws on every new tick of the runtime; returns the detach */
  attach(): () => void {
    this.off?.();
    this.off = this.runtime.subscribe(() => this.draw());
    return () => {
      this.off?.();
      this.off = null;
    };
  }

  /** Draws every widget; a call on the tick already drawn does nothing */
  draw(force = false): void {
    this.stats.frames++;
    const raw = this.runtime.raw;
    if (!force && raw.tickSeq === this.lastTick) return;
    this.lastTick = raw.tickSeq;
    this.stats.drawn++;
    const t = this.runtime.getSnapshot();
    this.gx[this.gHead] = t.lateralG;
    this.gy[this.gHead] = t.longitudinalG;
    this.gHead = (this.gHead + 1) % G_TRAIL;
    if (this.gCount < G_TRAIL) this.gCount++;

    const ctx = this.ctx;
    ctx.save();
    if ("direction" in ctx) ctx.direction = "ltr";
    ctx.clearRect(0, 0, this.width, this.height);
    const l = this.layout;
    if (l.leds) this.drawLeds(l.leds);
    if (l.trace) this.drawTrace(l.trace);
    if (l.radar) this.drawRadar(l.radar);
    if (l.tyres) this.drawTyres(l.tyres);
    if (l.gMeter) this.drawGMeter(l.gMeter);
    ctx.restore();
  }

  private panel(r: HudRect): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.fillStyle = COLOR.bg;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = COLOR.frame;
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  }

  /** 1. Shift lights: lit from a third below the shift point up to it; all flash blue at or past the redline */
  private drawLeds(r: HudRect): void {
    const ctx = this.ctx;
    const raw = this.runtime.raw;
    const rpm = this.runtime.getSnapshot().rpm;
    const shift = raw.shiftRpm > 0 ? raw.shiftRpm : raw.redlineRpm * 0.97;
    const start = shift * 0.67;
    const frac = shift > start ? (rpm - start) / (shift - start) : 0;
    const lit = Math.max(0, Math.min(LED_COUNT, Math.ceil(frac * LED_COUNT)));
    const limiter = raw.redlineRpm > 0 && rpm >= raw.redlineRpm;
    const flashOn = !limiter || (raw.tickSeq >> 2) % 2 === 0;
    const gap = r.w * 0.012;
    const d = (r.w - gap * (LED_COUNT - 1)) / LED_COUNT;
    const rad = Math.min(d, r.h) / 2;
    for (let i = 0; i < LED_COUNT; i++) {
      const on = limiter ? flashOn : i < lit;
      ctx.fillStyle = !on ? COLOR.ledOff : limiter ? COLOR.ledBlue : i < LED_COUNT * 0.4 ? COLOR.ledGreen : i < LED_COUNT * 0.8 ? COLOR.ledRed : COLOR.ledBlue;
      ctx.beginPath();
      ctx.arc(r.x + i * (d + gap) + d / 2, r.y + r.h / 2, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** 2. The last 4 s of throttle (green), brake (red) and steering (white, centred) */
  private drawTrace(r: HudRect): void {
    this.panel(r);
    const tr = this.runtime.raw.traces;
    const n = tr.count;
    if (n < 2) return;
    const oldest = n < TRACE_LEN ? 0 : tr.head;
    const step = (r.w - 8) / (TRACE_LEN - 1);
    // The plot's geometry goes to traceLine in fields, not arguments: V8 boxes a double passed to a call it doesn't
    // inline (a heap number a drawn frame)
    this.trStep = step;
    this.trX = r.x + 4 + (TRACE_LEN - n) * step;
    this.trY = r.y + 4;
    this.trH = r.h - 8;
    this.traceLine(tr.throttle, COLOR.throttle, false, n, oldest);
    this.traceLine(tr.brake, COLOR.brake, false, n, oldest);
    this.traceLine(tr.steer, COLOR.steer, true, n, oldest);
  }

  /** The trace plot's left edge (first sample), sample spacing, top and height, set by drawTrace */
  private trX = 0.5;
  private trStep = 0.5;
  private trY = 0.5;
  private trH = 0.5;

  /** One trace, oldest sample on the left: 0..1 from the bottom, or (centred) -1..1 around the middle */
  private traceLine(arr: Float32Array, color: string, centred: boolean, n: number, oldest: number): void {
    const ctx = this.ctx;
    const xStart = this.trX;
    const step = this.trStep;
    const y0 = this.trY;
    const h = this.trH;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const v = arr[(oldest + k) % TRACE_LEN];
      const y = y0 + h * (1 - (centred ? steerMap(v) : clamp01(v)));
      if (k === 0) ctx.moveTo(xStart, y);
      else ctx.lineTo(xStart + k * step, y);
    }
    ctx.stroke();
  }

  /** 3. The radar: the player at the centre, each valid car as a box at its offset and heading */
  private drawRadar(r: HudRect): void {
    this.panel(r);
    const ctx = this.ctx;
    const raw = this.runtime.raw;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const scale = Math.min(r.w, r.h) / 2 / RADAR_RANGE_M;
    // Range rings at 10 m and 20 m
    ctx.strokeStyle = COLOR.frame;
    ctx.lineWidth = 1;
    for (let ring = 10; ring <= 20; ring += 10) {
      ctx.beginPath();
      ctx.arc(cx, cy, ring * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    this.carBox(cx, cy, 0, scale, COLOR.player);
    for (let i = 0; i < RADAR_CONTACTS; i++) {
      const c = raw.radar[i];
      if (!c.valid) continue;
      if (Math.abs(c.relX) > RADAR_RANGE_M || Math.abs(c.relZ) > RADAR_RANGE_M) continue;
      const color = c.blueFlagged ? COLOR.blue : c.lapping ? COLOR.lapping : c.lapped ? COLOR.lapped : c.sameLapAhead ? COLOR.ahead : COLOR.car;
      // Screen: right is +x, ahead is up
      this.carBox(cx + c.relX * scale, cy - c.relZ * scale, c.relYaw, scale, color);
    }
  }

  private carBox(x: number, y: number, yaw: number, scale: number, color: string): void {
    const ctx = this.ctx;
    const hl = (CAR_LEN_M / 2) * scale;
    const hw = (CAR_W_M / 2) * scale;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    // Corners of the car's box, turned by its heading (screen y grows downward)
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + -hw * cs - -hl * sn, y - (-hw * sn + -hl * cs));
    ctx.lineTo(x + hw * cs - -hl * sn, y - (hw * sn + -hl * cs));
    ctx.lineTo(x + hw * cs - hl * sn, y - (hw * sn + hl * cs));
    ctx.lineTo(x + -hw * cs - hl * sn, y - (-hw * sn + hl * cs));
    ctx.closePath();
    ctx.fill();
  }

  private readonly tyreColours = new TyreColours();

  /**
   * 4. Each tyre as three strips (left to right as seen from behind) over its brake disc's glow, coloured against the
   * fitted compound's working window
   */
  private drawTyres(r: HudRect): void {
    this.panel(r);
    const ctx = this.ctx;
    const t = this.runtime.getSnapshot();
    const raw = this.runtime.raw;
    const bands = t.tireBandTempsC;
    const colours = this.tyreColours;
    colours.use(t.tireOptimalTempC);
    const tw = r.w * 0.22;
    const th = r.h * 0.3;
    ctx.font = this.tyreFont(th);
    ctx.textBaseline = "top";
    for (let c = 0; c < 4; c++) {
      const x = r.x + r.w * (c % 2 === 0 ? 0.18 : 0.6);
      const y = r.y + r.h * (c < 2 ? 0.12 : 0.56);
      ctx.fillStyle = brakeGlow(raw.brakeDiscTempC[c]);
      ctx.fillRect(x - tw * 0.15, y - th * 0.08, tw * 1.3, th * 1.16);
      const sw = tw / 3;
      for (let s = 0; s < 3; s++) {
        ctx.fillStyle = colours.of(bands ? bands[c][s] : t.tireTempsC[c]);
        ctx.fillRect(x + s * sw, y, sw - 1, th);
      }
      ctx.fillStyle = COLOR.text;
      ctx.textAlign = c % 2 === 0 ? "right" : "left";
      ctx.fillText(this.tyreLabel(c, t.tireTempsC[c]), c % 2 === 0 ? x - tw * 0.2 : x + tw * 1.2, y + th * 0.4);
    }
  }

  /** Each corner's label and the whole degree it shows: the string is made again only when that degree changes */
  private readonly tyreDeg = new Int32Array(4).fill(NO_VALUE);
  private readonly tyreText = ["", "", "", ""];
  private tyreLabel(c: number, tempC: number): string {
    const deg = Number.isFinite(tempC) ? Math.round(tempC) : NO_VALUE;
    if (deg !== this.tyreDeg[c] || this.tyreText[c] === "") {
      this.tyreDeg[c] = deg;
      this.tyreText[c] = deg === NO_VALUE ? String(tempC) : String(deg);
    }
    return this.tyreText[c];
  }

  /** The G meter's readout and the tenths of a g it shows, likewise */
  private gTenths = NO_VALUE;
  private gText = "";
  private gLabel(g: number): string {
    const tenths = Number.isFinite(g) ? Math.round(g * 10) : NO_VALUE;
    if (tenths !== this.gTenths || this.gText === "") {
      this.gTenths = tenths;
      this.gText = tenths === NO_VALUE ? String(g) : (tenths / 10).toFixed(1);
    }
    return this.gText;
  }

  private fontPx = -1;
  private font = "";
  /** The tyre labels' font, built again only when its size changes */
  private tyreFont(th: number): string {
    const px = Math.max(9, Math.round(th * 0.18));
    if (px !== this.fontPx) {
      this.fontPx = px;
      this.font = `${px}px sans-serif`;
    }
    return this.font;
  }

  /** 5. G meter: the friction circle, the trail of the last second, and the dot now */
  private drawGMeter(r: HudRect): void {
    this.panel(r);
    const ctx = this.ctx;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const rad = Math.min(r.w, r.h) / 2 - 6;
    const scale = rad / G_RANGE;
    ctx.strokeStyle = COLOR.frame;
    ctx.lineWidth = 1;
    for (let g = 1; g <= G_RANGE; g += 2) {
      ctx.beginPath();
      ctx.arc(cx, cy, g * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Lateral to the right, braking (negative longitudinal) up
    const n = this.gCount;
    if (n > 1) {
      ctx.strokeStyle = COLOR.gTrail;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const oldest = n < G_TRAIL ? 0 : this.gHead;
      for (let k = 0; k < n; k++) {
        const j = (oldest + k) % G_TRAIL;
        const x = cx + clampG(this.gx[j]) * scale;
        const y = cy + clampG(this.gy[j]) * scale;
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    const t = this.runtime.getSnapshot();
    ctx.fillStyle = COLOR.gDot;
    ctx.beginPath();
    ctx.arc(cx + clampG(t.lateralG) * scale, cy + clampG(t.longitudinalG) * scale, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = "11px sans-serif";
    ctx.fillStyle = COLOR.dim;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(this.gLabel(Math.hypot(t.lateralG, t.longitudinalG)), r.x + 6, r.y + r.h - 4);
  }
}

/** A cached label's "no number" mark (NaN or infinite reading; a whole degree / tenth never reaches it) */
const NO_VALUE = -2147483648;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const steerMap = (v: number) => 0.5 + 0.5 * (v < -1 ? -1 : v > 1 ? 1 : v);
const clampG = (v: number) => (Number.isFinite(v) ? Math.max(-G_RANGE, Math.min(G_RANGE, v)) : 0);
