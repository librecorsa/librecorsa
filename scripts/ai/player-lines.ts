/**
 * Makes the racing lines the game shows (src/lib/sim/player-lines.ts) out of the quickest players' laps
 * (scripts/ai/fetch-player-laps.ts): public/racing-lines/<circuit>.json, a line for every car on every circuit with
 * laps to go by. The files hold lines alone, nothing of any one player's lap. Then scripts/ai/player-line-grips.ts, which
 * finds the cars the AI drives them with: a file made here has none.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/ai/player-lines.ts [--track spielberg,chang]
 *
 * How a line is worked out: scripts/ai/lib/player-line.ts. A circuit where it brings the line no nearer to laps kept out
 * of it than the circuit's own line is gets no file.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { roadPoints, readPlayerLines, type PlayerLinesFile } from '../../src/lib/sim/player-lines';
import { shownLineOffsetM } from '../../src/lib/sim/shown-line';
import { getActiveTrackData, racingLineFor, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { type RacingLineId, VEHICLE_MODEL_IDS } from '../../src/types/f1';
import { PLAYER_LAPS_DIR, playerLaps } from './lib/player-laps';
import { heldOut, PlayersLaps } from './lib/player-line';

const OUT = 'public/racing-lines';
const CIRCUITS = 'src/lib/sim/player-lines-circuits.ts';
/** Laps a car's line needs behind it, its own and those of cars like it */
const MIN_LAPS = 4;
/** Spacing of a car's differences from its kind's line (m) */
const STEP_M = 8;
/** The file gives each line back to this (m) */
const WITHIN_M = 0.1;
/** Points of the centreline the file is recognised by */
const ROAD_POINTS = 24;

const at = process.argv.indexOf('--track');
const only = at >= 0 ? process.argv[at + 1].split(',') : null;
const round = (x: number, k: number) => Math.round(x * k) / k;

mkdirSync(OUT, { recursive: true });
const ids = readdirSync(PLAYER_LAPS_DIR).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)).filter((id) => !only || only.includes(id));
for (const id of ids) {
  const local = `public/tracks/${id}/track_data.json`;
  if (!existsSync(local)) {
    console.warn(`${id}: no ${local}`);
    continue;
  }
  setActiveTrack(id, JSON.parse(readFileSync(local, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const t = aiTrackFor(track);
  const laps = playerLaps(id);
  const players = new PlayersLaps(t, laps);
  const stored = (line: RacingLineId) => Float64Array.from({ length: t.n }, (_, i) => shownLineOffsetM(id, track.getSampleAtDistance(i * t.ds), line));
  // The car's centre stays on the road, whatever kerbs a quick lap takes
  const onRoad = (i: number, n: number) => Math.max(-t.width[i] / 2, Math.min(t.width[i] / 2, n));
  const lineOf = new Map<string, RacingLineId>(VEHICLE_MODEL_IDS.map((car) => [car, racingLineFor(vehicleModelSpec(car).simProfile?.racingLine ?? 'f1', car)]));
  const nearer = heldOut(t, laps, VEHICLE_MODEL_IDS, (car) => stored(lineOf.get(car)!), onRoad);
  const measured = `${nearer.stored.toFixed(2)} m from kept-out laps with its own line, ${nearer.players.toFixed(2)} m with the players'`;
  if (!(nearer.players < nearer.stored)) {
    rmSync(`${OUT}/${id}.json`, { force: true });
    console.log(`${id}: ${laps.length} laps, no file: ${measured}`);
    continue;
  }
  /** A line on the grid read at a share of the lap */
  const read = (n: Float64Array, lap: number) => {
    const u = lap * t.n, i = Math.floor(u);
    return n[i % t.n] + (n[(i + 1) % t.n] - n[i % t.n]) * (u - i);
  };
  const steps = (count: number, value: (lap: number) => number) => Array.from({ length: count }, (_, k) => Math.round(value(k / count)));
  const file: PlayerLinesFile = { version: 1, road: roadPoints(track, ROAD_POINTS).map(([x, z]) => [round(x, 100), round(z, 100)]), kinds: {}, cars: {} };
  const made: { car: string | null; line: RacingLineId; n: Float64Array }[] = [];
  const kinds = new Map<RacingLineId, Float64Array>();
  for (const line of ['f1', 'gt3', 'road'] as const) {
    const of = VEHICLE_MODEL_IDS.filter((c) => (vehicleModelSpec(c).simProfile?.racingLine ?? 'f1') === line);
    const fit = players.lineOf(null, stored(line), of, [], onRoad);
    if (!fit || fit.laps < MIN_LAPS) continue;
    kinds.set(line, fit.n);
    file.kinds[line] = steps(track.samples.length, (lap) => read(fit.n, lap) * 1000);
    made.push({ car: null, line, n: fit.n });
  }
  for (const [car, line] of lineOf) {
    const { classId } = vehicleModelSpec(car as (typeof VEHICLE_MODEL_IDS)[number]);
    const like = VEHICLE_MODEL_IDS.filter((c) => vehicleModelSpec(c).classId === classId);
    const fit = players.lineOf(car, stored(line), VEHICLE_MODEL_IDS, like, onRoad);
    const kind = kinds.get(line);
    if (!fit || fit.laps < MIN_LAPS || !kind) continue;
    file.cars[car] = { kind: line, off: steps(Math.round(track.totalLengthM / STEP_M), (lap) => (read(fit.n, lap) - read(kind, lap)) * 100) };
    made.push({ car, line, n: fit.n });
  }
  if (!made.length) {
    console.log(`${id}: ${laps.length} laps, too few for a line`);
    continue;
  }
  const json = JSON.stringify(file) + '\n';
  // Read back the way the game does
  const back = readPlayerLines(JSON.parse(json), track);
  if (!back) throw new Error(`${id}: the file does not read back`);
  let worst = 0;
  for (const { car, line, n } of made) {
    const kept = back.lineFor(car, line)!;
    for (const s of track.samples) worst = Math.max(worst, Math.abs(kept.offsetM(s) - read(n, s.s / track.totalLengthM)));
  }
  if (worst > WITHIN_M) console.warn(`${id}: ${worst.toFixed(3)} m from the lines worked out`);
  writeFileSync(`${OUT}/${id}.json`, json);
  console.log(`${id}: ${laps.length} laps, ${made.length} lines to ${(worst * 100).toFixed(1)} cm, ${Math.round(json.length / 1024)} KB; ${measured}`);
}

// The game asks for the files there are, and no others
const kept = readdirSync(OUT).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
writeFileSync(
  CIRCUITS,
  `/** The circuits with racing lines out of players' laps (public/racing-lines). Made by scripts/ai/player-lines.ts */\nexport const PLAYER_LINE_CIRCUITS: ReadonlySet<string> = new Set([\n${kept.map((id) => `  "${id}",\n`).join('')}]);\n`
);
