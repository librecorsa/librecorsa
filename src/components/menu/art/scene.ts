import { tokenColor, type ColorToken } from "@/components/ui/token-color";

/**
 * A very small 3D drawing kit for the menu's drawn pictures: solids made of flat faces, one camera, one light, and SVG
 * paths out. Everything is worked out once per picture (they never move), so it costs nothing after the first draw.
 *
 * Metres, x to the right, y up, z ahead.
 */
export type V3 = readonly [number, number, number];

export interface Camera {
  at: V3;
  look: V3;
  /** Height of the view in degrees */
  fov: number;
  /** Lean to the right, degrees */
  roll?: number;
  /** The picture's own size, and where the view's middle stands in it (0.5, 0.5: the centre) */
  w: number;
  h: number;
  cy?: number;
}

/** One of the menu's colours, or two tones mixed (the share of the first) */
export type Tone = ColorToken | readonly [Tone, Tone, number];

const rgb = (token: ColorToken): V3 => {
  const n = Number.parseInt(tokenColor(token).slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const rgbOf = (tone: Tone): V3 => (typeof tone === "string" ? rgb(tone) : blend(rgbOf(tone[1]), rgbOf(tone[0]), tone[2]));
const blend = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const css = (v: V3) => `#${v.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, "0")).join("")}`;
/** A tone as a colour, read where it is drawn (the colours follow the colour-vision palette) */
export const tone = (t: Tone) => css(rgbOf(t));

/** A surface's colour in the dark and fully lit; `flat` is always the lit one (a stripe, a lamp) */
export interface Ink {
  dark: Tone;
  light: Tone;
  flat?: boolean;
}

export interface Face {
  p: V3[];
  ink: Ink;
  /** Seen from both sides (a plate, a tube's end) */
  two?: boolean;
  /** Drawn as if this much nearer (metres), for a detail lying on a surface */
  bias?: number;
}

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): V3 => mul(a, 1 / (Math.hypot(...a) || 1));
const middle = (p: readonly V3[]): V3 => mul(p.reduce<V3>(add, [0, 0, 0]), 1 / p.length);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const NEAR = 0.08;

/** World to picture; null when all of it is behind the camera */
export function lens(cam: Camera) {
  const f = norm(sub(cam.look, cam.at));
  const r0 = norm(cross([0, 1, 0], f));
  const u0 = cross(f, r0);
  const a = ((cam.roll ?? 0) * Math.PI) / 180;
  const r = add(mul(r0, Math.cos(a)), mul(u0, -Math.sin(a)));
  const u = add(mul(r0, Math.sin(a)), mul(u0, Math.cos(a)));
  const k = cam.h / 2 / Math.tan((cam.fov * Math.PI) / 360);
  const view = (p: V3): V3 => {
    const d = sub(p, cam.at);
    return [dot(d, r), dot(d, u), dot(d, f)];
  };
  const flat = (v: V3): [number, number] => [cam.w / 2 + (v[0] / v[2]) * k, cam.h * (cam.cy ?? 0.5) - (v[1] / v[2]) * k];
  /** A polygon cut at the camera's near plane, in the picture */
  const polygon = (pts: readonly V3[]): [number, number][] => {
    const v = pts.map(view);
    const out: V3[] = [];
    v.forEach((p, i) => {
      const q = v[(i + 1) % v.length];
      if (p[2] >= NEAR) out.push(p);
      if (p[2] >= NEAR !== q[2] >= NEAR) {
        const t = (NEAR - p[2]) / (q[2] - p[2]);
        out.push([lerp(p[0], q[0], t), lerp(p[1], q[1], t), NEAR]);
      }
    });
    return out.map(flat);
  };
  return { view, flat, polygon, scaleAt: (z: number) => k / z };
}

const n1 = (v: number) => (Math.abs(v) > 4000 ? Math.sign(v) * 4000 : Math.round(v * 10) / 10);
export const pathOf = (pts: readonly (readonly [number, number])[], close = true) =>
  pts.length < 2 ? "" : `M${pts.map(([x, y]) => `${n1(x)} ${n1(y)}`).join("L")}${close ? "Z" : ""}`;

/** The light: high over the left shoulder */
const KEY = norm([-0.5, 1, -0.4]);
/** Clean steps of light and no more, as the menu's own flat surfaces: neighbouring faces of one tone read as one shape */
const STEPS = 4;
const shade = (ink: Ink, n: V3) => {
  const level = ink.flat ? 1 : Math.round((0.12 + 0.66 * Math.max(0, dot(n, KEY)) + 0.22 * (n[1] * 0.5 + 0.5)) * STEPS) / STEPS;
  return css(blend(rgbOf(ink.dark), rgbOf(ink.light), Math.min(1, level)));
};

export interface Patch {
  d: string;
  fill: string;
}

const area = (p: readonly (readonly [number, number])[]) => Math.abs(p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0)) / 2;

/** The faces a camera sees, far to near, each run of one colour as one path */
export function draw(faces: readonly Face[], cam: Camera): Patch[] {
  const l = lens(cam);
  const seen: { z: number; d: string; fill: string }[] = [];
  for (const face of faces) {
    const c = middle(face.p);
    let n = norm(cross(sub(face.p[1], face.p[0]), sub(face.p[2], face.p[0])));
    const toCam = norm(sub(cam.at, c));
    if (dot(n, toCam) <= 0) {
      if (!face.two) continue;
      n = mul(n, -1);
    }
    const pts = l.polygon(face.p);
    if (pts.length < 3 || area(pts) < 0.8) continue;
    if (pts.every(([x]) => x < -20) || pts.every(([x]) => x > cam.w + 20) || pts.every(([, y]) => y < -20) || pts.every(([, y]) => y > cam.h + 20)) continue;
    seen.push({ z: Math.hypot(...sub(c, cam.at)) - (face.bias ?? 0), d: pathOf(pts), fill: shade(face.ink, n) });
  }
  seen.sort((a, b) => b.z - a.z);
  const out: Patch[] = [];
  for (const { d, fill } of seen) {
    const last = out[out.length - 1];
    if (last?.fill === fill) last.d += d;
    else out.push({ d, fill });
  }
  return out;
}

/** The patches as SVG, each edge covered by a hair of its own colour so no seams show between faces */
export const patchesSvg = (patches: readonly Patch[]) =>
  `<g stroke-width=".7" stroke-linejoin="round">${patches.map((p) => `<path d="${p.d}" fill="${p.fill}" stroke="${p.fill}"/>`).join("")}</g>`;

// ---- Solids

/** A closed ring of points, right-handed about the axis it is lofted along */
export type Ring = V3[];

/** A rounded section across the car: `n` 2 is an ellipse, more is squarer */
export function section(z: number, cx: number, cy: number, w: number, h: number, n = 3, points = 18): Ring {
  return Array.from({ length: points }, (_, i) => {
    const a = (i / points) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [cx + w * Math.sign(c) * Math.abs(c) ** (2 / n), cy + h * Math.sign(s) * Math.abs(s) ** (2 / n), z];
  });
}

/** A face turned so it looks away from `from` */
export function outward(p: V3[], from: V3, ink: Ink, more?: Partial<Face>): Face {
  const n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
  return { p: dot(n, sub(middle(p), from)) < 0 ? [...p].reverse() : p, ink, ...more };
}

/** A skin over rings in order, its ends closed with `front` and `back` where given */
export function loft(rings: readonly Ring[], ink: Ink | ((ring: number, point: number) => Ink), ends: { front?: Ink; back?: Ink } = {}): Face[] {
  const faces: Face[] = [];
  const of = typeof ink === "function" ? ink : () => ink;
  for (let r = 0; r + 1 < rings.length; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    const core = middle([middle(a), middle(b)]);
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      faces.push(outward([a[i], a[j], b[j], b[i]], core, of(r, i)));
    }
  }
  const core = middle([middle(rings[0]), middle(rings[rings.length - 1])]);
  if (ends.front) faces.push(outward([...rings[0]], core, ends.front));
  if (ends.back) faces.push(outward([...rings[rings.length - 1]], core, ends.back));
  return faces;
}

/** A round bar along points */
export function tube(path: readonly V3[], radius: number, ink: Ink, sides = 8, flat = 1): Face[] {
  const rings = path.map((p, i): Ring => {
    const dir = norm(sub(path[Math.min(path.length - 1, i + 1)], path[Math.max(0, i - 1)]));
    const side = norm(cross(Math.abs(dir[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0], dir));
    const up = cross(dir, side);
    return Array.from({ length: sides }, (_, k) => {
      const a = (k / sides) * Math.PI * 2;
      return add(p, add(mul(side, Math.cos(a) * radius), mul(up, Math.sin(a) * radius * flat)));
    });
  });
  return loft(rings, ink, { front: ink, back: ink });
}

/** A curve through points, `n` pieces between each two */
export function curve(p: readonly V3[], n = 4): V3[] {
  const out: V3[] = [];
  for (let i = 0; i + 1 < p.length; i++) {
    const [a, b, c, d] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]];
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const f = (j: 0 | 1 | 2) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      out.push([f(0), f(1), f(2)]);
    }
  }
  return [...out, p[p.length - 1]];
}

/** A box from its two corners, or any six-sided block from its eight (bottom four, then the top four, in turn) */
export function block(c: readonly V3[], ink: Ink, top: Ink = ink): Face[] {
  const m = middle(c);
  return [
    outward([c[0], c[1], c[2], c[3]], m, ink),
    outward([c[4], c[5], c[6], c[7]], m, top),
    ...[0, 1, 2, 3].map((i) => outward([c[i], c[(i + 1) % 4], c[((i + 1) % 4) + 4], c[i + 4]], m, ink)),
  ];
}
export const box = (a: V3, b: V3, ink: Ink, top?: Ink): Face[] =>
  block(
    [
      [a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], a[1], b[2]], [a[0], a[1], b[2]],
      [a[0], b[1], a[2]], [b[0], b[1], a[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]],
    ],
    ink,
    top,
  );

/** Faces moved about: turned (radians, about the upright axis at the origin), leaned, then shifted */
export const place = (faces: readonly Face[], at: V3, turn = 0): Face[] => {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  return faces.map((f) => ({ ...f, p: f.p.map(([x, y, z]): V3 => [x * c + z * s + at[0], y + at[1], -x * s + z * c + at[2]]) }));
};
