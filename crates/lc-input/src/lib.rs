//! Native input devices and force feedback.
//!
//! Skeleton crate (P0): filled in by later task cards.

#![forbid(unsafe_code)]

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-input");
    }
}
