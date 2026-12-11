/**
 * The deforming tyre's shape (`src/lib/render/tyre-shape.ts`, the maths tyre-deformation.ts's GLSL and
 * webgpu/car-tyres.ts's TSL transcribe) on the shipped tyre meshes: the LC26's, the AMG GT3 Evo's (a coarse, subdivided
 * tread), the Porsche 934 RSR's rear (a flat, square-shouldered tread on a mesh 4 mm bigger than the car's figure) and
 * the Chaparral 2D's. Each is installed as the car models do, the road put under it as the corner rig does, and every
 * vertex deformed:
 *
 *   npx tsx scripts/verify/verify-tyre-shape.ts [--png <dir>]
 *
 * - the bead never moves (its ring within 0.05 mm; the ring 1.4 mm up the sidewall, where the bow starts, within
 *   1 mm); nothing ends under the road;
 * - the tread the road reaches is on it (a rounded crown flattens: the footprint is the tread under the road at rest,
 *   never wider than the tyre), and no footprint vertex is pushed past the tyre's width;
 * - a sidewall ring turns no more sharply than at rest (a smooth curve, no fold at the patch's edges);
 * - the normals stay unit; the GLSL declares the uniforms the tyre hands over;
 * - the patch's squash is capped, eased by a 30 Hz low-pass over the frame's time, held within a frame.
 *
 * With --png, drawings of the LC26's front section and lower sidewall (grey at rest, blue as it shipped, red now) go to
 * <dir>.
 */
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import * as THREE from 'three';
import {
  applyCase,
  deformAll,
  drawShape,
  loadTyre,
  shapeStats,
  shippedShape,
  uniformRemapShape,
  type ShapeCase,
  type ShapeStats,
  type TyreUnderTest,
} from '../lib/tyre-shape-audit';
import { skipSuiteWithout } from '../lib/hosted-files';
import type { TyreVisualState } from '../../src/lib/sim/simulator-car';

const LC26 = 'public/cars/f12026/model/f12026.glb';
const AMG = 'public/cars/amg-gt3-evo/model/amg-gt3-evo.glb';
const P934 = 'public/cars/porsche-934-rsr/model/porsche-934-rsr.glb';
const CHAPARRAL = 'public/cars/chaparral-2d/model/chaparral-2d.glb';
skipSuiteWithout(LC26, AMG, P934, CHAPARRAL);

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const f1 = (x: number) => x.toFixed(1);
const f2 = (x: number) => x.toFixed(2);

// The radii and half-widths the car models install them with (the LC26: its mesh's box; the ported cars: their extras)
const tyres: TyreUnderTest[] = [
  loadTyre(LC26, 'WHEEL_RF_TYRE', 0.35931190848350525, 0.16672220826148987, 'LC26 front'),
  loadTyre(AMG, 'WHEEL_RF_TYRE', 0.340369963253215, 0.14614200592041027, 'AMG GT3 Evo front'),
  loadTyre(P934, 'WHEEL_RR_TYRE', 0.31288, 0.18506, 'Porsche 934 RSR rear'),
  loadTyre(CHAPARRAL, 'WHEEL_RF_TYRE', 0.32773, 0.13013, 'Chaparral 2D front'),
];

/** The audit's two squashes on a level road, then a cambered wheel, a kerb's step across and along, a spun one leaning */
const CASES: (ShapeCase & { level?: boolean })[] = [
  { name: 'level, 13.7 mm', squashM: 0.0137, level: true },
  { name: 'level, 36.1 mm', squashM: 0.0361, level: true },
  { name: 'cambered 3.5°, 13.7 mm', squashM: 0.0137, camberRad: 0.061, level: true },
  { name: 'kerb 20 mm up across the tread', squashM: 0.02, stepAcross: [0.04, 0.02], level: true },
  { name: 'step 15 mm up ahead', squashM: 0.02, stepAlong: [0.06, 0.015] },
  { name: 'spun, leaning and wound up', squashM: 0.0137, spinRad: 1.234, carcass: [-0.012, 0.01] },
];

for (const tyre of tyres) {
  const { beadM, shoulderM, outerM } = tyre.radii;
  console.log(
    `\n=== ${tyre.label}: bead ${f1(beadM * 1000)} mm, shoulder ${f1(shoulderM * 1000)} mm, crown ${f1(outerM * 1000)} mm ===`
  );
  const declared = [...tyre.glsl.matchAll(/^uniform \w+ (\w+);/gm)].map((m) => m[1]).sort();
  const handed = Object.keys(tyre.uniforms).sort();
  check(
    'The GLSL declares every uniform the tyre hands over, and no other',
    declared.join() === handed.join(),
    `${handed.length} uniforms`
  );
  const profile = tyre.uniforms.uTyreProfile.value as THREE.Vector3;
  check(
    "The section is the mesh's own: its bead the innermost radius (not a share of the crown)",
    profile.x === beadM && profile.z === outerM && Math.abs(beadM - tyre.meshBeadM) < 1e-6,
    `bead ${f1(beadM * 1000)} mm = ${f2(beadM / outerM)} of the crown`
  );

  for (const c of CASES) {
    applyCase(tyre, c);
    const s = shapeStats(tyre, deformAll(tyre, c.spinRad ?? 0));
    const lean = Math.abs(c.carcass?.[0] ?? 0) * 1.4 * 1000;
    const where = `${tyre.label}, ${c.name}`;
    check(
      `${where}: the bead stays on the rim, nothing ends under the road`,
      s.beadMoveMm <= 0.05 && s.nearBeadMoveMm <= 1 && s.underRoadMm <= 0.5 && s.badNormals === 0,
      `bead ${f2(s.beadMoveMm)} mm (within 1.4 mm of it ${f2(s.nearBeadMoveMm)}), deepest under the road ${f2(s.underRoadMm)} mm`
    );
    check(
      `${where}: the footprint is the tread the road reaches, no wider than the tyre`,
      s.footWidthMm <= s.tyreWidthMm && s.footMaxXMm <= s.restMaxXMm + lean + 0.5 && s.footWidthMm >= 0.95 * s.restChordWidthMm,
      `${f1(s.footWidthMm)} × ${f1(s.footLengthMm)} mm (the road reaches ${f1(s.restChordWidthMm)} mm of a ${f1(s.tyreWidthMm)} mm tyre), widest ${f1(s.footMaxXMm)} of ${f1(s.restMaxXMm)} mm`
    );
    if (c.level) {
      check(
        `${where}: the tread the road reached is on it, and a sidewall ring turns as smoothly as at rest`,
        s.treadHoverMm <= 0.5 && s.ringTurnDeg <= s.ringTurnRestDeg + 3,
        `highest tread off the road ${f2(s.treadHoverMm)} mm; ring turns ${f1(s.ringTurnDeg)}° (at rest ${f1(s.ringTurnRestDeg)}°); bulge to ${f1(s.maxXMm)} mm`
      );
    } else {
      console.log(
        `  info  ${where}: highest tread off the road ${f2(s.treadHoverMm)} mm, ring turns ${f1(s.ringTurnDeg)}° (at rest ${f1(s.ringTurnRestDeg)}°)`
      );
    }
  }

  // As it shipped: the hub drawn 1.4 × the squash down, the tread clipped onto the road along its normal, the bulge
  for (const d of [0.0137, 0.0361]) {
    applyCase(tyre, { name: '', squashM: 1.4 * d });
    const before: ShapeStats = shapeStats(tyre, deformAll(tyre, 0, shippedShape(tyre, d)));
    applyCase(tyre, { name: '', squashM: d });
    const uniform = shapeStats(tyre, deformAll(tyre, 0, uniformRemapShape(tyre)));
    console.log(
      `  info  ${tyre.label}, ${f1(d * 1000)} mm, as it shipped: bead band moved ${f2(before.nearBeadMoveMm)} mm, footprint ${f1(before.footWidthMm)} mm wide (tyre ${f1(before.tyreWidthMm)}), widest ${f1(before.maxXMm)} mm; one remap for the whole section: footprint ${f1(uniform.footWidthMm)} mm wide`
    );
  }
}

console.log('\n=== The patch squash on the CPU ===');
{
  const tyre = tyres[0];
  const { handle } = tyre;
  const H = tyre.radii.outerM - tyre.radii.beadM;
  check(
    'The squash is capped at 0.45 of the section',
    Math.abs(handle.squashOf(0.2) - 0.45 * H) < 1e-9 && handle.squashOf(-0.01) === 0,
    `cap ${f1(handle.squashOf(0.2) * 1000)} mm of a ${f1(H * 1000)} mm section`
  );
  const state = { verticalDeflectionM: 0, lateralForceN: 0 } as unknown as TyreVisualState;
  const squash = () => tyre.uniforms.uDeflection.value as number;
  handle.update(state, 0, 0.01, 10);
  handle.update(state, 0, 0.03, 10 + 1 / 60);
  const step60 = squash();
  handle.update(state, 0, 0.0, 10 + 1 / 60);
  const sameFrame = squash();
  handle.update(state, 0, 0.03, 10 + 1 / 60 + 1 / 240);
  const step240 = squash();
  handle.update(state, 0, 0.02, 30);
  const afterGap = squash();
  handle.update(state, 0, 0.015);
  const untimed = squash();
  check(
    'A 30 Hz low-pass: most of a step in one 60 fps frame, less in a 240 fps one, held within a frame, taken as it is after a gap or without a time',
    step60 > 0.01 + 0.9 * 0.02 && step60 < 0.03 && sameFrame === step60 && step240 > step60 && step240 < 0.03 && afterGap === 0.02 && untimed === 0.015,
    `10 → 30 mm: ${f2(step60 * 1000)} mm after 1/60 s, ${f2(step240 * 1000)} mm 1/240 s later; a second view in the frame ${f2(sameFrame * 1000)} mm`
  );
}

const pngAt = process.argv.indexOf('--png');
if (pngAt > 0) {
  const dir = process.argv[pngAt + 1];
  mkdirSync(dir, { recursive: true });
  const tyre = tyres[0];
  for (const d of [0.0137, 0.0361]) {
    applyCase(tyre, { name: '', squashM: 0 });
    const rest = deformAll(tyre, 0, (p, n) => ({ p, n, flat: 0 }));
    applyCase(tyre, { name: '', squashM: d });
    const now = deformAll(tyre, 0);
    // The shipped shape on its own road (1.4 × deeper), drawn against the same road
    applyCase(tyre, { name: '', squashM: 1.4 * d });
    const shipped = deformAll(tyre, 0, shippedShape(tyre, d)).map((v) => ({ ...v, out: { ...v.out, y: v.out.y - 0.4 * d } }));
    applyCase(tyre, { name: '', squashM: d });
    const file = join(dir, `lc26-shape-${(d * 1000).toFixed(1)}mm.png`);
    drawShape(file, tyre, [
      { verts: rest.map((v) => ({ ...v, out: { ...v.out, y: v.out.y } })), rgb: [170, 170, 170] },
      { verts: shipped, rgb: [0, 90, 220] },
      { verts: now, rgb: [220, 30, 30] },
    ]);
    console.log(`  wrote ${file}`);
  }
}

console.log(`\nTyre shape: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
