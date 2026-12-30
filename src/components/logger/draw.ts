/**
 * The data logger's drawings, on 2D canvases: distance charts, the circuit map, the zoomed driving line and the G
 * scatter. Lap A is azure, solid, a circle; lap B amber, dashed, a diamond: told apart by colour and by shape.
 * Every function draws in CSS pixels (the canvas is scaled for them).
 */
import { tokenColor, type ColorToken } from "@/components/ui/token-color";
import type { SpeedUnit } from "@/lib/settings/player-settings";
import { HEIGHT_LABEL, heightIn } from "@/lib/settings/units";
import { gridIndex, type LapComparison } from "@/lib/sim/lap-compare";
import { indexAt, timeAtDistance, valueAtTime, type LapTrace } from "@/lib/sim/lap-trace";
import type { BuiltTrackData } from "@/lib/track-data";

export type Side = "a" | "b";
export const LAP_TOKEN: Record<Side, ColorToken> = { a: "azure", b: "amber" };
export const LAP_DASH: Record<Side, number[]> = { a: [], b: [7, 4] };

/** The stretch of the lap the charts show (m) */
export interface Span {
  from: number;
  to: number;
}

export interface Ctx {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** The mono face, for the canvas's own text */
  font: string;
}

const text = (c: Ctx, px: number) => `600 ${px}px ${c.font}`;

/** A lap's mark: A a circle, B a diamond, with a surface ring so it stands off the lines it sits on */
export function marker(g: CanvasRenderingContext2D, side: Side, x: number, y: number, r = 5): void {
  g.save();
  g.beginPath();
  if (side === "a") g.arc(x, y, r, 0, Math.PI * 2);
  else {
    const d = r * 1.25;
    g.moveTo(x, y - d);
    g.lineTo(x + d, y);
    g.lineTo(x, y + d);
    g.lineTo(x - d, y);
    g.closePath();
  }
  g.lineWidth = 4;
  g.strokeStyle = tokenColor("void");
  g.stroke();
  g.fillStyle = tokenColor(LAP_TOKEN[side]);
  g.fill();
  g.restore();
}

/** A heading arrowhead under a marker: `angle` the direction of travel on the canvas */
function heading(g: CanvasRenderingContext2D, side: Side, x: number, y: number, angle: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.beginPath();
  g.moveTo(13, 0);
  g.lineTo(5, -5);
  g.lineTo(5, 5);
  g.closePath();
  g.fillStyle = tokenColor(LAP_TOKEN[side]);
  g.fill();
  g.restore();
}

/** Where a chart's plot sits inside its canvas: room for the value labels left, corner names above, distances below */
export interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const plotOf = (c: { w: number; h: number }, opts: { top?: boolean; bottom?: boolean } = {}): Plot => ({
  left: 40,
  right: c.w - 6,
  top: opts.top ? 16 : 6,
  bottom: c.h - (opts.bottom ? 16 : 6),
});

export const xOf = (p: Plot, span: Span, s: number) => p.left + ((s - span.from) / (span.to - span.from)) * (p.right - p.left);
export const sOf = (p: Plot, span: Span, x: number) =>
  span.from + (Math.max(0, Math.min(1, (x - p.left) / (p.right - p.left))) * (span.to - span.from) || 0);

export interface ChartMarks {
  /** Corner apexes (m along the timed lap) and their numbers */
  corners: readonly { s: number; number: number }[];
  /** The sector boundaries (m) */
  sectors: readonly number[];
  /** "S2", "S3" */
  sectorLabels: readonly string[];
}

export interface ChartSpec {
  /** Value range bottom and top */
  min: number;
  max: number;
  /** The values the gridlines sit on, and their labels */
  ticks: readonly { v: number; label: string }[];
  /** A lap's value at grid point i; null draws no line */
  lines: readonly { side: Side | null; value: (i: number) => number; step?: boolean }[];
  /** Fills between the first line and zero, coloured by who is ahead: the gap chart */
  fillToZero?: boolean;
  /** Corner numbers along the top */
  cornerLabels?: boolean;
  /** Distance labels along the bottom */
  distanceLabels?: { format: (m: number) => string };
}

/** A niced step for distance labels */
function niceStep(range: number, target: number): number {
  const raw = range / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((k) => k * pow).find((v) => v >= raw) ?? raw;
}

export function drawChart(c: Ctx, cmp: LapComparison, span: Span, spec: ChartSpec, marks: ChartMarks): void {
  const { g } = c;
  const p = plotOf(c, { top: spec.cornerLabels, bottom: !!spec.distanceLabels });
  const y = (v: number) => p.bottom - ((v - spec.min) / (spec.max - spec.min || 1)) * (p.bottom - p.top);
  const x = (s: number) => xOf(p, span, s);
  g.clearRect(0, 0, c.w, c.h);

  // Gridlines, hairlines, with their values
  g.font = text(c, 11);
  g.textBaseline = "middle";
  g.textAlign = "right";
  for (const t of spec.ticks) {
    g.strokeStyle = tokenColor("line");
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(p.left, Math.round(y(t.v)) + 0.5);
    g.lineTo(p.right, Math.round(y(t.v)) + 0.5);
    g.stroke();
    g.fillStyle = tokenColor("slate");
    g.fillText(t.label, p.left - 5, y(t.v));
  }

  // Sector boundaries, then corners
  g.textAlign = "left";
  g.setLineDash([2, 3]);
  marks.sectors.forEach((s, i) => {
    if (s <= span.from || s >= span.to) return;
    g.strokeStyle = tokenColor("keyline");
    g.beginPath();
    g.moveTo(x(s), p.top);
    g.lineTo(x(s), p.bottom);
    g.stroke();
    g.fillStyle = tokenColor("slate");
    g.fillText(marks.sectorLabels[i] ?? "", x(s) + 3, p.bottom - 7);
  });
  g.setLineDash([]);
  let lastX = -100;
  g.textAlign = "center";
  for (const corner of marks.corners) {
    if (corner.s <= span.from || corner.s >= span.to) continue;
    const at = x(corner.s);
    g.strokeStyle = tokenColor("line", 0.7);
    g.beginPath();
    g.moveTo(at, p.top);
    g.lineTo(at, p.bottom);
    g.stroke();
    // Numbers only where they have room
    if (spec.cornerLabels && at - lastX > 18) {
      g.fillStyle = tokenColor("slate");
      g.fillText(String(corner.number), at, p.top - 8);
      lastX = at;
    }
  }

  if (spec.distanceLabels) {
    const step = niceStep(span.to - span.from, Math.max(2, Math.floor((p.right - p.left) / 90)));
    g.fillStyle = tokenColor("slate");
    g.textBaseline = "alphabetic";
    for (let s = Math.ceil(span.from / step) * step; s <= span.to; s += step) {
      const at = x(s);
      if (at < p.left + 14 || at > p.right - 16) continue;
      g.fillText(spec.distanceLabels.format(s), at, c.h - 4);
    }
  }

  g.save();
  g.beginPath();
  g.rect(p.left, p.top - 3, p.right - p.left, p.bottom - p.top + 6);
  g.clip();
  const from = Math.max(0, gridIndex(cmp.s, span.from) - 1);
  const to = Math.min(cmp.s.length - 1, gridIndex(cmp.s, span.to) + 2);

  if (spec.fillToZero && spec.lines[0]) {
    const value = spec.lines[0].value;
    const zero = y(0);
    for (const [side, sign] of [
      ["b", 1],
      ["a", -1],
    ] as const) {
      // Above zero A is behind: the area takes the colour of the lap ahead
      g.beginPath();
      g.moveTo(x(cmp.s[from]), zero);
      for (let i = from; i <= to; i++) g.lineTo(x(cmp.s[i]), y(sign * Math.max(0, sign * value(i))));
      g.lineTo(x(cmp.s[to]), zero);
      g.closePath();
      g.fillStyle = tokenColor(LAP_TOKEN[side], 0.28);
      g.fill();
    }
    g.strokeStyle = tokenColor("keyline");
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(p.left, zero);
    g.lineTo(p.right, zero);
    g.stroke();
  }

  for (const line of spec.lines) {
    g.strokeStyle = line.side ? tokenColor(LAP_TOKEN[line.side]) : tokenColor("chalk");
    g.lineWidth = 2;
    g.lineJoin = "round";
    g.setLineDash(line.side ? LAP_DASH[line.side] : []);
    g.beginPath();
    for (let i = from; i <= to; i++) {
      const at = x(cmp.s[i]);
      const v = y(line.value(i));
      if (i === from) g.moveTo(at, v);
      else if (line.step) {
        g.lineTo(at, y(line.value(i - 1)));
        g.lineTo(at, v);
      } else g.lineTo(at, v);
    }
    g.stroke();
  }
  g.restore();
}

/** The cursor over a chart: a hairline, and each lap's mark on its line */
export function drawChartCursor(c: Ctx, cmp: LapComparison, span: Span, spec: ChartSpec, s: number): void {
  const { g } = c;
  g.clearRect(0, 0, c.w, c.h);
  if (s < span.from - 0.5 || s > span.to + 0.5) return;
  const p = plotOf(c, { top: spec.cornerLabels, bottom: !!spec.distanceLabels });
  const at = xOf(p, span, s);
  g.strokeStyle = tokenColor("chalk", 0.85);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(Math.round(at) + 0.5, p.top);
  g.lineTo(Math.round(at) + 0.5, p.bottom);
  g.stroke();
  const i = gridIndex(cmp.s, s);
  const y = (v: number) => p.bottom - ((v - spec.min) / (spec.max - spec.min || 1)) * (p.bottom - p.top);
  for (const line of spec.lines) {
    const v = y(Math.max(spec.min, Math.min(spec.max, line.value(i))));
    if (line.side) marker(g, line.side, at, v, 4);
    else {
      g.beginPath();
      g.arc(at, v, 4, 0, Math.PI * 2);
      g.lineWidth = 4;
      g.strokeStyle = tokenColor("void");
      g.stroke();
      g.fillStyle = tokenColor("chalk");
      g.fill();
    }
  }
}

/** A world point on a canvas: north up (x east, z south) */
export interface View {
  x: (wx: number) => number;
  y: (wz: number) => number;
  /** Canvas pixels per metre */
  scale: number;
}

/** The whole circuit fitted into the canvas */
export function fitCircuit(c: { w: number; h: number }, track: BuiltTrackData, pad = 8): View {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const smp of track.samples) {
    x0 = Math.min(x0, smp.position.x);
    x1 = Math.max(x1, smp.position.x);
    z0 = Math.min(z0, smp.position.z);
    z1 = Math.max(z1, smp.position.z);
  }
  const scale = Math.max(1e-6, Math.min((c.w - 2 * pad) / (x1 - x0 || 1), (c.h - 2 * pad) / (z1 - z0 || 1)));
  const ox = c.w / 2 - ((x0 + x1) / 2) * scale;
  const oz = c.h / 2 - ((z0 + z1) / 2) * scale;
  return { x: (wx) => ox + wx * scale, y: (wz) => oz + wz * scale, scale };
}

/** Where a lap's car was at `s` metres of its lap */
export function placeAt(trace: LapTrace, s: number): { x: number; z: number; angle: number } {
  return placeAtTime(trace, timeAtDistance(trace, s));
}

export function placeAtTime(trace: LapTrace, time: number): { x: number; z: number; angle: number } {
  const x = valueAtTime(trace, trace.x, time);
  const z = valueAtTime(trace, trace.z, time);
  // The way it was heading: from a moment before to a moment after
  const i = indexAt(trace.t, time);
  const a = Math.max(0, i - 2);
  const b = Math.min(trace.t.length - 1, i + 3);
  return { x, z, angle: Math.atan2(trace.z[b] - trace.z[a], trace.x[b] - trace.x[a]) };
}

/** The distances (m along the timed lap) on the road's centreline: the timed lap begins at the line */
export interface Road {
  track: BuiltTrackData;
  lengthM: number;
}

function centreline(g: CanvasRenderingContext2D, view: View, track: BuiltTrackData, from: number, to: number): void {
  g.beginPath();
  const step = 8;
  for (let s = from; s <= to + step - 1; s += step) {
    const p = track.getSampleAtDistance(Math.min(s, to)).position;
    if (s === from) g.moveTo(view.x(p.x), view.y(p.z));
    else g.lineTo(view.x(p.x), view.y(p.z));
  }
}

/** The circuit's map: the road, where each lap gained on the other, and the start line */
export function drawMap(c: Ctx, road: Road, cmp: LapComparison): void {
  const { g } = c;
  const { track, lengthM } = road;
  g.clearRect(0, 0, c.w, c.h);
  const view = fitCircuit(c, track, 10);
  g.lineCap = "round";
  g.lineJoin = "round";
  centreline(g, view, track, 0, track.totalLengthM);
  g.strokeStyle = tokenColor("keyline");
  g.lineWidth = 7;
  g.stroke();
  if (cmp.gap) {
    // Stretches of about 40 m, coloured by the lap gaining there: B's dashed, as everywhere
    const pieces = Math.max(20, Math.round(lengthM / 40));
    for (let k = 0; k < pieces; k++) {
      const from = (k / pieces) * lengthM;
      const to = ((k + 1) / pieces) * lengthM;
      const change = cmp.gap[gridIndex(cmp.s, to)] - cmp.gap[gridIndex(cmp.s, from)];
      const per = change / (to - from);
      // Less than 1 ms in 10 m is even
      const side: Side | null = per < -0.0001 ? "a" : per > 0.0001 ? "b" : null;
      if (!side) continue;
      centreline(g, view, track, from, to);
      g.lineCap = "butt";
      g.setLineDash(side === "b" ? [4, 2] : []);
      g.strokeStyle = tokenColor(LAP_TOKEN[side]);
      g.lineWidth = 4;
      g.stroke();
      g.setLineDash([]);
    }
  }
  // The start line, across the road
  const start = track.getSampleAtDistance(0);
  const nx = start.binormal.x;
  const nz = start.binormal.z;
  const len = Math.hypot(nx, nz) || 1;
  const sx = view.x(start.position.x);
  const sy = view.y(start.position.z);
  g.strokeStyle = tokenColor("chalk");
  g.lineWidth = 2.5;
  g.lineCap = "butt";
  g.beginPath();
  g.moveTo(sx - (nx / len) * 7, sy - (nz / len) * 7);
  g.lineTo(sx + (nx / len) * 7, sy + (nz / len) * 7);
  g.stroke();
}

export function drawMapCursor(c: Ctx, road: Road, a: LapTrace | null, b: LapTrace | null, s: number): void {
  const { g } = c;
  g.clearRect(0, 0, c.w, c.h);
  const view = fitCircuit(c, road.track, 10);
  const lead = a ?? b;
  if (!lead) return;
  if (a && b) {
    const at = placeAtTime(b, timeAtDistance(a, s));
    marker(g, "b", view.x(at.x), view.y(at.z), 5);
  }
  const me = placeAt(lead, s);
  marker(g, a ? "a" : "b", view.x(me.x), view.y(me.z), 5);
}

/** The road's edges and kerbs between the canvas's corners */
function drawRoad(c: Ctx, view: View, track: BuiltTrackData): void {
  const { g } = c;
  const n = track.samples.length;
  const edge = (side: 1 | -1, i: number) => {
    const smp = track.samples[i % n];
    const k = ((side * smp.width) / 2) / (Math.hypot(smp.binormal.x, smp.binormal.z) || 1);
    return { x: view.x(smp.position.x + smp.binormal.x * k), y: view.y(smp.position.z + smp.binormal.z * k) };
  };
  const step = track.totalLengthM / n;
  const margin = 40 * view.scale + 20;
  const near = (i: number) => {
    const p = track.samples[i % n].position;
    const x = view.x(p.x);
    const y = view.y(p.z);
    return x > -margin && x < c.w + margin && y > -margin && y < c.h + margin;
  };
  // Surface: one quad per sample that is on screen
  g.fillStyle = tokenColor("titanium");
  g.strokeStyle = tokenColor("titanium");
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    if (!near(i)) continue;
    const l0 = edge(-1, i);
    const r0 = edge(1, i);
    const l1 = edge(-1, i + 1);
    const r1 = edge(1, i + 1);
    g.moveTo(l0.x, l0.y);
    g.lineTo(l1.x, l1.y);
    g.lineTo(r1.x, r1.y);
    g.lineTo(r0.x, r0.y);
    g.closePath();
  }
  g.fill();
  g.stroke();
  for (const side of [-1, 1] as const) {
    g.strokeStyle = tokenColor("dim");
    g.lineWidth = 1.5;
    g.beginPath();
    let on = false;
    for (let i = 0; i <= n; i++) {
      if (!near(i)) {
        on = false;
        continue;
      }
      const e = edge(side, i);
      if (on) g.lineTo(e.x, e.y);
      else g.moveTo(e.x, e.y);
      on = true;
    }
    g.stroke();
    // Kerbs: striped along the edge
    g.strokeStyle = tokenColor("fog");
    g.lineWidth = Math.max(2, Math.min(6, view.scale * 0.8));
    g.setLineDash([Math.max(3, step * view.scale * 0.5), Math.max(3, step * view.scale * 0.5)]);
    g.beginPath();
    on = false;
    for (let i = 0; i <= n; i++) {
      const smp = track.samples[i % n];
      if (!(side < 0 ? smp.kerbLeft : smp.kerbRight) || !near(i)) {
        on = false;
        continue;
      }
      const e = edge(side, i);
      if (on) g.lineTo(e.x, e.y);
      else g.moveTo(e.x, e.y);
      on = true;
    }
    g.stroke();
    g.setLineDash([]);
  }
  // Start and finish
  const start = track.samples[0];
  const l = edge(-1, 0);
  const r = edge(1, 0);
  if (near(start.index)) {
    g.strokeStyle = tokenColor("chalk");
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(l.x, l.y);
    g.lineTo(r.x, r.y);
    g.stroke();
  }
}

/** One lap's line: thicker where the driver was on the brake, with a bar across it where each braking began */
function drawLine(c: Ctx, view: View, trace: LapTrace, side: Side, fromS: number, toS: number): void {
  const { g } = c;
  const from = Math.max(0, indexAt(trace.d, fromS) - 1);
  const to = Math.min(trace.d.length - 1, indexAt(trace.d, toS) + 2);
  const path = (start: number, end: number) => {
    g.beginPath();
    for (let i = start; i <= end; i++) {
      if (i === start) g.moveTo(view.x(trace.x[i]), view.y(trace.z[i]));
      else g.lineTo(view.x(trace.x[i]), view.y(trace.z[i]));
    }
  };
  g.lineJoin = "round";
  g.lineCap = "round";
  const braking = (i: number) => trace.brake[i] >= 0.2;
  // Under the line, the braking zones
  for (let i = from; i <= to; i++) {
    if (!braking(i)) continue;
    let j = i;
    while (j + 1 <= to && braking(j + 1)) j++;
    path(i, j);
    g.strokeStyle = tokenColor(LAP_TOKEN[side], 0.35);
    g.lineWidth = 9;
    g.stroke();
    // Where it began
    if (i > 0 && !braking(i - 1)) {
      const dx = view.x(trace.x[i + 1 > trace.x.length - 1 ? i : i + 1]) - view.x(trace.x[i - 1]);
      const dy = view.y(trace.z[i + 1 > trace.z.length - 1 ? i : i + 1]) - view.y(trace.z[i - 1]);
      const len = Math.hypot(dx, dy) || 1;
      g.beginPath();
      g.moveTo(view.x(trace.x[i]) + (dy / len) * 9, view.y(trace.z[i]) - (dx / len) * 9);
      g.lineTo(view.x(trace.x[i]) - (dy / len) * 9, view.y(trace.z[i]) + (dx / len) * 9);
      g.strokeStyle = tokenColor(LAP_TOKEN[side]);
      g.lineWidth = 3;
      g.stroke();
    }
    i = j;
  }
  path(from, to);
  g.strokeStyle = tokenColor(LAP_TOKEN[side]);
  g.lineWidth = 2;
  g.setLineDash(LAP_DASH[side]);
  g.stroke();
  g.setLineDash([]);
}

/**
 * The zoomed driving line, centred on lap A's car: the road, both laps' lines and where each car was after the same
 * time. `spanM`: metres across the shorter side; 0 shows the whole circuit
 */
export function drawLineView(c: Ctx, road: Road, a: LapTrace | null, b: LapTrace | null, s: number, spanM: number, corners: ChartMarks["corners"], unit: SpeedUnit): void {
  const { g } = c;
  const { track, lengthM } = road;
  g.clearRect(0, 0, c.w, c.h);
  const lead = a ?? b;
  if (!lead) return;
  const me = placeAt(lead, s);
  let view: View;
  if (spanM <= 0) view = fitCircuit(c, track, 16);
  else {
    const scale = Math.min(c.w, c.h) / spanM;
    view = { x: (wx) => c.w / 2 + (wx - me.x) * scale, y: (wz) => c.h / 2 + (wz - me.z) * scale, scale };
  }
  drawRoad(c, view, track);
  // Only the part of each lap near the cursor when zoomed, so a lap's line elsewhere doesn't cross the view's
  const reach = spanM <= 0 ? lengthM : Math.max(spanM * 2, 150);
  // B's dashes over A's line, so where they lie on each other both still show
  if (a) drawLine(c, view, a, "a", s - reach, s + reach);
  if (b) drawLine(c, view, b, "b", s - reach, s + reach);

  g.font = text(c, 11);
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const corner of corners) {
    const smp = track.getSampleAtDistance(corner.s);
    // Outside the bend, clear of the road
    const out = smp.curvature > 0 ? -1 : 1;
    const k = (out * (smp.width / 2 + Math.max(4, 14 / view.scale))) / (Math.hypot(smp.binormal.x, smp.binormal.z) || 1);
    const x = view.x(smp.position.x + smp.binormal.x * k);
    const y = view.y(smp.position.z + smp.binormal.z * k);
    if (x < 10 || x > c.w - 10 || y < 10 || y > c.h - 10) continue;
    g.fillStyle = tokenColor("carbon", 0.9);
    g.beginPath();
    g.arc(x, y, 9, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = tokenColor("fog");
    g.fillText(String(corner.number), x, y + 0.5);
  }

  const car = (side: Side, at: { x: number; z: number; angle: number }) => {
    // Out of view: held at the edge, pointing the way to it
    const x = view.x(at.x);
    const y = view.y(at.z);
    const cx = Math.max(12, Math.min(c.w - 12, x));
    const cy = Math.max(12, Math.min(c.h - 12, y));
    const off = cx !== x || cy !== y;
    heading(g, side, cx, cy, off ? Math.atan2(y - cy, x - cx) : at.angle);
    marker(g, side, cx, cy, 6);
  };
  if (a && b) car("b", placeAtTime(b, timeAtDistance(a, s)));
  car(a ? "a" : "b", me);

  // A scale bar, so the distances on screen mean something
  if (spanM > 0) {
    const perMetre = heightIn(1, unit);
    const bar = [5, 10, 20, 50, 100, 200, 500].find((n) => (n / perMetre) * view.scale >= 50) ?? 500;
    const w = (bar / perMetre) * view.scale;
    g.fillStyle = tokenColor("chalk");
    g.fillRect(12, c.h - 14, w, 2);
    g.fillRect(12, c.h - 18, 2, 10);
    g.fillRect(12 + w - 2, c.h - 18, 2, 10);
    g.textAlign = "left";
    g.fillText(`${bar} ${HEIGHT_LABEL[unit]}`, 18 + w, c.h - 13);
  }
}

/** The largest G on the scatter's axes: the next whole G above what the laps reached, 2 to 6 */
export function scatterRange(traces: readonly (LapTrace | null)[]): number {
  let max = 0;
  for (const t of traces) {
    if (!t) continue;
    for (let i = 0; i < t.latG.length; i++) max = Math.max(max, Math.hypot(t.latG[i], t.longG[i]));
  }
  return Math.max(2, Math.min(6, Math.ceil(max * 0.95)));
}

export interface ScatterWords {
  accelerate: string;
  brake: string;
  left: string;
  right: string;
}

const scatterPoint = (c: { w: number; h: number }, range: number) => {
  const r = Math.max(10, Math.min(c.w, c.h) / 2 - 14);
  return (lat: number, long: number) => ({ x: c.w / 2 + (lat / range) * r, y: c.h / 2 - (long / range) * r });
};

export function drawScatter(c: Ctx, a: LapTrace | null, b: LapTrace | null, range: number, words: ScatterWords): void {
  const { g } = c;
  g.clearRect(0, 0, c.w, c.h);
  const at = scatterPoint(c, range);
  const origin = at(0, 0);
  g.font = text(c, 11);
  g.strokeStyle = tokenColor("line");
  g.lineWidth = 1;
  for (let k = 1; k <= range; k++) {
    g.beginPath();
    g.arc(origin.x, origin.y, at(k, 0).x - origin.x, 0, Math.PI * 2);
    g.stroke();
  }
  const edge = at(range, 0).x - origin.x;
  g.beginPath();
  g.moveTo(origin.x - edge, origin.y);
  g.lineTo(origin.x + edge, origin.y);
  g.moveTo(origin.x, origin.y - edge);
  g.lineTo(origin.x, origin.y + edge);
  g.stroke();
  for (const [side, trace] of [
    ["b", b],
    ["a", a],
  ] as const) {
    if (!trace) continue;
    g.fillStyle = tokenColor(LAP_TOKEN[side], 0.3);
    for (let i = 0; i < trace.latG.length; i++) {
      const p = at(trace.latG[i], trace.longG[i]);
      if (side === "a") g.fillRect(p.x - 1, p.y - 1, 2, 2);
      else {
        g.beginPath();
        g.moveTo(p.x, p.y - 1.8);
        g.lineTo(p.x + 1.8, p.y);
        g.lineTo(p.x, p.y + 1.8);
        g.lineTo(p.x - 1.8, p.y);
        g.fill();
      }
    }
  }
  g.fillStyle = tokenColor("slate");
  g.textAlign = "center";
  g.textBaseline = "top";
  g.fillText(words.accelerate, origin.x, 1);
  g.textBaseline = "bottom";
  g.fillText(words.brake, origin.x, c.h - 1);
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.fillText(words.left, 1, origin.y - 8);
  g.textAlign = "right";
  g.fillText(words.right, c.w - 1, origin.y - 8);
  g.textAlign = "left";
  g.fillText(`${range} g`, origin.x + 4, origin.y - edge + 7);
}

export function drawScatterCursor(c: Ctx, a: LapTrace | null, b: LapTrace | null, range: number, s: number): void {
  const { g } = c;
  g.clearRect(0, 0, c.w, c.h);
  const at = scatterPoint(c, range);
  for (const [side, trace] of [
    ["b", b],
    ["a", a],
  ] as const) {
    if (!trace) continue;
    const time = timeAtDistance(trace, s);
    // The last 0.6 s as a tail, so the way the loads move reads
    g.strokeStyle = tokenColor(LAP_TOKEN[side], 0.6);
    g.lineWidth = 1.5;
    g.setLineDash(LAP_DASH[side]);
    g.beginPath();
    for (let k = 12; k >= 0; k--) {
      const t = Math.max(0, time - k * 0.05);
      const p = at(valueAtTime(trace, trace.latG, t), valueAtTime(trace, trace.longG, t));
      if (k === 12) g.moveTo(p.x, p.y);
      else g.lineTo(p.x, p.y);
    }
    g.stroke();
    g.setLineDash([]);
    const p = at(valueAtTime(trace, trace.latG, time), valueAtTime(trace, trace.longG, time));
    marker(g, side, p.x, p.y, 4.5);
  }
}
