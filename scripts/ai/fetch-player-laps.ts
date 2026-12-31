/**
 * The fastest dry laps of every circuit and car on the online boards, on the AI grid, for the players' racing lines
 * (scripts/ai/player-lines.ts): the current physics' first, filled up where it has too few with the boards a restart of
 * the car's closed (their `version` is the same) and then the version before.
 *
 *   npx tsx scripts/ai/fetch-player-laps.ts [--top 15] [--track spielberg] [--car lc26] [--base https://librecorsa.org]
 *
 * Writes $REALISM_REF/player-laps/<track>.jsonl, one lap a row: car, physics version, lap time, input device and the
 * lap's offset, speed, throttle and brake along the grid. No driver's name and no lap id is kept. A circuit with a file
 * is skipped (delete it to fetch it again). The circuits' own files are read from public/tracks (hosted, git-ignored),
 * downloaded there if missing.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VEHICLE_MODEL_IDS, type VehicleModelId } from '../../src/types/f1';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { validateLapRecording } from '../../src/lib/sim/lap-recorder';
import { boardPhysicsVersion, CAR_REVISION_STEP, carRevision, CIRCUIT_REVISION_STEP, PHYSICS_VERSION } from '../../src/lib/sim/lap-types';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { recordingOnGrid } from './lib/ghosts';
import { encodeLap, PLAYER_LAPS_DIR } from './lib/player-laps';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const BASE = opt('base', 'https://librecorsa.org').replace(/\/$/, '');
const TOP = Math.max(1, Math.min(100, Number(opt('top', '15'))));
const onlyTrack = opt('track', '');
const onlyCar = opt('car', '');
/** Requests at once: few, on connections kept open (a burst of new ones times out) */
const AT_ONCE = 6;
/** A lap off the road for more than this share of its length, or with less of the lap than this, is no reference */
const MAX_OFF_ROAD_SHARE = 0.03;
const MIN_COVERAGE = 0.95;

interface BoardLap {
  id?: string;
  lapTimeMs: number;
  conditions?: { surface?: string; realism?: string; input?: string };
}

async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(url, { headers: { 'User-Agent': 'librecorsa-ai-tools' }, signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (r?.ok) return r.json().catch(() => null);
    if (r && r.status === 404) return null;
    await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
  }
  console.warn(`  no answer: ${url}`);
  return null;
}

async function inOrder<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]);
      }
    })
  );
  return out;
}

async function main(): Promise<void> {
  mkdirSync(PLAYER_LAPS_DIR, { recursive: true });
  const index = (await getJson(`${BASE}/tracks/index.json`)) as { id: string }[] | null;
  if (!index) throw new Error('no circuit list');
  for (const { id } of index) {
    if (onlyTrack && !onlyTrack.split(',').includes(id)) continue;
    const file = join(PLAYER_LAPS_DIR, `${id}.jsonl`);
    if (existsSync(file)) continue;
    const local = `public/tracks/${id}/track_data.json`;
    if (!existsSync(local)) {
      const raw = await getJson(`${BASE}/tracks/${id}/track_data.json`);
      if (!raw) continue;
      mkdirSync(`public/tracks/${id}`, { recursive: true });
      writeFileSync(local, JSON.stringify(raw));
    }
    setActiveTrack(id, JSON.parse(readFileSync(local, 'utf8')) as RawTrackJson);
    const track = getActiveTrackData(1200);
    const grid = aiTrackFor(track);
    // (a hill climb's laps go from the start line to the finish)
    const course = Array.from({ length: grid.n }, (_, i) => i).filter((i) => !track.pointToPoint || i * grid.ds < track.pointToPoint.finishS);
    const cars = VEHICLE_MODEL_IDS.filter((c) => !onlyCar || onlyCar.split(',').includes(c));
    const part = `${file}.part`;
    rmSync(part, { force: true });
    writeFileSync(part, '');
    let laps = 0;
    const counts = await inOrder(cars, async (car: VehicleModelId) => {
      const list = async (revision: number) =>
        ((await getJson(`${BASE}/api/laps?${new URLSearchParams({ track: id, vehicle: car, physics: String(revision), limit: String(Math.min(100, TOP * 2)) })}`)) as { laps?: BoardLap[]; physics?: number[] } | null) ?? {};
      const first = await list(boardPhysicsVersion(PHYSICS_VERSION, car));
      const got: string[] = [];
      let n = 0;
      // The car's revision under each of the two versions, newest first: the one driven now, then any a restart of the
      // car's boards closed (src/lib/car-board-resets.ts)
      const boards = [PHYSICS_VERSION, PHYSICS_VERSION - 1].flatMap((version) =>
        Array.from({ length: carRevision(car, version) - carRevision(car, version - 1) + 1 }, (_, back) => ({
          version,
          own: boardPhysicsVersion(version, car) - CAR_REVISION_STEP * back,
        })),
      );
      for (const { version, own } of boards) {
        if (n >= TOP) break;
        // (a circuit whose boards started again: only its newest board, the laps on the circuit as it is)
        const revision = Math.max(-1, ...(first.physics ?? []).filter((p) => p % CIRCUIT_REVISION_STEP === own));
        if (revision < 0) continue;
        const board = revision === boardPhysicsVersion(PHYSICS_VERSION, car) ? first : await list(revision);
        for (const lap of board.laps ?? []) {
          if (n >= TOP) break;
          if (!lap.id || lap.conditions?.surface !== 'dry' || (lap.conditions.realism ?? 'full') !== 'full') continue;
          const rec = validateLapRecording(await getJson(`${BASE}/api/laps/${encodeURIComponent(lap.id)}`));
          if (!rec) continue;
          const g = recordingOnGrid(track, rec, grid.n, grid.ds);
          if (course.filter((i) => Number.isFinite(g.n[i])).length < MIN_COVERAGE * course.length || g.offRoadShare > MAX_OFF_ROAD_SHARE) continue;
          got.push(encodeLap({ car, version, lapS: rec.lapTimeMs / 1000, input: lap.conditions.input ?? '', n: g.n, v: g.v, throttle: g.throttle, brake: g.brake }));
          n++;
        }
      }
      if (got.length) appendFileSync(part, got.join('\n') + '\n');
      laps += n;
      return n;
    });
    renameSync(part, file);
    console.log(`${id}: ${laps} laps, ${counts.filter((n) => n >= 10).length} cars with 10 or more, ${counts.filter((n) => n > 0).length} with any`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
