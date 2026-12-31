//! A V4 AI driver knocked while it brakes keeps its ABS for its reaction time. A lone AMG GT3 at 45 m/s on a ring of
//! 1 km radius is told to stop (the page's cap 0) and brakes on its ABS; a knock then startles it, and its control
//! holds the pedal as it was until it reacts. On 20d9c9913 that held pedal went in bare: all four wheels locked
//! (slip ratio -0.4 to -0.99 within 0.2 s) and at RISE (revision 4, seed 4) the car slid into a spin and off the road
//! after a 3 m/s touch while braking. No wheel's slip ratio may pass [`LOCK_SLIP`] while it is startled.
use lc_ai::control::AiControlMode;
use lc_ai::world::FieldTargets;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

const RADIUS_M: f64 = 1000.0;
/// A wheel braked past this slip ratio is locked (this test's own bound; the AMG GT3's peak is about -0.1).
const LOCK_SLIP: f64 = -0.25;

fn ring() -> AiTrack {
    let n = 4000;
    let lap = 2.0 * core::f64::consts::PI * RADIUS_M;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let a = 2.0 * core::f64::consts::PI * f64::from(i) / f64::from(n);
            CenterlineSample { x: RADIUS_M * det64::cos(a), y: 0.0, z: RADIUS_M * det64::sin(a), width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap).unwrap()
}

#[test]
fn a_v4_driver_startled_while_braking_keeps_its_abs() {
    let track = ring();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    let s_n: Vec<f64> = (0..track.n).flat_map(|i| [f64::from(u32::try_from(i).unwrap()) * track.ds, 0.0]).collect();
    w.load_ai_line(1, &s_n).unwrap();
    let (x, _, z) = track.world_pos(0.0, 0.0);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0.0, z, track.heading_rad(0.0), 45.0).unwrap();
    w.set_field_car(0, true).unwrap();
    w.enable_ai_driver_on_line(0, 1, r#"{"skill": 1.0, "gripScale": 1.04}"#).unwrap();
    w.start_race(1, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // Settled on its line, then told to stop
    for _ in 0..500 {
        w.step_sab_image(&mut sab, 1).unwrap();
    }
    let mut stop = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    stop.cap_ms[0] = 0.0;
    w.apply_field_command(&stop);
    for _ in 0..150 {
        w.step_sab_image(&mut sab, 1).unwrap();
    }
    let car = &w.cars()[0];
    let (v0, brake) = (car.vehicle.speed_ms(), car.vehicle.last_inputs.brake);
    assert!(brake > 0.9 && v0 > 30.0, "not braking hard at speed before the knock: brake {brake:.2} at {v0:.1} m/s");
    // The knock, mid-braking
    let state = w.cars()[0].control_state();
    w.cars_mut()[0].control.as_mut().unwrap().knock(&state, true);
    let (mut startled, mut worst) = (0u32, 0.0f64);
    while w.cars()[0].control.as_ref().unwrap().mode == AiControlMode::Startled {
        w.step_sab_image(&mut sab, 1).unwrap();
        startled += 1;
        assert!(startled < 1000, "still startled after 2 s");
        worst = w.cars()[0].vehicle.wheels.iter().fold(worst, |m, q| m.min(q.slip_ratio));
    }
    println!("startled {:.3} s from {v0:.1} m/s, brake {brake:.2}: worst slip ratio {worst:.3}", f64::from(startled) * 0.002);
    assert!(startled >= 50, "startled only {startled} steps");
    assert!(worst > LOCK_SLIP, "a wheel locked while startled: slip ratio {worst:.3}");
}
