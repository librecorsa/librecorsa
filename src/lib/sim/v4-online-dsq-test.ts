/**
 * An online race's disqualification by track limits is V4's car's (npx tsx src/lib/sim/v4-online-dsq-test.ts): the
 * monitor that judges the player's excursions and barrier touches (track-limits.ts) is fed the driven car's readings,
 * V4's while it drives (drive-session.ts `tl = fromV4 ? v4CarTel! : t`), and its verdict is what the race reports with
 * the finish (`mpRace.selfDisqualified`, `trackLimitStrikes`). Here: a V4 car that brushes a barrier every lap is struck (a race on the four-strike ladder)
 * to a disqualification while its TS shadow, clean all along, would have been judged clean; then the wiring that carries
 * the monitor's verdict into the online race, with nothing there that keeps V4's readings out of a room.
 */
import { readFileSync } from "node:fs";
import { TrackLimitsMonitor, type TrackLimitsFrame } from "./track-limits";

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

const DT = 1 / 60;
const LAP_M = 3000;
const LAP_S = 60;

/** One race on a car whose barrier time grows by `touchS` once a lap (at mid-lap); its verdicts, its strikes, laps run */
function race(touchS: number, laps: number): { monitor: TrackLimitsMonitor; kinds: string[]; dqLap: number | null } {
  const monitor = new TrackLimitsMonitor();
  monitor.reset("race", { scoring: "four_strike", pointsAllowed: 4 });
  const kinds: string[] = [];
  let wallS = 0;
  let dqLap: number | null = null;
  const perLap = Math.round(LAP_S / DT);
  for (let lap = 1; lap <= laps && dqLap === null; lap++) {
    for (let k = 0; k < perLap; k++) {
      const t = (lap - 1) * LAP_S + k * DT;
      if (k >= perLap / 2 && k < perLap / 2 + 6) wallS += touchS / 6;
      const frame: TrackLimitsFrame = {
        nowMs: t * 1000,
        dtS: DT,
        lapCount: lap,
        lapTimeMs: k * DT * 1000,
        distM: (k / perLap) * LAP_M,
        lapLengthM: LAP_M,
        offTrack: false,
        throttle: 0.7,
        brake: 0,
        lateralM: 0,
        curvature: 0,
        deltaS: 0,
        active: true,
        sector: (1 + Math.min(2, Math.floor((3 * k) / perLap))) as 1 | 2 | 3,
        speedMs: 50,
        wallContactS: wallS,
        wallRule: "lap",
      };
      const e = monitor.update(frame);
      if (e) {
        kinds.push(e.kind);
        if (e.kind === "disqualified") dqLap = lap;
      }
    }
  }
  return { monitor, kinds, dqLap };
}

// 1. The verdict follows the car it is fed: V4's touches strike it out, the clean shadow's would not
{
  const v4 = race(0.2, 30);
  check("1. V4's car, a barrier brushed every lap: struck, then disqualified", v4.monitor.disqualified && v4.dqLap !== null && v4.monitor.strikes > 1, `${v4.kinds.join(",")} strikes ${v4.monitor.strikes}`);
  const ts = race(0, v4.dqLap ?? 30);
  check("1. its TS shadow, clean over the same laps: no strike, no disqualification", !ts.monitor.disqualified && ts.monitor.strikes === 0 && ts.kinds.length === 0, ts.kinds.join(","));
}

// 2. The online race takes that monitor's verdict, fed V4's readings while V4 drives
{
  const src = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
  const at = src.indexOf("const fromV4 = v4Reads();\n            const tl = fromV4 ? v4CarTel! : t;");
  check("2. the judged car is V4's while it drives (its telemetry)", at > 0);
  const block = at > 0 ? src.slice(at, src.indexOf("t.trackLimits = freeRoam ? undefined : trackLimits.snapshot(nowMs);", at)) : "";
  check("2. its place, pose, speed and pit lane are V4's too", ["fromV4 ? v4OnLap.s : physics.sMeters", "fromV4 ? v4OnLap.lateralOffset", "fromV4 ? tl.speedMs", "fromV4 ? v4Pos.x", "fromV4 ? v4Play!.inPitLane"].every((f) => src.slice(at, at + 4000).includes(f)));
  check("2. a strike deletes V4's lap and the race's lap", block.includes("if (fromV4) v4Lap?.invalidate();") && block.includes("mpRace?.lapClock.invalidateCurrentLap();"));
  check("2. the race reports the monitor's disqualification and strikes", block.includes("mpRace.selfDisqualified = penaltiesOn && trackLimits.disqualified;") && block.includes("mpRace.trackLimitStrikes = trackLimits.strikes;"));
  check("2. nothing keeps V4's readings out of an online race's judging", !/fromV4 = v4Reads\(\) && !mpRace|fromV4 = !mpRace/.test(src));
}

console.log(failures === 0 ? `All ${checks} V4 online disqualification checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
