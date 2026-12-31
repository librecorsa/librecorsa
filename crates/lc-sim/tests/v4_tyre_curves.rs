//! Production V4 tyre-curve and driveline flange-inertia verification:
//! - Registered fleet configs with `curveFullness > 0` clear `fullness` to 0 on V4 so peaks sit at the data's slip
//!   without a pre-peak hump (while V3 retains the TS curve).
//! - Production V4 slick post-peak envelopes: sideways (`level_across = 0.84`), turning/spinning (`level_turning = 0.76`),
//!   locked (`level = 0.70`), and anisotropic combined trail-braking (`30°` and `45°`).
//! - Sustained 2 s sideways slide (`θ = 1.8`) and lockup (`κ = -1`) at 35 m/s through the live V4 thermal solver on dry
//!   tarmac and with live wet WLF + `wet_v4` on wet tarmac.
//! - Combined V4 graining effect (`GRAIN_GRIP_LOSS` peak μ cut + `tan_peak * (1 + grain)` stiffness softening).
//! - Ultra-light driven wheel flange-inertia guard: stability regression and exact rotational inertia conservation.

use std::path::PathBuf;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::brake_physics::BrakeCompoundKind;
use lc_sim::brush_tyre::{BrushTyre, brush_peak_slip_tan};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::tyre_pressure::tyre_cold_pressure_for_gas;
use lc_sim::v4::brush_v4::{BrushV4Input, BrushV4Output, BrushV4Params, brush_v4_curve, force_share};
use lc_sim::v4::driveline_v4::{DrivelineV4Params, DrivelineV4State};
use lc_sim::v4::slide_v4::{SLICK, Slide};
use lc_sim::v4::thermal_v4::{
    CureParams, GRAIN_GRIP_LOSS, ThermalV4Corner, ThermalV4Input, ThermalV4Params, step_thermal_v4, tread_condition_grip,
};
use lc_sim::v4::wet_v4::{WetV4Input, wet_v4};
use lc_sim::vehicle::helpers::{DEG2RAD, GRIP_TEMP_SURFACE_SHARE, RIM_WET_SPRAY_SCALE, TyreAxis, tyre_peak_mu, tyre_pressure_grip};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_sim::wet_tyres::{
    SLICK_TRAITS, evaluate_wlf_grip_multiplier, rim_wet_environment_cooling_wk, surface_wet_multiplier,
    wet_external_gas_cooling_wk, wet_heat_scale, wet_road_cooling_wk, wetness_from_water,
};
use lc_track::FlatGroundQuery;

const EQUAL_SHARES: [f64; 3] = [1.0 / 3.0; 3];
const PATCH_HALF_LEN_M: f64 = 0.085;

fn require_fleet() -> bool {
    std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some()
}

fn fleet_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if dir.is_dir() {
        Some(dir)
    } else {
        assert!(!require_fleet(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        None
    }
}

fn load_fleet_car(id: &str) -> Option<CarPhysicsConfig> {
    let dir = fleet_dir()?;
    let path = dir.join(format!("{id}.json"));
    match std::fs::read_to_string(&path) {
        Ok(json) => Some(CarPhysicsConfig::from_json_str(&json).unwrap_or_else(|e| panic!("{id}: {e:?}"))),
        Err(e) => {
            assert!(!require_fleet(), "LC_SIM_REQUIRE_FLEET set but {} is missing: {e}", path.display());
            None
        }
    }
}

fn make_car(cfg: CarPhysicsConfig, model: PhysicsModel) -> VehiclePhysics {
    let mut opt = VehiclePhysicsOptions::new(cfg);
    opt.model = model;
    VehiclePhysics::new(opt)
}

/// Lift a reset car off the ground so its initial substeps have `rim_damping == 0` before landing.
fn lift_airborne(car: &mut VehiclePhysics, height_m: f64) {
    car.position.y += height_m;
    for w in &mut car.wheels {
        w.hub_y += height_m;
        w.grounded = false;
        w.fz = 0.0;
        w.brake_pressure = 0.0;
    }
}

/// Maximum `curve_fullness` declared across every compound (front and rear) in `cfg`.
fn max_config_fullness(cfg: &CarPhysicsConfig) -> f64 {
    let mut best = 0.0_f64;
    for td in cfg.tyre_compounds.values() {
        best = best.max(td.model_data.curve_fullness.unwrap_or(0.0));
        if let Some(f) = td.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).and_then(|m| m.curve_fullness) {
            best = best.max(f);
        }
    }
    best
}

fn brush_params(bt: &BrushTyre, tan_peak: f64, half_length_m: f64, width_m: f64, slide: Slide, strip_rate_n_m: f64) -> BrushV4Params {
    BrushV4Params { tan_peak, long_stiffness_mult: bt.long_stiffness_mult, half_length_m, width_m, slide, strip_rate_n_m }
}

fn eval_brush(p: &BrushV4Params, bt: &BrushTyre, inp: BrushV4Input) -> BrushV4Output {
    let mut out = BrushV4Output::default();
    brush_v4_curve(p, Some(bt), &inp, &mut out);
    out
}

/// Convert theoretical slips `(sx, sy)` at speed `v` to `(kappa, tan_alpha, vsx, vsy, surface_ms)`.
fn slip_from_theoretical(sx: f64, sy: f64, v: f64) -> (f64, f64, f64, f64, f64) {
    let kappa = sx / (1.0 - sx);
    let tan_alpha = sy * (1.0 + kappa);
    (kappa, tan_alpha, v * kappa, v * tan_alpha, (v * (1.0 + kappa)).max(0.0))
}

/// Pure lateral normalized force `|fy| / (mu_y * fz)` at `u = tan_alpha / tan_peak` with zero sliding speed.
fn pure_lat_shape(b: &BrushTyre, tan_peak: f64, u: f64) -> f64 {
    let p = brush_params(b, tan_peak, PATCH_HALF_LEN_M, 0.30, SLICK, 90_000.0);
    let inp = BrushV4Input { fz: 4500.0, mu_x: 1.6, mu_y: 1.8, tan_alpha: u * tan_peak, inward: -1.0, shares: EQUAL_SHARES, ..Default::default() };
    eval_brush(&p, b, inp).fy.abs() / (inp.mu_y * inp.fz)
}

#[test]
fn registered_high_fullness_configs_clear_fullness_on_v4() {
    let mut configs: Vec<(String, CarPhysicsConfig)> = Vec::new();
    if let Some(dir) = fleet_dir() {
        let mut entries: Vec<PathBuf> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
            .collect();
        entries.sort();
        if require_fleet() {
            assert_eq!(entries.len(), 36, "expected all 36 fleet cars in {}", dir.display());
        }
        for p in entries {
            let id = p.file_stem().unwrap().to_string_lossy().into_owned();
            let json = std::fs::read_to_string(&p).unwrap();
            let cfg = CarPhysicsConfig::from_json_str(&json).unwrap_or_else(|e| panic!("{id}: {e:?}"));
            if max_config_fullness(&cfg) > 0.0 {
                configs.push((id, cfg));
            }
        }
        assert!(configs.len() >= 20, "expected >= 20 registered fleet configs with curveFullness > 0, got {}", configs.len());
    } else {
        let mut cfg = CarPhysicsConfig::amg_gt3();
        for td in cfg.tyre_compounds.values_mut() {
            td.model_data.curve_fullness = Some(0.28);
            if let Some(m) = td.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
                m.curve_fullness = Some(0.28);
            }
        }
        configs.push(("amg-gt3-injected-0.28".to_owned(), cfg));
    }

    for (id, cfg) in &configs {
        let mut v4 = make_car(cfg.clone(), PhysicsModel::V4);
        let mut v3 = make_car(cfg.clone(), PhysicsModel::V3);

        for &comp in cfg.tyre_compounds.keys() {
            let idx4 = v4.tyre_runtimes(comp);
            let idx3 = v3.tyre_runtimes(comp);
            for axle in 0..2 {
                let b4 = v4.tyre_by_compound[idx4].1[axle].brush.expect("registered car uses brush tyre");
                let b3 = v3.tyre_by_compound[idx3].1[axle].brush.expect("registered car uses brush tyre");
                assert_eq!(b4.fullness, 0.0, "{id} {comp:?} axle {axle}: V4 must clear fullness");
                assert!((b4.force_peak_share() - 1.0).abs() < 1e-12, "{id} {comp:?} axle {axle}: V4 peak share must be 1");

                let tp = b4.tan_peak0;
                for u in [0.25, 0.50, 0.75, 1.00] {
                    let got = pure_lat_shape(&b4, tp, u);
                    let want = force_share(u);
                    assert!((got - want).abs() < 1e-9, "{id} {comp:?} axle {axle} u={u}: got {got}, want {want}");
                }
                let max_pre = (1..100).map(|k| pure_lat_shape(&b4, tp, f64::from(k) * 0.01)).fold(0.0, f64::max);
                assert!(max_pre < 1.0, "{id} {comp:?} axle {axle}: V4 must have no pre-peak hump ({max_pre})");

                if b3.fullness > 0.0 {
                    assert!(b3.force_peak_share() < 1.0, "{id}: V3 peak share should sit early for f={}", b3.fullness);
                }
            }
        }
    }
}

#[test]
fn slick_post_peak_sideways_longitudinal_and_combined_curves() {
    let car = make_car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4);
    let rt = car.tyre(0);
    let bt = rt.brush.expect("AMG GT3 front brush");
    assert_eq!(bt.fullness, 0.0);

    let slide = rt.v4_slide.built(car.v4_tyre_construction);
    assert_eq!(slide, SLICK, "AMG GT3 dry slick uses SLICK slide law");
    let fz = 4500.0;
    let mu_x = tyre_peak_mu(rt, fz, TyreAxis::X);
    let mu_y = tyre_peak_mu(rt, fz, TyreAxis::Y);
    let tan_peak = brush_peak_slip_tan(&bt, fz, 1.0, 1.0);
    let peak_x = tan_peak / bt.long_stiffness_mult;
    let bp = brush_params(&bt, tan_peak, PATCH_HALF_LEN_M, rt.data.front.width, slide, 412_000.0 / 3.0);

    let eval = |kappa, tan_alpha, vsx, vsy, surface_ms| {
        eval_brush(&bp, &bt, BrushV4Input { fz, mu_x, mu_y, kappa, tan_alpha, inward: -1.0, shares: EQUAL_SHARES, vsx, vsy, surface_ms, ..Default::default() })
    };

    let thetas = [1.0, 1.5, 2.0, 3.0, 4.0];
    for v in [35.0, 50.0] {
        let (mut prev_lat, mut prev_brk, mut prev_spn) = (2.0, 2.0, 2.0);
        for th in thetas {
            let (k_l, ta_l, vx_l, vy_l, s_l) = slip_from_theoretical(0.0, th * tan_peak, v);
            let n_lat = eval(k_l, ta_l, vx_l, vy_l, s_l).fy.abs() / (mu_y * fz);

            let (k_b, ta_b, vx_b, vy_b, s_b) = slip_from_theoretical(-th * peak_x, 0.0, v);
            let n_brk = eval(k_b, ta_b, vx_b, vy_b, s_b).fx.abs() / (mu_x * fz);
            let n_lck = eval(k_b, ta_b, vx_b, vy_b, 0.0).fx.abs() / (mu_x * fz);

            let (k_d, ta_d, vx_d, vy_d, s_d) = slip_from_theoretical((th * peak_x).min(0.8), 0.0, v);
            let n_spn = eval(k_d, ta_d, vx_d, vy_d, s_d).fx.abs() / (mu_x * fz);

            assert!(n_lat <= prev_lat + 1e-12 && n_brk <= prev_brk + 1e-12 && n_spn <= prev_spn + 1e-12);
            (prev_lat, prev_brk, prev_spn) = (n_lat, n_brk, n_spn);
            if th > 1.0 {
                assert!(n_lat > n_brk, "v={v} th={th}: sideways {n_lat} should exceed braking {n_brk}");
                assert!(n_brk > n_lck, "v={v} th={th}: turning braking {n_brk} should exceed locked {n_lck}");
            }
        }
        assert!(prev_lat > 0.82 && prev_lat < 0.87, "v={v}: sideways theta=4 norm={prev_lat} should sit near level_across=0.84");

        let n_full_lock = eval(-1.0, 0.0, -v, 0.0, 0.0).fx.abs() / (mu_x * fz);
        assert!(n_full_lock > 0.68 && n_full_lock < 0.72, "v={v}: full lock {n_full_lock} should approach SLICK.level=0.70");

        for angle_deg in [30.0_f64, 45.0] {
            let (s, c) = det64::sin_cos(angle_deg * DEG2RAD);
            let s_tot_at_peak = 1.0 / det64::hypot(c / peak_x, s / tan_peak);
            assert!(s_tot_at_peak / tan_peak < 1.0, "long_stiffness_mult > 1 peaks combined slip earlier than pure lateral");

            let mut prev_comb = 2.0;
            for th in thetas {
                let s_tot = th * s_tot_at_peak;
                let (kappa, tan_alpha, vsx, vsy, surf) = slip_from_theoretical(-s_tot * c, s_tot * s, v);
                let o_c = eval(kappa, tan_alpha, vsx, vsy, surf);
                let n_tot = det64::hypot(o_c.fx / (mu_x * fz), o_c.fy / (mu_y * fz));
                assert!(n_tot <= prev_comb + 1e-12);
                prev_comb = n_tot;
                if th > 1.0 {
                    assert!(n_tot > 0.70 && n_tot < 1.0, "v={v} angle={angle_deg} th={th}: norm={n_tot}");
                }
            }
        }
    }
}

#[test]
fn sustained_two_second_slide_and_lock_with_live_thermal_and_wet_wlf() {
    let cfg = CarPhysicsConfig::amg_gt3();
    let car = make_car(cfg.clone(), PhysicsModel::V4);
    let rt = car.tyre(0);
    let bt = rt.brush.expect("AMG GT3 front brush");
    let td = &rt.data;
    let traits = td.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
    let slide_dry = rt.v4_slide.built(car.v4_tyre_construction);
    let (v, fz, start_temp_c, steps) = (35.0, 4500.0, 85.0, 1000usize);
    let cold_psi = tyre_cold_pressure_for_gas(
        td.pressure_data.optimal_psi,
        td.pressure_data.cold_ref_c,
        start_temp_c,
        rt.rim_gas.carcass_volume_stretch_per_psi,
    );
    let tp_v4 = ThermalV4Params::from_runtime(rt, cold_psi, BrakeCompoundKind::EnduranceSteel);
    let (mu_x0, mu_y0) = (tyre_peak_mu(rt, fz, TyreAxis::X), tyre_peak_mu(rt, fz, TyreAxis::Y));
    let tan_peak0 = brush_peak_slip_tan(&bt, fz, 1.0, 1.0);

    let run_2s = |locked: bool, water_mm: f64| -> ((f64, f64, f64), (f64, f64, f64)) {
        let mut corner = ThermalV4Corner::at(start_temp_c, 120.0, td.pressure_data.optimal_psi);
        corner.xi_cure = 0.45;
        let wetness = wetness_from_water(water_mm);
        let slide = slide_dry.at(wetness);
        let (kappa, tan_alpha, vsx, vsy, surface_ms) = if locked {
            (-1.0, 0.0, -v, 0.0, 0.0)
        } else {
            slip_from_theoretical(0.0, 1.8 * tan_peak0, v)
        };
        let v_slide = det64::hypot(vsx, vsy);
        let (mut first, mut last) = (None, None);

        for step in 0..=steps {
            let thermal_raw = (0..3)
                .map(|b| EQUAL_SHARES[b] * rt.thermal.evaluate(corner.t_bulk[b] + GRIP_TEMP_SURFACE_SHARE * (corner.t_surf[b] - corner.t_bulk[b])))
                .sum::<f64>();
            let pressure_grip = tyre_pressure_grip(&td.pressure_data, corner.pressure_psi);
            let cond_grip = tread_condition_grip(corner.xi_cure, corner.grain, corner.blister, &rt.v4_cure);
            let surf_mean = corner.t_surf.iter().sum::<f64>() / 3.0;

            let (wv4_load, wv4_shares, wv4_len, wet_film) = if water_mm > 0.0 {
                let wo = wet_v4(
                    traits,
                    &WetV4Input { fz, shares: EQUAL_SHARES, half_length_m: PATCH_HALF_LEN_M, width_m: td.front.width, pressure_psi: corner.pressure_psi, water_mm, speed_ms: v, wear: 0.0, severity: 1.0 },
                );
                (wo.grip_load_share, wo.grip_shares, wo.half_length_scale, wo.film_grip * surface_wet_multiplier(0.82, wetness, 1.0))
            } else {
                (1.0, EQUAL_SHARES, 1.0, 1.0)
            };

            let wlf_mult = if wetness > 0.0 { evaluate_wlf_grip_multiplier(traits, surf_mean, v_slide, fz, wetness) } else { 1.0 };
            let base = thermal_raw * wlf_mult * pressure_grip * cond_grip * wet_film;
            let tan_peak = brush_peak_slip_tan(&bt, fz, base, corner.pressure_psi / td.pressure_data.optimal_psi);
            let bp = brush_params(&bt, tan_peak, PATCH_HALF_LEN_M * wv4_len, td.front.width, slide, 412_000.0 / 3.0);
            let bo = eval_brush(
                &bp,
                &bt,
                BrushV4Input { fz: fz * wv4_load, mu_x: mu_x0 * base, mu_y: mu_y0 * base, kappa, tan_alpha, inward: -1.0, shares: wv4_shares, vsx, vsy, surface_ms, ..Default::default() },
            );
            let norm_force = if locked { bo.fx.abs() / (mu_x0 * fz) } else { bo.fy.abs() / (mu_y0 * fz) };
            if water_mm > 0.0 {
                assert!((0.84..=1.05).contains(&wlf_mult), "wet WLF out of bounds: {wlf_mult}");
                assert!(norm_force.is_finite() && norm_force > 0.0);
            }
            let sample = (surf_mean, wlf_mult, norm_force);
            first.get_or_insert(sample);
            last = Some(sample);

            if step < steps {
                let mut strip_power_w = bo.strip_power_w;
                if let Some(ph) = &td.thermal_data.pressure_heat {
                    let scale = (1.0 - ph.slip_gain * (corner.pressure_psi / td.pressure_data.optimal_psi - 1.0)).max(0.0);
                    strip_power_w.iter_mut().for_each(|p| *p *= scale);
                }
                let tinp = ThermalV4Input {
                    strip_power_w,
                    shares: EQUAL_SHARES,
                    fz,
                    wheel_speed_ms: if locked { 0.0 } else { v },
                    car_speed_ms: v,
                    ambient_c: 22.0,
                    track_temp_c: 30.0,
                    heat_scale: wet_heat_scale(traits, wetness),
                    road_extra_wk: wet_road_cooling_wk(wetness, v) * rt.thermal_size,
                    carcass_extra_wk: wet_external_gas_cooling_wk(wetness, v) * rt.thermal_size,
                    rim_extra_wk: RIM_WET_SPRAY_SCALE * rim_wet_environment_cooling_wk(wetness, v),
                    disc_surface_c: 120.0,
                    disc_core_c: 120.0,
                    brake_power_w: 0.0,
                };
                let _ = step_thermal_v4(&mut corner, &tp_v4, &tinp, FIXED_DT);
            }
        }
        (first.unwrap(), last.unwrap())
    };

    let ((ds0_t, _, ds0_f), (ds2_t, ds2_wlf, ds2_f)) = run_2s(false, 0.0);
    let ((_, _, dl0_f), (dl2_t, _, dl2_f)) = run_2s(true, 0.0);
    let (_, (_, _, ws2_f)) = run_2s(false, 0.8);
    let (_, (_, _, wl2_f)) = run_2s(true, 0.8);

    assert!(ds2_t > ds0_t + 8.0, "2 s slide must heat tread surface: {ds0_t} -> {ds2_t}");
    assert!(ds2_f > 0.85 && ds2_f <= ds0_f, "dry 2 s slide norm_force={ds2_f}");
    assert_eq!(ds2_wlf, 1.0, "dry V4 does not apply wet WLF");
    assert!(dl2_t > ds2_t, "locked wheel heats surface more than theta=1.8 slide");
    assert!(dl2_f < ds2_f && dl2_f > 0.55 && dl2_f <= dl0_f, "dry 2 s lock norm_force={dl2_f}");
    assert!(ws2_f < ds2_f && wl2_f < dl2_f);

    // Full VehiclePhysics V4 dry lockup must leave band_flash_c == 0 (no V3 dry-WLF flash stacking)
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut vp = make_car(cfg, PhysicsModel::V4);
    vp.reset(0.0, 0.0, 0.0, v, false, &ground, None);
    vp.set_uniform_tyre_temps(start_temp_c);
    for _ in 0..steps {
        vp.step(FIXED_DT, &VehicleInputs { brake: 1.0, ..Default::default() }, &env);
    }
    for w in &vp.wheels {
        assert_eq!(w.band_flash_c, [0.0; 3], "V4 must not accumulate V3 flash skin temp");
        assert!(w.thermal_grip.is_finite() && w.thermal_grip > 0.5);
    }
}

#[test]
fn tread_condition_grip_and_graining_combined_effect() {
    let cure = CureParams::default();
    let green_clean = tread_condition_grip(0.0, 0.0, 0.0, &cure);
    let green_full_grain = tread_condition_grip(0.0, 1.0, 0.0, &cure);
    let plateau_full_grain = tread_condition_grip(0.45, 1.0, 0.0, &cure);

    assert!((green_clean - (1.0 - cure.green_loss)).abs() < 1e-12);
    assert!((plateau_full_grain - (1.0 - GRAIN_GRIP_LOSS)).abs() < 1e-12);
    assert!((green_full_grain - (1.0 - cure.green_loss) * (1.0 - GRAIN_GRIP_LOSS)).abs() < 1e-12);

    // Verify through brush_v4_curve that GRAIN_GRIP_LOSS + tan_peak * (1 + grain) scales small-slip stiffness by (1 - 0.06*g) / (1 + g)
    let car = make_car(CarPhysicsConfig::amg_gt3(), PhysicsModel::V4);
    let bt = car.tyre(0).brush.expect("AMG GT3 front brush");
    let stiffness = |xi_cure: f64, grain: f64| {
        let grip = tread_condition_grip(xi_cure, grain, 0.0, &cure);
        let bp = brush_params(&bt, bt.tan_peak0 * (1.0 + grain), PATCH_HALF_LEN_M, 0.30, SLICK, 90_000.0);
        eval_brush(&bp, &bt, BrushV4Input { fz: 4500.0, mu_x: 1.6 * grip, mu_y: 1.8 * grip, inward: -1.0, shares: EQUAL_SHARES, ..Default::default() })
            .cornering_stiffness
    };
    let c0 = stiffness(0.45, 0.0);
    assert!((stiffness(0.45, 1.0) / c0 - 0.47).abs() < 1e-12);
    assert!((stiffness(0.0, 1.0) / c0 - 0.462_95).abs() < 1e-12);
}

#[test]
fn ultra_light_driven_wheel_driveline_inertia_guard() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);

    let assert_stable = |label: &str, base: &CarPhysicsConfig, inertias: &[f64], speed: f64, steps: u32, throttle_steps: u32, throttle: f64, brake: f64| {
        for &rear_inertia in inertias {
            let mut cfg = base.clone();
            cfg.chassis.wheel_inertia_rear = rear_inertia;
            let mut car = make_car(cfg, PhysicsModel::V4);
            car.reset(0.0, 0.0, 0.0, speed, false, &ground, None);
            lift_airborne(&mut car, 0.35);
            for k in 0..steps {
                let inp = if k < throttle_steps {
                    VehicleInputs { throttle, ..Default::default() }
                } else {
                    VehicleInputs { brake, ..Default::default() }
                };
                car.step(FIXED_DT, &inp, &env);
                assert!(
                    car.velocity.x.is_finite() && car.velocity.y.is_finite() && car.velocity.z.is_finite(),
                    "{label} rear_inertia={rear_inertia} step={k}: non-finite velocity"
                );
                assert!(car.engine_omega.is_finite(), "{label} rear_inertia={rear_inertia} step={k}: non-finite engine_omega");
                for (wi, w) in car.wheels.iter().enumerate() {
                    assert!(w.omega.is_finite() && w.omega.abs() < 5000.0, "{label} rear_inertia={rear_inertia} step={k} wheel={wi}: bad omega={}", w.omega);
                    assert!(w.drive_torque_nm.is_finite(), "{label} rear_inertia={rear_inertia} step={k} wheel={wi}: non-finite drive_torque_nm");
                }
            }
        }
    };

    let amg = CarPhysicsConfig::amg_gt3();
    let ka100 = load_fleet_car("ka100");
    assert_stable("ka100", ka100.as_ref().unwrap_or(&amg), &[0.035, 0.08, 0.10, 0.12], 20.0, 500, 150, 0.8, 0.7);
    assert_stable("amg", &amg, &[0.08, 0.10, 0.12], 25.0, 400, 200, 0.6, 0.8);
}

#[test]
fn v4_driveline_flange_guard_conserves_rotational_inertia() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let h = 0.0005;

    let run_free_impulse = |car: &mut VehiclePhysics, torques: [f64; 2], steps: u32, rim: [f64; 2], i_flange: f64| {
        let [dl, dr] = car.driven_wheels;
        car.gear = 0;
        car.v4_drive.state = DrivelineV4State::default();
        for w in &mut car.wheels {
            w.omega = 0.0;
            w.fz = 0.0;
            w.brake_pressure = 0.0;
        }
        let mut tyre_torque = [0.0; 4];
        (tyre_torque[dl], tyre_torque[dr]) = (torques[0], torques[1]);
        for _ in 0..steps {
            car.solve_drivetrain(h, &VehicleInputs::default(), &tyre_torque, &[0.0; 4], None);
        }
        assert_eq!((car.wheels[dl].brake_torque_nm, car.wheels[dr].brake_torque_nm), (0.0, 0.0));
        let total_t = f64::from(steps) * h;
        let st = car.v4_drive.state;
        let ang_mom = (rim[0] - i_flange) * car.wheels[dl].omega
            + (rim[1] - i_flange) * car.wheels[dr].omega
            + i_flange * (st.omega_flange[0] + st.omega_flange[1]);
        let want_mom = (torques[0] + torques[1]) * total_t;
        assert!((ang_mom - want_mom).abs() < 1e-11, "torques={torques:?} rim={rim:?}: momentum {ang_mom} != {want_mom}");
        (car.wheels[dl].omega, st.omega_flange[0], total_t)
    };

    // 1. Ultra-light wheels: bound flange inertia by physical rim inertia (not damping), conserve rim + flange == iw
    for rear_inertia in [0.035, 0.08, 0.10, 0.12] {
        let mut cfg = CarPhysicsConfig::amg_gt3();
        cfg.chassis.wheel_inertia_rear = rear_inertia;
        let mut car = make_car(cfg, PhysicsModel::V4);
        car.reset(0.0, 0.0, 0.0, 0.0, false, &ground, None);
        lift_airborne(&mut car, 0.5);
        car.step(FIXED_DT, &VehicleInputs::default(), &env);

        let [dl, dr] = car.driven_wheels;
        let rim = [rear_inertia - car.v4.belt_spin_inertia[dl], rear_inertia - car.v4.belt_spin_inertia[dr]];
        let p = car.v4_drive.params.expect("v4 driveline params initialized");
        let expected_flange = 0.5 * rim[0].min(rim[1]);
        assert!((p.i_flange - expected_flange).abs() < 1e-15, "rear={rear_inertia}: i_flange={} expected={expected_flange}", p.i_flange);
        assert!(rim[0] - p.i_flange > 0.0 && ((rim[0] - p.i_flange) + p.i_flange - rim[0]).abs() < 1e-15);

        let (w_dl, wf_0, total_t) = run_free_impulse(&mut car, [1.0, 1.0], 200, rim, p.i_flange);
        let i_eff = total_t / (0.5 * (w_dl + wf_0));
        assert!((i_eff - rim[0]).abs() < 0.02 * rim[0], "rear={rear_inertia}: effective inertia {i_eff} drifted from rim {}", rim[0]);
        let _ = run_free_impulse(&mut car, [2.0, -0.5], 200, rim, p.i_flange);

        // Cached flange inertia must not vary with step rim_damping or landing transitions
        let cached_bits = p.i_flange.to_bits();
        car.solve_drivetrain(h, &VehicleInputs::default(), &[0.0; 4], &[0.0, 0.0, 50.0, 50.0], None);
        assert_eq!(car.v4_drive.params.unwrap().i_flange.to_bits(), cached_bits);
        for _ in 0..100 {
            car.step(FIXED_DT, &VehicleInputs { throttle: 0.5, ..Default::default() }, &env);
        }
        assert_eq!(car.v4_drive.params.unwrap().i_flange.to_bits(), cached_bits);

        // Asymmetric driven rim inertia: bound uses both driven wheels and still conserves momentum without churning cache
        car.v4.belt_spin_inertia[dr] += 0.5 * rim[1];
        let asym_rim = [rim[0], rear_inertia - car.v4.belt_spin_inertia[dr]];
        let asym_flange = 0.5 * asym_rim[0].min(asym_rim[1]);
        let _ = run_free_impulse(&mut car, [1.0, 1.0], 100, asym_rim, asym_flange);
        assert_eq!(car.v4_drive.params.unwrap().i_flange.to_bits(), cached_bits);
    }

    // 2. Normal wheels (stock AMG GT3 and stock KA100 when exported): established i_flange is bit-for-bit unchanged
    let mut stock_cars = vec![("amg-gt3", CarPhysicsConfig::amg_gt3())];
    if let Some(ka) = load_fleet_car("ka100") {
        stock_cars.push(("ka100", ka));
    }
    for (name, cfg) in stock_cars {
        let mut car = make_car(cfg, PhysicsModel::V4);
        car.reset(0.0, 0.0, 0.0, 15.0, false, &ground, None);
        car.step(FIXED_DT, &VehicleInputs { throttle: 0.5, ..Default::default() }, &env);
        let shaft = car.config.differential.halfshaft.as_ref().map(|s| (s.stiffness_nm_per_rad, s.damping_nms_per_rad));
        let [dl, dr] = car.driven_wheels;
        let whole = |i: usize| car.axles[if car.wheels[i].is_front { 0 } else { 1 }].wheel_inertia;
        let nominal = DrivelineV4Params::for_car(car.config.engine.inertia, car.total_mass_kg, 0.5 * (whole(dl) + whole(dr)), shaft);
        assert_eq!(
            car.v4_drive.params.unwrap().i_flange.to_bits(),
            nominal.i_flange.to_bits(),
            "{name}: normal wheel flange inertia must stay unchanged"
        );
    }
}
