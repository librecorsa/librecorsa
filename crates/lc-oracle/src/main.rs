//! `lc-oracle` CLI.
//!
//! ```text
//! lc-oracle verify-manifest <manifest.json>
//! lc-oracle diff <expected.lcv3> <actual.lcv3> [--rel-tol 1e-5] [--abs-tol 1e-6]
//! ```
//!
//! Exit 0 when every check passes, 1 when a check fails, 2 on a usage or
//! input error.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

use std::process::ExitCode;

use lc_oracle::{Lcv3Trace, Stage, Tolerance, diff_traces, verify_manifest};

const USAGE: &str = "usage:
  lc-oracle verify-manifest <manifest.json>
  lc-oracle diff <expected.lcv3> <actual.lcv3> [--rel-tol 1e-5] [--abs-tol 1e-6]";

fn usage(msg: &str) -> ExitCode {
    eprintln!("lc-oracle: {msg}\n{USAGE}");
    ExitCode::from(2)
}

fn verify(path: &str) -> ExitCode {
    let report = match verify_manifest(path) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    let mut ok = 0;
    for s in &report.scenarios {
        if s.ok() {
            ok += 1;
            let (f, c, n) = s.shape.unwrap_or_default();
            println!("ok   {} bytes={} sha256={} frames={f} cars={c} channels={n}", s.file, s.actual_bytes, s.actual_sha256);
        } else {
            println!("FAIL {}: {}", s.file, s.problems.join("; "));
        }
    }
    let n = report.scenarios.len();
    let pass = report.all_ok();
    println!("verify-manifest: {ok}/{n} scenarios ok -> {}", if pass { "PASS" } else { "FAIL" });
    if pass { ExitCode::SUCCESS } else { ExitCode::from(1) }
}

fn diff(args: &[String]) -> ExitCode {
    let mut paths = Vec::new();
    let mut tol = Tolerance::default();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let slot = match a.as_str() {
            "--rel-tol" => &mut tol.rel,
            "--abs-tol" => &mut tol.abs,
            s if s.starts_with("--") => return usage(&format!("unknown option {s}")),
            _ => {
                paths.push(a.as_str());
                continue;
            }
        };
        match it.next().map(|v| v.parse::<f64>()) {
            Some(Ok(v)) if v.is_finite() && v >= 0.0 => *slot = v,
            _ => return usage(&format!("{a} needs a finite non-negative number")),
        }
    }
    let [expected_path, actual_path] = paths[..] else {
        return usage("diff takes two trace paths");
    };
    let load = |p: &str| Lcv3Trace::from_file(p).map_err(|e| eprintln!("{p}: {e}"));
    let (Ok(expected), Ok(actual)) = (load(expected_path), load(actual_path)) else {
        return ExitCode::from(2);
    };
    let report = match diff_traces(&expected, &actual, tol) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    println!(
        "diff {} vs {}: {} frames x {} cars x {} channels, abs_tol={:e} rel_tol={:e}",
        expected.header.scenario_id,
        actual.header.scenario_id,
        report.frames,
        report.cars,
        report.channels.len(),
        tol.abs,
        tol.rel
    );
    for stage in Stage::ALL {
        let chans: Vec<_> = report.channels.iter().filter(|c| c.stage == stage).collect();
        let worst_abs = chans.iter().map(|c| c.max_abs_err).fold(0.0, f64::max);
        let worst_rel = chans.iter().map(|c| c.max_rel_err).fold(0.0, f64::max);
        let failures: u64 = chans.iter().map(|c| c.failures).sum();
        println!("stage {stage:<17} channels={:<2} max_abs_err={worst_abs:.3e} max_rel_err={worst_rel:.3e} failures={failures}", chans.len());
        for c in chans.iter().filter(|c| c.max_abs_err > 0.0) {
            println!(
                "  {:<22} max_abs_err={:.3e} max_rel_err={:.3e} failures={}",
                c.channel, c.max_abs_err, c.max_rel_err, c.failures
            );
        }
    }
    let ok = report.channels.iter().filter(|c| c.failures == 0).count();
    match &report.first_divergence {
        None => {
            println!("diff: PASS {ok}/{} channels within tolerance", report.channels.len());
            ExitCode::SUCCESS
        }
        Some(d) => {
            println!(
                "first divergence: frame={} car={} stage={} channel={} expected={:e} actual={:e} abs_err={:.3e} rel_err={:.3e}",
                d.frame, d.car, d.stage, d.channel, d.expected, d.actual, d.abs_err, d.rel_err
            );
            println!("diff: FAIL {ok}/{} channels within tolerance", report.channels.len());
            ExitCode::from(1)
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("verify-manifest") => match &args[1..] {
            [path] => verify(path),
            _ => usage("verify-manifest takes one manifest path"),
        },
        Some("diff") => diff(&args[1..]),
        Some("-h" | "--help") => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Some(other) => usage(&format!("unknown command {other}")),
        None => usage("no command"),
    }
}
