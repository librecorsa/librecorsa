//! A barrier hit on a banked road (#507, Daytona's 30°): the wall stands square to the road, so a car climbing the
//! banking into it comes off along the road, not over the top. The V4 AMG on a plane, coasting into a 3 m wall on the
//! high side and on the low side, against the same hit on the flat.

use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::contact::WallQuery;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{Vec3, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{GroundHit, GroundQuery};

const DT: f64 = 0.002;
const G: f64 = 9.81;
/// tan 30°, the road's rise along +x.
const BANK: f64 = 0.577_350_269_189_625_8;
/// The wall's distance (m) from the car's line, to either side.
const WALL_M: f64 = 6.0;

/// A plane rising `rise` m per metre along +x.
struct Plane {
    rise: f64,
}

impl Plane {
    fn up_y(&self) -> f64 {
        1.0 / lc_math::det64::sqrt(1.0 + self.rise * self.rise)
    }
}

impl GroundQuery for Plane {
    fn query(&self, x: f64, _z: f64, _probe_y: f64, out: &mut GroundHit) -> bool {
        let up = self.up_y();
        *out = GroundHit { height: self.rise * x, nx: -self.rise * up, ny: up, nz: 0.0, ..GroundHit::default() };
        true
    }
}

/// One long wall along z, 3 m over the road where it stands.
struct Wall {
    segment: [f32; 6],
}

impl Wall {
    #[allow(clippy::cast_possible_truncation)]
    fn at(x: f64, road: &Plane) -> Self {
        let foot = road.rise * x;
        Self { segment: [x as f32, -100.0, x as f32, 900.0, (foot - 1.0) as f32, (foot + 3.0) as f32] }
    }
}

impl WallQuery for Wall {
    fn segments(&self) -> &[f32] {
        &self.segment
    }
    fn near(&self, _x: f64, _z: f64, _radius: f64, out: &mut [i32]) -> usize {
        out[0] = 0;
        1
    }
}

struct Hit {
    /// The furthest the centre of gravity got off the road (square to it) after the first touch, over where it was then
    /// (m). Before the touch a car set across a banking at speed finds its own ride height, wall or no wall.
    rise_m: f64,
    /// The furthest it got towards the wall's side (m).
    reach_m: f64,
    touched: bool,
    /// The car's kinetic and height energy at the first touch and its most from then on (J).
    energy_at_touch_j: f64,
    most_energy_after_j: f64,
}

fn energy_j(v: &VehiclePhysics) -> f64 {
    let spin = v.angular_velocity.rotated(v.quaternion.inverted());
    let i = v.inertia_body;
    0.5 * v.total_mass_kg * v.velocity.length_sq()
        + 0.5 * (i.x * spin.x * spin.x + i.y * spin.y * spin.y + i.z * spin.z * spin.z)
        + v.total_mass_kg * G * v.position.y
}

/// The car coasting at `speed` m/s, `toward` (+1: the plane's high side) a wall at `deg` to it.
fn hit(rise: f64, toward: f64, deg: f64, speed: f64) -> Hit {
    let road = Plane { rise };
    let wall = Wall::at(toward * WALL_M, &road);
    let mut v = VehiclePhysics::new(VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3()));
    // (heading +z is yaw 0; a positive yaw turns toward +x)
    v.reset(0.0, 0.0, toward * deg.to_radians(), speed, false, &road, None);
    let env = VehicleEnv { ground: &road, walls: Some(&wall), locate_progress: None, drs_eligible_at_detection: None, flaps_barred: None, ers_brake_ahead_at: None };
    let height = |p: Vec3| (p.y - road.rise * p.x) * road.up_y();
    let mut touched_at = 0.0;
    let mut out = Hit { rise_m: 0.0, reach_m: 0.0, touched: false, energy_at_touch_j: 0.0, most_energy_after_j: 0.0 };
    // 3 s: the hit and the whole of the flight it could throw the car on
    for _ in 0..1500 {
        let before = energy_j(&v);
        v.step(DT, &VehicleInputs::default(), &env);
        if v.wall_contact_now && !out.touched {
            out.touched = true;
            out.energy_at_touch_j = before;
            touched_at = height(v.position);
        }
        if out.touched {
            out.most_energy_after_j = out.most_energy_after_j.max(energy_j(&v));
            out.rise_m = out.rise_m.max(height(v.position) - touched_at);
        }
        out.reach_m = out.reach_m.max(toward * v.position.x);
    }
    out
}

#[test]
fn a_hit_on_a_banking_keeps_the_car_on_the_road() {
    let mut failed = Vec::new();
    for deg in [5.0, 10.0, 20.0] {
        let flat = hit(0.0, 1.0, deg, 72.0);
        assert!(flat.touched, "{deg}° on the flat never reaches the wall");
        for (side, toward) in [("high", 1.0), ("low", -1.0)] {
            let h = hit(BANK, toward, deg, 72.0);
            let tag = format!(
                "{side} side, {deg}°: rose {:.2} m (flat {:.2}), reached {:.2} m, energy {:.0} kJ at the touch, {:.0} kJ after",
                h.rise_m,
                flat.rise_m,
                h.reach_m,
                h.energy_at_touch_j / 1e3,
                h.most_energy_after_j / 1e3
            );
            eprintln!("{tag}");
            if !h.touched || h.rise_m > flat.rise_m + 0.1 || h.reach_m > WALL_M || h.most_energy_after_j > h.energy_at_touch_j * 1.001 {
                failed.push(tag);
            }
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}
