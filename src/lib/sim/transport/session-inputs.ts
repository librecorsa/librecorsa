/**
 * What the session tells the V4 sim beside the car's config, setup and driver layer: the circuit, the air and wind,
 * the session's realism, and per grid place the weather, tyres, aero package, race session, fuel use, a race's fuel
 * load, overtaking aids, damage level and the cockpit dials turned while driving (brake bias, engine map, ERS mode, aid
 * levels, the differential). One
 * message per input, with the name the native sidecar reads (crates/lc-desktop/src/sidecar.rs) and the WASM worker
 * reads the same; the JSON bodies are crates/lc-ai's (`circuit.rs`, `session.rs`), which refuse a field they don't
 * know.
 *
 * A world from a build without an entry point answers its input false (nothing done) and the page says so once; a
 * refusal throws the sim's own error (a road restart with no evolution running, a pit stop with no car there).
 *
 * Worker-safe: no DOM, no three.js.
 */

export type V4SessionInput =
  /** `{lapLengthM, drsZones?, straightZones?, brakeAheadM?, ersCircuit?}` (`load_circuit_json`) */
  | { type: "loadCircuit"; json: string }
  /** The circuit's air at 27 °C (kg/m³; `set_air_density`) */
  | { type: "setAirDensity"; rho: number }
  /** The wind for every car without weather of its own (m/s, world x and z; `set_wind`) */
  | { type: "setWind"; windXMs: number; windZMs: number }
  | { type: "setOvertakingRules"; carIdx: number; rules: "none" | "drs-rear" | "straight-mode-2026" }
  | { type: "setFuelUse"; carIdx: number; on: boolean }
  /**
   * A race's fuel in the car (kg; `set_race_fuel`, the TS's `setRaceFuel`): `needKg` null takes it out and fills the
   * garage's load. A spawn fills the garage's load, so it is sent again after each
   */
  | { type: "setRaceFuel"; carIdx: number; needKg: number | null; ownOffset: boolean }
  /**
   * Every car's realism, now and spawned later (`set_sim_realism_json`): `"casual"` | `"standard"` | `"full"` or
   * `{tyreWearScale, thermalGripScale, fuelUse, coldGarageStart, wetSeverity}`
   */
  | { type: "setSimRealism"; json: string }
  /** `{waterMm, wetness, ambientC, wheelWaterMm?, windVxMs?, windVzMs?, lowGrip?, lineWaterMm?, trackTempC?}` */
  | { type: "setWeather"; carIdx: number; json: string }
  /** `{compound?, coldGarageStart?, coldPressurePsi?: {fl, fr, rl, rr}, camberDeg?: {front, rear}}` */
  | { type: "setTyres"; carIdx: number; json: string }
  /** `{packageDeg: [front, rear]}` */
  | { type: "setAero"; carIdx: number; json: string }
  /** `{inRace?, timeTrial?}` */
  | { type: "setRaceSession"; carIdx: number; json: string }
  /**
   * `{aidsLocked?, safetyCar?, pitLane?, autoOvertake?, detectionOk?}`: race control's calls on a car, its verdict for a
   * detection point crossed now (null: none, which takes the last back), and the car's Automatic Overtake (a patch)
   */
  | { type: "setRaceControl"; carIdx: number; json: string }
  | { type: "setDamageLevel"; carIdx: number; level: "off" | "reduced" | "full" }
  /**
   * `{brakeBiasPct?, brakeBiasRangePct?, engineMap?, ersMode?, tcLevel?, tc2Level?, tcSlipAngleLevel?, absLevel?,
   * diffEntry?, diffMid?, diffExit?}` (`set_live_controls_json`): on the car at once, kept for the place
   */
  | { type: "setLiveControls"; carIdx: number; json: string }
  /**
   * The sky over the circuit, for its road's heat (`set_sky`): sunlight on level ground after the cloud (W/m²), cloud
   * cover and the air's relative humidity (0..1), the air's temperature (°C)
   */
  | { type: "setSky"; solarWm2: number; cloud: number; humidity: number; airC: number }
  /**
   * The road's rubber at a start, how fast it evolves, whether it is even and how hard it rains on it (0..1, absent: not
   * at all) (`set_track_surface_json`): `{preset, timeScale, even?, rain?}`
   */
  | { type: "setTrackSurface"; json: string }
  /** The road held at full grip, or let go (`hold_full_grip`) */
  | { type: "holdFullGrip"; on: boolean }
  /** The road starts over at its preset's rubber, no marbles, the asphalt at its base temperature (`reset_track_evolution`) */
  | { type: "resetTrackEvolution" }
  /** A pit stop's work on a car (`pit_service_json`): `{newSet, compound, repair}` */
  | { type: "servicePit"; carIdx: number; json: string }
  /**
   * Online: the other players' cars against car 0 (`set_remote_cars`): 19 cars of 16 numbers each
   * (`REMOTE_FEED_FLOATS`, sim/v4-remote-cars.ts), tag 0 for an empty slot; latched at the next step batch
   */
  | { type: "setRemoteCars"; feed: Float32Array };

export type V4SessionInputType = V4SessionInput["type"];

/** `setRemoteCars`'s length: 19 cars of 16 numbers (sim/v4-remote-cars.ts `REMOTE_FEED_FLOATS`, crates/lc-ai `world/remote.rs`) */
export const REMOTE_FEED_LEN = 304;

export const V4_SESSION_INPUT_TYPES: readonly V4SessionInputType[] = [
  "loadCircuit",
  "setAirDensity",
  "setWind",
  "setOvertakingRules",
  "setFuelUse",
  "setRaceFuel",
  "setSimRealism",
  "setWeather",
  "setTyres",
  "setAero",
  "setRaceSession",
  "setRaceControl",
  "setDamageLevel",
  "setLiveControls",
  "setSky",
  "setTrackSurface",
  "holdFullGrip",
  "resetTrackEvolution",
  "servicePit",
  "setRemoteCars",
];

export const isV4SessionInputType = (t: unknown): t is V4SessionInputType => typeof t === "string" && (V4_SESSION_INPUT_TYPES as readonly string[]).includes(t);

/** The `WasmSimWorld` methods behind the inputs (crates/lc-wasm); each optional: an older build lacks them */
export interface WasmSessionWorld {
  load_circuit_json?(json: string): void;
  set_air_density?(rho: number): void;
  set_wind?(windXMs: number, windZMs: number): void;
  set_overtaking_rules?(carIdx: number, rules: string): void;
  set_fuel_use?(carIdx: number, on: boolean): void;
  set_race_fuel?(carIdx: number, needKg: number | null | undefined, ownOffset: boolean): void;
  set_sim_realism_json?(json: string): void;
  set_weather_json?(carIdx: number, json: string): void;
  set_tyres_json?(carIdx: number, json: string): void;
  set_aero_json?(carIdx: number, json: string): void;
  set_race_session_json?(carIdx: number, json: string): void;
  set_race_control_json?(carIdx: number, json: string): void;
  set_damage_level?(carIdx: number, level: string): void;
  set_live_controls_json?(carIdx: number, json: string): void;
  set_sky?(solarWm2: number, cloud: number, humidity: number, airC: number): void;
  set_track_surface_json?(json: string): void;
  hold_full_grip?(on: boolean): void;
  reset_track_evolution?(): void;
  pit_service_json?(carIdx: number, json: string): void;
  set_remote_cars?(feed: Float32Array): void;
  v4_coverage_json?(carIdx: number): string;
}

/**
 * One input onto a world. False: this build has no entry point for it (nothing done); a refusal throws (the world's
 * own error)
 */
export function applySessionInput(w: WasmSessionWorld, m: V4SessionInput): boolean {
  switch (m.type) {
    case "loadCircuit":
      return w.load_circuit_json ? (w.load_circuit_json(m.json), true) : false;
    case "setAirDensity":
      return w.set_air_density ? (w.set_air_density(m.rho), true) : false;
    case "setWind":
      return w.set_wind ? (w.set_wind(m.windXMs, m.windZMs), true) : false;
    case "setOvertakingRules":
      return w.set_overtaking_rules ? (w.set_overtaking_rules(m.carIdx, m.rules), true) : false;
    case "setFuelUse":
      return w.set_fuel_use ? (w.set_fuel_use(m.carIdx, m.on), true) : false;
    case "setRaceFuel":
      return w.set_race_fuel ? (w.set_race_fuel(m.carIdx, m.needKg, m.ownOffset), true) : false;
    case "setSimRealism":
      return w.set_sim_realism_json ? (w.set_sim_realism_json(m.json), true) : false;
    case "setWeather":
      return w.set_weather_json ? (w.set_weather_json(m.carIdx, m.json), true) : false;
    case "setTyres":
      return w.set_tyres_json ? (w.set_tyres_json(m.carIdx, m.json), true) : false;
    case "setAero":
      return w.set_aero_json ? (w.set_aero_json(m.carIdx, m.json), true) : false;
    case "setRaceSession":
      return w.set_race_session_json ? (w.set_race_session_json(m.carIdx, m.json), true) : false;
    case "setRaceControl":
      return w.set_race_control_json ? (w.set_race_control_json(m.carIdx, m.json), true) : false;
    case "setDamageLevel":
      return w.set_damage_level ? (w.set_damage_level(m.carIdx, m.level), true) : false;
    case "setLiveControls":
      return w.set_live_controls_json ? (w.set_live_controls_json(m.carIdx, m.json), true) : false;
    case "setSky":
      return w.set_sky ? (w.set_sky(m.solarWm2, m.cloud, m.humidity, m.airC), true) : false;
    case "setTrackSurface":
      return w.set_track_surface_json ? (w.set_track_surface_json(m.json), true) : false;
    case "holdFullGrip":
      return w.hold_full_grip ? (w.hold_full_grip(m.on), true) : false;
    case "resetTrackEvolution":
      return w.reset_track_evolution ? (w.reset_track_evolution(), true) : false;
    case "servicePit":
      return w.pit_service_json ? (w.pit_service_json(m.carIdx, m.json), true) : false;
    case "setRemoteCars":
      return w.set_remote_cars ? (w.set_remote_cars(m.feed), true) : false;
  }
}

/** A message's fields checked as an input (the worker's guard against a malformed request); null when it is not one */
export function sessionInputOf(m: Record<string, unknown>): V4SessionInput | null {
  const t = m.type;
  if (!isV4SessionInputType(t)) return null;
  const car = m.carIdx;
  const carOk = typeof car === "number" && Number.isInteger(car) && car >= 0 && car < 20;
  const json = typeof m.json === "string" && m.json.length > 0;
  const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
  switch (t) {
    case "loadCircuit":
      return json ? { type: t, json: m.json as string } : null;
    case "setAirDensity":
      return fin(m.rho) && m.rho > 0 ? { type: t, rho: m.rho } : null;
    case "setWind":
      return fin(m.windXMs) && fin(m.windZMs) ? { type: t, windXMs: m.windXMs, windZMs: m.windZMs } : null;
    case "setOvertakingRules":
      return carOk && (m.rules === "none" || m.rules === "drs-rear" || m.rules === "straight-mode-2026") ? { type: t, carIdx: car as number, rules: m.rules } : null;
    case "setFuelUse":
      return carOk && typeof m.on === "boolean" ? { type: t, carIdx: car as number, on: m.on } : null;
    case "setRaceFuel":
      return carOk && (m.needKg === null || (fin(m.needKg) && m.needKg >= 0)) && typeof m.ownOffset === "boolean"
        ? { type: t, carIdx: car as number, needKg: m.needKg, ownOffset: m.ownOffset }
        : null;
    case "setSimRealism":
      return json ? { type: t, json: m.json as string } : null;
    case "setWeather":
    case "setTyres":
    case "setAero":
    case "setRaceSession":
    case "setRaceControl":
    case "setLiveControls":
      return carOk && json ? { type: t, carIdx: car as number, json: m.json as string } : null;
    case "setDamageLevel":
      return carOk && (m.level === "off" || m.level === "reduced" || m.level === "full") ? { type: t, carIdx: car as number, level: m.level } : null;
    case "setSky": {
      const unit = (x: unknown): x is number => fin(x) && x >= 0 && x <= 1;
      return fin(m.solarWm2) && m.solarWm2 >= 0 && unit(m.cloud) && unit(m.humidity) && fin(m.airC)
        ? { type: t, solarWm2: m.solarWm2, cloud: m.cloud, humidity: m.humidity, airC: m.airC }
        : null;
    }
    case "setTrackSurface":
      return json ? { type: t, json: m.json as string } : null;
    case "holdFullGrip":
      return typeof m.on === "boolean" ? { type: t, on: m.on } : null;
    case "resetTrackEvolution":
      return { type: t };
    case "servicePit":
      return carOk && json ? { type: t, carIdx: car as number, json: m.json as string } : null;
    case "setRemoteCars": {
      const feed = m.feed;
      if (!(feed instanceof Float32Array) || feed.length !== REMOTE_FEED_LEN) return null;
      for (let i = 0; i < feed.length; i++) if (!Number.isFinite(feed[i])) return null;
      return { type: t, feed };
    }
  }
}
