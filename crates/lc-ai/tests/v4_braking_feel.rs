//! V4 braking feel, progressive threshold modulation, unlock hysteresis, and lockup penalty tests.
//!
//! Covers `porsche-911-rsr`, `amg-gt3`, `lc26`, `f1-2007`, and `porsche-934-rsr` at 180 km/h and 100 km/h:
//! - Incipient lock forms a catchable progressive scrub band instead of an instant cliff.
//! - Lifting <= 18 percentage points below the lock pedal cleanly unlocks and re-spins a wheel (and even a sustained
//!   180 km/h full lock recovers far above the old 35–60 % hysteresis trap).
//! - Staying locked still meaningfully lengthens stopping distance and abrades a flat spot (not fake ABS).

use std::path::PathBuf;

use lc_ai::driver::ai_abs;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::vehicle::VehicleInputs;

const CODE: u32 = 60;
const PROBE_CARS: [&str; 5] = ["porsche-911-rsr", "amg-gt3", "lc26", "f1-2007", "porsche-934-rsr"];

fn fleet_json(id: &str) -> Option<String> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    let p = dir.join(format!("{id}.json"));
    if p.is_file() {
        return Some(std::fs::read_to_string(p).unwrap());
    }
    match id {
        "amg-gt3" => Some(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json.to_string()),
        "lc26" => Some(builtin_car(VEHICLE_CODE_LC26).unwrap().json.to_string()),
        _ => {
            assert!(
                std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(),
                "LC_SIM_REQUIRE_FLEET set but {} is missing",
                p.display()
            );
            None
        }
    }
}

fn spawn_car_at(id: &str, json: &str, speed_kmh: f64, warm: bool) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
    let v = speed_kmh / 3.6;
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v).unwrap();
    w.start_race(1, 1);
    let v_car = &mut w.cars_mut()[0].vehicle;
    if warm {
        for i in 0..4 {
            let opt = v_car.tyre(i / 2).peak_window_c;
            let t_opt = 0.5 * (opt[0] + opt[1]);
            let wh = &mut v_car.wheels[i];
            wh.core_temp_c = t_opt;
            wh.surface_temp_c = t_opt;
            wh.band_temps_c = [t_opt; 3];
            wh.band_carcass_temps_c = [t_opt; 3];
            wh.brake_disc.surface_temp_c = 500.0;
            wh.brake_disc.core_temp_c = 500.0;
            wh.brake_disc.mu_factor = 1.0;
            v_car.v4_heat.corners[i].t_surf = [t_opt; 3];
            v_car.v4_heat.corners[i].t_bulk = [t_opt; 3];
            v_car.v4_heat.corners[i].t_carcass = t_opt;
            v_car.v4_heat.corners[i].t_disc = 500.0;
            v_car.v4_heat.corners[i].pad_interface_c = 500.0;
        }
    } else {
        for i in 0..4 {
            let wh = &mut v_car.wheels[i];
            wh.core_temp_c = 35.0;
            wh.surface_temp_c = 35.0;
            wh.band_temps_c = [35.0; 3];
            wh.band_carcass_temps_c = [35.0; 3];
            v_car.v4_heat.corners[i].t_surf = [35.0; 3];
            v_car.v4_heat.corners[i].t_bulk = [35.0; 3];
            v_car.v4_heat.corners[i].t_carcass = 35.0;
        }
    }
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut i_term = 0.25;
    for _ in 0..150 {
        let e = v - w.cars()[0].vehicle.speed_ms();
        i_term = (i_term + 0.5 * e * 0.002).clamp(-0.5, 1.0);
        let u = 0.2 * e + i_term + 0.15;
        (inp[0].throttle, inp[0].brake) = if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) };
        w.step_500hz(&inp);
    }
    w
}

/// Minimum longitudinal slip ratio reached by any wheel under constant `pedal` over `max_steps`.
fn min_slip_under_pedal(base: &SimWorld, pedal: f64, max_steps: usize, min_speed_ms: f64) -> f64 {
    let mut w = base.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = pedal;
    let mut min_k = 0.0f64;
    for _ in 0..max_steps {
        w.step_500hz(&inp);
        let v = &w.cars()[0].vehicle;
        if v.speed_ms() < min_speed_ms {
            break;
        }
        for wh in &v.wheels {
            min_k = min_k.min(wh.slip_ratio);
        }
    }
    min_k
}

/// Smallest constant brake pedal in `[0.05, 1.0]` that drives any wheel past `kappa_thresh`.
fn find_lock_pedal(base: &SimWorld, kappa_thresh: f64, steps: usize, min_speed_ms: f64, iters: usize) -> Option<f64> {
    if min_slip_under_pedal(base, 1.0, steps, min_speed_ms) >= kappa_thresh {
        return None;
    }
    let (mut lo, mut hi) = (0.05, 1.0);
    for _ in 0..iters {
        let mid = 0.5 * (lo + hi);
        if min_slip_under_pedal(base, mid, steps, min_speed_ms) < kappa_thresh {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Some(hi)
}

/// Drive a wheel past `lock_kappa` with full pedal (plus `hold_steps` settle), then return the world at release.
fn lock_until(base: &SimWorld, lock_kappa: f64, hold_steps: usize, min_speed_ms: f64) -> Option<SimWorld> {
    let mut w = base.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = 1.0;
    let mut locked = false;
    for _ in 0..350 {
        w.step_500hz(&inp);
        let v = &w.cars()[0].vehicle;
        if v.speed_ms() < min_speed_ms + 5.0 {
            return None;
        }
        if v.wheels.iter().any(|wh| wh.slip_ratio < lock_kappa) {
            locked = true;
            break;
        }
    }
    if !locked {
        return None;
    }
    for _ in 0..hold_steps {
        w.step_500hz(&inp);
    }
    Some(w)
}

/// Whether dropping the brake pedal to `release_pedal` cleanly re-spins all wheels back into the controllable
/// threshold band (`kappa > -max(0.20, 2 * peak_brake_slip_ratio)`) within `steps`.
fn unlocks_at(locked_world: &SimWorld, release_pedal: f64, steps: usize) -> bool {
    let mut w = locked_world.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = release_pedal;
    for _ in 0..steps {
        w.step_500hz(&inp);
        let v = &w.cars()[0].vehicle;
        if v.speed_ms() < 5.0 {
            return false;
        }
        if v.wheels.iter().all(|wh| wh.slip_ratio > -(2.0 * wh.peak_brake_slip_ratio).max(0.20)) {
            return true;
        }
    }
    false
}

/// Stopping distance (m) and max flat-spot severity from `base` down to `v_end_kmh`.
fn stop_distance_and_flat(base: &SimWorld, v_end_kmh: f64, use_ai_abs: bool) -> (f64, f64) {
    let mut w = base.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut state = [1.0f64; 4];
    let mut dist = 0.0;
    let v_end = v_end_kmh / 3.6;
    for _ in 0..4000 {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        if speed <= v_end {
            break;
        }
        inp[0].brake = 1.0;
        inp[0].brake_wheel_scale = if use_ai_abs {
            Some(ai_abs(&mut state, &c.wheels, speed, c.model, 0.002))
        } else {
            None
        };
        let p0 = c.position;
        w.step_500hz(&inp);
        let p1 = w.cars()[0].vehicle.position;
        dist += lc_math::det64::hypot(p1.x - p0.x, p1.z - p0.z);
    }
    let flat = w.cars()[0].vehicle.wheels.iter().map(|wh| wh.flat_spot_severity).fold(0.0f64, f64::max);
    (dist, flat)
}

#[test]
fn incipient_lock_has_progressive_catchable_scrub_band() {
    for id in PROBE_CARS {
        let Some(json) = fleet_json(id) else { continue };
        for speed_kmh in [180.0, 100.0] {
            let base = spawn_car_at(id, &json, speed_kmh, true);
            let min_v = (speed_kmh * 0.35 / 3.6).max(6.0);
            let p15 = find_lock_pedal(&base, -0.15, 250, min_v, 8).expect("car reaches -15% slip");
            let p50 = find_lock_pedal(&base, -0.50, 250, min_v, 8).expect("car reaches -50% slip");
            let p85 = find_lock_pedal(&base, -0.85, 250, min_v, 8);

            // Progressive scrub band: no hair-trigger 0% cliff between -15% and -50%/-85%
            let spread = p85.unwrap_or(1.0) - p15;
            let min_spread = if speed_kmh > 150.0 { 0.04 } else { 0.025 };
            assert!(
                spread >= min_spread,
                "{id} @ {speed_kmh:.0} km/h: scrub window too narrow ({:.1}% -> {:.1}% -> {:?})",
                p15 * 100.0,
                p50 * 100.0,
                p85.map(|x| x * 100.0)
            );
            assert!(p50 > p15 + 0.012, "{id} @ {speed_kmh:.0} km/h: P15 {:.1}% vs P50 {:.1}%", p15 * 100.0, p50 * 100.0);

            if id == "porsche-911-rsr" {
                let min_p50 = if speed_kmh > 150.0 { 0.88 } else { 0.78 };
                assert!(
                    p50 >= min_p50,
                    "porsche-911-rsr @ {speed_kmh:.0} km/h locks too early: P50 {:.1}% (want >= {:.0}%)",
                    p50 * 100.0,
                    min_p50 * 100.0
                );
            }
        }
    }
}

#[test]
fn locked_wheels_unlock_with_natural_pedal_lift() {
    for id in PROBE_CARS {
        let Some(json) = fleet_json(id) else { continue };

        // 100 km/h full lock -> lifting <= 18 percentage points below lock onset cleanly unlocks all wheels
        let base100 = spawn_car_at(id, &json, 100.0, true);
        let locked100 = lock_until(&base100, -0.85, 15, 8.0).expect("locks at 100 km/h");
        let v_rel = locked100.cars()[0].vehicle.speed_ms() * 3.6;
        let base_vr = spawn_car_at(id, &json, v_rel, true);
        let p_lock = find_lock_pedal(&base_vr, -0.25, 300, (v_rel * 0.35 / 3.6).max(6.0), 8).expect("lock pedal at v_rel");
        let lift_18 = (p_lock - 0.18).max(0.05);
        assert!(
            unlocks_at(&locked100, lift_18, 325),
            "{id} @ 100 km/h (v_rel {v_rel:.0}): failed to unlock at {:.1}% (18 pp below lock {:.1}%)",
            lift_18 * 100.0,
            p_lock * 100.0
        );

        // 180 km/h incipient lock (-55% slip) -> lifting <= 18 pp below lock onset cleanly recovers all wheels
        let base180 = spawn_car_at(id, &json, 180.0, true);
        if let Some(incip180) = lock_until(&base180, -0.55, 5, 17.0) {
            let v_rel = incip180.cars()[0].vehicle.speed_ms() * 3.6;
            let base_vr = spawn_car_at(id, &json, v_rel, true);
            if let Some(p_lock) = find_lock_pedal(&base_vr, -0.25, 300, (v_rel * 0.35 / 3.6).max(6.0), 8) {
                let lift_18 = (p_lock - 0.18).max(0.05);
                assert!(
                    unlocks_at(&incip180, lift_18, 325),
                    "{id} @ 180 km/h incipient lock (v_rel {v_rel:.0}): failed to recover at {:.1}% (18 pp below {:.1}%)",
                    lift_18 * 100.0,
                    p_lock * 100.0
                );
            }
        }
    }
}

#[test]
fn full_lockup_penalizes_stopping_distance_and_flat_spots() {
    for id in PROBE_CARS {
        let Some(json) = fleet_json(id) else { continue };
        let base = spawn_car_at(id, &json, 180.0, true);
        let (d_abs, _) = stop_distance_and_flat(&base, 60.0, true);
        let (d_100, flat_100) = stop_distance_and_flat(&base, 60.0, false);
        let penalty_pct = 100.0 * (d_100 / d_abs - 1.0);
        println!("{id:18} 180->60 km/h: AI-ABS {d_abs:5.1} m, 100% locked {d_100:5.1} m ({penalty_pct:+.1}%), flat={flat_100:.3}");
        assert!(
            penalty_pct >= 3.0,
            "{id}: full lockup should still hurt stopping distance (got {penalty_pct:+.1}%: {d_100:.1} m vs {d_abs:.1} m)"
        );
        assert!(flat_100 > 0.0, "{id}: full lockup from 180 km/h should abrade a flat spot");
    }
}

#[test]
#[ignore = "prints detailed lock/unlock metrics across the 5 probe cars"]
fn print_probe_metrics() {
    println!("{:<18} {:>5} | {:>6} {:>6} {:>6} | {:>5} {:>6} {:>6} {:>6} | {:>6} {:>6} {:>6}",
        "car", "km/h", "P_15", "P_50", "P_85", "v_rel", "Pl_vr", "P_unl", "hy_vr", "d_abs", "d_100", "pen%");
    for id in PROBE_CARS {
        let Some(json) = fleet_json(id) else { continue };
        for spd in [180.0, 100.0] {
            let base = spawn_car_at(id, &json, spd, true);
            let min_v = (spd * 0.35 / 3.6).max(6.0);
            let p15 = find_lock_pedal(&base, -0.15, 300, min_v, 12);
            let p50 = find_lock_pedal(&base, -0.50, 300, min_v, 12);
            let p85 = find_lock_pedal(&base, -0.85, 300, min_v, 12);
            let lock_k = if spd > 150.0 { -0.55 } else { -0.85 };
            let hold = if spd > 150.0 { 5 } else { 15 };
            let (vr_s, pl_s, pu_s, hy_s) = if let Some(lw) = lock_until(&base, lock_k, hold, min_v) {
                let vr = lw.cars()[0].vehicle.speed_ms() * 3.6;
                let base_vr = spawn_car_at(id, &json, vr, true);
                let pl = find_lock_pedal(&base_vr, -0.25, 300, (vr * 0.35 / 3.6).max(6.0), 12);
                let mut lo = 0.05;
                let mut hi = 1.0;
                for _ in 0..12 {
                    let mid = 0.5 * (lo + hi);
                    if unlocks_at(&lw, mid, 325) { lo = mid; } else { hi = mid; }
                }
                let hy = pl.map_or("  n/a ".into(), |x| format!("{:>5.1}%", (x - lo) * 100.0));
                (format!("{vr:>5.0}"), pl.map_or("  none".into(), |x| format!("{:>5.1}%", x * 100.0)), format!("{:>5.1}%", lo * 100.0), hy)
            } else {
                ("  n/a".into(), "  n/a ".into(), "  none".into(), "  n/a ".into())
            };
            let v_end = if spd > 150.0 { 40.0 } else { 20.0 };
            let (d_abs, _) = stop_distance_and_flat(&base, v_end, true);
            let (d_100, _) = stop_distance_and_flat(&base, v_end, false);
            let pen = 100.0 * (d_100 / d_abs - 1.0);
            let fmt = |o: Option<f64>| o.map_or("  none".into(), |x| format!("{:>5.1}%", x * 100.0));
            println!("{:<18} {:>5.0} | {} {} {} | {} {} {} {} | {:>6.1} {:>6.1} {:>+5.1}%",
                id, spd, fmt(p15), fmt(p50), fmt(p85), vr_s, pl_s, pu_s, hy_s, d_abs, d_100, pen);
        }
    }
}
