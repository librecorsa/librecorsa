//! Regression checks for LC26's V4 carbon brake starting temperature calibration (`brake_disc_start_temp_c`).

use std::path::PathBuf;

use lc_ai::v4_calibration::{AppliedCalibration, apply_grip_and_brakes, brake_disc_start_temp_c};
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;

fn exported_lc26() -> Option<CarPhysicsConfig> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into);
    let json = std::fs::read_to_string(dir.join("fleet/lc26.json")).ok()?;
    Some(CarPhysicsConfig::from_json_str(&json).expect("exported fleet/lc26.json parses"))
}

#[test]
fn lc26_v4_brake_disc_start_temp_c_applies_only_to_lc26_on_v4() {
    assert_eq!(brake_disc_start_temp_c("lc26"), Some(300.0));
    for other in ["amg-gt3", "lc25", "f12026-car", "lc-lmdh", "euronascar", "mx5-cup"] {
        assert_eq!(brake_disc_start_temp_c(other), None, "{other} must not receive lc26's disc start temp override");
    }

    // V3 leaves AppliedCalibration empty; V4 reports 300 C.
    let v3_cal = AppliedCalibration::of(Some("lc26"), PhysicsModel::V3);
    assert_eq!(v3_cal.brake_disc_start_temp_c, None);
    let v4_cal = AppliedCalibration::of(Some("lc26"), PhysicsModel::V4);
    assert_eq!(v4_cal.brake_disc_start_temp_c, Some(300.0));

    // Built-in lc26_tuned keeps 250 C in its base config (V3/TS parity) and gets 300 C after V4 calibration.
    let mut builtin = CarPhysicsConfig::lc26_tuned();
    assert_eq!(builtin.brakes.disc_start_temp_c, Some(250.0));
    apply_grip_and_brakes("lc26", &mut builtin);
    assert_eq!(builtin.brakes.disc_start_temp_c, Some(300.0));

    // Exported fleet/lc26.json behaves identically when present.
    if let Some(mut fleet) = exported_lc26() {
        assert_eq!(fleet.brakes.disc_start_temp_c, Some(250.0));
        apply_grip_and_brakes("lc26", &mut fleet);
        assert_eq!(fleet.brakes.disc_start_temp_c, Some(300.0));
    }
}
