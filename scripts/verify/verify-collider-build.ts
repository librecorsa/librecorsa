/**
 * The ground and barrier colliders a circuit builds as the game does (`trackColliders`), fingerprinted: a sha256 over
 * every array `toBuffers` hands a worker, and the layers' tags. Two checkouts' fingerprints for the same circuit are
 * equal when a change to how the colliders are built leaves every query's answer as it was. Also prints how long the
 * build took and how far the process's memory rose while it ran (run one circuit per process for that figure).
 *
 *   npx tsx scripts/verify/verify-collider-build.ts <trackId> [--json]
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { trackColliders } from '../../src/lib/sim/track-colliders';
import { loadGlbGeometry } from '../lib/glb-geometry';

const args = process.argv.slice(2);
const json = args.includes('--json');
const id = args.find((a) => !a.startsWith('--'));
if (!id) {
  console.error('usage: npx tsx scripts/verify/verify-collider-build.ts <trackId> [--json]');
  process.exit(2);
}
const dataPath = `public/tracks/${id}/track_data.json`;
if (!existsSync(dataPath)) {
  console.log(`SKIP  ${id}: no track data here (a hosted circuit not downloaded)`);
  process.exit(0);
}
setActiveTrack(id, JSON.parse(readFileSync(dataPath, 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
if (!existsSync(`public${track.meshUrl}`)) {
  console.log(`SKIP  ${id}: no model here (a hosted circuit not downloaded)`);
  process.exit(0);
}
const root = loadGlbGeometry(`public${track.meshUrl}`);
(globalThis as { gc?: () => void }).gc?.();
const rssBefore = process.memoryUsage().rss;
const maxBefore = process.resourceUsage().maxRSS * 1024;
const t0 = performance.now();
const colliders = trackColliders(root);
const buildMs = performance.now() - t0;
const maxAfter = process.resourceUsage().maxRSS * 1024;

const fingerprint = (buffers: object | null): { sha: string; bytes: number } => {
  if (!buffers) return { sha: 'none', bytes: 0 };
  const h = createHash('sha256');
  let bytes = 0;
  for (const [key, value] of Object.entries(buffers).sort(([a], [b]) => a.localeCompare(b))) {
    h.update(key);
    if (ArrayBuffer.isView(value)) {
      h.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      bytes += value.byteLength;
    } else {
      h.update(JSON.stringify(value));
    }
  }
  return { sha: h.digest('hex').slice(0, 16), bytes };
};
const ground = fingerprint(colliders.ground?.toBuffers() ?? null);
const walls = fingerprint(colliders.walls.toBuffers());
const rise = maxAfter > maxBefore ? (maxAfter - rssBefore) / 1e6 : NaN;
const out = {
  id,
  ground: ground.sha,
  walls: walls.sha,
  groundMB: +(ground.bytes / 1e6).toFixed(1),
  buildMs: Math.round(buildMs),
  peakRiseMB: Number.isNaN(rise) ? null : Math.round(rise),
};
if (json) console.log(JSON.stringify(out));
else
  console.log(
    `${id.padEnd(16)} ground ${out.ground} (${out.groundMB} MB kept)  walls ${out.walls}  build ${out.buildMs} ms  ` +
      `memory rose ${out.peakRiseMB === null ? 'no higher than before the build' : `${out.peakRiseMB} MB`} while building`
  );
