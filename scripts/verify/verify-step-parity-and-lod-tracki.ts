/**
 * Verifies:
 *  Tier-2 LOD `planCurvature`: integrates `trackI` at the same effective rate per second as Tier-1 LOD.
 *
 * Usage: npx tsx scripts/verify/verify-step-parity-and-lod-tracki.ts
 */
import '../lib/needs-rise';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createFlatTestTrack } from '../lib/flat-track';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const pad = createFlatTestTrack(6000, 1200);

// ---------------------------------------------------------------------------
// Tier-2 LOD planCurvature integrates trackI at same rate/s as Tier-1 LOD
// ---------------------------------------------------------------------------
{
  const sim1 = createAmgGt3Sim(pad);
  const sim2 = createAmgGt3Sim(pad);
  // Minimal mock AiDrivePlan with zero lateral target so errLeft is constant
  const nGrid = new Float32Array(1200);
  const kappaGrid = new Float32Array(1200);
  const plan = {
    track: { kappa: kappaGrid, ds: pad.totalLengthM / 1200 },
    n: nGrid,
    limits: { lateral: () => 15, gripScale: 1 },
  };
  sim1.teleportToDistance(500, 40, 1.0);
  sim2.teleportToDistance(500, 40, 1.0);
  const p = pad.projectWorldToTrack(sim1.worldPosition.x, sim1.worldPosition.z, 500);
  const callPlan = (sim: unknown, h: number) =>
    (sim as { planCurvature: (pl: unknown, proj: unknown, speed: number, dtS: number) => number; trackI: number }).planCurvature(plan, p, 40, h);
  // 20 steps of 2 ms (Tier-1) vs 5 steps of 8 ms (Tier-2) = 40 ms total
  for (let i = 0; i < 20; i++) callPlan(sim1, 0.002);
  for (let i = 0; i < 5; i++) callPlan(sim2, 0.008);
  const trackI1 = (sim1 as unknown as { trackI: number }).trackI;
  const trackI2 = (sim2 as unknown as { trackI: number }).trackI;
  check(
    'Tier-2 LOD planCurvature integrates trackI at same rate/s as Tier-1 LOD',
    Math.abs(trackI1) > 1e-4 && Math.abs(trackI1 - trackI2) < 1e-9,
    `tier1=${trackI1.toFixed(6)}, tier2=${trackI2.toFixed(6)}`
  );
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nThe Tier-2 LOD trackI check passed.');
