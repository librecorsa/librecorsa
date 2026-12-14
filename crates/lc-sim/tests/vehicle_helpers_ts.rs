//! The `vehicle` module against the TS it ports (`tests/oracle/vehicle_helpers_ts.txt`, from
//! `gen_vehicle_helpers.mts`): `VehiclePhysics.ts`'s exported helpers and three's `Vector3` / `Quaternion`.
//!
//! Outputs computed with basic IEEE operations only must match the TS to the bit. Outputs on a path through a
//! transcendental may differ by the correctly rounded `lc_math::det64` against V8's fdlibm: within 2 ulp or 1e-12
//! relative.

mod common;

use common::check::Check;
use common::{hex_f64, numbers_sorted, oracle};
use lc_sim::config::{BumpStopSettingsUnits, CarPhysicsConfig, DamperSettingsUnits, SuspensionSettingUnits, TyresCompoundData, TyresPressureData};
use lc_sim::vehicle::{
    AI_LITE_LEVERS, BUMP_RUBBER_DEFAULTS, CONTACT_MAX_SLOPE, CombinedSlip, DEG2RAD, EulerOrder, HEAT_HISTORY_LOSS_PER_SQRT_KKS,
    MIN_ROLLING_RADIUS_M, Quat, RAD2DEG, RADS2RPM, RIM_GAS_DEFAULTS, RPM2RADS, RimGas, STRIP_CAMBER_SHIFT, TyreAxis, TyreRuntime, Vec3,
    WEAR_PER_C_LN, WHEEL_NAMES, bump_rubber_force, combined_slip_forces, compute_band_load_shares, create_tyre_runtime, damper_force,
    default_cold_pressure_psi, flat_spot_thump_nm, grip_curve_peak_window_c, heat_history_grip, rolling_heat_loss, spring_deflection_for,
    spring_force, strip_load_grip, tyre_carcass_stiffness_factor, tyre_cornering_stiffness_load_factor, tyre_grain_thresholds_c,
    tyre_peak_mu, tyre_peak_slip_tan, tyre_pressure_grip, tyre_slip_curve, wear_cliff_share, wear_temperature_factor,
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

fn hx(f: &[&str]) -> Vec<f64> {
    f.iter().map(|s| hex_f64(s)).collect()
}

fn rim_gas_nums(r: &RimGas) -> [f64; 11] {
    [
        r.rim_heat_capacity_jk,
        r.rim_brake_overlap_area_m2,
        r.disc_to_rim_emissivity,
        r.disc_to_rim_convection_wk[0],
        r.disc_to_rim_convection_wk[1],
        r.rim_to_ambient_convection_wk[0],
        r.rim_to_ambient_convection_wk[1],
        r.rim_to_gas_conductance_wk,
        r.carcass_to_gas_conductance_wk,
        r.gas_heat_capacity_jk,
        r.carcass_volume_stretch_per_psi,
    ]
}

/// The configs by index and their runtimes, built once per (config, compound, axle).
struct Configs {
    cfgs: [CarPhysicsConfig; 3],
    runtimes: Vec<((usize, String, bool), TyreRuntime)>,
}

impl Configs {
    fn compound(&self, ci: &str, name: &str) -> &TyresCompoundData {
        let cfg = &self.cfgs[ci.parse::<usize>().unwrap()];
        cfg.tyre_compounds.iter().find(|(k, _)| k.as_str() == name).map(|(_, v)| v).unwrap_or_else(|| panic!("compound {name}"))
    }

    fn runtime(&mut self, ci: &str, name: &str, rear: &str) -> &TyreRuntime {
        let key = (ci.parse::<usize>().unwrap(), name.to_owned(), bit(rear));
        if let Some(i) = self.runtimes.iter().position(|(k, _)| *k == key) {
            return &self.runtimes[i].1;
        }
        let rt = create_tyre_runtime(self.compound(ci, name), key.2);
        self.runtimes.push((key, rt));
        &self.runtimes.last().unwrap().1
    }
}

fn constants(c: &mut Check, tag: &str, outs: &[&str]) {
    match tag {
        "kc" => {
            // Those V8 rounds at load: tan(0.6) and ln(1.02) are pinned to its bits
            c.h("CONTACT_MAX_SLOPE", CONTACT_MAX_SLOPE, outs[0], false);
            c.h("WEAR_PER_C_LN", WEAR_PER_C_LN, outs[1], false);
            c.h("RPM2RADS", RPM2RADS, outs[2], false);
            c.h("RADS2RPM", RADS2RPM, outs[3], false);
            c.h("DEG2RAD", DEG2RAD, outs[4], false);
            c.h("RAD2DEG", RAD2DEG, outs[5], false);
        }
        "kmin" => c.h("MIN_ROLLING_RADIUS_M", MIN_ROLLING_RADIUS_M, outs[0], false),
        "krim" => c.all("RIM_GAS_DEFAULTS", &rim_gas_nums(&RIM_GAS_DEFAULTS), &hx(outs), false),
        "kbump" => {
            let b = BUMP_RUBBER_DEFAULTS;
            c.all("BUMP_RUBBER_DEFAULTS", &[b.damper, b.rising_damper, b.rebound_elastic_share, b.rebound_damper_share], &hx(outs), false);
        }
        "kai" => {
            let a = AI_LITE_LEVERS;
            c.same("kinematicsOncePerStep", a.kinematics_once_per_step, bit(outs[0]));
            c.same("rearKinematicsCache", a.rear_kinematics_cache, bit(outs[1]));
            c.same("skipRoadTexture", a.skip_road_texture, bit(outs[2]));
            c.same("plankProbeOncePerStep", a.plank_probe_once_per_step, bit(outs[3]));
            let nums = [
                f64::from(a.far_substeps),
                a.far_distance_m,
                a.rail_distance_m,
                a.rail_exit_distance_m,
                a.rail_dwell_s,
                a.battle_promote_m,
                f64::from(a.tier2_autopilot_div),
            ];
            c.all("levers", &nums, &hx(&outs[4..11]), false);
            c.same("tier3Kinematic", a.tier3_kinematic, bit(outs[11]));
            c.h("railPaceFactor", a.rail_pace_factor, outs[12], false);
        }
        "kwheel" => c.same("WHEEL_NAMES", WHEEL_NAMES.to_vec(), outs.to_vec()),
        t => panic!("tag {t}"),
    }
}

fn heat(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "hroll" => c.h("rollingHeatLoss", rolling_heat_loss(hex_f64(ins[0]), hex_f64(ins[1])), outs[0], true),
        "hwear" => c.h("wearTemperatureFactor", wear_temperature_factor(hex_f64(ins[0]), hex_f64(ins[1])), outs[0], true),
        "hhist" => {
            let loss = opt(ins[1]).unwrap_or(HEAT_HISTORY_LOSS_PER_SQRT_KKS);
            c.h("heatHistoryGrip", heat_history_grip(hex_f64(ins[0]), loss), outs[0], false);
        }
        "hflat" => {
            let v = hx(ins);
            c.h("flatSpotThumpNm", flat_spot_thump_nm(v[0], v[1], v[2], v[3], &v[4..]), outs[0], true);
        }
        t => panic!("tag {t}"),
    }
}

fn springs(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    match tag {
        "sspr" => {
            let s = SuspensionSettingUnits {
                wheel_rate: hex_f64(ins[0]),
                helper_rate: hex_f64(ins[1]),
                helper_range: hex_f64(ins[2]),
                progressive_rate: opt(ins[3]),
            };
            c.h("springForce", spring_force(hex_f64(ins[4]), &s), outs[0], false);
            c.h("springDeflectionFor", spring_deflection_for(hex_f64(ins[5]), &s), outs[1], false);
        }
        "sdamp" => {
            let v = hx(&ins[..6]);
            let d = DamperSettingsUnits { slow_bump: v[0], fast_bump: v[1], slow_rebound: v[2], fast_rebound: v[3] };
            let rk = opt(ins[6]).unwrap_or(v[5]);
            c.h("damperForce", damper_force(&d, v[4], v[5], rk), outs[0], false);
        }
        "sstrip" => {
            let v = hx(ins);
            c.h("stripLoadGrip", strip_load_grip(&[v[0], v[1], v[2]], v[3], v[4], v[5], v[6]), outs[0], true);
        }
        "sband" => {
            let v = hx(&ins[..5]);
            let mut o = [0.0; 3];
            compute_band_load_shares(&mut o, v[0], v[1], v[2], v[3], v[4], opt(ins[5]).unwrap_or(STRIP_CAMBER_SHIFT), opt(ins[6]).unwrap_or(0.0));
            c.all("computeBandLoadShares", &o, &hx(outs), false);
        }
        "sbump" => {
            let bs = BumpStopSettingsUnits {
                range: 0.0,
                rate: hex_f64(ins[0]),
                progression: hex_f64(ins[1]),
                hard_stop: None,
                packer_gap: None,
                damper: opt(ins[2]),
                rising_damper: opt(ins[3]),
                rebound_elastic_share: opt(ins[4]),
                rebound_damper_share: opt(ins[5]),
            };
            let got = bump_rubber_force(&bs, hex_f64(ins[6]), hex_f64(ins[7]), hex_f64(ins[8]));
            c.h("bumpRubberForce", got, outs[0], false);
        }
        t => panic!("tag {t}"),
    }
}

fn runtime_fields(c: &mut Check, t: &TyreRuntime, rear: bool, outs: &[&str]) {
    let flags = [t.use_falloff, t.dy_curve.is_some(), t.dx_curve.is_some(), t.camber_lut.is_some(), t.wear_curve.is_some(), t.brush.is_some()];
    for (i, f) in flags.iter().enumerate() {
        c.same(&format!("flag{i}"), *f, bit(outs[i]));
    }
    let n: usize = outs[6].parse().unwrap();
    let l = &t.layers;
    let g = &t.grain;
    let mut exact = vec![
        t.fz0,
        t.p_ky2,
        t.peak_force_y0,
        t.peak_slip_ratio,
        t.falloff_level,
        t.falloff_slope,
        t.camber_thrust_limit,
        t.brake_dx_mod,
        g.grain_below,
        g.heal_from,
        g.heal_to,
        g.blister_above,
        t.peak_window_c[0],
        t.peak_window_c[1],
        t.thermal_size,
        t.wear_out_km,
        t.heat_history_loss,
        l.c_surf,
        l.c_sub,
        l.c_core,
        l.g12,
        l.g23,
        l.fric_to_sub,
        l.roll_to_sub,
    ];
    exact.extend(rim_gas_nums(&t.rim_gas));
    c.all("runtime", &exact, &hx(&outs[7..7 + n]), false);
    let trans = [
        t.tan_peak_angle,
        t.b,
        t.c,
        t.nominal_peak_brake_slip,
        t.nominal_peak_drive_slip,
        t.dry_overheat_sensitivity,
        t.wear_cliff,
    ];
    c.all("runtime trans", &trans, &hx(&outs[7 + n..14 + n]), true);
    let nd: usize = outs[14 + n].parse().unwrap();
    if rear {
        let mut got = Vec::new();
        numbers_sorted(&serde_json::to_value(&t.data).unwrap(), &mut got);
        c.all("data", &got, &hx(&outs[15 + n..15 + n + nd]), false);
    } else {
        assert_eq!(nd, 0);
    }
}

fn tyres(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str], cf: &mut Configs) {
    match tag {
        "tcold" => {
            let got = default_cold_pressure_psi(cf.compound(ins[0], ins[1]));
            c.h("defaultColdPressurePsi", got, outs[0], false);
        }
        "trt" => {
            let t = cf.runtime(ins[0], ins[1], ins[2]).clone();
            runtime_fields(c, &t, bit(ins[2]), outs);
        }
        "tmu" => {
            let t = cf.runtime(ins[0], ins[1], ins[2]);
            let fz = hex_f64(ins[3]);
            let got = [tyre_peak_mu(t, fz, TyreAxis::Y), tyre_peak_mu(t, fz, TyreAxis::X), tyre_cornering_stiffness_load_factor(t, fz), tyre_peak_slip_tan(t, fz)];
            c.all("tyrePeakMu/csLoad/peakSlipTan", &got, &hx(outs), true);
        }
        "tcarc" => {
            let t = cf.runtime(ins[0], ins[1], ins[2]);
            let got = [tyre_carcass_stiffness_factor(&t.data.thermal_data, hex_f64(ins[3])), tyre_pressure_grip(&t.data.pressure_data, hex_f64(ins[4]))];
            c.all("carcass/pressureGrip", &got, &hx(outs), false);
        }
        "tslip" => {
            let t = cf.runtime(ins[0], ins[1], ins[2]);
            c.h("tyreSlipCurve", tyre_slip_curve(t, hex_f64(ins[3])), outs[0], true);
        }
        "tcomb" => {
            let t = cf.runtime(ins[0], ins[1], ins[2]);
            let mut o = CombinedSlip::default();
            combined_slip_forces(t, &t.data.model_data, hex_f64(ins[3]), hex_f64(ins[4]), &mut o);
            c.all("combinedSlipForces", &[o.fx, o.fy, o.sx, o.sy], &hx(outs), true);
        }
        "tslipx" => {
            let mut t = cf.runtime("0", cf.cfgs[0].tyre_compounds.keys().next().unwrap().as_str(), "0").clone();
            let v = hx(&ins[..2]);
            (t.b, t.c) = (v[0], v[1]);
            t.use_falloff = bit(ins[2]);
            t.falloff_level = hex_f64(ins[3]);
            t.falloff_slope = hex_f64(ins[4]);
            c.h("tyreSlipCurve", tyre_slip_curve(&t, hex_f64(ins[5])), outs[0], true);
        }
        "tpgx" => {
            let mut p: TyresPressureData = cf.cfgs[0].tyre_compounds.values().next().unwrap().pressure_data.clone();
            p.optimal_psi = hex_f64(ins[0]);
            p.pressure_grip_sensitivity = hex_f64(ins[1]);
            p.pressure_grip_loss_per_psi = opt(ins[2]);
            c.h("tyrePressureGrip", tyre_pressure_grip(&p, hex_f64(ins[3])), outs[0], false);
        }
        "tgrain" => {
            let g = tyre_grain_thresholds_c([hex_f64(ins[0]), hex_f64(ins[1])]);
            c.all("tyreGrainThresholdsC", &[g.grain_below, g.heal_from, g.heal_to, g.blister_above], &hx(outs), false);
        }
        "tpeakw" => {
            let v = hx(ins);
            let curve: Vec<[f64; 2]> = v.chunks(2).map(|p| [p[0], p[1]]).collect();
            c.all("gripCurvePeakWindowC", &grip_curve_peak_window_c(&curve), &hx(outs), false);
        }
        "twear" => {
            if ins[0] == "-" {
                // The generic wear law's curve runs through `wearGripMultiplier`
                c.h("wearCliffShare", wear_cliff_share(None), outs[0], true);
            } else {
                let v = hx(&ins[1..]);
                let curve: Vec<[f64; 2]> = v.chunks(2).map(|p| [p[0], p[1]]).collect();
                c.h("wearCliffShare", wear_cliff_share(Some(&curve)), outs[0], curve.len() <= 1);
            }
        }
        t => panic!("tag {t}"),
    }
}

fn v3(f: &[&str]) -> Vec3 {
    Vec3::new(hex_f64(f[0]), hex_f64(f[1]), hex_f64(f[2]))
}

fn q4(f: &[&str]) -> Quat {
    Quat::new(hex_f64(f[0]), hex_f64(f[1]), hex_f64(f[2]), hex_f64(f[3]))
}

fn math(c: &mut Check, tag: &str, ins: &[&str], outs: &[&str]) {
    let want = hx(outs);
    match tag {
        "mvec" => {
            let (a, b, q, s) = (v3(&ins[0..3]), v3(&ins[3..6]), q4(&ins[6..10]), hex_f64(ins[10]));
            let mut cr = a;
            cr.cross(b);
            let ap = a.rotated(q);
            let mut nz = v3(&ins[11..14]);
            nz.normalize();
            let mut ads = a;
            ads.add_scaled_vector(b, s);
            let mut ds = a;
            ds.divide_scalar(hex_f64(ins[14]));
            let got = [cr, ap, nz, ads, ds].iter().flat_map(|v| v.to_array()).chain([a.dot(b), a.length(), a.length_sq()]).collect::<Vec<_>>();
            c.all("Vector3", &got, &want, false);
        }
        "mquat" => {
            let (q, r) = (q4(&ins[0..4]), q4(&ins[4..8]));
            let mut mul = q;
            mul.multiply(r);
            let mut pre = q;
            pre.premultiply(r);
            let inv = q.inverted();
            let mut qn = q4(&ins[8..12]);
            qn.normalize();
            let cols = q.basis();
            let got = [mul, pre, inv, qn]
                .iter()
                .flat_map(|q| [q.x, q.y, q.z, q.w])
                .chain(cols.iter().flat_map(|v| v.to_array()))
                .chain([q.dot(r), q.length()])
                .collect::<Vec<_>>();
            c.all("Quaternion", &got, &want, false);
        }
        "mtrig" => {
            let (ex, ey, ez) = (hex_f64(ins[0]), hex_f64(ins[1]), hex_f64(ins[2]));
            let mut xyz = Quat::IDENTITY;
            xyz.set_from_euler(ex, ey, ez, EulerOrder::Xyz);
            let mut yxz = Quat::IDENTITY;
            yxz.set_from_euler(ex, ey, ez, EulerOrder::Yxz);
            let mut aa = Quat::IDENTITY;
            aa.set_from_axis_angle(v3(&ins[3..6]), hex_f64(ins[6]));
            let got = [xyz, yxz, aa].iter().flat_map(|q| [q.x, q.y, q.z, q.w]).collect::<Vec<_>>();
            c.all("setFromEuler/AxisAngle", &got, &want, true);
        }
        t => panic!("tag {t}"),
    }
}

fn module_of(tag: &str) -> &'static str {
    match tag.as_bytes()[0] {
        b'k' => "constants",
        b'h' => "heat_wear_flat",
        b's' => "springs_dampers",
        b't' => "tyres",
        b'm' => "math3d",
        _ => panic!("tag {tag}"),
    }
}

#[test]
fn vehicle_helpers_match_the_ts() {
    let text = oracle("vehicle_helpers_ts.txt");
    let mut c = Check { survey: std::env::var_os("LC_PARITY_SURVEY").map(|_| Default::default()), ..Check::default() };
    let mut cf = Configs {
        cfgs: [CarPhysicsConfig::amg_gt3(), CarPhysicsConfig::lc26_tuned(), CarPhysicsConfig::from_json_str(&oracle("kitchen_sink.json")).unwrap()],
        runtimes: Vec::new(),
    };
    for l in text.lines().filter(|l| !l.starts_with('#')) {
        let (lhs, rhs) = l.split_once(" = ").unwrap_or_else(|| panic!("line {l}"));
        let lf: Vec<&str> = lhs.split(' ').filter(|s| !s.is_empty()).collect();
        let outs: Vec<&str> = rhs.split(' ').filter(|s| !s.is_empty()).collect();
        let (tag, ins) = (lf[0], &lf[1..]);
        let module = module_of(tag);
        c.case(module, l.get(..60).unwrap_or(l));
        match module {
            "constants" => constants(&mut c, tag, &outs),
            "heat_wear_flat" => heat(&mut c, tag, ins, &outs),
            "springs_dampers" => springs(&mut c, tag, ins, &outs),
            "tyres" => tyres(&mut c, tag, ins, &outs, &mut cf),
            "math3d" => math(&mut c, tag, ins, &outs),
            m => panic!("module {m}"),
        }
    }
    let cases = c.report();
    for (module, min) in [("constants", 6), ("heat_wear_flat", 400), ("springs_dampers", 850), ("tyres", 1000), ("math3d", 240)] {
        assert!(cases.get(module).copied().unwrap_or(0) >= min, "{module}: {:?} cases", cases.get(module));
    }
}
