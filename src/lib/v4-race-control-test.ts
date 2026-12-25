/**
 * Race control's calls on V4's cars (v4-session-inputs.ts `setRaceControl`), headlessly, on the real st build
 * (public/wasm/st, `bash scripts/build-wasm.sh`): the lock on the overtaking aids (a yellow, the virtual safety car, a
 * formation lap) and the player's Automatic Overtake.
 *
 *  1. `V4SessionSync`: the first collect says both; one that changes goes alone; said again after a new world and after
 *     the car is put back at a pose, and not after a respawn, which keeps them.
 *  2. The game's car reports them (`F12026CarSim.v4SessionState`): the lock only in a race, and each time it is put back.
 *  3. An LC26 half a second behind another crosses the Detection and Activation Lines in a race. Its Overtake (the HUD's
 *     `overtake_state`) is there to use from the Activation Line, closed under a yellow, there again on the green; and
 *     its battery spends more on the overtaking stretch with the Automatic Overtake than with it switched off there, or
 *     under a yellow.
 *  4. The lock through a respawn, through a flashback to a moment before the yellow and to one inside it, and on the
 *     place at the start of the next race: V4 is always left with the page's.
 *  5. The parser refuses a call it doesn't know.
 *
 * Run: npx tsx src/lib/v4-race-control-test.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "three/webgpu";
import { createVehicleSim } from "./cars/vehicle-models";
import type { F12026CarSim } from "./sim/f12026-car/F12026CarSim";
import { HUD_OVERTAKE_STATE, HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_TOTAL_BYTES } from "./sim/transport/abi";
import { applySessionInput, sessionInputOf, type V4SessionInput, type WasmSessionWorld } from "./sim/transport/session-inputs";
import { VEHICLE_CODE_LC26 } from "./sim/transport/vehicle-codes";
import type { WasmSimWorldLike } from "./sim/transport/wasm-loader";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "./track-data";
import { newV4SessionState, V4SessionSync, type V4SessionState } from "./v4-session-inputs";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  ${detail}` : ""}`);
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const ST_JS = path.join(ROOT, "public/wasm/st/lc-sim-st.js");
const ST_WASM = path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm");
const TRACK = "rwanda_official";

type World = WasmSimWorldLike &
  WasmSessionWorld & {
    spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void;
    load_ai_track_json(json: string): void;
    snapshot_save(slot: number): number;
    snapshot_restore(slot: number): number;
  };

const controls = (out: readonly V4SessionInput[]): string =>
  out
    .filter((m) => m.type === "setRaceControl")
    .map((m) => (m as { json: string }).json)
    .join(" ");
const said = (aidsLocked: boolean, autoOvertake = true, detectionOk: boolean | null = null): string => JSON.stringify({ aidsLocked, autoOvertake, detectionOk });

// ---- 1. the sync

function syncChecks(): void {
  const s = newV4SessionState();
  const sync = new V4SessionSync(3);
  const collect = (): V4SessionInput[] => {
    const out: V4SessionInput[] = [];
    sync.collect(s, "full", 0, out);
    return out;
  };
  const first = collect();
  check("1. the first collect says there is no lock, for the car's own place", controls(first) === said(false) && first.every((m) => !("carIdx" in m) || m.carIdx === 3), controls(first));
  check("1. nothing changed: nothing sent", collect().length === 0);
  s.aidsLocked = true;
  let out = collect();
  check("1. a yellow: the lock alone", out.length === 1 && controls(out) === said(true), JSON.stringify(out));
  s.autoOvertake = false;
  out = collect();
  check("1. Automatic Overtake switched off: alone, the lock kept", out.length === 1 && controls(out) === said(true, false), JSON.stringify(out));
  sync.spawning();
  sync.spawned();
  check("1. a respawn: not said again (V4 keeps it for the place)", controls(collect()) === "");
  s.putBack++;
  out = collect();
  check("1. put back at a pose: said again, once", out.length === 1 && controls(out) === said(true, false) && collect().length === 0, JSON.stringify(out));
  s.aidsLocked = false;
  s.autoOvertake = true;
  sync.reset();
  out = collect();
  check("1. a new world: said again though both are V4's own", controls(out) === said(false), JSON.stringify(out));
  s.detectionOk = false;
  out = collect();
  check("1. a verdict for the detection points: said", out.length === 1 && controls(out) === said(false, true, false), JSON.stringify(out));
  s.detectionOk = null;
  out = collect();
  check("1. no verdict again (the flag): said as null, so V4 drops the last one", out.length === 1 && controls(out) === said(false), JSON.stringify(out));
}

// ---- 2. the game's car

function carChecks(): void {
  setActiveTrack(TRACK, JSON.parse(readFileSync(path.join(ROOT, `public/tracks/${TRACK}/track_data.json`), "utf8")) as RawTrackJson);
  const car = createVehicleSim("lc26", getActiveTrackData(1200), null) as unknown as F12026CarSim;
  const read = (): V4SessionState => {
    const s = newV4SessionState();
    car.v4SessionState(s);
    return s;
  };
  check("2. no race: no lock, Automatic Overtake on", !read().aidsLocked && read().autoOvertake);
  const rc = { racing: true, aidsLocked: true, earnedAtDetection: () => true };
  car.raceControl = rc;
  check("2. a yellow in the race: the lock", read().aidsLocked);
  rc.racing = false;
  check("2. the race over: no lock, whatever race control last said", !read().aidsLocked);
  check("2. ... and no verdict for a detection point", read().detectionOk === null);
  car.autoOvertake = false;
  check("2. Automatic Overtake switched off", !read().autoOvertake);
  const n = read().putBack;
  const p = getActiveTrackData(1200).spawnGrid[0].position;
  car.restorePose({ x: p[0], z: p[2], yawRad: 0, speedMs: 30 });
  check("2. put back at a pose: counted", read().putBack === n + 1, `${n} ${read().putBack}`);
}

// ---- 3. to 5. the real world

/** An oval of two 1500 m straights */
const STRAIGHT_M = 1500;
const RADIUS_M = 60;
const LAP_M = 2 * STRAIGHT_M + 2 * Math.PI * RADIUS_M;
const DETECTION_M = 300;
const ACTIVATION_M = 350;
const ZONE_M = [400, 1450];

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

async function worldChecks(): Promise<void> {
  const g = (await import(pathToFileURL(ST_JS).href)) as { initSync(i: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
  g.initSync({ module: readFileSync(ST_WASM) });
  const world = new g.WasmSimWorld();
  const n = Math.round(LAP_M / 5);
  world.load_ai_track_json(
    JSON.stringify({
      metadata: { lengthMeters: LAP_M },
      samples: Array.from({ length: n }, (_, i) => {
        const [x, z] = centre((i * LAP_M) / n);
        return { p: [x, 0, z], w: 14, b: 0 };
      }),
    })
  );
  world.load_circuit_json!(
    JSON.stringify({
      lapLengthM: LAP_M,
      drsZones: [],
      straightZones: [{ start: ZONE_M[0] / LAP_M, end: ZONE_M[1] / LAP_M }],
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
        overtakeZones: [{ fromM: ZONE_M[0], toM: ZONE_M[1] }],
      },
    })
  );

  const page = newV4SessionState();
  page.rules = "straight-mode-2026";
  page.inRace = true;
  let sync = new V4SessionSync(0);
  const tell = (): void => {
    const out: V4SessionInput[] = [];
    sync.collect(page, "reduced", 0, out);
    for (const m of out) if (!applySessionInput(world, m)) throw new Error(`the build has no ${m.type}`);
  };
  const place = (): void => {
    world.spawn_car(1, VEHICLE_CODE_LC26, RADIUS_M + 5, 0, 260, 0, 60);
    sync.spawning();
    tell();
    world.spawn_car(0, VEHICLE_CODE_LC26, RADIUS_M, 0, 230, 0, 60);
    sync.spawned();
  };
  world.set_overtaking_rules!(1, "straight-mode-2026");
  world.set_race_session_json!(1, JSON.stringify({ inRace: true, timeTrial: false }));

  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  let seq = 0;
  /** The page's frames: what changed told, then 8 steps at full throttle. The car's Overtake after them */
  const drive = (frames: number): number => {
    for (let k = 0; k < frames; k++) {
      tell();
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, ++seq, true);
      dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 0.016, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, 1, true);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
      world.step_500hz(image, 8);
    }
    return dv.getUint8(SAB_HUD_OFFSET + HudFrame.f.overtake_state.offset);
  };
  const { UNAVAILABLE, AVAILABLE } = HUD_OVERTAKE_STATE;
  /** The battery (J) after the frames */
  const storeAfter = (frames: number): number => {
    drive(frames);
    return dv.getFloat32(SAB_HUD_OFFSET + HudFrame.f.ers_energy_j.offset, true);
  };
  const is = (name: string, got: number, want: number): void => check(name, got === want, `${got}, not ${want}`);

  // 3. A race on the green, then the player's switch and a yellow in the middle of it
  place();
  is("3. before the Activation Line: no Overtake", drive(30), UNAVAILABLE);
  is("3. earned: there to use after it", drive(200), AVAILABLE);
  world.snapshot_save(0);
  const used = storeAfter(150);
  const from0 = (over: Partial<V4SessionState>): number => {
    world.snapshot_restore(0);
    Object.assign(page, over);
    page.putBack++;
    return storeAfter(150);
  };
  const off = from0({ autoOvertake: false });
  const again = from0({ autoOvertake: true });
  const yellow = from0({ aidsLocked: true });
  check(`3. Automatic Overtake switched off in the middle of the drive: the battery spends less (${((off - used) / 1e3).toFixed(0)} kJ in 2.4 s)`, off > used + 1e4, `${used} ${off}`);
  check("3. ... and on again: as before, to the bit", again === used, `${used} ${again}`);
  check("3. under a yellow it isn't used either", yellow === off, `${off} ${yellow}`);
  world.snapshot_restore(0);
  page.putBack++;
  is("3. a yellow: closed", drive(2), UNAVAILABLE);
  world.snapshot_save(1);
  page.aidsLocked = false;
  is("3. the green: there again", drive(2), AVAILABLE);

  // 4. A flashback takes V4's race control back with its world: the page's is said again
  page.aidsLocked = true;
  drive(2);
  world.snapshot_restore(0);
  page.putBack++;
  is("4. back to before the yellow, the page still under one: closed", drive(2), UNAVAILABLE);
  world.snapshot_restore(1);
  page.putBack++;
  page.aidsLocked = false;
  is("4. back to inside the yellow, the page's over: there", drive(2), AVAILABLE);
  world.snapshot_restore(1);
  page.putBack++;
  is("4. ... and with nothing changed on the page since", drive(2), AVAILABLE);
  // Respawned under the yellow: closed for as long as it lasts, then there again
  page.aidsLocked = true;
  tell();
  place();
  is("4. respawned under a yellow, past both lines: closed", drive(230), UNAVAILABLE);
  page.aidsLocked = false;
  is("4. ... there on the green", drive(2), AVAILABLE);
  // The next race on the same world, the last one left under a yellow (a new field and its own sync)
  page.aidsLocked = true;
  tell();
  page.aidsLocked = false;
  sync = new V4SessionSync(0);
  place();
  is("4. the next race, the last left under a yellow: no lock on it", drive(230), AVAILABLE);

  // 5. The parsers
  check("5. the worker takes the message", sessionInputOf({ type: "setRaceControl", carIdx: 2, json: said(true) }) !== null);
  let refused = false;
  try {
    world.set_race_control_json!(0, JSON.stringify({ yellow: true }));
  } catch {
    refused = true;
  }
  check("5. V4 refuses a call it doesn't know", refused);
  world.free?.();
}

async function main(): Promise<void> {
  syncChecks();
  if (!existsSync(ST_WASM) || !existsSync(path.join(ROOT, `public/tracks/${TRACK}/track_data.json`))) {
    check("the st build and the local circuit are here (bash scripts/build-wasm.sh; npm run fetch-dev-content)", false);
  } else {
    carChecks();
    await worldChecks();
  }
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 race control checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
