//! The telemetry export end to end: its calls over real HTTP behind the API's guard (`GET`/`POST
//! /__launcher/telemetry`, `POST /__launcher/telemetry/drive`), and a short headless drive on the native sidecar
//! (`autoStep: false`, then `step` requests, as `sidecar_e2e.rs` drives it) written as a MoTeC `.ld` and `.ldx` pair in
//! the player's Telemetry folder, read back here field by field.
//!
//! Set `LC_MOTEC_KEEP` to a folder to keep a copy of the pair written, for checks outside the test.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{Answer, TempDir, game, raw};
use futures_util::{SinkExt, StreamExt};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::jobs::Jobs;
use lc_desktop::motec::{self, channel, head};
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::telemetry::{FORCE_CHANNEL, StintRules, TelemetryLog, TelemetryPrefs, read_prefs};
use lc_desktop::toolchain::Toolchain;
use lc_desktop::userfolders::UserFolders;
use lc_sim::abi::{self, HudFrame, InputCommand, WsFrameKind};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

const ABI: &str = "34ca9719a6198fe7dde2fd7bdbbafc40e6a5a0d76599fb842ecd7722be070966";
/// Steps per `step` request: one HUD publish per 10 ms bin, so each bin holds exactly one frame
const STEPS: u32 = 5;
/// `step` requests in a drive: 1.5 s of simulation
const CALLS: usize = 150;

struct Launcher {
    port: u16,
    cookie: String,
    telemetry: Arc<TelemetryLog>,
    cfg: TempDir,
    files: PathBuf,
    opened: Arc<Mutex<Vec<PathBuf>>>,
    _run: common::Running,
    _game: common::Game,
}

/// A launcher whose sidecar hands its drives to the export, the export's calls served; `telemetry.json` written
/// first when `prefs` is given.
async fn launcher(rules: StintRules, prefs: Option<TelemetryPrefs>) -> Launcher {
    let g = game();
    let cfg = TempDir::new("telemetry-cfg");
    if let Some(p) = prefs {
        lc_desktop::telemetry::write_prefs(&cfg.0, &p).unwrap();
    }
    let files = g.root.0.join("Documents").join("LibreCorsa");
    let folders = Arc::new(UserFolders::new(files.clone(), None));
    let (telemetry, note) = TelemetryLog::start(&cfg.0, Arc::clone(&folders), rules, |_| {}).unwrap();
    assert!(note.is_none(), "{note:?}");
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let opened: Arc<Mutex<Vec<PathBuf>>> = Arc::default();
    let (slot, imp, mods, t, seen) = (Arc::clone(&session_slot), g.root.0.join("import"), g.mods.clone(), Arc::clone(&telemetry), Arc::clone(&opened));
    let run = common::start_with_telemetry(&g, false, Some(Arc::clone(&telemetry)), move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods.clone(), None, tc));
        let mut app = AppApi::new(BTreeMap::new());
        app.open = Arc::new(move |d: &Path| {
            seen.lock().unwrap().push(d.to_path_buf());
            Ok(())
        });
        app.user = Some(folders);
        app.telemetry = Some(t);
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), imp, jobs, Some(app)));
        Services { session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let port = run.port;
    let session = session_slot.lock().unwrap().clone().unwrap();
    let url = session.open_url(&format!("http://127.0.0.1:{port}"));
    let path = url.split_once(&format!("{port}")).unwrap().1.to_owned();
    let first = request(port, "GET", &path, &[], b"").await;
    let cookie = first.header("set-cookie").expect("the session cookie").split(';').next().unwrap().to_owned();
    Launcher { port, cookie, telemetry, cfg, files, opened, _run: run, _game: g }
}

async fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Answer {
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    let mut bytes = req.into_bytes();
    bytes.extend_from_slice(body);
    raw(port, std::str::from_utf8(&bytes).unwrap()).await
}

impl Launcher {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// A call as the game's page makes it
    async fn call(&self, method: &str, path: &str, body: &str) -> Answer {
        let origin = self.origin();
        let mut h = vec![("X-LibreCorsa-Launcher", "1"), ("Cookie", self.cookie.as_str()), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin")];
        if !body.is_empty() {
            h.push(("Content-Type", "application/json"));
        }
        request(self.port, method, path, &h, body.as_bytes()).await
    }

    fn telemetry_dir(&self) -> PathBuf {
        self.files.join("Telemetry")
    }

    /// The `.ld` files in the Telemetry folder
    fn logs(&self) -> Vec<PathBuf> {
        let Ok(rd) = std::fs::read_dir(self.telemetry_dir()) else { return Vec::new() };
        let mut v: Vec<PathBuf> = rd.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "ld")).collect();
        v.sort();
        v
    }
}

fn json_of(a: &Answer) -> Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

fn code(a: &Answer) -> String {
    json_of(a)["code"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test]
async fn every_telemetry_call_is_guarded() {
    let l = launcher(StintRules::default(), None).await;
    let origin = l.origin();
    let calls: [(&str, &str, &[u8]); 3] = [
        ("GET", "/__launcher/telemetry", b""),
        ("POST", "/__launcher/telemetry", br#"{"enabled":false}"#),
        ("POST", "/__launcher/telemetry/drive", br#"{"driving":true,"car":"LC-GT3","circuit":"RISE Motordrome","session":"Practice"}"#),
    ];
    for (method, path, b) in calls {
        let json_ct = ("Content-Type", "application/json");
        // No session cookie
        let a = request(l.port, method, path, &[("X-LibreCorsa-Launcher", "1"), ("Origin", &origin), json_ct], b).await;
        assert_eq!((a.status, code(&a)), (403, "session".to_owned()), "{method} {path}");
        // No header, or the wrong value
        for h in [None, Some("0")] {
            let mut hs = vec![("Cookie", l.cookie.as_str()), ("Origin", origin.as_str()), json_ct];
            if let Some(v) = h {
                hs.push(("X-LibreCorsa-Launcher", v));
            }
            let a = request(l.port, method, path, &hs, b).await;
            assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} header {h:?}");
        }
        // Another site's fetch
        let a = request(l.port, method, path, &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin), ("Sec-Fetch-Site", "cross-site"), json_ct], b).await;
        assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} cross-site");
        if method == "POST" {
            // Another origin, or none
            for o in [Some("http://localhost:47826"), Some("http://evil.example"), None] {
                let mut hs = vec![("X-LibreCorsa-Launcher", "1"), ("Cookie", l.cookie.as_str()), json_ct];
                if let Some(o) = o {
                    hs.push(("Origin", o));
                }
                let a = request(l.port, method, path, &hs, b).await;
                assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} origin {o:?}");
            }
        }
    }
    // Nothing got through: the choice unchanged and unsaved, no drive logged
    assert_eq!(read_prefs(&l.cfg.0).0, TelemetryPrefs::default());
    assert!(!lc_desktop::telemetry::prefs_path(&l.cfg.0).exists());
    assert_eq!(l.telemetry.prefs(), TelemetryPrefs::default());
    assert_eq!(l.telemetry.info()["recording"], false);
    // Methods each path doesn't take
    let a = request(l.port, "GET", "/__launcher/telemetry/drive", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("POST")));
    let a = request(l.port, "PUT", "/__launcher/telemetry", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("GET, POST")));
}

#[tokio::test]
async fn the_choice_is_read_changed_and_kept() {
    let l = launcher(StintRules::default(), None).await;
    let a = l.call("GET", "/__launcher/telemetry", "").await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(a.header("cache-control"), Some("no-store"));
    let v = json_of(&a);
    assert_eq!(v["prefs"], json!({"enabled": true}));
    assert_eq!(v["dir"].as_str().map(PathBuf::from), Some(l.telemetry_dir()));
    assert_eq!((v["recording"].as_bool(), v["last"].is_null()), (Some(false), true));

    let a = l.call("POST", "/__launcher/telemetry", r#"{"enabled":false}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(json_of(&a)["prefs"], json!({"enabled": false}));
    assert_eq!(read_prefs(&l.cfg.0), (TelemetryPrefs { enabled: false }, None));
    // Bad bodies change nothing
    for bad in [r#"{"enabled":"yes"}"#, r#"{"other":1}"#, "[1]"] {
        let a = l.call("POST", "/__launcher/telemetry", bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    assert_eq!(l.telemetry.prefs(), TelemetryPrefs { enabled: false });
    // The drive: told as the page tells it, a bad one refused
    let a = l.call("POST", "/__launcher/telemetry/drive", r#"{"driving":true,"car":"LC-GT3","circuit":"RISE Motordrome","session":"Practice","driver":"Ayşe","utcOffsetMin":180}"#).await;
    assert_eq!(a.status, 204, "{}", a.text());
    assert_eq!(l.call("POST", "/__launcher/telemetry/drive", r#"{"driving":false}"#).await.status, 204);
    for bad in [r#"{"driving":"yes"}"#, r#"{"driving":true,"utcOffsetMin":5000}"#, r#"{"driving":true,"accountId":"x"}"#, "[1]", "\"x\""] {
        let a = l.call("POST", "/__launcher/telemetry/drive", bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
}

#[tokio::test]
async fn the_identity_says_telemetry() {
    let l = launcher(StintRules::default(), None).await;
    let v = json_of(&request(l.port, "GET", "/__launcher", &[], b"").await);
    let f: Vec<&str> = v["features"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(f.contains(&"telemetry"), "{f:?}");
    // Its folder opens as the others do, made first
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"telemetry"}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(*l.opened.lock().unwrap(), [l.telemetry_dir()]);
    assert!(l.telemetry_dir().is_dir());
}

// --- A headless drive -----------------------------------------------------------------------------------------------

fn fixture() -> Value {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../lc-wasm/tests/fixtures/world_scenario_v4.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

/// The page's side of the socket: the latest HUD and the force samples of the last advance.
struct Page {
    ws: Ws,
    next_id: u64,
    hud: Option<HudFrame>,
    ffb: Vec<f32>,
}

impl Page {
    async fn open(port: u16) -> Self {
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/sim")).await.unwrap();
        let h = json!({"type": "hello", "abiSha256": ABI, "abiVersion": 2, "wsFrameVersion": 1, "client": "librecorsa-web", "autoStep": false});
        ws.send(Message::text(h.to_string())).await.unwrap();
        let mut page = Self { ws, next_id: 1, hud: None, ffb: Vec::new() };
        page.wait_text(|v| v["type"] == "hello").await;
        page
    }

    async fn take(&mut self) -> Option<Value> {
        let m = tokio::time::timeout(Duration::from_secs(30), self.ws.next()).await.expect("no message in 30 s").expect("socket ended").expect("socket error");
        match m {
            Message::Text(t) => Some(serde_json::from_str(t.as_str()).unwrap()),
            Message::Binary(b) => {
                let h = abi::decode_ws_frame(&b).expect("a frame the page takes");
                let payload = &b[h.payload_offset..h.payload_offset + h.payload_len as usize];
                match h.kind {
                    WsFrameKind::Hud => self.hud = Some(HudFrame::read_le(payload)),
                    WsFrameKind::Ffb => self.ffb = payload.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect(),
                    _ => {}
                }
                None
            }
            Message::Close(c) => panic!("closed: {c:?}"),
            _ => None,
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

    async fn control(&mut self, kind: &str, mut body: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        body["type"] = json!(kind);
        body["id"] = json!(id);
        self.ws.send(Message::text(body.to_string())).await.unwrap();
        let r = self.wait_text(|v| v["id"] == id).await;
        assert_eq!(r["type"], "ack", "{kind}: {r}");
        r
    }

    /// The scenario's setups and cars (the player's car 0 at 52 m/s), its water and track evolution.
    async fn setup(&mut self, f: &Value) {
        use base64::Engine as _;
        for op in f["ops"].as_array().unwrap() {
            match op["op"].as_str().unwrap() {
                "setup" => {
                    let lcs4 = base64::engine::general_purpose::STANDARD.encode(unhex(op["lcs4"].as_str().unwrap()));
                    self.control("applySetup", json!({"carIdx": op["car"], "lcs4": lcs4})).await;
                }
                "spawn" => {
                    let body = json!({"carIdx": op["car"], "vehicleCode": op["vehicle"], "x": op["x"], "y": op["y"], "z": op["z"], "yawRad": op["yaw"], "speedMs": op["speed"]});
                    self.control("spawnCar", body).await;
                }
                "water" => {
                    self.control("setWaterMm", json!({"waterMm": op["mm"]})).await;
                }
                "evolution" => {
                    self.control("initTrackEvolution", json!({"trackLengthM": op["length_m"], "baseTrackTempC": op["base_c"]})).await;
                }
                other => panic!("unknown op {other}"),
            }
        }
    }

    /// `n` advances of [`STEPS`] steps with the scenario's commands in turn: what the HUD said after each (its tick
    /// and speed) and the force samples each brought.
    #[allow(clippy::cast_possible_truncation)]
    async fn drive(&mut self, f: &Value, n: usize) -> (Vec<(u32, f32)>, Vec<Vec<f32>>) {
        let commands = f["commands"].as_array().unwrap();
        let (mut huds, mut forces) = (Vec::new(), Vec::new());
        for k in 0..n {
            let c = &commands[k % commands.len()];
            let mut cmd = InputCommand::zeroed();
            cmd.seq = u32::try_from(k + 1).unwrap();
            cmd.flags = u32::try_from(c["flags"].as_u64().unwrap()).unwrap();
            cmd.frame_dt_s = f64::from(STEPS) * abi::FIXED_DT_S;
            // Keep the car going: full throttle, the scenario's steering
            cmd.throttle = 1.0;
            cmd.steer = c["steer"].as_f64().unwrap() as f32;
            cmd.folded_frames = 1;
            let mut payload = vec![0u8; size_of::<InputCommand>()];
            cmd.write_le(&mut payload);
            let mut frame = vec![0u8; 16 + payload.len()];
            let len = abi::encode_ws_frame(&mut frame, WsFrameKind::Input, cmd.seq, &payload).unwrap();
            self.ws.send(Message::binary(frame[..len].to_vec())).await.unwrap();
            self.ffb.clear();
            self.control("step", json!({"steps": STEPS})).await;
            let hud = self.hud.expect("a HUD before the step's ack");
            huds.push((hud.tick_seq, hud.speed_kmh));
            forces.push(self.ffb.clone());
        }
        (huds, forces)
    }
}

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(b[at..at + 2].try_into().unwrap())
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

fn text_at(b: &[u8], at: usize, len: usize) -> String {
    let field = &b[at..at + len];
    let end = field.iter().position(|c| *c == 0).unwrap_or(len);
    assert!(field[end..].iter().all(|c| *c == 0), "a text field padded with zeros");
    String::from_utf8(field[..end].to_vec()).expect("ASCII text")
}

/// One channel read back from an `.ld` file.
#[derive(Debug)]
struct Read {
    name: String,
    unit: String,
    rate: u16,
    data: Vec<f32>,
}

/// The channels of an `.ld` file, walking its list of channel records from the head's pointer, every pointer and size
/// checked against the file.
fn channels(b: &[u8]) -> Vec<Read> {
    let (meta, data) = (u32_at(b, head::META_PTR) as usize, u32_at(b, head::DATA_PTR) as usize);
    assert_eq!(meta, motec::META_AT);
    let (mut out, mut at, mut prev, mut next_data) = (Vec::new(), meta, 0usize, data);
    while at != 0 {
        assert!(at + motec::CHANNEL_META_BYTES <= data, "a channel record before the data");
        assert_eq!(u32_at(b, at + channel::PREV) as usize, prev, "the list's back pointer");
        assert_eq!((u16_at(b, at + channel::KIND), u16_at(b, at + channel::SIZE)), (motec::KIND_FLOAT, 4));
        assert_eq!(
            (u16_at(b, at + channel::SHIFT), u16_at(b, at + channel::MUL), u16_at(b, at + channel::SCALE), u16_at(b, at + channel::DECIMALS)),
            (0, 1, 1, 0),
            "values stored as they are",
        );
        let (ptr, count) = (u32_at(b, at + channel::DATA_PTR) as usize, u32_at(b, at + channel::COUNT) as usize);
        assert_eq!(ptr, next_data, "each channel's samples right after the last's");
        assert!(ptr + count * 4 <= b.len());
        next_data = ptr + count * 4;
        let unit = text_at(b, at + channel::UNIT, 12);
        assert_eq!(text_at(b, at + channel::SHORT, 8), unit.chars().take(8).collect::<String>());
        out.push(Read {
            name: text_at(b, at + channel::NAME, 32),
            unit,
            rate: u16_at(b, at + channel::RATE),
            data: b[ptr..ptr + count * 4].chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect(),
        });
        prev = at;
        at = u32_at(b, at + channel::NEXT) as usize;
    }
    assert_eq!(next_data, b.len(), "nothing after the last channel's samples");
    assert_eq!(usize::from(u16_at(b, head::CHANNEL_COUNT)), out.len());
    out
}

/// Waits (at most 20 s) until the export has written `n` files.
async fn written(t: &Arc<TelemetryLog>, n: usize) -> Vec<PathBuf> {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let s = t.saved();
        if s.len() >= n {
            return s;
        }
        assert!(Instant::now() < until, "{} of {n} files written", s.len());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn keep(ld: &Path) {
    if let Some(dir) = std::env::var_os("LC_MOTEC_KEEP") {
        let dir = PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        for p in [ld.to_path_buf(), ld.with_extension("ldx")] {
            std::fs::copy(&p, dir.join(p.file_name().unwrap())).unwrap();
        }
    }
}

/// The page tells the drive, as `telemetry-drive.ts` does.
async fn tell_drive(l: &Launcher) {
    let drive = json!({"driving": true, "car": "LC-GT3", "circuit": "Flat Ground Ünïcode", "session": "Practice", "driver": "Ayşe", "utcOffsetMin": 180});
    let a = l.call("POST", "/__launcher/telemetry/drive", &drive.to_string()).await;
    assert_eq!(a.status, 204, "{}", a.text());
}

fn short_rules() -> StintRules {
    StintRules { min_ticks: 100, min_top_speed_kmh: 10.0, ..StintRules::default() }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_headless_drive_is_written_as_a_motec_log() {
    let f = fixture();
    let l = launcher(short_rules(), None).await;
    let mut page = Page::open(l.port).await;
    page.setup(&f).await;
    // No drive told yet: nothing is logged
    page.drive(&f, 20).await;
    tell_drive(&l).await;
    let (huds, forces) = page.drive(&f, CALLS).await;
    let until = Instant::now() + Duration::from_secs(20);
    while l.telemetry.info()["recording"] != true {
        assert!(Instant::now() < until, "not recording");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // The page closes: the stint ends and is written
    page.ws.close(None).await.unwrap();
    drop(page);
    let saved = written(&l.telemetry, 1).await;
    assert_eq!(saved.len(), 1, "{saved:?}");
    let ld_path = &saved[0];
    assert_eq!(l.logs(), saved);
    assert_eq!(ld_path.parent(), Some(l.telemetry_dir().as_path()));
    let name = ld_path.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name.ends_with(" Flat Ground Ünïcode - LC-GT3.ld"), "{name}");
    keep(ld_path);

    let b = std::fs::read(ld_path).unwrap();
    // The head and its blocks
    assert_eq!(u32_at(&b, head::MARKER), 0x40);
    assert_eq!(u32_at(&b, head::EVENT_PTR) as usize, motec::EVENT_AT);
    assert_eq!(text_at(&b, head::DRIVER, 64), "Ayse");
    assert_eq!(text_at(&b, head::VEHICLE, 64), "LC-GT3");
    assert_eq!(text_at(&b, head::VENUE, 64), "Flat Ground Unicode");
    let (date, time) = (text_at(&b, head::DATE, 16), text_at(&b, head::TIME, 16));
    assert!(date.len() == 10 && date.as_bytes()[2] == b'/' && date.as_bytes()[5] == b'/', "{date}");
    assert!(time.len() == 8 && time.as_bytes()[2] == b':', "{time}");
    assert_eq!(&name[..10], &format!("{}-{}-{}", &date[6..], &date[3..5], &date[..2]), "the file's date is the head's");
    assert_eq!(text_at(&b, motec::EVENT_AT + motec::event::NAME, 64), "LibreCorsa");
    assert_eq!(text_at(&b, motec::EVENT_AT + motec::event::SESSION, 64), "Practice");
    assert_eq!(u32_at(&b, motec::EVENT_AT + motec::event::VENUE_PTR) as usize, motec::VENUE_AT);
    assert_eq!(text_at(&b, motec::VENUE_AT + motec::venue::NAME, 64), "Flat Ground Unicode");
    assert_eq!(usize::from(u16_at(&b, motec::VENUE_AT + motec::venue::VEHICLE_PTR)), motec::VEHICLE_AT);
    assert_eq!(text_at(&b, motec::VEHICLE_AT + motec::vehicle::ID, 64), "LC-GT3");

    let chans = channels(&b);
    let by = |n: &str| chans.iter().find(|c| c.name == n).unwrap_or_else(|| panic!("no {n}"));
    // 100 Hz: one frame per bin, so each sample is the HUD's own value after that advance, from the stint's first
    let speed = by("Speed");
    assert_eq!((speed.unit.as_str(), speed.rate), ("km/h", 100));
    assert_eq!(speed.data.len(), CALLS, "one sample per 10 ms");
    let want: Vec<f32> = huds.iter().map(|h| h.1).collect();
    assert_eq!(speed.data, want, "the HUD's speeds, bit for bit");
    assert!(huds.windows(2).all(|w| w[1].0 - w[0].0 == STEPS), "{STEPS} steps per advance");
    assert!(speed.data.iter().all(|v| *v > 100.0), "a car at speed");
    // Every channel on its grid, the same length as the others of its rate
    let duration_s = f64::from(huds.last().unwrap().0 - huds[0].0) / 500.0;
    for c in &chans {
        let want = match c.rate {
            100 => CALLS,
            10 => (duration_s * 10.0).floor() as usize + 1,
            500 => 1 + (CALLS - 1) * STEPS as usize,
            r => panic!("{}: rate {r}", c.name),
        };
        assert_eq!(c.data.len(), want, "{} at {} Hz", c.name, c.rate);
        assert!(c.data.iter().all(|v| v.is_finite()), "{}", c.name);
    }
    // 500 Hz: the steering force, every step's sample from the advances' force frames (in % of full force)
    let force = by(FORCE_CHANNEL);
    assert_eq!((force.unit.as_str(), force.rate), ("%", 500));
    let steps: Vec<f32> = forces.iter().flat_map(|s| s.iter().map(|v| v * 100.0)).collect();
    assert_eq!(steps.len(), CALLS * STEPS as usize);
    assert_eq!(force.data, steps[STEPS as usize - 1..], "the force samples from the stint's first step");
    assert!(force.data.iter().any(|v| *v != 0.0), "a force on the wheel");
    // The gear and lap number are whole numbers (the last value in each bin, never a mean)
    for n in ["Gear", "Lap Number"] {
        assert!(by(n).data.iter().all(|v| v.fract() == 0.0), "{n}");
    }

    // The .ldx beside it: no lap finished on the flat ground, so no beacons; the details named (in ASCII, as the head)
    let ldx = std::fs::read_to_string(ld_path.with_extension("ldx")).unwrap();
    assert!(ldx.starts_with("<?xml"), "{ldx}");
    assert!(!ldx.contains("ClassName=\"BCN\""), "{ldx}");
    for d in [r#"Id="Total Laps" Value="1""#, r#"Id="Venue" Value="Flat Ground Unicode""#, r#"Id="Vehicle" Value="LC-GT3""#, r#"Id="Driver" Value="Ayse""#] {
        assert!(ldx.contains(d), "{d} in {ldx}");
    }
    assert_eq!(l.telemetry.info()["last"], name);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_launcher_quitting_writes_the_stint() {
    let f = fixture();
    let l = launcher(short_rules(), None).await;
    let mut page = Page::open(l.port).await;
    page.setup(&f).await;
    tell_drive(&l).await;
    page.drive(&f, 60).await;
    // As `main` does when the launcher quits, the page still open
    let t = Arc::clone(&l.telemetry);
    let written = tokio::task::spawn_blocking(move || t.shutdown(Duration::from_secs(20))).await.unwrap();
    assert_eq!(written.len(), 1, "{written:?}");
    assert_eq!(l.logs(), written);
    assert!(written[0].with_extension("ldx").is_file());
    // The export has stopped: more driving writes nothing
    page.drive(&f, 10).await;
    assert_eq!(l.telemetry.saved().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn nothing_is_written_when_it_is_off() {
    let f = fixture();
    let l = launcher(short_rules(), Some(TelemetryPrefs { enabled: false })).await;
    let mut page = Page::open(l.port).await;
    page.setup(&f).await;
    tell_drive(&l).await;
    page.drive(&f, 60).await;
    assert_eq!(l.telemetry.info()["recording"], false);
    assert!(l.telemetry.flush(Duration::from_secs(20)).is_empty());
    page.ws.close(None).await.unwrap();
    assert!(l.telemetry.flush(Duration::from_secs(20)).is_empty());
    assert!(l.logs().is_empty());
}
