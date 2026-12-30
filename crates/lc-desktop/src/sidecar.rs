//! The native sidecar: `ws://127.0.0.1:<port>/sim`, the web client's `SidecarTransport`
//! (`src/lib/sim/transport/sidecar-transport.ts`) on the other end.
//!
//! Each connection gets its own [`SimWorld`] on its own thread, stepped inside the server's dedicated Rayon pool
//! (`ThreadPool::install`). Everything the page sends (its INPUT frames and its JSON requests) reaches that thread
//! through one ordered queue, so a `step` always runs on the input sent before it, exactly as
//! `crates/lc-wasm/tests/world_determinism.rs` replays a scenario: the InputCommand verbatim into command slot 0, the
//! FFB write index reset to 0, then `step_sab_image`.
//!
//! Text frames (JSON):
//!
//! ```text
//! page    {type:"hello", abiSha256, abiVersion, wsFrameVersion, client}
//! sidecar {type:"hello", abiSha256, abiVersion, wsFrameVersion, server, version, full2khz}   then ffbStatus;
//!         a mismatch: the hello, then close 4400
//! page    {type, id, ...}  loadTrack {trackId} | {lctg, lctw?} (base64), loadCar (= spawnCar), applySetup
//!         {carIdx, lcs4}, registerCarConfig {vehicleCode, json}, spawnCar {carIdx, vehicleCode, x, y, z, yawRad,
//!         speedMs}, set_driver_aids {car_idx, json} (ack {applied: true}), setWaterMm {waterMm},
//!         setAirDensity {rho}, setWind {windXMs, windZMs}, initTrackEvolution {trackLengthM, baseTrackTempC},
//!         loadCircuit {json}, setOvertakingRules {carIdx, rules}, setFuelUse {carIdx, on}, setWeather {carIdx, json},
//!         setTyres {carIdx, json}, setAero {carIdx, json}, setRaceSession {carIdx, json}, setRaceControl {carIdx,
//!         json}, loadAiTrack {json}, setLiveControls {carIdx, json}, setDamageLevel {carIdx, level}, servicePit
//!         {carIdx, json}, setSky {solarWm2, cloud, humidity, airC}, setTrackSurface {json}, holdFullGrip {on},
//!         resetTrackEvolution, v4Coverage {carIdx}, step {steps}, stateHash, stop {zeroForce}   (a `json` is text or
//!         the object itself)
//! sidecar {type:"ack", id, ...} (step: tickSeq; stateHash: hex; v4Coverage: coverage, the parts of V4 the car
//!         runs, `SimWorld::v4_coverage_json`'s object) or {type:"error", id, message}
//! sidecar {type:"ffbStatus", nativeFfbActive, suppressWebHid, errorCode?}   whenever the wheel changes
//! ```
//!
//! Binary frames (`lc_sim::abi::encode_ws_frame`): INPUT and FIELD_CMD from the page. As the WASM worker's `autoStep`
//! does (`wasm-sim-worker.ts`), each INPUT advances the world by its command's `frame_dt_s` (whole fixed steps, the
//! rest carried, at most [`MAX_COMMAND_DT_S`] a command): that is how the page's live loop drives it, one INPUT per
//! display frame. FIELD_CMD copies the 192-byte [`FieldCommand`] into `SAB_FIELD_CMD_OFFSET` without advancing. A hello
//! with `autoStep: false` turns auto-step off, and only `step` requests move the world (replays, headless checks).
//! After each advance or `step` (before the `step`'s ack): POSES (the grid up to its last car), FIELD (the
//! [`FieldFrame`]), HUD (`backend_mode` NATIVE_SIDECAR), FLUX and FFB (the steps' samples, oldest first). The player's
//! FFB samples of each advance also go to the wheel ([`crate::wheel`], [`Wheel::push_steps`]): the newest, or with the
//! 500 Hz playout on every one with its simulation step; a session that ends or sends `stop {zeroForce:true}` leaves
//! it at zero.
//!
//! With the telemetry export ([`crate::telemetry`]), each advance's HUD, the player car's pose and status and its force
//! samples also go to the session's [`Tap`]; a session that ends, sends `stop`, spawns the player's car again or loads
//! another track ends its stint.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::Arc;

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use lc_ai::SimWorld;
use lc_ai::world::SnapshotRing;
use lc_sim::abi::{
    self, ABI_VERSION, CarPoseFrame, FieldCommand, FieldFrame, HudFrame, InputCommand, MAX_GRID_CARS, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES,
    TrackSectorFluxBuffer, WS_FRAME_HEADER_BYTES, WS_FRAME_VERSION, WsFrameKind, backend_mode, pose_flag,
};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::telemetry::{Tap, TelemetryLog};
use crate::wheel::{Feeder, Wheel};

/// Close code for a page built against another ABI (the page does not reconnect).
pub const CLOSE_ABI_MISMATCH: u16 = 4400;
/// Most sim time one command advances (s): a stalled page does not make the sim run away (`wasm-sim-worker.ts`).
pub const MAX_COMMAND_DT_S: f64 = 0.1;
/// Most fixed steps one command or one `step` runs.
pub const MAX_STEPS_PER_CALL: u32 = 1000;
/// Default flashback snapshot ring capacity (matching `lc-wasm`).
const DEFAULT_SNAPSHOT_SLOTS: usize = 140;

/// The ABI layout fingerprint, lower-case hex (the page's `EXPECTED_ABI_SHA256`).
#[must_use]
pub fn abi_sha256_hex() -> String {
    abi::layout_fingerprint_sha256().iter().map(|b| format!("{b:02x}")).collect()
}

/// How sessions run.
#[derive(Clone, Debug)]
pub struct SidecarConfig {
    /// Every car at four 2 kHz substeps (the native default); false: the web's hybrid cadence (AI at two 1 kHz
    /// substeps), which the locked V4 scenario digest is taken on
    pub full_2khz: bool,
    /// The game's static export: `loadTrack {trackId}` reads `<game>/sim/<trackId>.lctg` (and `.lctw`) from it
    pub game_dir: Option<PathBuf>,
    /// The pool every session steps in
    pub pool: Arc<rayon::ThreadPool>,
    /// The wheel the player's force goes to
    pub wheel: Arc<Wheel>,
    /// The telemetry export, when it runs
    pub telemetry: Option<Arc<TelemetryLog>>,
}

/// A Rayon pool of its own for the simulation (threads `lc-sim-<n>`).
///
/// # Errors
/// When the OS refuses the threads.
pub fn sim_pool() -> Result<Arc<rayon::ThreadPool>, rayon::ThreadPoolBuildError> {
    rayon::ThreadPoolBuilder::new().thread_name(|i| format!("lc-sim-{i}")).build().map(Arc::new)
}

/// What the socket hands the session thread, in arrival order.
enum ToSim {
    Text(String),
    Binary(Vec<u8>),
    Closed,
}

/// What the session thread hands the socket.
enum FromSim {
    Text(String),
    Binary(Vec<u8>),
    Close(u16, &'static str),
}

/// Serves one upgraded `/sim` socket until it closes.
pub async fn serve_socket(socket: WebSocket, config: SidecarConfig) {
    use futures_util::{SinkExt, StreamExt};
    let (mut sink, mut stream) = socket.split();
    let (out_tx, mut out_rx) = unbounded_channel::<FromSim>();
    let (in_tx, in_rx) = channel::<ToSim>();
    let greeted = Arc::new(AtomicBool::new(false));

    let session = Session::new(config.clone(), out_tx.clone(), Arc::clone(&greeted));
    let thread = std::thread::Builder::new().name("lc-sidecar".to_owned()).spawn(move || session.run(&in_rx));
    if thread.is_err() {
        let _ = sink.send(Message::Close(Some(CloseFrame { code: 1011, reason: "no session thread".into() }))).await;
        return;
    }

    // The wheel's changes, once the page has had the hello
    let mut changes = config.wheel.subscribe();
    let status_tx = out_tx.clone();
    let status_greeted = Arc::clone(&greeted);
    let status_task = tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            if status_greeted.load(Ordering::SeqCst) {
                let text = changes.borrow_and_update().ffb_status_json().to_string();
                if status_tx.send(FromSim::Text(text)).is_err() {
                    return;
                }
            }
        }
    });
    drop(out_tx);

    let writer = tokio::spawn(async move {
        while let Some(m) = out_rx.recv().await {
            let (msg, last) = match m {
                FromSim::Text(t) => (Message::Text(t.into()), false),
                FromSim::Binary(b) => (Message::Binary(b.into()), false),
                FromSim::Close(code, reason) => (Message::Close(Some(CloseFrame { code, reason: reason.into() })), true),
            };
            if sink.send(msg).await.is_err() || last {
                break;
            }
        }
        let _ = sink.close().await;
    });

    while let Some(Ok(msg)) = stream.next().await {
        let item = match msg {
            Message::Text(t) => ToSim::Text(t.as_str().to_owned()),
            Message::Binary(b) => ToSim::Binary(b.to_vec()),
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) => continue,
        };
        if in_tx.send(item).is_err() {
            break;
        }
    }
    let _ = in_tx.send(ToSim::Closed);
    status_task.abort();
    let _ = writer.await;
}

/// One page's simulation.
struct Session {
    config: SidecarConfig,
    world: SimWorld,
    snapshots: SnapshotRing,
    image: Vec<u8>,
    out: UnboundedSender<FromSim>,
    greeted: Arc<AtomicBool>,
    /// This session keeps the wheel open
    holds_wheel: bool,
    /// Each INPUT advances the world by its frame time
    auto_step: bool,
    /// Sim time asked for and not yet stepped (s)
    carry_s: f64,
    frame: Vec<u8>,
    /// The player's force samples of the last advance
    ffb: Vec<f32>,
    /// What the telemetry export is handed after each advance
    telemetry: Option<Tap>,
}

impl Session {
    fn new(config: SidecarConfig, out: UnboundedSender<FromSim>, greeted: Arc<AtomicBool>) -> Self {
        let mut world = SimWorld::on_flat_ground();
        world.all_full_2khz = config.full_2khz;
        let telemetry = config.telemetry.as_ref().map(TelemetryLog::tap);
        Self {
            config,
            world,
            snapshots: SnapshotRing::new(DEFAULT_SNAPSHOT_SLOTS),
            image: vec![0; SAB_TOTAL_BYTES],
            out,
            greeted,
            holds_wheel: false,
            auto_step: true,
            carry_s: 0.0,
            frame: vec![0; WS_FRAME_HEADER_BYTES + size_of::<CarPoseFrame>() * MAX_GRID_CARS],
            ffb: Vec::with_capacity(abi::FFB_RING_LEN),
            telemetry,
        }
    }

    fn run(mut self, rx: &Receiver<ToSim>) {
        while let Ok(item) = rx.recv() {
            match item {
                ToSim::Text(t) => {
                    if !self.on_text(&t) {
                        break;
                    }
                }
                ToSim::Binary(b) => self.on_binary(&b),
                ToSim::Closed => break,
            }
        }
        self.let_go_of_wheel();
        if let Some(t) = &mut self.telemetry {
            t.end();
        }
    }

    fn send_text(&self, v: &Value) {
        let _ = self.out.send(FromSim::Text(v.to_string()));
    }

    /// One JSON message; false ends the session.
    fn on_text(&mut self, text: &str) -> bool {
        let Ok(msg) = serde_json::from_str::<Value>(text) else {
            return true;
        };
        let kind = msg.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
        let id = msg.get("id").cloned();
        if kind == "hello" {
            return self.on_hello(&msg);
        }
        if !self.greeted.load(Ordering::SeqCst) {
            self.reply(id.as_ref(), Err("send hello first".to_owned()));
            return true;
        }
        // The player's car spawned again, another track, or the page going: the stint being logged ends
        let player = msg.get("carIdx").and_then(Value::as_u64) == Some(0);
        if matches!(kind.as_str(), "loadTrack" | "stop") || (player && matches!(kind.as_str(), "spawnCar" | "loadCar")) {
            if let Some(t) = &mut self.telemetry {
                t.end();
            }
        }
        let result = self.control(&kind, &msg);
        self.reply(id.as_ref(), result);
        true
    }

    fn reply(&self, id: Option<&Value>, result: Result<Value, String>) {
        // A request without an id (the page's `stop` on dispose) gets no answer
        let Some(id) = id else { return };
        let v = match result {
            Ok(mut extra) => {
                extra["type"] = json!("ack");
                extra["id"] = id.clone();
                extra
            }
            Err(message) => json!({ "type": "error", "id": id, "message": message }),
        };
        self.send_text(&v);
    }

    fn on_hello(&mut self, msg: &Value) -> bool {
        let ours = abi_sha256_hex();
        let hello = json!({
            "type": "hello",
            "abiSha256": ours,
            "abiVersion": ABI_VERSION,
            "wsFrameVersion": WS_FRAME_VERSION,
            "server": "librecorsa-desktop",
            "version": crate::VERSION,
            "full2khz": self.config.full_2khz,
        });
        let theirs_ok = msg.get("abiSha256").and_then(Value::as_str) == Some(ours.as_str())
            && msg.get("abiVersion").and_then(Value::as_u64) == Some(u64::from(ABI_VERSION))
            && msg.get("wsFrameVersion").and_then(Value::as_u64) == Some(u64::from(WS_FRAME_VERSION));
        self.send_text(&hello);
        if !theirs_ok {
            let _ = self.out.send(FromSim::Close(CLOSE_ABI_MISMATCH, "ABI mismatch"));
            return false;
        }
        if msg.get("autoStep") == Some(&Value::Bool(false)) {
            self.auto_step = false;
        }
        self.greeted.store(true, Ordering::SeqCst);
        self.send_text(&self.config.wheel.state().ffb_status_json());
        true
    }

    fn on_binary(&mut self, msg: &[u8]) {
        if !self.greeted.load(Ordering::SeqCst) {
            return;
        }
        let Ok(h) = abi::decode_ws_frame(msg) else { return };
        let payload = &msg[h.payload_offset..h.payload_offset + h.payload_len as usize];
        match h.kind {
            WsFrameKind::Input => {
                let n = size_of::<InputCommand>();
                if payload.len() != n {
                    return;
                }
                let at = abi::sab_cmd_offset(0);
                self.image[at..at + n].copy_from_slice(payload);
                if self.auto_step {
                    self.advance();
                }
            }
            WsFrameKind::FieldCmd => {
                let n = size_of::<FieldCommand>();
                if payload.len() != n {
                    return;
                }
                let at = abi::SAB_FIELD_CMD_OFFSET;
                self.image[at..at + n].copy_from_slice(payload);
            }
            _ => {}
        }
    }

    /// The command now in the image advances the world by its frame time (the worker's `advance`).
    fn advance(&mut self) {
        let dt = InputCommand::read_le(&self.image[abi::sab_cmd_offset(0)..]).frame_dt_s;
        self.carry_s += if dt.is_finite() && dt > 0.0 { dt.min(MAX_COMMAND_DT_S) } else { 0.0 };
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = ((self.carry_s / abi::FIXED_DT_S + 1e-9).floor() as u32).min(MAX_STEPS_PER_CALL);
        if steps == 0 {
            return;
        }
        self.carry_s = (self.carry_s - f64::from(steps) * abi::FIXED_DT_S).max(0.0);
        let _ = self.step(steps);
    }

    fn control(&mut self, kind: &str, m: &Value) -> Result<Value, String> {
        let w = &mut self.world;
        match kind {
            "loadTrack" => {
                let (ground, walls) = track_bytes(m, self.config.game_dir.as_deref())?;
                w.load_track_lctg(&ground).map_err(|e| e.to_string())?;
                if let Some(walls) = walls {
                    w.load_walls_lctw(&walls).map_err(|e| e.to_string())?;
                }
                Ok(json!({}))
            }
            "applySetup" => {
                let bytes = BASE64.decode(text(m, "lcs4")?).map_err(|e| format!("lcs4: {e}"))?;
                w.load_setup_lcs4(index(m, "carIdx")?, &bytes).map_err(|e| e.to_string())?;
                Ok(json!({}))
            }
            "registerCarConfig" => {
                let code = code(m, "vehicleCode")?;
                let config = match m.get("json") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v @ Value::Object(_)) => v.to_string(),
                    _ => return Err("registerCarConfig: json missing".to_owned()),
                };
                w.register_car_config_json(code, &config).map_err(|e| e.to_string())?;
                Ok(json!({}))
            }
            "set_driver_aids" => {
                let aids = match m.get("json") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v @ Value::Object(_)) => v.to_string(),
                    _ => return Err("set_driver_aids: json missing".to_owned()),
                };
                w.set_driver_aids(index(m, "car_idx")?, &aids)?;
                Ok(json!({ "applied": true }))
            }
            "spawnCar" | "loadCar" => {
                w.spawn_car(index(m, "carIdx")?, code(m, "vehicleCode")?, num(m, "x")?, num(m, "y")?, num(m, "z")?, num(m, "yawRad")?, num(m, "speedMs")?)
                    .map_err(|e| e.to_string())?;
                Ok(json!({}))
            }
            "loadCircuit" => {
                w.load_circuit_json(&json_text(m, "loadCircuit")?)?;
                Ok(json!({}))
            }
            "setWeather" => {
                w.set_weather_json(index(m, "carIdx")?, &json_text(m, "setWeather")?)?;
                Ok(json!({}))
            }
            "setTyres" => {
                w.set_tyres_json(index(m, "carIdx")?, &json_text(m, "setTyres")?)?;
                Ok(json!({}))
            }
            "setAero" => {
                w.set_aero_json(index(m, "carIdx")?, &json_text(m, "setAero")?)?;
                Ok(json!({}))
            }
            "setRaceSession" => {
                w.set_race_session_json(index(m, "carIdx")?, &json_text(m, "setRaceSession")?)?;
                Ok(json!({}))
            }
            "setRaceControl" => {
                w.set_race_control_json(index(m, "carIdx")?, &json_text(m, "setRaceControl")?)?;
                Ok(json!({}))
            }
            "loadAiTrack" => {
                w.load_ai_track_json(&json_text(m, "loadAiTrack")?)?;
                Ok(json!({}))
            }
            "setLiveControls" => {
                w.set_live_controls_json(index(m, "carIdx")?, &json_text(m, "setLiveControls")?)?;
                Ok(json!({}))
            }
            "setDamageLevel" => {
                w.set_damage_level(index(m, "carIdx")?, text(m, "level")?)?;
                Ok(json!({}))
            }
            "servicePit" => {
                w.pit_service_json(index(m, "carIdx")?, &json_text(m, "servicePit")?)?;
                Ok(json!({}))
            }
            "v4Coverage" => {
                // The whole readout, as the WASM worker sends it: what V4 applied to the car too (its mass)
                let text = w.v4_coverage_json(index(m, "carIdx")?)?;
                let coverage: Value = serde_json::from_str(&text).map_err(|e| format!("v4Coverage: {e}"))?;
                Ok(json!({ "coverage": coverage }))
            }
            "setAirDensity" => {
                w.set_air_density(num(m, "rho")?);
                Ok(json!({}))
            }
            "setSky" => {
                w.set_sky(num(m, "solarWm2")?, num(m, "cloud")?, num(m, "humidity")?, num(m, "airC")?)?;
                Ok(json!({}))
            }
            "setWind" => {
                w.set_wind(num(m, "windXMs")?, num(m, "windZMs")?);
                Ok(json!({}))
            }
            "setOvertakingRules" => {
                w.set_overtaking_rules(index(m, "carIdx")?, text(m, "rules")?)?;
                Ok(json!({}))
            }
            "setTrackSurface" => {
                w.set_track_surface_json(&json_text(m, "setTrackSurface")?)?;
                Ok(json!({}))
            }
            "holdFullGrip" => {
                let on = m.get("on").and_then(Value::as_bool).ok_or("holdFullGrip: on missing")?;
                w.hold_full_grip(on);
                Ok(json!({}))
            }
            "resetTrackEvolution" => {
                w.reset_track_evolution()?;
                Ok(json!({}))
            }
            "setFuelUse" => {
                let on = m.get("on").and_then(Value::as_bool).ok_or("setFuelUse: on missing")?;
                w.set_fuel_use(index(m, "carIdx")?, on).map_err(|e| e.to_string())?;
                Ok(json!({}))
            }
            "setRaceFuel" => {
                let car_idx = index(m, "carIdx")?;
                let need_kg = match m.get("needKg") {
                    None | Some(Value::Null) => None,
                    Some(v) => Some(v.as_f64().ok_or("setRaceFuel: needKg not a number")?),
                };
                let own_offset = match m.get("ownOffset") {
                    None | Some(Value::Null) => false,
                    Some(Value::Bool(b)) => *b,
                    _ => return Err("setRaceFuel: ownOffset not a bool".to_owned()),
                };
                w.set_race_fuel(car_idx, need_kg.map(|kg| (kg, own_offset)))?;
                Ok(json!({}))
            }
            "setSimRealism" => {
                w.set_sim_realism_json(&json_text(m, "setSimRealism")?)?;
                Ok(json!({}))
            }
            "setRemoteCars" => {
                let feed = f32_vec_val(m.get("feed").ok_or("setRemoteCars: feed missing")?, "setRemoteCars: feed")?;
                w.set_remote_cars(&feed)?;
                Ok(json!({}))
            }
            "setSectorGates" => {
                w.set_sector_gates(num(m, "s2M")?, num(m, "s3M")?)?;
                Ok(json!({}))
            }
            "startRaceClock" => {
                w.start_race_clock();
                Ok(json!({}))
            }
            "fieldCall" => self.field_call(m),
            "setWaterMm" => {
                w.set_water_mm(num(m, "waterMm")?);
                Ok(json!({}))
            }
            "initTrackEvolution" => {
                w.init_track_evolution(num(m, "trackLengthM")?, num(m, "baseTrackTempC")?);
                Ok(json!({}))
            }
            "step" => {
                let steps = m.get("steps").and_then(Value::as_u64).and_then(|s| u32::try_from(s).ok()).ok_or("step: steps missing")?;
                let tick = self.step(steps)?;
                Ok(json!({ "tickSeq": tick }))
            }
            "stateHash" => Ok(json!({ "hex": w.state_sha256_hex() })),
            "stop" => {
                if m.get("zeroForce").and_then(Value::as_bool) != Some(false) {
                    self.let_go_of_wheel();
                }
                Ok(json!({}))
            }
            other => Err(format!("unknown request {other:?}")),
        }
    }

    /// `steps` fixed steps on the input in command slot 0, then the frames, then the force to the wheel.
    fn step(&mut self, steps: u32) -> Result<u32, String> {
        abi::write_header_ffb_write_idx(&mut self.image, 0);
        let (world, image) = (&mut self.world, &mut self.image);
        let tick = self.config.pool.install(|| world.step_sab_image(image, steps)).map_err(|e| e.to_string())?;

        let flags_at = core::mem::offset_of!(CarPoseFrame, flags);
        let cars = (0..MAX_GRID_CARS)
            .rev()
            .find(|&p| {
                let at = abi::sab_pose_offset(0, p) + flags_at;
                u32::from_le_bytes([self.image[at], self.image[at + 1], self.image[at + 2], self.image[at + 3]]) & pose_flag::VALID != 0
            })
            .map_or(0, |p| p + 1);
        if cars > 0 {
            let at = abi::sab_pose_offset(0, 0);
            self.send_frame(WsFrameKind::Poses, tick, at, cars * size_of::<CarPoseFrame>(), None);
        }
        self.send_frame(WsFrameKind::Field, tick, abi::sab_field_offset(0), size_of::<FieldFrame>(), None);
        let hud = abi::sab_hud_offset(0);
        self.send_frame(WsFrameKind::Hud, tick, hud, size_of::<HudFrame>(), Some(core::mem::offset_of!(HudFrame, backend_mode)));
        self.send_frame(WsFrameKind::Flux, tick, abi::sab_flux_offset(0), size_of::<TrackSectorFluxBuffer>(), None);
        let samples = abi::read_header_ffb_write_idx(&self.image) as usize;
        if samples > 0 {
            self.send_frame(WsFrameKind::Ffb, tick, SAB_FFB_RING_OFFSET, samples * 4, None);
            let ring = &self.image[SAB_FFB_RING_OFFSET..SAB_FFB_RING_OFFSET + samples * 4];
            self.ffb.clear();
            self.ffb.extend(ring.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
            if !self.holds_wheel {
                self.config.wheel.hold();
                self.holds_wheel = true;
            }
            // The samples are the advance's last steps: the newest is step `tick`
            self.config.wheel.push_steps(Feeder::Sidecar, &self.ffb, tick);
        }
        if let Some(t) = &mut self.telemetry {
            let world = &self.world;
            t.frame(&self.image, tick, if samples > 0 { &self.ffb } else { &[] }, || world.tyre_radii_m(0));
        }
        Ok(tick)
    }

    /// One binary frame of `len` bytes of the image at `at`; `mode_at` marks the HUD's `backend_mode` in the copy.
    fn send_frame(&mut self, kind: WsFrameKind, seq: u32, at: usize, len: usize, mode_at: Option<usize>) {
        let Ok(total) = abi::encode_ws_frame(&mut self.frame, kind, seq, &self.image[at..at + len]) else {
            return;
        };
        if let Some(o) = mode_at {
            let p = WS_FRAME_HEADER_BYTES + o;
            self.frame[p..p + 4].copy_from_slice(&backend_mode::NATIVE_SIDECAR.to_le_bytes());
        }
        let _ = self.out.send(FromSim::Binary(self.frame[..total].to_vec()));
    }

    /// Generic field RPC dispatch matching `WasmV4` / `SidecarV4`.
    #[allow(clippy::too_many_lines)]
    fn field_call(&mut self, m: &Value) -> Result<Value, String> {
        let name = text(m, "name")?;
        let args = match m.get("args") {
            None | Some(Value::Null) => &[][..],
            Some(Value::Array(a)) => a.as_slice(),
            _ => return Err("fieldCall: args must be an array".to_owned()),
        };
        let result = match name {
            "load_ai_track_json" => {
                self.world.load_ai_track_json(&arg_json(args, 0, name)?)?;
                Value::Null
            }
            "load_ai_line" => {
                let n = self.world.load_ai_line(arg_u32(args, 0, name)?, &arg_f64_vec(args, 1, name)?)?;
                json!(n)
            }
            "set_road_line" => {
                self.world.set_road_line(arg_usize(args, 0, name)?, arg_u32(args, 1, name)?)?;
                Value::Null
            }
            "enable_ai_driver" => {
                self.world.enable_ai_driver_on_line(arg_usize(args, 0, name)?, arg_u32(args, 1, name)?, &arg_json(args, 2, name)?)?;
                Value::Null
            }
            "set_ai_driver_json" => {
                self.world.set_ai_driver_json(arg_usize(args, 0, name)?, &arg_json(args, 1, name)?)?;
                Value::Null
            }
            "disable_ai_driver" => {
                self.world.disable_ai_driver(arg_usize(args, 0, name)?).map_err(|e| e.to_string())?;
                Value::Null
            }
            "set_page_racecraft" => {
                self.world.set_page_racecraft(arg_usize(args, 0, name)?, arg_bool(args, 1, name)?)?;
                Value::Null
            }
            "start_race" => {
                self.world.start_race(arg_u32(args, 0, name)?, arg_u32(args, 1, name)?);
                Value::Null
            }
            "start_race_clock" => {
                self.world.start_race_clock();
                Value::Null
            }
            "place_car" => {
                self.world
                    .place_car(
                        arg_usize(args, 0, name)?,
                        arg_f64(args, 1, name)?,
                        arg_f64(args, 2, name)?,
                        arg_f64(args, 3, name)?,
                        arg_f64(args, 4, name)?,
                        arg_f64(args, 5, name)?,
                    )
                    .map_err(|e| e.to_string())?;
                Value::Null
            }
            "retire_car" => {
                self.world.retire_car(arg_usize(args, 0, name)?).map_err(|e| e.to_string())?;
                Value::Null
            }
            "withdraw_car" => {
                self.world.withdraw_car(arg_usize(args, 0, name)?).map_err(|e| e.to_string())?;
                Value::Null
            }
            "settle_ahead" => json!(self.world.settle_ahead(&lc_ai::world::SpawnPlace::list(&arg_f64_vec(args, 0, name)?)?)),
            "set_contact_rules" => {
                self.world.set_contact_rules(&arg_f64_vec(args, 0, name)?)?;
                Value::Null
            }
            "set_car_hold" => {
                self.world.set_car_hold(arg_usize(args, 0, name)?, arg_u32(args, 1, name)?, arg_u32(args, 2, name)?)?;
                Value::Null
            }
            "snapshot_capacity" => json!(u32::try_from(self.snapshots.capacity()).unwrap_or(u32::MAX)),
            "snapshot_save" => json!(self.snapshots.save(arg_usize(args, 0, name)?, &self.world)?),
            "snapshot_restore" => json!(self.snapshots.restore(arg_usize(args, 0, name)?, &mut self.world)?),
            "snapshot_set_capacity" => {
                self.snapshots.set_capacity(arg_usize(args, 0, name)?)?;
                Value::Null
            }
            "snapshot_step" => self.snapshots.step_of(arg_usize(args, 0, name)?).map_or_else(|| json!(-1), |s| json!(s)),
            "snapshot_clear" => {
                self.snapshots.clear();
                Value::Null
            }
            "load_pit_lane_json" => {
                self.world.load_pit_lane_json(&arg_json(args, 0, name)?)?;
                Value::Null
            }
            "ai_pit_request" => {
                self.world.ai_pit_request(arg_usize(args, 0, name)?, arg_usize(args, 1, name)?, &arg_json(args, 2, name)?)?;
                Value::Null
            }
            "ai_pit_cancel" => {
                self.world.ai_pit_cancel(arg_usize(args, 0, name)?)?;
                Value::Null
            }
            "set_car_fuel" => {
                self.world.set_car_fuel(arg_usize(args, 0, name)?, arg_f64(args, 1, name)?, arg_bool(args, 2, name)?)?;
                Value::Null
            }
            "measure_lap" => {
                let out = self.world.measure_lap(arg_u32(args, 0, name)?, arg_u32(args, 1, name)?, &arg_json(args, 2, name)?)?;
                json!(out)
            }
            "car_limits_json" => {
                let out = self.world.car_limits_json(arg_u32(args, 0, name)?, &arg_json(args, 1, name)?)?;
                json!(out)
            }
            "set_sector_gates" => {
                self.world.set_sector_gates(arg_f64(args, 0, name)?, arg_f64(args, 1, name)?)?;
                Value::Null
            }
            "ai_plan_limits" => {
                let data: Vec<f32> = match self.world.ai_plan_limits(arg_usize(args, 0, name)?) {
                    Some((grip, rows)) => {
                        #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
                        let mut out = vec![grip as f32, rows.len() as f32];
                        #[allow(clippy::cast_possible_truncation)]
                        out.extend(rows.iter().flat_map(|r| r.map(|x| x as f32)));
                        out
                    }
                    None => Vec::new(),
                };
                json!({ "__typed": "f32", "data": data })
            }
            "tyre_radii_m" => {
                let data: Vec<f64> = self.world.tyre_radii_m(arg_usize(args, 0, name)?).map(Vec::from).unwrap_or_default();
                json!({ "__typed": "f64", "data": data })
            }
            "battery_shares" => json!({ "__typed": "f32", "data": self.world.battery_shares().to_vec() }),
            _ => return Ok(json!({ "applied": false, "result": Value::Null })),
        };
        Ok(json!({ "applied": true, "result": result }))
    }

    /// Zero force and the wheel let go of, if this session drives it (a probe that only traded hellos leaves force
    /// another session or the relay drives alone).
    fn let_go_of_wheel(&mut self) {
        if self.holds_wheel {
            self.holds_wheel = false;
            self.config.wheel.zero();
            self.config.wheel.unhold();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.let_go_of_wheel();
    }
}

fn num(m: &Value, k: &str) -> Result<f64, String> {
    m.get(k).and_then(Value::as_f64).ok_or_else(|| format!("{k} missing or not a number"))
}

fn index(m: &Value, k: &str) -> Result<usize, String> {
    m.get(k).and_then(Value::as_u64).and_then(|v| usize::try_from(v).ok()).ok_or_else(|| format!("{k} missing or not a car index"))
}

fn code(m: &Value, k: &str) -> Result<u32, String> {
    m.get(k).and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).ok_or_else(|| format!("{k} missing or not a vehicle code"))
}

fn text<'a>(m: &'a Value, k: &str) -> Result<&'a str, String> {
    m.get(k).and_then(Value::as_str).ok_or_else(|| format!("{k} missing"))
}

/// A request's `json`: the JSON as text, or as the object itself.
fn json_text(m: &Value, request: &str) -> Result<String, String> {
    match m.get("json") {
        Some(Value::String(s)) => Ok(s.clone()),
        Some(v @ Value::Object(_)) => Ok(v.to_string()),
        _ => Err(format!("{request}: json missing")),
    }
}

fn arg_val<'a>(args: &'a [Value], idx: usize, name: &str) -> Result<&'a Value, String> {
    args.get(idx).ok_or_else(|| format!("fieldCall {name}: arg {idx} missing"))
}

fn arg_u32(args: &[Value], idx: usize, name: &str) -> Result<u32, String> {
    arg_val(args, idx, name)?
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())
        .ok_or_else(|| format!("fieldCall {name}: arg {idx} not a u32"))
}

fn arg_usize(args: &[Value], idx: usize, name: &str) -> Result<usize, String> {
    arg_val(args, idx, name)?
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .ok_or_else(|| format!("fieldCall {name}: arg {idx} not an index"))
}

fn arg_f64(args: &[Value], idx: usize, name: &str) -> Result<f64, String> {
    arg_val(args, idx, name)?
        .as_f64()
        .ok_or_else(|| format!("fieldCall {name}: arg {idx} not a number"))
}

fn arg_bool(args: &[Value], idx: usize, name: &str) -> Result<bool, String> {
    match arg_val(args, idx, name)? {
        Value::Bool(b) => Ok(*b),
        Value::Number(n) if n.as_u64() == Some(0) || n.as_f64() == Some(0.0) => Ok(false),
        Value::Number(n) if n.as_u64() == Some(1) || n.as_f64() == Some(1.0) => Ok(true),
        _ => Err(format!("fieldCall {name}: arg {idx} not a bool")),
    }
}

fn arg_json(args: &[Value], idx: usize, name: &str) -> Result<String, String> {
    match arg_val(args, idx, name)? {
        Value::String(s) => Ok(s.clone()),
        v @ Value::Object(_) => Ok(v.to_string()),
        _ => Err(format!("fieldCall {name}: arg {idx} not JSON text or object")),
    }
}

fn typed_array_slice<'a>(v: &'a Value, what: &str) -> Result<&'a [Value], String> {
    match v {
        Value::Array(a) => Ok(a.as_slice()),
        Value::Object(o) => match o.get("data") {
            Some(Value::Array(a)) => Ok(a.as_slice()),
            _ => Err(format!("{what}: typed array missing data array")),
        },
        _ => Err(format!("{what}: expected number array")),
    }
}

fn arg_f64_vec(args: &[Value], idx: usize, name: &str) -> Result<Vec<f64>, String> {
    let what = format!("fieldCall {name}: arg {idx}");
    let slice = typed_array_slice(arg_val(args, idx, name)?, &what)?;
    slice
        .iter()
        .map(|v| v.as_f64().ok_or_else(|| format!("{what}: element not a number")))
        .collect()
}

fn f32_vec_val(v: &Value, what: &str) -> Result<Vec<f32>, String> {
    let slice = typed_array_slice(v, what)?;
    #[allow(clippy::cast_possible_truncation)]
    slice
        .iter()
        .map(|x| x.as_f64().map(|n| n as f32).ok_or_else(|| format!("{what}: element not a number")))
        .collect()
}

/// A track id that is one safe path segment.
#[must_use]
pub fn safe_track_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') && !id.starts_with('-')
}

/// The track's collider: base64 `lctg` (and `lctw`) in the request, else `<game>/sim/<trackId>.lctg` (and `.lctw`).
fn track_bytes(m: &Value, game: Option<&Path>) -> Result<(Vec<u8>, Option<Vec<u8>>), String> {
    if let Some(g) = m.get("lctg").and_then(Value::as_str) {
        let ground = BASE64.decode(g).map_err(|e| format!("lctg: {e}"))?;
        let walls = match m.get("lctw").and_then(Value::as_str) {
            Some(w) => Some(BASE64.decode(w).map_err(|e| format!("lctw: {e}"))?),
            None => None,
        };
        return Ok((ground, walls));
    }
    let id = text(m, "trackId")?;
    if !safe_track_id(id) {
        return Err(format!("trackId {id:?} is not a track id"));
    }
    let dir = game.ok_or("no game folder to load the track from")?.join("sim");
    let ground = std::fs::read(dir.join(format!("{id}.lctg"))).map_err(|e| format!("no collider for track {id} ({e}): send lctg in loadTrack"))?;
    let walls = std::fs::read(dir.join(format!("{id}.lctw"))).ok();
    Ok((ground, walls))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_is_the_pages() {
        assert_eq!(abi_sha256_hex(), "7b72a6e351866c478a19e8eaff1e65b1ed5eeca63a186667140f8f130e9a7e16");
    }

    #[test]
    fn track_ids() {
        assert!(safe_track_id("rwanda_official") && safe_track_id("vir-patriot"));
        for bad in ["", "..", "a/b", "a\\b", "-x", "a.b", "x:y"] {
            assert!(!safe_track_id(bad), "{bad}");
        }
    }

    #[test]
    fn backend_mode_offset_is_the_pages() {
        // HudFrame.f.backend_mode.offset in abi.ts
        assert_eq!(core::mem::offset_of!(HudFrame, backend_mode), 1032);
    }
}
