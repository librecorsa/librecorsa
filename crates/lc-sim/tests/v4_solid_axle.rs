//! A solid rear axle on V4 (`VehiclePhysics::set_v4_solid_rear_axle`): its wheels stay square to the axle however the
//! body leans, and springs that stand inboard of the wheels hold the car up as they would at the wheels, but hold it
//! against roll by their own spread.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::suspension_kinematics::{AxleKinematicsState, DoubleWishboneOptions, build_double_wishbone_hardpoints};
use lc_sim::v4::suspension_v4::{AxleV4, join_solid_axle, solid_axle_at};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;

/// Arms that meet on the centreline of a car of [`TRACK_M`], 40 mm under its wheel centres, and rise to the front.
const LINKS: [[f64; 3]; 8] = [
    [0.45, -0.0044, 0.1],
    [0.45, -0.0174, -0.1],
    [0.45, -0.0378, 0.1],
    [0.45, -0.0508, -0.1],
    [0.05, 0.05, 0.0],
    [0.05, -0.05, 0.0],
    [0.45, -0.0341, -0.1],
    [0.05, 0.0, -0.1],
];
const TRACK_M: f64 = 1.302;

/// Both wheels up together: upright and straight, where each on its own arm leans in. One up and one down: each leans by
/// the angle between the axle and the body, so that they stand square to the road under a body that rolls by it; and with
/// links that rise to the front the end that goes up goes back, which steers the axle to its side.
#[test]
fn the_wheels_stay_square_to_the_axle() {
    let hp = build_double_wishbone_hardpoints(Some(&LINKS), false, None, &DoubleWishboneOptions::default());
    let ax = AxleV4::new(&hp, false, 0.0);
    assert!(ax.wishbone().is_some(), "the arms close");
    let solve = |z: [f64; 2]| {
        let mut own = AxleKinematicsState::default();
        ax.solve_axle(z, 0.0, TRACK_M, [0.29; 2], &mut own);
        let mut joined = own;
        join_solid_axle(z, TRACK_M, &mut joined);
        (own, joined)
    };
    for z in [-0.04, -0.01, 0.0, 0.02, 0.05] {
        let (own, k) = solve([z, z]);
        assert!(own.left.upright_camber_rad.abs() > 0.7 * z.abs() / (0.5 * TRACK_M), "an arm of its own leans at {z} m: {}", own.left.upright_camber_rad);
        for c in [&k.left, &k.right] {
            assert_eq!((c.upright_camber_rad.abs(), c.road_steer_rad.abs(), c.bump_steer_toe_in_rad.abs()), (0.0, 0.0, 0.0), "both at {z} m");
        }
    }
    for z in [-0.03, -0.01, 0.01, 0.03] {
        let (_, k) = solve([z, -z]);
        let tilt = 2.0 * z / TRACK_M;
        // The left wheel up: its top goes in, the other's out
        assert!((k.left.upright_camber_rad + tilt).abs() < 0.03 * tilt.abs(), "{z} m: {} on an axle tilted {tilt}", k.left.upright_camber_rad);
        assert_eq!(k.right.upright_camber_rad, -k.left.upright_camber_rad);
        assert_eq!(k.right.road_steer_rad, k.left.road_steer_rad);
        assert!(k.left.road_steer_rad * z > 0.0 && k.left.road_steer_rad.abs() < 0.2 * tilt.abs(), "{z} m: steers {}", k.left.road_steer_rad);
    }
}

/// What the springs do is worked out where they stand, so no work is lost on the way: the same force for both up together,
/// `spring_base²` of the roll moment for one up and one down.
#[test]
fn forces_at_the_springs_do_the_same_work_at_the_wheels() {
    let k = 20_000.0;
    for s in [0.0, 0.61, 1.0] {
        for z in [[0.03, 0.03], [0.03, -0.03], [0.05, -0.01]] {
            let at = solid_axle_at(s, z);
            let f = solid_axle_at(s, [k * at[0], k * at[1]]);
            assert!((f[0] * z[0] + f[1] * z[1] - k * (at[0] * at[0] + at[1] * at[1])).abs() < 1e-9, "{s} {z:?}");
            assert!((f[0] + f[1] - k * (z[0] + z[1])).abs() < 1e-9, "{s} {z:?}: {f:?}");
            assert!((f[0] - f[1] - s * s * k * (z[0] - z[1])).abs() < 1e-9, "{s} {z:?}: {f:?}");
        }
    }
}

/// The GT3 on a solid rear axle, 2 s into a steady turn at 30 m/s: the load its two rear tyres carry together, and how
/// much more the outer one has.
fn in_a_turn(spring_base: f64) -> [f64; 2] {
    let flat = FlatGroundQuery::default();
    let env = VehicleEnv::ground(&flat);
    let mut options = VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3());
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.set_v4_solid_rear_axle(Some(spring_base));
    c.reset(0.0, 0.0, 0.0, 30.0, false, &flat, None);
    let mut mean = [0.0; 2];
    for k in 0..1500 {
        let speed = c.speed_ms();
        let i = VehicleInputs { throttle: (0.3 + 0.5 * (30.0 - speed)).clamp(0.0, 1.0), steer: if k < 500 { 0.0 } else { 0.08 }, ..Default::default() };
        c.step(DT, &i, &env);
        if k >= 1250 {
            let [l, r] = [c.wheels[2].fz, c.wheels[3].fz];
            mean = [mean[0] + (l + r) / 250.0, mean[1] + (l - r) / 250.0];
        }
    }
    let ay = c.angular_velocity.y.abs() * c.speed_ms();
    assert!(ay > 5.0, "the car turns: {ay} m/s²");
    mean
}

#[test]
fn springs_further_in_carry_the_car_and_leave_more_of_the_roll_to_the_front() {
    let [at_wheels, inboard] = [in_a_turn(1.0), in_a_turn(0.6)];
    assert!((inboard[0] / at_wheels[0] - 1.0).abs() < 0.02, "together {:.0} N against {:.0}", inboard[0], at_wheels[0]);
    let (a, b) = (at_wheels[1].abs(), inboard[1].abs());
    assert!(b < 0.95 * a && b > 0.4 * a, "outer over inner {b:.0} N against {a:.0}");
}
