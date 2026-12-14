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
use lc_sim::config::Actuation;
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

fn module_of(tag: &str) -> &'static str {
    match tag {
        "khp" | "kc" | "kcdefault" | "ka" => "suspension_kinematics",
        t => panic!("tag {t}"),
    }
}

#[test]
fn vehicle_parts_match_the_ts() {
    let text = oracle("vehicle_parts_ts.txt");
    let mut c = Check { survey: std::env::var_os("LC_PARITY_SURVEY").map(|_| Default::default()), ..Check::default() };
    let mut sets = Vec::new();
    for l in text.lines().filter(|l| !l.starts_with('#')) {
        let (lhs, rhs) = l.split_once(" = ").unwrap_or_else(|| panic!("line {l}"));
        let lf: Vec<&str> = lhs.split(' ').collect();
        let outs: Vec<&str> = rhs.split(' ').filter(|s| !s.is_empty()).collect();
        let tag = lf[0];
        c.case(module_of(tag), l.get(..60).unwrap_or(l));
        match module_of(tag) {
            "suspension_kinematics" => kinematics(&mut c, tag, &lf[1..], &outs, &mut sets),
            m => panic!("module {m}"),
        }
    }
    let cases = c.report();
    assert!(cases["suspension_kinematics"] >= 1000);
}
