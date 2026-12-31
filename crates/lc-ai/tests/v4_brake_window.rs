//! The pedal at which each car's wheels lock on V4, for the controller's brake map (`scripts/physics/v4-brake-map.ts`,
//! which runs this, writes the map's table and says how to read the numbers).
//!
//! On level ground with no wind, tyres and discs warm, no driver aids: the car is held at a speed, then braked on a
//! constant pedal in the gear it is in. `lock` is the lowest pedal (to 0.001) that takes a wheel past slip -0.3 within
//! 0.5 s, `best` the pedal under it with the highest mean deceleration from 0.1 s to 0.5 s, and `from` the lowest pedal
//! that gives 97 % of that deceleration. `free` is how far the pedal must fall to get a locked wheel turning again: the highest pedal at
//! which, 0.1 s after a wheel has locked on 1.2 times the lock pedal, every wheel is back within slip -0.1 inside 0.3 s.
//! `catch` is the same for a wheel caught as it locks.
//!
//! Skipped unless `LC_BRAKE_WINDOW_FLEET` (a folder of `<car id>.json`: the config, or the `{config, carId}` envelope),
//! `LC_BRAKE_WINDOW_CASES` (what to measure, see [`Case`]) and `LC_BRAKE_WINDOW_OUT` (the JSON written) are set.
//! `LC_BRAKE_WINDOW_CARS` keeps to some cars, `LC_BRAKE_WINDOW_JOBS` sets the threads (4).

#![allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::ggv_tables_v4::measured_on;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::vehicle::VehicleInputs;
use serde_json::{Value, json};

const CODE: u32 = 60;
const G: f64 = 9.80665;
const DT: f64 = 0.002;
/// A wheel past this slip ratio has locked
const LOCKED_SLIP: f64 = -0.3;
/// The steps a pedal is held (0.5 s), and the step its deceleration is read from (0.1 s: past the hydraulic lag)
const HOLD_STEPS: usize = 250;
const READ_FROM: usize = 50;
const PEDAL_STEP: f64 = 0.001;
/// Slower than this flat out, a car is past its top speed (one on its rev limiter, in the gear it was given, is not)
const PAST_TOP_SPEED_G: f64 = -0.04;
/// A wheel inside this turns with the road again
const TURNING_SLIP: f64 = -0.1;

/// One case of `LC_BRAKE_WINDOW_CASES` (a JSON list): every car at `kmh`, on `water` mm, with the setup's brake pressure
/// at `pressure` (a share), its bias moved by `bias` (a share, + forward) and its `compound`-th tyre (default: the one
/// it is built on). `car` keeps the case to that car. `lockOnly` leaves out `best` and `from`; `trace` adds a slow squeeze up to the lock.
struct Case {
    car: Option<String>,
    kmh: f64,
    water: f64,
    pressure: f64,
    bias: f64,
    compound: Option<usize>,
    lock_only: bool,
    trace: bool,
}

impl Case {
    fn read(v: &Value) -> Self {
        let num = |k: &str, d: f64| v.get(k).and_then(Value::as_f64).unwrap_or(d);
        Self {
            car: v.get("car").and_then(Value::as_str).map(str::to_string),
            kmh: num("kmh", 120.0),
            water: num("water", 0.0),
            pressure: num("pressure", 1.0),
            bias: num("bias", 0.0),
            compound: v.get("compound").and_then(Value::as_u64).map(|c| c as usize),
            lock_only: v.get("lockOnly").and_then(Value::as_bool).unwrap_or(false),
            trace: v.get("trace").and_then(Value::as_bool).unwrap_or(false),
        }
    }
}

/// The car alone on flat ground at the case's speed, warm, settled 0.3 s; `None` when it can't reach that speed (on a
/// full throttle it still slows).
fn settled(id: &str, envelope: &str, c: &Case) -> Option<SimWorld> {
    let v = c.kmh / 3.6;
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(CODE, envelope).unwrap();
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v).unwrap();
    w.start_race(1, 1);
    {
        let car = &mut w.cars_mut()[0].vehicle;
        if let Some(k) = c.compound {
            let &(t, _) = car.tyre_by_compound.get(k)?;
            car.set_compound(t);
        }
        car.config.brakes.max_torque_nm *= c.pressure;
        if c.bias != 0.0 {
            let b = car.brake_bias();
            if b < 0.05 {
                return None; // brakes on one axle: no bias to move
            }
            car.set_brake_bias(b + c.bias);
        }
        for i in 0..4 {
            let window = car.tyre(i / 2).peak_window_c;
            let t = 0.5 * (window[0] + window[1]);
            let wh = &mut car.wheels[i];
            wh.core_temp_c = t;
            wh.surface_temp_c = t;
            wh.band_temps_c = [t; 3];
            wh.band_core_temps_c = [t; 3];
            wh.band_carcass_temps_c = [t; 3];
            wh.brake_disc.surface_temp_c = 500.0;
            wh.brake_disc.core_temp_c = 500.0;
            wh.brake_disc.mu_factor = 1.0;
        }
    }
    if c.water > 0.0 {
        w.set_water_mm(c.water);
    }
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut held = 0.25;
    for _ in 0..150 {
        let e = v - w.cars()[0].vehicle.speed_ms();
        held = (held + 0.5 * e * DT).clamp(-0.5, 1.0);
        let u = 0.2 * e + held + 0.15;
        (inp[0].throttle, inp[0].brake) = if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) };
        w.step_500hz(&inp);
    }
    let mut flat_out = w.clone();
    inp[0] = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    let mut from = 0.0;
    for s in 0..500 {
        if s == 250 {
            from = flat_out.cars()[0].vehicle.speed_ms();
        }
        flat_out.step_500hz(&inp);
    }
    let gain_g = (flat_out.cars()[0].vehicle.speed_ms() - from) / (250.0 * DT) / G;
    if gain_g < PAST_TOP_SPEED_G {
        println!("{id}: {} km/h is past its top speed ({gain_g:.2} g flat out)", c.kmh);
        return None;
    }
    // The gear is held from here: an automatic's downshift can lock the driven wheels by itself, whatever the pedal
    w.cars_mut()[0].vehicle.auto_shift = false;
    Some(w)
}

/// A constant pedal for `steps`: the deceleration (g) and the first wheel to lock, if one does.
fn brake(base: &SimWorld, pedal: f64, steps: usize) -> (f64, Option<usize>) {
    let mut w = base.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = pedal;
    let (mut v0, mut locked) = (0.0, None);
    for s in 1..=steps {
        w.step_500hz(&inp);
        let car = &w.cars()[0].vehicle;
        if s == READ_FROM {
            v0 = car.speed_ms();
        }
        if locked.is_none() {
            let (i, slip) = car.wheels.iter().enumerate().fold((0, 0.0), |m, (i, q)| if q.slip_ratio < m.1 { (i, q.slip_ratio) } else { m });
            if slip < LOCKED_SLIP {
                locked = Some(i);
            }
        }
    }
    ((v0 - w.cars()[0].vehicle.speed_ms()) / ((steps - READ_FROM) as f64 * DT) / G, locked)
}

/// The highest pedal that frees the wheels: braked on 1.2 times `lock` until one locks, held `hold` steps more,
/// then dropped to it. `None` when the car is too slow to tell, 0 when no pedal does.
fn frees(base: &SimWorld, lock: f64, hold: usize) -> Option<f64> {
    let least = |w: &SimWorld| w.cars()[0].vehicle.wheels.iter().fold(0.0_f64, |m, q| m.min(q.slip_ratio));
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = (1.2 * lock).min(1.0);
    let mut w = base.clone();
    let mut left = 1000;
    while least(&w) > LOCKED_SLIP {
        if left == 0 {
            return None;
        }
        left -= 1;
        w.step_500hz(&inp);
    }
    for _ in 0..hold {
        w.step_500hz(&inp);
    }
    if w.cars()[0].vehicle.speed_ms() < 8.0 {
        return None;
    }
    let turns = |pedal: f64| {
        let mut w = w.clone();
        let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
        inp[0].brake = pedal;
        (0..150).any(|_| {
            w.step_500hz(&inp);
            least(&w) > TURNING_SLIP
        })
    };
    if !turns(0.0) {
        return Some(0.0);
    }
    let (mut free, mut stays) = (0.0, lock);
    while stays - free > PEDAL_STEP {
        let m = 0.5 * (free + stays);
        if turns(m) { free = m } else { stays = m }
    }
    Some(free)
}

/// A squeeze from 0.6 of the lock pedal, rising by 0.3 a second, to the lock: what the haptics read, every 4 ms.
fn squeeze(base: &SimWorld, lock: f64) -> Value {
    let mut w = base.clone();
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let r = |x: f64| (x * 1e4).round() / 1e4;
    let mut rows = Vec::new();
    for s in 0..2500 {
        inp[0].brake = (0.6 * lock + 0.3 * DT * f64::from(s)).min(1.0);
        w.step_500hz(&inp);
        let car = &w.cars()[0].vehicle;
        let slip: [f64; 4] = core::array::from_fn(|i| car.wheels[i].slip_ratio);
        let done = slip.iter().any(|&k| k < LOCKED_SLIP);
        if s % 2 == 1 || done {
            let force: f64 = car.wheels.iter().map(|q| -q.fx).sum::<f64>();
            let angle: [f64; 4] = core::array::from_fn(|i| r(car.wheels[i].slip_angle_rad));
            let norm: [f64; 4] = core::array::from_fn(|i| r(car.wheels[i].combined_slip));
            let load: [f64; 4] = core::array::from_fn(|i| car.wheels[i].fz.round());
            let (t, v, b, k) = (r(DT * f64::from(s + 1)), r(car.speed_ms()), r(inp[0].brake), slip.map(r));
            rows.push(json!({ "t": t, "v": v, "b": b, "f": force.round(), "k": k, "a": angle, "n": norm, "z": load }));
        }
        if done {
            break;
        }
    }
    Value::Array(rows)
}

fn measure(id: &str, envelope: &str, c: &Case) -> Option<Value> {
    let base = settled(id, envelope, c)?;
    let r = |x: f64| (x * 1e4).round() / 1e4;
    let mut out = json!({ "kmh": c.kmh, "water": c.water, "pressure": c.pressure, "bias": c.bias, "compound": c.compound });
    out["gear"] = json!(base.cars()[0].vehicle.gear);
    let (_, full) = brake(&base, 1.0, HOLD_STEPS);
    let (mut free, mut lock) = (0.0, 1.0);
    if full.is_some() {
        while lock - free > PEDAL_STEP {
            let m = 0.5 * (free + lock);
            if brake(&base, m, HOLD_STEPS).1.is_some() { lock = m } else { free = m }
        }
        out["lock"] = json!(r(lock));
        out["wheel"] = json!(brake(&base, lock, HOLD_STEPS).1);
    } else {
        free = 1.0;
    }
    if !c.lock_only {
        let mut best = (0.0, 0.0);
        for i in 0..=16 {
            // (in the wet a wheel locks on less than the whole of this stretch)
            let b = (free - 0.005 * f64::from(i)).max(0.0);
            let (g, _) = brake(&base, b, HOLD_STEPS);
            if g > best.1 {
                best = (b, g);
            }
        }
        let (mut under, mut from) = (0.0, best.0);
        while from - under > PEDAL_STEP {
            let m = 0.5 * (under + from);
            if brake(&base, m, HOLD_STEPS).0 >= 0.97 * best.1 { from = m } else { under = m }
        }
        out["best"] = json!(r(best.0));
        out["g"] = json!(r(best.1));
        out["from"] = json!(r(from));
        if full.is_some() {
            out["free"] = json!(frees(&base, lock, 50).map(r));
            out["catch"] = json!(frees(&base, lock, 0).map(r));
        }
    }
    if c.trace && full.is_some() {
        out["trace"] = squeeze(&base, lock);
    }
    Some(out)
}

fn car(id: &str, text: &str, cases: &[Case]) -> Value {
    let v: Value = serde_json::from_str(text).unwrap();
    let envelope = if v.get("config").is_some() { text.to_string() } else { format!(r#"{{"config": {text}, "carId": "{id}"}}"#) };
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(CODE, &envelope).unwrap();
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap();
    let veh = &w.cars()[0].vehicle;
    let compounds: Vec<Value> = veh
        .tyre_by_compound
        .iter()
        .map(|(c, t)| {
            let fullness: [f64; 2] = core::array::from_fn(|a| t[a].brush.as_ref().map_or(0.0, |b| b.fullness));
            json!({ "name": format!("{c:?}"), "fullness": fullness })
        })
        .collect();
    json!({
        "id": id,
        "key": measured_on(veh, id),
        "bias": veh.brake_bias(),
        "compound": veh.tyre_index,
        "compounds": compounds,
        "windows": cases.iter().filter(|c| c.car.as_deref().is_none_or(|car| car == id)).filter_map(|c| measure(id, &envelope, c)).collect::<Vec<_>>(),
    })
}

#[test]
fn brake_windows() {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let (Some(fleet), Some(cases), Some(out)) = (env("LC_BRAKE_WINDOW_FLEET"), env("LC_BRAKE_WINDOW_CASES"), env("LC_BRAKE_WINDOW_OUT")) else {
        println!("SKIP  brake windows: run scripts/physics/v4-brake-map.ts");
        return;
    };
    let cases: Vec<Case> = serde_json::from_str::<Vec<Value>>(&cases).unwrap().iter().map(Case::read).collect();
    let only: Option<Vec<String>> = env("LC_BRAKE_WINDOW_CARS").map(|s| s.split(',').map(str::to_string).collect());
    let mut files: Vec<PathBuf> = std::fs::read_dir(&fleet).unwrap().map(|e| e.unwrap().path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    files.sort();
    files.retain(|p| only.as_ref().is_none_or(|o| o.iter().any(|id| p.file_stem().is_some_and(|s| s == id.as_str()))));
    let jobs = env("LC_BRAKE_WINDOW_JOBS").and_then(|j| j.parse().ok()).unwrap_or(4_usize).clamp(1, 16);
    let (next, done) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
    std::thread::scope(|s| {
        for _ in 0..jobs {
            s.spawn(|| {
                while let Some(p) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let id = p.file_stem().unwrap().to_string_lossy().into_owned();
                    let row = car(&id, &std::fs::read_to_string(p).unwrap(), &cases);
                    println!("measured {id}");
                    done.lock().unwrap().push(row);
                }
            });
        }
    });
    let mut cars = done.into_inner().unwrap();
    cars.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    assert!(!cars.is_empty(), "no car in {fleet}");
    let text = serde_json::to_string(&json!({ "physicsRevision": lc_sim::V4_PHYSICS_REVISION, "cars": cars })).unwrap();
    std::fs::write(&out, text).unwrap();
    println!("wrote {out}");
}
