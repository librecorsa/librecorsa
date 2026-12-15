//! LibreCorsa's desktop launcher with the native physics sidecar.
//!
//! It serves the game's static export on `http://127.0.0.1:47826` (cross-origin isolated, so the page's workers
//! share memory), runs each page's simulation natively on `ws://127.0.0.1:47826/sim` (all cars at 2 kHz, on a Rayon
//! pool of its own), drives the wheel natively, keeps the legacy force feedback relay on `ws://127.0.0.1:18500`, and
//! opens the game in a Chromium app window. Paths and options are the Go launcher's (`launcher/`), so a player keeps
//! their saves and folders.

#![deny(unsafe_code)]

pub mod browser;
pub mod cli;
pub mod ffb_relay;
pub mod paths;
pub mod server;
pub mod sidecar;
pub mod wheel;

/// The crate's name.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");
/// The launcher's version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    #[test]
    fn crate_name() {
        assert_eq!(super::CRATE_NAME, "lc-desktop");
    }
}
