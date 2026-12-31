/**
 * The Overtake lamp under V4 in a race: V4's own state, and in a V4 AI race the field finds the session's car. V4 judges
 * the 1 s gap itself; the TS car beside it judges another copy of the drive, and in a V4 field was never found (the
 * field runs a stand-in for it), so the lamp never lit.
 *
 *  1. The field's race control, asked as drive-session.ts asks it (about the session's car): earned 3 m behind a car,
 *     not more than a second behind one
 *  2. On the real st build, a race of two LC26s: the lamp the page draws is V4's `overtake_state` on every frame,
 *     whatever the TS car says, and in use while its `OVERTAKE_AUTO` bit is set, which the lamp then calls automatic.
 *     3 m behind at the Detection Line it lights from the Activation Line, more than a second behind it stays off, and a
 *     press shows it in use
 *
 * (1 skipped without RISE Motordrome's data, 2 without the st build)
 *
 *   npx tsx scripts/verify/verify-v4-overtake-lamp.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "three/webgpu";
import { SabHudRuntime } from "../../src/components/hud/sab-hud-source";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { HUD_FLAG, HUD_OVERTAKE_STATE, HudFrame, INPUT_FLAG, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_TOTAL_BYTES } from "../../src/lib/sim/transport/abi";
import { applySessionInput, type V4SessionInput, type WasmSessionWorld } from "../../src/lib/sim/transport/session-inputs";
import { VEHICLE_CODE_LC26 } from "../../src/lib/sim/transport/vehicle-codes";
import type { WasmSimWorldLike } from "../../src/lib/sim/transport/wasm-loader";
import { V4AiField, type V4FieldLinkLike } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "../../src/lib/sim/v4-field-car";
import { DEFAULT_TRACK_FILE, DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import { newV4SessionState, V4SessionSync } from "../../src/lib/v4-session-inputs";
import { V4VisualBridge, type V4PoseLike, type V4VisualBase } from "../../src/lib/v4-visual-bridge";
import type { CarTelemetry } from "@/types/f1";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  [${detail}]` : ""}`);
  if (!ok) failures++;
}

// ---- 1. the field, asked about the session's car

function fieldChecks(): void {
  if (!existsSync(DEFAULT_TRACK_FILE)) {
    console.log(`  SKIP  1. the field's race control: needs ${DEFAULT_TRACK_FILE} (npm run fetch-dev-content)`);
    return;
  }
  setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(DEFAULT_TRACK_FILE, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  // A link with no V4 behind it: the cars stand where the field puts them
  const link = {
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
  } as unknown as V4FieldPort & V4FieldLinkLike;
  const own = createVehicleSim("lc26", track, null) as unknown as F12026CarSim;
  const standIn = V4FieldPlayerCar.ofPlayer(own, link, own, () => undefined);
  const field = new V4AiField(link, track, standIn, aiDriversFor(1), new TrackEnvironment(track), [V4FieldCar.of(own, 1, link)], 80, { info: () => undefined });
  field.startRace(false);
  for (let i = 0; i < 60; i++) field.update(1 / 60);
  const entries = (field as unknown as { cars: { isPlayer: boolean }[] }).cars;
  const me = entries.find((c) => c.isPlayer)!;
  const ahead = entries.find((c) => !c.isPlayer)!;
  /** The player `gapM` behind the other car, and what the page is told about the session's car */
  const earned = (gapM: number): boolean => {
    Object.defineProperty(me, "distM", { configurable: true, get: () => 2000 });
    Object.defineProperty(ahead, "distM", { configurable: true, get: () => 2000 + gapM });
    return field.detectionEarnedFor(own);
  };
  check("1. 3 m behind a car: the session's car has earned it", earned(3));
  check("1. 200 m behind one (over a second): it has not", !earned(200));
}

// ---- 2. the lamp, on the real sim

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const ST_JS = path.join(ROOT, "public/wasm/st/lc-sim-st.js");
const ST_WASM = path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm");

type World = WasmSimWorldLike &
  WasmSessionWorld & {
    spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void;
    load_ai_track_json(json: string): void;
  };

/** An oval of two 1500 m straights, the lines on the first */
const STRAIGHT_M = 1500;
const RADIUS_M = 60;
const LAP_M = 2 * STRAIGHT_M + 2 * Math.PI * RADIUS_M;
const DETECTION_M = 300;
const ACTIVATION_M = 350;

function centre(s: number): [number, number] {
  const half = Math.PI * RADIUS_M;
  if (s < STRAIGHT_M) return [RADIUS_M, s];
  if (s < STRAIGHT_M + half) {
    const a = (s - STRAIGHT_M) / RADIUS_M;
    return [RADIUS_M * Math.cos(a), STRAIGHT_M + RADIUS_M * Math.sin(a)];
  }
  if (s < 2 * STRAIGHT_M + half) return [-RADIUS_M, STRAIGHT_M - (s - STRAIGHT_M - half)];
  const a = (s - 2 * STRAIGHT_M - half) / RADIUS_M;
  return [-RADIUS_M * Math.cos(a), -RADIUS_M * Math.sin(a)];
}

const AI_TRACK_JSON = JSON.stringify({
  metadata: { lengthMeters: LAP_M },
  samples: Array.from({ length: Math.round(LAP_M / 5) }, (_, i) => {
    const [x, z] = centre((i * LAP_M) / Math.round(LAP_M / 5));
    return { p: [x, 0, z], w: 14, b: 0 };
  }),
});
const CIRCUIT_JSON = JSON.stringify({
  lapLengthM: LAP_M,
  drsZones: [],
  straightZones: [{ start: 400 / LAP_M, end: 1450 / LAP_M }],
  brakeAheadM: [],
  ersCircuit: {
    source: "derived",
    recharge: { race: 7e6, practice: 7e6, timeTrial: 6e6 },
    overtakeExtraJ: 5e5,
    curves: "base",
    alt1: [],
    bigCut: [],
    reset: [],
    cutRateWps: 1e5,
    detectionM: DETECTION_M,
    activationM: ACTIVATION_M,
    overtakeZones: [{ fromM: 400, toM: 1450 }],
  },
});

async function lampChecks(): Promise<void> {
  if (!existsSync(ST_JS) || !existsSync(ST_WASM)) {
    console.log("  SKIP  2. the lamp on the real sim: needs public/wasm/st (bash scripts/build-wasm.sh)");
    return;
  }
  const g = (await import(pathToFileURL(ST_JS).href)) as { initSync(i: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
  g.initSync({ module: readFileSync(ST_WASM) });

  /** A race, the player's car just short of the Detection Line, the other `aheadM` ahead and beside it */
  const race = (aheadM: number) => {
    const world = new g.WasmSimWorld();
    world.load_ai_track_json(AI_TRACK_JSON);
    world.load_circuit_json!(CIRCUIT_JSON);
    const page = newV4SessionState();
    page.rules = "straight-mode-2026";
    page.inRace = true;
    const sync = new V4SessionSync(0);
    const tell = (): void => {
      const out: V4SessionInput[] = [];
      sync.collect(page, "reduced", 0, out);
      for (const m of out) if (!applySessionInput(world, m)) throw new Error(`the build has no ${m.type}`);
    };
    world.set_overtaking_rules!(1, "straight-mode-2026");
    world.set_race_session_json!(1, JSON.stringify({ inRace: true, timeTrial: false }));
    world.spawn_car(1, VEHICLE_CODE_LC26, RADIUS_M + 5, 0, 285 + aheadM, 0, 60);
    sync.spawning();
    tell();
    world.spawn_car(0, VEHICLE_CODE_LC26, RADIUS_M, 0, 285, 0, 60);
    sync.spawned();

    const image = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(image.buffer);
    // The TS car's telemetry under the drawn car's, saying the opposite of V4 on every frame
    const tsCar = { overtakeAvailable: false, overtakeInUse: false, lowGrip: false } as unknown as CarTelemetry;
    const hud = new SabHudRuntime(new DataView(image.buffer, SAB_HUD_OFFSET, HudFrame.size), { ...tsCar }, { scheduler: null, clock: () => 0 });
    const bridge = new V4VisualBridge();
    const pose = {
      speedKmh: 216, rpm: 9000, gear: 6, throttle: 1, brake: 0, steerAngle: 0, activeAeroMode: 0,
      brakeDiscTempC: new Float32Array(4), wheelSpinRad: new Float32Array(4), wheelHubY: new Float32Array(4), surfaceCodes: new Uint8Array(4),
      wheelSlipNorm: new Float32Array(4), vel: new Float32Array(3),
    } as unknown as V4PoseLike;
    let seq = 0;
    const seen = { state: 0 as number, lamp: false, inUse: false, lit: false, disagreed: "", autoFrames: 0, pressedOnly: 0 };
    /** The page's frames: 8 steps at full throttle, then the lamp as drawn against V4's state */
    const drive = (frames: number, flags = 0): void => {
      for (let k = 0; k < frames; k++) {
        tell();
        image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
        dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, ++seq, true);
        dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 0.016, true);
        dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, 1, true);
        dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.flags.offset, flags, true);
        dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
        world.step_500hz(image, 8);
        hud.poll();
        const state = dv.getUint8(SAB_HUD_OFFSET + HudFrame.f.overtake_state.offset);
        const v4Has = state === HUD_OVERTAKE_STATE.AVAILABLE || state === HUD_OVERTAKE_STATE.IN_USE;
        (tsCar as { overtakeAvailable: boolean }).overtakeAvailable = !v4Has;
        bridge.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { telemetry: tsCar, tyreVisuals: undefined, maxSteerAngleRad: 0.4 } as unknown as V4VisualBase, null, 1 / 60, null, hud.raw);
        const t = bridge.telemetry!;
        seen.state = state;
        seen.lamp = t.overtakeAvailable === true;
        seen.inUse = t.overtakeInUse === true;
        seen.lit ||= seen.lamp;
        const auto = (dv.getUint32(SAB_HUD_OFFSET + HudFrame.f.flag_bits.offset, true) & HUD_FLAG.OVERTAKE_AUTO) !== 0;
        if (auto) seen.autoFrames++;
        else if (state === HUD_OVERTAKE_STATE.IN_USE) seen.pressedOnly++;
        if (seen.lamp !== v4Has || seen.inUse !== (state === HUD_OVERTAKE_STATE.IN_USE || auto) || t.overtakeAuto !== auto)
          seen.disagreed ||= `frame ${seq}: state ${state}, automatic ${auto}, lamp ${seen.lamp}, in use ${seen.inUse}, called automatic ${t.overtakeAuto}`;
      }
    };
    return { seen, drive };
  };

  const close = race(3);
  close.drive(5);
  check("2. 3 m behind, before the lines: the lamp off", close.seen.state === HUD_OVERTAKE_STATE.UNAVAILABLE && !close.seen.lamp, `state ${close.seen.state}, lamp ${close.seen.lamp}`);
  close.drive(115);
  check("2. ... past the Activation Line: the lamp lights", close.seen.state === HUD_OVERTAKE_STATE.AVAILABLE && close.seen.lamp, `state ${close.seen.state}, lamp ${close.seen.lamp}`);
  close.drive(1, INPUT_FLAG.OVERTAKE);
  close.drive(5);
  check("2. ... a press: in use", close.seen.state === HUD_OVERTAKE_STATE.IN_USE && close.seen.inUse, `state ${close.seen.state}, in use ${close.seen.inUse}`);
  check("2. ... the lamp V4's on every frame", close.seen.disagreed === "", close.seen.disagreed);
  check("2. ... over frames with the Automatic Overtake firing, and with a press and without it", close.seen.autoFrames > 0 && close.seen.pressedOnly > 0, `${close.seen.autoFrames} and ${close.seen.pressedOnly} frames`);

  const far = race(200);
  far.drive(150);
  check("2. more than a second behind: the lamp never lights", far.seen.state === HUD_OVERTAKE_STATE.UNAVAILABLE && !far.seen.lit, `state ${far.seen.state}, lit ${far.seen.lit}`);
  check("2. ... and is V4's on every frame", far.seen.disagreed === "", far.seen.disagreed);
}

async function main(): Promise<void> {
  console.log("The Overtake lamp under V4");
  fieldChecks();
  await lampChecks();
  console.log(failures === 0 ? "All checks passed" : `${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
