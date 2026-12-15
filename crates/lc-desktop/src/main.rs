//! `librecorsa`: serves the game, runs the native sidecar and the force feedback relay, and opens the game's window.
//! It quits when that window closes, or on Ctrl+C with `--no-browser`; the wheel is left at zero force either way.

#![deny(unsafe_code)]

use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use lc_desktop::cli::{self, Parsed};
use lc_desktop::ffb_relay::{self, RelayConfig};
use lc_desktop::paths::{self, DataError};
use lc_desktop::server::{self, ServerConfig};
use lc_desktop::sidecar::{self, SidecarConfig};
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_desktop::{VERSION, browser};

fn main() -> ExitCode {
    let args = paths::drop_finder_args(std::env::args().collect());
    let opts = match cli::parse(args.get(1..).unwrap_or_default()) {
        Ok(Parsed::Run(o)) => *o,
        Ok(Parsed::Help(text)) => {
            eprint!("{text}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("{e}");
            eprint!("{}", cli::usage());
            return ExitCode::from(2);
        }
    };
    if opts.version {
        println!("LibreCorsa launcher {VERSION}");
        return ExitCode::SUCCESS;
    }
    match tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("lc-desktop").build() {
        Ok(rt) => rt.block_on(run(opts)),
        Err(e) => {
            eprintln!("LibreCorsa can't start: {e}");
            ExitCode::FAILURE
        }
    }
}

#[allow(clippy::too_many_lines)]
async fn run(opts: cli::Options) -> ExitCode {
    // The data folder: --data, else the one picked in the game, else the config folder
    let cfg = paths::config_dir();
    let choice = match paths::read_data_choice(&cfg) {
        Ok(c) => c,
        Err(e) if !opts.given("data") => {
            eprintln!("{e}\nDelete it to use the default folder, or start LibreCorsa with --data <folder>.");
            return ExitCode::FAILURE;
        }
        Err(_) => paths::DataChoice::default(),
    };
    let (data_root, data_from) = match paths::resolve_data_root(&opts.data, opts.given("data"), &choice, &cfg) {
        Ok(r) => r,
        Err(DataError::Missing(dir)) => {
            eprintln!("{}", paths::missing_data_message(&dir, &cfg));
            return ExitCode::FAILURE;
        }
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    let exe_dir = paths::program_dir();
    let (game_dir, in_clone) = match paths::resolve_game_dir(&opts.game, exe_dir.as_deref()) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let clone = in_clone || exe_dir.as_deref().is_none_or(paths::is_go_run_dir);
    let mods_dir = match paths::player_folder(&opts.mods, "mods", &std::path::Path::new("..").join("public").join("mods"), clone) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let import_dir = paths::player_folder(&opts.import, "import", std::path::Path::new("import"), clone).unwrap_or_default();

    let origin = format!("http://127.0.0.1:{}", opts.port);
    let play_url = format!("{origin}/play");
    let switches = [browser::webgpu_args(std::env::consts::OS, opts.webgpu), browser::uncapped_fps_args(opts.uncapped_fps)].concat();

    let listener = match server::bind(opts.port).await {
        Ok(l) => l,
        Err(e) => {
            if server::is_launcher(opts.port).await {
                println!("LibreCorsa is already running at {play_url}");
                if !opts.no_browser {
                    let _ = browser::open_game(&play_url, &data_root, opts.fullscreen, &switches);
                }
                return ExitCode::SUCCESS;
            }
            eprintln!(
                "Port {} on 127.0.0.1 is in use by another program, so LibreCorsa can't start.\nClose that program, or start with --port <n> (your saves stay with the port they were made on).\n({e})",
                opts.port
            );
            return ExitCode::FAILURE;
        }
    };

    let log: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(|line: &str| println!("{line}"));
    let source = if opts.dry_run_ffb { WheelSource::DryRun(Arc::default()) } else { WheelSource::Native };
    let wheel = {
        let log = Arc::clone(&log);
        Wheel::new(source, move |l| log(l))
    };
    wheel.spawn_poller();

    // The legacy relay on its own port: --ffb-port, else FFB_PORT, else 18500; 0 turns it off
    let relay_up = Arc::new(AtomicBool::new(false));
    let ffb_port = if opts.given("ffb-port") {
        opts.ffb_port
    } else {
        lc_input::protocol::parse_bridge_port(&std::env::var("FFB_PORT").unwrap_or_default())
    };
    if ffb_port != 0 {
        let relay_config = RelayConfig {
            allow_origin: std::env::var("FFB_ALLOW_ORIGIN").unwrap_or_default(),
            telemetry_host: std::env::var("FFB_TELEMETRY_HOST").unwrap_or_default(),
        };
        let (wheel, log, up) = (Arc::clone(&wheel), Arc::clone(&log), Arc::clone(&relay_up));
        tokio::spawn(async move {
            // A launcher an update replaced may still hold it for a moment
            for attempt in 0..10 {
                match tokio::net::TcpListener::bind(("127.0.0.1", ffb_port)).await {
                    Ok(l) => {
                        if ffb_relay::serve(l, &relay_config, wheel, log).is_ok() {
                            up.store(true, Ordering::SeqCst);
                        }
                        return;
                    }
                    Err(e) if attempt == 9 => {
                        log(&format!("ffb: the force feedback bridge's port 127.0.0.1:{ffb_port} is in use (is `npm run ffb` running?), so the app's own bridge stays off: {e}"));
                    }
                    Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
                }
            }
        });
    }

    let pool = match sidecar::sim_pool() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("LibreCorsa can't start the simulation's threads: {e}");
            return ExitCode::FAILURE;
        }
    };
    let config = Arc::new(ServerConfig {
        port: opts.port,
        game_dir: game_dir.clone(),
        mods_dir: Some(mods_dir.clone()),
        sidecar: SidecarConfig { full_2khz: true, game_dir: Some(game_dir.clone()), pool, wheel: Arc::clone(&wheel) },
        ffb_relay: relay_up,
    });

    println!(
        "LibreCorsa {VERSION}\n  game: {}\n  data: {} ({data_from:?})\n  mods: {}\n  import: {}\n  sim: ws://127.0.0.1:{}/sim (native, all cars at 2 kHz)\n  open: {play_url}",
        game_dir.display(),
        data_root.display(),
        mods_dir.display(),
        import_dir.display(),
        opts.port
    );

    let (quit_tx, mut quit_rx) = tokio::sync::watch::channel(false);
    let server_quit = quit_rx.clone();
    let served = tokio::spawn(server::serve(listener, config, async move {
        let mut q = server_quit;
        let _ = q.wait_for(|v| *v).await;
    }));

    let browser_proc = if opts.no_browser {
        println!("Press Ctrl+C to stop.");
        None
    } else {
        let (url, root, fullscreen) = (play_url.clone(), data_root.clone(), opts.fullscreen);
        let proc = tokio::task::spawn_blocking(move || browser::open_game(&url, &root, fullscreen, &switches).0).await.ok().flatten();
        println!("Close the game's window to quit.");
        proc
    };
    let browser_proc = Arc::new(std::sync::Mutex::new(browser_proc));
    if browser_proc.lock().is_ok_and(|p| p.is_some()) {
        // The game's window closed: quit with it
        let (watched, tx) = (Arc::clone(&browser_proc), quit_tx.clone());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let gone = watched.lock().map_or(true, |mut p| p.as_mut().is_none_or(browser::BrowserProcess::exited));
                if gone {
                    println!("Quitting: the game's window closed.");
                    let _ = tx.send(true);
                    return;
                }
            }
        });
    }

    tokio::select! {
        _ = tokio::signal::ctrl_c() => println!("Quitting."),
        _ = quit_rx.wait_for(|v| *v) => {}
    }
    // Zero force first: the wheel never holds a force while the rest stops
    wheel.shutdown();
    let _ = quit_tx.send(true);
    let _ = tokio::time::timeout(Duration::from_secs(3), served).await;
    let proc = browser_proc.lock().ok().and_then(|mut p| p.take());
    if let Some(p) = proc {
        let _ = tokio::task::spawn_blocking(move || p.shutdown()).await;
    }
    ExitCode::SUCCESS
}
