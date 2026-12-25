//! The native sidecar over a real WebSocket, as the page drives it (`sidecar-transport.ts`, `v4-transport.ts`):
//! the hello and its 4400 on a mismatch, the locked V4 scenario replayed with its INPUT frames (as the live page does,
//! each INPUT advancing the world by its frame time, and request by request with `autoStep: false`), every binary
//! frame decoded back into the shared buffer's image, every request the page sends, and the wheel zeroed by
//! `stop {zeroForce:true}`.

mod common;

use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use lc_ai::SimWorld;
use lc_ai::world::{REMOTE_ENTRY_F32, REMOTE_FEED_F32, REMOTE_INCIDENT_BASE};
use lc_input::backend::dry_run::DryEvent;
use lc_sim::abi::{
    self, CarPoseFrame, FieldCommand, FieldFrame, HudFrame, InputCommand, MAX_GRID_CARS, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES,
    TrackSectorFluxBuffer, WsFrameKind, backend_mode, car_status_flag,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

const ABI: &str = "34ca9719a6198fe7dde2fd7bdbbafc40e6a5a0d76599fb842ecd7722be070966";
const STEPS: u32 = 25;

fn fixture() -> Value {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../lc-wasm/tests/fixtures/world_scenario_v4.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The scenario's command for call `k`, as the page writes one (`world_determinism.rs`).
#[allow(clippy::cast_possible_truncation)]
fn command(c: &Value, k: usize) -> InputCommand {
    let mut cmd = InputCommand::zeroed();
    cmd.seq = u32::try_from(k + 1).unwrap();
    cmd.flags = u32::try_from(c["flags"].as_u64().unwrap()).unwrap();
    cmd.frame_dt_s = f64::from(STEPS) * abi::FIXED_DT_S;
    cmd.throttle = c["throttle"].as_f64().unwrap() as f32;
    cmd.brake = c["brake"].as_f64().unwrap() as f32;
    cmd.steer = c["steer"].as_f64().unwrap() as f32;
    cmd.folded_frames = 1;
    cmd
}

fn command_bytes(cmd: &InputCommand) -> Vec<u8> {
    let mut b = vec![0u8; size_of::<InputCommand>()];
    cmd.write_le(&mut b);
    b
}

/// The scenario in process: the image after each call, and the final state digest.
fn in_process(f: &Value, full_2khz: bool) -> (Vec<Vec<u8>>, String) {
    let mut w = SimWorld::on_flat_ground();
    w.all_full_2khz = full_2khz;
    for op in f["ops"].as_array().unwrap() {
        let n = |k: &str| op[k].as_f64().unwrap();
        let i = |k: &str| usize::try_from(op[k].as_u64().unwrap()).unwrap();
        match op["op"].as_str().unwrap() {
            "setup" => w.load_setup_lcs4(i("car"), &unhex(op["lcs4"].as_str().unwrap())).unwrap(),
            "spawn" => w.spawn_car(i("car"), u32::try_from(op["vehicle"].as_u64().unwrap()).unwrap(), n("x"), n("y"), n("z"), n("yaw"), n("speed")).unwrap(),
            "water" => w.set_water_mm(n("mm")),
            "evolution" => w.init_track_evolution(n("length_m"), n("base_c")),
            other => panic!("unknown op {other}"),
        }
    }
    let mut image = vec![0u8; SAB_TOTAL_BYTES];
    let mut images = Vec::new();
    for (k, c) in f["commands"].as_array().unwrap().iter().enumerate() {
        command(c, k).write_le(&mut image[abi::sab_cmd_offset(0)..]);
        abi::write_header_ffb_write_idx(&mut image, 0);
        w.step_sab_image(&mut image, STEPS).unwrap();
        images.push(image.clone());
    }
    (images, w.state_sha256_hex())
}

async fn connect(port: u16) -> Ws {
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/sim")).await.unwrap();
    ws
}

fn hello(abi_sha: &str, abi_version: u32) -> Message {
    Message::text(json!({"type": "hello", "abiSha256": abi_sha, "abiVersion": abi_version, "wsFrameVersion": 1, "client": "librecorsa-web"}).to_string())
}

/// How the page moves the world.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Drive {
    /// The live page: each INPUT advances it by its frame time
    Live,
    /// `autoStep: false`, then `step` requests
    Lockstep,
}

async fn next(ws: &mut Ws) -> Message {
    tokio::time::timeout(Duration::from_secs(30), ws.next()).await.expect("no message in 30 s").expect("socket ended").expect("socket error")
}

/// The page's side: what came in so far.
struct Page {
    ws: Ws,
    next_id: u64,
    texts: Vec<Value>,
    image: Vec<u8>,
    frames: usize,
    frame_kinds: Vec<WsFrameKind>,
    hud_modes: Vec<u32>,
}

impl Page {
    async fn open(port: u16, drive: Drive) -> Self {
        let mut ws = connect(port).await;
        let mut h = json!({"type": "hello", "abiSha256": ABI, "abiVersion": 2, "wsFrameVersion": 1, "client": "librecorsa-web"});
        if drive == Drive::Lockstep {
            h["autoStep"] = json!(false);
        }
        ws.send(Message::text(h.to_string())).await.unwrap();
        let mut page = Self {
            ws,
            next_id: 1,
            texts: Vec::new(),
            image: vec![0; SAB_TOTAL_BYTES],
            frames: 0,
            frame_kinds: Vec::new(),
            hud_modes: Vec::new(),
        };
        let h = page.wait_text(|v| v["type"] == "hello").await;
        assert_eq!((h["abiSha256"].as_str(), h["abiVersion"].as_u64(), h["wsFrameVersion"].as_u64()), (Some(ABI), Some(2), Some(1)));
        page.wait_text(|v| v["type"] == "ffbStatus").await;
        page
    }

    /// Takes one message: a text kept, a binary frame copied into the image as the page's transport does.
    async fn take(&mut self) -> Option<Value> {
        match next(&mut self.ws).await {
            Message::Text(t) => {
                let v: Value = serde_json::from_str(t.as_str()).unwrap();
                self.texts.push(v.clone());
                Some(v)
            }
            Message::Binary(b) => {
                self.on_frame(&b);
                None
            }
            Message::Close(c) => panic!("closed: {c:?}"),
            _ => None,
        }
    }

    fn on_frame(&mut self, b: &[u8]) {
        let h = abi::decode_ws_frame(b).expect("a frame the page takes");
        let payload = &b[h.payload_offset..h.payload_offset + h.payload_len as usize];
        self.frames += 1;
        self.frame_kinds.push(h.kind);
        match h.kind {
            WsFrameKind::Poses => {
                let n = payload.len() / size_of::<CarPoseFrame>();
                assert!((1..=MAX_GRID_CARS).contains(&n));
                let at = abi::sab_pose_offset(0, 0);
                self.image[at..at + payload.len()].copy_from_slice(payload);
                self.image[at + payload.len()..at + MAX_GRID_CARS * size_of::<CarPoseFrame>()].fill(0);
            }
            WsFrameKind::Field => {
                assert_eq!(payload.len(), size_of::<FieldFrame>());
                let at = abi::sab_field_offset(0);
                self.image[at..at + payload.len()].copy_from_slice(payload);
            }
            WsFrameKind::Hud => {
                assert_eq!(payload.len(), size_of::<HudFrame>());
                let at = abi::sab_hud_offset(0);
                self.image[at..at + payload.len()].copy_from_slice(payload);
                self.hud_modes.push(HudFrame::read_le(payload).backend_mode);
            }
            WsFrameKind::Flux => {
                assert_eq!(payload.len(), size_of::<TrackSectorFluxBuffer>());
                let at = abi::sab_flux_offset(0);
                self.image[at..at + payload.len()].copy_from_slice(payload);
            }
            WsFrameKind::Ffb => {
                self.image[SAB_FFB_RING_OFFSET..SAB_FFB_RING_OFFSET + payload.len()].copy_from_slice(payload);
                abi::write_header_ffb_write_idx(&mut self.image, u32::try_from(payload.len() / 4).unwrap());
            }
            WsFrameKind::Input => panic!("INPUT goes the other way"),
            WsFrameKind::FieldCmd => panic!("FIELD_CMD goes the other way"),
        }
    }

    async fn wait_text(&mut self, want: impl Fn(&Value) -> bool) -> Value {
        loop {
            if let Some(v) = self.take().await {
                if want(&v) {
                    return v;
                }
            }
        }
    }

    /// A request `{...body, type, id}`, answered with its ack (an error fails the test).
    async fn control(&mut self, kind: &str, body: Value) -> Value {
        let r = self.ask(kind, body).await;
        assert_eq!(r["type"], "ack", "{kind}: {r}");
        r
    }

    /// A request `{...body, type, id}` and its answer, ack or error.
    async fn ask(&mut self, kind: &str, mut body: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        body["type"] = json!(kind);
        body["id"] = json!(id);
        self.ws.send(Message::text(body.to_string())).await.unwrap();
        self.wait_text(|v| v["id"] == id).await
    }

    async fn wait_frames(&mut self, n: usize) {
        while self.frames < n {
            self.take().await;
        }
    }

    async fn input(&mut self, cmd: &InputCommand) {
        let mut frame = vec![0u8; 16 + size_of::<InputCommand>()];
        let n = abi::encode_ws_frame(&mut frame, WsFrameKind::Input, cmd.seq, &command_bytes(cmd)).unwrap();
        self.ws.send(Message::binary(frame[..n].to_vec())).await.unwrap();
        // The page keeps the command it sent in its own command slot
        cmd.write_le(&mut self.image[abi::sab_cmd_offset(0)..]);
    }

    async fn field_cmd(&mut self, cmd: &FieldCommand) {
        let mut payload = vec![0u8; size_of::<FieldCommand>()];
        cmd.write_le(&mut payload);
        let mut frame = vec![0u8; 16 + size_of::<FieldCommand>()];
        let n = abi::encode_ws_frame(&mut frame, WsFrameKind::FieldCmd, cmd.seq, &payload).unwrap();
        self.ws.send(Message::binary(frame[..n].to_vec())).await.unwrap();
        cmd.write_le(&mut self.image[abi::SAB_FIELD_CMD_OFFSET..]);
    }

    async fn field_call(&mut self, name: &str, args: Value) -> Value {
        self.control("fieldCall", json!({"name": name, "args": args})).await
    }
}

/// The scenario's setup over the socket: its setups, cars, water and track evolution.
async fn setup(page: &mut Page, f: &Value) {
    for op in f["ops"].as_array().unwrap() {
        match op["op"].as_str().unwrap() {
            "setup" => {
                let lcs4 = BASE64.encode(unhex(op["lcs4"].as_str().unwrap()));
                page.control("applySetup", json!({"carIdx": op["car"], "lcs4": lcs4})).await;
            }
            "spawn" => {
                let body = json!({"carIdx": op["car"], "vehicleCode": op["vehicle"], "x": op["x"], "y": op["y"], "z": op["z"], "yawRad": op["yaw"], "speedMs": op["speed"]});
                page.control("spawnCar", body).await;
            }
            "water" => {
                page.control("setWaterMm", json!({"waterMm": op["mm"]})).await;
            }
            "evolution" => {
                page.control("initTrackEvolution", json!({"trackLengthM": op["length_m"], "baseTrackTempC": op["base_c"]})).await;
            }
            other => panic!("unknown op {other}"),
        }
    }
}

/// The scenario over the socket: the images the frames rebuilt (one per call), and the state digest.
async fn replay(page: &mut Page, f: &Value, drive: Drive) -> (Vec<Vec<u8>>, String) {
    setup(page, f).await;
    let mut images = Vec::new();
    for (k, c) in f["commands"].as_array().unwrap().iter().enumerate() {
        let before = page.frames;
        page.input(&command(c, k)).await;
        let tick = u64::from(STEPS) * (k as u64 + 1);
        if drive == Drive::Lockstep {
            let ack = page.control("step", json!({"steps": STEPS})).await;
            assert_eq!(ack["tickSeq"].as_u64(), Some(tick));
            assert_eq!(page.frames - before, 5, "POSES, FIELD, HUD, FLUX and FFB before the step's ack");
            assert_eq!(
                &page.frame_kinds[before..],
                &[WsFrameKind::Poses, WsFrameKind::Field, WsFrameKind::Hud, WsFrameKind::Flux, WsFrameKind::Ffb],
                "exact binary frame order",
            );
        } else {
            // The command's 25 fixed steps (frame_dt_s = 0.05 s), and nothing more
            page.wait_frames(before + 5).await;
            assert_eq!(
                &page.frame_kinds[before..],
                &[WsFrameKind::Poses, WsFrameKind::Field, WsFrameKind::Hud, WsFrameKind::Flux, WsFrameKind::Ffb],
                "exact binary frame order",
            );
        }
        let hud = HudFrame::read_le(&page.image[abi::sab_hud_offset(0)..]);
        assert_eq!(u64::from(hud.tick_seq), tick);
        images.push(page.image.clone());
    }
    let hex = page.control("stateHash", json!({})).await["hex"].as_str().unwrap().to_owned();
    (images, hex)
}

fn chain(images: &[Vec<u8>]) -> String {
    let mut h = Sha256::new();
    for i in images {
        h.update(i);
    }
    hex(&h.finalize())
}

/// The image as the simulation wrote it: the sidecar's only change is the HUD's `backend_mode`.
fn with_mode(image: &[u8], mode: u32) -> Vec<u8> {
    let mut i = image.to_vec();
    let at = abi::sab_hud_offset(0) + core::mem::offset_of!(HudFrame, backend_mode);
    i[at..at + 4].copy_from_slice(&mode.to_le_bytes());
    i
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn abi_mismatch_closes_4400() {
    let g = common::game();
    let s = common::start(&g, true).await;
    for bad in [hello("00", 2), hello(ABI, 1)] {
        let mut ws = connect(s.port).await;
        ws.send(bad).await.unwrap();
        let Message::Text(t) = next(&mut ws).await else { panic!("hello first") };
        let h: Value = serde_json::from_str(t.as_str()).unwrap();
        assert_eq!((h["type"].as_str(), h["abiSha256"].as_str()), (Some("hello"), Some(ABI)));
        let Message::Close(Some(c)) = next(&mut ws).await else { panic!("close next") };
        assert_eq!(c.code, CloseCode::from(4400));
    }
    // Requests before a hello are refused, and a foreign page can't open the socket
    let mut ws = connect(s.port).await;
    ws.send(Message::text(r#"{"type":"stateHash","id":7}"#)).await.unwrap();
    let Message::Text(t) = next(&mut ws).await else { panic!() };
    let e: Value = serde_json::from_str(t.as_str()).unwrap();
    assert_eq!((e["type"].as_str(), e["id"].as_u64()), (Some("error"), Some(7)));
    let mut req = format!("ws://127.0.0.1:{}/sim", s.port).into_client_request().unwrap();
    req.headers_mut().insert("origin", "https://evil.example".parse().unwrap());
    assert!(tokio_tungstenite::connect_async(req).await.is_err());
    let mut req = format!("ws://127.0.0.1:{}/sim", s.port).into_client_request().unwrap();
    req.headers_mut().insert("origin", format!("http://localhost:{}", s.port).parse().unwrap());
    assert!(tokio_tungstenite::connect_async(req).await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn v4_scenario_live_on_the_hybrid_cadence_is_the_locked_digest() {
    let f = fixture();
    let expect = &f["expect"];
    let g = common::game();
    let s = common::start(&g, false).await;
    let mut page = Page::open(s.port, Drive::Live).await;
    let (images, state) = replay(&mut page, &f, Drive::Live).await;
    let (local, local_state) = in_process(&f, false);

    assert_eq!(state, expect["state_sha256"].as_str().unwrap(), "canonical state over the socket");
    assert_eq!(local_state, state);
    let sim_mode = HudFrame::read_le(&local[0][abi::sab_hud_offset(0)..]).backend_mode;
    let rebuilt: Vec<Vec<u8>> = images.iter().map(|i| with_mode(i, sim_mode)).collect();
    // The socket now carries POSES, FIELD, HUD, FLUX and FFB: the entire SAB image matches in-process bit for bit
    for (k, (a, b)) in rebuilt.iter().zip(&local).enumerate() {
        assert!(a == b, "call {k}: the frames rebuilt another image");
    }
    assert_eq!(hex(&Sha256::digest(rebuilt.last().unwrap())), expect["sab_sha256"].as_str().unwrap());
    assert_eq!(chain(&rebuilt), expect["sab_chain_sha256"].as_str().unwrap(), "bit for bit, every call");

    let hud = HudFrame::read_le(&images.last().unwrap()[abi::sab_hud_offset(0)..]);
    assert_eq!(hud.state_hash_lo, u64::from_le_bytes(unhex(&state)[..8].try_into().unwrap()));
    assert!(page.hud_modes.iter().all(|m| *m == backend_mode::NATIVE_SIDECAR));
    let flux = TrackSectorFluxBuffer::read_le(&images.last().unwrap()[abi::sab_flux_offset(0)..]);
    assert_eq!(flux.sector_count, 64);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn v4_scenario_full_2khz_matches_in_process_and_zeroes_the_wheel() {
    let f = fixture();
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Lockstep).await;
    let (images, state) = replay(&mut page, &f, Drive::Lockstep).await;
    let (local, local_state) = in_process(&f, true);
    assert_eq!(state, local_state, "full 2 kHz over the socket = in process");
    assert_ne!(state, f["expect"]["state_sha256"].as_str().unwrap(), "full 2 kHz is not the hybrid cadence");
    let sim_mode = HudFrame::read_le(&local[0][abi::sab_hud_offset(0)..]).backend_mode;
    // Every region the socket carries matches in-process bit for bit (including FieldFrame)
    assert!(images.iter().zip(&local).all(|(a, b)| with_mode(a, sim_mode) == *b));
    let hud = HudFrame::read_le(&images.last().unwrap()[abi::sab_hud_offset(0)..]);
    assert_eq!((hud.backend_mode, hud.state_hash_lo), (backend_mode::NATIVE_SIDECAR, u64::from_le_bytes(unhex(&state)[..8].try_into().unwrap())));
    assert_eq!(TrackSectorFluxBuffer::read_le(&images.last().unwrap()[abi::sab_flux_offset(0)..]).sector_count, 64);

    // The player's force reached the wheel, which says so
    let until = Instant::now() + Duration::from_secs(5);
    let log = loop {
        if let Some(l) = s.backend.log() {
            if l.forces().iter().any(|f| *f != 0.0) {
                break l;
            }
        }
        assert!(Instant::now() < until, "no force reached the dry-run wheel");
        page.input(&command(&f["commands"][0], 99)).await;
        page.control("step", json!({"steps": 1})).await;
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    if !page.texts.iter().any(|v| v["type"] == "ffbStatus" && v["nativeFfbActive"] == true) {
        page.wait_text(|v| v["type"] == "ffbStatus" && v["nativeFfbActive"] == true).await;
    }
    let active = page.texts.iter().rev().find(|v| v["type"] == "ffbStatus").unwrap().clone();
    assert_eq!(active["suppressWebHid"], true, "{active}");

    // A probe that only trades hellos and goes leaves the force alone
    let zeroes = log.events().iter().filter(|e| **e == DryEvent::StopAndZero).count();
    let probe = Page::open(s.port, Drive::Live).await;
    drop(probe);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(s.wheel.state().active, "a probe closing let go of the wheel");
    assert_eq!(log.events().iter().filter(|e| **e == DryEvent::StopAndZero).count(), zeroes);

    // stop {zeroForce:true}: zero, and the wheel let go of
    page.control("stop", json!({"zeroForce": true})).await;
    let until = Instant::now() + Duration::from_secs(5);
    while log.events().last() != Some(&DryEvent::StopAndZero) {
        assert!(Instant::now() < until, "the wheel was not zeroed: {:?}", log.events().last());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let off = page.wait_text(|v| v["type"] == "ffbStatus" && v["nativeFfbActive"] == false).await;
    assert_eq!(off["suppressWebHid"], false);
    assert!(!s.wheel.state().active);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_page_that_goes_leaves_the_wheel_at_zero() {
    let f = fixture();
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Live).await;
    replay(&mut page, &f, Drive::Live).await;
    let until = Instant::now() + Duration::from_secs(5);
    while !s.wheel.state().active {
        assert!(Instant::now() < until, "the wheel never opened");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let log = s.backend.log().unwrap();
    drop(page);
    let until = Instant::now() + Duration::from_secs(5);
    while log.events().last() != Some(&DryEvent::StopAndZero) {
        assert!(Instant::now() < until, "the wheel was not zeroed when the page went");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// With the 500 Hz playout on, a live page at 60 fps (each INPUT advancing 1/60 s, 8 or 9 steps) hands the wheel every
/// step it simulates, in order, and the force loop plays them one a tick.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_playout_gets_every_step_at_60_fps() {
    let f = fixture();
    let g = common::game();
    let s = common::start(&g, true).await;
    s.wheel.set_playout(true);
    let mut page = Page::open(s.port, Drive::Live).await;
    setup(&mut page, &f).await;
    let frame = Duration::from_secs_f64(1.0 / 60.0);
    let started = Instant::now();
    let mut frames = 0u32;
    for k in 0..120 {
        let mut cmd = command(&f["commands"][k % 4], k);
        cmd.frame_dt_s = 1.0 / 60.0;
        let before = page.frames;
        page.input(&cmd).await;
        page.wait_frames(before + 5).await;
        frames += 1;
        tokio::time::sleep_until((started + frame * frames).into()).await;
    }
    let took = started.elapsed();
    let steps = u64::from(HudFrame::read_le(&page.image[abi::sab_hud_offset(0)..]).tick_seq);
    assert!((990..=1010).contains(&steps), "2 s at 500 Hz: {steps}");
    // The queue plays out (under the 50 ms idle zero), then nothing moves
    tokio::time::sleep(Duration::from_millis(200)).await;
    let st = s.wheel.playout_stats();
    assert!(st.on, "{st:?}");
    assert_eq!(st.pushed, steps, "every step reached the wheel: {st:?}");
    assert_eq!(st.flushed, 0, "the steps followed on: {st:?}");
    assert_eq!(st.played + st.dropped + st.depth, st.pushed, "{st:?}");
    // A loaded test machine sends some frames late; the playout catches up by cutting, never by reordering
    assert!(st.played * 4 >= st.pushed * 3, "most steps played: {st:?}");
    assert!(st.in_order * 10 >= st.played * 9, "in order: {st:?}");
    // Every tick of the loop either played a step or held one: a page slower than real time (a debug build) holds more
    assert!(st.played + st.held <= u64::try_from(took.as_millis()).unwrap() / 2 + 60, "{took:?} {st:?}");
    eprintln!("playout at 60 fps over the socket, {took:?} for 120 frames: {st:?}");
    drop(page);
    let log = s.backend.log().unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    while log.events().last() != Some(&DryEvent::StopAndZero) {
        assert!(Instant::now() < until, "the wheel was not zeroed when the page went");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn synth_record(tag: &str) -> String {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../lc-track/tests/oracle/collider_synth.txt")).unwrap();
    let prefix = format!("{tag} ");
    text.lines().find_map(|l| l.strip_prefix(&prefix)).unwrap().to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_request_the_page_sends() {
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Lockstep).await;
    let (lctg, lctw) = (synth_record("lctg"), synth_record("lctw"));

    // loadTrack: the collider in the request, or the game's own copy by id; never a path out of the folder
    page.control("loadTrack", json!({"lctg": lctg, "lctw": lctw})).await;
    std::fs::create_dir_all(g.game.join("sim")).unwrap();
    std::fs::write(g.game.join("sim/synth.lctg"), BASE64.decode(&lctg).unwrap()).unwrap();
    page.control("loadTrack", json!({"trackId": "synth"})).await;
    for bad in ["../synth", "sim/synth", "", "a.b"] {
        let r = page.ask("loadTrack", json!({"trackId": bad})).await;
        assert_eq!(r["type"], "error", "{bad:?}: {r}");
    }
    let r = page.ask("loadTrack", json!({"trackId": "rwanda_official"})).await;
    assert_eq!(r["type"], "error");
    assert!(r["message"].as_str().unwrap().contains("no collider for track rwanda_official"), "{r}");
    let r = page.ask("loadTrack", json!({"lctg": "AAAA"})).await;
    assert_eq!(r["type"], "error", "{r}");

    // loadCar is spawnCar; registerCarConfig refuses what isn't a car config
    page.control("loadCar", json!({"carIdx": 0, "vehicleCode": 0, "x": 0.0, "y": 0.6, "z": 0.0, "yawRad": 0.0, "speedMs": 0.0})).await;
    let r = page.ask("registerCarConfig", json!({"vehicleCode": 7, "json": "{not json"})).await;
    assert_eq!(r["type"], "error", "{r}");
    // ... and takes a config with its garage tables, as text or as an object, passed through to the world
    let gt3: Value = serde_json::from_str(lc_sim::config::AMG_GT3_JSON).unwrap();
    let envelope = json!({"config": gt3, "garage": {"fuel_kg": 18.5, "static_toe_deg": [-0.1, 0.1], "steer_ratio": 13.0, "cockpit_diff": false}});
    page.control("registerCarConfig", json!({"vehicleCode": 7, "json": envelope.to_string()})).await;
    page.control("registerCarConfig", json!({"vehicleCode": 8, "json": envelope})).await;
    // ... and measures a car with no model id for the driver, as text; given back, the same is its answer
    let limits = page.field_call("car_limits_json", json!([7, "{}"])).await;
    let text = limits["result"].as_str().expect("the limits as text").to_owned();
    assert!(serde_json::from_str::<Value>(&text).unwrap()["speedsMs"].as_array().unwrap().len() >= 2, "{text}");
    let again = page.field_call("car_limits_json", json!([7, text])).await;
    assert_eq!((again["applied"].as_bool(), &again["result"]), (Some(true), &limits["result"]));
    page.control("spawnCar", json!({"carIdx": 3, "vehicleCode": 7, "x": 6.0, "y": 0.6, "z": 0.0, "yawRad": 0.0, "speedMs": 0.0})).await;
    let r = page.ask("registerCarConfig", json!({"vehicleCode": 8, "json": {"config": gt3, "garage": {"fuel_kg": -1.0}}})).await;
    assert_eq!(r["type"], "error", "a negative fuel load: {r}");
    // set_driver_aids: the web's JSON (as text) and the flat form (as an object) are applied; a bad one is refused
    let web_aids = json!({"version": 1, "levels": {"tc": 3, "tc2": 4, "tc_slip_angle": 0, "abs": 3}, "auto_shift": true, "auto_clutch": true,
        "steering": {"gamepad_assist": true, "rim_speed_deg_s": 900, "steer_ratio": 12.6}, "car": {"factory_tc": true}});
    let r = page.control("set_driver_aids", json!({"car_idx": 0, "json": web_aids.to_string()})).await;
    assert_eq!(r["applied"], true, "{r}");
    let r = page.control("set_driver_aids", json!({"car_idx": 3, "json": {"enabled": true, "tc_level": 6, "abs_level": 6}})).await;
    assert_eq!(r["applied"], true, "{r}");
    let r = page.ask("set_driver_aids", json!({"car_idx": 0, "json": "{\"version\": 2}"})).await;
    assert_eq!(r["type"], "error", "a version this sim does not read: {r}");
    let r = page.ask("set_driver_aids", json!({"car_idx": 20, "json": "{}"})).await;
    assert_eq!(r["type"], "error", "car 20 is past the grid: {r}");
    let r = page.ask("spawnCar", json!({"carIdx": 20, "vehicleCode": 0, "x": 0.0, "y": 0.6, "z": 0.0, "yawRad": 0.0, "speedMs": 0.0})).await;
    assert_eq!(r["type"], "error", "car 20 is past the grid: {r}");
    let r = page.ask("step", json!({"steps": 0})).await;
    assert_eq!(r["type"], "error", "{r}");
    let r = page.ask("teleport", json!({})).await;
    assert_eq!(r["type"], "error", "{r}");
    // The session by name, race control's calls and the AI track (where each car is on the lap)
    page.control("setRaceSession", json!({"carIdx": 0, "json": {"session": "qualifying"}})).await;
    page.control("setRaceControl", json!({"carIdx": 0, "json": {"safetyCar": true, "autoOvertake": false}})).await;
    let r = page.ask("setRaceControl", json!({"carIdx": 0, "json": {"yellow": true}})).await;
    assert_eq!(r["type"], "error", "{r}");
    let ring: Vec<Value> = (0..64)
        .map(|i| {
            let a = f64::from(i) * std::f64::consts::TAU / 64.0;
            json!({"p": [100.0 * lc_math::det64::cos(a), 0.0, 100.0 * lc_math::det64::sin(a)], "w": 12.0})
        })
        .collect();
    page.control("loadAiTrack", json!({"json": {"metadata": {"lengthMeters": 628.3}, "samples": ring}})).await;
    let r = page.ask("loadAiTrack", json!({"json": {"metadata": {"lengthMeters": 628.3}, "samples": []}})).await;
    assert_eq!(r["type"], "error", "{r}");
    // A pit stop's work, as text or the object; V4 accepts non-negative fuelKg, while negative fuel or an empty place is refused
    page.control("servicePit", json!({"carIdx": 0, "json": "{\"newSet\": true, \"compound\": \"medium\", \"repair\": true}"})).await;
    page.control("servicePit", json!({"carIdx": 3, "json": {"newSet": false, "repair": true}})).await;
    page.control("servicePit", json!({"carIdx": 0, "json": {"newSet": true, "repair": false, "fuelKg": 10.0}})).await;
    let r = page.ask("servicePit", json!({"carIdx": 0, "json": {"newSet": true, "repair": false, "fuelKg": -1.0}})).await;
    assert_eq!(r["type"], "error", "{r}");
    let r = page.ask("servicePit", json!({"carIdx": 5, "json": {"newSet": true, "repair": false}})).await;
    assert_eq!(r["type"], "error", "{r}");
    // The road's surface (the AI track above started a V4 road): the preset, the hold and a restart
    page.control("setTrackSurface", json!({"json": {"preset": "green", "timeScale": 4.0}})).await;
    page.control("initTrackEvolution", json!({"trackLengthM": 628.3, "baseTrackTempC": 30.0})).await;
    page.control("holdFullGrip", json!({"on": true})).await;
    page.control("holdFullGrip", json!({"on": false})).await;
    page.control("resetTrackEvolution", json!({})).await;
    let r = page.ask("setTrackSurface", json!({"json": {"preset": "wet", "timeScale": 1.0}})).await;
    assert_eq!(r["type"], "error", "{r}");
    // The sky; a cloud cover over 1 is refused
    page.control("setSky", json!({"solarWm2": 210.0, "cloud": 0.0, "humidity": 0.5, "airC": 27.0})).await;
    let r = page.ask("setSky", json!({"solarWm2": 210.0, "cloud": 2.0, "humidity": 0.5, "airC": 27.0})).await;
    assert_eq!(r["type"], "error", "{r}");
    page.control("step", json!({"steps": 5})).await;
    assert_eq!(page.control("stateHash", json!({})).await["hex"].as_str().map(str::len), Some(64));
}

/// A valid LCTG v1 of `tris` flat triangles, as large as a real circuit's: the synthetic collider's header, layer table
/// and layer names, with a grid of one cell holding every triangle.
fn big_lctg(tris: u32) -> Vec<u8> {
    let synth = BASE64.decode(synth_record("lctg")).unwrap();
    let u32_at = |at: usize| u32::from_le_bytes(synth[at..at + 4].try_into().unwrap());
    let layers = u32_at(36) as usize;
    let table = &synth[64..64 + layers * 64];
    let names_len = (0..layers).map(|i| u32_at(64 + i * 64 + 48) as usize).sum::<usize>();
    let names_at = synth.len() - names_len.div_ceil(8) * 8;
    let names = &synth[names_at..names_at + names_len];

    let mut b = synth[..64].to_vec();
    let mut put = |at: usize, v: u32| b[at..at + 4].copy_from_slice(&v.to_le_bytes());
    put(24, 1); // nx
    put(28, 1); // nz
    put(40, tris);
    put(44, 0); // no UVs
    put(48, 2); // cellStart: [0, tris]
    put(52, tris);
    put(56, 1); // one cell, not split
    b.extend_from_slice(table);
    let section = |b: &mut Vec<u8>, bytes: &[u8]| {
        b.extend_from_slice(bytes);
        b.resize(b.len().div_ceil(8) * 8, 0);
    };
    let f32s = |v: &mut Vec<u8>, xs: &[f32]| xs.iter().for_each(|x| v.extend_from_slice(&x.to_le_bytes()));
    let (mut tri, mut normal, mut vert_normal) = (Vec::new(), Vec::new(), Vec::new());
    for t in 0..tris {
        #[allow(clippy::cast_precision_loss)]
        let (x, z) = ((t % 200) as f32, (t / 200) as f32);
        f32s(&mut tri, &[x, 0.0, z, x, 0.0, z + 1.0, x + 1.0, 0.0, z]);
        f32s(&mut normal, &[0.0, 1.0, 0.0]);
        f32s(&mut vert_normal, &[0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0]);
    }
    section(&mut b, &tri);
    section(&mut b, &vec![0u8; tris as usize]); // triLayer
    section(&mut b, &(0..tris).flat_map(|_| (-1i32).to_le_bytes()).collect::<Vec<_>>()); // triUVAt
    section(&mut b, &[]); // triUV
    section(&mut b, &normal);
    section(&mut b, &vert_normal);
    section(&mut b, &[0u32, tris].iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>());
    section(&mut b, &(0..tris).flat_map(u32::to_le_bytes).collect::<Vec<_>>());
    section(&mut b, &(-1i32).to_le_bytes()); // cellSplit
    section(&mut b, &[0u8]); // cellSplitK
    section(&mut b, names);
    b
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_real_circuits_collider_loads_over_the_socket() {
    // Larger than the old 1 MiB limit, as Istanbul Park's ~11 MB of base64 is
    let lctg = big_lctg(40_000);
    SimWorld::on_flat_ground().load_track_lctg(&lctg).expect("the synthetic collider is valid");
    let encoded = BASE64.encode(&lctg);
    assert!(encoded.len() > 2 << 20, "{} bytes of base64", encoded.len());
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Lockstep).await;
    page.control("loadTrack", json!({"lctg": encoded})).await;
    // Still answering afterwards, on the collider it was sent
    page.control("loadCar", json!({"carIdx": 0, "vehicleCode": 0, "x": 10.5, "y": 0.6, "z": 10.5, "yawRad": 0.0, "speedMs": 0.0})).await;
    page.control("step", json!({"steps": 5})).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn at_most_four_pages_hold_the_sidecar() {
    use lc_desktop::server::MAX_SIM_SESSIONS;
    use tokio_tungstenite::tungstenite::Error;
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut open = Vec::new();
    for _ in 0..MAX_SIM_SESSIONS {
        open.push(Page::open(s.port, Drive::Lockstep).await);
    }
    match tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/sim", s.port)).await {
        Err(Error::Http(r)) => assert_eq!(r.status(), 503),
        other => panic!("a fifth page got {other:?}"),
    }
    // One page goes: its place is free again as soon as the sidecar sees it close
    let mut first = open.remove(0);
    first.ws.close(None).await.unwrap();
    drop(first);
    let until = Instant::now() + Duration::from_secs(5);
    let fifth = loop {
        match tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/sim", s.port)).await {
            Ok((ws, _)) => break ws,
            Err(Error::Http(r)) if r.status() == 503 && Instant::now() < until => tokio::time::sleep(Duration::from_millis(10)).await,
            Err(e) => panic!("the freed place wasn't given back: {e:?}"),
        }
    };
    drop(fifth);
    // Pages that simply vanish give theirs back too
    drop(open);
    let until = Instant::now() + Duration::from_secs(5);
    let mut again = Vec::new();
    while again.len() < MAX_SIM_SESSIONS {
        match tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/sim", s.port)).await {
            Ok((ws, _)) => again.push(ws),
            Err(Error::Http(r)) if r.status() == 503 && Instant::now() < until => tokio::time::sleep(Duration::from_millis(10)).await,
            Err(e) => panic!("{} of {MAX_SIM_SESSIONS} places came back: {e:?}", again.len()),
        }
    }
}

fn ring_track_json(radius: f64) -> Value {
    let length = std::f64::consts::TAU * radius;
    let ring: Vec<Value> = (0..64)
        .map(|i| {
            let a = f64::from(i) * std::f64::consts::TAU / 64.0;
            json!({"p": [radius * lc_math::det64::cos(a), 0.0, radius * lc_math::det64::sin(a)], "w": 14.0})
        })
        .collect();
    json!({"metadata": {"lengthMeters": length}, "samples": ring})
}

fn simple_pit_lane_json(radius: f64) -> Value {
    let pts: Vec<Value> = (0..=20)
        .map(|i| {
            let a = f64::from(i) * 0.05;
            let r = radius - 6.0;
            json!({"m": f64::from(i) * 5.0, "x": r * lc_math::det64::cos(a), "y": 0.0, "z": r * lc_math::det64::sin(a)})
        })
        .collect();
    json!({
        "entryS": 5.0,
        "exitS": 95.0,
        "leaveM": 0.0,
        "rejoinM": 95.0,
        "limitKmh": 60.0,
        "limitStartM": 15.0,
        "limitEndM": 85.0,
        "path": pts,
        "boxes": [
            {"x": radius - 8.0, "y": 0.0, "z": 50.0, "yawRad": 0.0, "laneM": 50.0, "offsetM": 2.0},
        ],
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn field_cmd_binary_delivery_and_remote_car_incident_in_field_frame() {
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Lockstep).await;

    // Load ring track and spawn car 0 (player) and car 1 (AI driven)
    let track = ring_track_json(100.0);
    page.control("loadAiTrack", json!({"json": track})).await;
    page.control("spawnCar", json!({"carIdx": 0, "vehicleCode": 0, "x": 0.0, "y": 0.0, "z": 0.0, "yawRad": 0.0, "speedMs": 0.0})).await;
    page.control("spawnCar", json!({"carIdx": 1, "vehicleCode": 0, "x": 100.0, "y": 0.0, "z": 0.0, "yawRad": 0.0, "speedMs": 20.0})).await;
    let r = page.field_call("enable_ai_driver", json!([1, 0, "{}"])).await;
    assert_eq!(r["applied"], true);
    let r = page.field_call("start_race", json!([1, 1])).await;
    assert_eq!(r["applied"], true);

    // Settle 50 steps so car 0 sits cleanly on flat ground
    page.control("step", json!({"steps": 50})).await;
    #[allow(clippy::cast_possible_truncation)]
    let y0 = CarPoseFrame::read_le(&page.image[abi::sab_pose_offset(0, 0)..]).pos[1] as f32 + 0.35;

    // Send binary FieldCmd (192 B) capping car 1 to 15 m/s; must NOT trigger auto-step
    let mut fcmd = FieldCommand::zeroed();
    fcmd.seq = 1;
    fcmd.seq_end = 1;
    fcmd.cap_ms = [f32::NAN; MAX_GRID_CARS];
    fcmd.line_bias_m = [f32::NAN; MAX_GRID_CARS];
    fcmd.cap_ms[1] = 15.0;
    fcmd.line_bias_m[1] = 0.5;
    let frames_before_cmd = page.frames;
    page.field_cmd(&fcmd).await;

    // Also send setRemoteCars placing remote body at slot 0 overlapping car 0's left, closing at -3 m/s
    let mut feed = vec![0.0_f64; REMOTE_FEED_F32];
    let entry: [f64; REMOTE_ENTRY_F32] = [42.0, 1.8, f64::from(y0), 0.0, 0.0, 1.0, -3.0, 0.0, 0.0, 0.0, 2.3, 1.0, 0.0, 1300.0, 2000.0, 0.0];
    feed[..REMOTE_ENTRY_F32].copy_from_slice(&entry);
    page.control("setRemoteCars", json!({"feed": feed})).await;
    assert_eq!(page.frames, frames_before_cmd, "FieldCmd and setRemoteCars must not advance the sim");

    // Step 1 tick: FieldFrame arrives right after Poses, reflecting both FieldCmd and remote contact incident
    let before = page.frames;
    page.control("step", json!({"steps": 1})).await;
    assert_eq!(
        &page.frame_kinds[before..before + 2],
        &[WsFrameKind::Poses, WsFrameKind::Field],
        "FIELD frame follows POSES directly",
    );
    let field = FieldFrame::read_le(&page.image[abi::sab_field_offset(0)..]);
    assert_eq!(field.cars_live & 0b11, 0b11);
    assert_ne!(field.cars[1].flags & car_status_flag::PACE_CAPPED, 0, "FieldCmd cap applied to car 1");
    assert_ne!(field.cars[1].flags & car_status_flag::PAGE_RACECRAFT, 0, "FieldCmd switched car 1 to page racecraft");
    assert_eq!(field.incident_total, 1, "remote contact incident reported in FieldFrame");
    let inc = field.incidents[0];
    assert_eq!((inc.car_a, inc.car_b, inc.kind), (0, REMOTE_INCIDENT_BASE, 0));
    assert!(inc.impact_ms > 0.5);

    // Invalid feed length returns error
    let err = page.ask("setRemoteCars", json!({"feed": [0.0, 1.0]})).await;
    assert_eq!(err["type"], "error");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn control_session_parity_and_field_call_rpc() {
    let g = common::game();
    let s = common::start(&g, true).await;
    let mut page = Page::open(s.port, Drive::Lockstep).await;

    // load_ai_track_json via fieldCall
    let track = ring_track_json(100.0);
    let r = page.field_call("load_ai_track_json", json!([track.to_string()])).await;
    assert_eq!((r["applied"].as_bool(), r["result"].is_null()), (Some(true), true));

    // load_ai_line: plain JSON array AND __typed f64 object
    let r = page.field_call("load_ai_line", json!([1, [0.0, 0.0, 200.0, 0.5, 400.0, -0.5]])).await;
    assert_eq!(r["applied"], true);
    assert!(r["result"].as_u64().unwrap() > 10);
    let r = page
        .field_call("load_ai_line", json!([2, {"__typed": "f64", "data": [0.0, 0.2, 300.0, -0.2]}]))
        .await;
    assert_eq!(r["applied"], true);
    assert!(r["result"].as_u64().unwrap() > 10);

    // Spawn car 0 (player) and car 1 (AI) on the ring
    page.control("spawnCar", json!({"carIdx": 0, "vehicleCode": 0, "x": 100.0, "y": 0.0, "z": 0.0, "yawRad": 0.0, "speedMs": 10.0})).await;
    page.control("spawnCar", json!({"carIdx": 1, "vehicleCode": 0, "x": 96.0, "y": 0.0, "z": 25.0, "yawRad": 0.0, "speedMs": 15.0})).await;

    // Direct session control parity: setRaceFuel, setSimRealism, setSectorGates, startRaceClock
    page.control("setRaceFuel", json!({"carIdx": 0, "needKg": 42.5, "ownOffset": true})).await;
    page.control("setRaceFuel", json!({"carIdx": 0, "needKg": null, "ownOffset": false})).await;
    page.control("setSimRealism", json!({"json": "\"casual\""})).await;
    page.control(
        "setSimRealism",
        json!({"json": {"tyreWearScale": 1.0, "thermalGripScale": 1.0, "fuelUse": true, "coldGarageStart": false, "wetSeverity": 1.0}}),
    )
    .await;
    page.control("setSectorGates", json!({"s2M": 200.0, "s3M": 420.0})).await;
    page.control("startRaceClock", json!({})).await;

    // fieldCall: enable_ai_driver, set_ai_driver_json, set_page_racecraft (int & bool), set_car_hold, set_car_fuel
    page.field_call("enable_ai_driver", json!([1, 1, {"skill": 0.98, "aggression": 0.6}])).await;
    page.field_call("set_ai_driver_json", json!([1, "{\"skill\": 1.0}"])).await;
    page.field_call("set_page_racecraft", json!([1, 1])).await;
    page.field_call("set_page_racecraft", json!([1, false])).await;
    page.field_call("set_car_hold", json!([1, 1, 0])).await;
    page.field_call("set_car_hold", json!([1, 0, 0])).await;
    page.field_call("set_car_fuel", json!([1, 18.5, 1])).await;

    // ai_plan_limits returns {"__typed":"f32","data":[...]}
    let r = page.field_call("ai_plan_limits", json!([1])).await;
    assert_eq!(r["applied"], true);
    assert_eq!(r["result"]["__typed"], "f32");
    let limits = r["result"]["data"].as_array().unwrap();
    assert!(limits.len() >= 6, "expected [grip, n, rows...], got len {}", limits.len());

    // tyre_radii_m returns {"__typed":"f64","data":[front, rear]}
    let r = page.field_call("tyre_radii_m", json!([0])).await;
    assert_eq!(r["applied"], true);
    assert_eq!(r["result"]["__typed"], "f64");
    let radii = r["result"]["data"].as_array().unwrap();
    assert_eq!(radii.len(), 2);
    assert!(radii[0].as_f64().unwrap() > 0.2 && radii[1].as_f64().unwrap() > 0.2);

    // Step and verify set_car_fuel took effect in FieldFrame
    page.control("step", json!({"steps": 5})).await;
    let field = FieldFrame::read_le(&page.image[abi::sab_field_offset(0)..]);
    assert!((field.cars[1].fuel_kg - 18.5).abs() < 0.2, "car 1 fuel_kg={}", field.cars[1].fuel_kg);

    // Pit lane fieldCalls: load_pit_lane_json, ai_pit_request, ai_pit_cancel
    page.field_call("load_pit_lane_json", json!([simple_pit_lane_json(100.0)])).await;
    page.field_call("ai_pit_request", json!([1, 0, {"compound": "medium", "serviceS": 2.5, "repair": false, "fuelKg": 0.0}])).await;
    page.field_call("ai_pit_cancel", json!([1])).await;

    // Sector gates & race clock via fieldCall
    page.field_call("set_sector_gates", json!([180.0, 400.0])).await;
    page.field_call("start_race_clock", json!([])).await;

    // Snapshot ring round-trip via fieldCall
    let r = page.field_call("snapshot_capacity", json!([])).await;
    assert_eq!(r["result"].as_u64(), Some(140));
    page.field_call("snapshot_set_capacity", json!([8])).await;
    assert_eq!(page.field_call("snapshot_capacity", json!([])).await["result"].as_u64(), Some(8));
    assert_eq!(page.field_call("snapshot_step", json!([0])).await["result"].as_i64(), Some(-1));

    let hash_before = page.control("stateHash", json!({})).await["hex"].as_str().unwrap().to_owned();
    let saved = page.field_call("snapshot_save", json!([0])).await;
    assert_eq!(saved["result"].as_u64(), Some(5));
    assert_eq!(page.field_call("snapshot_step", json!([0])).await["result"].as_u64(), Some(5));

    page.control("step", json!({"steps": 15})).await;
    let hash_later = page.control("stateHash", json!({})).await["hex"].as_str().unwrap().to_owned();
    assert_ne!(hash_later, hash_before);

    let restored = page.field_call("snapshot_restore", json!([0])).await;
    assert_eq!(restored["result"].as_u64(), Some(5));
    let hash_restored = page.control("stateHash", json!({})).await["hex"].as_str().unwrap().to_owned();
    assert_eq!(hash_restored, hash_before, "snapshot_restore restored exact canonical state");

    page.field_call("snapshot_clear", json!([])).await;
    assert_eq!(page.field_call("snapshot_step", json!([0])).await["result"].as_i64(), Some(-1));

    // measure_lap via fieldCall on the 100 m ring
    let measured = page.field_call("measure_lap", json!([0, 1, {"fuelKg": 20.0}])).await;
    assert_eq!(measured["applied"], true);
    let lap_json: Value = serde_json::from_str(measured["result"].as_str().unwrap()).unwrap();
    assert!(lap_json["lapS"].as_f64().unwrap() > 5.0, "{lap_json}");
    assert!(lap_json["fuelKgPerLap"].as_f64().unwrap() > 0.0, "{lap_json}");

    // place_car, disable_ai_driver, retire_car
    page.field_call("place_car", json!([1, 100.0, 0.0, 10.0, 0.0, 12.0])).await;
    page.field_call("disable_ai_driver", json!([1])).await;
    page.field_call("retire_car", json!([1])).await;

    // Unknown fieldCall returns ack with applied: false, result: null
    let unknown = page.control("fieldCall", json!({"name": "no_such_call", "args": []})).await;
    assert_eq!(unknown["applied"], false);
    assert!(unknown["result"].is_null());

    // World error inside fieldCall returns type: "error"
    let err = page.ask("fieldCall", json!({"name": "set_sector_gates", "args": [500.0, 200.0]})).await;
    assert_eq!(err["type"], "error");
    assert!(err["message"].as_str().is_some_and(|m| !m.is_empty()));
}
