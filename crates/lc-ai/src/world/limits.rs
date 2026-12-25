//! The grip limits a driver plans a car on where the car has no table of its own: a mod car, registered with its own
//! physics and no `carId`. Without them [`SimWorld::enable_ai_driver_on_line`] would plan it on the 2026 F1 car's table,
//! which no road car holds.
//!
//! They are measured on the car as registered, on V4, the way the fleet's tables are ([`crate::ggv_tables_v4`]: a slow
//! steer ramp holding each speed, the best mean lateral acceleration; full pedal with the driver's ABS; full throttle
//! with its TC), on shorter runs and fewer speeds, so the page can ask for it while a car loads. They stay with the
//! registered code until it is registered again.

use lc_math::det64;
use lc_sim::serde_json::{Value, json};
use lc_sim::vehicle::VehicleInputs;

use super::{FIXED_DT, MAX_GRID_CARS, SimWorld};
use crate::driver::ai_abs;
use crate::planner::GgvTable;
use crate::session::{known, object};

/// Standard gravity, which the tables are in units of (m/s²).
const G: f64 = 9.80665;
/// The speeds read (m/s), up to the first one the car no longer accelerates at.
const SPEEDS_MS: [f64; 7] = [14.0, 24.0, 36.0, 48.0, 60.0, 74.0, 90.0];
/// Steps a car settles at its speed before it is read.
const SETTLE_STEPS: usize = 150;
/// Steps of the steer ramp, and of the mean its best is taken over.
const RAMP_STEPS: usize = 2000;
const RAMP_MEAN_STEPS: usize = 200;
/// The ramp ends at the road-wheel angle of a turn at this lateral acceleration (m/s²) and this much more (rad), or at
/// full lock: a drift car's lock would run through the tyres' peak in a few steps.
const RAMP_LATERAL_MS2: f64 = 50.0;
const RAMP_SLIP_RAD: f64 = 0.2;
/// A car sliding past this (rad), or down to this share of its speed, is past its limit.
const RAMP_SLIDE_RAD: f64 = 0.2;
const RAMP_SLOWED: f64 = 0.7;
/// Steps of the pedal before a straight read starts, and of the read braking and accelerating.
const STRAIGHT_LEAD_STEPS: usize = 75;
const BRAKE_STEPS: usize = 175;
const DRIVE_STEPS: usize = 250;
/// The AI driver's traction control backs off past this driven-wheel slip ratio.
const TC_SPIN: f64 = 0.12;
/// The least a table holds (g): a car that measures no grip at a speed still has a plan.
const LEAST_G: f64 = 0.1;

/// The measured limits of one registered code.
#[derive(Clone, Copy, Debug)]
pub(super) struct OwnLimits {
    pub code: u32,
    /// Which measurement this is, in the world: a plan is kept by it.
    pub measured: u64,
    pub table: &'static GgvTable,
}

/// Holds a speed on the pedals (a PI on the speed error).
struct Hold {
    v: f64,
    i: f64,
}

impl Hold {
    fn pedals(&mut self, speed: f64) -> (f64, f64) {
        let e = self.v - speed;
        self.i = crate::js::clamp(self.i + 0.4 * e * FIXED_DT, -0.5, 1.0);
        let u = 0.15 * e + self.i + 0.2;
        if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) }
    }
}

/// A table kept for good: a world holds one a measured car, some 300 bytes.
fn keep(speeds: Vec<f64>, lat: Vec<f64>, brake: Vec<f64>, accel: Vec<f64>, lock_road_deg: f64, wheelbase_m: f64) -> &'static GgvTable {
    Box::leak(Box::new(GgvTable {
        speeds_ms: speeds.leak(),
        lat_g: lat.leak(),
        brake_g: brake.leak(),
        accel_g: accel.leak(),
        compression_gain: 1.0,
        lock_road_deg,
        wheelbase_m,
    }))
}

/// `key`'s numbers: finite, `n` of them where given.
fn numbers(o: &lc_sim::serde_json::Map<String, Value>, what: &str, key: &str, n: Option<usize>) -> Result<Vec<f64>, String> {
    let xs: Option<Vec<f64>> = o.get(key).and_then(Value::as_array).and_then(|a| a.iter().map(|x| x.as_f64().filter(|x| x.is_finite())).collect());
    xs.filter(|xs| n.map_or(xs.len() >= 2 && xs.len() <= 32, |n| xs.len() == n)).ok_or_else(|| format!("{what}: {key} is not its list of numbers"))
}

impl SimWorld {
    /// The limits registered code `code` is planned on, where it has its own.
    pub(super) fn own_limits(&self, code: u32) -> Option<OwnLimits> {
        self.own_limits.iter().find(|l| l.code == code).copied()
    }

    /// The code is registered anew: what was measured of the car before is no longer its own.
    pub(super) fn forget_own_limits(&mut self, code: u32) {
        self.own_limits.retain(|l| l.code != code);
    }

    /// Gives the registered car `vehicle_code` limits of its own to be driven on (`{"speedsMs", "latG", "brakeG",
    /// "accelG"}`): measured now on the car for `json` `{}`, else those an earlier call gave for the same car. Returns
    /// them. A driver put on the car from now on plans on them ([`Self::enable_ai_driver_on_line`]).
    ///
    /// # Errors
    /// A code that is not registered, a car with a `carId` (planned on its model's table), a world that does not run
    /// V4, or JSON that is not such limits; nothing changes.
    pub fn car_limits_json(&mut self, vehicle_code: u32, json: &str) -> Result<String, String> {
        const WHAT: &str = "car limits";
        if self.physics_model != lc_sim::PhysicsModel::V4 {
            return Err(format!("{WHAT}: the world does not run V4"));
        }
        let config = &self.configs.iter().find(|(c, ..)| *c == vehicle_code).ok_or_else(|| format!("{WHAT}: vehicle code {vehicle_code} is not registered"))?.1;
        if self.car_ids.iter().any(|(c, id, _)| *c == vehicle_code && id.is_some()) {
            return Err(format!("{WHAT}: vehicle code {vehicle_code} is planned on its model's table"));
        }
        let (lock, wheelbase) = (config.chassis.max_road_wheel_deg, config.chassis.wheelbase);
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["speedsMs", "latG", "brakeG", "accelG"])?;
        let [speeds, lat, brake, accel] = if o.is_empty() {
            self.measure_limits(vehicle_code)?
        } else {
            let speeds = numbers(&o, WHAT, "speedsMs", None)?;
            if speeds[0] <= 0.0 || speeds.windows(2).any(|w| w[1] <= w[0]) {
                return Err(format!("{WHAT}: speedsMs do not rise from above 0"));
            }
            let n = Some(speeds.len());
            let (lat, brake) = (numbers(&o, WHAT, "latG", n)?, numbers(&o, WHAT, "brakeG", n)?);
            if lat.iter().chain(&brake).any(|x| *x <= 0.0) {
                return Err(format!("{WHAT}: latG and brakeG must be above 0"));
            }
            let accel = numbers(&o, WHAT, "accelG", n)?;
            [speeds, lat, brake, accel]
        };
        let out = json!({ "speedsMs": speeds, "latG": lat, "brakeG": brake, "accelG": accel }).to_string();
        self.forget_own_limits(vehicle_code);
        self.own_limits_measured += 1;
        self.own_limits.push(OwnLimits { code: vehicle_code, measured: self.own_limits_measured, table: keep(speeds, lat, brake, accel, lock, wheelbase) });
        Ok(out)
    }

    /// The table of registered car `code`: its speeds, and at each its cornering, braking and drive (g).
    fn measure_limits(&self, code: u32) -> Result<[Vec<f64>; 4], String> {
        let mut out: [Vec<f64>; 4] = Default::default();
        for v in SPEEDS_MS {
            let accel = self.straight_g(code, v, false)?;
            let row = [v, self.lateral_g(code, v)?.max(LEAST_G), (-self.straight_g(code, v, true)?).max(LEAST_G), accel];
            if row.iter().any(|x| !x.is_finite()) {
                return Err(format!("car limits: the car's run at {v} m/s is not a number"));
            }
            for (list, x) in out.iter_mut().zip(row) {
                list.push(x);
            }
            // Past its top speed; the drive between the last two speeds says where that is
            if accel < 0.0 && out[0].len() >= 2 {
                break;
            }
        }
        Ok(out)
    }

    /// The registered car alone on level ground in still air, settled at `v`.
    fn settled(&self, code: u32, v: f64) -> Result<(Self, Hold), String> {
        let mut w = Self::on_flat_ground();
        w.configs = self.configs.iter().filter(|c| c.0 == code).cloned().collect();
        w.car_ids = self.car_ids.iter().filter(|c| c.0 == code).cloned().collect();
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, v).map_err(|e| e.to_string())?;
        w.slots[0].ai_lite = true;
        let mut hold = Hold { v, i: 0.3 };
        let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
        for _ in 0..SETTLE_STEPS {
            (inp[0].throttle, inp[0].brake) = hold.pedals(w.slots[0].vehicle.speed_ms());
            w.step_500hz(&inp);
        }
        Ok((w, hold))
    }

    /// The best mean acceleration across the car (g) as the steer ramps up with `v` held, until it slides or slows.
    #[allow(clippy::cast_precision_loss)]
    fn lateral_g(&self, code: u32, v: f64) -> Result<f64, String> {
        let (mut w, mut hold) = self.settled(code, v)?;
        let end = {
            let c = &w.slots[0].vehicle;
            let turn = det64::atan2(c.config.chassis.wheelbase * RAMP_LATERAL_MS2, v * v);
            crate::js::clamp((turn + RAMP_SLIP_RAD) / c.max_steer_rad.max(1e-3), 0.0, 1.0)
        };
        let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
        let mut across = Vec::with_capacity(RAMP_STEPS);
        let mut prev = (w.slots[0].vehicle.velocity.x, w.slots[0].vehicle.velocity.z);
        for k in 0..RAMP_STEPS {
            (inp[0].throttle, inp[0].brake) = hold.pedals(w.slots[0].vehicle.speed_ms());
            inp[0].steer = -end * (k as f64 / RAMP_STEPS as f64);
            w.step_500hz(&inp);
            let c = &w.slots[0].vehicle;
            let q = c.quaternion;
            // The body's left and forward axes on the ground
            let (lx, lz) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
            let (fx, fz) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
            let (vx, vz) = (c.velocity.x, c.velocity.z);
            across.push((((vx - prev.0) * lx + (vz - prev.1) * lz) / FIXED_DT).abs());
            prev = (vx, vz);
            let beta = det64::atan2(vx * lx + vz * lz, (vx * fx + vz * fz).max(1.0));
            if c.speed_ms() < RAMP_SLOWED * v || beta.abs() > RAMP_SLIDE_RAD {
                break;
            }
        }
        let mean = |xs: &[f64]| xs.iter().sum::<f64>() / xs.len().max(1) as f64;
        Ok(across.windows(RAMP_MEAN_STEPS.min(across.len().max(1))).step_by(10).map(mean).fold(0.0, f64::max) / G)
    }

    /// The mean acceleration (g, − braking) on full brake with the driver's ABS, or full throttle with its TC.
    fn straight_g(&self, code: u32, v: f64, brake: bool) -> Result<f64, String> {
        let (mut w, _) = self.settled(code, v)?;
        let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
        let read = if brake { BRAKE_STEPS } else { DRIVE_STEPS };
        let (mut abs, mut tc) = ([1.0f64; 4], 1.0f64);
        let mut v0 = 0.0;
        for k in 0..STRAIGHT_LEAD_STEPS + read {
            let c = &w.slots[0].vehicle;
            let speed = c.speed_ms();
            if k == STRAIGHT_LEAD_STEPS {
                v0 = speed;
            }
            inp[0] = VehicleInputs::default();
            if brake {
                inp[0].brake = 1.0;
                inp[0].brake_wheel_scale = Some(ai_abs(&mut abs, &c.wheels, speed, c.model, FIXED_DT));
            } else {
                let [dl, dr] = c.driven_wheels;
                let spin = if speed > 3.0 { c.wheels[dl].slip_ratio.max(c.wheels[dr].slip_ratio) } else { 0.0 };
                tc = if spin > TC_SPIN { (tc - 12.0 * FIXED_DT).max(0.2) } else { (tc + 4.0 * FIXED_DT).min(1.0) };
                inp[0].throttle = tc;
            }
            w.step_500hz(&inp);
        }
        #[allow(clippy::cast_precision_loss)]
        let t = read as f64 * FIXED_DT;
        Ok((w.slots[0].vehicle.speed_ms() - v0) / t / G)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spline::{AiTrack, CenterlineSample};

    const CODE: u32 = 1000;
    const GT3: &str = include_str!("../../../lc-sim/data/amg_gt3.json");

    fn world(envelope: &str) -> SimWorld {
        let mut w = SimWorld::on_flat_ground();
        w.register_car_config_json(CODE, envelope).unwrap();
        w
    }

    /// A level ring of 120 m radius.
    fn ring() -> AiTrack {
        let points: Vec<CenterlineSample> = (0..360)
            .map(|i| {
                let (s, c) = det64::sin_cos(f64::from(i) * core::f64::consts::PI / 180.0);
                CenterlineSample { x: 120.0 * c, y: 0.0, z: 120.0 * s, width: 12.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        AiTrack::from_centerline(&points, 2.0 * core::f64::consts::PI * 120.0).expect("a ring")
    }

    fn list(v: &Value, key: &str) -> Vec<f64> {
        v[key].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()
    }

    #[test]
    fn a_car_with_no_id_is_measured_near_its_full_table() {
        // The GT3's own config with no id: its fleet table (with V4's calibration) is the check on the short runs
        let mut w = world(&format!(r#"{{"config": {GT3}}}"#));
        let got = w.car_limits_json(CODE, "{}").unwrap();
        let v: Value = lc_sim::serde_json::from_str(&got).unwrap();
        let (speeds, lat, brake, accel) = (list(&v, "speedsMs"), list(&v, "latG"), list(&v, "brakeG"), list(&v, "accelG"));
        let t = crate::ggv_tables_v4::ggv_table_v4("amg-gt3").unwrap();
        for (k, &s) in speeds.iter().enumerate().filter(|(_, s)| **s >= 15.0 && **s <= 85.0) {
            for (what, xs, table) in [("lat", &lat, t.lat_g), ("brake", &brake, t.brake_g)] {
                let full = crate::planner::interp(t.speeds_ms, table, s, false);
                assert!((xs[k] / full - 1.0).abs() < 0.2, "{what} at {s} m/s: {} against the fleet's {full}", xs[k]);
            }
        }
        assert!(accel[0] > 0.3, "{accel:?}");
        assert!(accel.windows(2).all(|a| a[1] < a[0] + 0.1), "{accel:?}");
        // Given back, they are the same limits; a new registration has none
        assert_eq!(w.car_limits_json(CODE, &got).unwrap(), got);
        assert!(w.own_limits(CODE).is_some());
        w.register_car_config_json(CODE, &format!(r#"{{"config": {GT3}}}"#)).unwrap();
        assert!(w.own_limits(CODE).is_none());
    }

    #[test]
    fn a_driver_plans_on_the_cars_own_limits() {
        let track = ring();
        let limits = |lat: f64| format!(r#"{{"speedsMs": [10, 60], "latG": [{lat}, {lat}], "brakeG": [1, 1], "accelG": [0.5, -0.1]}}"#);
        let speed = |json: Option<String>| {
            let mut w = world(&format!(r#"{{"config": {GT3}}}"#));
            if let Some(j) = json {
                w.car_limits_json(CODE, &j).unwrap();
            }
            w.load_ai_track(track.clone());
            let (x, y, z) = track.world_pos(10.0, 0.0);
            w.spawn_car(0, CODE, x, y, z, track.heading_rad(10.0), 15.0).unwrap();
            w.enable_ai_driver_on_line(0, 0, "{}").unwrap();
            let plan = &w.slots[0].driver.as_ref().unwrap().plan;
            (plan.limits.lateral(20.0, crate::planner::G), w.state_sha256_hex())
        };
        let (weak, a) = speed(Some(limits(0.6)));
        let (strong, b) = speed(Some(limits(1.2)));
        assert!((strong / weak - 2.0).abs() < 1e-9, "{weak} {strong}");
        assert_ne!(a, b, "the limits a car is driven on are part of the state");
        // With none it is the table it always was
        assert!(speed(None).0 > strong);
    }

    #[test]
    fn limits_that_are_none_are_refused() {
        let mut w = world(&format!(r#"{{"config": {GT3}}}"#));
        for bad in [
            "[]",
            r#"{"speedsMs": [10, 60]}"#,
            r#"{"speedsMs": [60, 10], "latG": [1, 1], "brakeG": [1, 1], "accelG": [1, 0]}"#,
            r#"{"speedsMs": [10, 60], "latG": [1, 0], "brakeG": [1, 1], "accelG": [1, 0]}"#,
            r#"{"speedsMs": [10, 60], "latG": [1, 1], "brakeG": [1, 1, 1], "accelG": [1, 0]}"#,
            r#"{"speedsMs": [10, 60], "latG": [1, 1], "brakeG": [1, 1], "accelG": [1, 0], "x": 1}"#,
        ] {
            assert!(w.car_limits_json(CODE, bad).is_err(), "{bad}");
        }
        assert!(w.own_limits(CODE).is_none());
        assert!(w.car_limits_json(CODE + 1, "{}").is_err(), "not registered");
        let mut named = world(&format!(r#"{{"config": {GT3}, "carId": "amg-gt3"}}"#));
        assert!(named.car_limits_json(CODE, "{}").is_err(), "a fleet car has its table");
    }
}
