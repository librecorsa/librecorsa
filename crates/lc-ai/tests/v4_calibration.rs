//! V4's own values for measured cars (`lc_ai::v4_calibration`) reach the car spawned on V4, by its id: a built-in's
//! model id or a registration's `carId`. A car without an id, another compound, or a V3 world get nothing.

use lc_ai::SimWorld;
use lc_ai::v4_calibration::{apply_grip_and_brakes, AeroKit, AppliedCalibration, GripScale, LoadCurve, RotatingInertia, TyreSize, aero_kit, aero_yaw_gain, brake_disc_material, brake_front_share, brake_torque_nm, cold_pressure_psi, relaxation_length_y, tyre_dx_curve, chassis_mass_kg, crank_torque_data, cure_laws, diff_coast_preload, diff_share, dirty_air, drag_scale, inerters_banned, fuel_flow, gear_ratios, lift_scale, grip_scale, gt_camber_grip, gt_tyre, gt_tyre_scale, physics_model, power_scale, rotating_inertia, slick_peaks, steer_compliance_deg_per_kn, ts_parity, tyre_construction, tyre_load_curve, tyre_mass_kg, tyre_size, upshift_rpm, redline_rpm, coast_scale, static_toe_deg, throttle_map, wheelbase_m};
use lc_ai::MAX_GRID_CARS;
use lc_sim::vehicle::VehicleInputs;
use lc_sim::config::{CarPhysicsConfig, PhysicsTyreCompound};
use lc_sim::tyre_pressure::tyre_gauge_pressure_of_gas;
use lc_sim::vehicle::{FFB_REFERENCE_NM, RIM_GAS_DEFAULTS};
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::v4::belt::TyreConstruction;
use lc_sim::v4::thermal_v4::CureParams;

/// The AMG's V4 mass with the driver and no fuel: IMSA's GTD balance-of-performance weight and an 80 kg driver.
const AMG_MASS_KG: f64 = 1470.0;

/// The cure law of grid place 0's tyres (front, rear) after spawning `code` on `compound`.
fn cure_of(w: &mut SimWorld, code: u32, compound: &str) -> [CureParams; 2] {
    w.set_tyres_json(0, &format!(r#"{{"compound": "{compound}"}}"#)).unwrap();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = &w.cars()[0].vehicle;
    [v.tyre(0).v4_cure, v.tyre(1).v4_cure]
}

fn law(id: &str, c: PhysicsTyreCompound) -> CureParams {
    cure_laws(id).into_iter().find(|(k, _)| *k == c).unwrap().1
}

#[test]
fn the_built_in_cars_cure_by_their_measured_law_on_v4() {
    let d = CureParams::default();
    let hard = law("lc26", PhysicsTyreCompound::F1Hard);
    assert_eq!((hard.pre_exp_per_s, hard.onset_c, hard.aged_loss), (1.9e8, 105.0, 0.03));
    assert_eq!((hard.activation_j_mol, hard.onset_width_c, hard.green_loss, hard.plateau), (d.activation_j_mol, d.onset_width_c, d.green_loss, d.plateau));
    let gt3 = law("amg-gt3", PhysicsTyreCompound::Gt3Medium);
    assert_eq!(gt3, CureParams { aged_loss: 0.04, ..d });

    let mut w = SimWorld::on_flat_ground();
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [hard, hard]);
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "medium"), [hard, hard], "lc26 medium: the hard's law as an analogue");
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "soft"), [hard, hard], "lc26 soft: the same");
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_AMG_GT3, "medium"), [gt3, gt3]);
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_AMG_GT3, "hard"), [d, d]);

    // V3 has no curing: nothing is given
    let mut w = SimWorld::on_flat_ground_v3();
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [d, d]);
    assert!(w.cars()[0].vehicle.v4_cure_by_compound.is_empty());
}

#[test]
fn a_registered_car_is_known_by_its_car_id() {
    let d = CureParams::default();
    let cfg = builtin_car(VEHICLE_CODE_LC26).unwrap().json;
    let hard = law("lc25", PhysicsTyreCompound::F1Hard);
    assert_eq!(law("lc25", PhysicsTyreCompound::F1Medium), hard, "lc25 medium runs the hard's law");
    let lmdh = law("lc-lmdh", PhysicsTyreCompound::ProtoMedium);
    assert_eq!(lmdh, CureParams { aged_loss: 0.015, ..d });

    let mut w = SimWorld::on_flat_ground();
    // Registered as lc25: its hard and medium
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "lc25"}}"#)).unwrap();
    assert_eq!(cure_of(&mut w, 70, "hard"), [hard, hard]);
    assert_eq!(cure_of(&mut w, 70, "medium"), [hard, hard]);
    assert_eq!(cure_of(&mut w, 70, "soft"), [d, d]);
    // No id, an unknown id, or a bare config: nothing, even on a code a built-in car also has
    for json in [format!(r#"{{"config": {cfg}}}"#), format!(r#"{{"config": {cfg}, "carId": "mtr-496r"}}"#), cfg.to_string()] {
        w.register_car_config_json(70, &json).unwrap();
        assert_eq!(cure_of(&mut w, 70, "hard"), [d, d], "{}", &json[..json.len().min(40)]);
        w.register_car_config_json(VEHICLE_CODE_LC26, &json).unwrap();
        assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [d, d]);
    }
    for bad in [r#""carId": 25"#, r#""carId": """#] {
        assert!(w.register_car_config_json(71, &format!(r#"{{"config": {cfg}, {bad}}}"#)).is_err(), "{bad}");
    }
}

/// Car `id`'s config as spawned on `world` (registered under `id`, on the AMG's config).
fn spawned_config(mut w: SimWorld, id: &str) -> (CarPhysicsConfig, f64) {
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = &w.cars()[0].vehicle;
    ((*v.config).clone(), v.ffb_reference_nm)
}

/// A compound, its axle, its μ `[across, along]` at the reference load, and its two load curves.
type DryMu = (PhysicsTyreCompound, &'static str, [f64; 2], [Vec<[f64; 2]>; 2]);

/// Every dry μ a tyre's data gives, front and rear: `[across, along]` at the reference load, then along the load curves.
fn dry_mu(c: &CarPhysicsConfig) -> Vec<DryMu> {
    let mut out = Vec::new();
    for (compound, t) in &c.tyre_compounds {
        if matches!(compound, PhysicsTyreCompound::Gt3Intermediate | PhysicsTyreCompound::Gt3Wet) {
            continue;
        }
        let m = &t.model_data;
        out.push((*compound, "front", [m.dy0, m.dx0], [&m.dy_curve, &m.dx_curve].map(|c| c.clone().unwrap_or_default())));
        if let Some(r) = t.rear_override.as_ref().and_then(|r| r.model_data.as_ref()) {
            out.push((*compound, "rear", [r.dy0.unwrap_or(m.dy0), r.dx0.unwrap_or(m.dx0)], [&r.dy_curve, &r.dx_curve].map(|c| c.clone().unwrap_or_default())));
        }
    }
    out
}

/// A GT car's slick is its class's one figure times its source data's, across and along alike, whatever its config added.
#[test]
fn the_gt_cars_run_one_grip_a_class_over_their_data_on_v4_only() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    assert_eq!(base.chassis.ffb_reference_nm, None);
    // The class's figure and what the car's config holds of its data's grip, along and across
    let cars = [
        ("ferrari-488-gte", 1.18, 1.0),
        ("porsche-911-rsr", 1.18, 1.13),
        ("aston-vantage-gte", 1.18, 1.12),
        ("bmw-m6-gt3", 1.10, 1.0),
    ];
    for (id, class, held) in cars {
        assert_eq!((gt_tyre(id), grip_scale(id)), (Some(class), None), "{id}: the class's figure and nothing on top");
        let k = class / held;
        let (c, ffb) = spawned_config(SimWorld::on_flat_ground(), id);
        assert_eq!(ffb, FFB_REFERENCE_NM * k, "{id}: the wheel weighs the same share of the grip");
        let (got, was) = (dry_mu(&c), dry_mu(&base));
        assert_eq!(got.len(), 6, "three slicks, front and rear");
        for ((compound, axle, mu, curves), (.., bmu, bcurves)) in got.iter().zip(&was) {
            assert_eq!(*mu, bmu.map(|d| d * k), "{id} {compound:?} {axle}");
            assert_eq!(*curves, bcurves.clone().map(|c| c.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>()), "{id} {compound:?} {axle}");
        }
        for (compound, t) in &c.tyre_compounds {
            let (m, b) = (&t.model_data, &base.tyre_compounds[compound].model_data);
            // Everything else in the force model is the config's
            assert_eq!((m.fz0, m.ls_exp_y, m.p_ky2), (b.fz0, b.ls_exp_y, b.p_ky2));
        }
        // V3 keeps the config the TS sim has, as a car with an id not listed
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id} on V3");
    }
    // The AMG, the M4 on its physics and the LC-GT3: their config was raised by compound, axle and axis, so each slick is
    // held to its data's own figure (`AmgGt3Config.ts` as first ported: 1.58, 1.56 and 1.54, both axles)
    let data = |c: PhysicsTyreCompound| match c {
        PhysicsTyreCompound::Gt3Soft => 1.58,
        PhysicsTyreCompound::Gt3Medium => 1.56,
        PhysicsTyreCompound::Gt3Hard => 1.54,
        _ => unreachable!(),
    };
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        assert_eq!((gt_tyre(id), grip_scale(id)), (Some(1.10), None), "{id}");
        let (c, ffb) = spawned_config(SimWorld::on_flat_ground(), id);
        for ((compound, axle, mu, curves), (_, _, bmu, bcurves)) in dry_mu(&c).iter().zip(&dry_mu(&base)) {
            for (axis, m) in mu.iter().enumerate() {
                let want = 1.10 * data(*compound);
                assert!((m / want - 1.0).abs() < 1e-12, "{id} {compound:?} {axle} axis {axis}: {m} for {want}");
                // Its load curve keeps the data's shape
                for (p, b) in curves[axis].iter().zip(&bcurves[axis]) {
                    assert!((p[1] / b[1] - want / bmu[axis]).abs() < 1e-12, "{id} {compound:?} {axle} at {} N", p[0]);
                }
            }
        }
        // By the medium, which it starts on
        let medium = &base.tyre_compounds[&PhysicsTyreCompound::Gt3Medium].model_data;
        assert!((ffb / FFB_REFERENCE_NM - 1.10 * 1.56 / medium.dy0).abs() < 1e-12, "{id}: {ffb}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id} on V3");
    }
    assert_eq!((gt_tyre("ferrari-488"), gt_tyre_scale("lc-lmdh", PhysicsTyreCompound::ProtoMedium, [1.6, 1.6])), (None, None));
}

/// Where a compound peaks, front and rear: its angle (°) and its stiffness along over that across.
fn peaks(c: &CarPhysicsConfig, k: PhysicsTyreCompound) -> [[f64; 2]; 2] {
    let t = &c.tyre_compounds[&k];
    let front = [t.model_data.friction_limit_angle, t.model_data.long_stiffness_mult].map(Option::unwrap);
    let rear = t.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).map_or([None; 2], |r| [r.friction_limit_angle, r.long_stiffness_mult]);
    [front, [rear[0].unwrap_or(front[0]), rear[1].unwrap_or(front[1])]]
}

/// More friction on a tyre isn't more stiffness: with a grip scale every slick's force rises from zero slip as its data's does,
/// across and along, and its peak is as much further out as its friction is higher.
#[test]
fn a_grip_scale_moves_the_peak_out_and_leaves_the_stiffness_on_v4_only() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let tan = |deg: f64| lc_math::det64::tan(deg.to_radians());
    // The grip over the data, across and along, and what the config holds of it without a stiffer tyre
    for (id, over, held) in [
        ("ferrari-488-gte", [1.18; 2], 1.0),
        ("porsche-911-rsr", [1.18; 2], 1.13),
        ("aston-vantage-gte", [1.18; 2], 1.12),
        ("bmw-m6-gt3", [1.10; 2], 1.0),
        ("lc-lmdh", [0.95, 1.0], 1.0),
        ("amg-gt3", [1.10; 2], 1.0),
        ("bmw-m4-gt3", [1.10; 2], 1.0),
        ("lc-gt3", [1.10; 2], 1.0),
    ] {
        let c = spawned_config(SimWorld::on_flat_ground(), id).0;
        for ((compound, axle, mu, _), (_, _, bmu, _)) in dry_mu(&c).iter().zip(&dry_mu(&base)) {
            let i = usize::from(*axle == "rear");
            // The AMG's slicks are their data's own, not its config's: 6.12° and 6.06°, ×1.05 along, and one μ on both axes
            let (data_mu, [angle, along]) = match slick_peaks(id) {
                Some(p) => (mu.map(|m| m / 1.10), [p[i].angle_deg, p[i].long_stiffness]),
                None => (bmu.map(|m| m / held), peaks(&base, *compound)[i]),
            };
            let [got_angle, got_along] = peaks(&c, *compound)[i];
            let stiff = |mu: [f64; 2], angle: f64, along: f64| [mu[0] / tan(angle), mu[1] * along / tan(angle)];
            for (axis, (got, want)) in stiff(*mu, got_angle, got_along).into_iter().zip(stiff(data_mu, angle, along)).enumerate() {
                assert!((got / want - 1.0).abs() < 1e-12, "{id} {compound:?} {axle} axis {axis}: {got} for {want}");
            }
            assert!((tan(got_angle) / tan(angle) / over[0] - 1.0).abs() < 1e-12, "{id} {compound:?} {axle}: peaks at {got_angle}");
            assert!((tan(got_angle) / got_along / (tan(angle) / along) / over[1] - 1.0).abs() < 1e-12, "{id} {compound:?} {axle}: along");
        }
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.tyre_compounds, base.tyre_compounds, "{id} on V3");
    }
}

/// The AMG's and the LC-GT3's slicks peak at their data's slip (`AmgGt3Config.ts` as first ported: 6.12° and 6.06°, ×1.05
/// along) moved out by their class's grip, not at the 6.7° and 6.0° their config took from logs.
#[test]
fn the_amgs_slicks_peak_from_their_datas_slip_on_v4_only() {
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        assert_eq!(slick_peaks(id).unwrap().map(|p| [p.angle_deg, p.long_stiffness]), [[6.12, 1.05], [6.06, 1.05]], "{id}");
        let c = spawned_config(SimWorld::on_flat_ground(), id).0;
        for k in [PhysicsTyreCompound::Gt3Soft, PhysicsTyreCompound::Gt3Medium, PhysicsTyreCompound::Gt3Hard] {
            for ([angle, along], want) in peaks(&c, k).into_iter().zip([6.727, 6.661]) {
                assert!((angle - want).abs() < 5e-4 && (along - 1.05).abs() < 1e-12, "{id} {k:?}: {angle} and {along}");
            }
        }
    }
    // The other GT cars' data is their config's
    for id in ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "bmw-m6-gt3", "lc-lmdh"] {
        assert_eq!(slick_peaks(id), None, "{id}");
    }
}

/// A GT car's tyres hold sideways against camber by one law, `1 + 1.65 γ − 14 γ²`, at both ends and on every compound,
/// whatever its config has: the AMG's flatter figures and the rear's own ones, or the M6's table. V3 keeps the config's.
#[test]
fn the_gt_cars_have_one_camber_grip_on_v4_only() {
    let json = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let amg = CarPhysicsConfig::from_json_str(json).unwrap();
    // The same car with a table in front and one behind, which the physics would take over the figures
    let mut table = amg.clone();
    for t in table.tyre_compounds.values_mut() {
        t.camber_data.dcamber_lut = Some(vec![[-90.0, 0.5], [0.0, 1.0], [90.0, 0.5]]);
        t.rear_override.as_mut().unwrap().camber_data.as_mut().unwrap().dcamber_lut = t.camber_data.dcamber_lut.clone();
    }
    for base in [&amg, &table] {
        for id in ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "amg-gt3", "bmw-m4-gt3", "lc-gt3", "bmw-m6-gt3"] {
            assert_eq!(gt_camber_grip(id), Some([1.65, -14.0]), "{id}");
            let mut c = base.clone();
            apply_grip_and_brakes(id, &mut c);
            assert_eq!(c.tyre_compounds.len(), 5, "three slicks and two rain tyres");
            for (k, t) in &c.tyre_compounds {
                let (cam, was) = (&t.camber_data, &base.tyre_compounds[k].camber_data);
                assert_eq!((cam.dcamber0, cam.dcamber1, &cam.dcamber_lut), (1.65, -14.0, &None), "{id} {k:?} in front");
                // Camber's own slip and its grip along the tyre stay the config's
                assert_eq!((cam.camber_gain, cam.dcamber0_x, cam.dcamber1_x), (was.camber_gain, was.dcamber0_x, was.dcamber1_x), "{id} {k:?}");
                let (rear, was) = [t, &base.tyre_compounds[k]].map(|t| t.rear_override.as_ref().unwrap().camber_data.as_ref().unwrap()).into();
                assert_eq!((rear.dcamber0, rear.dcamber1, &rear.dcamber_lut), (None, None, &None), "{id} {k:?}: the rear takes the front's");
                assert_eq!(rear.camber_gain, was.camber_gain, "{id} {k:?}");
            }
        }
    }
    for id in ["amg-gt3", "bmw-m6-gt3"] {
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.tyre_compounds, amg.tyre_compounds, "{id} on V3");
    }
    for id in ["lc-lmdh", "nissan-gtr-gt1", "mx5-cup"] {
        assert_eq!(gt_camber_grip(id), None, "{id}");
    }
}

/// An intermediate and a wet change as the slick the car starts on: friction and load curves, across and along, and the peak
/// slip, front and rear. So what each has of the slick's grip, and the water at which it beats it, stay the config's.
#[test]
fn the_rain_tyres_take_the_slicks_change_on_v4_only() {
    use PhysicsTyreCompound::{Gt3Intermediate, Gt3Medium, Gt3Wet};
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let tan = |deg: f64| lc_math::det64::tan(deg.to_radians());
    // A compound's figures an axle: μ across and along, their curves, tan(peak) and the stiffness along
    let figures = |c: &CarPhysicsConfig, k: PhysicsTyreCompound| -> Vec<f64> {
        let t = &c.tyre_compounds[&k];
        let m = &t.model_data;
        let r = t.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).unwrap();
        let curves = [&m.dy_curve, &m.dx_curve, &r.dy_curve, &r.dx_curve].into_iter().flat_map(|c| c.iter().flatten().map(|p| p[1]));
        let peaks = peaks(c, k).into_iter().flat_map(|[angle, along]| [tan(angle), along]);
        [m.dy0, m.dx0, r.dy0.unwrap(), r.dx0.unwrap()].into_iter().chain(curves).chain(peaks).collect()
    };
    for (id, changes) in [
        ("ferrari-488-gte", true),
        ("porsche-911-rsr", true),
        ("aston-vantage-gte", true),
        ("bmw-m6-gt3", true),
        ("lc-lmdh", true),
        ("amg-gt3", true),
        ("bmw-m4-gt3", true),
        ("lc-gt3", true),
        ("oreca-07", false),
        ("unlisted", false),
    ] {
        let c = spawned_config(SimWorld::on_flat_ground(), id).0;
        let slick: Vec<f64> = figures(&c, Gt3Medium).iter().zip(figures(&base, Gt3Medium)).map(|(a, b)| a / b).collect();
        for k in [Gt3Intermediate, Gt3Wet] {
            assert_eq!(figures(&c, k) != figures(&base, k), changes, "{id} {k:?}");
            let own: Vec<f64> = figures(&c, k).iter().zip(figures(&base, k)).map(|(a, b)| a / b).collect();
            assert_eq!(own.len(), slick.len(), "{id} {k:?}");
            if changes {
                for (i, (got, want)) in own.iter().zip(&slick).enumerate() {
                    assert!((got / want - 1.0).abs() < 1e-12, "{id} {k:?} figure {i}: x{got} for the slick's x{want}");
                }
            }
        }
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.tyre_compounds, base.tyre_compounds, "{id} on V3");
    }
}

/// The AMG's and the LC-GT3's steering is as stiff as the other GT cars', not the 0.30° per kN of logs.
#[test]
fn the_amgs_steer_as_stiff_as_the_other_gt_cars_on_v4_only() {
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        assert_eq!(steer_compliance_deg_per_kn(id), Some(0.22), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground(), id).0.chassis.steer_compliance_deg_per_kn, Some(0.22), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.chassis.steer_compliance_deg_per_kn, Some(0.3), "{id}: V3 keeps the config the TS sim has");
    }
    for id in ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "bmw-m6-gt3"] {
        assert_eq!(steer_compliance_deg_per_kn(id), None, "{id}");
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        assert_eq!(CarPhysicsConfig::from_json_str(&config).unwrap().chassis.steer_compliance_deg_per_kn, Some(0.22), "{id}'s own");
    }
}

/// Each slick starts at the cold pressure that brings its axle to its own optimum at the gas temperature the car settles at.
#[test]
fn the_gtes_and_the_m6_reach_their_tyres_pressure_on_v4_only() {
    // What the gas settles at (°C, front and rear; the module's table)
    let settled = [("porsche-911-rsr", [109.0, 90.0]), ("ferrari-488-gte", [103.0, 96.0]), ("aston-vantage-gte", [107.0, 90.0]), ("bmw-m6-gt3", [113.0, 92.0])];
    for (id, gas_c) in settled {
        let own = cold_pressure_psi(id).unwrap();
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        let base = CarPhysicsConfig::from_json_str(&config).unwrap();
        let mut c = base.clone();
        lc_ai::v4_calibration::apply_grip_and_brakes(id, &mut c);
        for (compound, t) in &c.tyre_compounds {
            let (was, p) = (&base.tyre_compounds[compound], &t.pressure_data);
            let rear = t.rear_override.as_ref().and_then(|r| r.pressure_data.as_ref()).unwrap();
            let was_rear = was.rear_override.as_ref().and_then(|r| r.pressure_data.as_ref());
            if t.wet_traits.is_some() {
                assert_eq!((p, Some(rear)), (&was.pressure_data, was_rear), "{id} {compound:?}: a rain tyre keeps its own");
                continue;
            }
            assert_eq!([p.set_psi, rear.set_psi], own.map(Some), "{id} {compound:?}");
            assert_eq!(rear.pressure_spring_curve, was_rear.and_then(|r| r.pressure_spring_curve.clone()), "{id} {compound:?}: the rear's spring stays");
            let stretch = t.thermal_data.rim_gas.as_ref().and_then(|r| r.carcass_volume_stretch_per_psi).unwrap_or(RIM_GAS_DEFAULTS.carcass_volume_stretch_per_psi);
            for (axle, (cold, gas)) in own.into_iter().zip(gas_c).enumerate() {
                let hot = tyre_gauge_pressure_of_gas(cold, p.cold_ref_c, gas, stretch);
                assert!((hot - p.optimal_psi).abs() < 0.4, "{id} {compound:?} axle {axle}: {hot:.2} psi hot, best at {}", p.optimal_psi);
            }
        }
    }
    for id in ["amg-gt3", "lc-gt3", "bmw-m4-gt3"] {
        assert_eq!(cold_pressure_psi(id), None, "{id}: its class's published 140 kPa");
    }
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "porsche-911-rsr").0.tyre_compounds, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0.tyre_compounds, "V3");
}

/// Every GT car's aero loses its lift with yaw by one rule: a straight line per element, the AMG's and the LC-GT3's by the
/// M6's figure instead of their config's estimate.
#[test]
fn the_gt_cars_lose_their_downforce_in_a_slide_by_one_rule() {
    // What each element loses per radian, by its table's own points
    let gains = |c: &CarPhysicsConfig, id: &str| -> Vec<f64> {
        c.aero
            .wings
            .iter()
            .map(|w| {
                let table = w.lut_yaw_cl_mult.as_ref().unwrap_or_else(|| panic!("{id}: {:?} has no loss with yaw", w.name));
                assert_eq!(table[0][1], 1.0, "{id}: {:?} straight on", w.name);
                let gain = |p: &[f64; 2]| (p[1] - 1.0) / p[0].to_radians();
                let last = gain(table.last().unwrap());
                // (the ported tables are rounded to four decimals)
                for p in table.iter().filter(|p| p[0] > 0.0) {
                    assert!((p[1] - (1.0 + last * p[0].to_radians())).abs() < 1.01e-4, "{id}: {:?} at {}°: {} on a line of {last:.3}", w.name, p[0], p[1]);
                }
                last
            })
            .collect()
    };
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        assert_eq!(aero_yaw_gain(id), Some(-0.10), "{id}");
        for g in gains(&spawned_config(SimWorld::on_flat_ground(), id).0, id) {
            assert!((g + 0.10).abs() < 1e-12, "{id}: {g}");
        }
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.aero, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0.aero, "{id} on V3");
    }
    for id in ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "bmw-m6-gt3"] {
        assert_eq!(aero_yaw_gain(id), None, "{id}: its data's");
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        for g in gains(&CarPhysicsConfig::from_json_str(&config).unwrap(), id) {
            assert!((-0.181..=0.001).contains(&g), "{id}: {g}");
        }
    }
}

/// The AMG's homologated gearbox (its dealer's listing is linked at the module's **Gears**), the LC-GT3's the same on a final
/// for its limiter, and the garage's low-drag set as far over it as the config's is.
#[test]
fn the_amg_runs_its_homologated_gears_on_v4_only() {
    let listed = [3.0, 2.125, 1.667, 1.381, 1.208, 1.083];
    let on = |w: SimWorld, id: &str| {
        let json = fleet_config(if id == "bmw-m4-gt3" { "amg-gt3" } else { id })?;
        let mut w = w;
        w.register_car_config_json(70, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        Some((*w.cars()[0].vehicle.config).clone())
    };
    for (id, last) in [("amg-gt3", 3.1), ("bmw-m4-gt3", 3.1), ("lc-gt3", 3.1 * 8000.0 / 7450.0)] {
        assert_eq!(gear_ratios(id).map(|g| (g.ratios, g.final_drive, g.reverse)), Some((&listed[..], last, None)), "{id}");
        let (Some(c), Some(v3)) = (on(SimWorld::on_flat_ground(), id), on(SimWorld::on_flat_ground_v3(), id)) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        assert_eq!((c.gearbox.ratios.as_slice(), c.gearbox.final_drive), (listed.as_slice(), last), "{id}: the spawned car's");
        let (sets, was) = (c.gear_sets.as_ref().unwrap(), v3.gear_sets.as_ref().unwrap());
        assert_eq!((sets[0].ratios.as_slice(), sets[0].final_drive), (listed.as_slice(), last), "{id}: the garage's first set");
        for (gear, listed) in listed.iter().enumerate() {
            let over = |s: &[lc_sim::config::GearSet]| s[1].ratios[gear] * s[1].final_drive / (s[0].ratios[gear] * s[0].final_drive);
            assert!((over(sets) / over(was) - 1.0).abs() < 1e-12, "{id} gear {}: {listed}", gear + 1);
        }
        for (s, b) in sets.iter().zip(was) {
            assert!((s.reverse * s.final_drive / (b.reverse * b.final_drive) - 1.0).abs() < 1e-12, "{id}: reverse");
        }
        assert_eq!(v3.gearbox.ratios[1], if id == "lc-gt3" { 1.94 } else { 1.951 }, "{id}: V3 keeps the TS car's");
    }
    // The same road speed at each one's limiter
    let (a, l) = (gear_ratios("amg-gt3").unwrap(), gear_ratios("lc-gt3").unwrap());
    assert!((7450.0 / a.final_drive - 8000.0 / l.final_drive).abs() < 1e-9);
    assert_eq!(gear_ratios("bmw-m6-gt3"), None);
}

/// The 934 runs one of the manual sets on its homologation form (linked at the module's **Gears**), on the form's tallest
/// final drive, with the form's reverse.
#[test]
fn the_934_runs_a_homologated_gear_set_on_v4_only() {
    let listed = [1.6, 1.12, 0.929, 0.688];
    assert_eq!(gear_ratios("porsche-934-rsr").map(|g| (g.ratios, g.final_drive, g.reverse)), Some((&listed[..], 4.0, Some(2.4375))));
    let Some(json) = fleet_config("porsche-934-rsr") else {
        println!("SKIP  the 934's own config: the fleet is not exported here");
        return;
    };
    let on = |mut w: SimWorld, id: &str| {
        w.register_car_config_json(70, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.cars()[0].vehicle.config.gearbox.clone()
    };
    let g = on(SimWorld::on_flat_ground(), "porsche-934-rsr");
    assert_eq!((g.ratios.as_slice(), g.reverse, g.final_drive), (listed.as_slice(), 2.4375, 4.0));
    let v3 = on(SimWorld::on_flat_ground_v3(), "porsche-934-rsr");
    let unlisted = on(SimWorld::on_flat_ground_v3(), "unlisted");
    assert_eq!((v3.ratios, v3.reverse, v3.final_drive), (unlisted.ratios, unlisted.reverse, unlisted.final_drive));
}

#[test]
fn the_gt_cars_get_their_v4_brakes_power_and_weight_on_v4_only() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    // Brake torque (none: the config's, its data's)
    assert_eq!(base.brakes.max_torque_nm, 4850.0);
    for (id, nm) in [
        ("ferrari-488-gte", Some(5000.0)),
        ("porsche-911-rsr", Some(4630.0)),
        ("aston-vantage-gte", Some(4740.0)),
        ("bmw-m6-gt3", Some(4830.0)),
        ("amg-gt3", None),
        ("bmw-m4-gt3", None),
        ("lc-gt3", None),
    ] {
        assert_eq!(brake_torque_nm(id), nm, "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground(), id).0.brakes.max_torque_nm, nm.unwrap_or(4850.0), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.brakes.max_torque_nm, 4850.0, "{id}: V3 keeps the config the TS sim has");
    }
    // Any other car keeps its config
    let (unlisted, ffb) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    assert_eq!((unlisted.brakes.max_torque_nm, unlisted.tyre_compounds.clone(), ffb), (base.brakes.max_torque_nm, base.tyre_compounds, FFB_REFERENCE_NM));
    assert_eq!((grip_scale("ferrari-488"), brake_torque_nm("ferrari-488"), chassis_mass_kg("ferrari-488")), (None, None, None));
    assert_eq!(spawned_config(SimWorld::on_flat_ground(), "ferrari-488"), (unlisted.clone(), ffb));
    // The Oreca keeps its mass; its tyres, brakes and kit are its own tests
    assert_eq!(chassis_mass_kg("oreca-07"), None);
    // The Ferrari alone runs less power than its data's (its class's straight-line speed)
    assert_eq!([power_scale("ferrari-488-gte"), power_scale("porsche-911-rsr"), power_scale("aston-vantage-gte"), power_scale("bmw-m6-gt3")], [Some(0.92), None, None, None]);
    let (f, _) = spawned_config(SimWorld::on_flat_ground(), "ferrari-488-gte");
    assert_eq!(f.engine.power_curve, unlisted.engine.power_curve.iter().map(|p| [p[0], p[1] * 0.92]).collect::<Vec<_>>());
    // The Ferrari, the Vantage and the M6 at their real weights; the RSR's config already has it
    assert_eq!(
        [chassis_mass_kg("ferrari-488-gte"), chassis_mass_kg("aston-vantage-gte"), chassis_mass_kg("bmw-m6-gt3"), chassis_mass_kg("porsche-911-rsr")],
        [Some(1335.0), Some(1330.0), Some(1405.0), None]
    );
    // The LMDh has the lateral scale alone
    assert_eq!((grip_scale("lc-lmdh"), brake_torque_nm("lc-lmdh")), (Some(GripScale { lateral: 0.95, longitudinal: 1.0 }), None));
}

#[test]
fn the_lmdh_runs_less_drag_on_v4_only() {
    assert_eq!(drag_scale("lc-lmdh"), Some(0.88));
    for id in ["oreca-07", "ferrari-488-gte", "porsche-911-rsr", "aston-vantage-gte", "bmw-m6-gt3", "lc26", "unlisted"] {
        assert_eq!(drag_scale(id), None, "{id}");
    }
    // Registered on the AMG's envelope as `lc-lmdh`: the body's drag and every wing's drag table × 0.88, nothing else
    // in the aero moves (the lift, the cooling openings, the tow); the grip scale is its own test
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (lmdh, _) = spawned_config(SimWorld::on_flat_ground(), "lc-lmdh");
    let (a, b) = (&lmdh.aero, &plain.aero);
    assert!(b.drag > 0.0 && !b.wings.is_empty());
    assert_eq!(a.drag, b.drag * 0.88);
    assert_eq!(a.wings.len(), b.wings.len());
    for (w, bw) in a.wings.iter().zip(&b.wings) {
        let pts: Vec<[f64; 2]> = bw.lut_aoa_cd.iter().map(|p| [p[0], p[1] * 0.88]).collect();
        assert_eq!(w.lut_aoa_cd, pts, "{:?}", w.name);
        assert_eq!((&w.lut_aoa_cl, &w.lut_gh_cd_mult, w.area, w.angle_deg), (&bw.lut_aoa_cl, &bw.lut_gh_cd_mult, bw.area, bw.angle_deg), "{:?}", w.name);
    }
    assert_eq!((&a.cooling, a.tow_drag_mult, a.front_lift, a.rear_lift), (&b.cooling, b.tow_drag_mult, b.front_lift, b.rear_lift));
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "lc-lmdh").0.aero, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0.aero);
}

/// The MX-5 Cup's drag area is the road car's, from its maker's coast-down (linked at [`drag_scale`]'s arm): the body's drag
/// and every wing's drag table × 0.91, the lift as it was.
#[test]
fn the_mx5_cup_runs_its_road_cars_drag_on_v4_only() {
    assert_eq!(drag_scale("mx5-cup"), Some(0.91));
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (mx5, _) = spawned_config(SimWorld::on_flat_ground(), "mx5-cup");
    let (a, b) = (&mx5.aero, &plain.aero);
    assert_eq!(a.drag, b.drag * 0.91);
    for (w, bw) in a.wings.iter().zip(&b.wings) {
        let pts: Vec<[f64; 2]> = bw.lut_aoa_cd.iter().map(|p| [p[0], p[1] * 0.91]).collect();
        assert_eq!((&w.lut_aoa_cd, &w.lut_aoa_cl), (&pts, &bw.lut_aoa_cl), "{:?}", w.name);
    }
    assert_eq!((a.front_lift, a.rear_lift), (b.front_lift, b.rear_lift));
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "mx5-cup").0.aero, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0.aero);
}

#[test]
fn the_amg_and_the_cars_on_its_physics_run_more_drag_on_v4_only() {
    // The AMG under its own id and the BMW M4 GT3's, which drives on its physics: the body's drag and every wing's × 1.07, the
    // lift, the cooling openings and the tow the config's
    let plain = spawned_config(SimWorld::on_flat_ground(), "unlisted").0.aero;
    for id in ["amg-gt3", "bmw-m4-gt3"] {
        assert_eq!(drag_scale(id), Some(1.07), "{id}");
        let a = spawned_config(SimWorld::on_flat_ground(), id).0.aero;
        assert_eq!(a.drag, plain.drag * 1.07, "{id}");
        for (w, o) in a.wings.iter().zip(&plain.wings) {
            assert_eq!(w.lut_aoa_cd, o.lut_aoa_cd.iter().map(|p| [p[0], p[1] * 1.07]).collect::<Vec<_>>(), "{id} {:?}", w.name);
            assert_eq!((&w.lut_aoa_cl, w.area, w.angle_deg), (&o.lut_aoa_cl, o.area, o.angle_deg), "{id} {:?}", w.name);
        }
        assert_eq!((&a.cooling, a.tow_drag_mult, a.front_lift, a.rear_lift), (&plain.cooling, plain.tow_drag_mult, plain.front_lift, plain.rear_lift), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id).0.aero, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0.aero, "{id} on V3");
    }
}

#[test]
fn the_amg_runs_at_its_real_weight_on_v4_only() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let m = chassis_mass_kg("amg-gt3").unwrap();
    assert_eq!(m, AMG_MASS_KG);
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let ch = &w.cars()[0].vehicle.config.chassis;
    let k = m / base.chassis.total_mass_kg;
    assert_eq!(ch.total_mass_kg, m);
    assert_eq!([ch.inertia.pitch, ch.inertia.roll, ch.inertia.yaw], [base.chassis.inertia.pitch * k, base.chassis.inertia.roll * k, base.chassis.inertia.yaw * k], "the inertias scale with the mass");
    // The centre of gravity, the balance and the unsprung masses stay the config's
    assert_eq!((ch.cg_height, ch.front_weight_fraction, ch.unsprung_mass_front, ch.unsprung_mass_rear), (base.chassis.cg_height, base.chassis.front_weight_fraction, base.chassis.unsprung_mass_front, base.chassis.unsprung_mass_rear));
    // The fuel's mass goes on top, once
    let v = &w.cars()[0].vehicle;
    assert_eq!(v.total_mass_kg, m + v.fuel_mass_kg());
    // V3 keeps the TS sim's car
    let mut w = SimWorld::on_flat_ground_v3();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].vehicle.config.chassis, base.chassis);
}

#[test]
fn the_lc_gt3_runs_the_amgs_weight_brakes_and_drag_on_v4_only() {
    let id = "lc-gt3";
    assert_eq!([chassis_mass_kg(id), brake_torque_nm(id), drag_scale(id)], [chassis_mass_kg("amg-gt3"), brake_torque_nm("amg-gt3"), drag_scale("amg-gt3")]);
    assert_eq!((gt_tyre(id), grip_scale(id), power_scale(id), brake_front_share(id)), (gt_tyre("amg-gt3"), None, None, None));
    let plain = spawned_config(SimWorld::on_flat_ground(), "unlisted").0;
    let c = spawned_config(SimWorld::on_flat_ground(), id).0;
    let k = AMG_MASS_KG / plain.chassis.total_mass_kg;
    assert_eq!((c.chassis.total_mass_kg, c.brakes.max_torque_nm, c.aero.drag), (AMG_MASS_KG, 4850.0, plain.aero.drag * 1.07));
    let (i, p) = (&c.chassis.inertia, &plain.chassis.inertia);
    assert_eq!([i.pitch, i.roll, i.yaw], [p.pitch * k, p.roll * k, p.yaw * k], "the inertias scale with the mass");
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "V3 keeps the config the TS sim has");
}

/// Grid place 0's state digest after `carId` `id` (none: `None`) is registered on the AMG's envelope and driven for 2 s
/// (flat out, then braking into a turn), and its calibration readout.
fn driven(id: Option<&str>) -> (String, String) {
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let json = id.map_or_else(|| format!(r#"{{"config": {cfg}}}"#), |id| format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#));
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(70, &json).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 30.0).unwrap();
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for step in 0..1000 {
        inputs[0] = if step < 500 { VehicleInputs { throttle: 1.0, ..Default::default() } } else { VehicleInputs { brake: 0.6, steer: 0.1, ..Default::default() } };
        w.step_500hz(&inputs);
    }
    let readout: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.v4_coverage_json(0).unwrap()).unwrap();
    (w.state_sha256_hex(), readout["calibration"].to_string())
}

#[test]
fn a_car_on_another_cars_physics_gets_that_cars_values() {
    // The BMW M4 GT3 is drawn on the AMG GT3's physics. The game registers it as `amg-gt3` already; a registration under
    // the drawn car's id is known by the same physics model all the same
    assert_eq!(physics_model("bmw-m4-gt3"), "amg-gt3");
    assert_eq!(chassis_mass_kg("bmw-m4-gt3"), chassis_mass_kg("amg-gt3"));
    let amg = driven(Some("amg-gt3"));
    assert_eq!(driven(Some("bmw-m4-gt3")), amg, "the same physics model: the same digest and the same readout");
    assert!(amg.1.contains(r#""physicsModel":"amg-gt3""#) && amg.1.contains(r#""calibrated":true"#), "{}", amg.1);

    // A registration without an id runs its config as given, and the readout says so
    let bare = driven(None);
    assert_ne!(bare.0, amg.0, "the uncalibrated AMG is another car");
    assert!(bare.1.contains(r#""identified":false"#) && bare.1.contains(r#""calibrated":false"#) && bare.1.contains(r#""massKg":null"#), "{}", bare.1);
    // An id V4 has nothing for is identified, and nothing is applied
    let unlisted = driven(Some("a-mod"));
    assert_eq!(unlisted.0, bare.0);
    assert!(unlisted.1.contains(r#""identified":true"#) && unlisted.1.contains(r#""calibrated":false"#), "{}", unlisted.1);
}

/// Downforce over v² (N·s²/m²) and the state digest of `id` (registered on the AMG's envelope) spawned at 60 m/s in the
/// package `package_deg` (front, rear) and driven straight for half a second.
fn kit_run(model: lc_sim::PhysicsModel, id: &str, package_deg: [f64; 2]) -> (f64, String) {
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
    w.set_aero_json(0, &format!(r#"{{"packageDeg": [{}, {}]}}"#, package_deg[0], package_deg[1])).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 60.0).unwrap();
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs { throttle: 0.6, ..VehicleInputs::default() });
    for _ in 0..250 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    (v.aero_down_n / (v.speed_ms() * v.speed_ms()), w.state_sha256_hex())
}

#[test]
fn the_oreca_runs_its_sprint_kit_from_the_balanced_package_up_on_v4_only() {
    let kit = AeroKit { cl_a: 2.0, cd_a: 0.18, front_share: 0.3699 };
    assert_eq!((aero_kit("oreca-07"), brake_torque_nm("oreca-07")), (Some(kit), Some(5500.0)));
    for id in ["amg-gt3", "lc-lmdh", "ferrari-488-gte", "porsche-911-rsr", "aston-vantage-gte", "bmw-m6-gt3", "lc26", "unlisted"] {
        assert_eq!(aero_kit(id), None, "{id}");
    }
    // On the AMG's envelope as `oreca-07`: the config's wings and one more, a rear wing at 80° placed for its front share;
    // the brakes 5500 Nm; nothing else moves
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (oreca, _) = spawned_config(SimWorld::on_flat_ground(), "oreca-07");
    let (a, b) = (&oreca.aero, &plain.aero);
    assert_eq!((a.wings.len(), &a.wings[..b.wings.len()]), (b.wings.len() + 1, &b.wings[..]));
    let k = a.wings.last().unwrap();
    let ch = &oreca.chassis;
    let share = (k.position_z + ch.wheelbase * ch.front_weight_fraction) / ch.wheelbase;
    assert!((share - kit.front_share).abs() < 1e-12, "front share {share}");
    assert_eq!((k.name, k.area, k.angle_deg, k.drs.is_some()), (lc_sim::config::WingName::RearWing, 1.0, 80.0, false));
    assert_eq!((&k.lut_aoa_cl, &k.lut_aoa_cd), (&vec![[-2.0, 0.0], [70.0, 0.0], [80.0, 2.0], [101.0, 2.0]], &vec![[-2.0, 0.0], [70.0, 0.0], [80.0, 0.18], [101.0, 0.18]]));
    assert_eq!((a.drag, &a.cooling, a.tow_drag_mult), (b.drag, &b.cooling, b.tow_drag_mult));
    assert_eq!(oreca.brakes.max_torque_nm, 5500.0);
    // Its tyres are their own test (`the_orecas_tyre_holds_its_grip_past_4_kn_on_v4_only`)
    assert_eq!(oreca.chassis.total_mass_kg, plain.chassis.total_mass_kg);
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "oreca-07"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));

    // The package: off on `low` (the rear 20° down), so a car spawned there runs the config's aero; on from `balanced`
    // up. Since the Oreca's own tyre load curve (16-17 Dec), the run in `low` is no longer the config's car bit for
    // bit (its tyres and its static toe differ), so its downforce is compared, to their share of the ride height
    let v4 = lc_sim::PhysicsModel::V4;
    let (low, bal, high) = ([0.0, -20.0], [0.0, 0.0], [0.0, 20.0]);
    let (with, without) = (kit_run(v4, "oreca-07", low).0, kit_run(v4, "unlisted", low).0);
    println!("low: downforce / v² {without:.6} → {with:.6} N·s²/m²");
    assert!((with / without - 1.0).abs() < 5e-4, "spawned in low: the config's aero ({without} → {with})");
    for (name, p) in [("balanced", bal), ("high", high)] {
        let (with, without) = (kit_run(v4, "oreca-07", p).0, kit_run(v4, "unlisted", p).0);
        let added = 2.0 * (with - without) / 1.2;
        println!("{name}: downforce / v² {without:.3} → {with:.3} N·s²/m², the kit's ClA at ρ 1.2 ≈ {added:.2} m²");
        assert!(added > 1.6 && added < 2.4, "{name}: the kit adds about its 2.0 m² ({added:.2})");
    }
}

#[test]
fn the_f1_2007_runs_its_2007_weight_kit_and_brakes_on_v4_only() {
    let kit = AeroKit { cl_a: 1.5, cd_a: 0.12, front_share: 0.42 };
    assert_eq!((aero_kit("f1-2007"), brake_torque_nm("f1-2007"), chassis_mass_kg("f1-2007")), (Some(kit), Some(5000.0), Some(605.0)));
    assert_eq!((grip_scale("f1-2007"), tyre_load_curve("f1-2007"), drag_scale("f1-2007"), ts_parity("f1-2007")), (None, None, None, false));
    // On the AMG's envelope as `f1-2007`: the config's wings and the kit placed for its front share, 605 kg with the
    // inertias scaled, 5000 Nm; the tyres the config's
    let (plain, plain_ffb) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (f1, ffb) = spawned_config(SimWorld::on_flat_ground(), "f1-2007");
    let (a, b) = (&f1.aero, &plain.aero);
    assert_eq!((a.wings.len(), &a.wings[..b.wings.len()]), (b.wings.len() + 1, &b.wings[..]));
    let k = a.wings.last().unwrap();
    let ch = &f1.chassis;
    let share = (k.position_z + ch.wheelbase * ch.front_weight_fraction) / ch.wheelbase;
    assert!((share - kit.front_share).abs() < 1e-12, "front share {share}");
    assert_eq!((&k.lut_aoa_cl, &k.lut_aoa_cd), (&vec![[-2.0, 0.0], [70.0, 0.0], [80.0, 1.5], [101.0, 1.5]], &vec![[-2.0, 0.0], [70.0, 0.0], [80.0, 0.12], [101.0, 0.12]]));
    assert_eq!((f1.chassis.total_mass_kg, f1.brakes.max_torque_nm, ffb), (605.0, 5000.0, plain_ffb));
    let m = 605.0 / plain.chassis.total_mass_kg;
    assert_eq!([f1.chassis.inertia.pitch, f1.chassis.inertia.roll, f1.chassis.inertia.yaw], [plain.chassis.inertia.pitch * m, plain.chassis.inertia.roll * m, plain.chassis.inertia.yaw * m]);
    assert_eq!(f1.tyre_compounds, plain.tyre_compounds);
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "f1-2007"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_liana_runs_its_published_power_weight_drag_and_shift_on_v4_only() {
    assert_eq!((crank_torque_data("liana"), power_scale("liana"), upshift_rpm("liana"), chassis_mass_kg("liana"), drag_scale("liana")), (true, None, Some(6200.0), Some(1130.0), Some(1.09)));
    assert_eq!((grip_scale("liana"), brake_torque_nm("liana"), aero_kit("liana"), ts_parity("liana")), (None, None, None, false));
    for id in ["amg-gt3", "lc-lmdh", "f1-2007", "vw-scirocco-gtx", "lc26", "unlisted"] {
        assert_eq!((power_scale(id), upshift_rpm(id)), (None, None), "{id}");
    }
    // On the AMG's envelope as `liana`: every power point × the driveline's efficiency, the upshift 6200, the body's
    // and the wings' drag ×1.09, 1130 kg; the tyres and brakes the config's
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (l, _) = spawned_config(SimWorld::on_flat_ground(), "liana");
    let k = plain.gearbox.efficiency;
    let scaled: Vec<[f64; 2]> = plain.engine.power_curve.iter().map(|p| [p[0], p[1] * k]).collect();
    assert_eq!(l.engine.power_curve, scaled);
    assert_eq!(l.engine.output_power_cap.as_ref().map(|c| c.curve.clone()), plain.engine.output_power_cap.as_ref().map(|c| c.curve.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>()));
    assert_eq!((l.gearbox.gears.upshift_rpm, l.chassis.total_mass_kg, l.aero.drag), (6200.0, 1130.0, plain.aero.drag * 1.09));
    for (w, p) in l.aero.wings.iter().zip(&plain.aero.wings) {
        assert_eq!(w.lut_aoa_cd, p.lut_aoa_cd.iter().map(|q| [q[0], q[1] * 1.09]).collect::<Vec<_>>());
    }
    assert_eq!((&l.tyre_compounds, l.brakes.max_torque_nm), (&plain.tyre_compounds, plain.brakes.max_torque_nm));
    // The readout
    let j = AppliedCalibration::of(Some("liana"), lc_sim::PhysicsModel::V4).to_json().to_string();
    assert!(j.contains(r#""crankTorqueData":true"#) && j.contains(r#""powerScale":null"#) && j.contains(r#""upshiftRpm":6200.0"#) && j.contains(r#""calibrated":true"#), "{j}");
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "liana"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_scirocco_runs_its_makers_power_tyres_weight_and_drag_on_v4_only() {
    let s = "vw-scirocco-gtx";
    let tyre = TyreSize::marked(185.0, 60.0, 14.0);
    assert_eq!((crank_torque_data(s), tyre_size(s), chassis_mass_kg(s), drag_scale(s)), (true, Some([tyre; 2]), Some(963.0), Some(2.02)));
    assert_eq!((power_scale(s), upshift_rpm(s), grip_scale(s), brake_torque_nm(s), ts_parity(s)), (None, None, None, None, false));
    // 185/60 R14: 0.111 m of sidewall over a 0.1778 m rim radius
    assert!((tyre.radius - 0.2888).abs() < 1e-12 && (tyre.rim_radius - 0.1778).abs() < 1e-12 && (tyre.width - 0.185).abs() < 1e-12);
    assert_eq!(tyre_size("liana"), None);
    for id in ["amg-gt3", "lc26", "unlisted"] {
        assert_eq!((crank_torque_data(id), tyre_size(id)), (false, None), "{id}");
    }
    // On the AMG's envelope: every power point × the driveline's efficiency, every compound on the maker's size
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), s);
    let k = plain.gearbox.efficiency;
    assert!(k > 0.8 && k < 1.0, "{k}");
    assert_eq!(c.engine.power_curve, plain.engine.power_curve.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>());
    assert_eq!(c.engine.output_power_cap.as_ref().map(|c| c.curve.clone()), plain.engine.output_power_cap.as_ref().map(|c| c.curve.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>()));
    for data in c.tyre_compounds.values() {
        for g in [&data.front, &data.rear] {
            assert_eq!((g.width, g.radius, g.rim_radius), (tyre.width, tyre.radius, tyre.rim_radius));
        }
    }
    assert_eq!((c.chassis.total_mass_kg, c.aero.drag, c.brakes.max_torque_nm), (963.0, plain.aero.drag * 2.02, plain.brakes.max_torque_nm));
    let j = AppliedCalibration::of(Some(s), lc_sim::PhysicsModel::V4).to_json().to_string();
    assert!(j.contains(r#""crankTorqueData":true"#) && j.contains(r#""tyreSize""#) && j.contains(r#""calibrated":true"#), "{j}");
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), s), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_published_power_cars_run_it_on_v4_only() {
    assert_eq!(rotating_inertia("ka100"), Some(RotatingInertia { wheel_front: 0.019, wheel_rear: 0.042, engine: Some(0.003) }));
    assert_eq!(tyre_mass_kg("ka100"), Some([1.23, 2.04]));
    for id in ["bmw-m1-procar", "amg-gt3", "lc26", "unlisted"] {
        assert_eq!((rotating_inertia(id), tyre_mass_kg(id)), (None, None), "{id}");
    }
    let j = AppliedCalibration::of(Some("ka100"), lc_sim::PhysicsModel::V4).to_json().to_string();
    assert!(j.contains(r#""rotatingInertia":{"engine":0.003,"wheelFront":0.019,"wheelRear":0.042}"#) && j.contains(r#""powerScale":1.096"#), "{j}");
    assert!(j.contains(r#""tyreMassKg":[1.23,2.04]"#), "{j}");
    // Car, scale on the curve (to the maker's published peak)
    const CARS: &[(&str, f64)] = &[("bmw-m1-procar", 1.046), ("ligier-jsp4", 1.045), ("ka100", 1.096), ("chaparral-2d", 1.108)];
    for &(id, k) in CARS {
        assert_eq!((power_scale(id), crank_torque_data(id), ts_parity(id)), (Some(k), false, false), "{id}");
        let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
        let (c, _) = spawned_config(SimWorld::on_flat_ground(), id);
        assert_eq!(c.engine.power_curve, plain.engine.power_curve.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>(), "{id}");
        // The kart's on its tyres' real size ([`tyre_size`]), the others' on the config's
        let mut tyres = plain.tyre_compounds.clone();
        if let Some(sizes) = tyre_size(id) {
            for data in tyres.values_mut() {
                for (g, t) in [&mut data.front, &mut data.rear].into_iter().zip(sizes) {
                    (g.width, g.radius, g.rim_radius) = (t.width, t.radius, t.rim_radius);
                }
            }
        }
        // The Ligier's tyres relax over its own length ([`relaxation_length_y`], checked on its own)
        if relaxation_length_y(id).is_some() {
            for (c, t) in c.tyre_compounds.values().zip(tyres.values_mut()) {
                (t.model_data.relaxation_length_y, t.rear_override) = (c.model_data.relaxation_length_y, c.rear_override.clone());
            }
        }
        assert_eq!((c.chassis.total_mass_kg, c.aero.drag, &c.tyre_compounds), (plain.chassis.total_mass_kg, plain.aero.drag, &tyres), "{id}");
        // The kart's wheels and engine, the others' the config's
        let r = rotating_inertia(id).map_or((plain.chassis.wheel_inertia_front, plain.chassis.wheel_inertia_rear, plain.engine.inertia), |r| (r.wheel_front, r.wheel_rear, r.engine.unwrap_or(plain.engine.inertia)));
        assert_eq!((c.chassis.wheel_inertia_front, c.chassis.wheel_inertia_rear, c.engine.inertia), r, "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id}");
    }
    // The Oreca at the class's 400 kW, on its own fit's other parts
    assert_eq!((power_scale("oreca-07"), crank_torque_data("oreca-07"), ts_parity("oreca-07")), (Some(0.959), false, false));
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "oreca-07");
    assert_eq!(c.engine.power_curve, plain.engine.power_curve.iter().map(|p| [p[0], p[1] * 0.959]).collect::<Vec<_>>());
    assert_eq!(c.chassis.total_mass_kg, plain.chassis.total_mass_kg);
}

/// The peak friction of a tyre curve at `fz` (N), read as the curve is: linear between points, the end's past it.
fn curve_at(c: &[[f64; 2]], fz: f64) -> f64 {
    let i = c.iter().position(|p| p[0] >= fz).unwrap_or(c.len());
    if i == 0 {
        c[0][1]
    } else if i == c.len() {
        c[i - 1][1]
    } else {
        c[i - 1][1] + (c[i][1] - c[i - 1][1]) * (fz - c[i - 1][0]) / (c[i][0] - c[i - 1][0])
    }
}

#[test]
fn the_orecas_tyre_holds_its_grip_past_4_kn_on_v4_only() {
    let curve = LoadCurve { knee_n: 4000.0, exponent: -0.07 };
    assert_eq!((tyre_load_curve("oreca-07"), grip_scale("oreca-07")), (Some(curve), None));
    for id in ["amg-gt3", "lc-lmdh", "ferrari-488-gte", "porsche-911-rsr", "aston-vantage-gte", "bmw-m6-gt3", "lc26", "unlisted"] {
        assert_eq!(tyre_load_curve(id), None, "{id}");
    }
    // On the AMG's envelope as `oreca-07`: every dry compound's curves, front and rear, are the config's to the knee
    // and its power law past it (no grip scale since its 400 kW); the wets keep theirs
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let (oreca, ffb) = spawned_config(SimWorld::on_flat_ground(), "oreca-07");
    assert_eq!(ffb, FFB_REFERENCE_NM);
    let mut reshaped = 0;
    for (compound, t) in &oreca.tyre_compounds {
        let b = &base.tyre_compounds[compound];
        let wet = matches!(compound, PhysicsTyreCompound::Gt3Intermediate | PhysicsTyreCompound::Gt3Wet);
        let mut pairs = vec![(&t.model_data.dy_curve, &b.model_data.dy_curve, 1.0), (&t.model_data.dx_curve, &b.model_data.dx_curve, 1.0)];
        if let (Some(r), Some(br)) = (t.rear_override.as_ref().and_then(|r| r.model_data.as_ref()), b.rear_override.as_ref().and_then(|r| r.model_data.as_ref())) {
            pairs.push((&r.dy_curve, &br.dy_curve, 1.0));
            pairs.push((&r.dx_curve, &br.dx_curve, 1.0));
        }
        for (got, cfg, k) in pairs {
            let (Some(got), Some(cfg)) = (got, cfg) else {
                assert_eq!(got.is_some(), cfg.is_some(), "{compound:?}");
                continue;
            };
            if wet {
                assert_eq!(got, cfg, "{compound:?}: a wet keeps its curve");
                continue;
            }
            let knee = curve_at(cfg, curve.knee_n) * k;
            for (g, c) in got.iter().zip(cfg) {
                assert_eq!(g[0], c[0]);
                let want = if c[0] > curve.knee_n { knee * lc_math::det64::powf(c[0] / curve.knee_n, curve.exponent) } else { c[1] * k };
                assert!((g[1] - want).abs() < 1e-12, "{compound:?} at {} N: {} against {want}", c[0], g[1]);
            }
            reshaped += 1;
        }
    }
    assert!(reshaped >= 4, "{reshaped} curves");
    // V3 keeps the config the TS sim has
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "oreca-07"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

/// The cars checked on V4 against the TS model with nothing needed (the module's **TS parity, no factor**).
const TS_PARITY: [&str; 2] = [
    "mtr-496r",
    "audi-r8-hit",
];

#[test]
fn the_ts_parity_cars_get_no_factor_and_say_so() {
    let (plain, plain_ffb) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    for id in TS_PARITY {
        assert!(ts_parity(id), "{id}");
        // No value of any kind
        assert_eq!(
            (grip_scale(id), brake_torque_nm(id), chassis_mass_kg(id), drag_scale(id), aero_kit(id), cure_laws(id).len()),
            (None, None, None, None, None, 0),
            "{id}"
        );
        let applied = AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4);
        // ... but the differential's share, where the config's figure is the full difference between its half-shafts,
        // what the car's rules ban and its class's dirty air
        let the_rest = AppliedCalibration { diff_share: None, inerters_banned: false, dirty_air: None, ..applied.clone() };
        assert!(!the_rest.any() && applied.ts_parity, "{id}");
        let json = applied.to_json();
        assert_eq!((json["calibrated"].as_bool(), json["tsParity"].as_bool()), (Some(diff_share(id).is_some() || inerters_banned(id) || dirty_air(id).is_some()), Some(true)), "{id}");
        // Spawned on V4 it runs the config as given, as a car not listed
        assert_eq!(spawned_config(SimWorld::on_flat_ground(), id), (plain.clone(), plain_ffb), "{id}");
        // On V3 the readout names the car and nothing else
        assert!(!AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V3).ts_parity, "{id} on V3");
    }
    // The held cars, the calibrated ones and a car not looked at are not on it
    for id in ["zonda-c12r", "chaparral-2d-67", "amg-gt3", "bmw-m4-gt3", "lc-gt3", "lc-lmdh", "oreca-07", "lc25", "lc26", "ferrari-488-gte", "porsche-911-rsr", "aston-vantage-gte", "bmw-m6-gt3", "f12026-car", "nissan-gtr-gt1", "unlisted"] {
        assert!(!ts_parity(id), "{id}");
    }
    // The readout of a car registered under one of them
    let readout = driven(Some("mtr-496r")).1;
    assert!(readout.contains(r#""calibrated":true"#) && readout.contains(r#""tsParity":true"#), "{readout}");
}

#[test]
fn every_car_runs_its_tyres_construction_on_v4() {
    use TyreConstruction::{BiasSlick, F1Slick, RadialSlick, Treaded};
    let fleet: [(&str, TyreConstruction); 35] = [
        ("amg-gt3", RadialSlick), ("aston-vantage-gte", RadialSlick), ("audi-r8-hit", RadialSlick), ("bmw-m1-procar", BiasSlick),
        ("bmw-m6-gt3", RadialSlick), ("cat04", RadialSlick), ("chaparral-2d", BiasSlick), ("chaparral-2d-67", BiasSlick),
        ("copa-montana", RadialSlick), ("f1-2007", F1Slick), ("f12026-car", F1Slick), ("ferrari-488-gte", RadialSlick),
        ("ka100", BiasSlick), ("lc-gt3", RadialSlick), ("lc-lmdh", RadialSlick), ("lc25", F1Slick), ("lc26", F1Slick),
        ("liana", Treaded), ("ligier-jsp4", RadialSlick), ("mtr-496r", RadialSlick), ("mx5-gt4", RadialSlick),
        ("nissan-gtr-gt1", RadialSlick), ("nissan-r32-jtcc", RadialSlick), ("nissan-r33-jgtc", RadialSlick), ("oreca-07", RadialSlick),
        ("porsche-911-rsr", RadialSlick), ("porsche-934-rsr", BiasSlick), ("vanwall-680", RadialSlick), ("vw-scirocco-gtx", Treaded),
        ("zonda-c12r", RadialSlick), ("mx5-cup", RadialSlick), ("mclaren-mp4-13", F1Slick), ("fr35-2014", RadialSlick),
        ("euronascar", RadialSlick), ("legends-car", Treaded),
    ];
    for (id, kind) in fleet {
        assert_eq!(tyre_construction(id), kind, "{id}");
    }
    assert_eq!((tyre_construction("unlisted"), tyre_construction("bmw-m4-gt3")), (RadialSlick, RadialSlick));
    assert_eq!([RadialSlick, F1Slick, BiasSlick, Treaded].map(TyreConstruction::areal_density_kg_m2), [10.0, 8.5, 9.0, 11.5]);
    // Carried onto the car on V4 (a registered car by its id), as the readout's own value, which applies nothing
    for (id, kind) in [("liana", Treaded), ("unlisted", RadialSlick)] {
        let mut w = SimWorld::on_flat_ground();
        let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
        w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        assert_eq!(w.cars()[0].vehicle.v4_tyre_construction, kind, "{id}");
    }
    let j = AppliedCalibration::of(Some("unlisted"), lc_sim::PhysicsModel::V4).to_json().to_string();
    assert!(j.contains(r#""tyreConstruction":"radialSlick""#) && j.contains(r#""calibrated":false"#), "{j}");
    let j = AppliedCalibration::of(Some("liana"), lc_sim::PhysicsModel::V3).to_json().to_string();
    assert!(j.contains(r#""tyreConstruction":null"#), "{j}");
}

#[test]
fn the_r33_and_the_copa_brake_to_their_tyre_limit_on_v4_only() {
    for (id, nm, share) in [("nissan-r33-jgtc", 6882.0, None), ("copa-montana", 4240.0, Some(0.635))] {
        assert_eq!((brake_torque_nm(id), brake_front_share(id), ts_parity(id)), (Some(nm), share, false), "{id}");
        let (c, _) = spawned_config(SimWorld::on_flat_ground(), id);
        let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
        assert_eq!((c.brakes.max_torque_nm, c.brakes.front_bias), (nm, share.unwrap_or(plain.brakes.front_bias)), "{id}");
        let j = lc_ai::v4_calibration::AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json();
        assert_eq!((j["brakeTorqueNm"].as_f64(), j["brakeFrontShare"].as_f64()), (Some(nm), share), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id}");
    }
}

#[test]
fn the_f12026_locks_its_fronts_first_on_v4_only() {
    // Its bias alone: the brakes' torque stays the config's
    assert_eq!((brake_front_share("f12026-car"), brake_torque_nm("f12026-car")), (Some(0.565), None));
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), "f12026-car");
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    assert_eq!((v4.brakes.front_bias, v4.brakes.max_torque_nm), (0.565, plain.brakes.max_torque_nm));
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "f12026-car"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

/// The 2026 car's wheels at the inertia of the parts the 2026 rules size, in place of its data's 1.802 / 2.063; its
/// engine's stays the data's.
#[test]
fn the_f12026_turns_the_wheels_its_rules_size_on_v4_only() {
    let id = "f12026-car";
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), id);
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    assert_eq!((v4.chassis.wheel_inertia_front, v4.chassis.wheel_inertia_rear, v4.engine.inertia), (1.38, 1.63, plain.engine.inertia));
    let j = AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json().to_string();
    assert!(j.contains(r#""rotatingInertia":{"engine":null,"wheelFront":1.38,"wheelRear":1.63}"#), "{j}");
    assert_eq!(rotating_inertia("lc26"), None);
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_ligier_brakes_sized_to_its_tyre_limit_on_v4_only() {
    // Each axle's brakes reach its grip to the top speed, at the config's 0.57 front share
    assert_eq!(brake_torque_nm("ligier-jsp4"), Some(4726.0));
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "ligier-jsp4");
    assert_eq!(c.brakes.max_torque_nm, 4726.0);
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "ligier-jsp4"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

/// A car's own config from the exported fleet, as [`gtr_config`].
fn fleet_config(id: &str) -> Option<String> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/lc-sim-oracle"), Into::into);
    let file = dir.join("fleet").join(format!("{id}.json"));
    let json = std::fs::read_to_string(&file).ok();
    assert!(json.is_some() || std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", file.display());
    json
}

/// When each axle first locks (slip past −0.3; s) as the pedal goes down over `ramp` seconds from `kmh` with no aid, on `config`.
fn locks_at(id: &str, config: &str, kmh: f64, ramp: f64) -> [Option<f64>; 2] {
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(70, &format!(r#"{{"config": {config}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..150 {
        w.step_500hz(&inputs);
    }
    let mut at = [None; 2];
    for k in 0..1500 {
        inputs[0].brake = (f64::from(k) / (500.0 * ramp)).min(1.0);
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        for (axle, first) in at.iter_mut().enumerate() {
            if first.is_none() && v.wheels[2 * axle].slip_ratio.min(v.wheels[2 * axle + 1].slip_ratio) < -0.3 {
                *first = Some(f64::from(k) / 500.0);
            }
        }
        if at.iter().all(Option::is_some) || v.velocity.dot(v.ez) < 8.0 {
            break;
        }
    }
    at
}

/// The speed (km/h) and the axle a car first locks at in a stop from 200 km/h, the full pedal down in 0.2 s and no aid, on
/// `config`; `None`: never.
fn first_lock(id: &str, config: &str) -> Option<(f64, &'static str)> {
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(70, &format!(r#"{{"config": {config}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 200.0 / 3.6).unwrap();
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for k in 0..4000 {
        inputs[0].brake = ((f64::from(k) - 150.0) / 100.0).clamp(0.0, 1.0);
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        let slip = |axle: usize| v.wheels[2 * axle].slip_ratio.min(v.wheels[2 * axle + 1].slip_ratio);
        if slip(0).min(slip(1)) < -0.3 {
            return Some((v.speed_ms() * 3.6, if slip(0) < slip(1) { "front" } else { "rear" }));
        }
        if v.speed_ms() < 8.0 {
            break;
        }
    }
    None
}

/// The GTEs, which have no ABS, and the M6 with its off: a stop from high speed locks nothing until about 100 km/h, and does
/// there. On their data's 3900, 3800, 3750 and 4046 Nm no stop locked anything.
#[test]
fn the_gtes_and_the_m6_can_lock_a_wheel_at_the_end_of_a_stop() {
    for id in ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "bmw-m6-gt3"] {
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        let got = first_lock(id, &config);
        println!("{id}: first lock {got:?}");
        let (kmh, first) = got.unwrap_or_else(|| panic!("{id} never locks a wheel"));
        assert!((95.0..=110.0).contains(&kmh) && first == "front", "{id}: its {first}s at {kmh:.0} km/h");
    }
}

/// A GTE has no ABS: its fronts lock first in a straight stop, however fast the pedal goes down. The Vantage does on its
/// config's own 66 %.
#[test]
fn the_gtes_lock_their_fronts_first_on_v4_only() {
    let v3 = spawned_config(SimWorld::on_flat_ground_v3(), "unlisted");
    for (id, own) in [("porsche-911-rsr", Some(0.69)), ("ferrari-488-gte", Some(0.65)), ("aston-vantage-gte", None)] {
        assert_eq!(brake_front_share(id), own, "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground(), id).0.brakes.front_bias, own.unwrap_or(v3.0.brakes.front_bias), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), v3, "{id} on V3");
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        for kmh in (100..=280).step_by(30).map(f64::from) {
            for ramp in [0.1, 0.2, 1.0] {
                let [front, rear] = locks_at(id, &config, kmh, ramp);
                println!("{id} from {kmh} km/h, pedal down in {ramp} s: fronts {front:?} s, rears {rear:?} s");
                let front = front.unwrap_or_else(|| panic!("{id} never locks its fronts from {kmh} km/h, pedal down in {ramp} s"));
                assert!(rear.is_none_or(|r| r >= front), "{id} locks its rears first from {kmh} km/h, pedal down in {ramp} s: {front} and {rear:?} s");
            }
        }
    }
}

#[test]
fn the_december_cars_brake_to_their_tyre_limit_fronts_first_on_v4_only() {
    for (id, nm, share, top) in [
        ("mx5-cup", 2570.0, Some(0.73), 220),
        ("mclaren-mp4-13", 4430.0, Some(0.565), 310),
        ("fr35-2014", 4430.0, Some(0.57), 280),
        ("euronascar", 3680.0, Some(0.705), 240),
        ("legends-car", 1205.0, Some(0.655), 190),
    ] {
        assert_eq!((brake_torque_nm(id), brake_front_share(id), ts_parity(id)), (Some(nm), share, false), "{id}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id} on V3");
        let Some(config) = fleet_config(id) else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        for kmh in (100..=top).step_by(30).map(f64::from) {
            let [front, rear] = locks_at(id, &config, kmh, 1.0);
            println!("{id} from {kmh} km/h: fronts {front:?} s, rears {rear:?} s");
            let front = front.unwrap_or_else(|| panic!("{id} never locks its fronts from {kmh} km/h"));
            assert!(rear.is_none_or(|r| r >= front), "{id} locks its rears first from {kmh} km/h: {front} and {rear:?} s");
        }
    }
}

#[test]
fn the_december_cars_run_their_makers_power_on_v4_only() {
    for (id, k, crank) in [("mx5-cup", None, true), ("mclaren-mp4-13", Some(1.046), false), ("fr35-2014", Some(0.976), false), ("euronascar", Some(1.064), false), ("legends-car", Some(0.937), false)] {
        assert_eq!((power_scale(id), crank_torque_data(id)), (k, crank), "{id}");
    }
    let tyre = TyreSize { width: 0.33, radius: 0.35, rim_radius: 0.1905 };
    assert_eq!((tyre_size("euronascar"), tyre_size("legends-car")), (Some([tyre; 2]), None));
    assert_eq!((chassis_mass_kg("legends-car"), chassis_mass_kg("euronascar")), (Some(558.0), None));
    assert_eq!((drag_scale("legends-car"), drag_scale("euronascar")), (Some(0.90), None));
    assert_eq!(dirty_air("mclaren-mp4-13"), dirty_air("f1-2007"));
}

#[test]
fn the_r32_runs_its_makers_split_power_and_its_group_a_tyres_on_v4_only() {
    let id = "nissan-r32-jtcc";
    let tyre = TyreSize { width: 0.265, radius: 0.350, rim_radius: 0.2286 };
    assert_eq!((power_scale(id), tyre_size(id), ts_parity(id), chassis_mass_kg(id)), (Some(1.048), Some([tyre; 2]), false, None));
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), id);
    assert_eq!(c.engine.power_curve, plain.engine.power_curve.iter().map(|p| [p[0], p[1] * 1.048]).collect::<Vec<_>>());
    for data in c.tyre_compounds.values() {
        for g in [&data.front, &data.rear] {
            assert_eq!((g.width, g.radius, g.rim_radius), (0.265, 0.350, 0.2286));
        }
    }
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_cat04_weighs_and_rolls_as_the_2011_car_on_v4_only() {
    let tyre = TyreSize::marked(205.0, 55.0, 13.0);
    assert_eq!((chassis_mass_kg("cat04"), tyre_size("cat04"), ts_parity("cat04")), (Some(304.0), Some([tyre; 2]), false));
    // 205/55 R13: 0.11275 m of sidewall over a 0.1651 m rim radius
    assert!((tyre.radius - 0.27785).abs() < 1e-12 && (tyre.rim_radius - 0.1651).abs() < 1e-12 && (tyre.width - 0.205).abs() < 1e-12);
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "cat04");
    assert_eq!(c.chassis.total_mass_kg, 304.0);
    for data in c.tyre_compounds.values() {
        assert_eq!((data.front.radius, data.rear.radius), (tyre.radius, tyre.radius));
    }
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "cat04"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_oreca_and_the_kart_roll_on_their_real_tyre_sizes_on_v4_only() {
    // The Oreca's 30/68-18 front and 31/71-18 rear on 18" rims; the kart's Kenda K404 10x4.50-5 and 11x7.10-5, 267 and
    // 290 mm across on 5" rims, at the data's tread widths; the MX-5 Cup's 20/61-17 and the 934's 16" rims
    const CARS: &[(&str, [TyreSize; 2])] = &[
        ("porsche-934-rsr", [TyreSize { width: 0.275, radius: 0.299, rim_radius: 0.2032 }, TyreSize { width: 0.38, radius: 0.31, rim_radius: 0.2032 }]),
        ("mx5-cup", [TyreSize { width: 0.215, radius: 0.305, rim_radius: 0.2159 }; 2]),
        ("oreca-07", [TyreSize { width: 0.30, radius: 0.340, rim_radius: 0.2286 }, TyreSize { width: 0.31, radius: 0.355, rim_radius: 0.2286 }]),
        ("ka100", [TyreSize { width: 0.13, radius: 0.1335, rim_radius: 0.0635 }, TyreSize { width: 0.20, radius: 0.145, rim_radius: 0.0635 }]),
    ];
    for &(id, sizes) in CARS {
        assert_eq!(tyre_size(id), Some(sizes), "{id}");
        let (c, _) = spawned_config(SimWorld::on_flat_ground(), id);
        for data in c.tyre_compounds.values() {
            for (g, t) in [&data.front, &data.rear].into_iter().zip(sizes) {
                assert_eq!((g.width, g.radius, g.rim_radius), (t.width, t.radius, t.rim_radius), "{id}");
            }
        }
        let j = AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json().to_string();
        assert!(j.contains(r#""tyreSize""#), "{id}: {j}");
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id}");
    }
}

#[test]
fn the_934_weighs_its_group_4_minimum_with_a_driver_on_v4_only() {
    assert_eq!((chassis_mass_kg("porsche-934-rsr"), ts_parity("porsche-934-rsr")), (Some(1195.0), false));
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "porsche-934-rsr");
    let m = 1195.0 / plain.chassis.total_mass_kg;
    assert_eq!(c.chassis.total_mass_kg, 1195.0);
    assert_eq!([c.chassis.inertia.pitch, c.chassis.inertia.roll, c.chassis.inertia.yaw], [plain.chassis.inertia.pitch * m, plain.chassis.inertia.roll * m, plain.chassis.inertia.yaw * m]);
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "porsche-934-rsr"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_mx5_cup_weighs_its_series_minimum_with_a_driver_on_v4_only() {
    let kg = 2475.0 * 0.453_592_37;
    assert_eq!(chassis_mass_kg("mx5-cup"), Some(kg));
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "mx5-cup");
    assert_eq!(c.chassis.total_mass_kg, kg);
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "mx5-cup"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_934s_engine_makes_its_published_torque_and_power_on_v4_only() {
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "porsche-934-rsr");
    let at = |curve: &[[f64; 2]], rpm: f64| {
        let i = curve.partition_point(|p| p[0] < rpm);
        let ([x0, y0], [x1, y1]) = (curve[i.max(1) - 1], curve[i.min(curve.len() - 1)]);
        if x1 == x0 { y0 } else { y0 + (y1 - y0) * (rpm - x0) / (x1 - x0) }
    };
    // Anchored on the AMG's curve here (the car's own is not in the tree): 588 Nm at 5400 and 357 kW at 7000
    let nm = at(&c.engine.power_curve, 5400.0) * 30_000.0 / (5400.0 * core::f64::consts::PI);
    assert!((nm - 588.0).abs() < 1e-9, "{nm}");
    assert!((at(&c.engine.power_curve, 7000.0) - 357.0).abs() < 1e-9);
    // Between and past them, the factor is straight between the two and held
    let k = |rpm: f64| at(&c.engine.power_curve, rpm) / at(&plain.engine.power_curve, rpm);
    for p in &plain.engine.power_curve {
        let want = if p[0] <= 5400.0 { k(5400.0) } else if p[0] >= 7000.0 { k(7000.0) } else { k(5400.0) + (k(7000.0) - k(5400.0)) * (p[0] - 5400.0) / 1600.0 };
        if p[1] > 0.0 {
            assert!((k(p[0]) - want).abs() < 1e-9, "at {} rpm ×{}, not ×{want}", p[0], k(p[0]));
        }
    }
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "porsche-934-rsr"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn the_934_runs_its_published_track_on_v4_only() {
    let (c, _) = spawned_config(SimWorld::on_flat_ground(), "porsche-934-rsr");
    assert_eq!((c.chassis.track_width_front, c.chassis.track_width_rear), (1.481, 1.506));
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "porsche-934-rsr"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"));
}

#[test]
fn a_cars_tyre_radii_are_the_ones_its_physics_runs() {
    let s = "vw-scirocco-gtx";
    let r = TyreSize::marked(185.0, 60.0, 14.0).radius;
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let base = CarPhysicsConfig::from_json_str(cfg).unwrap();
    let data = base.tyre_compounds.values().next().unwrap();
    let plain = [data.front.radius, data.rear.radius];
    for (mut w, want) in [(SimWorld::on_flat_ground(), [r, r]), (SimWorld::on_flat_ground_v3(), plain)] {
        assert_eq!(w.tyre_radii_m(0), None);
        w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{s}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        assert_eq!(w.tyre_radii_m(0), Some(want));
        assert_eq!(w.tyre_radii_m(1), None);
    }
    assert!(plain != [r, r], "{plain:?}");
}

#[test]
fn the_oreca_brakes_on_its_carbon_discs_on_v4_only() {
    use lc_sim::config::DiscMaterial;
    assert_eq!(brake_disc_material("oreca-07"), Some(DiscMaterial::EnduranceCarbon));
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), "oreca-07");
    assert_eq!(v4.brakes.disc_material, Some(DiscMaterial::EnduranceCarbon));
    // V3 runs the config it is given as it is (here the AMG's, iron)
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    assert_ne!(base.brakes.disc_material, Some(DiscMaterial::EnduranceCarbon));
    let (v3, _) = spawned_config(SimWorld::on_flat_ground_v3(), "oreca-07");
    assert_eq!(v3.brakes.disc_material, base.brakes.disc_material);
    let j = lc_ai::v4_calibration::AppliedCalibration::of(Some("oreca-07"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!(j["brakeDiscMaterial"].as_str(), Some("EnduranceCarbon"));
}

#[test]
fn the_vanwall_brakes_on_carbon_and_the_zonda_on_all_four_wheels_on_v4_only() {
    use lc_sim::config::DiscMaterial;
    assert_eq!((brake_disc_material("vanwall-680"), ts_parity("vanwall-680")), (Some(DiscMaterial::EnduranceCarbon), false));
    assert_eq!((brake_front_share("zonda-c12r"), brake_torque_nm("zonda-c12r")), (Some(0.673), Some(6330.0)));
    assert_eq!((brake_front_share("amg-gt3"), brake_disc_material("amg-gt3")), (None, None));
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), "vanwall-680");
    assert_eq!(v4.brakes.disc_material, Some(DiscMaterial::EnduranceCarbon));
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), "zonda-c12r");
    assert_eq!((v4.brakes.front_bias, v4.brakes.max_torque_nm), (0.673, 6330.0));
    // V3 runs the config it is given as it is
    for id in ["vanwall-680", "zonda-c12r"] {
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id} on V3");
    }
    let j = AppliedCalibration::of(Some("zonda-c12r"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!(j["brakeFrontShare"].as_f64(), Some(0.673));
}

#[test]
fn three_cars_relax_over_their_wheel_radius_on_v4_only() {
    fn rear_of(d: &lc_sim::config::TyresCompoundData) -> f64 {
        d.rear_override.as_ref().and_then(|r| r.model_data.as_ref()).and_then(|m| m.relaxation_length_y).unwrap_or(d.model_data.relaxation_length_y)
    }
    for (id, want) in [("ligier-jsp4", [0.15239, 0.14912]), ("mx5-gt4", [0.13226, 0.13599]), ("copa-montana", [0.13060, 0.13102])] {
        assert_eq!((relaxation_length_y(id), ts_parity(id)), (Some(want), false), "{id}");
        let (v4, _) = spawned_config(SimWorld::on_flat_ground(), id);
        let (v3, _) = spawned_config(SimWorld::on_flat_ground_v3(), id);
        let dry = *v3.tyre_compounds.keys().find(|c| !format!("{c:?}").contains("Wet") && !format!("{c:?}").contains("Intermediate")).expect("a dry compound");
        let (f0, r0) = (v3.tyre_compounds[&dry].model_data.relaxation_length_y, rear_of(&v3.tyre_compounds[&dry]));
        assert_eq!((v4.tyre_compounds[&dry].model_data.relaxation_length_y, rear_of(&v4.tyre_compounds[&dry])), (want[0], want[1]), "{id}");
        for (c, d) in &v4.tyre_compounds {
            let data = &v3.tyre_compounds[c];
            let got = [d.model_data.relaxation_length_y / want[0], rear_of(d) / want[1]];
            let had = [data.model_data.relaxation_length_y / f0, rear_of(data) / r0];
            assert!((got[0] - had[0]).abs() < 1e-12 && (got[1] - had[1]).abs() < 1e-12, "{id} {c:?}: {got:?} against the data's {had:?}");
        }
        let j = AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json();
        assert_eq!(j["relaxationLengthY"], lc_sim::serde_json::json!(want), "{id}");
        assert_eq!(v3, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0, "{id} on V3");
    }
    assert_eq!(relaxation_length_y("amg-gt3"), None);
}

#[test]
fn the_zondas_tyres_grip_along_the_tyre_as_the_amg_gt3s_soft_slick_on_v4_only() {
    let [front, rear] = tyre_dx_curve("zonda-c12r").expect("the Zonda's analogue");
    // The class slick's μ falls with load, of the order of its lateral
    assert!(front.windows(2).all(|w| w[1][1] <= w[0][1]) && rear.windows(2).all(|w| w[1][1] <= w[0][1]));
    assert_eq!((front[0][1], rear[0][1]), (2.3745, 2.3512));
    let (v4, _) = spawned_config(SimWorld::on_flat_ground(), "zonda-c12r");
    let (v3, _) = spawned_config(SimWorld::on_flat_ground_v3(), "zonda-c12r");
    let dry = *v3.tyre_compounds.keys().find(|c| !format!("{c:?}").contains("Wet") && !format!("{c:?}").contains("Intermediate")).expect("a dry compound");
    for (c, d) in &v4.tyre_compounds {
        let k = d.model_data.dx0 / v4.tyre_compounds[&dry].model_data.dx0;
        let want = |cv: &[[f64; 2]]| cv.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>();
        let r = d.rear_override.as_ref().and_then(|o| o.model_data.as_ref()).and_then(|m| m.dx_curve.clone());
        assert_eq!((d.model_data.dx_curve.clone(), r, d.model_data.brake_dx_mod), (Some(want(front)), Some(want(rear)), Some(0.0)), "{c:?}");
    }
    assert_eq!(v3, spawned_config(SimWorld::on_flat_ground_v3(), "unlisted").0, "the Zonda on V3");
    let j = AppliedCalibration::of(Some("zonda-c12r"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!(j["tyreDxCurve"].as_bool(), Some(true));
    assert!(tyre_dx_curve("amg-gt3").is_none());
}

#[test]
fn the_zonda_carries_the_mclaren_f1_gtr_long_tails_downforce_and_drag_on_v4_only() {
    assert_eq!((lift_scale("zonda-c12r"), drag_scale("zonda-c12r")), (Some(0.477), Some(1.049)));
    for id in ["amg-gt3", "nissan-gtr-gt1", "lc-lmdh", "oreca-07", "f1-2007", "vw-scirocco-gtx", "unlisted"] {
        assert_eq!(lift_scale(id), None, "{id}");
    }
    // On the AMG's envelope as `zonda-c12r`: the body's lift and every element's lift table ×0.477, its drag table
    // ×1.049, so each element's share of the lift (the balance) is the config's; nothing else in the aero moves
    let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    let (zonda, _) = spawned_config(SimWorld::on_flat_ground(), "zonda-c12r");
    let (a, b) = (&zonda.aero, &plain.aero);
    assert_eq!((a.front_lift, a.rear_lift, a.drag), (b.front_lift * 0.477, b.rear_lift * 0.477, b.drag * 1.049));
    assert_eq!(a.wings.len(), b.wings.len());
    for (w, o) in a.wings.iter().zip(&b.wings) {
        let scaled = |t: &[[f64; 2]], k: f64| t.iter().map(|p| [p[0], p[1] * k]).collect::<Vec<_>>();
        assert_eq!((&w.lut_aoa_cl, &w.lut_aoa_cd), (&scaled(&o.lut_aoa_cl, 0.477), &scaled(&o.lut_aoa_cd, 1.049)), "{:?}", w.name);
        assert_eq!((w.position_z, w.area, w.angle_deg, &w.lut_gh_cl_mult, &w.lut_gh_cd_mult), (o.position_z, o.area, o.angle_deg, &o.lut_gh_cl_mult, &o.lut_gh_cd_mult));
    }
    assert_eq!((&a.cooling, a.tow_drag_mult), (&b.cooling, b.tow_drag_mult));
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), "zonda-c12r"), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "the Zonda on V3");
    let j = AppliedCalibration::of(Some("zonda-c12r"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!((j["liftScale"].as_f64(), j["dragScale"].as_f64()), (Some(0.477), Some(1.049)));
    assert!(AppliedCalibration::of(Some("zonda-c12r"), lc_sim::PhysicsModel::V3).to_json()["liftScale"].is_null());
}

#[test]
fn the_911_rsr_carries_more_downforce_at_its_datas_balance_and_drag_on_v4_only() {
    let id = "porsche-911-rsr";
    assert_eq!((lift_scale(id), drag_scale(id), aero_kit(id)), (Some(1.20), None, None));
    // Every element's lift × 1.20, so each axle's share is the config's; no drag moves
    let (plain, rsr) = (spawned_config(SimWorld::on_flat_ground(), "unlisted").0.aero, spawned_config(SimWorld::on_flat_ground(), id).0.aero);
    assert_eq!((rsr.front_lift, rsr.rear_lift, rsr.drag), (plain.front_lift * 1.20, plain.rear_lift * 1.20, plain.drag));
    assert_eq!(rsr.wings.len(), plain.wings.len());
    for (w, o) in rsr.wings.iter().zip(&plain.wings) {
        assert_eq!(w.lut_aoa_cl, o.lut_aoa_cl.iter().map(|p| [p[0], p[1] * 1.20]).collect::<Vec<_>>(), "{:?}", w.name);
        assert_eq!((&w.lut_aoa_cd, w.position_z, w.area, w.angle_deg), (&o.lut_aoa_cd, o.position_z, o.area, o.angle_deg), "{:?}", w.name);
    }
    assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "V3 keeps the config the TS sim has");
}

#[test]
fn the_911_rsr_opens_its_throttle_with_the_pedal_on_v4_only() {
    let id = "porsche-911-rsr";
    let straight = vec![[0.0, 0.0], [1.0, 1.0]];
    assert_eq!(throttle_map(id), Some(straight.clone()));
    for other in ["ferrari-488-gte", "aston-vantage-gte", "bmw-m6-gt3", "amg-gt3", "lc-gt3", "lc26", "unlisted"] {
        assert_eq!(throttle_map(other), None, "{other}");
    }
    let plain = spawned_config(SimWorld::on_flat_ground(), "unlisted").0.engine;
    let rsr = spawned_config(SimWorld::on_flat_ground(), id).0.engine;
    assert_eq!((&rsr.throttle_response_curve, &rsr.power_curve), (&straight, &plain.power_curve));
    assert_eq!(AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json()["throttleMap"], lc_sim::serde_json::json!(straight));
    assert!(AppliedCalibration::of(Some("amg-gt3"), lc_sim::PhysicsModel::V4).to_json().get("throttleMap").is_none());
}

#[test]
fn no_car_has_an_up_shift_cut_of_its_own_beside_v4s_dog_box_rule() {
    // (the 911 RSR had a longer cut and the engine's drag under it here: the rule for every dog box does both)
    let plain = spawned_config(SimWorld::on_flat_ground(), "unlisted").0.gearbox;
    for id in V4_FLEET {
        let car = spawned_config(SimWorld::on_flat_ground(), id).0.gearbox;
        assert_eq!((car.upshift_cut_s, car.upshift_cut_lift), (plain.upshift_cut_s, plain.upshift_cut_lift), "{id}");
    }
}

/// The fleet that races on V4 (the kart does not).
const V4_FLEET: [&str; 34] = [
    "amg-gt3", "aston-vantage-gte", "audi-r8-hit", "bmw-m1-procar", "bmw-m6-gt3", "cat04", "chaparral-2d", "chaparral-2d-67", "copa-montana", "f1-2007", "f12026-car", "ferrari-488-gte", "lc-gt3",
    "lc-lmdh", "lc25", "lc26", "liana", "ligier-jsp4", "mtr-496r", "mx5-gt4", "nissan-gtr-gt1", "nissan-r32-jtcc", "nissan-r33-jgtc", "oreca-07", "porsche-911-rsr", "porsche-934-rsr", "vanwall-680",
    "vw-scirocco-gtx", "zonda-c12r", "mx5-cup", "mclaren-mp4-13", "fr35-2014", "euronascar", "legends-car",
];

#[test]
fn every_fleet_car_burns_by_its_engines_work_or_a_measured_flow() {
    use lc_ai::fuel::FuelFlow;
    for id in V4_FLEET {
        let (efficiency, mj_kg) = match id {
            // Measured on real stints, and the 2025 rules' 100 kg/h (the default)
            "amg-gt3" => {
                assert_eq!(fuel_flow(id), Some(FuelFlow::Constant(0.028)));
                continue;
            }
            "oreca-07" => {
                assert_eq!(fuel_flow(id), Some(FuelFlow::PerRpm(0.005)));
                continue;
            }
            "lc25" => {
                assert_eq!(fuel_flow(id), None);
                continue;
            }
            "lc26" => (421.3 * 3600.0 / 3.0e6, 39.5),
            "f12026-car" => (426.7 * 3600.0 / 3.0e6, 39.5),
            "lc-lmdh" | "audi-r8-hit" => (0.37, 43.5),
            "nissan-r32-jtcc" | "nissan-r33-jgtc" | "porsche-934-rsr" => (0.27, 43.0),
            _ => (0.30, 43.0),
        };
        let Some(FuelFlow::EngineWork { fuel_j_per_kg, idle_kg_s }) = fuel_flow(id) else { panic!("{id}: {:?}", fuel_flow(id)) };
        assert!((fuel_j_per_kg / (efficiency * mj_kg * 1e6) - 1.0).abs() < 1e-9 && idle_kg_s == 0.0007, "{id}: {fuel_j_per_kg} J/kg");
    }
    // A car of no id keeps its profile's, the kart too
    assert_eq!((fuel_flow("unlisted"), fuel_flow("ka100")), (None, None));
}

/// The static toe a car `id`, on the AMG's config, stands on (°, front and rear), with `garage` as its registration's
/// tables and `toe` as its garage's changes, and where it is after 4 s straight ahead at 40 m/s.
fn toe_of(mut w: SimWorld, id: &str, garage: &str, toe: [f64; 2]) -> ([f64; 2], String) {
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"{garage}}}"#)).unwrap();
    let setup = lc_sim::setup_wire::ChassisSetup { toe_front_deg: toe[0], toe_rear_deg: toe[1], ..Default::default() };
    w.load_setup_lcs4(0, &lc_sim::setup_wire::encode_chassis_setup_wire_array(&setup)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 40.0).unwrap();
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].throttle = 0.3;
    for _ in 0..2000 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    ([v.static_toe_rad.front, v.static_toe_rad.rear].map(f64::to_degrees), format!("{:?} {:?}", v.position, v.velocity))
}

#[test]
fn every_car_stands_on_its_own_static_toe_on_v4_only() {
    let near = |a: [f64; 2], b: [f64; 2]| a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-12);
    let toed = V4_FLEET.iter().filter(|id| static_toe_deg(id).is_some()).count();
    assert_eq!(toed, 28);
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3", "lc25", "lc26", "f12026-car", "nissan-gtr-gt1", "ka100", "unlisted"] {
        assert_eq!(static_toe_deg(id), None, "{id}");
    }
    let (v4, v3) = (SimWorld::on_flat_ground, SimWorld::on_flat_ground_v3);
    // The Copa's, the 496R's and the CAT04's, where their data draws them, the garage's changes on top, and on V3 none: bit
    // for bit a car not listed
    for (id, own) in [("copa-montana", [-0.53, 0.0]), ("mtr-496r", [0.0, 0.25]), ("cat04", [0.47, 0.0])] {
        assert_eq!(static_toe_deg(id), Some(own), "{id}");
        assert!(near(toe_of(v4(), id, "", [0.0; 2]).0, own), "{id}");
        assert!(near(toe_of(v4(), id, "", [0.05, -0.1]).0, [own[0] + 0.05, own[1] - 0.1]), "{id} with the garage's changes");
        let (on_v3, plain) = (toe_of(v3(), id, "", [0.0; 2]), toe_of(v3(), "unlisted", "", [0.0; 2]));
        assert_eq!((on_v3.0, &on_v3.1), ([0.0; 2], &plain.1), "{id} on V3");
        assert_eq!(AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V4).to_json()["staticToeDeg"][0].as_f64(), Some(own[0]), "{id}");
        assert!(AppliedCalibration::of(Some(id), lc_sim::PhysicsModel::V3).to_json()["staticToeDeg"].is_null(), "{id} on V3");
    }
    // A registration that gives a toe rules, on V4 as on V3; one that gives none does not take the car's away
    let own = r#", "garage": {"static_toe_deg": [-0.12, 0.2]}"#;
    assert!(near(toe_of(v4(), "copa-montana", own, [0.0; 2]).0, [-0.12, 0.2]));
    assert!(near(toe_of(v3(), "copa-montana", own, [0.0; 2]).0, [-0.12, 0.2]));
    assert!(near(toe_of(v4(), "copa-montana", r#", "garage": {"static_toe_deg": [0, 0]}"#, [0.0; 2]).0, [-0.53, 0.0]));
}

/// The GT-R GT1's config from the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else
/// `target/lc-sim-oracle/fleet`); `None` (skip) without the export, unless `LC_SIM_REQUIRE_FLEET` is set.
fn gtr_config() -> Option<String> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/lc-sim-oracle"), Into::into);
    let file = dir.join("fleet/nissan-gtr-gt1.json");
    let json = std::fs::read_to_string(&file).ok();
    assert!(json.is_some() || std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", file.display());
    json
}

/// Car `id` on config `cfg` standing on `w`: its config, its wheels' places along the car (z, m), its contact box's
/// length, and the downforce at its front axle and the whole car's (N) after 0.1 s of rolling straight at 60 m/s.
fn standing(mut w: SimWorld, id: &str, cfg: &str) -> (CarPhysicsConfig, [f64; 2], f64, [f64; 2]) {
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 60.0).unwrap();
    let car = &w.cars()[0];
    let (config, z) = ((*car.vehicle.config).clone(), [car.vehicle.cg_to_front_m, -car.vehicle.cg_to_rear_m]);
    let length = 2.0 * car.contact_box.half_length_m;
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..50 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    (config, z, length, [v.aero_front_n, v.aero_down_n])
}

#[test]
fn the_gtr_gt1_stands_on_its_published_wheelbase_on_v4_only() {
    let near = |a: f64, b: f64, tol: f64| (a - b).abs() < tol;
    assert_eq!(V4_FLEET.iter().filter(|id| wheelbase_m(id).is_some()).collect::<Vec<_>>(), [&"nissan-gtr-gt1", &"porsche-934-rsr"]);
    assert_eq!(wheelbase_m("nissan-gtr-gt1"), Some(2.78));
    let json = AppliedCalibration::of(Some("nissan-gtr-gt1"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!((json["wheelbaseM"].as_f64(), json["calibrated"].as_bool()), (Some(2.78), Some(true)));
    assert!(AppliedCalibration::of(Some("nissan-gtr-gt1"), lc_sim::PhysicsModel::V3).to_json()["wheelbaseM"].is_null());

    let Some(cfg) = gtr_config() else {
        println!("SKIP  the GT-R GT1's own config: the fleet is not exported here");
        return;
    };
    // On V3 it is the car it was, to the bit: its config's chassis and aero, driven as under any other id
    let v3 = standing(SimWorld::on_flat_ground_v3(), "nissan-gtr-gt1", &cfg);
    let given = CarPhysicsConfig::from_json_str(&cfg).unwrap();
    assert_eq!((&v3.0.chassis, &v3.0.aero), (&given.chassis, &given.aero));
    assert_eq!(v3, standing(SimWorld::on_flat_ground_v3(), "unlisted", &cfg));

    let (config, axles, length, downforce) = standing(SimWorld::on_flat_ground(), "nissan-gtr-gt1", &cfg);
    let (plain, short_axles, short_length, short_downforce) = standing(SimWorld::on_flat_ground(), "unlisted", &cfg);
    assert_eq!((&plain.chassis, &plain.aero), (&given.chassis, &given.aero));
    // The axles, on the weight share it has: 1279 mm ahead of the centre of gravity and 1501 behind
    assert!(near(short_axles[0], 1.1914, 1e-9) && near(short_axles[1], -1.3986, 1e-9), "{short_axles:?}");
    assert!(near(axles[0], 1.2788, 1e-9) && near(axles[1], -1.5012, 1e-9), "{axles:?}");
    assert_eq!((config.chassis.front_weight_fraction, config.chassis.total_mass_kg), (given.chassis.front_weight_fraction, given.chassis.total_mass_kg));
    assert_eq!(config.chassis.inertia, given.chassis.inertia);
    // Each part at the distance from its axle it had
    let (ahead, behind) = (axles[0] - short_axles[0], axles[1] - short_axles[1]);
    let (plank, was) = (config.aero.plank.as_ref().unwrap(), given.aero.plank.as_ref().unwrap());
    assert!(near(plank.front_z, was.front_z + ahead, 1e-12) && near(plank.rear_z, was.rear_z + behind, 1e-12) && plank.y == was.y);
    let (tank, tank_was) = (config.chassis.fuel_tank.as_ref().unwrap(), given.chassis.fuel_tank.as_ref().unwrap());
    assert!(near(tank.z, tank_was.z + behind, 1e-12) && tank.y == tank_was.y);
    let z: Vec<f64> = config.aero.wings.iter().map(|w| w.position_z).collect();
    assert!(z.iter().zip([-0.1, 1.8 + ahead, -2.36 + behind, -0.25]).all(|(a, b)| near(*a, b, 1e-12)), "{z:?}");
    // The body is the real car's length: 4.73 m on Nissan's sheet
    assert!(near(short_length, 4.38, 1e-9) && near(length, 4.70, 0.005), "{short_length} {length}");
    // At the same ride heights the floor elements still give what their tables give at rest, so the downforce is the
    // config's; the splitter, 0.61 m ahead of its axle still, and the wing 0.96 m behind its own keep the balance near
    assert!(near(downforce[1] / short_downforce[1], 1.0, 0.01), "{downforce:?} {short_downforce:?}");
    let share = |d: [f64; 2]| d[0] / d[1];
    assert!(near(share(downforce), share(short_downforce), 0.02), "{} {}", share(downforce), share(short_downforce));
}

#[test]
fn the_934_stands_on_its_published_wheelbase_on_v4_only() {
    let near = |a: f64, b: f64| (a - b).abs() < 1e-9;
    assert_eq!(wheelbase_m("porsche-934-rsr"), Some(2.27));
    let Some(cfg) = fleet_config("porsche-934-rsr") else {
        println!("SKIP  the 934's own config: the fleet is not exported here");
        return;
    };
    let given = CarPhysicsConfig::from_json_str(&cfg).unwrap();
    assert_eq!(standing(SimWorld::on_flat_ground_v3(), "porsche-934-rsr", &cfg), standing(SimWorld::on_flat_ground_v3(), "unlisted", &cfg));

    let (config, axles, ..) = standing(SimWorld::on_flat_ground(), "porsche-934-rsr", &cfg);
    let (_, long_axles, ..) = standing(SimWorld::on_flat_ground(), "unlisted", &cfg);
    // 26 mm shorter on the weight share it has: the front axle 15.6 mm further back, the rear 10.4 mm further forward
    let (ahead, behind) = (axles[0] - long_axles[0], axles[1] - long_axles[1]);
    assert!(near(ahead, -0.0156) && near(behind, 0.0104), "{ahead} {behind}");
    assert_eq!(config.chassis.front_weight_fraction, given.chassis.front_weight_fraction);
    // Its tank, in the nose, keeps its distance from the front axle
    let (tank, tank_was) = (config.chassis.fuel_tank.as_ref().unwrap(), given.chassis.fuel_tank.as_ref().unwrap());
    assert!(tank_was.z > 0.0 && near(tank.z, tank_was.z + ahead) && tank.y == tank_was.y);
    let z: Vec<f64> = config.aero.wings.iter().map(|w| w.position_z).collect();
    assert!(z.iter().zip([1.9 + ahead, -1.79482 + behind]).all(|(a, b)| near(*a, b)), "{z:?}");
}

#[test]
fn the_934_revs_to_its_published_limiter_on_v4_only() {
    let gears = |w| {
        let g = spawned_config(w, "porsche-934-rsr").0.gearbox.gears;
        (g.redline_rpm, g.upshift_rpm)
    };
    assert_eq!(gears(SimWorld::on_flat_ground()), (7000.0, 6900.0));
    let config = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    assert_eq!(gears(SimWorld::on_flat_ground_v3()), (config.gearbox.gears.redline_rpm, config.gearbox.gears.upshift_rpm));
    assert_eq!(AppliedCalibration::of(Some("porsche-934-rsr"), lc_sim::PhysicsModel::V4).to_json()["redlineRpm"].as_f64(), Some(7000.0));
    // The page's rev lights, beep and sound read the same figure
    let page = include_str!("../../../src/lib/sim/v4-revs.ts");
    for id in V4_FLEET {
        match redline_rpm(id) {
            Some(rpm) => assert!(page.contains(&format!("\"{id}\": {rpm},")), "{id}"),
            None => assert!(!page.contains(&format!("\"{id}\":")), "{id}"),
        }
    }
}

#[test]
fn a_coast_curve_above_its_engines_bound_is_scaled_down_on_v4_only() {
    // The upper bound of the module's **Engine braking** (Nm) at 75 % of the redline
    let bound = |litres: f64, stroke_mm: f64, rpm: f64, turbo_bar: f64| {
        let friction = 0.40 + 0.25 * rpm * stroke_mm / 80_000.0;
        7.958 * litres * (1.30 * friction + 1.05 + turbo_bar)
    };
    // (car, litres, stroke, 75 % of its redline, the turbine's bar, its data's curve there)
    for (id, litres, stroke, rpm, turbo, data) in [
        ("mx5-cup", 2.0, 91.2, 5625.0, 0.0, 90.0 * (5625.0 - 780.0) / (7500.0 - 780.0)),
        ("porsche-934-rsr", 3.0, 70.4, 5250.0, 0.15, 120.0 * (5250.0 - 900.0) / (6000.0 - 900.0)),
    ] {
        let k = coast_scale(id).unwrap();
        assert!((k - bound(litres, stroke, rpm, turbo) / data).abs() < 0.001, "{id}: {k}");
        let (plain, _) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
        let (c, _) = spawned_config(SimWorld::on_flat_ground(), id);
        assert_eq!(c.engine.coast_curve.len(), plain.engine.coast_curve.len());
        for (a, b) in c.engine.coast_curve.iter().zip(&plain.engine.coast_curve) {
            assert_eq!((a[0], a[1]), (b[0], b[1] * k), "{id}");
        }
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id}");
    }
}

#[test]
fn a_car_gets_its_engines_size_its_upshift_clutch_and_its_ramp() {
    let at = |id: &str| {
        let mut w = SimWorld::on_flat_ground();
        let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
        w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let v = &w.cars()[0].vehicle;
        (v.v4_engine_size_l, v.v4_upshift_clutch_nm, v.v4_upshift_ramp_s, v.v4_upshift_clutch_s)
    };
    assert_eq!((at("mclaren-mp4-13").0, at("cat04").0, at("bmw-m4-gt3").0), (Some(3.0), Some(0.6), Some(6.2)));
    assert_eq!((at("zonda-c12r").0, at("a-mod").0), (None, None));
    // The one car whose control unit slips its clutch on an up-shift
    assert_eq!((at("f1-2007").1, at("mclaren-mp4-13").1, at("lc26").1), (Some(400.0), None, None));
    // and gives the drive back in the 20 ms its rivals took; every other car in the one estimate
    let ramp = lc_sim::v4::driveline_v4::UPSHIFT_RAMP_S;
    assert_eq!((at("f1-2007").2, at("mclaren-mp4-13").2, at("a-mod").2), (0.02, ramp, ramp));
    // The one car whose clutch works on an up-shift by its data and not by its config
    assert_eq!((at("cat04").3, at("mx5-gt4").3, at("a-mod").3), (Some([0.13, 0.23]), None, None));
}

#[test]
fn the_cars_whose_data_gives_the_full_difference() {
    assert_eq!(diff_share("lc-lmdh"), Some([0.5, 0.5]));
    for id in [
        "aston-vantage-gte", "nissan-gtr-gt1", "audi-r8-hit", "bmw-m6-gt3", "mtr-496r", "nissan-r32-jtcc", "nissan-r33-jgtc", "bmw-m1-procar",
        "porsche-934-rsr", "vw-scirocco-gtx", "liana", "chaparral-2d", "chaparral-2d-67", "ferrari-488-gte", "oreca-07", "porsche-911-rsr",
        "vanwall-680", "legends-car", "amg-gt3", "bmw-m4-gt3", "lc-gt3", "f1-2007", "mclaren-mp4-13", "fr35-2014", "euronascar",
        "copa-montana", "ligier-jsp4", "zonda-c12r", "lamborghini-diablo-se30-jota", "mx5-gt4", "mx5-cup", "cat04", "f12026-car", "lc25",
    ] {
        assert_eq!(diff_share(id), Some([0.5, 1.0]), "{id}");
    }
    for id in ["lc26", "ka100", "a-mod"] {
        assert_eq!(diff_share(id), None, "{id}");
    }
}

/// The AMG, and the LC-GT3 set from it, on the coast and preload of the AMG's data: on V4 only.
#[test]
fn the_amgs_differential_is_its_datas() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap().differential.settings;
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        assert_eq!(diff_coast_preload(id), Some([0.45, 98.0]), "{id}");
        let d = spawned_config(SimWorld::on_flat_ground(), id).0.differential.settings;
        assert_eq!((d.power, d.coast, d.preload), (base.power, 0.45, 98.0), "{id}");
        let on_v3 = spawned_config(SimWorld::on_flat_ground().with_physics_model(lc_sim::PhysicsModel::V3), id).0.differential.settings;
        assert_eq!((on_v3.power, on_v3.coast, on_v3.preload), (base.power, base.coast, base.preload), "{id} on V3");
    }
    assert_eq!(diff_coast_preload("bmw-m6-gt3"), None);
    let j = AppliedCalibration::of(Some("amg-gt3"), lc_sim::PhysicsModel::V4).to_json();
    assert_eq!(j["diffCoastPreload"], lc_sim::serde_json::json!([0.45, 98.0]));
}

/// The Vantage's preload is the other GTEs' and the M6's, for the 8 N·m of its data: on V4 only, with its config's coast.
#[test]
fn the_vantages_differential_has_its_classs_preload() {
    assert_eq!(diff_coast_preload("aston-vantage-gte"), Some([0.6, 100.0]));
    let Some(config) = fleet_config("aston-vantage-gte") else {
        println!("SKIP  the Vantage's own config: the fleet is not exported here");
        return;
    };
    let own = CarPhysicsConfig::from_json_str(&config).unwrap().differential.settings;
    assert_eq!((own.coast, own.preload), (0.6, 8.0));
    for id in ["porsche-911-rsr", "ferrari-488-gte", "bmw-m6-gt3"] {
        let class = CarPhysicsConfig::from_json_str(&fleet_config(id).unwrap()).unwrap().differential.settings;
        assert_eq!(class.preload, 100.0, "{id}");
    }
}

#[test]
fn the_cars_whose_rules_ban_inerters() {
    for id in ["lc26", "f12026-car", "lc25", "lc-lmdh", "oreca-07", "vanwall-680", "fr35-2014"] {
        assert!(inerters_banned(id), "{id}");
    }
    for id in ["f1-2007", "audi-r8-hit", "mtr-496r", "amg-gt3", "a-mod"] {
        assert!(!inerters_banned(id), "{id}");
    }
}

/// The Euro NASCAR starts at its 70.5 % V4 base brake bias while V3 keeps the config's 68 %, and cockpit/garage
/// manual bias adjustments still move the bias freely inside its 52–80 % adjuster range.
#[test]
fn the_euronascar_runs_its_v4_brake_bias_and_takes_manual_bias_adjustments() {
    assert_eq!(brake_front_share("euronascar"), Some(0.705));
    let Some(config) = fleet_config("euronascar") else {
        println!("SKIP  euronascar's own config: the fleet is not exported here");
        return;
    };
    let mut v3 = SimWorld::on_flat_ground_v3();
    v3.register_car_config_json(70, &format!(r#"{{"config": {config}, "carId": "euronascar"}}"#)).unwrap();
    v3.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!((v3.cars()[0].vehicle.brake_bias() - 0.68).abs() < 1e-12, "V3 must keep 0.68");

    let mut v4 = SimWorld::on_flat_ground();
    v4.register_car_config_json(70, &format!(r#"{{"config": {config}, "carId": "euronascar"}}"#)).unwrap();
    v4.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!((v4.cars()[0].vehicle.brake_bias() - 0.705).abs() < 1e-12, "V4 must start at 0.705");

    for pct in [68.0, 72.0, 66.0, 70.5] {
        v4.set_live_controls_json(0, &format!(r#"{{"brakeBiasPct": {pct}}}"#)).unwrap();
        assert!((v4.cars()[0].vehicle.brake_bias() - pct / 100.0).abs() < 1e-9, "manual bias {pct}%");
    }

    for kmh in (100..=240).step_by(30).map(f64::from) {
        for ramp in [0.1, 0.2, 1.0] {
            let [front, rear] = locks_at("euronascar", &config, kmh, ramp);
            let front = front.unwrap_or_else(|| panic!("euronascar never locks its fronts from {kmh} km/h (ramp {ramp} s)"));
            assert!(rear.is_none_or(|r| r >= front), "euronascar locks rears first from {kmh} km/h (ramp {ramp} s): {front} vs {rear:?}");
        }
    }
}
