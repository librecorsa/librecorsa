//! The V4 AMG GT3 against the Valencia GT3 telemetry: `measureGt3()` (`scripts/lib/gt3-reference.ts`) and every band
//! of `scripts/verify/verify-gt3-telemetry.ts`, ported to the Rust car.
//!
//! The car as the reference measures it: sea-level air (ρ 1.2), flat ground at y = 0, 25 kg of fuel, the soft (the
//! car's first slot), its tyres at 77 °C. The manoeuvres are the reference's: a slow steer ramp at constant speed with
//! the best 1 s of lateral g and the road-wheel angle per g over 0.2–1.0 g; threshold braking from above each speed,
//! read over the 3 m/s around it; a full-throttle run with the rear slip held at the reference's TC level. The
//! reference starts each stop 8 m/s above; here the read is the mean over sixteen starts, 6 to 9.75 m/s above, in two
//! interleaved sets of eight whose means agree within 1 % ([`BRAKE_STARTS_ABOVE_MS`]).
//!
//! The reference steps at 120 Hz; here the car steps at 500 Hz (four 2 kHz sub-steps). The drivers' gains are per
//! step there, so each is scaled by 120 / 500 to keep its rate per second, the braking driver's look-ahead (two
//! 120 Hz steps) is kept in time (8⅓ steps here), and the 1 s window is 500 samples. The bands are the verify
//! script's, unchanged. The V3 car is measured too, as a check of the port; only the V4 car is held to the bands.

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::{CarPhysicsConfig, PhysicsTyreCompound};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const HZ: f64 = 500.0;
const DT: f64 = 1.0 / HZ;
/// The reference's per-step gains were per 120 Hz step.
const PER_STEP: f64 = 120.0 / HZ;
const RHO: f64 = 1.2;
const G: f64 = 9.81;

/// `GT3_REF`: [km/h, value] from the reference GT3 logs.
const LATERAL_G: [(f64, f64); 5] = [(81.0, 1.7), (99.0, 1.79), (117.0, 1.79), (153.0, 2.13), (171.0, 2.01)];
const BRAKING_G: [(f64, f64); 6] = [(99.0, 1.68), (117.0, 1.72), (153.0, 1.83), (189.0, 2.03), (225.0, 2.11), (243.0, 2.12)];
const THROTTLE_G: [(f64, f64); 6] = [(63.0, 0.95), (99.0, 0.77), (135.0, 0.64), (171.0, 0.45), (207.0, 0.3), (243.0, 0.19)];
const RPM_PER_MS: [(usize, f64); 4] = [(2, 181.2), (3, 141.3), (4, 115.3), (5, 100.8)];
const LIMITER_RPM: f64 = 7899.0;
const ABS_FRONT_SLIP: f64 = 0.077;
/// The threshold-braking runs' starts above each speed (m/s), two interleaved sets of eight. The read is the mean of
/// all sixteen: the driver's pedal cycles between its slip limit's two sides, and one start catches the 3 m/s window
/// at one phase of that cycle (the AMG's at 153 km/h read 1.861-1.923 g from single starts, the reference's own
/// +8 m/s among the highest), so a single read measures where the cycle stood, not the car.
const BRAKE_STARTS_ABOVE_MS: [[f64; 8]; 2] = [[6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0, 9.5], [6.25, 6.75, 7.25, 7.75, 8.25, 8.75, 9.25, 9.75]];
/// The most the two sets' means may differ ((|a − b|) / the mean of all sixteen): the mean is the car's braking only
/// if another set of starts gives the same (this test's own bound).
const BRAKE_SET_AGREE_MAX: f64 = 0.01;
const TC_REAR_SLIP: f64 = 0.091;

/// `GT3_LOG_CONDITIONS`.
const TYRE_TEMP_C: f64 = 77.0;
const FUEL_KG: f64 = 25.0;

/// The verify script's restrictors and sprint drag.
const BOP_TORQUE: f64 = 0.985 / 1.04;
const SPRINT_CDA: f64 = 0.865;

struct Measurement {
    lateral_g: Vec<(f64, f64, f64)>,
    steer_per_g: Vec<f64>,
    geometric_term_m: f64,
    understeer_deg_per_g: f64,
    braking_g: Vec<(f64, f64, f64)>,
    /// Each braking row's reads, one set per row of [`BRAKE_STARTS_ABOVE_MS`], one read per start.
    braking_reads: Vec<[Vec<f64>; 2]>,
    throttle_g: Vec<(f64, f64, f64)>,
    /// At each full-throttle row: drag over weight (g), speed (m/s), mass (kg).
    throttle_drag: Vec<(f64, f64, f64)>,
    rpm_per_ms: Vec<(f64, f64, f64)>,
    limiter_rpm: f64,
}

fn make_car(model: PhysicsModel, v0: f64, flat: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3());
    options.air_density = Some(RHO);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.set_fuel_mass(FUEL_KG);
    c.refresh_static_geometry();
    c.reset(0.0, 0.0, 0.0, v0, false, flat, None);
    c.set_uniform_tyre_temps(TYRE_TEMP_C);
    assert_eq!(c.compound, PhysicsTyreCompound::Gt3Soft, "the soft, the car's first slot");
    c
}

fn body_slip(c: &VehiclePhysics) -> f64 {
    let fwd = c.velocity.x * c.ez.x + c.velocity.y * c.ez.y + c.velocity.z * c.ez.z;
    let lat = c.velocity.x * c.ex.x + c.velocity.y * c.ex.y + c.velocity.z * c.ex.z;
    det64::atan2(lat, fwd)
}

#[allow(clippy::too_many_lines)]
fn measure(model: PhysicsModel) -> Measurement {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let cfg = CarPhysicsConfig::amg_gt3();
    let window = HZ as usize;

    // Sustained lateral g: slow steer ramp at constant speed, best 1 s average
    let mut lateral_g = Vec::new();
    let mut slopes = Vec::new();
    for (kmh, r) in LATERAL_G {
        let mut car = make_car(model, kmh / 3.6, &flat);
        let mut pedal: f64 = 0.3;
        let mut hist = vec![0.0f64; window];
        let (mut filled, mut head, mut sum) = (0usize, 0usize, 0.0f64);
        let mut best = 0.0f64;
        let mut pts: Vec<(f64, f64)> = Vec::new();
        let steps = (14.0 * HZ) as u32;
        for s in 0..steps {
            let t = f64::from(s) * DT;
            pedal = (pedal + if car.telemetry.speed_kmh < kmh { 0.02 } else { -0.02 } * PER_STEP).clamp(0.0, 1.0);
            let steer = (t / 14.0).min(1.0) * 0.9 * (1.6 * (81.0 / kmh) * (81.0 / kmh)).min(1.0);
            car.step(DT, &VehicleInputs { throttle: pedal, brake: 0.0, steer: -steer, ..Default::default() }, &env);
            let ay = car.telemetry.lat_g.abs();
            sum += ay - hist[head];
            hist[head] = ay;
            head = (head + 1) % window;
            filled = (filled + 1).min(window);
            if filled == window {
                best = best.max(sum / window as f64);
            }
            if ay > 0.2 && ay < 1.0 && t > 1.0 {
                pts.push((ay, steer * cfg.chassis.max_road_wheel_deg));
            }
            assert!(car.velocity.x.is_finite() && car.velocity.z.is_finite(), "lateral run at {kmh} km/h blew up");
            if body_slip(&car).abs() > 0.35 {
                break;
            }
        }
        lateral_g.push((kmh, best, r));
        let n = pts.len() as f64;
        let mx = pts.iter().map(|p| p.0).sum::<f64>() / n;
        let my = pts.iter().map(|p| p.1).sum::<f64>() / n;
        let k = pts.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum::<f64>() / pts.iter().map(|p| (p.0 - mx) * (p.0 - mx)).sum::<f64>();
        let v = kmh / 3.6;
        slopes.push((1.0 / (v * v), k));
    }
    // dδ/da_y = 57.3·L·g / v² + K: the intercept against 1/v² is the understeer gradient
    let n = slopes.len() as f64;
    let mx = slopes.iter().map(|p| p.0).sum::<f64>() / n;
    let my = slopes.iter().map(|p| p.1).sum::<f64>() / n;
    let m = slopes.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum::<f64>() / slopes.iter().map(|p| (p.0 - mx) * (p.0 - mx)).sum::<f64>();

    // Braking g: threshold braking from above the speed, read over the 3 m/s around it, the mean over the starts
    let mut braking_g = Vec::new();
    let mut braking_reads = Vec::new();
    let lead = 2.0 * HZ / 120.0;
    for (kmh, r) in BRAKING_G {
        let v = kmh / 3.6;
        let mut sets: [Vec<f64>; 2] = [Vec::new(), Vec::new()];
        for (set, above) in BRAKE_STARTS_ABOVE_MS.iter().enumerate().flat_map(|(k, row)| row.iter().map(move |&a| (k, a))) {
            let mut car = make_car(model, v + above, &flat);
            let mut pedal: f64 = 1.0;
            let mut prev_sr = 0.0;
            let mut t_above = f64::NAN;
            let mut g = f64::NAN;
            let mut prev_speed = v + above;
            let mut prev_t = 0.0;
            for s in 0..(4.0 * HZ) as u32 {
                let t = f64::from(s) * DT;
                let sr = car.wheels.iter().map(|w| w.slip_ratio).fold(f64::INFINITY, f64::min);
                let sr_lead = sr + (sr - prev_sr) * lead;
                prev_sr = sr;
                pedal = (pedal + if sr_lead < -ABS_FRONT_SLIP { -0.06 } else { 0.03 } * PER_STEP).clamp(0.2, 1.0);
                car.step(DT, &VehicleInputs { throttle: 0.0, brake: pedal, steer: 0.0, ..Default::default() }, &env);
                let speed = car.telemetry.speed_kmh / 3.6;
                let crossed = |at: f64| prev_t + ((prev_speed - at) / (prev_speed - speed).max(1e-9)) * (t - prev_t);
                if t_above.is_nan() && speed <= v + 1.5 {
                    t_above = crossed(v + 1.5);
                }
                if speed <= v - 1.5 {
                    g = 3.0 / (crossed(v - 1.5) - t_above) / G;
                    break;
                }
                prev_speed = speed;
                prev_t = t;
            }
            sets[set].push(g);
        }
        #[allow(clippy::cast_precision_loss)]
        let all = (sets[0].iter().sum::<f64>() + sets[1].iter().sum::<f64>()) / (sets[0].len() + sets[1].len()) as f64;
        braking_g.push((kmh, all, r));
        braking_reads.push(sets);
    }

    // Full-throttle g: rear slip held at the reference TC level
    let mut throttle_g = Vec::new();
    let mut throttle_drag = Vec::new();
    {
        let mut car = make_car(model, 40.0 / 3.6, &flat);
        let mut pedal: f64 = 0.6;
        let mut seen = [f64::NAN; 6];
        let mut drag = [(f64::NAN, f64::NAN, f64::NAN); 6];
        for _ in 0..(60.0 * HZ) as u32 {
            let sr = car.wheels[2].slip_ratio.max(car.wheels[3].slip_ratio);
            pedal = (pedal + (TC_REAR_SLIP - sr) * 0.25 * PER_STEP).clamp(0.3, 1.0);
            car.step(DT, &VehicleInputs { throttle: pedal, brake: 0.0, steer: 0.0, ..Default::default() }, &env);
            for (k, (kmh, _)) in THROTTLE_G.iter().enumerate() {
                if !seen[k].is_nan() || car.telemetry.speed_kmh < *kmh {
                    continue;
                }
                seen[k] = car.telemetry.lon_g;
                drag[k] = (car.telemetry.drag_n / (car.total_mass_kg * G), car.speed_ms(), car.total_mass_kg);
            }
            if seen.iter().all(|v| !v.is_nan()) {
                break;
            }
        }
        for (k, (kmh, r)) in THROTTLE_G.iter().enumerate() {
            throttle_g.push((*kmh, seen[k], *r));
            throttle_drag.push(drag[k]);
        }
    }

    // Gearing and engine
    let gb = &cfg.gearbox;
    let rr = cfg.tyre_compounds[&PhysicsTyreCompound::Gt3Soft].rear.radius;
    let rpm_per_ms = RPM_PER_MS
        .iter()
        .map(|&(g, r)| (g as f64, gb.ratios[g - 1] * gb.final_drive * 60.0 / (2.0 * std::f64::consts::PI * rr), r))
        .collect();

    Measurement {
        lateral_g,
        steer_per_g: slopes.iter().map(|p| p.1).collect(),
        geometric_term_m: m / 57.3 / G,
        understeer_deg_per_g: my - m * mx,
        braking_g,
        braking_reads,
        throttle_g,
        throttle_drag,
        rpm_per_ms,
        limiter_rpm: gb.gears.redline_rpm,
    }
}

/// One row of the table: its name, ours, the reference, the band (%), and whether it holds.
struct Row {
    name: String,
    ours: f64,
    reference: f64,
    lo: f64,
    hi: f64,
}

impl Row {
    fn delta_pct(&self) -> f64 {
        (self.ours / self.reference - 1.0) * 100.0
    }
    fn ok(&self) -> bool {
        let d = self.delta_pct();
        d.is_finite() && d >= self.lo && d <= self.hi
    }
}

/// The verify script's checks on one measurement: the banded rows and the three absolute checks.
fn checks(m: &Measurement) -> (Vec<Row>, Vec<(String, bool, String)>) {
    let mut rows = Vec::new();
    let mut band = |name: String, ours: f64, reference: f64, lo: f64, hi: f64| rows.push(Row { name, ours, reference, lo, hi });
    for &(at, ours, r) in &m.lateral_g {
        // One fast corner of the logs at 153 km/h: −12…+12 %; the rest −3…+4 %
        if (at - 153.0).abs() < 1e-9 {
            band(format!("lateral g at {at:.0} km/h (one fast corner)"), ours, r, -12.0, 12.0);
        } else {
            band(format!("lateral g at {at:.0} km/h"), ours, r, -3.0, 4.0);
        }
    }
    for &(at, ours, r) in &m.braking_g {
        if at < 200.0 {
            band(format!("braking g at {at:.0} km/h"), ours, r, -5.0, 5.0);
        } else {
            band(format!("braking g at {at:.0} km/h (the brakes' torque)"), ours, r, -12.0, 12.0);
        }
    }
    for (k, &(at, ours, r)) in m.throttle_g.iter().enumerate() {
        let (drag_g, speed_ms, mass_kg) = m.throttle_drag[k];
        let sprint_drag_g = 0.5 * RHO * SPRINT_CDA * speed_ms * speed_ms / (mass_kg * G);
        let reference = r * BOP_TORQUE - (drag_g - sprint_drag_g).max(0.0);
        band(format!("full-throttle g at {at:.0} km/h (restricted, less the extra drag)"), ours, reference, -15.0, 20.0);
    }
    for &(g, ours, r) in &m.rpm_per_ms {
        band(format!("gear {g:.0} rpm per m/s"), ours, r, -1.0, 1.0);
    }
    let k = m.understeer_deg_per_g;
    let abs = vec![
        ("understeer gradient in (1.1, 1.8) deg/g (ref 1.44)".to_string(), k > 1.1 && k < 1.8, format!("{k:.3} deg/g")),
        ("steer-per-g fit recovers the wheelbase (|L − 2.65| < 0.5 m)".to_string(), (m.geometric_term_m - 2.65).abs() < 0.5, format!("{:.3} m", m.geometric_term_m)),
        (
            "limiter |rpm − 7450| ≤ 10 and under the logs' 7899".to_string(),
            (m.limiter_rpm - 7450.0).abs() <= 10.0 && m.limiter_rpm < LIMITER_RPM,
            format!("{:.0} rpm", m.limiter_rpm),
        ),
    ];
    (rows, abs)
}

#[test]
fn v4_amg_gt3_holds_the_valencia_telemetry_bands() {
    let v3 = measure(PhysicsModel::V3);
    let v4 = measure(PhysicsModel::V4);
    let (r3, a3) = checks(&v3);
    let (r4, a4) = checks(&v4);
    println!("{:<62} {:>8} {:>8} {:>8} {:>8} {:>8}  {:>13}  V4", "check", "V4", "ref", "V4 Δ%", "V3", "V3 Δ%", "band %");
    for (a, b) in r4.iter().zip(&r3) {
        println!(
            "{:<62} {:>8.3} {:>8.3} {:>+8.2} {:>8.3} {:>+8.2}  {:>+6.0}…{:>+5.0}  {}",
            a.name,
            a.ours,
            a.reference,
            a.delta_pct(),
            b.ours,
            b.delta_pct(),
            a.lo,
            a.hi,
            if a.ok() { "ok" } else { "FAIL" }
        );
    }
    for (a, b) in a4.iter().zip(&a3) {
        println!("{:<62} V4 {:>14}  V3 {:>14}  {}", a.0, a.2, b.2, if a.1 { "ok" } else { "FAIL" });
    }
    println!(
        "road-wheel steer per g by speed (deg/g): V4 {:?}, V3 {:?}",
        v4.steer_per_g.iter().map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>(),
        v3.steer_per_g.iter().map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>()
    );
    // Each braking row's two sets of starts: their means, and how far apart they are
    let mut wild = Vec::new();
    #[allow(clippy::cast_precision_loss)]
    let set_mean = |r: &[f64]| r.iter().sum::<f64>() / r.len() as f64;
    let f = |r: &[f64]| r.iter().map(|g| format!("{g:.3}")).collect::<Vec<_>>().join(" ");
    for (k, &(at, mean, _)) in v4.braking_g.iter().enumerate() {
        let [a, b] = &v4.braking_reads[k];
        let gap = (set_mean(a) - set_mean(b)).abs() / mean;
        println!(
            "braking reads at {at:.0} km/h: V4 set A {} (mean {:.4}), set B {} (mean {:.4}), apart {:.2} %; V3 means {:.4} / {:.4}",
            f(a),
            set_mean(a),
            f(b),
            set_mean(b),
            gap * 100.0,
            set_mean(&v3.braking_reads[k][0]),
            set_mean(&v3.braking_reads[k][1])
        );
        if gap.is_nan() || gap > BRAKE_SET_AGREE_MAX {
            wild.push(format!("{at:.0} km/h {:.2} %", gap * 100.0));
        }
    }
    let passed = r4.iter().filter(|r| r.ok()).count() + a4.iter().filter(|a| a.1).count();
    let total = r4.len() + a4.len();
    let v3_passed = r3.iter().filter(|r| r.ok()).count() + a3.iter().filter(|a| a.1).count();
    println!("V4: {passed}/{total} GT3 telemetry checks pass (V3 on the same port: {v3_passed}/{total})");
    assert_eq!(passed, total, "the V4 AMG GT3 is outside a Valencia band");
    assert!(wild.is_empty(), "braking means of the two sets of starts more than {:.0} % apart: {wild:?}", BRAKE_SET_AGREE_MAX * 100.0);
}

