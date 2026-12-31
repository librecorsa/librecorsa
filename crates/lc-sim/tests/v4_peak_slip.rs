//! The peak slip a V4 wheel publishes is where its tyre's force is highest: the ABS, the TC, the steering limit and the
//! AI drivers aim at shares of it. And it is where the tyre's data puts its peak: a curve fullness `f` would move the
//! force's peak to `(1 + f) / (1 + 3f)` of that slip, so V4 reads none. V3 keeps the TS car's: its curve as the data
//! gives it, and the data's peak published.

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::brush_tyre::{BrushTyre, brush_peak_slip_tan};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::v4::brush_v4::{BrushV4Input, BrushV4Output, BrushV4Params, brush_v4_curve};
use lc_sim::v4::slide_v4::SLICK;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// The AMG GT3 on tyres of this fullness, rolling at 30 m/s for a moment.
fn rolling(model: PhysicsModel, fullness: f64) -> VehiclePhysics {
    let mut config = CarPhysicsConfig::amg_gt3();
    for c in config.tyre_compounds.values_mut() {
        c.model_data.curve_fullness = Some(fullness);
        if let Some(m) = c.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
            m.curve_fullness = Some(fullness);
        }
    }
    let ground = FlatGroundQuery::new(0.0);
    let mut o = VehiclePhysicsOptions::new(config);
    o.model = model;
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, 30.0, false, &ground, None);
    for _ in 0..100 {
        c.step(0.002, &VehicleInputs { throttle: 0.2, ..VehicleInputs::default() }, &VehicleEnv::ground(&ground));
    }
    c
}

/// Wheel `i`'s compound curve and the slip its data calls the peak, tan(slip angle).
fn data_peak(c: &VehiclePhysics, i: usize) -> (BrushTyre, f64) {
    let (t, w) = (c.tyre(i / 2), &c.wheels[i]);
    let b = t.brush.expect("a brush tyre");
    (b, brush_peak_slip_tan(&b, w.fz, w.grip_state, w.pressure_psi / t.data.pressure_data.optimal_psi) * (1.0 + w.grain_level))
}

/// The V4 brush's force at slip ratio `kappa` and tan(slip angle) `tan_alpha`, its falls with sliding speed left out.
fn force(b: &BrushTyre, tan_peak: f64, kappa: f64, tan_alpha: f64) -> f64 {
    let p = BrushV4Params { tan_peak, long_stiffness_mult: b.long_stiffness_mult, half_length_m: 0.09, width_m: 0.3, slide: SLICK, strip_rate_n_m: 90_000.0 };
    let i = BrushV4Input { fz: 4000.0, mu_x: 1.6, mu_y: 1.6, kappa, tan_alpha, inward: 1.0, shares: [1.0 / 3.0; 3], ..BrushV4Input::default() };
    let mut o = BrushV4Output::default();
    brush_v4_curve(&p, Some(b), &i, &mut o);
    det64::hypot(o.fx, o.fy)
}

#[test]
fn a_v4_wheels_published_peaks_are_its_datas_and_where_its_force_is_highest() {
    let without = rolling(PhysicsModel::V4, 0.0);
    for fullness in [0.0, 0.17, 0.2, 0.28] {
        let c = rolling(PhysicsModel::V4, fullness);
        for i in 0..4 {
            let w = &c.wheels[i];
            let (b, tan_peak) = data_peak(&c, i);
            assert_eq!(b.fullness, 0.0, "V4 reads no fullness");
            // The same car to the bit, whatever fullness its data states
            let same = &without.wheels[i];
            assert_eq!((w.fx.to_bits(), w.fy.to_bits(), w.mz.to_bits()), (same.fx.to_bits(), same.fy.to_bits(), same.mz.to_bits()));
            let published = det64::tan(w.peak_slip_angle_rad);
            assert!((published / tan_peak - 1.0).abs() < 2e-3, "wheel {i}: tan {published} for the data's {tan_peak}");
            let nominal = |v: f64| (0.8..1.25).contains(&(v / w.peak_brake_slip_ratio));
            assert!(nominal(w.nominal_peak_brake_slip), "wheel {i}: nominal {} against {}", w.nominal_peak_brake_slip, w.peak_brake_slip_ratio);
            for (what, at) in [
                ("braking", &(|q: f64| force(&b, tan_peak, -q * w.peak_brake_slip_ratio, 0.0)) as &dyn Fn(f64) -> f64),
                ("driving", &|q| force(&b, tan_peak, q * w.peak_drive_slip_ratio, 0.0)),
                ("cornering", &|q| force(&b, tan_peak, 0.0, q * published)),
            ] {
                // The most force within a tenth either side, against the published slip's
                let best = (0..=200).map(|k| at(0.9 + 0.001 * f64::from(k))).fold(0.0, f64::max);
                println!("fullness {fullness} wheel {i} {what}: {:.1} N of {best:.1} N at its published peak", at(1.0));
                assert!(at(1.0) > 0.9999 * best, "fullness {fullness}, wheel {i}, {what}: {:.1} N at the published peak, {best:.1} N near it", at(1.0));
            }
            assert_eq!(w.slip_of_peak, w.combined_slip);
        }
    }
}

#[test]
fn a_v3_wheel_keeps_the_ts_cars_peaks() {
    for fullness in [0.0, 0.2] {
        let c = rolling(PhysicsModel::V3, fullness);
        for i in 0..4 {
            let w = &c.wheels[i];
            let (b, tan_peak) = data_peak(&c, i);
            assert!((b.fullness - fullness).abs() < 1e-12, "V3 keeps the curve its data gives");
            let px = tan_peak / b.long_stiffness_mult;
            assert!((w.peak_brake_slip_ratio - px / (1.0 + px)).abs() < 2e-3 * px, "wheel {i}: {} for a peak at {px}", w.peak_brake_slip_ratio);
            assert_eq!(w.slip_of_peak, w.combined_slip);
        }
    }
}
