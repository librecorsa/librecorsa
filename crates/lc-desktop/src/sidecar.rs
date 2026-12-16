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
//! Binary frames (`lc_sim::abi::encode_ws_frame`): INPUT from the page. As the WASM worker's `autoStep` does
//! (`wasm-sim-worker.ts`), each INPUT advances the world by its command's `frame_dt_s` (whole fixed steps, the rest
//! carried, at most [`MAX_COMMAND_DT_S`] a command): that is how the page's live loop drives it, one INPUT per display
//! frame. A hello with `autoStep: false` turns that off, and only `step` requests move the world (replays, headless
//! checks). After each advance or `step` (before the `step`'s ack): POSES (the grid up to its last car), HUD
//! (`backend_mode` NATIVE_SIDECAR), FLUX and FFB (the steps' samples, oldest first). The player's newest FFB sample of
//! each advance also goes to the wheel ([`crate::wheel`]); a session that ends or sends `stop {zeroForce:true}`
//! leaves it at zero.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::Arc;

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use lc_ai::SimWorld;
use lc_input::ring::FfbSample;
use lc_sim::abi::{
    self, ABI_VERSION, CarPoseFrame, HudFrame, InputCommand, MAX_GRID_CARS, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES, TrackSectorFluxBuffer,
    WS_FRAME_HEADER_BYTES, WS_FRAME_VERSION, WsFrameKind, backend_mode, pose_flag,
};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::wheel::{Feeder, Wheel};

/// Close code for a page built against another ABI (the page does not reconnect).
pub const CLOSE_ABI_MISMATCH: u16 = 4400;
/// Most sim time one command advances (s): a stalled page does not make the sim run away (`wasm-sim-worker.ts`).
pub const MAX_COMMAND_DT_S: f64 = 0.1;
/// Most fixed steps one command or one `step` runs.
pub const MAX_STEPS_PER_CALL: u32 = 1000;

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
}

impl Session {
    fn new(config: SidecarConfig, out: UnboundedSender<FromSim>, greeted: Arc<AtomicBool>) -> Self {
        let mut world = SimWorld::on_flat_ground();
        world.all_full_2khz = config.full_2khz;
        Self {
            config,
            world,
            image: vec![0; SAB_TOTAL_BYTES],
            out,
            greeted,
            holds_wheel: false,
            auto_step: true,
            carry_s: 0.0,
            frame: vec![0; WS_FRAME_HEADER_BYTES + size_of::<CarPoseFrame>() * MAX_GRID_CARS],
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
        if h.kind != WsFrameKind::Input {
            return;
        }
        let at = abi::sab_cmd_offset(0);
        let n = size_of::<InputCommand>();
        self.image[at..at + n].copy_from_slice(&msg[h.payload_offset..h.payload_offset + n]);
        if self.auto_step {
            self.advance();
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
                let idx = index(m, "carIdx")?;
                let coverage = w.v4_coverage(idx).ok_or_else(|| format!("v4Coverage: no car at grid place {idx}"))?;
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
        let hud = abi::sab_hud_offset(0);
        self.send_frame(WsFrameKind::Hud, tick, hud, size_of::<HudFrame>(), Some(core::mem::offset_of!(HudFrame, backend_mode)));
        self.send_frame(WsFrameKind::Flux, tick, abi::sab_flux_offset(0), size_of::<TrackSectorFluxBuffer>(), None);
        let samples = abi::read_header_ffb_write_idx(&self.image) as usize;
        if samples > 0 {
            self.send_frame(WsFrameKind::Ffb, tick, SAB_FFB_RING_OFFSET, samples * 4, None);
            let at = SAB_FFB_RING_OFFSET + (samples - 1) * 4;
            let newest = f32::from_le_bytes([self.image[at], self.image[at + 1], self.image[at + 2], self.image[at + 3]]);
            if !self.holds_wheel {
                self.config.wheel.hold();
                self.holds_wheel = true;
            }
            self.config.wheel.push(Feeder::Sidecar, FfbSample::force(newest, 0.0, 0.0));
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
        assert_eq!(abi_sha256_hex(), "acf8efcf29b47f42ddaaeb5413bfd3952bc08abe490177362cca8dabf33d020e");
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
