//! The `librecorsa://` scheme registered with the system, for this user, by the app itself each time it starts (a
//! release is a folder unpacked anywhere, with no installer): written only where it differs, and only by a release
//! (a build stamped with its version, not `dev`, and not run from a clone).
//!
//! - **Windows:** `HKEY_CURRENT_USER\Software\Classes\librecorsa`, opening `"<exe>" -- "%1"` ([`windows_entries`]).
//! - **Linux:** the app menu's entry `org.librecorsa.LibreCorsa.desktop` in `$XDG_DATA_HOME/applications` (as the Go
//!   launcher wrote it, with `MimeType=x-scheme-handler/librecorsa;` and `Exec="<exe>" -- %u`), and that entry made
//!   the scheme's default in `$XDG_CONFIG_HOME/mimeapps.list` ([`desktop_entry`], [`mimeapps_with_default`]).
//! - **macOS:** nothing here. The system takes a scheme from the app bundle's `Info.plist` (`CFBundleURLTypes`) and
//!   hands the link to the running app as an Apple Event, which only an app running the system's event loop on its
//!   main thread receives. The launcher has no such loop yet, so it registers nothing on macOS (docs/apps.md).
//!
//! `--` comes before the link in every command, so nothing in a link can be read as an option ([`crate::cli`]).
//! No file type is registered: LibreCorsa has none of its own ([`crate::links::OWN_FILE_TYPES`]).

use std::path::{Path, PathBuf};

/// The app menu entry's file name (the Go launcher's).
pub const DESKTOP_ENTRY_NAME: &str = "org.librecorsa.LibreCorsa.desktop";
/// The scheme's MIME type on Linux.
pub const SCHEME_MIME: &str = "x-scheme-handler/librecorsa";
/// The registry key, under `HKEY_CURRENT_USER`.
pub const WINDOWS_KEY: &str = r"Software\Classes\librecorsa";

/// One registry value: its key under `HKEY_CURRENT_USER`, its name (`None`: the key's default), and its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValue {
    pub key: String,
    pub name: Option<&'static str>,
    pub data: String,
}

/// The registry values that make `exe` open `librecorsa://` links; `None` for a path a command line can't hold.
#[must_use]
pub fn windows_entries(exe: &str) -> Option<Vec<RegValue>> {
    if exe.is_empty() || exe.contains(['"', '\n', '\r', '\0']) {
        return None;
    }
    let v = |key: String, name: Option<&'static str>, data: String| RegValue { key, name, data };
    Some(vec![
        v(WINDOWS_KEY.to_owned(), None, "URL:LibreCorsa".to_owned()),
        v(WINDOWS_KEY.to_owned(), Some("URL Protocol"), String::new()),
        v(format!(r"{WINDOWS_KEY}\DefaultIcon"), None, format!("\"{exe}\",0")),
        v(format!(r"{WINDOWS_KEY}\shell\open\command"), None, format!("\"{exe}\" -- \"%1\"")),
    ])
}

/// The app menu's entry for `exe`, opening `librecorsa://` links, with `icon` when there is one; `None` when the
/// path holds a character a `.desktop` line can't (as the Go launcher's `desktopEntry`).
#[must_use]
pub fn desktop_entry(exe: &Path, icon: Option<&Path>) -> Option<String> {
    let bad = |p: &Path| p.to_str().is_none_or(|s| s.is_empty() || s.contains(['"', '`', '$', '\\', '%', '\n', '\r']));
    if bad(exe) || icon.is_some_and(bad) {
        return None;
    }
    let exe = exe.to_str()?;
    let mut out = String::from("[Desktop Entry]\nType=Application\nName=LibreCorsa\nGenericName=Racing simulator\nComment=Open-source racing simulator\n");
    out.push_str(&format!("Exec=\"{exe}\" -- %u\nTryExec={exe}\n"));
    if let Some(i) = icon.and_then(Path::to_str) {
        out.push_str(&format!("Icon={i}\n"));
    }
    out.push_str(&format!("Terminal=false\nCategories=Game;Simulation;\nKeywords=racing;sim;motorsport;\nMimeType={SCHEME_MIME};\n"));
    Some(out)
}

/// `existing` (a `mimeapps.list`, maybe empty) with the scheme's default set to LibreCorsa's entry; every other
/// line and group kept as it was.
#[must_use]
pub fn mimeapps_with_default(existing: &str) -> String {
    let line = format!("{SCHEME_MIME}={DESKTOP_ENTRY_NAME}");
    let mut out: Vec<String> = Vec::new();
    let (mut in_defaults, mut placed, mut saw_defaults) = (false, false, false);
    for l in existing.lines() {
        let t = l.trim();
        if t.starts_with('[') {
            if in_defaults && !placed {
                out.push(line.clone());
                placed = true;
            }
            in_defaults = t == "[Default Applications]";
            saw_defaults |= in_defaults;
        } else if in_defaults && t.split_once('=').is_some_and(|(k, _)| k.trim() == SCHEME_MIME) {
            if !placed {
                out.push(line.clone());
                placed = true;
            }
            continue;
        }
        out.push(l.to_owned());
    }
    if in_defaults && !placed {
        out.push(line.clone());
        placed = true;
    }
    if !saw_defaults || !placed {
        if out.last().is_some_and(|l| !l.trim().is_empty()) {
            out.push(String::new());
        }
        out.push("[Default Applications]".to_owned());
        out.push(line);
    }
    let mut s = out.join("\n");
    s.push('\n');
    s
}

/// Where the Linux files go: `$XDG_DATA_HOME` and `$XDG_CONFIG_HOME` when absolute, else under `home`.
#[must_use]
pub fn linux_dirs(home: &Path, getenv: &dyn Fn(&str) -> Option<String>) -> (PathBuf, PathBuf) {
    let xdg = |k: &str, dflt: &[&str]| -> PathBuf {
        getenv(k).map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| dflt.iter().fold(home.to_path_buf(), |p, s| p.join(s)))
    };
    (xdg("XDG_DATA_HOME", &[".local", "share"]), xdg("XDG_CONFIG_HOME", &[".config"]))
}

/// Writes the Linux menu entry and the scheme's default for `exe` under `data` and `config`, where they differ.
/// Returns what was written, for the log.
///
/// # Errors
/// When a file can't be written.
pub fn register_linux(exe: &Path, data: &Path, config: &Path) -> std::io::Result<Vec<PathBuf>> {
    let icon = exe.parent().map(|d| d.join("librecorsa.png")).filter(|p| p.is_file());
    let Some(entry) = desktop_entry(exe, icon.as_deref()) else { return Ok(Vec::new()) };
    let mut written = Vec::new();
    let file = data.join("applications").join(DESKTOP_ENTRY_NAME);
    if std::fs::read_to_string(&file).ok().as_deref() != Some(entry.as_str()) {
        std::fs::create_dir_all(data.join("applications"))?;
        write_public(&file, entry.as_bytes())?;
        written.push(file);
    }
    let list = config.join("mimeapps.list");
    let before = std::fs::read_to_string(&list).unwrap_or_default();
    let after = mimeapps_with_default(&before);
    if after != before {
        std::fs::create_dir_all(config)?;
        write_public(&list, after.as_bytes())?;
        written.push(list);
    }
    Ok(written)
}

/// Writes a file the desktop reads (0644), whole: a new file beside it, renamed over it.
fn write_public(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp", crate::random_hex(6)));
    let done = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// Registers the scheme for the launcher at `exe` on this system, for this user, where it isn't already; nothing from
/// a developer's build (`release` false: a `dev` build, or one run from a clone) or on macOS. Says what it did, or why
/// it couldn't, through `log`.
pub fn register_scheme(exe: &Path, release: bool, log: &dyn Fn(&str)) {
    if !release || exe.as_os_str().is_empty() {
        return;
    }
    os::register(exe, log);
}

#[cfg(windows)]
mod os {
    use std::path::Path;

    use winsafe::{self as w, co};

    pub fn register(exe: &Path, log: &dyn Fn(&str)) {
        let Some(entries) = exe.to_str().and_then(super::windows_entries) else { return };
        let mut changed = false;
        for e in entries {
            let now = w::HKEY::CURRENT_USER.RegGetValue(Some(&e.key), e.name, co::RRF::RT_REG_SZ);
            if matches!(&now, Ok(w::RegistryValue::Sz(s)) if *s == e.data) {
                continue;
            }
            if let Err(err) = w::HKEY::CURRENT_USER.RegSetKeyValue(Some(&e.key), e.name, w::RegistryValue::Sz(e.data.clone())) {
                log(&format!("Couldn't register librecorsa:// links ({err})"));
                return;
            }
            changed = true;
        }
        if changed {
            log(&format!("{}:// links now open this LibreCorsa ({})", crate::links::SCHEME, exe.display()));
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod os {
    use std::path::Path;

    pub fn register(exe: &Path, log: &dyn Fn(&str)) {
        let Some(home) = dirs::home_dir() else { return };
        let (data, config) = super::linux_dirs(&home, &|k| std::env::var(k).ok());
        match super::register_linux(exe, &data, &config) {
            Ok(w) if !w.is_empty() => log(&format!("Added LibreCorsa to the app menu, opening {}:// links ({})", crate::links::SCHEME, w[0].display())),
            Ok(_) => {}
            Err(e) => log(&format!("Couldn't add LibreCorsa to the app menu: {e}")),
        }
    }
}

#[cfg(not(any(windows, all(unix, not(target_os = "macos")))))]
mod os {
    use std::path::Path;

    /// macOS: the bundle's Info.plist registers a scheme, and links come as Apple Events (see the module's notes).
    pub fn register(_exe: &Path, _log: &dyn Fn(&str)) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_runs_the_link_after_double_dash() {
        let e = windows_entries(r"C:\Games\LibreCorsa\librecorsa.exe").unwrap();
        assert_eq!(e.len(), 4);
        assert_eq!((e[0].key.as_str(), e[0].name, e[0].data.as_str()), (r"Software\Classes\librecorsa", None, "URL:LibreCorsa"));
        assert_eq!((e[1].name, e[1].data.as_str()), (Some("URL Protocol"), ""));
        assert_eq!(e[3].key, r"Software\Classes\librecorsa\shell\open\command");
        assert_eq!(e[3].data, r#""C:\Games\LibreCorsa\librecorsa.exe" -- "%1""#);
        assert!(e.iter().all(|v| v.key.starts_with(r"Software\Classes\librecorsa")));
        for bad in ["", "C:\\a\"b.exe", "C:\\a\nb.exe"] {
            assert_eq!(windows_entries(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_linux_entry_opens_links_after_double_dash() {
        let e = desktop_entry(Path::new("/opt/Libre Corsa/librecorsa"), Some(Path::new("/opt/Libre Corsa/librecorsa.png"))).unwrap();
        assert!(e.starts_with("[Desktop Entry]\nType=Application\nName=LibreCorsa\n"), "{e}");
        assert!(e.contains("\nExec=\"/opt/Libre Corsa/librecorsa\" -- %u\n"), "{e}");
        assert!(e.contains("\nIcon=/opt/Libre Corsa/librecorsa.png\n"));
        assert!(e.contains("\nMimeType=x-scheme-handler/librecorsa;\n"));
        assert!(!desktop_entry(Path::new("/opt/lc/librecorsa"), None).unwrap().contains("Icon="));
        for bad in ["/opt/a\"b/librecorsa", "/opt/$HOME/librecorsa", "/opt/a`b`/librecorsa", "/opt/50%/librecorsa", "/opt/a\\b/librecorsa", "/opt/a\nb/librecorsa", ""] {
            assert_eq!(desktop_entry(Path::new(bad), None), None, "{bad:?}");
        }
    }

    #[test]
    fn mimeapps_keeps_every_other_line() {
        let want = "x-scheme-handler/librecorsa=org.librecorsa.LibreCorsa.desktop";
        assert_eq!(mimeapps_with_default(""), format!("[Default Applications]\n{want}\n"));
        let before = "[Added Associations]\ntext/plain=gedit.desktop;\n\n[Default Applications]\nx-scheme-handler/https=firefox.desktop\nx-scheme-handler/librecorsa=other.desktop\n";
        let after = mimeapps_with_default(before);
        assert_eq!(after, format!("[Added Associations]\ntext/plain=gedit.desktop;\n\n[Default Applications]\nx-scheme-handler/https=firefox.desktop\n{want}\n"));
        // Done already: nothing changes
        assert_eq!(mimeapps_with_default(&after), after);
        // A group after the defaults
        let before = "[Default Applications]\na/b=c.desktop\n[Removed Associations]\nx/y=z.desktop\n";
        assert_eq!(mimeapps_with_default(before), format!("[Default Applications]\na/b=c.desktop\n{want}\n[Removed Associations]\nx/y=z.desktop\n"));
        // No defaults group
        assert_eq!(mimeapps_with_default("[Added Associations]\na/b=c.desktop\n"), format!("[Added Associations]\na/b=c.desktop\n\n[Default Applications]\n{want}\n"));
    }

    #[test]
    fn linux_files_go_in_the_users_folders_once() {
        let home = std::env::temp_dir().join(format!("lc-desktop-register-{}-{}", std::process::id(), crate::random_hex(4)));
        let env = |k: &str| (k == "XDG_CONFIG_HOME").then(|| "relative/ignored".to_owned());
        let (data, config) = linux_dirs(&home, &env);
        assert_eq!((data.clone(), config.clone()), (home.join(".local/share"), home.join(".config")));
        let bin = home.join("LibreCorsa");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("librecorsa.png"), b"png").unwrap();
        let exe = bin.join("librecorsa");
        let w = register_linux(&exe, &data, &config).unwrap();
        assert_eq!(w, [data.join("applications").join(DESKTOP_ENTRY_NAME), config.join("mimeapps.list")]);
        let entry = std::fs::read_to_string(&w[0]).unwrap();
        assert!(entry.contains(&format!("Icon={}", bin.join("librecorsa.png").display())));
        // Started again: nothing to write
        assert!(register_linux(&exe, &data, &config).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }
}
