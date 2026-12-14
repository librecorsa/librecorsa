/**
 * Real-car telemetry benchmarks for the V4 physics, by class: what a lap of each class shows, the local logs found
 * for it, and a log's numbers against them.
 *
 *   npx tsx scripts/physics/v4-telemetry-bench.ts --list
 *   npx tsx scripts/physics/v4-telemetry-bench.ts --ld <file.ld|file.csv> --car <vehicle> [--circuit id] [--lap n]
 *       [--ldx <file.ldx>] [--openf1-out <lap.json>] [--strict]
 *   npx tsx scripts/physics/v4-telemetry-bench.ts --imsa <time_cards.csv>
 *
 * `--ld` reads a MoTeC log (`.ld` with the `.ldx` beside it for the laps, or a MoTeC CSV export with its beacon
 * markers; the fastest lap unless `--lap`), measures it (motec-ld-parser.ts) and compares it with the car's class
 * benchmark, and with the circuit's numbers when the class has them (`--circuit`, else the log's venue or file name).
 * `--openf1-out` writes the lap's speed trace in the shape compare-real-lap.ts reads. `--strict` exits 1 when a number
 * is out of its tolerance. `--imsa` prints an IMSA time cards file's best laps by class and maker.
 *
 * Logs are local reference data and never part of the repository: looked for under MOTEC_DIR, under REALISM_REF
 * (`../_realism-ref` unless set) in `motec/` and `telemetry/`, and in ~/Downloads/librecorsa-motec-telemetry-bundle-v2,
 * then ~/Downloads/librecorsa-motec-telemetry-bundle.
 * `--list` runs (and exits 0) with none of them there.
 *
 * Where the numbers come from (each entry's `basis`, each circuit's `source`):
 *  - F1: one qualifying lap per circuit (Las Vegas 2025 a dry FP2 lap: its qualifying was wet), OpenF1 car data at
 *    20 Hz as MoTeC logs. OpenF1 has no accelerometer: the g channels are derived from speed and position, so they
 *    are noisier than a logger's. Lateral g is the most held for 1 s, braking g the 95th percentile of a speed bin,
 *    both as extractTelemetryMetrics measures them, so a sim log run through it compares like for like. Another
 *    derivation of the same laps (instant peaks, whole-lap percentiles) differs by up to 30 % (2025 Spielberg
 *    braking: 6.45 g against 4.89 g here); lap times and top speeds agree exactly. Read the g numbers as this
 *    extractor's, not as the cars' true g.
 *  - GT3: the reference GT3 logs (Valencia, scripts/lib/gt3-reference.ts), and IMSA GTD Pro lap times (GT3 cars), 2024.
 *  - GTE: IMSA GTLM lap times, 2021 (Road America from the dry practice 2: its qualifying was wet).
 *  Laps under green and laps ending at the chequered flag count; in-laps, yellows and laps over 1.25 × the best don't.
 *  - LMDh: IMSA GTP lap times, 2024. A lap time window runs from 1 % under the session's best to 1 % over its slowest
 *    maker's best.
 * Numbers marked "estimate" are class envelopes no log in hand has measured yet.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { GT3_REF } from "../lib/gt3-reference";
import {
  extractTelemetryMetrics,
  fastestLap,
  lapRangesFromLdx,
  parseMotecCsv,
  parseMotecLd,
  parseMotecLdx,
  toOpenF1Lap,
  type LapRange,
  type MotecLog,
  type SpeedBins,
  type TelemetryMetrics,
} from "./motec-ld-parser";

// ---- benchmarks

/** A value with its tolerance (±%), or a range a class falls in */
export type BenchValue = { value: number; tolPct?: number } | { min: number; max: number };

/** One circuit's numbers for a class: a real lap's */
export interface CircuitRef {
  lapTimeS?: BenchValue;
  topSpeedKmh?: BenchValue;
  peakLateralG?: BenchValue;
  peakBrakingG?: BenchValue;
  limiterRpm?: BenchValue;
  /** Car, session and date the numbers are from */
  source: string;
}

export interface BenchmarkRef {
  /** [km/h, g] by 18 km/h bin */
  lateralG?: readonly (readonly [number, number])[];
  brakingG?: readonly (readonly [number, number])[];
  throttleG?: readonly (readonly [number, number])[];
  /** Across the bins of a lap: the most it shows */
  peakLateralG?: BenchValue;
  peakBrakingG?: BenchValue;
  topSpeedKmh?: BenchValue;
  limiterRpm?: BenchValue;
  rpmPerMs?: Readonly<Record<number, number>>;
  /** Combined engine + hybrid power the class may use (kW): a note for the physics' power check, not read from a log */
  maxSystemPowerKw?: number;
  /** By circuit id: these take the place of the class's own numbers on that circuit */
  circuits?: Readonly<Record<string, CircuitRef>>;
  /** Tolerance for the binned and per-gear numbers (±%) */
  tolPct: number;
}

export type TelemetrySource = "motec-ld" | "motec-csv" | "openf1-json" | "imsa-timecards";

export interface ClassBenchmark {
  id: "f1-2026" | "f1-2025" | "gt3" | "gte" | "lmdh";
  label: string;
  cars: readonly string[];
  /** Circuits to look for logs of (matched against file names and venues) */
  circuits: readonly string[];
  sources: readonly TelemetrySource[];
  ref: BenchmarkRef;
  /** Where the numbers come from */
  basis: string;
}

/** A real F1 lap's numbers: lap time ±2 %, top speed ±3 %, g ±10 % (as this extractor measures it), limiter ±3 % */
const f1Lap = (lapTimeS: number, topSpeedKmh: number, latG: number, brakingG: number, limiterRpm: number, source: string): CircuitRef => ({
  lapTimeS: { value: lapTimeS, tolPct: 2 },
  topSpeedKmh: { value: topSpeedKmh, tolPct: 3 },
  peakLateralG: { value: latG, tolPct: 10 },
  peakBrakingG: { value: brakingG, tolPct: 10 },
  limiterRpm: { value: limiterRpm, tolPct: 3 },
  source,
});

/** A lap time window: 1 % under the session's best to 1 % over its slowest maker's best */
const lapWindow = (best: number, slowest: number): BenchValue => ({ min: Number((best * 0.99).toFixed(3)), max: Number((slowest * 1.01).toFixed(3)) });

export const V4_CLASS_BENCHMARKS: readonly ClassBenchmark[] = [
  {
    id: "f1-2026",
    label: "Formula 1, 2026",
    cars: ["lc26", "f12026-car"],
    circuits: ["las_vegas", "monaco", "spielberg", "monza"],
    sources: ["motec-ld", "motec-csv", "openf1-json"],
    ref: {
      // Across the three laps below, 5 % either side
      peakLateralG: { min: 3.5, max: 4.2 },
      peakBrakingG: { min: 3.6, max: 4.5 },
      topSpeedKmh: { min: 275, max: 365 },
      limiterRpm: { min: 11700, max: 12850 },
      circuits: {
        spielberg: f1Lap(66.113, 329, 4.01, 3.81, 12474, "#63, 2026 Austrian GP qualifying, lap 19, 27 Jun 2026"),
        monaco: f1Lap(72.051, 288.9, 3.73, 4.27, 12310, "#12, 2026 Monaco GP qualifying, lap 27, 6 Jun 2026"),
        las_vegas: f1Lap(93.893, 351.0, 3.76, 4.22, 12058, "#12, 2026 Las Vegas GP qualifying, lap 25, 21 Nov 2026"),
      },
      tolPct: 10,
    },
    basis: "real 2026 qualifying laps (OpenF1 car data, 20 Hz)",
  },
  {
    id: "f1-2025",
    label: "Formula 1, 2025",
    cars: ["lc25"],
    circuits: ["jeddah", "las_vegas", "monaco", "spielberg"],
    sources: ["motec-ld", "motec-csv", "openf1-json"],
    ref: {
      peakLateralG: { min: 3.75, max: 5.5 },
      peakBrakingG: { min: 3.5, max: 5.65 },
      topSpeedKmh: { min: 275, max: 360 },
      limiterRpm: { min: 11800, max: 12700 },
      circuits: {
        jeddah: f1Lap(87.294, 338.0, 4.02, 3.71, 12135, "#1, 2025 Saudi Arabian GP qualifying, lap 18, 19 Apr 2025"),
        las_vegas: f1Lap(93.602, 343.0, 4.24, 4.45, 12164, "#4, 2025 Las Vegas GP practice 2 (dry), lap 10, 21 Nov 2025"),
        monaco: f1Lap(69.954, 288.8, 3.97, 5.37, 12320, "#4, 2025 Monaco GP qualifying, lap 26, 24 May 2025"),
        spielberg: f1Lap(63.971, 324.0, 5.24, 4.89, 12214, "#4, 2025 Austrian GP qualifying, lap 17, 28 Jun 2025"),
      },
      tolPct: 10,
    },
    basis: "real 2025 laps (OpenF1 car data, 20 Hz)",
  },
  {
    id: "gt3",
    label: "GT3",
    cars: ["amg-gt3", "lc-gt3", "bmw-m6-gt3"],
    circuits: ["valencia", "daytona", "sebring", "road_america", "vir", "watkins_glen", "spa", "monza", "nurburgring", "barcelona"],
    sources: ["motec-ld", "motec-csv", "imsa-timecards"],
    ref: {
      lateralG: GT3_REF.lateralG,
      brakingG: GT3_REF.brakingG,
      throttleG: GT3_REF.throttleG,
      rpmPerMs: GT3_REF.rpmPerMs,
      limiterRpm: { value: GT3_REF.limiterRpm, tolPct: 3 },
      // estimate
      topSpeedKmh: { min: 250, max: 300 },
      circuits: {
        daytona: { lapTimeS: lapWindow(107.144, 107.853), source: "IMSA GTD Pro, 2024 Daytona practice 2, 25 Jan 2024: best #9 McLaren 1:47.144 (Mercedes-AMG 1:47.745, BMW 1:47.441), slowest maker 1:47.853" },
        sebring: { lapTimeS: lapWindow(118.714, 119.916), source: "IMSA GTD Pro, 2024 Sebring qualifying, 15 Mar 2024: best #14 Lexus 1:58.714 (BMW 1:59.586), slowest maker Ford 1:59.916" },
        road_america: { lapTimeS: lapWindow(122.198, 123.588), source: "IMSA GTD Pro, 2024 Road America qualifying, 3 Aug 2024: best #4 Chevrolet 2:02.198 (BMW 2:03.363), slowest maker 2:03.588" },
        vir: { lapTimeS: lapWindow(103.206, 104.499), source: "IMSA GTD Pro, 2024 VIR qualifying, 24 Aug 2024: best #1 BMW 1:43.206, slowest maker 1:44.499" },
        watkins_glen: { lapTimeS: lapWindow(104.203, 105.242), source: "IMSA GTD Pro, 2024 Watkins Glen qualifying, 22 Jun 2024: best #62 Ferrari 1:44.203 (BMW 1:44.662), slowest maker 1:45.242" },
      },
      tolPct: 10,
    },
    basis: "reference GT3 MoTeC logs, Valencia (scripts/lib/gt3-reference.ts); IMSA GTD Pro lap times 2024",
  },
  {
    id: "gte",
    label: "GTE",
    cars: ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte"],
    circuits: ["daytona", "sebring", "road_america", "vir", "watkins_glen", "le_mans", "spa"],
    sources: ["motec-ld", "motec-csv", "imsa-timecards"],
    ref: {
      // estimate
      topSpeedKmh: { min: 260, max: 305 },
      circuits: {
        daytona: { lapTimeS: lapWindow(102.6, 103.23), source: "IMSA GTLM, 2021 Daytona practice 2, 28 Jan 2021: best #79 Porsche 1:42.600 (Ferrari 1:42.754), slowest maker BMW 1:43.230" },
        sebring: { lapTimeS: lapWindow(114.91, 116.119), source: "IMSA GTLM, 2021 Sebring qualifying, 19 Mar 2021: best #3 Chevrolet 1:54.910 (BMW 1:55.062), slowest maker Porsche 1:56.119" },
        road_america: { lapTimeS: lapWindow(121.843, 122.431), source: "IMSA GTLM, 2021 Road America practice 2 (dry), 7 Aug 2021: best #79 Porsche 2:01.843, Chevrolet 2:02.431" },
        vir: { lapTimeS: lapWindow(100.263, 101.445), source: "IMSA GTLM, 2021 VIR qualifying, 8 Oct 2021: best #4 Chevrolet 1:40.263, Porsche 1:41.445" },
        watkins_glen: { lapTimeS: lapWindow(100.588, 102.363), source: "IMSA GTLM, 2021 Watkins Glen qualifying, 26 Jun 2021: best #3 Chevrolet 1:40.588 (BMW 1:41.357), Porsche 1:42.363" },
      },
      tolPct: 10,
    },
    basis: "IMSA GTLM lap times 2021 (Road America's wet qualifying left out)",
  },
  {
    id: "lmdh",
    label: "LMDh / Hypercar",
    cars: ["lc-lmdh"],
    circuits: ["daytona", "sebring", "road_america", "watkins_glen", "le_mans", "spa"],
    sources: ["motec-ld", "motec-csv", "imsa-timecards"],
    ref: {
      // estimates: no LMDh log in hand
      peakLateralG: { min: 2.2, max: 3.6 },
      peakBrakingG: { min: 2.2, max: 3.6 },
      topSpeedKmh: { min: 300, max: 350 },
      limiterRpm: { min: 7500, max: 10500 },
      maxSystemPowerKw: 500,
      circuits: {
        daytona: { lapTimeS: lapWindow(95.589, 96.404), source: "IMSA GTP, 2024 Daytona practice 2, 25 Jan 2024: best #01 Cadillac 1:35.589, Porsche 963 #7 1:35.724, slowest maker Acura 1:36.404" },
        sebring: { lapTimeS: lapWindow(108.038, 113.574), source: "IMSA GTP, 2024 Sebring qualifying, 15 Mar 2024: best #10 Acura 1:48.038, Porsche 963 #7 1:49.179, slowest maker Lamborghini 1:53.574 (its first season; the rest within 1:49.179)" },
        road_america: { lapTimeS: lapWindow(108.601, 109.445), source: "IMSA GTP, 2024 Road America qualifying, 3 Aug 2024: best #10 Acura 1:48.601, Porsche 963 #5 1:49.392, slowest maker BMW 1:49.445" },
        watkins_glen: { lapTimeS: lapWindow(92.209, 92.923), source: "IMSA GTP, 2024 Watkins Glen qualifying, 22 Jun 2024: best #40 Acura 1:32.209, Porsche 963 1:32.525, slowest maker Lamborghini 1:32.923" },
        // A sanity check on top speed only: no Le Mans lap or log in hand
        le_mans: { topSpeedKmh: { value: 339.0, tolPct: 3 }, source: "2024 Le Mans 24 Hours race, official FIA WEC best top speed sheet (Hour 24), average of each car's five best: #12 Porsche 963 338.9 km/h, #36 Alpine A424 339.1 km/h; Hypercar averages ran 332.8-342.6 km/h, all inside ±3 %" },
      },
      tolPct: 10,
    },
    basis: "IMSA GTP lap times 2024; g, speed and rpm envelopes are estimates (system power capped at 500 kW)",
  },
];

export const benchmarkForCar = (car: string): ClassBenchmark | undefined => V4_CLASS_BENCHMARKS.find((b) => b.cars.includes(car));

/** Venue names that don't hold their circuit's id */
const VENUE_ALIASES: Readonly<Record<string, string>> = {
  red_bull_ring: "spielberg",
  circuit_de_monaco: "monaco",
  daytona_international_speedway: "daytona",
  virginia_international_raceway: "vir",
  circuit_de_spa_francorchamps: "spa",
  circuit_ricardo_tormo: "valencia",
};
const ALL_CIRCUITS = [...new Set(V4_CLASS_BENCHMARKS.flatMap((b) => b.circuits))];
const norm = (s: string) => `_${s.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_`;

/** The circuit a venue name or file path names (whole words: `vir` is not in `virtual`), or null */
export function circuitOf(text: string): string | null {
  const n = norm(text);
  for (const [alias, id] of Object.entries(VENUE_ALIASES)) if (n.includes(`_${alias}_`)) return id;
  return ALL_CIRCUITS.find((c) => n.includes(`_${c}_`)) ?? null;
}

// ---- comparison

export interface BenchRow {
  metric: string;
  /** The speed bin (km/h) or gear the row is for */
  at?: number;
  measured: number;
  /** The reference value (a range: the bound nearest the measured value, or the middle when inside) */
  reference: number;
  /** (measured − reference) / reference × 100; 0 inside a range */
  deltaPct: number;
  pass: boolean;
  note?: string;
}

const pct = (m: number, r: number) => (r === 0 ? (m === 0 ? 0 : Infinity) : ((m - r) / Math.abs(r)) * 100);

function valueRow(metric: string, measured: number, ref: BenchValue, tolPct: number, at?: number): BenchRow {
  if ("value" in ref) {
    const deltaPct = pct(measured, ref.value);
    return { metric, at, measured, reference: ref.value, deltaPct, pass: Math.abs(deltaPct) <= (ref.tolPct ?? tolPct) };
  }
  if (measured < ref.min) return { metric, at, measured, reference: ref.min, deltaPct: pct(measured, ref.min), pass: false, note: `range ${ref.min}–${ref.max}` };
  if (measured > ref.max) return { metric, at, measured, reference: ref.max, deltaPct: pct(measured, ref.max), pass: false, note: `range ${ref.min}–${ref.max}` };
  return { metric, at, measured, reference: (ref.min + ref.max) / 2, deltaPct: 0, pass: true, note: `range ${ref.min}–${ref.max}` };
}

function binRows(metric: string, measured: SpeedBins | undefined, ref: readonly (readonly [number, number])[], tolPct: number): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const [kmh, r] of ref) {
    const hit = measured?.find(([k]) => Math.abs(k - kmh) <= 9);
    if (!hit) continue;
    rows.push(valueRow(metric, hit[1], { value: r, tolPct }, tolPct, kmh));
  }
  return rows;
}

/**
 * Each number a benchmark has and the measurement too, with its % delta and verdict; on a `circuit` the class has
 * numbers for, those (and its lap time) in place of the class's. A bin, gear or number the measurement lacks is left
 * out (a log that never reached 243 km/h says nothing about it)
 */
export function compareAgainstBenchmark(measured: Partial<TelemetryMetrics>, ref: BenchmarkRef, circuit?: string | null): BenchRow[] {
  const rows: BenchRow[] = [];
  const tol = ref.tolPct;
  const c = circuit ? ref.circuits?.[circuit] : undefined;
  const note = (r: BenchRow): BenchRow => (c ? { ...r, note: r.note ? `${circuit}, ${r.note}` : circuit! } : r);
  if (ref.lateralG) rows.push(...binRows("lateralG", measured.lateralG, ref.lateralG, tol));
  if (ref.brakingG) rows.push(...binRows("brakingG", measured.brakingG, ref.brakingG, tol));
  if (ref.throttleG) rows.push(...binRows("throttleG", measured.throttleG, ref.throttleG, tol));
  const peak = (b: SpeedBins | undefined) => (b && b.length ? Math.max(...b.map(([, g]) => g)) : undefined);
  const one = (metric: string, value: number | undefined, classRef: BenchValue | undefined, circuitRef: BenchValue | undefined) => {
    const r = circuitRef ?? classRef;
    if (!r || value === undefined || !Number.isFinite(value)) return;
    const row = valueRow(metric, value, r, tol);
    rows.push(circuitRef ? note(row) : row);
  };
  one("lapTimeS", measured.lapDurationS, undefined, c?.lapTimeS);
  one("peakLateralG", peak(measured.lateralG), ref.peakLateralG, c?.peakLateralG);
  one("peakBrakingG", peak(measured.brakingG), ref.peakBrakingG, c?.peakBrakingG);
  one("topSpeedKmh", measured.topSpeedKmh, ref.topSpeedKmh, c?.topSpeedKmh);
  one("limiterRpm", measured.limiterRpm, ref.limiterRpm, c?.limiterRpm);
  if (ref.rpmPerMs && measured.rpmPerMs) {
    for (const [g, r] of Object.entries(ref.rpmPerMs)) {
      const m = measured.rpmPerMs[Number(g)];
      if (m !== undefined) rows.push(valueRow("rpmPerMs", m, { value: r, tolPct: tol }, tol, Number(g)));
    }
  }
  return rows;
}

// ---- IMSA timing (time cards): lap and sector times by class and maker

export interface ImsaLap {
  number: string;
  driverNumber: number;
  lap: number;
  lapTimeS: number;
  sectorsS: [number, number, number];
  /** The lap's average speed (km/h) */
  kph: number;
  /** "B" when the lap crossed the line in the pit lane */
  inPit: boolean;
  class: string;
  manufacturer: string;
  team: string;
  /** The flag at the line ("GF" green, "FF" the chequered flag: a full lap at the end of a session) */
  flag: string;
}

/** `1:35.589`, `18:03.491`, `1:02:03.4` or `95.589` in seconds (NaN when empty or not a time) */
export function imsaTimeS(s: string): number {
  const t = s.trim();
  if (!t) return Number.NaN;
  const parts = t.split(":").map(Number);
  if (parts.length > 3 || !parts.every(Number.isFinite)) return Number.NaN;
  return Number(parts.reduce((a, p) => a * 60 + p, 0).toFixed(3));
}

/** An IMSA time cards CSV (`;`-separated, a header line; a BOM and spaces around names are fine) */
export function parseImsaTimeCards(text: string): ImsaLap[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const head = lines[0].split(";").map((h) => h.trim().toUpperCase());
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`IMSA time cards: no ${name} column`);
    return i;
  };
  const c = {
    number: col("NUMBER"),
    driver: col("DRIVER_NUMBER"),
    lap: col("LAP_NUMBER"),
    time: col("LAP_TIME"),
    pit: col("CROSSING_FINISH_LINE_IN_PIT"),
    s1: col("S1"),
    s2: col("S2"),
    s3: col("S3"),
    kph: col("KPH"),
    cls: col("CLASS"),
    team: col("TEAM"),
    maker: col("MANUFACTURER"),
    flag: col("FLAG_AT_FL"),
  };
  const out: ImsaLap[] = [];
  for (const line of lines.slice(1)) {
    const f = line.split(";").map((x) => x.trim());
    if (f.length < head.length - 2) continue;
    const lapTimeS = imsaTimeS(f[c.time]);
    if (!Number.isFinite(lapTimeS)) continue;
    out.push({
      number: f[c.number],
      driverNumber: Number(f[c.driver]),
      lap: Number(f[c.lap]),
      lapTimeS,
      sectorsS: [imsaTimeS(f[c.s1]), imsaTimeS(f[c.s2]), imsaTimeS(f[c.s3])],
      kph: Number(f[c.kph]),
      inPit: f[c.pit] === "B",
      class: f[c.cls],
      manufacturer: f[c.maker].replace(/^Mercedes AMG$/i, "Mercedes-AMG"),
      team: f[c.team],
      flag: f[c.flag],
    });
  }
  return out;
}

export interface ImsaClassSummary {
  class: string;
  /** Green (or chequered-flag) laps not ending in the pit lane, under 1.25 × the class best */
  laps: number;
  bestLapS: number;
  bestCar: string;
  /** The best of each sector (any lap): the class's theoretical best is their sum */
  bestSectorsS: [number, number, number];
  theoreticalBestS: number;
  /** The best lap of each maker */
  byMaker: Record<string, { lapTimeS: number; car: string; kph: number }>;
}

/** Each class's best laps: laps under green or ending at the chequered flag only, in-laps (in the pit lane) left out */
export function summarizeImsaClasses(laps: readonly ImsaLap[]): ImsaClassSummary[] {
  const by = new Map<string, ImsaLap[]>();
  for (const l of laps) {
    if ((l.flag !== "GF" && l.flag !== "FF") || l.inPit || !(l.lapTimeS > 0)) continue;
    const xs = by.get(l.class);
    if (xs) xs.push(l);
    else by.set(l.class, [l]);
  }
  const out: ImsaClassSummary[] = [];
  for (const [cls, xs] of [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const best = xs.reduce((a, b) => (b.lapTimeS < a.lapTimeS ? b : a));
    // A lap far off the best is traffic, a slow zone or a spin, not pace
    const pace = xs.filter((l) => l.lapTimeS <= best.lapTimeS * 1.25);
    const sector = (k: 0 | 1 | 2) => Math.min(...pace.map((l) => l.sectorsS[k]).filter((x) => x > 0));
    const bestSectorsS: [number, number, number] = [sector(0), sector(1), sector(2)];
    const byMaker: ImsaClassSummary["byMaker"] = {};
    for (const l of pace) {
      const m = byMaker[l.manufacturer];
      if (!m || l.lapTimeS < m.lapTimeS) byMaker[l.manufacturer] = { lapTimeS: l.lapTimeS, car: `#${l.number}`, kph: l.kph };
    }
    out.push({
      class: cls,
      laps: pace.length,
      bestLapS: best.lapTimeS,
      bestCar: `#${best.number} ${best.manufacturer}`,
      bestSectorsS,
      theoreticalBestS: Number(bestSectorsS.reduce((a, b) => a + b, 0).toFixed(3)),
      byMaker,
    });
  }
  return out;
}

// ---- local logs

export const REALISM_REF = process.env.REALISM_REF ?? resolve(process.cwd(), "../_realism-ref");

/** The telemetry bundle's usual places, looked in last: v2 (Sebring, dry Road America) ahead of the first */
export const DOWNLOADS_BUNDLES = ["librecorsa-motec-telemetry-bundle-v2", "librecorsa-motec-telemetry-bundle"] as const;
/** The newest bundle's place */
export const DOWNLOADS_BUNDLE = join(homedir(), "Downloads", DOWNLOADS_BUNDLES[0]);

/** Where logs are looked for: MOTEC_DIR, REALISM_REF's motec/ and telemetry/, then the bundles in ~/Downloads (v2 first) */
export function telemetryDirs(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string[] {
  const ref = env.REALISM_REF ?? resolve(process.cwd(), "../_realism-ref");
  const dirs = [env.MOTEC_DIR, join(ref, "motec"), join(ref, "telemetry"), ...DOWNLOADS_BUNDLES.map((b) => join(home, "Downloads", b))];
  return [...new Set(dirs.filter((d): d is string => typeof d === "string" && d.length > 0))];
}

export interface LocalLog {
  path: string;
  kind: TelemetrySource;
  /** The circuit its name mentions, if one of a benchmark's */
  circuit: string | null;
}

/** The first `n` bytes of a file as text ("" when it can't be read) */
function head(path: string, n = 4096): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What a file is, from its extension and (CSV, JSON) its first bytes; null: not a log */
export function sniffTelemetry(path: string, firstBytes?: string): TelemetrySource | null {
  const ext = extname(path).toLowerCase();
  if (ext === ".ld") return "motec-ld";
  if (ext === ".csv") {
    const text = (firstBytes ?? head(path)).replace(/^﻿/, "");
    if (/^"Format","MoTeC CSV File"/m.test(text)) return "motec-csv";
    if (/^NUMBER;\s*DRIVER_NUMBER;\s*LAP_NUMBER;\s*LAP_TIME;/m.test(text)) return "imsa-timecards";
    return null;
  }
  if (ext === ".json") return /"(car_data|location)"\s*:/.test(firstBytes ?? head(path)) ? "openf1-json" : null;
  return null;
}

/** The logs under `dirs` (4 folders deep at most, 5000 files at most) */
export function discoverLocalTelemetry(dirs: readonly string[] = telemetryDirs()): LocalLog[] {
  const out: LocalLog[] = [];
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (++visited > 5000) return;
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (depth < 4) walk(p, depth + 1);
        continue;
      }
      const kind = sniffTelemetry(p);
      if (!kind) continue;
      out.push({ path: p, kind, circuit: circuitOf(p.slice(dir.length)) ?? circuitOf(p) });
    }
  };
  for (const d of dirs) if (existsSync(d)) walk(d, 0);
  return out;
}

// ---- CLI

const fmt = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const mss = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;

export function formatRows(rows: readonly BenchRow[]): string {
  const lines = rows.map(
    (r) =>
      `${r.pass ? "ok  " : "FAIL"}  ${(r.metric + (r.at !== undefined ? ` @${r.at}` : "")).padEnd(20)} ${fmt(r.measured).padStart(9)}  ref ${fmt(r.reference).padStart(9)}  ${(r.deltaPct >= 0 ? "+" : "") + fmt(r.deltaPct, 1)}%${r.note ? `  (${r.note})` : ""}`
  );
  return lines.join("\n");
}

export function formatImsa(classes: readonly ImsaClassSummary[]): string {
  return classes
    .map((c) => {
      const makers = Object.entries(c.byMaker)
        .sort((a, b) => a[1].lapTimeS - b[1].lapTimeS)
        .map(([m, v]) => `${m} ${mss(v.lapTimeS)}`)
        .join(", ");
      return `  ${c.class.padEnd(7)} best ${mss(c.bestLapS)} ${c.bestCar}, theoretical ${mss(c.theoreticalBestS)}, ${c.laps} laps\n          ${makers}`;
    })
    .join("\n");
}

function list(): void {
  const dirs = telemetryDirs();
  const logs = discoverLocalTelemetry(dirs);
  console.log("V4 telemetry benchmarks");
  for (const b of V4_CLASS_BENCHMARKS) {
    const mine = logs.filter((l) => l.circuit !== null && b.circuits.includes(l.circuit) && b.sources.includes(l.kind));
    console.log(`\n${b.label} [${b.id}]  cars: ${b.cars.join(", ")}`);
    console.log(`  circuits: ${b.circuits.join(", ")}  sources: ${b.sources.join(", ")}`);
    console.log(`  basis: ${b.basis}`);
    for (const [id, c] of Object.entries(b.ref.circuits ?? {})) {
      const lap = c.lapTimeS ? ("value" in c.lapTimeS ? mss(c.lapTimeS.value) : `${mss(c.lapTimeS.min)}–${mss(c.lapTimeS.max)}`) : "—";
      console.log(`    ${id.padEnd(13)} lap ${lap}  ${c.source}`);
    }
    console.log(`  local logs: ${mine.length}`);
    for (const l of mine.slice(0, 20)) console.log(`    ${l.kind.padEnd(14)} ${(l.circuit ?? "").padEnd(13)} ${l.path}`);
    if (mine.length > 20) console.log(`    ... and ${mine.length - 20} more`);
  }
  const imsa = logs.filter((l) => l.kind === "imsa-timecards");
  if (imsa.length) console.log("\nIMSA time cards");
  for (const l of imsa) {
    try {
      console.log(`${l.path}\n${formatImsa(summarizeImsaClasses(parseImsaTimeCards(readFileSync(l.path, "utf8"))))}`);
    } catch (e) {
      console.log(`${l.path}: unreadable (${(e as Error).message})`);
    }
  }
  console.log(`\nLooked in: ${dirs.map((d) => `${d}${existsSync(d) ? "" : " (missing)"}`).join(", ")}`);
  console.log(`${logs.length} log file(s) found; none are part of the repository.`);
}

/** A MoTeC log and its laps: a `.ld` with its `.ldx`, or a MoTeC CSV export with its beacon markers */
function loadLog(path: string, ldxPath?: string): { log: MotecLog; laps: LapRange[] } {
  if (extname(path).toLowerCase() === ".csv") {
    const { log, beacons } = parseMotecCsv(readFileSync(path, "utf8"));
    const laps: LapRange[] = [];
    for (let i = 1; i < beacons.length; i++) laps.push({ startS: beacons[i - 1], endS: beacons[i] });
    return { log, laps };
  }
  const log = parseMotecLd(readFileSync(path));
  const ldx = ldxPath ?? path.replace(/\.ld$/i, ".ldx");
  return { log, laps: existsSync(ldx) ? lapRangesFromLdx(parseMotecLdx(readFileSync(ldx, "utf8"))) : [] };
}

function benchLd(argv: string[]): number {
  const opt = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const ld = opt("ld");
  const car = opt("car");
  if (!ld || !car) {
    console.error("usage: --ld <file.ld|file.csv> --car <vehicle> [--circuit id] [--lap n] [--ldx file.ldx] [--openf1-out lap.json] [--strict]");
    return 2;
  }
  const bench = benchmarkForCar(car);
  if (!bench) {
    console.error(`no benchmark for car "${car}" (have: ${V4_CLASS_BENCHMARKS.flatMap((b) => b.cars).join(", ")})`);
    return 2;
  }
  const { log, laps } = loadLog(ld, opt("ldx"));
  const lapArg = opt("lap");
  let lap: { lap: number; range: LapRange } | null;
  if (lapArg) {
    const n = Number(lapArg);
    const range = Number.isInteger(n) && n >= 1 ? laps[n - 1] : undefined;
    if (!range) throw new Error(`lap ${lapArg}: the log has ${laps.length} complete lap(s)`);
    lap = { lap: n, range };
  } else lap = fastestLap(laps);
  const circuit = opt("circuit") ?? circuitOf(log.venue || "") ?? circuitOf(basename(ld));
  const m = extractTelemetryMetrics(log, lap?.range ?? null);
  console.log(`${basename(ld)}: ${log.vehicle || "?"} at ${log.venue || "?"}, ${log.channels.length} channels, ${lap ? `lap ${lap.lap}` : "whole log"} ${fmt(m.lapDurationS, 3)} s`);
  const cref = circuit ? bench.ref.circuits?.[circuit] : undefined;
  console.log(`benchmark: ${bench.label} (${bench.basis})${cref ? `\ncircuit: ${circuit}, ${cref.source}` : circuit ? `\ncircuit: ${circuit} (no numbers of its own: the class's)` : ""}\n`);
  const rows = compareAgainstBenchmark(m, bench.ref, circuit);
  console.log(rows.length ? formatRows(rows) : "nothing in this log the benchmark has numbers for");
  const out = opt("openf1-out");
  if (out) {
    writeFileSync(out, JSON.stringify(toOpenF1Lap(m)));
    console.log(`\nwrote ${out} (compare-real-lap.ts --ref)`);
  }
  const failed = rows.filter((r) => !r.pass).length;
  console.log(`\n${rows.length - failed} of ${rows.length} within tolerance`);
  return argv.includes("--strict") && failed ? 1 : 0;
}

function benchImsa(path: string | undefined): number {
  if (!path) {
    console.error("usage: --imsa <time_cards.csv>");
    return 2;
  }
  console.log(`${path}\n${formatImsa(summarizeImsaClasses(parseImsaTimeCards(readFileSync(path, "utf8"))))}`);
  return 0;
}

export function main(argv = process.argv.slice(2)): number {
  if (argv.includes("--ld")) return benchLd(argv);
  const i = argv.indexOf("--imsa");
  if (i >= 0) return benchImsa(argv[i + 1]);
  list();
  return 0;
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (invoked) process.exit(main());
