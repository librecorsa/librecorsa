/**
 * The track-edge lines (src/lib/render/track-edge-visual.ts):
 *   npx tsx scripts/verify/verify-track-edge-lines.ts
 *
 * Verifies:
 *  - Off by default.
 *  - Every point of both lines is on the road by race control's own layout-edge test (course-limits.ts), inside the
 *    road's edge and so off the kerbs.
 *  - Broken where the pit lane's road leaves and rejoins the lap, and only there (RISE Motordrome; the Circuit de la Sarthe 1982 too
 *    where the hosted file is present).
 *  - Drawn close ahead of the car only, never further than the racing line's length, fading out.
 *  - White, or the racing line's braking colour at each point.
 *  - Seated on the ground once it is in; a driving aid (the overlay layer); a frame reuses its buffers; hidden, no work.
 */
import '../lib/use-procedural-track';
import fs from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, type BuiltTrackData } from '../../src/lib/track-data';
import { activateTrackOrProcedural } from '../lib/procedural-circuit';
import { AMG_GT3_PROFILE_CAR } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { brakingGuideFor, sampleProfile } from '../../src/lib/sim/speed-profile';
import { beyondLayoutEdge } from '../../src/lib/sim/course-limits';
import { evaluateDynamicBrakingUrgency } from '../../src/lib/sim/track-occupancy';
import { createGroundHit, type GroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { createTrackEdgeVisual, PIT_GAP_M, PIT_JOIN_M } from '../../src/lib/render/track-edge-visual';
import { OVERLAY_LAYER } from '../../src/lib/render/layers';
import { DEFAULT_RACING_LINE_STYLE, EDGE_AHEAD_M, LENGTH_AHEAD_M, WARNING_THRESHOLDS, urgencyColour, type Rgba } from '../../src/lib/render/racing-line-style';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

check('Off by default, white when on', !DEFAULT_RACING_LINE_STYLE.edges && DEFAULT_RACING_LINE_STYLE.edgeColour === 'white');

const VERTS = 16;

function circuit(id: string, label: string, full: boolean): void {
  activateTrackOrProcedural(id);
  const track: BuiltTrackData = getActiveTrackData(1200);
  const samples = track.samples;
  const n = samples.length;
  const L = track.totalLengthM;
  const stepM = L / n;
  const edges = createTrackEdgeVisual(track);
  edges.update({ carS: 0, carSpeedMs: 30, guide: null }, true);
  const pos = (edges.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;

  // On the road by race control's layout-edge test, at both ends of every slot and across the glow's width
  let off = 0;
  let worstMargin = Infinity;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i];
    for (let v = 0; v < VERTS; v++) {
      // Vertices 0, 1 of each quad are at the slot's own sample
      if (v % 4 > 1) continue;
      const x = pos[(i * VERTS + v) * 3];
      const z = pos[(i * VERTS + v) * 3 + 2];
      if (beyondLayoutEdge(s0, x, z)) off++;
      const bl = Math.hypot(s0.binormal.x, s0.binormal.z) || 1;
      const lat = Math.abs(((x - s0.position.x) * s0.binormal.x + (z - s0.position.z) * s0.binormal.z) / bl);
      worstMargin = Math.min(worstMargin, s0.width / 2 - lat);
    }
  }
  check(`${label}: every point on the road by race control's layout-edge test`, off === 0, `${off} off`);
  check(`${label}: inside the road's own edge, off the kerbs`, worstMargin > 0, `closest ${(worstMargin * 100).toFixed(0)} cm inside`);

  // Broken where the pit lane's road meets the lap
  const lane = track.pitLane ?? null;
  const broken = [0, 0];
  let brokenFar = 0;
  for (let side = 0; side < 2; side++) {
    for (let i = 0; i < n; i++) {
      if (edges.drawnAt[side][i]) continue;
      broken[side]++;
      if (lane) {
        // A broken slot's own edge point, or the next one's, lies within the gap of the lane's centreline
        let near = Infinity;
        for (const j of [i, (i + 1) % n]) {
          const sp = samples[j];
          const o = (side ? 1 : -1) * (sp.width / 2 - 0.32);
          const ex = sp.position.x + sp.binormal.x * o;
          const ez = sp.position.z + sp.binormal.z * o;
          for (let k = 0; k < lane.px.length; k++) {
            const m = lane.cum[k];
            const join = (m >= lane.leaveM && m <= lane.leaveM + PIT_JOIN_M) || (m <= lane.rejoinM && m >= lane.rejoinM - PIT_JOIN_M);
            if (join) near = Math.min(near, Math.hypot(lane.px[k] - ex, lane.pz[k] - ez));
          }
        }
        if (near >= PIT_GAP_M) brokenFar++;
      }
    }
  }
  if (lane) {
    check(`${label}: broken where the pit lane meets the lap`, broken[0] + broken[1] > 0, `left ${broken[0]}, right ${broken[1]} samples`);
    check(`${label}: and only there (a sliver of the lap)`, brokenFar === 0 && broken[0] + broken[1] < 0.08 * n, `${brokenFar} breaks away from the lane`);
  } else {
    check(`${label}: no pit lane, never broken`, broken[0] + broken[1] === 0);
  }
  if (!full) {
    edges.dispose();
    return;
  }

  // Close ahead of the car, never further than the racing line's length
  for (const length of ['lap', 'short'] as const) {
    edges.setStyle({ length });
    edges.update({ carS: 500, carSpeedMs: 50, guide: null }, true);
    const aheadM = Math.min(EDGE_AHEAD_M, LENGTH_AHEAD_M[length]);
    const range = edges.mesh.geometry.drawRange;
    const drawnM = edges.stats.drawn * stepM;
    check(
      `${label}: ${length} line, the edges reach ${aheadM} m ahead (and a little behind)`,
      drawnM >= aheadM && drawnM < aheadM + 6 + 3 * stepM && range.count === edges.stats.drawn * 24,
      `${drawnM.toFixed(0)} m drawn`
    );
  }
  edges.setStyle({ length: 'lap' });

  // Colour: white, or the braking colour
  const guide = brakingGuideFor(samples, 'amg-gt3', AMG_GT3_PROFILE_CAR, 'gt3');
  const col = (edges.mesh.geometry.getAttribute('color') as THREE.BufferAttribute).array as Float32Array;
  const carS = 1500;
  const v = sampleProfile(guide.speedMs, carS, L) * 1.1;
  edges.update({ carS, carSpeedMs: v, guide }, true);
  const carIdx = Math.floor(carS / stepM) % n;
  let whiteOk = true;
  for (let k = 0; k < 10; k++) {
    const o = ((carIdx + k) % n) * VERTS * 4;
    if (!(col[o] === col[o + 1] && col[o + 1] === col[o + 2] && Math.abs(col[o] - col[o + 3]) < 1e-6 && col[o + 3] > 0.9)) whiteOk = false;
  }
  check(`${label}: white`, whiteOk);
  edges.setStyle({ colour: 'braking' });
  edges.update({ carS, carSpeedMs: v, guide }, true);
  const rgba: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  let worst = 0;
  let reds = 0;
  for (let k = 0; k < 30; k++) {
    const i = (carIdx + k) % n;
    const u = evaluateDynamicBrakingUrgency(track, carS, v, samples[i].s, guide, WARNING_THRESHOLDS.normal.leadS);
    urgencyColour(u, 'braking', WARNING_THRESHOLDS.normal, rgba);
    if (u >= 0.62) reds++;
    const o = i * VERTS * 4;
    const a = col[o + 3];
    worst = Math.max(worst, Math.abs(col[o] - rgba.r * a), Math.abs(col[o + 1] - rgba.g * a), Math.abs(col[o + 2] - rgba.b * a));
  }
  check(`${label}: the braking colour is the racing line's at each point`, worst < 1e-6, `worst ${worst.toExponential(1)}, ${reds} red of 30`);

  // Seated, a driving aid, buffers reused, hidden
  const hit = createGroundHit();
  void hit;
  const flat: GroundQuery = {
    query(_x, _z, _probeY, out) {
      out.height = 123;
      return true;
    },
  };
  edges.seat(flat);
  check(`${label}: seated on the ground once it is in`, Math.abs(pos[1] - 123.04) < 1e-3, `y ${pos[1].toFixed(3)}`);
  check(`${label}: on the overlay layer (view and both headset eyes; no mirrors, no reflections)`, edges.mesh.layers.mask === 1 << OVERLAY_LAYER);
  const before = col;
  edges.update({ carS: 900, carSpeedMs: 50, guide }, true);
  check(`${label}: a frame rewrites the same buffers`, (edges.mesh.geometry.getAttribute('color') as THREE.BufferAttribute).array === before);
  edges.update({ carS: 900, carSpeedMs: 50, guide }, false);
  check(`${label}: hidden, nothing drawn and no work`, !edges.mesh.visible && edges.stats.drawn === 0 && edges.stats.urgencyEvals === 0);
  edges.dispose();
}

circuit('rwanda_official', 'RISE Motordrome', true);
const LE_MANS = 'public/tracks/le_mans_82/track_data.json';
if (fs.existsSync(LE_MANS)) circuit('le_mans_82', 'Circuit de la Sarthe 1982', false);
else console.log('SKIP  Circuit de la Sarthe 1982 (hosted, not in this copy)');

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll track-edge line checks passed.');
