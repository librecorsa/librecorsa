/**
 * Drawn barriers made walls within areas (track data `mesh.barrierAreas`, `DrawnBarrierArea`):
 *
 * 1. on synthetic barriers: only the faces whose middle lies in an area are walls (two areas join, an L-shaped area
 *    holds its notch out), a mesh named whole in `barrierMeshes` is a wall everywhere, `name_chunkN` parts match their
 *    mesh's name, an area naming another mesh adds nothing, and the road-facing test still applies;
 * 2. at Jeddah (issue #426), with its model and track file on disk: the pit lane's left side had no wall in three
 *    places where a barrier is drawn: the entry road's concrete wall (the mouth clearance in `pitLaneWallExcluder` took
 *    its converted wall, 2.2-2.5 m off the lane's centre), the TecPro and concrete wall before the pit entry line and
 *    the first garage, and the exit road's concrete wall (both behind the pit wall from the lap: the converted circuit
 *    has walls along the lap's sides only). Without the areas, rays across the lane from its centre (square to it and
 *    45-60° either way) that meet the drawn barrier's road-facing face go on past it, and an AMG GT3 turned into it at
 *    70-90 km/h drives through it; with them every such ray meets a wall within `SOLID_PAST_DRAWN_M` of the face and
 *    the car stays on the lane's side. (The drawn model's own openings stay open: 2.5 m of tarmac between the TecPro
 *    and the end of the entry road's wall at lane 292 m, and a staggered joint in the concrete at lane 322 m.) The walls
 *    the areas add keep clear of the pit lane's centre, the lap's road and its racing lines, the ground changes only
 *    behind them (the pit road there is no longer the lap's margin, with a wall between), and a car driven down the
 *    lane from the road before the entry to the road after the exit touches no wall.
 *
 *   npx tsx scripts/verify/verify-barrier-areas.ts
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, getActiveTrackMetadata, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { TrackWallQuery, WALL_SEGMENT_STRIDE, createGroundHit, type DrawnBarrierArea } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { roadFacing, trackColliders } from '../../src/lib/sim/track-colliders';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { loadTrackGeometry } from '../lib/glb-geometry';
import { missingCircuitFile, noteSkip } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---------------------------------------------------------------------------
// 1. Synthetic barriers
// ---------------------------------------------------------------------------

/** An upright 1 m tall barrier along z = `z` from x = 0 to `faces` m, one 1 m quad (two triangles) per metre */
function barrier(name: string, faces: number, z = 0): THREE.Mesh {
  const pos: number[] = [];
  for (let i = 0; i < faces; i++) {
    pos.push(i, 0, z, i + 1, 0, z, i + 1, 1, z);
    pos.push(i, 0, z, i + 1, 1, z, i, 1, z);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  return mesh;
}
const rootOf = (...meshes: THREE.Mesh[]) => {
  const root = new THREE.Group();
  root.add(...meshes);
  return root;
};
/** An axis-aligned box as an area polygon */
const box = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const walls = (root: THREE.Object3D, barrierMeshes: string[], areas: DrawnBarrierArea[], facesRoad?: (x: number, z: number, nx: number, nz: number) => boolean) =>
  TrackWallQuery.fromTrackRoot(root, barrierMeshes, facesRoad, undefined, areas).segmentCount;
{
  const root = rootOf(barrier('wall', 20));
  const area: DrawnBarrierArea = { meshes: ['wall'], within: box(5, -1, 12, 1) };
  check('An area makes the faces with their middle inside it walls, and only those', walls(root, [], [area]) === 7, `${walls(root, [], [area])} of 20 faces (7 inside)`);
  const two = walls(root, [], [area, { meshes: ['wall'], within: box(15.2, -1, 17.2, 1) }]);
  check('Two areas naming one mesh both count', two === 9, `${two} faces (7 + 2)`);
  const notch: DrawnBarrierArea = { meshes: ['wall'], within: [[0, -1], [20, -1], [20, 2], [12, 2], [12, 0.5], [6, 0.5], [6, 2], [0, 2]] };
  const withNotch = walls(rootOf(barrier('wall', 20), barrier('wall', 20, 1)), [], [notch]);
  check('An L-shaped area holds its notch out', withNotch === 34, `${withNotch} faces (20 along z = 0, 14 along z = 1 outside the notch)`);
  check('A mesh named whole in barrierMeshes is a wall everywhere, areas or not', walls(root, ['wall'], [area]) === 20, `${walls(root, ['wall'], [area])} of 20 faces`);
  check('An area naming another mesh adds nothing', walls(root, [], [{ meshes: ['rail'], within: box(-10, -10, 30, 10) }]) === 0, `${walls(root, [], [{ meshes: ['rail'], within: box(-10, -10, 30, 10) }])} faces`);
  const chunks = walls(rootOf(barrier('wall_chunk3', 10), barrier('wall_chunkA', 10), barrier('wall2', 10)), [], [{ meshes: ['wall'], within: box(-1, -1, 30, 1) }]);
  check("An area names a mesh's exported name_chunkN parts, not other names", chunks === 10, `${chunks} faces (wall_chunk3's 10)`);
  const facing = walls(root, [], [{ meshes: ['wall'], within: box(-1, -1, 30, 1) }], () => false);
  check("The road-facing test applies to an area's faces", facing === 0, `${facing} faces with every face turned away`);
}

// ---------------------------------------------------------------------------
// 2. Jeddah's pit lane (issue #426)
// ---------------------------------------------------------------------------

/** A wall stands within this far past the drawn barrier's face along every ray that meets one (m) */
const SOLID_PAST_DRAWN_M = 0.5;
/** Before the areas, a ray or a car got at least this far past the drawn face (m): a gap, not a wall behind it */
const GAP_PAST_DRAWN_M = 1;
/** The walls the areas add stand at least this far from the pit lane's centre (`pitLaneWallExcluder`'s corridor, m) */
const LANE_CLEAR_M = 2;
/** ... at least this far outside the lap's road edge (m) */
const ROAD_CLEAR_M = 1;
/** ... and at least this far from each of the lap's racing lines (m) */
const LINE_CLEAR_M = 3;
/** A ground triangle whose corners all moved no more than this is the same triangle (m) */
const GROUND_SHIFT_M = 0.002;
/** Rays across the lane, at these angles to its direction (deg; 90 = square across it), up to `RAY_M` */
const RAY_ANGLES = [90, 60, 120, 45, 135];
const RAY_M = 20;
/**
 * The stretches of the pit lane (lane m) with a barrier drawn on its left and, before the areas, no wall at it: the
 * entry road's wall (the report's first gap, "460 m" from box 15), the TecPro and wall from the end of the entry road's
 * wall to the first garage (the second, before the pit entry line: the report's 5,873 m of the lap), the exit road's wall
 */
const STRETCHES = [
  { name: 'entry road wall', fromM: 126, toM: 168, drive: { atM: 135, angleDeg: 25, kmh: 90 } },
  { name: 'TecPro and wall before the pit entry line', fromM: 297, toM: 384, drive: { atM: 296, angleDeg: 35, kmh: 70 } },
  { name: 'exit road wall', fromM: 750, toM: 864, drive: { atM: 760, angleDeg: 30, kmh: 70 } },
] as const;

const missing = missingCircuitFile('jeddah');
if (missing) noteSkip("Jeddah's pit lane walls (issue #426)", missing);
else checkJeddah();

function checkJeddah() {
  const raw = JSON.parse(readFileSync('public/tracks/jeddah/track_data.json', 'utf8')) as RawTrackJson;
  /** The lap's samples: centre, direction and each racing line's offset from the centre (m, + right) */
  const samples = raw.samples as unknown as { p: number[]; t: number[]; ro?: number; roGt3?: number; roRoad?: number }[];
  const areas = (raw.metadata as { mesh?: { barrierAreas?: DrawnBarrierArea[] } }).mesh?.barrierAreas ?? [];
  check("Jeddah's track file names its pit lane's drawn barriers (mesh.barrierAreas)", areas.length > 0, `${areas.length} areas`);
  if (!areas.length) return;
  // The game's walls without the areas (as before) and with them, each on its own copy of the model
  const without = structuredClone(raw);
  delete (without.metadata as { mesh?: { barrierAreas?: unknown } }).mesh!.barrierAreas;
  setActiveTrack('jeddah', without);
  const meshUrl = getActiveTrackMetadata().mesh?.url;
  const rootBefore = loadTrackGeometry({ id: 'jeddah', meshUrl });
  const before = trackColliders(rootBefore);
  setActiveTrack('jeddah', raw);
  const track = getActiveTrackData(1200);
  const lane = track.pitLane!;
  const root = loadTrackGeometry({ id: 'jeddah', meshUrl });
  const after = trackColliders(root);

  // The drawn barriers themselves: the road-facing faces of the areas' meshes anywhere (a block's end is no wall)
  const meshNames = [...new Set(areas.flatMap((a) => a.meshes))];
  const drawnObjs: THREE.Object3D[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && meshNames.some((n) => o.name === n || o.name.startsWith(`${n}_chunk`))) drawnObjs.push(o);
  });
  const drawn = new TrackWallQuery(drawnObjs, { drawn: new Set(drawnObjs), facesRoad: roadFacing });

  const ids = new Int32Array(8192);
  /** Distance along the ray to the first segment of `w` it crosses whose height range reaches y (m), Infinity if none */
  const rayHit = (w: TrackWallQuery, x0: number, z0: number, dx: number, dz: number, y: number) => {
    const x1 = x0 + dx * RAY_M;
    const z1 = z0 + dz * RAY_M;
    const n = w.near((x0 + x1) / 2, (z0 + z1) / 2, RAY_M / 2 + 1, ids);
    const s = w.segments;
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const o = ids[k] * WALL_SEGMENT_STRIDE;
      if (y < s[o + 4] - 0.2 || y > s[o + 5] + 0.2) continue;
      const ax = s[o];
      const az = s[o + 1];
      const sx = s[o + 2] - ax;
      const sz = s[o + 3] - az;
      const den = dx * RAY_M * sz - dz * RAY_M * sx;
      if (Math.abs(den) < 1e-12) continue;
      const qx = ax - x0;
      const qz = az - z0;
      const t = (qx * sz - qz * sx) / den;
      const u = (qx * dz * RAY_M - qz * dx * RAY_M) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) best = Math.min(best, t * RAY_M);
    }
    return best;
  };
  const hit = createGroundHit();

  // 2a. Rays across the lane at each stretch, before and after
  for (const st of STRETCHES) {
    let rays = 0;
    let gapsBefore = 0;
    let worstBefore = 0;
    let openAfter = 0;
    let worstAfter = -Infinity;
    let worstAfterAt = '';
    for (let m = st.fromM; m <= st.toM; m += 1) {
      const p = lane.pointAt(m);
      const y = (after.ground?.query(p.x, p.z, p.y + 3, hit) ? hit.height : p.y) + 0.5;
      for (const deg of RAY_ANGLES) {
        // Left of the lane's direction (tx, tz) is (tz, -tx); the angle turns from straight ahead toward it
        const a = (deg * Math.PI) / 180;
        const dx = p.tx * Math.cos(a) + p.tz * Math.sin(a);
        const dz = p.tz * Math.cos(a) - p.tx * Math.sin(a);
        const d = rayHit(drawn, p.x, p.z, dx, dz, y);
        if (!Number.isFinite(d)) continue;
        rays++;
        const b = rayHit(before.walls, p.x, p.z, dx, dz, y);
        if (b > d + GAP_PAST_DRAWN_M) {
          gapsBefore++;
          worstBefore = Math.max(worstBefore, Math.min(b, RAY_M) - d);
        }
        const w = rayHit(after.walls, p.x, p.z, dx, dz, y);
        if (w > d + SOLID_PAST_DRAWN_M) openAfter++;
        if (w - d > worstAfter) {
          worstAfter = w - d;
          worstAfterAt = `lane ${m} m at ${deg}°`;
        }
      }
    }
    check(
      `Jeddah ${st.name} (lane ${st.fromM}-${st.toM} m): open before the areas`,
      rays > 0 && gapsBefore > rays / 2,
      `${gapsBefore} of ${rays} rays went ${GAP_PAST_DRAWN_M} m or more past the drawn barrier (up to ${worstBefore.toFixed(1)} m)`
    );
    check(
      `Jeddah ${st.name}: a wall at the drawn barrier along every ray`,
      rays > 0 && openAfter === 0,
      `${openAfter} of ${rays} rays past it; furthest wall ${worstAfter.toFixed(2)} m behind the drawn face (${worstAfterAt})`
    );
  }

  // 2b. The walls the areas add: clear of the pit lane's centre, the lap's road and its racing lines
  const keyOf = (s: Float32Array, o: number) => `${Math.round(s[o] * 50)},${Math.round(s[o + 1] * 50)},${Math.round(s[o + 2] * 50)},${Math.round(s[o + 3] * 50)}`;
  const had = new Set<string>();
  for (let i = 0; i < before.walls.segmentCount; i++) had.add(keyOf(before.walls.segments, i * WALL_SEGMENT_STRIDE));
  const s = after.walls.segments;
  const added: number[] = [];
  for (let i = 0; i < after.walls.segmentCount; i++) if (!had.has(keyOf(s, i * WALL_SEGMENT_STRIDE))) added.push(i);
  const lost = before.walls.segmentCount + added.length - after.walls.segmentCount;
  check('Jeddah: the areas only add walls', lost === 0, `${added.length} added, ${lost} of the ${before.walls.segmentCount} walls before gone`);
  const linePts = (k: 'ro' | 'roGt3' | 'roRoad') =>
    samples.filter((q) => q[k] !== undefined).map((q) => [q.p[0] - q.t[2] * (q[k] as number), q.p[2] + q.t[0] * (q[k] as number)] as const);
  const lines = Object.entries({ F1: linePts('ro'), GT3: linePts('roGt3'), road: linePts('roRoad') }).filter(([, pts]) => pts.length > 0);
  const ptSeg = (qx: number, qz: number, o: number) => {
    const dx = s[o + 2] - s[o];
    const dz = s[o + 3] - s[o + 1];
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((qx - s[o]) * dx + (qz - s[o + 1]) * dz) / l2)) : 0;
    return Math.hypot(s[o] + t * dx - qx, s[o + 1] + t * dz - qz);
  };
  let laneMin = Infinity;
  let laneAt = '';
  let roadMin = Infinity;
  let roadAt = '';
  const lineMin = new Map<string, { d: number; at: string }>();
  for (const i of added) {
    const o = i * WALL_SEGMENT_STRIDE;
    for (let t = 0; t <= 1.0001; t += 0.125) {
      const x = s[o] + (s[o + 2] - s[o]) * t;
      const z = s[o + 1] + (s[o + 3] - s[o + 1]) * t;
      const l = lane.nearestLaneM(x, z);
      if (Math.abs(l.offsetM) < laneMin) {
        laneMin = Math.abs(l.offsetM);
        laneAt = `lane ${l.laneM.toFixed(0)} m`;
      }
      const pr = track.projectWorldToTrack(x, z);
      const past = Math.abs(pr.lateralOffset) - pr.sample.width / 2;
      if (past < roadMin) {
        roadMin = past;
        roadAt = `lap ${pr.sample.s.toFixed(0)} m, lane ${l.laneM.toFixed(0)} m`;
      }
    }
    const mid = lane.nearestLaneM((s[o] + s[o + 2]) / 2, (s[o + 1] + s[o + 3]) / 2).laneM;
    for (const [name, pts] of lines) {
      for (const [qx, qz] of pts) {
        const d = ptSeg(qx, qz, o);
        if (d < (lineMin.get(name)?.d ?? Infinity)) lineMin.set(name, { d, at: `lane ${mid.toFixed(0)} m` });
      }
    }
  }
  check(`Jeddah: the added walls stand ${LANE_CLEAR_M} m or more from the pit lane's centre`, added.length > 0 && laneMin >= LANE_CLEAR_M, `${added.length} walls, nearest ${laneMin.toFixed(2)} m (${laneAt})`);
  check(`Jeddah: the added walls stand ${ROAD_CLEAR_M} m or more outside the lap's road`, added.length > 0 && roadMin >= ROAD_CLEAR_M, `nearest ${roadMin.toFixed(2)} m past its edge (${roadAt})`);
  const lineText = lines.map(([name]) => `${name} ${lineMin.get(name)?.d.toFixed(2)} m (${lineMin.get(name)?.at})`).join(', ');
  check(`Jeddah: the added walls stand ${LINE_CLEAR_M} m or more from the racing lines`, lines.length > 0 && lines.every(([name]) => (lineMin.get(name)?.d ?? 0) >= LINE_CLEAR_M), lineText);

  // 2c. The ground changes only behind the added walls: the pit road reads the circuit's walls (pit road, not the lap's
  // margin, where a wall stands between it and the lap's road)
  const gb = before.ground!.toBuffers();
  const ga = after.ground!.toBuffers();
  /** Each triangle as its layer and corners (mm), counted */
  const triKeys = (g: typeof gb) => {
    const m = new Map<string, number>();
    for (let i = 0; i < g.triLayer.length; i++) {
      const k = `${g.triLayer[i]}:${Array.from(g.tris.subarray(i * 9, i * 9 + 9), (v) => Math.round(v * 1000)).join(',')}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const kb = triKeys(gb);
  const ka = triKeys(ga);
  const changed = [...new Set([...kb.keys(), ...ka.keys()])].filter((k) => kb.get(k) !== ka.get(k));
  const verts = (k: string) => k.slice(k.indexOf(':') + 1).split(',').map((n) => Number(n) / 1000);
  // A triangle gone and one come in its place on the same layer with every corner within `GROUND_SHIFT_M`: the pit
  // road's smoothing feels the class of the cells beside it
  const gone = changed.filter((k) => (kb.get(k) ?? 0) > (ka.get(k) ?? 0));
  const come = changed.filter((k) => (ka.get(k) ?? 0) > (kb.get(k) ?? 0));
  const paired = new Set<string>();
  let maxShift = 0;
  for (const g of gone) {
    const vg = verts(g);
    const layer = g.slice(0, g.indexOf(':'));
    const match = come.find((c) => !paired.has(c) && c.startsWith(`${layer}:`) && verts(c).every((v, i) => Math.abs(v - vg[i]) <= GROUND_SHIFT_M));
    if (!match) continue;
    paired.add(g).add(match);
    maxShift = Math.max(maxShift, ...verts(match).map((v, i) => Math.abs(v - vg[i])));
  }
  const addedIds = new Int32Array(added);
  const crossesAdded = (x0: number, z0: number, x1: number, z1: number) => {
    for (const i of addedIds) {
      const o = i * WALL_SEGMENT_STRIDE;
      const sx = s[o + 2] - s[o];
      const sz = s[o + 3] - s[o + 1];
      const rx = x1 - x0;
      const rz = z1 - z0;
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((s[o] - x0) * sz - (s[o + 1] - z0) * sx) / den;
      const u = ((s[o] - x0) * rz - (s[o + 1] - z0) * rx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
    }
    return false;
  };
  let inFront = 0;
  let behind = 0;
  for (const k of changed) {
    if (paired.has(k)) continue;
    const v = verts(k);
    const x = (v[0] + v[3] + v[6]) / 3;
    const z = (v[2] + v[5] + v[8]) / 3;
    const p = lane.pointAt(lane.nearestLaneM(x, z).laneM);
    if (crossesAdded(p.x, p.z, x, z)) behind++;
    else inFront++;
  }
  check(
    'Jeddah: the ground changes only behind the added walls, seen from the lane',
    gb.layers.length === ga.layers.length && inFront === 0,
    `${behind} triangles behind them changed, ${inFront} on the lane's side; ${paired.size / 2} moved ${(maxShift * 1000).toFixed(0)} mm at most`
  );

  // 2d. An AMG GT3 turned into each stretch's barrier, before and after; and one driven down the lane
  const drive = (r: THREE.Object3D, atM: number, angleDeg: number, kmh: number) => {
    const car = createAmgGt3Sim(track, r);
    car.autoGearbox = true;
    const p = lane.pointAt(atM);
    const a = (angleDeg * Math.PI) / 180;
    const dx = p.tx * Math.cos(a) + p.tz * Math.sin(a);
    const dz = p.tz * Math.cos(a) - p.tx * Math.sin(a);
    car.restorePose({ x: p.x, z: p.z, yawRad: Math.atan2(dx, dz), speedMs: kmh / 3.6, s: track.projectWorldToTrack(p.x, p.z).s });
    let furthestLeft = 0;
    let at = 0;
    for (let k = 0; k < 60 * 3; k++) {
      car.step(1 / 60, { throttle: 0.3, brake: 0, analogSteer: 0 });
      const q = car.worldPosition;
      const l = lane.nearestLaneM(q.x, q.z);
      if (-l.offsetM > furthestLeft) {
        furthestLeft = -l.offsetM;
        at = l.laneM;
      }
    }
    // How far past the drawn barrier the car's centre got, square across the lane where it was furthest out
    const q = lane.pointAt(at);
    const yq = (after.ground?.query(q.x, q.z, q.y + 3, hit) ? hit.height : q.y) + 0.5;
    const face = rayHit(drawn, q.x, q.z, q.tz, -q.tx, yq);
    return { past: furthestLeft - face, laneM: at, face };
  };
  for (const st of STRETCHES) {
    const { atM, angleDeg, kmh } = st.drive;
    const b = drive(rootBefore, atM, angleDeg, kmh);
    const a = drive(root, atM, angleDeg, kmh);
    check(
      `Jeddah ${st.name}: a GT3 turned ${angleDeg}° into it at ${kmh} km/h went through before, not after`,
      b.past > GAP_PAST_DRAWN_M && a.past < 0,
      `centre ${b.past.toFixed(1)} m past the drawn face before (lane ${b.laneM.toFixed(0)} m), ${(-a.past).toFixed(1)} m short of it after (lane ${a.laneM.toFixed(0)} m)`
    );
  }
  {
    const car = createAmgGt3Sim(track, root);
    car.autoGearbox = true;
    const startM = Math.max(0, lane.leaveM - 25);
    const targetM = Math.min(lane.lengthM - 5, lane.rejoinM + 35);
    const p0 = lane.pointAt(startM);
    car.restorePose({ x: p0.x, z: p0.z, yawRad: Math.atan2(p0.tx, p0.tz), speedMs: 16, s: track.projectWorldToTrack(p0.x, p0.z).s });
    let reachedM = startM;
    let wallHits = 0;
    let lastAt = car.telemetry.f12026?.wallImpact?.atMs ?? -1;
    for (let k = 0; k < 60 * 80 && reachedM < targetM; k++) {
      const pos = car.worldPosition;
      reachedM = Math.max(reachedM, lane.nearestLaneM(pos.x, pos.z, Math.min(lane.lengthM, reachedM + 40)).laneM);
      const aim = lane.pointAt(Math.min(lane.lengthM, reachedM + 12));
      const q = car.worldQuaternion;
      const yaw = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
      let err = Math.atan2(aim.x - pos.x, aim.z - pos.z) - yaw;
      while (err > Math.PI) err -= 2 * Math.PI;
      while (err < -Math.PI) err += 2 * Math.PI;
      car.step(1 / 60, { throttle: car.vxMs < 16 ? 0.35 : 0, brake: car.vxMs > 19 ? 0.25 : 0, analogSteer: Math.max(-1, Math.min(1, -err * 2.2)) });
      const wi = car.telemetry.f12026?.wallImpact;
      if (wi && wi.atMs !== lastAt) {
        lastAt = wi.atMs;
        if (wi.speedMs > 1.5) wallHits++;
      }
    }
    check('Jeddah: a GT3 driven down the pit lane at 60 km/h, entry road to exit road, touches no wall', wallHits === 0 && reachedM >= targetM, `${wallHits} wall hits, reached lane ${reachedM.toFixed(0)} of ${targetM.toFixed(0)} m`);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll barrier area checks passed');
