/**
 * Finds which cars V4's AI drives better on their line out of the quickest players' laps (scripts/ai/player-lines.ts)
 * than on the circuit's own, and how much of their grip it can plan on there. Each car drives both lines alone, and the
 * circuit's files (public/racing-lines) get `ai`, that share of grip, for the cars the players' line is better for. Run
 * it again after player-lines.ts, which leaves it out, and after a change to V4's AI driver or a car's physics.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/ai/player-line-grips.ts [--track spielberg,chang] [--car lc26] [--jobs 8] [--wasm public/wasm/st] [--log runs.jsonl]
 *
 * All of it takes hours: `--log` keeps every run, and the next time drives only those it hasn't got (a new file after a
 * change to the lines, the driver or a car).
 *
 * Needs the V4 build (bash scripts/build-wasm.sh) and the circuits' models; a circuit without them keeps its file as it is.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PLAYERS_LINE_GRIPS, RACE_GRIPS, betterOnPlayersLine, cleanRun, type LineRun } from './lib/line-grips';
import { loadCircuit, loadGlueFiles, startOf, STEP_S, V4Car, wheelFootprint, wheelsOffRoad } from '../physics/lib/v4-headless';
import { CARS } from '../../src/lib/cars/car-registry';
import { readPlayerLines, type PlayerLinesFile, type PlayersLine } from '../../src/lib/sim/player-lines';
import type { RacingLineId, VehicleModelId } from '../../src/types/f1';

const DIR = 'public/racing-lines';
/** The pace of a race's quick AI cars at the default level (`AiDriverConfig.skill`): what holds here holds in a race */
const RACE_PACE = 1.02;
const LAPS = 3;
/** Cars one process drives before the next takes over */
const CHUNK = 4;
/** The cars there are to drive: a model may have a line and no car */
const DRIVEN = new Set<string>(CARS.flatMap((car) => [car.id, car.physics]));

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const wasm = arg('wasm');
if (wasm) {
  loadGlueFiles.js = `${wasm}/lc-sim-st.js`;
  loadGlueFiles.wasm = `${wasm}/lc-sim-st_bg.wasm`;
}
const read = (id: string) => JSON.parse(readFileSync(`${DIR}/${id}.json`, 'utf8')) as PlayerLinesFile;

interface CarRuns {
  id: string;
  car: string;
  ai: number | null;
  own: LineRun;
  tried: { grip: number; run: LineRun }[];
}
const log = arg('log');
/** The runs there are already, by circuit and car (the last of each) */
const readLog = () => new Map((log && existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []).map((l) => JSON.parse(l) as CarRuns).map((r) => [`${r.id} ${r.car}`, r]));

/** Drives `cars` on `id` and prints a line of json for each: its share of grip on the players' line, or null for its own line */
async function driveCars(id: string, cars: VehicleModelId[]): Promise<void> {
  const circuit = loadCircuit(id);
  if (!circuit) throw new Error(`${id}: its models aren't here`);
  const { track } = circuit;
  const runs = readLog();
  const lines = readPlayerLines(read(id), track);
  if (!lines) throw new Error(`${id}: its file is of another road`);
  for (const car of cars) {
    const drive = async (path: PlayersLine | null, planGrip?: number): Promise<LineRun> => {
      const { car: page, start } = startOf(circuit, car, true);
      const wheels = wheelFootprint(page);
      const v4 = await V4Car.create(car, circuit, start, { driver: { skill: RACE_PACE, aggression: 0.5 }, line: page.racingLineId ?? 'f1', path, planGrip });
      const run: LineRun = { laps: [], offS: 0, wallS: 0 };
      let last = start.s ?? 0, begun = NaN, slowS = 0;
      for (let t = 0; run.laps.length < LAPS && slowS < 20 && t < 60 + ((LAPS + 1) * track.totalLengthM) / 12; t += 8 * STEP_S) {
        const p = v4.step(8);
        if (p.s < last - track.totalLengthM / 2) {
          if (Number.isFinite(begun)) run.laps.push(t - begun);
          begun = t;
        }
        last = p.s;
        const past = Math.abs(track.projectWorldToTrack(p.x, p.z, p.s).lateralOffset) - track.getSampleAtDistance(p.s).width / 2;
        if (past > 0 && wheelsOffRoad(circuit, wheels, p).off === 4) run.offS += 8 * STEP_S;
        run.wallS = p.wallS;
        if (p.speedKmh < 10) slowS += 8 * STEP_S;
      }
      v4.free();
      return run;
    };
    const line = (startOf(circuit, car, true).car.racingLineId ?? 'f1') as RacingLineId;
    const path = lines.lineFor(car, line);
    if (!path) continue;
    const known = runs.get(`${id} ${car}`);
    const own = known?.own ?? (await drive(null));
    const tried: CarRuns['tried'] = [];
    // Down to two in a row that are clean
    for (const grip of PLAYERS_LINE_GRIPS) {
      tried.push({ grip, run: known?.tried.find((one) => one.grip === grip)?.run ?? (await drive(path, grip)) });
      if (tried.length > 1 && tried.slice(-2).every(({ run }) => cleanRun(run, LAPS))) break;
    }
    console.log(JSON.stringify({ id, car, ai: RACE_GRIPS[id]?.[car] ?? betterOnPlayersLine(own, tried, LAPS), own, tried } satisfies CarRuns));
  }
}

async function main(): Promise<void> {
  const here = arg('drive');
  if (here) return driveCars(here, arg('car')!.split(',') as VehicleModelId[]);
  const [tracks, only] = [arg('track')?.split(','), arg('car')?.split(',')];
  const ids = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((id) => !tracks || tracks.includes(id));
  const chunks = ids.flatMap((id) => {
    const cars = Object.keys(read(id).cars).filter((car) => DRIVEN.has(car) && (!only || only.includes(car)));
    return Array.from({ length: Math.ceil(cars.length / CHUNK) }, (_, k) => ({ id, cars: cars.slice(k * CHUNK, (k + 1) * CHUNK) }));
  });
  const [found, left] = [new Map<string, Map<string, number | null>>(), new Map(ids.map((id) => [id, chunks.filter((c) => c.id === id).length]))];
  const next = async (): Promise<void> => {
    for (let job = chunks.shift(); job; job = chunks.shift()) {
      const { id, cars } = job;
      const child = spawn(process.execPath, [...process.execArgv, process.argv[1], '--drive', id, '--car', cars.join(','), ...(wasm ? ['--wasm', wasm] : []), ...(log ? ['--log', log] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
      let [out, err] = ['', ''];
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      const code = await new Promise((done) => child.on('close', done));
      if (code !== 0) console.warn(`${id} (${cars.join()}): ${err.trim().split('\n').find((l) => l.includes('Error')) ?? `exit ${code}`}`);
      const rows = out.split('\n').filter((l) => l.startsWith('{"id"'));
      if (log) writeFileSync(log, rows.map((l) => `${l}\n`).join(''), { flag: 'a' });
      const mine = found.get(id) ?? new Map<string, number | null>();
      found.set(id, mine);
      for (const row of rows.map((l) => JSON.parse(l) as { car: string; ai: number | null })) mine.set(row.car, row.ai);
      left.set(id, left.get(id)! - 1);
      if (left.get(id)! > 0 || mine.size === 0) continue;
      const file = read(id);
      for (const [car, ai] of mine) {
        delete file.cars[car].ai;
        if (ai !== null) file.cars[car].ai = ai;
      }
      writeFileSync(`${DIR}/${id}.json`, JSON.stringify(file) + '\n');
      console.log(`${id}: ${[...mine.values()].filter((ai) => ai !== null).length} of ${mine.size} cars on the players' line`);
    }
  };
  await Promise.all(Array.from({ length: Number(arg('jobs') ?? 4) }, next));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
