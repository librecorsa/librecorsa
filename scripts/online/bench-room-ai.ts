/**
 * The room host's page cost with 0, 2 and 6 AI drivers (src/lib/sim/room-ai.ts): a host on Physics V4 and a guest racing
 * at RISE short (scripts/lib/room-race-harness.ts `RoomAiRace`), the host's whole frame timed (the road, the link, the AI
 * cars, race control), racing frames only, the first seconds left out. V4 steps the cars in its worker: its time is what a
 * whole step takes here besides. Bundle it: tsx's interop adds ~40 % to the physics.
 *
 *   npx esbuild scripts/online/bench-room-ai.ts --bundle --platform=node --format=esm --outfile=<scratch>/bench-room-ai.mjs \
 *     --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);"
 *   node <scratch>/bench-room-ai.mjs [seconds]
 */
import { loadCircuit, RoomAiRace } from '../lib/room-race-harness';

const TRACK = 'rwanda_official_short';
const RACE_S = Number(process.argv[2] ?? 60);
const WARMUP_S = 8;

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / Math.max(1, s.length);
  return { mean, p50: s[Math.floor(s.length * 0.5)] ?? NaN, p95: s[Math.floor(s.length * 0.95)] ?? NaN, max: s[s.length - 1] ?? NaN };
};
const fmt = (v: number) => v.toFixed(2).padStart(6);

async function main(): Promise<void> {
  const circuit = loadCircuit(TRACK);
  if (!circuit) {
    console.log(`SKIP  ${TRACK} isn't here`);
    process.exit(0);
  }
  console.log(`room host page cost, ${TRACK}, host + 1 guest, ${RACE_S} s racing (first ${WARMUP_S} s left out), ms per 60 Hz frame`);
  console.log('pass  AI   page mean   p50    p95    max   | AI cars mean   p95 | whole step, both sides and V4 | AI made (ms)');
  for (const pass of [1, 2]) {
    for (const n of pass === 1 ? [0, 2, 6] : [6, 2, 0]) {
      const h = await RoomAiRace.create(circuit.track, circuit.root, { trackId: TRACK, vehicle: 'lc26', aiDrivers: n, laps: 5, guest: true });
      await h.startRace(500);
      while (h.host.frame?.phase !== 'racing') await h.step();
      const steps: number[] = [];
      for (let i = 0; i < RACE_S * 60; i++) {
        const t0 = performance.now();
        await h.step();
        steps.push(performance.now() - t0);
      }
      const skip = WARMUP_S * 60;
      const f = stats(h.hostFrameMs.slice(skip));
      const ai = stats(h.aiMs.slice(skip));
      console.log(
        `  ${pass}    ${n}   ${fmt(f.mean)}   ${fmt(f.p50)} ${fmt(f.p95)} ${fmt(f.max)}   | ${n === 0 ? '     -      -' : `${fmt(ai.mean)} ${fmt(ai.p95)}`} | ${fmt(stats(steps.slice(skip)).mean)}                        | ${n === 0 ? '-' : fmt(h.roomAi.lastBuildMs)}`,
      );
      await h.close();
    }
  }
  process.exit(0);
}
void main();
