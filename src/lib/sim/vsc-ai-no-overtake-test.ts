/**
 * Deterministic regression tests for VSC no-overtaking across BOTH TS AI (`AiOpponentField`)
 * and V4 Field AI (`V4AiField` -> `V4FieldCar` -> `FieldCommand` `cap_ms` / `line_bias_m`).
 *
 * Run: `npx tsx src/lib/sim/vsc-ai-no-overtake-test.ts`
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { AiOpponentField, aiDriversFor } from "./ai-opponents";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { aiLineOffsetM } from "./speed-profile";
import { TrackEnvironment } from "./track-environment";
import { V4AiField, type V4FieldLinkLike } from "./v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "./v4-field-car";
import { VSC_MIN_SPEED_MS, VSC_PACE_SHARE, vscReferenceSpeedMs } from "./vsc";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const trackId = "rwanda_official";
setActiveTrack(trackId, JSON.parse(readFileSync(new URL(`../../../public/tracks/${trackId}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const L = track.totalLengthM;

// Find a clean straight section and a slow corner section on RISE Motordrome
let STRAIGHT_S = 0;
for (let s = 0; s < L; s += 10) {
  let ok = true;
  for (let d = -30; d <= 160 && ok; d += 10) {
    ok = Math.abs(track.getSampleAtDistance((s + d + L) % L).curvature) < 0.0015;
  }
  if (ok && track.getSampleAtDistance(s).width > 11) {
    STRAIGHT_S = s;
    break;
  }
}

let SLOW_CORNER_S = 0;
let minOptKmh = Infinity;
for (let s = 0; s < L; s += 10) {
  const kmh = track.getSampleAtDistance(s).optimalSpeedKmh;
  if (kmh < minOptKmh) {
    minOptKmh = kmh;
    SLOW_CORNER_S = s;
  }
}

interface InternalCar {
  id: string;
  code: string;
  isPlayer: boolean;
  sim: ReturnType<typeof createAmgGt3Sim>;
  ai: (ReturnType<typeof createAmgGt3Sim> & { slot?: number }) | null;
  retired: boolean;
  removed: boolean;
  launched: boolean;
  startLaneM: number | null;
  slowFlag: boolean;
  slowS: number;
  pitRun: unknown;
  clock: { distM: number; startDistM: number };
  craft: { passTargetId: string | null; passSide: number; commitSide: number; commitUntilS: number; backOffId: string | null };
  biasM: number;
  biasTargetM: number;
  distM: number;
}

interface InternalYellowPasses {
  owes(code: string): boolean;
  update(dtS: number, meDistM: number, cars: readonly { code: string; distM: number; exempt: boolean; gone: boolean }[], level: 0 | 1 | 2, active: boolean): unknown[];
}

interface InternalField {
  cars: InternalCar[];
  phase: string;
  raceTimeS: number;
  rollingFormation: boolean;
  rollingGreenAtS: number;
  vsc: { _phase: "none" | "deployed" | "ending"; deltaS: number; graceS: number };
  yellowPasses: InternalYellowPasses;
  planTraffic(dt: number): void;
  updateYellows(dt: number): void;
  updateSlowCars(dt: number): void;
  ownSpeedMs(car: InternalCar, hazard?: boolean): number;
}

function triggerOwedOrder(f: InternalField, me: InternalCar, owed: InternalCar): void {
  // Seed judge with owed ahead of player, then advance player ahead under double yellow / VSC
  f.yellowPasses.update(1 / 60, 3990, [{ code: owed.code, distM: 4010, exempt: false, gone: false }], 2, true);
  f.yellowPasses.update(1 / 60, 4015, [{ code: owed.code, distM: 4000, exempt: false, gone: false }], 2, true);
}

function lineAt(s: number, sim: { racingLineId: string }): number {
  return aiLineOffsetM(track.getSampleAtDistance((s % L + L) % L), sim.racingLineId as never);
}

function placeCar(c: InternalCar, baseS: number, ds: number, speedMs: number, latOffsetFromLine = 0): void {
  const s = ((baseS + ds) % L + L) % L;
  c.sim.teleportToDistance(s, speedMs, lineAt(s, c.sim) + latOffsetFromLine);
  c.clock.distM = 4000 + ds;
}

function makeTsRig(nAi: number) {
  const player = createAmgGt3Sim(track, null);
  player.aiAutopilot = false;
  const env = new TrackEnvironment(track);
  const field = new AiOpponentField(track, player, aiDriversFor(nAi), env, { skill: 85, seed: 11, learning: false });
  field.startRace(false);
  const f = field as unknown as InternalField;
  f.phase = "racing";
  f.raceTimeS = 60;
  f.rollingFormation = false;
  f.rollingGreenAtS = 0;
  for (const c of f.cars) {
    c.startLaneM = null;
    c.launched = true;
    c.clock.startDistM = 0;
  }
  const me = f.cars.find((c) => c.isPlayer)!;
  const ais = f.cars.filter((c) => !c.isPlayer);
  return { field, f, player, me, ais, env };
}

function makeV4Rig(nAi: number, pits: "none" | "sent" | "lacking" = "sent") {
  const link: V4FieldPort & V4FieldLinkLike = {
    pose: () => null,
    leadS: 0,
    place: () => undefined,
    capMs: new Float64Array(20).fill(NaN),
    biasM: new Float64Array(20).fill(NaN),
    frame: () => undefined,
    dispose: () => undefined,
    setHold: () => undefined,
    recoverable: () => true,
    carFlags: new Uint32Array(20),
    carFuelKg: new Float32Array(20).fill(20),
    onIncident: null,
    retire: () => undefined,
    setDriver: () => undefined,
    snapshotSlots: 0,
    pits,
    carPitState: new Uint8Array(20),
    pitRequest: () => true,
    pitCancel: () => undefined,
    snapshotSave: () => undefined,
    snapshotHeld: () => false,
    snapshotRestore: () => false,
  };
  const base = createAmgGt3Sim(track, null);
  base.aiAutopilot = false;
  const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined);
  player.aiAutopilot = false;
  const defs = aiDriversFor(nAi);
  const v4Cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const field = new V4AiField(link, track, player, defs, new TrackEnvironment(track), v4Cars, 85, { info: () => undefined }, 11);
  field.startRace(false);
  const f = field as unknown as InternalField;
  f.phase = "racing";
  f.raceTimeS = 60;
  f.rollingFormation = false;
  f.rollingGreenAtS = 0;
  for (const c of f.cars) {
    c.startLaneM = null;
    c.launched = true;
    c.clock.startDistM = 0;
  }
  const me = f.cars.find((c) => c.isPlayer)!;
  const ais = f.cars.filter((c) => !c.isPlayer);
  return { field, f, link, player, base, me, ais, v4Cars };
}

// ============================================================================
// 1. TS AI: VSC deployed & ending — holds station behind slower/decelerating player & AI, aborts mid-pass
// ============================================================================
{
  const { f, me, ais } = makeTsRig(2);
  const [ai1, ai2] = ais;
  placeCar(ai2, STRAIGHT_S, L / 2, 20);

  // Player 16 m ahead at 24 m/s, 3.5 m off the AI line, braking hard (-1.2 g) to catch VSC delta;
  // AI1 is 16 m behind at 42 m/s with an active pass & commitSide already in progress when VSC deploys.
  const half = track.getSampleAtDistance(STRAIGHT_S + 16).width / 2;
  const line = lineAt(STRAIGHT_S + 16, me.sim);
  const offLat = Math.abs(line + 3.5) < half - 1.5 ? 3.5 : -3.5;
  placeCar(me, STRAIGHT_S, 16, 24, offLat);
  me.sim.telemetry.longitudinalG = -1.2;
  placeCar(ai1, STRAIGHT_S, 0, 42, 0);
  ai1.craft.passTargetId = me.id;
  ai1.craft.passSide = 1;
  ai1.craft.commitSide = 1;
  ai1.craft.commitUntilS = (STRAIGHT_S + 200) % L;

  f.vsc._phase = "deployed";
  f.updateYellows(1 / 60);
  f.planTraffic(1 / 60);

  const capDeployed = ai1.sim.aiSpeedCapMs ?? Infinity;
  check(
    "TS VSC deployed: aborts in-flight overtake (passTargetId & commitSide cleared) and brakes hard behind off-line decelerating player",
    ai1.craft.passTargetId === null && ai1.craft.commitSide === 0 && capDeployed < me.sim.vxMs - 4 && capDeployed > 0,
    `pass=${ai1.craft.passTargetId} commit=${ai1.craft.commitSide} cap=${capDeployed.toFixed(2)} playerV=${me.sim.vxMs.toFixed(2)}`
  );

  // Same check during VSC 'ending' phase (no overtaking remains active until green flag)
  ai1.craft.passTargetId = me.id;
  ai1.craft.commitSide = -1;
  f.vsc._phase = "ending";
  f.planTraffic(1 / 60);
  const capEnding = ai1.sim.aiSpeedCapMs ?? Infinity;
  check(
    "TS VSC ending: still holds station and suppresses overtaking until green flag",
    ai1.craft.passTargetId === null && ai1.craft.commitSide === 0 && capEnding < me.sim.vxMs - 4 && capEnding > 0,
    `pass=${ai1.craft.passTargetId} commit=${ai1.craft.commitSide} cap=${capEnding.toFixed(2)}`
  );

  // Green flag resumes normal racing (once AI has matched pace during VSC and VSC clears, off-line player does not cap AI)
  placeCar(ai1, STRAIGHT_S, 0, 24, 0);
  f.planTraffic(1 / 60); // clears backOffId once matched behind at >4 m gap
  f.vsc._phase = "none";
  placeCar(ai1, STRAIGHT_S, 0, 42, 0);
  f.planTraffic(1 / 60);
  const capGreen = ai1.sim.aiSpeedCapMs ?? Infinity;
  check(
    "TS Green flag: releases VSC cap and resumes racing",
    capGreen > 40,
    `capGreen=${capGreen.toFixed(2)}`
  );
}

// ============================================================================
// 2. TS AI: Healthy human player recovering negative VSC delta is NOT falsely marked slowFlag
// ============================================================================
{
  const { f, me, ais } = makeTsRig(1);
  const [ai1] = ais;
  f.vsc._phase = "deployed";
  f.vsc.deltaS = -0.35; // Human player slightly negative on VSC delta and lifting to recover
  const own = f.ownSpeedMs(me, true);
  const vscPace = Math.min(60, own * VSC_PACE_SHARE);
  // Lifting to 55% of VSC pace (below 0.70 * vscPace, but well above hazard speed) for 4.5 s
  const liftSpeed = 0.55 * vscPace;
  const half = track.getSampleAtDistance(STRAIGHT_S + 25).width / 2;
  const line = lineAt(STRAIGHT_S + 25, me.sim);
  const offLat = Math.abs(line + 3.5) < half - 1.5 ? 3.5 : -3.5;

  for (let i = 0; i < 60 * 4.5; i++) {
    placeCar(me, STRAIGHT_S, 25, liftSpeed, offLat);
    placeCar(ai1, STRAIGHT_S, 0, liftSpeed + 10, 0);
    f.updateYellows(1 / 60);
    f.updateSlowCars(1 / 60);
  }
  f.planTraffic(1 / 60);
  const cap = ai1.sim.aiSpeedCapMs ?? Infinity;
  check(
    "TS VSC: healthy human player lifting to recover negative delta is NOT flagged slowFlag and AI holds behind",
    !me.slowFlag && cap < liftSpeed + 4,
    `slowFlag=${me.slowFlag} slowS=${me.slowS.toFixed(2)} cap=${cap.toFixed(2)} liftSpeed=${liftSpeed.toFixed(2)}`
  );
}

// ============================================================================
// 3. TS AI: Live multi-second physics run — AI never overtakes a slower VSC-compliant player off-line
// ============================================================================
{
  const { field, f, player, me, ais } = makeTsRig(1);
  const [ai1] = ais;
  const half = track.getSampleAtDistance(STRAIGHT_S + 22).width / 2;
  const line = lineAt(STRAIGHT_S + 22, me.sim);
  const offLat = Math.abs(line + 3.5) < half - 1.5 ? 3.5 : -3.5;

  placeCar(me, STRAIGHT_S, 22, 26, offLat);
  placeCar(ai1, STRAIGHT_S, 0, 44, 0);
  f.vsc._phase = "deployed";
  f.vsc.deltaS = 0.4;

  let minGapM = Infinity;
  let overtook = false;
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 5; i++) {
    // Player cruises smoothly at 24 m/s (braking gently from 26 -> 24 m/s) off the AI's racing line
    const targetV = Math.max(24, 26 - i * dt * 1.5);
    const nextS = (me.sim.sMeters + targetV * dt) % L;
    const nLine = lineAt(nextS, me.sim);
    const nHalf = track.getSampleAtDistance(nextS).width / 2;
    const nLat = Math.abs(nLine + offLat) < nHalf - 1.5 ? nLine + offLat : nLine - offLat;
    player.teleportToDistance(nextS, targetV, nLat);
    me.clock.distM += targetV * dt;
    field.update(dt);
    // Keep VSC active across the full 5 s test
    f.vsc._phase = "deployed";
    const gapM = me.distM - ai1.distM;
    minGapM = Math.min(minGapM, gapM);
    if (ai1.distM > me.distM) overtook = true;
  }
  check(
    "TS VSC live physics (5 s): approaching AI brakes and stays behind slower off-line player without overtaking",
    !overtook && minGapM > 2,
    `overtook=${overtook} minGapM=${minGapM.toFixed(2)}`
  );
}

// ============================================================================
// 4. TS AI: Still passes stopped/hazard, off-track, pitting, and retired cars under VSC
// ============================================================================
{
  const checkPassAllowed = (label: string, setup: (other: InternalCar) => void) => {
    const { f, me, ais } = makeTsRig(1);
    const [ai1] = ais;
    const half = track.getSampleAtDistance(STRAIGHT_S + 28).width / 2;
    const line = lineAt(STRAIGHT_S + 28, me.sim);
    const offLat = Math.abs(line + 3.5) < half - 1.5 ? 3.5 : -3.5;
    placeCar(me, STRAIGHT_S, 28, 20, offLat);
    placeCar(ai1, STRAIGHT_S, 0, 32, 0);
    setup(me);
    f.vsc._phase = "deployed";
    f.updateYellows(1 / 60);
    f.planTraffic(1 / 60);
    const cap = ai1.sim.aiSpeedCapMs ?? Infinity;
    check(
      `TS VSC exception (${label}): AI is not held behind and can pass`,
      cap > 28,
      `cap=${cap.toFixed(2)} m/s`
    );
  };

  checkPassAllowed("stopped hazard", (other) => {
    placeCar(other, STRAIGHT_S, 28, 0, 3.5);
  });
  checkPassAllowed("spun / off-track", (other) => {
    const sample = track.getSampleAtDistance(STRAIGHT_S + 28);
    const farOff = sample.width / 2 + 2.5;
    other.sim.teleportToDistance(STRAIGHT_S + 28, 18, farOff);
    other.clock.distM = 4028;
  });
  checkPassAllowed("pitting", (other) => {
    other.sim.telemetry.pitLane = { laneM: 10, offsetM: 0, inLimitZone: true };
  });
  checkPassAllowed("retired", (other) => {
    other.retired = true;
  });
}

// ============================================================================
// 5. TS AI: Room AI external VSC sync (`setRoomVsc`)
// ============================================================================
{
  const { field, f, me, ais } = makeTsRig(1);
  const [ai1] = ais;
  const half = track.getSampleAtDistance(STRAIGHT_S + 25).width / 2;
  const line = lineAt(STRAIGHT_S + 25, me.sim);
  const offLat = Math.abs(line + 3.5) < half - 1.5 ? 3.5 : -3.5;
  placeCar(me, STRAIGHT_S, 25, 20, offLat);
  placeCar(ai1, STRAIGHT_S, 0, 34, 0);

  field.setRoomVsc(true);
  f.planTraffic(1 / 60);
  const capVsc = ai1.sim.aiSpeedCapMs ?? Infinity;

  field.setRoomVsc(false);
  f.planTraffic(1 / 60);
  const capGreen = ai1.sim.aiSpeedCapMs ?? Infinity;

  check(
    "TS Room AI VSC sync: holds station under setRoomVsc(true) and releases on setRoomVsc(false)",
    capVsc < 24 && capGreen > 34,
    `capVsc=${capVsc.toFixed(2)} capGreen=${capGreen.toFixed(2)}`
  );
}

// ============================================================================
// 6. V4 Field AI (`V4AiField` -> `V4FieldCar` -> `V4FieldPort.capMs` / `biasM`)
// ============================================================================
{
  // 6a. VSC pace cap in slow corner (< 100 km/h): V4 ignores aiPaceScale so FieldCommand.cap_ms must drop below VSC_MIN_SPEED_MS
  const { f, link, me, ais } = makeV4Rig(2);
  const [ai1, ai2] = ais;
  placeCar(me, SLOW_CORNER_S, L / 2, 20);
  placeCar(ai2, SLOW_CORNER_S, L / 2 + 40, 20);
  placeCar(ai1, SLOW_CORNER_S, 0, 18, 0);
  const ownSlow = f.ownSpeedMs(ai1);

  f.vsc._phase = "deployed";
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const slowCornerCap = link.capMs[ai1.ai!.slot!];
  const expectedSlowCap = Math.min(vscReferenceSpeedMs(ownSlow * 3.6), Math.max(6, ownSlow * VSC_PACE_SHARE));
  check(
    "V4 VSC slow corner: FieldCommand cap_ms enforces 65% VSC pace even below VSC_MIN_SPEED_MS (and stays > 0)",
    slowCornerCap > 0 && Math.abs(slowCornerCap - expectedSlowCap) < 0.05 && (ownSlow * VSC_PACE_SHARE < VSC_MIN_SPEED_MS ? slowCornerCap < VSC_MIN_SPEED_MS : true),
    `own=${ownSlow.toFixed(2)} cap=${slowCornerCap.toFixed(2)} expected=${expectedSlowCap.toFixed(2)}`
  );

  // 6b. V4 VSC behind slower VSC-compliant player (deployed & ending) + behind another AI
  const half = track.getSampleAtDistance(STRAIGHT_S + 20).width / 2;
  const line = lineAt(STRAIGHT_S + 20, me.sim);
  // 4.2 m off line is outside V4's in-path band (CAR_WID_M + 0.35 + playerMargin*0.5 + v4LateralSlackM = 3.6 m)
  const offLat = Math.abs(line + 4.2) < half - 1.2 ? 4.2 : -4.2;
  placeCar(me, STRAIGHT_S, 20, 22, offLat);
  me.sim.telemetry.longitudinalG = -1.0;
  placeCar(ai1, STRAIGHT_S, 0, 36, 0);
  ai1.craft.passTargetId = me.id;
  ai1.craft.commitSide = 1;

  f.vsc._phase = "deployed";
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const capBehindPlayer = link.capMs[ai1.ai!.slot!];
  check(
    "V4 VSC deployed: caps FieldCommand cap_ms behind slower off-line player (strictly > 0) and aborts overtake",
    capBehindPlayer > 0 && capBehindPlayer < me.sim.vxMs && ai1.craft.passTargetId === null && ai1.craft.commitSide === 0,
    `cap=${capBehindPlayer.toFixed(2)} playerV=${me.sim.vxMs.toFixed(2)}`
  );

  // Behind a slow non-hazard car in a slow corner (where stationOn.vxMs + trimMs < 0): must NOT send cap_ms = 0
  const slowHalf = track.getSampleAtDistance(SLOW_CORNER_S + 6).width / 2;
  const slowLine = lineAt(SLOW_CORNER_S + 6, me.sim);
  const slowOffLat = Math.abs(slowLine + 4.2) < slowHalf - 1.2 ? 4.2 : -4.2;
  placeCar(me, SLOW_CORNER_S, 6, 10, slowOffLat);
  me.sim.telemetry.longitudinalG = -1.5;
  placeCar(ai1, SLOW_CORNER_S, 0, 30, 0);
  f.vsc._phase = "ending";
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const capVerySlow = link.capMs[ai1.ai!.slot!];
  check(
    "V4 VSC ending close behind braking car in slow corner: cap_ms stays strictly positive (> 0), preserving cap_ms = 0 hold semantics",
    capVerySlow >= 0.99 && capVerySlow < 10,
    `cap=${capVerySlow.toFixed(3)}`
  );

  // Behind another slower V4 AI car under VSC
  placeCar(me, STRAIGHT_S, L / 2, 20);
  placeCar(ai2, STRAIGHT_S, 18, 21, offLat);
  placeCar(ai1, STRAIGHT_S, 0, 34, 0);
  f.vsc._phase = "deployed";
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const capBehindAi = link.capMs[ai1.ai!.slot!];
  check(
    "V4 VSC deployed: holds station behind another slower AI car off-line",
    capBehindAi > 0 && capBehindAi < ai2.sim.vxMs + 1,
    `cap=${capBehindAi.toFixed(2)} ai2V=${ai2.sim.vxMs.toFixed(2)}`
  );

  // 6c. V4 VSC exceptions: passes stopped, off-track, pitting, and retired cars
  const checkV4Exception = (label: string, setup: (other: InternalCar) => void) => {
    const r = makeV4Rig(1);
    const [a] = r.ais;
    const h = track.getSampleAtDistance(STRAIGHT_S + 28).width / 2;
    const ln = lineAt(STRAIGHT_S + 28, r.me.sim);
    const lat = Math.abs(ln + 3.5) < h - 1.5 ? 3.5 : -3.5;
    placeCar(r.me, STRAIGHT_S, 28, 20, lat);
    placeCar(a, STRAIGHT_S, 0, 32, 0);
    setup(r.me);
    r.f.vsc._phase = "deployed";
    r.f.updateYellows(1 / 60);
    r.f.planTraffic(1 / 60);
    a.ai!.step(1 / 60, {});
    const cap = r.link.capMs[a.ai!.slot!];
    check(
      `V4 VSC exception (${label}): AI cap_ms stays at VSC pace (not held behind car)`,
      cap > 28,
      `cap=${cap.toFixed(2)} m/s`
    );
  };

  checkV4Exception("stopped hazard", (other) => {
    placeCar(other, STRAIGHT_S, 28, 0, 3.5);
  });
  checkV4Exception("off-track", (other) => {
    const sample = track.getSampleAtDistance(STRAIGHT_S + 28);
    other.sim.teleportToDistance(STRAIGHT_S + 28, 18, sample.width / 2 + 2.5);
    other.clock.distM = 4028;
  });
  checkV4Exception("pitting", (other) => {
    other.sim.telemetry.pitLane = { laneM: 10, offsetM: 0, inLimitZone: true };
  });
  checkV4Exception("retired", (other) => {
    other.retired = true;
  });

  // 6d. V4 Pit exit hold (cap_ms === 0) is NOT broken under VSC
  {
    const r = makeV4Rig(1, "sent");
    const lane = track.pitLane!;
    const [a] = r.ais;
    const slot = a.ai!.slot!;
    // Place AI exiting the pit lane right at limitEndM while player is approaching the pit exit on track
    const exitS = lane.rejoinTrackS;
    const exitPt = lane.pointAt(lane.limitEndM);
    a.ai!.teleportToDistance(exitS, 15, 0);
    a.ai!.worldPosition.set(exitPt.x, 0, exitPt.z);
    // Put player right behind pit exit at racing/VSC speed so pitExitClear returns false
    placeCar(r.me, exitS, -25, 30, 0);
    a.pitRun = { phase: "out", order: { compound: "hard", repairS: 0 }, serviceTotalS: 3, serviceLeftS: 0, boxed: true, holdS: 0 };
    r.link.carPitState[slot] = 4;
    r.f.vsc._phase = "deployed";
    (r.field as unknown as { stepPit(car: unknown, dt: number): void }).stepPit(a, 1 / 60);
    check(
      "V4 VSC pit exit: cap_ms = 0 hold semantics preserved when pit exit is not clear",
      r.link.capMs[slot] === 0,
      `capMs=${r.link.capMs[slot]}`
    );
  }

  // 6e. V4 Green flag resumption: cap_ms returns to Infinity (uncapped -> NaN in FieldCommand)
  placeCar(ai2, STRAIGHT_S, L / 2, 20);
  placeCar(me, STRAIGHT_S, 20, 22, offLat);
  me.sim.telemetry.longitudinalG = 0;
  placeCar(ai1, STRAIGHT_S, 0, 22, 0);
  f.planTraffic(1 / 60); // clears backOffId before green
  f.vsc._phase = "none";
  placeCar(me, STRAIGHT_S, L / 2 + 40, 22, 0);
  placeCar(ai1, STRAIGHT_S, 0, 36, 0);
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const capGreenV4 = link.capMs[ai1.ai!.slot!];
  check(
    "V4 Green flag: FieldCommand cap_ms returns to uncapped (Infinity)",
    capGreenV4 === Infinity,
    `cap=${capGreenV4}`
  );
}

// ============================================================================
// 7. TS AI: VSC give-back — player owes position while holding the racing line
// ============================================================================
{
  // 7a. Control: player does NOT owe a position and holds normal VSC pace on the racing line -> AI stays behind
  const { f, me, ais } = makeTsRig(2);
  const [ai1, ai2] = ais;
  const vscPace = Math.min(60, f.ownSpeedMs(ai1) * VSC_PACE_SHARE);
  placeCar(me, STRAIGHT_S, 20, vscPace, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  placeCar(ai2, STRAIGHT_S, -18, vscPace, 0);
  f.vsc._phase = "deployed";
  f.updateYellows(1 / 60);
  f.planTraffic(1 / 60);
  check(
    "TS VSC control (no place owed): AI stays behind player on racing line without initiating pass",
    !f.yellowPasses.owes(ai1.code) && ai1.craft.passTargetId === null && Math.abs(ai1.biasTargetM) < 0.01,
    `owes=${f.yellowPasses.owes(ai1.code)} pass=${ai1.craft.passTargetId} biasTarget=${ai1.biasTargetM.toFixed(2)}`
  );

  // 7b. Player DOES owe ai1 a position back, stays right on the racing line and lifts slightly:
  //     ai1 commits lateral pass off-line while ai2 (not owed) stays behind ai1
  triggerOwedOrder(f, me, ai1);
  placeCar(me, STRAIGHT_S, 18, vscPace - 2, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  placeCar(ai2, STRAIGHT_S, -16, vscPace, 0);
  f.planTraffic(1 / 60);
  check(
    "TS VSC give-back: owed AI commits off-line pass on player holding racing line while non-owed AI stays behind",
    f.yellowPasses.owes(ai1.code) &&
      ai1.craft.passTargetId === me.id &&
      Math.abs(ai1.biasTargetM) > 2.4 &&
      ai2.craft.passTargetId === null,
    `owes=${f.yellowPasses.owes(ai1.code)} pass1=${ai1.craft.passTargetId} biasTarget1=${ai1.biasTargetM.toFixed(2)} pass2=${ai2.craft.passTargetId}`
  );

  // 7c. Once owed state clears while still behind, normal VSC no-overtaking resumes immediately
  for (let i = 0; i < 60; i++) {
    f.yellowPasses.update(1 / 60, 4000, [{ code: ai1.code, distM: 4005, exempt: false, gone: false }], 2, true);
  }
  placeCar(me, STRAIGHT_S, 18, vscPace - 2, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  f.planTraffic(1 / 60);
  check(
    "TS VSC give-back cleared: normal VSC no-overtaking resumes immediately once place is no longer owed",
    !f.yellowPasses.owes(ai1.code) && ai1.craft.passTargetId === null && ai1.craft.commitSide === 0,
    `owes=${f.yellowPasses.owes(ai1.code)} pass=${ai1.craft.passTargetId} commit=${ai1.craft.commitSide}`
  );
}

// ============================================================================
// 8. TS AI: Live multi-second VSC give-back — player holds racing line & lifts slightly, owed AI pulls out and retakes
// ============================================================================
{
  const { field, f, player, me, ais } = makeTsRig(1);
  const [ai1] = ais;
  const vscPace = Math.min(60, f.ownSpeedMs(ai1) * VSC_PACE_SHARE);
  const yieldSpeed = vscPace - 3.5;

  placeCar(me, STRAIGHT_S, 18, yieldSpeed, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  f.vsc._phase = "deployed";
  f.vsc.deltaS = 0.2;
  triggerOwedOrder(f, me, ai1);

  let maxLatFromLine = 0;
  let passedPlayer = false;
  let orderCleared = false;
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 12; i++) {
    const nextS = (me.sim.sMeters + yieldSpeed * dt) % L;
    player.teleportToDistance(nextS, yieldSpeed, lineAt(nextS, me.sim));
    field.update(dt);
    f.vsc._phase = "deployed";
    const latFromLine = Math.abs(ai1.sim.lateralOffsetM - lineAt(ai1.sim.sMeters, ai1.sim));
    maxLatFromLine = Math.max(maxLatFromLine, latFromLine);
    if (ai1.distM > me.distM + 2) passedPlayer = true;
    if (passedPlayer && !f.yellowPasses.owes(ai1.code)) {
      orderCleared = true;
      break;
    }
  }
  check(
    "TS VSC give-back live physics: owed AI pulls off-line, overtakes player on racing line, and clears give-back order",
    passedPlayer && orderCleared && maxLatFromLine > 2.2,
    `passed=${passedPlayer} orderCleared=${orderCleared} maxLatFromLine=${maxLatFromLine.toFixed(2)} aiDist=${ai1.distM.toFixed(1)} meDist=${me.distM.toFixed(1)}`
  );
}

// ============================================================================
// 9. TS AI: Player owing a place back who slows below 70% VSC pace is NOT suppressed in slowedNow
// ============================================================================
{
  const { f, me, ais } = makeTsRig(1);
  const [ai1] = ais;
  f.vsc._phase = "deployed";
  f.vsc.deltaS = 0.0;
  triggerOwedOrder(f, me, ai1);
  const own = f.ownSpeedMs(me, true);
  const vscPace = Math.min(60, own * VSC_PACE_SHARE);
  const liftSpeed = 0.55 * vscPace;

  for (let i = 0; i < 60 * 4.5; i++) {
    placeCar(me, STRAIGHT_S, 25, liftSpeed, 0);
    placeCar(ai1, STRAIGHT_S, 0, liftSpeed + 10, 0);
    f.updateYellows(1 / 60);
    f.updateSlowCars(1 / 60);
  }
  check(
    "TS VSC give-back slowedNow: player owing a place back who slows well below VSC pace is not suppressed from slowFlag",
    me.slowFlag,
    `slowFlag=${me.slowFlag} slowS=${me.slowS.toFixed(2)}`
  );
}

// ============================================================================
// 10. V4 Field AI: VSC give-back — FieldCommand lifts player-follow cap & commands off-line bias away from player
// ============================================================================
{
  const { f, link, me, ais } = makeV4Rig(1);
  const [ai1] = ais;
  const slot = ai1.ai!.slot!;
  const vscPace = Math.min(60, f.ownSpeedMs(ai1) * VSC_PACE_SHARE);

  // 10a. No place owed: holds behind player on racing line with zero lateral offset
  placeCar(me, STRAIGHT_S, 18, vscPace - 3, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  f.vsc._phase = "deployed";
  f.planTraffic(1 / 60);
  ai1.ai!.step(1 / 60, {});
  const capNoOwe = link.capMs[slot];
  const biasNoOwe = link.biasM[slot];
  check(
    "V4 VSC control (no place owed): FieldCommand holds behind player on racing line with ~0 lateral bias",
    capNoOwe < vscPace - 0.5 && Math.abs(biasNoOwe) < 0.01 && ai1.craft.passTargetId === null,
    `cap=${capNoOwe.toFixed(2)} bias=${biasNoOwe.toFixed(2)} pass=${ai1.craft.passTargetId}`
  );

  // 10b. Place IS owed: FieldCommand ramps clear off-line bias away from player and lifts player-follow cap once clear
  triggerOwedOrder(f, me, ai1);
  const dt = 1 / 60;
  let lastCap = 0;
  let lastBias = 0;
  for (let i = 0; i < 60 * 1.5; i++) {
    const aiLat = lineAt(STRAIGHT_S, ai1.sim) + lastBias;
    placeCar(me, STRAIGHT_S, 18, vscPace - 2, 0);
    ai1.ai!.teleportToDistance(STRAIGHT_S, vscPace, aiLat);
    ai1.clock.distM = 4000;
    f.planTraffic(dt);
    ai1.ai!.step(dt, {});
    lastCap = link.capMs[slot];
    lastBias = link.biasM[slot];
  }
  check(
    "V4 VSC give-back: FieldCommand commands clear off-line bias away from player and lifts player-follow cap to VSC pace",
    ai1.craft.passTargetId === me.id && Math.abs(lastBias) > 2.8 && lastCap >= vscPace - 0.5,
    `pass=${ai1.craft.passTargetId} bias=${lastBias.toFixed(2)} cap=${lastCap.toFixed(2)} vscPace=${vscPace.toFixed(2)}`
  );

  // 10c. Once place is returned (owes becomes false), VSC hold resumes immediately
  for (let i = 0; i < 60; i++) {
    f.yellowPasses.update(dt, 4000, [{ code: ai1.code, distM: 4005, exempt: false, gone: false }], 2, true);
  }
  placeCar(me, STRAIGHT_S, 18, vscPace - 3, 0);
  placeCar(ai1, STRAIGHT_S, 0, vscPace, 0);
  f.planTraffic(dt);
  ai1.ai!.step(dt, {});
  check(
    "V4 VSC give-back cleared: resumes normal VSC hold behind player immediately",
    !f.yellowPasses.owes(ai1.code) && ai1.craft.passTargetId === null && link.capMs[slot] < vscPace - 0.5,
    `owes=${f.yellowPasses.owes(ai1.code)} pass=${ai1.craft.passTargetId} cap=${link.capMs[slot].toFixed(2)}`
  );
}

console.log(failed ? `\n${failed} FAILED (${passed} passed)` : `\nALL PASS (${passed}/${passed})`);
process.exit(failed ? 1 : 0);
