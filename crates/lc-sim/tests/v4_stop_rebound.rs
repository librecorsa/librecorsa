//! A V4 car that slides to a stop stays stopped: at walking pace the tyre's lagged slip is a stored deflection of its
//! tread, and a tread can hold no more than it does where the whole patch starts to slide (the friction peak). Holding
//! more, a locked wheel's slip of −1 wound the tread up ten times as far, and the car sprang back the way it came: an
//! AMG GT3 by a tenth of a metre at 1 m/s, a car stopped sideways by half a metre.
//!
//! What must stay: a car held by its brakes stands still on a slope (`slope_hold.rs` too), and pulls away up one.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};

const DT: f64 = 0.002;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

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
        (out.nx, out.ny, out.nz) = (0.0, 1.0 / n, -self.grade / n);
        true
    }
}

fn car(config: CarPhysicsConfig, ground: &Slope) -> VehiclePhysics {
    let mut o = VehiclePhysicsOptions::new(config);
    o.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, 0.0, false, ground, None);
    let held = VehicleInputs { brake: 1.0, clutch: Some(1.0), ..VehicleInputs::default() };
    let env = VehicleEnv::ground(ground);
    for _ in 0..500 {
        c.step(DT, &held, &env);
    }
    c
}

/// What a car does once its slide has stopped.
#[derive(Debug)]
struct Halt {
    /// Its highest speed back the way it came (m/s) and how far back it went (m).
    back_ms: f64,
    back_m: f64,
    /// Its speed 4 s on (m/s), and how far it moved over the last second of them (m).
    left_ms: f64,
    crept_m: f64,
}

/// `c` thrown at `v0`, straight ahead or `sideways`, all four wheels held on the brakes and the clutch in.
fn halt(mut c: VehiclePhysics, ground: &Slope, v0: f64, sideways: bool) -> Halt {
    let env = VehicleEnv::ground(ground);
    let held = VehicleInputs { brake: 1.0, clutch: Some(1.0), ..VehicleInputs::default() };
    let way = if sideways { c.ex } else { c.ez };
    c.velocity = way;
    c.velocity.multiply_scalar(v0);
    for w in &mut c.wheels {
        w.omega = if sideways { 0.0 } else { v0 / w.rolling_radius };
    }
    let mut n = 0;
    while c.velocity.dot(way) > 0.0 {
        c.step(DT, &held, &env);
        n += 1;
        assert!(n < 5000, "still sliding after 10 s");
    }
    let from = c.position;
    let along = |c: &VehiclePhysics| (c.position.x - from.x) * way.x + (c.position.y - from.y) * way.y + (c.position.z - from.z) * way.z;
    let mut h = Halt { back_ms: 0.0, back_m: 0.0, left_ms: 0.0, crept_m: 0.0 };
    let mut at_3s = 0.0;
    for s in 1..=2000 {
        c.step(DT, &held, &env);
        h.back_ms = h.back_ms.max(-c.velocity.dot(way));
        h.back_m = h.back_m.max(-along(&c));
        if s == 1500 {
            at_3s = along(&c);
        }
    }
    h.left_ms = c.velocity.length();
    h.crept_m = (along(&c) - at_3s).abs();
    h
}

#[test]
fn a_car_that_slides_to_a_stop_does_not_spring_back() {
    for (name, cfg) in CARS {
        let flat = Slope { grade: 0.0, flat: FlatGroundQuery::new(0.0) };
        for (sideways, v0, most_ms, most_m) in [(false, 15.0, 0.65, 0.045), (true, 8.0, 0.75, 0.055)] {
            let h = halt(car(cfg(), &flat), &flat, v0, sideways);
            println!("{name} sideways {sideways}: {h:?}");
            assert!(h.back_ms < most_ms && h.back_m < most_m, "{name}, sideways {sideways}: sprang back {h:?}");
            assert!(h.crept_m < 0.01, "{name}, sideways {sideways}: still moving {h:?}");
        }
    }
}

#[test]
fn a_car_stopped_on_a_slope_by_its_brakes_stays_there() {
    for (name, cfg) in CARS {
        for grade in [0.05, 0.10] {
            let hill = Slope { grade, flat: FlatGroundQuery::new(0.0) };
            let h = halt(car(cfg(), &hill), &hill, 10.0, false);
            println!("{name} on {:.0} %: {h:?}", grade * 100.0);
            assert!(h.crept_m < 0.01, "{name} on {grade}: {h:?}");
        }
    }
}

#[test]
fn a_car_pulls_away_up_a_slope() {
    for (name, cfg) in CARS {
        let hill = Slope { grade: 0.10, flat: FlatGroundQuery::new(0.0) };
        let env = VehicleEnv::ground(&hill);
        let mut c = car(cfg(), &hill);
        let z0 = c.position.z;
        for _ in 0..1000 {
            c.step(DT, &VehicleInputs { throttle: 0.5, ..VehicleInputs::default() }, &env);
        }
        let went = c.position.z - z0;
        println!("{name}: {went:.2} m up 10 % in 2 s at half throttle");
        assert!(went > 2.0, "{name}: only {went:.2} m");
    }
}
