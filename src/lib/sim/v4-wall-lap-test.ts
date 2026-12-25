/**
 * A barrier touched on a V4 lap deletes the lap, so it reaches no online board and no weekly challenge
 * (npx tsx src/lib/sim/v4-wall-lap-test.ts, public/wasm/st; SKIP without the build). V4 laps carry no `wallHit` mark:
 * the barrier time the sim counts is what deletes them.
 *
 * Through the chain the page runs: the real V4 build drives a car into a barrier and counts `wall_contact_s`, damage off
 * and full; the track-limits monitor judges it in practice (a time trial is a practice session); the page's lap clock
 * takes the deletion and the lap recorder hands the lap over as not valid, which the weekly refuses with its wall
 * message. Then the page's wiring, pinned in the source: the judged barrier time is V4's, the deletion reaches V4's lap
 * clock, the lap recorder is off in races and qualifying, and a lap that is not valid is never uploaded.
 */
import { existsSync, readFileSync } from "node:fs";

import * as THREE from "three";
import { loadGlueFiles, V4Car } from "../../../scripts/physics/lib/v4-headless";
import { TRIAL_LAP_WALL, trialLapSkipped } from "../net/challenge-upload";
import { TrackWallQuery } from "./f12026-car/TrackColliderQuery";
import { LapRecorder } from "./lap-recorder";
import { TrackLimitsMonitor, type TrackLimitsFrame } from "./track-limits";
import { encodeTrackWalls } from "./transport/track-codec";
import { V4LapClock } from "./v4-lap-clock";
import type { CarTelemetry } from "../../types/f1";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

/** A barrier across the car's way at z = 0, 40 m wide and 3 m tall */
function barrier(): Uint8Array {
  const root = new THREE.Group();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-20, -1, 0, 20, -1, 0, 20, 3, 0, -20, 3, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const wall = new THREE.Mesh(g);
  wall.name = "Track_Collider_Wall_test";
  root.add(wall);
  return encodeTrackWalls(TrackWallQuery.fromTrackRoot(root).toBuffers());
}

/** The sim's barrier time, frame by frame, as a car at `speedMs` runs into the barrier, and whether that ends the car */
async function intoBarrier(damage: "off" | "full", speedMs: number): Promise<{ wallS: number[]; terminal: boolean }> {
  const car = await V4Car.create("amg-gt3", null, { x: 0, y: 0.4, z: -12, yawRad: 0, speedMs }, { walls: barrier(), damage });
  const wallS: number[] = [];
  let terminal = false;
  for (let k = 0; k < 400; k++) {
    const p = car.step(8, { throttle: speedMs > 5 ? 1 : 0, brake: 0, steer: 0 });
    wallS.push(p.wallS);
    terminal ||= p.terminal;
  }
  car.free();
  return { wallS, terminal };
}

/** One lap of 1000 m: the monitor judges `wallS` (one value a frame, mid-lap) as the page does, and the lap is recorded */
function lap(wallS: number[]) {
  const monitor = new TrackLimitsMonitor();
  monitor.reset("practice");
  const clock = new V4LapClock({ lapLengthM: 1000, sectorStartsM: [333, 666] });
  const recorder = new LapRecorder({ trackLengthM: 1000, turns: [], trackId: "okayama", vehicle: "amg-gt3", driverName: "T", driverCode: "TST" });
  let simT = 0;
  let reason: string | undefined;
  let done: ReturnType<LapRecorder["update"]> | null = null;
  // Across the line once (the out lap), a whole lap, and over the line again
  for (let dist = -20; dist < 1020 && !done; dist += 2) {
    simT += 0.05;
    const s = ((dist % 1000) + 1000) % 1000;
    clock.update(simT, s);
    const frame = dist >= 400 ? Math.min(wallS.length - 1, Math.floor((dist - 400) / 2)) : 0;
    const event = monitor.update({
      nowMs: simT * 1000,
      dtS: 0.05,
      lapCount: clock.lapCount,
      lapTimeMs: clock.currentLapTimeMs,
      distM: s,
      lapLengthM: 1000,
      offTrack: false,
      active: true,
      wallContactS: wallS[frame],
      wallRule: "lap",
      throttle: 1,
      brake: 0,
      lateralM: 0,
      curvature: 0,
      halfWidthM: 6,
      speedMs: 40,
      posX: 0,
      posZ: s,
    } as TrackLimitsFrame);
    if (event?.kind === "lap_invalid") {
      reason = event.reason;
      clock.invalidate();
    }
    const tel = {
      lapCount: clock.lapCount,
      currentLapTimeMs: clock.currentLapTimeMs,
      lastLapTimeMs: clock.lastLapTimeMs,
      sectorTimesMs: clock.sectorTimesMs,
      lapInvalid: clock.lapInvalid,
      lastLapValid: clock.lastLapValid,
      trackDistanceM: s,
      speedKmh: 144,
      throttle: 1,
      brake: 0,
      steering: 0,
      gear: 4,
      offTrack: false,
      runId: 0,
    } as unknown as CarTelemetry;
    done = recorder.update({
      telemetry: tel,
      position: { x: 0, y: 0, z: s },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      conditions: { assists: "pro", compound: "soft", surface: "dry", realism: "full", physicsVersion: 10, sim: "v4", simRev: 1, autopilot: false },
    });
  }
  return { reason, done };
}

async function main(): Promise<void> {
  if (!existsSync(loadGlueFiles.js)) {
    console.log("SKIP: public/wasm/st is not built (bash scripts/build-wasm.sh)");
    return;
  }

  const clean = lap([0]);
  check("control: a lap with no barrier touch is valid", clean.done?.summary.valid === true && clean.reason === undefined);

  for (const damage of ["off", "full"] as const) {
    const { wallS, terminal } = await intoBarrier(damage, 10);
    check(`damage ${damage}: a 36 km/h touch leaves the car running`, !terminal);
    const total = wallS[wallS.length - 1];
    check(`damage ${damage}: the sim counts the touch`, total > 0, `${total.toFixed(3)} s`);
    const hit = lap(wallS);
    check(`damage ${damage}: practice and time trial delete the lap for the wall`, hit.reason === "wall_contact" && hit.done?.summary.valid === false);
    const summary = { ...hit.done!.summary, wallContact: true };
    const skipped = trialLapSkipped(summary, false);
    check(`damage ${damage}: the weekly refuses it`, skipped?.state === "notEligible" && skipped.reason === TRIAL_LAP_WALL);
  }
  const crash = await intoBarrier("full", 40);
  check(
    "damage full: a hit that ends the car is not in the sim's barrier time (the page takes the lap for the damage)",
    crash.terminal && crash.wallS[crash.wallS.length - 1] === 0,
    `terminal ${crash.terminal}, ${crash.wallS[crash.wallS.length - 1].toFixed(3)} s`
  );
  const slow = (await intoBarrier("off", 1.5)).wallS;
  check("a car leaning on a barrier under 2 m/s counts no time (the rule's floor)", slow[slow.length - 1] === 0, `${slow[slow.length - 1]} s`);

  const session = readFileSync("src/lib/drive-session.ts", "utf8");
  const page = readFileSync("src/components/LibreCorsaSimulator.tsx", "utf8");
  check("the page judges V4's barrier time", session.includes("const tl = fromV4 ? v4CarTel! : t;") && session.includes("wallContactS: wallS,"));
  check("a car put out by its damage loses the lap", session.includes("if (v4Play?.damageStatus()?.terminal) {\n          v4Lap!.invalidate();"));
  check("the deletion reaches V4's lap clock", session.includes("if (fromV4) v4Lap?.invalidate();"));
  check("only a solo practice or time trial lap is recorded (no AI race, room race or qualifying)", session.includes("const lapsRun = driving && !freeRoam && !aiField && !mpRace && !quali && (v4DrewCar || !v4Requested);") && session.includes("} else if (lapsRun) {"));
  check("a lap that is not valid is never uploaded", page.includes("if (!summary.valid || summary.autopilot) return;"));

  console.log(failures ? `\n${failures} failed` : "\nAll wall-lap checks passed");
  process.exitCode = failures ? 1 : 0;
}

void main().then(() => process.exit(process.exitCode ?? 0));
