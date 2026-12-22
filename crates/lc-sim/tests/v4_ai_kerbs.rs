//! An AI car's wheels on a kerb against the player's: on V4 it reads the road under each hub at every sub-step, and
//! through the tyre's whole 3 × 5 patch where the road breaks from the slope it was on, so a kerb hits its tyres about
//! as hard as the player's. Read at every other step (4 ms, 16 cm at 144 km/h), a wheel was over the edge before the
//! car looked, and a rumble strip's teeth loaded it up to 1.8 times as hard.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};
use std::cell::Cell;

const DT: f64 = 0.002;
/// 144 km/h.
const SPEED_MS: f64 = 40.0;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

#[derive(Clone, Copy, Debug)]
enum Kerb {
    /// 50 mm up over 0.3 m, 1.5 m along, down over 0.3 m.
    Ramped,
    /// 25 mm sine teeth every 0.4 m, for 20 m.
    Rumble,
    /// None: a road easing into an 8 % climb.
    Hill,
}

/// A road along +z with a kerb across it from `z0`, counting its queries.
struct Road {
    kerb: Kerb,
    z0: f64,
    queries: Cell<usize>,
}

impl Road {
    fn height(&self, z: f64) -> f64 {
        let d = z - self.z0;
        match self.kerb {
            Kerb::Ramped => 0.05 * (d.min(2.1 - d) / 0.3).clamp(0.0, 1.0),
            Kerb::Rumble if (0.0..20.0).contains(&d) => 0.0125 * (1.0 - lc_math::det64::cos(d / 0.4 * core::f64::consts::TAU)),
            // Its slope is 0.08 sin(d / 25 m)
            Kerb::Hill if d > 0.0 => 0.08 * 25.0 * (1.0 - lc_math::det64::cos(d / 25.0)),
            _ => 0.0,
        }
    }
}

impl GroundQuery for Road {
    fn query(&self, _x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        self.queries.set(self.queries.get() + 1);
        let y = self.height(z);
        if y > probe_y {
            return false;
        }
        let slope = (self.height(z + 1e-4) - self.height(z - 1e-4)) / 2e-4;
        let l = (1.0 + slope * slope).sqrt();
        *out = GroundHit { height: y, ny: 1.0 / l, nz: -slope / l, ..GroundHit::default() };
        true
    }
    fn micro_texture(&self) -> bool {
        false
    }
}

/// A V4 car at [`SPEED_MS`] on the flat, as the player's or as an AI's.
fn rolling(config: CarPhysicsConfig, ai: bool) -> VehiclePhysics {
    let flat = FlatGroundQuery::new(0.0);
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, SPEED_MS, false, &flat, None);
    c.ai_lite_physics = ai;
    let env = VehicleEnv::ground(&flat);
    for _ in 0..250 {
        let throttle = (0.3 + 0.3 * (SPEED_MS - c.speed_ms())).clamp(0.0, 1.0);
        c.step(DT, &VehicleInputs { throttle, ..Default::default() }, &env);
    }
    c
}

/// The front tyres' peak load over their static one across `kerb`, and the road queries a step made.
fn cross(config: CarPhysicsConfig, ai: bool, kerb: Kerb) -> (f64, f64) {
    let mut c = rolling(config, ai);
    let road = Road { kerb, z0: c.position.z + 6.0, queries: Cell::new(0) };
    let env = VehicleEnv::ground(&road);
    let rest = c.static_corner_load(true);
    let mut peak = 0.0f64;
    for _ in 0..500 {
        c.step(DT, &VehicleInputs { throttle: 0.25, ..Default::default() }, &env);
        peak = peak.max(c.wheels[0].fz).max(c.wheels[1].fz);
    }
    #[allow(clippy::cast_precision_loss)]
    let queries = road.queries.get() as f64 / 500.0;
    (peak / rest, queries)
}

#[test]
fn a_kerb_loads_an_ai_cars_tyres_as_the_players() {
    let mut fails = Vec::new();
    for (name, config) in CARS {
        for kerb in [Kerb::Ramped, Kerb::Rumble] {
            let ((player, _), (ai, _)) = (cross(config(), false, kerb), cross(config(), true, kerb));
            println!("{name} {kerb:?}: the player's front tyres peak at {player:.2} times their static load, an AI's at {ai:.2} (x{:.2})", ai / player);
            if ai > 1.25 * player {
                fails.push(format!("{name} {kerb:?}: {ai:.2} against the player's {player:.2}"));
            }
        }
    }
    assert!(fails.is_empty(), "an AI car's tyres are hit over 1.25 times as hard: {fails:?}");
}

#[test]
fn a_hill_is_no_kerb_to_an_ai_car() {
    for (name, config) in CARS {
        let (_, queries) = cross(config(), true, Kerb::Hill);
        println!("{name}: {queries:.2} road queries a step on the hill");
        // One under each hub at each of the two sub-steps and two under the floor; a patch is fifteen more
        assert!(queries < 10.1, "{name}: {queries:.2} queries a step: the patch runs on a hill");
    }
}
