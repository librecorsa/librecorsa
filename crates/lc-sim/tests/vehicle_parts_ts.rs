//! The kinematics, compliance, steering, aero, driveline, ERS, kerb, plank,
//! outline, road-texture and straight-mode modules against the TS they port
//! (`tests/oracle/vehicle_parts_ts.txt`, from `gen_vehicle_parts.mts`).
//!
//! Outputs computed with basic IEEE operations only must match the TS to the
//! bit. Outputs on a path through a transcendental may differ by the
//! correctly rounded `lc_math::det64` against V8's fdlibm: within 2 ulp or
//! 1e-12 relative, sequences included, where the Rust carries its own state.
//! The suspension kinematics' outputs may also be within 1e-11 of
//! max(|TS|, 1e-3) (`Check::fk`: the bump table's knots move by a few ulp, which
//! cancellation shows in numerically-zero angles and near-singular slopes).

mod common;

use common::check::Check;
use common::{hex_f64, oracle};
use lc_sim::aero_road_frame::{
    AeroSideForceParams, WING_AERO_ATTACHED_SHARE, WheelRoadContact, axle_road_clearance, convective_aero_lag_alpha,
    evaluate_aero_side_force, resolve_aero_side_force_params, road_normal_strut_scale, road_relative_roll_rad, wagner_aero_blend,
};
use lc_sim::aero_wake::{
    AeroWakeState, CLEAN_AIR_WAKE_STATE, RelativeAirspeed, TOW_DECAY_M, TOW_DRAG_CUT, TOW_HALF_WIDTH_M, TOW_SPREAD, WAKE_REACH_M,
    WakeEmitterCar, compute_relative_airspeed, evaluate_aero_wake_deficit, evaluate_roll_aero_factor,
};
use lc_sim::auto_gearbox::{
    AutoShiftInput, AutoShiftSchedule, BrakeDownshift, MANUAL_OVERRIDE_S, ManualShiftOverride, auto_shift, create_auto_shift_input,
};
use lc_sim::body_outline::{
    ContactBox, OUTLINE_EDGE_STRIDE, OutlinePoint, body_outline, contact_box_of_body, contact_box_of_config, contact_box_of_outline,
    convex_hull_indices, default_contact_box, write_outline_edges,
};
use lc_sim::config::{Actuation, CarPhysicsConfig, PowerSteeringData, WingName};
use lc_sim::ers_2026::{
    BOOST_RACE_FLOOR_W, BOOST_RAMP_WPS, CUT_ENERGY_MARGIN_J, DEPLOY_THROTTLE_START, Ers2026Control, ErsCurveSet, ErsStepInput, F1_2026_ERS,
    LapStretch, SUPERCLIP_DC_W, SUPERCLIP_RAMP_WPS, cut_energy_j, ers_k_deploy_limit_w, ers_value_s_per_mj, in_stretch,
    max_safe_deploy_w,
};
use lc_sim::kerb_hits::{
    KERB_FEEL_FULL_LEVEL, KERB_HIT_COUNT_SHARE, KERB_HIT_FAST_TAU_S, KERB_HIT_FELT_SHARE, KERB_HIT_FULL_SHARE, KERB_HIT_LEVEL_TAU_S,
    KERB_HIT_RATE_HOLD_S, KERB_HIT_TAU_S, KerbHitState, create_kerb_hit_state, kerb_hit_level, raw_kerb_hit_level, step_kerb_hit,
};
use lc_sim::plank_contact::{
    PLANK_FAR_M, PLANK_OUTLINE_MAX, PlankContactTelemetry, PlankOutlineTelemetry, copy_plank_contact, drain_plank_contact,
    merge_plank_contact, new_plank_contact, new_plank_outline,
};
use lc_sim::road_texture::{RoadTextureSlope, circuit_road_profile, road_texture_height_m, road_texture_rms_m};
use lc_sim::stall_controller::{
    CLUTCH_BITE_LOCK, CLUTCH_BITE_START, ENGINE_RESTART_CRANK_S, ENGINE_STALL_DELAY_S, StallController, StallStepInput,
    clutch_pedal_engagement, stall_speed_rad_s, stall_speed_rpm,
};
use lc_sim::steering_torque::{
    KingpinGeometry, PATCH_HALF_WIDTH_SHARE, PATCH_TWIST_DAMPING_S, TyreLoads, brush_trail_share, contact_half_length_m,
    driver_rack_torque_nm, kingpin_moment_nm, patch_twist_stiffness, rack_trail_share, spin_friction_arm_m, step_patch_twist,
};
use lc_sim::straight_mode_zones::{
    FLAP_PRESS_MAX_WAIT_S, FLAP_PRESS_REACH_M, LOW_GRIP_ZONE_DELAY_M, LapWindow, STRAIGHT_KINK_MAX_M, STRAIGHT_KINK_MIN_RADIUS_M,
    STRAIGHT_MAX_CURVATURE, STRAIGHT_MIN_M, STRAIGHT_NOTICE_M, in_delayed_lap_window, in_lap_window, lap_window_for, merge_lap_windows,
};
use lc_sim::suspension_compliance::{AxleComplianceCoefficients, WheelComplianceState, resolve_axle_compliance, step_wheel_compliance};
use lc_sim::suspension_kinematics::{
    CornerKinematicsState, DoubleWishboneHardpoints, DoubleWishboneOptions, KinematicsGeometry, build_double_wishbone_hardpoints,
    create_axle_kinematics_state, solve_axle_kinematics_3d, solve_corner_kinematics_3d,
};

fn opt(s: &str) -> Option<f64> {
    (s != "-").then(|| hex_f64(s))
}

fn bit(s: &str) -> bool {
    match s {
        "0" => false,
        "1" => true,
        _ => panic!("bit {s}"),
    }
}

fn v3(f: &[&str]) -> [f64; 3] {
    [hex_f64(f[0]), hex_f64(f[1]), hex_f64(f[2])]
}

fn actuation(s: &str) -> Option<Actuation> {
    match s {
        "-" => None,
        "pull_rod" => Some(Actuation::PullRod),
        "push_rod" => Some(Actuation::PushRod),
        _ => panic!("actuation {s}"),
    }
}

/// A corner's 27 outputs, in the generator's order; which are on exact paths.
fn corner_values(s: &CornerKinematicsState) -> [(f64, bool); 27] {
    let t = true;
    [
        (s.tyre_top[0], t),
        (s.tyre_top[1], t),
        (s.tyre_top[2], t),
        (s.tyre_bottom[0], t),
        (s.tyre_bottom[1], t),
        (s.tyre_bottom[2], t),
        (s.dynamic_camber_delta_rad, t),
        (s.upright_camber_rad, t),
        (s.bump_steer_toe_in_rad, t),
        (s.road_steer_rad, t),
        (s.wheel_steer_rad, t),
        (s.kpi_rad, t),
        (s.caster_rad, t),
        (s.caster_trail_m, t),
        (s.scrub_radius_m, t),
        (s.kingpin_scrub_m, t),
        (s.kingpin_trail_m, t),
        // The rocker's ratio is 1 + progressivity × bump: no transcendental
        (s.motion_ratio_norm, false),
        (s.tie_rod_leverage_norm, t),
        (s.contact_inboard_per_bump, t),
        (s.contact_forward_per_bump, t),
        (s.hub_inboard_per_bump, t),
        (s.hub_forward_per_bump, t),
        (s.steer_hub_drop_m, t),
        (s.fvic[0], t),
        (s.fvic[1], t),
        // The hinge axes' side-view slopes: no transcendental
        (s.svic_pitch_slope, false),
    ]
}

const CORNER_NAMES: [&str; 27] = [
    "tyreTop.x",
    "tyreTop.y",
    "tyreTop.z",
    "tyreBottom.x",
    "tyreBottom.y",
    "tyreBottom.z",
    "dynamicCamberDeltaRad",
    "uprightCamberRad",
    "bumpSteerToeInRad",
    "roadSteerRad",
    "wheelSteerRad",
    "kpiRad",
    "casterRad",
    "casterTrailM",
    "scrubRadiusM",
    "kingpinScrubM",
    "kingpinTrailM",
    "motionRatioNorm",
    "tieRodLeverageNorm",
    "contactInboardPerBump",
    "contactForwardPerBump",
    "hubInboardPerBump",
    "hubForwardPerBump",
    "steerHubDropM",
    "fvic.u",
    "fvic.v",
    "svicPitchSlope",
];

fn check_corner(c: &mut Check, side: &str, got: &CornerKinematicsState, want: &[&str]) {
    for ((name, (g, trans)), w) in CORNER_NAMES.iter().zip(corner_values(got)).zip(want) {
        if trans {
            c.fk(&format!("{side}{name}"), g, hex_f64(w));
        } else {
            c.h(&format!("{side}{name}"), g, w, false);
        }
    }
}

fn kinematics(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str], sets: &mut Vec<DoubleWishboneHardpoints>) {
    match tag {
        "khp" => {
            let i: usize = ins[0].parse().unwrap();
            assert_eq!(i, sets.len());
            let geometry = match ins[3] {
                "-" | "f1" => KinematicsGeometry::F1,
                "gt3" => KinematicsGeometry::Gt3,
                g => panic!("geometry {g}"),
            };
            let options = DoubleWishboneOptions {
                geometry,
                is_strut: ins[4] != "-" && bit(ins[4]),
                static_caster_trail_m: opt(ins[5]),
                rocker_progressivity_per_m: opt(ins[6]),
            };
            let n: usize = ins[7].parse().unwrap();
            let raw: Vec<[f64; 3]> = (0..n).map(|k| v3(&ins[8 + 3 * k..])).collect();
            let hp = build_double_wishbone_hardpoints((n > 0).then_some(raw.as_slice()), bit(ins[1]), actuation(ins[2]), &options);
            let points = [
                hp.car_top_front,
                hp.car_top_rear,
                hp.car_bottom_front,
                hp.car_bottom_rear,
                hp.tyre_top,
                hp.tyre_bottom,
                hp.car_steer,
                hp.tyre_steer,
            ];
            for (k, p) in points.iter().enumerate() {
                c.all(&format!("point {k}"), p, &v3(&outs[3 * k..]), false);
            }
            c.h("tieRodLengthM", hp.tie_rod_length_m, outs[24], false);
            c.h("rackTravelPerSteerRad", hp.rack_travel_per_steer_rad, outs[25], true);
            c.same("tieRodLeverageScale is set", hp.tie_rod_leverage_scale.is_some(), outs[26] != "-");
            if let (Some(g), Some(w)) = (hp.tie_rod_leverage_scale, opt(outs[26])) {
                c.f("tieRodLeverageScale", g, w, true);
            }
            c.same("actuation", Some(hp.actuation), actuation(outs[27]));
            c.h("rockerProgressivityPerM", hp.rocker_progressivity_per_m, outs[28], false);
            c.h("staticCasterTrailM", hp.static_caster_trail_m, outs[29], false);
            c.same("isStrut", hp.is_strut, bit(outs[30]));
            sets.push(hp);
        }
        "kcdefault" => check_corner(c, "", &CornerKinematicsState::default(), outs),
        "kc" => {
            let hp = &sets[ins[0].parse::<usize>().unwrap()];
            let mut s = CornerKinematicsState { tyre_top: [9.0; 3], ..CornerKinematicsState::default() };
            solve_corner_kinematics_3d(hp, hex_f64(ins[1]), hex_f64(ins[2]), bit(ins[3]), hex_f64(ins[4]), &mut s);
            check_corner(c, "", &s, outs);
        }
        "ka" => {
            let hp = &sets[ins[0].parse::<usize>().unwrap()];
            let x: Vec<f64> = ins[1..7].iter().map(|h| hex_f64(h)).collect();
            let mut a = create_axle_kinematics_state();
            solve_axle_kinematics_3d(hp, x[0], x[1], x[2], x[3], x[4], x[5], &mut a);
            check_corner(c, "left.", &a.left, &outs[..27]);
            check_corner(c, "right.", &a.right, &outs[27..54]);
            c.fk("rollCentreHeightM", a.roll_centre_height_m, hex_f64(outs[54]));
            c.fk("rollCentreLatOffsetM", a.roll_centre_lat_offset_m, hex_f64(outs[55]));
            c.fk("antiPitchFraction", a.anti_pitch_fraction, hex_f64(outs[56]));
        }
        _ => panic!("tag {tag}"),
    }
}

fn x(s: &str) -> f64 {
    hex_f64(s)
}

fn xs<const N: usize>(f: &[&str]) -> [f64; N] {
    std::array::from_fn(|i| hex_f64(f[i]))
}

/// A sequence's carried state, across its lines.
#[derive(Default)]
struct Seq {
    stall: StallController,
    gear: (AutoShiftSchedule, ManualShiftOverride),
    ers: Ers2026Control,
    kerb: (Option<KerbHitState>, f64, f64),
}

fn compliance(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str], presets: &[CarPhysicsConfig; 2]) {
    match tag {
        "ccoef" => {
            let cfg = &presets[ins[0].parse::<usize>().unwrap()];
            let mut spec = if ins[1] == "front" { cfg.suspensions.front.clone() } else { cfg.suspensions.rear.clone() };
            spec.camber_compliance_deg_per_kn = opt(ins[3]);
            spec.lat_toe_compliance_deg_per_kn = opt(ins[4]);
            spec.long_toe_compliance_deg_per_kn = opt(ins[5]);
            let k = resolve_axle_compliance(&spec, bit(ins[2]));
            c.all("coefficients", &[k.camber_rad_per_n, k.lat_toe_rad_per_n, k.long_toe_rad_per_n], &xs::<3>(outs), false);
            c.same("active", k.active, bit(outs[3]));
        }
        "cstep" => {
            let coeff = AxleComplianceCoefficients {
                camber_rad_per_n: x(ins[0]),
                lat_toe_rad_per_n: x(ins[1]),
                long_toe_rad_per_n: x(ins[2]),
                active: bit(ins[3]),
            };
            let mut st = WheelComplianceState { camber_compliance_rad: x(ins[8]), rear_toe_compliance_rad: x(ins[9]) };
            step_wheel_compliance(&mut st, &coeff, bit(ins[4]), x(ins[5]), x(ins[6]), x(ins[7]));
            c.all("state", &[st.camber_compliance_rad, st.rear_toe_compliance_rad], &xs::<2>(outs), false);
        }
        _ => panic!("tag {tag}"),
    }
}

fn steering(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "stk" => c.all("constants", &[PATCH_HALF_WIDTH_SHARE, PATCH_TWIST_DAMPING_S], &xs::<2>(outs), false),
        "chl" => c.h("contactHalfLengthM", contact_half_length_m(x(ins[0]), x(ins[1])), outs[0], false),
        "trail" => {
            let u = x(ins[0]);
            c.all("trail", &[brush_trail_share(u), rack_trail_share(u, false), rack_trail_share(u, true)], &xs::<3>(outs), false);
        }
        "sfa" => c.h("spinFrictionArmM", spin_friction_arm_m(x(ins[0]), x(ins[1])), outs[0], true),
        "pts" => {
            let a = xs::<6>(ins);
            c.h("patchTwistStiffness", patch_twist_stiffness(a[0], a[1], a[2], a[3], a[4], a[5]), outs[0], false);
        }
        "spt" => {
            let a = xs::<5>(ins);
            c.h("stepPatchTwist", step_patch_twist(a[0], a[1], a[2], a[3], a[4]), outs[0], false);
        }
        "kpm" => {
            let a = xs::<30>(ins);
            let v = |k: usize| [a[k], a[k + 1], a[k + 2]];
            let kin = KingpinGeometry { kpi_rad: a[21], caster_rad: a[22], caster_trail_m: a[23], scrub_radius_m: a[24] };
            let loads = TyreLoads { fx: a[25], fy: a[26], fz: a[27], mz: a[28], mx: a[29] };
            let m = kingpin_moment_nm(v(0), v(3), v(6), v(9), v(12), v(15), a[18], a[19], a[20], &kin, &loads);
            c.h("kingpinMomentNm", m, outs[0], true);
        }
        "drt" => {
            let ps = (ins[2] != "-").then(|| PowerSteeringData {
                steering_ratio: x(ins[2]),
                deadband_nm: x(ins[3]),
                ramp_nm: x(ins[4]),
                max_ratio: x(ins[5]),
                speed_fade_ms: opt(ins[6]).map(|a| [a, x(ins[7])]),
            });
            c.h("driverRackTorqueNm", driver_rack_torque_nm(x(ins[0]), x(ins[1]), ps.as_ref()), outs[0], false);
        }
        _ => panic!("tag {tag}"),
    }
}

fn wake_values(w: &AeroWakeState) -> [f64; 7] {
    [
        w.drag_multiplier,
        w.front_downforce_multiplier,
        w.rear_downforce_multiplier,
        w.total_downforce_multiplier,
        w.cop_front_shift_pct,
        w.wake_intensity,
        w.spray_intensity,
    ]
}

fn check_wake(c: &mut Check, w: &AeroWakeState, outs: &[&str], trans: bool) {
    // A state without spray reads as none
    let want: [f64; 7] = std::array::from_fn(|i| opt(outs[i]).unwrap_or(0.0));
    c.all("wake", &wake_values(w), &want, trans);
}

fn wake(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "wclean" => {
            c.all("constants", &[TOW_DRAG_CUT, TOW_DECAY_M, WAKE_REACH_M, TOW_HALF_WIDTH_M, TOW_SPREAD], &xs::<5>(ins), false);
            check_wake(c, &CLEAN_AIR_WAKE_STATE, outs, false);
        }
        "wake" => {
            let n: usize = ins[6].parse().unwrap();
            let em: Vec<WakeEmitterCar> = (0..n)
                .map(|k| WakeEmitterCar { s_meters: x(ins[7 + 3 * k]), lateral_offset_m: x(ins[8 + 3 * k]), speed_ms: x(ins[9 + 3 * k]) })
                .collect();
            let skip: i64 = ins[4].parse().unwrap();
            let w = evaluate_aero_wake_deficit(x(ins[0]), x(ins[1]), x(ins[2]), &em, x(ins[3]), usize::try_from(skip).ok(), x(ins[5]));
            check_wake(c, &w, outs, true);
        }
        "wroll" => c.h("evaluateRollAeroFactor", evaluate_roll_aero_factor(x(ins[0])), outs[0], false),
        "wair" => {
            let a = xs::<5>(ins);
            let mut air = RelativeAirspeed::default();
            compute_relative_airspeed(a[0], a[1], a[2], a[3], a[4], &mut air);
            // The wind's turn into body axes and the slip angle go through sin, cos and atan2
            let windy = a[3] != 0.0 || a[4] != 0.0;
            c.all("air", &[air.vx_air_ms, air.vy_air_ms, air.airspeed_ms, air.airspeed_sq], &xs::<4>(outs), windy);
            c.h("aeroBetaRad", air.aero_beta_rad, outs[4], true);
        }
        _ => panic!("tag {tag}"),
    }
}

fn road_frame(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str], presets: &[CarPhysicsConfig; 2], sink: &CarPhysicsConfig) {
    let v = |k: usize| xs::<3>(&ins[k..]);
    match tag {
        "arc" => {
            let wl = WheelRoadContact { grounded: bit(ins[3]), hardpoint_world: v(4), ground_normal: v(7) };
            let wr = WheelRoadContact { grounded: bit(ins[10]), hardpoint_world: v(11), ground_normal: v(14) };
            let (clr, n) = axle_road_clearance(v(0), &wl, &wr, x(ins[17]), x(ins[18]));
            c.all("clearance, normal", &[clr, n[0], n[1], n[2]], &xs::<4>(outs), false);
        }
        "rrr" => c.h("roadRelativeRollRad", road_relative_roll_rad(v(0), v(3), v(6)), outs[0], true),
        "rns" => c.h("roadNormalStrutScale", road_normal_strut_scale(bit(ins[0]), v(1), v(4), x(ins[7])), outs[0], false),
        "rsfp" => {
            let cfg = &presets[ins[0].parse::<usize>().unwrap()];
            let names: Vec<WingName> = if ins[1] == "-" {
                Vec::new()
            } else {
                ins[1]
                    .split(',')
                    .map(|n| match n {
                        "FRONT_WING" => WingName::FrontWing,
                        "VENTURI_FLOOR" => WingName::VenturiFloor,
                        "REAR_WING" => WingName::RearWing,
                        _ => panic!("wing {n}"),
                    })
                    .collect()
            };
            let mut aero = cfg.aero.clone();
            aero.wings.retain(|w| names.contains(&w.name));
            aero.rh_map = opt(ins[2]).map(|cd_a| {
                let mut m = sink.aero.rh_map.clone().unwrap();
                m.cd_a = cd_a;
                m
            });
            aero.drag = x(ins[3]);
            aero.side_force_slope_area = opt(ins[4]);
            aero.side_force_pos_z = opt(ins[5]);
            aero.drag_centre_y = opt(ins[6]);
            let mut chassis = cfg.chassis.clone();
            chassis.wheelbase = x(ins[7]);
            let p = resolve_aero_side_force_params(&aero, &chassis);
            c.all("params", &[p.slope_area, p.pos_z, p.pos_y], &xs::<3>(outs), false);
        }
        "ras" => {
            let a = xs::<19>(ins);
            let params = AeroSideForceParams { slope_area: a[16], pos_z: a[17], pos_y: a[18] };
            let (f, w) = evaluate_aero_side_force(v(0), v(3), v(6), v(9), v(12), a[15], &params);
            c.all("side force", &[f, w[0], w[1], w[2]], &xs::<4>(outs), false);
        }
        "rlagk" => c.h("WING_AERO_ATTACHED_SHARE", WING_AERO_ATTACHED_SHARE, outs[0], false),
        "rlag" => c.h("convectiveAeroLagAlpha", convective_aero_lag_alpha(x(ins[0]), x(ins[1]), x(ins[2])), outs[0], true),
        "rblend" => c.h("wagnerAeroBlend", wagner_aero_blend(x(ins[0]), x(ins[1])), outs[0], false),
        _ => panic!("tag {tag}"),
    }
}

fn stall(c: &mut Check, tag: &str, op: &str, ins: &[&str], outs: &[&str], sc: &mut StallController) {
    match (tag, op) {
        ("sk", _) => {
            c.all("constants", &[CLUTCH_BITE_START, CLUTCH_BITE_LOCK, ENGINE_STALL_DELAY_S, ENGINE_RESTART_CRANK_S], &xs::<4>(outs), false);
        }
        ("cpe", _) => c.h("clutchPedalEngagement", clutch_pedal_engagement(x(ins[0])), outs[0], true),
        ("ssr", _) => c.all("stall speed", &[stall_speed_rpm(x(ins[0])), stall_speed_rad_s(x(ins[0]))], &xs::<2>(outs), false),
        ("S stall", "begin") => *sc = StallController::default(),
        ("S stall", "reset") => sc.reset(),
        ("S stall", "recover") => {
            let got = sc.recover_if_auto(x(ins[0]), x(ins[1]));
            c.h("recoverIfAuto", got, outs[0], false);
            c.same("stalled", sc.stalled(), bit(outs[1]));
        }
        ("S stall", "run") => {
            let n: usize = ins[0].parse().unwrap();
            let mut i = StallStepInput {
                engine_omega: x(ins[1]),
                dt: x(ins[2]),
                in_gear: bit(ins[3]),
                engage: x(ins[4]),
                clutch_pedal: x(ins[5]),
                throttle: x(ins[6]),
                wheel_side_forward_omega: x(ins[7]),
                idle_omega: x(ins[8]),
                stall_omega: x(ins[9]),
            };
            let mut got = 0.0;
            for _ in 0..n {
                got = sc.step(&i);
                i.engine_omega = got;
            }
            c.h("omega", got, outs[0], false);
            c.same("stalled", sc.stalled(), bit(outs[1]));
            c.all("timers", &[sc.low_rpm_timer_s(), sc.restart_timer_s()], &xs::<2>(&outs[2..]), false);
        }
        _ => panic!("tag {tag} {op}"),
    }
}

fn shift_input(f: &[&str]) -> AutoShiftInput {
    AutoShiftInput {
        gear: f[0].parse().unwrap(),
        top_gear: f[1].parse().unwrap(),
        engine_rpm: x(f[2]),
        road_rpm: x(f[3]),
        lower_gear_rpm: x(f[4]),
        clutch_closed: bit(f[5]),
        throttle: x(f[6]),
        brake: x(f[7]),
        since_upshift_s: x(f[8]),
        since_downshift_s: x(f[9]),
        driven_grounded: bit(f[10]),
        driven_spinning: bit(f[11]),
    }
}

fn gearbox(c: &mut Check, tag: &str, op: &str, ins: &[&str], outs: &[&str], g: &mut (AutoShiftSchedule, ManualShiftOverride)) {
    match (tag, op) {
        ("gdefault", _) => {
            let d = create_auto_shift_input();
            let want = shift_input(outs);
            c.same("default input", d, want);
            c.h("MANUAL_OVERRIDE_S", MANUAL_OVERRIDE_S, outs[12], false);
        }
        ("S gear", "begin") => {
            g.0 = AutoShiftSchedule {
                upshift_rpm: x(ins[0]),
                limiter_rpm: x(ins[1]),
                downshift_rpm: x(ins[2]),
                lug_rpm: x(ins[3]),
                downshift_margin_rpm: x(ins[4]),
                upshift_max_brake: x(ins[5]),
                lift_throttle: x(ins[6]),
                downshift_hold_s: opt(ins[7]),
                brake_downshift: opt(ins[8]).map(|rpm| BrakeDownshift { rpm, pedal: x(ins[9]), gap_s: x(ins[10]) }),
                upshift_while_spinning: ins[11] != "-" && bit(ins[11]),
            };
            g.1 = ManualShiftOverride::default();
        }
        ("S gear", "shifted") => g.1.shifted(ins[0].parse().unwrap(), ins[1].parse().unwrap()),
        ("S gear", "tick") => g.1.tick(x(ins[0])),
        ("S gear", "clear") => g.1.clear(),
        ("S gear", "shift") => {
            let car = shift_input(ins);
            let shift = auto_shift(&car, &g.0, &mut g.1);
            let (dir, gear, timer) = g.1.state();
            c.same("autoShift", shift, outs[0].parse::<i8>().unwrap());
            c.same("override dir", dir, outs[1].parse::<i8>().unwrap());
            c.same("override gear", gear, outs[2].parse::<i32>().unwrap());
            c.h("override timerS", timer, outs[3], false);
        }
        _ => panic!("tag {tag} {op}"),
    }
}

fn check_ers_state(c: &mut Check, e: &Ers2026Control, outs: &[&str]) {
    let s = e.state();
    c.all("levelW", &[s.level_w], &xs::<1>(outs), false);
    c.same("inPeriod, limited", (s.in_period, s.limited), (bit(outs[1]), bit(outs[2])));
    c.h("holdS", s.hold_s, outs[3], false);
    c.same("prevFlatOut, superclipping", (s.prev_flat_out, s.superclipping), (bit(outs[4]), bit(outs[5])));
    c.h("superclipW", s.superclip_w, outs[6], false);
    c.same("superclipInhibited, standingStart, boostHeld", (s.superclip_inhibited, s.standing_start, s.boost_held), (bit(outs[7]), bit(outs[8]), bit(outs[9])));
    c.all("boostFromW, flatS, lastDcW, ceilings", &[s.boost_from_w, s.flat_s, e.last_dc_w, e.deploy_ceiling_w, e.fill_ceiling_w], &xs::<5>(&outs[10..]), false);
}

fn ers(c: &mut Check, tag: &str, op: &str, ins: &[&str], outs: &[&str], e: &mut Ers2026Control) {
    match (tag, op) {
        ("ek", _) => {
            let r = F1_2026_ERS;
            let got = [
                r.max_dc_w,
                r.max_torque_nm,
                r.store_j,
                r.recharge_per_lap_j,
                r.overtake_recharge_j,
                r.mech_per_dc,
                r.standing_start_kmh,
                r.limit_step_w,
                r.limit_hold_s,
                r.limit_rate_wps,
                r.limit_free_below_w,
                r.limit_free_below_kmh,
                SUPERCLIP_DC_W,
                SUPERCLIP_RAMP_WPS,
                BOOST_RAMP_WPS,
                DEPLOY_THROTTLE_START,
                CUT_ENERGY_MARGIN_J,
                BOOST_RACE_FLOOR_W,
            ];
            c.all("constants", &got, &xs::<18>(outs), false);
        }
        ("ecut", _) => {
            let (w, rate) = (x(ins[0]), x(ins[1]));
            c.all("cutEnergyJ", &[cut_energy_j(w, rate), cut_energy_j(w, F1_2026_ERS.limit_rate_wps)], &xs::<2>(outs), false);
        }
        ("esafe", _) => {
            let (en, rate) = (x(ins[0]), x(ins[1]));
            c.all("maxSafeDeployW", &[max_safe_deploy_w(en, rate), max_safe_deploy_w(en, F1_2026_ERS.limit_rate_wps)], &xs::<2>(outs), false);
        }
        ("elim", _) => {
            let v = x(ins[0]);
            let mut got = Vec::new();
            for curves in [ErsCurveSet::Base, ErsCurveSet::Rev1] {
                for ot in [false, true] {
                    for alt1 in [false, true] {
                        got.push(ers_k_deploy_limit_w(v, ot, curves, alt1));
                    }
                }
            }
            got.push(ers_k_deploy_limit_w(v, false, ErsCurveSet::Base, false));
            c.all("ersKDeployLimitW", &got, &xs::<9>(outs), false);
        }
        ("eval", _) => c.h("ersValueSPerMJ", ers_value_s_per_mj(x(ins[0]), x(ins[1]), x(ins[2])), outs[0], false),
        ("estr", _) => c.same("inStretch", in_stretch(x(ins[0]), &LapStretch { from_m: x(ins[1]), to_m: x(ins[2]) }), bit(outs[0])),
        ("S ers", "begin") => *e = Ers2026Control::default(),
        ("S ers", "arm") => e.arm_standing_start(),
        ("S ers", "release") => {
            e.release();
            check_ers_state(c, e, outs);
        }
        ("S ers", "reset") => {
            e.reset();
            check_ers_state(c, e, outs);
        }
        ("S ers", "run") => {
            let n: usize = ins[0].parse().unwrap();
            let f = &ins[1..];
            let i = ErsStepInput {
                h: x(f[0]),
                speed_kmh: x(f[1]),
                throttle: x(f[2]),
                shifting: bit(f[3]),
                soc: x(f[4]),
                overtake: bit(f[5]),
                overtake_share: x(f[6]),
                curves: match f[7] {
                    "base" => ErsCurveSet::Base,
                    "rev1" => ErsCurveSet::Rev1,
                    s => panic!("curves {s}"),
                },
                alt1_sector: bit(f[8]),
                cut_step_w: x(f[9]),
                cut_rate_wps: x(f[10]),
                reset_sector: bit(f[11]),
                boost: bit(f[12]),
                boost_capped: bit(f[13]),
                boost_hold_only: bit(f[14]),
                share: x(f[15]),
                fill_share: x(f[16]),
                value_s_per_mj: x(f[17]),
                deploy_above_s_per_mj: x(f[18]),
                superclip_below_s_per_mj: x(f[19]),
                superclip_room_j: x(f[20]),
                slow_below_kmh: F1_2026_ERS.limit_free_below_kmh,
                min_cut_w: 0.0,
                demand_ramps_through_shift: false,
            };
            let mut dc = 0.0;
            for _ in 0..n {
                dc = e.step(&i);
                e.last_dc_w = dc;
            }
            c.h("dcW", dc, outs[0], false);
            check_ers_state(c, e, &outs[1..]);
            c.same("boosting, clipping, isStandingStart", (e.boosting(), e.clipping(), e.is_standing_start()), (bit(outs[16]), bit(outs[17]), bit(outs[18])));
        }
        _ => panic!("tag {tag} {op}"),
    }
}

fn kerb_state(f: &[&str]) -> KerbHitState {
    KerbHitState {
        load_fast_n: x(f[0]),
        load_mean_n: x(f[1]),
        hit_n: x(f[2]),
        hit_pow_n2: x(f[3]),
        hit_rate_hz: x(f[4]),
        since_hit_s: x(f[5]),
        armed: bit(f[6]),
        since_felt_s: x(f[7]),
        felt_run: x(f[8]),
        felt_armed: bit(f[9]),
    }
}

/// The state and both levels: the filters run through `exp`, so the values
/// are on a transcendental path; the arming flags are compared as they are.
fn check_kerb(c: &mut Check, s: &KerbHitState, static_n: f64, outs: &[&str]) {
    let w = kerb_state(outs);
    let got = [s.load_fast_n, s.load_mean_n, s.hit_n, s.hit_pow_n2, s.hit_rate_hz, s.since_hit_s, s.since_felt_s, s.felt_run];
    let want = [w.load_fast_n, w.load_mean_n, w.hit_n, w.hit_pow_n2, w.hit_rate_hz, w.since_hit_s, w.since_felt_s, w.felt_run];
    c.all("kerb state", &got, &want, true);
    c.same("armed, feltArmed", (s.armed, s.felt_armed), (w.armed, w.felt_armed));
    c.all("levels", &[raw_kerb_hit_level(s, static_n), kerb_hit_level(s, static_n)], &xs::<2>(&outs[10..]), true);
}

fn kerb(c: &mut Check, tag: &str, op: &str, ins: &[&str], outs: &[&str], k: &mut (Option<KerbHitState>, f64, f64)) {
    match (tag, op) {
        ("hk", _) => {
            let got = [
                KERB_HIT_TAU_S,
                KERB_HIT_FAST_TAU_S,
                KERB_HIT_FULL_SHARE,
                KERB_HIT_FELT_SHARE,
                KERB_HIT_COUNT_SHARE,
                KERB_HIT_LEVEL_TAU_S,
                KERB_HIT_RATE_HOLD_S,
                KERB_FEEL_FULL_LEVEL,
            ];
            c.all("constants", &got, &xs::<8>(outs), false);
        }
        ("hdefault", _) => c.same("default state", create_kerb_hit_state(), kerb_state(outs)),
        ("hstep", _) => {
            let mut s = kerb_state(ins);
            let f = &ins[10..];
            let stat = x(f[2]);
            step_kerb_hit(&mut s, x(f[0]), bit(f[1]), stat, x(f[3]));
            check_kerb(c, &s, stat, outs);
        }
        ("hlevel0", _) => {
            let s = KerbHitState { hit_pow_n2: 1e6, felt_run: 3.0, since_felt_s: 0.0, ..create_kerb_hit_state() };
            let sn = x(ins[0]);
            c.all("levels", &[raw_kerb_hit_level(&s, sn), kerb_hit_level(&s, sn)], &xs::<2>(outs), false);
        }
        ("S kerb", "begin") => *k = (Some(create_kerb_hit_state()), x(ins[0]), x(ins[1])),
        ("S kerb", "run") => {
            let (s, stat, h) = (k.0.as_mut().unwrap(), k.1, k.2);
            for _ in 0..ins[0].parse::<usize>().unwrap() {
                step_kerb_hit(s, x(ins[1]), bit(ins[2]), stat, h);
            }
            check_kerb(c, s, stat, outs);
        }
        _ => panic!("tag {tag} {op}"),
    }
}

const OUTLINE_FIELDS: usize = 1 + 3 * PLANK_OUTLINE_MAX + 3 * PLANK_OUTLINE_MAX;

fn read_outline(f: &[&str]) -> PlankOutlineTelemetry {
    let mut o = new_plank_outline();
    o.count = x(f[0]);
    let n = PLANK_OUTLINE_MAX;
    o.points = xs(&f[1..]);
    o.skid = xs(&f[1 + 3 * n..]);
    o.min_clearance_m = xs(&f[1 + 4 * n..]);
    o.contact_s = xs(&f[1 + 5 * n..]);
    o
}

fn outline_values(o: &PlankOutlineTelemetry) -> Vec<f64> {
    let mut v = vec![o.count];
    v.extend(o.points.iter().chain(&o.skid).chain(&o.min_clearance_m).chain(&o.contact_s));
    v
}

/// A window from its fields, and how many it took.
fn read_plank(f: &[&str]) -> (PlankContactTelemetry, usize) {
    let mut w = new_plank_contact();
    w.count = x(f[0]);
    w.points = xs(&f[1..]);
    w.half_width_m = x(f[13]);
    w.peak_n = xs(&f[14..]);
    w.work_j = xs(&f[18..]);
    w.contact_s = xs(&f[22..]);
    w.min_clearance_m = xs(&f[26..]);
    w.span_s = x(f[30]);
    if bit(f[31]) {
        w.outline = Some(read_outline(&f[32..]));
        (w, 32 + OUTLINE_FIELDS)
    } else {
        w.outline = None;
        (w, 32)
    }
}

fn check_plank(c: &mut Check, got: &PlankContactTelemetry, outs: &[&str]) {
    let (want, used) = read_plank(outs);
    assert_eq!(used, outs.len());
    let values = |w: &PlankContactTelemetry| {
        let mut v = vec![w.count];
        v.extend(w.points.iter().chain([&w.half_width_m]).chain(&w.peak_n).chain(&w.work_j).chain(&w.contact_s).chain(&w.min_clearance_m));
        v.push(w.span_s);
        v
    };
    c.all("window", &values(got), &values(&want), false);
    c.same("has outline", got.outline.is_some(), want.outline.is_some());
    if let (Some(g), Some(w)) = (&got.outline, &want.outline) {
        c.all("outline", &outline_values(g), &outline_values(w), false);
    }
}

fn plank(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "pk" => {
            c.h("PLANK_FAR_M", PLANK_FAR_M, outs[0], false);
            c.same("PLANK_OUTLINE_MAX", PLANK_OUTLINE_MAX, outs[1].parse::<usize>().unwrap());
            check_plank(c, &new_plank_contact(), &outs[2..outs.len() - OUTLINE_FIELDS]);
            c.all("new outline", &outline_values(&new_plank_outline()), &outline_values(&read_outline(&outs[outs.len() - OUTLINE_FIELDS..])), false);
        }
        "pdrain" => {
            let (mut w, _) = read_plank(ins);
            drain_plank_contact(&mut w);
            check_plank(c, &w, outs);
        }
        "pcopy" => check_plank(c, &copy_plank_contact(&read_plank(ins).0), outs),
        "pmerge" => {
            let (mut into, used) = read_plank(ins);
            assert_eq!(ins[used], "|");
            let (from, _) = read_plank(&ins[used + 1..]);
            merge_plank_contact(&mut into, &from);
            check_plank(c, &into, outs);
        }
        _ => panic!("tag {tag}"),
    }
}

fn read_points(f: &[&str]) -> (Vec<OutlinePoint>, usize) {
    let n: usize = f[0].parse().unwrap();
    ((0..n).map(|k| OutlinePoint { x: x(f[1 + 2 * k]), z: x(f[2 + 2 * k]) }).collect(), 1 + 2 * n)
}

fn check_box(c: &mut Check, what: &str, b: &ContactBox, outs: &[&str]) {
    c.all(what, &[b.half_length_m, b.half_width_m, b.centre_ahead_m, b.reach_m], &xs::<4>(outs), false);
}

fn outline(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str], presets: &[CarPhysicsConfig; 2]) {
    match tag {
        "bdefault" => check_box(c, "DEFAULT_CONTACT_BOX", &default_contact_box(), outs),
        "bout" => {
            let cfg = &presets[ins[0].parse::<usize>().unwrap()];
            let slots = &cfg.compound_slots;
            let slot = match ins[1] {
                "soft" => slots.soft,
                "medium" => slots.medium,
                "hard" => slots.hard,
                "intermediate" => slots.intermediate,
                "wet" => slots.wet,
                s => panic!("slot {s}"),
            };
            let plan: Option<Vec<[f64; 2]>> = (ins[2] != "-").then(|| {
                let n: usize = ins[2].parse().unwrap();
                (0..n).map(|k| [x(ins[3 + 2 * k]), x(ins[4 + 2 * k])]).collect()
            });
            let ps = body_outline(cfg, &cfg.tyre_compounds[&slot], plan.as_deref());
            let (want, used) = read_points(outs);
            c.same("outline length", ps.len(), want.len());
            for (g, w) in ps.iter().zip(&want) {
                c.all("outline point", &[g.x, g.z], &[w.x, w.z], false);
            }
            check_box(c, "contactBoxOfBody", &contact_box_of_body(&ps, plan.as_deref()), &outs[used..]);
            check_box(c, "contactBoxOfConfig", &contact_box_of_config(cfg, plan.as_deref()).unwrap(), &outs[used + 4..]);
        }
        "bcfg" => check_box(c, "contactBoxOfConfig", &contact_box_of_config(&presets[ins[0].parse::<usize>().unwrap()], None).unwrap(), outs),
        "bhull" => {
            let (ps, _) = read_points(ins);
            let hull = convex_hull_indices(&ps);
            let n: usize = outs[0].parse().unwrap();
            let want: Vec<usize> = outs[1..=n].iter().map(|s| s.parse().unwrap()).collect();
            c.same("convexHullIndices", hull, want);
            check_box(c, "contactBoxOfOutline", &contact_box_of_outline(&ps), &outs[1 + n..]);
        }
        "bedges" => {
            let k: usize = ins[0].parse().unwrap();
            let corners: Vec<f64> = ins[1..=2 * k].iter().map(|s| x(s)).collect();
            let mut edges = vec![9.0; OUTLINE_EDGE_STRIDE * k];
            write_outline_edges(&corners, k, &mut edges);
            let want: Vec<f64> = outs.iter().map(|s| x(s)).collect();
            c.all("writeOutlineEdges", &edges, &want, false);
        }
        _ => panic!("tag {tag}"),
    }
}

fn texture(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "tk" => c.h("ROAD_TEXTURE_RMS_M", road_texture_rms_m(), outs[0], true),
        "tprof" if ins[0] == "sebring" => {
            let p = circuit_road_profile(Some("sebring")).unwrap();
            c.h("baseRoughnessScale", p.base_roughness_scale, outs[0], false);
            c.same("zones", p.slab_zones.len(), outs[1].parse::<usize>().unwrap());
            for (k, z) in p.slab_zones.iter().enumerate() {
                let got = [
                    z.cx,
                    z.cz,
                    z.half_x,
                    z.half_z,
                    z.fade_m,
                    z.roughness_scale,
                    z.grid_angle_rad,
                    z.slab_length_m,
                    z.slab_width_m,
                    z.slab_amp_m,
                    z.seam_amp_m,
                    z.seam_sigma_m,
                ];
                c.all("slab zone", &got, &xs::<12>(&outs[2 + 12 * k..]), false);
            }
        }
        "tprof" => {
            let id = (ins[0] != "-").then(|| ins[0].trim_matches('"'));
            c.same("circuitRoadProfile", circuit_road_profile(id).is_some(), bit(outs[0]));
        }
        "th" => {
            let profile = (ins[4] == "sebring").then(|| circuit_road_profile(Some("sebring")).unwrap());
            let mut slope = RoadTextureSlope { dhdx: 7.0, dhdz: 7.0 };
            let with = bit(ins[3]);
            let h = road_texture_height_m(x(ins[0]), x(ins[1]), x(ins[2]), with.then_some(&mut slope), profile, x(ins[5]));
            c.h("roadTextureHeightM", h, outs[0], true);
            c.same("slope written", outs.len(), if with { 3 } else { 1 });
            if with {
                c.all("slope", &[slope.dhdx, slope.dhdz], &xs::<2>(&outs[1..]), true);
            }
        }
        _ => panic!("tag {tag}"),
    }
}

fn read_windows(f: &[&str]) -> (Vec<LapWindow>, usize) {
    let n: usize = f[0].parse().unwrap();
    ((0..n).map(|k| LapWindow { start: x(f[1 + 2 * k]), end: x(f[2 + 2 * k]) }).collect(), 1 + 2 * n)
}

fn straight(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "zk" => {
            let got = [
                STRAIGHT_NOTICE_M,
                FLAP_PRESS_REACH_M,
                FLAP_PRESS_MAX_WAIT_S,
                LOW_GRIP_ZONE_DELAY_M,
                STRAIGHT_MAX_CURVATURE,
                STRAIGHT_MIN_M,
                STRAIGHT_KINK_MAX_M,
                STRAIGHT_KINK_MIN_RADIUS_M,
            ];
            c.all("constants", &got, &xs::<8>(outs), false);
        }
        "zin" => {
            let a = xs::<4>(ins);
            c.same("inLapWindow, inDelayedLapWindow", (in_lap_window(a[0], a[1], a[2]), in_delayed_lap_window(a[0], a[1], a[2], a[3])), (bit(outs[0]), bit(outs[1])));
        }
        "zmerge" => {
            let (ws, _) = read_windows(ins);
            let (want, _) = read_windows(outs);
            let got = merge_lap_windows(&ws);
            c.same("merged count", got.len(), want.len());
            for (g, w) in got.iter().zip(&want) {
                c.all("merged window", &[g.start, g.end], &[w.start, w.end], false);
            }
        }
        "zfor" => {
            let (ws, _) = read_windows(&ins[3..]);
            let r = lap_window_for(x(ins[0]), &ws, x(ins[1]), x(ins[2]));
            c.same("found", r.is_some(), bit(outs[0]));
            if let Some((w, ahead)) = r {
                c.all("window, aheadM", &[w.start, w.end, ahead], &xs::<3>(&outs[1..]), false);
            }
        }
        _ => panic!("tag {tag}"),
    }
}

fn module_of(tag: &str) -> &'static str {
    match tag {
        "khp" | "kc" | "kcdefault" | "ka" => "suspension_kinematics",
        "ccoef" | "cstep" => "suspension_compliance",
        "stk" | "chl" | "trail" | "sfa" | "pts" | "spt" | "kpm" | "drt" => "steering_torque",
        "wclean" | "wake" | "wroll" | "wair" => "aero_wake",
        "arc" | "rrr" | "rns" | "rsfp" | "ras" | "rlagk" | "rlag" | "rblend" => "aero_road_frame",
        "sk" | "cpe" | "ssr" | "S stall" => "stall_controller",
        "gdefault" | "S gear" => "auto_gearbox",
        "ek" | "ecut" | "esafe" | "elim" | "eval" | "estr" | "S ers" => "ers_2026",
        "hk" | "hdefault" | "hstep" | "S kerb" | "hlevel0" => "kerb_hits",
        "pk" | "pdrain" | "pcopy" | "pmerge" => "plank_contact",
        "bdefault" | "bout" | "bcfg" | "bhull" | "bedges" => "body_outline",
        "tk" | "tprof" | "th" => "road_texture",
        "zk" | "zin" | "zmerge" | "zfor" => "straight_mode_zones",
        t => panic!("tag {t}"),
    }
}

#[test]
fn vehicle_parts_match_the_ts() {
    let text = oracle("vehicle_parts_ts.txt");
    let mut c = Check { survey: std::env::var_os("LC_PARITY_SURVEY").map(|_| Default::default()), ..Check::default() };
    let mut sets = Vec::new();
    let mut seq = Seq::default();
    let presets = [CarPhysicsConfig::amg_gt3(), CarPhysicsConfig::lc26_tuned()];
    let sink = CarPhysicsConfig::from_json_str(&oracle("kitchen_sink.json")).unwrap();
    for l in text.lines().filter(|l| !l.starts_with('#')) {
        let (lhs, rhs) = l.split_once(" = ").unwrap_or_else(|| panic!("line {l}"));
        let lf: Vec<&str> = lhs.split(' ').filter(|s| !s.is_empty()).collect();
        let outs: Vec<&str> = rhs.split(' ').filter(|s| !s.is_empty()).collect();
        // A sequence line: `S <kind> <op> <inputs>`
        let (tag, op, ins) = if lf[0] == "S" { (format!("S {}", lf[1]), lf[2], &lf[3..]) } else { (lf[0].to_owned(), "", &lf[1..]) };
        let module = module_of(&tag);
        c.case(module, l.get(..60).unwrap_or(l));
        match module {
            "suspension_kinematics" => kinematics(&mut c, &tag, ins, &outs, &mut sets),
            "suspension_compliance" => compliance(&mut c, &tag, ins, &outs, &presets),
            "steering_torque" => steering(&mut c, &tag, ins, &outs),
            "aero_wake" => wake(&mut c, &tag, ins, &outs),
            "aero_road_frame" => road_frame(&mut c, &tag, ins, &outs, &presets, &sink),
            "stall_controller" => stall(&mut c, &tag, op, ins, &outs, &mut seq.stall),
            "auto_gearbox" => gearbox(&mut c, &tag, op, ins, &outs, &mut seq.gear),
            "ers_2026" => ers(&mut c, &tag, op, ins, &outs, &mut seq.ers),
            "kerb_hits" => kerb(&mut c, &tag, op, ins, &outs, &mut seq.kerb),
            "plank_contact" => plank(&mut c, &tag, ins, &outs),
            "body_outline" => outline(&mut c, &tag, ins, &outs, &presets),
            "road_texture" => texture(&mut c, &tag, ins, &outs),
            "straight_mode_zones" => straight(&mut c, &tag, ins, &outs),
            m => panic!("module {m}"),
        }
    }
    let cases = c.report();
    for (module, min) in [
        ("suspension_kinematics", 850),
        ("suspension_compliance", 150),
        ("steering_torque", 300),
        ("aero_wake", 200),
        ("aero_road_frame", 300),
        ("stall_controller", 300),
        ("auto_gearbox", 300),
        ("ers_2026", 700),
        ("kerb_hits", 500),
        ("plank_contact", 20),
        ("body_outline", 90),
        ("road_texture", 150),
        ("straight_mode_zones", 180),
    ] {
        assert!(cases.get(module).copied().unwrap_or(0) >= min, "{module}: {:?} cases", cases.get(module));
    }
}
