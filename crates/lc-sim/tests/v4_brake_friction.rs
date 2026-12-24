//! V4's brake friction is V3's: the pad curves (the TS car data) are written against the disc's surface temperature,
//! so V4 reads them there too, not at its pad node's interface. Four stops from 75 to 25 m/s at 0.7 pedal on flat
//! ground, each car under both physics: the mean friction factor of each axle, stop by stop, within 0.01. The rear
//! axle of a car with brake-by-wire within 0.015: V4's makes up for what the engine's spin takes from it
//! (`v4/brake_by_wire_v4.rs`), so its rear discs do more of the stop and run a little hotter than V3's. Friction read at
//! the pad node was 0.02 to 0.04 short.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::BUILTIN_CARS;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;
/// Under the pedal the LC26's front wheels lock at: with them locked (0.8) a stop is about the tyres, which slide on V4
/// as V3's don't, and the longer stop heats the rear discs more.
const PEDAL: f64 = 0.7;

/// Front and rear mean friction factor over each stop.
fn stops(json: &str, upshift_rpm: f64, model: PhysicsModel) -> Vec<[f64; 2]> {
    let g = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&g);
    let mut o = VehiclePhysicsOptions::new(CarPhysicsConfig::from_json_str(json).unwrap());
    o.model = model;
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, 30.0, false, &g, None);
    let mut out = Vec::new();
    for _ in 0..4 {
        let mut guard = 0;
        while c.speed_ms() < 75.0 && guard < 30_000 {
            let up = c.rpm() > upshift_rpm;
            c.step(DT, &VehicleInputs { throttle: 1.0, shift_up: Some(up), ..Default::default() }, &env);
            guard += 1;
        }
        let (mut sum, mut n) = ([0.0; 2], 0.0);
        while c.speed_ms() > 25.0 && n < 20_000.0 {
            c.step(DT, &VehicleInputs { brake: PEDAL, ..Default::default() }, &env);
            let mu = |i: usize| c.wheels[i].brake_disc.mu_factor;
            sum[0] += 0.5 * (mu(0) + mu(1));
            sum[1] += 0.5 * (mu(2) + mu(3));
            n += 1.0;
        }
        out.push([sum[0] / n, sum[1] / n]);
    }
    out
}

#[test]
fn v4_brake_friction_is_v3s() {
    for b in &BUILTIN_CARS {
        let upshift = if b.model_id == "lc26" { 11_300.0 } else { 7_100.0 };
        let (v3, v4) = (stops(b.json, upshift, PhysicsModel::V3), stops(b.json, upshift, PhysicsModel::V4));
        let f = |s: &[[f64; 2]]| s.iter().map(|[a, b]| format!("{a:.3}/{b:.3}")).collect::<Vec<_>>().join(" ");
        println!("{}: friction front/rear by stop, V3 {}; V4 {}", b.model_id, f(&v3), f(&v4));
        let by_wire = CarPhysicsConfig::from_json_str(b.json).unwrap().brakes.brake_by_wire != Some(false);
        let within = [0.01, if by_wire { 0.015 } else { 0.01 }];
        for (k, (a, b4)) in v3.iter().zip(&v4).enumerate() {
            for ax in 0..2 {
                assert!((a[ax] - b4[ax]).abs() < within[ax], "{} stop {k} axle {ax}: V4 {:.3} against V3 {:.3}", b.model_id, b4[ax], a[ax]);
            }
        }
    }
}
