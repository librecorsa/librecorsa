import { tokenColor } from "@/components/ui/token-color";

/*
 * The loading screen's circuit: the road as a solid, standing on the ground by its real heights (stretched so they read,
 * the same way for every circuit), seen from above and to one side. Volt as far as the load has come. Plain numbers and
 * canvas 2D: no React and no three.js, so it draws while the game's own code is still arriving (TrackRelief.tsx).
 */

/** What it needs of a built circuit (track-data.ts BuiltTrackData) */
export interface ReliefTrack {
  samples: readonly { s: number; position: { x: number; y: number; z: number } }[];
  /** A hill climb: its run ends here, not back at the start line */
  pointToPoint?: { finishS: number } | null;
}

/** What it needs of a corner (track-data.ts TurnMetadata) */
export interface ReliefTurn {
  number: number;
  /** Corners of one complex carry its name: its first one is marked */
  complexName?: string;
  sApprox: number;
}

export interface Relief {
  /** Points along the road; a lap's last one joins its first, a run's doesn't */
  count: number;
  closed: boolean;
  /** Across the ground from the drawing's middle, and the road's height over its foot (m, stretched) */
  x: Float32Array;
  z: Float32Array;
  h: Float32Array;
  /** The road's right-hand side at each point */
  nx: Float32Array;
  nz: Float32Array;
  /** The turn that lays the circuit's long way across the screen (rad) */
  yaw: number;
  /** The corners it may mark, by point */
  marks: { label: string; at: number }[];
  /** From the lowest point of the road to the highest, as it is (m) */
  riseM: number;
}

/** The most points drawn: 480 are 2 px apart on a wide screen, on the 20.8 km Nordschleife too */
const MAX_POINTS = 480;
/** The heights are stretched until they stand this share of the circuit's size, but never more than this many times */
const RISE_SHARE = 0.13;
const MAX_STRETCH = 4;
/** What stands under the lowest point, as a share of the circuit's size: a flat airfield is a solid too */
const FOOT_SHARE = 0.046;
/** The view from above: a metre away from the viewer, and a metre up, on the screen */
const DEPTH = 0.56;
const UP = 0.83;
/** It turns this far to each side over a load (rad) */
export const RELIEF_SWING = 0.3;

export function buildRelief(track: ReliefTrack, turns: readonly ReliefTurn[]): Relief | null {
  const finishS = track.pointToPoint?.finishS;
  const all = finishS === undefined ? track.samples : track.samples.filter((s) => s.s <= finishS);
  const closed = finishS === undefined;
  const step = Math.max(1, Math.ceil(all.length / MAX_POINTS));
  const points = all.filter((_, i) => i % step === 0);
  // A run ends on its finish line, whatever the step left out
  if (!closed && all.length > 0 && points[points.length - 1] !== all[all.length - 1]) points.push(all[all.length - 1]);
  const count = points.length;
  if (count < 3) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const { position: p } of all) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const size = Math.max(maxX - minX, maxZ - minZ);
  if (!(size > 0)) return null;
  const riseM = maxY - minY;
  const stretch = riseM > 0 ? Math.max(1, Math.min(MAX_STRETCH, (RISE_SHARE * size) / riseM)) : 1;

  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const h = new Float32Array(count);
  points.forEach(({ position: p }, i) => {
    x[i] = p.x - (minX + maxX) / 2;
    z[i] = p.z - (minZ + maxZ) / 2;
    h[i] = (p.y - minY) * stretch + FOOT_SHARE * size;
  });

  const nx = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = closed ? (i + count - 1) % count : Math.max(0, i - 1);
    const b = closed ? (i + 1) % count : Math.min(count - 1, i + 1);
    const dx = x[b] - x[a];
    const dz = z[b] - z[a];
    const len = Math.hypot(dx, dz) || 1;
    nx[i] = -dz / len;
    nz[i] = dx / len;
  }

  // The circuit's long way (its points' principal axis), so a tall circuit lies down on a wide screen
  let mx = 0;
  let mz = 0;
  for (let i = 0; i < count; i++) {
    mx += x[i] / count;
    mz += z[i] / count;
  }
  let xx = 0;
  let zz = 0;
  let xz = 0;
  for (let i = 0; i < count; i++) {
    xx += (x[i] - mx) ** 2;
    zz += (z[i] - mz) ** 2;
    xz += (x[i] - mx) * (z[i] - mz);
  }

  const lapM = finishS ?? (all[all.length - 1].s * all.length) / (all.length - 1);
  const named = new Set<string>();
  const marks: Relief["marks"] = [];
  for (const t of turns) {
    if (t.sApprox > lapM) continue;
    if (t.complexName) {
      if (named.has(t.complexName)) continue;
      named.add(t.complexName);
    }
    marks.push({ label: String(t.number), at: Math.min(count - 1, Math.round((t.sApprox / lapM) * (closed ? count : count - 1))) });
  }
  return { count, closed, x, z, h, nx, nz, yaw: -0.5 * Math.atan2(2 * xz, xx - zz), marks, riseM };
}

/** How the relief sits in a box: its scale (px a metre) and where the ground under its middle is, for every turn it makes */
export interface ReliefFit {
  scale: number;
  ox: number;
  oy: number;
  /** Half the road's width, the posts' height and the corner numbers' size (px) */
  road: number;
  post: number;
  text: number;
  /** The marks whose numbers never meet, however it turns */
  shown: Relief["marks"];
}

/** The turns the fit and the numbers are checked at, over the whole swing */
const SWING_STEPS = 6;

export function fitRelief(relief: Relief, width: number, height: number, swing = RELIEF_SWING): ReliefFit {
  const small = width < 480;
  const road = Math.max(2.5, Math.min(6.5, width / 170));
  const post = small ? 18 : 30;
  const text = small ? 11 : 14;
  const yaws = Array.from({ length: SWING_STEPS + 1 }, (_, i) => relief.yaw + swing * ((2 * i) / SWING_STEPS - 1));

  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const yaw of yaws) {
    const co = Math.cos(yaw);
    const si = Math.sin(yaw);
    for (let i = 0; i < relief.count; i++) {
      const u = relief.x[i] * co - relief.z[i] * si;
      const v = (relief.x[i] * si + relief.z[i] * co) * DEPTH;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v - relief.h[i] * UP);
      bottom = Math.max(bottom, v);
    }
  }
  // Room for the road's own width all round, and for the posts and their numbers over it
  const side = road + text;
  const over = post + text + road;
  const under = road + 2;
  const scale = Math.max(1e-6, Math.min((width - 2 * side) / (right - left), (height - over - under) / (bottom - top)));
  const ox = width / 2 - (scale * (left + right)) / 2;
  const oy = over + (height - over - under - scale * (bottom - top)) / 2 - scale * top;

  // A number is kept if it stays clear of the ones before it at every turn, so none comes and goes on the way
  const gapX = text * 1.9;
  const gapY = text * 1.45;
  const kept: { mark: Relief["marks"][number]; at: [number, number][] }[] = [];
  for (const mark of relief.marks) {
    const i = mark.at;
    const at = yaws.map((yaw): [number, number] => [
      scale * (relief.x[i] * Math.cos(yaw) - relief.z[i] * Math.sin(yaw)),
      scale * ((relief.x[i] * Math.sin(yaw) + relief.z[i] * Math.cos(yaw)) * DEPTH - relief.h[i] * UP),
    ]);
    const clear = kept.every((k) => k.at.every(([kx, ky], y) => Math.abs(kx - at[y][0]) >= gapX || Math.abs(ky - at[y][1]) >= gapY));
    if (clear) kept.push({ mark, at });
  }
  return { scale, ox, oy, road, post, text, shown: kept.map((k) => k.mark) };
}

/** A token's colour at a share of its light (a wall facing away from it) */
function shade(hex: string, light: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${Math.round((n >> 16) * light)}, ${Math.round(((n >> 8) & 255) * light)}, ${Math.round((n & 255) * light)})`;
}

/**
 * Draws it on a cleared canvas, `value` (0..1) of the way lit, turned `turn` of its swing (-1..1). `font` is the corner
 * numbers' font family. `head`: the dot where the light has got to
 */
export function paintRelief(
  g: CanvasRenderingContext2D,
  relief: Relief,
  fit: ReliefFit,
  value: number,
  turn: number,
  { font, head }: { font: string; head: boolean },
): void {
  const { count, closed, x, z, h, nx, nz } = relief;
  const { scale, ox, oy, road, post, text } = fit;
  const yaw = relief.yaw + RELIEF_SWING * turn;
  const co = Math.cos(yaw);
  const si = Math.sin(yaw);
  const half = road / scale;
  const segments = closed ? count : count - 1;
  const lit = Math.max(0, Math.min(1, value)) * segments;

  const volt = tokenColor("volt");
  const roadOff = tokenColor("keyline");
  const wallOff = tokenColor("line");
  const chalk = tokenColor("chalk");
  const ink = tokenColor("void");

  /** A point `f` of the way along segment `i`, `lat` metres to its right, on the road or on the ground: px */
  const px = [0, 0];
  const at = (i: number, f: number, lat: number, up: boolean) => {
    const j = (i + 1) % count;
    const a = i % count;
    const X = x[a] + (x[j] - x[a]) * f + (nx[a] + (nx[j] - nx[a]) * f) * lat;
    const Z = z[a] + (z[j] - z[a]) * f + (nz[a] + (nz[j] - nz[a]) * f) * lat;
    const H = up ? h[a] + (h[j] - h[a]) * f : 0;
    px[0] = ox + scale * (X * co - Z * si);
    px[1] = oy + scale * ((X * si + Z * co) * DEPTH - H * UP);
    return px;
  };
  const move = (i: number, f: number, lat: number, up: boolean) => {
    const p = at(i, f, lat, up);
    g.moveTo(p[0], p[1]);
  };
  const line = (i: number, f: number, lat: number, up: boolean) => {
    const p = at(i, f, lat, up);
    g.lineTo(p[0], p[1]);
  };
  /** One stretch of a segment: the wall under the road, then the road. The hairline of its own colour closes the seams */
  const stretch = (i: number, from: number, to: number, on: boolean) => {
    const a = i % count;
    const b = (i + 1) % count;
    const du = (x[b] - x[a]) * co - (z[b] - z[a]) * si;
    const dv = (x[b] - x[a]) * si + (z[b] - z[a]) * co;
    // Lit from the viewer's side: a wall across the view is the brightest
    const facing = Math.abs(du) / (Math.hypot(du, dv) || 1);
    g.lineWidth = 0.8;
    g.beginPath();
    move(i, from, 0, true);
    line(i, to, 0, true);
    line(i, to, 0, false);
    line(i, from, 0, false);
    g.closePath();
    g.fillStyle = g.strokeStyle = on ? shade(volt, 0.12 + 0.22 * facing) : shade(wallOff, 0.42 + 0.38 * facing);
    g.fill();
    g.stroke();
    g.beginPath();
    move(i, from, -half, true);
    line(i, to, -half, true);
    line(i, to, half, true);
    line(i, from, half, true);
    g.closePath();
    g.fillStyle = g.strokeStyle = on ? volt : roadOff;
    g.fill();
    g.stroke();
  };

  // The far side first: nearer walls stand in front of it
  const depth = new Float32Array(segments);
  for (let i = 0; i < segments; i++) {
    const b = (i + 1) % count;
    depth[i] = Math.max(x[i] * si + z[i] * co, x[b] * si + z[b] * co);
  }
  const order = Array.from(depth, (_, i) => i).sort((a, b) => depth[a] - depth[b]);
  for (const i of order) {
    const f = lit - i;
    if (f <= 0) stretch(i, 0, 1, false);
    else if (f >= 1) stretch(i, 0, 1, true);
    else {
      stretch(i, f, 1, false);
      stretch(i, 0, f, true);
    }
  }

  // The start line, and a run's finish
  g.lineCap = "butt";
  g.lineWidth = Math.max(2, road * 0.62);
  g.strokeStyle = chalk;
  g.beginPath();
  move(0, 0, -half * 2, true);
  line(0, 0, half * 2, true);
  if (!closed) {
    move(count - 2, 1, -half * 2, true);
    line(count - 2, 1, half * 2, true);
  }
  g.stroke();

  // The corners' numbers on their posts, lit as the road reaches them
  g.font = `700 ${text}px ${font}`;
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.lineJoin = "round";
  for (const mark of fit.shown) {
    const on = mark.at <= lit && lit > 0;
    const p = at(mark.at, 0, 0, true);
    const X = p[0];
    const Y = p[1];
    g.lineWidth = 1.5;
    g.strokeStyle = on ? chalk : tokenColor("dim");
    g.beginPath();
    g.moveTo(X, Y - road * 0.5);
    g.lineTo(X, Y - post + 5);
    g.stroke();
    // An edge of the background's own dark, for a number over the road behind it
    g.lineWidth = 5;
    g.strokeStyle = ink;
    g.strokeText(mark.label, X, Y - post);
    g.fillStyle = on ? chalk : tokenColor("slate");
    g.fillText(mark.label, X, Y - post);
  }

  if (head) {
    const i = Math.min(segments - 1, Math.floor(lit));
    const p = at(i, lit - i, 0, true);
    g.beginPath();
    g.arc(p[0], p[1], road * 1.15, 0, Math.PI * 2);
    g.fillStyle = chalk;
    g.fill();
  }
}
