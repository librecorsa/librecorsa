/**
 * The way into the player's pit box (src/lib/sim/pit/pit-guide.ts, Discussion #270), on every circuit with a pit lane:
 *   - it starts on the racing line the car draws (each of the F1, GT3 and road lines), before the lane leaves the road;
 *   - it is continuous: even steps, no sideways jump and no sharp kink, at the fork, the join onto the lane and the turn
 *     into the box;
 *   - the fork stays on the road until the lane itself leaves it;
 *   - a car driven along it joins the pit lane at the entry (`PitLaneTracker`) and stays in it to the end;
 *   - it ends on the player's box (the box for a lone car and for a 20-car field), where the crew's stop test passes;
 *   - with the circuit's model on disk, no wall collider crosses it up to the turn into the box (a box placed behind a
 *     wall is a warning: the box's placement is pit-lane.ts's, checked by verify-pit-lanes.ts);
 *   - a circuit with no pit lane has none;
 *   - it shows once the player calls the stop, and goes at the stop, when the call is taken back and after the stop;
 *   - it is drawn as one mesh on the driving-aid layer, hidden until wanted, built once per box and line.
 * Circuits are read from public/tracks/<id>/track_data.json; a clone has only the RISE layouts. `--dir` reads another
 * folder (the hosted circuits in another checkout, read-only), and `--models <repo root>` finds their models there.
 *
 *   npx tsx scripts/verify/verify-pit-guide.ts [id ...] [--verbose] [--dir <folder>] [--models <repo root>]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { PitLaneTracker } from "../../src/lib/sim/pit/pit-lane";
import { pitBoxIndex } from "../../src/lib/sim/pit/ai-pit";
import { buildPitGuidePath, PIT_GUIDE_BLEND_M, type PitGuidePath } from "../../src/lib/sim/pit/pit-guide";
import { aiLineOffsetM } from "../../src/lib/sim/speed-profile";
import { createPitGuideVisual } from "../../src/lib/render/pit-guide-visual";
import { OVERLAY_LAYER } from "../../src/lib/render/layers";
import { WALL_SEGMENT_STRIDE } from "../../src/lib/sim/f12026-car/TrackColliderQuery";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import { loadGlbGeometry } from "../lib/glb-geometry";
import { venueModelFiles } from "../../src/lib/venue-models";
import type { RacingLineId } from "../../src/types/f1";

const NO_PIT_LANE = new Set(["borgloh", "goodwood", "dunsfold", "spielberg_inner"]);
const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const optAt = (name: string) => args.indexOf(name);
const opt = (name: string) => (optAt(name) >= 0 ? args[optAt(name) + 1] : undefined);
const dir = opt("--dir") ?? "public/tracks";
const modelsRoot = opt("--models") ?? (opt("--dir") ? undefined : ".");
const valueAt = new Set(["--dir", "--models"].filter((o) => optAt(o) >= 0).map((o) => optAt(o) + 1));
const only = args.filter((a, i) => !a.startsWith("--") && !valueAt.has(i));
const dataOf = (id: string) => `${dir}/${id}/track_data.json`;
const ids = (only.length ? only : existsSync(dir) ? readdirSync(dir) : []).filter((id) => existsSync(dataOf(id))).sort();

/** The start lies on the drawn racing line within (m) */
const ON_LINE_M = 0.5;
/** Steps between points at most (m): the points are 2 m apart along the lap or the lane */
const MAX_STEP_M = 3.2;
/** Turn between one step and the next at most (deg) */
const MAX_KINK_DEG = 14;
/** The fork is on the road: past the road's edge at most (m), as the lane's own road stretch is (pit-lane.ts) */
const FORK_OFF_ROAD_M = 2;
/** The crew's stop test (pit-stop.ts): along and across the box within (m) */
const BOX_ALONG_M = 2.6;
const BOX_ACROSS_M = 2.0;

let failures = 0;
let checked = 0;
const fail = (id: string, msg: string) => {
  failures++;
  console.log(`FAIL  ${id}: ${msg}`);
};
const wrap = (s: number, L: number) => ((s % L) + L) % L;
const wrapHalf = (d: number, L: number) => {
  const w = wrap(d, L);
  return w > L / 2 ? w - L : w;
};
const cross2 = (ux: number, uz: number, vx: number, vz: number) => ux * vz - uz * vx;
const crosses = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) => {
  const rx = bx - ax, rz = bz - az;
  const sx = dx - cx, sz = dz - cz;
  const den = cross2(rx, rz, sx, sz);
  if (Math.abs(den) <= 1e-9) return false;
  const qx = cx - ax, qz = cz - az;
  const tt = cross2(qx, qz, sx, sz) / den;
  const uu = cross2(qx, qz, rx, rz) / den;
  return tt >= 0 && tt <= 1 && uu >= 0 && uu <= 1;
};

/** The circuit's model files under `root`, as the game loads them (scripts/lib/glb-geometry.ts `trackModelFiles`) */
function modelFilesUnder(root: string, id: string, meshUrl?: string): { path: string; shared?: string } | null {
  const split = venueModelFiles(id);
  if (split && existsSync(`${root}/public${split.layoutUrl}`) && existsSync(`${root}/public${split.sharedUrl}`)) {
    return { path: `${root}/public${split.layoutUrl}`, shared: `${root}/public${split.sharedUrl}` };
  }
  if (!meshUrl || !existsSync(`${root}/public${meshUrl}`)) return null;
  return { path: `${root}/public${meshUrl}` };
}

for (const id of ids) {
  const raw = JSON.parse(readFileSync(dataOf(id), "utf8")) as RawTrackJson & { metadata?: { mesh?: { url?: string } } };
  setActiveTrack(id, raw);
  const track = getActiveTrackData(1200);
  const L = track.totalLengthM;
  const lane = track.pitLane;
  if (!lane) {
    const path = buildPitGuidePath(track, lane, null);
    if (path) fail(id, "a guide on a circuit with no pit lane");
    else if (NO_PIT_LANE.has(id) || verbose) console.log(`ok    ${id}: no pit lane, no guide`);
    continue;
  }
  checked++;
  let bad = false;
  const failHere = (msg: string) => {
    bad = true;
    fail(id, msg);
  };
  const paths: { label: string; path: PitGuidePath }[] = [];
  const boxes = id === "sepang_practice"
    ? lane.boxes.map((_, i) => i)
    : [...new Set([pitBoxIndex(lane, 0, 1), pitBoxIndex(lane, 0, 20)])];
  for (const line of ["f1", "gt3", "road"] as RacingLineId[]) {
    for (const bi of boxes) {
      const box = lane.boxes[bi];
      const path = buildPitGuidePath(track, lane, box, line);
      if (!path) {
        failHere(`no guide to box ${bi} on the ${line} line`);
        continue;
      }
      paths.push({ label: `${line} line, box ${bi}`, path });
    }
  }
  let worstStep = 0;
  let worstKink = 0;
  let worstFork = -Infinity;
  for (const { label, path } of paths) {
    const pts = path.points;
    const box = path.box;
    const line = label.split(" ")[0] as RacingLineId;
    // 1. On the racing line at the start, before the lane leaves the road
    const p0 = pts[0];
    const pr0 = track.projectWorldToTrack(p0.x, p0.z, lane.entryTrackS(PIT_GUIDE_BLEND_M + 20));
    const smp = track.getSampleAtDistance(pr0.s);
    const rl = aiLineOffsetM(smp, line);
    const offLine = Math.hypot(smp.position.x + smp.binormal.x * rl - p0.x, smp.position.z + smp.binormal.z * rl - p0.z);
    if (offLine > ON_LINE_M) failHere(`${label}: starts ${offLine.toFixed(2)} m off the racing line`);
    const beforeLeave = -wrapHalf(pr0.s - lane.leaveTrackS, L);
    if (beforeLeave < PIT_GUIDE_BLEND_M * 0.5) failHere(`${label}: starts only ${beforeLeave.toFixed(0)} m before the pit entry`);
    // 2. Continuous: steps and turns
    for (let i = 1; i < pts.length; i++) {
      const step = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      worstStep = Math.max(worstStep, step);
      if (step > MAX_STEP_M) failHere(`${label}: a ${step.toFixed(2)} m gap at point ${i} (join ${path.joinIndex})`);
      if (i >= 2) {
        const ax = pts[i - 1].x - pts[i - 2].x, az = pts[i - 1].z - pts[i - 2].z;
        const bx = pts[i].x - pts[i - 1].x, bz = pts[i].z - pts[i - 1].z;
        const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
        if (la < 0.2 || lb < 0.2) continue;
        const kink = (Math.acos(Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)))) * 180) / Math.PI;
        worstKink = Math.max(worstKink, kink);
        if (kink > MAX_KINK_DEG) failHere(`${label}: a ${kink.toFixed(1)} deg kink at point ${i} (join ${path.joinIndex}, box turn ${path.intoBoxIndex})`);
      }
    }
    // 3. The fork on the road (as far as the lane itself is, where it starts off the road)
    let hint = pr0.s;
    let laneStartOff = -Infinity;
    {
      const q = lane.pointAt(0);
      const pq = track.projectWorldToTrack(q.x, q.z, lane.trackSAt(0));
      laneStartOff = Math.abs(pq.lateralOffset) - pq.sample.width / 2;
    }
    for (let i = 0; i < path.joinIndex; i++) {
      const pr = track.projectWorldToTrack(pts[i].x, pts[i].z, hint);
      hint = pr.s;
      const past = Math.abs(pr.lateralOffset) - pr.sample.width / 2;
      worstFork = Math.max(worstFork, past);
      if (past > Math.max(FORK_OFF_ROAD_M, laneStartOff + 0.5)) {
        failHere(`${label}: the fork is ${past.toFixed(1)} m off the road at point ${i}`);
        break;
      }
    }
    // 4. Driven along it, a car joins the lane at the entry and stays in it
    const tracker = new PitLaneTracker(lane);
    let joinedAt = -1;
    let leftAt = -1;
    hint = pr0.s;
    for (let i = 0; i < pts.length; i++) {
      const pr = track.projectWorldToTrack(pts[i].x, pts[i].z, hint);
      hint = pr.s;
      const spot = tracker.update(pts[i].x, pts[i].z, Math.abs(pr.lateralOffset) - pr.sample.width / 2, pr.s);
      if (spot && joinedAt < 0) joinedAt = i;
      if (!spot && joinedAt >= 0 && leftAt < 0) leftAt = i;
    }
    if (joinedAt < 0) failHere(`${label}: a car on it never joins the pit lane`);
    else if (leftAt >= 0) failHere(`${label}: a car on it leaves the pit lane at point ${leftAt} of ${pts.length}`);
    // 5. It ends on the box, where the crew's stop test passes
    const end = pts[pts.length - 1];
    const endGap = Math.hypot(end.x - box.x, end.z - box.z);
    const at = lane.nearestLaneM(end.x, end.z);
    const along = Math.abs(at.laneM - box.laneM);
    const across = Math.abs(at.offsetM - box.offsetM);
    if (endGap > 0.01 || along > BOX_ALONG_M || across > BOX_ACROSS_M) {
      failHere(`${label}: ends ${endGap.toFixed(2)} m from box ${box.index} (along ${along.toFixed(2)}, across ${across.toFixed(2)})`);
    }
    if (verbose) {
      console.log(
        `      ${id} ${label}: ${pts.length} points, join ${path.joinIndex}, box turn ${path.intoBoxIndex}, start ${offLine.toFixed(2)} m off the line, ${beforeLeave.toFixed(0)} m before the entry, joins the lane at ${joinedAt}`
      );
    }
  }
  // 6. With the circuit's model: no wall collider crosses the guide
  const files = modelsRoot ? modelFilesUnder(modelsRoot, id, raw.metadata?.mesh?.url) : null;
  let wallNote = "no model on disk, walls not checked";
  if (files) {
    const { walls } = trackColliders(loadGlbGeometry(files.path, files.shared));
    const segs = walls.segments;
    const nearBuf = new Int32Array(512);
    let blocked = 0;
    let boxWalled = 0;
    for (const { label, path } of paths) {
      const pts = path.points;
      for (let i = 1; i < pts.length; i++) {
        const n = walls.near(pts[i - 1].x, pts[i - 1].z, 3.5, nearBuf);
        for (let k = 0; k < n; k++) {
          const o = nearBuf[k] * WALL_SEGMENT_STRIDE;
          if (!crosses(pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z, segs[o], segs[o + 1], segs[o + 2], segs[o + 3])) continue;
          // In the turn into the box the guide goes where the box is: a box behind a wall is the box's placement
          // (pit-lane.ts, verify-pit-lanes.ts), not the guide's
          if (i >= path.intoBoxIndex) boxWalled++;
          else if (blocked++ < 3) failHere(`${label}: a wall collider crosses the guide at point ${i} (join ${path.joinIndex})`);
        }
      }
    }
    if (boxWalled) console.log(`WARN  ${id}: a wall collider crosses the turn into box ${paths[0].path.box.index} (${boxWalled}×): the box lies behind a wall (pit-lane.ts box placement)`);
    wallNote = blocked ? `${blocked} wall crossings` : boxWalled ? "no wall crosses it before the box" : "no wall crosses it";
  }
  if (!bad) {
    const p = paths[0].path;
    console.log(
      `ok    ${id}: ${paths.length} guides (${boxes.length} box${boxes.length > 1 ? "es" : ""} × 3 lines), ${p.points.length} points to box ${p.box.index}; steps ≤ ${worstStep.toFixed(2)} m, turns ≤ ${worstKink.toFixed(1)}°, fork ≤ ${worstFork.toFixed(1)} m past the edge; ${wallNote}`
    );
  }
}
// The layouts with no pit lane in this folder have no guide
if (!ids.length) console.log(`SKIP  no circuits in ${dir}`);

// 8. The drawing: one mesh on the driving-aid layer, hidden until wanted, built once per box and line
{
  const id = ids.find((i) => !NO_PIT_LANE.has(i));
  if (!id) console.log("SKIP  drawing: no circuit with a pit lane");
  else {
    setActiveTrack(id, JSON.parse(readFileSync(dataOf(id), "utf8")) as RawTrackJson);
    const track = getActiveTrackData(1200);
    const lane = track.pitLane!;
    const visual = createPitGuideVisual(track);
    const box = lane.boxes[pitBoxIndex(lane, 0, 1)];
    const meshes = () => {
      const out: { visible: boolean; layer: boolean; verts: number }[] = [];
      visual.group.traverse((o) => {
        const m = o as unknown as { isMesh?: boolean; visible: boolean; layers: { mask: number }; geometry?: { getAttribute(n: string): { count: number } } };
        if (m.isMesh) out.push({ visible: m.visible, layer: m.layers.mask === 1 << OVERLAY_LAYER, verts: m.geometry!.getAttribute("position").count });
      });
      return out;
    };
    const problems: string[] = [];
    visual.update({ wanted: false, lane, box, line: "f1", ground: null });
    if (visual.group.visible || meshes().length > 0) problems.push("drawn before the stop is called");
    visual.update({ wanted: true, lane, box, line: "f1", ground: null });
    const m1 = meshes();
    if (!visual.group.visible) problems.push("hidden once called");
    if (m1.length !== 1) problems.push(`${m1.length} meshes (one draw wanted)`);
    if (m1.some((m) => !m.layer)) problems.push("not on the driving-aid layer only");
    if (m1.some((m) => m.verts > 6000)) problems.push(`${m1[0].verts} vertices`);
    const builds = visual.builds;
    for (let k = 0; k < 30; k++) visual.update({ wanted: true, lane, box, line: "f1", ground: null });
    if (visual.builds !== builds) problems.push("rebuilt every frame");
    visual.update({ wanted: false, lane, box, line: "f1", ground: null });
    if (visual.group.visible) problems.push("still shown after the stop");
    visual.update({ wanted: true, lane, box, line: "f1", ground: null });
    if (visual.builds !== builds) problems.push("rebuilt on the next call to the same box");
    const other = lane.boxes[(box.index + 3) % lane.boxes.length];
    visual.update({ wanted: true, lane, box: other, line: "f1", ground: null });
    if (visual.builds !== builds + 1) problems.push("not rebuilt for another box");
    visual.update({ wanted: true, lane: null, box: null, line: "f1", ground: null });
    if (visual.group.visible) problems.push("shown with no pit lane");
    visual.dispose();
    if (problems.length) fail("drawing", problems.join("; "));
    else console.log(`ok    drawing (${id}): one mesh of ${m1[0].verts} vertices on the driving-aid layer, built once per box and line`);
  }
}

console.log(failures ? `\n${failures} failure(s) on ${checked} circuits with a pit lane` : `\nall ok (${checked} circuits with a pit lane)`);
process.exit(failures ? 1 : 0);
