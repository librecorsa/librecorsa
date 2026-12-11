/**
 * How hard the cars hit the barriers on laps that should count, and whether they touch one at all: the board's hard-hit
 * rule (src/lib/sim/wall-hit.ts) is set above these, and race control's barrier rule (track-limits.ts: any contact
 * while moving deletes a circuit's lap) needs the clean laps to touch none. For each circuit, each car with a passing plan check (`metadata.aiPlans` / `aiPlansByLine`) drives a
 * flying AI lap on the full physics (lib/physics-lap.ts) on the line the game gives it, and the hardest impact of the
 * timed lap is its speed into the wall; its contact is the rise of the car's `wallContactS` channel over the lap, what
 * race control reads, and each touch is listed where it began (lap distance, offset from the centreline). `--edge` drives the same cars on the line pushed out to the road's edge at every
 * corner exit (the outer wheels on or past the line, where a street circuit's walls stand), the brushes the rule must
 * leave alone; `--margin` sets how far inside the road's edge the car's centre then runs (0.6 m by default). `--own`
 * drives a car with no passing plan check on its own driver instead of leaving it out (circuits where no plan passed).
 *
 *   npx tsx scripts/ai/wall-hit-scan.ts [--tracks monaco,norisring] [--cars f12026-car,amg-gt3] [--edge [--margin 0.3]] [--own] [--json out.json]
 *
 * Without `--tracks`, every circuit this copy has the files for. Prints one line per lap and a summary.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getActiveTrackData, planCheckFor, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { HARD_WALL_HIT_MS } from '../../src/lib/sim/wall-hit';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { missingCircuitFile } from '../lib/hosted-files';
import { physicsLap, physicsLapLine, physicsLapVehicle, type PhysicsLapCar } from './lib/physics-lap';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const edge = argv.includes('--edge');
const margin = Number(opt('margin', '0.6'));
const own = argv.includes('--own');
const asked = opt('tracks', '').split(',').filter(Boolean);
const tracks = asked.length
  ? asked
  : readdirSync('public/tracks').filter((id) => existsSync(`public/tracks/${id}/track_data.json`) && missingCircuitFile(id) === null).sort();
const cars = opt('cars', 'f12026-car,amg-gt3,lc26').split(',').map((c) => physicsLapVehicle(c as PhysicsLapCar));

interface Row {
  track: string;
  car: string;
  line: string;
  /** Driven on its own driver (`--own`, no passing plan check here) */
  ownDriver?: boolean;
  lapS: number;
  wallHits: number;
  maxWallImpactMs: number;
  /** Contact while moving over the timed lap (s), and where each touch began */
  wallContactS: number;
  wallTouches: { s: number; n: number; speedMs: number }[];
  offTrackFrames: number;
}
const rows: Row[] = [];
for (const trackId of tracks) {
  if (missingCircuitFile(trackId) !== null) {
    console.log(`${trackId}: SKIP (files missing)`);
    continue;
  }
  const raw = JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson;
  setActiveTrack(trackId, raw);
  const track = getActiveTrackData(1200);
  const t = aiTrackFor(track);
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  for (const car of cars) {
    const line = physicsLapLine(car, track);
    // Only a car the game puts on plans here: its plan's lap is the clean lap the field drives (or its own driver's)
    const onPlan = planCheckFor(car, line)?.ok === true;
    if (!onPlan && !own) continue;
    const offsets = new Float64Array(t.n);
    for (let i = 0; i < t.n; i++) {
      const sample = track.getSampleAtDistance(i * t.ds);
      const n = aiLineOffsetM(sample, line);
      if (!edge) {
        offsets[i] = n;
        continue;
      }
      // At the edge where the line already runs wide (a corner exit, an entry), the outer wheels to the line or past it
      const half = sample.width / 2;
      offsets[i] = Math.abs(n) > half - 2 ? Math.sign(n) * (half - margin) : n;
    }
    const lap = physicsLap(track, root, car, offsets, 0.95, undefined, { line, plan: onPlan });
    const row: Row = { track: trackId, car, line, ...(onPlan ? {} : { ownDriver: true }), lapS: lap.lapS, wallHits: lap.wallHits, maxWallImpactMs: lap.maxWallImpactMs, wallContactS: lap.wallContactS, wallTouches: lap.wallTouches, offTrackFrames: lap.offTrackFrames };
    rows.push(row);
    console.log(
      `${trackId} · ${car} (${line}${edge ? `, edge ${margin} m` : ''}${onPlan ? '' : ', own driver'}): ${Number.isFinite(lap.lapS) ? `${lap.lapS.toFixed(2)} s` : 'did not finish'}, ` +
        `${lap.wallHits} impacts, hardest ${lap.maxWallImpactMs.toFixed(2)} m/s${lap.maxWallImpactMs >= HARD_WALL_HIT_MS ? '  HARD' : ''}, ` +
        `contact ${lap.wallContactS.toFixed(3)} s${lap.wallTouches.length ? `  TOUCHED at ${lap.wallTouches.map((w) => `${w.s.toFixed(0)} m (${w.n.toFixed(2)} m, ${(w.speedMs * 3.6).toFixed(0)} km/h)`).join(', ')}` : ''}, ` +
        `${lap.offTrackFrames} off-track frames`
    );
  }
}
const finished = rows.filter((r) => Number.isFinite(r.lapS));
const hard = finished.filter((r) => r.maxWallImpactMs >= HARD_WALL_HIT_MS);
const worst = finished.reduce((m, r) => Math.max(m, r.maxWallImpactMs), 0);
const touched = finished.filter((r) => r.wallContactS > 0);
console.log(
  `\n${finished.length} finished laps (${rows.length - finished.length} not finished), ${finished.filter((r) => r.wallHits > 0).length} with any impact, ` +
    `hardest ${worst.toFixed(2)} m/s; ${hard.length} at or over ${HARD_WALL_HIT_MS} m/s${hard.length ? `: ${hard.map((r) => `${r.track}/${r.car}`).join(', ')}` : ''}; ` +
    `${touched.length} touching a barrier (race control deletes those)${touched.length ? `: ${touched.map((r) => `${r.track}/${r.car} ${r.wallContactS.toFixed(3)} s`).join(', ')}` : ''}`
);
if (opt('json', '')) writeFileSync(opt('json', ''), JSON.stringify({ edge, margin: edge ? margin : undefined, threshold: HARD_WALL_HIT_MS, rows }, null, 1));
process.exit(0);
