//! What the integration tests share: a game folder on disk, a server on a free port, and raw HTTP.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use lc_desktop::server::{self, ServerConfig};
use lc_desktop::sidecar::{self, SidecarConfig};
use lc_desktop::telemetry::TelemetryLog;
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_input::backend::dry_run::DryRunBackend;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

/// A folder of its own under the system's temporary folder, removed on drop.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        // Tests run in parallel and a clock may tick in microseconds: a counter keeps every folder apart
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let k = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("lc-desktop-{tag}-{}-{k}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A served game: `<root>/game` (the export), `<root>/mods`, and `<root>/secret.txt` beside them.
pub struct Game {
    pub root: TempDir,
    pub game: PathBuf,
    pub mods: PathBuf,
}

pub fn write(p: &Path, body: &str) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, body).unwrap();
}

pub fn game() -> Game {
    let root = TempDir::new("game");
    let game = root.0.join("game");
    let mods = root.0.join("mods");
    write(&game.join("index.html"), "<!doctype html>home");
    write(&game.join("play.html"), "<!doctype html>play");
    write(&game.join("404.html"), "<!doctype html>not here");
    write(&game.join("garage/index.html"), "<!doctype html>garage");
    write(&game.join("_next/static/chunks/app.js"), "export const x = 1;");
    write(&game.join("data/big.bin"), &"0123456789".repeat(10));
    write(&mods.join("me.pack/mod.json"), "{\"id\":\"me.pack\"}");
    write(&mods.join("loose.json"), "{}");
    write(&root.0.join("secret.txt"), "TOP SECRET");
    Game { root, game, mods }
}

/// A running server: its port, the dry-run wheel's backend, and the switch that stops it.
pub struct Running {
    pub port: u16,
    pub backend: Arc<DryRunBackend>,
    pub wheel: Arc<Wheel>,
    stop: Option<oneshot::Sender<()>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(s) = self.stop.take() {
            let _ = s.send(());
        }
    }
}

/// Serves `game` on a free loopback port, the wheel a dry run.
pub async fn start(game: &Game, full_2khz: bool) -> Running {
    start_with_site(game, full_2khz, None).await
}

/// As [`start`], mirroring `site` when there is one.
pub async fn start_with_site(game: &Game, full_2khz: bool, site: Option<Arc<server::Site>>) -> Running {
    start_with_services(game, full_2khz, move |_| server::Services { site, ..server::Services::default() }).await
}

/// Starts the server with the launcher's services, made once the port is known.
pub async fn start_with_services(game: &Game, full_2khz: bool, services: impl FnOnce(u16) -> server::Services) -> Running {
    start_with_telemetry(game, full_2khz, None, services).await
}

/// As [`start_with_services`], the sidecar's sessions handing their drives to `telemetry`.
pub async fn start_with_telemetry(
    game: &Game,
    full_2khz: bool,
    telemetry: Option<Arc<TelemetryLog>>,
    services: impl FnOnce(u16) -> server::Services,
) -> Running {
    let listener = server::bind(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let backend = Arc::new(DryRunBackend::default());
    let wheel = Wheel::new(WheelSource::DryRun(Arc::clone(&backend)), |_| {});
    wheel.spawn_poller();
    let config = Arc::new(ServerConfig {
        port,
        game_dir: game.game.clone(),
        mods_dir: Some(game.mods.clone()),
        sidecar: SidecarConfig { full_2khz, game_dir: Some(game.game.clone()), pool: sidecar::sim_pool().unwrap(), wheel: Arc::clone(&wheel), telemetry },
        ffb_relay: Arc::new(AtomicBool::new(false)),
    });
    let (tx, rx) = oneshot::channel::<()>();
    let services = services(port);
    tokio::spawn(server::serve_with(listener, config, services, async move {
        let _ = rx.await;
    }));
    Running { port, backend, wheel, stop: Some(tx) }
}

/// One HTTP/1.1 answer.
#[derive(Debug)]
pub struct Answer {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Answer {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    /// How many times a header is in the answer.
    pub fn count(&self, name: &str) -> usize {
        self.headers.iter().filter(|(k, _)| k.eq_ignore_ascii_case(name)).count()
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// Sends `request` (a whole HTTP/1.1 request, `Connection: close`) and reads all that comes back until the server
/// closes the connection (or resets it), undecoded: a cut answer shows as such.
pub async fn raw_bytes(port: u16, request: &str) -> Vec<u8> {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(request.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 << 10];
    loop {
        match s.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    buf
}

/// Sends `request` (a whole HTTP/1.1 request, `Connection: close`) and reads the answer.
pub async fn raw(port: u16, request: &str) -> Answer {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(request.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let split = buf.windows(4).position(|w| w == b"\r\n\r\n").expect("no header end");
    let head = String::from_utf8_lossy(&buf[..split]).into_owned();
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned())).collect();
    let mut body = buf[split + 4..].to_vec();
    if headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked")) {
        body = dechunk(&body);
    }
    Answer { status, headers, body }
}

fn dechunk(mut b: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(eol) = b.windows(2).position(|w| w == b"\r\n") {
        let n = usize::from_str_radix(std::str::from_utf8(&b[..eol]).unwrap().trim(), 16).unwrap();
        if n == 0 {
            break;
        }
        out.extend_from_slice(&b[eol + 2..eol + 2 + n]);
        b = &b[eol + 2 + n + 2..];
    }
    out
}

/// `GET path` with this Host.
pub async fn get_as(port: u16, path: &str, host: &str) -> Answer {
    raw(port, &format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n")).await
}

/// `GET path` for 127.0.0.1:port.
pub async fn get(port: u16, path: &str) -> Answer {
    get_as(port, path, &format!("127.0.0.1:{port}")).await
}
