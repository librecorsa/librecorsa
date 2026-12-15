//! Where things are, exactly as the Go launcher puts them (`launcher/folders.go`, `launcher/datafolder.go`,
//! `launcher/browser.go`), so a player moving to this launcher keeps their saves, mods and data folder:
//!
//! - the config folder `<config>/LibreCorsa` (`%LocalAppData%` on Windows, the per-user config folder elsewhere),
//!   holding `data-folder.json`, the saved choice of data folder;
//! - the data folder (`--data`, else that choice, else the config folder), holding `browser/` (the profile with the
//!   saves), `site/` and `toolchain/`;
//! - the player's folders `<Documents>/LibreCorsa/{mods,import}` (the redirected Documents folder on Windows,
//!   `XDG_DOCUMENTS_DIR` on Linux).

use std::fmt;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The folder in Documents and in the config folder.
pub const APP_FOLDER_NAME: &str = "LibreCorsa";
/// The saved choice of data folder, in the config folder.
pub const DATA_CHOICE_FILE: &str = "data-folder.json";
/// The data folder's parts.
pub const PART_BROWSER: &str = "browser";
pub const PART_SITE: &str = "site";
pub const PART_TOOLCHAIN: &str = "toolchain";

/// Removes the `-psn_…` argument older macOS versions add when an app is opened from the Finder (the first argument,
/// the program, is kept whatever it is).
#[must_use]
pub fn drop_finder_args(args: Vec<String>) -> Vec<String> {
    args.into_iter().enumerate().filter(|(i, a)| *i == 0 || !a.starts_with("-psn_")).map(|(_, a)| a).collect()
}

/// The user's home folder.
#[must_use]
pub fn home_dir() -> Option<PathBuf> {
    dirs::home_dir()
}

/// The folder the game's profile and the launcher's files go in: the local (not roaming) app data on Windows, since
/// the profile holds hundreds of MB of downloaded circuits and cars; the per-user config folder elsewhere.
#[must_use]
pub fn profile_root() -> PathBuf {
    let dir = if cfg!(windows) { dirs::cache_dir() } else { dirs::config_dir() };
    dir.unwrap_or_else(|| home_dir().unwrap_or_default().join(".config"))
}

/// `<profile root>/LibreCorsa`: the log, the update, the data choice, and the default data folder.
#[must_use]
pub fn config_dir() -> PathBuf {
    profile_root().join(APP_FOLDER_NAME)
}

/// The player's Documents folder: Windows' known folder (which may be redirected, to OneDrive or a network share),
/// `XDG_DOCUMENTS_DIR` on Linux, `~/Documents` on macOS and whenever those can't be read.
#[must_use]
pub fn documents_dir() -> PathBuf {
    let home = home_dir().unwrap_or_default();
    let known = if cfg!(windows) {
        dirs::document_dir()
    } else if cfg!(target_os = "linux") {
        linux_documents_dir(&home)
    } else {
        None
    };
    known.filter(|d| !d.as_os_str().is_empty()).unwrap_or_else(|| home.join("Documents"))
}

/// `XDG_DOCUMENTS_DIR` from `$XDG_CONFIG_HOME/user-dirs.dirs` (`~/.config` unless that is set to a full path).
fn linux_documents_dir(home: &Path) -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".config"));
    let file = std::fs::File::open(config.join("user-dirs.dirs")).ok()?;
    let mut text = String::new();
    for line in io::BufReader::new(io::Read::take(file, 64 << 10)).lines() {
        text.push_str(&line.ok()?);
        text.push('\n');
    }
    xdg_documents_dir(&text, home)
}

/// Reads `XDG_DOCUMENTS_DIR` from the text of `user-dirs.dirs`: `"$HOME/<path>"` or a full path. `"$HOME"` alone means
/// the folder is switched off. `None` when the file doesn't say.
#[must_use]
pub fn xdg_documents_dir(text: &str, home: &Path) -> Option<PathBuf> {
    for line in text.lines() {
        let Some(rest) = line.trim().strip_prefix("XDG_DOCUMENTS_DIR=") else {
            continue;
        };
        let value = unquote_shell(rest.trim())?;
        if value == "$HOME" || value == "$HOME/" {
            return None;
        }
        if let Some(sub) = value.strip_prefix("$HOME/") {
            if home.as_os_str().is_empty() {
                return None;
            }
            return Some(clean(&home.join(sub)));
        }
        if value.starts_with('/') {
            return Some(clean(Path::new(&value)));
        }
        return None;
    }
    None
}

/// Undoes the double quotes xdg-user-dirs writes a value in (a backslash escapes the next character).
fn unquote_shell(s: &str) -> Option<String> {
    let inner = s.strip_prefix('"')?.strip_suffix('"')?;
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.push(chars.next().unwrap_or('\\')),
            '"' => return None,
            c => out.push(c),
        }
    }
    Some(out)
}

/// A path with `.` and `..` worked out and doubled separators removed, without touching the disk (Go's
/// `filepath.Clean`).
#[must_use]
pub fn clean(p: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() && !out.has_root() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() { PathBuf::from(".") } else { out }
}

/// `p` made absolute against the working folder, then cleaned (Go's `filepath.Abs`).
///
/// # Errors
/// When the working folder can't be read.
pub fn absolute(p: &Path) -> io::Result<PathBuf> {
    Ok(clean(&std::path::absolute(p)?))
}

/// One of the player's folders: the option's, else in a clone the one beside the source (relative to the working
/// folder), else `<Documents>/LibreCorsa/<name>`.
///
/// # Errors
/// When a relative folder can't be made absolute.
pub fn player_folder(flag_value: &str, name: &str, in_clone: &Path, clone: bool) -> io::Result<PathBuf> {
    if !flag_value.is_empty() {
        absolute(Path::new(flag_value))
    } else if clone {
        absolute(in_clone)
    } else {
        Ok(documents_dir().join(APP_FOLDER_NAME).join(name))
    }
}

/// The folder holding the program's own files: the launcher's folder, or `Contents/Resources` when it runs from a
/// macOS app bundle's `Contents/MacOS`.
#[must_use]
pub fn program_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
    Some(resources_for(exe.parent()?))
}

/// Maps the launcher's folder to where its files are.
#[must_use]
pub fn resources_for(exe_dir: &Path) -> PathBuf {
    app_bundle_of(exe_dir).map_or_else(|| exe_dir.to_path_buf(), |b| b.join("Contents").join("Resources"))
}

/// The macOS app bundle (`…/LibreCorsa.app`) whose `Contents/MacOS` is `exe_dir`.
#[must_use]
pub fn app_bundle_of(exe_dir: &Path) -> Option<PathBuf> {
    if exe_dir.file_name()? != "MacOS" {
        return None;
    }
    let contents = exe_dir.parent()?;
    let bundle = contents.parent()?;
    let is_app = bundle.extension().is_some_and(|e| e.eq_ignore_ascii_case("app"));
    (contents.file_name()? == "Contents" && is_app).then(|| bundle.to_path_buf())
}

/// Whether `dir` holds a static export (an `index.html`).
#[must_use]
pub fn is_export(dir: &Path) -> bool {
    dir.join("index.html").is_file()
}

/// Whether `dir` is where `go run` builds its binary (a temporary folder).
#[must_use]
pub fn is_go_run_dir(dir: &Path) -> bool {
    dir.to_string_lossy().replace('\\', "/").contains("/go-build")
}

/// The game's static export: `--game`, else `game/` beside the launcher, else `../out` (a clone: `in_clone` true).
///
/// # Errors
/// When `--game` holds no `index.html`, or no export is found.
pub fn resolve_game_dir(flag_value: &str, exe_dir: Option<&Path>) -> Result<(PathBuf, bool), String> {
    if !flag_value.is_empty() {
        let dir = Path::new(flag_value);
        if !is_export(dir) {
            return Err(format!("--game {flag_value}: no index.html there (expected the game's static export, `out/` after npm run build)"));
        }
        return absolute(dir).map(|d| (d, false)).map_err(|e| e.to_string());
    }
    if let Some(exe) = exe_dir {
        let beside = exe.join("game");
        if is_export(&beside) {
            return Ok((beside, false));
        }
    }
    let clone = Path::new("..").join("out");
    if is_export(&clone) {
        return absolute(&clone).map(|d| (d, true)).map_err(|e| e.to_string());
    }
    Err("can't find the game: put its static export in game/ beside the launcher, or pass --game <dir>".to_owned())
}

/// The saved choice of data folder (`data-folder.json`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DataChoice {
    /// The data folder ("" the default)
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub dir: String,
    /// A change the player asked for, put in place at the next start
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<PendingData>,
    /// Why the last change didn't go through, for the game to show
    #[serde(default, rename = "lastError", skip_serializing_if = "String::is_empty")]
    pub last_error: String,
}

/// A change of data folder.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingData {
    pub dir: String,
    /// Take the data along; else start on what the folder holds
    #[serde(rename = "move")]
    pub take_along: bool,
}

/// `<cfg>/data-folder.json`.
#[must_use]
pub fn data_choice_path(cfg: &Path) -> PathBuf {
    cfg.join(DATA_CHOICE_FILE)
}

/// Reads the saved choice in `cfg`: the default when there is no file.
///
/// # Errors
/// A file that can't be read, isn't the choice's JSON, or names a folder without its full path.
pub fn read_data_choice(cfg: &Path) -> Result<DataChoice, String> {
    let path = data_choice_path(cfg);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(DataChoice::default()),
        Err(e) => return Err(e.to_string()),
    };
    let c: DataChoice = serde_json::from_slice(&bytes).map_err(|e| format!("{} can't be read: {e}", path.display()))?;
    let relative = |d: &str| !Path::new(d).is_absolute();
    if (!c.dir.is_empty() && relative(&c.dir)) || c.pending.as_ref().is_some_and(|p| relative(&p.dir)) {
        return Err(format!("{} names a folder without its full path", path.display()));
    }
    Ok(c)
}

/// Where the data folder in use came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DataSource {
    Default,
    Saved,
    Flag,
}

/// Why no data folder could be picked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataError {
    /// The saved folder isn't there (its drive unplugged, or deleted)
    Missing(PathBuf),
    /// `--data` given empty, or not made absolute
    Bad(String),
}

impl fmt::Display for DataError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing(_) => f.write_str("the data folder isn't there"),
            Self::Bad(m) => f.write_str(m),
        }
    }
}

/// Picks the data folder: `--data` when given, else the saved choice, else `default_root`. A saved folder that isn't
/// there is an error, never a quiet fall back to the default: an empty profile would look like lost saves.
///
/// # Errors
/// [`DataError::Missing`] for a saved folder that isn't there; [`DataError::Bad`] for an empty `--data`.
pub fn resolve_data_root(flag_value: &str, given: bool, choice: &DataChoice, default_root: &Path) -> Result<(PathBuf, DataSource), DataError> {
    if given {
        if flag_value.trim().is_empty() {
            return Err(DataError::Bad("--data needs a folder".to_owned()));
        }
        return absolute(Path::new(flag_value)).map(|d| (d, DataSource::Flag)).map_err(|e| DataError::Bad(e.to_string()));
    }
    if !choice.dir.is_empty() {
        let dir = clean(Path::new(&choice.dir));
        if !dir.is_dir() {
            return Err(DataError::Missing(dir));
        }
        return Ok((dir, DataSource::Saved));
    }
    Ok((default_root.to_path_buf(), DataSource::Default))
}

/// What the player is told when the saved data folder isn't there.
#[must_use]
pub fn missing_data_message(dir: &Path, cfg: &Path) -> String {
    format!(
        "LibreCorsa keeps its data in {}, which isn't there. Is its drive connected?\n\nConnect it and start LibreCorsa again. To use the default folder instead, delete {}, or start LibreCorsa with --data <folder>.",
        dir.display(),
        data_choice_path(cfg).display()
    )
}

/// The converter folder to run from (`writableConverter`): `dir`, unless it is inside the macOS app the launcher runs
/// from, whose files can't change (the converter writes beside itself): then a copy of it in the config folder, kept
/// until the converter or the launcher changes.
#[must_use]
pub fn writable_converter(dir: &Path, version: &str) -> PathBuf {
    let Some(bundle) = program_dir().as_deref().and_then(app_bundle_of) else { return dir.to_path_buf() };
    if !crate::datafolder::is_within(dir, &bundle) {
        return dir.to_path_buf();
    }
    let copy = config_dir().join("converter");
    match mirror_converter(dir, &copy, version) {
        Ok(()) => copy,
        Err(e) => {
            eprintln!("Couldn't copy the converter out of the app ({e}): converting may not work");
            dir.to_path_buf()
        }
    }
}

/// Copies the converter in `src` to `dst` unless `dst` already holds this one (a stamp of `converter.json` and the
/// launcher's version): its folders and regular files only (`mirrorConverter`).
///
/// # Errors
/// When `src` has no `converter.json` or the copy fails.
pub fn mirror_converter(src: &Path, dst: &Path, version: &str) -> io::Result<()> {
    use sha2::{Digest, Sha256};
    let manifest = std::fs::read(src.join("converter.json"))?;
    let mut h = Sha256::new();
    h.update(version.as_bytes());
    h.update([0u8]);
    h.update(&manifest);
    let stamp: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let stamp_file = dst.join(".librecorsa-stamp");
    if std::fs::read_to_string(&stamp_file).is_ok_and(|b| b.trim() == stamp) {
        return Ok(());
    }
    match std::fs::remove_dir_all(dst) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    copy_tree(src, dst)?;
    std::fs::write(stamp_file, format!("{stamp}\n"))
}

/// Copies a folder's folders and regular files (links and anything else are left behind) to `dst`, which must not
/// exist, keeping each file's executable bit (`copyTree`).
///
/// # Errors
/// When a folder can't be read or a file can't be written.
pub fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    let meta = std::fs::symlink_metadata(src)?;
    if meta.is_dir() {
        std::fs::create_dir_all(dst)?;
        let mut entries: Vec<_> = std::fs::read_dir(src)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for e in entries {
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
    } else if meta.is_file() {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            opts.mode(if meta.permissions().mode() & 0o111 != 0 { 0o755 } else { 0o644 });
        }
        let mut out = opts.open(dst)?;
        io::copy(&mut std::fs::File::open(src)?, &mut out)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finder_args_go() {
        let args = vec!["app".to_owned(), "-psn_0_12345".to_owned(), "--port=1".to_owned()];
        assert_eq!(drop_finder_args(args), ["app", "--port=1"]);
        assert_eq!(drop_finder_args(vec!["-psn_x".to_owned()]), ["-psn_x"]);
    }

    #[test]
    fn xdg_documents() {
        let home = Path::new("/home/p");
        assert_eq!(xdg_documents_dir("# c\nXDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n", home), Some(PathBuf::from("/home/p/Dokumente")));
        assert_eq!(xdg_documents_dir("XDG_DOCUMENTS_DIR=\"/data/docs/\"", home), Some(PathBuf::from("/data/docs")));
        assert_eq!(xdg_documents_dir("XDG_DOCUMENTS_DIR=\"$HOME/My\\ Docs\"", home), Some(PathBuf::from("/home/p/My Docs")));
        assert_eq!(xdg_documents_dir("XDG_DOCUMENTS_DIR=\"$HOME\"", home), None);
        assert_eq!(xdg_documents_dir("XDG_DOCUMENTS_DIR=$HOME/x", home), None);
        assert_eq!(xdg_documents_dir("XDG_DOCUMENTS_DIR=\"rel\"", home), None);
        assert_eq!(xdg_documents_dir("XDG_MUSIC_DIR=\"$HOME/M\"", home), None);
    }

    #[test]
    fn bundle_resources() {
        assert_eq!(resources_for(Path::new("/A/LibreCorsa.app/Contents/MacOS")), PathBuf::from("/A/LibreCorsa.app/Contents/Resources"));
        assert_eq!(resources_for(Path::new("/opt/lc")), PathBuf::from("/opt/lc"));
        assert_eq!(app_bundle_of(Path::new("/A/x/Contents/MacOS")), None);
    }

    #[test]
    fn data_choice_file() {
        let dir = std::env::temp_dir().join(format!("lc-desktop-choice-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(read_data_choice(&dir).unwrap(), DataChoice::default());
        let saved = dir.join("saved");
        std::fs::create_dir_all(&saved).unwrap();
        let json = format!("{{\"dir\":{:?},\"pending\":{{\"dir\":{:?},\"move\":true}}}}", saved.display().to_string(), saved.display().to_string());
        std::fs::write(data_choice_path(&dir), json).unwrap();
        let c = read_data_choice(&dir).unwrap();
        assert!(c.pending.as_ref().is_some_and(|p| p.take_along));
        assert_eq!(resolve_data_root("", false, &c, &dir).unwrap(), (saved.clone(), DataSource::Saved));
        assert_eq!(resolve_data_root("", false, &DataChoice::default(), &dir).unwrap(), (dir.clone(), DataSource::Default));
        assert!(matches!(resolve_data_root(" ", true, &c, &dir), Err(DataError::Bad(_))));
        let gone = DataChoice { dir: dir.join("gone").display().to_string(), ..DataChoice::default() };
        assert!(matches!(resolve_data_root("", false, &gone, &dir), Err(DataError::Missing(_))));
        std::fs::write(data_choice_path(&dir), "{\"dir\":\"relative\"}").unwrap();
        assert!(read_data_choice(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn go_names() {
        assert!(config_dir().ends_with(APP_FOLDER_NAME));
        assert_eq!(DATA_CHOICE_FILE, "data-folder.json");
        assert_eq!(clean(Path::new("/a/./b/../c//d")), PathBuf::from("/a/c/d"));
    }

    #[test]
    fn the_converter_is_copied_once_per_version() {
        let root = std::env::temp_dir().join(format!("lc-paths-conv-{}", std::process::id()));
        let (src, dst) = (root.join("src"), root.join("dst"));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(src.join("lib")).unwrap();
        std::fs::write(src.join("converter.json"), "{}").unwrap();
        std::fs::write(src.join("lib/a.py"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", src.join("link")).unwrap();
        mirror_converter(&src, &dst, "1.0.0").unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("lib/a.py")).unwrap(), "x");
        assert!(std::fs::symlink_metadata(dst.join("link")).is_err(), "links are left behind");
        // The same converter and version: not copied again
        std::fs::write(dst.join("lib/a.py"), "changed").unwrap();
        mirror_converter(&src, &dst, "1.0.0").unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("lib/a.py")).unwrap(), "changed");
        // Another version: copied afresh
        mirror_converter(&src, &dst, "1.0.1").unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("lib/a.py")).unwrap(), "x");
        let _ = std::fs::remove_dir_all(&root);
    }
}
