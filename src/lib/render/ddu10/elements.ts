/**
 * The DDU 10's display elements (operation manual, chapters 9.2 and 9.3): boxes, bars and gauges in the Classic and the
 * Modern style, and the unstyled basic ones. This file only draws; `device.ts` decides what each element shows.
 */
import { strokeText, strokeTextWidth, type Ctx2D } from "./stroke-font";

export type ElementStyle = "classic" | "modern" | "basic";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ElementColors {
  value?: string;
  title?: string;
  /** The box's fill; the Classic and Modern styles shade it to dark at the top */
  box?: string;
  border?: string;
  /** Bars and gauges */
  bar?: string;
}

/** What an element looks like at this moment, conditional formatting and zoom applied */
export interface ElementLook {
  rect: Rect;
  colors: ElementColors;
  text: string;
  /** The channel's number for bars and gauges; null draws them empty */
  value: number | null;
}

export interface BoxSpec {
  kind: "box";
  style: ElementStyle;
  title?: string;
  /** Cap height of the value, px */
  size: number;
  titleSize?: number;
  align?: "left" | "center" | "right";
  unit?: string;
}

/** A value or a fixed text with nothing around it */
export interface TextSpec {
  kind: "text";
  size: number;
  align?: "left" | "center" | "right";
  weight?: number;
}

export interface BarSpec {
  kind: "bar";
  style: "classic" | "modern";
  direction: "horizontal" | "vertical";
  title?: string;
  min: number;
  max: number;
  /** Steps of the scale; 0 leaves the scale out */
  step: number;
}

export interface GaugeSpec {
  kind: "gauge";
  style: "classic" | "modern";
  size: "large" | "small";
  min: number;
  max: number;
  step: number;
  /** Scale numbers are the value divided by this */
  scale?: number;
  /** Cap height of the number in the middle (Modern only); 0 leaves it out */
  textSize: number;
  /** From here to the end the scale is red */
  redFrom?: number;
}

/** Stands in for the manual's Image element: a picture painted once per frame, under or over other elements */
export interface ImageSpec {
  kind: "image";
  paint: (ctx: Ctx2D, rect: Rect) => void;
}

export type ElementSpec = BoxSpec | TextSpec | BarSpec | GaugeSpec | ImageSpec;

export const COLORS = {
  white: "#f4f8fa",
  dim: "#8fa3b0",
  black: "#05070a",
  classicBox: "#0a72b8",
  modernBox: "#065a80",
  bar: "#12a8f5",
  lime: "#d2f03c",
  cream: "#fbf6d8",
  mint: "#35d6a4",
  green: "#34c759",
  yellow: "#f5dc00",
  orange: "#ff8a1f",
  red: "#ff2d2d",
  blue: "#2f6bff",
  sky: "#5aa9ff",
  purple: "#c04dff",
} as const;

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

const mixes = new Map<string, string>();

/** `a` moved `k` of the way to `b` (both #rrggbb) */
export function mix(a: string, b: string, k: number): string {
  const key = a + b + k;
  let out = mixes.get(key);
  if (!out) {
    const [p, q] = [channels(a), channels(b)];
    out = `rgb(${p.map((v, i) => Math.round(v + (q[i] - v) * k)).join(",")})`;
    mixes.set(key, out);
  }
  return out;
}

/** Black or white, whichever reads better on `hex` */
export function inkOn(hex: string): string {
  const [r, g, b] = channels(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? COLORS.black : COLORS.white;
}

function rounded(ctx: Ctx2D, r: Rect, radius: number): void {
  ctx.beginPath();
  ctx.moveTo(r.x + radius, r.y);
  ctx.arcTo(r.x + r.w, r.y, r.x + r.w, r.y + r.h, radius);
  ctx.arcTo(r.x + r.w, r.y + r.h, r.x, r.y + r.h, radius);
  ctx.arcTo(r.x, r.y + r.h, r.x, r.y, radius);
  ctx.arcTo(r.x, r.y, r.x + r.w, r.y, radius);
  ctx.closePath();
}

/** The Modern style's outline: the top-left and bottom-right corners cut off */
function cut(ctx: Ctx2D, r: Rect, c: number): void {
  ctx.beginPath();
  ctx.moveTo(r.x + c, r.y);
  ctx.lineTo(r.x + r.w, r.y);
  ctx.lineTo(r.x + r.w, r.y + r.h - c);
  ctx.lineTo(r.x + r.w - c, r.y + r.h);
  ctx.lineTo(r.x, r.y + r.h);
  ctx.lineTo(r.x, r.y + c);
  ctx.closePath();
}

/** A box's background; returns the height its title takes at the top */
export function drawBoxShape(ctx: Ctx2D, style: ElementStyle, r: Rect, colors: ElementColors, titleSize: number): number {
  const titleH = titleSize ? titleSize * 2 : 0;
  if (style === "basic") {
    if (colors.box) {
      ctx.fillStyle = colors.box;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    const line = colors.border ?? (colors.box ? undefined : "#5c6b76");
    if (line) {
      ctx.strokeStyle = line;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(r.x + 0.75, r.y + 0.75, r.w - 1.5, r.h - 1.5);
      if (titleH && !colors.box) {
        ctx.beginPath();
        ctx.moveTo(r.x, r.y + titleH);
        ctx.lineTo(r.x + r.w, r.y + titleH);
        ctx.stroke();
      }
    }
    return titleH;
  }
  const modern = style === "modern";
  const box = colors.box ?? (modern ? COLORS.modernBox : COLORS.classicBox);
  const fill = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
  fill.addColorStop(0, mix(box, "#04080c", modern ? 0.86 : 0.9));
  fill.addColorStop(modern ? 0.75 : 0.85, box);
  fill.addColorStop(1, box);
  ctx.fillStyle = fill;
  ctx.strokeStyle = colors.border ?? mix(box, "#58c4ff", 0.45);
  ctx.lineWidth = 1.5;
  const inner = { x: r.x + 0.75, y: r.y + 0.75, w: r.w - 1.5, h: r.h - 1.5 };
  if (modern) cut(ctx, inner, Math.min(10, r.h * 0.12));
  else rounded(ctx, inner, 4);
  ctx.fill();
  ctx.stroke();
  if (titleH && modern) {
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(r.x + 5, r.y + 4, r.w - 10, titleH - 4);
  } else if (titleH) {
    const line = ctx.createLinearGradient(r.x, 0, r.x + r.w, 0);
    line.addColorStop(0.05, "rgba(40,150,230,0)");
    line.addColorStop(0.5, "rgba(70,180,255,0.9)");
    line.addColorStop(0.95, "rgba(40,150,230,0)");
    ctx.fillStyle = line;
    ctx.fillRect(r.x, r.y + titleH, r.w, 1.5);
  }
  return titleH;
}

/** Clear space at a box's sides, less in the narrow ones */
const padOf = (r: Rect): number => Math.min(14, r.w * 0.07);

function drawBox(ctx: Ctx2D, spec: BoxSpec, look: ElementLook): void {
  const { rect: r, colors } = look;
  const titleSize = spec.title ? (spec.titleSize ?? 11) : 0;
  const pad = padOf(r);
  const titleH = drawBoxShape(ctx, spec.style, r, colors, titleSize);
  const ink = spec.style === "basic" && colors.box ? inkOn(colors.box) : COLORS.white;
  if (spec.title) {
    const titleInk = colors.title ?? (colors.box ? ink : COLORS.dim);
    strokeText(ctx, spec.title, r.x + r.w / 2, r.y + titleH / 2 + 1, titleSize, titleInk, { align: "center", maxWidth: r.w - pad });
  }
  const align = spec.align ?? "right";
  const y = r.y + titleH + (r.h - titleH) / 2;
  let right = r.x + r.w - pad;
  if (spec.unit) {
    const unitSize = Math.max(9, spec.size * 0.4);
    strokeText(ctx, spec.unit, right, y + spec.size / 2 - unitSize / 2, unitSize, colors.title ?? COLORS.dim, { align: "right" });
    right -= strokeTextWidth(spec.unit, unitSize) + unitSize * 0.7;
  }
  const x = align === "center" ? (r.x + pad + right) / 2 : align === "left" ? r.x + pad : right;
  strokeText(ctx, look.text, x, y, spec.size, colors.value ?? ink, { align, maxWidth: right - r.x - pad });
}

function drawText(ctx: Ctx2D, spec: TextSpec, look: ElementLook): void {
  const { rect: r, colors } = look;
  if (colors.box) {
    ctx.fillStyle = colors.box;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  const align = spec.align ?? "right";
  const x = align === "center" ? r.x + r.w / 2 : align === "left" ? r.x : r.x + r.w;
  const ink = colors.value ?? (colors.box ? inkOn(colors.box) : COLORS.white);
  strokeText(ctx, look.text, x, r.y + r.h / 2, spec.size, ink, { align, weight: spec.weight, maxWidth: r.w });
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Decimals the scale's numbers need */
const scaleText = (v: number): string => (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1));

function drawBar(ctx: Ctx2D, spec: BarSpec, look: ElementLook): void {
  const { rect: r, colors } = look;
  const vertical = spec.direction === "vertical";
  const bar = colors.bar ?? COLORS.bar;
  ctx.save();
  // A vertical bar is the horizontal one stood on its end, its lettering turned with it
  if (vertical) {
    ctx.translate(r.x, r.y + r.h);
    ctx.rotate(-Math.PI / 2);
  } else ctx.translate(r.x, r.y);
  const w = vertical ? r.h : r.w;
  const h = vertical ? r.w : r.h;
  const titleH = spec.title ? 18 : 0;
  const scaleH = spec.step ? 24 : 0;
  const pad = spec.step ? 14 : 4;
  if (spec.title) strokeText(ctx, spec.title, w / 2, 8, 11, colors.title ?? COLORS.dim, { align: "center", maxWidth: w });
  const [x0, x1] = [pad, w - pad];
  const [y0, y1] = [titleH + scaleH + 4, h - 4];
  if (spec.step) {
    ctx.fillStyle = COLORS.white;
    for (let v = spec.min; v <= spec.max + 1e-6; v += spec.step) {
      const x = x0 + ((v - spec.min) / (spec.max - spec.min)) * (x1 - x0);
      ctx.fillRect(x - 0.75, titleH + scaleH - 8, 1.5, 8);
      strokeText(ctx, scaleText(v), x, titleH + 7, 10, COLORS.white, { align: "center" });
    }
  }
  const frame = ctx.createLinearGradient(x0, 0, x1, 0);
  const edge = spec.style === "modern" ? "rgba(30,140,230,0)" : COLORS.white;
  frame.addColorStop(0, edge);
  frame.addColorStop(0.15, spec.style === "modern" ? "#1e8ce6" : COLORS.white);
  frame.addColorStop(0.85, spec.style === "modern" ? "#1e8ce6" : COLORS.white);
  frame.addColorStop(1, edge);
  ctx.fillStyle = frame;
  ctx.fillRect(x0, y0 - 4, x1 - x0, 1.5);
  ctx.fillRect(x0, y1 + 2.5, x1 - x0, 1.5);

  const count = Math.max(10, Math.round((x1 - x0) / 12));
  const pitch = (x1 - x0) / count;
  const at = look.value === null ? -1 : Math.min(count - 1, Math.floor(clamp01((look.value - spec.min) / (spec.max - spec.min)) * count));
  const lit = ctx.createLinearGradient(0, y0, 0, y1);
  lit.addColorStop(0, mix(bar, "#003a80", 0.35));
  lit.addColorStop(1, bar);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = i < at ? lit : i === at ? mix(bar, "#ffffff", 0.72) : "#0b1d29";
    ctx.fillRect(x0 + i * pitch, y0, pitch * 0.72, y1 - y0);
  }
  ctx.restore();
}

/** The gauges' sweep: from 30° left of straight down, clockwise, to 30° right of it */
const SWEEP_START = Math.PI * (0.5 + 1 / 6);
const SWEEP = Math.PI * (2 - 1 / 3);

function drawGauge(ctx: Ctx2D, spec: GaugeSpec, look: ElementLook): void {
  const { rect: r, colors } = look;
  const large = spec.size === "large";
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R = Math.min(r.w, r.h) / 2;
  const bar = colors.bar ?? COLORS.bar;
  const angle = (v: number) => SWEEP_START + clamp01((v - spec.min) / (spec.max - spec.min)) * SWEEP;
  const now = angle(look.value ?? spec.min);
  const ring = (radius: number, width: number, from: number, to: number, color: string | CanvasGradient) => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, from, to);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.lineCap = "butt";
    ctx.stroke();
  };
  const spoke = (a: number, from: number, to: number, width: number, color: string | CanvasGradient) => {
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * from, cy + Math.sin(a) * from);
    ctx.lineTo(cx + Math.cos(a) * to, cy + Math.sin(a) * to);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };

  if (spec.style === "classic") {
    const chrome = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    for (const [k, c] of [[0, "#30343a"], [0.25, "#e8ecef"], [0.5, "#5a6066"], [0.75, "#eef1f3"], [1, "#2a2d31"]] as const) chrome.addColorStop(k, c);
    ring(R * 0.98, R * 0.04, 0, Math.PI * 2, chrome);
    const dial = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.9);
    dial.addColorStop(0, "#004e70");
    dial.addColorStop(0.45, "#004e70");
    dial.addColorStop(1, "#02080c");
    ctx.fillStyle = dial;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ring(R * 0.92, R * 0.05, 0, Math.PI * 2, "#1a1c1f");
    if (spec.redFrom !== undefined) ring(R * 0.88, R * 0.04, angle(spec.redFrom), angle(spec.max), COLORS.red);
  } else {
    ring(R * (large ? 0.72 : 0.86), R * (large ? 0.26 : 0.28), SWEEP_START, SWEEP_START + SWEEP, "#121416");
    const outer = R * (large ? 0.785 : 0.93);
    const band = R * (large ? 0.13 : 0.14);
    ring(outer, band, SWEEP_START, now, bar);
    ring(outer - band, band, SWEEP_START, now, mix(bar, "#003a80", 0.3));
    if (large) ring(R * 0.865, 1.5, SWEEP_START, now, COLORS.white);
    if (large && spec.redFrom !== undefined) ring(R * 0.865, 3, angle(spec.redFrom), angle(spec.max), COLORS.red);
  }

  const inside = spec.style === "classic";
  if (spec.step && (large || inside)) {
    for (let v = spec.min, k = 0; v <= spec.max + 1e-6; v += spec.step / 2, k++) {
      const a = angle(v);
      const major = k % 2 === 0;
      const red = spec.redFrom !== undefined && v >= spec.redFrom;
      const color = red ? COLORS.red : COLORS.white;
      if (inside) spoke(a, R * (major ? 0.86 : 0.9), R * 0.95, major ? 2.5 : 1.5, color);
      else spoke(a, R * 0.88, R * (major ? 0.93 : 0.905), major ? 2 : 1.5, color);
      if (!major || !large) continue;
      const at = R * (inside ? 0.76 : 0.975);
      strokeText(ctx, scaleText(v / (spec.scale ?? 1)), cx + Math.cos(a) * at, cy + Math.sin(a) * at, Math.max(9, R * 0.065), color, { align: "center" });
    }
  }

  if (inside) {
    // A tapered red needle
    const [c, s] = [Math.cos(now), Math.sin(now)];
    const root = large ? R * 0.45 : -R * 0.18;
    ctx.fillStyle = COLORS.red;
    ctx.beginPath();
    ctx.moveTo(cx + c * root - s * R * 0.022, cy + s * root + c * R * 0.022);
    ctx.lineTo(cx + c * R * 0.86, cy + s * R * 0.86);
    ctx.lineTo(cx + c * root + s * R * 0.022, cy + s * root - c * R * 0.022);
    ctx.fill();
    if (large) {
      ctx.fillStyle = "#00435f";
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const [from, to] = [R * 0.42, R * (large ? 0.865 : 1)];
    const fade = ctx.createRadialGradient(cx, cy, from, cx, cy, to);
    fade.addColorStop(0, "rgba(255,255,255,0)");
    fade.addColorStop(0.6, "rgba(255,255,255,0.9)");
    fade.addColorStop(1, "#ffffff");
    spoke(now, from, to, large ? 3.5 : 2, fade);
  }
  if (spec.textSize) strokeText(ctx, look.text, cx, cy, spec.textSize, colors.value ?? COLORS.white, { align: "center", maxWidth: R });
}

export function drawElement(ctx: Ctx2D, spec: ElementSpec, look: ElementLook): void {
  switch (spec.kind) {
    case "box":
      return drawBox(ctx, spec, look);
    case "text":
      return drawText(ctx, spec, look);
    case "bar":
      return drawBar(ctx, spec, look);
    case "gauge":
      return drawGauge(ctx, spec, look);
    case "image":
      return spec.paint(ctx, look.rect);
  }
}

export type AlarmIcon = "warning" | "oil" | "water" | "fuel" | "battery" | "tyre" | "brake";

/** An alarm's icon, drawn in a square of `size` round (x, y) */
export function drawAlarmIcon(ctx: Ctx2D, icon: AlarmIcon, x: number, y: number, size: number, color: string): void {
  const u = size / 20;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(u, u);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const line = (...p: number[]) => {
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.stroke();
  };
  const dot = (px: number, py: number, r: number) => {
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  };
  switch (icon) {
    case "warning":
      line(0, -8.5, 9, 7.5, -9, 7.5, 0, -8.5, 9, 7.5);
      line(0, -3, 0, 2.4);
      dot(0, 5, 1.1);
      break;
    case "oil":
      line(-8.5, -2.5, -5, -0.5, -5, 5.5, 4, 5.5, 8.5, -1.5, 3.5, 0, 1, -2, -5, -2);
      line(-1.5, -2.2, -1.5, -5, -3.5, -5, 0.5, -5);
      dot(8.2, 3.6, 1.3);
      break;
    case "water":
      line(0, 2, 0, -8);
      line(0, -8, 3.4, -8);
      line(0, -4.8, 3.4, -4.8);
      line(0, -1.6, 3.4, -1.6);
      dot(0, 3, 2.4);
      line(-9, 7.4, -6, 6, -3, 7.4, 0, 6, 3, 7.4, 6, 6, 9, 7.4);
      break;
    case "fuel":
      line(-7, 8, -7, -8, 2, -8, 2, 8, -7, 8);
      line(-4.6, -5, -0.4, -5, -0.4, -1.4, -4.6, -1.4, -4.6, -5);
      line(2, 0, 5, 0, 5, 5.5, 7.6, 5.5, 7.6, -3, 5, -5.8);
      break;
    case "battery":
      line(-8.5, -4.5, 8.5, -4.5, 8.5, 6.5, -8.5, 6.5, -8.5, -4.5);
      line(-5.5, -4.8, -5.5, -7);
      line(5.5, -4.8, 5.5, -7);
      line(-6, 1, -2.4, 1);
      line(2.4, 1, 6, 1);
      line(4.2, -0.8, 4.2, 2.8);
      break;
    case "tyre":
      line(-6, -8, -8, -2, -6.5, 5, 6.5, 5, 8, -2, 6, -8);
      for (const tx of [-5, -1.7, 1.7, 5]) line(tx, 5.4, tx, 8);
      line(0, -6, 0, -0.6);
      dot(0, 2.2, 1.1);
      break;
    case "brake":
      ctx.beginPath();
      ctx.arc(0, 0, 5.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 8.6, 2.4, 3.9);
      ctx.moveTo(8.6 * Math.cos(-0.75), 8.6 * Math.sin(-0.75));
      ctx.arc(0, 0, 8.6, -0.75, 0.75);
      ctx.stroke();
      line(0, -2.6, 0, 0.6);
      dot(0, 2.6, 1);
      break;
  }
  ctx.restore();
}
