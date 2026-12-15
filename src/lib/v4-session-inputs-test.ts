/**
 * The session's inputs for V4 (v4-session-inputs.ts, sim/transport/session-inputs.ts), headlessly, on the real st
 * build (public/wasm/st, `bash scripts/build-wasm.sh`):
 *
 *  1. `V4SessionSync`: the first collect sends every input but the weather (none yet), the next sends nothing; one
 *     change sends that input alone; the weather waits for a step and for `WEATHER_MIN_MS`.
 *  2. Every car with the game's car simulation, on the local circuit, as the session tells it: its state's inputs, on
 *     every compound it has, wet and dry, in practice and in a race, each one taken by the real world (no refusal, no
 *     missing entry point), the circuit's too, and its cockpit dials as live controls, as the TS car holds them and
 *     turned; then the car spawned on that world runs V4 (`v4_coverage_json`).
 *  3. The parsers refuse what they don't know (an unknown key, a bad level), so a text the web writes wrong shows.
 *  4. Fuel use: with `setFuelUse` on, the HUD's fuel goes down under full throttle; off, it stays.
 *  5. The worker: the inputs go through `WasmWorkerTransport.sessionInput` and reach the world (`applied`), a malformed
 *     one is refused, and `v4Coverage` answers.
 *  6. A race's fuel load and the session's realism: the sync sends the load only to a car on the grid, again after each
 *     spawn, and the realism the car runs on; the TS car reports both (`v4SessionState`); the world puts the race's
 *     load in the car (the HUD's fuel) and takes it out, and takes the realism as a level or as the flags.
 *
 * Run: npx tsx src/lib/v4-session-inputs-test.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import "three/webgpu";
import { createVehicleSim, carTyreCompounds, VEHICLE_MODELS } from "./cars/vehicle-models";
import type { SimulatorCar } from "./sim/simulator-car";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "./track-data";
import { HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_TOTAL_BYTES, SimSharedHeader } from "./sim/transport/abi";
import { applySessionInput, type V4SessionInput, type WasmSessionWorld } from "./sim/transport/session-inputs";
import { serializeLiveControlsJson } from "./v4-aids-serializer";
import { VEHICLE_CODE_AMG_GT3 } from "./sim/transport/vehicle-codes";
import { ST_GLUE, detectWasmCapabilities, type SimWasmModule, type WasmSimWorldLike } from "./sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./sim/transport/wasm-sim-worker";
import { WasmWorkerTransport, type WorkerLike } from "./sim/transport/wasm-worker-transport";
import { SIM_REALISM_FLAGS } from "./sim/sim-realism";
import { circuitJson, newV4SessionState, V4SessionSync, WEATHER_MIN_MS, type V4DamageLevel, type V4SessionState } from "./v4-session-inputs";
import type { VehicleModelId } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const ST_JS = path.join(ROOT, "public/wasm/st/lc-sim-st.js");
const ST_WASM = path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm");
const TRACK = "rwanda_official_short";

type World = WasmSimWorldLike & WasmSessionWorld & { spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void };
interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => World;
  abi_total_bytes(): number;
  abi_layout_fingerprint_hex(): string;
}

let gluePromise: Promise<Glue> | null = null;
function glue(): Promise<Glue> {
  gluePromise ??= (async () => {
    const g = (await import(pathToFileURL(ST_JS).href)) as Glue;
    g.initSync({ module: readFileSync(ST_WASM) });
    return g;
  })();
  return gluePromise;
}

const types = (out: readonly V4SessionInput[]): string => out.map((m) => m.type).join(",");

function wetState(s: V4SessionState): void {
  s.hasWeather = true;
  s.waterMm = 1.2;
  s.wetness = 0.8;
  s.ambientC = 16;
  s.wheelWaterMm = [1.1, 1.3, 1.0, 1.25];
  s.windVxMs = 2.5;
  s.windVzMs = -1;
  s.lowGrip = true;
  s.trackTempC = 19;
}

// ---- 1. the sync

function syncChecks(): void {
  const s = newV4SessionState();
  s.rules = "straight-mode-2026";
  s.coldPsi = [21, 21, 20, 20];
  s.camberDeg = [-3, -1.5];
  const sync = new V4SessionSync(0);
  const out: V4SessionInput[] = [];
  sync.collect(s, "full", 0, out);
  check("1. the first collect sends every input but the weather, in order", types(out) === "setOvertakingRules,setFuelUse,setDamageLevel,setTyres,setAero,setRaceSession", types(out));
  out.length = 0;
  sync.collect(s, "full", 16, out);
  check("1. nothing changed: nothing sent", out.length === 0, types(out));
  s.coldPsi[2] = 20.5;
  sync.collect(s, "full", 32, out);
  check("1. a pressure changed: the tyres alone", types(out) === "setTyres", types(out));
  out.length = 0;
  sync.collect(s, "reduced", 48, out);
  check("1. the damage level changed: it alone", types(out) === "setDamageLevel" && (out[0] as { level: V4DamageLevel }).level === "reduced", types(out));
  out.length = 0;
  s.burnsFuel = true;
  s.inRace = true;
  sync.collect(s, "reduced", 64, out);
  check("1. fuel use and the race: those two", types(out) === "setFuelUse,setRaceSession", types(out));
  out.length = 0;
  wetState(s);
  sync.collect(s, "reduced", 80, out);
  check("1. the first weather goes at once", types(out) === "setWeather", types(out));
  const w = out.length ? JSON.parse((out[0] as { json: string }).json) : {};
  check(
    "1. the weather's text: every field, the wheels FR FL RR RL, the road's temperature",
    w.waterMm === 1.2 && w.wetness === 0.8 && w.ambientC === 16 && w.wheelWaterMm?.join() === "1.1,1.3,1,1.25" && w.windVxMs === 2.5 && w.lowGrip === true && w.trackTempC === 19,
    JSON.stringify(w)
  );
  out.length = 0;
  s.waterMm += 0.005;
  sync.collect(s, "reduced", 80 + WEATHER_MIN_MS + 1, out);
  check("1. the weather moved less than a step: not sent", out.length === 0, types(out));
  s.waterMm += 0.5;
  sync.collect(s, "reduced", 100, out);
  check("1. moved a step, but sooner than WEATHER_MIN_MS: not sent", out.length === 0, types(out));
  sync.collect(s, "reduced", 80 + WEATHER_MIN_MS, out);
  check("1. moved a step, WEATHER_MIN_MS on: sent", types(out) === "setWeather", types(out));
  out.length = 0;
  sync.reset();
  sync.collect(s, "reduced", 90_000, out);
  check("1. after reset: everything again, the weather too", types(out) === "setOvertakingRules,setFuelUse,setDamageLevel,setTyres,setAero,setRaceSession,setWeather", types(out));
  const c = JSON.parse(circuitJson({ lapLengthM: 1000, drsZones: [{ id: "d1", detection: 10, start: 20, end: 300 }], straightZones: [{ start: 20, end: 300 }], brakeAheadM: Float32Array.from([12.34, Infinity, -1]), ersCircuit: null }));
  check("1. the circuit's text: braking Infinity as null, rounded, never negative", c.brakeAheadM.join() === "12.3,,0" && c.brakeAheadM[1] === null && c.ersCircuit === null, JSON.stringify(c.brakeAheadM));
}

// ---- 6. race fuel and realism (the sync and the TS car; the world's part runs with 5)

function raceFuelRealismChecks(): void {
  const s = newV4SessionState();
  const sync = new V4SessionSync(0);
  const out: V4SessionInput[] = [];
  sync.collect(s, "full", 0, out);
  check("6. no realism known (a new state): none sent, nor a race's load", !types(out).includes("setSimRealism") && !types(out).includes("setRaceFuel"), types(out));
  Object.assign(s.realism, SIM_REALISM_FLAGS.standard);
  s.raceFuelNeedKg = 42.5;
  s.raceFuelOwnOffset = true;
  out.length = 0;
  sync.collect(s, "full", 16, out);
  const realism = out.find((m) => m.type === "setSimRealism") as { json: string } | undefined;
  const flags = realism ? (JSON.parse(realism.json) as Record<string, unknown>) : {};
  check(
    "6. the realism the car runs on, every flag; no race's load before a spawn",
    types(out) === "setSimRealism" && flags.tyreWearScale === 1 && flags.thermalGripScale === 0.5 && flags.fuelUse === false && flags.coldGarageStart === false && flags.wetSeverity === 0.75,
    `${types(out)} ${realism?.json}`
  );
  out.length = 0;
  sync.spawning();
  sync.spawned();
  sync.collect(s, "full", 32, out);
  const fuel = out[0] as Extract<V4SessionInput, { type: "setRaceFuel" }> | undefined;
  check("6. spawned: the race's load alone, in kg, the garage's change moving it", types(out) === "setRaceFuel" && fuel?.needKg === 42.5 && fuel.ownOffset === true, JSON.stringify(out));
  out.length = 0;
  sync.collect(s, "full", 48, out);
  check("6. nothing changed: nothing sent", out.length === 0, types(out));
  sync.spawning();
  sync.collect(s, "full", 64, out);
  check("6. a spawn on its way: the load waits", out.length === 0, types(out));
  sync.spawned();
  sync.collect(s, "full", 80, out);
  check("6. after the spawn (its garage's load): the race's load again", types(out) === "setRaceFuel", types(out));
  out.length = 0;
  s.raceFuelOwnOffset = false;
  sync.collect(s, "full", 96, out);
  check("6. the offset changed: the load again", types(out) === "setRaceFuel" && (out[0] as { ownOffset: boolean }).ownOffset === false, types(out));
  out.length = 0;
  s.raceFuelNeedKg = NaN;
  sync.collect(s, "full", 112, out);
  check("6. the race's load taken out: needKg null", types(out) === "setRaceFuel" && (out[0] as { needKg: number | null }).needKg === null, JSON.stringify(out));
  out.length = 0;
  sync.spawning();
  sync.spawned();
  sync.collect(s, "full", 128, out);
  check("6. no load, spawned again: nothing (the spawn's garage load is it)", out.length === 0, types(out));
  Object.assign(s.realism, SIM_REALISM_FLAGS.casual);
  sync.collect(s, "full", 144, out);
  check("6. the realism changed: it alone", types(out) === "setSimRealism" && JSON.parse((out[0] as { json: string }).json).tyreWearScale === 0, types(out));
  out.length = 0;
  s.realism.fuelUse = true;
  sync.collect(s, "full", 160, out);
  check("6. a flag changed (fuel use): the realism again", types(out) === "setSimRealism", types(out));
}

async function tsCarReports(): Promise<void> {
  const track = getActiveTrackData(1200);
  const car = createVehicleSim("amg-gt3", track, null);
  const s = newV4SessionState();
  car.setSimRealism?.(SIM_REALISM_FLAGS.casual);
  car.setRaceFuel?.({ needKg: 37.25, ownOffset: true });
  car.v4SessionState!(s);
  check(
    "6. the TS car reports the race's load and the realism it runs on",
    s.raceFuelNeedKg === 37.25 && s.raceFuelOwnOffset && s.realism.tyreWearScale === 0 && s.realism.thermalGripScale === 0.25 && s.realism.wetSeverity === 0.5,
    JSON.stringify({ need: s.raceFuelNeedKg, own: s.raceFuelOwnOffset, realism: s.realism })
  );
  car.setRaceFuel?.(null);
  car.v4SessionState!(s);
  check("6. the load taken out: none reported", Number.isNaN(s.raceFuelNeedKg) && !s.raceFuelOwnOffset);
  car.setRaceFuel?.({ needKg: 30, ownOffset: false });
  car.resetToStartGrid();
  car.v4SessionState!(s);
  check("6. a start on the grid takes the race's load out (the race sets it again after)", Number.isNaN(s.raceFuelNeedKg));
}

async function worldRaceFuel(): Promise<void> {
  const g = await glue();
  const w = new g.WasmSimWorld();
  w.set_fuel_use!(0, false);
  w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 30);
  const garage = hudFuelAfter(w, 2)[1];
  const err = applyAll(w, [{ type: "setRaceFuel", carIdx: 0, needKg: 31.5, ownOffset: false }]);
  const raced = hudFuelAfter(w, 2)[1];
  check(`6. the world puts the race's load in the car (garage ${garage.toFixed(2)} kg → ${raced.toFixed(2)} kg)`, err === null && Math.abs(raced - 31.5) < 0.01 && Math.abs(garage - 31.5) > 0.5, err ?? `${garage} ${raced}`);
  const err2 = applyAll(w, [{ type: "setRaceFuel", carIdx: 0, needKg: null, ownOffset: false }]);
  const back = hudFuelAfter(w, 2)[1];
  check(`6. needKg null: the garage's load back (${back.toFixed(2)} kg)`, err2 === null && Math.abs(back - garage) < 0.01, err2 ?? `${back}`);
  const err3 = applyAll(w, [
    { type: "setSimRealism", json: JSON.stringify("casual") },
    { type: "setSimRealism", json: JSON.stringify(SIM_REALISM_FLAGS.standard) },
  ]);
  check("6. the world takes the realism as a level and as the flags", err3 === null, err3 ?? "");
  const throws = (f: () => void): boolean => {
    try {
      f();
      return false;
    } catch {
      return true;
    }
  };
  check("6. a realism level it does not know is refused", throws(() => w.set_sim_realism_json!(JSON.stringify("hardcore"))));
  check("6. a race's load on an empty grid place is refused", throws(() => w.set_race_fuel!(5, 30, false)));
}

// ---- 2. every car

function applyAll(world: World, inputs: readonly V4SessionInput[]): string | null {
  for (const m of inputs) {
    try {
      if (!applySessionInput(world, m)) return `${m.type}: no entry point`;
    } catch (e) {
      return `${m.type}: ${String(e)} ${"json" in m ? m.json : ""}`;
    }
  }
  return null;
}

async function everyCar(): Promise<void> {
  const g = await glue();
  setActiveTrack(TRACK, JSON.parse(readFileSync(path.join(ROOT, `public/tracks/${TRACK}/track_data.json`), "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const ids = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
  let told = 0;
  for (const id of ids) {
    let car: SimulatorCar;
    try {
      car = createVehicleSim(id, track, null);
    } catch (e) {
      check(`2. ${id}: builds`, false, String(e));
      continue;
    }
    if (!car.v4SessionState || !car.v4CircuitRules) continue;
    told++;
    const world = new g.WasmSimWorld();
    const circuit = car.v4CircuitRules();
    const rho = car.v4AirDensity27;
    const head: V4SessionInput[] = [{ type: "loadCircuit", json: circuitJson(circuit) }];
    if (rho !== undefined && Number.isFinite(rho)) head.push({ type: "setAirDensity", rho });
    const circuitErr = applyAll(world, head);
    check(`2. ${id}: the circuit taken (${circuit.drsZones.length} DRS zones, ${circuit.straightZones.length} straights, ${circuit.brakeAheadM?.length ?? 0} braking samples, energy ${circuit.ersCircuit ? "yes" : "no"})`, circuitErr === null, circuitErr ?? "");
    const s = newV4SessionState();
    const errors: string[] = [];
    let sent = 0;
    for (const compound of carTyreCompounds(id)) {
      for (const wet of [false, true]) {
        for (const inRace of [false, true]) {
          car.v4SessionState(s);
          s.compound = compound;
          s.inRace = inRace;
          s.burnsFuel = inRace;
          if (wet) wetState(s);
          const out: V4SessionInput[] = [];
          new V4SessionSync(0).collect(s, inRace ? "full" : "off", 0, out);
          sent += out.length;
          const err = applyAll(world, out);
          if (err) errors.push(`${compound}/${wet ? "wet" : "dry"}/${inRace ? "race" : "practice"}: ${err}`);
        }
      }
    }
    check(`2. ${id}: ${sent} inputs on ${carTyreCompounds(id).length} compounds, wet and dry, practice and race, all taken`, errors.length === 0, errors.slice(0, 2).join(" | "));
    // Its cockpit dials as the TS car holds them, then turned (the bias down a point, the map and the levels changed)
    const st = car.getLiveTunerState?.();
    if (st) {
      const turned = { ...st, brakeBiasPct: st.brakeBiasPct - 1, engineMap: st.engineMap === 1 ? 2 : 1, tcLevel: 0, absLevel: 0 };
      const dialErr = applyAll(world, [
        { type: "setLiveControls", carIdx: 0, json: serializeLiveControlsJson(st) },
        { type: "setLiveControls", carIdx: 0, json: serializeLiveControlsJson(turned) },
      ]);
      check(`2. ${id}: its cockpit dials taken as live controls (${serializeLiveControlsJson(st)})`, dialErr === null, dialErr ?? "");
    }
  }
  check(`2. the cars with the game's car simulation were told (${told} of ${ids.length})`, told > 0);
  // The built-in AMG spawned after its inputs: V4 runs it
  const world = new g.WasmSimWorld();
  world.set_tyres_json!(0, JSON.stringify({ compound: "medium", coldPressurePsi: { fl: 26, fr: 26, rl: 25.5, rr: 25.5 }, camberDeg: { front: -3.5, rear: -2.5 } }));
  world.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 30);
  const cov = JSON.parse(world.v4_coverage_json!(0)) as { v4?: boolean };
  check("2. the AMG spawned after its tyres were told runs V4 (v4_coverage_json)", cov.v4 === true, JSON.stringify(cov));
}

// ---- 3. refusals

async function refusals(): Promise<void> {
  const g = await glue();
  const w = new g.WasmSimWorld();
  const throws = (f: () => void): boolean => {
    try {
      f();
      return false;
    } catch {
      return true;
    }
  };
  check("3. an unknown weather key is refused", throws(() => w.set_weather_json!(0, JSON.stringify({ waterMm: 0, wetness: 0, ambientC: 20, rain: 0.2 }))));
  check("3. an unknown tyre key is refused", throws(() => w.set_tyres_json!(0, JSON.stringify({ compound: "soft", blankets: true }))));
  check("3. a bad damage level is refused", throws(() => w.set_damage_level!(0, "heavy")));
  check("3. an unknown live-control key is refused", throws(() => w.set_live_controls_json!(0, JSON.stringify({ brakeBias: 58 }))));
  check("3. an unknown ERS mode is refused", throws(() => w.set_live_controls_json!(0, JSON.stringify({ ersMode: "HOTLAP" }))));
  check("3. a grid place past 20 is refused", throws(() => w.set_fuel_use!(20, true)));
}

// ---- 4. fuel on the HUD

function hudFuelAfter(world: World, calls: number): number[] {
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const at = SAB_HUD_OFFSET + HudFrame.f.fuel_kg.offset;
  const fuel: number[] = [];
  for (let k = 0; k < calls; k++) {
    image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, k + 1, true);
    dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 25 * 0.002, true);
    dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, 1, true);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
    dv.setUint32(SimSharedHeader.f.ffb_write_idx.offset, 0, true);
    world.step_500hz(image, 25);
    fuel.push(dv.getFloat32(at, true));
  }
  return fuel;
}

async function fuelOnHud(): Promise<void> {
  const g = await glue();
  const run = (on: boolean): number[] => {
    const w = new g.WasmSimWorld();
    w.set_fuel_use!(0, on);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 30);
    return hudFuelAfter(w, 80);
  };
  const on = run(true);
  const off = run(false);
  const burnt = on[0] - on[on.length - 1];
  check(`4. fuel use on: the HUD's fuel falls under full throttle (${on[0].toFixed(3)} → ${on[on.length - 1].toFixed(3)} kg in 4 s)`, on[0] > 0 && burnt > 0.01 && on.every(Number.isFinite), on.slice(0, 3).join());
  check(`4. fuel use off: it stays (${off[0].toFixed(3)} kg)`, off[0] > 0 && off[0] === off[off.length - 1], `${off[0]} ${off[off.length - 1]}`);
}

// ---- 5. through the worker

async function throughWorker(): Promise<void> {
  const g = await glue();
  const ch = new MessageChannel();
  const caps = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate: (b) => WebAssembly.validate(b), hardwareConcurrency: 8 });
  createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, {
    loadOptions: {
      capabilities: caps,
      threads: 1,
      importModule: async (url: string) => {
        if (!url.endsWith(ST_GLUE)) throw new Error(`unexpected glue ${url}`);
        return {
          WasmSimWorld: g.WasmSimWorld,
          default: async () => undefined,
          abi_total_bytes: () => g.abi_total_bytes(),
          abi_layout_fingerprint_hex: () => g.abi_layout_fingerprint_hex(),
        } as unknown as SimWasmModule;
      },
    },
    close: () => ch.port2.close(),
  });
  const worker: WorkerLike = { postMessage: (m, t) => ch.port1.postMessage(m, t as never), onmessage: null, onerror: null, terminate: () => ch.port1.close() };
  ch.port1.onmessage = (ev) => worker.onmessage?.({ data: ev.data });
  const t = new WasmWorkerTransport({ createWorker: () => worker, shared: false, autoStep: false, load: { forceMode: "st" } });
  try {
    await t.init();
    const s = newV4SessionState();
    wetState(s);
    s.rules = "drs-rear";
    const out: V4SessionInput[] = [{ type: "setWind", windXMs: 1, windZMs: 2 }, { type: "setLiveControls", carIdx: 0, json: JSON.stringify({ brakeBiasPct: 57.5, engineMap: 3, absLevel: 2 }) }];
    new V4SessionSync(0).collect(s, "full", 0, out);
    const applied: boolean[] = [];
    for (const m of out) applied.push(await t.sessionInput(m));
    check(`5. ${out.length} inputs through the worker, every one applied`, applied.length === out.length && applied.every(Boolean), applied.join());
    let refused = false;
    try {
      await t.sessionInput({ type: "setDamageLevel", carIdx: 0, level: "heavy" as V4DamageLevel });
    } catch {
      refused = true;
    }
    check("5. a malformed input is refused by the worker", refused);
    await t.spawnCar(0, VEHICLE_CODE_AMG_GT3, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 20 });
    const fuelAndRealism = [
      await t.sessionInput({ type: "setRaceFuel", carIdx: 0, needKg: 40, ownOffset: true }),
      await t.sessionInput({ type: "setRaceFuel", carIdx: 0, needKg: null, ownOffset: false }),
      await t.sessionInput({ type: "setSimRealism", json: JSON.stringify("standard") }),
    ];
    check("5. a race's load (and none) and the realism through the worker, applied", fuelAndRealism.every(Boolean), fuelAndRealism.join());
    const cov = await t.v4Coverage(0);
    check("5. v4Coverage answers through the worker", cov !== null && cov.v4 === true, JSON.stringify(cov));
  } catch (e) {
    check("5. the worker path runs", false, String(e));
  } finally {
    await t.dispose();
    ch.port1.close();
    ch.port2.close();
  }
}

async function main(): Promise<void> {
  syncChecks();
  raceFuelRealismChecks();
  if (!existsSync(ST_WASM) || !existsSync(path.join(ROOT, `public/tracks/${TRACK}/track_data.json`))) {
    check("the st build and the local circuit are here (bash scripts/build-wasm.sh; npm run fetch-dev-content)", false);
  } else {
    await everyCar();
    await refusals();
    await fuelOnHud();
    await throughWorker();
    await tsCarReports();
    await worldRaceFuel();
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

void main();
