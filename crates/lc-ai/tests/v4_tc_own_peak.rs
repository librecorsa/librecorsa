//! The driver's traction control on V4 works from V4's own tyre: each level is its share of the driven wheels' live
//! peak drive slip, less what the corner uses of the tyre. The table the page sends (`tc_levels`) is built on V3's
//! tyre, whose peak is up to 1.6 times V4's, so a level set by it held a car past its peak.
//!
//! The car is the built-in GT3 with twice its engine, so it spins its wheels at speed.

use lc_ai::damage::DamageLevel;
use lc_ai::{CarSlot, Ground, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

fn world(model: PhysicsModel, aids: &str, speed_ms: f64) -> SimWorld {
    let ground = FlatGroundQuery::new(0.0);
    let mut config = CarPhysicsConfig::amg_gt3();
    for p in &mut config.engine.power_curve {
        p[1] *= 2.0;
    }
    let mut options = VehiclePhysicsOptions::new(config);
    options.model = model;
    let mut v = VehiclePhysics::new(options);
    v.reset(0.0, 0.0, 0.0, speed_ms, false, &ground, None);
    let mut w = SimWorld::new(Ground::Flat(FlatGroundQuery::new(0.0)), None).with_physics_model(model);
    w.add_car(CarSlot::new(v, "YOU", false, DamageLevel::Off)).unwrap();
    w.set_driver_aids(0, aids).unwrap();
    w
}

fn aids(level: u32, table_scale: f64) -> String {
    let t: Vec<f64> = [0.42, 0.45, 0.49, 0.53, 0.58, 0.63, 0.69, 0.75, 0.81, 0.88, 1.3, 2.0].iter().map(|s| s * 0.114 * table_scale).collect();
    format!(r#"{{"enabled": true, "tc_level": {level}, "tc2_level": 6, "abs_level": 3, "auto_shift": true, "auto_clutch": true, "tc_levels": {t:?}}}"#)
}

/// Flat out for 3 s from 60 km/h at `steer`: the state's digest, and over the whole run the mean of the driven wheels'
/// slip over its peak and the mean share of the torque the TC takes. Every step counts: a mean over only the steps a
/// level cuts sets different steps against each other (TC 2 cuts nearly twice as many as TC 1).
fn drive(model: PhysicsModel, aids: &str, steer: f64) -> (String, f64, f64) {
    let mut w = world(model, aids, 60.0 / 3.6);
    let mut inputs = std::array::from_fn(|_| VehicleInputs::default());
    inputs[0].throttle = 1.0;
    inputs[0].steer = steer;
    let (mut slip, mut taken, mut cutting) = (0.0, 0.0, 0);
    for _ in 0..1500 {
        w.step_500hz(&inputs);
        let c = &w.cars()[0];
        let tc_cut = c.aids.as_ref().unwrap().activity().tc_cut;
        taken += 1.0 - tc_cut;
        cutting += u32::from(tc_cut < 0.98);
        let [l, r] = c.vehicle.driven_wheels.map(|i| &c.vehicle.wheels[i]);
        slip += 0.5 * (l.slip_ratio / l.peak_drive_slip_ratio + r.slip_ratio / r.peak_drive_slip_ratio);
    }
    assert!(cutting >= 50, "the TC must work for 0.1 s to prove anything ({cutting} steps)");
    (w.state_sha256_hex(), slip / 1500.0, taken / 1500.0)
}

#[test]
fn the_sent_table_does_not_move_a_dry_v4_car() {
    let run = |model, scale| drive(model, &aids(3, scale), 0.1).0;
    assert_eq!(run(PhysicsModel::V4, 1.0), run(PhysicsModel::V4, 1.8), "V4's TC read the page's table");
    assert_ne!(run(PhysicsModel::V3, 1.0), run(PhysicsModel::V3, 1.8), "V3's TC is the table's");
}

#[test]
fn each_level_lets_the_wheels_slip_less_and_off_is_off() {
    for steer in [0.0, 0.12] {
        let (slip, taken): (Vec<f64>, Vec<f64>) = [1, 2, 3, 5, 8, 12]
            .iter()
            .map(|&l| {
                let (_, slip, taken) = drive(PhysicsModel::V4, &aids(l, 1.0), steer);
                (slip, taken)
            })
            .unzip();
        println!("steer {steer} at TC 1, 2, 3, 5, 8, 12: {slip:.3?} of the peak drive slip, {taken:.3?} of the torque taken");
        assert!(slip.windows(2).all(|p| p[1] < p[0]), "steer {steer}, slip: {slip:?}");
        // Not held straight ahead: there TC 1 lets the first spin run, so it cuts later and longer, and takes more than TC 2
        if steer != 0.0 {
            assert!(taken.windows(2).all(|p| p[1] > p[0]), "steer {steer}, torque taken: {taken:?}");
        }
    }
    let mut w = world(PhysicsModel::V4, &aids(0, 1.0), 60.0 / 3.6);
    let mut inputs = std::array::from_fn(|_| VehicleInputs::default());
    inputs[0].throttle = 1.0;
    for _ in 0..1000 {
        w.step_500hz(&inputs);
        assert!(w.cars()[0].aids.as_ref().unwrap().activity().tc_cut >= 1.0, "TC 0 cut the engine");
    }
}
