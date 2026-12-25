//! Opens the game in a Chromium browser's app window (Chrome, Edge, Brave or Chromium, never WebKitGTK), as the Go
//! launcher does (`launcher/browser.go`): on its own profile in the data folder, at full rate whatever else is on
//! screen. Programs start with an argument list (`Command::new(..).args(..)`), never through a shell.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::paths::{self, PART_BROWSER};

/// The install locations tried first, most preferred first.
#[must_use]
pub fn browser_candidates(os: &str, getenv: &dyn Fn(&str) -> Option<String>, home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    match os {
        "macos" => {
            let apps = [
                "Google Chrome.app/Contents/MacOS/Google Chrome",
                "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                "Brave Browser.app/Contents/MacOS/Brave Browser",
                "Chromium.app/Contents/MacOS/Chromium",
            ];
            for app in apps {
                paths.push(Path::new("/Applications").join(app));
                if let Some(h) = home {
                    paths.push(h.join("Applications").join(app));
                }
            }
        }
        "windows" => {
            let exes = [
                r"Google\Chrome\Application\chrome.exe",
                r"Microsoft\Edge\Application\msedge.exe",
                r"BraveSoftware\Brave-Browser\Application\brave.exe",
                r"Chromium\Application\chrome.exe",
            ];
            let roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"].iter().filter_map(|k| getenv(k)).filter(|r| !r.is_empty()).collect();
            for exe in exes {
                for root in &roots {
                    paths.push(PathBuf::from(format!(r"{root}\{exe}")));
                }
            }
        }
        _ => {
            for p in [
                "/opt/google/chrome/chrome",
                "/opt/microsoft/msedge/msedge",
                "/opt/brave.com/brave/brave",
                "/usr/lib/chromium/chromium",
                "/snap/bin/chromium",
                "/var/lib/snapd/snap/bin/chromium",
            ] {
                paths.push(PathBuf::from(p));
            }
            let flatpaks = ["com.google.Chrome", "com.microsoft.Edge", "com.brave.Browser", "org.chromium.Chromium"];
            let mut roots = vec![PathBuf::from("/var/lib/flatpak/exports/bin")];
            if let Some(h) = home {
                roots.push(h.join(".local/share/flatpak/exports/bin"));
            }
            for root in &roots {
                for id in flatpaks {
                    paths.push(root.join(id));
                }
            }
        }
    }
    paths
}

/// The names Chromium browsers go by on `PATH`, tried after the install locations.
pub const BROWSER_COMMANDS: &[&str] = &[
    "google-chrome",
    "google-chrome-stable",
    "chrome",
    "microsoft-edge",
    "microsoft-edge-stable",
    "msedge",
    "brave-browser",
    "brave",
    "chromium",
    "chromium-browser",
];

fn is_executable(p: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(p) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    meta.is_file()
}

fn look_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).find_map(|dir| {
        let p = dir.join(name);
        if is_executable(&p) {
            return Some(p);
        }
        let exe = dir.join(format!("{name}.exe"));
        (cfg!(windows) && is_executable(&exe)).then_some(exe)
    })
}

/// Every Chromium browser found, most preferred first (one that won't start leaves the next).
#[must_use]
pub fn find_chromiums() -> Vec<PathBuf> {
    let home = paths::home_dir();
    let mut found: Vec<PathBuf> = Vec::new();
    let getenv = |k: &str| std::env::var(k).ok();
    for p in browser_candidates(std::env::consts::OS, &getenv, home.as_deref()) {
        if is_executable(&p) && !found.contains(&p) {
            found.push(p);
        }
    }
    for name in BROWSER_COMMANDS {
        if let Some(p) = look_path(name) {
            if !found.contains(&p) {
                found.push(p);
            }
        }
    }
    found
}

/// The profile the game runs in: `<data>/browser`, or for a sandboxed browser the folder its sandbox may write (a Snap
/// in `~/snap/<name>/common/LibreCorsa`, a Flatpak in `~/.var/app/<id>/config/LibreCorsa`).
#[must_use]
pub fn browser_profile_dir(browser: &Path, home: Option<&Path>, data_root: &Path) -> PathBuf {
    if let Some(home) = home {
        let mut seen = vec![browser.to_string_lossy().replace('\\', "/")];
        if let Ok(resolved) = std::fs::canonicalize(browser) {
            seen.push(resolved.to_string_lossy().replace('\\', "/"));
        }
        for p in &seen {
            if let Some(i) = p.find("/snap/bin/") {
                if i == 0 || p.starts_with("/var/lib/snapd/") {
                    return home.join("snap").join(&p[i + "/snap/bin/".len()..]).join("common").join(paths::APP_FOLDER_NAME);
                }
            }
            if let Some(i) = p.find("/flatpak/exports/bin/") {
                return home.join(".var").join("app").join(&p[i + "/flatpak/exports/bin/".len()..]).join("config").join(paths::APP_FOLDER_NAME);
            }
        }
    }
    data_root.join(PART_BROWSER)
}

/// The switches that keep the game at full rate when its window is covered or another one has the focus.
#[must_use]
pub fn full_rate_args(os: &str) -> Vec<String> {
    let mut args = vec![
        "--disable-background-timer-throttling".to_owned(),
        "--disable-renderer-backgrounding".to_owned(),
        "--disable-backgrounding-occluded-windows".to_owned(),
    ];
    if os == "windows" || os == "macos" {
        args.push("--force_high_performance_gpu".to_owned());
    }
    args
}

/// `--uncapped-fps`: frames as fast as the GPU draws them (no vsync).
#[must_use]
pub fn uncapped_fps_args(on: bool) -> Vec<String> {
    if on { vec!["--disable-gpu-vsync".to_owned(), "--disable-frame-rate-limit".to_owned()] } else { Vec::new() }
}

/// `--webgpu`: WebGPU on Linux (Vulkan), where Chrome still rolls it out per GPU family.
#[must_use]
pub fn webgpu_args(os: &str, on: bool) -> Vec<String> {
    if on && os == "linux" { vec!["--enable-unsafe-webgpu".to_owned(), "--enable-features=Vulkan".to_owned()] } else { Vec::new() }
}

/// The browser's arguments: `url` as an app window on `profile`, no first-run pages, translation off (and Windows'
/// occlusion tracking), full rate, full screen when asked, then `extra` (its `--disable-features=` and
/// `--enable-features=` merged into one switch each: Chromium keeps only the last of each).
#[must_use]
pub fn chromium_args(os: &str, url: &str, profile: &Path, fullscreen: bool, extra: &[String]) -> Vec<String> {
    let mut disabled = vec!["Translate".to_owned()];
    if os == "windows" {
        disabled.push("CalculateNativeWinOcclusion".to_owned());
    }
    let mut enabled = Vec::new();
    let mut passthrough = Vec::new();
    for a in extra {
        if let Some(v) = a.strip_prefix("--disable-features=") {
            disabled.extend(v.split(',').filter(|f| !f.is_empty()).map(str::to_owned));
        } else if let Some(v) = a.strip_prefix("--enable-features=") {
            enabled.extend(v.split(',').filter(|f| !f.is_empty()).map(str::to_owned));
        } else {
            passthrough.push(a.clone());
        }
    }
    let mut args = vec![
        format!("--app={url}"),
        format!("--user-data-dir={}", profile.display()),
        "--no-first-run".to_owned(),
        "--no-default-browser-check".to_owned(),
        format!("--disable-features={}", disabled.join(",")),
    ];
    if !enabled.is_empty() {
        args.push(format!("--enable-features={}", enabled.join(",")));
    }
    args.extend(full_rate_args(os));
    if fullscreen {
        args.push("--start-fullscreen".to_owned());
    }
    args.extend(passthrough);
    args
}

/// The system's own way to open `url` in the default browser.
#[must_use]
pub fn default_browser_command(os: &str, url: &str) -> (&'static str, Vec<String>) {
    match os {
        "macos" => ("open", vec![url.to_owned()]),
        "windows" => ("rundll32", vec!["url.dll,FileProtocolHandler".to_owned(), url.to_owned()]),
        _ => ("xdg-open", vec![url.to_owned()]),
    }
}

/// How long a browser that fails at once (a sandbox refusing its profile) takes to say so.
const START_GRACE: Duration = Duration::from_secs(2);

/// A browser the launcher started and watches.
#[derive(Debug)]
pub struct BrowserProcess {
    child: Child,
}

impl BrowserProcess {
    /// Its process number.
    #[must_use]
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Whether it has ended.
    pub fn exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    /// How it ended (`None` while it runs): cleanly with exit code 0, else abnormally, in the system's words (an
    /// error code, or the signal that ended it).
    pub fn exit(&mut self) -> Option<crate::lifetime::Exit> {
        match self.child.try_wait() {
            Ok(None) => None,
            Ok(Some(status)) if status.success() => Some(crate::lifetime::Exit::Clean),
            Ok(Some(status)) => Some(crate::lifetime::Exit::Abnormal(status.to_string())),
            Err(e) => Some(crate::lifetime::Exit::Abnormal(e.to_string())),
        }
    }

    /// Asks it to close (`SIGTERM`; on Windows `taskkill` without `/F`, a close message), waits up to 5 s for it to
    /// write its profile and go, then ends it.
    pub fn shutdown(mut self) {
        if self.exited() {
            return;
        }
        let pid = self.child.id().to_string();
        let (program, args): (&str, [&str; 2]) = if cfg!(windows) { ("taskkill", ["/PID", &pid]) } else { ("kill", ["-TERM", &pid]) };
        let _ = Command::new(program).args(args).stdout(Stdio::null()).stderr(Stdio::null()).status();
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until && !self.exited() {
            std::thread::sleep(Duration::from_millis(50));
        }
        if !self.exited() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// Starts `program` without a shell. One that quits with an error within [`START_GRACE`] didn't start; one that quits
/// cleanly handed the window to a copy already running (`Ok(None)`).
///
/// # Errors
/// When it can't be started or quits with an error at once.
pub fn start(program: &Path, args: &[String]) -> std::io::Result<Option<BrowserProcess>> {
    let mut child = Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    let until = Instant::now() + START_GRACE;
    while Instant::now() < until {
        if let Some(status) = child.try_wait()? {
            if status.success() {
                return Ok(None);
            }
            return Err(std::io::Error::other(format!("it quit at once ({status})")));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(Some(BrowserProcess { child }))
}

/// Opens `url` in the first Chromium browser that starts, else in the default browser. Returns the browser to watch
/// (none for the default browser, or one that handed the window to a copy already running) and the profile used.
pub fn open_game(url: &str, data_root: &Path, fullscreen: bool, extra: &[String]) -> (Option<BrowserProcess>, Option<PathBuf>) {
    open_game_with(url, data_root, fullscreen, extra, &|_| {})
}

/// [`open_game`], calling `prepare` with each Chromium's profile before that browser starts on it (the window's saved
/// placement is cleared there, [`crate::window`]).
pub fn open_game_with(
    url: &str,
    data_root: &Path,
    fullscreen: bool,
    extra: &[String],
    prepare: &dyn Fn(&Path),
) -> (Option<BrowserProcess>, Option<PathBuf>) {
    let os = std::env::consts::OS;
    let home = paths::home_dir();
    let browsers = find_chromiums();
    for browser in &browsers {
        let profile = browser_profile_dir(browser, home.as_deref(), data_root);
        if let Err(e) = create_private_dir(&profile) {
            eprintln!("Couldn't create the browser profile {} for {}: {e}", profile.display(), browser.display());
            continue;
        }
        prepare(&profile);
        match start(browser, &chromium_args(os, url, &profile, fullscreen, extra)) {
            Ok(proc) => {
                println!("Opened in {}, on the profile {}", browser.display(), profile.display());
                return (proc, Some(profile));
            }
            Err(e) => eprintln!("Couldn't start {}: {e}", browser.display()),
        }
    }
    if browsers.is_empty() {
        println!("No Chrome, Edge, Brave or Chromium found: opening your default browser.");
    } else {
        println!("No Chrome, Edge, Brave or Chromium would open the game: opening your default browser.");
    }
    println!("Wheels, pedals and pads need one of those (WebHID); install one for force feedback.");
    let (name, args) = default_browser_command(os, url);
    if let Err(e) = start(Path::new(name), &args) {
        eprintln!("Couldn't open a browser ({e}). Open {url} yourself.");
    }
    (None, None)
}

/// The profile: this user's alone (the saves).
fn create_private_dir(p: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(p)
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_window_args() {
        let a = chromium_args("windows", "http://127.0.0.1:47826", Path::new("/d/browser"), true, &[
            "--enable-unsafe-webgpu".to_owned(),
            "--enable-features=Vulkan".to_owned(),
            "--disable-features=Foo,".to_owned(),
        ]);
        assert_eq!(&a[..4], ["--app=http://127.0.0.1:47826", "--user-data-dir=/d/browser", "--no-first-run", "--no-default-browser-check"]);
        assert_eq!(a[4], "--disable-features=Translate,CalculateNativeWinOcclusion,Foo");
        assert_eq!(a[5], "--enable-features=Vulkan");
        assert!(a.contains(&"--start-fullscreen".to_owned()) && a.contains(&"--force_high_performance_gpu".to_owned()));
        assert_eq!(a.last().map(String::as_str), Some("--enable-unsafe-webgpu"));
        let l = chromium_args("linux", "u", Path::new("/p"), false, &[]);
        assert!(!l.iter().any(|x| x == "--start-fullscreen" || x == "--force_high_performance_gpu"));
    }

    #[test]
    fn switches() {
        assert!(webgpu_args("windows", true).is_empty() && webgpu_args("linux", false).is_empty());
        assert_eq!(webgpu_args("linux", true).len(), 2);
        assert_eq!(uncapped_fps_args(true), ["--disable-gpu-vsync", "--disable-frame-rate-limit"]);
    }

    #[test]
    fn profiles() {
        let home = Path::new("/home/p");
        let data = Path::new("/data");
        assert_eq!(browser_profile_dir(Path::new("/opt/google/chrome/chrome"), Some(home), data), PathBuf::from("/data/browser"));
        assert_eq!(browser_profile_dir(Path::new("/snap/bin/chromium"), Some(home), data), PathBuf::from("/home/p/snap/chromium/common/LibreCorsa"));
        assert_eq!(
            browser_profile_dir(Path::new("/var/lib/flatpak/exports/bin/com.google.Chrome"), Some(home), data),
            PathBuf::from("/home/p/.var/app/com.google.Chrome/config/LibreCorsa")
        );
    }

    #[test]
    fn candidates_never_webkit() {
        let env = |k: &str| (k == "ProgramFiles").then(|| r"C:\Program Files".to_owned());
        for os in ["macos", "windows", "linux"] {
            let c = browser_candidates(os, &env, Some(Path::new("/home/p")));
            assert!(!c.is_empty());
            assert!(c.iter().all(|p| !p.to_string_lossy().to_lowercase().contains("webkit")));
        }
        assert!(!BROWSER_COMMANDS.iter().any(|c| c.contains("webkit") || c.contains("epiphany")));
    }
}
