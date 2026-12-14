//! `CarPhysicsConfig` against the TS: the presets read with every number the
//! TS object holds, to the bit (`tests/oracle/config_ts.txt`); every struct's
//! fields named and optional exactly as the TS interface's
//! (`tests/oracle/config_schema_ts.txt`, read from `F12026CarConfig.ts`);
//! and, when the generator has exported it, every car of the fleet.

mod common;

use std::collections::{BTreeMap, BTreeSet};

use common::{hex_f64, numbers_sorted, oracle, round_trips};
use lc_sim::config::{AMG_GT3_JSON, CarPhysicsConfig, CompoundSlot, LC26_TUNED_JSON, PerformanceModeName, PhysicsTyreCompound};
use serde_json::Value;
use sha2::{Digest, Sha256};

fn preset_json(name: &str) -> &'static str {
    match name {
        "amg_gt3" => AMG_GT3_JSON,
        "lc26_tuned" => LC26_TUNED_JSON,
        _ => panic!("preset {name}"),
    }
}

#[test]
fn presets_hold_every_ts_number_to_the_bit() {
    let text = oracle("config_ts.txt");
    let mut lines = text.lines().filter(|l| !l.starts_with('#')).peekable();
    let mut presets = 0;
    while let Some(head) = lines.next() {
        let f: Vec<&str> = head.split(' ').collect();
        assert_eq!(f[0], "preset", "{head}");
        let (name, count, sha) = (f[1], f[2].parse::<usize>().unwrap(), f[3]);
        let json = preset_json(name);
        assert_eq!(format!("{:x}", Sha256::digest(json.as_bytes())), sha, "{name}: data/{name}.json is the exported one");
        let mut want = Vec::with_capacity(count);
        while let Some(l) = lines.next_if(|l| l.starts_with("n ")) {
            want.extend(l[2..].split(' ').map(hex_f64));
        }
        assert_eq!(want.len(), count);
        let (cfg, leaves) = round_trips(json, name);
        let mut got = Vec::new();
        numbers_sorted(&cfg.to_json_value().unwrap(), &mut got);
        assert_eq!(got.len(), count, "{name}: numbers in the typed config");
        let exact = got.iter().zip(&want).filter(|(a, b)| a.to_bits() == b.to_bits()).count();
        for (i, (a, b)) in got.iter().zip(&want).enumerate() {
            assert_eq!(a.to_bits(), b.to_bits(), "{name}: number {i}: Rust {a:e}, TS {b:e}");
        }
        // Named values, read through the typed fields
        let mut keys = 0;
        while let Some(l) = lines.next_if(|l| l.starts_with("key ")) {
            let k: Vec<&str> = l.split(' ').collect();
            assert_eq!(k[1], name);
            let want = hex_f64(k[3]);
            let got = typed_key(&cfg, name, k[2]);
            assert_eq!(got.to_bits(), want.to_bits(), "{name}{}: Rust {got:e}, TS {want:e}", k[2]);
            keys += 1;
        }
        println!("{name}: {count} numbers, {exact} bit-exact; {leaves} JSON leaves read back as written; {keys} named values through the typed fields");
        presets += 1;
    }
    assert_eq!(presets, 2);
}

/// The value at `ptr`, read through the typed config (not the JSON), for the generator's named values.
fn typed_key(c: &CarPhysicsConfig, preset: &str, ptr: &str) -> f64 {
    let gt3m = || c.compound_data(PhysicsTyreCompound::Gt3Medium).unwrap();
    let soft = || c.compound_data(PhysicsTyreCompound::F1Soft).unwrap();
    let ch = &c.chassis;
    let s = &c.suspensions;
    match (preset, ptr) {
        (_, "/chassis/totalMassKg") => ch.total_mass_kg,
        (_, "/chassis/frontWeightFraction") => ch.front_weight_fraction,
        (_, "/chassis/wheelbase") => ch.wheelbase,
        (_, "/chassis/cgHeight") => ch.cg_height,
        (_, "/chassis/inertia/yaw") => ch.inertia.yaw,
        (_, "/chassis/inertia/pitch") => ch.inertia.pitch,
        (_, "/chassis/maxRoadWheelDeg") => ch.max_road_wheel_deg,
        (_, "/chassis/powerSteering/speedFadeMs/1") => ch.power_steering.as_ref().unwrap().speed_fade_ms.unwrap()[1],
        (_, "/chassis/bodyPlan/3/1") => ch.body_plan.as_ref().unwrap()[3][1],
        (_, "/chassis/chassisTorsion/torsionalStiffnessNmPerDeg") => ch.chassis_torsion.as_ref().unwrap().torsional_stiffness_nm_per_deg,
        (_, "/chassis/fuelTank/z") => ch.fuel_tank.as_ref().unwrap().z,
        (_, "/engine/idleRpm") => c.engine.idle_rpm,
        (_, "/engine/inertia") => c.engine.inertia,
        (_, "/engine/powerCurve/5/1") => c.engine.power_curve[5][1],
        (_, "/engine/powerCurve/8/1") => c.engine.power_curve[8][1],
        (_, "/engine/coastCurve/0/1") => c.engine.coast_curve[0][1],
        (_, "/engine/turbo/maxBoost") => c.engine.turbo.as_ref().unwrap().max_boost,
        (_, "/gearbox/ratios/0") => c.gearbox.ratios[0],
        (_, "/gearbox/ratios/7") => c.gearbox.ratios[7],
        (_, "/gearbox/finalDrive") => c.gearbox.final_drive,
        (_, "/gearbox/upshiftCutS") => c.gearbox.upshift_cut_s.unwrap(),
        (_, "/gearbox/gears/redline_rpm") => c.gearbox.gears.redline_rpm,
        (_, "/gearSets/1/finalDrive") => c.gear_sets.as_ref().unwrap()[1].final_drive,
        (_, "/clutch/maxTorqueNm") => c.clutch.max_torque_nm,
        (_, "/differential/settings/preload") => c.differential.settings.preload,
        (_, "/differential/settings/power") => c.differential.settings.power,
        (_, "/differential/halfshaft/stiffnessNmPerRad") => c.differential.halfshaft.as_ref().unwrap().stiffness_nm_per_rad,
        (_, "/brakes/maxTorqueNm") => c.brakes.max_torque_nm,
        (_, "/brakes/front_bias") => c.brakes.front_bias,
        (_, "/brakes/discStartTempC") => c.brakes.disc_start_temp_c.unwrap(),
        (_, "/brakes/padMuCurve/3/1") => c.brakes.pad_mu_curve.as_ref().unwrap()[3][1],
        (_, "/brakes/rearDuctShare") => c.brakes.rear_duct_share.unwrap(),
        (_, "/ers/ERS_MAX_DEPLOY") => c.ers.ers_max_deploy,
        (_, "/ers/ERS_MAX_CHARGE") => c.ers.ers_max_charge,
        (_, "/ers/deployPerLapJ") => c.ers.deploy_per_lap_j,
        (_, "/ers/torqueLut/3/1") => c.ers.torque_lut[3][1],
        (_, "/ers/coastLut/1/0") => c.ers.coast_lut[1][0],
        (_, "/ers/liftHarvestEveryGear/maxAxleTorqueNm") => c.ers.lift_harvest_every_gear.as_ref().unwrap().max_axle_torque_nm,
        (_, "/performanceModes/RAC/deployFraction") => c.performance_modes.get(PerformanceModeName::Rac).deploy_fraction,
        (_, "/performanceModes/PSH/deployVsSpeed/2/1") => c.performance_modes.get(PerformanceModeName::Psh).deploy_vs_speed[2][1],
        (_, "/suspensions/front/springs/wheel_rate") => s.front.springs.wheel_rate,
        (_, "/suspensions/rear/bumpStop/rate") => s.rear.bump_stop.rate,
        (_, "/suspensions/front/hardpoints/2/1") => s.front.hardpoints.as_ref().unwrap()[2][1],
        (_, "/suspensions/dampers_controller/front/base/slow_bump") => s.dampers_controller.front.base.slow_bump,
        (_, "/suspensions/front/heave/rate") => s.front.heave.rate,
        (_, "/suspensions/rear/arb") => s.rear.arb,
        (_, "/aero/drag") => c.aero.drag,
        (_, "/aero/front_target_height") => c.aero.front_target_height,
        (_, "/aero/wings/0/area") => c.aero.wings[0].area,
        (_, "/aero/wings/1/lutAOA_CL/0/1") => c.aero.wings[1].lut_aoa_cl[0][1],
        (_, "/aero/wings/0/lutGH_CL_mult/1/1") => c.aero.wings[0].lut_gh_cl_mult[1][1],
        (_, "/aero/plank/frontZ") => c.aero.plank.as_ref().unwrap().front_z,
        (_, "/aero/sideForceSlopeArea") => c.aero.side_force_slope_area.unwrap(),
        (_, "/aero/plankOutline/points/2/x") => c.aero.plank_outline.as_ref().unwrap().points[2].x,
        (_, "/aero/drsTransitionS") => c.aero.drs_transition_s,
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Medium/modelData/Dy0") => gt3m().model_data.dy0,
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Medium/front/radius") => gt3m().front.radius,
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Medium/thermalData/optimalTempC/1") => gt3m().thermal_data.optimal_temp_c[1],
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Medium/pressureData/optimalPsi") => gt3m().pressure_data.optimal_psi,
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Medium/camberData/camberGain") => gt3m().camber_data.camber_gain,
        ("amg_gt3", "/tyreCompounds/PhysicsTyreCompound_GT3_Wet/wetTraits/wetGrip") => {
            c.compound_data(PhysicsTyreCompound::Gt3Wet).unwrap().wet_traits.as_ref().unwrap().wet_grip
        }
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Soft/modelData/Fz0") => soft().model_data.fz0,
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Soft/rear/width") => soft().rear.width,
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Soft/thermalData/surfaceHeatCapacity") => soft().thermal_data.surface_heat_capacity,
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Soft/wear/curve/9/0") => soft().wear.as_ref().unwrap().curve[9][0],
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Wet/thermalData/optimalTempC/0") => {
            c.compound_data(PhysicsTyreCompound::F1Wet).unwrap().thermal_data.optimal_temp_c[0]
        }
        ("lc26_tuned", "/tyreCompounds/PhysicsTyreCompound_F1_Medium/pressureData/coldRefC") => {
            c.compound_data(PhysicsTyreCompound::F1Medium).unwrap().pressure_data.cold_ref_c
        }
        _ => panic!("no typed reader for {preset}{ptr}"),
    }
}

#[test]
fn presets_by_hand() {
    let amg = CarPhysicsConfig::amg_gt3();
    let lc26 = CarPhysicsConfig::lc26_tuned();
    assert_eq!((amg.screen_name.as_str(), lc26.screen_name.as_str()), ("Mercedes-AMG GT3", "lc26"));
    assert_eq!(amg.chassis.total_mass_kg, 1365.0);
    assert_eq!(amg.chassis.max_road_wheel_deg, 270.0 / 12.6);
    // The TS's −0 and +∞ come through
    assert_eq!(lc26.engine.coast_curve[0], [0.0, -0.0]);
    assert!(lc26.engine.coast_curve[0][1].is_sign_negative());
    assert_eq!(lc26.ers.deploy_per_lap_j, f64::INFINITY);
    // Compounds and slots
    assert_eq!(amg.tyre_compounds.len(), 5);
    assert_eq!(amg.compound_for_slot(CompoundSlot::Supersoft), PhysicsTyreCompound::Gt3Soft);
    assert_eq!(lc26.compound_for_slot(CompoundSlot::Wet), PhysicsTyreCompound::F1Wet);
    assert!(amg.compound_data(PhysicsTyreCompound::F1Soft).is_none());
    // An undefined set pressure (rain tyres) reads as absent
    let inter = amg.compound_data(PhysicsTyreCompound::Gt3Intermediate).unwrap();
    assert_eq!(inter.pressure_data.set_psi, None);
}

#[test]
fn malformed_configs_refused() {
    let mut v: Value = serde_json::from_str(AMG_GT3_JSON).unwrap();
    v["chassis"]["totalMasKg"] = Value::from(1);
    let e = CarPhysicsConfig::from_json_str(&v.to_string()).unwrap_err().to_string();
    assert!(e.contains("unknown field `totalMasKg`"), "{e}");
    let mut v: Value = serde_json::from_str(LC26_TUNED_JSON).unwrap();
    v["ers"]["deployPerLapJ"] = Value::from("Infinite");
    let e = CarPhysicsConfig::from_json_str(&v.to_string()).unwrap_err().to_string();
    assert!(e.contains("Infinite"), "{e}");
    v["ers"]["deployPerLapJ"] = Value::from("-Infinity");
    assert_eq!(CarPhysicsConfig::from_json_str(&v.to_string()).unwrap().ers.deploy_per_lap_j, f64::NEG_INFINITY);
    // A string where only a number may be
    let mut v: Value = serde_json::from_str(AMG_GT3_JSON).unwrap();
    v["chassis"]["wheelbase"] = Value::from("Infinity");
    assert!(CarPhysicsConfig::from_json_str(&v.to_string()).is_err());
    let mut v: Value = serde_json::from_str(AMG_GT3_JSON).unwrap();
    v["tyreCompounds"]["PhysicsTyreCompound_GT3_Ultra"] = v["tyreCompounds"]["PhysicsTyreCompound_GT3_Soft"].clone();
    assert!(CarPhysicsConfig::from_json_str(&v.to_string()).is_err());
    assert!(CarPhysicsConfig::from_json_str("{").is_err());
}

/// `I` lines: interface -> fields (name, optional); `o` lines: config -> (pointer, interface, partial).
struct Schema {
    ifaces: BTreeMap<String, Vec<(String, bool)>>,
    objects: BTreeMap<String, Vec<(String, String, bool)>>,
}

fn schema() -> Schema {
    let mut s = Schema { ifaces: BTreeMap::new(), objects: BTreeMap::new() };
    for l in oracle("config_schema_ts.txt").lines() {
        let f: Vec<&str> = l.split(' ').collect();
        match f[0] {
            "I" => s.ifaces.entry(f[1].to_owned()).or_default().push((f[2].to_owned(), f[3] == "opt")),
            "o" => s.objects.entry(f[1].to_owned()).or_default().push((f[2].to_owned(), f[3].to_owned(), f[4] == "partial")),
            _ => {}
        }
    }
    s
}

fn object_at<'a>(v: &'a mut Value, ptr: &str) -> &'a mut serde_json::Map<String, Value> {
    let p = if ptr == "/" { "" } else { ptr };
    v.pointer_mut(p).and_then(Value::as_object_mut).unwrap_or_else(|| panic!("no object at {ptr}"))
}

/// The JSON names serde lists for an unknown field: the struct's fields.
fn expected_fields(err: &str) -> BTreeSet<String> {
    let after = err.split_once("expected").unwrap_or_else(|| panic!("not an unknown-field error: {err}")).1;
    after.split('`').skip(1).step_by(2).map(str::to_owned).collect()
}

#[test]
fn every_struct_has_the_ts_interface_fields_and_optionality() {
    let schema = schema();
    let configs = [("amg_gt3", AMG_GT3_JSON.to_owned()), ("lc26_tuned", LC26_TUNED_JSON.to_owned()), ("kitchen_sink", oracle("kitchen_sink.json"))];
    let parsed: BTreeMap<&str, Value> = configs.iter().map(|(n, j)| (*n, serde_json::from_str(j).unwrap())).collect();
    // Each (interface, partial) once: its field set
    let mut probed = BTreeSet::new();
    // Each (interface, partial, field) once: removing it is refused exactly when the TS requires it
    let mut removed = BTreeSet::new();
    for (name, _) in &configs {
        for (ptr, iface, partial) in &schema.objects[*name] {
            let ts = &schema.ifaces[iface];
            if probed.insert((iface.clone(), *partial)) {
                let mut v = parsed[name].clone();
                object_at(&mut v, ptr).insert("__probe__".into(), Value::from(0));
                let err = serde_json::from_value::<CarPhysicsConfig>(v).unwrap_err().to_string();
                assert!(err.contains("unknown field `__probe__`"), "{name}{ptr}: {err}");
                let want: BTreeSet<String> = ts.iter().map(|(f, _)| f.clone()).collect();
                assert_eq!(expected_fields(&err), want, "{name}{ptr} ({iface}): Rust fields vs the TS interface's");
            }
            let present: Vec<String> = parsed[name].pointer(if ptr == "/" { "" } else { ptr }).unwrap().as_object().unwrap().keys().cloned().collect();
            for field in present {
                if !removed.insert((iface.clone(), *partial, field.clone())) {
                    continue;
                }
                let required = !partial && !ts.iter().find(|(f, _)| *f == field).unwrap().1;
                let mut v = parsed[name].clone();
                object_at(&mut v, ptr).remove(&field);
                match serde_json::from_value::<CarPhysicsConfig>(v) {
                    Ok(_) => assert!(!required, "{name}{ptr}/{field}: the TS requires it, Rust reads the config without it"),
                    Err(e) => {
                        let e = e.to_string();
                        assert!(required, "{name}{ptr}/{field}: optional in the TS, Rust refuses the config without it: {e}");
                        assert!(e.contains(&format!("missing field `{field}`")), "{name}{ptr}/{field}: {e}");
                    }
                }
            }
        }
    }
    // Every field of every interface a CarPhysicsConfig reaches was removed once, as full and (where the TS has a
    // Partial of it) as partial
    let mut missing = Vec::new();
    for (iface, partial) in &probed {
        for (field, _) in &schema.ifaces[iface] {
            if !removed.contains(&(iface.clone(), *partial, field.clone())) {
                missing.push(format!("{iface}{}.{field}", if *partial { " (partial)" } else { "" }));
            }
        }
    }
    let reach: BTreeSet<&String> = schema.objects.values().flatten().map(|(_, i, _)| i).collect();
    let unprobed: Vec<&String> = schema.ifaces.keys().filter(|i| !reach.contains(i)).collect();
    println!(
        "{} interface shapes probed ({} TS interfaces with objects; outside CarPhysicsConfig: {unprobed:?}); {} fields removed one at a time",
        probed.len(),
        reach.len(),
        removed.len()
    );
    let partial_only: Vec<&String> = missing.iter().filter(|m| m.contains("(partial)")).collect();
    assert_eq!(missing.len(), partial_only.len(), "fields never removed from a full object: {missing:?}");
    let coverage = oracle("config_schema_ts.txt").lines().find(|l| l.starts_with("coverage ")).unwrap().to_owned();
    println!("{coverage}; partial fields not present in any committed config: {}", partial_only.len());
}

/// Every variant of every string-union field (`U` lines) reads and writes back; a made-up one is refused. The tyre
/// compounds are map keys too.
#[test]
fn every_string_union_variant_reads_and_a_made_up_one_does_not() {
    let schema = schema();
    let configs: BTreeMap<&str, Value> = [("amg_gt3", AMG_GT3_JSON.to_owned()), ("lc26_tuned", LC26_TUNED_JSON.to_owned()), ("kitchen_sink", oracle("kitchen_sink.json"))]
        .into_iter()
        .map(|(n, j)| (n, serde_json::from_str(&j).unwrap()))
        .collect();
    let (mut fields, mut variants) = (0, 0);
    for l in oracle("config_schema_ts.txt").lines().filter(|l| l.starts_with("U ")) {
        let f: Vec<&str> = l.split(' ').collect();
        let (iface, field, names) = (f[1], f[2], &f[3..]);
        let (name, ptr) = schema
            .objects
            .iter()
            .find_map(|(n, objs)| objs.iter().find(|(_, i, _)| i == iface).map(|(p, _, _)| (n.as_str(), p.clone())))
            .unwrap_or_else(|| panic!("no {iface} object in a committed config"));
        for v in names.iter().copied().chain(["__made_up__"]) {
            let mut json = configs[name].clone();
            object_at(&mut json, &ptr).insert(field.to_owned(), Value::from(v));
            let got = serde_json::from_value::<CarPhysicsConfig>(json);
            if v == "__made_up__" {
                assert!(got.is_err(), "{iface}.{field}: {v} read");
                continue;
            }
            let cfg = got.unwrap_or_else(|e| panic!("{iface}.{field} = {v}: {e}"));
            let back = cfg.to_json_value().unwrap();
            let p = if ptr == "/" { String::new() } else { ptr.clone() };
            assert_eq!(back.pointer(&format!("{p}/{field}")), Some(&Value::from(v)), "{iface}.{field} = {v} writes back");
            variants += 1;
        }
        if (iface, field) == ("TyresCompoundData", "tyre_compound") {
            for v in names.iter().copied().chain(["__made_up__"]) {
                let mut json = configs["amg_gt3"].clone();
                let soft = json["tyreCompounds"]["PhysicsTyreCompound_GT3_Soft"].clone();
                json["tyreCompounds"].as_object_mut().unwrap().insert(v.to_owned(), soft);
                assert_eq!(serde_json::from_value::<CarPhysicsConfig>(json).is_ok(), v != "__made_up__", "tyreCompounds key {v}");
            }
        }
        fields += 1;
    }
    println!("{fields} string-union fields: {variants} variants read and written back, a made-up value refused for each");
    assert!(fields >= 23);
}

#[test]
fn kitchen_sink_reads_back_whole() {
    let json = oracle("kitchen_sink.json");
    let (cfg, leaves) = round_trips(&json, "kitchen_sink");
    assert!(cfg.awd.is_some() && cfg.e_axle.is_some() && cfg.electric_drive.is_some() && cfg.hybrid_dials.is_some());
    assert_eq!(cfg.electric_drive.as_ref().unwrap().deploy_per_lap_j, Some(f64::INFINITY));
    assert!(cfg.aero.rh_map.is_some() && cfg.aero.plank_physics.is_some() && cfg.ers.mgu_h.is_some());
    assert_eq!(cfg.engine.extra_turbos.as_ref().map(Vec::len), Some(1));
    println!("kitchen sink: {leaves} JSON leaves read back as written");
}

/// Every car of the fleet as the generator exported it (outside git): reads, and reads back whole.
#[test]
fn fleet_reads_back_whole() {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: {} not here (run gen_sim.mts with a fleet directory)", dir.display());
        return;
    };
    let mut names: Vec<_> = entries.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    names.sort();
    let mut leaves = 0;
    for p in &names {
        let json = std::fs::read_to_string(p).unwrap();
        leaves += round_trips(&json, &p.display().to_string()).1;
    }
    assert_eq!(names.len(), 30, "the fleet is 30 cars");
    println!("fleet: {} cars read, {leaves} JSON leaves read back as written", names.len());
}
