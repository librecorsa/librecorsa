//! The four locked fixtures: manifest digests and lengths, and a clean parse.

use std::path::PathBuf;

use lc_oracle::{Lcv3Trace, verify_manifest};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/oracle-fixtures")
}

const FILES: [&str; 4] = ["ai_race_contact.lcv3", "gt3_valencia_motec.lcv3", "lc26_standing_aero.lcv3", "wet_aquaplaning.lcv3"];

#[test]
fn manifest_matches_every_fixture() {
    let report = verify_manifest(fixtures().join("manifest.sha256.json")).unwrap();
    for s in &report.scenarios {
        println!(
            "fixture {} bytes={} sha256={} shape={:?} problems={:?}",
            s.file, s.actual_bytes, s.actual_sha256, s.shape, s.problems
        );
    }
    let mut names: Vec<&str> = report.scenarios.iter().map(|s| s.file.as_str()).collect();
    names.sort_unstable();
    assert_eq!(names, FILES);
    assert!(report.all_ok());
}

#[test]
fn every_fixture_parses() {
    for f in FILES {
        let t = Lcv3Trace::from_file(fixtures().join(f)).unwrap();
        let h = &t.header;
        assert_eq!(h.channel_count, 84, "{f}");
        assert_eq!(t.data.len(), h.frame_count * h.car_count * 84, "{f}");
        println!("fixture {f} id={} frames={} cars={} channels={}", h.scenario_id, h.frame_count, h.car_count, h.channel_count);
    }
}
