//! The `vehicle` module against the TS it ports (`tests/oracle/vehicle_helpers_ts.txt`, from
//! `gen_vehicle_helpers.mts`): `VehiclePhysics.ts`'s exported helpers and three's `Vector3` / `Quaternion`.
//!
//! Outputs computed with basic IEEE operations only must match the TS to the bit. Outputs on a path through a
//! transcendental may differ by the correctly rounded `lc_math::det64` against V8's fdlibm: within 2 ulp or 1e-12
//! relative.

mod common;

use common::check::Check;
use lc_sim::config::{DeliveryInput, ErsRegulations, PerformanceModeName, PhysicsTyreCompound};
use lc_sim::aero_wake::AeroWakeState;
use lc_sim::plank_contact::PlankContactTelemetry;
use lc_sim::stall_controller::StallStepInput;
use lc_sim::vehicle::aero::OpenFlaps;
use lc_track::{GroundHit, GroundQuery, SurfaceKind, TrackEvolutionSample};
use common::{hex_f64, numbers_sorted, oracle};
use lc_sim::config::{BumpStopSettingsUnits, CarPhysicsConfig, DamperSettingsUnits, SuspensionSettingUnits, TyresCompoundData, TyresPressureData};
use lc_sim::vehicle::{
    AI_LITE_LEVERS, BUMP_RUBBER_DEFAULTS, CONTACT_MAX_SLOPE, CombinedSlip, DEG2RAD, EulerOrder, HEAT_HISTORY_LOSS_PER_SQRT_KKS,
    MIN_ROLLING_RADIUS_M, Quat, RAD2DEG, RADS2RPM, RIM_GAS_DEFAULTS, RPM2RADS, RimGas, STRIP_CAMBER_SHIFT, TyreAxis, TyreRuntime, Vec3,
    DiffPhase, DrsFlaps, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions, WEAR_PER_C_LN, WHEEL_NAMES, bump_rubber_force, combined_slip_forces, compute_band_load_shares, create_tyre_runtime, damper_force,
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
    cfgs: [CarPhysicsConfig; 6],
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

fn new_car(cf: &Configs, ci: &str) -> VehiclePhysics {
    // The TypeScript sim's helpers: V3
    let mut options = VehiclePhysicsOptions::new(cf.cfgs[ci.parse::<usize>().unwrap()].clone());
    options.model = lc_sim::PhysicsModel::V3;
    VehiclePhysics::new(options)
}

fn compound_named(cf: &Configs, ci: &str, name: &str) -> PhysicsTyreCompound {
    *cf.cfgs[ci.parse::<usize>().unwrap()].tyre_compounds.keys().find(|k| k.as_str() == name).unwrap_or_else(|| panic!("compound {name}"))
}

fn hp_nums(h: &lc_sim::suspension_kinematics::DoubleWishboneHardpoints) -> Vec<f64> {
    let mut v: Vec<f64> =
        [h.car_top_front, h.car_top_rear, h.car_bottom_front, h.car_bottom_rear, h.tyre_top, h.tyre_bottom, h.car_steer, h.tyre_steer]
            .iter()
            .flatten()
            .copied()
            .collect();
    v.extend([h.tie_rod_length_m, h.rack_travel_per_steer_rad, h.rocker_progressivity_per_m, h.static_caster_trail_m]);
    v
}

fn idx_list(v: &[usize]) -> String {
    v.iter().map(ToString::to_string).collect::<Vec<_>>().join(",")
}

fn car_static(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let car = new_car(cf, ins[0]);
    c.same("drivenWheels", idx_list(&car.driven_wheels), outs[0].to_owned());
    c.same("coupledWheels", car.coupled_wheels.map_or_else(|| "-".to_owned(), |w| idx_list(&w)), outs[1].to_owned());
    let flags = [car.turbocharged, car.coolant_model, car.drag_at_elements, car.axles[0].heave_active, car.axles[1].heave_active];
    for (i, f) in flags.iter().enumerate() {
        c.same(&format!("flag{i}"), *f, bit(outs[2 + i]));
    }
    c.same("wings", car.wings.len().to_string(), outs[7].to_owned());
    c.same("wallOutline", idx_list(&car.wall_outline), outs[8].to_owned());
    c.same("motorDeployKw", car.motor_deploy_kw.map(f64::to_bits), opt(outs[9]).map(f64::to_bits));
    c.same("regenKw", car.regen_kw.map(f64::to_bits), opt(outs[10]).map(f64::to_bits));
    c.same("electricDriveMode", car.electric_drive_mode.to_string(), outs[11].to_owned());
    let np: usize = outs[12].parse().unwrap();
    assert_eq!(np, car.wall_probe_points.len(), "wall probe points");
    let s = &car.auto_shift_schedule;
    let mut got = vec![
        car.cg_to_front_m,
        car.cg_to_rear_m,
        car.wheelbase_m,
        car.max_steer_rad,
        car.floor_offset_y,
        car.e_axle_vectoring,
        car.e_axle_battery_j,
        car.peak_engine_power_w,
        car.steer_compliance_rad_per_n,
        car.ffb_mechanical_trail_m,
        car.ffb_reference_nm,
        car.brake_start_temp_c,
        car.base_torsion_k,
        car.base_torsion_c,
        car.torsion_front_share,
        car.torsion_max_rad,
        car.engine_omega,
        car.ers_energy_j,
        car.live_brake_migration_amount,
        car.diff_entry_level,
        car.diff_mid_level,
        car.diff_exit_level,
        car.air_density,
        car.ambient_c,
        car.track_temp_c,
        car.wall_outline_radius,
        car.wall_query_radius,
    ];
    got.extend(car.wall_probe_points.iter().flat_map(|p| p.to_array()));
    got.extend([s.upshift_rpm, s.limiter_rpm, s.downshift_rpm, s.lug_rpm, s.downshift_margin_rpm, s.downshift_hold_s.unwrap()]);
    got.extend([car.telemetry.ers_current_charge, car.telemetry.ers_max_charge, car.telemetry.ers_max_deploy]);
    got.extend(hp_nums(&car.rear_susp_hardpoints));
    let want = hx(&outs[13..outs.len() - 1]);
    assert_eq!(got.len(), want.len(), "co count");
    // The hardpoints run through the kinematics' trigonometry
    let nk = 28;
    let split = got.len() - nk;
    c.all("constructor", &got[..split], &want[..split], false);
    for (i, (g, w)) in got[split..].iter().zip(&want[split..]).enumerate() {
        c.fk(&format!("rearSuspHardpoints[{i}]"), *g, *w);
    }
    c.h("staticRakeDeg", car.static_rake_deg, outs[outs.len() - 1], true);
}

fn car_state_after(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    for op in &ins[1..] {
        let parts: Vec<&str> = op.split(':').collect();
        match parts[0] {
            "f" => car.set_fuel_mass(hex_f64(parts[1])),
            "c" => car.set_compound(compound_named(cf, ins[0], parts[1])),
            "b" => car.tyre_blankets = (parts[1] != "-").then(|| bit(parts[1])),
            "g" => car.cold_garage_start = bit(parts[1]),
            "k" => car.set_tyre_blanket_state(),
            "r" => car.refresh_static_geometry(),
            "cd" => car.set_front_caster_delta_deg(hex_f64(parts[1])),
            "tw" => car.set_track_width_delta_m(hex_f64(parts[1]), hex_f64(parts[2])),
            "ts" => car.set_chassis_torsion_scale(hex_f64(parts[1])),
            o => panic!("op {o}"),
        }
    }
    let mut got = Vec::new();
    for w in &car.wheels {
        got.extend([w.hardpoint.x, w.hardpoint.y, w.hardpoint.z, w.static_hub_dist, w.spring_preload, w.bump_stop_travel, w.caster_trail_m]);
        got.extend([w.scrub_radius_m, w.cold_pressure_psi, w.pressure_psi, w.surface_temp_c, w.core_temp_c]);
        got.extend(w.band_temps_c);
        got.extend(w.band_carcass_temps_c);
        got.extend(w.band_core_temps_c);
        got.extend([w.gas_temp_c, w.rim_temp_c, f64::from(w.circumferential_temps_c[0]), f64::from(w.circumferential_temps_c[15])]);
        got.extend([w.nominal_peak_brake_slip, w.nominal_peak_drive_slip, w.peak_brake_slip_ratio, w.peak_drive_slip_ratio]);
        let d = &w.brake_disc;
        got.extend([d.surface_temp_c, d.core_temp_c, d.pad_glazing_factor, d.mu_factor, d.disc_thickness_mm, d.initial_thickness_mm]);
        got.push(car.tyre_vertical_rate(w));
    }
    for a in &car.axles {
        got.extend([a.heave_free_m, a.unsprung_mass, a.wheel_inertia]);
    }
    let ch = &car.config.chassis;
    got.extend([car.total_mass_kg, car.sprung_mass_kg, car.fuel_mass_kg()]);
    got.extend(car.inertia_body.to_array());
    got.extend([car.torsion_k, car.torsion_c, car.coolant_temp_c, car.dynamic_brake_bias, car.brake_bias(), ch.track_width_front]);
    got.extend([ch.track_width_rear, car.static_corner_load(true), car.static_corner_load(false), car.static_pitch_sin()]);
    let n: usize = outs[0].parse().unwrap();
    // Exact but for the torsion damping's sqrt of the scale (sqrt is correctly rounded on both sides)
    c.all("state", &got, &hx(&outs[1..=n]), false);
    let kin = hp_nums(&car.front_susp_hardpoints);
    for (i, (g, w)) in kin.iter().zip(hx(&outs[n + 1..])).enumerate() {
        c.fk(&format!("frontSuspHardpoints[{i}]"), *g, w);
    }
}

/// A token cursor over a case's inputs.
struct Ins<'a> {
    f: &'a [&'a str],
    i: usize,
}

impl<'a> Ins<'a> {
    fn s(&mut self) -> &'a str {
        self.i += 1;
        self.f[self.i - 1]
    }
    fn x(&mut self) -> f64 {
        hex_f64(self.s())
    }
    fn v(&mut self) -> Vec3 {
        Vec3::new(self.x(), self.x(), self.x())
    }
    fn q(&mut self) -> Quat {
        Quat::new(self.x(), self.x(), self.x(), self.x())
    }
    fn b(&mut self) -> bool {
        bit(self.s())
    }
    fn done(&self) {
        assert_eq!(self.i, self.f.len(), "inputs left over");
    }
}

fn mode_named(s: &str) -> PerformanceModeName {
    [PerformanceModeName::Psh, PerformanceModeName::Rac, PerformanceModeName::Bal, PerformanceModeName::Lic, PerformanceModeName::Chr]
        .into_iter()
        .find(|m| m.as_str() == s)
        .unwrap_or_else(|| panic!("mode {s}"))
}

fn surface_named(s: &str) -> SurfaceKind {
    match s {
        "road" => SurfaceKind::Road,
        "kerb" => SurfaceKind::Kerb,
        "grass" => SurfaceKind::Grass,
        "gravel" => SurfaceKind::Gravel,
        "runoff" => SurfaceKind::Runoff,
        _ => panic!("surface {s}"),
    }
}

/// `cm`: the body helpers on a posed car. All algebraic: bit-exact.
fn car_body(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    car.set_fuel_mass(a.x());
    let q = a.q();
    car.quaternion = q;
    car.position = a.v();
    car.velocity = a.v();
    car.angular_velocity = a.v();
    car.update_basis();
    let mut got = vec![];
    got.extend(car.wheels[0].hardpoint.to_array());
    got.extend(car.ex.to_array());
    let (f, p, air, per_ms) = (a.v(), a.v(), a.v(), a.x());
    let centre_y = opt(a.s());
    car.force = Vec3::ZERO;
    car.torque = Vec3::ZERO;
    car.add_force_at(f, p);
    got.extend(car.force.to_array());
    got.extend(car.torque.to_array());
    car.add_drag_at_centre(air, per_ms, centre_y);
    got.extend(car.force.to_array());
    got.extend(car.torque.to_array());
    got.push(car.roll_moment_of(f, p));
    let (iv, r, d, j) = (a.v(), a.v(), a.v(), a.v());
    got.extend(car.apply_inverse_inertia(iv).to_array());
    got.push(car.inverse_mass_along(r, d));
    car.apply_impulse_at(j, r);
    got.extend(car.velocity.to_array());
    got.extend(car.angular_velocity.to_array());
    car.roll_torque_front = a.x();
    car.roll_torque_rear = a.x();
    car.chassis_twist_rad = a.x();
    car.chassis_twist_vel_rad_s = a.x();
    car.set_chassis_torsion_scale(a.x());
    car.step_chassis_twist(a.x());
    got.extend([car.chassis_twist_rad, car.chassis_twist_vel_rad_s, car.roll_torque_front, car.axle_twist_rad(true), car.axle_twist_rad(false)]);
    car.force = Vec3::ZERO;
    car.torque = Vec3::ZERO;
    car.roll_torque_front = 0.0;
    car.roll_torque_rear = 0.0;
    car.body_specific_force = a.v();
    car.hub_prev_ang_vel = a.v();
    car.hub_prev_ang_vel_set = a.b();
    let twisting = a.b();
    car.add_hub_inertia_moments(a.x(), twisting);
    got.extend(car.force.to_array());
    got.extend(car.torque.to_array());
    got.extend([car.roll_torque_front, car.roll_torque_rear]);
    got.extend(car.hub_prev_ang_vel.to_array());
    let wi: usize = a.s().parse().unwrap();
    {
        let (px, pz) = (car.position.x, car.position.z);
        let w = &mut car.wheels[wi];
        w.compression_vel = a.x();
        w.omega = a.x();
        w.steer_rad = a.x();
        let (dx, dz) = (a.x(), a.x());
        w.hardpoint_world = Vec3::new(px + dx, 0.3, pz + dz);
        w.ground.height = a.x();
        w.grounded = a.b();
        w.ground.ny = a.x();
        w.hub_y = a.x();
    }
    let fw = a.v();
    let mut edges = [0.0; 4];
    car.tread_edges_xz(wi, &mut edges);
    got.push(car.wheel_gyro_steer_nm(&car.wheels[wi], fw));
    got.extend(edges);
    got.push(car.tyre_bottom_y(&car.wheels[wi]));
    for w in &mut car.wheels {
        w.band_wear = [a.x(), a.x(), a.x()];
    }
    car.performance_mode = mode_named(a.s());
    car.ebb_user = a.x();
    let bb_get = car.brake_bias();
    car.set_brake_bias(a.x());
    let (tow, dmg) = (a.x(), a.x());
    car.set_aero_wake_state(None, Some(tow), dmg);
    let mut evo = TrackEvolutionSample { grip_multiplier: a.x(), marble_level: a.x(), track_temp_c: a.x(), ..Default::default() };
    evo.wheel_grip_multiplier = [a.x(), a.x(), a.x(), a.x()];
    evo.wheel_marble_level = [a.x(), a.x(), a.x(), a.x()];
    car.set_track_evolution_sample(Some(&evo));
    car.water_mm = a.x();
    car.wheel_water_mm = [a.x(), a.x(), a.x(), a.x()];
    car.wetness = a.x();
    a.done();
    got.extend([car.tyre_wear_to_cliff(), bb_get, car.ebb_user, car.tow_drag_multiplier(), car.damage_drag_mult]);
    got.extend(car.wheel_evo_grip);
    got.extend(car.wheel_marble_level);
    got.push(car.track_temp_c);
    for k in 0..4 {
        got.extend([car.wheel_water_depth_mm(k), car.wheel_wetness(k)]);
    }
    let want = hx(outs);
    assert_eq!(got.len(), want.len(), "cm count");
    c.all("body", &got, &want, false);
}

/// `ct`: `updateThermal` over a few steps from a set wheel state.
fn car_thermal(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    car.set_compound(compound_named(cf, ins[0], ins[1]));
    let mut a = Ins { f: ins, i: 2 };
    car.in_race = a.b();
    car.water_mm = a.x();
    car.velocity = Vec3::new(0.0, 0.0, a.x());
    car.aero_wake.spray_intensity = a.x();
    let steps: usize = a.s().parse().unwrap();
    let dt = a.x();
    for w in &mut car.wheels {
        for v in [
            &mut w.fx,
            &mut w.fy,
            &mut w.fz,
            &mut w.vx,
            &mut w.vy,
            &mut w.slip_vel_x,
            &mut w.mu_y,
            &mut w.combined_slip,
            &mut w.omega,
            &mut w.rolling_radius,
            &mut w.rotation_rad,
            &mut w.brake_friction_torque_nm,
            &mut w.rim_temp_c,
            &mut w.gas_temp_c,
            &mut w.grain_level,
            &mut w.blister_level,
            &mut w.dirty_level,
        ] {
            *v = a.x();
        }
        for arr in [&mut w.band_load_shares, &mut w.band_temps_c, &mut w.band_carcass_temps_c, &mut w.band_core_temps_c, &mut w.band_wear] {
            *arr = [a.x(), a.x(), a.x()];
        }
        for cw in &mut w.circumferential_wear {
            #[allow(clippy::cast_possible_truncation)]
            let v = a.x() as f32;
            *cw = v;
        }
        w.brake_disc.surface_temp_c = a.x();
        w.brake_disc.core_temp_c = a.x();
        w.ground.grip = a.x();
        w.ground.surface = surface_named(a.s());
    }
    a.done();
    for _ in 0..steps {
        car.update_thermal(dt);
    }
    let mut got = vec![];
    for w in &car.wheels {
        got.extend(w.band_temps_c);
        got.extend(w.band_carcass_temps_c);
        got.extend(w.band_core_temps_c);
        got.extend(w.band_flash_c);
        got.extend([w.surface_temp_c, w.flash_temp_c, w.core_temp_c]);
        got.extend(w.band_wear);
        got.extend(w.band_wear_grip);
        got.push(w.wear);
        got.extend(w.band_heat_history_ks);
        got.extend(w.band_heat_grip);
        got.extend(w.circumferential_wear.map(f64::from));
        got.extend([f64::from(w.circumferential_temps_c[3]), w.flat_spot_severity, w.grain_level, w.blister_level, w.dirty_level]);
        let d = &w.brake_disc;
        got.extend([d.surface_temp_c, d.core_temp_c, d.pad_glazing_factor, d.mu_factor, d.disc_thickness_mm, w.rim_temp_c, w.gas_temp_c, w.pressure_psi]);
    }
    let want = hx(outs);
    assert_eq!(got.len(), want.len(), "ct count");
    c.all("thermal", &got, &want, true);
}

/// `cc`: `stepCoolant` and `coolantDerate`.
fn car_coolant(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    car.quaternion = a.q();
    car.velocity = a.v();
    car.ice_mechanical_power_w = a.x();
    car.engine_omega = a.x();
    car.cooling_steps.radiator = a.x();
    car.coolant_temp_c = a.x();
    car.ambient_c = a.x();
    let dt = a.x();
    a.done();
    car.update_basis();
    car.step_coolant(dt);
    c.all("coolant", &[car.coolant_temp_c, car.coolant_derate()], &hx(outs), true);
}

const DELIVERY_INPUTS: [DeliveryInput; 16] = [
    DeliveryInput::Throttle,
    DeliveryInput::Brake,
    DeliveryInput::Gear,
    DeliveryInput::SpeedKmh,
    DeliveryInput::Rpm,
    DeliveryInput::SlipRatioMax,
    DeliveryInput::SlipRatioAvg,
    DeliveryInput::LatG,
    DeliveryInput::Steer,
    DeliveryInput::Oversteer,
    DeliveryInput::FrontSlipAngleMax,
    DeliveryInput::FrontSlipAngleAvg,
    DeliveryInput::RearSlipAngleMax,
    DeliveryInput::RearSlipAngleAvg,
    DeliveryInput::RearSpeedRatio,
    DeliveryInput::None,
];

/// The generator's `poseDrivetrain`, from its inputs.
fn pose_drivetrain(car: &mut VehiclePhysics, a: &mut Ins) {
    #[allow(clippy::cast_possible_truncation)]
    {
        car.gear = a.x() as i32;
    }
    for v in [
        &mut car.engine_omega,
        &mut car.ers_energy_j,
        &mut car.lap_harvest_j,
        &mut car.lap_deploy_j,
        &mut car.track_progress,
        &mut car.lap_length_m,
        &mut car.since_upshift_s,
        &mut car.since_downshift_s,
        &mut car.shift_timer,
        &mut car.limiter_timer,
        &mut car.ice_plate,
        &mut car.turbo_boost,
        &mut car.engine_map,
        &mut car.wetness,
        &mut car.mgu_share_filtered,
        &mut car.last_ice_drive_nm,
        &mut car.last_motor_drive_nm,
        &mut car.ers_omega_step,
        &mut car.power_cap_omega_step,
        &mut car.e_axle_charge,
        &mut car.ebb_user,
        &mut car.live_brake_migration_amount,
        &mut car.shaft_twist_mean_rad,
        &mut car.shaft_twist_half_diff_rad,
    ] {
        *v = a.x();
    }
    for f in [
        &mut car.auto_shift,
        &mut car.auto_clutch,
        &mut car.ers_boost,
        &mut car.ers_low_grip,
        &mut car.last_lap_brake_known,
        &mut car.electric_drive_button,
        &mut car.electric_only,
        &mut car.standing_start_lockout,
    ] {
        *f = a.b();
    }
    car.performance_mode = mode_named(a.s());
    let n: usize = a.s().parse().unwrap();
    assert_eq!(n, car.extra_turbo_boosts.len(), "extra turbos");
    for t in &mut car.extra_turbo_boosts {
        *t = a.x();
    }
    let bin_v = a.x();
    for (k, b) in car.last_lap_brake_harvest_j.iter_mut().enumerate() {
        *b = bin_v * (k % 3) as f64;
    }
    car.telemetry.lat_g = a.x();
    let q = a.q();
    let speed = a.x();
    car.quaternion = q;
    let mut fwd = Vec3::new(0.0, 0.0, 1.0).rotated(q);
    fwd.multiply_scalar(speed);
    car.velocity = fwd;
    car.update_basis();
    for w in &mut car.wheels {
        for v in [
            &mut w.rolling_radius,
            &mut w.omega,
            &mut w.slip_ratio,
            &mut w.slip_angle_rad,
            &mut w.fz,
            &mut w.vx,
            &mut w.combined_slip,
            &mut w.pressure_psi,
            &mut w.brake_pressure,
            &mut w.brake_disc.mu_factor,
        ] {
            *v = a.x();
        }
        w.ground.surface = match a.s() {
            "road" => SurfaceKind::Road,
            "pitlane" => SurfaceKind::Pitlane,
            s => panic!("surface {s}"),
        };
    }
}

fn brake_ahead_at(s: f64) -> f64 {
    1000.0 - (s % 1000.0)
}

/// `cd`: `solveDrivetrain` over a few sub-steps.
fn car_drivetrain(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    pose_drivetrain(&mut car, &mut a);
    let (throttle, brake, steer) = (a.x(), a.x(), a.x());
    let (clutch, ignition_cut, handbrake) = (opt(a.s()), opt(a.s()), opt(a.s()));
    let scale = a.s();
    let brake_wheel_scale = (scale != "-").then(|| {
        let v: Vec<f64> = scale.split(',').map(hex_f64).collect();
        [v[0], v[1], v[2], v[3]]
    });
    let inp = VehicleInputs { throttle, brake, steer, clutch, ignition_cut, handbrake, brake_wheel_scale, ..Default::default() };
    let tt = [a.x(), a.x(), a.x(), a.x()];
    let steps: usize = a.s().parse().unwrap();
    let ahead = a.b();
    let pre_stall = a.b();
    a.done();
    if pre_stall {
        let i = StallStepInput { dt: 0.12, in_gear: true, engage: 1.0, clutch_pedal: 0.0, throttle: 0.0, engine_omega: 0.0, wheel_side_forward_omega: 0.0, idle_omega: 1.0, stall_omega: 2.0 };
        car.stall.step(&i);
    }
    let at: Option<&dyn Fn(f64) -> f64> = if ahead { Some(&brake_ahead_at) } else { None };
    for _ in 0..steps {
        car.solve_drivetrain(0.0005, &inp, &tt, &[0.0; 4], at);
    }
    let phase = match car.diff_active_phase {
        DiffPhase::Entry => "EN",
        DiffPhase::Exit => "EX",
        DiffPhase::Mid => "MI",
    };
    let b = |x: bool| if x { '1' } else { '0' };
    let flags = format!("{}{}{}{phase}", b(car.electric_only), b(car.standing_start_lockout), b(car.stall.stalled()));
    c.same("flags", flags, outs[0].to_owned());
    let mut got = vec![car.engine_omega];
    for w in &car.wheels {
        got.extend([w.omega, w.drive_torque_nm, w.brake_torque_nm, w.brake_friction_torque_nm, w.brake_pressure]);
    }
    got.extend([
        car.ers_energy_j,
        car.lap_deploy_j,
        car.lap_harvest_j,
        car.lap_mgu_h_harvest_j,
        car.lap_direct_deploy_j,
        car.mguk_torque,
        car.clutch_engagement,
        car.clutch_slip_norm,
        car.ice_plate,
        car.ice_arb_plate,
        car.dynamic_brake_bias,
        car.lsd_lock_torque,
        car.shaft_twist_mean_rad,
        car.shaft_twist_half_diff_rad,
        car.last_ice_drive_nm,
        car.last_motor_drive_nm,
        car.e_axle_torque_nm,
        car.e_axle_charge,
        car.e_axle_left_share,
        car.centre_coupling_torque_nm,
        car.coupled_lock_torque_nm,
        car.mgu_h_power_w,
        car.ers_omega_step,
        car.power_cap_omega_step,
        car.step_ice_power_sum_w,
        car.step_shaft_power_sum_w,
        car.limiter_timer,
        car.mgu_share_filtered,
        car.since_downshift_s,
        car.crank_delivery_filter[0],
        car.crank_delivery_filter[1],
        car.axle_delivery_filter[0],
        car.axle_delivery_filter[1],
        car.lap_brake_harvest_j.iter().sum::<f64>(),
    ]);
    let want = hx(&outs[1..]);
    assert_eq!(got.len(), want.len(), "cd count");
    c.all("drivetrain", &got, &want, true);
}

/// `cg`: the gear and energy helpers.
fn car_gears(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    pose_drivetrain(&mut car, &mut a);
    let inp = VehicleInputs { throttle: a.x(), brake: a.x(), steer: a.x(), ..Default::default() };
    let spd = a.x();
    a.done();
    let n = car.config.gearbox.ratios.len() as i32;
    let mut got: Vec<f64> = (-1..=n).map(|g| car.road_rpm(g, Some(spd))).collect();
    got.push(car.road_rpm(car.gear.max(1), None));
    got.extend([
        f64::from(car.gear_for_speed(spd)),
        car.total_ratio(),
        car.driven_omega(),
        car.get_mguk_gear_clip_fraction(),
        car.superclip_room_j(),
        car.ers_recharge_limit_j(),
        car.ers_brake_ahead_m(Some(&brake_ahead_at)),
    ]);
    let rpm = car.rpm();
    got.extend(DELIVERY_INPUTS.map(|d| car.delivery_input(d, &inp, spd * 3.6, rpm)));
    let want = hx(outs);
    assert_eq!(got.len(), want.len(), "cg count");
    c.all("gears", &got, &want, false);
}

/// The generator's `planeGround`: a tilted plane, its normal normalised with a plain sqrt.
struct PlaneGround {
    h0: f64,
    gx: f64,
    gz: f64,
}

impl GroundQuery for PlaneGround {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let hh = self.h0 + self.gx * x + self.gz * z;
        if hh > probe_y {
            return false;
        }
        let len = (self.gx * self.gx + 1.0 + self.gz * self.gz).sqrt();
        out.height = hh;
        out.nx = -self.gx / len;
        out.ny = 1.0 / len;
        out.nz = -self.gz / len;
        out.surface = SurfaceKind::Road;
        true
    }
}

/// The generator's `poseBody`.
fn pose_body(car: &mut VehiclePhysics, a: &mut Ins) {
    car.quaternion = a.q();
    car.position = a.v();
    car.velocity = a.v();
    car.angular_velocity = a.v();
    car.update_basis();
}

/// `ca`: `applyAero` / `applyMapAero` over a few sub-steps.
fn car_aero(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    pose_body(&mut car, &mut a);
    car.wind_world = a.v();
    for w in &mut car.wheels {
        w.hardpoint_world = a.v();
        w.grounded = a.b();
        w.ground.nx = a.x();
        w.ground.ny = a.x();
        w.ground.nz = a.x();
        w.ground.height = a.x();
        w.hub_y = a.x();
    }
    car.cooling_steps.brake_duct_front = a.x();
    car.cooling_steps.brake_duct_rear = a.x();
    car.cooling_steps.radiator = a.x();
    car.drs_blend = a.x();
    car.drs_flaps = match a.s() {
        "front-rear" => DrsFlaps::FrontRear,
        "rear" => DrsFlaps::Rear,
        f => panic!("flaps {f}"),
    };
    car.flaps_low_grip = match a.s() {
        "-" => None,
        b => Some(bit(b)),
    };
    let wake = match a.s() {
        "-" => None,
        w => {
            let v: Vec<f64> = w.split(',').map(hex_f64).collect();
            Some(AeroWakeState {
                drag_multiplier: v[0],
                front_downforce_multiplier: v[1],
                rear_downforce_multiplier: v[2],
                total_downforce_multiplier: 1.0,
                cop_front_shift_pct: 0.0,
                wake_intensity: v[3],
                spray_intensity: 0.0,
            })
        }
    };
    let tow = opt(a.s());
    let dmg = a.x();
    car.set_aero_wake_state(wake, tow, dmg);
    let steps: usize = a.s().parse().unwrap();
    let h = a.x();
    a.done();
    let wake = car.car_wake();
    let cool = car.cooling_aero();
    for _ in 0..steps {
        car.force = Vec3::ZERO;
        car.torque = Vec3::ZERO;
        if car.config.aero.rh_map.is_some() {
            car.apply_map_aero(h);
        } else {
            car.apply_aero(h);
        }
    }
    let flaps = match car.open_flaps() {
        OpenFlaps::FrontRear => "front-rear",
        OpenFlaps::Rear => "rear",
        OpenFlaps::Front => "front",
    };
    c.same("openFlaps", flaps.to_owned(), outs[0].to_owned());
    let mut got = vec![
        wake.drag_multiplier,
        wake.front_downforce_multiplier,
        wake.rear_downforce_multiplier,
        cool.cd_a,
        cool.cl_a_front,
        cool.cl_a_rear,
    ];
    got.extend(car.force.to_array());
    got.extend(car.torque.to_array());
    got.extend([
        car.ride_front,
        car.ride_rear,
        car.aero_yaw_deg,
        car.aero_down_n,
        car.aero_front_n,
        car.aero_drag_n,
        car.map_aero_front_n,
        car.map_aero_rear_n,
        car.map_aero_drag_n,
    ]);
    let lag = &car.wing_aero_lag;
    got.extend(&lag.wing_cl_a);
    got.extend([lag.body_front_cl_a, lag.body_rear_cl_a, lag.drag_cd_a, lag.drag_moment_cd_a_y]);
    let want = hx(&outs[1..]);
    assert_eq!(got.len(), want.len(), "ca count");
    c.all("aero", &got, &want, true);
}

/// `cp`: the plank's contact on a tilted plane, the outline probe and `takePlankContact`.
fn car_plank(c: &mut Check, ins: &[&str], outs: &[&str], cf: &Configs) {
    let mut car = new_car(cf, ins[0]);
    let mut a = Ins { f: ins, i: 1 };
    pose_body(&mut car, &mut a);
    let ground = PlaneGround { h0: a.x(), gx: a.x(), gz: a.x() };
    car.ai_lite_physics = a.b();
    for w in &mut car.plank_wear_mm {
        *w = a.x();
    }
    let h = a.x();
    let rig_up = a.x();
    a.done();
    car.force = Vec3::ZERO;
    car.torque = Vec3::ZERO;
    car.apply_plank_contact(h, true, &ground);
    car.apply_plank_contact(h, false, &ground);
    car.probe_plank_outline(h, &ground);
    let mut got = vec![];
    got.extend(car.force.to_array());
    got.extend(car.torque.to_array());
    got.extend(car.plank_wear_mm);
    let log = &car.plank_log;
    for arr in [log.peak_n, log.work_j, log.contact_s, log.min_clear_m] {
        got.extend(arr);
    }
    got.push(log.span_s);
    got.extend(car.outline_log.min_clear_m);
    got.extend(car.outline_log.contact_s);
    // The AI-lite ground cache, 7 numbers a point: an entry without ground (its flag 0) is never read, and the TS fills
    // it from a stale module temp, so only its flag is compared
    let ref_at = got.len();
    got.extend(car.plank_ground_ref);
    let mut into = PlankContactTelemetry::default();
    car.take_plank_contact(&mut into, rig_up);
    got.push(into.count);
    got.extend(into.points);
    got.push(into.half_width_m);
    for arr in [into.peak_n, into.work_j, into.contact_s, into.min_clearance_m] {
        got.extend(arr);
    }
    got.push(into.span_s);
    if let Some(o) = &into.outline {
        got.push(o.count);
        got.extend(o.points);
        got.extend(o.skid);
        got.extend(o.min_clearance_m);
        got.extend(o.contact_s);
    }
    c.same("outline", if into.outline.is_some() { "1" } else { "0" }.to_owned(), outs[0].to_owned());
    let mut want = hx(&outs[1..]);
    assert_eq!(got.len(), want.len(), "cp count");
    for r in (ref_at..ref_at + 28).step_by(7) {
        if want[r] == 0.0 {
            want[r + 1..r + 7].copy_from_slice(&got[r + 1..r + 7]);
        }
    }
    c.all("plank", &got, &want, true);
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
        b'c' => match tag {
            "cd" | "cg" => "drivetrain",
            "ct" | "cc" => "thermal",
            "ca" | "cp" => "aero",
            _ => "vehicle_state",
        },
        _ => panic!("tag {tag}"),
    }
}

#[test]
fn vehicle_helpers_match_the_ts() {
    let text = oracle("vehicle_helpers_ts.txt");
    let mut c = Check { survey: std::env::var_os("LC_PARITY_SURVEY").map(|_| Default::default()), ..Check::default() };
    let mut cf = Configs {
        cfgs: {
            let sink = CarPhysicsConfig::from_json_str(&oracle("kitchen_sink.json")).unwrap();
            let lc26 = CarPhysicsConfig::lc26_tuned();
            // As the generator derives them: the sink's electric drive on the LC26's motor and battery (no
            // regulations), with and without its battery accounting; the LC26 under the 2025 rules with the sink's MGU-H
            let mut lc26_ers = lc26.ers.clone();
            lc26_ers.regulations = None;
            let mut acct_ed = sink.clone();
            acct_ed.ers = lc26_ers.clone();
            let mut ed = acct_ed.clone();
            ed.electric_drive.as_mut().unwrap().accounting = None;
            let mut lc2025 = lc26.clone();
            lc2025.ers.regulations = Some(ErsRegulations::Rules2025);
            lc2025.ers.mgu_h = sink.ers.mgu_h.clone();
            [CarPhysicsConfig::amg_gt3(), lc26, sink, acct_ed, ed, lc2025]
        },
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
            "vehicle_state" | "thermal" | "drivetrain" | "aero" => match tag {
                "co" => car_static(&mut c, ins, &outs, &cf),
                "cs" => car_state_after(&mut c, ins, &outs, &cf),
                "cm" => car_body(&mut c, ins, &outs, &cf),
                "ct" => car_thermal(&mut c, ins, &outs, &cf),
                "cc" => car_coolant(&mut c, ins, &outs, &cf),
                "cd" => car_drivetrain(&mut c, ins, &outs, &cf),
                "cg" => car_gears(&mut c, ins, &outs, &cf),
                "ca" => car_aero(&mut c, ins, &outs, &cf),
                "cp" => car_plank(&mut c, ins, &outs, &cf),
                t => panic!("tag {t}"),
            },
            m => panic!("module {m}"),
        }
    }
    let cases = c.report();
    for (module, min) in [("constants", 6), ("heat_wear_flat", 400), ("springs_dampers", 850), ("tyres", 1000), ("math3d", 240), ("vehicle_state", 75), ("thermal", 45), ("drivetrain", 34), ("aero", 32)] {
        assert!(cases.get(module).copied().unwrap_or(0) >= min, "{module}: {:?} cases", cases.get(module));
    }
}
