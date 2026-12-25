//! V4 grains a cold tyre as V3 (the TS) does: the same law, on the V4 temperatures. A cold start at 15 °C without
//! blankets, then 20 s of a weave at about 30 m/s on flat ground; the most grained tyre's level under V3 and V4.
//! V4's own law (a skin 12 K over a cold bulk) never fired on these surface nodes; it is gone.

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::BUILTIN_CARS;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;

fn out_lap(json: &str, model: PhysicsModel) -> (f64, f64) {
    let g = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&g);
    let mut o = VehiclePhysicsOptions::new(CarPhysicsConfig::from_json_str(json).unwrap());
    o.model = model;
    o.ambient_c = Some(15.0);
    let mut c = VehiclePhysics::new(o);
    c.tyre_blankets = Some(false);
    c.cold_garage_start = true;
    c.reset(0.0, 0.0, 0.0, 25.0, false, &g, None);
    let core0 = c.wheels[0].core_temp_c;
    for k in 0..10_000u32 {
        let t = f64::from(k) * DT;
        let throttle = if c.speed_ms() < 30.0 { 0.5 } else { 0.1 };
        c.step(DT, &VehicleInputs { steer: 0.3 * det64::sin(2.0 * core::f64::consts::PI * 0.5 * t), throttle, ..Default::default() }, &env);
    }
    (c.wheels.iter().map(|w| w.grain_level).fold(0.0, f64::max), core0)
}

#[test]
fn a_cold_v4_tyre_grains_as_v3s_does() {
    for b in &BUILTIN_CARS {
        let cfg = CarPhysicsConfig::from_json_str(b.json).unwrap();
        if cfg.tyre_compounds.values().all(|t| t.thermal_data.tread.is_none()) {
            println!("{}: no tread data, no graining under either physics", b.model_id);
            continue;
        }
        let ((v3, core), (v4, _)) = (out_lap(b.json, PhysicsModel::V3), out_lap(b.json, PhysicsModel::V4));
        println!("{}: core at the start {core:.1} °C; most grained tyre after a 20 s weave: V3 {v3:.4}, V4 {v4:.4}", b.model_id);
        assert!(v3 > 0.0, "{}: the scenario grains a V3 tyre", b.model_id);
        assert!(v4 > 0.5 * v3 && v4 < 2.0 * v3, "{}: a cold V4 tyre grains as V3's does ({v4:.4} against {v3:.4})", b.model_id);
    }
}
