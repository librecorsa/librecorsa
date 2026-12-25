//! A pad's stick held still in a turn on V4, in a car whose rear tyres reach their limit first (the LC26 with its rear
//! wing backed off): the front wheels, the slide angle and the sideways force come to rest. The pad's free wheel read
//! the rears' slip as a slide and let the fronts go at full stick, the car straightened, the limit took hold again,
//! and so on about once a second, for as long as the stick was held.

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
