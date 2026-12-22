/**
 * Writes src/lib/sim/v4-lap-times.json from measured V4 laps (v4-lap-check.ts `--pairs`), and prints what the laps say
 * about the game's lap targets and the boards' limits.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-lap-table.ts jobs.json rows.jsonl [rows2.jsonl …]
 *
 * A circuit and car goes into the table where V4's lap is more than 1 % off the figure the game would use without it:
 * the drive plan's lap, or the weekly calendar's estimate. A career pair not measured takes its car's median ratio of
 * V4's lap to the plan's, from at least five circuits, times its own plan; the report names every such pair.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import table from '../../src/lib/sim/v4-lap-times.json';
import { CAREER_SERIES } from '../../src/lib/career/ladder';
import { CARS } from '../../src/lib/cars/car-registry';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { MAX_LAP_AVERAGE_KMH, MAX_SUSTAINED_ACCEL_G } from '../../src/lib/sim/lap-plausibility';
import { challengeRaceLapS } from '../../src/lib/net/weekly-challenge';
import { RACE_PAIRS } from '../../src/lib/net/race-rotation';
import type { VehicleModelId } from '../../src/types/f1';

interface Row {
  revision: number;
  car: VehicleModelId;
  track: string;
  lapMs?: number | null;
  planS?: number | null;
  valid?: boolean;
  avgKmh?: number;
  topKmh?: number;
  g?: number;
  error?: string | null;
  /** Seconds with all four wheels off the road, and against a barrier (rows from before these were kept have neither) */
  offS?: number;
  wallS?: number;
  failed?: string;
  skipped?: string;
}

// The most a lap may have with all four wheels off and against a barrier and still be a target (s): more is a mistake
const MAX_OFF_S = 1.5;
const MAX_WALL_S = 0.1;
const [jobsFile, ...files] = process.argv.slice(2);
const jobs = JSON.parse(readFileSync(jobsFile, 'utf8')) as string[];
const rows = files
  .filter((f) => existsSync(f))
  .flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row))
  // (a listed car that drives another's physics has no laps of its own)
  .filter((r) => r.car in VEHICLE_MODELS);
const physicsOf = (id: string): VehicleModelId => CARS.find((c) => c.id === id)?.physics ?? (id as VehicleModelId);
const by = new Map(rows.map((r) => [`${r.track} ${r.car}`, r]));
/** A lap the driver made a mistake on is no target */
const clean = (r: Row) => (r.offS ?? 0) <= MAX_OFF_S && (r.wallS ?? 0) <= MAX_WALL_S;
// Hill climbs have no lap target that reads the table: their rows are for the limits only
const HILLS = new Set((JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string; type?: string }[]).filter((t) => t.type === 'hillclimb').map((t) => t.id));
// The figures being compared are the ones without the table
for (const key of Object.keys(table)) delete (table as Record<string, unknown>)[key];

const planOf = (track: string, car: string): number | null => {
  const file = `public/tracks/${track}/track_data.json`;
  if (!existsSync(file)) return null;
  const check = (JSON.parse(readFileSync(file, 'utf8')) as { metadata: { aiPlans?: Record<string, { ok: boolean; physicsLapS: number }> } }).metadata.aiPlans?.[car];
  return check?.ok && check.physicsLapS > 0 ? check.physicsLapS : null;
};
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const out: Record<string, Record<string, number>> = {};
const put = (track: string, car: string, lapS: number) => ((out[track] ??= {})[car] = Math.round(lapS * 10) / 10);
const off = (lapS: number, ref: number) => Math.abs(lapS / ref - 1) > 0.01;

const changes: { pair: string; ref: number; v4: number; share: number; what: string }[] = [];
const unusable: string[] = [];
const ratios = new Map<string, number[]>();
for (const r of by.values()) {
  const pair = `${r.track} ${r.car}`;
  if (HILLS.has(r.track)) continue;
  if (!r.lapMs || r.valid === false || r.error || !clean(r)) {
    unusable.push(`${pair}: ${r.skipped ?? r.failed ?? r.error ?? (!r.lapMs ? 'no lap' : r.valid === false ? 'lap cut' : `${r.offS} s off the road, ${r.wallS} s against a barrier`)}`);
    continue;
  }
  const lapS = r.lapMs / 1000;
  const plan = r.planS ?? null;
  const week = challengeRaceLapS(r.track, r.car);
  if (plan) {
    ratios.set(r.car, [...(ratios.get(r.car) ?? []), lapS / plan]);
    changes.push({ pair, ref: plan, v4: lapS, share: lapS / plan - 1, what: 'plan' });
  }
  if (week !== null && !plan) changes.push({ pair, ref: week, v4: lapS, share: lapS / week - 1, what: 'calendar' });
  if (plan === null ? week === null || off(lapS, week) : off(lapS, plan) || (week !== null && off(lapS, week))) put(r.track, r.car, lapS);
}

const scaled: string[] = [];
const unscaled: string[] = [];
for (const series of CAREER_SERIES) {
  for (const track of series.calendar) {
    for (const car of new Set(series.cars.map(physicsOf))) {
      const pair = `${track} ${car}`;
      const row = by.get(pair);
      if (CARS_ON_HOLD.has(car) || (row?.lapMs && row.valid !== false && !row.error && clean(row)) || out[track]?.[car] || scaled.includes(pair) || unscaled.includes(pair)) continue;
      const plan = planOf(track, car);
      const own = ratios.get(car) ?? [];
      if (plan === null || own.length < 5) {
        unscaled.push(pair);
        continue;
      }
      scaled.push(pair);
      if (off(plan * median(own), plan)) put(track, car, plan * median(own));
    }
  }
}

const sorted = Object.fromEntries(Object.keys(out).sort().map((t) => [t, Object.fromEntries(Object.entries(out[t]).sort(([a], [b]) => a.localeCompare(b)))]));
writeFileSync('src/lib/sim/v4-lap-times.json', `${JSON.stringify(sorted)}\n`);

const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} %`;
const line = (c: (typeof changes)[number]) => `  ${c.pair}: ${c.what} ${c.ref.toFixed(1)} s, V4 ${c.v4.toFixed(1)} s (${pct(c.share)})`;
changes.sort((a, b) => a.share - b.share);
const measured = [...by.values()].filter((r) => r.lapMs).length;
const unchecked = [...by.values()].filter((r) => r.lapMs && r.offS === undefined).length;
console.log(`revision ${[...new Set(rows.map((r) => r.revision))].join(',')}; ${unchecked} laps without the off-road and barrier figures; ${measured} of ${jobs.length} listed laps measured; ${Object.values(out).reduce((n, row) => n + Object.keys(row).length, 0)} pairs written`);
console.log(`V4 against the plan or calendar, median ${pct(median(changes.map((c) => c.share)))}; quickest:\n${changes.slice(0, 8).map(line).join('\n')}\nslowest:\n${changes.slice(-8).reverse().map(line).join('\n')}`);
console.log(`career pairs scaled, not measured (${scaled.length}): ${scaled.join('; ') || 'none'}`);
console.log(`career pairs left on the old figure (${unscaled.length}): ${unscaled.join('; ') || 'none'}`);
console.log(`laps not usable as a target (${unusable.length}): ${unusable.join('; ') || 'none'}`);

// The races' list sets its lengths by its own figure, which verify-race-schedule.ts holds to the track file's plan
const races = RACE_PAIRS.flatMap((p) => {
  const lapMs = by.get(`${p.trackId} ${p.vehicle}`)?.lapMs;
  return lapMs && off(lapMs / 1000, p.lapS) ? [{ pair: `${p.trackId} ${p.vehicle}`, ref: p.lapS, v4: lapMs / 1000, share: lapMs / 1000 / p.lapS - 1, what: 'list' }] : [];
}).sort((a, b) => a.share - b.share);
console.log(`race-list figures more than 1 % off V4 (not changed): ${races.length} of ${RACE_PAIRS.length}; quickest:\n${races.slice(0, 5).map(line).join('\n')}\nslowest:\n${races.slice(-5).reverse().map(line).join('\n')}`);

// The boards' limits against what V4 did
const cars = [...new Set([...by.values()].filter((r) => r.lapMs).map((r) => r.car))].sort();
console.log('\ncar: most sustained g / cap, fastest lap average km/h, top km/h');
for (const car of cars) {
  const own = [...by.values()].filter((r) => r.car === car && r.lapMs);
  const g = Math.max(...own.map((r) => r.g ?? 0));
  const cap = MAX_SUSTAINED_ACCEL_G[car];
  console.log(`  ${car}: ${g.toFixed(2)} / ${cap}${g * 1.15 > cap ? '  CLOSE' : ''}, ${Math.max(...own.map((r) => r.avgKmh ?? 0)).toFixed(0)}, ${Math.max(...own.map((r) => r.topKmh ?? 0))}`);
}
console.log(`average cap ${MAX_LAP_AVERAGE_KMH} km/h; refused: ${[...by.values()].filter((r) => r.error).map((r) => `${r.track} ${r.car}: ${r.error}`).join('; ') || 'none'}`);
