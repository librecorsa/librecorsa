//! The system's folder dialog, for picking a data folder (`launcher/folderpicker*.go`), and opening a folder in the
//! system's file manager (`openFolder` in `launcher/appapi.go`).
//!
//! The dialog is the system's own: `osascript` on macOS, `zenity` or `kdialog` on Linux, whichever is there. The
//! prompt and the folder are arguments of their own, never part of a script or markup. On Windows Go shows the Common
//! Item Dialog through COM calls that need `unsafe`, in a copy of itself started for that alone; this launcher has no
//! `unsafe` and runs no script interpreter, so on Windows it reports no dialog and the game asks for the folder's path
//! instead.

use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use crate::paths;

/// How long the folder dialog waits for the player.
pub const PICK_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The dialog's title, as the Go launcher has it.
#[must_use]
pub fn folder_dialog_prompt() -> &'static str {
    const GO: &str = include_str!("../../../launcher/folderpicker.go");
    const ANCHOR: &str = "const folderDialogPrompt = \"";
    let rest = GO.find(ANCHOR).map_or("", |i| &GO[i + ANCHOR.len()..]);
    rest.find('"').map_or("", |e| &rest[..e])
}

/// Why no folder was picked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PickError {
    /// The system has no folder dialog the launcher can show (Windows; Linux without zenity or kdialog): the game then
    /// asks for the folder's path instead.
    NoDialog,
    /// The dialog failed: what it said, or how it ended.
    Failed(String),
}

impl std::fmt::Display for PickError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoDialog => f.write_str("no folder dialog here"),
            Self::Failed(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for PickError {}

/// The program that shows a folder dialog on `os` (`std::env::consts::OS` names), found with `look_path`, and its
/// arguments: `None` when there is none (always on Windows).
#[must_use]
pub fn folder_dialog_command(os: &str, start: &str, look_path: &dyn Fn(&str) -> Option<PathBuf>) -> Option<(PathBuf, Vec<String>)> {
    let prompt = folder_dialog_prompt();
    match os {
        "windows" => None,
        "macos" | "darwin" => {
            let mut args: Vec<String> = [
                "on run argv",
                // Its dialog in front of the game's window
                "activate",
                "try",
                "set here to POSIX file (item 2 of argv) as alias",
                "on error",
                "set here to path to home folder",
                "end try",
                "return POSIX path of (choose folder with prompt (item 1 of argv) default location here)",
                "end run",
            ]
            .iter()
            .flat_map(|line| ["-e".to_owned(), (*line).to_owned()])
            .collect();
            args.extend(["--".to_owned(), prompt.to_owned(), start.to_owned()]);
            Some((PathBuf::from("/usr/bin/osascript"), args))
        }
        _ => {
            if let Some(p) = look_path("zenity") {
                let mut args = vec!["--file-selection".to_owned(), "--directory".to_owned(), format!("--title={prompt}")];
                if !start.is_empty() {
                    args.push(format!("--filename={}/", start.strip_suffix('/').unwrap_or(start)));
                }
                return Some((p, args));
            }
            look_path("kdialog").map(|p| (p, vec!["--title".to_owned(), prompt.to_owned(), "--getexistingdirectory".to_owned(), start.to_owned()]))
        }
    }
}

/// Whether a dialog on `os` that exited with `exit_code` (-1 when a signal ended it) means the player cancelled it:
/// `osascript` exits 1 with error -128, and zenity and kdialog exit 1 alone; any other failure is an error.
#[must_use]
pub fn folder_dialog_cancelled(os: &str, exit_code: i32, stderr: &str) -> bool {
    if os == "macos" || os == "darwin" {
        return exit_code == 1 && stderr.contains("-128");
    }
    exit_code == 1
}

/// The first `name` in `PATH` that can be run.
fn look_path(name: &str) -> Option<PathBuf> {
    look_path_in(&std::env::var_os("PATH")?, name)
}

/// The first `name` in the folders of `path` (a `PATH` value) that can be run. A folder that isn't absolute (`.`, or
/// an empty entry) is skipped, as Go's `exec.LookPath` refuses it: a program in the working folder is never run.
#[must_use]
pub fn look_path_in(path: &std::ffi::OsStr, name: &str) -> Option<PathBuf> {
    std::env::split_paths(path).filter(|dir| dir.is_absolute()).map(|dir| dir.join(name)).find(|p| is_executable(p))
}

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

/// Whether [`pick_folder`] can show a dialog here.
#[must_use]
pub fn folder_dialog_available() -> bool {
    folder_dialog_command(std::env::consts::OS, "", &look_path).is_some()
}

/// Reads a child's pipe to its end on a thread of its own, so a full pipe never stalls the dialog.
fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(mut p) = pipe {
            let _ = p.read_to_end(&mut out);
        }
        out
    })
}

/// Waits for `child` up to `timeout`, then ends it: its status, and whether it was ended for taking too long.
fn wait_until(child: &mut Child, timeout: Duration) -> io::Result<(ExitStatus, bool)> {
    let until = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok((status, false));
        }
        if Instant::now() >= until {
            let _ = child.kill();
            return Ok((child.wait()?, true));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Shows the system's folder dialog, opening at `start`: the folder picked, or `""` when it was cancelled. It blocks
/// until the player answers or [`PICK_TIMEOUT`] passes, so call it from `spawn_blocking`.
///
/// # Errors
/// [`PickError::NoDialog`] when there is no dialog to show (always on Windows); [`PickError::Failed`] when it can't
/// start, fails, or is left open past [`PICK_TIMEOUT`].
pub fn pick_folder(start: &str) -> Result<String, PickError> {
    let os = std::env::consts::OS;
    let Some((program, args)) = folder_dialog_command(os, start, &look_path) else {
        return Err(PickError::NoDialog);
    };
    let mut child = Command::new(program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| PickError::Failed(e.to_string()))?;
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let waited = wait_until(&mut child, PICK_TIMEOUT);
    let out = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err.join().unwrap_or_default()).into_owned();
    let (status, timed_out) = waited.map_err(|e| PickError::Failed(e.to_string()))?;
    if !status.success() {
        if !timed_out && folder_dialog_cancelled(os, status.code().unwrap_or(-1), &stderr) {
            return Ok(String::new());
        }
        let msg = stderr.trim();
        return Err(PickError::Failed(if msg.is_empty() { status.to_string() } else { msg.to_owned() }));
    }
    let picked = out.trim_end_matches(['\r', '\n']);
    if picked.is_empty() {
        return Ok(String::new());
    }
    Ok(paths::clean(Path::new(picked)).to_string_lossy().into_owned())
}

/// The program that opens a folder in the file manager on `os` (`std::env::consts::OS` names), and its arguments:
/// `open` on macOS, `explorer.exe` in `%SystemRoot%` (else `C:\Windows`) on Windows, `xdg-open` elsewhere.
///
/// # Errors
/// When there is no `xdg-open` to open it with.
pub fn open_folder_command(
    os: &str,
    dir: &str,
    getenv: &dyn Fn(&str) -> Option<String>,
    look_path: &dyn Fn(&str) -> Option<PathBuf>,
) -> Result<(PathBuf, Vec<String>), String> {
    match os {
        "macos" | "darwin" => Ok((PathBuf::from("/usr/bin/open"), vec![dir.to_owned()])),
        "windows" => {
            let root = getenv("SystemRoot").filter(|r| !r.is_empty()).unwrap_or_else(|| r"C:\Windows".to_owned());
            // Joined with Windows' separator whatever the system asking, as Go's filepath.Join does on Windows
            let root = root.trim_end_matches(['\\', '/']);
            Ok((PathBuf::from(format!("{root}\\explorer.exe")), vec![dir.to_owned()]))
        }
        _ => look_path("xdg-open").map(|p| (p, vec![dir.to_owned()])).ok_or_else(|| format!("no xdg-open to open {dir} with")),
    }
}

/// Opens `dir` in the system's file manager. The folder is an argument of its own, never through a shell. Explorer
/// answers 1 even when it opened the folder, so only a failure to start counts; the program is waited for on a
/// thread of its own.
///
/// # Errors
/// When there is no program to open it with, or it can't start.
pub fn open_folder(dir: &str) -> io::Result<()> {
    let (program, args) =
        open_folder_command(std::env::consts::OS, dir, &|k| std::env::var(k).ok(), &look_path).map_err(io::Error::other)?;
    let mut child = Command::new(program).args(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_is_the_go_launchers() {
        assert_eq!(folder_dialog_prompt(), "Choose where LibreCorsa keeps its data");
    }

    /// The scripts, flags and messages typed here are the Go launcher's, word for word.
    #[test]
    fn texts_are_the_go_launchers() {
        let go = [
            include_str!("../../../launcher/folderpicker.go"),
            include_str!("../../../launcher/folderpicker_other.go"),
            include_str!("../../../launcher/appapi.go"),
        ]
        .concat();
        let mac = folder_dialog_command("macos", "/s", &|_| None).unwrap().1;
        let linux_like = |want: &'static str| move |n: &str| (n == want).then(|| PathBuf::from(n));
        let zenity = folder_dialog_command("linux", "/s", &linux_like("zenity")).unwrap().1;
        let kdialog = folder_dialog_command("linux", "/s", &linux_like("kdialog")).unwrap().1;
        let quoted = mac[..mac.len() - 2].iter().chain(&zenity[..2]).chain(&kdialog[..1]).chain(&kdialog[2..3]).map(|a| format!("\"{a}\""));
        for s in quoted.chain(["\"--title=\" + folderDialogPrompt".to_owned(), "\"--filename=\"".to_owned()]) {
            assert!(go.contains(&s), "{s}");
        }
        for s in ["no folder dialog here", "no xdg-open to open %s with", "/usr/bin/osascript", "/usr/bin/open", "explorer.exe", "C:\\Windows"] {
            assert!(go.contains(s), "{s}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn look_path_skips_relative_folders() {
        let sh = look_path_in(std::ffi::OsStr::new("/bin"), "sh").expect("the system's sh");
        assert_eq!(sh, PathBuf::from("/bin/sh"));
        // The same folder named from the working folder, as a relative entry, isn't looked in
        let depth = std::env::current_dir().unwrap().components().count() - 1;
        let relative = format!("{}bin", "../".repeat(depth));
        assert!(Path::new(&relative).join("sh").exists());
        assert_eq!(look_path_in(std::ffi::OsStr::new(&format!("{relative}::.")), "sh"), None);
    }

    #[test]
    fn cancelled() {
        assert!(folder_dialog_cancelled("linux", 1, ""));
        for code in [-1, 2, 5, 127, 255] {
            assert!(!folder_dialog_cancelled("linux", code, ""), "linux exit {code}");
        }
        assert!(folder_dialog_cancelled("macos", 1, "execution error: User canceled. (-128)"));
        assert!(!folder_dialog_cancelled("macos", 1, "execution error: some other failure"));
        assert!(!folder_dialog_cancelled("macos", -1, "(-128)"));
    }

    #[test]
    fn this_system_has_no_dialog_on_windows() {
        if cfg!(windows) {
            assert!(!folder_dialog_available());
            assert_eq!(pick_folder("C:\\"), Err(PickError::NoDialog));
        }
    }
}
