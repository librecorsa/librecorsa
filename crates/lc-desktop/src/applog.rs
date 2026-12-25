//! What the launcher says, and where it goes.
//!
//! [`say!`] and [`say_err!`] print a line and, once [`start`] was called, add it with the time to the log of the whole
//! run: `launcher.log` in the config folder (the Go launcher's `applog.go`). Started from the Start menu, the Finder or a
//! file manager the launcher has no terminal, so that file is where to read what happened. It is kept small: past
//! [`MAX_LOG_BYTES`] it moves to `launcher.log.1` (one older log kept) and starts again. A panic's words go there too
//! ([`log_panics`]).
//!
//! On Windows the program is a window app (`windows_subsystem` in `main.rs`), so a double click opens no console with
//! it. It has none of its own to print on either: [`attach_console`] takes the one of the command prompt it was started
//! from. Where there is none nothing printed is seen, and [`show_error`] shows why LibreCorsa can't start in a window
//! instead. Go shows that window on macOS and Linux too; here it is in the log only.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// The launcher's log in the config folder (the Go launcher's name).
pub const LOG_FILE: &str = "launcher.log";
/// How large the log grows before it moves to `launcher.log.1`.
pub const MAX_LOG_BYTES: u64 = 1 << 20;

/// The run's log, once [`start`] was called.
static LOG: Mutex<Option<PathBuf>> = Mutex::new(None);
/// Whether what is printed goes anywhere (see [`attach_console`]).
static SEEN: AtomicBool = AtomicBool::new(true);

/// Prints a line, and adds it to the run's log.
#[macro_export]
macro_rules! say {
    ($($arg:tt)*) => { $crate::applog::say(&::std::format!($($arg)*)) };
}

/// Prints a line on the error output, and adds it to the run's log.
#[macro_export]
macro_rules! say_err {
    ($($arg:tt)*) => { $crate::applog::say_err(&::std::format!($($arg)*)) };
}

/// Windows: takes the console of the command prompt the launcher was started from, if there is one and what is printed
/// doesn't go somewhere already (a file, a pipe). Called first in `main`, before anything is printed. The prompt
/// doesn't wait for a window app, so what is said comes after its next line.
pub fn attach_console() {
    #[cfg(windows)]
    {
        use std::io::IsTerminal as _;
        let seen = crate::win32::output_is_taken() || io::stdout().is_terminal() || winsafe::AttachConsole(winsafe::PidParent::Parent).is_ok();
        SEEN.store(seen, Ordering::Relaxed);
    }
}

/// Prints a line, and nothing more. A terminal that has gone away is no reason to stop.
pub fn print(line: &str) {
    if SEEN.load(Ordering::Relaxed) {
        let _ = writeln!(io::stdout(), "{line}");
    }
}

/// Prints a line on the error output, and nothing more.
pub fn print_err(line: &str) {
    if SEEN.load(Ordering::Relaxed) {
        let _ = writeln!(io::stderr(), "{line}");
    }
}

/// What [`say!`] does.
pub fn say(line: &str) {
    print(line);
    log(line);
}

/// What [`say_err!`] does.
pub fn say_err(line: &str) {
    print_err(line);
    log(line);
}

/// Keeps the run's log at `path` from here on.
pub fn start(path: PathBuf) {
    *LOG.lock().unwrap_or_else(PoisonError::into_inner) = Some(path);
}

/// Adds `text` to the run's log, a line at a time. A log that can't be written is no reason to stop.
pub fn log(text: &str) {
    // Held while it writes: two threads' lines never mix, and only one of them moves a full log aside
    let path = LOG.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(path) = &*path {
        for line in text.lines() {
            let _ = append_log(path, line);
        }
    }
}

/// Puts what a panic says in the run's log, then hands it to what heard panics before.
pub fn log_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log(&info.to_string());
        before(info);
    }));
}

/// Shows why LibreCorsa can't start in an error window, and waits until the player closes it: only where nothing
/// printed is seen (Windows, not started from a command prompt).
pub fn show_error(message: &str) {
    if SEEN.load(Ordering::Relaxed) {
        return;
    }
    #[cfg(windows)]
    {
        use winsafe::co::MB;
        use winsafe::prelude::*;
        let _ = winsafe::HWND::NULL.MessageBox(message, "LibreCorsa", MB::OK | MB::ICONERROR | MB::SETFOREGROUND | MB::TOPMOST);
    }
    #[cfg(not(windows))]
    let _ = message;
}

/// `<cfg>/launcher.log`.
#[must_use]
pub fn log_path(cfg: &Path) -> PathBuf {
    cfg.join(LOG_FILE)
}

/// Adds a line to the log at `path`, with the time (UTC); past [`MAX_LOG_BYTES`] the log moves to `launcher.log.1`
/// first (one older log kept), as the Go launcher's does.
///
/// # Errors
/// When the log can't be written.
pub fn append_log(path: &Path, line: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        // The config folder, this user's alone when it is the log that makes it
        let mut make = fs::DirBuilder::new();
        make.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
        make.create(dir)?;
    }
    if fs::metadata(path).is_ok_and(|m| m.len() >= MAX_LOG_BYTES) {
        let mut old = path.as_os_str().to_owned();
        old.push(".1");
        let _ = fs::rename(path, PathBuf::from(old));
    }
    let mut opts = fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    // One write: a second LibreCorsa, handing its start over, adds its lines to the same file
    opts.open(path)?.write_all(format!("{} {line}\n", crate::server::http_date(secs)).as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-desktop-applog-{tag}-{}-{}", std::process::id(), crate::random_hex(4)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_log_rotates() {
        let dir = temp("rotates");
        let path = log_path(&dir);
        append_log(&path, "first").unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.ends_with(" first\n") && text.contains("GMT"), "{text}");
        fs::write(&path, vec![b'x'; usize::try_from(MAX_LOG_BYTES).unwrap()]).unwrap();
        append_log(&path, "second").unwrap();
        assert!(fs::read_to_string(&path).unwrap().ends_with(" second\n"));
        assert_eq!(fs::metadata(dir.join("launcher.log.1")).unwrap().len(), MAX_LOG_BYTES);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The one test that starts the run's log, which the whole test process shares: other tests' lines may be in it
    #[test]
    fn what_is_said_is_in_the_log_of_the_run() {
        let dir = temp("run").join("made with the log");
        let path = log_path(&dir);
        start(path.clone());
        say!("LibreCorsa {}\n  open: {}", "0.0.0", "somewhere");
        say_err!("Port {} is in use", 1);
        log("only in the log");
        print("applog's tests: printed only");
        let text = fs::read_to_string(&path).unwrap();
        for want in ["GMT LibreCorsa 0.0.0\n", "GMT   open: somewhere\n", "GMT Port 1 is in use\n", "GMT only in the log\n"] {
            assert!(text.contains(want), "no {want:?} in {text}");
        }
        assert!(!text.contains("printed only"), "{text}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!((mode(&dir), mode(&path)), (0o700, 0o600));
        }
        *LOG.lock().unwrap() = None;
        let _ = fs::remove_dir_all(dir.parent().unwrap());
    }
}
