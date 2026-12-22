//! 10,000-vector determinism golden. The pinned digest must match on every target
//! (native and wasm32); a change means some function now returns different bits.

use std::fmt::Write as _;
use std::time::Instant;

const PINNED_DIGEST_HEX: &str = "a1eacc89afb1ace92239996331d64b56c71f5c954a6c18f3e0afea1f20c26082";

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

#[test]
fn determinism_golden_10k() {
    let t0 = Instant::now();
    let report = lc_math::determinism_golden_report();
    let elapsed = t0.elapsed();
    let digest = hex(&report.digest);
    println!(
        "determinism_golden: vectors={} values={} sha256={digest} max_sphere_residual_m={:e} misses={} elapsed_ms={:.1}",
        report.vectors,
        report.values,
        report.max_sphere_residual_m,
        report.sphere_misses,
        elapsed.as_secs_f64() * 1e3
    );
    assert_eq!(report.vectors, 10_000);
    assert_eq!(report.sphere_misses, 0);
    assert!(report.max_sphere_residual_m < 1e-12, "residual {:e}", report.max_sphere_residual_m);
    // Same process, second run: no hidden state.
    assert_eq!(lc_math::determinism_golden_digest(), report.digest);
    assert_eq!(digest, PINNED_DIGEST_HEX);
}
