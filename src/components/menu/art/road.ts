import { type Camera, dot, type Face, lens, lerp, norm, pathOf, sub, type V3 } from "./scene";

/**
 * A piece of circuit on flat ground for the drawn pictures: a centreline built from bends, and everything laid along it
 * (asphalt, kerbs, lines, walls) as strips between two distances from the middle, in the camera's true perspective.
 */
export interface Bend {
  length: number;
  /** Metres; positive turns right, 0 is straight */
  radius: number;
}

const STEP = 1.5;

/** A smooth value along the road through its keys [distance, value] */
export const along = (keys: readonly (readonly [number, number])[]) => (s: number) => {
  if (s <= keys[0][0]) return keys[0][1];
  for (let i = 0; i + 1 < keys.length; i++) {
    const [a, va] = keys[i];
    const [b, vb] = keys[i + 1];
    if (s <= b) {
      const t = (s - a) / (b - a);
      return lerp(va, vb, t * t * (3 - 2 * t));
    }
  }
  return keys[keys.length - 1][1];
};
type Along = number | ((s: number) => number);
const at = (v: Along, s: number) => (typeof v === "number" ? v : v(s));

/** The road through the origin heading +z: `before` metres straight behind it, then the bends */
export function road(before: number, bends: readonly Bend[]) {
  const pts: { p: V3; r: V3 }[] = [];
  let heading = 0;
  let x = 0;
  let z = -before;
  const push = () => pts.push({ p: [x, 0, z], r: [Math.cos(heading), 0, -Math.sin(heading)] });
  push();
  for (const { length, radius } of [{ length: before, radius: 0 }, ...bends]) {
    for (let d = 0; d < length - 1e-6; d += STEP) {
      const h = Math.min(STEP, length - d);
      if (radius) heading += h / radius;
      x += Math.sin(heading) * h;
      z += Math.cos(heading) * h;
      push();
    }
  }
  const total = before + bends.reduce((sum, b) => sum + b.length, 0);
  /** A place on the road: `s` metres past the origin, `side` metres right of the middle, `y` up */
  const place = (s: number, side: number, y = 0): V3 => {
    const i = Math.max(0, Math.min(pts.length - 1.001, ((s + before) / total) * (pts.length - 1)));
    const a = pts[Math.floor(i)];
    const b = pts[Math.floor(i) + 1];
    const t = i - Math.floor(i);
    return [lerp(a.p[0], b.p[0], t) + lerp(a.r[0], b.r[0], t) * side, y, lerp(a.p[2], b.p[2], t) + lerp(a.r[2], b.r[2], t) * side];
  };
  return { place, start: -before, end: total - before };
}
export type Road = ReturnType<typeof road>;

/** Draws strips of a road for one camera, as SVG path data */
export function roadPen(r: Road, cam: Camera) {
  const l = lens(cam);
  const f = norm(sub(cam.look, cam.at));
  const ahead = (p: V3) => dot(sub(p, cam.at), f);
  /** A strip from one distance off the middle to another, `y` up at each side */
  const strip = (a: Along, b: Along, s0 = r.start, s1 = r.end, ya: Along = 0, yb: Along = ya): string => {
    const n = Math.max(1, Math.ceil((s1 - s0) / STEP));
    let d = "";
    let run: V3[][] = [];
    const flush = () => {
      if (run.length > 1) d += pathOf(l.polygon([...run.map((q) => q[0]), ...run.map((q) => q[1]).reverse()]));
      run = [];
    };
    for (let i = 0; i <= n; i++) {
      const s = lerp(s0, s1, i / n);
      const pair = [r.place(s, at(a, s), at(ya, s)), r.place(s, at(b, s), at(yb, s))];
      if (ahead(pair[0]) < -6 && ahead(pair[1]) < -6) flush();
      else run.push(pair);
    }
    flush();
    return d;
  };
  /** The same strip in pieces: `on` metres drawn, `off` left out */
  const dashes = (a: Along, b: Along, s0: number, s1: number, on: number, off: number, first = 0): string => {
    let d = "";
    for (let s = s0 + first; s < s1; s += on + off) d += strip(a, b, s, Math.min(s1, s + on));
    return d;
  };
  /** Arrowheads on the road, pointing the way it goes */
  const chevrons = (middle: Along, half: number, s0: number, s1: number, gap: number): string => {
    let d = "";
    for (let s = s0; s < s1; s += gap) {
      const m = at(middle, s);
      const tip = at(middle, s + half * 1.5);
      const p = (ds: number, side: number, c = m) => r.place(s + ds, c + side);
      d += pathOf(l.polygon([p(half * 1.5, 0, tip), p(0, half), p(-half * 0.95, half), p(half * 0.55, 0, tip), p(-half * 0.95, -half), p(0, -half)]));
    }
    return d;
  };
  const ground = (pts: readonly V3[]) => pathOf(l.polygon(pts));
  const horizon = cam.h * (cam.cy ?? 0.5) - ((-f[1] / Math.hypot(f[0], f[2])) * cam.h) / 2 / Math.tan((cam.fov * Math.PI) / 360);
  return { strip, dashes, chevrons, ground, horizon, lens: l };
}

// ---- The SVG around it

export const path = (d: string, fill: string) => (d ? `<path d="${d}" fill="${fill}"/>` : "");
export const svg = (w: number, h: number, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

/** A line of hills or trees along the horizon, always the same for a seed */
export function skyline(w: number, base: number, height: number, seed: number): string {
  const wave = (x: number) =>
    Math.sin(x * 0.0061 + seed) * 0.42 + Math.sin(x * 0.0173 + seed * 2.3) * 0.26 + Math.sin(x * 0.051 + seed * 5.1) * 0.1 + Math.sin(x * 0.173 + seed * 9.7) * 0.05;
  const pts: [number, number][] = [];
  for (let x = -10; x <= w + 10; x += 6) pts.push([x, base - height * (0.55 + wave(x))]);
  return pathOf([...pts, [w + 10, base + 40], [-10, base + 40]]);
}

/** What stands on the road shades it, straight down with the light's lean: the outline of each slice along the car */
export function shadowOf(faces: readonly Face[], pen: ReturnType<typeof roadPen>, heading = 0, slices = 14, lean = 0.3) {
  const c = Math.cos(heading);
  const k = Math.sin(heading);
  const pts = faces.flatMap((f) => f.p);
  const own = pts.map((p) => p[0] * k + p[2] * c);
  const lo = own.reduce((a, b) => Math.min(a, b));
  const step = (own.reduce((a, b) => Math.max(a, b)) - lo) / slices;
  let d = "";
  for (let i = 0; i < slices; i++) {
    const slice = pts.filter((_, j) => own[j] >= lo + i * step - 0.04 && own[j] <= lo + (i + 1) * step + 0.04).map((p): [number, number] => [p[0] + p[1] * lean, p[2] + p[1] * lean * 0.6]);
    d += pen.ground(hull(slice).map(([x, z]): V3 => [x, 0, z]));
  }
  return d;
}

function hull(pts: readonly [number, number][]): [number, number][] {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: readonly [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(s), ...half(s.reverse())];
}
