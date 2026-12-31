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
 *  6. A race's fuel load and the realism: the sync sends the load only to a car on the grid, again after each spawn,
 *     and the realism once, always "full"; the TS car reports the load and full realism's garage cold start whatever its
 *     own realism (`v4SessionState`); the world puts the race's load in the car (the HUD's fuel) and takes it out, and
 *     takes "full".
 *  7. The sky, the road's surface and a pit stop's work: none is sent before the page gives it; the sky waits for a
 *     step and for `SKY_MIN_MS`; the surface goes in order (preset, hold, restart), the restart again only when the
 *     page's road starts over; each routes to its entry point on a world that has it, the parser refuses a bad one,
 *     today's st build answers each false (no entry point yet: nothing stubbed); the sunlight model.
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
import { SURFACE_GRIP_PRESETS } from "./sim/track-evolution";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "./track-data";
import { HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_TOTAL_BYTES, SimSharedHeader } from "./sim/transport/abi";
import { applySessionInput, sessionInputOf, type V4SessionInput, type WasmSessionWorld } from "./sim/transport/session-inputs";
import { solarIrradianceWm2, sunElevationDeg, sunPosition } from "./sim/weather";
import { serializeCarConfigEnvelopeJson, serializeLiveControlsJson } from "./v4-aids-serializer";
import { VEHICLE_CODE_AMG_GT3, vehicleCodeOf } from "./sim/transport/vehicle-codes";
import { ST_GLUE, detectWasmCapabilities, type SimWasmModule, type WasmSimWorldLike } from "./sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./sim/transport/wasm-sim-worker";
import { WasmWorkerTransport, type WorkerLike } from "./sim/transport/wasm-worker-transport";
import { SIM_REALISM_FLAGS } from "./sim/sim-realism";
import { realismInForce, v4PhysicsRequested } from "./sim/v4-realism";
import { circuitJson, evenRoad, newV4SessionState, RAIN_STEP, SKY_MIN_MS, SKY_STEP, V4_REALISM_JSON, V4SessionSync, WEATHER_MIN_MS, type V4DamageLevel, type V4SessionState } from "./v4-session-inputs";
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

type World = WasmSimWorldLike & WasmSessionWorld & { spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void; init_track_evolution?(lengthM: number, baseC: number): void };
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
  check("1. the first collect sends every input but the weather, in order", types(out) === "setSimRealism,setOvertakingRules,setFuelUse,setDamageLevel,setTyres,setAero,setRaceSession,setRaceControl", types(out));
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
  check("1. after reset: everything again, the weather too", types(out) === "setSimRealism,setOvertakingRules,setFuelUse,setDamageLevel,setTyres,setAero,setRaceSession,setRaceControl,setWeather", types(out));
  const c = JSON.parse(circuitJson({ lapLengthM: 1000, drsZones: [{ id: "d1", detection: 10, start: 20, end: 300 }], straightZones: [{ start: 20, end: 300 }], brakeAheadM: Float32Array.from([12.34, Infinity, -1]), ersCircuit: null }));
  check("1. the circuit's text: braking Infinity as null, rounded, never negative", c.brakeAheadM.join() === "12.3,,0" && c.brakeAheadM[1] === null && c.ersCircuit === null, JSON.stringify(c.brakeAheadM));
  const base = { lapLengthM: 1000, drsZones: [], straightZones: [], brakeAheadM: null, ersCircuit: null };
  const limits = [undefined, 60, 0, 401, Number.NaN].map((pitLimitKmh) => JSON.parse(circuitJson({ ...base, pitLimitKmh })).pitLimitKmh);
  check("1. the circuit's pit limit: the page's, null outside the sim's (0, 400] km/h or without one", limits.join() === ",60,,," && limits[0] === null && limits[2] === null, JSON.stringify(limits));
}

// ---- 6. race fuel and realism (the sync and the TS car; the world's part runs with 5)

function raceFuelRealismChecks(): void {
  const s = newV4SessionState();
  const sync = new V4SessionSync(0);
  const out: V4SessionInput[] = [];
  s.raceFuelNeedKg = 42.5;
  s.raceFuelOwnOffset = true;
  sync.collect(s, "full", 0, out);
  const realism = out.find((m) => m.type === "setSimRealism") as { json: string } | undefined;
  check("6. the realism once, first, always full; no race's load before a spawn", out[0]?.type === "setSimRealism" && realism?.json === '"full"' && !types(out).includes("setRaceFuel"), `${types(out)} ${realism?.json}`);
  out.length = 0;
  sync.spawning();
  sync.spawned();
  sync.collect(s, "full", 32, out);
  const fuel = out[0] as Extract<V4SessionInput, { type: "setRaceFuel" }> | undefined;
  check("6. spawned: the race's load alone, in kg, the garage's change moving it (the realism not again)", types(out) === "setRaceFuel" && fuel?.needKg === 42.5 && fuel.ownOffset === true, JSON.stringify(out));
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
}

function realismUnderV4(): void {
  check("6. V4 is the physics whatever the address says", [undefined, null, "", "?sim=ts", "?sim=main", "?sim=worker", "?v4wait=1", "?sim=v4", "?a=1&sim=sidecar", "?sim=wasm-mt", "?sim=wasm-st"].every((s) => v4PhysicsRequested(s)));
  check("6. the realism in force: full under V4 whatever is chosen, the choice otherwise", realismInForce("casual", true) === "full" && realismInForce("standard", true) === "full" && realismInForce("casual", false) === "casual");
}

async function tsCarReports(): Promise<void> {
  const track = getActiveTrackData(1200);
  const car = createVehicleSim("amg-gt3", track, null);
  const s = newV4SessionState();
  car.setSimRealism?.(SIM_REALISM_FLAGS.casual);
  car.resetToStartGrid();
  car.setRaceFuel?.({ needKg: 37.25, ownOffset: true });
  car.v4SessionState!(s);
  check("6. the TS car reports the race's load", s.raceFuelNeedKg === 37.25 && s.raceFuelOwnOffset, JSON.stringify({ need: s.raceFuelNeedKg, own: s.raceFuelOwnOffset }));
  check("6. on casual, a standing start from the garage is still full realism's cold one for V4", s.coldGarageStart === true);
  car.resetToStartGrid(true);
  car.v4SessionState!(s);
  check("6. a flying start: no cold start", s.coldGarageStart === false);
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
  const err3 = applyAll(w, [{ type: "setSimRealism", json: V4_REALISM_JSON }]);
  check("6. the world takes full realism", err3 === null, err3 ?? "");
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
    // The coverage readout carries the tyres' construction V4 runs a car on (by its carId: its envelope's)
    const built: string[] = [];
    for (const [i, car] of (["amg-gt3", "porsche-934-rsr", "vw-scirocco-gtx", "lc26"] as const).entries()) {
      await t.registerCarConfigJson(vehicleCodeOf(car), serializeCarConfigEnvelopeJson(car));
      await t.spawnCar(i + 1, vehicleCodeOf(car), { x: 10 * (i + 1), y: 0, z: 0, yawRad: 0, speedMs: 0 });
      const c = await t.v4Coverage(i + 1);
      built.push(String((c?.calibration as { tyreConstruction?: unknown } | undefined)?.tyreConstruction));
    }
    check("5. v4Coverage's tyreConstruction: radialSlick, biasSlick, treaded, f1Slick", built.join() === "radialSlick,biasSlick,treaded,f1Slick", built.join());
  } catch (e) {
    check("5. the worker path runs", false, String(e));
  } finally {
    await t.dispose();
    ch.port1.close();
    ch.port2.close();
  }
}

// ---- 7. sky, surface, pit service

function skySurfaceChecks(): void {
  const s = newV4SessionState();
  const sync = new V4SessionSync(0);
  const out: V4SessionInput[] = [];
  const newTypes = ["setSky", "setTrackSurface", "holdFullGrip", "resetTrackEvolution", "servicePit"];
  sync.collect(s, "off", 0, out);
  check("7. no sky and no surface sent before the page gives them", !out.some((m) => newTypes.includes(m.type)), types(out));
  s.hasSky = true;
  s.solarWm2 = 412.34;
  s.cloud = 0.3;
  s.humidity = 0.45;
  s.airC = 24.5;
  out.length = 0;
  sync.collect(s, "off", 10, out);
  const sky = out.find((m) => m.type === "setSky");
  check("7. the first sky goes at once, rounded", types(out) === "setSky" && sky?.type === "setSky" && sky.solarWm2 === 412.3 && sky.cloud === 0.3 && sky.humidity === 0.45 && sky.airC === 24.5, JSON.stringify(out));
  s.solarWm2 += SKY_STEP.solarWm2 * 3;
  out.length = 0;
  sync.collect(s, "off", 10 + SKY_MIN_MS - 1, out);
  check("7. a moved sky waits for SKY_MIN_MS", out.length === 0, types(out));
  out.length = 0;
  sync.collect(s, "off", 10 + SKY_MIN_MS, out);
  check("7. ...then goes", types(out) === "setSky", types(out));
  s.solarWm2 += SKY_STEP.solarWm2 / 2;
  s.airC += SKY_STEP.airC / 2;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  check("7. a sky moved less than a step does not go", out.length === 0, types(out));
  s.surfacePreset = "green";
  s.surfaceTimeScale = 2;
  s.roadRestarts = 3;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  const surf = out.find((m) => m.type === "setTrackSurface");
  check("7. the first surface: preset and rate, the hold, then the road started over", types(out) === "setTrackSurface,holdFullGrip,resetTrackEvolution" && surf?.type === "setTrackSurface" && surf.json === JSON.stringify({ preset: "green", timeScale: 2 }), `${types(out)} ${JSON.stringify(surf)}`);
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  check("7. nothing again while nothing changes", out.length === 0, types(out));
  s.roadRestarts = 4;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  check("7. the page's road starts over: V4's road alone starts over", types(out) === "resetTrackEvolution", types(out));
  s.fullGripHeld = true;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  const hold = out[0];
  check("7. a time trial's hold alone", types(out) === "holdFullGrip" && hold?.type === "holdFullGrip" && hold.on === true, JSON.stringify(out));
  s.surfacePreset = "heavy";
  s.roadRestarts = 5;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  check("7. new conditions: the preset, then the restart", types(out) === "setTrackSurface,resetTrackEvolution", types(out));
  s.roadEven = true;
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  const even = out[0];
  check("7. an even road: the surface alone, saying so", types(out) === "setTrackSurface" && even?.type === "setTrackSurface" && even.json === JSON.stringify({ preset: "heavy", timeScale: 2, even: true }), JSON.stringify(out));
  // Rain on it: none is told of an even road or one held at full grip, so neither's messages move
  const rained = (rain: number): string => {
    s.rain = rain;
    out.length = 0;
    sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
    return out.map((m) => (m.type === "setTrackSurface" ? m.json : m.type)).join();
  };
  const evenRain = rained(0.4);
  s.fullGripHeld = false;
  s.roadEven = false;
  const road = (rain?: number): string => JSON.stringify({ preset: "heavy", timeScale: 2, ...(rain === undefined ? {} : { rain }) });
  const [starts, drifts, moves, stops, never] = [rained(0.4), rained(0.4 + RAIN_STEP / 2), rained(0.4 + RAIN_STEP * 1.5), rained(0), rained(NaN)];
  check("7. rain on an even road isn't sent", evenRain === "", evenRain);
  check(
    "7. on another it goes with the surface: as it starts, when it has moved past a step and as it stops",
    starts === `${road(0.4)},holdFullGrip` && drifts === "" && moves === road(0.43) && stops === road() && never === "",
    [starts, drifts, moves, stops, never].join(" | ")
  );
  s.fullGripHeld = true;
  check(
    "7. the road is even in practice on the usual rubber or more, and never in a race or qualifying",
    SURFACE_GRIP_PRESETS.every((p) => evenRoad(true, p) === ["natural", "heavy", "saturated"].includes(p) && !evenRoad(false, p)),
    SURFACE_GRIP_PRESETS.filter((p) => evenRoad(true, p)).join()
  );
  sync.reset();
  out.length = 0;
  sync.collect(s, "off", 10 + 3 * SKY_MIN_MS, out);
  check("7. a new world: sky and surface sent again, the road started over", ["setSky", "setTrackSurface", "holdFullGrip", "resetTrackEvolution"].every((t) => out.some((m) => m.type === t)), types(out));

  // Routing: a world with the entry points gets each call; one without answers false
  const calls: string[] = [];
  const full: WasmSessionWorld = {
    set_sky: (a, b, c, d) => void calls.push(`sky ${a} ${b} ${c} ${d}`),
    set_track_surface_json: (j) => void calls.push(`surface ${j}`),
    hold_full_grip: (on) => void calls.push(`hold ${on}`),
    reset_track_evolution: () => void calls.push("reset"),
    pit_service_json: (car, j) => void calls.push(`pit ${car} ${j}`),
  };
  const pit = JSON.stringify({ newSet: true, compound: "medium", repair: false });
  const msgs: V4SessionInput[] = [
    { type: "setSky", solarWm2: 800, cloud: 0.1, humidity: 0.5, airC: 30 },
    { type: "setTrackSurface", json: JSON.stringify({ preset: "natural", timeScale: 1 }) },
    { type: "holdFullGrip", on: false },
    { type: "resetTrackEvolution" },
    { type: "servicePit", carIdx: 0, json: pit },
  ];
  const routed = msgs.every((m) => applySessionInput(full, m));
  check("7. each routes to its entry point", routed && calls.join("|") === `sky 800 0.1 0.5 30|surface {"preset":"natural","timeScale":1}|hold false|reset|pit 0 ${pit}`, calls.join("|"));
  check("7. a world without them: false, nothing done", msgs.every((m) => applySessionInput({}, m) === false));
  const parsed = msgs.map((m) => sessionInputOf({ ...m } as Record<string, unknown>));
  check("7. the parser takes each as sent", parsed.every((p, i) => JSON.stringify(p) === JSON.stringify(msgs[i])), JSON.stringify(parsed));
  const bad: Record<string, unknown>[] = [
    { type: "setSky", solarWm2: -1, cloud: 0, humidity: 0, airC: 20 },
    { type: "setSky", solarWm2: 100, cloud: 1.2, humidity: 0, airC: 20 },
    { type: "setSky", solarWm2: 100, cloud: 0, humidity: 0.5, airC: NaN },
    { type: "setTrackSurface", json: "" },
    { type: "holdFullGrip", on: 1 },
    { type: "servicePit", carIdx: 20, json: pit },
    { type: "servicePit", carIdx: 0 },
  ];
  check("7. the parser refuses a bad one", bad.every((m) => sessionInputOf(m) === null), JSON.stringify(bad.map((m) => sessionInputOf(m))));

  // The sunlight sent: none with the sun down, ~1 kW/m² overhead on a clear day, a quarter under full cloud
  const overhead = solarIrradianceWm2(90, 0);
  check(`7. sunlight: 0 at night, ${overhead.toFixed(0)} W/m² overhead and clear, x0.25 under full cloud, rising with the sun`, solarIrradianceWm2(-5, 0) === 0 && solarIrradianceWm2(0, 0) === 0 && overhead > 1000 && overhead < 1100 && Math.abs(solarIrradianceWm2(90, 1) / overhead - 0.25) < 1e-12 && solarIrradianceWm2(30, 0) < solarIrradianceWm2(60, 0) && solarIrradianceWm2(30, 0.5) < solarIrradianceWm2(30, 0));
  check("7. the sun's elevation read with nothing allocated is sunPosition's", [0, 6, 9.5, 12, 15.25, 18, 21].every((h) => sunElevationDeg(h) === sunPosition(h).elevationDeg));

  // Circuit sector gates (`sectorStartsM`): included only when 0 < s2 < s3 < lapLengthM
  const baseCircuit = { lapLengthM: 5000, drsZones: [], straightZones: [], brakeAheadM: null, ersCircuit: null };
  const validCircuit = JSON.parse(circuitJson({ ...baseCircuit, sectorStartsM: [1500, 3200] })) as { sectorStartsM?: [number, number] };
  const absentCircuit = JSON.parse(circuitJson(baseCircuit)) as { sectorStartsM?: unknown };
  const invalidCircuitA = JSON.parse(circuitJson({ ...baseCircuit, sectorStartsM: [0, 3200] })) as { sectorStartsM?: unknown };
  const invalidCircuitB = JSON.parse(circuitJson({ ...baseCircuit, sectorStartsM: [3500, 3200] })) as { sectorStartsM?: unknown };
  const invalidCircuitC = JSON.parse(circuitJson({ ...baseCircuit, sectorStartsM: [1500, 5000] })) as { sectorStartsM?: unknown };
  check(
    "7. circuitJson includes sectorStartsM when 0 < s2 < s3 < lapLengthM and omits otherwise",
    validCircuit.sectorStartsM?.[0] === 1500 &&
      validCircuit.sectorStartsM?.[1] === 3200 &&
      !("sectorStartsM" in absentCircuit) &&
      !("sectorStartsM" in invalidCircuitA) &&
      !("sectorStartsM" in invalidCircuitB) &&
      !("sectorStartsM" in invalidCircuitC),
    JSON.stringify({ validCircuit, absentCircuit, invalidCircuitA, invalidCircuitB, invalidCircuitC })
  );
}

async function todaysWorldTakesThem(): Promise<void> {
  const g = await glue();
  const pitJson = JSON.stringify({ newSet: true, compound: "soft", repair: true });
  const msgs: V4SessionInput[] = [
    { type: "setSky", solarWm2: 800, cloud: 0.1, humidity: 0.5, airC: 30 },
    { type: "setTrackSurface", json: JSON.stringify({ preset: "natural", timeScale: 1, even: true }) },
    { type: "holdFullGrip", on: false },
    { type: "resetTrackEvolution" },
    { type: "servicePit", carIdx: 0, json: pitJson },
  ];
  const answer = (w: WasmSessionWorld, m: V4SessionInput): string => {
    try {
      return String(applySessionInput(w, m));
    } catch (e) {
      return `refused: ${String(e)}`;
    }
  };
  // A bare world: the sky and the surface are kept for later; the road's restart and a pit stop need what they act on
  const bare = msgs.map((m) => answer(new g.WasmSimWorld() as unknown as WasmSessionWorld, m));
  check(
    "7. today's st build has each entry point: a bare world takes the sky, surface and hold, refuses a restart with no evolution and a stop with no car",
    bare.slice(0, 3).join() === "true,true,true" && /^refused: .*evolution/.test(bare[3]) && /^refused: .*car/.test(bare[4]),
    bare.join(" | ")
  );
  // A world with the road evolving and a car on the grid takes all five, and a bad stop (a compound with no new set) is refused
  const w = new g.WasmSimWorld() as unknown as World;
  w.init_track_evolution?.(3000, 41);
  w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 30);
  const full = msgs.map((m) => answer(w, m));
  const bad = answer(w, { type: "servicePit", carIdx: 0, json: JSON.stringify({ newSet: false, compound: "soft", repair: false }) });
  const fuel = answer(w, { type: "servicePit", carIdx: 0, json: JSON.stringify({ newSet: true, repair: false, fuelKg: 10 }) });
  check("7. with a car and an evolution: all five taken", full.every((a) => a === "true"), full.join(" | "));
  check("7. a compound without a new set is refused by the sim, and additive fuel is taken", bad.startsWith("refused") && fuel === "true", `${bad} | ${fuel}`);
}

async function main(): Promise<void> {
  syncChecks();
  raceFuelRealismChecks();
  realismUnderV4();
  skySurfaceChecks();
  if (!existsSync(ST_WASM) || !existsSync(path.join(ROOT, `public/tracks/${TRACK}/track_data.json`))) {
    check("the st build and the local circuit are here (bash scripts/build-wasm.sh; npm run fetch-dev-content)", false);
  } else {
    await everyCar();
    await refusals();
    await fuelOnHud();
    await throughWorker();
    await tsCarReports();
    await worldRaceFuel();
    await todaysWorldTakesThem();
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

void main();
