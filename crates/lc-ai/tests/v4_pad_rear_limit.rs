//! A pad's stick held still in a turn on V4, in a car whose rear tyres reach their limit first (the LC26 with its rear
//! wing backed off): the front wheels, the slide angle and the sideways force come to rest. The pad's free wheel read
//! the rears' slip as a slide and let the fronts go at full stick, the car straightened, the limit took hold again,
//! and so on about once a second, for as long as the stick was held. A slide the throttle starts is the driver's: the
//! same stick, held still, does not catch it.

use lc_ai::driver_aids::DriverDevices;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::VEHICLE_CODE_LC26;
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const DEG: f64 = 180.0 / core::f64::consts::PI;

/// How far a signal goes up and down, and its mean
#[derive(Clone, Copy)]
struct Range {
    lo: f64,
    hi: f64,
    sum: f64,
    n: f64,
}

impl Range {
    const NEW: Self = Self { lo: f64::MAX, hi: f64::MIN, sum: 0.0, n: 0.0 };
    fn add(&mut self, x: f64) {
        *self = Self { lo: self.lo.min(x), hi: self.hi.max(x), sum: self.sum + x, n: self.n + 1.0 };
    }
    fn width(self) -> f64 {
        self.hi - self.lo
    }
    fn mean(self) -> f64 {
        self.sum / self.n
    }
}

struct Turn {
    /// Road-wheel angle (deg)
    wheels: Range,
    /// Slide angle (deg)
    slide: Range,
    /// Sideways acceleration (g)
    side: Range,
    /// The rears' slip over their peak
    rears: Range,
}

/// The car at `kmh`, its stick put to `stick` within 0.1 s and held; read from 1.5 s after that, 5 s long. Quick shakes
/// (road, engine) are taken off with a 0.1 s mean.
fn held_turn(package_deg: [f64; 2], kmh: f64, stick: f64) -> Turn {
    let mut w = SimWorld::on_flat_ground();
    let aids = r#"{"version": 1, "enabled": true, "auto_shift": true, "tc_level": 3, "abs_level": 3, "steering": {"controller": {"pad_free_wheel": 1}}}"#;
    w.set_driver_aids(0, aids).unwrap();
    w.set_aero_json(0, &format!(r#"{{"packageDeg": [{}, {}]}}"#, package_deg[0], package_deg[1])).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut x, mut foot) = (0.0, 0.1);
    let mut mean = [0.0; 4];
    let mut out = Turn { wheels: Range::NEW, slide: Range::NEW, side: Range::NEW, rears: Range::NEW };
    for step in 0..3750 {
        let t = f64::from(step) * DT;
        if t >= 1.0 {
            x = toward(x, stick, 10.0 * DT);
        }
        let v = &w.cars()[0].vehicle;
        let e = kmh / 3.6 - v.speed_ms();
        foot = (foot + 0.4 * e * DT).clamp(-0.5, 1.0);
        let pedal = (0.15 * e + foot + 0.2).clamp(-1.0, 1.0);
        inputs[0] = VehicleInputs { steer: x, throttle: pedal.max(0.0), brake: (-pedal).max(0.0), ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: x, pad_steer: if x == 0.0 { 1e-9 } else { x }, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        let rears = (v.wheels[2].slip_of_peak * v.wheels[2].fz + v.wheels[3].slip_of_peak * v.wheels[3].fz) / (v.wheels[2].fz + v.wheels[3].fz).max(1.0);
        let slide = det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez)) * DEG;
        let now = [0.5 * (v.wheels[0].steer_rad + v.wheels[1].steer_rad) * DEG, slide, v.telemetry.lat_g, rears];
        for (m, n) in mean.iter_mut().zip(now) {
            *m += (n - *m) * (DT / 0.1);
        }
        if t >= 2.5 {
            for (r, m) in [&mut out.wheels, &mut out.slide, &mut out.side, &mut out.rears].into_iter().zip(mean) {
                r.add(m);
            }
        }
    }
    out
}

fn toward(x: f64, want: f64, most: f64) -> f64 {
    x + (want - x).clamp(-most, most)
}

#[test]
fn a_stick_held_still_in_a_car_at_its_rears_limit_comes_to_rest() {
    for wing_deg in [-4.0, -8.0, -12.0] {
        for (kmh, stick) in [(180.0, 1.0), (180.0, 0.8), (220.0, 1.0)] {
            let t = held_turn([0.0, wing_deg], kmh, stick);
            let what = format!(
                "rear wing {wing_deg}, {kmh} km/h, stick {stick}: front wheels over {:.2} deg, slide over {:.2} deg, {:.2} g over {:.2}, rears at {:.2}",
                t.wheels.width(),
                t.slide.width(),
                t.side.mean(),
                t.side.width(),
                t.rears.mean()
            );
            println!("{what}");
            assert!(t.wheels.width() < 1.5 && t.slide.width() < 1.0 && t.side.width() < 0.1 * t.side.mean().abs(), "{what}");
            // The turn is still taken at the car's limit: the rears near their best, or the stick short of it
            assert!(t.rears.mean() < 1.2 && (stick < 1.0 || t.rears.mean() > 0.8), "{what}");
        }
    }
}

/// The furthest the car slides (deg) in 3 s with its stick held at `stick` and the throttle put to `throttle` after 1.5 s
/// of a steady turn at `kmh`, the traction control off
fn slide_on_throttle(kmh: f64, stick: f64, throttle: f64) -> f64 {
    let mut w = SimWorld::on_flat_ground();
    let aids = r#"{"version": 1, "enabled": true, "auto_shift": true, "tc_level": 0, "abs_level": 3, "steering": {"controller": {"pad_free_wheel": 1}}}"#;
    w.set_driver_aids(0, aids).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut x, mut pedal, mut most) = (0.0, 0.1, 0.0f64);
    for step in 0..2500 {
        let t = f64::from(step) * DT;
        x = toward(x, if t < 0.5 { 0.0 } else { stick }, 10.0 * DT);
        let e = kmh / 3.6 - w.cars()[0].vehicle.speed_ms();
        pedal = toward(pedal, if t < 2.0 { (0.15 * e + 0.2).clamp(0.0, 1.0) } else { throttle }, 5.0 * DT);
        inputs[0] = VehicleInputs { steer: x, throttle: pedal, ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: x, pad_steer: if x == 0.0 { 1e-9 } else { x }, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        if t >= 2.0 && v.speed_ms() > 5.0 {
            most = most.max((det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez)) * DEG).abs());
        }
    }
    most
}

#[test]
fn a_stick_held_still_does_not_catch_the_slide_the_throttle_starts() {
    for (kmh, stick) in [(60.0, 0.7), (60.0, 1.0), (100.0, 0.7), (100.0, 1.0)] {
        let (steady, floored) = (slide_on_throttle(kmh, stick, 0.15), slide_on_throttle(kmh, stick, 1.0));
        println!("{kmh} km/h, stick {stick}: {steady:.1} deg on a little throttle, {floored:.1} deg on all of it");
        assert!(steady < 10.0 && floored > 90.0, "{kmh} km/h, stick {stick}: {steady:.1} deg on a little throttle, {floored:.1} deg on all of it");
    }
}

/// How often the front wheels of the car turn back (by over 0.3 degrees) in 4 s of a right key held at `kmh`, read from
/// 1 s after it goes down. The road's and the engine's shakes are taken off with a 0.02 s mean.
fn turns_back_on_a_held_key(kmh: f64) -> u32 {
    let mut w = SimWorld::on_flat_ground();
    w.set_driver_aids(0, r#"{"version": 1, "enabled": true, "auto_shift": true, "tc_level": 3, "abs_level": 3}"#).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut foot, mut mean, mut furthest, mut way, mut backs) = (0.1, 0.0, 0.0, 0.0, 0);
    for step in 0..3000 {
        let t = f64::from(step) * DT;
        let key = if t < 1.0 { 0.0 } else { 1.0 };
        let e = kmh / 3.6 - w.cars()[0].vehicle.speed_ms();
        foot = (foot + 0.4 * e * DT).clamp(-0.5, 1.0);
        let pedal = (0.15 * e + foot + 0.2).clamp(-1.0, 1.0);
        inputs[0] = VehicleInputs { steer: key, throttle: pedal.max(0.0), brake: (-pedal).max(0.0), ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: key, kb_steer: key, steer_right: key, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        mean += (0.5 * (v.wheels[0].steer_rad + v.wheels[1].steer_rad) * DEG - mean) * (DT / 0.02);
        if t < 2.0 {
            furthest = mean;
        } else if way == 0.0 {
            way = f64::from(u8::from(mean > furthest)) * 2.0 - 1.0;
        } else if (mean - furthest) * way > 0.0 {
            furthest = mean;
        } else if (furthest - mean) * way > 0.3 {
            (way, furthest, backs) = (-way, mean, backs + 1);
        }
    }
    backs
}

#[test]
fn a_key_held_in_a_fast_steady_turn_comes_to_rest() {
    for kmh in [130.0, 160.0, 180.0, 200.0] {
        let backs = turns_back_on_a_held_key(kmh);
        println!("{kmh} km/h: the front wheels turned back {backs} times in 4 s");
        assert!(backs <= 3, "{kmh} km/h: the front wheels turned back {backs} times in 4 s");
    }
}
