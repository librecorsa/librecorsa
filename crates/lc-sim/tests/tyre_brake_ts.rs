//! The tyre, wet-tyre, thermal, brake and realism modules against the TS they
//! port (`tests/oracle/tyre_brake_ts.txt`, from `gen_tyre_brake.mts`).
//!
//! Outputs computed with basic IEEE operations only must match the TS to the
//! bit, signed zeros and NaN included. Outputs on a path through a
//! transcendental (`exp`, `pow`, `log10`, `sin`, `atan`, `tan`) may differ: the
//! port's are correctly rounded (`lc_math::det64`), V8's are fdlibm's (within
//! 1 ulp). Those must agree within 2 ulp or 1e-12 relative, multi-step
//! sequences included, where the Rust carries its own state from the first
//! step. Each module reports its cases, values, bit-exact share and the worst
//! transcendental-path difference.

mod common;

use std::collections::BTreeMap;

use common::{hex_f64, oracle};
use lc_sim::brake_hydraulics::{
    AbsChannelStepInput, AbsChannelStepOut, AbsTargetInput, AbsValvePhase, BBW_HYDRAULIC_PARAMS, BrakeHydraulicParams,
    RACE_HYDRAULIC_PARAMS, ROAD_HYDRAULIC_PARAMS, TcDynamicPeakOut, abs_solenoid_pulse_factor, brush_peak_brake_slip_ratio,
    brush_peak_drive_slip_ratio, compute_abs_wheel_target, compute_tc_dynamic_peak, low_grip_slip_scale,
    resolve_brake_hydraulic_params, step_abs_channel_valve, step_wheel_hydraulic_pressure,
};
use lc_sim::brake_physics::{
    BrakeCompoundKind, BrakeDiscState, compute_dynamic_brake_migration, create_brake_disc_state, default_disc_thickness_mm,
    evaluate_brake_pad_mu_factor, reset_brake_disc_state, step_brake_disc_thermal,
};
use lc_sim::brush_tyre::{
    BrushForces, BrushTyre, brush_curve, brush_forces, brush_peak_slip_tan, brush_relaxation_length, brush_slip_stiffness,
    brush_speed_grip, create_brush_tyre,
};
use lc_sim::config::{CarPhysicsConfig, TyresCompoundData, WetTyreTraits};
use lc_sim::flat_spot::{FLAT_SPOT_ACTIVE_SEVERITY, FLAT_SPOT_SYNTHETIC_FFB_SHARE, FlatSpotSample, evaluate_flat_spot_geometry};
use lc_sim::sim_realism::{FULL_REALISM, SimRealism, SimRealismFlags, realism_thermal_grip};
use lc_sim::tyre_aux::{
    DIRT_CLEAN_PER_M, DIRT_PICKUP_GRASS_PER_M, DIRT_PICKUP_GRAVEL_PER_M, DIRT_PICKUP_RUNOFF_PER_M, DirtSurface,
    TYRE_CENTRIFUGAL_RADIUS_K, advance_tread_dirt, flat_spot_vibration_nm, tyre_centrifugal_growth_m, wear_grip_multiplier,
};
use lc_sim::tyre_flash_thermal::{
    FLASH_HEAT_CAPACITY_JK, dry_overheat_sensitivity_for_compound, evaluate_dry_overheat_grip, step_band_flash_temps,
};
use lc_sim::tyre_pressure::{tyre_cold_pressure_for_gas, tyre_gauge_pressure_at_temperature, tyre_gauge_pressure_of_gas};
use lc_sim::wet_tyres::{
    DAMP_MM, REAR_FLAP_WET_THRESHOLD, SLICK_TRAITS, WET_MM, dynamic_bristle_relaxation_scale, evaluate_wlf_grip_multiplier,
    hydrodynamic_drag_n, is_rear_flap_allowed_in_wet, rim_wet_environment_cooling_wk, surface_wet_multiplier,
    wet_external_gas_cooling_wk, wet_grip_factor, wet_heat_scale, wet_pneumatic_trail_scale, wet_road_cooling_wk, wet_wear_scale,
    wetness_from_water,
};

/// One module's tally.
#[derive(Default)]
struct Tally {
    values: usize,
    exact: usize,
    trans_values: usize,
    worst_ulp: u64,
    worst_rel: f64,
    /// Where the worst ulp difference is.
    worst_at: String,
}

/// `x`'s place on the line of doubles, ±0 together.
fn ordered(x: f64) -> i128 {
    let b = x.to_bits() as i64;
    i128::from(if b < 0 { i64::MIN.wrapping_sub(b) } else { b })
}

fn ulps(a: f64, b: f64) -> u64 {
    u64::try_from((ordered(a) - ordered(b)).unsigned_abs()).unwrap_or(u64::MAX)
}

struct Check {
    tallies: BTreeMap<&'static str, Tally>,
    module: &'static str,
    ctx: String,
}

impl Check {
    /// `got` against the TS's `want`: to the bit, or with `trans` within the tolerance.
    fn f(&mut self, what: &str, got: f64, want: f64, trans: bool) {
        let t = self.tallies.entry(self.module).or_default();
        t.values += 1;
        if trans {
            t.trans_values += 1;
        }
        if got.to_bits() == want.to_bits() || (got.is_nan() && want.is_nan()) {
            t.exact += 1;
            return;
        }
        let ctx = &self.ctx;
        assert!(trans, "{ctx} {what}: Rust {got:e} ({:016x}), TS {want:e} ({:016x}) on an exact path", got.to_bits(), want.to_bits());
        assert!(got.is_finite() && want.is_finite(), "{ctx} {what}: Rust {got:e}, TS {want:e}");
        let u = ulps(got, want);
        let rel = (got - want).abs() / got.abs().max(want.abs());
        assert!(u <= 2 || rel <= 1e-12, "{ctx} {what}: Rust {got:e}, TS {want:e}: {u} ulp, {rel:e} relative");
        if u > t.worst_ulp {
            t.worst_ulp = u;
            t.worst_at = format!("{ctx} {what}: {want:e}");
        }
        t.worst_rel = t.worst_rel.max(rel);
    }

    fn all(&mut self, what: &str, got: &[f64], want: &[f64], trans: bool) {
        assert_eq!(got.len(), want.len(), "{} {what}: count", self.ctx);
        for (i, (g, w)) in got.iter().zip(want).enumerate() {
            self.f(&format!("{what}[{i}]"), *g, *w, trans);
        }
    }

    fn same<T: PartialEq + std::fmt::Debug>(&mut self, what: &str, got: T, want: T) {
        assert_eq!(got, want, "{} {what}", self.ctx);
        let t = self.tallies.entry(self.module).or_default();
        t.values += 1;
        t.exact += 1;
    }
}

fn module_of(tag: &str) -> &'static str {
    match tag {
        "pat" | "pog" | "pcg" => "tyre_pressure",
        "rflags" | "rfull" | "rtg" => "sim_realism",
        "auxk" | "wgm" | "cgr" | "fsv" | "dirt" | "S dirt" => "tyre_aux",
        "fsk" | "fsec" | "fsg" => "flat_spot",
        "btyre" | "bpreset" | "bpreset_exp" | "bsynth" | "bforces" | "bpst" | "bcurve" | "bstiff" | "brelax" | "bspeed" => "brush_tyre",
        "ftk" | "dos" | "dosx" | "fstep" | "S flash" | "dog" => "tyre_flash_thermal",
        "bdt" | "pcurve" | "pcurve_empty" | "bmu" | "dcreate" | "dreset" | "S disc" | "bmig" => "brake_physics",
        "hconst" | "hparams" | "hres" | "hstep" | "S hyd" | "hpb" | "hpd" | "hlg" | "habs" | "hvalve" | "hpulse" | "htc" => {
            "brake_hydraulics"
        }
        t if t.starts_with('w') || t == "traits" || t == "traitslick" => "wet_tyres",
        t => panic!("tag {t}"),
    }
}

fn opt(s: &str) -> Option<f64> {
    (s != "-").then(|| hex_f64(s))
}

fn bit(s: &str) -> bool {
    match s {
        "0" => false,
        "1" => true,
        _ => panic!("bool {s}"),
    }
}

fn kind(s: &str) -> BrakeCompoundKind {
    [BrakeCompoundKind::CarbonCeramic, BrakeCompoundKind::EnduranceCarbon, BrakeCompoundKind::EnduranceSteel]
        .into_iter()
        .find(|k| k.as_str() == s)
        .unwrap_or_else(|| panic!("kind {s}"))
}

fn compound<'a>(cfg: &'a CarPhysicsConfig, name: &str) -> &'a TyresCompoundData {
    cfg.tyre_compounds.iter().find(|(k, _)| k.as_str() == name).unwrap_or_else(|| panic!("compound {name}")).1
}

fn brush_of(f: &[f64]) -> BrushTyre {
    BrushTyre {
        tan_peak0: f[0],
        tan_peak_per_ref_load: f[1],
        peak_load_ref_n: f[2],
        peak_pressure_gain: f[3],
        long_stiffness_mult: f[4],
        exponent: f[5],
        fullness: f[6],
        falloff_level: f[7],
        falloff_speed: f[8],
        speed_sensitivity: f[9],
        relaxation_length: f[10],
    }
}

fn brush_fields(t: &BrushTyre) -> [f64; 11] {
    [
        t.tan_peak0,
        t.tan_peak_per_ref_load,
        t.peak_load_ref_n,
        t.peak_pressure_gain,
        t.long_stiffness_mult,
        t.exponent,
        t.fullness,
        t.falloff_level,
        t.falloff_speed,
        t.speed_sensitivity,
        t.relaxation_length,
    ]
}

fn flags_fields(f: &SimRealismFlags) -> (f64, f64, bool, bool, f64) {
    (f.tyre_wear_scale, f.thermal_grip_scale, f.fuel_use, f.cold_garage_start, f.wet_severity)
}

fn traits_of(f: &[&str]) -> WetTyreTraits {
    WetTyreTraits {
        dry_grip: hex_f64(f[0]),
        wet_grip: hex_f64(f[1]),
        clear_mm: hex_f64(f[2]),
        tread_depth_mm: opt(f[3]),
        temp_shift_c: hex_f64(f[4]),
        dry_wear_scale: hex_f64(f[5]),
        dry_heat_scale: hex_f64(f[6]),
        wet_wear_scale: hex_f64(f[7]),
    }
}

fn disc_fields(s: &BrakeDiscState) -> [f64; 6] {
    [s.surface_temp_c, s.core_temp_c, s.pad_glazing_factor, s.mu_factor, s.disc_thickness_mm, s.initial_thickness_mm]
}

fn params_of(f: &[f64]) -> BrakeHydraulicParams {
    BrakeHydraulicParams { build_lag_s: f[0], release_lag_s: f[1], abs_dump_lag_s: f[2], abs_build_lag_s: f[3] }
}

fn params_fields(p: &BrakeHydraulicParams) -> [f64; 4] {
    [p.build_lag_s, p.release_lag_s, p.abs_dump_lag_s, p.abs_build_lag_s]
}

/// A running multi-step sequence.
enum Seq {
    None,
    Dirt(f64),
    Flash { f: [f64; 3], size: f64 },
    Disc { s: BrakeDiscState, kind: BrakeCompoundKind, curve: Option<usize> },
    Hyd { p: BrakeHydraulicParams, cur: f64 },
}

#[test]
#[allow(clippy::too_many_lines)]
fn tyre_brake_modules_match_the_ts() {
    let text = oracle("tyre_brake_ts.txt");
    let amg = CarPhysicsConfig::amg_gt3();
    let lc26 = CarPhysicsConfig::lc26_tuned();
    let preset = |name: &str| match name {
        "amg_gt3" => &amg,
        "lc26_tuned" => &lc26,
        _ => panic!("preset {name}"),
    };
    let base_compound = amg.tyre_compounds.values().next().unwrap().clone();

    let mut c = Check { tallies: BTreeMap::new(), module: "", ctx: String::new() };
    let mut cases: BTreeMap<String, usize> = BTreeMap::new();
    let mut tyres: Vec<BrushTyre> = Vec::new();
    let mut sectors: Vec<Vec<f64>> = Vec::new();
    let mut traits: Vec<WetTyreTraits> = Vec::new();
    let mut curves: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut seq = Seq::None;

    for (n, l) in text.lines().enumerate().filter(|(_, l)| !l.starts_with('#')) {
        let (lhs, rhs) = l.split_once(" = ").unwrap_or((l, ""));
        let mut a: Vec<&str> = lhs.split(' ').collect();
        let o: Vec<&str> = rhs.split(' ').filter(|s| !s.is_empty()).collect();
        let tag = if a[0] == "S" {
            let t = format!("S {}", a[1]);
            a.drain(..1);
            a[0] = "";
            t
        } else {
            a[0].to_string()
        };
        let a = &a[1..];
        let x = |i: usize| hex_f64(a[i]);
        let y = |i: usize| hex_f64(o[i]);
        let ys = |from: usize| o[from..].iter().map(|h| hex_f64(h)).collect::<Vec<f64>>();
        let xs = |from: usize, k: usize| a[from..from + k].iter().map(|h| hex_f64(h)).collect::<Vec<f64>>();
        c.module = module_of(&tag);
        c.ctx = format!("line {}: {tag}", n + 1);
        *cases.entry(tag.clone()).or_default() += 1;
        match tag.as_str() {
            // tyre-pressure.ts
            "pat" => c.f("out", tyre_gauge_pressure_at_temperature(x(0), x(1), x(2)), y(0), false),
            "pog" => c.f("out", tyre_gauge_pressure_of_gas(x(0), x(1), x(2), x(3)), y(0), false),
            "pcg" => c.f("out", tyre_cold_pressure_for_gas(x(0), x(1), x(2), x(3)), y(0), false),
            // sim-realism.ts
            "rflags" | "rfull" => {
                let f = if tag == "rfull" {
                    FULL_REALISM
                } else {
                    SimRealism::ALL.into_iter().find(|r| r.as_str() == a[0]).unwrap().flags()
                };
                let (w, t, fuel, cold, wet) = flags_fields(&f);
                c.all("flags", &[w, t, wet], &[y(0), y(1), y(4)], false);
                c.same("fuelUse", fuel, bit(o[2]));
                c.same("coldGarageStart", cold, bit(o[3]));
            }
            "rtg" => {
                let f = SimRealism::ALL.into_iter().find(|r| r.as_str() == a[0]).unwrap().flags();
                c.f("out", realism_thermal_grip(x(1), &f), y(0), false);
            }
            // ac-tyre.ts helpers
            "auxk" => c.all(
                "constants",
                &[TYRE_CENTRIFUGAL_RADIUS_K, DIRT_PICKUP_GRASS_PER_M, DIRT_PICKUP_GRAVEL_PER_M, DIRT_PICKUP_RUNOFF_PER_M, DIRT_CLEAN_PER_M],
                &ys(0),
                false,
            ),
            "wgm" => c.f("out", wear_grip_multiplier(x(0)), y(0), false),
            "cgr" => c.f("out", tyre_centrifugal_growth_m(x(0)), y(0), false),
            "fsv" => c.f("out", flat_spot_vibration_nm(x(0), x(1), x(2), x(3), x(4)), y(0), true),
            "dirt" => c.f("out", advance_tread_dirt(x(0), DirtSurface::from_name(a[1]), x(2), x(3), x(4)), y(0), false),
            "S dirt" => match a[0] {
                "begin" => seq = Seq::Dirt(x(1)),
                "run" => {
                    let Seq::Dirt(lv) = &mut seq else { panic!("{}: no dirt sequence", c.ctx) };
                    let steps: usize = a[1].parse().unwrap();
                    for _ in 0..steps {
                        *lv = advance_tread_dirt(*lv, DirtSurface::from_name(a[2]), x(3), x(4), x(5));
                    }
                    let got = *lv;
                    c.f("level", got, y(0), false);
                }
                s => panic!("dirt {s}"),
            },
            // flat-spot.ts
            "fsk" => c.all("constants", &[FLAT_SPOT_ACTIVE_SEVERITY, FLAT_SPOT_SYNTHETIC_FFB_SHARE], &ys(0), false),
            "fsec" => {
                let i: usize = a[0].parse().unwrap();
                let k: usize = a[1].parse().unwrap();
                assert_eq!(i, sectors.len());
                sectors.push(xs(2, k));
                *cases.get_mut(&tag).unwrap() -= 1;
            }
            "fsg" => {
                let ws = &sectors[a[0].parse::<usize>().unwrap()];
                let mut out = FlatSpotSample { radius_drop_m: -9.0, radius_drop_rate_ms: -9.0 };
                evaluate_flat_spot_geometry(x(1), x(2), x(3), ws, x(4), x(5), &mut out);
                c.all("sample", &[out.radius_drop_m, out.radius_drop_rate_ms], &ys(0), false);
            }
            // brush-tyre.ts
            "bpreset" => {
                let m = &compound(preset(a[0]), a[1]).model_data;
                let t = create_brush_tyre(m, x(2), x(3));
                let (got, want) = (brush_fields(&t), ys(0));
                for (i, (g, w)) in got.iter().zip(&want).enumerate() {
                    // only the load gain's tan(atan(·)) is transcendental
                    c.f(&format!("field {i}"), *g, *w, i == 1);
                }
            }
            "bpreset_exp" => {
                let mut m = compound(preset(a[0]), a[1]).model_data.clone();
                m.combined_exponent = Some(x(2));
                let t = create_brush_tyre(&m, x(3), x(4));
                for (i, (g, w)) in brush_fields(&t).iter().zip(&ys(0)).enumerate() {
                    c.f(&format!("field {i}"), *g, *w, i == 1);
                }
            }
            "bsynth" => {
                let mut m = base_compound.model_data.clone();
                m.peak_slip_load_gain = opt(a[0]);
                m.peak_slip_load_ref_n = opt(a[1]);
                m.peak_slip_pressure_gain = opt(a[2]);
                m.long_stiffness_mult = opt(a[3]);
                m.combined_exponent = opt(a[4]);
                m.curve_fullness = opt(a[5]);
                m.speed_sensitivity = opt(a[6]);
                m.slip_ratio_limit = x(7);
                m.falloff_level = x(8);
                m.use_slip_falloff = bit(a[9]);
                m.falloff_slope = x(10);
                m.relaxation_length_y = x(11);
                let t = create_brush_tyre(&m, x(12), x(13));
                for (i, (g, w)) in brush_fields(&t).iter().zip(&ys(0)).enumerate() {
                    c.f(&format!("field {i}"), *g, *w, i == 1);
                }
            }
            "btyre" => {
                assert_eq!(a[0].parse::<usize>().unwrap(), tyres.len());
                tyres.push(brush_of(&xs(1, 11)));
                *cases.get_mut(&tag).unwrap() -= 1;
            }
            "bforces" => {
                let t = &tyres[a[0].parse::<usize>().unwrap()];
                let mut out = BrushForces { fx: -9.0, fy: -9.0, slip_norm: -9.0 };
                brush_forces(t, x(1), x(2), x(3), &mut out);
                // V8's hypot is reproduced op for op; any other exponent goes through pow
                c.all("forces", &[out.fx, out.fy, out.slip_norm], &ys(0), t.exponent != 2.0);
            }
            "bpst" => c.f("out", brush_peak_slip_tan(&tyres[a[0].parse::<usize>().unwrap()], x(1), x(2), x(3)), y(0), false),
            "bcurve" => c.f("out", brush_curve(&tyres[a[0].parse::<usize>().unwrap()], x(1), x(2)), y(0), false),
            "bstiff" => c.f("out", brush_slip_stiffness(&tyres[a[0].parse::<usize>().unwrap()], x(1)), y(0), false),
            "brelax" => c.f("out", brush_relaxation_length(&tyres[a[0].parse::<usize>().unwrap()], x(1), x(2)), y(0), false),
            "bspeed" => c.f("out", brush_speed_grip(&tyres[a[0].parse::<usize>().unwrap()], x(1), x(2)), y(0), false),
            // tyre-flash-thermal.ts
            "ftk" => c.f("FLASH_HEAT_CAPACITY_JK", FLASH_HEAT_CAPACITY_JK, y(0), false),
            "dos" => c.f("out", dry_overheat_sensitivity_for_compound(compound(preset(a[0]), a[1])), y(0), false),
            "dosx" => {
                let mut td = base_compound.clone();
                td.thermal_data.dry_overheat_sensitivity = opt(a[0]);
                td.wet_traits = opt(a[1]).map(|s| WetTyreTraits { temp_shift_c: s, ..SLICK_TRAITS });
                td.model_data.dy0 = x(2);
                td.thermal_data.optimal_temp_c[1] = x(3);
                td.thermal_data.surface_heat_capacity = x(4);
                c.f("out", dry_overheat_sensitivity_for_compound(&td), y(0), false);
            }
            "fstep" => {
                let mut f = [x(0), x(1), x(2)];
                let sh = [x(3), x(4), x(5)];
                let ret = step_band_flash_temps(&mut f, &sh, x(6), x(7), x(8), x(9), x(10), x(11));
                c.all("flash", &[f[0], f[1], f[2], ret], &ys(0), false);
            }
            "S flash" => match a[0] {
                "begin" => seq = Seq::Flash { f: [0.0; 3], size: x(1) },
                "run" => {
                    let Seq::Flash { f, size } = &mut seq else { panic!("{}: no flash sequence", c.ctx) };
                    let steps: usize = a[1].parse().unwrap();
                    let sh = [x(2), x(3), x(4)];
                    let mut ret = 0.0;
                    for _ in 0..steps {
                        ret = step_band_flash_temps(f, &sh, x(5), x(6), x(7), x(8), *size, 0.002);
                    }
                    let got = [f[0], f[1], f[2], ret];
                    c.all("flash", &got, &ys(0), false);
                }
                s => panic!("flash {s}"),
            },
            "dog" => {
                let v = xs(0, 14);
                let t = |i: usize| [v[i], v[i + 1], v[i + 2]];
                c.f("out", evaluate_dry_overheat_grip(&t(0), &t(3), &t(6), &t(9), v[12], v[13]), y(0), true);
            }
            // wet-tyres.ts
            "traitslick" => {
                let want = traits_of(a);
                assert_eq!(SLICK_TRAITS, want, "SLICK_TRAITS");
                c.same("SLICK_TRAITS", SLICK_TRAITS.tread_depth_mm.map(f64::to_bits), want.tread_depth_mm.map(f64::to_bits));
            }
            "traits" => {
                assert_eq!(a[0].parse::<usize>().unwrap(), traits.len());
                traits.push(traits_of(&a[1..]));
                *cases.get_mut(&tag).unwrap() -= 1;
            }
            "wk" => c.all("constants", &[DAMP_MM, WET_MM, REAR_FLAP_WET_THRESHOLD], &ys(0), false),
            "wfw" => c.f("out", wetness_from_water(x(0)), y(0), true),
            "wflap" => c.same("out", is_rear_flap_allowed_in_wet(x(0)), bit(o[0])),
            "wgf" => c.f("out", wet_grip_factor(&traits[a[0].parse::<usize>().unwrap()], x(1), x(2), x(3), x(4)), y(0), true),
            "wtrail" => c.f("out", wet_pneumatic_trail_scale(&traits[a[0].parse::<usize>().unwrap()], x(1), x(2), x(3)), y(0), true),
            "whydro" => c.f("out", hydrodynamic_drag_n(x(0), x(1), x(2), x(3)), y(0), false),
            "wwlf" => c.f("out", evaluate_wlf_grip_multiplier(&traits[a[0].parse::<usize>().unwrap()], x(1), x(2), x(3), x(4)), y(0), true),
            "wbristle" => c.f("out", dynamic_bristle_relaxation_scale(x(0), x(1), x(2)), y(0), true),
            "wsurf" => c.f("out", surface_wet_multiplier(x(0), x(1), x(2)), y(0), false),
            "wwear" => c.f("out", wet_wear_scale(&traits[a[0].parse::<usize>().unwrap()], x(1)), y(0), false),
            "wheat" => c.f("out", wet_heat_scale(&traits[a[0].parse::<usize>().unwrap()], x(1)), y(0), false),
            "wroad" => c.f("out", wet_road_cooling_wk(x(0), x(1)), y(0), false),
            "wext" => c.f("out", wet_external_gas_cooling_wk(x(0), x(1)), y(0), false),
            "wrim" => c.f("out", rim_wet_environment_cooling_wk(x(0), x(1)), y(0), false),
            // brake-physics.ts
            "bdt" => c.f("out", default_disc_thickness_mm(kind(a[0]), bit(a[1])), y(0), false),
            "pcurve" => {
                assert_eq!(a[0].parse::<usize>().unwrap(), curves.len());
                curves.push(
                    a[1..]
                        .iter()
                        .map(|p| {
                            let (px, py) = p.split_once(':').unwrap();
                            [hex_f64(px), hex_f64(py)]
                        })
                        .collect(),
                );
                *cases.get_mut(&tag).unwrap() -= 1;
            }
            "pcurve_empty" => *cases.get_mut(&tag).unwrap() -= 1,
            "bmu" => {
                let (curve, trans) = match a[3] {
                    "-" => (None, true),
                    "e" => (Some(&[][..]), true),
                    i => (Some(curves[i.parse::<usize>().unwrap()].as_slice()), false),
                };
                c.f("out", evaluate_brake_pad_mu_factor(x(1), kind(a[0]), x(2), curve), y(0), trans);
            }
            "dcreate" | "dreset" => {
                let curve = match a[2] {
                    "-" => None,
                    "e" => Some(&[][..]),
                    i => Some(curves[i.parse::<usize>().unwrap()].as_slice()),
                };
                let k = kind(a[0]);
                let s = if tag == "dcreate" {
                    create_brake_disc_state(x(1), k, curve, x(3))
                } else {
                    let mut s = create_brake_disc_state(999.0, k, None, 1.0);
                    reset_brake_disc_state(&mut s, x(1), k, curve, x(3));
                    s
                };
                c.all("state", &disc_fields(&s), &ys(0), curve.is_none_or(<[[f64; 2]]>::is_empty));
            }
            "S disc" => match a[0] {
                "begin" => {
                    let k = kind(a[1]);
                    let ci = (a[2] != "-").then(|| a[2].parse::<usize>().unwrap());
                    let s = create_brake_disc_state(x(3), k, ci.map(|i| curves[i].as_slice()), x(4));
                    c.all("state", &disc_fields(&s), &ys(0), true);
                    seq = Seq::Disc { s, kind: k, curve: ci };
                }
                "run" => {
                    let Seq::Disc { s, kind: k, curve } = &mut seq else { panic!("{}: no disc sequence", c.ctx) };
                    let steps: usize = a[1].parse().unwrap();
                    let v = xs(2, 7);
                    let curve = curve.map(|i| curves[i].as_slice());
                    for _ in 0..steps {
                        step_brake_disc_thermal(s, v[0], v[1], v[2], v[3], v[4], *k, v[5], v[6], curve);
                    }
                    let got = disc_fields(s);
                    c.all("state", &got, &ys(0), true);
                }
                s => panic!("disc {s}"),
            },
            "bmig" => c.f("out", compute_dynamic_brake_migration(x(0), x(1), x(2), x(3), x(4)), y(0), x(4) != 1.0),
            // brake-hydraulics.ts
            "hconst" => {
                let want: Vec<u8> = o.iter().map(|s| s.parse().unwrap()).collect();
                c.same("phases", vec![AbsValvePhase::Build as u8, AbsValvePhase::Hold as u8, AbsValvePhase::Dump as u8], want);
            }
            "hparams" => {
                let p = match a[0] {
                    "bbw" => BBW_HYDRAULIC_PARAMS,
                    "race" => RACE_HYDRAULIC_PARAMS,
                    "road" => ROAD_HYDRAULIC_PARAMS,
                    s => panic!("params {s}"),
                };
                c.all("params", &params_fields(&p), &ys(0), false);
            }
            "hres" => {
                let mut b = amg.brakes.clone();
                b.brake_by_wire = (a[0] != "-").then(|| bit(a[0]));
                b.max_torque_nm = x(1);
                c.all("params", &params_fields(&resolve_brake_hydraulic_params(&b)), &ys(0), false);
            }
            "hstep" => {
                let p = params_of(&xs(3, 4));
                c.f("out", step_wheel_hydraulic_pressure(x(0), x(1), bit(a[2]), &p, x(7)), y(0), true);
            }
            "S hyd" => match a[0] {
                "begin" => seq = Seq::Hyd { p: params_of(&xs(1, 4)), cur: x(5) },
                "run" => {
                    let Seq::Hyd { p, cur } = &mut seq else { panic!("{}: no hydraulic sequence", c.ctx) };
                    let steps: usize = a[1].parse().unwrap();
                    for _ in 0..steps {
                        *cur = step_wheel_hydraulic_pressure(*cur, x(2), bit(a[3]), p, x(4));
                    }
                    let got = *cur;
                    c.f("pressure", got, y(0), true);
                }
                s => panic!("hyd {s}"),
            },
            "hpb" => c.f("out", brush_peak_brake_slip_ratio(x(0), x(1)), y(0), false),
            "hpd" => c.f("out", brush_peak_drive_slip_ratio(x(0), x(1)), y(0), false),
            "hlg" => c.f("out", low_grip_slip_scale(x(0)), y(0), false),
            "habs" => {
                let inp = AbsTargetInput {
                    peak_brake_slip: x(0),
                    nominal_peak_brake_slip: x(1),
                    grip_state: x(2),
                    rear_lat_guard: x(3),
                    map_share: opt(a[4]),
                    table_target: x(5),
                };
                c.f("out", compute_abs_wheel_target(&inp), y(0), false);
            }
            "hvalve" => {
                let v = xs(0, 16);
                let inp = AbsChannelStepInput {
                    current_cut: v[0],
                    slip_lock: v[1],
                    wheel_accel_rad_s2: v[2],
                    car_decel_rad_s2: v[3],
                    rolling_radius_m: v[4],
                    speed_ms: v[5],
                    eff_target: v[6],
                    grip_state: v[7],
                    abs_rate_hz: v[8],
                    abs_apply_share: v[9],
                    abs_release_share: v[10],
                    reapply_scale: v[11],
                    abs_gain: v[12],
                    abs_floor: v[13],
                    abs_anticipation_s: v[14],
                    h: v[15],
                    hold_band_share: opt(a[16]),
                    decel_gate_share: None,
                };
                let mut out = AbsChannelStepOut { cut: -9.0, phase: AbsValvePhase::Hold };
                step_abs_channel_valve(&inp, &mut out);
                c.f("cut", out.cut, y(0), true);
                c.same("phase", out.phase as u8, o[1].parse::<u8>().unwrap());
            }
            "hpulse" => c.f("out", abs_solenoid_pulse_factor(x(0), x(1), x(2)), y(0), true),
            "htc" => {
                let v = xs(0, 10);
                let mut out = TcDynamicPeakOut { target_scale: -9.0, peak_drive_slip: -9.0, peak_slip_angle_rad: -9.0 };
                compute_tc_dynamic_peak(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9], &mut out);
                c.all("tc", &[out.target_scale, out.peak_drive_slip, out.peak_slip_angle_rad], &ys(0), false);
            }
            t => panic!("{}: unknown tag {t}", c.ctx),
        }
    }

    cases.retain(|_, n| *n > 0);
    for (tag, min) in [("bforces", 500), ("fsg", 300), ("S disc", 500), ("S flash", 300), ("hvalve", 250), ("wwlf", 300), ("dog", 200)] {
        assert!(cases.get(tag).copied().unwrap_or(0) >= min, "{tag}: {:?} cases", cases.get(tag));
    }
    let mut total = 0;
    for (m, t) in &c.tallies {
        let n: usize = cases.iter().filter(|(tag, _)| module_of(tag) == *m).map(|(_, n)| n).sum();
        total += n;
        println!(
            "{m}: {n} cases, {} values, {} bit-exact; {} on transcendental paths, worst {} ulp / {:.3e} relative {}",
            t.values, t.exact, t.trans_values, t.worst_ulp, t.worst_rel, if t.worst_at.is_empty() { String::new() } else { format!("({})", t.worst_at) }
        );
        assert!(n > 0, "{m}: no cases");
    }
    println!("{total} cases in all");
    assert_eq!(c.tallies.len(), 9, "every module checked");
}
