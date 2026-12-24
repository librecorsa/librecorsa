/**
 * The DDU 10's lettering: a square, monospaced technical alphabet drawn as strokes, so it needs no font file and stays
 * sharp at any size. The shapes are LibreCorsa's own.
 *
 * Each glyph sits on a 6 x 10 grid (y down, 0 = cap height, 10 = baseline). Paths are separated by ";", points by
 * spaces; "z" closes a path, a leading "!" keeps every corner of it sharp and a trailing "s" keeps one corner sharp.
 */
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const SOURCE: Record<string, string> = {
  "0": "0,0 6,0 6,10 0,10 z",
  "1": "!0.9,1.8 3.2,0 3.2,10;!0.8,10 5.6,10",
  "2": "0,2.2 0,0 6,0 6,4.4 0,10s 6.1,10",
  "3": "0,2 0,0 6,0 6,4.8 2,4.8;2,4.8 6,4.8 6,10 0,10 0,8",
  "4": "!3.8,0 0,7.2 6.2,7.2;4.6,4.4 4.6,10",
  "5": "6,0 0.2,0s 0.2,4.3s 6,4.3 6,10 0,10 0,8",
  "6": "6,1.9 6,0 0,0 0,10 6,10 6,4.4 0,4.4",
  "7": "!0,0 6,0 2.2,10",
  // Waisted, so that a small one is never taken for a 0
  "8": "0.7,0 5.3,0 5.3,4.6 0.7,4.6 z;0,4.6 6,4.6 6,10 0,10 z",
  "9": "0,8.1 0,10 6,10 6,0 0,0 0,5.6 6,5.6",
  A: "!0,10 3,0 6,10;!1.1,6.7 4.9,6.7",
  B: "0,4.7 5.5,4.7 5.5,0 0,0s 0,10s 6,10 6,4.7 5,4.7",
  C: "6,2 6,0 0,0 0,10 6,10 6,8",
  D: "0,0s 6,0 6,10 0,10s z",
  E: "!6,0 0,0 0,10 6,10;0,4.8 5,4.8",
  F: "!6,0 0,0 0,10;0,4.8 5,4.8",
  G: "6,2 6,0 0,0 0,10 6,10 6,5.2s 3.4,5.2",
  H: "!0,0 0,10;!6,0 6,10;0,4.8 6,4.8",
  I: "!3,0 3,10;!1,0 5,0;!1,10 5,10",
  J: "6,0 6,10 0,10 0,7.6",
  K: "!0,0 0,10;!6,0 0,5.8;!2,4.2 6,10",
  L: "!0,0 0,10 6,10",
  M: "!0,10 0,0 3,5 6,0 6,10",
  N: "!0,10 0,0 6,10 6,0",
  O: "0,0 6,0 6,10 0,10 z",
  P: "0,10 0,0s 6,0 6,5.6 0,5.6",
  Q: "0,0 6,0 6,10 0,10 z;!3.8,7.4 6.4,10.8",
  R: "0,10 0,0s 6,0 6,5.6 0,5.6;!3,5.6 6,10",
  S: "6,1.9 6,0 0,0 0,4.8 6,4.8 6,10 0,10 0,8.1",
  T: "!0,0 6,0;!3,0 3,10",
  U: "0,0 0,10 6,10 6,0",
  V: "!0,0 3,10 6,0",
  W: "!0,0 1.2,10 3,4 4.8,10 6,0",
  X: "!0,0 6,10;!6,0 0,10",
  Y: "!0,0 3,5 6,0;!3,5 3,10",
  Z: "!0,0 6,0 0,10 6,10",
  a: "0.4,3.2 6,3.2 6,10;6,6.2 0,6.2 0,10 6,10",
  b: "0,0 0,10 6,10 6,3.2 0,3.2",
  c: "6,3.2 0,3.2 0,10 6,10",
  d: "6,0 6,10 0,10 0,3.2 6,3.2",
  e: "5.8,10 0,10 0,3.2 6,3.2 6,6.6 0,6.6",
  f: "5.4,0 2.4,0 2.4,10;0.4,3.6 5.2,3.6",
  g: "6,10 0,10 0,3.2 6,3.2 6,12.6 0.4,12.6",
  h: "0,0 0,10;0,3.2 6,3.2 6,10",
  i: "1.4,3.2 3.2,3.2s 3.2,10;1,10 5.4,10;3.2,0 3.2,1.3",
  j: "1.4,3.2 4,3.2s 4,12.6 0.6,12.6;4,0 4,1.3",
  k: "!0,0 0,10;!5.4,3.2 0,7.2;!2.2,5.8 5.8,10",
  l: "1.4,0 3.2,0s 3.2,10 5.4,10",
  m: "0,10 0,3.2s 6,3.2 6,10;3,3.2 3,10",
  n: "0,10 0,3.2s 6,3.2 6,10",
  o: "0,3.2 6,3.2 6,10 0,10 z",
  p: "0,12.8 0,3.2s 6,3.2 6,10 0,10",
  q: "6,12.8 6,3.2s 0,3.2 0,10 6,10",
  r: "0.6,10 0.6,3.2s 5.6,3.2 5.6,5",
  s: "5.6,3.2 0,3.2 0,6.5 6,6.5 6,10 0.2,10",
  t: "2.2,0.6 2.2,10 5.6,10;0.4,3.2 5.2,3.2",
  u: "0,3.2 0,10 6,10;6,3.2 6,10.6",
  v: "!0,3.2 3,10 6,3.2",
  w: "!0,3.2 1.3,10 3,5 4.7,10 6,3.2",
  x: "!0,3.2 6,10;!6,3.2 0,10",
  y: "0,3.2 0,10 6,10;6,3.2 6,12.6 0.4,12.6",
  z: "!0.2,3.2 5.8,3.2 0.2,10 5.8,10",
  ".": "1.3,9.1 1.3,10.6",
  ",": "!1.5,8.9 0.9,12",
  ":": "1.3,2.6 1.3,4.1;1.3,7.6 1.3,9.1",
  "'": "1.3,0 1.3,2.6",
  "-": "1,5 5,5",
  "+": "0.4,5 5.6,5;3,2.4 3,7.6",
  "/": "!0.4,10.8 5.6,-0.8",
  _: "0,11 6,11",
  "%": "!0.6,10 5.4,0;0,0 2.4,0 2.4,3 0,3 z;3.6,7 6,7 6,10 3.6,10 z",
  "°": "1.4,0 4.4,0 4.4,3 1.4,3 z",
  "(": "4,-0.6 1.8,-0.6 1.8,10.6 4,10.6",
  ")": "2,-0.6 4.2,-0.6 4.2,10.6 2,10.6",
  "<": "!5,1.4 1,5 5,8.6",
  ">": "!1,1.4 5,5 1,8.6",
  "!": "3,0 3,7;3,8.7 3,10.2",
  "?": "0,2 0,0 6,0 6,4.8 3,4.8 3,7;3,8.7 3,10.2",
  "=": "0.6,3.4 5.4,3.4;0.6,6.8 5.4,6.8",
  "Δ": "!3,0 6,10 0,10 z",
};

interface Path {
  /** x, y, corner radius of each point */
  points: number[];
  closed: boolean;
}

const RADIUS = 1.7;
const ADVANCE = 8.4;
const NARROW = 4.6;
/** Space between two glyphs' boxes, taken off the last one */
const GAP = ADVANCE - 6;
const NARROW_GLYPHS = new Set([".", ",", ":", "'"]);

function compile(source: string): Path[] {
  return source.split(";").map((part) => {
    const allSharp = part.startsWith("!");
    const tokens = (allSharp ? part.slice(1) : part).split(" ");
    const closed = tokens[tokens.length - 1] === "z";
    if (closed) tokens.pop();
    const points: number[] = [];
    for (const token of tokens) {
      const sharp = allSharp || token.endsWith("s");
      const [x, y] = token.replace("s", "").split(",").map(Number);
      points.push(x, y, sharp ? 0 : RADIUS);
    }
    return { points, closed };
  });
}

const GLYPHS = new Map(Object.entries(SOURCE).map(([char, source]) => [char, compile(source)]));

const advanceOf = (char: string): number => (NARROW_GLYPHS.has(char) ? NARROW : ADVANCE);

/** Width of `text` at a cap height of `size` px */
export function strokeTextWidth(text: string, size: number): number {
  let w = 0;
  for (const char of text) w += advanceOf(char);
  return text ? ((w - GAP) * size) / 10 : 0;
}

export interface StrokeTextOptions {
  align?: "left" | "center" | "right";
  /** Stroke width as a share of the cap height */
  weight?: number;
  /** The text is set smaller until it fits */
  maxWidth?: number;
}

function trace(ctx: Ctx2D, path: Path, ox: number, oy: number, s: number): void {
  const p = path.points;
  const n = p.length / 3;
  const X = (i: number) => ox + p[(i % n) * 3] * s;
  const Y = (i: number) => oy + p[(i % n) * 3 + 1] * s;
  if (path.closed) ctx.moveTo((X(n - 1) + X(0)) / 2, (Y(n - 1) + Y(0)) / 2);
  else ctx.moveTo(X(0), Y(0));
  const last = path.closed ? n : n - 1;
  for (let i = path.closed ? 0 : 1; i < last; i++) {
    const r = p[(i % n) * 3 + 2] * s;
    if (r > 0) ctx.arcTo(X(i), Y(i), X(i + 1), Y(i + 1), r);
    else ctx.lineTo(X(i), Y(i));
  }
  if (path.closed) ctx.closePath();
  else ctx.lineTo(X(n - 1), Y(n - 1));
}

/** Draws `text` with its middle at `y`; `size` is the height of the capitals in px. Returns the size it was set at */
export function strokeText(
  ctx: Ctx2D,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  options: StrokeTextOptions = {}
): number {
  let width = strokeTextWidth(text, size);
  if (options.maxWidth && width > options.maxWidth) {
    size *= options.maxWidth / width;
    width = options.maxWidth;
  }
  const s = size / 10;
  let ox = options.align === "center" ? x - width / 2 : options.align === "right" ? x - width : x;
  const oy = y - size / 2;
  ctx.beginPath();
  for (const char of text) {
    const glyph = GLYPHS.get(char) ?? (char === " " ? undefined : GLYPHS.get(char.toUpperCase()) ?? GLYPHS.get("?"));
    if (glyph) for (const path of glyph) trace(ctx, path, ox, oy, s);
    ox += advanceOf(char) * s;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * (options.weight ?? 0.15));
  ctx.lineJoin = "miter";
  ctx.miterLimit = 3;
  ctx.lineCap = "butt";
  ctx.stroke();
  return size;
}

/** Whether `char` can be written as it is; other characters fall back to their capital or to "?" */
export const hasGlyph = (char: string): boolean => GLYPHS.has(char);
