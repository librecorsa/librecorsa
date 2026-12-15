//! Native input devices and force feedback.
//!
//! The pure modules (no `unsafe`, no OS calls) build and test on every platform:
//!
//! - [`protocol`]: the force-feedback bridge's rules, shared with `scripts/ffb-bridge/bridge-core.ts` and the desktop
//!   relay (`launcher/ffbrelay.go`), checked against `scripts/ffb-bridge/bridge-cases.json`.
//! - [`udp`]: the page's telemetry out to a local UDP port, rate-limited as the relays do.

#![deny(unsafe_code)]

pub mod devices;
pub mod protocol;
pub mod udp;

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-input");
    }
}
