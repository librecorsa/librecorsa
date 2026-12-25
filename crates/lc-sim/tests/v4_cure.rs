//! A compound's own V4 curing (`VehiclePhysics::set_v4_cure`): it reaches the tyres of that compound, fitted before
//! or after it is given, and the heat step and the grip read it; every other compound keeps the default law.

use lc_sim::PhysicsModel;
use lc_sim::brake_physics::BrakeCompoundKind;
use lc_sim::config::{CarPhysicsConfig, PhysicsTyreCompound};
use lc_sim::v4::thermal_v4::{CureParams, ThermalV4Params, tread_condition_grip};
use lc_sim::vehicle::{VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

fn gt3() -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3());
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, 0.0, false, &FlatGroundQuery::new(0.0), None);
    c
}

fn law(c: &VehiclePhysics) -> [CureParams; 2] {
    [c.tyre(0).v4_cure, c.tyre(1).v4_cure]
}

#[test]
fn a_compounds_own_cure_reaches_its_tyres_only() {
    let own = CureParams { aged_loss: 0.04, ..CureParams::default() };
    let d = CureParams::default();

    // Given while the compound is fitted
    let mut c = gt3();
    c.set_compound(PhysicsTyreCompound::Gt3Medium);
    assert_eq!(law(&c), [d, d], "no block: the default law");
    c.set_v4_cure(PhysicsTyreCompound::Gt3Medium, Some(own));
    assert_eq!(law(&c), [own, own]);
    let p = ThermalV4Params::from_runtime(c.tyre(0), c.wheels[0].cold_pressure_psi, BrakeCompoundKind::EnduranceSteel);
    assert_eq!(p.cure, own, "the heat step cures by it");

    // Another compound keeps the default; back on the medium, its own again
    c.set_compound(PhysicsTyreCompound::Gt3Soft);
    assert_eq!(law(&c), [d, d]);
    c.set_compound(PhysicsTyreCompound::Gt3Medium);
    assert_eq!(law(&c), [own, own]);

    // Given before the compound is first fitted
    let mut c = gt3();
    c.set_v4_cure(PhysicsTyreCompound::Gt3Hard, Some(own));
    c.set_compound(PhysicsTyreCompound::Gt3Hard);
    assert_eq!(law(&c), [own, own]);

    // Taken away: the default again
    c.set_v4_cure(PhysicsTyreCompound::Gt3Hard, None);
    assert_eq!(law(&c), [d, d]);
    assert!(c.v4_cure_by_compound.is_empty());

    // A fully cured tread loses the compound's aged loss, not the default's
    let (g_own, g_default) = (tread_condition_grip(1.0, 0.0, 0.0, &own), tread_condition_grip(1.0, 0.0, 0.0, &d));
    assert!((g_own - 0.96).abs() < 1e-12 && (g_default - 0.95).abs() < 1e-12, "{g_own} {g_default}");
}
