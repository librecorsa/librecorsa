/**
 * Race control judges the player's car where V4 has it. Under V4 the session's own car is a second copy of the drive,
 * soon somewhere else on the lap, and a V4 AI field reads the player through a stand-in that follows V4's car.
 *
 *  1. The yellow lockout in a V4 AI race: what the page tells V4 (`aidsLocked`) is the yellow zone V4's car is in, never
 *     the one the session's car is in
 *  2. The flap and Overtake notices the HUD shows (`f12026.drsDetection`, `straightModeAhead`, `overtakeDetection`): told
 *     as V4's car passes each point, never as the session's car does
 *  3. An online race closes the aids as an AI race does: a neutralised race under open-wheel rules, and DRS through a
 *     wet track and the two laps after it
 *
 * (skipped without RISE Motordrome's data)
 *
 *   npx tsx scripts/verify/verify-v4-race-position.ts
 */
import { existsSync, readFileSync } from "node:fs";
import "three/webgpu";
import { latestAeroEvent } from "../../src/components/hud/aero-label";
import { SabHudRuntime } from "../../src/components/hud/sab-hud-source";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { roomLocksAidsInYellow } from "../../src/lib/sim/race-rules";
import { MultiplayerRace } from "../../src/lib/sim/race-session";
import { judgeAeroNotices } from "../../src/lib/sim/overtaking-rules";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { HudFrame, HudFrameView } from "../../src/lib/sim/transport/abi";
import { V4AiField, type V4FieldLinkLike } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "../../src/lib/sim/v4-field-car";
import { DEFAULT_TRACK_FILE, DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import type { RaceStartInfo } from "../../src/lib/net/wire";
import type { AeroNotices } from "@/types/f1";
import { newV4SessionState, raceControlJson } from "../../src/lib/v4-session-inputs";
import { V4VisualBridge, type V4PoseLike, type V4VisualBase } from "../../src/lib/v4-visual-bridge";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  [${detail}]` : ""}`);
  if (!ok) failures++;
}

/** A link with no V4 behind it: the cars stand where the field puts them */
const noLink = () =>
  ({
    pose: () => null,
    leadS: 0,
    place: () => undefined,
    capMs: new Float64Array(20).fill(NaN),
    biasM: new Float64Array(20).fill(NaN),
    frame: () => undefined,
    dispose: () => undefined,
    setHold: () => undefined,
    startRaceClock: () => undefined,
    recoverable: () => false,
    carFlags: new Uint32Array(20),
    carFuelKg: new Float32Array(20).fill(20),
    onIncident: null,
    retire: () => undefined,
    setDriver: () => undefined,
    snapshotSlots: 0,
    pits: "lacking",
    carPitState: new Uint8Array(20),
    pitRequest: () => true,
    pitCancel: () => undefined,
    setCarFuel: () => undefined,
    snapshotSave: () => undefined,
    snapshotHeld: () => false,
    snapshotRestore: () => true,
    prepareSnapshots: () => undefined,
  }) as unknown as V4FieldPort & V4FieldLinkLike;

// ---- 1. the yellow lockout

/** The field's yellow zones and race phase, which only its own update writes */
interface FieldInside {
  phase: string;
  yellowS: number[];
  yellowDouble: boolean[];
  yellowCar: unknown[];
}

function lockoutChecks(): void {
  const track = getActiveTrackData(1200);
  const link = noLink();
  const own = createVehicleSim("lc26", track, null) as unknown as F12026CarSim;
  const standIn = V4FieldPlayerCar.ofPlayer(own, link, own, () => undefined);
  const field = new V4AiField(link, track, standIn, aiDriversFor(1), new TrackEnvironment(track), [V4FieldCar.of(own, 1, link)], 80, { info: () => undefined });
  field.startRace(true);
  const inside = field as unknown as FieldInside;
  for (let i = 0; i < 60 * 30 && inside.phase !== "racing"; i++) field.update(1 / 60);
  check("1. the race is on", inside.phase === "racing", inside.phase);
  // Race control as drive-session.ts wires it onto the session's car
  own.raceControl = {
    get racing() {
      return field.raceRulesActive;
    },
    earnedAtDetection: () => field.detectionEarnedFor(own),
    get aidsLocked() {
      return field.aidsLockedFor(own);
    },
  };
  const lap = track.totalLengthM;
  const yellowAt = lap * 0.5;
  const clearOf = lap * 0.2;
  // One yellow zone, another car's
  inside.yellowS.splice(0, inside.yellowS.length, yellowAt);
  inside.yellowDouble.splice(0, inside.yellowDouble.length, false);
  inside.yellowCar.splice(0, inside.yellowCar.length, {});
  check("1. the zone is where the test has it", field.yellowLevelAt(yellowAt - 30) === 1 && field.yellowLevelAt(clearOf) === 0);
  const session = newV4SessionState();
  /** V4's car at `v4S` (the field's stand-in), the session's car at `ownS`, and what the page tells V4 */
  const told = (v4S: number, ownS: number): boolean => {
    standIn.teleportToDistance(v4S, 50);
    own.teleportToDistance(ownS, 50);
    own.v4SessionState(session);
    return session.aidsLocked;
  };
  check("1. V4's car in the yellow, the session's car clear: V4 is told the aids are locked", told(yellowAt - 30, clearOf));
  check("1. V4's car clear, the session's car in the yellow: V4 is told they are free", !told(clearOf, yellowAt - 30));
  told(clearOf, clearOf);
  check("1. in a race V4 is told the field's verdict for a detection point", session.detectionOk === field.detectionEarnedFor(own), String(session.detectionOk));
  own.raceControl = null;
  own.v4SessionState(session);
  check("1. outside one, none, sent as null so V4 drops the last", session.detectionOk === null && raceControlJson(session) === JSON.stringify({ aidsLocked: false, autoOvertake: true, detectionOk: null }), raceControlJson(session));
}

// ---- 2. the notices

/** The session's car under V4's, the drawn car over it and the HUD reading both, as the page wires them */
function underV4(vehicle: "lc26" | "lc25", track: ReturnType<typeof getActiveTrackData>) {
  const own = createVehicleSim(vehicle, track, null) as unknown as F12026CarSim;
  // (the car's era, as drive-session.ts sets it)
  own.setOvertakingRules(vehicle === "lc25" ? "drs-rear" : "straight-mode-2026");
  const verdict = { earned: true };
  own.raceControl = { racing: true, aidsLocked: false, earnedAtDetection: () => verdict.earned };
  own.teleportToDistance(0, 50);
  own.step(1 / 60, {});
  const image = new ArrayBuffer(HudFrame.size);
  const frame = new HudFrameView(image, 0);
  const hud = new SabHudRuntime(image, { ...own.telemetry }, { scheduler: null, clock: () => 0 });
  const bridge = new V4VisualBridge();
  const pose = {
    speedKmh: 216, rpm: 9000, gear: 6, throttle: 1, brake: 0, steerAngle: 0, activeAeroMode: 0,
    brakeDiscTempC: new Float32Array(4), wheelSpinRad: new Float32Array(4), wheelHubY: new Float32Array(4), surfaceCodes: new Uint8Array(4),
    wheelSlipNorm: new Float32Array(4), vel: new Float32Array(3),
  } as unknown as V4PoseLike;
  hud.setSessionSource(() => own.telemetry, () => bridge.telemetry ?? own.telemetry);
  let tick = 0;
  /** One drawn frame with V4's car at lap fraction `at`; what the HUD would announce */
  const frameAt = (at: number) => {
    tick++;
    frame.set(HudFrame.f.tick_seq, tick);
    frame.set(HudFrame.f.sim_time_s, tick / 60);
    hud.poll();
    bridge.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { telemetry: own.telemetry, tyreVisuals: undefined, maxSteerAngleRad: 0.4 } as unknown as V4VisualBase, null, 1 / 60, null, hud.raw);
    bridge.noticeAt(at, own);
    frame.set(HudFrame.f.tick_seq, ++tick);
    hud.poll();
    return latestAeroEvent(hud.getSnapshot());
  };
  /** Where this car's notices of one channel are, as lap fractions (found by driving round its own judge) */
  const pointsOf = (key: "drsDetection" | "straightModeAhead" | "overtakeDetection"): number[] => {
    const out: AeroNotices = { drsDetection: null, straightModeAhead: null, overtakeDetection: null };
    const found: number[] = [];
    for (let i = 1; i <= 2000; i++) {
      out[key] = null;
      judgeAeroNotices(own.aeroNoticePoints(), (i - 1) / 2000, (i % 2000) / 2000, i, own.raceControl, out);
      if (out[key]) found.push(i / 2000);
    }
    return found;
  };
  return { own, verdict, bridge, frameAt, pointsOf };
}

function noticeChecks(): void {
  const track = getActiveTrackData(1200);
  const before = (at: number) => (at - 0.01 + 1) % 1;
  const after = (at: number) => (at + 0.005) % 1;

  const c26 = underV4("lc26", track);
  const line = c26.pointsOf("overtakeDetection")[0];
  const ahead = c26.pointsOf("straightModeAhead");
  check("2. LC26: an Overtake detection line and straights to be told of", line !== undefined && ahead.length > 0, `${line} / ${ahead.length}`);
  if (line === undefined || !ahead.length) return;
  // What the session's car writes as its own drive passes a point: not the drawn car's
  c26.own.telemetry.f12026!.overtakeDetection = { earned: false, atMs: 1e9 };
  c26.own.telemetry.f12026!.straightModeAhead = { atMs: 1e9 };
  check("2. the session's car told and judged, V4's car nowhere near: the HUD says nothing", c26.frameAt(before(line)) === null);
  const judged = c26.frameAt(after(line));
  check("2. V4's car over the line: its verdict, at V4's time", judged?.kind === "overtake" && judged.earned === true && judged.atMs < 1e6, JSON.stringify(judged));
  c26.bridge.resetWallContact();
  check("2. V4's car put down again: the notices start over", c26.frameAt(before(ahead[0])) === null);
  const told = c26.frameAt(after(ahead[0]));
  check("2. V4's car at a notice point: told of the straight", told?.kind === "straight", JSON.stringify(told));

  const c25 = underV4("lc25", track);
  const detection = c25.pointsOf("drsDetection")[0];
  check("2. LC25: a DRS detection point", detection !== undefined);
  if (detection === undefined) return;
  c25.verdict.earned = false;
  c25.own.telemetry.f12026!.drsDetection = { zone: "shadow", eligible: true, atMs: 1e9 };
  c25.frameAt(before(detection));
  const drs = c25.frameAt(after(detection));
  check("2. V4's car over a DRS detection point: race control's verdict for it", drs?.kind === "detection" && drs.eligible === false && drs.zone !== "shadow", JSON.stringify(drs));
}

// ---- 3. an online race: the same rules

function onlineChecks(): void {
  const L = 4000;
  const start: RaceStartInfo = {
    id: "rules", lightsStartHostMs: 10_000, holdMs: 1000, laps: 6, collisions: "protected", carClass: "f1",
    trackId: "flat", grid: ["me", "p1"], startType: "standing", manualStart: false,
  };
  const roster = [
    { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
    { peerId: "p1", name: "Other", code: "OTH", color: "#ff0000" },
  ];
  const mp = new MultiplayerRace(start, L, "me", roster[0], roster);
  const endurance = new MultiplayerRace({ ...start, rules: { preset: "endurance_sprint", trackLimits: "auto" } }, L, "me", roster[0], roster);
  mp.frame(20_000);
  endurance.frame(20_000);
  const locked = (rules: "drs-rear" | "straight-mode-2026") => mp.aidsLockedFor(rules);
  check("3. green: the aids are free", mp.raceRulesActive && !locked("straight-mode-2026") && !locked("drs-rear"));
  mp.setRaceFlag({ id: "rules", kind: "vsc", n: 1, atS: 0 });
  endurance.setRaceFlag({ id: "rules", kind: "vsc", n: 1, atS: 0 });
  check("3. a virtual safety car closes them under open-wheel rules, not under others", locked("straight-mode-2026") && !endurance.aidsLockedFor("straight-mode-2026"));
  mp.setRaceFlag(null);
  check("3. the flag gone: free", !locked("straight-mode-2026"));
  mp.aidsTick("drs-rear", false);
  check("3. a wet track: DRS locked and not earned; Straight Mode not this rule's", locked("drs-rear") && !mp.detectionEarnedFor({ overtakingRules: "drs-rear" }) && !locked("straight-mode-2026"));
  mp.aidsTick("drs-rear", true);
  check("3. drying: still locked until the leader has done two more laps", locked("drs-rear"));
  mp.lapClock.distM = 2 * L + 10;
  mp.aidsTick("drs-rear", true);
  check("3. ... then free again", !locked("drs-rear"));
  check("3. a room's rules lock in a yellow as an AI race's would", roomLocksAidsInYellow("f1", undefined) && roomLocksAidsInYellow("f1", "classic") && !roomLocksAidsInYellow("f1", "endurance_sprint"));
}

function main(): void {
  console.log("Race control and V4's car");
  if (!existsSync(DEFAULT_TRACK_FILE)) {
    console.log(`  SKIP  needs ${DEFAULT_TRACK_FILE} (npm run fetch-dev-content)`);
    return;
  }
  setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(DEFAULT_TRACK_FILE, "utf8")) as RawTrackJson);
  lockoutChecks();
  noticeChecks();
  onlineChecks();
  console.log(failures === 0 ? "All checks passed" : `${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
