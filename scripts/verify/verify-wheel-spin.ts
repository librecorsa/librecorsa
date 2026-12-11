/**
 * Each drawn wheel turns by its own physics wheel (corner-rig.ts `updateCorners`, the tyres' `spinRad` / `spinVelRadS`):
 * a locked wheel stands still, its rim sharp, while the others keep turning and blur, instead of all four sharing the
 * car's one spin.
 *
 *   npx tsx scripts/verify/verify-wheel-spin.ts
 *
 * - The rig: four corners seated by the real `updateCorners` on hand-made tyre states, a frame every 1/60 s of a mocked
 *   clock. Both fronts locked under braking, then the front-right alone (each corner by its own state, not its index).
 * - A car not drawn at its physics' pose (a replay: the live car's tyres held) and a tyre state without a spin of its own
 *   (the AI field's frames) draw the car's spin on every wheel.
 * - The sim: the LC26 braking hard on the Las Vegas straight hands each tyre its own wheel's angular velocity and the
 *   angle it integrates, and the worker's car state carries both.
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { updateCorners, type RigCorner, type WheelSeating } from "../../src/lib/render/corner-rig";
import type { WheelBlur } from "../../src/lib/render/wheel-blur";
import { createLc26Sim } from "../../src/lib/sim/f12026-car/Lc26Sim";
import { blankCarState, captureCarState, CarStateView } from "../../src/lib/sim/runtime/car-state";
import type { TyreVisualState } from "../../src/lib/sim/simulator-car";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { loadTrackRootOrProcedural } from "../lib/procedural-circuit";
import { missingCircuitFile, noteSkip } from "../lib/hosted-files";

let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) failed++;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const NAMES = ["FR", "FL", "RR", "RL"] as const;
const RADIUS_M = 0.33;
const FRAME_S = 1 / 60;

// The drawn spin eases on the page's clock: a frame here is 1/60 s of it, however fast the suite runs
let clockMs = 1000;
performance.now = () => clockMs;

function blur(): WheelBlur {
  return { solid: new THREE.Group(), blurred: new THREE.Group(), fade: [], switched: [], hideSolid: true, on: false };
}
/** Four corners in physics wheel order (FR, FL, RR, RL), without a deforming tyre (each rests at its `restY`) */
function corners(): RigCorner[] {
  return NAMES.map((_, i) => ({ steer: new THREE.Group(), spin: new THREE.Group(), isFront: i < 2, isLeft: i % 2 === 1, restY: 0.33, tyre: null, blur: blur() }));
}
function tyre(): TyreVisualState {
  return { loadedRadiusM: RADIUS_M, verticalDeflectionM: 0.01, lateralForceN: 0, camberRad: 0, onRoad: true } as TyreVisualState;
}

/**
 * `frames` frames at `speedMs` with the wheels in `locked` held still: the others turn at the road speed, and the car's
 * own spin (the rears', as the physics gives it) turns with them. `live` false: the car drawn as a replay draws it (not
 * at its physics' pose, `hubs` off), its tyres' states held where the live car left them. Returns each wheel's drawn
 * angle after every frame
 */
function drive(rig: RigCorner[], tyres: TyreVisualState[] | null, locked: ReadonlySet<number>, speedMs: number, frames: number, live = true): number[][] {
  const wheels: WheelSeating = { tyres: tyres ?? undefined, ground: null, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), hubs: live };
  const omega = speedMs / RADIUS_M;
  let carSpin = 0;
  const angles: number[][] = NAMES.map(() => []);
  for (let f = 0; f < frames; f++) {
    clockMs += FRAME_S * 1000;
    carSpin = (carSpin + omega * FRAME_S) % (2 * Math.PI);
    if (tyres && live) {
      tyres.forEach((t, i) => {
        const w = locked.has(i) ? 0 : omega;
        t.spinVelRadS = w;
        t.spinRad = ((t.spinRad ?? 0) + w * FRAME_S) % (2 * Math.PI);
      });
    }
    updateCorners(rig, 0, carSpin, wheels, speedMs);
    rig.forEach((c, i) => angles[i].push(c.spin.rotation.x));
  }
  return angles;
}
const still = (xs: number[]) => xs.slice(1).every((x) => x === xs[0]);
const turnsEveryFrame = (xs: number[]) => xs.slice(1).every((x, i) => Math.abs(x - xs[i]) > 1e-3);

console.log("=== A locked wheel stands still while the others turn (FR / FL / RR / RL) ===");
{
  const rig = corners();
  const tyres = NAMES.map(tyre);
  // Rolling first at 40 m/s (all four turn and blur), then both fronts locked under braking
  drive(rig, tyres, new Set(), 40, 30);
  const rolling = rig.map((c) => c.blur!.blurred.visible);
  const angles = drive(rig, tyres, new Set([0, 1]), 40, 30);
  check("Rolling at 40 m/s every rim blurs", rolling.every(Boolean), rolling.join(" / "));
  check(
    "Both fronts locked: each stays at one angle every frame",
    still(angles[0]) && still(angles[1]),
    `FR ${angles[0][0].toFixed(3)}..${angles[0].at(-1)!.toFixed(3)}, FL ${angles[1][0].toFixed(3)}..${angles[1].at(-1)!.toFixed(3)}`
  );
  check("...while both rears turn every frame", turnsEveryFrame(angles[2]) && turnsEveryFrame(angles[3]));
  const blurNow = rig.map((c) => c.blur!.blurred.visible);
  check("...the locked fronts' rims sharp, the rears' still blurred", !blurNow[0] && !blurNow[1] && blurNow[2] && blurNow[3], blurNow.join(" / "));
}
{
  const rig = corners();
  const tyres = NAMES.map(tyre);
  drive(rig, tyres, new Set(), 25, 10);
  const angles = drive(rig, tyres, new Set([0]), 25, 30);
  check(
    "The front-right alone locked: it stands still, the front-left beside it turns (each corner its own wheel)",
    still(angles[0]) && turnsEveryFrame(angles[1]) && turnsEveryFrame(angles[2]) && turnsEveryFrame(angles[3])
  );
}
{
  // Under the cap (2 m/s: 0.1 rad a frame) the drawn angle is the physics' own
  const rig = corners();
  const tyres = NAMES.map(tyre);
  drive(rig, tyres, new Set([1]), 2, 20);
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  check(
    "At low speed each wheel is drawn at its own physics angle",
    rig.every((c, i) => Math.abs(wrap(c.spin.rotation.x - tyres[i].spinRad!)) < 1e-9),
    rig.map((c) => c.spin.rotation.x.toFixed(3)).join(" / ")
  );
}
{
  // A replay: the live car's tyres held (both fronts left locked) while the recorded car rolls on
  const rig = corners();
  const tyres = NAMES.map(tyre);
  drive(rig, tyres, new Set([0, 1]), 30, 10);
  const angles = drive(rig, tyres, new Set(), 30, 20, false);
  // (each wheel moves on from where it was drawn, so the four keep their own angles and turn by the same step)
  const steps = angles.map((xs) => xs.slice(1).map((x, f) => Math.atan2(Math.sin(x - xs[f]), Math.cos(x - xs[f]))));
  check(
    "A replay (tyres held, not at the physics' pose): every wheel turns, by the car's spin",
    [0, 1, 2, 3].every((i) => turnsEveryFrame(angles[i].slice(1))) && steps.every((st) => st.every((d, f) => Math.abs(d - steps[2][f]) < 1e-9)),
    `step ${steps[0][1].toFixed(3)} rad a frame on all four`
  );
}
{
  // The AI field's frames carry no spin of their own: every wheel draws the car's
  const rig = corners();
  const angles = drive(rig, null, new Set([0, 1]), 30, 20);
  check(
    "Without a spin of their own (no tyre state) all four wheels draw the car's spin",
    angles[0].every((x, f) => x === angles[1][f] && x === angles[2][f] && x === angles[3][f]) && turnsEveryFrame(angles[0])
  );
}

console.log("=== The sim hands each tyre its own wheel's spin (LC26, Las Vegas, braking hard) ===");
const TRACK = "las_vegas";
const missing = missingCircuitFile(TRACK);
if (missing) noteSkip("the sim's wheel spins", missing);
else {
  setActiveTrack(TRACK, JSON.parse(readFileSync(`public/tracks/${TRACK}/track_data.json`, "utf8")) as RawTrackJson);
  const track = getActiveTrackData();
  const car = createLc26Sim(track, loadTrackRootOrProcedural(`public${track.meshUrl ?? ""}`));
  car.teleportToDistance(200, 75, 0);
  const TICK_S = 0.002;
  let matchesOmega = true;
  let integrates = true;
  let maxFrontRearGap = 0;
  let lockedFront = false;
  const prev = car.tyreVisuals!.map((t) => t.spinRad ?? 0);
  const view = new CarStateView(structuredClone(car.telemetry));
  let carried = true;
  for (let tick = 0; tick < 600; tick++) {
    car.step(TICK_S, { throttle: 0, brake: 1, steerLeft: 0, steerRight: 0 });
    const tyres = car.tyreVisuals!;
    tyres.forEach((t, k) => {
      if (t.spinVelRadS !== car.wheels[k].spinVel) matchesOmega = false;
      const d = Math.atan2(Math.sin(t.spinRad! - prev[k]), Math.cos(t.spinRad! - prev[k]));
      if (Math.abs(d - t.spinVelRadS! * TICK_S) > Math.abs(t.spinVelRadS! * TICK_S) * 0.6 + 1e-6) integrates = false;
      prev[k] = t.spinRad!;
    });
    const front = Math.min(Math.abs(tyres[0].spinVelRadS!), Math.abs(tyres[1].spinVelRadS!));
    const rear = Math.min(Math.abs(tyres[2].spinVelRadS!), Math.abs(tyres[3].spinVelRadS!));
    maxFrontRearGap = Math.max(maxFrontRearGap, Math.abs(rear - front));
    if (front * RADIUS_M < 1 && rear * RADIUS_M > 10) lockedFront = true;
    if (tick % 50 === 0) {
      view.apply(structuredClone(captureCarState(car, blankCarState())));
      if (!view.tyreVisuals || view.tyreVisuals.some((t, k) => t.spinRad !== tyres[k].spinRad || t.spinVelRadS !== tyres[k].spinVelRadS)) carried = false;
    }
  }
  check("Each tyre's spin rate is its own physics wheel's (the wheel state's spinVel)", matchesOmega);
  check("Each tyre's angle moves by its own rate every 2 ms tick", integrates);
  check("Braking hard, the fronts and rears turn at rates of their own", maxFrontRearGap > 1, `up to ${maxFrontRearGap.toFixed(1)} rad/s apart${lockedFront ? ", a front locked" : ""}`);
  check("The worker's car state carries both to the page", carried);
}

console.log(failed ? `\n${failed} wheel spin check(s) failed` : "\nAll wheel spin checks passed.");
if (failed) process.exit(1);
