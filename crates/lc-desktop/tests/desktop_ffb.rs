//! The force-feedback choices over real HTTP, as the page calls them: `GET`/`POST /__launcher/ffb` (the 500 Hz
//! playout, matching the car's rotation) and `POST /__launcher/wheel-range` (the car's rotation as a drive starts and
//! ends) behind the API's guard (session cookie, header, `Sec-Fetch-Site`, Origin), and the identity's `features`.

mod common;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use common::{Answer, TempDir, game, raw};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::ffbprefs::{FfbControl, FfbPrefs, read_prefs};
use lc_desktop::jobs::Jobs;
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_input::backend::RangeRequest;

struct Launcher {
    port: u16,
    cookie: String,
    wheel: Arc<Wheel>,
    cfg: TempDir,
    _run: common::Running,
    _game: common::Game,
}

/// A launcher with a dry-run wheel; `range` says whether it can set a wheel's rotation, `playout` is the command line's.
async fn launcher(range: bool, playout: Option<bool>) -> Launcher {
    let g = game();
    let cfg = TempDir::new("ffb-cfg");
    let wheel = Wheel::new(WheelSource::DryRun(Arc::default()), |_| {});
    let (control, note) = FfbControl::new(&cfg.0, Arc::clone(&wheel), playout, range);
    assert!(note.is_none());
    let ffb = Arc::new(control);
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let slot = Arc::clone(&session_slot);
    let (imp, mods) = (g.root.0.join("import"), g.mods.clone());
    let run = common::start_with_services(&g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods.clone(), None, tc));
        let mut app = AppApi::new(BTreeMap::new());
        app.ffb = Some(ffb);
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), imp, jobs, Some(app)));
        Services { session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let port = run.port;
    let session = session_slot.lock().unwrap().clone().unwrap();
    let url = session.open_url(&format!("http://127.0.0.1:{port}"));
    let path = url.split_once(&format!("{port}")).unwrap().1.to_owned();
    let opened = request(port, "GET", &path, &[], b"").await;
    let cookie = opened.header("set-cookie").expect("the session cookie").split(';').next().unwrap().to_owned();
    Launcher { port, cookie, wheel, cfg, _run: run, _game: g }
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
}

fn json(a: &Answer) -> serde_json::Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

fn code(a: &Answer) -> String {
    json(a)["code"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test]
async fn every_ffb_call_is_guarded() {
    let l = launcher(true, None).await;
    let origin = l.origin();
    let calls: [(&str, &str, &[u8]); 3] = [
        ("GET", "/__launcher/ffb", b""),
        ("POST", "/__launcher/ffb", br#"{"playout":true}"#),
        ("POST", "/__launcher/wheel-range", br#"{"carDeg":540,"playerDeg":900}"#),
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
    // Nothing got through: no change saved, no rotation asked for, the playout still off
    assert_eq!(read_prefs(&l.cfg.0).0, FfbPrefs::default());
    assert_eq!(l.wheel.range(), None);
    assert!(!l.wheel.playout());
    // Methods each path doesn't take
    let a = request(l.port, "GET", "/__launcher/wheel-range", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("POST")));
    let a = request(l.port, "PUT", "/__launcher/ffb", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("GET, POST")));
}

#[tokio::test]
async fn the_choices_are_read_changed_and_kept() {
    let l = launcher(true, None).await;
    let a = l.call("GET", "/__launcher/ffb", "").await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(a.header("cache-control"), Some("no-store"));
    let v = json(&a);
    assert_eq!(v["prefs"], serde_json::json!({"playout": false, "matchCarRotation": true}));
    assert_eq!(v["overrides"], serde_json::json!({"playout": null}));
    assert_eq!((v["playout"].as_bool(), v["rangeSupported"].as_bool()), (Some(false), Some(true)));
    assert!(v["rangeDeg"].is_null());

    let a = l.call("POST", "/__launcher/ffb", r#"{"playout":true}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(json(&a)["playout"], true);
    assert!(l.wheel.playout());
    assert_eq!(read_prefs(&l.cfg.0).0, FfbPrefs { playout: true, match_car_rotation: true });
    let a = l.call("POST", "/__launcher/ffb", r#"{"matchCarRotation":false}"#).await;
    assert_eq!(a.status, 200);
    assert_eq!(json(&a)["prefs"], serde_json::json!({"playout": true, "matchCarRotation": false}));
    // Bad bodies change nothing
    for bad in [r#"{"playout":"yes"}"#, r#"{"other":1}"#, "[1]"] {
        let a = l.call("POST", "/__launcher/ffb", bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    assert_eq!(read_prefs(&l.cfg.0).0, FfbPrefs { playout: true, match_car_rotation: false });
}

#[tokio::test]
async fn the_command_line_wins_for_its_run() {
    let l = launcher(true, Some(false)).await;
    let a = l.call("POST", "/__launcher/ffb", r#"{"playout":true}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    let v = json(&a);
    // Kept for the next run, not played this one
    assert_eq!((v["prefs"]["playout"].as_bool(), v["overrides"]["playout"].as_bool(), v["playout"].as_bool()), (Some(true), Some(false), Some(false)));
    assert!(!l.wheel.playout());
}

#[tokio::test]
async fn the_cars_rotation_follows_the_drive() {
    let l = launcher(true, None).await;
    let a = l.call("POST", "/__launcher/wheel-range", r#"{"carDeg":540.4,"playerDeg":900}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(l.wheel.range(), Some(RangeRequest { deg: 540, restore_deg: 900 }));
    // The drive ends
    let a = l.call("POST", "/__launcher/wheel-range", r#"{"carDeg":null}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(l.wheel.range(), None);
    // Rotations that aren't ones change nothing
    for bad in [r#"{"carDeg":10,"playerDeg":900}"#, r#"{"carDeg":540,"playerDeg":9000}"#, r#"{"carDeg":540}"#, r#"{"carDeg":"540","playerDeg":900}"#, r#"{"carDeg":540,"playerDeg":900,"x":1}"#] {
        let a = l.call("POST", "/__launcher/wheel-range", bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    assert_eq!(l.wheel.range(), None);
    // Off in Settings: the car's rotation is kept but not set
    assert_eq!(l.call("POST", "/__launcher/ffb", r#"{"matchCarRotation":false}"#).await.status, 200);
    assert_eq!(l.call("POST", "/__launcher/wheel-range", r#"{"carDeg":360,"playerDeg":900}"#).await.status, 200);
    assert_eq!(l.wheel.range(), None);
    assert_eq!(l.call("POST", "/__launcher/ffb", r#"{"matchCarRotation":true}"#).await.status, 200);
    assert_eq!(l.wheel.range(), Some(RangeRequest { deg: 360, restore_deg: 900 }));
}

#[tokio::test]
async fn the_identity_says_the_ffb_features() {
    let l = launcher(true, None).await;
    let v = json(&request(l.port, "GET", "/__launcher", &[], b"").await);
    assert_eq!(v["features"], serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update", "drop-install", "ffb-playout", "wheel-range"]));
    // Where the rotation can't be set (Windows): the playout only, and the car's rotation is never set
    let l = launcher(false, None).await;
    let v = json(&request(l.port, "GET", "/__launcher", &[], b"").await);
    assert_eq!(v["features"], serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update", "drop-install", "ffb-playout"]));
    let a = l.call("POST", "/__launcher/wheel-range", r#"{"carDeg":540,"playerDeg":900}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(json(&a)["rangeSupported"], false);
    assert_eq!(l.wheel.range(), None);
}
