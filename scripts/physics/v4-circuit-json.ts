/**
 * Writes the `loadCircuit` JSON the page sends V4 for a circuit (`load_circuit_json`: lap length, DRS zones, 2026
 * straights, distance to the next braking zone per sample, the 2026 energy rules, the pit lane's limit), built the way
 * the page builds it: the circuit set from its track file (`setActiveTrack`), built at the game's sample count, and read
 * off the game's own car (`F12026CarSim.v4CircuitRules`, `circuitJson`). For native harnesses that run V4 without the
 * page.
 *
 *   npx tsx scripts/physics/v4-circuit-json.ts <out dir> <track id>[=<track_data.json>] ...
 *
 * Each circuit is read from public/tracks/<id>/track_data.json unless a file is named; writes <out dir>/<id>.circuit.json.
 * Hosted circuits' files (librecorsa.org only, docs/HOSTED-CONTENT.md) give local output only: never commit it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { setActiveTrack, getActiveTrackData, GAME_TRACK_SAMPLES } from '../../src/lib/track-data';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { circuitJson } from '../../src/lib/v4-session-inputs';

const [outDir, ...tracks] = process.argv.slice(2);
if (!outDir || tracks.length === 0) {
  console.error('usage: npx tsx scripts/physics/v4-circuit-json.ts <out dir> <track id>[=<track_data.json>] ...');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
let failed = 0;
for (const arg of tracks) {
  const [id, named] = arg.split('=');
  const file = named || `public/tracks/${id}/track_data.json`;
  if (!fs.existsSync(file)) {
    console.error(`${id}: no track file (${file})`);
    failed++;
    continue;
  }
  setActiveTrack(id, JSON.parse(fs.readFileSync(file, 'utf8')));
  const json = circuitJson(new F12026CarSim(getActiveTrackData(GAME_TRACK_SAMPLES)).v4CircuitRules());
  const out = path.join(outDir, `${id}.circuit.json`);
  fs.writeFileSync(out, json);
  const c = JSON.parse(json) as { lapLengthM: number; drsZones: unknown[]; straightZones: unknown[]; brakeAheadM: unknown[]; ersCircuit: unknown; pitLimitKmh: number | null };
  console.log(
    `${id}: ${out} (${json.length} B): lap ${c.lapLengthM.toFixed(1)} m, ${c.drsZones.length} DRS, ${c.straightZones.length} straights, ` +
      `${c.brakeAheadM.length} braking points, energy rules ${c.ersCircuit ? 'yes' : 'none'}, pit limit ${c.pitLimitKmh ?? 'default'}`
  );
}
process.exit(failed ? 1 : 0);
