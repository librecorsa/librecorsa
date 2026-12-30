//! WebAssembly bindings that run the sim inside the browser worker.
//!
//! Two bundles come from this crate (`scripts/build-wasm.sh`):
//! - `lc-sim-st`: single-threaded, SIMD128, stable toolchain.
//! - `lc-sim-mt`: SIMD128 plus `wasm-threads` (rayon on Web Workers over shared
//!   memory), nightly with `-Z build-std`. Call `initThreadPool(n)` once after init.
//!
//! Both must report the same determinism and ABI digests as the native build, and step [`WasmSimWorld`] to the
//! same state and buffer bits.

#![deny(clippy::disallowed_methods)]
#![deny(unsafe_code)]

use core::fmt::Write as _;

use wasm_bindgen::prelude::*;

#[cfg(all(target_arch = "wasm32", feature = "wasm-threads"))]
pub use wasm_bindgen_rayon::init_thread_pool;

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// SHA-256 (lowercase hex) of the 10,000-vector lc-math determinism golden.
#[wasm_bindgen]
#[must_use]
pub fn determinism_golden_hex() -> String {
    hex(&lc_math::determinism_golden_digest())
}

/// SHA-256 (lowercase hex) of the lc-sim ABI layout fingerprint text.
#[wasm_bindgen]
#[must_use]
pub fn abi_layout_fingerprint_hex() -> String {
    hex(&lc_sim::abi::layout_fingerprint_sha256())
}

/// Bytes the TS side must allocate for the shared sim buffer.
#[wasm_bindgen]
#[must_use]
pub fn abi_total_bytes() -> usize {
    lc_sim::abi::SAB_TOTAL_BYTES
}

/// V4's physics revision (`lc_sim::V4_PHYSICS_REVISION`): a new number whenever how a V4 car drives changes.
#[wasm_bindgen]
#[must_use]
pub fn v4_physics_revision() -> u32 {
    lc_sim::V4_PHYSICS_REVISION
}

/// Whether this bundle was built with the `wasm-threads` feature.
#[wasm_bindgen]
#[must_use]
pub fn wasm_has_threads() -> bool {
    cfg!(feature = "wasm-threads")
}

fn js_err(e: &lc_ai::WorldError) -> JsValue {
    JsValue::from_str(&e.to_string())
}

/// The sim world the worker steps (`WasmSimWorldLike` in `wasm-loader.ts`): an [`lc_ai::SimWorld`] on flat ground
/// until a track is loaded. Every method is a thin wrapper; the logic and its errors are the world's.
#[wasm_bindgen]
pub struct WasmSimWorld {
    world: lc_ai::SimWorld,
    /// Flashback's snapshots (empty until saved).
    snapshots: lc_ai::world::SnapshotRing,
}

/// The ring's slots until the page sets another count: the tiered ring's 60 + 80.
pub const DEFAULT_SNAPSHOT_SLOTS: usize = 140;

impl Default for WasmSimWorld {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmSimWorld {
    /// An empty world on flat ground at y = 0 whose cars run the V4 physics.
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self { world: lc_ai::SimWorld::on_flat_ground(), snapshots: lc_ai::world::SnapshotRing::new(DEFAULT_SNAPSHOT_SLOTS) }
    }

    /// An empty world on flat ground at y = 0 whose cars run the V3 physics.
    #[must_use]
    pub fn new_v3() -> Self {
        Self { world: lc_ai::SimWorld::on_flat_ground_v3(), snapshots: lc_ai::world::SnapshotRing::new(DEFAULT_SNAPSHOT_SLOTS) }
    }

    /// The circuit's ground (`LCTG` v1).
    ///
    /// # Errors
    /// The blob does not decode.
    pub fn load_track_lctg(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        self.world.load_track_lctg(bytes).map_err(|e| js_err(&e))
    }

    /// The circuit's ground as `load_track_lctg` takes it, from an `LCTG` v1 blob's head (`encodeTrackColliderHead`:
    /// header, layer table and names) and its arrays. Each array is copied into this memory once and kept there; a
    /// blob is in it twice while it is decoded, and the memory a build has grown to is never given back.
    ///
    /// # Errors
    /// The head and the arrays do not make a collider.
    #[allow(clippy::too_many_arguments)]
    pub fn load_track_parts(
        &mut self,
        head: &[u8],
        tris: Vec<f32>,
        tri_layer: Vec<u8>,
        tri_uv_at: Vec<i32>,
        tri_uv: Vec<f32>,
        tri_normal: Vec<f32>,
        tri_vert_normal: Vec<f32>,
        cell_start: Vec<u32>,
        cell_tris: Vec<u32>,
        cell_split: Vec<i32>,
        cell_split_k: Vec<u8>,
    ) -> Result<(), JsValue> {
        let parts = lc_ai::world::ColliderParts {
            tris,
            tri_layer,
            tri_uv_at,
            tri_uv,
            tri_normal,
            tri_vert_normal,
            cell_start,
            cell_tris,
            cell_split,
            cell_split_k,
        };
        self.world.load_track_parts(head, parts).map_err(|e| js_err(&e))
    }

    /// The circuit's barriers (`LCTW` v1).
    ///
    /// # Errors
    /// The blob does not decode.
    pub fn load_walls_lctw(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        self.world.load_walls_lctw(bytes).map_err(|e| js_err(&e))
    }

    /// An `LCS4` v1 chassis setup for car `car_idx` (0..19).
    ///
    /// # Errors
    /// A bad index or a setup that does not decode.
    pub fn load_setup_lcs4(&mut self, car_idx: u32, bytes: &[u8]) -> Result<(), JsValue> {
        self.world.load_setup_lcs4(car_idx as usize, bytes).map_err(|e| js_err(&e))
    }

    /// Registers the car `vehicle_code` names from its JSON, passed through as it is: a bare car config, or the
    /// envelope `{"config": {...}, "garage"?: {...}, "fuel"?: {...}, "carId"?: "lc25"}`: the car's garage tables, its
    /// profile's fuel flow and its model id, by which V4 gives a measured car its own values
    /// (`SimWorld::register_car_config_json`).
    ///
    /// # Errors
    /// The JSON is not a car config, or the envelope's garage, fuel or car id does not read.
    pub fn register_car_config_json(&mut self, vehicle_code: u32, json: &str) -> Result<(), JsValue> {
        self.world.register_car_config_json(vehicle_code, json).map_err(|e| js_err(&e))
    }

    /// The player's driver layer for grid place `car_idx` (`SimWorld::set_driver_aids`): the JSON
    /// `serializeDriverAidsJson` writes, or the flat form, as text.
    ///
    /// # Errors
    /// A bad index, or JSON that is not a driver layer.
    pub fn set_driver_aids(&mut self, car_idx: u16, json: &str) -> Result<(), JsValue> {
        self.world.set_driver_aids(usize::from(car_idx), json).map_err(|e| JsValue::from_str(&e))
    }

    /// A car of `vehicle_code` at grid place `car_idx`.
    ///
    /// # Errors
    /// A bad index, an unknown code, or a pose that is not finite.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn_car(&mut self, car_idx: u32, vehicle_code: u32, x: f64, y: f64, z: f64, yaw_rad: f64, speed_ms: f64) -> Result<(), JsValue> {
        self.world.spawn_car(car_idx as usize, vehicle_code, x, y, z, yaw_rad, speed_ms).map_err(|e| js_err(&e))
    }

    /// Starts the live track evolution: a lap of `track_length_m`, the road at `base_track_temp_c` (°C). Its 64
    /// sectors reach the shared buffer's track flux from the next call.
    pub fn init_track_evolution(&mut self, track_length_m: f64, base_track_temp_c: f64) {
        self.world.init_track_evolution(track_length_m, base_track_temp_c);
    }

    /// The road's rubber at a start, its evolution's rate, whether it is even and the rain on it
    /// (`SimWorld::set_track_surface_json`): `{preset, timeScale, even?, rain?}`.
    ///
    /// # Errors
    /// JSON that is not a surface.
    pub fn set_track_surface_json(&mut self, json: &str) -> Result<(), JsValue> {
        self.world.set_track_surface_json(json).map_err(|e| JsValue::from_str(&e))
    }

    /// Time trials: the road held at full grip, or let go (`SimWorld::hold_full_grip`).
    pub fn hold_full_grip(&mut self, on: bool) {
        self.world.hold_full_grip(on);
    }

    /// The road starts over at its preset's rubber (`SimWorld::reset_track_evolution`).
    ///
    /// # Errors
    /// No evolution running.
    pub fn reset_track_evolution(&mut self) -> Result<(), JsValue> {
        self.world.reset_track_evolution().map_err(|e| JsValue::from_str(&e))
    }

    /// The circuit as the cars are told of it (`SimWorld::load_circuit_json`): `{lapLengthM, drsZones,
    /// straightZones, brakeAheadM, ersCircuit}` as the TS session builds them, as text.
    ///
    /// # Errors
    /// JSON that is not a circuit.
    pub fn load_circuit_json(&mut self, json: &str) -> Result<(), JsValue> {
        self.world.load_circuit_json(json).map_err(|e| JsValue::from_str(&e))
    }

    /// Sets the V4 sector split gates along the lap (`s2_m` starts S2, `s3_m` starts S3; `SimWorld::set_sector_gates`).
    ///
    /// # Errors
    /// Invalid or out-of-range gate distances.
    pub fn set_sector_gates(&mut self, s2_m: f64, s3_m: f64) -> Result<(), JsValue> {
        self.world.set_sector_gates(s2_m, s3_m).map_err(|e| JsValue::from_str(&e))
    }

    /// The overtaking aids of grid place `car_idx` (`SimWorld::set_overtaking_rules`): `"straight-mode-2026"`,
    /// `"drs-rear"` or `"none"`.
    ///
    /// # Errors
    /// A bad index or name.
    pub fn set_overtaking_rules(&mut self, car_idx: u32, rules: &str) -> Result<(), JsValue> {
        self.world.set_overtaking_rules(car_idx as usize, rules).map_err(|e| JsValue::from_str(&e))
    }

    /// Whether grid place `car_idx`'s fuel burns (`SimWorld::set_fuel_use`: the realism's fuel use, or a race's fuel).
    ///
    /// # Errors
    /// A bad index.
    pub fn set_fuel_use(&mut self, car_idx: u32, on: bool) -> Result<(), JsValue> {
        self.world.set_fuel_use(car_idx as usize, on).map_err(|e| js_err(&e))
    }

    /// Restore a V4 field car's remaining fuel and whether it burns.
    ///
    /// # Errors
    /// An invalid load or a slot without a V4 field car.
    pub fn set_car_fuel(&mut self, car_idx: u32, kg: f64, burns: bool) -> Result<(), JsValue> {
        self.world.set_car_fuel(car_idx as usize, kg, burns).map_err(|e| JsValue::from_str(&e))
    }

    /// A race's fuel load in the car at grid place `car_idx` (`SimWorld::set_race_fuel`, the TS's `setRaceFuel`): `need_kg`
    /// (kg) plus, with `own_offset`, the garage's `fuelDeltaKg`, within the car's tank. `need_kg` undefined or null takes
    /// the race's load out and fills the garage's.
    ///
    /// # Errors
    /// A bad index, no car at the place, or a `need_kg` that is not finite.
    pub fn set_race_fuel(&mut self, car_idx: u32, need_kg: Option<f64>, own_offset: bool) -> Result<(), JsValue> {
        self.world.set_race_fuel(car_idx as usize, need_kg.map(|kg| (kg, own_offset))).map_err(|e| JsValue::from_str(&e))
    }

    /// The session's realism (`SimWorld::set_sim_realism_json`, the TS's `setSimRealism`), as text: `"casual"`,
    /// `"standard"` or `"full"`, or `{tyreWearScale, thermalGripScale, fuelUse, coldGarageStart, wetSeverity}`.
    ///
    /// # Errors
    /// Not a level or the flags.
    pub fn set_sim_realism_json(&mut self, json: &str) -> Result<(), JsValue> {
        self.world.set_sim_realism_json(json).map_err(|e| JsValue::from_str(&e))
    }

    /// Standing water on the road (mm), for every car without weather of its own.
    pub fn set_water_mm(&mut self, water_mm: f64) {
        self.world.set_water_mm(water_mm);
    }

    /// The circuit's air (kg/m³; at 27 °C for a car with weather of its own: `SimWorld::set_air_density`).
    pub fn set_air_density(&mut self, rho: f64) {
        self.world.set_air_density(rho);
    }

    /// The sky over the circuit for the V4 road's heat (`SimWorld::set_sky`): sunlight on level ground after the cloud
    /// (W/m²), cloud cover and relative humidity (0..1), the air (°C).
    ///
    /// # Errors
    /// A value not finite or out of its range.
    pub fn set_sky(&mut self, solar_wm2: f64, cloud: f64, humidity: f64, air_c: f64) -> Result<(), JsValue> {
        self.world.set_sky(solar_wm2, cloud, humidity, air_c).map_err(|e| JsValue::from_str(&e))
    }

    /// The wind over the circuit (m/s, world x and z), for every car without weather of its own.
    pub fn set_wind(&mut self, wind_x_ms: f64, wind_z_ms: f64) {
        self.world.set_wind(wind_x_ms, wind_z_ms);
    }

    /// The weather under grid place `car_idx`'s car (`SimWorld::set_weather_json`): `{waterMm, wetness, ambientC,
    /// wheelWaterMm?, windVxMs?, windVzMs?, lowGrip?, lineWaterMm?, trackTempC?}`, as text.
    ///
    /// # Errors
    /// A bad index or sample.
    pub fn set_weather_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_weather_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Grid place `car_idx`'s tyres (`SimWorld::set_tyres_json`): `{compound?, coldGarageStart?, coldPressurePsi?:
    /// {fl, fr, rl, rr}, camberDeg?: {front, rear}}`, as text.
    ///
    /// # Errors
    /// A bad index or choice.
    pub fn set_tyres_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_tyres_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Grid place `car_idx`'s aero package (`SimWorld::set_aero_json`): `{packageDeg: [front, rear]}`, as text.
    ///
    /// # Errors
    /// A bad index or package.
    pub fn set_aero_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_aero_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Whether grid place `car_idx`'s car races, and its session (`SimWorld::set_race_session_json`): `{inRace?,
    /// timeTrial?}` or `{session: "practice" | "qualifying" | "timeTrial" | "race"}`, as text.
    ///
    /// # Errors
    /// A bad index or session.
    pub fn set_race_session_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_race_session_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Race control's calls on grid place `car_idx` (`SimWorld::set_race_control_json`), a patch as text:
    /// `{aidsLocked?, safetyCar?, pitLane?, autoOvertake?}`.
    ///
    /// # Errors
    /// A bad index or JSON.
    pub fn set_race_control_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_race_control_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// The AI track from the circuit's track data (`SimWorld::load_ai_track_json`): `{metadata: {lengthMeters},
    /// samples: [{p, w, b?, kL?, kR?}]}`, as text. Where each car is on the lap comes from it: the circuit's zones,
    /// energy sectors and Overtake lines. Returns where the circuit's barriers take part of the AI's road
    /// (`SimWorld::ai_road_cuts`): `[s, left, right, …]`, m along the lap and m off each edge.
    ///
    /// # Errors
    /// Track data that does not build an AI track.
    pub fn load_ai_track_json(&mut self, json: &str) -> Result<Vec<f64>, JsValue> {
        self.world.load_ai_track_json(json).map_err(|e| JsValue::from_str(&e))?;
        Ok(self.world.ai_road_cuts())
    }

    /// Grid place `car_idx`'s cockpit dials turned while driving (`SimWorld::set_live_controls_json`), as text:
    /// `{brakeBiasPct?, brakeBiasRangePct?, brakeMigrationPct?, engineMap?, ersMode?, motorDeployKw?, regenKw?,
    /// driveMode?, tcLevel?, tc2Level?, tcSlipAngleLevel?, absLevel?, diffEntry?, diffMid?, diffExit?}`.
    /// On the car at once and kept for the place.
    ///
    /// # Errors
    /// A bad index or JSON.
    pub fn set_live_controls_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_live_controls_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Grid place `car_idx`'s damage level (`SimWorld::set_damage_level`): `"off"`, `"reduced"` or `"full"`.
    ///
    /// # Errors
    /// A bad index or name.
    pub fn set_damage_level(&mut self, car_idx: u32, level: &str) -> Result<(), JsValue> {
        self.world.set_damage_level(car_idx as usize, level).map_err(|e| JsValue::from_str(&e))
    }

    /// A pit stop's work on grid place `car_idx`'s car (`SimWorld::pit_service_json`): `{newSet, compound?, repair, fuelKg?}`.
    ///
    /// # Errors
    /// A bad index or JSON, or no car there.
    pub fn pit_service_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.pit_service_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Loads the circuit's pit lane geometry, speed-limit zone, and pit boxes (`SimWorld::load_pit_lane_json`).
    ///
    /// # Errors
    /// Invalid JSON or pit lane parameters.
    pub fn load_pit_lane_json(&mut self, json: &str) -> Result<(), JsValue> {
        self.world.load_pit_lane_json(json).map_err(|e| JsValue::from_str(&e))
    }

    /// Schedules an AI pit stop for grid place `car_idx` into pit box `box_idx` (`SimWorld::ai_pit_request`):
    /// `{compound, serviceS, repair, fuelKg}`.
    ///
    /// # Errors
    /// Requires V4, a loaded pit lane, a valid active AI car not already in the pit lane, valid `box_idx`, and valid JSON.
    pub fn ai_pit_request(&mut self, car_idx: u32, box_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.ai_pit_request(car_idx as usize, box_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Cancels a pending AI pit request for grid place `car_idx` (`SimWorld::ai_pit_cancel`).
    ///
    /// # Errors
    /// Invalid grid slot or no spawned car at `car_idx`.
    pub fn ai_pit_cancel(&mut self, car_idx: u32) -> Result<(), JsValue> {
        self.world.ai_pit_cancel(car_idx as usize).map_err(|e| JsValue::from_str(&e))
    }

    /// Which V4 parts grid place `car_idx`'s car runs, for a debug readout (`SimWorld::v4_coverage_json`): `{v4,
    /// tyre: [front, rear], aeroMap4d, wishbone: [front, rear], drivelineCn, heaveInerter: [front, rear], calibration}`,
    /// as text. `calibration` is what V4 applied to the car: `{physicsModel, identified, calibrated, massKg, lateral,
    /// longitudinal, loadCurve, brakeTorqueNm, cureCompounds, fuelFlow, dragScale, aeroKit, powerScale, crankTorqueData,
    /// tyreSize: [{width, radius, rimRadius}, …], rotatingInertia: {wheelFront, wheelRear, engine}, tyreMassKg: [front,
    /// rear], upshiftRpm, tsParity}`.
    ///
    /// # Errors
    /// A bad index, or no car there.
    pub fn v4_coverage_json(&self, car_idx: u32) -> Result<String, JsValue> {
        self.world.v4_coverage_json(car_idx as usize).map_err(|e| JsValue::from_str(&e))
    }

    /// Line `line_id` (1..15) on the loaded AI track from `s_n`, interleaved `[s0, n0, s1, n1, …]` (m along the lap,
    /// ascending; m across, + right), read onto the AI track's grid (`SimWorld::load_ai_line`); the grid's length.
    ///
    /// # Errors
    /// No AI track, a bad id, or points that are not a line.
    pub fn load_ai_line(&mut self, line_id: u32, s_n: &[f64]) -> Result<u32, JsValue> {
        self.world.load_ai_line(line_id, s_n).map_err(|e| JsValue::from_str(&e))
    }

    /// The line grid place `car_idx`'s car finds the road's rubber along while a player drives it
    /// (`SimWorld::set_road_line`): one from [`Self::load_ai_line`], or 0, the middle of the road.
    ///
    /// # Errors
    /// A bad index, or a line past the last.
    pub fn set_road_line(&mut self, car_idx: u32, line_id: u32) -> Result<(), JsValue> {
        self.world.set_road_line(car_idx as usize, line_id).map_err(|e| JsValue::from_str(&e))
    }

    /// Measure a private V4 flying lap from `{fuelKg, waterMm?}`, returning `{lapS, fuelKgPerLap}`.
    ///
    /// # Errors
    /// Invalid inputs, missing track, line or car, or no complete flying lap.
    pub fn measure_lap(&self, vehicle_code: u32, line_id: u32, json: &str) -> Result<String, JsValue> {
        self.world.measure_lap(vehicle_code, line_id, json).map_err(|e| JsValue::from_str(&e))
    }

    /// The limits V4's driver plans on in a registered car with no car id (a converted car's): `{}` measures them, about
    /// a second's work, and what it returns given back takes them as they are (`SimWorld::car_limits_json`).
    ///
    /// # Errors
    /// No car registered under the code, a car with a car id (V4 has its limits), or limits that are none.
    pub fn car_limits_json(&mut self, vehicle_code: u32, json: &str) -> Result<String, JsValue> {
        self.world.car_limits_json(vehicle_code, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Grid place `car_idx`'s car driven by an autonomous driver on line `line_id` (0: the AI track's centre), its plan
    /// on the car's measured limits (`SimWorld::enable_ai_driver_on_line`): `{skill?, aggression?, lineOffsetM?, lookS?,
    /// gripScale?}`, as text.
    ///
    /// # Errors
    /// No AI track, no car there, a line not loaded, or JSON that is not such a driver.
    pub fn enable_ai_driver(&mut self, car_idx: u32, line_id: u32, json: &str) -> Result<(), JsValue> {
        self.world.enable_ai_driver_on_line(car_idx as usize, line_id, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Grid place `car_idx`'s car driven as one of the field's (`SimWorld::set_field_car`): for a headless tool that
    /// judges the AI with a car alone at place 0. Before `enable_ai_driver`; no page calls it.
    ///
    /// # Errors
    /// No car there.
    pub fn set_field_car(&mut self, car_idx: u32, on: bool) -> Result<(), JsValue> {
        self.world.set_field_car(car_idx as usize, on).map_err(|e| js_err(&e))
    }

    /// Changes grid place `car_idx`'s driver live: `{skill?, aggression?, lineOffsetM?, lookS?}`, as text.
    ///
    /// # Errors
    /// No car or driver there, or JSON that is not such a change.
    pub fn set_ai_driver_json(&mut self, car_idx: u32, json: &str) -> Result<(), JsValue> {
        self.world.set_ai_driver_json(car_idx as usize, json).map_err(|e| JsValue::from_str(&e))
    }

    /// Hands grid place `car_idx`'s car back to its command (`SimWorld::disable_ai_driver`).
    ///
    /// # Errors
    /// No car there.
    pub fn disable_ai_driver(&mut self, car_idx: u32) -> Result<(), JsValue> {
        self.world.disable_ai_driver(car_idx as usize).map_err(|e| js_err(&e))
    }

    /// A race's start (`SimWorld::start_race`): every car's damage repaired and reseeded from `field_seed` and
    /// `race_count`, its AI control reset, its race lap-1 clock started, the contact log cleared.
    pub fn start_race(&mut self, field_seed: u32, race_count: u32) {
        self.world.start_race(field_seed, race_count);
    }

    /// Starts lap-1 race timing simultaneously for every spawned car at the current sim clock without resetting
    /// damage or seeds (`SimWorld::start_race_clock`).
    pub fn start_race_clock(&mut self) {
        self.world.start_race_clock();
    }

    /// Moves grid place `car_idx`'s car (`SimWorld::place_car`): world m, rad, m/s; its damage, fuel and tyres kept.
    ///
    /// # Errors
    /// No car there, or a value not finite or a negative speed.
    #[allow(clippy::too_many_arguments)]
    pub fn place_car(&mut self, car_idx: u32, x: f64, y: f64, z: f64, yaw_rad: f64, speed_ms: f64) -> Result<(), JsValue> {
        self.world.place_car(car_idx as usize, x, y, z, yaw_rad, speed_ms).map_err(|e| js_err(&e))
    }

    /// Grid place `car_idx`'s car leaves the race (`SimWorld::retire_car`): parked, out of contact, not stepped.
    ///
    /// # Errors
    /// No car there.
    pub fn retire_car(&mut self, car_idx: u32) -> Result<(), JsValue> {
        self.world.retire_car(car_idx as usize).map_err(|e| js_err(&e))
    }

    /// Grid place `car_idx`'s car leaves a race that is over (`SimWorld::withdraw_car`): as `retire_car`, not seated on
    /// the ground first.
    ///
    /// # Errors
    /// No car there.
    pub fn withdraw_car(&mut self, car_idx: u32) -> Result<(), JsValue> {
        self.world.withdraw_car(car_idx as usize).map_err(|e| js_err(&e))
    }

    /// Settles cars about to be spawned, one a thread of the pool, for `spawn_car` to take (`SimWorld::settle_ahead`):
    /// `places` is six numbers a car, grid place, vehicle code, x, z, heading and speed. How many are still to settle.
    ///
    /// # Errors
    /// `places` is not that.
    pub fn settle_ahead(&mut self, places: &[f64]) -> Result<u32, JsValue> {
        let places = lc_ai::world::SpawnPlace::list(places).map_err(|e| JsValue::from_str(&e))?;
        Ok(u32::try_from(self.world.settle_ahead(&places)).unwrap_or(u32::MAX))
    }

    /// Holds grid place `car_idx`'s driven car (`SimWorld::set_car_hold`): `mode` 1 GRID, 2 PARKED, 0 FREE after
    /// `release_in_steps` steps.
    ///
    /// # Errors
    /// No car or driver there, or a mode past 2.
    pub fn set_car_hold(&mut self, car_idx: u32, mode: u32, release_in_steps: u32) -> Result<(), JsValue> {
        self.world.set_car_hold(car_idx as usize, mode, release_in_steps).map_err(|e| JsValue::from_str(&e))
    }

    /// Flashback's slots (140 until set; empty ones cost nothing).
    #[must_use]
    pub fn snapshot_capacity(&self) -> u32 {
        u32::try_from(self.snapshots.capacity()).unwrap_or(u32::MAX)
    }

    /// Makes the ring `slots` slots (at most 1024): the snapshots past it are freed, the rest kept. A weak device
    /// asks for fewer.
    ///
    /// # Errors
    /// Over 1024 slots; nothing changes.
    pub fn snapshot_set_capacity(&mut self, slots: u32) -> Result<(), JsValue> {
        self.snapshots.set_capacity(slots as usize).map_err(|e| JsValue::from_str(&e))
    }

    /// Saves the whole world into `slot` (over what was there; between step batches) and returns the step saved.
    ///
    /// # Errors
    /// A slot past the capacity; nothing changes.
    #[allow(clippy::cast_precision_loss)]
    pub fn snapshot_save(&mut self, slot: u32) -> Result<f64, JsValue> {
        self.snapshots.save(slot as usize, &self.world).map(|s| s as f64).map_err(|e| JsValue::from_str(&e))
    }

    /// Puts the world back to the snapshot in `slot` and returns its step; the slot keeps it. The poses, HUD and
    /// field frame are written again on the next step.
    ///
    /// # Errors
    /// A slot past the capacity or an empty one; nothing changes.
    #[allow(clippy::cast_precision_loss)]
    pub fn snapshot_restore(&mut self, slot: u32) -> Result<f64, JsValue> {
        self.snapshots.restore(slot as usize, &mut self.world).map(|s| s as f64).map_err(|e| JsValue::from_str(&e))
    }

    /// The step saved in `slot`, or −1 when it is empty or past the capacity.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn snapshot_step(&self, slot: u32) -> f64 {
        self.snapshots.step_of(slot as usize).map_or(-1.0, |s| s as f64)
    }

    /// Frees every snapshot (a session's end); the capacity stays.
    pub fn snapshot_clear(&mut self) {
        self.snapshots.clear();
    }

    /// Grid place `car_idx`'s driver on the page's racecraft alone (`on`) or its own (`SimWorld::set_page_racecraft`).
    /// The first field command a driven car gets turns it on; `disable_ai_driver` and a spawn turn it off.
    ///
    /// # Errors
    /// No car or driver there.
    pub fn set_page_racecraft(&mut self, car_idx: u32, on: bool) -> Result<(), JsValue> {
        self.world.set_page_racecraft(car_idx as usize, on).map_err(|e| JsValue::from_str(&e))
    }

    /// Online: the other players' cars for the next `step_sab_image` (`SimWorld::set_remote_cars`): 19 entries of 16
    /// `f32`s (304), each `[tag, x, y, z, fwd_x, fwd_z, vx, vy, vz, yaw_rate (+ right), half_length, half_width,
    /// centre_ahead, mass, yaw_inertia, age_s]`, tag 0 for an empty slot. Copied; latched at the next batch's start.
    ///
    /// # Errors
    /// A feed of another length.
    pub fn set_remote_cars(&mut self, feed: &[f32]) -> Result<(), JsValue> {
        self.world.set_remote_cars(feed).map_err(|e| JsValue::from_str(&e))
    }

    /// A room's race on its host: which cars pass through which and which stand aside (`SimWorld::set_contact_rules`):
    /// 41 bit masks (the places aside, each place's places, each place's remote cars), or none for every pair solid.
    ///
    /// # Errors
    /// Not such numbers.
    pub fn set_contact_rules(&mut self, numbers: &[f64]) -> Result<(), JsValue> {
        self.world.set_contact_rules(numbers).map_err(|e| JsValue::from_str(&e))
    }

    /// The limits the AI driver of the car at grid place `car_idx` plans on, for the page's caps to read the same
    /// numbers: `[grip, n, then n rows of speed (m/s), cornering (g), braking (g), full-throttle acceleration (g)]`,
    /// level ground, before the grip share (the plan's braking at `v` is `braking_g(v) · 9.80665 · grip`, linear
    /// between rows, held past the ends). Empty for an empty place or a car with no AI driver.
    #[must_use]
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    pub fn ai_plan_limits(&self, car_idx: u32) -> Vec<f32> {
        let Some((grip, rows)) = self.world.ai_plan_limits(car_idx as usize) else { return Vec::new() };
        let mut out = vec![grip as f32, rows.len() as f32];
        out.extend(rows.iter().flat_map(|r| r.map(|x| x as f32)));
        out
    }

    /// The unloaded tyre radius (m) of the car at grid place `car_idx`, `[front, rear]`, on its current compound: the
    /// radius its physics runs (on V4, the car's real tyre size where V4 has one), which can differ from the config's
    /// or the model's. The tyre's unloaded bottom is the pose frame's `wheel_hub_y` less this. Read it after
    /// `spawn_car` and again after a tyre change; empty for an empty place.
    #[must_use]
    pub fn tyre_radii_m(&self, car_idx: u32) -> Vec<f64> {
        self.world.tyre_radii_m(car_idx as usize).map(Vec::from).unwrap_or_default()
    }

    /// How full each grid place's battery is (`SimWorld::battery_shares`), a share of its store, by grid place; −1 with
    /// no car or no battery there.
    #[must_use]
    pub fn battery_shares(&self) -> Vec<f32> {
        self.world.battery_shares().to_vec()
    }

    /// Whether each HUD frame carries the start of the state's digest (`SimWorld::hash_in_hud`): on unless set.
    pub fn set_hash_in_hud(&mut self, on: bool) {
        self.world.hash_in_hud = on;
    }

    /// `steps` fixed steps on the worker's 27,648-byte image of the shared buffer; the tick.
    ///
    /// # Errors
    /// An image shorter than the buffer, or `steps` outside 1..=1000.
    pub fn step_500hz(&mut self, sab_bytes: &mut [u8], steps: u32) -> Result<u32, JsValue> {
        self.world.step_sab_image(sab_bytes, steps).map_err(|e| js_err(&e))
    }

    /// SHA-256 of the canonical sim state, 64 lowercase hex digits.
    #[must_use]
    pub fn state_sha256_hex(&self) -> String {
        self.world.state_sha256_hex()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke() {
        assert_eq!(CRATE_NAME, "lc-wasm");
        assert_eq!(
            determinism_golden_hex(),
            "a1eacc89afb1ace92239996331d64b56c71f5c954a6c18f3e0afea1f20c26082"
        );
        assert_eq!(
            abi_layout_fingerprint_hex(),
            "7b72a6e351866c478a19e8eaff1e65b1ed5eeca63a186667140f8f130e9a7e16"
        );
        assert_eq!(abi_total_bytes(), 27_648);
        assert_eq!(wasm_has_threads(), cfg!(feature = "wasm-threads"));
    }
}
