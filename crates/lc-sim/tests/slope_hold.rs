//! A standing car on a slope, pedals off and held: what the TS car does, V3 and V4 alike.
//!
//! Nothing in the car's physics holds it on a slope. A free-rolling wheel turns, so the tyres' static friction does not
//! keep the car still, and at idle the auto clutch is open. The TS car (`VehiclePhysics`, AMG GT3 config, zero pedals)
//! stays put on a 1.1 % grade, where rolling resistance and drag outweigh the slope, and rolls back on 3 % and steeper.
//! What keeps the TS car on a race's grid is the session, not the physics: an assisted start does not step the car
//! until the lights go out, and a manual start pins it with the brake and clutch pedals pressed (`F12026CarSim`'s grid
//! hold, `race-start.ts`'s `keptOnGrid`). This suite pins both: the free car's roll against the TS car's numbers, and
//! the pinned car standing still, even with the throttle pressed. The held car is where V4 differed: its slip lag
//! relaxed at a 1 m/s floor speed at rest, so the tread slid like a viscous film and a braked car crept down the
//! slope (1.2 mm/s on 10 %) where the TS and V3 tyres hold it by their deflection.
//!
//! Expected values are the TS car's after 4 s from rest (`VehiclePhysics.reset` then `step(0.002, …)`), forward speed
//! (negative is rolling back) and distance moved:
//!
//! | grade  | free              | pinned (brake 1, clutch 1, throttle 0 or 1) |
//! |--------|-------------------|---------------------------------------------|
//! | 1.1 %  | 0.000 km/h, 0 m   | 0.000 km/h, 0 m                             |
//! | 3 %    | −2.380 km/h, 1.30 m | 0.000 km/h, 0 m                           |
//! | 10 %   | −11.251 km/h, 6.27 m | 0.000 km/h, 0 m                          |

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};

const DT: f64 = 0.002;
/// 4 s at 500 Hz.
const STEPS: u32 = 2000;

/// A plane rising `grade` metres per metre towards +z, the way the car faces at yaw 0.
struct Slope {
    grade: f64,
    flat: FlatGroundQuery,
}

impl GroundQuery for Slope {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let h = self.grade * z;
        if h > probe_y {
            return false;
        }
        self.flat.query(x, z, f64::MAX, out);
        let n = (1.0 + self.grade * self.grade).sqrt();
        out.height = h;
        out.nx = 0.0;
        out.ny = 1.0 / n;
        out.nz = -self.grade / n;
        true
    }

    fn smooth(&self) -> bool {
        false
    }

    fn stateless(&self) -> bool {
        true
    }
}

/// Forward speed (km/h) and distance moved (m) after [`STEPS`] from rest.
fn stand(model: PhysicsModel, grade: f64, inputs: &VehicleInputs) -> (f64, f64) {
    let ground = Slope { grade, flat: FlatGroundQuery::new(0.0) };
    let env = VehicleEnv::ground(&ground);
    let mut o = VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3());
    o.model = model;
    let mut car = VehiclePhysics::new(o);
    car.reset(0.0, 0.0, 0.0, 0.0, false, &ground, None);
    let (x0, z0) = (car.position.x, car.position.z);
    for _ in 0..STEPS {
        car.step(DT, inputs, &env);
    }
    let (dx, dz) = (car.position.x - x0, car.position.z - z0);
    (car.velocity.dot(car.ez) * 3.6, (dx * dx + dz * dz).sqrt())
}

fn free() -> VehicleInputs {
    VehicleInputs::default()
}

/// `F12026CarSim`'s grid hold: brake and clutch pressed, the driver's throttle passed through.
fn pinned(throttle: f64) -> VehicleInputs {
    VehicleInputs { throttle, brake: 1.0, clutch: Some(1.0), ..VehicleInputs::default() }
}

const MODELS: [PhysicsModel; 2] = [PhysicsModel::V3, PhysicsModel::V4];

#[test]
fn a_free_car_holds_on_a_gentle_grade() {
    for model in MODELS {
        let (v, d) = stand(model, 0.011, &free());
        println!("{model:?} free 1.1 %: {v:+.4} km/h, {d:.4} m");
        assert!(v.abs() < 0.0005 && d < 0.0005, "{model:?}: the TS car stands on 1.1 % ({v:+.4} km/h, {d:.4} m)");
    }
}

#[test]
fn a_free_car_rolls_back_on_a_steeper_grade_as_the_ts_car_does() {
    // (grade, TS speed km/h, TS distance m) after 4 s
    const TS: [(f64, f64, f64); 2] = [(0.03, -2.380, 1.300), (0.10, -11.251, 6.265)];
    for (grade, ts_v, ts_d) in TS {
        for model in MODELS {
            let (v, d) = stand(model, grade, &free());
            // V3 is the TS car's port; V4 has its own tyre and driveline drag, so it is held to a band
            let tol = if model == PhysicsModel::V3 { 0.03 } else { 0.25 };
            println!("{model:?} free {:.0} %: {v:+.3} km/h, {d:.3} m (TS {ts_v:+.3} km/h, {ts_d:.3} m)", grade * 100.0);
            assert!(
                v < 0.0 && (v - ts_v).abs() <= tol * ts_v.abs() && (d - ts_d).abs() <= tol * ts_d,
                "{model:?} on {grade}: {v:+.3} km/h, {d:.3} m against the TS car's {ts_v:+.3} km/h, {ts_d:.3} m (±{:.0} %)",
                tol * 100.0
            );
        }
    }
}

#[test]
fn a_car_pinned_by_its_pedals_stands_on_any_grade() {
    for grade in [0.011, 0.03, 0.10] {
        for throttle in [0.0, 1.0] {
            for model in MODELS {
                let (v, d) = stand(model, grade, &pinned(throttle));
                println!("{model:?} pinned {:.1} % throttle {throttle}: {v:+.4} km/h, {d:.4} m", grade * 100.0);
                // (V4's slip lag once relaxed at a 1 m/s floor at rest: 0.0041 km/h, 4.6 mm on 10 % by 4 s, and on)
                assert!(
                    v.abs() < 0.0005 && d < 0.0005,
                    "{model:?} on {grade}, throttle {throttle}: the TS car pinned stands still ({v:+.4} km/h, {d:.4} m)"
                );
            }
        }
    }
}
