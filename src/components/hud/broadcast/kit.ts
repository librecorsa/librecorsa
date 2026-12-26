/**
 * The broadcast graphics' drawing kit on a Canvas 2D context: slanted plates, text that fits its place, and the moves
 * things come and go with. Everything is measured in units of a 1920 × 1080 picture; the painter scales them.
 */
import { tokenColor } from "@/components/ui/token-color";
import { LOGO_SLANT_DEG, WORDMARK } from "@/components/ui/logo/geometry";

export type Ink = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface BroadcastFonts {
  /** Chakra Petch: names, titles, places */
  display: string;
  body: string;
  /** Geist Mono: every number that changes */
  mono: string;
}

export const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const outCubic = (k: number) => 1 - (1 - clamp01(k)) ** 3;
export const outQuint = (k: number) => 1 - (1 - clamp01(k)) ** 5;
export const inOutCubic = (k: number) => {
  const x = clamp01(k);
  return x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2;
};
/** The viewer asked for less motion: graphics are there or not, and nothing slides (set for each picture drawn) */
let still = false;
export const setStill = (on: boolean) => {
  still = on;
};
export const isStill = () => still;
/** How far a graphic is in: up over `rise` s from `delay`, and away over the last `fall` s */
export const reveal = (inS: number, leftS: number, delay = 0, rise = 0.55, fall = 0.4) =>
  still ? (inS >= 0 && leftS > 0 ? 1 : 0) : Math.min(outQuint((inS - delay) / rise), outCubic(leftS / fall));

/** The logo's slant, as the run for a unit of height */
export const SLANT = Math.tan((LOGO_SLANT_DEG * Math.PI) / 180);

/** Dark plates over a picture that may be snow or night */
export const plate = {
  deep: () => tokenColor("void", 0.94),
  base: () => tokenColor("carbon", 0.9),
  soft: () => tokenColor("carbon", 0.8),
  raised: () => tokenColor("titanium", 0.94),
  hair: () => tokenColor("chalk", 0.09),
};

const rgbOf = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return Number.isNaN(n) ? [128, 128, 128] : [n >> 16, (n >> 8) & 255, n & 255];
};
const luma = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map((c) => ((c / 255) ** 2.2));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** A colour with an alpha */
export const fade = (hex: string, alpha: number) => {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};
/** A colour moved towards black (0..1) */
export const shade = (hex: string, k: number) => {
  const [r, g, b] = rgbOf(hex).map((c) => Math.round(c * (1 - k)));
  return `rgb(${r}, ${g}, ${b})`;
};
/** Ink that reads on a colour */
export const inkOn = (hex: string) => (luma(hex) > 0.26 ? tokenColor("void") : tokenColor("chalk"));
/** A car's colour as a mark on a dark plate: a black car's is lifted so that it shows */
export const markOf = (hex: string) => (luma(hex) < 0.02 ? tokenColor("slate") : hex);

export interface TextStyle {
  size: number;
  face?: keyof BroadcastFonts;
  weight?: number;
  italic?: boolean;
  color?: string;
  align?: "left" | "center" | "right";
  /** Shrunk to fit this width, to three quarters of its size, then cut short */
  max?: number;
  /** Between the letters */
  spacing?: number;
}

const widths = new Map<string, number>();
/** A font has arrived: what was measured without it is wrong */
export const forgetWidths = () => widths.clear();
const CAP: Record<keyof BroadcastFonts, number> = { display: 0.35, body: 0.355, mono: 0.355 };

export class Kit {
  /** The picture's size in units: never less than 1920 × 1080 of them on one side */
  W = 1920;
  H = 1080;

  constructor(
    readonly g: Ink,
    readonly fonts: BroadcastFonts
  ) {
    g.textBaseline = "alphabetic";
    g.direction = "ltr";
  }

  /** Numbers and Latin names keep their places in any language; a word in Arabic still runs its own way */
  private font(s: TextStyle, size: number): string {
    const face = s.face ?? "display";
    const italic = s.italic ?? face === "display";
    return `${italic ? "italic " : ""}${s.weight ?? (face === "display" ? 700 : 600)} ${size}px ${this.fonts[face]}`;
  }

  width(text: string, s: TextStyle, size = s.size): number {
    const font = this.font(s, size);
    const key = `${font}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      this.g.font = font;
      w = this.g.measureText(text).width;
      if (widths.size > 4000) widths.clear();
      widths.set(key, w);
    }
    return w + (s.spacing ?? 0) * text.length;
  }

  /** Text with its capitals centred on `cy`; answers how wide it came out */
  text(text: string, x: number, cy: number, s: TextStyle): number {
    if (!text) return 0;
    const { g } = this;
    let size = s.size;
    let shown = text;
    let w = this.width(shown, s, size);
    if (s.max !== undefined && w > s.max) {
      size = Math.max(size * 0.72, (size * s.max) / w);
      w = this.width(shown, s, size);
      // (a text shrunk to fit may measure a hair wider than it worked out)
      while (w > s.max * 1.03 && shown.length > 2) {
        shown = `${shown.replace(/…$/, "").slice(0, -1).trimEnd()}…`;
        w = this.width(shown, s, size);
      }
    }
    g.font = this.font(s, size);
    g.fillStyle = s.color ?? tokenColor("chalk");
    const left = s.align === "right" ? x - w : s.align === "center" ? x - w / 2 : x;
    const y = cy + size * CAP[s.face ?? "display"];
    g.textAlign = "left";
    if (s.spacing) {
      let at = left;
      for (const ch of shown) {
        g.fillText(ch, at, y);
        at += this.width(ch, { ...s, spacing: 0 }, size) + s.spacing;
      }
    } else g.fillText(shown, left, y);
    return w;
  }

  /** Digits that keep their columns: a clock that runs without its numbers dancing */
  digits(text: string, x: number, cy: number, s: TextStyle): number {
    const wide = this.width("0", { ...s, face: "mono" });
    const widthOf = (ch: string) => (/[0-9]/.test(ch) ? wide : ch === "." || ch === ":" ? wide * 0.55 : wide * 0.8);
    let total = 0;
    for (const ch of text) total += widthOf(ch);
    let at = s.align === "right" ? x - total : s.align === "center" ? x - total / 2 : x;
    for (const ch of text) {
      const w = widthOf(ch);
      this.text(ch, at + w / 2, cy, { ...s, face: "mono", align: "center", max: undefined, spacing: 0 });
      at += w;
    }
    return total;
  }

  rect(x: number, y: number, w: number, h: number, fill: string | CanvasGradient): void {
    this.g.fillStyle = fill;
    this.g.fillRect(x, y, w, h);
  }

  /** A plate with leaning ends: `left` and `right` in slants of its height (1: the logo's own lean, 0: upright) */
  slab(x: number, y: number, w: number, h: number, fill: string | CanvasGradient, left = 1, right = 1): void {
    this.path(x, y, w, h, left, right);
    this.g.fillStyle = fill;
    this.g.fill();
  }

  path(x: number, y: number, w: number, h: number, left = 1, right = 1): void {
    const { g } = this;
    const l = h * SLANT * left;
    const r = h * SLANT * right;
    g.beginPath();
    g.moveTo(x + l, y);
    g.lineTo(x + w, y);
    g.lineTo(x + w - r, y + h);
    g.lineTo(x, y + h);
    g.closePath();
  }

  across(x: number, w: number, stops: readonly [number, string][]): CanvasGradient {
    const grad = this.g.createLinearGradient(x, 0, x + w, 0);
    for (const [at, color] of stops) grad.addColorStop(at, color);
    return grad;
  }

  down(y: number, h: number, stops: readonly [number, string][]): CanvasGradient {
    const grad = this.g.createLinearGradient(0, y, 0, y + h);
    for (const [at, color] of stops) grad.addColorStop(at, color);
    return grad;
  }

  /** Draws inside a plate's outline only */
  within(x: number, y: number, w: number, h: number, draw: () => void, left = 0, right = 0): void {
    if (w <= 0 || h <= 0) return;
    this.g.save();
    this.path(x, y, w, h, left, right);
    this.g.clip();
    draw();
    this.g.restore();
  }

  /** Draws at a strength (0..1), multiplied with what is already set */
  at(alpha: number, draw: () => void): void {
    if (alpha <= 0.003) return;
    const { g } = this;
    const was = g.globalAlpha;
    g.globalAlpha = was * Math.min(1, alpha);
    draw();
    g.globalAlpha = was;
  }

  /** Thin leaning stripes across a box, for a colour field that isn't flat */
  stripes(x: number, y: number, w: number, h: number, color: string, gap = 14, thick = 5): void {
    const { g } = this;
    const lean = h * SLANT * 2.4;
    this.within(x, y, w, h, () => {
      g.fillStyle = color;
      for (let at = x - lean; at < x + w; at += gap) {
        g.beginPath();
        g.moveTo(at + lean, y);
        g.lineTo(at + lean + thick, y);
        g.lineTo(at + thick, y + h);
        g.lineTo(at, y + h);
        g.fill();
      }
    });
  }

  /** The chequered flag, two or more rows of squares */
  chequers(x: number, y: number, w: number, h: number, square: number, light = tokenColor("chalk"), dark = tokenColor("void")): void {
    this.within(x, y, w, h, () => {
      this.rect(x, y, w, h, dark);
      this.g.fillStyle = light;
      for (let row = 0; row * square < h; row++) for (let col = row % 2; col * square < w; col += 2) this.g.fillRect(x + col * square, y + row * square, square, square);
    });
  }

  /** An arrow up (won a place) or down */
  arrow(cx: number, cy: number, size: number, up: boolean, color: string): void {
    const { g } = this;
    const s = up ? -1 : 1;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(cx, cy + s * size * 0.55);
    g.lineTo(cx + size * 0.6, cy - s * size * 0.45);
    g.lineTo(cx - size * 0.6, cy - s * size * 0.45);
    g.fill();
  }

  /** A stopwatch, for the fastest lap */
  stopwatch(cx: number, cy: number, r: number, color: string): void {
    const { g } = this;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = r * 0.28;
    g.beginPath();
    g.arc(cx, cy + r * 0.12, r * 0.72, 0, Math.PI * 2);
    g.stroke();
    g.fillRect(cx - r * 0.26, cy - r * 1.08, r * 0.52, r * 0.26);
    g.beginPath();
    g.moveTo(cx, cy + r * 0.12);
    g.lineTo(cx + r * 0.32, cy - r * 0.2);
    g.stroke();
  }

  /** The LibreCorsa wordmark, its capitals `cap` tall and centred on `cy`; answers its width */
  wordmark(x: number, cy: number, cap: number, libre = tokenColor("chalk"), corsa = tokenColor("volt")): number {
    const k = cap / WORDMARK.capHeight;
    if (typeof Path2D !== "undefined") {
      const { g } = this;
      marks ??= [new Path2D(WORDMARK.libre), new Path2D(WORDMARK.corsa)];
      g.save();
      g.translate(x, cy + cap / 2 - WORDMARK.baseline * k);
      g.scale(k, k);
      g.fillStyle = libre;
      g.fill(marks[0]);
      g.fillStyle = corsa;
      g.fill(marks[1]);
      g.restore();
    }
    return WORDMARK.width * k;
  }
}
let marks: [Path2D, Path2D] | null = null;
