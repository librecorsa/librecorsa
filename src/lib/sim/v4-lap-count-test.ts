/**
 * V4's lap numbers against the TS car's (npx tsx src/lib/sim/v4-lap-count-test.ts): a TS car on its autopilot round
 * RISE Motordrome, an out lap, a flying lap, then put in a pit box (a tow, a room's qualifying) and driven out over the
 * line, with V4's lap clock read each frame where the page reads it for V4's car (its pose projected onto the circuit,
 * drive-session.ts `v4OnLap`, not the pit lane's own place on the lap). The two count the same laps under the same
 * numbers throughout: lap counts feed the lap recorder's lap numbers, the boards, results and the wall rule's deleted
 * laps. On RISE Motordrome's track data (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import { createTrackSampleBuffer, getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { createLc26Sim } from "./f12026-car/Lc26Sim";
import { V4LapClock, sectorStartsOf } from "./v4-lap-clock";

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
setActiveTrack(id, JSON.parse(readFileSync(new URL(`../../../public/tracks/${id}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const L = track.totalLengthM;
const lane = track.pitLane ?? null;
const sectors = sectorStartsOf(track.samples);

const car = createLc26Sim(track, null);
car.resetToStartGrid(false);
car.aiAutopilot = true;
const clock = new V4LapClock({ lapLengthM: L, sectorStartsM: sectors });
const proj = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };
let hint = NaN;
const FRAME = 1 / 60;
let t = 0;
/** Frames where the two counts differed, outside a quarter second either side of a change of either */
let mismatches = 0;
let firstMismatch = "";
let lastChangeT = -Infinity;
let prevTs = car.telemetry.lapCount;
let prevV4 = clock.lapCount;
let pending: { at: number; detail: string } | null = null;
let inLaneFrames = 0;

function frame(): void {
  car.step(FRAME, {});
  t += FRAME;
  const p = car.worldPosition;
  track.projectWorldToTrackInto!(p.x, p.z, proj, Number.isFinite(hint) ? hint : undefined);
  hint = proj.s;
  clock.update(t, proj.s, Math.abs(car.vxMs));
  if (car.telemetry.pitLane != null) inLaneFrames++;
  const ts = car.telemetry.lapCount;
  const v4 = clock.lapCount;
  if (ts !== prevTs || v4 !== prevV4) lastChangeT = t;
  prevTs = ts;
  prevV4 = v4;
  if (ts !== v4) {
    if (pending === null) pending = { at: t, detail: `t=${t.toFixed(2)} s=${car.sMeters.toFixed(1)} ts=${ts} v4=${v4}` };
    if (t - pending.at > 0.25) {
      mismatches++;
      if (!firstMismatch) firstMismatch = pending.detail;
    }
  } else pending = null;
}

/** Drives until the TS car's count reaches `count` (and on for `afterS`), or `capS` passes */
function driveTo(count: number, capS: number, afterS = 3): boolean {
  const end = t + capS;
  while (t < end && car.telemetry.lapCount < count) frame();
  const reached = car.telemetry.lapCount >= count;
  const after = t + afterS;
  while (t < after) frame();
  return reached;
}

// 1. The out lap: the same number on both, the TS car's first
check("1. out lap: both on the TS car's first number, both on an out lap", car.telemetry.lapCount === clock.lapCount && clock.outLap && car.telemetry.outLap === true, `${car.telemetry.lapCount} ${clock.lapCount}`);
const outLapNumber = car.telemetry.lapCount;
for (let i = 0; i < 300; i++) frame();
check("1. out lap under way: the same number", car.telemetry.lapCount === clock.lapCount, `${car.telemetry.lapCount} ${clock.lapCount}`);

// 2. Over the line (the out lap ends, no lap counted), then the flying lap to its end
const flying = driveTo(outLapNumber + 1, 400);
check("2. the flying lap ends: both one up, a lap time on both", flying && car.telemetry.lapCount === outLapNumber + 1 && clock.lapCount === car.telemetry.lapCount && clock.lastLapTimeMs !== null && car.telemetry.lastLapTimeMs !== null, `${car.telemetry.lapCount} ${clock.lapCount} ${clock.lastLapTimeMs} ${car.telemetry.lastLapTimeMs}`);
check("2. the two lap times within a frame of each other", Math.abs((clock.lastLapTimeMs ?? 0) - (car.telemetry.lastLapTimeMs ?? 0)) < 40, `${clock.lastLapTimeMs} ${car.telemetry.lastLapTimeMs}`);

// 3. Put in a pit box (as a tow puts it: V4's car follows, its clock is not restarted) and driven out over the line
if (lane && lane.boxes.length > 0 && car.restorePose) {
  const box = lane.boxes[Math.floor(lane.boxes.length / 2)];
  const before = car.telemetry.lapCount;
  car.restorePose({ x: box.x, z: box.z, yawRad: box.yawRad, speedMs: 0, s: lane.trackSAt(box.laneM), pitLane: true });
  clock.invalidate();
  frame();
  check("3. put in the box: neither counts a lap", car.telemetry.lapCount === before && clock.lapCount === before, `${car.telemetry.lapCount} ${clock.lapCount}`);
  const out = driveTo(before + 1, 400);
  check("3. driven out of the lane and over the line: both one up", out && inLaneFrames > 0 && clock.lapCount === car.telemetry.lapCount && car.telemetry.lapCount === before + 1, `${out} lane frames ${inLaneFrames} ${car.telemetry.lapCount} ${clock.lapCount}`);
  const next = driveTo(before + 2, 400);
  check("3. and the lap after it: the same number", next && clock.lapCount === car.telemetry.lapCount, `${car.telemetry.lapCount} ${clock.lapCount}`);
} else check("3. the circuit has a pit lane with boxes", false);

check("4. never a different number for longer than a quarter second", mismatches === 0, `${mismatches} frames, first ${firstMismatch}`);
check("4. a restart keeps the count; one given (the TS car's, at a hand-over) is taken", (() => {
  const c = new V4LapClock({ lapLengthM: L, sectorStartsM: sectors });
  const first = c.lapCount;
  c.restart();
  const kept = c.lapCount === first;
  c.restart(7);
  return first === 1 && kept && c.lapCount === 7 && c.outLap;
})());
void lastChangeT;

console.log(failures === 0 ? `All ${checks} V4 lap count checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
