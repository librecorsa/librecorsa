/**
 * V4's car against the pit lane (v4-pit-lane.ts), on RISE Motordrome's own pit lane (public/tracks/rwanda_official,
 * `npm run fetch-dev-content`), with the pit stop (pit-stop.ts) fed what it judges:
 *
 *  1. Down the lane, V4's car joins it where the TS car's tracker does (the same spots, step for step), the pit limiter
 *     comes on in the lane and goes off at its exit, and the lap position never goes back.
 *  2. A lap on the road with the TS shadow in the lane (the fault: V4's car held to the pit limit on the open track):
 *     V4's car is never in the lane and the limiter never comes on.
 *  3. Put down in the pit box (a tow, a flashback) where the TS car, put at the same place, is in the lane: in it at
 *     once, limited; put down on the road: not in it.
 *  4. No lane: none, and the lap position as given.
 *  5. The page: the pit stop, the formation's release, the stuck check, the tow's plan and the line's edges read the
 *     driven car's lane (V4's while it draws the car), the formation's speeding its speed, V4's lane is followed after
 *     each drawn projection, and every respawn of V4's car starts it over.
 *
 * Run: npx tsx src/lib/v4-pit-lane-test.ts
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "./track-data";
import { PitLaneTracker } from "./sim/pit/pit-lane";
import { PitStopManager } from "./sim/pit/pit-stop";
import { V4PitLane } from "./v4-pit-lane";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const id = "rwanda_official";
setActiveTrack(id, JSON.parse(readFileSync(new URL(`../../public/tracks/${id}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const L = track.totalLengthM;
const lane = track.pitLane;
if (!lane) {
  console.log(`FAIL  ${id} has no pit lane`);
  process.exit(1);
}
const wrapHalf = (d: number) => {
  const w = ((d % L) + L) % L;
  return w > L / 2 ? w - L : w;
};
const DT = 1 / 60;
const limitMs = lane.limitKmh / 3.6;

// 1. Down the lane
{
  const v4 = new V4PitLane();
  const ts = new PitLaneTracker(lane);
  const pit = new PitStopManager(lane, "soft");
  let hint: number | undefined;
  let joinedAt: number | null = null;
  let leftAt: number | null = null;
  let limiterOnAt: number | null = null;
  let limiterOffAt: number | null = null;
  let mismatch = "";
  let back = 0;
  let prevS: number | null = null;
  for (let m = 0; m <= lane.lengthM; m += 1) {
    const pt = lane.pointAt(m);
    const p = track.projectWorldToTrack(pt.x, pt.z, hint);
    hint = p.s;
    v4.follow(lane, pt.x, pt.z, p.s, p.lateralOffset, p.sample.width, false);
    // The TS car's way (F12026CarSim `followPitLane`)
    const off = Math.abs(p.lateralOffset) - p.sample.width / 2;
    if (ts.spot || (off > 0.5 && lane.nearEntry(p.s))) ts.update(pt.x, pt.z, off, p.s);
    const a = v4.pitLane;
    const b = ts.spot;
    if (!mismatch && ((a === null) !== (b === null) || (a && b && (a.laneM !== b.laneM || a.inLimitZone !== b.inLimitZone))))
      mismatch = `at ${m} m: V4 ${a ? a.laneM.toFixed(1) : "out"}, TS ${b ? b.laneM.toFixed(1) : "out"}`;
    pit.update({ dtS: DT, lane: a, trackS: v4.lapS, speedMs: limitMs, damage: 0, punctures: 0, canService: false });
    if (pit.limiterOn && limiterOnAt === null) limiterOnAt = m;
    else if (!pit.limiterOn && limiterOnAt !== null && limiterOffAt === null) limiterOffAt = m;
    if (a && joinedAt === null) joinedAt = m;
    else if (!a && joinedAt !== null && leftAt === null) leftAt = m;
    if (prevS !== null && wrapHalf(v4.lapS - prevS) < -0.5) back++;
    prevS = v4.lapS;
  }
  // ... and on along the road from where the lane rejoins it
  for (let d = 0; d <= 200 && leftAt === null; d += 1) {
    const smp = track.getSampleAtDistance((lane.rejoinTrackS + d) % L);
    const p = track.projectWorldToTrack(smp.position.x, smp.position.z, hint);
    hint = p.s;
    v4.follow(lane, smp.position.x, smp.position.z, p.s, p.lateralOffset, p.sample.width, false);
    if (!v4.pitLane) leftAt = lane.lengthM + d;
  }
  check("down the lane: V4's car joins it", joinedAt !== null && joinedAt <= lane.leaveM + 60, `joined at ${joinedAt} m, the lane leaves the road at ${lane.leaveM.toFixed(0)} m`);
  check("down the lane: the same spots as the TS car's tracker, step for step", mismatch === "", mismatch);
  check(
    "down the lane: the pit limiter comes on in the limit zone and goes off at its exit",
    limiterOnAt !== null && limiterOnAt <= lane.limitStartM + 1 && limiterOffAt !== null && limiterOffAt >= lane.limitEndM,
    `on at ${limiterOnAt} m, off at ${limiterOffAt} m; zone ${lane.limitStartM.toFixed(0)}-${lane.limitEndM.toFixed(0)} m`
  );
  check("down the lane: out of it once back on the road", leftAt !== null && leftAt > lane.limitEndM && leftAt <= lane.lengthM + 200, `left at ${leftAt} m (the lane is ${lane.lengthM.toFixed(0)} m)`);
  check("down the lane: the lap position never goes back", back === 0, `${back} times`);
}

// 2. A lap on the road with the shadow in the lane
{
  const v4 = new V4PitLane();
  const pit = new PitStopManager(lane, "soft");
  let inLane = 0;
  let limited = 0;
  let hint: number | undefined;
  for (let s = 0; s < L * 2; s += 2) {
    const smp = track.getSampleAtDistance(s % L);
    const p = track.projectWorldToTrack(smp.position.x, smp.position.z, hint);
    hint = p.s;
    v4.follow(lane, smp.position.x, smp.position.z, p.s, p.lateralOffset, p.sample.width, true);
    pit.update({ dtS: DT, lane: v4.pitLane, trackS: v4.lapS, speedMs: 60, damage: 0, punctures: 0, canService: false });
    if (v4.pitLane) inLane++;
    if (pit.limiterOn) limited++;
  }
  check("two laps on the road, the shadow in the lane: V4's car never in it", inLane === 0, `${inLane} steps in the lane`);
  check("two laps on the road, the shadow in the lane: the pit limiter never comes on", limited === 0, `${limited} steps limited`);
}

// 3. Put down in the box, or on the road
{
  const box = lane.boxes[0];
  const v4 = new V4PitLane();
  const pit = new PitStopManager(lane, "soft");
  // first, two laps' worth out on the road, then the tow
  for (let s = 0; s < L; s += 5) {
    const smp = track.getSampleAtDistance(s);
    const p = track.projectWorldToTrack(smp.position.x, smp.position.z);
    v4.follow(lane, smp.position.x, smp.position.z, p.s, p.lateralOffset, p.sample.width, false);
  }
  v4.respawned();
  const pt = lane.pointAt(box.laneM);
  const p = track.projectWorldToTrack(pt.x, pt.z);
  v4.follow(lane, pt.x, pt.z, p.s, p.lateralOffset, p.sample.width, true);
  pit.update({ dtS: DT, lane: v4.pitLane, trackS: v4.lapS, speedMs: 0, damage: 0, punctures: 0, canService: false });
  check(
    "put down in the box where the TS car is in the lane: in it at once, at the box",
    v4.pitLane !== null && Math.abs(v4.pitLane.laneM - box.laneM) < 2 && Math.abs(wrapHalf(v4.lapS - lane.trackSAt(box.laneM))) < 2,
    JSON.stringify(v4.pitLane)
  );
  check("put down in the box: the pit limiter on", pit.limiterOn === (box.laneM >= lane.limitStartM && box.laneM <= lane.limitEndM));
  v4.respawned();
  const smp = track.getSampleAtDistance(L / 2);
  const q = track.projectWorldToTrack(smp.position.x, smp.position.z);
  v4.follow(lane, smp.position.x, smp.position.z, q.s, q.lateralOffset, q.sample.width, false);
  check("put down on the road: not in the lane", v4.pitLane === null && Math.abs(v4.lapS - q.s) < 1e-9);
}

// 4. No lane
{
  const v4 = new V4PitLane();
  v4.follow(null, 0, 0, 123.5, 40, 12, true);
  check("no lane: none, the lap position as given", v4.pitLane === null && v4.lapS === 123.5);
}

// 5. The page
{
  const page = readFileSync(new URL("./drive-session.ts", import.meta.url), "utf8");
  check("the pit stop judges the driven car's lane, place and speed", /lane: playerPitLane\(\),\s*trackS: playerPitS\(\),\s*speedMs: v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\)/.test(page));
  check(
    "the formation's pace and release, the stuck check and the line's edges read the driven car's lane",
    /!playerPitLane\(\) && physics\.telemetry\.race\?\.phase === "racing"/.test(page) &&
      /wasRollingFormation && !rfNow && !playerPitLane\(\)/.test(page) &&
      /playerPitLane\(\) == null &&\s*!pitStop\.controlsLocked/.test(page) &&
      /\(!playerPitLane\(\) \|\| settingsNow\.pitGuide\)/.test(page)
  );
  check(
    "the rolling start's speeding is judged on the driven car's speed",
    /rollingSpeedWatch\.update\(\s*dtSeconds,\s*Boolean\(rfNow\),\s*(\/\/[^\n]*\n\s*)?v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) \* 3\.6 : physics\.telemetry\.speedKmh,/.test(page)
  );
  check("the tow's plan starts from the driven car's place",/towPlan\(\{\s*sM: playerPitS\(\),/.test(page));
  check("no pit-lane read of the TS car left in the page outside the fallback", (page.match(/physics\.telemetry\.pitLane/g) ?? []).length === 2, `${(page.match(/physics\.telemetry\.pitLane/g) ?? []).length}`);
  check("V4's lane followed after each drawn projection", /v4Play\.placeOnLap\(v4OnLap\);\s*v4PitLane\.follow\(pitStop\.lane, v4Pos\.x, v4Pos\.z, v4OnLap\.s, v4OnLap\.lateralOffset, v4OnLap\.sample\.width,/.test(page));
  const respawns = (page.match(/v4Play\?\.respawn\(\);/g) ?? []).length;
  const restarts = (page.match(/v4Play\?\.respawn\(\);\s*v4PitLane\.respawned\(\);/g) ?? []).length;
  check("every respawn of V4's car starts its lane over", respawns > 0 && restarts === respawns, `${restarts} of ${respawns}`);
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
