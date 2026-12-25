//! V4's rigid body and its contacts with the road: where each force acts, and that nothing blows up when the car is
//! not on its wheels.

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::{CarPhysicsConfig, FuelTank};
use lc_sim::vehicle::body_ground::{FRONT_WING, SPLITTER, V4Underside};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{Vec3, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};

const DT: f64 = 0.002;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

fn car(config: CarPhysicsConfig, v0: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

/// Lifts the whole car, hubs and all, by `dy`.
fn lift(c: &mut VehiclePhysics, dy: f64) {
    c.position.y += dy;
    for w in &mut c.wheels {
        w.hub_y += dy;
        w.hardpoint_world.y += dy;
    }
}

// ---- a car past 90°

/// Rolling over in the air, nothing touching, each hub stays on its suspension: nothing but gravity, the springs and
/// the air act, so no travel can pass a few centimetres beyond the stops.
#[test]
fn a_car_rolling_over_in_the_air_keeps_its_wheels() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (name, cfg) in CARS {
        let mut c = car(cfg(), 0.0, &flat);
        lift(&mut c, 60.0);
        c.angular_velocity.set(0.0, 0.0, 4.0);
        let mut least_up = 1.0f64;
        let mut most_travel = 0.0f64;
        for _ in 0..1250 {
            c.step(DT, &VehicleInputs::default(), &env);
            least_up = least_up.min(c.ey.y);
            for w in &c.wheels {
                assert!(w.compression.is_finite() && w.hub_vy.is_finite(), "{name}: not a number at {} up", c.ey.y);
                most_travel = most_travel.max(w.compression.abs());
            }
        }
        assert!(least_up < -0.99, "{name}: only rolled to {least_up}");
        assert!(most_travel < 0.25, "{name}: a hub travelled {most_travel} m");
    }
}

// ---- where a patch's force acts

/// A road falling away to the car's left (+x) at `slope` (rise over run).
struct Bank {
    flat: FlatGroundQuery,
    slope: f64,
}

impl GroundQuery for Bank {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let hit = self.flat.query(x, z, probe_y, out);
        let l = (1.0 + self.slope * self.slope).sqrt();
        out.height -= self.slope * x;
        (out.nx, out.ny, out.nz) = (self.slope / l, 1.0 / l, 0.0);
        hit
    }
}

/// Runs `c` for `steps` steps on a level road with gravity leaning `lean` radians to the car's left: to the car the same
/// thing as a road banked by `lean`. The step's own gravity is straight down, so each step first gives the car the rest.
fn step_leaning(c: &mut VehiclePhysics, lean: f64, inp: &VehicleInputs, env: &VehicleEnv) {
    let (side, up) = (9.81 * det64::sin(lean) * DT, 9.81 * (1.0 - det64::cos(lean)) * DT);
    c.velocity.x += side;
    c.velocity.y += up;
    for w in &mut c.wheels {
        w.hub_vy += up;
    }
    c.step(DT, inp, env);
}

/// A banked road is a level one with gravity leaning to the side, so the brakes must turn the car alike on both. With
/// each patch plumb below its wheel instead of square to the road, the braking force F acted h·tan θ downhill of the
/// centre of mass, a yaw moment F·h·tan θ out of nothing: the car pulled down the bank.
#[test]
fn braking_on_a_bank_turns_the_car_as_leaning_gravity_does() {
    let flat = FlatGroundQuery::new(0.0);
    let mut wrong = Vec::new();
    for (name, cfg) in CARS {
        for degrees in [6.0f64, 18.0] {
            let lean = degrees.to_radians();
            let bank = Bank { flat: FlatGroundQuery::new(0.0), slope: det64::tan(lean) };
            // Along the road, held straight, then on the brakes for a tenth of a second against off them: the yaw rate
            // (about the road's normal) and the speed the brakes made
            let braked = |banked: bool| {
                let env = VehicleEnv::ground(if banked { &bank } else { &flat });
                let step = |c: &mut VehiclePhysics, inp: &VehicleInputs| {
                    if banked { c.step(DT, inp, &env) } else { step_leaning(c, lean, inp, &env) };
                };
                let turning = |c: &VehiclePhysics| c.angular_velocity.dot(c.ey);
                let mut c = car(cfg(), 45.0, if banked { &bank } else { &flat });
                let mut steer = 0.0;
                for _ in 0..1500 {
                    steer = (0.15 * c.position.x + c.ez.x + 0.1 * turning(&c)).clamp(-0.2, 0.2);
                    let throttle = (0.3 + 0.5 * (45.0 - c.velocity.z)).clamp(0.0, 1.0);
                    step(&mut c, &VehicleInputs { throttle, steer, ..Default::default() });
                }
                let (mut on, mut off) = (c.clone(), c);
                for _ in 0..50 {
                    step(&mut on, &VehicleInputs { brake: 0.35, steer, ..Default::default() });
                    step(&mut off, &VehicleInputs { steer, ..Default::default() });
                }
                (turning(&on) - turning(&off), off.velocity.z - on.velocity.z, on)
            };
            let ((on_bank, slowed, end), (leaning, ..)) = (braked(true), braked(false));
            // The yaw rate the false moment would make of the brakes' own push, with no tyre holding against it
            let false_turn = end.total_mass_kg * slowed * end.config.chassis.cg_height * bank.slope / end.inertia_body.y;
            let line = format!("{name} at {degrees}°: turned {on_bank:.4} rad/s, {leaning:.4} with gravity leaning; the false moment's {false_turn:.4}");
            println!("{line} (slowed by {slowed:.2} m/s)");
            assert!(slowed > 0.3, "{name} at {degrees}°: hardly braked ({slowed:.2} m/s)");
            if (on_bank - leaning).abs() > 0.1 * false_turn {
                wrong.push(line);
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

// ---- the wheels' spin

/// In the air the brakes and the engine can only trade spin between the wheels and the rest of the car: braking four
/// wheels that roll forward pitches the nose down by the angular momentum they lose.
#[test]
fn braking_the_wheels_in_the_air_pitches_the_nose_down() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (name, cfg) in CARS {
        // The wheels' spin, and the pitch momentum of the body with its hubs, which rise and fall on their own (kg m²/s,
        // + rolling forward and nose down, both about the car's left)
        let fly = |brake: f64| {
            let mut c = car(cfg(), 50.0, &flat);
            lift(&mut c, 60.0);
            for _ in 0..100 {
                c.step(DT, &VehicleInputs { brake, ..Default::default() }, &env);
            }
            let ch = &c.config.chassis;
            let (mut spin, mut pitch) = (0.0, c.angular_velocity.dot(c.ex) * c.inertia_body.x);
            for w in &c.wheels {
                spin += c.axles[usize::from(!w.is_front)].wheel_inertia * w.omega;
                let hub_kg = if w.is_front { ch.unsprung_mass_front } else { ch.unsprung_mass_rear };
                pitch -= hub_kg * w.hardpoint.z * (w.hub_vy - c.velocity.y);
            }
            (spin, pitch)
        };
        let ((rolling, free), (braked, nose_down)) = (fly(0.0), fly(1.0));
        let (lost, got) = (rolling - braked, nose_down - free);
        println!("{name}: the wheels lost {lost:.0} of {rolling:.0} kg m²/s, the car pitched by {got:.0}");
        assert!(lost > 0.5 * rolling, "{name}: the wheels still spin, {braked:.0} of {rolling:.0} kg m²/s");
        assert!((got - lost).abs() < 0.05 * lost, "{name}: the wheels lost {lost:.0} kg m²/s and the car pitched by {got:.0}");
    }
}

// ---- where the mass is

/// Round a steady turn the tyres' side forces act, taken together, through the car's centre of mass: that is what
/// turning steadily is. Fuel in a tank behind the car moves that centre back, and so more of the turn onto the rear.
#[test]
fn a_steady_turn_pulls_through_the_real_centre_of_mass() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    const FUEL_KG: f64 = 100.0;
    const TANK_Z_M: f64 = -1.2;
    for (name, cfg) in CARS {
        let centre = |fuel_kg: f64| {
            let mut config = cfg();
            config.chassis.fuel_tank = Some(FuelTank { y: -0.1, z: TANK_Z_M });
            let mut options = VehiclePhysicsOptions::new(config);
            options.air_density = Some(1.2);
            options.model = PhysicsModel::V4;
            let mut c = VehiclePhysics::new(options);
            c.set_fuel_mass(fuel_kg);
            c.compute_static_geometry();
            c.reset(0.0, 0.0, 0.0, 20.0, false, &flat, None);
            let (mut side, mut turn) = (0.0, 0.0);
            for step in 0..3000 {
                let forward = c.velocity.dot(c.ez);
                c.step(DT, &VehicleInputs { throttle: (0.2 + 0.4 * (20.0 - forward)).clamp(0.0, 1.0), steer: 0.25, ..Default::default() }, &env);
                if step >= 2500 {
                    for w in &c.wheels {
                        let (s, k) = det64::sin_cos(w.steer_rad);
                        let (across, along) = (w.fx * s + w.fy * k, w.fx * k - w.fy * s);
                        side += across;
                        turn += w.hardpoint.z * across - w.hardpoint.x * along + w.mz + w.mz_twist;
                    }
                }
            }
            let across_g = side / 500.0 / c.total_mass_kg / 9.80665;
            assert!(across_g.abs() > 0.3, "{name}: hardly turning, {across_g:.2} g");
            (turn / side, c.total_mass_kg)
        };
        let ((dry, dry_kg), (full, full_kg)) = (centre(0.0), centre(FUEL_KG));
        let want = (dry * dry_kg + FUEL_KG * TANK_Z_M) / full_kg;
        println!("{name}: the turn pulls {full:.3} m ahead of the axle balance, {want:.3} due ({dry:.3} empty)");
        assert!((full - want).abs() < 0.015, "{name}: the turn pulls {full:.3} m ahead of the axle balance, {want:.3} due ({dry:.3} empty)");
    }
}

// ---- the bump rubbers

/// A bump rubber isn't bonded to the damper: however fast the wheel leaves it, it can lose its push but never pull.
/// With every damper and inerter off, a corner in the rubber then carries at least what it carries at the rubber's
/// edge. The cars are packed to a centimetre of travel, for the LC26's plank to leave its rubbers something to do. They
/// stand on their own dampers first: without, a car is still bouncing when it is lifted, and lands on one wheel.
#[test]
fn a_bump_rubber_never_pulls_the_wheel_up() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (name, cfg) in CARS {
        let mut config = cfg();
        for axle in [&mut config.suspensions.front, &mut config.suspensions.rear] {
            (axle.bump_stop.range, axle.bump_stop.packer_gap) = (0.01, None);
        }
        let mut c = car(config, 0.0, &flat);
        c.ban_v4_inerters();
        for a in &mut c.axles {
            let d = &mut a.dampers;
            for m in [&mut d.base, &mut d.heave, &mut d.roll, &mut d.pitch] {
                (m.slow_bump, m.fast_bump, m.slow_rebound, m.fast_rebound) = (0.0, 0.0, 0.0, 0.0);
            }
        }
        lift(&mut c, 0.6);
        // Each corner's force at the rubber's edge on the way in, and the least it has inside on the way out
        let (mut edge, mut least) = ([0.0f64; 4], [f64::INFINITY; 4]);
        for _ in 0..500 {
            c.step(DT, &VehicleInputs::default(), &env);
            for (i, w) in c.wheels.iter().enumerate() {
                if w.bump_stop_travel > 0.0 && w.compression_vel > 0.0 && least[i].is_infinite() {
                    edge[i] = w.suspension_force;
                } else if w.bump_stop_travel < 0.0 && w.compression_vel < -0.05 {
                    least[i] = least[i].min(w.suspension_force);
                }
            }
        }
        println!("{name}: at the edge {edge:.0?} N, least inside {least:.0?} N");
        for i in 0..4 {
            assert!(edge[i] > 0.0 && least[i].is_finite(), "{name}: corner {i} never came back out of its rubber");
            assert!(least[i] > 0.97 * edge[i], "{name}: corner {i} fell to {:.0} N in its rubber, {:.0} N at its edge", least[i], edge[i]);
        }
    }
}

// ---- a car off its wheels

/// The ends of each of [`CARS`]' undersides, about as its drawn body has them (`lc-ai`'s `v4_underside`).
const UNDERSIDES: [V4Underside; 2] = [
    V4Underside { nose: [0.0, 0.06, 1.1], sill_front: [0.84, 0.05, -0.8], sill_rear: [0.31, 0.0, 1.1], tail: [0.28, 0.04, -0.16], nose_give: FRONT_WING },
    V4Underside { nose: [0.98, 0.006, 0.51], sill_front: [1.0, 0.0, -0.39], sill_rear: [1.0, 0.0, 0.4], tail: [0.62, 0.0, -0.83], nose_give: SPLITTER },
];

/// Turns the standing car about its length by `degrees`, `up` metres over the road. Its hubs stay where the engine keeps
/// a turned car's: under their hardpoints by their travel times how upright it is, at least 0.3 of it.
fn tip(c: &mut VehiclePhysics, degrees: f64, up: f64) {
    let (s, k) = det64::sin_cos(0.5 * degrees.to_radians());
    c.quaternion.set(0.0, 0.0, s, k);
    c.position.y += up;
    c.update_basis();
    for w in &mut c.wheels {
        let r = w.hardpoint.rotated(c.quaternion);
        let from_hub = w.hub_y - w.hardpoint_world.y;
        w.hardpoint_world.set(c.position.x + r.x, c.position.y + r.y, c.position.z + r.z);
        w.hub_y = w.hardpoint_world.y + from_hub * c.ey.y.max(0.3);
    }
}

/// The car's energy by its motion and height (J/kg).
fn energy(c: &VehiclePhysics) -> f64 {
    let (v, w) = (c.velocity, c.angular_velocity);
    let hubs = c.total_mass_kg - c.sprung_mass_kg;
    let i = c.inertia_body;
    let spin = i.x * w.dot(c.ex) * w.dot(c.ex) + i.y * w.dot(c.ey) * w.dot(c.ey) + i.z * w.dot(c.ez) * w.dot(c.ez);
    let rising: f64 = c.wheels.iter().map(|h| 0.25 * hubs * (0.5 * h.hub_vy * h.hub_vy + 9.80665 * h.hub_y)).sum();
    (0.5 * c.total_mass_kg * (v.x * v.x + v.z * v.z) + c.sprung_mass_kg * (0.5 * v.y * v.y + 9.80665 * c.position.y) + 0.5 * spin + rising)
        / c.total_mass_kg
}

/// Dropped from a metre up at any angle a car comes to rest on whatever is under it, never with more energy than it
/// began with. Upside down it lies on its roof, its centre of mass as far up as the roof is over it.
#[test]
fn a_car_dropped_at_any_angle_comes_to_rest_on_the_road() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (k, (name, cfg)) in CARS.into_iter().enumerate() {
        for (degrees, underside) in [0.0, 45.0, 85.0, 95.0, 135.0, 180.0].into_iter().flat_map(|d| [(d, None), (d, Some(UNDERSIDES[k]))]) {
            let mut c = car(cfg(), 0.0, &flat);
            c.set_v4_underside(underside);
            tip(&mut c, degrees, 1.0);
            let start = energy(&c);
            let mut most = start;
            for _ in 0..3000 {
                c.step(DT, &VehicleInputs::default(), &env);
                assert!(c.state_is_sane(), "{name} at {degrees}°: blew up");
                most = most.max(energy(&c));
            }
            println!("{name} at {degrees}°: {:+.2} J/kg at most, up {:.2}, centre {:.2} m up, {:.3} m/s, {:.3} rad/s", most - start, c.ey.y, c.position.y, c.velocity.length(), c.angular_velocity.length());
            // What the springs held is in no figure here: under 1 J/kg, 10 cm of fall
            assert!(most - start < 1.0, "{name} at {degrees}°: {:.1} J/kg out of nothing", most - start);
            assert!(c.velocity.length() < 0.1 && c.angular_velocity.length() < 0.1, "{name} at {degrees}°: still moving");
            let least_m = if degrees < 180.0 { 0.2 } else { 0.5 };
            assert!(c.position.y > least_m, "{name} at {degrees}°: its centre is {:.2} m up", c.position.y);
            assert!(degrees < 180.0 || c.ey.y < -0.9, "{name}: got up off its roof, {:.2} up", c.ey.y);
        }
    }
}

/// Bodywork on asphalt (Rose and Beauchamp, SAE 2009-01-0093).
const BODY_FRICTION: f64 = 0.5;

/// A car sliding on its roof slows as measured ones do, by the friction of bodywork on asphalt.
#[test]
fn a_car_on_its_roof_slides_as_bodywork_does() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (name, cfg) in CARS {
        let mut c = car(cfg(), 0.0, &flat);
        tip(&mut c, 180.0, 0.6);
        // Down on its roof first
        for _ in 0..1000 {
            c.step(DT, &VehicleInputs::default(), &env);
        }
        c.velocity.z = 15.0;
        for _ in 0..500 {
            c.step(DT, &VehicleInputs::default(), &env);
        }
        let slowed_g = (15.0 - c.velocity.z) / 9.80665;
        println!("{name}: {slowed_g:.3} g on its roof");
        assert!((slowed_g - BODY_FRICTION).abs() < 0.05, "{name}: slows at {slowed_g:.2} g, {BODY_FRICTION} due");
    }
}

/// Lets the car fall from `up` metres at 40 m/s with its nose `down` degrees down, and gives how deep the point `at` of
/// its body goes into the road, how much energy it has at most over what it began with (J/kg), and how fast it ends.
fn let_fall(c: &mut VehiclePhysics, up: f64, down: f64, at: Vec3) -> (f64, f64, f64) {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let (s, w) = det64::sin_cos(0.5 * down.to_radians());
    c.quaternion.set(s, 0.0, 0.0, w);
    c.position.y += up;
    c.update_basis();
    for w in &mut c.wheels {
        let r = w.hardpoint.rotated(c.quaternion);
        let from_hub = w.hub_y - w.hardpoint_world.y;
        w.hardpoint_world.set(c.position.x + r.x, c.position.y + r.y, c.position.z + r.z);
        w.hub_y = w.hardpoint_world.y + from_hub;
    }
    let start = energy(c);
    let (mut deepest, mut most) = (0.0f64, start);
    for _ in 0..1000 {
        c.step(DT, &VehicleInputs::default(), &env);
        assert!(c.state_is_sane());
        deepest = deepest.max(-(c.position.y + at.rotated(c.quaternion).y));
        most = most.max(energy(c));
    }
    (deepest, most - start, c.velocity.z)
}

/// A nose that comes down first is held by the road, not let through it: at least a fifth less deep than on the
/// plank alone, at a player's sub-steps and an AI car's alike, and without a push back that wasn't in the fall.
#[test]
fn a_nose_that_lands_first_is_held() {
    let flat = FlatGroundQuery::new(0.0);
    for (k, (name, cfg)) in CARS.into_iter().enumerate() {
        let u = UNDERSIDES[k];
        let [(alone, _, end_alone), (held, gained, end), (lite, ..)] = [(None, false), (Some(u), false), (Some(u), true)].map(|(underside, lite)| {
            let mut c = car(cfg(), 40.0, &flat);
            c.ai_lite_physics = lite;
            c.set_v4_underside(underside);
            let nose = Vec3::new(u.nose[0], c.floor_offset_y + u.nose[1], c.cg_to_front_m + u.nose[2]);
            let_fall(&mut c, 0.5, 10.0, nose)
        });
        println!("{name}: {:.0} mm deep on the plank alone, {:.0} with its nose ({:.0} as an AI car), {gained:+.1} J/kg, {end:.1} m/s ({end_alone:.1})", alone * 1e3, held * 1e3, lite * 1e3);
        assert!(held < 0.8 * alone, "{name}: {held:.3} m deep, {alone:.3} without");
        assert!((lite - held).abs() < 0.1 * held, "{name}: {lite:.3} m deep as an AI car, {held:.3} as a player's");
        assert!(gained < 1.0, "{name}: {gained:.1} J/kg out of nothing");
        assert!((end - end_alone).abs() < 0.5, "{name}: its nose is no brake, {end:.1} m/s left, {end_alone:.1} without");
    }
}

/// A floor driven in deeper than its plank's spring looks for the road is held there, not let go: a car down on its
/// rear wheels from two metres slams its front end no deeper than the suspension's stops leave it, and isn't thrown up.
#[test]
fn a_floor_driven_deep_is_held() {
    let flat = FlatGroundQuery::new(0.0);
    for (name, cfg) in CARS {
        let mut c = car(cfg(), 40.0, &flat);
        let front = Vec3::new(0.0, c.floor_offset_y, c.cg_to_front_m);
        let (deep, gained, _) = let_fall(&mut c, 2.0, -10.0, front);
        println!("{name}: front floor {:.0} mm deep, {gained:+.1} J/kg", deep * 1e3);
        assert!(deep < 0.08, "{name}: {deep:.3} m deep");
        assert!(gained < 1.0, "{name}: {gained:.1} J/kg out of nothing");
    }
}

/// Standing and driving on a level road a car is on its wheels: its underside changes nothing, to the bit.
#[test]
fn on_a_level_road_the_underside_stays_clear() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (k, (name, cfg)) in CARS.into_iter().enumerate() {
        let [a, b] = [None, Some(UNDERSIDES[k])].map(|u| {
            let mut c = car(cfg(), 40.0, &flat);
            c.set_v4_underside(u);
            for i in 0..1500 {
                let inp = VehicleInputs { throttle: if i < 700 { 0.6 } else { 0.0 }, brake: if i < 700 { 0.0 } else { 0.8 }, steer: 0.02, ..Default::default() };
                c.step(DT, &inp, &env);
            }
            [c.position.x, c.position.y, c.position.z, c.velocity.z].map(f64::to_bits)
        });
        assert_eq!(a, b, "{name}");
    }
}
