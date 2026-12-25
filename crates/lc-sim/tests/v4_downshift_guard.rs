//! The downshift over-rev guard on V4 goes by the speed the clutch will bring the engine to: the driven wheels', not
//! only the road's. A car in the air on the throttle (wheels spinning free) cannot drop into a gear that over-revs;
//! V3 keeps the TS's road-speed guard.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::{VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const SPEED_MS: f64 = 30.0;

fn amg(model: PhysicsModel) -> VehiclePhysics {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, SPEED_MS, false, &FlatGroundQuery::new(0.0), None);
    c.gear = 4;
    c.update_basis();
    c
}

/// The driven wheels spinning `share` faster than the road
fn spin_driven(c: &mut VehiclePhysics, share: f64) {
    for i in c.driven_wheels {
        c.wheels[i].omega = SPEED_MS / c.wheels[i].rolling_radius * share;
    }
}

/// The lowest gear the road speed alone allows, and the margin it leaves
fn road_allows(c: &VehiclePhysics) -> i32 {
    let limit = c.config.gearbox.gears.redline_rpm + c.config.gearbox.downshift.as_ref().and_then(|d| d.over_rev_rpm).unwrap_or(-200.0);
    (1..c.gear).find(|&g| c.road_rpm(g, None) <= limit).unwrap()
}

#[test]
fn a_wheel_spinning_free_blocks_a_downshift_that_would_over_rev_on_v4() {
    let mut c = amg(PhysicsModel::V4);
    let g = road_allows(&c);
    spin_driven(&mut c, 1.6);
    assert!(!c.request_shift(g, false), "V4 took gear {g} with the driven wheels 60 % over the road");
    assert_eq!(c.gear, 4);
}

#[test]
fn wheels_rolling_with_the_road_downshift_as_before_on_v4() {
    let mut c = amg(PhysicsModel::V4);
    let g = road_allows(&c);
    spin_driven(&mut c, 1.0);
    assert!(c.request_shift(g, false), "V4 refused gear {g} with the wheels rolling");
    assert_eq!(c.gear, g);
}

#[test]
fn v3_keeps_the_road_speed_guard() {
    let mut c = amg(PhysicsModel::V3);
    let g = road_allows(&c);
    spin_driven(&mut c, 1.6);
    assert!(c.request_shift(g, false), "V3 must keep the TS's road-speed guard");
    assert_eq!(c.gear, g);
}
