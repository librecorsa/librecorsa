//! V4: the bodywork against the road, for a car that is off its wheels. V3 has only the tyres and the plank under the
//! floor: a car past its side sinks through its own roof until the wheels' springs, still pushing on the ground, throw it
//! back up.
//!
//! Past [`BODY_LEAN_UP`] the body's corners (sills, waist and roof) stand on the road as rigid points: an impulse at each
//! that lets it go no deeper, with the friction of a car sliding on its bodywork, and no bounce, for the bodywork folds.
//! Past [`WHEEL_LEAN_UP`] a tyre no longer rolls on its tread, and carries nothing ([`VehiclePhysics::substep`]).
//!
//! An upright car meets the road with the ends of its underside ([`V4Underside`]): its splitter or front wing, its sills
//! and its tail, each a spring that gives way as the part does, over the plank between the axles. A car whose model gives
//! no sure heights for them has the plank alone. The plank's own spring looks for its road from
//! [`PLANK_PROBE_UP_M`] over it; driven in deeper, it is held here.

use super::helpers::{PLANK_DAMP, PLANK_FRICTION, PLANK_HALF_WIDTH_M, PLANK_PROBE_UP_M, PLANK_RATE};
use super::math3d::Vec3;
use super::state::VehiclePhysics;
use crate::js;
use lc_math::det64;
use lc_track::{GroundHit, GroundQuery};

/// The body meets the road with its up axis under this along the world's (45°), where a wheel still holds every corner
/// of it off a level road.
pub const BODY_LEAN_UP: f64 = 0.7;
/// A wheel carries the car with the body's up axis over this along the road's normal (78°). Beyond it the tyre lies on
/// its shoulder and the body on its side.
pub const WHEEL_LEAN_UP: f64 = 0.2;
/// Bodywork on asphalt: "a coefficient of friction of 0.5 may reasonably represent the available friction when a vehicle
/// body is sliding on asphalt" (Rose and Beauchamp, SAE 2009-01-0093).
pub const BODY_FRICTION: f64 = 0.5;
/// A car's height over its centre of gravity's [est: a GT3's 0.37 m in 1.24, a Formula 1 car's 0.28 in 0.95], and the
/// range it is kept in (m). No car's data gives its height; it only sets how high the centre rides upside down.
const HEIGHT_PER_CG: f64 = 1.0 / 0.30;
const HEIGHT_M: [f64; 2] = [0.9, 1.4];
/// The waist's height as a share of the way from the floor to the roof, and the roof's half width and half length as
/// shares of the body's [est].
const WAIST_SHARE: f64 = 0.5;
const ROOF_HALF_WIDTH_SHARE: f64 = 0.6;
const ROOF_HALF_LENGTH_SHARE: f64 = 0.25;
/// A point this deep is left there; deeper it is brought up at [`PUSH_OUT_PER_S`] of the depth a second, at most
/// [`PUSH_OUT_MS`].
const SLOP_M: f64 = 0.005;
const PUSH_OUT_PER_S: f64 = 10.0;
const PUSH_OUT_MS: f64 = 0.5;
/// The road is looked for from this far over a point (m).
const PROBE_UP_M: f64 = 1.0;
const POINTS: usize = 12;
const ITERATIONS: usize = 8;

/// What a part of the underside gives by (N/m), and how far it springs back from (m); past that it bends or breaks.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PartGive {
    pub rate: f64,
    pub springs_m: f64,
}

/// A splitter on its stays, each side: the WEC's test lets one give at most 15 mm under 8000 N in all
/// (decision WEC_2023_D0004, 1 February 2023), so this is the softest that passes. A diffuser's end is taken as the same
/// [est].
pub const SPLITTER: PartGive = PartGive { rate: 0.5 * 8000.0 / 0.015, springs_m: 0.015 };
/// A single-seater's front wing, each side: Formula 1's test lets it give at most 10 mm under 1000 N (2025).
pub const FRONT_WING: PartGive = PartGive { rate: 1000.0 / 0.010, springs_m: 0.010 };
/// A sill: the same WEC decision's test of the front skid block, at most 5 mm under 2500 N [analogue: a sill is the
/// floor's own edge].
const SILL: PartGive = PartGive { rate: 2500.0 / 0.005, springs_m: 0.005 };
/// What the parts take up of a blow while they spring (N·s/m) [est: 0.4 of critical for a splitter against the share of a
/// GT3 on it].
const UNDERSIDE_DAMP: f64 = 5_000.0;
/// Skid material on asphalt, as the plank's.
const UNDERSIDE_FRICTION: f64 = PLANK_FRICTION;
/// The road is looked for from this far over a point of the underside (m).
const UNDERSIDE_PROBE_UP_M: f64 = 0.5;
/// An AI car looks for the road under a point only where it is within this of the road under the wheel next to it, run
/// on to the point (m).
const UNDERSIDE_LITE_NEAR_M: f64 = 0.03;

/// Where an upright car's underside meets the road, on each side: `[across, over the floor, ahead]` (m) of the end of
/// its splitter or front wing and of its front sill, ahead of the front axle, then of its rear sill and of its tail,
/// ahead of the rear axle (a minus: behind).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct V4Underside {
    pub nose: [f64; 3],
    pub sill_front: [f64; 3],
    pub sill_rear: [f64; 3],
    pub tail: [f64; 3],
    /// What the nose gives by, each side: [`SPLITTER`] or [`FRONT_WING`].
    pub nose_give: PartGive,
}

/// A corner on the road.
#[derive(Clone, Copy, Default)]
struct Touch {
    /// From the centre of gravity, and the road's normal.
    r: Vec3,
    n: Vec3,
    /// The speed out of the road it is given.
    out_ms: f64,
    /// A spring's: the speed it gives by for each unit of impulse, and the most impulse it carries; 0 and no end for a
    /// rigid point.
    soft: f64,
    most: f64,
    friction: f64,
    /// Impulses so far.
    normal: f64,
    slide: Vec3,
}

impl VehiclePhysics {
    /// The body's corners, in its own frame.
    fn v4_body_corners(&self) -> [Vec3; POINTS] {
        let (mut half_w, mut front, mut rear) = (0.0f64, 0.0f64, 0.0f64);
        for p in &self.wall_probe_points {
            half_w = js::max(half_w, p.x.abs());
            front = js::max(front, p.z);
            rear = js::min(rear, p.z);
        }
        let cg = self.config.chassis.cg_height;
        let roof = js::max(HEIGHT_M[0], js::min(HEIGHT_M[1], cg * HEIGHT_PER_CG)) - cg;
        let floor = self.floor_offset_y;
        let (mid, half_l) = (0.5 * (front + rear), 0.5 * (front - rear));
        let mut out = [Vec3::ZERO; POINTS];
        for (k, p) in out.iter_mut().enumerate() {
            let (side, end) = (if k % 2 == 0 { 1.0 } else { -1.0 }, if k % 4 < 2 { 1.0 } else { -1.0 });
            *p = match k / 4 {
                0 => Vec3::new(side * half_w, floor, mid + end * half_l),
                1 => Vec3::new(side * half_w, floor + WAIST_SHARE * (roof - floor), mid + end * half_l),
                _ => Vec3::new(side * half_w * ROOF_HALF_WIDTH_SHARE, roof, mid + end * half_l * ROOF_HALF_LENGTH_SHARE),
            };
        }
        out
    }

    /// The body's change of speed and spin from an impulse `j` at `r` from the centre of gravity.
    fn v4_impulse(&self, r: Vec3, j: Vec3) -> (Vec3, Vec3) {
        let dv = Vec3::new(j.x / self.total_mass_kg, j.y / self.sprung_mass_kg, j.z / self.total_mass_kg);
        let mut dw = Vec3::ZERO;
        dw.cross_vectors(r, j);
        let mut to_body = self.quaternion;
        to_body.invert();
        dw.apply_quaternion(to_body);
        let i = self.inertia_body;
        dw.set(dw.x / i.x, dw.y / i.y, dw.z / i.z).apply_quaternion(self.quaternion);
        (dv, dw)
    }

    /// The mass the body puts against an impulse along the unit `d` at `r`, through a spring that gives by `soft`.
    fn v4_mass_along(&self, r: Vec3, d: Vec3, soft: f64) -> f64 {
        let (dv, dw) = self.v4_impulse(r, d);
        let mut at = Vec3::ZERO;
        at.cross_vectors(dw, r).add(dv);
        1.0 / (at.dot(d) + soft)
    }

    fn v4_push(&mut self, r: Vec3, j: Vec3) {
        let (dv, dw) = self.v4_impulse(r, j);
        self.velocity.add(dv);
        self.angular_velocity.add(dw);
    }

    /// The end of a V4 sub-step of `h`: the body against the road, on its corners while it leans and on the ends of its
    /// underside while it is upright.
    pub(super) fn v4_body_on_road(&mut self, h: f64, ground: &dyn GroundQuery) {
        if self.ey.y >= BODY_LEAN_UP {
            self.v4_underside_on_road(h, ground);
            self.v4_sunk_plank(h, ground);
            return;
        }
        let mut touches = [Touch::default(); POINTS];
        let mut n = 0;
        let mut hit = GroundHit::default();
        for corner in self.v4_body_corners() {
            let r = corner.rotated(self.quaternion);
            let p = Vec3::new(self.position.x + r.x, self.position.y + r.y, self.position.z + r.z);
            if !ground.query(p.x, p.z, p.y + PROBE_UP_M, &mut hit) {
                continue;
            }
            let depth = (hit.height - p.y) * hit.ny;
            if depth > 0.0 {
                let out_ms = js::min(PUSH_OUT_MS, PUSH_OUT_PER_S * js::max(0.0, depth - SLOP_M));
                touches[n] = Touch { r, n: Vec3::new(hit.nx, hit.ny, hit.nz), out_ms, most: f64::INFINITY, friction: BODY_FRICTION, ..Touch::default() };
                n += 1;
            }
        }
        self.v4_hold_touches(&mut touches[..n]);
    }

    /// The ends of an upright car's underside against the road. Each springs as far as its part does, on a spring and a
    /// damper solved with the body's speed at the end of the sub-step, so a stiff one can't ring. Deeper than that the
    /// part bends: it holds the body with as much more, but gives nothing back.
    fn v4_underside_on_road(&mut self, h: f64, ground: &dyn GroundQuery) {
        let Some(u) = self.v4_underside else { return };
        let axles = [self.cg_to_front_m, -self.cg_to_rear_m];
        let mut touches = [Touch::default(); 16];
        let mut n = 0;
        let mut hit = GroundHit::default();
        for ([x, y, z], axle, give) in [(u.nose, 0, u.nose_give), (u.sill_front, 0, SILL), (u.sill_rear, 1, SILL), (u.tail, 1, SPLITTER)] {
            for (side, sign) in [1.0, -1.0].into_iter().enumerate() {
                let r = Vec3::new(sign * x, self.floor_offset_y + y, axles[axle] + z).rotated(self.quaternion);
                let p = Vec3::new(self.position.x + r.x, self.position.y + r.y, self.position.z + r.z);
                if self.ai_lite_physics && self.v4_over_wheels_road(p, 2 * axle + side) > UNDERSIDE_LITE_NEAR_M {
                    continue;
                }
                if !ground.query(p.x, p.z, p.y + UNDERSIDE_PROBE_UP_M, &mut hit) {
                    continue;
                }
                let depth = (hit.height - p.y) * hit.ny;
                if depth <= 0.0 {
                    continue;
                }
                let held = Touch { r, n: Vec3::new(hit.nx, hit.ny, hit.nz), friction: UNDERSIDE_FRICTION, ..Touch::default() };
                let resist = UNDERSIDE_DAMP + h * give.rate;
                touches[n] = Touch { out_ms: give.rate * depth / resist, soft: 1.0 / (h * resist), most: h * give.rate * give.springs_m, ..held };
                n += 1;
                if depth > give.springs_m {
                    touches[n] = Touch { most: h * give.rate * (depth - give.springs_m), ..held };
                    n += 1;
                }
            }
        }
        self.v4_hold_touches(&mut touches[..n]);
    }

    /// How far `p` is over the road under wheel `i`, run on to it; under it by no end where the wheel has none.
    fn v4_over_wheels_road(&self, p: Vec3, i: usize) -> f64 {
        let w = &self.wheels[i];
        if !w.grounded {
            return f64::NEG_INFINITY;
        }
        let g = &w.ground;
        p.y - g.height + (g.nx * (p.x - w.hardpoint_world.x) + g.nz * (p.z - w.hardpoint_world.z)) / g.ny
    }

    /// A plank deeper in the road than its own spring looks for it, under both the road there and a wheel's beside it: held
    /// with what the spring would have grown to, brought up as the body's corners are, and never thrown out.
    fn v4_sunk_plank(&mut self, h: f64, ground: &dyn GroundQuery) {
        let pl = self.config.aero.plank.as_ref();
        let y = pl.map_or(self.floor_offset_y, |p| p.y);
        let ends = [pl.map_or(self.cg_to_front_m, |p| p.front_z), pl.map_or(-self.cg_to_rear_m, |p| p.rear_z)];
        // The wearing block's corners, else the plank's ends
        let (half_w, sides) = if self.config.aero.plank_physics.is_some() { (PLANK_HALF_WIDTH_M, 2) } else { (0.0, 1) };
        let mut touches = [Touch::default(); 4];
        let mut n = 0;
        let mut hit = GroundHit::default();
        for (axle, z) in ends.into_iter().enumerate() {
            for sign in [1.0, -1.0].into_iter().take(sides) {
                let r = Vec3::new(sign * half_w, y, z).rotated(self.quaternion);
                let p = Vec3::new(self.position.x + r.x, self.position.y + r.y, self.position.z + r.z);
                if js::min(self.v4_over_wheels_road(p, 2 * axle), self.v4_over_wheels_road(p, 2 * axle + 1)) > 0.0
                    || !ground.query(p.x, p.z, p.y + UNDERSIDE_PROBE_UP_M, &mut hit)
                {
                    continue;
                }
                let depth = hit.height - p.y;
                if depth <= PLANK_PROBE_UP_M {
                    continue;
                }
                let normal = Vec3::new(hit.nx, hit.ny, hit.nz);
                let mut v = Vec3::ZERO;
                v.cross_vectors(self.angular_velocity, r).add(self.velocity);
                touches[n] = Touch {
                    r,
                    n: normal,
                    out_ms: js::min(PUSH_OUT_MS, PUSH_OUT_PER_S * depth),
                    most: h * js::max(0.0, PLANK_RATE * depth * hit.ny - PLANK_DAMP * v.dot(normal)),
                    friction: PLANK_FRICTION,
                    ..Touch::default()
                };
                n += 1;
            }
        }
        self.v4_hold_touches(&mut touches[..n]);
    }

    /// Gives the body the impulses that hold `touches`, with their friction.
    fn v4_hold_touches(&mut self, touches: &mut [Touch]) {
        for _ in 0..ITERATIONS {
            for t in &mut *touches {
                let (r, normal) = (t.r, t.n);
                let mut v = Vec3::ZERO;
                v.cross_vectors(self.angular_velocity, r).add(self.velocity);
                let more = (t.out_ms - v.dot(normal) - t.soft * t.normal) * self.v4_mass_along(r, normal, t.soft);
                let total = js::min(t.most, js::max(0.0, t.normal + more));
                let mut j = normal;
                j.multiply_scalar(total - t.normal);
                t.normal = total;
                self.v4_push(r, j);
                // Friction: against the slide, at most its share of the push
                v.cross_vectors(self.angular_velocity, r).add(self.velocity);
                v.add_scaled_vector(normal, -v.dot(normal));
                let slide = det64::sqrt(v.length_sq());
                if slide > 1e-6 {
                    let mut dir = v;
                    dir.multiply_scalar(1.0 / slide);
                    let mut want = t.slide;
                    want.add_scaled_vector(dir, -slide * self.v4_mass_along(r, dir, 0.0));
                    let (size, most) = (det64::sqrt(want.length_sq()), t.friction * t.normal);
                    if size > most {
                        want.multiply_scalar(most / size);
                    }
                    let mut j = Vec3::ZERO;
                    j.sub_vectors(want, t.slide);
                    t.slide = want;
                    self.v4_push(r, j);
                }
            }
        }
    }
}
