//! Regression checks for LC26's V4-only soft thermal curve (`v4_thermal_performance_curve`).
//!
//! Verifies:
//! 1. Both built-in `lc26_tuned` and exported `fleet/lc26.json` apply the single-law V4 soft hot tail on V4 while
//!    preserving the `[86, 100] °C` operating window and `~1.2 %` loss at `110 °C`.
//! 2. V3 ignores `v4_thermal_performance_curve` completely, keeping V3 parity bit-identical.
//! 3. LC26 medium, hard, intermediate, wet, and non-LC26 cars do not carry or inherit a V4 thermal override.
//! 4. Empty or invalid optional `v4_thermal_performance_curve` inputs never panic and fall back cleanly to the valid
//!    base `thermal_performance_curve`.

use std::path::PathBuf;

use lc_sim::config::{CarPhysicsConfig, PhysicsTyreCompound};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_sim::PhysicsModel;
use lc_track::FlatGroundQuery;

const DT: f64 = 1.0 / 500.0;

fn thermal_grip(cfg: &CarPhysicsConfig, compound: PhysicsTyreCompound, model: PhysicsModel, temp_c: f64) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut opts = VehiclePhysicsOptions::new(cfg.clone());
    opts.compound = Some(compound);
    opts.model = model;
    let mut car = VehiclePhysics::new(opts);
    car.reset(0.0, 0.0, 0.0, 50.0, false, &flat, None);
    car.set_uniform_tyre_temps(temp_c);
    car.step(DT, &VehicleInputs { throttle: 0.3, ..Default::default() }, &env);
    car.wheels.iter().map(|w| w.thermal_grip).sum::<f64>() / 4.0
}

fn exported_lc26() -> Option<CarPhysicsConfig> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into);
    let json = std::fs::read_to_string(dir.join("fleet/lc26.json")).ok()?;
    Some(CarPhysicsConfig::from_json_str(&json).expect("exported fleet/lc26.json parses"))
}

fn assert_lc26_v4_soft_curve(cfg: &CarPhysicsConfig, label: &str) {
    let soft = cfg.compound_data(PhysicsTyreCompound::F1Soft).expect("LC26 soft");
    assert!(
        soft.thermal_data.v4_thermal_performance_curve.is_some(),
        "{label}: LC26 soft must author v4_thermal_performance_curve"
    );

    // Operating window [86, 100] °C and cold shoulder preserved; ~1.2 % loss at 110 °C; < 0.95 at 130 °C.
    let g75 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 75.0);
    let g86 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 86.0);
    let g93 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 93.0);
    let g100 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 100.0);
    let g105 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 105.0);
    let g110 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 110.0);
    let g120 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 120.0);
    let g130 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 130.0);
    let g150 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 150.0);

    assert!((g75 - 0.989).abs() < 0.002, "{label}: 75 C {g75}");
    assert!((g86 - 1.0).abs() < 1e-3, "{label}: 86 C {g86}");
    assert!((g93 - 1.0).abs() < 1e-6, "{label}: 93 C {g93}");
    assert!((g100 - 1.0).abs() < 1e-3, "{label}: 100 C {g100}");
    assert!((g105 - 0.995).abs() < 0.002, "{label}: 105 C {g105}");
    assert!((g110 - 0.988).abs() < 0.003, "{label}: 110 C {g110} (expected ~1.2 % loss)");
    assert!(g130 < 0.95 && g130 > 0.90, "{label}: 130 C {g130} (expected < 0.95)");
    assert!(g100 > g105 && g105 > g110 && g110 > g120 && g120 > g130 && g130 > g150, "{label}: hot tail must decrease strictly");

    // V3 ignores v4_thermal_performance_curve: stripping it leaves V3 bit-identical across temperatures.
    let mut stripped = cfg.clone();
    stripped
        .tyre_compounds
        .get_mut(&PhysicsTyreCompound::F1Soft)
        .expect("LC26 soft")
        .thermal_data
        .v4_thermal_performance_curve = None;
    for t in [75.0, 93.0, 110.0, 130.0, 150.0] {
        let with_v4 = thermal_grip(cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V3, t);
        let without_v4 = thermal_grip(&stripped, PhysicsTyreCompound::F1Soft, PhysicsModel::V3, t);
        assert_eq!(with_v4.to_bits(), without_v4.to_bits(), "{label}: V3 must ignore v4_thermal_performance_curve at {t} C");
    }

    // Medium, hard, inter, and wet never carry or inherit v4_thermal_performance_curve.
    for other in [
        PhysicsTyreCompound::F1Medium,
        PhysicsTyreCompound::F1Hard,
        PhysicsTyreCompound::F1Intermediate,
        PhysicsTyreCompound::F1Wet,
    ] {
        let data = cfg.compound_data(other).unwrap_or_else(|| panic!("{label}: missing {other:?}"));
        assert!(
            data.thermal_data.v4_thermal_performance_curve.is_none(),
            "{label}: {other:?} must not have v4_thermal_performance_curve"
        );
    }
}

#[test]
fn lc26_soft_v4_hot_tail_applies_only_to_v4_soft_on_builtin_and_fleet() {
    let builtin = CarPhysicsConfig::lc26_tuned();
    assert_lc26_v4_soft_curve(&builtin, "built-in lc26_tuned");

    if let Some(fleet) = exported_lc26() {
        assert_lc26_v4_soft_curve(&fleet, "fleet lc26");
        for t in [40.0, 75.0, 90.0, 100.0, 110.0, 130.0, 150.0] {
            let b = thermal_grip(&builtin, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, t);
            let f = thermal_grip(&fleet, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, t);
            assert!((b - f).abs() < 1e-12, "built-in vs fleet mismatch at {t} C: {b} vs {f}");
        }
    }

    // Non-LC26 built-in car stays untouched.
    let gt3 = CarPhysicsConfig::amg_gt3();
    for (compound, data) in &gt3.tyre_compounds {
        assert!(
            data.thermal_data.v4_thermal_performance_curve.is_none(),
            "amg-gt3 {compound:?} must not have v4_thermal_performance_curve"
        );
    }
}

#[test]
fn empty_or_invalid_v4_thermal_curve_falls_back_to_base_curve() {
    let mut base = CarPhysicsConfig::lc26_tuned();
    base.tyre_compounds
        .get_mut(&PhysicsTyreCompound::F1Soft)
        .expect("LC26 soft")
        .thermal_data
        .v4_thermal_performance_curve = None;
    let base_g130 = thermal_grip(&base, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 130.0);

    for (name, bad_curve) in [
        ("empty", Vec::new()),
        ("nan_x", vec![[f64::NAN, 1.0], [100.0, 1.0]]),
        ("nan_y", vec![[90.0, f64::NAN]]),
        ("non_positive_y", vec![[90.0, 0.0], [130.0, 0.9]]),
    ] {
        let mut cfg = base.clone();
        cfg.tyre_compounds
            .get_mut(&PhysicsTyreCompound::F1Soft)
            .expect("LC26 soft")
            .thermal_data
            .v4_thermal_performance_curve = Some(bad_curve);
        let got = thermal_grip(&cfg, PhysicsTyreCompound::F1Soft, PhysicsModel::V4, 130.0);
        assert_eq!(got.to_bits(), base_g130.to_bits(), "{name}: must fall back to base curve without panicking");
    }
}
