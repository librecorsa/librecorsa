//! V4: a wheel that ends up under the ground (past the far edge of a hole in the mesh, at a step it can't climb, over one
//! layer and under another, rolled back onto its treads) is lifted out gently, and no ground throws a car. The tyre's spring
//! took the whole depth at once: 0.4 m of it is 200 kN, which threw a car 15 m up and onto its roof.

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};

const DT: f64 = 0.002;
const GRAVITY: f64 = 9.80665;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];
/// The most a tyre may push (kN): a car dropped 4 m onto a road loads one with 87.
const MOST_LOAD_KN: f64 = 90.0;
/// The most energy the ground may give a car over what lifts it onto higher ground (J/kg): a metre of height.
const MOST_GIVEN_J_KG: f64 = 10.0;
/// The fastest it may send one up (m/s): a half-metre step climbed at 15 m/s, no wheel held, sends one up at 6.2.
const MOST_RISE_MS: f64 = 7.0;

/// Ground whose surfaces at (x, z) are `at`'s, the highest one under the probe, on planes rising `grade` along +z.
struct Layers<F: Fn(f64, f64) -> [Option<f64>; 2]> {
    at: F,
    grade: f64,
}
impl<F: Fn(f64, f64) -> [Option<f64>; 2]> GroundQuery for Layers<F> {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let up = |h: f64| h + self.grade * z;
        let found = (self.at)(x, z).into_iter().flatten().map(up).filter(|h| *h <= probe_y).reduce(f64::max);
        let l = (1.0 + self.grade * self.grade).sqrt();
        found.is_some_and(|height| {
            *out = GroundHit { height, ny: 1.0 / l, nz: -self.grade / l, ..GroundHit::default() };
            true
        })
    }
    fn micro_texture(&self) -> bool {
        false
    }
}

/// A V4 car rolling at `ms` along +z on the flat, the player's or an AI's.
fn rolling(config: CarPhysicsConfig, ai: bool, ms: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, ms, false, ground, None);
    c.ai_lite_physics = ai;
    c
}

/// The car's energy by its motion and height (J/kg).
fn energy(c: &VehiclePhysics) -> f64 {
    let (v, w, i) = (c.velocity, c.angular_velocity, c.inertia_body);
    let spin = i.x * w.dot(c.ex) * w.dot(c.ex) + i.y * w.dot(c.ey) * w.dot(c.ey) + i.z * w.dot(c.ez) * w.dot(c.ez);
    0.5 * v.dot(v) + 0.5 * spin / c.total_mass_kg + GRAVITY * c.position.y
}

/// The whole car, hubs and all, moved up by `dy` and turned by `degrees` about +Z.
fn place(c: &mut VehiclePhysics, dy: f64, degrees: f64) {
    let (s, k) = det64::sin_cos(0.5 * degrees.to_radians());
    c.quaternion.set(0.0, 0.0, s, k);
    c.position.y += dy;
    c.update_basis();
    for w in &mut c.wheels {
        let r = w.hardpoint.rotated(c.quaternion);
        let from_hub = w.hub_y - w.hardpoint_world.y;
        w.hardpoint_world.set(c.position.x + r.x, c.position.y + r.y, c.position.z + r.z);
        w.hub_y = w.hardpoint_world.y + from_hub * c.ey.y.max(0.3);
        w.contact_y = f64::NAN;
    }
}

/// What a run did: the most a tyre pushed (kN), the most energy the car had over its first (J/kg), its fastest rise
/// (m/s), and whether a wheel was held.
struct Run {
    load_kn: f64,
    given: f64,
    rise_ms: f64,
    held: bool,
}

/// Rolls `c` on for `seconds` with no pedal pressed.
fn roll(c: &mut VehiclePhysics, ground: &dyn GroundQuery, seconds: f64) -> Run {
    let env = VehicleEnv::ground(ground);
    let start = energy(c);
    let mut r = Run { load_kn: 0.0, given: 0.0, rise_ms: 0.0, held: false };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    for _ in 0..(seconds / DT) as usize {
        c.step(DT, &VehicleInputs::default(), &env);
        assert!(c.state_is_sane(), "blew up at z {:.1}", c.position.z);
        r.load_kn = c.wheels.iter().fold(r.load_kn, |m, w| m.max(w.fz / 1e3));
        r.given = r.given.max(energy(c) - start);
        r.rise_ms = r.rise_ms.max(c.velocity.y);
        r.held |= c.v4.sunk.iter().any(|s| *s);
    }
    r
}

/// Which of the car's wheels a piece of ground lies under: a pad a metre long under one side is one wheel at a time.
const UNDER: [&str; 3] = ["one wheel", "one side", "the car"];
fn covers(under: usize, x: f64, d: f64) -> bool {
    match under {
        0 => x > 0.0 && (0.0..1.0).contains(&d),
        1 => x > 0.0 && d > 0.0,
        _ => d > 0.0,
    }
}

/// Every case: `run` gives the run and how far up the ground lifts the car (m).
fn check(
    what: &str,
    cases: &[f64],
    speeds: &[f64],
    run: impl Fn(CarPhysicsConfig, bool, usize, f64, f64) -> Run,
    lift: impl Fn(f64) -> f64,
) {
    let mut fails = Vec::new();
    for (name, cfg) in CARS {
        for ai in [false, true] {
            for (under, where_) in UNDER.iter().enumerate() {
                for &d in cases {
                    for &ms in speeds {
                        let r = run(cfg(), ai, under, d, ms);
                        let given = r.given - GRAVITY * lift(d);
                        let line = format!(
                            "{name}{} {what} {d} m, {where_}, {ms} m/s: {:.0} kN, {given:.1} J/kg given, up at {:.1} m/s, held {}",
                            if ai { " (AI)" } else { "" },
                            r.load_kn,
                            r.rise_ms,
                            r.held
                        );
                        println!("{line}");
                        if r.load_kn > MOST_LOAD_KN || given > MOST_GIVEN_J_KG || r.rise_ms > MOST_RISE_MS {
                            fails.push(line);
                        }
                    }
                }
            }
        }
    }
    assert!(fails.is_empty(), "{} runs:\n{}", fails.len(), fails.join("\n"));
}

/// A step in the ground, from one a car climbs to one it drives under.
#[test]
fn no_step_throws_a_car() {
    check(
        "a step of",
        &[0.2, 0.5, 1.0, 2.0],
        &[1.0, 15.0, 60.0],
        |cfg, ai, under, up, ms| {
            let ground = Layers { at: |x, z| [Some(0.0), covers(under, x, z - 3.0).then_some(up)], grade: 0.0 };
            roll(&mut rolling(cfg, ai, ms, &ground), &ground, 2.0)
        },
        |up| up,
    );
}

/// A hole in the mesh with ground 0.7 m lower past it, long enough for the wheels to come back `depth` under that.
#[test]
fn no_hole_throws_a_car() {
    const DOWN: f64 = -0.7;
    check(
        "past a hole,",
        &[0.1, 0.2, 0.4, 0.8],
        &[5.0, 30.0, 60.0],
        |cfg, ai, under, depth, ms| {
            let long = ms * (2.0 * (depth - DOWN) / GRAVITY).sqrt();
            let ground = Layers {
                at: |x, z| {
                    let d = z - 3.0;
                    let hole = if under == 2 { d > 0.0 } else { x > 0.0 && d > 0.0 } && d < long;
                    [(!hole).then_some(if d > 0.0 && (x > 0.0 || under == 2) { DOWN } else { 0.0 }), None]
                },
                grade: 0.0,
            };
            roll(&mut rolling(cfg, ai, ms, &ground), &ground, 2.0)
        },
        |_| 0.0,
    );
}

/// A car that is under the ground with no contact before it (put back, a flashback, over the end of a lower layer, rolled
/// back onto its treads) comes up onto it: gently, and all the way.
#[test]
fn a_car_under_the_ground_is_lifted_onto_it() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        for ai in [false, true] {
            for ms in [0.0, 30.0, 80.0] {
                for (down, degrees) in [(0.2, 0.0), (0.4, 0.0), (0.6, 0.0), (0.0, 30.0), (0.2, 60.0), (0.0, 85.0)] {
                    let mut c = rolling(cfg(), ai, ms, &flat);
                    place(&mut c, -down, degrees);
                    let r = roll(&mut c, &flat, 3.0);
                    let given = r.given - GRAVITY * down;
                    let line = format!(
                        "{name}{} {down} m under, {degrees}°, {ms} m/s: {:.0} kN, {given:.1} J/kg given, up at {:.1} m/s, ends {:.2} m up",
                        if ai { " (AI)" } else { "" },
                        r.load_kn,
                        r.rise_ms,
                        c.position.y
                    );
                    println!("{line}");
                    assert!(r.load_kn < MOST_LOAD_KN && given < MOST_GIVEN_J_KG && r.rise_ms < MOST_RISE_MS, "{line}");
                    assert!(degrees > 0.0 || c.v4.sunk == [false; 4] && c.wheels.iter().all(|w| w.contact_y == 0.0), "{line}: still under it");
                }
            }
        }
    }
}

/// A car copied while its wheels are held (a snapshot, a flashback) goes on as the first one, bit for bit; one put back on
/// the road is held no more.
#[test]
fn a_held_wheel_survives_a_snapshot_and_not_a_reset() {
    let flat = FlatGroundQuery::new(0.0);
    let mut c = rolling(CarPhysicsConfig::amg_gt3(), false, 20.0, &flat);
    place(&mut c, -0.3, 0.0);
    roll(&mut c, &flat, 0.1);
    assert!(c.v4.sunk.iter().all(|s| *s));
    let mut copy = c.clone();
    roll(&mut c, &flat, 1.0);
    roll(&mut copy, &flat, 1.0);
    for (a, b) in [(c.position, copy.position), (c.velocity, copy.velocity), (c.angular_velocity, copy.angular_velocity)] {
        assert_eq!([a.x, a.y, a.z].map(f64::to_bits), [b.x, b.y, b.z].map(f64::to_bits));
    }
    place(&mut copy, -0.3, 0.0);
    roll(&mut copy, &flat, 0.1);
    copy.reset(0.0, 0.0, 0.0, 0.0, true, &flat, None);
    let r = roll(&mut copy, &flat, 1.0);
    assert!(!r.held && r.rise_ms < 0.2, "held {}, up at {:.2} m/s", r.held, r.rise_ms);
}

/// What a car really meets holds no wheel: falls of up to 4 m, a 12 cm kerb at 60 m/s, on the flat and on a 10 % climb.
/// The wheels run on the road again after it.
#[test]
fn falls_and_kerbs_hold_no_wheel() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        for ai in [false, true] {
            for up in [0.1, 0.5, 1.0, 2.0, 4.0] {
                for ms in [0.0, 50.0] {
                    let mut c = rolling(cfg(), ai, ms, &flat);
                    place(&mut c, up, 0.0);
                    assert!(!roll(&mut c, &flat, 1.5).held, "{name}: held after a fall of {up} m at {ms} m/s");
                }
            }
            for grade in [0.0, 0.1] {
                for one_side in [false, true] {
                    let kerb = |x: f64, z: f64| (20.0..20.6).contains(&z) && (x > 0.0 || !one_side);
                    let ground = Layers { at: |x, z| [Some(if kerb(x, z) { 0.12 } else { 0.0 }), None], grade };
                    let mut c = rolling(cfg(), ai, 60.0, &ground);
                    c.velocity.y = 60.0 * grade;
                    for w in &mut c.wheels {
                        w.hub_vy = 60.0 * grade;
                    }
                    let r = roll(&mut c, &ground, 1.5);
                    println!("{name} a 12 cm kerb on {grade}: {:.0} kN, held {}", r.load_kn, r.held);
                    let under = c.wheels.iter().map(|w| grade * w.hardpoint_world.z - w.contact_y).fold(f64::MIN, f64::max);
                    assert!(!r.held && under < 0.01, "{name}: held {}, {under:.3} m under a road climbing {grade}", r.held);
                }
            }
        }
    }
}
