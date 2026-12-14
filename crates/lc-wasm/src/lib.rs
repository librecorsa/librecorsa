//! WebAssembly bindings that run the sim inside the browser worker.
//!
//! Two bundles come from this crate (`scripts/build-wasm.sh`):
//! - `lc-sim-st`: single-threaded, SIMD128, stable toolchain.
//! - `lc-sim-mt`: SIMD128 plus `wasm-threads` (rayon on Web Workers over shared
//!   memory), nightly with `-Z build-std`. Call `initThreadPool(n)` once after init.
//!
//! Both must report the same determinism and ABI digests as the native build.

#![deny(clippy::disallowed_methods)]
#![deny(unsafe_code)]

use core::fmt::Write as _;

use wasm_bindgen::prelude::*;

#[cfg(all(target_arch = "wasm32", feature = "wasm-threads"))]
pub use wasm_bindgen_rayon::init_thread_pool;

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// SHA-256 (lowercase hex) of the 10,000-vector lc-math determinism golden.
#[wasm_bindgen]
#[must_use]
pub fn determinism_golden_hex() -> String {
    hex(&lc_math::determinism_golden_digest())
}

/// SHA-256 (lowercase hex) of the lc-sim ABI layout fingerprint text.
#[wasm_bindgen]
#[must_use]
pub fn abi_layout_fingerprint_hex() -> String {
    hex(&lc_sim::abi::layout_fingerprint_sha256())
}

/// Bytes the TS side must allocate for the shared sim buffer.
#[wasm_bindgen]
#[must_use]
pub fn abi_total_bytes() -> usize {
    lc_sim::abi::SAB_TOTAL_BYTES
}

/// Whether this bundle was built with the `wasm-threads` feature.
#[wasm_bindgen]
#[must_use]
pub fn wasm_has_threads() -> bool {
    cfg!(feature = "wasm-threads")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke() {
        assert_eq!(CRATE_NAME, "lc-wasm");
        assert_eq!(
            determinism_golden_hex(),
            "a1eacc89afb1ace92239996331d64b56c71f5c954a6c18f3e0afea1f20c26082"
        );
        assert_eq!(
            abi_layout_fingerprint_hex(),
            "5463375fb97ca9880bb57d64cf5bb63dfd2f05aa875bde29f539148e3a601f26"
        );
        assert_eq!(abi_total_bytes(), 23_808);
        assert_eq!(wasm_has_threads(), cfg!(feature = "wasm-threads"));
    }
}
