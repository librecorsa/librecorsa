//! Track geometry, surface and sector state for the physics kernel.
//!
//! Skeleton crate (P0): filled in by later task cards.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-track");
    }
}
