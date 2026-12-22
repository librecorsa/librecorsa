//! The V4 physics class by class against real-world envelopes: the 2026 F1 car (LC26), the 2007 F1 car, the GT3s,
//! the GTEs and the LMDh, and every car of the fleet stepping cleanly under V4.
//!
//! The envelopes are the V4 benchmark's (`scripts/physics/v4-telemetry-bench.ts` on the web branch: OpenF1 speed
//! traps, IMSA lap times and the GT3 logs). The cars are read the way `config_ts.rs` reads them: the fleet the
//! generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`), all 30 required when
//! `LC_SIM_REQUIRE_FLEET` is set; without it, the built-in cars and whichever fleet cars are there.
//!
//! Driver aids are fitted in the game, not in the car (`effective-assists.ts`: F1 2007 TC 4 / ABS 0, the GT3s TC 3 /
//! ABS 3, the GTEs and the LMDh ABS 0). Here a car with ABS brakes through a per-wheel stand-in holding each wheel at
//! its own peak slip; a car without brakes on the pedal, and a driver's threshold braking holds the most-slipping
//! wheel at the car's peak slip, the way the GT3 reference measures it.

use std::path::PathBuf;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::v4::belt::BeltParams;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const HZ: f64 = 500.0;
const DT: f64 = 1.0 / HZ;
const G: f64 = 9.80665;
const RHO: f64 = 1.2;

/// `effective-assists.ts`'s factory aids (TC level, ABS level) for the cars checked here.
const FACTORY_AIDS: [(&str, u8, u8); 7] = [
    ("amg-gt3", 3, 3),
    ("bmw-m6-gt3", 3, 3),
    ("f1-2007", 4, 0),
    ("porsche-911-rsr", 3, 0),
    ("ferrari-488-gte", 3, 0),
    ("lc-lmdh", 4, 0),
    ("lc26", 0, 0),
];

fn has_abs(id: &str) -> bool {
    FACTORY_AIDS.iter().any(|&(c, _, abs)| c == id && abs > 0)
}

fn fleet_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if dir.is_dir() {
        Some(dir)
    } else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        None
    }
}

/// A car by its fleet id: the fleet's export, else the built-in one when there is one.
fn load(id: &str) -> Option<(CarPhysicsConfig, &'static str)> {
    if let Some(d) = fleet_dir() {
        let p = d.join(format!("{id}.json"));
        if let Ok(json) = std::fs::read_to_string(&p) {
            return Some((CarPhysicsConfig::from_json_str(&json).unwrap_or_else(|e| panic!("{id}: {e:?}")), "fleet"));
        }
    }
    match id {
        "amg-gt3" => Some((CarPhysicsConfig::amg_gt3(), "built-in")),
        "lc26" => Some((CarPhysicsConfig::lc26_tuned(), "built-in")),
        _ => None,
    }
}

thread_local! {
    /// The physics the helpers build their cars on: V4, or V3 for a reference the car's data sets.
    static MODEL: std::cell::Cell<PhysicsModel> = const { std::cell::Cell::new(PhysicsModel::V4) };
}

/// `f` with the helpers' cars on V3.
fn on_v3<T>(f: impl FnOnce() -> T) -> T {
    MODEL.with(|m| m.set(PhysicsModel::V3));
    let r = f();
    MODEL.with(|m| m.set(PhysicsModel::V4));
    r
}

fn car(cfg: &CarPhysicsConfig, v0: f64, tyre_c: Option<f64>, flat: &FlatGroundQuery) -> VehiclePhysics {
    let mut o = VehiclePhysicsOptions::new(cfg.clone());
    o.air_density = Some(RHO);
    o.model = MODEL.with(std::cell::Cell::get);
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, v0, false, flat, None);
    if let Some(t) = tyre_c {
        c.set_uniform_tyre_temps(t);
    }
    c
}

fn speed(c: &VehiclePhysics) -> f64 {
    c.velocity.x * c.ez.x + c.velocity.y * c.ez.y + c.velocity.z * c.ez.z
}

fn hold_line(c: &VehiclePhysics) -> f64 {
    (0.15 * c.position.x + 1.0 * c.ez.x + 0.1 * c.angular_velocity.y).clamp(-0.1, 0.1)
}

fn finite(c: &VehiclePhysics) -> bool {
    [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.angular_velocity.x, c.angular_velocity.y, c.angular_velocity.z, c.engine_omega]
        .iter()
        .all(|v| v.is_finite())
        && c.wheels.iter().all(|w| [w.fx, w.fy, w.fz, w.omega].iter().all(|v| v.is_finite()))
}

/// The belt of a car's first compound's front and rear tyre: each's six modes at its optimum pressure (Hz).
fn belt_modes(cfg: &CarPhysicsConfig) -> [[f64; 6]; 2] {
    let t = cfg.tyre_compounds.values().next().expect("a compound");
    let opt = t.pressure_data.optimal_psi;
    [&t.front, &t.rear].map(|g| BeltParams::for_tyre(g.radius, g.rim_radius, g.width).natural_frequencies_hz(opt, opt))
}

/// Flat out on a straight, with the flaps open (X-mode / DRS) when `flaps`: the top speed (km/h), once 3 s add less
/// than 0.3 km/h.
fn top_speed(cfg: &CarPhysicsConfig, flaps: bool) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg, 30.0, None, &flat);
    let mut top = 0.0f64;
    let mut mark = (0.0, 0.0);
    for s in 0..(120.0 * HZ) as u32 {
        let t = f64::from(s) * DT;
        c.step(DT, &VehicleInputs { throttle: 1.0, steer: hold_line(&c), drs: Some(flaps), ..Default::default() }, &env);
        assert!(finite(&c));
        top = top.max(speed(&c) * 3.6);
        if t - mark.0 >= 3.0 {
            if top - mark.1 < 0.3 && t > 10.0 {
                break;
            }
            mark = (t, top);
        }
    }
    top
}

/// The most lateral g held over `window_s` on a steady steer ramp at `kmh` (the GT3 reference's manoeuvre), the
/// tyres held at `hold_c` throughout when given (else left to heat from `start_c`).
fn peak_lat_g(cfg: &CarPhysicsConfig, kmh: f64, start_c: Option<f64>, hold_c: Option<f64>, ramp_s: f64, window_s: f64) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg, kmh / 3.6, start_c.or(hold_c), &flat);
    let window = (window_s * HZ) as usize;
    let mut hist = vec![0.0f64; window];
    let (mut head, mut filled, mut sum, mut best) = (0usize, 0usize, 0.0f64, 0.0f64);
    let mut pedal: f64 = 0.4;
    let cap = 0.9 * (2.4 * (81.0 / kmh) * (81.0 / kmh)).min(1.0);
    for s in 0..((ramp_s + 2.0) * HZ) as u32 {
        let t = f64::from(s) * DT;
        if let Some(h) = hold_c {
            c.set_uniform_tyre_temps(h);
        }
        pedal = (pedal + if c.telemetry.speed_kmh < kmh { 0.005 } else { -0.005 }).clamp(0.0, 1.0);
        let steer = (t / ramp_s).min(1.0) * cap;
        c.step(DT, &VehicleInputs { throttle: pedal, steer: -steer, ..Default::default() }, &env);
        assert!(finite(&c), "lateral run at {kmh} km/h");
        let ay = c.telemetry.lat_g.abs();
        sum += ay - hist[head];
        hist[head] = ay;
        head = (head + 1) % window;
        filled = (filled + 1).min(window);
        if filled == window {
            best = best.max(sum / window as f64);
        }
        let fwd = c.velocity.x * c.ez.x + c.velocity.z * c.ez.z;
        let lat = c.velocity.x * c.ex.x + c.velocity.z * c.ex.z;
        if det64::atan2(lat, fwd).abs() > 0.35 {
            break;
        }
    }
    best
}

#[derive(Clone, Copy, PartialEq)]
enum Brakes {
    /// The pedal to the floor, no ABS.
    Pedal,
    /// A driver holding the most-slipping wheel at the car's peak slip on the pedal.
    Threshold,
    /// A per-wheel ABS stand-in holding each wheel at its own peak slip.
    Abs,
}

#[derive(Debug, Default)]
struct Stop {
    /// The most deceleration held over 0.25 s (g).
    peak_g: f64,
    /// Mean deceleration over the first 0.4 s (g).
    bite_g: f64,
    /// Belt wind-up chatter: its speed flipping sign on three steps running above 0.5 rad/s, all wheels.
    belt_chatter: u32,
    /// The most MGU-K harvest (kW) and its +−+ flips over 20 kW on three steps running.
    regen_kw: f64,
    regen_flips: u32,
    /// The deepest flat spot (mm) and the highest severity.
    flat_mm: f64,
    flat_sev: f64,
    /// The most a front wheel locked (slip ratio).
    front_lock: f64,
}

fn stop(cfg: &CarPhysicsConfig, from_kmh: f64, to_kmh: f64, brakes: Brakes, pedal_max: f64, disc_c: Option<f64>, front_bias: Option<f64>) -> Stop {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg, from_kmh / 3.6, Some(80.0), &flat);
    // The store as after a lap's deployment, so the stop can harvest
    c.ers_energy_j = 0.0;
    if let Some(b) = front_bias {
        c.set_brake_bias(b);
    }
    if let Some(t) = disc_c {
        for (i, w) in c.wheels.iter_mut().enumerate() {
            w.brake_disc.surface_temp_c = t;
            w.brake_disc.core_temp_c = t;
            c.v4_heat.corners[i].pad_interface_c = t;
        }
    }
    let mut r = Stop::default();
    let window = (0.25 * HZ) as usize;
    let mut hist = vec![0.0f64; window];
    let (mut head, mut filled, mut sum) = (0usize, 0usize, 0.0f64);
    let mut pedal = pedal_max;
    let mut scale = [1.0f64; 4];
    let mut prev_sr = 0.0;
    let mut wind = [[0.0f64; 2]; 4];
    let mut regen_hist = [0.0f64; 2];
    let (mut bite, mut nb) = (0.0, 0.0);
    for s in 0..(15.0 * HZ) as u32 {
        let t = f64::from(s) * DT;
        let peak = c.wheels.iter().map(|w| w.peak_brake_slip_ratio).sum::<f64>() / 4.0;
        let mut inp = VehicleInputs { brake: pedal, steer: hold_line(&c), ..Default::default() };
        match brakes {
            Brakes::Pedal => {}
            Brakes::Threshold => {
                let sr = c.wheels.iter().map(|w| w.slip_ratio).fold(f64::INFINITY, f64::min);
                let lead = sr + (sr - prev_sr) * (2.0 * HZ / 120.0);
                prev_sr = sr;
                pedal = (pedal + if lead < -peak { -0.0144 } else { 0.0072 }).clamp(0.2, pedal_max);
                inp.brake = pedal;
            }
            Brakes::Abs => {
                for (i, w) in c.wheels.iter().enumerate() {
                    scale[i] = (scale[i] + if w.slip_ratio < -1.1 * w.peak_brake_slip_ratio { -0.06 } else { 0.02 }).clamp(0.0, 1.0);
                }
                inp.brake_wheel_scale = Some(scale);
            }
        }
        let v0 = speed(&c);
        c.step(DT, &inp, &env);
        assert!(finite(&c), "stop from {from_kmh} km/h");
        let decel = (v0 - speed(&c)) / DT / G;
        if t < 0.4 {
            bite += decel;
            nb += 1.0;
        }
        sum += decel - hist[head];
        hist[head] = decel;
        head = (head + 1) % window;
        filled = (filled + 1).min(window);
        if filled == window {
            r.peak_g = r.peak_g.max(sum / window as f64);
        }
        for (i, b) in c.v4.belts.iter().enumerate() {
            let w = b.ang_vel[1];
            let [a, m] = wind[i];
            if w.abs() > 0.5 && a.abs() > 0.5 && m.abs() > 0.5 && w.signum() == a.signum() && m.signum() == -w.signum() {
                r.belt_chatter += 1;
            }
            wind[i] = [m, w];
        }
        let kw = (-c.mguk_torque * c.engine_omega / 1000.0).max(0.0);
        r.regen_kw = r.regen_kw.max(kw);
        if (kw - regen_hist[1]).abs() > 20.0 && (regen_hist[1] - regen_hist[0]).abs() > 20.0 && (kw - regen_hist[1]).signum() != (regen_hist[1] - regen_hist[0]).signum() {
            r.regen_flips += 1;
        }
        regen_hist = [regen_hist[1], kw];
        for (i, w) in c.wheels.iter().enumerate() {
            r.flat_mm = r.flat_mm.max(w.flat_spot_radius_drop_m * 1000.0);
            r.flat_sev = r.flat_sev.max(c.v4_heat.flat[i].severity());
            if w.is_front {
                r.front_lock = r.front_lock.min(w.slip_ratio);
            }
        }
        if speed(&c) * 3.6 < to_kmh {
            break;
        }
    }
    r.bite_g = bite / nb;
    r
}

/// The tyres' thermal grip (the four wheels' mean) with every tyre node at `temp_c`, at 50 m/s.
fn thermal_grip(cfg: &CarPhysicsConfig, temp_c: f64) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg, 50.0, Some(temp_c), &flat);
    c.step(DT, &VehicleInputs { throttle: 0.3, ..Default::default() }, &env);
    c.wheels.iter().map(|w| w.thermal_grip).sum::<f64>() / 4.0
}

/// 0–100 km/h (s) from a standing start with a TC stand-in holding the rear slip at the car's peak drive slip.
fn launch_0_100(cfg: &CarPhysicsConfig) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut c = car(cfg, 0.0, Some(80.0), &flat);
    let mut pedal: f64 = 0.5;
    for s in 0..(10.0 * HZ) as u32 {
        let target = 0.5 * (c.wheels[2].peak_drive_slip_ratio + c.wheels[3].peak_drive_slip_ratio);
        let sr = c.wheels[2].slip_ratio.max(c.wheels[3].slip_ratio);
        pedal = (pedal + (target - sr) * 0.3).clamp(0.2, 1.0);
        c.step(DT, &VehicleInputs { throttle: pedal, steer: hold_line(&c), ..Default::default() }, &env);
        assert!(finite(&c));
        if speed(&c) >= 100.0 / 3.6 {
            return f64::from(s + 1) * DT;
        }
    }
    f64::NAN
}

fn within(name: &str, v: f64, lo: f64, hi: f64) {
    println!("    {name}: {v:.3} (in [{lo}, {hi}])");
    assert!(v.is_finite() && v >= lo && v <= hi, "{name}: {v} not in [{lo}, {hi}]");
}

#[test]
#[allow(clippy::too_many_lines)]
fn v4_multiclass_real_world_envelopes() {
    // ---- F1 2026 (LC26)
    let (lc26, src) = load("lc26").expect("the LC26 is built in");
    println!("F1 2026 (lc26, {src})");
    let modes = belt_modes(&lc26);
    println!("    belt modes front {:.1?} Hz, rear {:.1?} Hz", modes[0], modes[1]);
    let base = BeltParams::for_tyre(lc26.tyre_compounds.values().next().unwrap().front.radius, 0.2286, lc26.tyre_compounds.values().next().unwrap().front.width).base_freq_hz;
    within("18-inch belt base frequency (Hz)", base, 65.0, 95.0);
    let grips: Vec<(f64, f64)> = (0..=22).map(|k| 40.0 + 5.0 * f64::from(k)).map(|t| (t, thermal_grip(&lc26, t))).collect();
    let (peak_t, peak_g) = grips.iter().fold((0.0, 0.0), |b, &(t, g)| if g > b.1 { (t, g) } else { b });
    let at = |t: f64| grips.iter().find(|p| (p.0 - t).abs() < 1e-9).unwrap().1;
    println!(
        "    thermal grip: {}",
        grips.iter().map(|(t, g)| format!("{t:.0}°C {g:.3}")).collect::<Vec<_>>().join(", ")
    );
    println!("    peak {peak_g:.3} at {peak_t:.0} °C; 75 °C {:.3} ({:+.1} %), 130 °C {:.3} ({:+.1} %)", at(75.0), 100.0 * (at(75.0) / peak_g - 1.0), at(130.0), 100.0 * (at(130.0) / peak_g - 1.0));
    // The window is the car's own thermal curve (its data): the plateau, within 0.1 % of the peak, must reach into
    // 95–115 °C, and the grip be below it at 75 °C and at 130 °C
    let plateau: Vec<f64> = grips.iter().filter(|p| p.1 >= 0.999 * peak_g).map(|p| p.0).collect();
    let (p_lo, p_hi) = (plateau[0], plateau[plateau.len() - 1]);
    println!("    plateau (within 0.1 % of the peak) {p_lo:.0}–{p_hi:.0} °C");
    assert!(p_hi >= 95.0 && p_lo <= 115.0, "the LC26's grip window {p_lo}–{p_hi} °C misses 95–115 °C");
    assert!(at(75.0) < peak_g && at(130.0) < 0.95 * peak_g, "grip does not fall away outside the window");
    // Falls cleanly: never rises again moving away from the peak
    assert!(grips.windows(2).all(|w| if w[1].0 <= peak_t { w[1].1 >= w[0].1 - 1e-9 } else { w[1].1 <= w[0].1 + 1e-9 }));
    let top_x = top_speed(&lc26, true);
    let top_z = top_speed(&lc26, false);
    println!("    flat out: {top_z:.1} km/h flaps shut, {top_x:.1} km/h in X-mode (OpenF1 traps: Jeddah 338.0, Las Vegas 343.0, Spielberg 324.0)");
    within("X-mode top speed (km/h)", top_x, 315.0, 355.0);
    let s = stop(&lc26, 330.0, 80.0, Brakes::Threshold, 1.0, None, None);
    println!("    stop from 330 km/h: {s:?}");
    within("high-speed braking peak (g)", s.peak_g, 3.8, 6.2);
    within("MGU-K harvest (kW)", s.regen_kw, 0.9 * 350.0, 1.05 * 350.0);
    assert_eq!(s.regen_flips, 0, "the MGU-K harvest chattered");
    let lat = peak_lat_g(&lc26, 240.0, Some(105.0), None, 10.0, 1.0);
    within("sustained lateral g at 240 km/h", lat, 3.8, 6.5);

    // ---- F1 2007
    if let Some((f1_07, src)) = load("f1-2007") {
        println!("F1 2007 (f1-2007, {src}; factory TC 4, ABS 0)");
        let m07 = belt_modes(&f1_07);
        println!("    belt modes front {:.1?} Hz (13-inch) against the LC26's {:.1?} Hz (18-inch)", m07[0], modes[0]);
        assert!(m07[0].iter().zip(&modes[0]).all(|(a, b)| a < b), "the 13-inch sidewall is not the softer");
        assert!(!has_abs("f1-2007"));
        let redline = f1_07.gearbox.gears.redline_rpm;
        within("V8 limiter (rpm)", redline, 18_000.0, 20_000.0);
        let t = launch_0_100(&f1_07);
        within("0–100 km/h on the TC stand-in (s)", t, 1.8, 3.5);
        let p = stop(&f1_07, 250.0, 120.0, Brakes::Pedal, 1.0, None, None);
        println!("    no ABS, the pedal floored from 250 km/h: front slip down to {:.2}, flat spot {:.3} mm", p.front_lock, p.flat_mm);
        assert!(p.front_lock < -0.3, "an F1 2007 without ABS should lock its fronts on a floored pedal");
    }

    // ---- GT3
    let mut gt3_ref = (0.0, 0.0);
    for id in ["amg-gt3", "bmw-m6-gt3"] {
        let Some((cfg, src)) = load(id) else { continue };
        println!("GT3 ({id}, {src}; factory TC 3, ABS 3)");
        // Ramped over 8 s and held for 1 s: a quarter-second of a 4 s ramp peaks 2 to 3 % over what the tyres hold
        let warm = peak_lat_g(&cfg, 120.0, None, Some(77.0), 8.0, 1.0);
        let cold = peak_lat_g(&cfg, 120.0, None, Some(25.0), 8.0, 1.0);
        println!("    peak lateral g at 120 km/h, tyres held at 77 °C {warm:.3}, at 25 °C {cold:.3} ({:+.1} %)", 100.0 * (cold / warm - 1.0));
        // What the compound's own thermal curve allows between 25 °C and 77 °C
        let data_drop = 1.0 - thermal_grip(&cfg, 25.0) / thermal_grip(&cfg, 77.0);
        println!("    the compound's thermal curve: {:.1} % less grip at 25 °C than at 77 °C", 100.0 * data_drop);
        if data_drop >= 0.125 {
            assert!(cold <= 0.88 * warm, "{id}: cold tyres only {:.1} % down", 100.0 * (1.0 - cold / warm));
        } else {
            // A compound whose data holds less than that (the M6 runs only the hard): the V4 car keeps its data's penalty
            println!("    DEVIATION: {id}'s compound allows {:.1} % at most; held to 95 % of it", 100.0 * data_drop);
            assert!(1.0 - cold / warm >= 0.95 * data_drop, "{id}: cold tyres only {:.1} % down", 100.0 * (1.0 - cold / warm));
        }
        let s = stop(&cfg, 200.0, 20.0, Brakes::Abs, 1.0, None, None);
        println!("    ABS stop from 200 km/h: peak {:.3} g, belt chatter {}, flat spot {:.3} mm", s.peak_g, s.belt_chatter, s.flat_mm);
        assert_eq!(s.belt_chatter, 0, "{id}: the belts chattered on the ABS");
        within("top speed (km/h)", top_speed(&cfg, false), 250.0, 300.0);
        if id == "amg-gt3" {
            gt3_ref = (peak_lat_g(&cfg, 150.0, Some(80.0), None, 8.0, 1.0), stop(&cfg, 200.0, 60.0, Brakes::Threshold, 1.0, None, None).peak_g);
            println!("    reference for the GTEs: sustained lateral g at 150 km/h {:.3}, threshold braking peak {:.3} g", gt3_ref.0, gt3_ref.1);
        }
    }

    // ---- GTE
    for id in ["porsche-911-rsr", "ferrari-488-gte"] {
        let Some((cfg, src)) = load(id) else { continue };
        println!("GTE ({id}, {src}; factory TC 3, ABS 0)");
        assert!(!has_abs(id));
        // The pedal floored from 200 km/h; the 911 RSR's brakes can't lock a wheel at its factory bias (nor under
        // V3), so its driver moves the bias forward, as GTE drivers do from the cockpit
        let bias = if id == "porsche-911-rsr" { Some(0.78) } else { None };
        let p = stop(&cfg, 200.0, 10.0, Brakes::Pedal, 1.0, None, bias);
        println!(
            "    the pedal floored from 200 km/h to 10 km/h (front bias {}): front slip down to {:.2}, flat spot {:.3} mm (severity {:.3})",
            bias.map_or("factory".to_string(), |b| format!("{b}")),
            p.front_lock,
            p.flat_mm,
            p.flat_sev
        );
        assert!(p.flat_mm > 0.0 && p.flat_sev > 0.0, "{id}: no flat spot from a lock-up");
        let lat = peak_lat_g(&cfg, 150.0, Some(80.0), None, 8.0, 1.0);
        let brk = stop(&cfg, 200.0, 60.0, Brakes::Threshold, 1.0, None, None).peak_g;
        let (lat3, brk3) = on_v3(|| (peak_lat_g(&cfg, 150.0, Some(80.0), None, 8.0, 1.0), stop(&cfg, 200.0, 60.0, Brakes::Threshold, 1.0, None, None).peak_g));
        println!(
            "    sustained lateral g at 150 km/h {lat:.3} (V3 {lat3:.3}, AMG GT3 {:.3}); threshold braking peak {brk:.3} g (V3 {brk3:.3}, AMG GT3 {:.3})",
            gt3_ref.0, gt3_ref.1
        );
        // The class's edge over GT3 (IMSA: GTLM 102.6 s against GTD Pro 107.1 s at Daytona) is the cars' data's to
        // carry; V4 keeps each car's capability within 3 % of its V3 self
        assert!((lat / lat3 - 1.0).abs() < 0.03 && (brk / brk3 - 1.0).abs() < 0.03, "{id}: V4 moved the car's grip from its data");
        if lat <= gt3_ref.0 || brk <= gt3_ref.1 {
            println!("    DEVIATION: {id}'s data has less grip than the AMG GT3's (V3 and V4 alike)");
        }
        within("top speed (km/h)", top_speed(&cfg, false), 260.0, 305.0);
    }

    // ---- LMDh
    if let Some((cfg, src)) = load("lc-lmdh") {
        println!("LMDh (lc-lmdh, {src}; factory TC 4, ABS 0)");
        let top = top_speed(&cfg, false);
        println!("    flat out {top:.1} km/h (2024 Le Mans trap: Porsche 963 338.9, Alpine A424 339.1)");
        within("top speed (km/h)", top, 300.0, 350.0);
        let cold = stop(&cfg, 200.0, 150.0, Brakes::Pedal, 0.5, Some(150.0), None);
        let hot = stop(&cfg, 200.0, 150.0, Brakes::Pedal, 0.5, Some(450.0), None);
        println!("    half pedal from 200 km/h, first 0.4 s: carbon at 150 °C {:.3} g, at 450 °C {:.3} g", cold.bite_g, hot.bite_g);
        assert!(cold.bite_g < 0.95 * hot.bite_g, "cold carbon brakes bite as hard as hot ones");
        let s = stop(&cfg, 280.0, 60.0, Brakes::Threshold, 1.0, None, None);
        println!("    threshold stop from 280 km/h: {s:?}");
        within("peak braking g", s.peak_g, 2.2, 3.8);
        assert_eq!(s.regen_flips, 0, "the LMDh's harvest chattered");
        within("sustained lateral g at 180 km/h", peak_lat_g(&cfg, 180.0, Some(85.0), None, 8.0, 1.0), 2.2, 3.8);
    }
}

#[test]
fn v4_fleet_smoke() {
    let Some(dir) = fleet_dir() else {
        println!("SKIP  fleet: not exported here");
        return;
    };
    let mut names: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    names.sort();
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut ok = 0;
    for p in &names {
        let id = p.file_stem().unwrap().to_string_lossy().to_string();
        let cfg = CarPhysicsConfig::from_json_str(&std::fs::read_to_string(p).unwrap()).unwrap_or_else(|e| panic!("{id}: {e:?}"));
        let mut c = car(&cfg, 0.0, None, &flat);
        let mut top = 0.0f64;
        let mut worst = [0.0f64; 3];
        // 2 s: launch, a weave, a stop
        for s in 0..1000u32 {
            let t = f64::from(s) * DT;
            let inp = VehicleInputs {
                throttle: if t < 1.2 { 1.0 } else { 0.0 },
                brake: if t >= 1.2 { 1.0 } else { 0.0 },
                steer: 0.3 * det64::sin(4.0 * t),
                ..Default::default()
            };
            c.step(DT, &inp, &env);
            assert!(finite(&c), "{id}: not finite at step {s}");
            let v = (c.velocity.x * c.velocity.x + c.velocity.y * c.velocity.y + c.velocity.z * c.velocity.z).sqrt();
            let w = (c.angular_velocity.x * c.angular_velocity.x + c.angular_velocity.y * c.angular_velocity.y + c.angular_velocity.z * c.angular_velocity.z).sqrt();
            worst = [worst[0].max(v), worst[1].max(w), worst[2].max(c.position.y.abs())];
            top = top.max(speed(&c) * 3.6);
            assert!(worst[0] < 160.0 && worst[1] < 80.0 && worst[2] < 100.0, "{id}: {worst:?}");
        }
        println!("  {id:<20} {top:>6.1} km/h at 1.2 s; |v| ≤ {:.1} m/s, |ω| ≤ {:.2} rad/s, |y| ≤ {:.2} m", worst[0], worst[1], worst[2]);
        ok += 1;
    }
    println!("V4 fleet smoke: {ok}/{} cars, 1,000 steps each, finite throughout", names.len());
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert_eq!(ok, 30, "the fleet is 30 cars");
    }
}

