//! LibreCorsa's desktop launcher with the native physics sidecar.
//!
//! It serves the game's static export on `http://127.0.0.1:47826` (cross-origin isolated, so the page's workers
//! share memory), runs each page's simulation natively on `ws://127.0.0.1:47826/sim` (all cars at 2 kHz, on a Rayon
//! pool of its own), drives the wheel natively, keeps the legacy force feedback relay on `ws://127.0.0.1:18500`, and
//! opens the game in a Chromium app window. Paths and options are the Go launcher's (`launcher/`), so a player keeps
//! their saves and folders.

#![deny(unsafe_code)]
// What is printed is also in the run's log: `say!` and `say_err!` (applog.rs)
#![deny(clippy::print_stdout, clippy::print_stderr)]

// First, for its macros
#[macro_use]
pub mod applog;

pub mod api;
pub mod apiproxy;
pub mod archives;
pub mod browser;
pub mod cli;
pub mod datafolder;
pub mod ffb_relay;
pub mod ffbprefs;
pub mod folderpicker;
pub mod guard;
pub mod imports;
pub mod instance;
pub mod jobs;
pub mod lifetime;
pub mod links;
pub mod mirror;
pub mod mods;
pub mod motec;
pub mod net;
pub mod offline;
pub mod paths;
pub mod presence;
pub mod register;
pub mod server;
pub mod session;
pub mod sidecar;
pub mod steam;
pub mod steamvdf;
pub mod telemetry;
pub mod toolchain;
pub mod update;
pub mod userfolders;
pub mod wheel;
pub mod wheelwatch;
#[cfg(windows)]
mod win32;
pub mod window;

/// The crate's name.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");
/// The launcher's version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The version a release says it is: the one its build was stamped with (`LIBRECORSA_VERSION` at compile time, as the
/// Go launcher's `-X main.version`), else `dev`, which never updates itself.
pub const RELEASE_VERSION: &str = match option_env!("LIBRECORSA_VERSION") {
    Some(v) => v,
    None => "dev",
};

/// `bytes` random bytes from the system's source, in lowercase hex (tokens, codes, temporary names).
///
/// # Panics
/// When the system has no random source, which no system a release is built for lacks.
#[must_use]
pub fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).expect("the system's random source");
    let mut s = String::with_capacity(bytes * 2);
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

/// A text built into the launcher, with the line ends a text file has on this system: Windows' own there, a bare LF
/// anywhere else. The source it was built from may have been checked out with either.
#[must_use]
pub(crate) fn system_text(text: &str) -> String {
    with_line_ends(text, cfg!(windows))
}

fn with_line_ends(text: &str, crlf: bool) -> String {
    let lf = text.replace("\r\n", "\n");
    if crlf { lf.replace('\n', "\r\n") } else { lf }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_built_in_text_has_one_kind_of_line_end() {
        for checked_out in ["a\n\nb\n", "a\r\n\r\nb\r\n"] {
            assert_eq!(super::with_line_ends(checked_out, true), "a\r\n\r\nb\r\n");
            assert_eq!(super::with_line_ends(checked_out, false), "a\n\nb\n");
        }
    }

    #[test]
    fn crate_name() {
        assert_eq!(super::CRATE_NAME, "lc-desktop");
    }

    #[test]
    fn random_hex() {
        let (a, b) = (super::random_hex(32), super::random_hex(32));
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(a, b);
    }
}
