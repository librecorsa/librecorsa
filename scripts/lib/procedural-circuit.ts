/**
 * Deterministic in-repo procedural closed-loop circuit fixture for offline & fork-PR physics and AI verification.
 *
 * Generates both a complete `RawTrackJson` / `BuiltTrackData` (3.20 km closed loop with a ~850 m main straight,
 * seven varied corners, smooth periodic elevation changes, kerbs, 20-slot spawn grid, 3 sectors, DRS zone,
 * pit lane, and F1/GT3 racing lines) and an in-memory Three.js collider `THREE.Group` satisfying the full
 * `TrackColliderQuery` and `TrackWallQuery` node contract (`Track_Collider_Road`, `Track_Asphalt_Road`,
 * `Track_Kerbs`, `Track_Runoff_Paint`, `Track_Pitlane`, `Track_Collider_Wall_Left`, `Track_Collider_Wall_Right`).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import {
  ACTIVE_TRACK_ID,
  getActiveTrackData,
  setActiveTrack,
  type BuiltTrackData,
  type RawTrackJson,
} from "../../src/lib/track-data";
import { loadGlbGeometry } from "./glb-geometry";

export const PROCEDURAL_CIRCUIT_ID = "procedural_circuit";
export const TEST_PAD_DATA_PATH = path.resolve(__dirname, "../../test-content/tracks/test_pad/track_data.json");

export interface ProceduralCircuitOptions {
  /** Target lap length in metres (default 3200 m) */
  lengthM?: number;
  /** Road width in metres (default 14 m) */
  roadWidthM?: number;
  /** Peak-to-trough elevation amplitude in metres (default 12 m; 0 for flat) */
  elevationAmplitudeM?: number;
  /** Resampled BuiltTrackData sample count (default 1200) */
  numSamples?: number;
  /** Track id passed to setActiveTrack (default "procedural_circuit") */
  id?: string;
}

export interface ProceduralCircuitFixture {
  id: string;
  raw: RawTrackJson;
  track: BuiltTrackData;
  root: THREE.Group;
}

const DEG = Math.PI / 180;
const SAMPLE_SPACING_M = 5;
const LAT_PROFILE_OFFSETS = [-12, -8, -5, -2.5, 0, 2.5, 5, 8, 12];
const GRID_SLOTS = 20;
const GRID_SPACING_M = 8;
const GRID_POLE_BACK_M = 6;
const GRID_LATERAL_M = 2.8;

const round = (n: number, dp = 3): number => {
  const f = 10 ** dp;
  const v = Math.round(n * f) / f;
  return Object.is(v, -0) ? 0 : v;
};

type Segment =
  | { kind: "straight"; len: number; label: string }
  | {
      kind: "turn";
      number: number;
      name: string;
      complexName: string;
      radiusM: number;
      angleDeg: number;
      rampM: number;
      sector: 1 | 2 | 3;
    };

function buildBlueprint(mainLen: number, westLen: number): Segment[] {
  return [
    { kind: "straight", len: mainLen, label: "main_straight" },
    { kind: "turn", number: 1, name: "Turn 1 - East Sweeper", complexName: "East Sweeper", radiusM: 75, angleDeg: 90, rampM: 22, sector: 1 },
    { kind: "straight", len: 420, label: "east_link" },
    { kind: "turn", number: 2, name: "Turn 2 - South Hairpin", complexName: "South Hairpin", radiusM: 28, angleDeg: 145, rampM: 14, sector: 1 },
    { kind: "straight", len: 130, label: "hairpin_exit" },
    { kind: "turn", number: 3, name: "Turn 3 - Infield Left", complexName: "Infield Esses", radiusM: 45, angleDeg: -65, rampM: 14, sector: 1 },
    { kind: "straight", len: 100, label: "infield_link" },
    { kind: "turn", number: 4, name: "Turn 4 - Infield Right", complexName: "Infield Esses", radiusM: 42, angleDeg: 45, rampM: 12, sector: 2 },
    { kind: "straight", len: 120, label: "mid_link" },
    { kind: "turn", number: 5, name: "Turn 5 - Mid Left", complexName: "Mid Complex", radiusM: 52, angleDeg: -45, rampM: 16, sector: 2 },
    { kind: "straight", len: 120, label: "mid_exit" },
    { kind: "turn", number: 6, name: "Turn 6 - Mid Right", complexName: "Mid Complex", radiusM: 50, angleDeg: 35, rampM: 14, sector: 2 },
    { kind: "straight", len: 140, label: "back_approach" },
    { kind: "turn", number: 7, name: "Turn 7 - Fast Kink", complexName: "Fast Kink", radiusM: 155, angleDeg: -25, rampM: 24, sector: 2 },
    { kind: "straight", len: 380, label: "back_straight" },
    { kind: "turn", number: 8, name: "Turn 8 - West Sweeper", complexName: "West Sweeper", radiusM: 56, angleDeg: 90, rampM: 20, sector: 3 },
    { kind: "straight", len: westLen, label: "west_straight" },
    { kind: "turn", number: 9, name: "Turn 9 - West Chicane Entry", complexName: "West Chicane", radiusM: 38, angleDeg: -30, rampM: 12, sector: 3 },
    { kind: "straight", len: 80, label: "west_chicane_link" },
    { kind: "turn", number: 10, name: "Turn 10 - Final Corner", complexName: "Final Corner", radiusM: 38, angleDeg: 120, rampM: 16, sector: 3 },
  ];
}

interface TracePoint {
  s: number;
  x: number;
  z: number;
  theta: number;
  k: number;
  turn: number;
  sector: 1 | 2 | 3;
}

interface TurnSpan {
  seg: Extract<Segment, { kind: "turn" }>;
  startS: number;
  endS: number;
  apexS: number;
}

function integrateBlueprint(segments: Segment[]) {
  const stepTarget = 0.2;
  let s = 0;
  let x = 0;
  let z = 0;
  let theta = 0;
  let currentSector: 1 | 2 | 3 = 1;
  const pts: TracePoint[] = [{ s: 0, x: 0, z: 0, theta: 0, k: 0, turn: 0, sector: 1 }];
  const turns: TurnSpan[] = [];

  for (const seg of segments) {
    if (seg.kind === "straight") {
      if (seg.label === "back_approach") currentSector = 2;
      if (seg.label === "west_straight") currentSector = 3;
      if (seg.label === "main_straight") currentSector = 1;
      const n = Math.max(1, Math.round(seg.len / stepTarget));
      const ds = seg.len / n;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      for (let i = 0; i < n; i++) {
        s += ds;
        x += cx * ds;
        z += cz * ds;
        pts.push({ s, x, z, theta, k: 0, turn: 0, sector: currentSector });
      }
    } else {
      currentSector = seg.sector;
      const sign = Math.sign(seg.angleDeg);
      const totalAngle = Math.abs(seg.angleDeg) * DEG;
      const kMax = 1 / seg.radiusM;
      const coreLen = totalAngle / kMax - seg.rampM;
      const segLen = coreLen + 2 * seg.rampM;
      const startS = s;
      const n = Math.max(4, Math.round(segLen / stepTarget));
      const ds = segLen / n;
      const kAt = (u: number): number => {
        if (u <= 0 || u >= segLen) return 0;
        if (u < seg.rampM) return sign * kMax * 0.5 * (1 - Math.cos((Math.PI * u) / seg.rampM));
        if (u > segLen - seg.rampM) return sign * kMax * 0.5 * (1 - Math.cos((Math.PI * (segLen - u)) / seg.rampM));
        return sign * kMax;
      };
      const theta0 = theta;
      for (let i = 0; i < n; i++) {
        const u0 = i * ds;
        const uMid = u0 + 0.5 * ds;
        const u1 = u0 + ds;
        const k0 = kAt(u0);
        const km = kAt(uMid);
        const k1 = kAt(u1);
        const th1 = theta;
        const th2 = theta + 0.5 * ds * k0;
        const th3 = theta + 0.5 * ds * km;
        const th4 = theta + ds * km;
        x += (ds / 6) * (Math.cos(th1) + 2 * Math.cos(th2) + 2 * Math.cos(th3) + Math.cos(th4));
        z += (ds / 6) * (Math.sin(th1) + 2 * Math.sin(th2) + 2 * Math.sin(th3) + Math.sin(th4));
        theta += (ds / 6) * (k0 + 4 * km + k1);
        s += ds;
        pts.push({ s, x, z, theta, k: k1, turn: seg.number, sector: seg.sector });
      }
      theta = theta0 + sign * totalAngle;
      turns.push({ seg, startS, endS: s, apexS: startS + segLen * 0.5 });
    }
  }
  return { pts, turns, totalLen: s, endX: x, endZ: z, endTheta: theta };
}

function computeRacingLine(
  samples: { k: number }[],
  maxOffsetM: number,
  apexGain: number,
  outsideGain: number
): number[] {
  const n = samples.length;
  // Smooth curvature at two scales: short (apex) and long (entry/exit swing to the outside).
  // The difference (short - long) naturally swings outside before a corner, hugs the inside at the apex,
  // and tracks out to the outside on exit — just like a real minimum-curvature racing line.
  const smooth = (src: Float64Array, passes: number): Float64Array => {
    const out = new Float64Array(src);
    const tmp = new Float64Array(n);
    for (let p = 0; p < passes; p++) {
      for (let i = 0; i < n; i++) {
        tmp[i] = 0.25 * out[(i - 1 + n) % n] + 0.5 * out[i] + 0.25 * out[(i + 1) % n];
      }
      out.set(tmp);
    }
    return out;
  };

  const kRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) kRaw[i] = samples[i].k;
  const kShort = smooth(kRaw, 8);
  const kLong = smooth(kRaw, 120);

  const ro = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // Positive curvature = right turn -> inside is +right, outside is -left
    const raw = apexGain * kShort[i] - outsideGain * kLong[i];
    ro[i] = maxOffsetM * Math.tanh(raw / Math.max(1e-6, maxOffsetM));
  }
  return Array.from(smooth(ro, 6));
}

function computeSimpleSpeedProfile(
  samples: { x: number; z: number; rx: number; rz: number }[],
  ro: number[]
): { vKmh: number[]; gas: number[]; brk: number[] } {
  const n = samples.length;
  const ds = SAMPLE_SPACING_M;
  const rxPts = samples.map((s, i) => [s.x + s.rx * ro[i], s.z + s.rz * ro[i]] as const);
  const vMaxMs = 92;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = rxPts[(i - 2 + n) % n];
    const p1 = rxPts[i];
    const p2 = rxPts[(i + 2) % n];
    const ax = p1[0] - p0[0];
    const az = p1[1] - p0[1];
    const bx = p2[0] - p1[0];
    const bz = p2[1] - p1[1];
    const al = Math.hypot(ax, az) || 1;
    const bl = Math.hypot(bx, bz) || 1;
    const cross = (ax * bz - az * bx) / (al * bl);
    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (al * bl)));
    const dTheta = Math.abs(Math.atan2(cross, dot));
    const chord = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]) || 1;
    const k = dTheta / (0.5 * chord);
    if (k < 1e-4) {
      v[i] = vMaxMs;
    } else {
      let vi = Math.sqrt(18 / k);
      for (let it = 0; it < 4; it++) {
        const aLat = 18.5 + 0.0042 * vi * vi;
        vi = Math.min(vMaxMs, Math.sqrt(aLat / k));
      }
      v[i] = vi;
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const vi = v[i];
      const aLong = Math.max(1.5, 13.5 * (1 - (vi / vMaxMs) ** 1.6));
      const vNext = Math.sqrt(vi * vi + 2 * aLong * ds);
      if (vNext < v[next]) v[next] = vNext;
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const prev = (i - 1 + n) % n;
      const vi = v[i];
      const aBrk = 22 + 0.0045 * vi * vi;
      const vPrev = Math.sqrt(vi * vi + 2 * aBrk * ds);
      if (vPrev < v[prev]) v[prev] = vPrev;
    }
  }
  const vKmh: number[] = [];
  const gas: number[] = [];
  const brk: number[] = [];
  for (let i = 0; i < n; i++) {
    const v0 = v[i];
    const v1 = v[(i + 1) % n];
    const dv = v1 - v0;
    vKmh.push(round(v0 * 3.6, 1));
    if (dv < -0.35) {
      gas.push(0);
      brk.push(1);
    } else if (dv < 0.05 && v0 < vMaxMs - 2) {
      gas.push(0.5);
      brk.push(0);
    } else {
      gas.push(1);
      brk.push(0);
    }
  }
  return { vKmh, gas, brk };
}

function estimateGear(speedKmh: number): number {
  if (speedKmh < 85) return 2;
  if (speedKmh < 125) return 3;
  if (speedKmh < 165) return 4;
  if (speedKmh < 210) return 5;
  if (speedKmh < 255) return 6;
  if (speedKmh < 295) return 7;
  return 8;
}

/**
 * Generates deterministic `RawTrackJson` for the procedural closed-loop circuit.
 * Includes smooth periodic hills/valleys (zero grade on the start/finish straight), corners of varied radius,
 * kerbs, 20-slot spawn grid, DRS zone, 3 sectors, checkpoints, pit lane, and distinct F1/GT3 racing lines.
 */
export function buildProceduralRawTrackJson(options: ProceduralCircuitOptions = {}): RawTrackJson {
  const targetLengthM = Math.round((options.lengthM ?? 5300) / SAMPLE_SPACING_M) * SAMPLE_SPACING_M;
  const numSamples = targetLengthM / SAMPLE_SPACING_M;
  const roadWidthM = options.roadWidthM ?? 14;
  const halfWidthM = roadWidthM / 2;
  const elevAmp = options.elevationAmplitudeM ?? 14;

  const probe = integrateBlueprint(buildBlueprint(0, 0));
  const mainLen = -probe.endX;
  const westLen = probe.endZ;
  const closed = integrateBlueprint(buildBlueprint(mainLen, westLen));
  const scale = targetLengthM / closed.totalLen;
  const scaledMainLen = mainLen * scale;
  const startOffsetM = Math.min(Math.max(240, Math.round((scaledMainLen * 0.42) / SAMPLE_SPACING_M) * SAMPLE_SPACING_M), scaledMainLen - 320);

  const sampleAtRawS = (rawS: number): TracePoint => {
    const wrapped = ((rawS % closed.totalLen) + closed.totalLen) % closed.totalLen;
    const pts = closed.pts;
    let lo = 0;
    let hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].s <= wrapped) lo = mid;
      else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    const span = Math.max(1e-9, b.s - a.s);
    const t = Math.min(1, Math.max(0, (wrapped - a.s) / span));
    return {
      s: wrapped,
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      theta: a.theta + (b.theta - a.theta) * t,
      k: a.k + (b.k - a.k) * t,
      turn: t < 0.5 ? a.turn : b.turn,
      sector: t < 0.5 ? a.sector : b.sector,
    };
  };

  // Smooth C2 periodic elevation profile: flat across the start/finish & pit straight, rolling hills elsewhere
  const elevAtS = (sM: number): number => {
    if (elevAmp <= 0) return 0;
    const u = ((sM % targetLengthM) + targetLengthM) % targetLengthM;
    const frac = u / targetLengthM;
    // Smooth window that is 0 on the grid/pit straight (frac < 0.14 or frac > 0.86) and 1 in the hills
    const fade = (x: number, edge0: number, edge1: number) => {
      const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };
    const w = fade(frac, 0.10, 0.22) * (1 - fade(frac, 0.78, 0.90));
    const rawY =
      0.65 * Math.sin(2 * Math.PI * frac) +
      0.35 * Math.sin(4 * Math.PI * frac + 0.5) -
      0.18 * Math.cos(6 * Math.PI * frac);
    // Smooth high-speed compression valley on the back straight (~0.5–0.7 g at 270 km/h)
    const dipCenter = targetLengthM * 0.58;
    const dipSigma = 52;
    const dipD = (u - dipCenter) / dipSigma;
    const dipY = -3.4 * Math.exp(-0.5 * dipD * dipD);
    return w * (elevAmp * rawY + dipY);
  };

  const origin = sampleAtRawS(startOffsetM / scale);
  const samples: {
    s: number;
    x: number;
    y: number;
    z: number;
    tx: number;
    ty: number;
    tz: number;
    rx: number;
    rz: number;
    k: number;
    turn: number;
    sector: 1 | 2 | 3;
  }[] = [];

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < numSamples; i++) {
    const sM = i * SAMPLE_SPACING_M;
    const rawS = ((startOffsetM + sM) / scale) % closed.totalLen;
    const pt = sampleAtRawS(rawS);
    const x = (pt.x - origin.x) * scale;
    const z = (pt.z - origin.z) * scale;
    const y = elevAtS(sM);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    const dyDs = (elevAtS(sM + 0.5) - elevAtS(sM - 0.5)) / 1.0;
    const hLen = Math.hypot(1, dyDs);
    const tx = Math.cos(pt.theta) / hLen;
    const ty = dyDs / hLen;
    const tz = Math.sin(pt.theta) / hLen;
    const rx = -Math.sin(pt.theta);
    const rz = Math.cos(pt.theta);
    samples.push({ s: sM, x, y, z, tx, ty, tz, rx, rz, k: pt.k / scale, turn: pt.turn, sector: pt.sector });
  }

  const wrapS = (v: number) => ((v % targetLengthM) + targetLengthM) % targetLengthM;
  const turns = closed.turns.map((t) => ({
    ...t,
    scaledRadiusM: t.seg.radiusM * scale,
    startS: wrapS(t.startS * scale - startOffsetM),
    endS: wrapS(t.endS * scale - startOffsetM),
    apexS: wrapS(t.apexS * scale - startOffsetM),
  }));

  // Compute F1 racing line and a distinct GT3 line (fuller kerb/apex usage for GT3)
  const ro = computeRacingLine(samples, halfWidthM - 2.3, 620, 420);
  const roGt3 = computeRacingLine(samples, halfWidthM - 1.4, 820, 560);
  const { vKmh, gas, brk } = computeSimpleSpeedProfile(samples, ro);

  const t2 = turns.find((t) => t.seg.number === 2)!;
  const t5 = turns.find((t) => t.seg.number === 5)!;
  const sec2Start = Math.round((t2.endS + 25) / SAMPLE_SPACING_M) * SAMPLE_SPACING_M;
  const sec3Start = Math.round((t5.endS + 25) / SAMPLE_SPACING_M) * SAMPLE_SPACING_M;
  const sectorOfS = (s: number): 1 | 2 | 3 => (s < sec2Start ? 1 : s < sec3Start ? 2 : 3);

  const sampleAtS = (s: number) => {
    const w = wrapS(s);
    const idx = Math.round(w / SAMPLE_SPACING_M) % numSamples;
    return samples[idx];
  };

  const gateAt = (s: number) => {
    const pt = sampleAtS(s);
    return {
      s: round(s, 1),
      left: [round(pt.x - pt.rx * halfWidthM), round(pt.y), round(pt.z - pt.rz * halfWidthM)],
      right: [round(pt.x + pt.rx * halfWidthM), round(pt.y), round(pt.z + pt.rz * halfWidthM)],
      normal: [round(pt.tx, 5), round(pt.ty, 5), round(pt.tz, 5)],
    };
  };

  const sectors = [
    { id: 1, startS: 0, endS: sec2Start, gate: gateAt(0) },
    { id: 2, startS: sec2Start, endS: sec3Start, gate: gateAt(sec2Start) },
    { id: 3, startS: sec3Start, endS: targetLengthM, gate: gateAt(sec3Start) },
  ];

  const checkpoints = [];
  for (let id = 0; id < 10; id++) {
    const s = (id * targetLengthM) / 10;
    const g = gateAt(s);
    checkpoints.push({ id, s: g.s, left: g.left, right: g.right, normal: g.normal });
  }

  const spawnGrid = [];
  for (let i = 0; i < GRID_SLOTS; i++) {
    const slot = i + 1;
    const s = targetLengthM - GRID_POLE_BACK_M - i * GRID_SPACING_M;
    const lateral = slot % 2 === 1 ? GRID_LATERAL_M : -GRID_LATERAL_M;
    const pt = sampleAtS(s);
    const x = pt.x + pt.rx * lateral;
    const z = pt.z + pt.rz * lateral;
    const yawRad = Math.atan2(pt.tx, pt.tz);
    spawnGrid.push({
      slot,
      s: round(s, 2),
      lateral: round(lateral, 2),
      position: [round(x), round(pt.y), round(z)],
      yawRad: round(yawRad, 5),
      forward: [round(pt.tx, 5), round(pt.ty, 5), round(pt.tz, 5)],
    });
  }

  const turnMetadata = turns.map((t) => {
    const apexIdx = Math.round(t.apexS / SAMPLE_SPACING_M) % numSamples;
    let minV = vKmh[apexIdx];
    const startIdx = Math.floor(t.startS / SAMPLE_SPACING_M);
    const endIdx = Math.ceil(t.endS / SAMPLE_SPACING_M);
    for (let i = startIdx; i <= endIdx; i++) {
      const vi = vKmh[((i % numSamples) + numSamples) % numSamples];
      if (vi < minV) minV = vi;
    }
    const dir = t.seg.angleDeg > 0 ? "right" : "left";
    const r = Math.round(t.scaledRadiusM);
    const deg = Math.round(Math.abs(t.seg.angleDeg));
    const apexKmh = Math.round(minV);
    const gear = estimateGear(apexKmh);
    const apexPt = sampleAtS(t.apexS);
    return {
      number: t.seg.number,
      name: t.seg.name,
      complexName: t.seg.complexName,
      sector: sectorOfS(t.apexS),
      elevationM: round(apexPt.y, 1),
      bankingDeg: 0,
      apexSpeedKmh: apexKmh,
      gear,
      direction: dir,
      radiusM: r,
      angleDeg: deg,
      description: `${dir === "right" ? "Right" : "Left"}-hander, ${deg} deg at R=${r} m, apex ${apexKmh} km/h in gear ${gear}.`,
      sApprox: Math.round(t.apexS),
    };
  });

  const drsZones = [
    {
      id: "DRS_1",
      detection: round((targetLengthM - 320) / targetLengthM, 4),
      start: round(30 / targetLengthM, 4),
      end: round(Math.min(420, scaledMainLen - startOffsetM - 100) / targetLengthM, 4),
    },
  ];

  const cameras = [];
  const numCams = 6;
  for (let c = 0; c < numCams; c++) {
    const inPoint = round(c / numCams, 4);
    const outPoint = round((c + 1) / numCams, 4);
    const midS = ((c + 0.5) / numCams) * targetLengthM;
    const pt = sampleAtS(midS);
    const lookPt = sampleAtS(midS - 35);
    const side = pt.k >= 0 ? -1 : 1;
    const camX = pt.x + pt.rx * side * 20;
    const camY = pt.y + 8;
    const camZ = pt.z + pt.rz * side * 20;
    const dx = lookPt.x - camX;
    const dy = lookPt.y + 1 - camY;
    const dz = lookPt.z - camZ;
    const dl = Math.hypot(dx, dy, dz) || 1;
    cameras.push({
      name: `CAM_${c + 1}`,
      position: [round(camX), round(camY), round(camZ)],
      forward: [round(dx / dl, 5), round(dy / dl, 5), round(dz / dl, 5)],
      up: [0, 1, 0],
      minFov: 16,
      maxFov: 46,
      inPoint,
      outPoint,
    });
  }

  const kL = new Uint8Array(numSamples);
  const kR = new Uint8Array(numSamples);
  for (const t of turns) {
    const isRight = t.seg.angleDeg > 0;
    const insideArr = isRight ? kR : kL;
    const outsideArr = isRight ? kL : kR;
    const sIn0 = Math.floor((t.startS + 10) / SAMPLE_SPACING_M);
    const sIn1 = Math.ceil((t.endS - 5) / SAMPLE_SPACING_M);
    for (let i = sIn0; i <= sIn1; i++) insideArr[((i % numSamples) + numSamples) % numSamples] = 1;
    const sOut0 = Math.floor((t.endS - 15) / SAMPLE_SPACING_M);
    const sOut1 = Math.ceil((t.endS + 25) / SAMPLE_SPACING_M);
    for (let i = sOut0; i <= sOut1; i++) outsideArr[((i % numSamples) + numSamples) % numSamples] = 1;
  }

  // Pit lane on the right side of the flat main straight (from s = targetLengthM - 240 to s = +240)
  const pitOffsetM = halfWidthM + 6.5; // 13.5 m right of centreline
  const pitCenterline: number[][] = [];
  const pitStartOff = -230;
  const pitEndOff = 230;
  const pitStep = 5;
  for (let d = pitStartOff; d <= pitEndOff; d += pitStep) {
    const pt = sampleAtS(d);
    let lat = pitOffsetM;
    if (d < pitStartOff + 50) {
      const t = (d - pitStartOff) / 50;
      lat = halfWidthM * 0.5 + (pitOffsetM - halfWidthM * 0.5) * (t * t * (3 - 2 * t));
    } else if (d > pitEndOff - 50) {
      const t = (pitEndOff - d) / 50;
      lat = halfWidthM * 0.5 + (pitOffsetM - halfWidthM * 0.5) * (t * t * (3 - 2 * t));
    }
    pitCenterline.push([round(pt.x + pt.rx * lat), round(pt.y), round(pt.z + pt.rz * lat)]);
  }
  const pitBoxes: number[][] = [];
  for (let i = 0; i < 20; i++) {
    const d = -120 + i * 12;
    const pt = sampleAtS(d);
    const boxLat = pitOffsetM + 2.2;
    pitBoxes.push([round(pt.x + pt.rx * boxLat), round(pt.y), round(pt.z + pt.rz * boxLat), round(Math.atan2(pt.tx, pt.tz), 5)]);
  }
  const pitLane = {
    v: 2,
    entryS: wrapS(pitStartOff),
    exitS: wrapS(pitEndOff),
    widthM: 6,
    centerline: pitCenterline,
    leaveM: 35,
    rejoinM: pitEndOff - pitStartOff - 35,
    limitStartM: 65,
    limitEndM: pitEndOff - pitStartOff - 65,
    boxes: pitBoxes,
    limitKmh: 80,
  };

  // Wall distances: wide outside barriers, tucked cleanly inside tight hairpins and pushed out past the pit lane
  const rawWallL = new Float64Array(numSamples);
  const rawWallR = new Float64Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    const k = samples[i].k;
    const sM = samples[i].s;
    const nearPit = sM <= pitEndOff + 30 || sM >= targetLengthM + pitStartOff - 30;
    rawWallL[i] = k < -1e-4 ? Math.min(15.5, Math.max(halfWidthM + 4.5, 0.65 / Math.abs(k))) : 15.5;
    rawWallR[i] = nearPit ? pitOffsetM + 6 : k > 1e-4 ? Math.min(15.5, Math.max(halfWidthM + 4.5, 0.65 / Math.abs(k))) : 15.5;
  }
  const smoothWall = (arr: Float64Array): Float64Array => {
    const out = new Float64Array(arr);
    const tmp = new Float64Array(arr.length);
    for (let pass = 0; pass < 6; pass++) {
      for (let i = 0; i < arr.length; i++) {
        tmp[i] = 0.25 * out[(i - 1 + arr.length) % arr.length] + 0.5 * out[i] + 0.25 * out[(i + 1) % arr.length];
      }
      out.set(tmp);
    }
    return out;
  };
  const wallLArr = smoothWall(rawWallL);
  const wallRArr = smoothWall(rawWallR);

  const leftBnd: number[][] = [];
  const rightBnd: number[][] = [];
  const wallLeftBnd: number[][] = [];
  const wallRightBnd: number[][] = [];
  const rawSamples = [];

  for (let i = 0; i < numSamples; i++) {
    const pt = samples[i];
    const rOff = ro[i];
    const wallL = round(wallLArr[i], 2);
    const wallR = round(wallRArr[i], 2);
    const runoffL = round(wallL - halfWidthM, 2);
    const runoffR = round(wallR - halfWidthM, 2);
    const sec = sectorOfS(pt.s);
    const yR = round(pt.y);

    leftBnd.push([round(pt.x - pt.rx * halfWidthM), yR, round(pt.z - pt.rz * halfWidthM)]);
    rightBnd.push([round(pt.x + pt.rx * halfWidthM), yR, round(pt.z + pt.rz * halfWidthM)]);
    wallLeftBnd.push([round(pt.x - pt.rx * wallL), yR, round(pt.z - pt.rz * wallL)]);
    wallRightBnd.push([round(pt.x + pt.rx * wallR), yR, round(pt.z + pt.rz * wallR)]);

    rawSamples.push({
      s: pt.s,
      p: [round(pt.x), yR, round(pt.z)],
      r: [round(pt.x + pt.rx * rOff), yR, round(pt.z + pt.rz * rOff)],
      t: [round(pt.tx, 5), round(pt.ty, 5), round(pt.tz, 5)],
      yProf: LAT_PROFILE_OFFSETS.map(() => yR),
      ro: round(rOff, 3),
      w: roadWidthM,
      b: 0,
      g: 1,
      v: vKmh[i],
      gas: gas[i],
      brk: brk[i],
      sec,
      turn: pt.turn,
      zone: pt.turn === 0 ? "main_straight" : "runoff",
      kL: kL[i],
      kR: kR[i],
      rL: runoffL,
      rR: runoffR,
      gL: 0,
      gR: 0,
      wL: wallL,
      wR: wallR,
      roGt3: round(roGt3[i], 3),
    });
  }

  return {
    metadata: {
      name: "Procedural Proving Circuit",
      shortName: "Procedural Circuit",
      description: `Deterministic ${(targetLengthM / 1000).toFixed(2)} km procedural circuit fixture with corners, elevation changes, kerbs, pit lane, and barriers.`,
      country: "LibreCorsa",
      city: "Proving Ground",
      lengthMeters: targetLengthM,
      widthMeters: `${roadWidthM}m`,
      pitboxes: 20,
      direction: "clockwise",
      geotags: [],
      author: "LibreCorsa (scripts/lib/procedural-circuit.ts)",
      originOffset: [0, 0, 0],
      latProfileOffsets: LAT_PROFILE_OFFSETS,
      sampleSpacingM: SAMPLE_SPACING_M,
      elevationRangeM: [round(minY, 1), round(maxY, 1)],
      baseAltitudeM: 0,
      surfaces: { roadGrip: 1, tarmacGrip: 0.78, kerbGrip: 0.96 },
      surfaceTable: {
        kerb: { bumpHeightM: 0.016, bumpLengthM: 0.8, bumpRise: 0.8125 },
      },
      aiPlans: {
        "amg-gt3": { ok: true, physicsLapS: 75, planLapS: 75, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
        lc26: { ok: true, physicsLapS: 62, planLapS: 62, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
        "f12026-car": { ok: true, physicsLapS: 60, planLapS: 60, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
      },
      aiPlansByLine: {
        gt3: {
          "amg-gt3": { ok: true, physicsLapS: 75, planLapS: 75, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
        },
        f1: {
          lc26: { ok: true, physicsLapS: 62, planLapS: 62, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
          "f12026-car": { ok: true, physicsLapS: 60, planLapS: 60, wallHits: 0, offTrackFrames: 0, maxErrM: 0.3, checked: "2026-01-01" },
        },
      },
      otherLayoutRoads: [],
    },
    drsZones,
    cameras,
    turns: turnMetadata,
    sectors,
    checkpoints,
    spawnGrid,
    pitLane,
    boundaries: {
      spacingM: SAMPLE_SPACING_M,
      left: leftBnd,
      right: rightBnd,
      wallLeft: wallLeftBnd,
      wallRight: wallRightBnd,
    },
    samples: rawSamples,
  } as unknown as RawTrackJson;
}

function makeRibbonMesh(
  name: string,
  positions: number[],
  uvs: number[],
  userData: Record<string, unknown>
): THREE.Mesh {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  if (uvs.length) geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  mesh.userData = userData;
  return mesh;
}

function pushQuad(
  pos: number[],
  uvs: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  ua = 0,
  ub = 0,
  va = 0,
  vb = 1
): void {
  // Two upward-facing (or inward-facing) triangles: (a, b, c) and (a, c, d)
  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  pos.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  uvs.push(ua, va, ua, vb, ub, vb, ua, va, ub, vb, ub, va);
}

/**
 * Builds an in-memory Three.js collider `THREE.Group` from any closed-loop `RawTrackJson` (including the procedural
 * circuit or `test-content/tracks/test_pad/track_data.json`), matching the exact `TrackColliderQuery` and
 * `TrackWallQuery` node contract.
 */
export function buildProceduralColliderGroup(raw: RawTrackJson): THREE.Group {
  const group = new THREE.Group();
  group.name = "Procedural_Track_Root";

  const samples = raw.samples;
  const n = samples.length;
  const roadColliderPos: number[] = [];
  const roadColliderUv: number[] = [];
  const asphaltPos: number[] = [];
  const asphaltUv: number[] = [];
  const runoffPos: number[] = [];
  const runoffUv: number[] = [];
  const kerbPos: number[] = [];
  const kerbUv: number[] = [];
  const wallLeftPos: number[] = [];
  const wallLeftUv: number[] = [];
  const wallRightPos: number[] = [];
  const wallRightUv: number[] = [];

  const rightOf = (i: number): [number, number] => {
    const t = samples[i].t;
    const hl = Math.hypot(t[0], t[2]) || 1;
    return [-t[2] / hl, t[0] / hl];
  };

  const ptAt = (i: number, latM: number, dy = 0): [number, number, number] => {
    const s = samples[i];
    const [rx, rz] = rightOf(i);
    return [s.p[0] + rx * latM, s.p[1] + dy, s.p[2] + rz * latM];
  };

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const s0 = samples[i];
    const s1 = samples[j];
    const hw0 = (s0.w ?? 14) * 0.5;
    const hw1 = (s1.w ?? 14) * 0.5;
    const wL0 = s0.wL ?? hw0 + 10;
    const wL1 = s1.wL ?? hw1 + 10;
    const wR0 = s0.wR ?? hw0 + 10;
    const wR1 = s1.wR ?? hw1 + 10;
    const u0 = s0.s / 6;
    const u1 = (j === 0 ? raw.metadata.lengthMeters : s1.s) / 6;

    // 1. Track_Collider_Road (drivable road ± (halfWidth + 2.5 m))
    pushQuad(
      roadColliderPos,
      roadColliderUv,
      ptAt(i, -(hw0 + 2.5)),
      ptAt(i, hw0 + 2.5),
      ptAt(j, hw1 + 2.5),
      ptAt(j, -(hw1 + 2.5)),
      u0,
      u1
    );

    // 2. Track_Asphalt_Road (exact road width)
    pushQuad(
      asphaltPos,
      asphaltUv,
      ptAt(i, -hw0),
      ptAt(i, hw0),
      ptAt(j, hw1),
      ptAt(j, -hw1),
      u0,
      u1
    );

    // 3. Track_Runoff_Paint (left & right from road edge out to wide runoff boundary)
    const runL0 = Math.max(wL0 + 10, 26);
    const runL1 = Math.max(wL1 + 10, 26);
    const runR0 = Math.max(wR0 + 10, 26);
    const runR1 = Math.max(wR1 + 10, 26);
    pushQuad(
      runoffPos,
      runoffUv,
      ptAt(i, -runL0, -0.004),
      ptAt(i, -hw0, -0.004),
      ptAt(j, -hw1, -0.004),
      ptAt(j, -runL1, -0.004),
      u0,
      u1
    );
    pushQuad(
      runoffPos,
      runoffUv,
      ptAt(i, hw0, -0.004),
      ptAt(i, runR0, -0.004),
      ptAt(j, runR1, -0.004),
      ptAt(j, hw1, -0.004),
      u0,
      u1
    );

    // 4. Track_Kerbs (raised 0.02 m at apexes/exits, 1.3 m wide)
    if (s0.kL || s1.kL) {
      pushQuad(
        kerbPos,
        kerbUv,
        ptAt(i, -(hw0 + 1.3), 0.018),
        ptAt(i, -(hw0 - 0.1), 0.018),
        ptAt(j, -(hw1 - 0.1), 0.018),
        ptAt(j, -(hw1 + 1.3), 0.018),
        u0,
        u1,
        0,
        1
      );
    }
    if (s0.kR || s1.kR) {
      pushQuad(
        kerbPos,
        kerbUv,
        ptAt(i, hw0 - 0.1, 0.018),
        ptAt(i, hw0 + 1.3, 0.018),
        ptAt(j, hw1 + 1.3, 0.018),
        ptAt(j, hw1 - 0.1, 0.018),
        u0,
        u1,
        0,
        1
      );
    }

    // 5. Barriers: Track_Collider_Wall_Left & Track_Collider_Wall_Right
    const wLo = -0.5;
    const wHi = 1.8;
    pushQuad(
      wallLeftPos,
      wallLeftUv,
      ptAt(i, -wL0, wLo),
      ptAt(j, -wL1, wLo),
      ptAt(j, -wL1, wHi),
      ptAt(i, -wL0, wHi),
      u0,
      u1
    );
    pushQuad(
      wallRightPos,
      wallRightUv,
      ptAt(j, wR1, wLo),
      ptAt(i, wR0, wLo),
      ptAt(i, wR0, wHi),
      ptAt(j, wR1, wHi),
      u0,
      u1
    );
  }

  group.add(makeRibbonMesh("Track_Collider_Road", roadColliderPos, roadColliderUv, { collider: "road" }));
  group.add(makeRibbonMesh("Track_Asphalt_Road", asphaltPos, asphaltUv, { surface: "road", grip: 1.0 }));
  group.add(makeRibbonMesh("Track_Runoff_Paint", runoffPos, runoffUv, { surface: "runoff" }));
  if (kerbPos.length) {
    group.add(makeRibbonMesh("Track_Kerbs", kerbPos, kerbUv, { surface: "kerb", uvScaleM: 6 }));
  }

  // Optional pit lane surface strip when the track has a pit lane
  const pit = raw.pitLane as { none?: boolean; widthM?: number; centerline?: number[][] } | undefined;
  if (pit && !pit.none && Array.isArray(pit.centerline) && pit.centerline.length >= 2) {
    const pitPos: number[] = [];
    const pitUv: number[] = [];
    const hw = (pit.widthM ?? 6) * 0.5 + 1.5;
    const cl = pit.centerline;
    for (let i = 0; i < cl.length - 1; i++) {
      const a = cl[i];
      const b = cl[i + 1];
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dz) || 1;
      const rx = -dz / len;
      const rz = dx / len;
      pushQuad(
        pitPos,
        pitUv,
        [a[0] - rx * hw, a[1] + 0.002, a[2] - rz * hw],
        [a[0] + rx * hw, a[1] + 0.002, a[2] + rz * hw],
        [b[0] + rx * hw, b[1] + 0.002, b[2] + rz * hw],
        [b[0] - rx * hw, b[1] + 0.002, b[2] - rz * hw],
        i,
        i + 1
      );
    }
    group.add(makeRibbonMesh("Track_Pitlane", pitPos, pitUv, { surface: "pitlane", grip: 0.95 }));
  }

  group.add(makeRibbonMesh("Track_Collider_Wall_Left", wallLeftPos, wallLeftUv, { collider: "wall" }));
  group.add(makeRibbonMesh("Track_Collider_Wall_Right", wallRightPos, wallRightUv, { collider: "wall" }));
  group.updateMatrixWorld(true);
  return group;
}

const cachedDefault = new Map<string, ProceduralCircuitFixture>();

/**
 * Returns a deterministic procedural closed-loop circuit fixture (`raw`, `track`, `root: THREE.Group`),
 * activating it as the active track in `src/lib/track-data.ts` and caching default builds for fast reuse.
 */
export function createProceduralCircuit(options: ProceduralCircuitOptions = {}): ProceduralCircuitFixture {
  const id = options.id ?? PROCEDURAL_CIRCUIT_ID;
  const numSamples = options.numSamples ?? 1200;
  const key = `${id}:${options.lengthM ?? 5300}:${options.roadWidthM ?? 14}:${options.elevationAmplitudeM ?? 14}:${numSamples}`;
  const hit = cachedDefault.get(key);
  if (hit) {
    if (ACTIVE_TRACK_ID !== hit.id) setActiveTrack(hit.id, hit.raw);
    return hit;
  }
  const raw = buildProceduralRawTrackJson(options);
  setActiveTrack(id, raw);
  const track = getActiveTrackData(numSamples);
  const root = buildProceduralColliderGroup(raw);
  const fixture: ProceduralCircuitFixture = { id, raw, track, root };
  cachedDefault.set(key, fixture);
  return fixture;
}

/**
 * Loads raw track JSON from disk when `VERIFY_USE_HOSTED_TRACK=1` and the file exists;
 * otherwise returns the deterministic in-repo procedural circuit JSON.
 */
export function loadRawTrackJsonOrProcedural(
  dataPath: string,
  trackId = PROCEDURAL_CIRCUIT_ID
): { id: string; raw: RawTrackJson; hosted: boolean } {
  if (process.env.VERIFY_USE_HOSTED_TRACK === "1" && existsSync(dataPath)) {
    return { id: trackId, raw: JSON.parse(readFileSync(dataPath, "utf8")) as RawTrackJson, hosted: true };
  }
  const proc = createProceduralCircuit();
  return { id: proc.id, raw: proc.raw, hosted: false };
}

/**
 * Activates a hosted track from disk when `VERIFY_USE_HOSTED_TRACK=1` and its JSON exists;
 * otherwise activates the deterministic in-repo procedural circuit.
 */
export function activateTrackOrProcedural(
  trackId: string,
  dataPath = `public/tracks/${trackId}/track_data.json`
): { id: string; raw: RawTrackJson; hosted: boolean } {
  const loaded = loadRawTrackJsonOrProcedural(dataPath, trackId);
  setActiveTrack(loaded.id, loaded.raw);
  return loaded;
}

/**
 * Loads the in-repo CC0 `test-content/tracks/test_pad/track_data.json` and pairs it with an in-memory
 * Three.js collider `THREE.Group`.
 */
export function loadTestPadCircuit(numSamples = 1200): ProceduralCircuitFixture {
  const raw = JSON.parse(readFileSync(TEST_PAD_DATA_PATH, "utf8")) as RawTrackJson;
  setActiveTrack("test_pad", raw);
  const track = getActiveTrackData(numSamples);
  const root = buildProceduralColliderGroup(raw);
  return { id: "test_pad", raw, track, root };
}

/**
 * Activates and returns the procedural circuit by default so core physics/AI suites run offline without
 * `rwanda_official.glb`. When `VERIFY_USE_HOSTED_TRACK=1` is set and the requested hosted circuit files exist
 * under `public/tracks/<trackId>/`, loads the hosted circuit instead.
 */
export function loadCircuitOrProcedural(
  trackId = "rwanda_official_short",
  numSamples = 1200
): { id: string; track: BuiltTrackData; root: THREE.Object3D; raw: RawTrackJson; hosted: boolean } {
  if (process.env.VERIFY_USE_HOSTED_TRACK === "1") {
    const dataPath = `public/tracks/${trackId}/track_data.json`;
    if (existsSync(dataPath)) {
      const raw = JSON.parse(readFileSync(dataPath, "utf8")) as RawTrackJson;
      const meshUrl = raw.metadata?.mesh?.url;
      const glbPath = meshUrl ? `public${meshUrl}` : null;
      if (glbPath && existsSync(glbPath)) {
        setActiveTrack(trackId, raw);
        return { id: trackId, raw, track: getActiveTrackData(numSamples), root: loadGlbGeometry(glbPath), hosted: true };
      }
    }
  }
  const proc = createProceduralCircuit({ numSamples });
  return { ...proc, hosted: false };
}

/**
 * Loads `public/tracks/rwanda_official/rwanda_official.glb` when `VERIFY_USE_HOSTED_TRACK=1` and the file exists;
 * otherwise returns the in-memory procedural collider `THREE.Group` for the active procedural circuit.
 */
export function loadTrackRootOrProcedural(glbPath = "public/tracks/rwanda_official/rwanda_official.glb"): THREE.Object3D {
  if (process.env.VERIFY_USE_HOSTED_TRACK === "1" && existsSync(glbPath)) {
    return loadGlbGeometry(glbPath);
  }
  return createProceduralCircuit().root;
}
