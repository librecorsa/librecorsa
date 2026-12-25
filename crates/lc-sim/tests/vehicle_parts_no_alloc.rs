//! The kinematics, compliance, steering, aero, driveline, ERS, kerb, plank,
//! outline, road-texture and straight-mode modules' step and evaluation
//! functions touch no heap: a counting global allocator sees zero allocations
//! across a hundred thousand rounds, with inputs that walk their branches.
//!
//! Setup may allocate: the presets, the hardpoints and their bump tables, a
//! body outline and its hull, merged lap windows, the road-texture tables.
//! The allocator is this test binary's own; the library stays
//! `#![forbid(unsafe_code)]`. One test per binary, so nothing else allocates
//! while it counts.

use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_sim::aero_road_frame::{
    WheelRoadContact, axle_road_clearance, convective_aero_lag_alpha, create_wing_aero_lag_state, evaluate_aero_side_force,
    reset_wing_aero_lag_state, resolve_aero_side_force_params, road_normal_strut_scale, road_relative_roll_rad, wagner_aero_blend,
};
use lc_sim::aero_wake::{RelativeAirspeed, WakeEmitterCar, compute_relative_airspeed, evaluate_aero_wake_deficit, evaluate_roll_aero_factor};
use lc_sim::auto_gearbox::{AutoShiftInput, AutoShiftSchedule, BrakeDownshift, ManualShiftOverride, auto_shift};
use lc_sim::body_outline::{
    OUTLINE_EDGE_STRIDE, OutlinePoint, body_outline, contact_box_of_body, contact_box_of_outline, convex_hull_indices, write_outline_edges,
};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::ers_2026::{
    Ers2026Control, ErsCurveSet, ErsStepInput, LapStretch, cut_energy_j, ers_k_deploy_limit_w, ers_value_s_per_mj, in_stretch,
    max_safe_deploy_w,
};
use lc_sim::kerb_hits::{create_kerb_hit_state, kerb_hit_level, raw_kerb_hit_level, step_kerb_hit};
use lc_sim::plank_contact::{
    copy_plank_contact, drain_plank_contact, merge_plank_contact, merge_plank_outline, new_plank_contact, new_plank_outline,
};
use lc_sim::road_texture::{RoadTextureSlope, circuit_road_profile, road_texture_height_m, road_texture_tables};
use lc_sim::stall_controller::{StallController, StallStepInput, clutch_pedal_engagement, stall_speed_rad_s};
use lc_sim::steering_torque::{
    KingpinGeometry, TyreLoads, brush_trail_share, contact_half_length_m, driver_rack_torque_nm, kingpin_moment_nm,
    patch_twist_stiffness, rack_trail_share, spin_friction_arm_m, step_patch_twist,
};
use lc_sim::straight_mode_zones::{LapWindow, in_delayed_lap_window, in_lap_window, lap_window_for, merge_lap_windows};
use lc_sim::suspension_compliance::{WheelComplianceState, resolve_axle_compliance, step_wheel_compliance};
use lc_sim::suspension_kinematics::{
    CornerKinematicsState, DoubleWishboneOptions, KinematicsGeometry, build_double_wishbone_hardpoints, create_axle_kinematics_state,
    solve_axle_kinematics_3d, solve_corner_kinematics_3d,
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
#[allow(clippy::too_many_lines, clippy::cast_possible_wrap, clippy::cast_possible_truncation)]
fn steps_and_evaluations_allocate_nothing() {
    // Setup may allocate
    let gt3 = CarPhysicsConfig::amg_gt3();
    let lc26 = CarPhysicsConfig::lc26_tuned();
    let gt3_opts = DoubleWishboneOptions { geometry: KinematicsGeometry::Gt3, ..DoubleWishboneOptions::default() };
    let strut_opts = DoubleWishboneOptions { is_strut: true, ..DoubleWishboneOptions::default() };
    let hps = [
        build_double_wishbone_hardpoints(None, true, None, &gt3_opts),
        build_double_wishbone_hardpoints(None, false, None, &DoubleWishboneOptions::default()),
        build_double_wishbone_hardpoints(None, true, None, &strut_opts),
    ];
    let tyres = &gt3.tyre_compounds[&gt3.compound_slots.soft];
    let plan = gt3.chassis.body_plan.clone();
    let outline: Vec<OutlinePoint> = body_outline(&gt3, tyres, plan.as_deref());
    let hull = convex_hull_indices(&outline);
    let corners: Vec<f64> = hull.iter().flat_map(|&i| [outline[i].x, outline[i].z]).collect();
    let mut edges = vec![0.0; OUTLINE_EDGE_STRIDE * hull.len()];
    let windows = merge_lap_windows(&[
        LapWindow { start: 0.9, end: 0.05 },
        LapWindow { start: 0.3, end: 0.45 },
        LapWindow { start: 0.6, end: 0.7 },
    ]);
    let _ = road_texture_tables();
    let sebring = circuit_road_profile(Some("sebring"));
    let mut lag = create_wing_aero_lag_state(gt3.aero.wings.len());
    let emitters = [
        WakeEmitterCar { s_meters: 120.0, lateral_offset_m: 0.3, speed_ms: 70.0 },
        WakeEmitterCar { s_meters: 4980.0, lateral_offset_m: -1.0, speed_ms: 60.0 },
        WakeEmitterCar { s_meters: 300.0, lateral_offset_m: 2.0, speed_ms: 75.0 },
    ];
    let schedule = AutoShiftSchedule {
        upshift_rpm: 7800.0,
        limiter_rpm: 8200.0,
        downshift_rpm: 4200.0,
        lug_rpm: 2000.0,
        downshift_margin_rpm: 600.0,
        upshift_max_brake: 0.2,
        lift_throttle: 0.1,
        downshift_hold_s: Some(1.2),
        brake_downshift: Some(BrakeDownshift { rpm: 6500.0, pedal: 0.3, gap_s: 0.25 }),
        upshift_while_spinning: false,
    };
    let stretch = LapStretch { from_m: 4000.0, to_m: 300.0 };
    let (mut over, mut stall, mut ers) = (ManualShiftOverride::default(), StallController::default(), Ers2026Control::default());
    let (mut corner, mut axle) = (CornerKinematicsState::default(), create_axle_kinematics_state());
    let (mut comp, mut kerb, mut air) = (WheelComplianceState::default(), create_kerb_hit_state(), RelativeAirspeed::default());
    let (mut window, mut tick) = (new_plank_contact(), new_plank_contact());
    window.outline = Some(new_plank_outline());
    tick.outline = Some(new_plank_outline());
    let mut slope = RoadTextureSlope::default();
    let (mut omega, mut twist) = (100.0, 0.0);

    let before = ALLOCS.load(Ordering::SeqCst);
    let mut sum = 0.0_f64;
    for i in 0..100_000_u32 {
        let t = f64::from(i) * 1e-5; // 0..1
        let s = f64::from(i % 997) / 997.0;
        let u = 2.0 * s - 1.0; // -1..1
        // suspension_kinematics
        let hp = &hps[(i % 3) as usize];
        solve_corner_kinematics_3d(hp, 0.1 * u, 0.4 * (t - 0.5), i % 2 == 0, 0.33, &mut corner);
        solve_axle_kinematics_3d(hp, 0.08 * u, -0.05 * u, 0.3 * u, 1.6, 0.33, 0.33, &mut axle);
        sum += corner.caster_trail_m + axle.roll_centre_height_m;
        // suspension_compliance
        let coeff = resolve_axle_compliance(if i % 2 == 0 { &lc26.suspensions.front } else { &gt3.suspensions.rear }, i % 2 == 0);
        step_wheel_compliance(&mut comp, &coeff, i % 3 == 0, 6000.0 * u, 9000.0 * s, 0.002);
        sum += comp.camber_compliance_rad + comp.rear_toe_compliance_rad;
        // steering_torque
        sum += contact_half_length_m(0.33, 0.02 * s) + brush_trail_share(1.2 * s - 0.1) + rack_trail_share(s, i % 2 == 0);
        sum += spin_friction_arm_m(0.05 + 0.05 * s, 0.1) + patch_twist_stiffness(2e5, 3e5, 0.3, 0.4, 0.06, 0.1);
        twist = step_patch_twist(twist, 0.01 * u, 0.02, 0.06, 0.1);
        let kin = KingpinGeometry::from(&corner);
        let loads = TyreLoads { fx: 3000.0 * u, fy: 6000.0 * s, fz: 5000.0, mz: 80.0 * u, mx: 20.0 };
        let (ex, ey, ez) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let rack = kingpin_moment_nm(ex, ey, ez, ey, ez, ex, 1.0, 0.3 * u, 0.32, &kin, &loads);
        sum += twist + driver_rack_torque_nm(rack, 40.0 * s, gt3.chassis.power_steering.as_ref());
        sum += driver_rack_torque_nm(rack, 20.0, lc26.chassis.power_steering.as_ref());
        // aero_wake
        let w = evaluate_aero_wake_deficit(5000.0 * s, 1.5 * u, 70.0, &emitters, 5000.0, (i % 4 < 3).then_some((i % 3) as usize), s);
        compute_relative_airspeed(60.0, 3.0 * u, 6.0 * u, if i % 2 == 0 { 5.0 } else { 0.0 }, -3.0, &mut air);
        sum += w.drag_multiplier + w.spray_intensity + evaluate_roll_aero_factor(0.1 * u) + air.aero_beta_rad;
        // aero_road_frame
        let n = [0.1 * u, 1.0, 0.05];
        let wl = WheelRoadContact { grounded: i % 5 != 0, hardpoint_world: [0.8, 0.3, 1.6], ground_normal: n };
        let wr = WheelRoadContact { grounded: true, hardpoint_world: [-0.8, 0.3, 1.6], ground_normal: ey };
        let (clr, rn) = axle_road_clearance([0.0, 0.1, 1.6], &wl, &wr, 0.02, 0.01);
        let params = resolve_aero_side_force_params(&lc26.aero, &lc26.chassis);
        let (f, fw) = evaluate_aero_side_force([3.0 * u, 0.0, 60.0], [0.0, 0.3 * u, 0.0], ex, ey, ez, 1.2, &params);
        sum += clr + rn[1] + road_relative_roll_rad([1.0, 0.02 * u, 0.0], n, ey) + road_normal_strut_scale(true, n, ey, 0.99);
        sum += f + fw[0] + convective_aero_lag_alpha(0.002, 3.4, 80.0 * s) + wagner_aero_blend(u, 0.5);
        if i % 1000 == 0 {
            reset_wing_aero_lag_state(&mut lag);
        }
        // stall_controller
        omega = stall.step(&StallStepInput {
            dt: 0.002,
            in_gear: (i / 400) % 3 != 0,
            engage: if (i / 200) % 2 == 0 { 1.0 } else { 0.0 },
            clutch_pedal: if (i / 200) % 2 == 0 { 0.0 } else { 1.0 },
            throttle: s,
            engine_omega: if (i / 600) % 2 == 0 { 40.0 } else { omega },
            wheel_side_forward_omega: 80.0 * s,
            idle_omega: 100.0,
            stall_omega: 60.0,
        });
        sum += omega + clutch_pedal_engagement(s) + stall_speed_rad_s(900.0);
        // auto_gearbox
        if i % 700 == 0 {
            over.shifted(if i % 1400 == 0 { 1 } else { -1 }, 3);
        }
        over.tick(0.002);
        let car = AutoShiftInput {
            gear: (i % 7) as i32,
            top_gear: 7,
            engine_rpm: 9000.0 * s,
            road_rpm: 8000.0 * t,
            lower_gear_rpm: 9500.0 * s,
            clutch_closed: true,
            throttle: t,
            brake: 1.0 - t,
            since_upshift_s: 2.0 * s,
            since_downshift_s: s,
            driven_grounded: true,
            driven_spinning: i % 9 == 0,
        };
        sum += f64::from(auto_shift(&car, &schedule, &mut over));
        // ers_2026
        let dc = ers.step(&ErsStepInput {
            h: 0.002,
            speed_kmh: 340.0 * s,
            throttle: if (i / 900) % 3 == 0 { 0.0 } else { 1.0 },
            shifting: i % 50 == 0,
            soc: 0.5 + 0.4 * u,
            overtake: i % 3 == 0,
            overtake_share: 1.0,
            curves: if i % 2 == 0 { ErsCurveSet::Base } else { ErsCurveSet::Rev1 },
            alt1_sector: i % 5 == 0,
            cut_step_w: 150_000.0,
            cut_rate_wps: 100_000.0,
            reset_sector: i % 777 == 0,
            boost: (i / 1300) % 4 == 0,
            boost_capped: true,
            boost_hold_only: false,
            share: 1.0,
            fill_share: 0.5,
            value_s_per_mj: ers_value_s_per_mj(90.0 * s, 800.0 * t, 800.0),
            deploy_above_s_per_mj: 1.0,
            superclip_below_s_per_mj: if i % 2 == 0 { 1e6 } else { 0.5 },
            superclip_room_j: 4e6 * t,
            slow_below_kmh: 210.0,
            min_cut_w: 0.0,
            demand_ramps_through_shift: i % 7 == 0,
        });
        ers.last_dc_w = dc;
        if i % 20_000 == 0 {
            ers.release();
            ers.arm_standing_start();
        }
        sum += dc + cut_energy_j(350_000.0 * s, 100_000.0) + max_safe_deploy_w(4e6 * t, 50_000.0);
        sum += ers_k_deploy_limit_w(350.0 * s, i % 2 == 0, ErsCurveSet::Rev1, i % 3 == 0);
        sum += f64::from(u8::from(in_stretch(5000.0 * s, &stretch)));
        // kerb_hits
        let ridge = if (i / 300) % 2 == 0 { 2000.0 * (f64::from(i % 20) - 10.0) / 10.0 } else { 0.0 };
        step_kerb_hit(&mut kerb, 4000.0 + ridge, i % 97 != 0, 4000.0, 0.002);
        sum += raw_kerb_hit_level(&kerb, 4000.0) + kerb_hit_level(&kerb, 4000.0);
        // plank_contact
        tick.peak_n[(i % 4) as usize] = 8000.0 * s;
        tick.work_j[(i % 4) as usize] = 30.0 * t;
        merge_plank_contact(&mut window, &tick);
        if let (Some(a), Some(b)) = (window.outline.as_mut(), tick.outline.as_ref()) {
            merge_plank_outline(a, b);
        }
        let copy = copy_plank_contact(&window);
        if i % 50 == 0 {
            drain_plank_contact(&mut window);
        }
        sum += copy.work_j[0] + copy.outline.map_or(0.0, |o| o.contact_s[0]);
        // body_outline
        write_outline_edges(&corners, hull.len(), &mut edges);
        sum += contact_box_of_outline(&outline).reach_m + contact_box_of_body(&outline, plan.as_deref()).centre_ahead_m + edges[0];
        // road_texture
        let (x, z) = (-2000.0 + 4000.0 * s, 1000.0 * u);
        sum += road_texture_height_m(x, z, 0.06 * t, Some(&mut slope), sebring, 1.0) + slope.dhdx;
        sum += road_texture_height_m(x, z, 0.0, None, None, 1.0);
        // straight_mode_zones
        sum += f64::from(u8::from(in_lap_window(s, 0.9, 0.05))) + f64::from(u8::from(in_delayed_lap_window(s, 0.3, 0.45, 0.01)));
        sum += lap_window_for(s, &windows, 5000.0, 250.0).map_or(0.0, |(w, ahead)| w.start + ahead);
    }
    black_box((sum, corner, axle, comp, kerb, air, window, &lag, stall, ers, over, &edges));
    let allocs = ALLOCS.load(Ordering::SeqCst) - before;
    println!("100000 rounds of every step and evaluation function: {allocs} allocations");
    assert_eq!(allocs, 0);
}
