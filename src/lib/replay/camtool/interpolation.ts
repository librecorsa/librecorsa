/**
 * Keyframe interpolation: a cubic Bézier through the keyframes (positions, rotations), a sine ease between them (field of
 * view, shake, aim strengths) and straight lines (recorded track paths). Ported from CamTool 3's core/interpolation.lua
 * (GPL v3, see types.ts), itself checked against CamTool 2's own module; scripts/verify/verify-camtool.ts checks this
 * file against the numbers CamTool 3 gives.
 */

/** The first root of ax² + bx + c in [0, 1], else null */
function solveQuadratic(a: number, b: number, c: number): number | null {
  if (a === 0) {
    // With no equation left CamTool 2 hands back the constant, which is no curve parameter; kept, as CamTool 3 does
    if (b === 0) return c;
    return -c / b;
  }
  // A negative discriminant makes this NaN, and every comparison below false
  const root = Math.pow(b * b - 4 * a * c, 0.5);
  let result = (-b + root) / (2 * a);
  if (result >= 0 && result <= 1) return result;
  result = (-b - root) / (2 * a);
  if (result >= 0 && result <= 1) return result;
  return null;
}

const signedCubicRoot = (f: number) => (f < 0 ? -Math.pow(-f, 1 / 3) : Math.pow(f, 1 / 3));

/** The first root of ax³ + bx² + cx + d in [0, 1], else null */
export function solveCubic(a: number, b: number, c: number, d: number): number | null {
  if (a === 0) return solveQuadratic(b, c, d);
  if (d === 0) return 0;

  b /= a;
  c /= a;
  d /= a;
  const q = (3 * c - b * b) / 9;
  const r = (-27 * d + b * (9 * c - 2 * (b * b))) / 54;
  const disc = q * q * q + r * r;
  const term1 = b / 3;

  if (disc > 0) {
    const s = signedCubicRoot(r + Math.pow(disc, 0.5));
    const t = signedCubicRoot(r - Math.pow(disc, 0.5));
    const result = -term1 + s + t;
    if (result >= 0 && result <= 1) return result;
  } else if (disc === 0) {
    const r13 = signedCubicRoot(r);
    let result = -term1 + 2 * r13;
    // CamTool 2 raises an error on this root and leaves the parameter unset for the frame. CamTool 3 keeps that in both
    // of its modes, and so does this, so a camera file plays the same here
    if (result >= 0 && result <= 1) return null;
    result = -(r13 + term1);
    if (result >= 0 && result <= 1) return result;
  } else {
    const nq = -q;
    const dum1 = Math.acos(r / Math.pow(nq * nq * nq, 0.5));
    const r13 = 2 * Math.pow(nq, 0.5);
    let result = -term1 + r13 * Math.cos(dum1 / 3);
    if (result >= 0 && result <= 1) return result;
    result = -term1 + r13 * Math.cos((dum1 + 2 * Math.PI) / 3);
    if (result >= 0 && result <= 1) return result;
    result = -term1 + r13 * Math.cos((dum1 + 4 * Math.PI) / 3);
    if (result >= 0 && result <= 1) return result;
  }
  return null;
}

/** A cubic Bézier segment (knot, control, control, knot) at `time`; null when the solver cannot place it on the curve */
function bezierAt(time: number, x0: number, x1: number, x2: number, x3: number, y0: number, y1: number, y2: number, y3: number): number | null {
  let t: number | null;
  if (time === x0) t = 0;
  else if (time === x3) t = 1;
  else {
    t = solveCubic(-x0 + 3 * x1 - 3 * x2 + x3, 3 * x0 - 6 * x1 + 3 * x2, -3 * x0 + 3 * x1, x0 - time);
    if (t === null) return null;
  }
  const u = 1 - t;
  return u * u * u * y0 + 3 * t * (u * u) * y1 + 3 * (t * t) * u * y2 + t * t * t * y3;
}

interface Point {
  x: number;
  y: number;
}
interface Segment {
  cp1: Point;
  cp2: Point;
}

/**
 * Control points that join consecutive Bézier segments smoothly: a tridiagonal system, solved with the Thomas algorithm.
 * The first control point takes the first knot's y and the last one the last knot's, so the curve leaves and arrives flat
 */
function controlPoints(p: readonly Point[]): Segment[] {
  const count = p.length - 1;
  if (count === 1) {
    const x = (2 * p[0].x + p[1].x) / 3;
    const y = (2 * p[0].y + p[1].y) / 3;
    return [{ cp1: { x, y }, cp2: { x: 2 * x - p[0].x, y: 2 * y - p[0].y } }];
  }

  const a: number[] = [];
  const b: number[] = [];
  const c: number[] = [];
  const rhs: Point[] = [];
  for (let i = 0; i < count; i++) {
    const p0 = p[i];
    const p3 = p[i + 1];
    if (i === 0) {
      a.push(0);
      b.push(2);
      c.push(1);
      rhs.push({ x: p0.x + 2 * p3.x, y: p0.y + 2 * p3.y });
    } else if (i === count - 1) {
      a.push(2);
      b.push(7);
      c.push(0);
      rhs.push({ x: 8 * p0.x + p3.x, y: 8 * p0.y + p3.y });
    } else {
      a.push(1);
      b.push(4);
      c.push(1);
      rhs.push({ x: 4 * p0.x + 2 * p3.x, y: 4 * p0.y + 2 * p3.y });
    }
  }
  for (let i = 1; i < count; i++) {
    const m = a[i] / b[i - 1];
    b[i] -= m * c[i - 1];
    rhs[i].x -= m * rhs[i - 1].x;
    rhs[i].y -= m * rhs[i - 1].y;
  }

  const first: Point[] = new Array(count);
  first[count - 1] = { x: rhs[count - 1].x / b[count - 1], y: rhs[count - 1].y / b[count - 1] };
  for (let i = count - 2; i >= 0; i--) {
    const next = first[i + 1];
    first[i] = { x: (rhs[i].x - c[i] * next.x) / b[i], y: i === 0 ? p[0].y : (rhs[i].y - c[i] * next.y) / b[i] };
  }

  return first.map((cp1, i) => {
    const p3 = p[i + 1];
    const cp2 = i === count - 1 ? { x: (p3.x + cp1.x) / 2, y: p[count].y } : { x: 2 * p3.x - first[i + 1].x, y: 2 * p3.y - first[i + 1].y };
    return { cp1, cp2 };
  });
}

/** The pairs that have both a position and a value, in the order they are stored (not sorted, not deduplicated) */
function points(x: readonly (number | null | undefined)[], y: readonly (number | null | undefined)[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < y.length; i++) {
    const px = x[i];
    const py = y[i];
    if (px != null && py != null) out.push({ x: px, y: py });
  }
  return out;
}

/** Sine easing between keyframes: comes to rest at each one */
export function interpolateSin(time: number, x: readonly (number | null | undefined)[], y: readonly (number | null | undefined)[]): number | null {
  const p = points(x, y);
  if (p.length === 0) return null;
  if (p.length === 1) return p[0].y;
  const last = p[p.length - 1];
  if (time >= last.x) return last.y;

  let active = -1;
  for (let i = 0; i < p.length; i++) if (time > p[i].x) active = i;
  if (active < 0) return p[0].y;

  const from = p[active];
  const to = p[active + 1];
  const tx = to.x - from.x;
  // Two keyframes at the same place: straight to the later value
  let ratio = tx !== 0 ? Math.sin(((time - from.x) / tx) * Math.PI - Math.PI / 2) * 0.5 + 0.5 : 1;
  if (ratio > 1) ratio = 1;
  else if (ratio < 0) ratio = 0;
  return from.y * (1 - ratio) + to.y * ratio;
}

/**
 * Cubic Bézier through the keyframes: what carries the position and the rotation. The first and last segments get a sine
 * ramp towards the end knot's value on top, which eases a camera out of its first keyframe and into its last
 */
export function interpolateBezier(time: number, x: readonly (number | null | undefined)[], y: readonly (number | null | undefined)[]): number | null {
  const p = points(x, y);
  if (p.length === 0) return null;
  if (p.length === 1) return p[0].y;
  const n = p.length;
  const last = p[n - 1];
  if (time >= last.x) return last.y;

  let active = -1;
  for (let i = 0; i < n - 1; i++) if (time > p[i].x) active = i;
  if (active < 0) return p[0].y;

  const { cp1, cp2 } = controlPoints(p)[active];
  const from = p[active];
  const to = p[active + 1];
  const at = () => bezierAt(time, from.x, cp1.x, cp2.x, to.x, from.y, cp1.y, cp2.y, to.y);
  // With only two keyframes the curve is both the first and the last segment: the ramps run twice as fast to fit
  const multiplier = n === 2 ? 2 : 1;

  if (active === 0) {
    const along = (time - p[0].x) / (p[1].x - p[0].x);
    if (along < 1 / multiplier) {
      const smooth = Math.sin((Math.min(along * multiplier, 1) * 90 * Math.PI) / 180);
      const value = at();
      return value === null ? null : value * smooth + p[0].y * (1 - smooth);
    }
  }
  if (active === n - 2) {
    const duration = last.x - p[n - 2].x;
    const along = 1 - Math.max((time - p[n - 2].x - duration / 2) / duration, 0) * multiplier;
    const smooth = Math.sin((along * 90 * Math.PI) / 180);
    const value = at();
    return value === null ? null : value * smooth + last.y * (1 - smooth);
  }
  return at();
}

/**
 * Straight lines between samples: the recorded track and pit paths. `cyclic` joins the ends through a wrap of length 1,
 * which is how a lap closes
 */
export function interpolateLinear(time: number, x: readonly number[], y: readonly number[], cyclic = false): number | null {
  const n = y.length;
  if (n === 0) return null;
  if (n === 1) return y[0];
  const last = n - 1;

  if (x[0] >= time) {
    if (!cyclic) return y[0];
    const tx = x[0] - x[last] + 1;
    const ratio = tx !== 0 ? (time - x[last] + 1) / tx : 1;
    return y[last] * (1 - ratio) + y[0] * ratio;
  }
  if (x[last] <= time) {
    if (!cyclic) return y[last];
    const tx = x[0] + 1 - x[last];
    const ratio = tx !== 0 ? (time - x[last]) / tx : 1;
    return y[last] * (1 - ratio) + y[0] * ratio;
  }

  let index = -1;
  for (let i = 0; i < n; i++) {
    if (x[i] >= time) {
      index = i - 1;
      break;
    }
  }
  if (index < 0) return y[0];
  const tx = x[index + 1] - x[index];
  const ratio = tx !== 0 ? (time - x[index]) / tx : 1;
  return y[index] * (1 - ratio) + y[index + 1] * ratio;
}
