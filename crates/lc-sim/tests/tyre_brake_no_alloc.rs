//! The tyre, wet-tyre, thermal, brake and realism modules' step and evaluation
//! functions touch no heap: a counting global allocator sees zero allocations
//! across a hundred thousand calls of each, with inputs that walk every branch.
//!
//! The allocator is this test binary's own; the library stays
//! `#![forbid(unsafe_code)]`. One test per binary, so nothing else allocates
//! while it counts.

use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_sim::brake_hydraulics::{
    AbsChannelStepInput, AbsChannelStepOut, AbsTargetInput, BBW_HYDRAULIC_PARAMS, TcDynamicPeakOut, abs_solenoid_pulse_factor,
    brush_peak_brake_slip_ratio, brush_peak_drive_slip_ratio, compute_abs_wheel_target, compute_tc_dynamic_peak,
    low_grip_slip_scale, resolve_brake_hydraulic_params, step_abs_channel_valve, step_wheel_hydraulic_pressure,
};
use lc_sim::brake_physics::{
    BrakeCompoundKind, compute_dynamic_brake_migration, create_brake_disc_state, evaluate_brake_pad_mu_factor,
    reset_brake_disc_state, step_brake_disc_thermal,
};
use lc_sim::brush_tyre::{
    BrushForces, brush_curve, brush_forces, brush_peak_slip_tan, brush_relaxation_length, brush_slip_stiffness, brush_speed_grip,
    create_brush_tyre,
};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::flat_spot::{create_flat_spot_sample, evaluate_flat_spot_geometry};
use lc_sim::sim_realism::{FULL_REALISM, realism_thermal_grip};
use lc_sim::tyre_aux::{DirtSurface, advance_tread_dirt, flat_spot_vibration_nm, tyre_centrifugal_growth_m, wear_grip_multiplier};
use lc_sim::tyre_flash_thermal::{dry_overheat_sensitivity_for_compound, evaluate_dry_overheat_grip, step_band_flash_temps};
use lc_sim::tyre_pressure::{tyre_cold_pressure_for_gas, tyre_gauge_pressure_of_gas};
use lc_sim::wet_tyres::{
    SLICK_TRAITS, dynamic_bristle_relaxation_scale, evaluate_wlf_grip_multiplier, hydrodynamic_drag_n, is_rear_flap_allowed_in_wet,
    rim_wet_environment_cooling_wk, surface_wet_multiplier, wet_external_gas_cooling_wk, wet_grip_factor, wet_heat_scale,
    wet_pneumatic_trail_scale, wet_road_cooling_wk, wet_wear_scale, wetness_from_water,
};

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

// SAFETY: forwards every call to the system allocator unchanged; only counts.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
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

#[test]
#[allow(clippy::too_many_lines)]
fn steps_and_evaluations_allocate_nothing() {
    // Setup may allocate: the presets, a sector array, a pad curve
    let lc26 = CarPhysicsConfig::lc26_tuned();
    let td = lc26.tyre_compounds.values().next().unwrap().clone();
    let pad: Vec<[f64; 2]> = lc26.brakes.pad_mu_curve.clone().unwrap();
    let mut sectors = [0.02_f64; 64];
    sectors[10] = 0.06;
    sectors[11] = 0.045;
    let wet = lc_sim::config::WetTyreTraits { temp_shift_c: -42.0, tread_depth_mm: Some(5.5), clear_mm: 2.65, ..SLICK_TRAITS };
    let kinds = [BrakeCompoundKind::CarbonCeramic, BrakeCompoundKind::EnduranceCarbon, BrakeCompoundKind::EnduranceSteel];
    let mut discs = kinds.map(|k| create_brake_disc_state(25.0, k, None, 32.0));
    let surfaces = [DirtSurface::Clean, DirtSurface::Grass, DirtSurface::Gravel, DirtSurface::Runoff];

    let before = ALLOCS.load(Ordering::SeqCst);
    let mut sum = 0.0_f64;
    let (mut flash, mut fs, mut forces) = ([0.0_f64; 3], create_flat_spot_sample(), BrushForces::default());
    let (mut valve, mut tc) = (AbsChannelStepOut::default(), TcDynamicPeakOut::default());
    let (mut dirt, mut p) = (0.0, 0.0);
    for i in 0..100_000_u32 {
        let t = f64::from(i) * 1e-5; // 0..1
        let s = f64::from(i % 997) / 997.0;
        // tyre_pressure, sim_realism, tyre_aux
        sum += tyre_gauge_pressure_of_gas(26.0, 20.0, 20.0 + 100.0 * t, 0.004);
        sum += tyre_cold_pressure_for_gas(27.0, 20.0, 20.0 + 100.0 * s, 0.004);
        sum += realism_thermal_grip(0.9 + 0.1 * s, &FULL_REALISM);
        sum += wear_grip_multiplier(s) + tyre_centrifugal_growth_m(300.0 * s);
        sum += flat_spot_vibration_nm(s, 40.0 * t, 300.0 * s, 4000.0, 3500.0);
        dirt = advance_tread_dirt(dirt, surfaces[(i / 500) as usize % 4], 60.0 * s, 0.002, s);
        // flat_spot
        evaluate_flat_spot_geometry(0.5 + 0.5 * s, 100.0 * t, 200.0, &sectors, 0.33, 0.06, &mut fs);
        sum += fs.radius_drop_m + fs.radius_drop_rate_ms;
        // brush_tyre
        let bt = create_brush_tyre(&td.model_data, 0.14, td.model_data.fz0);
        let peak = brush_peak_slip_tan(&bt, 3000.0 + 6000.0 * s, 0.8 + 0.2 * t, 1.0);
        brush_forces(&bt, 0.4 * s - 0.2, 0.3 * t - 0.15, peak, &mut forces);
        sum += forces.fx + forces.fy + brush_curve(&bt, 0.3 * s, peak) + brush_slip_stiffness(&bt, peak);
        sum += brush_relaxation_length(&bt, 4000.0, forces.slip_norm) + brush_speed_grip(&bt, 20.0 * s, 1.0 + s);
        // tyre_flash_thermal
        sum += dry_overheat_sensitivity_for_compound(&td);
        sum += step_band_flash_temps(&mut flash, &[0.3, 0.4, 0.3], 40_000.0 * s, 0.8 + s, 50.0, 0.2 * t, 1.0, 0.002);
        sum += evaluate_dry_overheat_grip(&[100.0 + 90.0 * s; 3], &flash, &[95.0 + 60.0 * t; 3], &[0.3, 0.4, 0.3], 100.0, 1.05);
        // wet_tyres
        let water = 3.0 * s;
        let w = wetness_from_water(water);
        for tr in [&SLICK_TRAITS, &wet] {
            sum += wet_grip_factor(tr, water, 80.0 * t, 1.0, t) + wet_pneumatic_trail_scale(tr, water, 80.0 * t, t);
            sum += evaluate_wlf_grip_multiplier(tr, 40.0 + 80.0 * t, 10.0 * s, 5000.0, w);
            sum += wet_wear_scale(tr, w) + wet_heat_scale(tr, w);
        }
        sum += hydrodynamic_drag_n(water, 60.0, 0.3, 4000.0) + dynamic_bristle_relaxation_scale(5000.0, 3500.0, w);
        sum += surface_wet_multiplier(0.7, w, 1.0) + wet_road_cooling_wk(w, 50.0);
        sum += wet_external_gas_cooling_wk(w, 50.0) + rim_wet_environment_cooling_wk(w, 50.0);
        sum += f64::from(u8::from(is_rear_flap_allowed_in_wet(w)));
        // brake_physics
        for (d, k) in discs.iter_mut().zip(kinds) {
            let torque = if (i / 2000) % 2 == 0 { 6000.0 } else { 0.0 };
            step_brake_disc_thermal(d, torque, 200.0, 70.0, 25.0, 0.002, k, 1.0, w, None);
            sum += d.mu_factor + evaluate_brake_pad_mu_factor(1200.0 * s, k, t, Some(&pad));
        }
        if i % 25_000 == 0 {
            reset_brake_disc_state(&mut discs[0], 300.0, kinds[0], Some(&pad), 32.0);
        }
        sum += compute_dynamic_brake_migration(0.55, s, 0.06, 0.3, 1.7);
        // brake_hydraulics
        let params = resolve_brake_hydraulic_params(&lc26.brakes);
        p = step_wheel_hydraulic_pressure(p, if (i / 300) % 2 == 0 { 1.0 } else { 0.0 }, i % 7 == 0, &params, 0.0005);
        sum += p + brush_peak_brake_slip_ratio(peak, bt.long_stiffness_mult) + brush_peak_drive_slip_ratio(peak, bt.long_stiffness_mult);
        sum += low_grip_slip_scale(s) + abs_solenoid_pulse_factor(t, 0.5, 0.1);
        let target = compute_abs_wheel_target(&AbsTargetInput {
            peak_brake_slip: 0.1 * s + 0.03,
            nominal_peak_brake_slip: 0.12,
            grip_state: s,
            rear_lat_guard: 1.0,
            map_share: if i % 2 == 0 { Some(0.95) } else { None },
            table_target: 0.1,
        });
        step_abs_channel_valve(
            &AbsChannelStepInput {
                current_cut: valve.cut.max(0.2),
                slip_lock: 0.2 * s,
                wheel_accel_rad_s2: 200.0 * t - 100.0,
                car_decel_rad_s2: 30.0,
                rolling_radius_m: 0.33,
                speed_ms: 50.0,
                eff_target: target,
                grip_state: s,
                abs_rate_hz: 16.0,
                abs_apply_share: 1.5,
                abs_release_share: 0.8,
                reapply_scale: 1.0,
                abs_gain: 6.0,
                abs_floor: 0.3,
                abs_anticipation_s: 0.01,
                h: 0.002,
                hold_band_share: None,
                decel_gate_share: None,
            },
            &mut valve,
        );
        compute_tc_dynamic_peak(0.1, 0.12 * s, 0.1, 0.12, 0.12, s, 1.0, 0.1, 0.12, 0.12, &mut tc);
        sum += valve.cut + tc.target_scale + BBW_HYDRAULIC_PARAMS.build_lag_s;
    }
    black_box((sum, dirt, p, discs));
    let allocs = ALLOCS.load(Ordering::SeqCst) - before;
    println!("100000 rounds of every step and evaluation function: {allocs} allocations");
    assert_eq!(allocs, 0);
}
