//! Physics oracle: reads `.lcv3` reference traces, checks the locked fixture
//! manifest and diffs a run against a reference by causal stage.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

pub mod diff;
pub mod lcv3;
pub mod manifest;

pub use diff::{ChannelDiff, DiffError, DiffReport, Divergence, Stage, Tolerance, diff_traces, stage_of};
pub use lcv3::{Lcv3Error, Lcv3Header, Lcv3Trace};
pub use manifest::{ManifestError, ManifestReport, ScenarioCheck, verify_manifest};

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-oracle");
    }
}
