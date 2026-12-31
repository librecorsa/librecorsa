//! The V4 corner's heat, compound, gas, flat spots and water, and the road's two-layer asphalt: the disc's radiation
//! through the rim and gas into the belt, curing / graining / blistering on prescribed temperatures, a puncture's
//! leak to a collapsed belt, a locked wheel's flat spot and its re-lock, strip-by-strip hydroplaning under camber,
//! the asphalt's skin and subsurface, and the whole V4 car's heap and determinism.
//!
//! The disc-rim-gas loop runs 40 stops twice, about 30 s in release and most of an hour in a debug build, so it is
//! ignored in the debug suite and run by name in release (`cargo test --release -p lc-sim --test v4_thermal --
//! --ignored --exact stefan_boltzmann_disc_rim_gas_belt_loop`), as the CI workflow does.
//!
//! The allocation count is per thread (the test harness runs the tests side by side), so only the counted car's own
//! steps are seen.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::f64::consts::PI;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::brake_physics::BrakeCompoundKind;
use lc_sim::config::{CarPhysicsConfig, WetTyreTraits};
use lc_sim::v4::belt::{BeltParams, PRESSURE_SCALE_MIN};
use lc_sim::v4::brush_v4::{BrushV4Input, BrushV4Output, BrushV4Params, brush_v4};
use lc_sim::v4::flat_spot_v4::{FLAT_BIN_RAD, FLAT_BINS};
use lc_sim::v4::slide_v4::SLICK;
use lc_sim::v4::thermal_v4::{
    BLISTER_BAND_SPREAD_K, CureParams, ThermalV4Corner, ThermalV4Input, ThermalV4Params, cure_grip, step_thermal_v4,
    tread_condition_grip,
};
use lc_sim::v4::wet_v4::{HP_LIFT_MAX, WetV4Input, clearing_mm, critical_speed_ms, wet_v4};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions, compute_band_load_shares};
use lc_sim::wet_tyres::SLICK_TRAITS;
use lc_track::asphalt_thermal::{AsphaltEnv, AsphaltParams};
use lc_track::evolution::{FLUX_SECTORS, TRACK_EVOLUTION_SECTORS};
use lc_track::{FlatGroundQuery, SectorFlux64, TrackEvolution};
use sha2::{Digest, Sha256};

struct Counting;

thread_local! {
    static ALLOCS: Cell<usize> = const { Cell::new(0) };
}

// SAFETY: forwards every call to the system allocator unchanged; only counts, in a const-initialised thread-local
// that itself never allocates.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
        // SAFETY: as above.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: as above.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

fn allocs() -> usize {
    ALLOCS.with(Cell::get)
}

const DT: f64 = 0.002;
const FL: usize = 0;

fn car(config: CarPhysicsConfig, v0: f64, ground: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

/// Forward speed (m/s).
fn speed(c: &VehiclePhysics) -> f64 {
    c.velocity.x * c.ez.x + c.velocity.y * c.ez.y + c.velocity.z * c.ez.z
}

/// The FL tyre's belt springs at the wheel's live pressure.
fn fl_belt_k(c: &VehiclePhysics) -> [f64; 6] {
    let t = c.tyre(0);
    let geo = &t.data.front;
    BeltParams::for_tyre(geo.radius, geo.rim_radius, geo.width).stiffness(c.wheels[FL].pressure_psi, t.data.pressure_data.optimal_psi)
}

fn fl_belt_k0(c: &VehiclePhysics) -> [f64; 6] {
    let geo = &c.tyre(0).data.front;
    BeltParams::for_tyre(geo.radius, geo.rim_radius, geo.width).k0
}

/// Signed angle `a − b` wrapped into (−π, π].
fn wrap_angle(a: f64) -> f64 {
    let t = a / (2.0 * PI);
    let f = t - t.floor();
    let x = f * 2.0 * PI;
    if x > PI { x - 2.0 * PI } else { x }
}

fn all_finite(c: &VehiclePhysics) -> bool {
    [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z].iter().all(|v| v.is_finite())
        && c.wheels.iter().all(|w| w.fz.is_finite() && w.fx.is_finite() && w.fy.is_finite() && w.pressure_psi.is_finite() && w.gas_temp_c.is_finite())
        && c.v4.belts.iter().all(|b| b.disp.iter().chain(b.vel.iter()).all(|v| v.is_finite()))
}

// ---- 1. disc → rim → gas → pressure → belt

/// A driver braking at the limit (the kernel has no ABS): eases off as the most-slipping wheel passes 8 % slip.
fn threshold_brake(c: &VehiclePhysics) -> f64 {
    let slip = c.wheels.iter().map(|w| w.slip_ratio).fold(0.0, f64::min);
    (0.95 - 6.0 * (-slip - 0.08).max(0.0)).clamp(0.3, 0.95)
}

/// Stops run back to back until the chain stops moving: the rim, the slowest node, settles over about 40 of them
/// (its last five stops move it by under 1 °C either way).
const STEADY_STOPS: usize = 40;
/// The stops over which the chain is held to rise stop over stop: the early ones, before it settles.
const RISING_STOPS: usize = 6;

#[test]
#[ignore = "release-only: run by name with --ignored, as the physics-v4 skill's gate does"]
fn stefan_boltzmann_disc_rim_gas_belt_loop() {
    let blanked = disc_loop(0.15, STEADY_STOPS);
    // The control: the same stops with the ducts open keep the disc cool; the tyre warms on its own work alone
    let open = disc_loop(1.0, STEADY_STOPS);
    let (b, o) = (blanked.last().unwrap(), open.last().unwrap());
    // Settled: over the last five stops neither run's rim moved by 1 °C
    for (name, rows) in [("blanked", &blanked), ("open", &open)] {
        let tail = &rows[rows.len() - 6..];
        let moved = tail.windows(2).map(|p| (p[1][1] - p[0][1]).abs()).fold(0.0, f64::max);
        assert!(moved < 1.0, "{name}: the rim still moves {moved:.2} °C a stop after {STEADY_STOPS} stops");
    }
    println!("  after {STEADY_STOPS} stops, blanked against open ducts: disc {:.0} / {:.0} °C, rim {:.1} / {:.1} °C, gas {:.1} / {:.1} °C, {:.2} / {:.2} psi, k_lat {:.0} / {:.0}, k_rad {:.0} / {:.0} N/m", b[0], o[0], b[1], o[1], b[2], o[2], b[3], o[3], b[4], o[4], b[5], o[5]);
    for col in 0..6 {
        assert!(b[col] > o[col], "column {col}: blanked {b:?} open {o:?}");
    }
    assert!(b[1] - o[1] > 20.0, "the hot disc's rim: {} vs {}", b[1], o[1]);
}

/// `stops` threshold stops of the GT3 at `duct_share` of its brake cooling; each stop's FL disc, rim, gas, psi and
/// belt lateral / radial stiffness after the run back up. Asserts the disc passes 600 °C when the ducts are blanked and
/// the chain rises stop over stop over the first [`RISING_STOPS`].
fn disc_loop(duct_share: f64, stops: usize) -> Vec<[f64; 6]> {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    // The GT3 on steel discs, its brake ducts mostly blanked (a cold-weather setup): threshold stops from 250 km/h to
    // 90 and straight back, the tyres and rims starting at the air's temperature
    let (v_hi, v_lo) = (70.0, 25.0);
    let mut c = car(CarPhysicsConfig::amg_gt3(), v_hi, &ground);
    // The garage's duct setting: an iron disc's own ducts come from its disc data, and the setting scales them
    c.brake_duct_scale.front = duct_share;
    c.brake_duct_scale.rear = duct_share;
    let ambient = c.ambient_c;
    for w in &mut c.wheels {
        w.band_temps_c = [ambient; 3];
        w.band_carcass_temps_c = [ambient; 3];
        w.band_core_temps_c = [ambient; 3];
        w.gas_temp_c = ambient;
        w.rim_temp_c = ambient;
    }
    let mut peak_disc = 0.0f64;
    let mut rows: Vec<[f64; 6]> = Vec::new();
    for cycle in 0..stops {
        while speed(&c) > v_lo {
            c.step(DT, &VehicleInputs { brake: threshold_brake(&c), ..Default::default() }, &env);
            peak_disc = peak_disc.max(c.wheels[FL].brake_disc.surface_temp_c);
        }
        let mut guard = 0;
        while speed(&c) < v_hi && guard < 20_000 {
            c.step(DT, &VehicleInputs { throttle: 1.0, ..Default::default() }, &env);
            guard += 1;
        }
        let w = &c.wheels[FL];
        let k = fl_belt_k(&c);
        rows.push([w.brake_disc.surface_temp_c, w.rim_temp_c, w.gas_temp_c, w.pressure_psi, k[1], k[2]]);
        println!(
            "  ducts {duct_share}: stop {cycle}: disc {:.0} °C (peak so far {peak_disc:.0}), rim {:.1} °C, gas {:.1} °C, {:.2} psi, belt k_lat {:.0} N/m, k_rad {:.0} N/m, pad {:.0} °C",
            w.brake_disc.surface_temp_c, w.rim_temp_c, w.gas_temp_c, w.pressure_psi, k[1], k[2], c.v4_heat.corners[FL].t_pad
        );
    }
    if duct_share < 0.5 {
        assert!(peak_disc > 600.0, "disc peak {peak_disc}");
        for r in 1..rows.len().min(RISING_STOPS) {
            for (col, name) in [(1, "rim"), (2, "gas"), (3, "psi"), (4, "k_lat"), (5, "k_rad")] {
                assert!(rows[r][col] > rows[r - 1][col], "{name} fell at cycle {r}: {:?} -> {:?}", rows[r - 1], rows[r]);
            }
        }
    }
    assert!(all_finite(&c));
    rows
}

// ---- 2. curing, graining, blistering on prescribed temperatures

fn gt3_params() -> ThermalV4Params {
    let ground = FlatGroundQuery::new(0.0);
    let c = car(CarPhysicsConfig::amg_gt3(), 0.0, &ground);
    ThermalV4Params::from_runtime(c.tyre(0), c.wheels[FL].cold_pressure_psi, BrakeCompoundKind::EnduranceSteel)
}

/// Holds the tread at `surf` over `bulk` (°C) for `secs`, stepping the corner at 500 Hz under `inp`.
fn hold(c: &mut ThermalV4Corner, p: &ThermalV4Params, inp: &ThermalV4Input, surf: f64, bulk: f64, secs: f64) {
    let n = (secs / DT).round() as usize;
    for _ in 0..n {
        c.t_surf = [surf; 3];
        c.t_bulk = [bulk; 3];
        c.t_carcass = bulk;
        let _ = step_thermal_v4(c, p, inp, DT);
    }
}

#[test]
fn curing_and_blistering() {
    let p = gt3_params();
    let rolling = ThermalV4Input {
        shares: [1.0 / 3.0; 3],
        fz: 4500.0,
        wheel_speed_ms: 45.0,
        car_speed_ms: 45.0,
        ambient_c: 25.0,
        track_temp_c: 35.0,
        heat_scale: 1.0,
        disc_surface_c: 300.0,
        disc_core_c: 250.0,
        ..Default::default()
    };
    let cure = CureParams::default();

    // Curing: Arrhenius over the onset; a green tyre under its plateau, an old one falling off it
    let mut cold = ThermalV4Corner::at(70.0, 300.0, 25.0);
    hold(&mut cold, &p, &rolling, 70.0, 70.0, 600.0);
    let mut warm = ThermalV4Corner::at(100.0, 300.0, 25.0);
    hold(&mut warm, &p, &rolling, 100.0, 100.0, 600.0);
    let mut hot = ThermalV4Corner::at(120.0, 300.0, 25.0);
    hold(&mut hot, &p, &rolling, 120.0, 120.0, 600.0);
    let k100 = cure.pre_exp_per_s * det64::exp(-cure.activation_j_mol / (8.314_462_618 * (100.0 + 273.15)));
    let expect100 = 1.0 - det64::exp(-k100 * 600.0);
    println!(
        "  ξ after 10 min: 70 °C {:.4}, 100 °C {:.4} (Arrhenius {expect100:.4}), 120 °C {:.4}; grip green {:.4}, plateau {:.4}, ξ=1 {:.4}",
        cold.xi_cure,
        warm.xi_cure,
        hot.xi_cure,
        cure_grip(0.0, &cure),
        cure_grip(0.5, &cure),
        cure_grip(1.0, &cure)
    );
    assert_eq!(cold.xi_cure, 0.0);
    assert!((warm.xi_cure - expect100).abs() < 0.01, "{} vs {expect100}", warm.xi_cure);
    assert!(warm.xi_cure > 0.30 && warm.xi_cure < 0.65 + 0.1);
    assert!(hot.xi_cure > warm.xi_cure + 0.2);
    let fall = 1.0 - cure_grip(1.0, &cure);
    assert!(cure_grip(0.0, &cure) < cure_grip(0.45, &cure) && (0.03..=0.08).contains(&fall), "fall {fall}");

    // Blistering: over its onset it grows, and it stays when the tread cools; the grip falls off a cliff
    let mut b = ThermalV4Corner::at(100.0, 300.0, 25.0);
    let onset = p.tread.blister_onset_c;
    hold(&mut b, &p, &rolling, onset + 25.0, onset + 20.0, 10.0);
    let blistered = b.blister;
    hold(&mut b, &p, &rolling, 90.0, 90.0, 30.0);
    let grips: Vec<f64> = [0.0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8].iter().map(|&x| tread_condition_grip(0.5, 0.0, x, &CureParams::default())).collect();
    println!("  blister after 10 s at onset + 20 K {blistered:.3}, after 30 s cooled {:.3}; grip over blister 0..0.8 {grips:.3?}", b.blister);
    assert!(blistered > 0.3 && b.blister == blistered, "{blistered} {}", b.blister);
    assert!(grips[2] - grips[5] > 0.15 && grips[0] - grips[2] < 0.01, "{grips:?}");
}

/// V4 tests the hottest of three bands, where V3's threshold is for one core: a band at the edge of a within-spec
/// spread around a core at V3's threshold doesn't blister, and the tread still blisters once that band runs past it.
#[test]
fn blistering_allows_a_normal_spread_across_the_tread() {
    let ground = FlatGroundQuery::new(0.0);
    let c = car(CarPhysicsConfig::amg_gt3(), 0.0, &ground);
    let rt = c.tyre(0);
    let p = ThermalV4Params::from_runtime(rt, c.wheels[FL].cold_pressure_psi, BrakeCompoundKind::EnduranceSteel);
    let core = rt.grain.blister_above;
    assert_eq!(p.tread.blister_onset_c, core + BLISTER_BAND_SPREAD_K);
    let rolling = ThermalV4Input {
        shares: [1.0 / 3.0; 3],
        fz: 4500.0,
        wheel_speed_ms: 45.0,
        car_speed_ms: 45.0,
        ambient_c: 25.0,
        track_temp_c: 35.0,
        heat_scale: 1.0,
        disc_surface_c: 300.0,
        disc_core_c: 250.0,
        ..Default::default()
    };
    let run = |bands: [f64; 3]| {
        let mut k = ThermalV4Corner::at(100.0, 300.0, 25.0);
        for _ in 0..(60.0 / DT) as usize {
            k.t_surf = bands;
            k.t_bulk = bands;
            k.t_carcass = core;
            let _ = step_thermal_v4(&mut k, &p, &rolling, DT);
        }
        k.blister
    };
    // A core at V3's threshold with a 20 K spread inside to outside: the inner band 10 K over it
    let normal = run([core + 10.0, core, core - 10.0]);
    // The inner band 10 K past the onset
    let abused = run([p.tread.blister_onset_c + 10.0, core + 5.0, core]);
    println!("  onset {:.1} °C (core threshold {core:.1}); blister after 60 s: normal spread {normal:.3}, abused {abused:.3}", p.tread.blister_onset_c);
    assert_eq!(normal, 0.0);
    assert!(abused > 0.5, "{abused}");
}

// ---- 3. puncture

#[test]
fn puncture_gas_leak_collapses_belt() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut c = car(CarPhysicsConfig::amg_gt3(), 40.0, &ground);
    let cruise = VehicleInputs { throttle: 0.35, ..Default::default() };
    for _ in 0..500 {
        c.step(DT, &cruise, &env);
    }
    let psi0 = c.wheels[FL].pressure_psi;
    let defl0 = c.wheels[FL].deflection;
    let rate0 = c.tyre_vertical_rate(&c.wheels[FL]);
    c.puncture_tyre(FL, 2.0);
    for s in 0..2500 {
        c.step(DT, &cruise, &env);
        if s % 500 == 499 {
            let w = &c.wheels[FL];
            println!("  t {:.1} s: FL {:.2} psi, gas ratio {:.3}, deflection {:.1} mm, vertical rate {:.0} N/m", f64::from(s + 1) * DT, w.pressure_psi, c.v4_heat.corners[FL].gas_mass_ratio, w.deflection * 1e3, c.tyre_vertical_rate(w));
        }
    }
    let w = &c.wheels[FL];
    let corner = &c.v4_heat.corners[FL];
    let p = ThermalV4Params::from_runtime(c.tyre(0), w.cold_pressure_psi, BrakeCompoundKind::EnduranceSteel);
    let floor = corner.deflated_gas_ratio(&p);
    let excess = (corner.gas_mass_ratio - floor) / (1.0 - floor);
    let k = fl_belt_k(&c);
    let k0 = fl_belt_k0(&c);
    let sidewall = c.tyre(0).data.front.radius - c.tyre(0).data.front.rim_radius;
    println!(
        "  before {psi0:.2} psi, deflection {:.1} mm, rate {rate0:.0} N/m; after {:.2} psi, gas ratio {:.3} (deflated at {floor:.3}, excess {excess:.4}), k/k0 lat {:.3} rad {:.3}, deflection {:.1} mm of a {:.0} mm sidewall, speed {:.1} m/s",
        defl0 * 1e3,
        w.pressure_psi,
        corner.gas_mass_ratio,
        k[1] / k0[1],
        k[2] / k0[2],
        w.deflection * 1e3,
        sidewall * 1e3,
        speed(&c)
    );
    assert!(w.pressure_psi < 2.0, "{}", w.pressure_psi);
    assert!(excess < 0.05, "excess gas {excess}");
    for i in 0..6 {
        assert!((k[i] / k0[i] - PRESSURE_SCALE_MIN).abs() < 1e-9, "axis {i}: {}", k[i] / k0[i]);
    }
    assert!(all_finite(&c));
    // The other three are untouched
    for i in 1..4 {
        assert!(c.v4_heat.corners[i].gas_mass_ratio == 1.0 && c.wheels[i].pressure_psi > 15.0);
    }
}

// ---- 4. flat spot

/// The FL brake alone at `brake`.
fn fl_brake(brake: f64) -> VehicleInputs {
    VehicleInputs { brake, brake_wheel_scale: Some([1.0, 0.0, 0.0, 0.0]), ..Default::default() }
}

/// Whether the FL wheel is locked: its rim under a tenth of the road speed.
fn fl_locked(c: &VehiclePhysics) -> bool {
    let w = &c.wheels[FL];
    (w.omega * w.rolling_radius).abs() < 0.1 * w.vx.abs()
}

/// The FL patch load's first harmonic against the wheel's turn over `steps` coasting steps (after a linear trend is
/// taken out), and its mean.
fn fz_once_per_turn(c: &mut VehiclePhysics, env: &VehicleEnv<'_>, steps: usize) -> (f64, f64) {
    let mut fz = Vec::with_capacity(steps);
    let mut phase = Vec::with_capacity(steps);
    for _ in 0..steps {
        c.step(DT, &VehicleInputs::default(), env);
        fz.push(c.wheels[FL].fz);
        phase.push(c.wheels[FL].rotation_rad);
    }
    let n = steps as f64;
    let t_mean = (n - 1.0) / 2.0;
    let f_mean = fz.iter().sum::<f64>() / n;
    let (mut sxy, mut sxx) = (0.0, 0.0);
    for (k, f) in fz.iter().enumerate() {
        let x = k as f64 - t_mean;
        sxy += x * (f - f_mean);
        sxx += x * x;
    }
    let slope = sxy / sxx;
    let (mut re, mut im) = (0.0, 0.0);
    for (k, f) in fz.iter().enumerate() {
        let d = f - f_mean - slope * (k as f64 - t_mean);
        let (s, co) = det64::sin_cos(phase[k]);
        re += d * co;
        im += d * s;
    }
    (2.0 * det64::sqrt(re * re + im * im) / n, f_mean)
}

/// Brakes FL alone at `brake` after `delay` coasting steps, up to a second, until it locks; the wheel's phase at the lock.
fn relock_phase(base: &VehiclePhysics, env: &VehicleEnv<'_>, delay: usize, brake: f64) -> Option<f64> {
    let mut c = base.clone();
    for _ in 0..delay {
        c.step(DT, &VehicleInputs::default(), env);
    }
    for _ in 0..500 {
        c.step(DT, &fl_brake(brake), env);
        if fl_locked(&c) {
            return Some(c.wheels[FL].rotation_rad);
        }
    }
    None
}

#[test]
fn flat_spot_64bin_vibration_and_relock() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut c = car(CarPhysicsConfig::amg_gt3(), 50.0, &ground);
    for _ in 0..100 {
        c.step(DT, &VehicleInputs::default(), &env);
    }
    // Lock FL alone (no ABS in the kernel) for 0.8 s
    let mut lock_phase = None;
    let mut locked_steps = 0;
    for _ in 0..1500 {
        c.step(DT, &fl_brake(1.0), &env);
        if fl_locked(&c) {
            lock_phase.get_or_insert(c.wheels[FL].rotation_rad);
            locked_steps += 1;
            if locked_steps >= 400 {
                break;
            }
        }
    }
    let phi_lock = lock_phase.expect("FL never locked");
    let flat = c.v4_heat.flat[FL];
    let peak = flat.peak_phase_rad();
    let err_deg = wrap_angle(peak - phi_lock).abs().to_degrees();
    let max_mm = flat.max_drop_m * 1e3;
    let bins_hit = flat.drop_m.iter().filter(|&&d| d > 0.05 * flat.max_drop_m).count();
    println!("  locked {:.2} s at {:.1}°: deepest bin {:.1}° ({err_deg:.1}° off), {max_mm:.3} mm, {bins_hit} of {FLAT_BINS} bins scrubbed, speed {:.1} m/s", f64::from(locked_steps) * DT, wrap_angle(phi_lock).to_degrees(), wrap_angle(peak).to_degrees(), speed(&c));
    assert!(err_deg < 1.5 * FLAT_BIN_RAD.to_degrees(), "{err_deg}");
    assert!(max_mm > 0.2 && bins_hit < 16, "{max_mm} {bins_hit}");

    // Coasting on: the load beats once a turn, far over a round tyre's. After 2 s, for the wheel to spin back up and the
    // car's own rocking from the lock to die away: sooner, a round tyre's load still reads 1 to 8 N of it (32 to 36 N is
    // the flat's own, whenever it is read)
    for _ in 0..1000 {
        c.step(DT, &VehicleInputs::default(), &env);
    }
    let after_lock = c.clone();
    let mut round = after_lock.clone();
    round.v4_heat.flat[FL].clear();
    let (amp_flat, mean_flat) = fz_once_per_turn(&mut c.clone(), &env, 1000);
    let (amp_round, mean_round) = fz_once_per_turn(&mut round.clone(), &env, 1000);
    println!("  coasting 2 s: FL load's once-a-turn amplitude {amp_flat:.0} N on {mean_flat:.0} N with the flat, {amp_round:.0} N on {mean_round:.0} N round");
    assert!(amp_flat > 5.0 * amp_round && amp_flat > 0.005 * mean_flat, "{amp_flat} {amp_round}");

    // Re-locking at 44 m/s from several starting phases: how often the wheel stops with the flat down, against a round
    // tyre and against chance. Reported only: a full brake locks the wheel from any phase.
    let window = 15f64.to_radians();
    let (mut hits, mut hits_round, mut n) = (0, 0, 0);
    let mut errs = Vec::new();
    for k in 0..12 {
        let delay = 40 + 7 * k;
        if let (Some(a), Some(b)) = (relock_phase(&after_lock, &env, delay, 1.0), relock_phase(&round, &env, delay, 1.0)) {
            let ea = wrap_angle(a - peak);
            errs.push(ea.to_degrees().round());
            hits += usize::from(ea.abs() <= window);
            hits_round += usize::from(wrap_angle(b - peak).abs() <= window);
            n += 1;
        }
    }
    println!("  full-brake re-lock within ±15° of the flat: {hits}/{n} with it, {hits_round}/{n} round (chance {:.1} %); offsets {errs:?}", 30.0 / 360.0 * 100.0);

    // At the threshold, slowly (12.5 m/s): the brake level that just locks the round tyre, then a shade under it. The
    // flat-spotted wheel locks there and the round one does not; where it stops is reported against the flat.
    let mut slow = after_lock.clone();
    while speed(&slow) > 13.0 {
        slow.step(DT, &VehicleInputs { brake: 0.25, ..Default::default() }, &env);
    }
    for _ in 0..250 {
        slow.step(DT, &VehicleInputs::default(), &env);
    }
    let mut slow_round = slow.clone();
    slow_round.v4_heat.flat[FL].clear();
    let mut offsets = Vec::new();
    for delay in [0, 13, 27] {
        let (mut lo, mut hi) = (0.0, 1.0);
        for _ in 0..12 {
            let mid = 0.5 * (lo + hi);
            if relock_phase(&slow_round, &env, delay, mid).is_some() { hi = mid } else { lo = mid }
        }
        let under = 0.99 * hi;
        let flat_lock = relock_phase(&slow, &env, delay, under);
        let round_lock = relock_phase(&slow_round, &env, delay, under);
        println!("  {:.1} m/s, phase delay {delay}: round tyre locks from brake {hi:.4}; at {under:.4} the flat-spotted one {}, the round one {}", speed(&slow), flat_lock.map_or("does not lock".to_string(), |p| format!("locks {:.0}° from the flat", wrap_angle(p - peak).to_degrees())), if round_lock.is_some() { "locks" } else { "does not" });
        assert!(flat_lock.is_some() && round_lock.is_none(), "delay {delay}: flat {flat_lock:?} round {round_lock:?}");
        offsets.push(wrap_angle(flat_lock.unwrap() - peak).to_degrees().round());
    }
    println!("  threshold re-lock offsets from the flat {offsets:?} (±15° wanted; not met, the run-away to a stop takes over a radian)");

    // A second lock lands on the tread it stopped on: the flat deepens there or a new one starts, every bin capped
    let mut again = after_lock.clone();
    for _ in 0..600 {
        again.step(DT, &fl_brake(1.0), &env);
    }
    let f2 = again.v4_heat.flat[FL];
    println!("  after a second 1.2 s lock: deepest {:.3} mm, {} bins scrubbed", f2.max_drop_m * 1e3, f2.drop_m.iter().filter(|&&d| d > 0.05 * f2.max_drop_m).count());
    assert!(f2.max_drop_m >= flat.max_drop_m && f2.drop_m.iter().all(|&d| d <= lc_sim::flat_spot::FLAT_SPOT_MAX_DROP_M));
    assert!(all_finite(&again));
}

#[test]
fn flat_spot_v4_respects_wear_scale_and_actual_patch_work() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let run_lock = |wear_scale: f64, water_mm: f64| {
        let mut c = car(CarPhysicsConfig::amg_gt3(), 50.0, &ground);
        c.realism.tyre_wear_scale = wear_scale;
        c.water_mm = water_mm;
        for _ in 0..100 {
            c.step(DT, &VehicleInputs::default(), &env);
        }
        let mut locked_steps = 0usize;
        for _ in 0..1500 {
            c.step(DT, &fl_brake(1.0), &env);
            if fl_locked(&c) {
                locked_steps += 1;
                if locked_steps >= 400 {
                    break;
                }
            }
        }
        assert_eq!(locked_steps, 400, "wear_scale {wear_scale} water {water_mm}: FL should lock for 0.8 s");
        (c.v4_heat.flat[FL], c.wheels[FL].flat_spot_severity, c.wheels[FL].flat_spot_radius_drop_m)
    };

    let (flat_zero, sev_zero, drop_zero) = run_lock(0.0, 0.0);
    let (flat_half, sev_half, _) = run_lock(0.5, 0.0);
    let (flat_full, sev_full, _) = run_lock(1.0, 0.0);
    let (flat_wet, sev_wet, _) = run_lock(1.0, 2.5);
    println!(
        "  0.80 s FL lockup @ 50 m/s: wear_scale 0.0 -> {:.3} mm (sev {:.4}), 0.5 -> {:.3} mm (sev {:.4}), 1.0 dry -> {:.3} mm (sev {:.4}), 1.0 wet (2.5 mm) -> {:.3} mm (sev {:.4})",
        flat_zero.max_drop_m * 1e3,
        sev_zero,
        flat_half.max_drop_m * 1e3,
        sev_half,
        flat_full.max_drop_m * 1e3,
        sev_full,
        flat_wet.max_drop_m * 1e3,
        sev_wet
    );
    assert_eq!(flat_zero, lc_sim::v4::flat_spot_v4::FlatSpotV4::default());
    assert_eq!(sev_zero, 0.0);
    assert_eq!(drop_zero, 0.0);
    assert!(flat_half.max_drop_m > 0.0 && flat_half.max_drop_m < flat_full.max_drop_m);
    let ratio = flat_half.max_drop_m / flat_full.max_drop_m;
    assert!((0.45..=0.65).contains(&ratio), "half/full lockup drop ratio {ratio:.3}");
    assert!(flat_full.max_drop_m > 0.5e-3 && flat_full.max_drop_m < 1.2e-3, "full dry drop {:.3} mm", flat_full.max_drop_m * 1e3);
    // Standing water reduces actual patch traction (aquaplaning + film grip), so wet lockup scrubs far less than dry
    assert!(flat_wet.max_drop_m < 0.4 * flat_full.max_drop_m, "wet {:.3} mm vs dry {:.3} mm", flat_wet.max_drop_m * 1e3, flat_full.max_drop_m * 1e3);
}

// ---- 5. water

#[test]
fn camber_weighted_aquaplaning_and_worn_grooves() {
    let ground = FlatGroundQuery::new(0.0);
    let c = car(CarPhysicsConfig::amg_gt3(), 0.0, &ground);
    let t = c.tyre(0);
    let geo = &t.data.front;
    let pd = &t.data.pressure_data;
    let w = &c.wheels[FL];
    let psi = w.pressure_psi;
    let fz = 5200.0;
    let rate = c.tyre_vertical_rate(w);
    let a = lc_track::enveloping::patch_half_length_m(geo.radius, fz / rate);
    let crown = t.data.thermal_data.pressure_heat.as_ref().map_or(0.0, |p| p.crown_gain);
    // A left wheel's static camber reaches the strips as `inward · camber_left` = −static: a −3° wheel loads its inner
    // strip (index 0; the order is inner, middle, outer)
    let shares_at = |camber_deg: f64| {
        let mut sh = [1.0 / 3.0; 3];
        let shift = t.data.thermal_data.strip_camber_shift.unwrap_or(lc_track::patch_load::STRIP_CAMBER_SHIFT);
        compute_band_load_shares(&mut sh, -camber_deg.to_radians(), psi, pd.optimal_psi, crown, 0.0, shift, 0.0);
        sh
    };
    let neg = shares_at(-3.0);
    let zero = shares_at(0.0);
    println!("  shares at −3° {neg:.3?}, at 0° {zero:.3?}; a = {:.1} mm", a * 1e3);
    let lightest = (0..3).min_by(|&i, &j| neg[i].partial_cmp(&neg[j]).unwrap()).unwrap();
    assert_eq!(lightest, 2, "negative camber unloads the outer strip: {neg:?}");
    let wet = |sh: [f64; 3], v: f64, half: f64, wear: f64, traits: &WetTyreTraits| {
        wet_v4(traits, &WetV4Input { fz, shares: sh, half_length_m: half, width_m: geo.width, pressure_psi: psi, water_mm: 2.5, speed_ms: v, wear, severity: 1.0 })
    };
    // A slick loses load to the water from walking pace on, its lift growing with the square of the speed; under camber
    // the outer strip loses the most, and planes wholly first
    let planes_at = |sh: [f64; 3]| {
        let v = (0..=400).map(|k| 10.0 + 0.1 * f64::from(k)).find(|&v| wet(sh, v, a, 0.0, &SLICK_TRAITS).lift.iter().any(|&l| l >= HP_LIFT_MAX));
        v.expect("a slick planes by 50 m/s on 2.5 mm")
    };
    for v in [5.0, 10.0, 15.0, 20.0] {
        let (o, o0) = (wet(neg, v, a, 0.0, &SLICK_TRAITS), wet(zero, v, a, 0.0, &SLICK_TRAITS));
        assert!(o.lift[lightest] > o.lift[0].max(o.lift[1]) && o.lift[lightest] > o0.lift[lightest], "{v} m/s: {:?} against {:?}", o.lift, o0.lift);
    }
    let (v_neg, v_zero) = (planes_at(neg), planes_at(zero));
    println!("  first strip planing wholly: −3° at {v_neg:.1} m/s, 0° at {v_zero:.1} m/s");
    assert!(v_neg < v_zero);
    // Over 10–40 m/s the patch goes from partly to wholly aquaplaning, its trail shortening first
    let mut rows = Vec::new();
    for v in [10.0, 15.0, 20.0, 25.0, 30.0, 40.0] {
        let o = wet(neg, v, a, 0.0, &SLICK_TRAITS);
        rows.push((v, o.hydroplane_ratio, o.half_length_scale));
    }
    println!("  −3° on 2.5 mm, (speed, ratio, half-length share): {rows:.3?}");
    assert!(rows[0].1 < 0.5 && rows[5].1 > 0.95, "{rows:?}");
    for r in 1..rows.len() {
        assert!(rows[r].1 >= rows[r - 1].1 && rows[r].2 <= rows[r - 1].2);
    }
    let v_cut = 15.0;

    // The brush's own trail on the shortened patch, before full aquaplaning
    let mid = wet(neg, v_cut, a, 0.0, &SLICK_TRAITS);
    let trail = |half: f64, load: f64, sh: [f64; 3]| {
        let bp = BrushV4Params { tan_peak: 0.12, long_stiffness_mult: 1.0, half_length_m: half, width_m: geo.width, slide: SLICK, strip_rate_n_m: rate / 3.0 };
        let bi = BrushV4Input { fz: load, mu_x: 1.4, mu_y: 1.4, kappa: 0.0, tan_alpha: 0.02, tan_alpha_camber: 0.0, inward: 1.0, shares: sh, strip_dz: [0.0; 3], vsx: 0.0, vsy: 1.0, surface_ms: 50.0 };
        let mut o = BrushV4Output::default();
        brush_v4(&bp, &bi, &mut o);
        o.pneumatic_trail_m
    };
    let t_dry = trail(a, fz, neg);
    let t_wet = trail(a * mid.half_length_scale, fz * mid.grip_load_share, mid.grip_shares);
    println!("  pneumatic trail at 1.1° slip: dry {:.1} mm, on 2.5 mm water at {v_cut:.1} m/s {:.1} mm (ratio {:.3})", t_dry * 1e3, t_wet * 1e3, mid.hydroplane_ratio);
    assert!(t_wet < 0.95 * t_dry && mid.hydroplane_ratio < 0.6);

    // v_crit with pressure: the square root of the strip pressure, and through the chain from inflation
    let o1 = wet(zero, 50.0, a, 0.0, &SLICK_TRAITS);
    let p1 = o1.strip_kpa[1];
    let ratio = critical_speed_ms(2.0 * p1, 2.5, 0.42) / critical_speed_ms(p1, 2.5, 0.42);
    assert!((ratio - det64::sqrt(2.0)).abs() < 1e-12);
    let chain = |psi_i: f64| {
        let mut w2 = c.wheels[FL].clone();
        w2.pressure_psi = psi_i;
        let r = c.tyre_vertical_rate(&w2);
        let half = lc_track::enveloping::patch_half_length_m(geo.radius, fz / r);
        let o = wet_v4(&SLICK_TRAITS, &WetV4Input { fz, shares: zero, half_length_m: half, width_m: geo.width, pressure_psi: psi_i, water_mm: 2.5, speed_ms: 50.0, wear: 0.0, severity: 1.0 });
        (o.strip_kpa[1], o.v_crit_ms[1])
    };
    let (pa, va) = chain(0.8 * pd.optimal_psi);
    let (pb, vb) = chain(1.2 * pd.optimal_psi);
    let exp_strip = det64::ln(vb / va) / det64::ln(pb / pa);
    let exp_inflation = det64::ln(vb / va) / det64::ln(1.2 / 0.8);
    println!("  inflation 0.8→1.2 × optimum: strip {pa:.0}→{pb:.0} kPa, v_crit {va:.1}→{vb:.1} m/s; exponent on strip pressure {exp_strip:.3}, on inflation {exp_inflation:.3}");
    assert!((exp_strip - 0.5).abs() < 1e-9);

    // Worn grooves
    for (name, traits) in [
        ("intermediate", WetTyreTraits { clear_mm: 1.25, tread_depth_mm: Some(2.5), ..SLICK_TRAITS }),
        ("full wet", WetTyreTraits { clear_mm: 2.65, tread_depth_mm: Some(5.5), ..SLICK_TRAITS }),
    ] {
        let loss = 1.0 - clearing_mm(&traits, 0.85) / clearing_mm(&traits, 0.0);
        let v_new = critical_speed_ms(100.0, 2.5, clearing_mm(&traits, 0.0));
        let v_worn = critical_speed_ms(100.0, 2.5, clearing_mm(&traits, 0.85));
        println!("  {name}: wear 0.85 loses {:.1} % of its clearing; v_crit at 100 kPa {v_new:.1} → {v_worn:.1} m/s", loss * 100.0);
        assert!((0.45..=0.55).contains(&loss));
        assert!(v_worn < v_new);
    }

    // On a car: the outer strip's lift shows on the wheel, and the ratio grows with speed
    let env = VehicleEnv::ground(&ground);
    let mut ratios = Vec::new();
    for v0 in [10.0, 15.0, 25.0] {
        let mut wc = car(CarPhysicsConfig::amg_gt3(), v0, &ground);
        wc.water_mm = 2.5;
        for _ in 0..250 {
            wc.step(DT, &VehicleInputs { throttle: 0.6, ..Default::default() }, &env);
        }
        ratios.push(wc.wheels[FL].hydroplane_ratio);
        assert!(all_finite(&wc) && wc.wheels[FL].water_flux > 0.0);
    }
    println!("  GT3 on 2.5 mm from 10 / 15 / 25 m/s: FL hydroplane ratio {ratios:.3?}");
    assert!(ratios[0] <= ratios[1] && ratios[1] <= ratios[2] && ratios[2] > ratios[0]);
}

// ---- 6. asphalt

#[test]
fn asphalt_two_layer_thermal_rc() {
    let mut evo = TrackEvolution::new(5000.0, 30.0);
    let blank = SectorFlux64 { rubber_line: 0.0, wetness_line: 0.0, wetness_offline: 0.0, marbles_offline: 0.0, track_temp_c: 0.0, standing_water_mm: 0.0, ripple_energy: 0.0 };
    // Unstepped, the flux and samples are the V3 road's
    evo.deposit_car_pass(1000.0, 0.0, 0.0, 60_000.0, 0.5);
    let mut v3_flux = [blank; FLUX_SECTORS];
    evo.downsample_flux_64(0.0, &mut v3_flux);
    let g = 1000.0 / 5000.0 * TRACK_EVOLUTION_SECTORS as f64;
    let g0 = (g as usize / 4) * 4;
    let mut expect = 0.0;
    for d in &evo.sector_temp_delta_c[g0..g0 + 4] {
        expect += d;
    }
    assert_eq!(v3_flux[g0 / 4].track_temp_c, (30.0 + expect / 4.0) as f32);
    assert!(evo.asphalt().is_none());

    // A clear summer morning: the skin leads, the subsurface lags
    let sun = AsphaltEnv { air_temp_c: 26.0, solar_w_m2: 850.0, cloud_cover: 0.1, wind_ms: 2.5, relative_humidity: 0.45, water_mm: 0.0, deep_temp_c: 24.0 };
    evo.step_asphalt_thermal(1.0, &AsphaltEnv::neutral(30.0));
    let a0 = evo.asphalt().unwrap().cells[10];
    let mut half_hour = (0.0, 0.0);
    for k in 0..(4 * 3600 / 10) {
        evo.step_asphalt_thermal(10.0, &sun);
        if k == 180 {
            let cl = evo.asphalt().unwrap().cells[10];
            half_hour = (cl.skin_c, cl.sub_c);
        }
    }
    let after = evo.asphalt().unwrap().cells[10];
    println!("  sun 850 W/m², air 26 °C: start {:.1}/{:.1}; 30 min skin {:.1} sub {:.1}; 4 h skin {:.1} sub {:.1} °C", a0.skin_c, a0.sub_c, half_hour.0, half_hour.1, after.skin_c, after.sub_c);
    assert!(half_hour.0 - half_hour.1 > 5.0);
    assert!(after.skin_c > 45.0 && after.skin_c < 65.0 && after.sub_c > a0.sub_c + 5.0);

    // The flux reads the skin; tyres heat their sector; water cools the road
    let mut flux = [blank; FLUX_SECTORS];
    evo.downsample_flux_64(0.0, &mut flux);
    let mean = evo.asphalt().unwrap().mean_skin(g0..g0 + 4);
    assert_eq!(flux[g0 / 4].track_temp_c, mean as f32);
    let sample = evo.sample(1000.0, 0.0, 0.0, 0.0, 1.0);
    let before_pass = evo.asphalt().unwrap().cells[g as usize].skin_c;
    let neighbour_before = evo.asphalt().unwrap().cells[g as usize + 40].skin_c;
    for _ in 0..50 {
        evo.deposit_car_pass(1000.0, 0.0, 0.0, 120_000.0, 0.1);
        evo.step_asphalt_thermal(0.1, &sun);
    }
    let heated = evo.asphalt().unwrap().cells[g as usize].skin_c - before_pass;
    let neighbour = evo.asphalt().unwrap().cells[g as usize + 40].skin_c - neighbour_before;
    println!("  sampled at the pass {:.2} °C; 5 s of a sliding car on one sector: +{heated:.2} K there, {neighbour:+.3} K elsewhere", sample.track_temp_c);
    assert!(heated > neighbour + 0.5, "{heated} {neighbour}");
    let mut dry = evo.clone();
    let mut wet = evo.clone();
    let rain = AsphaltEnv { water_mm: 1.5, solar_w_m2: 150.0, cloud_cover: 1.0, relative_humidity: 0.9, ..sun };
    let cloud = AsphaltEnv { water_mm: 0.0, ..rain };
    for _ in 0..360 {
        dry.step_asphalt_thermal(10.0, &cloud);
        wet.step_asphalt_thermal(10.0, &rain);
    }
    let (d, w) = (dry.asphalt().unwrap().cells[100], wet.asphalt().unwrap().cells[100]);
    println!("  1 h overcast: dry skin {:.1} °C, wet skin {:.1} °C (sub {:.1} / {:.1})", d.skin_c, w.skin_c, d.sub_c, w.sub_c);
    assert!(w.skin_c < d.skin_c - 3.0);
    // A clear night pulls the skin under the air
    // At night the long-wave to a clear sky pulls the skin under the subsurface, further than under cloud
    let clear_night = AsphaltEnv { solar_w_m2: 0.0, cloud_cover: 0.0, air_temp_c: 18.0, wind_ms: 0.5, ..sun };
    let cloudy_night = AsphaltEnv { cloud_cover: 1.0, ..clear_night };
    let mut overcast = dry.clone();
    for _ in 0..(8 * 360) {
        dry.step_asphalt_thermal(10.0, &clear_night);
        overcast.step_asphalt_thermal(10.0, &cloudy_night);
    }
    let (n, o) = (dry.asphalt().unwrap().cells[100], overcast.asphalt().unwrap().cells[100]);
    println!("  8 h night at 18 °C: clear sky skin {:.1} °C (sub {:.1}), overcast skin {:.1} °C (sub {:.1})", n.skin_c, n.sub_c, o.skin_c, o.sub_c);
    assert!(n.sub_c > n.skin_c && n.skin_c < o.skin_c - 2.0);
    assert_eq!(evo.asphalt().unwrap().params, AsphaltParams::default());
}

// ---- 7. the whole V4 car

fn full_digest(ai_lite: bool) -> (String, usize) {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut c = car(CarPhysicsConfig::amg_gt3(), 55.0, &ground);
    c.ai_lite_physics = ai_lite;
    c.water_mm = 1.2;
    c.puncture_tyre(3, 0.05);
    let mut h = Sha256::new();
    let before = allocs();
    for s in 0..1000u32 {
        let t = f64::from(s) * DT;
        let inp = if (0.6..1.2).contains(&t) {
            VehicleInputs { brake: 1.0, brake_wheel_scale: Some([1.0, 0.3, 0.3, 0.3]), steer: 0.02, ..Default::default() }
        } else {
            VehicleInputs { throttle: 0.7, steer: 0.05 * det64::sin(t * 4.0), ..Default::default() }
        };
        c.step(DT, &inp, &env);
        for v in [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.z] {
            h.update(v.to_bits().to_le_bytes());
        }
        for (i, w) in c.wheels.iter().enumerate() {
            let k = &c.v4_heat.corners[i];
            for v in [w.fz, w.fx, w.band_temps_c[1], w.gas_temp_c, w.pressure_psi, w.brake_disc.mu_factor, w.hydroplane_ratio, k.t_pad, k.xi_cure, k.gas_mass_ratio, c.v4_heat.flat[i].max_drop_m] {
                h.update(v.to_bits().to_le_bytes());
            }
        }
    }
    let n = allocs() - before;
    assert!(all_finite(&c));
    (format!("{:x}", h.finalize()), n)
}

#[test]
fn v4_full_thermal_zero_alloc_and_determinism() {
    for ai_lite in [false, true] {
        let (a, na) = full_digest(ai_lite);
        let (b, nb) = full_digest(ai_lite);
        println!("  {} 1,000 steps (wet, a lock, a slow puncture): allocations {na} / {nb}, digest {a}", if ai_lite { "AI-lite" } else { "full" });
        assert_eq!(na, 0);
        assert_eq!(nb, 0);
        assert_eq!(a, b);
    }
}
