/**
 * Real-car telemetry benchmarks for the V4 physics, by class: what a log of each class should show, the local logs
 * found for it, and a log's numbers against them.
 *
 *   npx tsx scripts/physics/v4-telemetry-bench.ts --list
 *   npx tsx scripts/physics/v4-telemetry-bench.ts --ld <file.ld> --car <vehicle> [--lap n] [--ldx <file.ldx>]
 *       [--openf1-out <lap.json>] [--strict]
 *
 * `--ld` reads the log (and the `.ldx` beside it for the laps: the fastest lap unless `--lap`), measures it
 * (motec-ld-parser.ts) and compares it with the car's class benchmark. `--openf1-out` writes the lap's speed trace in
 * the shape compare-real-lap.ts reads. `--strict` exits 1 when a number is out of its tolerance.
 *
 * Logs are local reference data and never part of the repository: looked for under MOTEC_DIR, and under REALISM_REF
 * (`../_realism-ref` unless set) in `motec/` and `telemetry/`. `--list` runs (and exits 0) with none installed.
 *
 * The GT3 numbers are the reference GT3 logs' (scripts/lib/gt3-reference.ts). The F1 and LMDh entries are class
 * envelopes (ranges that a car of the class falls in), wide on purpose, until logs of those classes are in hand.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { GT3_REF } from "../lib/gt3-reference";
import { extractTelemetryMetrics, fastestLap, lapRangeFromBeacons, parseMotecLd, parseMotecLdxBeacons, toOpenF1Lap, type SpeedBins, type TelemetryMetrics } from "./motec-ld-parser";

// ---- benchmarks

/** A value with its tolerance (±%), or a range a class falls in */
export type BenchValue = { value: number; tolPct?: number } | { min: number; max: number };

export interface BenchmarkRef {
  /** [km/h, g] by 18 km/h bin */
  lateralG?: readonly (readonly [number, number])[];
  brakingG?: readonly (readonly [number, number])[];
  throttleG?: readonly (readonly [number, number])[];
  /** Across the bins of a log: the most it shows */
  peakLateralG?: BenchValue;
  peakBrakingG?: BenchValue;
  topSpeedKmh?: BenchValue;
  limiterRpm?: BenchValue;
  rpmPerMs?: Readonly<Record<number, number>>;
  /** Combined engine + hybrid power the class may use (kW): a note for the physics' power check, not read from a log */
  maxSystemPowerKw?: number;
  /** Tolerance for the binned and per-gear numbers (±%) */
  tolPct: number;
}

export type TelemetrySource = "motec-ld" | "openf1-json";

export interface ClassBenchmark {
  id: "f1" | "gt3-gte" | "lmdh";
  label: string;
  cars: readonly string[];
  /** Circuits to look for logs of (matched against file names) */
  circuits: readonly string[];
  sources: readonly TelemetrySource[];
  ref: BenchmarkRef;
  /** Where the numbers come from */
  basis: string;
}

export const V4_CLASS_BENCHMARKS: readonly ClassBenchmark[] = [
  {
    id: "f1",
    label: "Formula 1 (2025-2026)",
    cars: ["lc26", "lc25", "f12026-car"],
    circuits: ["las_vegas", "monaco", "spielberg", "monza"],
    sources: ["openf1-json", "motec-ld"],
    ref: {
      peakLateralG: { min: 4.0, max: 6.5 },
      peakBrakingG: { min: 4.0, max: 6.5 },
      topSpeedKmh: { min: 315, max: 360 },
      limiterRpm: { min: 11500, max: 15000 },
      tolPct: 10,
    },
    basis: "class envelope; OpenF1 car_data laps where present (compare-real-lap.ts)",
  },
  {
    id: "gt3-gte",
    label: "GT3 / GTE",
    cars: ["amg-gt3", "lc-gt3", "bmw-m6-gt3", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte"],
    circuits: ["valencia", "spa", "monza", "nurburgring", "barcelona", "daytona", "sebring", "le_mans"],
    sources: ["motec-ld"],
    ref: {
      lateralG: GT3_REF.lateralG,
      brakingG: GT3_REF.brakingG,
      throttleG: GT3_REF.throttleG,
      rpmPerMs: GT3_REF.rpmPerMs,
      limiterRpm: { value: GT3_REF.limiterRpm, tolPct: 3 },
      topSpeedKmh: { min: 250, max: 300 },
      tolPct: 10,
    },
    basis: "reference GT3 MoTeC logs, Valencia (scripts/lib/gt3-reference.ts); top speed a class envelope",
  },
  {
    id: "lmdh",
    label: "LMDh / Hypercar",
    cars: ["lc-lmdh"],
    circuits: ["daytona", "sebring", "spa", "le_mans"],
    sources: ["motec-ld"],
    ref: {
      peakLateralG: { min: 2.2, max: 3.6 },
      peakBrakingG: { min: 2.2, max: 3.6 },
      topSpeedKmh: { min: 300, max: 350 },
      limiterRpm: { min: 7500, max: 10500 },
      maxSystemPowerKw: 500,
      tolPct: 10,
    },
    basis: "class envelope (system power capped at 500 kW)",
  },
];

export const benchmarkForCar = (car: string): ClassBenchmark | undefined => V4_CLASS_BENCHMARKS.find((b) => b.cars.includes(car));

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
 * Each number a benchmark has and the measurement too, with its % delta and verdict. A bin, gear or number the
 * measurement lacks is left out (a log that never reached 243 km/h says nothing about it)
 */
export function compareAgainstBenchmark(measured: Partial<TelemetryMetrics>, ref: BenchmarkRef): BenchRow[] {
  const rows: BenchRow[] = [];
  const tol = ref.tolPct;
  if (ref.lateralG) rows.push(...binRows("lateralG", measured.lateralG, ref.lateralG, tol));
  if (ref.brakingG) rows.push(...binRows("brakingG", measured.brakingG, ref.brakingG, tol));
  if (ref.throttleG) rows.push(...binRows("throttleG", measured.throttleG, ref.throttleG, tol));
  const peak = (b: SpeedBins | undefined) => (b && b.length ? Math.max(...b.map(([, g]) => g)) : undefined);
  const lat = peak(measured.lateralG);
  if (ref.peakLateralG && lat !== undefined) rows.push(valueRow("peakLateralG", lat, ref.peakLateralG, tol));
  const brk = peak(measured.brakingG);
  if (ref.peakBrakingG && brk !== undefined) rows.push(valueRow("peakBrakingG", brk, ref.peakBrakingG, tol));
  if (ref.topSpeedKmh && measured.topSpeedKmh !== undefined && Number.isFinite(measured.topSpeedKmh)) rows.push(valueRow("topSpeedKmh", measured.topSpeedKmh, ref.topSpeedKmh, tol));
  if (ref.limiterRpm && measured.limiterRpm !== undefined && Number.isFinite(measured.limiterRpm)) rows.push(valueRow("limiterRpm", measured.limiterRpm, ref.limiterRpm, tol));
  if (ref.rpmPerMs && measured.rpmPerMs) {
    for (const [g, r] of Object.entries(ref.rpmPerMs)) {
      const m = measured.rpmPerMs[Number(g)];
      if (m !== undefined) rows.push(valueRow("rpmPerMs", m, { value: r, tolPct: tol }, tol, Number(g)));
    }
  }
  return rows;
}

// ---- local logs

export const REALISM_REF = process.env.REALISM_REF ?? resolve(process.cwd(), "../_realism-ref");

/** Where logs are looked for: MOTEC_DIR, then REALISM_REF's motec/ and telemetry/ */
export function telemetryDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const ref = env.REALISM_REF ?? resolve(process.cwd(), "../_realism-ref");
  return [env.MOTEC_DIR, join(ref, "motec"), join(ref, "telemetry")].filter((d): d is string => typeof d === "string" && d.length > 0);
}

export interface LocalLog {
  path: string;
  kind: TelemetrySource;
  /** The circuit its name mentions, if one of a benchmark's */
  circuit: string | null;
}

const LOG_EXT: Record<string, TelemetrySource> = { ".ld": "motec-ld", ".json": "openf1-json" };
const ALL_CIRCUITS = [...new Set(V4_CLASS_BENCHMARKS.flatMap((b) => b.circuits))];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_");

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
      const kind = LOG_EXT[extname(name).toLowerCase()];
      if (!kind) continue;
      const n = norm(p);
      out.push({ path: p, kind, circuit: ALL_CIRCUITS.find((c) => n.includes(c)) ?? null });
    }
  };
  for (const d of dirs) if (existsSync(d)) walk(d, 0);
  return out;
}

// ---- CLI

const fmt = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");

export function formatRows(rows: readonly BenchRow[]): string {
  const lines = rows.map(
    (r) =>
      `${r.pass ? "ok  " : "FAIL"}  ${(r.metric + (r.at !== undefined ? ` @${r.at}` : "")).padEnd(20)} ${fmt(r.measured).padStart(9)}  ref ${fmt(r.reference).padStart(9)}  ${(r.deltaPct >= 0 ? "+" : "") + fmt(r.deltaPct, 1)}%${r.note ? `  (${r.note})` : ""}`
  );
  return lines.join("\n");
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
    console.log(`  local logs: ${mine.length}`);
    for (const l of mine.slice(0, 20)) console.log(`    ${l.kind.padEnd(11)} ${l.circuit?.padEnd(12)} ${l.path}`);
    if (mine.length > 20) console.log(`    ... and ${mine.length - 20} more`);
  }
  console.log(`\nLooked in: ${dirs.map((d) => `${d}${existsSync(d) ? "" : " (missing)"}`).join(", ")}`);
  console.log(`${logs.length} log file(s) found; none are part of the repository.`);
}

function benchLd(argv: string[]): number {
  const opt = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const ld = opt("ld");
  const car = opt("car");
  if (!ld || !car) {
    console.error("usage: --ld <file.ld> --car <vehicle> [--lap n] [--ldx file.ldx] [--openf1-out lap.json] [--strict]");
    return 2;
  }
  const bench = benchmarkForCar(car);
  if (!bench) {
    console.error(`no benchmark for car "${car}" (have: ${V4_CLASS_BENCHMARKS.flatMap((b) => b.cars).join(", ")})`);
    return 2;
  }
  const log = parseMotecLd(readFileSync(ld));
  const ldxPath = opt("ldx") ?? ld.replace(/\.ld$/i, ".ldx");
  const beacons = existsSync(ldxPath) ? parseMotecLdxBeacons(readFileSync(ldxPath, "utf8")) : [];
  const lapArg = opt("lap");
  const lap = lapArg ? { lap: Number(lapArg), range: lapRangeFromBeacons(beacons, Number(lapArg)) } : fastestLap(beacons);
  if (lapArg && !lap?.range) throw new Error(`lap ${lapArg}: the .ldx has ${Math.max(0, beacons.length - 1)} complete laps`);
  const m = extractTelemetryMetrics(log, lap?.range ?? null);
  console.log(`${basename(ld)}: ${log.vehicle || "?"} at ${log.venue || "?"}, ${log.channels.length} channels, ${lap?.range ? `lap ${lap.lap}` : "whole log"} ${fmt(m.lapDurationS, 3)} s`);
  console.log(`benchmark: ${bench.label} (${bench.basis})\n`);
  const rows = compareAgainstBenchmark(m, bench.ref);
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

export function main(argv = process.argv.slice(2)): number {
  if (argv.includes("--ld")) return benchLd(argv);
  list();
  return 0;
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (invoked) process.exit(main());
