/**
 * Race control judges the player's car where V4 has it. Under V4 the session's own car is a second copy of the drive,
 * soon somewhere else on the lap, and a V4 AI field reads the player through a stand-in that follows V4's car.
 *
 *  1. The yellow lockout in a V4 AI race: what the page tells V4 (`aidsLocked`) is the yellow zone V4's car is in, never
 *     the one the session's car is in
 *
 * (skipped without RISE Motordrome's data)
 *
 *   npx tsx scripts/verify/verify-v4-race-position.ts
 */
import { existsSync, readFileSync } from "node:fs";
import "three/webgpu";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { V4AiField, type V4FieldLinkLike } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "../../src/lib/sim/v4-field-car";
import { DEFAULT_TRACK_FILE, DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { newV4SessionState } from "../../src/lib/v4-session-inputs";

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
}

function main(): void {
  console.log("Race control and V4's car");
  if (!existsSync(DEFAULT_TRACK_FILE)) {
    console.log(`  SKIP  needs ${DEFAULT_TRACK_FILE} (npm run fetch-dev-content)`);
    return;
  }
  setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(DEFAULT_TRACK_FILE, "utf8")) as RawTrackJson);
  lockoutChecks();
  console.log(failures === 0 ? "All checks passed" : `${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
