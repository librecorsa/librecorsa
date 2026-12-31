/**
 * Checks the pit roads' rules on V4's off-track flag (`src/lib/v4-pit-lane.ts` `judgeOff`), on RISE Motordrome's own pit
 * lane. V4 calls a car with all four wheels past the lap's edge off the track unless two are on the pit lane's surface,
 * and the ground between the two is run-off: turning in to the pits, or coming out, deleted the lap or was judged in a race.
 *  - V4's flag up all the way down the lane and on to the lap: never off, and race control judges nothing there
 *  - back on the lap the visit is over: the same ground is off the track again, as it is for a car that never went in
 *  - strict limits: off on the entry road waits. In the lane: nothing. Back on the lap: off, once, for a quarter of a second;
 *    the next one that lap is off at once, and a new lap starts clean
 *  - in a race the entry road's excursions go to race control as they are
 *  - a respawn ends the visit; without a pit lane the flag is V4's own
 *  - the page puts it on V4's flag before the lap and race control read it
 * Run: npx tsx scripts/verify/verify-v4-pit-roads.ts
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { V4PitLane } from "../../src/lib/v4-pit-lane";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const id = "rwanda_official";
setActiveTrack(id, JSON.parse(readFileSync(`public/tracks/${id}/track_data.json`, "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const L = track.totalLengthM;
const lane = track.pitLane!;
check("the circuit has a pit lane", !!lane);

const DT = 1 / 60;
const ROAD = [0, 0, 0, 0];
const RUNOFF = [3, 3, 3, 3];
interface Frame {
  off: boolean;
  codes?: number[];
  lap?: number;
  strict?: boolean;
}
/** Follows a car put at (x, z), then judges it */
function at(v4: V4PitLane, x: number, z: number, f: Frame, near?: number): boolean {
  const p = track.projectWorldToTrack(x, z, near);
  v4.follow(lane, x, z, p.s, p.lateralOffset, p.sample.width, false);
  return v4.judgeOff({ offTrack: f.off, surfaceCodes: f.codes ?? (f.off ? RUNOFF : ROAD), lapCount: f.lap ?? 1, strict: f.strict ?? true, dtS: DT });
}
const lanePoint = (m: number, side = 0) => {
  const p = lane.pointAt(m);
  return { x: p.x - p.tz * side, z: p.z + p.tx * side };
};
const roadPoint = (s: number) => track.getSampleAtDistance(((s % L) + L) % L).position;
/** The first place past `fromM` where the lane's own line is off the lap's road */
const offRoadAt = (m: number) => {
  const q = lanePoint(m);
  const p = track.projectWorldToTrack(q.x, q.z);
  return Math.abs(p.lateralOffset) - p.sample.width / 2;
};
/** Drives down the lane with V4's flag up wherever the car is off the lap's road; the frames called off */
function visit(v4: V4PitLane, strict: boolean, toM = lane.lengthM): { offs: number; loose: number; frames: number } {
  let offs = 0, loose = 0, frames = 0;
  for (let m = Math.max(0, lane.leaveM - 5); m <= toM; m += 0.5) {
    const q = lanePoint(m);
    const past = offRoadAt(m) > 1;
    frames += past ? 1 : 0;
    if (at(v4, q.x, q.z, { off: past, strict })) offs++;
    if (past && !v4.onPitRoad && m > lane.leaveM + 60) loose++;
  }
  return { offs, loose, frames };
}

console.log("down the lane, V4's flag up all the way");
for (const strict of [true, false]) {
  const v4 = new V4PitLane();
  const r = visit(v4, strict);
  check(`${strict ? "strict limits" : "a race"}: never off the track (${r.frames} frames past the edge)`, r.frames > 200 && r.offs === 0, `${r.offs} off`);
  check(`${strict ? "strict limits" : "a race"}: race control judges nothing from the entry to the exit`, r.loose === 0, `${r.loose} frames`);
}

console.log("the exit road, after a visit and without one");
{
  // The last place of the lane still well off the lap's road
  let exitM = lane.lengthM;
  while (exitM > lane.limitEndM && offRoadAt(exitM) < 1.5) exitM -= 0.5;
  check("the exit road runs beside the lap", exitM > lane.limitEndM, `${exitM}`);
  const q = lanePoint(exitM);
  const v4 = new V4PitLane();
  visit(v4, true, exitM);
  check("coming out: not off", !at(v4, q.x, q.z, { off: true }));
  const r = roadPoint(lane.rejoinTrackS + 60);
  check("back on the lap: not off, and the visit is over", !at(v4, r.x, r.z, { off: false }) && !v4.onPitRoad);
  check("the same ground from the lap: off", at(v4, q.x, q.z, { off: true }) && !v4.onPitRoad);

  const never = new V4PitLane();
  for (let d = -300; d < 0; d += 5) at(never, roadPoint(lane.rejoinTrackS + d).x, roadPoint(lane.rejoinTrackS + d).z, { off: false });
  check("a car that never went in: off", at(never, q.x, q.z, { off: true }));

  const put = new V4PitLane();
  visit(put, true, exitM);
  put.respawned();
  check("a respawn ends the visit", at(put, q.x, q.z, { off: true }));
}

console.log("the entry road");
{
  // Places on the entry road where a car is past the edge and not in the lane yet
  let spot: { x: number; z: number } | null = null;
  for (let m = 0; m < lane.leaveM + 90 && !spot; m += 1)
    for (let side = -lane.corridorM; side <= lane.corridorM && !spot; side += 0.5) {
      const q = lanePoint(m, side);
      const p = track.projectWorldToTrack(q.x, q.z);
      if (Math.abs(p.lateralOffset) - p.sample.width / 2 < 0.2 || !lane.onEntryRoad(q.x, q.z, p.s, p.lateralOffset)) continue;
      const probe = new V4PitLane();
      at(probe, q.x, q.z, { off: true });
      if (!probe.pitLane) spot = q;
    }
  check("there is one", spot !== null);
  const e = spot!;
  const road = roadPoint(track.projectWorldToTrack(e.x, e.z).s);
  const v4 = new V4PitLane();
  let waited = true;
  for (let i = 0; i < 30; i++) waited = waited && !at(v4, e.x, e.z, { off: true });
  check("strict limits: the verdict waits", waited);
  const entry = lanePoint(lane.leaveM + 40);
  check("... and in the lane nothing is deleted", !at(v4, entry.x, entry.z, { off: true }) && v4.pitLane !== null);

  // A wheel over the line on the way in: the car's middle is still past the edge
  const wheel = new V4PitLane();
  at(wheel, e.x, e.z, { off: true });
  check("one wheel back over the line on the way in: it still waits", !at(wheel, e.x, e.z, { off: false, codes: [0, 3, 3, 3] }) && !at(wheel, entry.x, entry.z, { off: true }));

  const back = new V4PitLane();
  at(back, e.x, e.z, { off: true });
  let frames = 0;
  for (let i = 0; i < 60; i++) if (at(back, road.x, road.z, { off: false })) frames++;
  check("back on the lap instead: off for a quarter of a second", frames >= 14 && frames <= 17, `${frames} frames`);
  check("the next one that lap: off at once", at(back, e.x, e.z, { off: true }));
  at(back, road.x, road.z, { off: false, lap: 2 });
  check("on a new lap: it waits again", !at(back, e.x, e.z, { off: true, lap: 2 }));

  const race = new V4PitLane();
  check("in a race: race control's to judge, as it is", at(race, e.x, e.z, { off: true, strict: false }) && !race.onPitRoad);
}

console.log("anywhere else");
{
  const v4 = new V4PitLane();
  const far = track.getSampleAtDistance((lane.rejoinTrackS + (L - lane.lengthM) / 2) % L);
  const p = track.projectWorldToTrack(far.position.x, far.position.z);
  const judge = (offTrack: boolean) => v4.judgeOff({ offTrack, surfaceCodes: offTrack ? RUNOFF : ROAD, lapCount: 1, strict: true, dtS: DT });
  v4.follow(lane, far.position.x, far.position.z, p.s, p.sample.width / 2 + 3, p.sample.width, false);
  check("off the track is off the track", judge(true) && !judge(false));
  v4.follow(null, 0, 0, 100, 0, 12, false);
  check("no pit lane: V4's own flag", judge(true) && !judge(false) && !v4.onPitRoad);
}

console.log("the page");
{
  const page = readFileSync("src/lib/drive-session.ts", "utf8");
  const lanePut = page.indexOf("v4CarTel.pitLane = v4PitLane.pitLane;");
  const judged = page.indexOf("v4CarTel.offTrack = v4PitLane.judgeOff({");
  check("V4's flag goes through the pit roads' rules once its lane is known", lanePut > 0 && judged > lanePut && judged - lanePut < 400);
  check("race control judges nothing on the pit roads", page.includes("v4Play!.inPitLane || v4PitLane.onPitRoad"));
}

console.log(`verify-v4-pit-roads: ${passed} checks passed`);
