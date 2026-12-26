//! `librecorsa`: serves the game (the live site mirrored and kept on disk, else the bundled export), runs the native
//! sidecar, the force feedback relay and the launcher's API, and opens the game's window, as the Go launcher's
//! `main.go` does step by step. It quits when the game's window closes (or its pages do), when the player chooses Quit
//! to desktop, or on Ctrl+C with `--no-browser`; the wheel is left at zero force either way. A window that crashes or
//! hangs is opened once more ([`lc_desktop::window`]). Started while it runs, it hands what it was opened with (a
//! `librecorsa://join/<code>` link) to the one running, which brings its window forward ([`lc_desktop::instance`]).

#![deny(unsafe_code)]
#![deny(clippy::print_stdout, clippy::print_stderr)]
// Windows: a window app, so a double click opens no console with it (lc_desktop::applog says where its words go)
#![windows_subsystem = "windows"]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lc_desktop::api::{AppApi, HandoverTarget, LauncherApi};
use lc_desktop::browser::{self, BrowserProcess};
use lc_desktop::cli::{self, Parsed};
use lc_desktop::datafolder::{self, ChangeError, DataFolders, DataPlace};
use lc_desktop::ffb_relay::{self, RelayConfig};
use lc_desktop::ffbprefs::{self, FfbControl};
use lc_desktop::instance::{self, Handover, HandoverAnswer, HandoverBody, InstanceFile};
use lc_desktop::jobs::{Jobs, JobsConfig, restore_swaps};
use lc_desktop::lifetime::{self, Lifetime};
use lc_desktop::links::{self, LinkInbox};
use lc_desktop::mirror::{self, MirrorConfig, SiteCache};
use lc_desktop::mods::{self, ModsFolder};
use lc_desktop::offline::OfflineContent;
use lc_desktop::paths::{self, DataError, DataSource};
use lc_desktop::presence::{self, Presence, PresenceConfig};
use lc_desktop::server::{self, ServerConfig, Services, Site};
use lc_desktop::session::Session;
use lc_desktop::sidecar::{self, SidecarConfig};
use lc_desktop::steam::{Os, Steam};
use lc_desktop::toolchain::Toolchain;
use lc_desktop::update::{self, Handoff, Updater, UpdaterConfig};
use lc_desktop::telemetry::{StintRules, TelemetryLog};
use lc_desktop::userfolders::UserFolders;
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_desktop::wheelwatch::{self, WheelWatch};
use lc_desktop::window::{self, Ending, OpenRequest, Opened, Recovery, Supervisor, WindowControl};
use lc_desktop::{RELEASE_VERSION, applog, folderpicker, imports, register, say, say_err};

/// How long the browser has to end before its data moves.
const BROWSER_END_WAIT: Duration = Duration::from_secs(20);

/// Why LibreCorsa stops where it should have started, or started again.
struct CantStart {
    why: String,
    /// The exit code: 1, or 2 when what it was started with is wrong
    code: u8,
}

impl CantStart {
    /// What it was started with is wrong.
    fn usage(why: impl std::fmt::Display) -> Self {
        Self { why: why.to_string(), code: 2 }
    }
}

impl From<String> for CantStart {
    fn from(why: String) -> Self {
        Self { why, code: 1 }
    }
}

fn main() -> ExitCode {
    applog::attach_console();
    let args = paths::drop_finder_args(std::env::args().collect());
    let opts = match cli::parse(args.get(1..).unwrap_or_default()) {
        Ok(Parsed::Run(o)) => *o,
        Ok(Parsed::Help(text)) => {
            applog::print_err(text.trim_end());
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            applog::print_err(&format!("{e}\n{}", cli::usage().trim_end()));
            applog::show_error(&format!("LibreCorsa can't start with these options: {e}"));
            return ExitCode::from(2);
        }
    };
    if opts.version {
        applog::print(&format!("LibreCorsa launcher {RELEASE_VERSION}"));
        return ExitCode::SUCCESS;
    }
    // From here what is said is in the log too
    let log_path = applog::log_path(&paths::config_dir());
    applog::start(log_path.clone());
    applog::log_panics();
    // From the launcher that installed an update, if it started this one
    let handed_over = update::take_handoff();
    // Started with --no-browser, or by an update that waits for its answer, nobody is there to read a window
    let attended = !opts.no_browser && handed_over.from.is_empty();
    let ended = match tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("lc-desktop").build() {
        Ok(rt) => rt.block_on(run(opts, args.get(1..).unwrap_or_default().to_vec(), handed_over)),
        Err(e) => Err(format!("LibreCorsa can't start: {e}").into()),
    };
    // The runtime is gone, and the port with it: a window left open holds nothing up
    match ended {
        Ok(code) => code,
        Err(CantStart { why, code }) => {
            say_err!("{why}");
            if attended {
                applog::show_error(&format!("{why}\n\nDetails are in {}", log_path.display()));
            }
            ExitCode::from(code)
        }
    }
}

/// An absolute path for a flag's value.
fn absolute(p: &str) -> PathBuf {
    std::path::absolute(p).unwrap_or_else(|_| PathBuf::from(p))
}

/// The launcher binary, links followed (`executablePath`; empty when unknown).
fn executable_path() -> PathBuf {
    std::env::current_exe().map(|e| std::fs::canonicalize(&e).ok().filter(|_| !cfg!(windows)).unwrap_or(e)).unwrap_or_default()
}

#[allow(clippy::too_many_lines)]
async fn run(opts: cli::Options, args: Vec<String>, handed_over: Handoff) -> Result<ExitCode, CantStart> {
    let exe_dir = paths::program_dir();
    let given = |f: &str| opts.given(f);

    // The data folder: --data, else the one picked in the game, else the config folder
    let cfg = paths::config_dir();
    let mut choice = match paths::read_data_choice(&cfg) {
        Ok(c) => c,
        Err(e) if !given("data") => return Err(format!("{e}\nDelete it to use the default folder, or start LibreCorsa with --data <folder>.").into()),
        Err(_) => paths::DataChoice::default(),
    };
    let (mut data_root, mut data_from) = match paths::resolve_data_root(&opts.data, given("data"), &choice, &cfg) {
        Ok(r) => r,
        Err(DataError::Missing(dir)) => return Err(paths::missing_data_message(&dir, &cfg).into()),
        Err(e) => return Err(CantStart::usage(e)),
    };
    let owned = datafolder::owned_parts(given("cache"), given("toolchain"));
    let (game_dir, in_clone) = paths::resolve_game_dir(&opts.game, exe_dir.as_deref())?;
    // In a clone (serving ../out) the mods in public/mods, the import folder and the converter in launcher/
    let clone = in_clone || exe_dir.as_deref().is_none_or(paths::is_go_run_dir);
    let beside = |flag: &str, release: &str, in_clone: &str| -> PathBuf {
        if !flag.is_empty() {
            absolute(flag)
        } else if clone {
            absolute(in_clone)
        } else {
            exe_dir.clone().unwrap_or_default().join(release)
        }
    };
    let mods_dir = paths::player_folder(&opts.mods, "mods", &Path::new("..").join("public").join("mods"), clone).map_err(|e| e.to_string())?;
    let import_dir = paths::player_folder(&opts.import, "import", Path::new("import"), clone).map_err(|e| e.to_string())?;
    let converter_dir = beside(&opts.converter, "converter", &Path::new("dist").join("converter").to_string_lossy());
    let art_dir = beside(&opts.art, "art", &Path::new("..").join("public").join("press").join("launcher").to_string_lossy());
    let art_note = if art_dir.is_dir() { art_dir.display().to_string() } else { format!("none ({} isn't there)", art_dir.display()) };
    let mut toolchain_dir = (!opts.toolchain.is_empty()).then(|| absolute(&opts.toolchain));
    // The live site in a release; in a clone the developer's own build, unless --site says otherwise
    let site = mirror::resolve_site(&opts.site, given("site"), clone).map_err(CantStart::usage)?;
    let mut cache_dir = (!opts.cache.is_empty()).then(|| absolute(&opts.cache));

    let origin = format!("http://127.0.0.1:{}", opts.port);
    let play_url = format!("{origin}/play");
    // The window's mode, screen, placement and switches: the saved preferences, the command line's over them
    let overrides = window::Overrides::from_cli(&opts);

    let second = SecondStart { opts: &opts, cfg: &cfg, data_root: &data_root, data_from, play_url: &play_url, overrides: &overrides };
    let mut listener = match server::bind(opts.port).await {
        Ok(l) => l,
        // LibreCorsa runs already (or another program has the port): this start hands over to it, or waits for it
        Err(e) => match second.run(e).await {
            Ok(l) => l,
            Err(ended) => return ended,
        },
    };
    // This run's hand-over secret, written as soon as the port is held: a second start finds this run by it, while
    // it updates or moves the data folder too
    let instance_file = InstanceFile::write(&cfg, opts.port)
        .map_err(|e| say_err!("Couldn't write {} ({e}): starting LibreCorsa again while it runs can't reach it", instance::instance_path(&cfg, opts.port).display()))
        .ok();
    // What a launcher started again (an update, a move of the data folder) is given: the options, never a link
    let restart_args = cli::options_only(&args, &opts);

    // An update downloaded earlier goes in place now, before anything is opened, and the new launcher takes over
    let exe = executable_path();
    let mut uc = UpdaterConfig::new(RELEASE_VERSION, std::env::current_exe().unwrap_or_default(), cfg.join("update"), restart_args.clone());
    uc.clone = clone;
    uc.off = opts.no_update;
    let updates = Arc::new(Updater::new(uc).map_err(|e| format!("LibreCorsa can't set up its updates: {e}"))?);
    if let Some(st) = updates.pending().filter(|_| handed_over.from.is_empty()) {
        drop(listener);
        if updates.install(&st, Handoff::default(), &origin).await.is_ok() {
            return Ok(ExitCode::SUCCESS);
        }
        listener = server::bind(opts.port).await.map_err(|e| format!("LibreCorsa couldn't take port {} back after a failed update: {e}", opts.port))?;
    }
    // A change of data folder the player asked for goes in place now, before anything opens the folder; the port held
    // keeps a second launcher out meanwhile
    if data_from == DataSource::Flag {
        std::fs::create_dir_all(&data_root).map_err(|e| format!("Can't create the data folder {}: {e}", data_root.display()))?;
    } else if let Some(p) = choice.pending.clone() {
        say!("Changing the data folder from {} to {} (move: {})", data_root.display(), p.dir, p.take_along);
        let started = Instant::now();
        let (cfg2, from, ch, own) = (cfg.clone(), data_root.clone(), choice.clone(), owned.clone());
        let applied = tokio::task::spawn_blocking(move || datafolder::apply_data_change(&cfg2, &cfg2, &from, &ch, &own)).await;
        match applied {
            Ok(Ok(a)) => {
                say!("The data folder is now {} ({} ms)", a.root.display(), started.elapsed().as_millis());
                for n in &a.notes {
                    say_err!("Couldn't remove the old data: {n}");
                }
                data_root = a.root;
            }
            Ok(Err(e)) => say_err!("{}", change_message(&e, &p.dir, &data_root)),
            Err(e) => say_err!("LibreCorsa couldn't change its data folder: {e}"),
        }
        choice = paths::read_data_choice(&cfg).unwrap_or_default();
        data_from = if choice.dir.is_empty() { DataSource::Default } else { DataSource::Saved };
    }
    let toolchain_dir = toolchain_dir.take().unwrap_or_else(|| data_root.join(paths::PART_TOOLCHAIN));
    let cache_dir = cache_dir.take().unwrap_or_else(|| data_root.join(paths::PART_SITE));
    // After the port: a second start hands over to the first without needing to write anywhere
    mods::make_mods_dir(&mods_dir).map_err(|e| format!("Can't create the mods folder {}: {e}", mods_dir.display()))?;
    // What an import that was ended had put aside, back before the game asks for its mods
    restore_swaps(&mods_dir);
    let mods_folder = Arc::new(ModsFolder::new(&mods_dir, Some(mods::mod_hashes_cache_path(&cfg))).map_err(|e| e.to_string())?);
    mods_folder.start_warm();

    // The live site, mirrored and kept
    let mut site_note = "none (the export only)".to_owned();
    let site = if site.is_empty() {
        None
    } else {
        let cache = SiteCache::open_dir(&cache_dir)
            .map_err(|e| say_err!("can't use the cache folder {}: {e} (the site's files won't be kept)", cache_dir.display()))
            .ok();
        site_note = if cache.is_some() { format!("{site}, kept in {}", cache_dir.display()) } else { format!("{site}, not kept") };
        if opts.offline {
            site_note.push_str(" (offline: what is kept, else the export)");
        }
        Some(Site::new(MirrorConfig::new(site, cache, opts.offline))?)
    };
    // "Download all": the site's hosted files kept in its mirror
    let offline_content = site.as_ref().and_then(|s| OfflineContent::new(Arc::clone(&s.mirror)));
    let session = Arc::new(Session::new(opts.port));
    if !handed_over.secret.is_empty() {
        session.adopt(&handed_over.secret);
    }

    // The import folder, and the converter if the release has one: the game runs without either
    let converter = imports::load_converter(&paths::writable_converter(&converter_dir, RELEASE_VERSION));
    let conv_note = match &converter {
        Ok(c) => format!("{} ({})", c.dir.display(), c.importers.join(", ")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "none (converting circuits and cars needs a release's converter/ folder)".to_owned(),
        Err(e) => format!("{} can't be used: {e}", converter_dir.display()),
    };
    if let Err(e) = imports::make_import_dir(&import_dir) {
        say_err!("can't create the import folder {}: {e}", import_dir.display());
    }
    let toolchain = Arc::new(Toolchain::for_this_computer(toolchain_dir).map_err(|e| format!("LibreCorsa can't set up the converter's downloads: {e}"))?);
    let mut jc = JobsConfig::new(import_dir.clone(), mods_dir.clone(), converter.ok(), toolchain);
    // The converter reads hosted files through the launcher's own server, so through the site's mirror
    jc.site = Some(origin.clone());
    jc.records = Some(datafolder::import_records_path(&cfg));
    let jobs = Arc::new(Jobs::with_config(jc));

    // The app around the game: it quits with the game's window, opens the player's folders, and updates itself
    let busy: Arc<dyn Fn() -> bool + Send + Sync> = {
        let (jobs, updates) = (Arc::clone(&jobs), Arc::clone(&updates));
        Arc::new(move || jobs.running() || updates.is_installing())
    };
    let life = {
        let b = Arc::clone(&busy);
        Arc::new(Lifetime::new(opts.no_browser, Some(Box::new(move || b())), lifetime::system_ends_browser()))
    };
    let exe_parent = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut forbidden: Vec<PathBuf> = [exe_dir.clone(), Some(exe_parent.clone()), paths::app_bundle_of(&exe_parent), Some(std::env::temp_dir())].into_iter().flatten().collect();
    forbidden.retain(|p| !p.as_os_str().is_empty());
    let place = DataPlace { cfg: cfg.clone(), default_root: cfg.clone(), current: data_root.clone(), owned: owned.clone(), forbidden };
    let opened_profile = Arc::new(Mutex::new(String::new()));
    let data = {
        let mut d = DataFolders::new(place, cfg.clone(), data_from, &choice);
        d.dialog = folderpicker::folder_dialog_available();
        d.pick = Box::new(|start: &Path| match folderpicker::pick_folder(&start.to_string_lossy()) {
            Ok(p) => Ok(p),
            Err(folderpicker::PickError::NoDialog) => Err(datafolder::PickError::NoDialog(folderpicker::PickError::NoDialog.to_string())),
            Err(e) => Err(datafolder::PickError::Failed(e.to_string())),
        });
        let (b, o) = (Arc::clone(&busy), offline_content.clone());
        d.busy = Some(Box::new(move || b() || o.as_ref().is_some_and(|o| o.running())));
        let p = Arc::clone(&opened_profile);
        d.profile = Box::new(move || p.lock().map(|s| s.clone()).unwrap_or_default());
        Arc::new(d)
    };
    let log: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(|line: &str| say!("{line}"));
    let source = if opts.dry_run_ffb { WheelSource::DryRun(Arc::default()) } else { WheelSource::Native };
    let wheel = {
        let log = Arc::clone(&log);
        Wheel::new(source.clone(), move |l| log(l))
    };
    wheel.spawn_poller();
    // The force-feedback choices: the 500 Hz playout (off until the player turns it on) and the car's rotation
    let (ffb_control, ffb_note) = FfbControl::new(
        &cfg,
        Arc::clone(&wheel),
        opts.given("ffb-playout").then_some(opts.ffb_playout),
        ffbprefs::RANGE_SUPPORTED || opts.dry_run_ffb,
    );
    if let Some(n) = ffb_note {
        say_err!("{n}");
    }
    let ffb_control = Arc::new(ffb_control);
    // The wheel for the page's notices (plugged in or out, another app has it), menus included
    let wheel_watch = WheelWatch::start(&wheel, Some(wheelwatch::enumerator(&source)), wheelwatch::ENUMERATE_EVERY);
    // Discord presence, in a build with a Discord application id
    let presence = presence::client_id().map(|id| {
        let log = Arc::clone(&log);
        Presence::start(PresenceConfig::new(id), move |l| log(l))
    });
    let user_folders = Arc::new(UserFolders::for_player(&data_root));
    // Every stint driven, saved as a MoTeC log in the player's Telemetry folder (on until the player turns it off)
    let telemetry = {
        let log = Arc::clone(&log);
        match TelemetryLog::start(&cfg, Arc::clone(&user_folders), StintRules::default(), move |l| log(l)) {
            Ok((t, note)) => {
                if let Some(n) = note {
                    say_err!("{n}");
                }
                Some(t)
            }
            Err(e) => {
                say_err!("The telemetry export can't start its thread ({e}): no telemetry is saved this run");
                None
            }
        }
    };
    // Every car at 2 kHz on the native sidecar
    let full_2khz = true;
    // The window's preferences, and what the game's Desktop app settings show
    let status: window::StatusFn = {
        let w = Arc::clone(&wheel);
        Box::new(move || {
            let s = w.state();
            serde_json::json!({
                "version": RELEASE_VERSION,
                "sidecar": true,
                "full2khz": full_2khz,
                "wheel": {"device": s.status.device, "ok": s.status.ok, "nativeFfb": s.active, "busy": s.error_busy, "error": s.status.error},
            })
        })
    };
    let (window_control, window_actions, window_note) = WindowControl::new(&cfg, std::env::consts::OS, overrides, status);
    if let Some(n) = window_note {
        say_err!("{n}");
    }
    let window_control = Arc::new(window_control);
    let mut app = AppApi::new(BTreeMap::from([
        ("mods".to_owned(), mods_dir.clone()),
        ("import".to_owned(), import_dir.clone()),
        ("data".to_owned(), data_root.clone()),
    ]));
    app.life = Some(Arc::clone(&life));
    app.updates = Some(Arc::clone(&updates));
    app.busy = Some({
        let (j, o) = (Arc::clone(&jobs), offline_content.clone());
        Arc::new(move || j.running() || o.as_ref().is_some_and(|o| o.running()))
    });
    app.offline = offline_content;
    app.steam = Some(Arc::new(Steam::new(Os::host(), &exe.to_string_lossy(), Some(art_dir.clone()), clone)));
    app.data = Some(Arc::clone(&data));
    app.user = Some(Arc::clone(&user_folders));
    app.wheel = Some(Arc::clone(&wheel_watch));
    app.presence = presence.clone();
    app.window = Some(Arc::clone(&window_control));
    app.ffb = Some(Arc::clone(&ffb_control));
    app.telemetry = telemetry.clone();
    // Links a second start hands over, for the page to take
    let link_inbox = Arc::new(LinkInbox::default());
    app.handover = instance_file.as_ref().map(|f| {
        Arc::new(HandoverTarget { secret: f.secret().to_owned(), links: Arc::clone(&link_inbox), focus: Arc::new(instance::focus_process) })
    });
    let api = Arc::new(LauncherApi::new(Arc::clone(&session), import_dir.clone(), Arc::clone(&jobs), Some(app)));

    let relay_up = Arc::new(AtomicBool::new(false));
    let relay = start_relay(&opts, &wheel, &log, &relay_up);

    let pool = sidecar::sim_pool().map_err(|e| format!("LibreCorsa can't start the simulation's threads: {e}"))?;
    let config = Arc::new(ServerConfig {
        port: opts.port,
        game_dir: game_dir.clone(),
        mods_dir: Some(mods_dir.clone()),
        sidecar: SidecarConfig { full_2khz, game_dir: Some(game_dir.clone()), pool, wheel: Arc::clone(&wheel), telemetry: telemetry.clone() },
        ffb_relay: relay_up,
    });
    let services = Services { site, session: Some(Arc::clone(&session)), api: Some(api), mods: Some(Arc::clone(&mods_folder)) };
    let (quit_tx, quit_rx) = tokio::sync::watch::channel(false);
    let mut served = {
        let mut q = quit_rx.clone();
        tokio::spawn(server::serve_with(listener, config, services, async move {
            let _ = q.wait_for(|v| *v).await;
        }))
    };

    updates.cleanup_after_start(!handed_over.from.is_empty());
    {
        let (u, mut q) = (Arc::clone(&updates), quit_rx.clone());
        tokio::spawn(async move {
            u.run_checks(async move {
                let _ = q.wait_for(|v| *v).await;
            })
            .await;
        });
    }

    // The address that opens the game with this run's session, good once: the window it opens may convert. Opened with
    // a link, it carries the room to join, as an invite does
    let start_room = links::room_to_join(&links::links_in(&opts.words, &|l| say_err!("{l}"))).map(str::to_owned);
    let open_url = session.open_url_with_room(&origin, start_room.as_deref());
    let shown = if opts.no_browser { format!("{open_url}\n        (once; then {play_url})") } else { play_url.clone() };
    let about = format!(
        "LibreCorsa {RELEASE_VERSION}\n  site: {site_note}\n  game: {}\n  data: {} ({})\n  mods: {}\n  import: {}\n  files: {}\n  converter: {conv_note}\n  art: {art_note}\n  sim: ws://127.0.0.1:{}/sim (native, all cars at 2 kHz)\n  discord: {}",
        game_dir.display(),
        data_root.display(),
        datafolder::source_name(data_from),
        mods_dir.display(),
        import_dir.display(),
        user_folders.root().display(),
        opts.port,
        match &presence {
            Some(p) if p.join_origin().is_some() => "on (with the Join button the player can turn on)",
            Some(_) => "on (no Join button: no site origin in this build)",
            None => "off (no Discord application id in this build)",
        }
    );
    // The address that is good once isn't kept in the log
    applog::print(&format!("{about}\n  open: {shown}"));
    applog::log(&format!("{about}\n  open: {play_url}"));

    // librecorsa:// links open this launcher (Windows' registry, Linux's app menu), a release's only: a dev build, or
    // one run from a clone, would point them at itself
    {
        let (exe, log, release) = (exe.clone(), Arc::clone(&log), !clone && RELEASE_VERSION != "dev");
        let _ = tokio::task::spawn_blocking(move || register::register_scheme(&exe, release, &|l| log(l))).await;
    }

    let browser_proc: Arc<Mutex<Option<BrowserProcess>>> = Arc::new(Mutex::new(None));
    // Opens the game's window: a Chromium's profile forgets its own placement first when the launcher places it
    let opener: window::Opener = {
        let root = data_root.clone();
        Arc::new(move |req: OpenRequest| {
            let clear = req.plan.clear_saved_placement;
            let prepare = |profile: &Path| {
                if clear {
                    if let Err(e) = window::clear_saved_placement(profile) {
                        say_err!("Couldn't clear the browser's own window placement in {}: {e}", profile.display());
                    }
                }
            };
            let (process, profile) = browser::open_game_with(&req.url, &root, req.plan.fullscreen, &req.plan.args, &prepare);
            Opened { process, profile }
        })
    };
    if handed_over.keep_window {
        // The game's window stayed open through the update: this launcher lives with its browser
        let watched = u32::try_from(handed_over.browser_pid).ok().and_then(lifetime::watch_pid);
        // How it ends isn't known (not this process's child), so only a hang opens it again
        life.set_recovery(watched.is_some());
        window_control.set_managed(watched.is_some());
        life.watch(watched);
        if let Some(b) = browser::find_chromiums().first() {
            let profile = browser::browser_profile_dir(b, dirs::home_dir().as_deref(), &data_root);
            set(&opened_profile, profile.to_string_lossy().into_owned());
        }
    } else if !opts.no_browser {
        let req = OpenRequest { url: open_url.clone(), plan: window_control.plan() };
        let open = Arc::clone(&opener);
        let opened = tokio::task::spawn_blocking(move || open(req)).await.unwrap_or_default();
        if let Some(profile) = opened.profile {
            set(&opened_profile, profile.to_string_lossy().into_owned());
        }
        if let Some(p) = opened.process {
            let pid = p.pid();
            set(&browser_proc, Some(p));
            life.watch(Some(window::watch_process(pid, &browser_proc)));
            life.set_recovery(true);
            window_control.set_managed(true);
        }
    }
    say!("{}", if opts.no_browser { "Press Ctrl+C to stop." } else { "Close the game's window to quit." });

    let supervisor = Supervisor {
        life: Arc::clone(&life),
        control: Arc::clone(&window_control),
        browser: Arc::clone(&browser_proc),
        open_url: {
            let (s, o) = (Arc::clone(&session), origin.clone());
            Box::new(move |recovered| s.open_url_after(&o, recovered))
        },
        opener,
        on_profile: {
            let p = Arc::clone(&opened_profile);
            Box::new(move |profile: PathBuf| set(&p, profile.to_string_lossy().into_owned()))
        },
        end_pid: Box::new(datafolder::ask_browser_to_end),
        show_log: Box::new(|log: &Path| {
            if let Some(dir) = log.parent() {
                if let Err(e) = folderpicker::open_folder(&dir.to_string_lossy()) {
                    say_err!("Couldn't open {} ({e})", dir.display());
                }
            }
        }),
        log_path: applog::log_path(&cfg),
        end_wait: window::END_WAIT,
        recovery: Recovery::default(),
    };
    let mut data_restart = data.restart_requested();
    let (mut restart, mut moving, mut gave_up) = (false, false, false);
    tokio::select! {
        r = &mut served => {
            wheel.shutdown();
            save_telemetry(telemetry.clone()).await;
            let why = r.map_or_else(|e| e.to_string(), |r| r.err().map(|e| e.to_string()).unwrap_or_default());
            return Err(format!("LibreCorsa stopped serving the game: {why}").into());
        }
        _ = tokio::signal::ctrl_c() => say!("Quitting."),
        ending = supervisor.run(window_actions) => match ending {
            Ending::Quit(reason) => say!("Quitting: {reason}"),
            Ending::GaveUp(_) => gave_up = true,
        },
        () = updates.restart_requested() => restart = true,
        _ = data_restart.wait_for(|v| *v) => moving = true,
    }
    // Zero force first: the wheel never holds a force while the rest stops; and the relay's port goes, for a launcher an
    // update starts
    wheel.shutdown();
    relay.store(true, Ordering::SeqCst);
    // The pages' waits on the wheel and on links end now, so the server can stop
    wheel_watch.close();
    link_inbox.close();
    // The stint being driven is saved before anything else stops
    save_telemetry(telemetry).await;
    let _ = quit_tx.send(true);
    if let Some(p) = &presence {
        // Discord stops showing LibreCorsa
        p.shutdown(Duration::from_secs(1)).await;
    }
    let _ = tokio::time::timeout(Duration::from_secs(3), &mut served).await;
    jobs.close();
    mods_folder.close();
    let proc = browser_proc.lock().ok().and_then(|mut p| p.take());
    if restart {
        // "Restart to update": the new launcher takes the port, the session and the game's window
        let h = Handoff { secret: session.current(), browser_pid: proc.as_ref().map_or(0, |p| i64::from(p.pid())), keep_window: true, ..Handoff::default() };
        updates.restart_for_update(h, &origin).await?;
        return Ok(ExitCode::SUCCESS);
    }
    if moving {
        // A new data folder: the browser ends (its profile can't move while it runs), and a new launcher moves the data
        // and opens the game on it
        if let Some(p) = proc {
            end_browser_for_move(p).await;
        }
        let h = Handoff { secret: session.current(), ..Handoff::default() };
        update::start_launcher(&std::env::current_exe().unwrap_or_default(), &restart_args, &h)
            .map_err(|e| format!("LibreCorsa couldn't start again to change its data folder ({e}).\nStart it again: the change is made then."))?;
        return Ok(ExitCode::SUCCESS);
    }
    if let Some(p) = proc {
        let _ = tokio::task::spawn_blocking(move || p.shutdown()).await;
    }
    Ok(if gave_up { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

/// A start that found the port held.
struct SecondStart<'a> {
    opts: &'a cli::Options,
    cfg: &'a Path,
    data_root: &'a Path,
    data_from: DataSource,
    play_url: &'a str,
    overrides: &'a window::Overrides,
}

impl SecondStart<'_> {
    /// LibreCorsa running on the port takes this start's links and brings its window forward, and this start ends
    /// (`Err` with how this start ended). One still starting, or moving the data folder, holds the port before it answers:
    /// it is waited for ([`instance::HANDOVER_WAIT`]), and if the port comes free meanwhile this start takes it and
    /// runs (`Ok`).
    async fn run(&self, bind_err: std::io::Error) -> Result<tokio::net::TcpListener, Result<ExitCode, CantStart>> {
        let port = self.opts.port;
        let body = HandoverBody { words: self.opts.words.clone(), open: !self.opts.no_browser };
        let deadline = Instant::now() + instance::HANDOVER_WAIT;
        let mut said_waiting = false;
        loop {
            // A file whose launcher is gone (it crashed) counts as none
            match instance::read_instance(self.cfg, port).filter(|r| datafolder::process_alive(i64::from(r.pid))) {
                Some(r) => match instance::hand_over(port, &r.secret, &body).await {
                    Handover::Done(a) => return Err(Ok(self.handed_over(&a, &body))),
                    Handover::Refused(status, why) => {
                        return Err(Err(format!("LibreCorsa is already running, but it didn't take this start ({status}: {why}).").into()));
                    }
                    Handover::NoAnswer => {}
                },
                None if server::is_launcher(port).await => {
                    // An older launcher, without the hand-over: the game opened in the browser, as before
                    say!("LibreCorsa is already running at {}", self.play_url);
                    return Err(Ok(self.open_as_before(&body)));
                }
                None if self.moving().is_none() => {
                    return Err(Err(format!(
                        "Port {port} on 127.0.0.1 is in use by another program, so LibreCorsa can't start.\nClose that program, or start with --port <n> (your saves stay with the port they were made on).\n({bind_err})"
                    )
                    .into()));
                }
                None => {}
            }
            if !said_waiting {
                say!("LibreCorsa is starting, or moving its data folder: this waits for it, then hands over.");
                said_waiting = true;
            }
            if Instant::now() >= deadline {
                let why = match self.moving() {
                    Some(dir) => datafolder::moving_message(&dir),
                    None => format!("LibreCorsa holds port {port} but didn't answer in {} s.", instance::HANDOVER_WAIT.as_secs()),
                };
                return Err(Err(why.into()));
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            if let Ok(l) = server::bind(port).await {
                say!("The LibreCorsa that held port {port} has quit: this one starts.");
                return Ok(l);
            }
        }
    }

    /// Where a move of the data folder is under way (a launcher holds the port while it moves the data).
    fn moving(&self) -> Option<String> {
        paths::read_data_choice(self.cfg).ok()?.pending.filter(|p| p.take_along && self.data_from != DataSource::Flag).map(|p| p.dir)
    }

    /// The launcher running took this start: its window comes forward, or, where it has none of its own, the game
    /// opens as it did before.
    fn handed_over(&self, a: &HandoverAnswer, body: &HandoverBody) -> ExitCode {
        if let Some(pid) = a.browser_pid.filter(|_| body.open) {
            // Windows lets only the program the player just started bring another's window forward
            let _ = instance::focus_process(pid);
        }
        if a.window || a.managed || !body.open {
            if a.links > 0 {
                say!("LibreCorsa is already running: it has the link.");
            } else if a.window && body.open {
                say!("LibreCorsa is already running: its window is brought to the front.");
            } else {
                say!("LibreCorsa is already running at {}", self.play_url);
            }
            return ExitCode::SUCCESS;
        }
        say!("LibreCorsa is already running at {}", self.play_url);
        self.open_as_before(body)
    }

    /// Opens the game in the browser without a session, as a second start always did (the launcher running has no
    /// window of its own, or is an older one), with the room of a link as an invite.
    fn open_as_before(&self, body: &HandoverBody) -> ExitCode {
        if body.open {
            let room = links::room_to_join(&links::links_in(&body.words, &|l| say_err!("{l}"))).map(str::to_owned);
            let url = room.map_or_else(|| self.play_url.to_owned(), |r| format!("{}?room={r}", self.play_url));
            let plan = window::launch_plan(&window::read_prefs(self.cfg).0, self.overrides, std::env::consts::OS);
            let _ = browser::open_game(&url, self.data_root, plan.fullscreen, &plan.args);
        }
        ExitCode::SUCCESS
    }
}

/// Every stint still being logged saved, and the export's thread stopped (the launcher is quitting or restarting).
async fn save_telemetry(telemetry: Option<Arc<TelemetryLog>>) {
    if let Some(t) = telemetry {
        let _ = tokio::task::spawn_blocking(move || t.shutdown(Duration::from_secs(20))).await;
    }
}

fn set<T>(m: &Mutex<T>, v: T) {
    if let Ok(mut g) = m.lock() {
        *g = v;
    }
}

/// What a data folder change that couldn't be made says (`changeDataFolder`).
fn change_message(e: &ChangeError, to: &str, from: &Path) -> String {
    e.start_message(to, from)
}

/// Asks the game's browser to end and waits until it has, or [`BROWSER_END_WAIT`] (the new launcher then finds the
/// profile still in use, and leaves the move for the next start).
async fn end_browser_for_move(mut p: BrowserProcess) {
    say!("Closing the game's window to change the data folder");
    if let Err(e) = datafolder::ask_browser_to_end(p.pid()) {
        say!("Couldn't ask the browser to end ({e})");
    }
    let deadline = Instant::now() + BROWSER_END_WAIT;
    while !p.exited() {
        if Instant::now() >= deadline {
            say!("The browser didn't end in time");
            return;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// The legacy relay on its own port: --ffb-port, else `FFB_PORT`, else 18500; 0 turns it off. Returns the switch that
/// stops it.
fn start_relay(opts: &cli::Options, wheel: &Arc<Wheel>, log: &Arc<dyn Fn(&str) + Send + Sync>, up: &Arc<AtomicBool>) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let ffb_port = if opts.given("ffb-port") { opts.ffb_port } else { lc_input::protocol::parse_bridge_port(&std::env::var("FFB_PORT").unwrap_or_default()) };
    if ffb_port == 0 {
        return stop;
    }
    let relay_config = RelayConfig {
        allow_origin: std::env::var("FFB_ALLOW_ORIGIN").unwrap_or_default(),
        telemetry_host: std::env::var("FFB_TELEMETRY_HOST").unwrap_or_default(),
    };
    let (wheel, log, up, stopping) = (Arc::clone(wheel), Arc::clone(log), Arc::clone(up), Arc::clone(&stop));
    tokio::spawn(async move {
        // A launcher an update replaced may still hold it for a moment
        for attempt in 0..10 {
            match tokio::net::TcpListener::bind(("127.0.0.1", ffb_port)).await {
                Ok(l) => {
                    if let Ok(running) = ffb_relay::serve(l, &relay_config, wheel, log) {
                        up.store(true, Ordering::SeqCst);
                        while !stopping.load(Ordering::SeqCst) {
                            tokio::time::sleep(Duration::from_millis(100)).await;
                        }
                        running.abort();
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
    stop
}
