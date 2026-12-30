/**
 * A recorded lap laid out over its track distance, for the data logger: a distance that only ever goes forward, from 0 on
 * the line at t = 0 to the lap's length at its lap time, so two laps compare at equal track position and their gap ends at
 * the difference of their lap times. Lateral and longitudinal G are worked out from the samples. Pure: no DOM, no
 * Three.js.
 */
import { steadyGhostData } from "./lap-recorder";
import { LAP_SAMPLE_STRIDE, type LapRecording } from "./lap-types";

const G = 9.80665;

export interface LapTrace {
  lengthM: number;
  /** The lap time (s) */
  timeS: number;
  /** Per sample: time (s, strictly rising, 0 to timeS) and distance (m, never falling, 0 to lengthM) */
  t: Float64Array;
  d: Float64Array;
  x: Float64Array;
  z: Float64Array;
  speedKmh: Float32Array;
  throttle: Float32Array;
  brake: Float32Array;
  /** -1..1, + = right */
  steer: Float32Array;
  gear: Int8Array;
  /** Lateral (+ = turning right) and longitudinal (+ = speeding up) G, from the path and the speed */
  latG: Float32Array;
  longG: Float32Array;
}

export interface TraceOptions {
  /** The timed length (m): a circuit's lap, or a point-to-point run's finish */
  lengthM: number;
  /** The length of the loop the distances go round, where the timed length is shorter (a point-to-point course) */
  loopLengthM?: number;
  /** A closed circuit: the recording ends past the line, at a small distance again (false for a point-to-point run) */
  loop?: boolean;
}

/** A recorded distance this far off the circuit's length (share of it) is stretched onto it */
const LENGTH_TOLERANCE = 0.05;
/** A distance step this many times what the speed covers (plus a margin) is a projection glitch, not driving */
const GLITCH_FACTOR = 1.6;
const GLITCH_MARGIN_M = 5;
/** Longitudinal G: the slope of the speed over this much either side (s) */
const LONG_WINDOW_S = 0.2;
/** Lateral G: the path's curvature over this much either side, by distance driven (m), at least and at most */
const CURVE_MIN_M = 6;
const CURVE_MAX_M = 20;
/** Beyond this a value is noise (a standstill, a glitch), not a car */
const MAX_G = 8;

/** The index of the last element of a rising array at or below `v` (0 when below all) */
export function indexAt(a: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = a.length - 1;
  if (v >= a[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The time (s) the lap first reached `s` metres */
export function timeAtDistance(trace: LapTrace, s: number): number {
  const { d, t } = trace;
  if (!(s > 0)) return 0;
  if (s >= trace.lengthM) return trace.timeS;
  // The first sample at or past s: a distance that stood still (a spin) counts when it was first reached
  let lo = 0;
  let hi = d.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid] < s) lo = mid;
    else hi = mid;
  }
  const span = d[hi] - d[lo];
  return span > 0 ? t[lo] + ((s - d[lo]) / span) * (t[hi] - t[lo]) : t[hi];
}

/** Where the car was (m along the lap) at `time` seconds */
export function distanceAtTime(trace: LapTrace, time: number): number {
  return valueAtTime(trace, trace.d, time);
}

/** A channel of the lap at `time` seconds, between its samples */
export function valueAtTime(trace: LapTrace, channel: ArrayLike<number>, time: number): number {
  const { t } = trace;
  const i = indexAt(t, time);
  if (i >= t.length - 1) return channel[t.length - 1];
  const f = Math.min(1, Math.max(0, (time - t[i]) / (t[i + 1] - t[i])));
  return channel[i] + (channel[i + 1] - channel[i]) * f;
}

export function buildLapTrace(rec: LapRecording, { lengthM, loopLengthM = lengthM, loop = true }: TraceOptions): LapTrace | null {
  const n = Math.floor(rec.data.length / LAP_SAMPLE_STRIDE);
  const timeS = rec.lapTimeMs / 1000;
  if (n < 2 || !(timeS > 0) || !(lengthM > 0)) return null;
  // Poses moved to their own times, as a ghost plays them
  const data = steadyGhostData(rec);
  const at = (i: number, k: number) => data[i * LAP_SAMPLE_STRIDE + k];

  // Distance: the recording's, without the wrap at the line, never going back and never jumping further than driven
  const dist = new Float64Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let s = at(i, 1);
    if (i < n * 0.25 && s > loopLengthM * 0.75) s -= loopLengthM;
    else if (loop && i > n * 0.75 && s < loopLengthM * 0.25) s += loopLengthM;
    if (i > 0) {
      const driven = (at(i, 9) / 3.6) * Math.max(0, at(i, 0) - at(i - 1, 0));
      if (s - prev > driven * GLITCH_FACTOR + GLITCH_MARGIN_M) s = prev + driven;
    }
    prev = Math.max(prev, s);
    dist[i] = prev;
  }

  // The samples inside the lap, then one on the line at each end: at t = 0, and at the lap time
  const rows: number[][] = [];
  let lastT = -1;
  let past = -1;
  for (let i = 0; i < n; i++) {
    const t = at(i, 0);
    if (t >= timeS) {
      past = i;
      break;
    }
    if (t < 0 || t <= lastT) continue;
    lastT = t;
    rows.push([t, dist[i], at(i, 2), at(i, 4), at(i, 9), at(i, 10), at(i, 11), at(i, 12), at(i, 13)]);
  }
  if (rows.length === 0) return null;
  if (rows[0][0] > 0.001) rows.unshift([0, 0, ...rows[0].slice(2)]);
  else {
    rows[0][0] = 0;
    rows[0][1] = 0;
  }

  // The finish: the closing sample was taken a moment past the line (lap-recorder.ts), so its values are read back to it
  const last = rows[rows.length - 1];
  const end = last.slice();
  end[0] = timeS;
  if (past >= 0) {
    const close = [at(past, 0), dist[past], at(past, 2), at(past, 4), at(past, 9), at(past, 10), at(past, 11), at(past, 12), at(past, 13)];
    const f = close[0] > last[0] ? (timeS - last[0]) / (close[0] - last[0]) : 1;
    for (let k = 1; k < 8; k++) end[k] = last[k] + (close[k] - last[k]) * f;
  } else end[1] = last[1] + (last[4] / 3.6) * (timeS - last[0]);
  // A circuit measured a little longer or shorter than the recording's (a board lap names no length) is stretched
  const reached = end[1];
  if (reached > 0 && Math.abs(reached - lengthM) <= lengthM * LENGTH_TOLERANCE) {
    const k = lengthM / reached;
    for (const r of rows) r[1] *= k;
  }
  for (const r of rows) r[1] = Math.min(r[1], lengthM);
  end[1] = lengthM;
  if (end[0] > rows[rows.length - 1][0]) rows.push(end);
  if (rows.length < 2) return null;

  const m = rows.length;
  const trace: LapTrace = {
    lengthM,
    timeS,
    t: new Float64Array(m),
    d: new Float64Array(m),
    x: new Float64Array(m),
    z: new Float64Array(m),
    speedKmh: new Float32Array(m),
    throttle: new Float32Array(m),
    brake: new Float32Array(m),
    steer: new Float32Array(m),
    gear: new Int8Array(m),
    latG: new Float32Array(m),
    longG: new Float32Array(m),
  };
  for (let i = 0; i < m; i++) {
    const r = rows[i];
    trace.t[i] = r[0];
    trace.d[i] = r[1];
    trace.x[i] = r[2];
    trace.z[i] = r[3];
    trace.speedKmh[i] = r[4];
    trace.throttle[i] = r[5];
    trace.brake[i] = r[6];
    trace.steer[i] = r[7];
    trace.gear[i] = Math.round(r[8]);
  }
  longitudinalG(trace);
  lateralG(trace);
  return trace;
}

/** The most samples either side a window takes: far more than one holds on the move, and an end to it with the car parked */
const WINDOW_SAMPLES = 240;

const clampG = (g: number) => (Number.isFinite(g) ? Math.max(-MAX_G, Math.min(MAX_G, g)) : 0);

/** The rate the speed changes: a line fitted to it over ±LONG_WINDOW_S, which takes out its 0.1 km/h steps */
function longitudinalG(trace: LapTrace): void {
  const { t, speedKmh, longG } = trace;
  const n = t.length;
  let from = 0;
  let to = 0;
  for (let i = 0; i < n; i++) {
    while (from < i - 1 && t[i] - t[from] > LONG_WINDOW_S + 1e-6) from++;
    while (to < n - 1 && (to <= i || t[to + 1] - t[i] <= LONG_WINDOW_S + 1e-6)) to++;
    const a = Math.max(from, i - WINDOW_SAMPLES);
    const b = Math.min(to, i + WINDOW_SAMPLES);
    let st = 0;
    let sv = 0;
    for (let j = a; j <= b; j++) {
      st += t[j];
      sv += speedKmh[j] / 3.6;
    }
    const k = b - a + 1;
    let num = 0;
    let den = 0;
    for (let j = a; j <= b; j++) {
      const dt = t[j] - st / k;
      num += dt * (speedKmh[j] / 3.6 - sv / k);
      den += dt * dt;
    }
    longG[i] = clampG(den > 0 ? num / den / G : 0);
  }
}

/**
 * The speed squared times the path's curvature. The curvature comes from a parabola fitted to the positions against the
 * distance driven, so a sample stamped a few milliseconds off (its place along the path) does not bend it.
 */
function lateralG(trace: LapTrace): void {
  const { x, z, speedKmh, latG } = trace;
  const n = x.length;
  const u = new Float64Array(n);
  for (let i = 1; i < n; i++) u[i] = u[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  let from = 0;
  let to = 0;
  for (let i = 0; i < n; i++) {
    const half = Math.max(CURVE_MIN_M, Math.min(CURVE_MAX_M, (speedKmh[i] / 3.6) * 0.25));
    while (from < i && u[i] - u[from] > half) from++;
    while (to < n - 1 && u[to + 1] - u[i] <= half) to++;
    // At least two samples either side, where the lap has them
    const a = Math.max(0, i - WINDOW_SAMPLES, Math.min(from, i - 2));
    const b = Math.min(n - 1, i + WINDOW_SAMPLES, Math.max(to, i + 2));
    // Least squares of x and z on [1, w, w²], w the distance from this sample
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, z0 = 0, z1 = 0, z2 = 0;
    for (let j = a; j <= b; j++) {
      const w = u[j] - u[i];
      const w2 = w * w;
      s0 += 1;
      s1 += w;
      s2 += w2;
      s3 += w2 * w;
      s4 += w2 * w2;
      const px = x[j] - x[i];
      const pz = z[j] - z[i];
      x0 += px;
      x1 += px * w;
      x2 += px * w2;
      z0 += pz;
      z1 += pz * w;
      z2 += pz * w2;
    }
    const c00 = s2 * s4 - s3 * s3;
    const c01 = s2 * s3 - s1 * s4;
    const c02 = s1 * s3 - s2 * s2;
    const c11 = s0 * s4 - s2 * s2;
    const c12 = s1 * s2 - s0 * s3;
    const c22 = s0 * s2 - s1 * s1;
    const det = s0 * c00 + s1 * c01 + s2 * c02;
    if (!(Math.abs(det) > 1e-6)) {
      latG[i] = 0;
      continue;
    }
    const dx = (c01 * x0 + c11 * x1 + c12 * x2) / det;
    const dz = (c01 * z0 + c11 * z1 + c12 * z2) / det;
    const ddx = (2 * (c02 * x0 + c12 * x1 + c22 * x2)) / det;
    const ddz = (2 * (c02 * z0 + c12 * z1 + c22 * z2)) / det;
    const len = Math.hypot(dx, dz);
    const v = speedKmh[i] / 3.6;
    // Positive where the path bends right (x east, z south, seen from above)
    latG[i] = len > 0.2 ? clampG((v * v * ((dx * ddz - dz * ddx) / (len * len * len))) / G) : 0;
  }
}

/** A lap's values at each point of a distance grid */
export interface LapGrid {
  t: Float64Array;
  x: Float64Array;
  z: Float64Array;
  speedKmh: Float32Array;
  throttle: Float32Array;
  brake: Float32Array;
  steer: Float32Array;
  gear: Int8Array;
  latG: Float32Array;
  longG: Float32Array;
}

/** `trace` sampled at each distance of `s` (rising) */
export function gridOf(trace: LapTrace, s: Float64Array): LapGrid {
  const n = s.length;
  const grid: LapGrid = {
    t: new Float64Array(n),
    x: new Float64Array(n),
    z: new Float64Array(n),
    speedKmh: new Float32Array(n),
    throttle: new Float32Array(n),
    brake: new Float32Array(n),
    steer: new Float32Array(n),
    gear: new Int8Array(n),
    latG: new Float32Array(n),
    longG: new Float32Array(n),
  };
  const { t } = trace;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const time = timeAtDistance(trace, s[i]);
    while (j < t.length - 2 && t[j + 1] <= time) j++;
    const f = Math.min(1, Math.max(0, (time - t[j]) / (t[j + 1] - t[j])));
    const mix = (a: ArrayLike<number>) => a[j] + (a[j + 1] - a[j]) * f;
    grid.t[i] = time;
    grid.x[i] = mix(trace.x);
    grid.z[i] = mix(trace.z);
    grid.speedKmh[i] = mix(trace.speedKmh);
    grid.throttle[i] = mix(trace.throttle);
    grid.brake[i] = mix(trace.brake);
    grid.steer[i] = mix(trace.steer);
    grid.gear[i] = trace.gear[f < 0.5 ? j : j + 1];
    grid.latG[i] = mix(trace.latG);
    grid.longG[i] = mix(trace.longG);
  }
  return grid;
}
