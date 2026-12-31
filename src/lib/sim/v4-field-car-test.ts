/**
 * V4FieldCar (node --expose-gc --import tsx src/lib/sim/v4-field-car-test.ts): an AI car of a V4 field follows the
 * poses it is given (where it is, its place on the lap, its speeds and pedals), hands the field's racecraft on, places
 * V4's car where the field puts it (a restored pose too, and the player's place respawns V4's car 0), and takes no push
 * from the field's contacts; the session's car under V4 respawns V4's car 0 after each `restorePose`. On RISE
 * Motordrome's track data (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { createTrackSampleBuffer, getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { createLc26Sim } from "./f12026-car/Lc26Sim";
import { compoundData, compoundForSlot } from "./f12026-car/F12026CarConfig";
import { AMG_GT3_SIM_PROFILE, createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { v4CapToSend, v4PlanBrakingMs2 } from "./v4-cap-limits";
import type { SimulatorCar } from "./simulator-car";
import { createRemoteCar } from "./runtime/remote-car";
import type { SimCommand } from "./runtime/sim-protocol";
import { followPlacements, V4FieldCar, V4FieldPlayerCar, type V4FieldPort, type V4FieldPose } from "./v4-field-car";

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

/** A pose bridge slot, rewritten by `poseAt` */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const pose: Mutable<V4FieldPose> = {
  valid: false,
  flags: 0,
  pos: new Float64Array(3),
  quat: new Float64Array([0, 0, 0, 1]),
  vel: new Float32Array(3),
  yawRate: 0,
  steerAngle: 0,
  speedKmh: 0,
  rpm: 0,
  throttle: 0,
  brake: 0,
  gear: 0,
  wheelSpinRad: new Float32Array(4),
  wheelHubY: new Float32Array([NaN, NaN, NaN, NaN]),
};
/** The pose of a car `lat` m off the centre line at `s`, heading along the lap at `v` m/s */
function poseAt(s: number, lat: number, v: number): void {
  const smp = track.getSampleAtDistance(((s % L) + L) % L);
  const bl = Math.hypot(smp.binormal.x, smp.binormal.z) || 1;
  const tl = Math.hypot(smp.tangent.x, smp.tangent.z) || 1;
  const tx = smp.tangent.x / tl;
  const tz = smp.tangent.z / tl;
  (pose.pos as Float64Array).set([smp.position.x + (smp.binormal.x / bl) * lat, smp.position.y, smp.position.z + (smp.binormal.z / bl) * lat]);
  const yaw = Math.atan2(tx, tz);
  (pose.quat as Float64Array).set([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]);
  (pose.vel as Float32Array).set([tx * v, 0, tz * v]);
  pose.speedKmh = v * 3.6;
  pose.valid = true;
}

/** One frame, and no inputs (one object: a literal in the loop would be the test's own allocation) */
const DT = 1 / 60;
const NO_INPUT = {};
const places: number[] = [];

let given: V4FieldPose | null = null;
const port: V4FieldPort = {
  pose: () => given,
  leadS: 0.012,
  place: (slot) => void places.push(slot),
  capMs: new Float64Array(20).fill(NaN),
  biasM: new Float64Array(20).fill(NaN),
};

const base = createLc26Sim(track, null);
const car = V4FieldCar.of(base, 3, port);

// 1. The grid: the TS car is placed as ever, and V4's car of grid place 3 goes there
car.resetToStartGrid(false, 5, 12, true);
check("1. a grid placement places V4's car of the car's grid place", places.length === 1 && places[0] === 3, places.join());
const gridPos = car.worldPosition.clone();

// 2. No pose to follow: the car stays where it was placed, the field's racecraft still goes on
car.aiSpeedCapMs = 0;
car.aiLineBiasM = 0.7;
car.step(DT, NO_INPUT);
check("2. without a pose the car stays where it was placed", car.worldPosition.distanceTo(gridPos) < 1e-9);
check("2. the field's cap and bias go to V4's driver, in the car's grid place", port.capMs[3] === 0 && Math.abs(port.biasM[3] - 0.7) < 1e-12 && Number.isNaN(port.capMs[2]), `${port.capMs[3]} ${port.biasM[3]}`);

// 3. A pose 1.5 m off the line at 300 m, 50 m/s: the car is there, on the lap there, at that speed
given = pose;
poseAt(300, 1.5, 50);
pose.throttle = 0.8;
pose.rpm = 9000;
pose.gear = 5;
car.step(DT, NO_INPUT);
const proj = track.projectWorldToTrack(pose.pos[0], pose.pos[2], 300);
check("3. the car is at the pose", Math.hypot(car.worldPosition.x - pose.pos[0], car.worldPosition.y - pose.pos[1], car.worldPosition.z - pose.pos[2]) < 1e-9);
const q = car.worldQuaternion;
check("3. its heading is the pose's", Math.abs(Math.abs(q.x * pose.quat[0] + q.y * pose.quat[1] + q.z * pose.quat[2] + q.w * pose.quat[3]) - 1) < 1e-9);
check("3. its place on the lap is the pose's projection", Math.abs(car.sMeters - proj.s) < 1e-6 && Math.abs(car.lateralOffsetM - proj.lateralOffset) < 1e-6, `${car.sMeters} ${car.lateralOffsetM} vs ${proj.s} ${proj.lateralOffset}`);
check("3. its speed along its heading is the pose's (50 m/s), none sideways", Math.abs(car.vxMs - 50) < 1e-3 && Math.abs(car.vyMs) < 1e-3, `${car.vxMs} ${car.vyMs}`);
check("3. the telemetry has V4's speed, pedals, revs and gear", Math.abs(car.telemetry.speedKmh - 180) < 0.01 && Math.abs(car.telemetry.throttle - 0.8) < 1e-6 && car.telemetry.rpm === 9000 && car.telemetry.gear === 5, `${car.telemetry.speedKmh} ${car.telemetry.throttle} ${car.telemetry.rpm} ${car.telemetry.gear}`);
check("3. drawn carried forward by V4's lead", car.renderLeadS === 0.012);

// 4. Followed round a whole lap and over the line at 60 m/s: the lap clock runs on the followed place, nothing non-finite
let s = 300;
let bad = 0;
const lapsBefore = car.telemetry.lapCount;
const n = Math.ceil((L + 200) / (60 / 60));
for (let i = 0; i < n; i++) {
  s += 60 / 60;
  poseAt(s, 0, 60);
  car.step(DT, NO_INPUT);
  if (![car.sMeters, car.lateralOffsetM, car.vxMs, car.worldPosition.x, car.telemetry.currentLapTimeMs].every(Number.isFinite)) bad++;
}
check("4. a lap followed: nothing non-finite", bad === 0, String(bad));
check("4. the line crossed: the car's lap clock counted it", car.telemetry.lapCount > lapsBefore, `${lapsBefore} → ${car.telemetry.lapCount}`);
check("4. its place on the lap is the pose's at the end", Math.abs(car.sMeters - (((s % L) + L) % L)) < 1.5, `${car.sMeters} vs ${((s % L) + L) % L}`);

// 5. The field's contact push does nothing: V4 has the car's contacts
const before = car.worldPosition.clone();
car.applyRigidBodyCollision(2, 2, 5, 5, 1);
check("5. the field's push between cars does not move it", car.worldPosition.distanceTo(before) < 1e-12);

// 6. A teleport (the field's recovery): V4's car goes there too
car.teleportToDistance(1000, 20);
check("6. a teleport places V4's car", places.length === 2 && places[1] === 3);

// 8. Put back at a recorded pose (a rewind, a recovery): the TS car is there, and V4's car of its grid place goes too
{
  const smp = track.getSampleAtDistance(1500);
  places.length = 0;
  car.restorePose({ x: smp.position.x, z: smp.position.z, yawRad: Math.atan2(smp.tangent.x, smp.tangent.z), speedMs: 0, s: 1500 });
  check("8. restorePose places V4's car of the car's grid place", places.length === 1 && places[0] === 3, places.join());
  check("8. the TS car is at the restored pose", Math.hypot(car.worldPosition.x - smp.position.x, car.worldPosition.z - smp.position.z) < 0.05);
}

// 9. The player's place in a V4 field: put back, the car the player drives goes there and V4's car 0 is respawned
{
  const restored: unknown[] = [];
  let respawns = 0;
  const player = {
    sMeters: 0,
    resetToStartGrid: () => undefined,
    teleportToDistance: () => undefined,
    restorePose: (p: unknown) => void restored.push(p),
  } as unknown as SimulatorCar;
  const me = V4FieldPlayerCar.ofPlayer(base, port, player, () => void respawns++);
  respawns = 0;
  places.length = 0;
  const target = { x: 10, z: 20, yawRad: 0.5, speedMs: 0, s: 800, pitLane: true };
  me.restorePose(target);
  check("9. the player's car is put back at the same pose", restored.length === 1 && restored[0] === target);
  // (its grid place 0 goes to the port as every placement's does; the link spawns no AI car there: v4-field-link.ts)
  check("9. V4's car 0 is respawned there", respawns === 1 && places.every((p) => p === 0), `${respawns} ${places.join()}`);

  // The player's autopilot is the stand-in's, so the field races the car by its own rules and hands its cap and line to
  // the port, as an AI car's. Off it, nothing of the last time is left
  const mine = player as unknown as { aiAutopilot: boolean };
  const was = given;
  given = pose;
  poseAt(700, 0, 40);
  mine.aiAutopilot = true;
  me.step(DT, NO_INPUT);
  me.aiSpeedCapMs = 22;
  me.aiLineBiasM = 1.25;
  me.step(DT, NO_INPUT);
  check("9. on the autopilot: the field's cap and line go to the port at place 0", me.aiAutopilot === true && port.capMs[0] === 22 && port.biasM[0] === 1.25, `${me.aiAutopilot} ${port.capMs[0]} ${port.biasM[0]}`);
  mine.aiAutopilot = false;
  me.step(DT, NO_INPUT);
  check("9. taken back by the player: no cap, no line", me.aiAutopilot === false && !Number.isFinite(port.capMs[0]) && port.biasM[0] === 0, `${me.aiAutopilot} ${port.capMs[0]} ${port.biasM[0]}`);
  given = was;
}

// 10. The session's car under V4: every restorePose is followed by V4's car 0 going there, unless a world restore says not
{
  const calls: string[] = [];
  let quiet = false;
  const own = {
    restorePose(this: { tag: string }, p: { s?: number }) {
      calls.push(`own ${this.tag} ${p.s}`);
    },
    tag: "ts",
  } as unknown as SimulatorCar;
  followPlacements(own, () => void calls.push("placed"), () => quiet);
  own.restorePose!({ x: 0, z: 0, yawRad: 0, speedMs: 0, s: 42 });
  check("10. the car's own restorePose runs, on the car, then V4's car 0 follows", calls.join("|") === "own ts 42|placed", calls.join("|"));
  calls.length = 0;
  quiet = true;
  own.restorePose!({ x: 0, z: 0, yawRad: 0, speedMs: 0, s: 7 });
  check("10. a flashback that brings V4's world back: the car is put back, no respawn", calls.join("|") === "own ts 7", calls.join("|"));
  const bare = { teleportToDistance: () => undefined } as unknown as SimulatorCar;
  followPlacements(bare, () => void calls.push("x"));
  check("10. a car with no restorePose is left without one", bare.restorePose === undefined);
  // The grid (a race's slot, online too: standing, or rolling with the field's size) and the teleports
  const placer = {
    tag: "ts",
    resetToStartGrid(this: { tag: string }, ...a: unknown[]) {
      calls.push(`grid ${this.tag} ${a.join(",")}`);
    },
    teleportToDistance(this: { tag: string }, ...a: unknown[]) {
      calls.push(`dist ${this.tag} ${a.join(",")}`);
    },
    teleportToTurn(this: { tag: string }, n: number) {
      calls.push(`turn ${this.tag} ${n}`);
    },
  } as unknown as SimulatorCar;
  quiet = false;
  calls.length = 0;
  followPlacements(placer, () => void calls.push("placed"), () => quiet);
  placer.resetToStartGrid(true, 5, 12, true);
  check("10. a grid slot (rolling, slot 5 of 12, the race's start): the car's own, its arguments, then V4's car 0 follows", calls.join("|") === "grid ts true,5,12,true|placed", calls.join("|"));
  calls.length = 0;
  placer.teleportToDistance(1500, 0, 0, true);
  placer.teleportToTurn(3);
  check("10. a teleport to a distance or a turn: the car's own, then V4's car 0 follows", calls.join("|") === "dist ts 1500,0,0,true|placed|turn ts 3|placed", calls.join("|"));
  calls.length = 0;
  quiet = true;
  placer.resetToStartGrid(false);
  placer.teleportToDistance(10);
  check("10. during a world restore: placed, no respawn", calls.join("|") === "grid ts false|dist ts 10", calls.join("|"));
}

// 11. The session's car the worker drives (sim-host.ts `adopt`, a Proxy over the page's twin): its restorePose is followed
// too, and the twin's own placements of itself (the page taking the car back from the worker) are not the game's
{
  const posted: SimCommand[] = [];
  const twin = createLc26Sim(track, null);
  const remote = createRemoteCar(twin, { post: (c) => void posted.push(c), sendColliders: () => undefined }, () => 0);
  const own = twin.restorePose;
  let placed = 0;
  followPlacements(remote.car, () => void placed++);
  const at = track.getSampleAtDistance(300);
  remote.car.restorePose!({ x: at.position.x, z: at.position.z, yawRad: 0, speedMs: 0, s: 300 });
  const sent = posted.filter((c) => c.type === "call" && c.name === "restorePose").length;
  check("11. the worker's car put back: V4's car 0 follows", placed === 1, `${placed}`);
  check("11. the placement still goes to the worker, once, and the twin is there", sent === 1 && Math.abs(twin.sMeters - 300) < 1, `${sent} ${twin.sMeters}`);
  check("11. the twin keeps its own restorePose", twin.restorePose === own);
  twin.restorePose!({ x: at.position.x, z: at.position.z, yawRad: 0, speedMs: 0, s: 300 });
  check("11. the twin put where the worker's car is: no respawn, nothing sent", placed === 1 && posted.filter((c) => c.type === "call" && c.name === "restorePose").length === 1);
  // A race's grid slot (LibreCorsaSimulator.tsx's online start: rolling, the field's size) and the teleports, on the
  // worker's car: each goes to the worker once and V4's car 0 follows each
  const twinGrid = twin.resetToStartGrid;
  const twinDist = twin.teleportToDistance;
  posted.length = 0;
  placed = 0;
  remote.car.resetToStartGrid(true, 3, 8, true);
  const gridSent = posted.filter((c) => c.type === "call" && c.name === "resetToStartGrid");
  check("11. a grid slot on the worker's car: V4's car 0 follows", placed === 1, `${placed}`);
  check("11. the grid slot goes to the worker once, with its arguments", gridSent.length === 1 && JSON.stringify((gridSent[0] as { args?: unknown[] }).args) === JSON.stringify([true, 3, 8, true]), JSON.stringify(gridSent));
  remote.car.teleportToDistance(900, 0, 0, true);
  const distSent = posted.filter((c) => c.type === "call" && c.name === "teleportToDistance").length;
  check("11. a teleport on the worker's car: sent once, V4's car 0 follows", placed === 2 && distSent === 1, `${placed} ${distSent}`);
  check("11. the twin keeps its own grid and teleport", twin.resetToStartGrid === twinGrid && twin.teleportToDistance === twinDist);
  twin.teleportToDistance(900, 0, 0, true);
  twin.resetToStartGrid(false);
  check("11. the twin placing itself: no respawn, nothing sent", placed === 2 && posted.filter((c) => c.type === "call").length === 2);
}

// 12. A cap below the car's speed comes down to V4 no faster than the car brakes there, as its V4 driver plans
// (`ai_plan_limits`, v4-cap-limits.ts); a car whose limits V4 has not given (no driver yet, an older sim) and a stop go as
// the field sets them
{
  const g = 9.80665;
  const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-6;
  // [grip, n, (speed, cornering g, braking g, acceleration g) × n]: an AMG-like table at a 0.95 grip share
  const limits = new Float32Array([0.95, 5, 25, 1.5, 1.49, 0.6, 35, 1.7, 1.6, 0.5, 45, 1.9, 1.74, 0.4, 55, 2.1, 1.98, 0.3, 65, 2.2, 2.07, 0.2]);
  const f = (x: number) => Math.fround(x);
  check("12. braking by V4's plan limits: the rows × g × grip, between them linear, held past the ends", near(v4PlanBrakingMs2(limits, 25), f(1.49) * g * f(0.95)) && near(v4PlanBrakingMs2(limits, 60), ((f(1.98) + f(2.07)) / 2) * g * f(0.95)) && near(v4PlanBrakingMs2(limits, 10), f(1.49) * g * f(0.95)) && near(v4PlanBrakingMs2(limits, 90), f(2.07) * g * f(0.95)), `${v4PlanBrakingMs2(limits, 60)}`);
  check("12. no braking without limits, or from limits too short for their rows", v4PlanBrakingMs2(null, 60) === null && v4PlanBrakingMs2(undefined, 60) === null && v4PlanBrakingMs2(new Float32Array([1, 0]), 60) === null && v4PlanBrakingMs2(new Float32Array([1, 3, 25, 1, 1.5, 0.5]), 30) !== null);
  check("12. a cap at or above the speed, a stop, unknown braking: as set", v4CapToSend(70, 60, 59, DT, 20) === 70 && v4CapToSend(0, 60, 59, DT, 20) === 0 && v4CapToSend(30, 60, Infinity, DT, null) === 30 && v4CapToSend(Infinity, 60, 50, DT, 20) === Infinity);
  check("12. a cap below the speed: from the cap last sent, or the speed, down by the braking a step, never under the cap", near(v4CapToSend(30, 60, Infinity, 0.1, 20), 58) && near(v4CapToSend(30, 60, 50, 0.1, 20), 48) && near(v4CapToSend(30, 40, 50, 0.1, 20), 38) && v4CapToSend(30, 60, 31, 0.1, 20) === 30);

  const planLimits: (Float32Array | null)[] = new Array(20).fill(null);
  planLimits[4] = limits;
  const gtPort: V4FieldPort = { ...port, place: () => undefined, capMs: new Float64Array(20).fill(NaN), biasM: new Float64Array(20).fill(NaN), planLimits };
  const gt = V4FieldCar.of(createAmgGt3Sim(track, null), 4, gtPort);
  const brake = (v: number) => v4PlanBrakingMs2(limits, v)!;
  given = pose;
  poseAt(800, 0, 60);
  gt.aiSpeedCapMs = Infinity;
  gt.step(DT, NO_INPUT);
  const v0 = gt.vxMs;
  gt.aiSpeedCapMs = 30;
  gt.step(DT, NO_INPUT);
  const sent1 = gtPort.capMs[4];
  check("12. the car at 60 m/s capped to 30: V4 is handed its speed less one frame's braking", Math.abs(v0 - 60) < 0.5 && near(sent1, v0 - brake(v0) * DT) && near(gt.planBrakingMs2(v0), brake(v0)), `${v0} ${sent1}`);
  gt.step(DT, NO_INPUT);
  const sent2 = gtPort.capMs[4];
  check("12. the next frame, from the cap handed, down by another frame's braking", near(sent2, sent1 - brake(gt.vxMs) * DT), `${sent2}`);
  let k = 0;
  for (; k < 600 && gtPort.capMs[4] > 30; k++) gt.step(DT, NO_INPUT);
  check("12. it comes down to the cap in the time the car brakes 60 to 30 m/s, and holds there", gtPort.capMs[4] === 30 && k > 60 && k < 120, `${k} ${gtPort.capMs[4]}`);
  gt.aiSpeedCapMs = Infinity;
  gt.step(DT, NO_INPUT);
  check("12. the cap lifted: none handed", gtPort.capMs[4] === Infinity);
  gt.aiSpeedCapMs = 30;
  gt.step(DT, NO_INPUT);
  gt.teleportToDistance(900, 55, 0);
  const vPlaced = gt.vxMs;
  gt.step(DT, NO_INPUT);
  check("12. placed again: from the car's speed again, not the cap handed before", Math.abs(vPlaced - 55) < 0.5 && near(gtPort.capMs[4], vPlaced - brake(vPlaced) * DT), `${gtPort.capMs[4]} ${vPlaced}`);
  gt.aiSpeedCapMs = 0;
  gt.step(DT, NO_INPUT);
  check("12. a stop goes at once", gtPort.capMs[4] === 0);

  // Grid place 5: no limits from V4 (yet)
  const lc = V4FieldCar.of(createLc26Sim(track, null), 5, gtPort);
  lc.aiSpeedCapMs = Infinity;
  lc.step(DT, NO_INPUT);
  lc.aiSpeedCapMs = 30;
  lc.step(DT, NO_INPUT);
  check("12. a car V4 has given no limits for, at 60 m/s: the cap as the field set it", gtPort.capMs[5] === 30 && lc.vxMs > 50 && lc.planBrakingMs2(50) === null, `${gtPort.capMs[5]} ${lc.vxMs}`);
}

// 7. What following allocates a frame (the field steps 19 of these every frame)
{
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => undefined);
  const N = 2000;
  // (the poses' places worked out first, so the loop measures the car alone)
  const at = new Float64Array(N * 3);
  for (let k = 0; k < N; k++) {
    const smp = track.getSampleAtDistance((((s + k) % L) + L) % L);
    at[k * 3] = smp.position.x;
    at[k * 3 + 1] = smp.position.y;
    at[k * 3 + 2] = smp.position.z;
  }
  const p = pose.pos as Float64Array;
  const proj = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };
  /** Heap growth over N frames of: the car following (1), the circuit's projection of the same places alone (2), nothing (0) */
  const batch = (what: 0 | 1 | 2): number => {
    gc();
    const h0 = process.memoryUsage().heapUsed;
    for (let k = 0; k < N; k++) {
      if (what === 0) continue;
      p[0] = at[k * 3];
      p[1] = at[k * 3 + 1];
      p[2] = at[k * 3 + 2];
      if (what === 1) car.step(DT, NO_INPUT);
      else track.projectWorldToTrackInto!(p[0], p[2], proj, car.sMeters);
    }
    return process.memoryUsage().heapUsed - h0;
  };
  for (let w = 0; w < 5; w++) {
    batch(1);
    batch(2);
  }
  let follow = Infinity;
  let projOnly = Infinity;
  let none = Infinity;
  for (let r = 0; r < 7; r++) {
    follow = Math.min(follow, batch(1));
    projOnly = Math.min(projOnly, batch(2));
    none = Math.min(none, batch(0));
  }
  const perStep = (follow - none) / N;
  const perProj = (projOnly - none) / N;
  console.log(`      7. ${perStep.toFixed(1)} B a step, of which the circuit's projection alone ${perProj.toFixed(1)} B`);
  // (the projection's own garbage is track-data.ts's: the page's projection of car 0 pays it too)
  check("7. what the car adds to the circuit's projection a step is < 160 B", perStep - perProj < 160, (perStep - perProj).toFixed(1));
}

// 13. The drawn wheels follow V4's hubs (build 11's play-test: an AMG's wheels drawn where the grid had them all race,
// high in the arches while V4's body rode lower): each tyre's hub in the car frame is the pose's, frame after frame,
// with its contact under it by the car's own tyre, so the rigs' lift (drawn radius - physics radius) is a constant
{
  const amg = V4FieldCar.of(createAmgGt3Sim(track, null), 4, port);
  amg.resetToStartGrid(false, 2, 12, true);
  // The car's own corners and tyre radii, from its data (FL, FR, RL, RR, as a pose counts; + x the car's left)
  const { config } = AMG_GT3_SIM_PROFILE;
  const ch = config.chassis;
  const tyres = compoundData(config, compoundForSlot(config.compoundSlots, amg.tireCompound));
  const corners = [0, 1, 2, 3].map((i) => ({
    x: ((i % 2 === 0 ? 1 : -1) * (i < 2 ? ch.trackWidthFront : ch.trackWidthRear)) / 2,
    z: ch.wheelbase * (i < 2 ? 1 - ch.frontWeightFraction : -ch.frontWeightFraction),
    r0: (i < 2 ? tyres.front : tyres.rear).radius,
  }));
  given = pose;
  const frames = [
    [0.33, 0.33, 0.34, 0.34],
    // At speed, the body low on its springs: the hubs higher in the car frame, by up to 30 mm
    [0.355, 0.36, 0.365, 0.37],
    // Over a crest, the wheels out of the arches
    [0.30, 0.305, 0.31, 0.315],
  ];
  let worst = 0;
  let worstContact = 0;
  let worstRadius = 0;
  for (const [f, hubs] of frames.entries()) {
    poseAt(600 + f * 1, 0, 60);
    for (let i = 0; i < 4; i++) (pose.wheelHubY as Float32Array)[i] = pose.pos[1] + hubs[i];
    amg.step(DT, NO_INPUT);
    for (let i = 0; i < 4; i++) {
      const w = corners[i];
      const vis = amg.tyreVisuals.find((t) => t.hubInCar && Math.abs(t.hubInCar.x - w.x) < 1e-9 && Math.abs(t.hubInCar.z - w.z) < 1e-9);
      if (!vis?.hubInCar || !vis.contactInCar) {
        worst = Infinity;
        continue;
      }
      worst = Math.max(worst, Math.abs(vis.hubInCar.y - ((pose.wheelHubY as Float32Array)[i] - pose.pos[1])));
      worstContact = Math.max(worstContact, Math.abs(vis.contactInCar.y - (vis.hubInCar.y - vis.loadedRadiusM)));
      worstRadius = Math.max(worstRadius, Math.abs(vis.loadedRadiusM + vis.verticalDeflectionM - w.r0));
    }
  }
  check("13. each drawn hub is V4's, frame after frame (< 0.1 mm off)", worst < 1e-4, `${(worst * 1000).toFixed(3)} mm`);
  check("13. each contact is under its hub by the tyre's loaded radius", worstContact < 1e-9, `${worstContact}`);
  check("13. loaded radius + deflection is the tyre's own radius: the rigs' lift is the drawn tyre's against it alone", worstRadius < 1e-9, `${worstRadius}`);
  check("13. the hubs carry no rate of their own (they ride with the body as drawn)", amg.tyreVisuals.every((t) => t.hubRateInCarMs === 0));
  given = null;
}

// 14. The drawn lead is the car's own (finding 4, measured at 60 Hz with 20 cars: one frame whose poses no car took
// drew the whole field ~0.7 m back, at the field's lead of poses newer than the ones they had). A car takes the field's
// lead with a pose, carries it on by the frame's time without one, and turns its drawn heading by its pose's yaw rate
// over it, as the player's V4 car is drawn
{
  const lc = V4FieldCar.of(createLc26Sim(track, null), 5, port);
  lc.resetToStartGrid(false, 3, 12, true);
  const mport = port as { leadS: number };
  given = pose;
  poseAt(800, 0, 50);
  pose.yawRate = 0.5;
  mport.leadS = 0.012;
  lc.step(DT, NO_INPUT);
  check("14. with a pose: the field's lead", Math.abs(lc.renderLeadS - 0.012) < 1e-12, `${lc.renderLeadS}`);
  check("14. its heading turned by the pose's yaw rate over it", Math.abs(lc.renderYawLeadRad - 0.006) < 1e-12, `${lc.renderYawLeadRad}`);
  // A frame without its pose, while the field's lead moved to a newer pose's
  given = null;
  mport.leadS = 0.004;
  lc.step(DT, NO_INPUT);
  check("14. without one: its own lead carried on by the frame (not the field's)", Math.abs(lc.renderLeadS - (0.012 + DT)) < 1e-12, `${lc.renderLeadS}`);
  for (let i = 0; i < 10; i++) lc.step(DT, NO_INPUT);
  check("14. capped at 50 ms ahead of the pose it has", Math.abs(lc.renderLeadS - 0.05) < 1e-12, `${lc.renderLeadS}`);
  given = pose;
  lc.step(DT, NO_INPUT);
  check("14. the next pose: the field's lead again", Math.abs(lc.renderLeadS - 0.004) < 1e-12, `${lc.renderLeadS}`);
  lc.teleportToDistance(1200, 20);
  check("14. a placement draws it at the pose (no lead)", lc.renderLeadS === 0 && lc.renderYawLeadRad === 0);
  mport.leadS = 0.012;
  pose.yawRate = 0;
  given = null;
}

// 15. V4's tyre size (`tyre_radii_m`, on the port once read): the drawn tyres take it, so a car whose data has another
// tyre than V4's real one (the Scirocco: 0.2475 against 0.2888 m) touches the road under V4's hubs
{
  const amg = V4FieldCar.of(createAmgGt3Sim(track, null), 6, port);
  amg.resetToStartGrid(false, 4, 12, true);
  const radii: (Float64Array | null)[] = new Array(20).fill(null);
  (port as { tyreR0?: readonly (ArrayLike<number> | null)[] }).tyreR0 = radii;
  given = pose;
  poseAt(900, 0, 40);
  for (let i = 0; i < 4; i++) (pose.wheelHubY as Float32Array)[i] = pose.pos[1] + 0.34;
  amg.step(DT, NO_INPUT);
  check("15. before V4 has said: no V4 radius on the tyres (NaN)", amg.tyreVisuals.every((t) => Number.isNaN(t.r0M)));
  radii[6] = new Float64Array([0.36, 0.375]);
  amg.step(DT, NO_INPUT);
  const front = amg.tyreVisuals.slice(0, 2), rear = amg.tyreVisuals.slice(2);
  check("15. each axle's tyre has V4's radius", front.every((t) => t.r0M === 0.36) && rear.every((t) => t.r0M === 0.375), amg.tyreVisuals.map((t) => t.r0M).join());
  check("15. loaded radius + deflection is V4's radius", amg.tyreVisuals.every((t) => Math.abs(t.loadedRadiusM + t.verticalDeflectionM - (t.r0M ?? NaN)) < 1e-12));
  check("15. each contact is under its hub by that loaded radius", amg.tyreVisuals.every((t) => Math.abs(t.contactInCar!.y - (t.hubInCar!.y - t.loadedRadiusM)) < 1e-12));
  (port as { tyreR0?: unknown }).tyreR0 = undefined;
  given = null;
}

// 16. A frame in which the car is not stepped (V4's clock did not move): the drawn car goes on from the newest pose, the
// car itself and what V4 is told stay as they were
{
  const lc = V4FieldCar.of(createLc26Sim(track, null), 7, port);
  const mport = port as { leadS: number };
  mport.leadS = 0.02;
  const drawn = { position: new THREE.Vector3(1, 2, 3), quaternion: new THREE.Quaternion() };
  const drawnVel = new THREE.Vector3();
  const untouched = () => drawn.position.x === 1 && drawn.position.y === 2 && drawn.position.z === 3;
  lc.teleportToDistance(600, 30);
  given = pose;
  poseAt(700, 0, 40);
  lc.drawnAt(drawn.position, drawn.quaternion, drawnVel);
  check("16. before its first step since a placement: not drawn on", untouched());
  lc.step(DT, NO_INPUT);
  poseAt(701, 0, 40);
  pose.yawRate = 0.5;
  const state = () => [lc.worldPosition.x, lc.worldPosition.z, lc.sMeters, lc.renderLeadS, lc.telemetry.speedKmh, lc.telemetry.currentLapTimeMs, port.capMs[7], places.length].join();
  const before = state();
  lc.drawnAt(drawn.position, drawn.quaternion, drawnVel);
  const at = pose.pos, v = pose.vel;
  check(
    "16. drawn at the newest pose, carried on by the field's lead",
    Math.hypot(drawn.position.x - (at[0] + v[0] * 0.02), drawn.position.y - (at[1] + v[1] * 0.02), drawn.position.z - (at[2] + v[2] * 0.02)) < 1e-9,
    drawn.position.toArray().join()
  );
  const turned = new THREE.Quaternion(pose.quat[0], pose.quat[1], pose.quat[2], pose.quat[3]).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5 * 0.02));
  check("16. its heading turned by that pose's yaw rate over the lead", drawn.quaternion.angleTo(turned) < 1e-6, `${drawn.quaternion.angleTo(turned)}`);
  check("16. the car itself is as its last step left it", state() === before, `${before} → ${state()}`);
  lc.teleportToDistance(900, 30);
  drawn.position.set(1, 2, 3);
  lc.drawnAt(drawn.position, drawn.quaternion, drawnVel);
  check("16. put somewhere else: not drawn on until it has stepped there", untouched());
  lc.step(DT, NO_INPUT);
  given = null;
  lc.drawnAt(drawn.position, drawn.quaternion, drawnVel);
  check("16. no pose: not drawn on", untouched());
  pose.yawRate = 0;
  mport.leadS = 0.012;
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 field car checks passed.`);
process.exit(failures ? 1 : 0);
