//! V4 suspension: the closed-form double-wishbone solve, the axle's hubs with their heave inerter, implicit
//! dampers and packers, and the setup that scales them.
//!
//! **Kinematics.** Each axle's [`DoubleWishbone`] is built from the car's own hardpoints (with the setup's caster
//! moved in), at zero static camber and toe, because the car adds both separately. The kernel's coordinate is the
//! lower ball joint's rise, not the hub's. So a table of 129 lower-arm angles maps each one to its wheel-centre rise,
//! from one exact solve each, built once. A corner at compression `z` takes the angle linearly interpolated at `z`
//! and is then solved exactly at that angle: zero iterations, every link closed to round-off. The rack moves
//! `−d` on the left and `+d` on the right (each corner's `+x` is inboard). Camber, toe (its Ackermann and bump
//! steer from the links alone), kingpin inclination, caster, scrub, trail and the rack's leverage come straight
//! from the pose. The hub's and contact patch's motion per unit of bump (the anti-dive / anti-squat jacking vector)
//! come from the links' analytic velocity constraints.
//!
//! Some cars' data draws the links away from the static ride height. Such an axle has an offset `d`, how far above its
//! drawn position static ride holds the wheel centre (`VehiclePhysics::set_v4_ride_offset_m`), and a corner at
//! compression `z` takes the linkage at the rise `z + d`: its roll centre, camber, toe, anti-dive and rack ratio are the
//! ones the links have there. The camber and toe the links gain over `d` so belong to the pose at rest; the car's static
//! camber and toe are the drawn position's. The springs, stops and their progression stay functions of `z`.
//!
//! The car's data gives no spring mounts: its springs are wheel rates, and their progression per metre of wheel
//! travel is the car's `rocker_progressivity_per_m` (an AC car's `PROGRESSIVE_SPRING_RATE` over twice its wheel rate).
//! The motion ratio is that progression alone, as V3 has it. A pushrod's own geometric progression on top of it
//! counted the progression twice: on the Porsche 934's rear, 0.1 %/mm where the data gives 0.03 %/mm.
//!
//! **Hubs.** An axle's two hubs step together through [`HeaveAxle::step`]. Their effective mass matrix
//! `[[m_L + b/4, b/4], [b/4, m_R + b/4]]` carries the heave inerter's inertance `b`. Each corner's 4-way damper
//! (its slopes × MR², its knees ÷ MR, as the rocker sees them) and its bump rubber's damping are implicit, at their
//! secant slope. Everything else (springs, bump rubbers' and hard stops' elastic force, droop stops, the anti-roll
//! bar, the heave spring, packer and damper, the roll and pitch dampers, the links' jacking) is explicit, the same
//! forces the V3 car feels. The kernel's damping matrix is diagonal, so the axle-level heave, roll and pitch dampers
//! cannot go in it.
//!
//! The hubs are integrated absolutely; the kernel's velocity is the compression rate, against the body's hardpoint
//! at the sub-step's start. The inerter couples the hubs to the body through the hardpoints' vertical
//! acceleration, `(b/4)(a_L + a_R)` on each hub. That acceleration is the previous sub-step's, the one coupling
//! term the 2 × 2 solve cannot hold, because the body is not one of its unknowns. Its loop gain is bounded by
//! `(b/2)` over the axle's sprung mass. The body takes, at each hardpoint, exactly the force that changed its hub's
//! momentum: `link = fz − m (Δv/h + g)`.
//!
//! **Setup.** `heave_inerter_pct` scales an axle's inertance: `b = b_base · clamp(1 + pct/100, 0, 2)`. An axle
//! without a heave spring has `b_base = 0`, and only a positive setting adds `20 kg · pct/100` to it.
//! `damper_knee_pct` scales both knees of that axle's corner dampers by `clamp(1 + pct/100, 0.5, 2)`.
//!
//! **Base inertance.** An axle carrying a working heave spring (`heave_active` and a heave rate above 0: the
//! formula and prototype cars) gets 30 kg front and 35 kg rear. Every other axle gets none.
//!
//! **Chassis flex.** V4 uses the car's existing one-degree-of-freedom twist (`chassis_twist_rad`, stepped fully
//! implicitly). An unconfigured V4 car gets a default stiffness: 30 kN·m/° for a car with heave springs (a carbon
//! monocoque), 22 kN·m/° otherwise (a spaceframe), damped at stiffness / 110 s.

use lc_math::Vec3;

use crate::config::DamperSettingsUnits;
use crate::js;
use crate::kernels::inerter::{AxleInputs, AxleState, CornerParams, Damper4Way, HeaveAxle, Packer};
use crate::kernels::kinematics::{CornerPose, DoubleWishbone, WishboneHardpoints};
use crate::suspension_kinematics::{
    AxleKinematicsState, CornerKinematicsState, DoubleWishboneHardpoints, solve_axle_kinematics_3d, solve_corner_kinematics_3d,
};

/// Knots of the wheel-centre rise → lower-arm angle table.
pub const RISE_KNOTS: usize = 129;
/// The table spans the lower ball joint's rise over ±this (m).
pub const LBJ_RISE_RANGE_M: f64 = 0.13;
/// Base heave inertance of an axle with a heave spring, front and rear (kg) [est].
pub const HEAVE_INERTER_BASE_KG: [f64; 2] = [30.0, 35.0];
/// The inertance a +100 % setting gives an axle without a heave inerter (kg).
pub const HEAVE_INERTER_REF_KG: f64 = 20.0;
/// Default torsional stiffness of a carbon monocoque and of a spaceframe (N·m/°) [est].
pub const MONOCOQUE_TORSION_NM_PER_DEG: f64 = 30_000.0;
pub const SPACEFRAME_TORSION_NM_PER_DEG: f64 = 22_000.0;
/// Default torsional damping per unit of stiffness (s).
pub const TORSION_DAMPING_PER_STIFFNESS_S: f64 = 1.0 / 110.0;
/// The hardpoints' vertical acceleration the inerter passes on is held within this (m/s²): a reset or a wall's
/// correction moves the body by more than any ride does.
pub const BODY_ACC_LIMIT_MS2: f64 = 200.0;
/// The pushrod's lower end: this share of the way from the lower ball joint to the lower wishbone's pivot axis.
const PUSHROD_ARM_SHARE: f64 = 0.15;
const MR_NORM_RANGE: [f64; 2] = [0.85, 1.28];
const LEVERAGE_RANGE: [f64; 2] = [0.55, 1.65];

#[inline]
fn v3(a: [f64; 3]) -> Vec3 {
    Vec3::from_array(a)
}

/// The kernel's hardpoints for a V3 hardpoint set: the same links, a synthesised pushrod line, zero static camber
/// and toe.
#[must_use]
pub fn wishbone_hardpoints(hp: &DoubleWishboneHardpoints) -> WishboneHardpoints {
    let lbj = v3(hp.tyre_bottom);
    let ubj = v3(hp.tyre_top);
    let lower_mid = (v3(hp.car_bottom_front) + v3(hp.car_bottom_rear)) * 0.5;
    let spring_lower = lbj + (lower_mid - lbj) * PUSHROD_ARM_SHARE + Vec3::new(0.0, 0.02, 0.0);
    let spring_upper = Vec3::new(lower_mid.x - 0.05, ubj.y + 0.10, spring_lower.z);
    WishboneHardpoints {
        car_top_front: v3(hp.car_top_front),
        car_top_rear: v3(hp.car_top_rear),
        car_bottom_front: v3(hp.car_bottom_front),
        car_bottom_rear: v3(hp.car_bottom_rear),
        tyre_top: ubj,
        tyre_bottom: lbj,
        car_steer: v3(hp.car_steer),
        tyre_steer: v3(hp.tyre_steer),
        spring_lower,
        spring_upper,
        static_camber_rad: 0.0,
        static_toe_in_rad: 0.0,
    }
}

/// Solves `rows · x = rhs` (3 × 3) by Cramer's rule.
fn solve3(r: [Vec3; 3], rhs: [f64; 3]) -> Option<Vec3> {
    let n0 = r[1].cross(r[2]);
    let n1 = r[2].cross(r[0]);
    let n2 = r[0].cross(r[1]);
    let det = r[0].dot(n0);
    if det == 0.0 || !det.is_finite() {
        return None;
    }
    Some((n0 * rhs[0] + n1 * rhs[1] + n2 * rhs[2]) / det)
}

/// Angular velocity of a rigid body from two edges `a`, `b` from one point and their rates.
fn omega_from_edges(a: Vec3, va: Vec3, b: Vec3, vb: Vec3) -> Vec3 {
    let w_perp = a.cross(va) / a.length_sq();
    let axb = a.cross(b);
    let lambda = (vb - w_perp.cross(b)).dot(axb) / axb.length_sq();
    w_perp + a * lambda
}

/// The lower-arm angle at a wheel-centre rise `z` (clamped to the table), and the clamped rise.
fn theta_at(rise_m: &[f64; RISE_KNOTS], theta: &[f64; RISE_KNOTS], z: f64) -> (f64, f64) {
    let z = js::max(rise_m[0], js::min(rise_m[RISE_KNOTS - 1], z));
    // The knot at or below z: a fixed seven halvings over 129 knots
    let (mut a, mut b) = (0usize, RISE_KNOTS - 1);
    while b - a > 1 {
        let m = (a + b) / 2;
        if rise_m[m] <= z {
            a = m;
        } else {
            b = m;
        }
    }
    let t = (z - rise_m[a]) / (rise_m[b] - rise_m[a]);
    (theta[a] + (theta[b] - theta[a]) * t, z)
}

/// One axle's double wishbone and its wheel-centre rise table.
#[derive(Clone, Copy, Debug)]
pub struct WishboneAxleV4 {
    dw: DoubleWishbone,
    lca_axis: Vec3,
    /// Wheel-centre rise (m, strictly increasing) and lower-arm angle (rad) at each knot.
    rise_m: [f64; RISE_KNOTS],
    theta: [f64; RISE_KNOTS],
    /// The wheel centre's rise at compression 0 (m): how far above its drawn position static ride holds it.
    ride_m: f64,
    /// Rack travel per radian of the left wheel's steer (m/rad); 0 on an unsteered axle.
    rack_per_rad: f64,
    /// Toe change per metre of rack at compression 0.
    toe_per_rack0: f64,
    rocker_per_m: f64,
    /// Front-view chassis pivots of the upper and lower wishbones, `[x, y]`.
    upper_mid: [f64; 2],
    lower_mid: [f64; 2],
}

impl WishboneAxleV4 {
    /// The axle for a V3 hardpoint set whose wheel centre stands `ride_m` above where it is drawn at static ride;
    /// `None` for a strut or a linkage that does not close over the table's travel (the car then runs the V3 table for
    /// that axle).
    #[must_use]
    pub fn new(hp: &DoubleWishboneHardpoints, steered: bool, ride_m: f64) -> Option<Self> {
        if hp.is_strut {
            return None;
        }
        let whp = wishbone_hardpoints(hp);
        let dw = DoubleWishbone::new(whp)?;
        let lca_axis = (whp.car_bottom_rear - whp.car_bottom_front).try_normalize()?;
        let r = 0.33;
        let mut rise_m = [0.0; RISE_KNOTS];
        let mut theta = [0.0; RISE_KNOTS];
        for k in 0..RISE_KNOTS {
            #[allow(clippy::cast_precision_loss)]
            let s = k as f64 / (RISE_KNOTS - 1) as f64;
            let t = dw.lca_angle_for_lbj_rise(-LBJ_RISE_RANGE_M + 2.0 * LBJ_RISE_RANGE_M * s)?;
            let p = dw.solve(t, 0.0, r)?;
            if k > 0 && p.wheel_center.y <= rise_m[k - 1] {
                return None;
            }
            rise_m[k] = p.wheel_center.y;
            theta[k] = t;
        }
        let theta0 = if ride_m == 0.0 { 0.0 } else { theta_at(&rise_m, &theta, ride_m).0 };
        let p0 = dw.solve(theta0, 0.0, r)?;
        let rack_per_rad = if steered {
            // The left wheel's steer from a millimetre of rack outboard
            let pl = dw.solve(theta0, -0.001, r)?;
            let steer = -(pl.toe_in_rad - p0.toe_in_rad);
            if steer.abs() > 1e-6 { 0.001 / steer } else { 0.0 }
        } else {
            0.0
        };
        let ctm = (whp.car_top_front + whp.car_top_rear) * 0.5;
        let cbm = (whp.car_bottom_front + whp.car_bottom_rear) * 0.5;
        Some(Self {
            dw,
            lca_axis,
            rise_m,
            theta,
            ride_m,
            rack_per_rad,
            toe_per_rack0: p0.toe_per_rack,
            rocker_per_m: hp.rocker_progressivity_per_m,
            upper_mid: [ctm.x, ctm.y],
            lower_mid: [cbm.x, cbm.y],
        })
    }

    /// The kernel's linkage.
    #[must_use]
    pub const fn wishbone(&self) -> &DoubleWishbone {
        &self.dw
    }

    /// Rack travel per radian of the left wheel's steer (m/rad).
    #[must_use]
    pub const fn rack_per_rad(&self) -> f64 {
        self.rack_per_rad
    }

    /// The compressions the table covers (m).
    #[must_use]
    pub fn rise_range_m(&self) -> [f64; 2] {
        [self.rise_m[0] - self.ride_m, self.rise_m[RISE_KNOTS - 1] - self.ride_m]
    }

    /// The lower-arm angle at compression `z` (clamped to the table), and the wheel centre's rise from where it is drawn.
    #[must_use]
    pub fn theta_for_rise(&self, z: f64) -> (f64, f64) {
        theta_at(&self.rise_m, &self.theta, js::finite_or(z, 0.0) + self.ride_m)
    }

    /// The wheel centre's and the contact patch's (as a point of the upright) velocity per unit of lower-arm angle.
    fn bump_rates(&self, p: &CornerPose, rack_m: f64) -> Option<(Vec3, Vec3)> {
        let hp = self.dw.hardpoints();
        let d_lbj = self.lca_axis.cross(p.lbj - hp.car_bottom_front);
        let kp = p.ubj - p.lbj;
        let d_ubj = solve3([p.ubj - hp.car_top_front, p.ubj - hp.car_top_rear, kp], [0.0, 0.0, kp.dot(d_lbj)])?;
        let steer_in = hp.car_steer + Vec3::X * rack_m;
        let b = p.tro - p.lbj;
        let tu = p.tro - p.ubj;
        let d_tro = solve3([p.tro - steer_in, b, tu], [0.0, b.dot(d_lbj), tu.dot(d_ubj)])?;
        let w = omega_from_edges(kp, d_ubj - d_lbj, b, d_tro - d_lbj);
        let d_wc = d_lbj + w.cross(p.wheel_center - p.lbj);
        let d_c = d_wc + w.cross(p.contact - p.wheel_center);
        Some((d_wc, d_c))
    }

    /// One corner at compression `z` (m, + bump) and rack shift `rack_m` (m, along the corner's `+x`, inboard),
    /// on a tyre of loaded radius `loaded_radius_m`, into `out` (V3's fields and conventions). `None`, with `out`
    /// untouched, where the linkage cannot close.
    pub fn solve_corner(&self, z: f64, rack_m: f64, is_left: bool, loaded_radius_m: f64, out: &mut CornerKinematicsState) -> Option<CornerPose> {
        let (theta, zc) = self.theta_for_rise(z);
        let r = js::max(0.1, js::finite_or(loaded_radius_m, 0.33));
        let pose = self.dw.solve(theta, rack_m, r)?;
        let (d_wc, d_c) = self.bump_rates(&pose, rack_m)?;
        if d_wc.y.abs() < 1e-3 {
            return None;
        }
        let per = 1.0 / d_wc.y;
        let steer = if is_left { -pose.toe_in_rad } else { pose.toe_in_rad };
        out.tyre_top = pose.ubj.to_array();
        out.tyre_bottom = pose.lbj.to_array();
        out.dynamic_camber_delta_rad = pose.camber_rad;
        out.upright_camber_rad = pose.camber_rad;
        out.bump_steer_toe_in_rad = if rack_m == 0.0 { pose.toe_in_rad } else { 0.0 };
        out.road_steer_rad = steer;
        out.wheel_steer_rad = steer;
        out.kpi_rad = pose.kpi_rad;
        out.caster_rad = pose.caster_rad;
        out.caster_trail_m = pose.trail_m;
        out.scrub_radius_m = pose.scrub_m;
        out.kingpin_scrub_m = pose.scrub_m;
        out.kingpin_trail_m = pose.trail_m;
        // The data's wheel-rate progression (see the module notes)
        out.motion_ratio_norm = js::max(MR_NORM_RANGE[0], js::min(MR_NORM_RANGE[1], 1.0 + self.rocker_per_m * (zc - self.ride_m)));
        out.tie_rod_leverage_norm = if self.rack_per_rad != 0.0 && self.toe_per_rack0 != 0.0 {
            js::max(LEVERAGE_RANGE[0], js::min(LEVERAGE_RANGE[1], (pose.toe_per_rack / self.toe_per_rack0).abs()))
        } else {
            1.0
        };
        out.contact_inboard_per_bump = d_c.x * per;
        out.contact_forward_per_bump = d_c.z * per;
        out.hub_inboard_per_bump = d_wc.x * per;
        out.hub_forward_per_bump = d_wc.z * per;
        out.steer_hub_drop_m = if rack_m == 0.0 { 0.0 } else { zc - pose.wheel_center.y };
        // The front-view instant centre of the two wishbones
        let (ux, uy, lx, ly) = (pose.ubj.x, pose.ubj.y, pose.lbj.x, pose.lbj.y);
        let slope_u = (self.upper_mid[1] - uy) / js::max(0.1, self.upper_mid[0] - ux);
        let slope_l = (self.lower_mid[1] - ly) / js::max(0.1, self.lower_mid[0] - lx);
        out.fvic = if (slope_u - slope_l).abs() > 1e-4 {
            let icu = (ly - slope_l * lx - uy + slope_u * ux) / (slope_u - slope_l);
            [icu, uy + slope_u * (icu - ux)]
        } else {
            [1.6, 0.05]
        };
        out.svic_pitch_slope = 0.0;
        Some(pose)
    }

    /// Both corners at compressions `z` (m) and the driver's road-wheel angle `nominal_steer_rad` (+ left), with the
    /// axle's roll centre and anti-pitch slope as the V3 axle solve forms them. A corner whose linkage cannot close
    /// keeps its last solve. Returns how many corners closed.
    #[allow(clippy::too_many_arguments)]
    pub fn solve_axle(&self, z: [f64; 2], nominal_steer_rad: f64, track_width_m: f64, loaded_radius_m: [f64; 2], out: &mut AxleKinematicsState) -> usize {
        let rack = js::finite_or(nominal_steer_rad, 0.0) * self.rack_per_rad;
        let mut n = 0;
        if self.solve_corner(z[0], -rack, true, loaded_radius_m[0], &mut out.left).is_some() {
            n += 1;
        }
        if self.solve_corner(z[1], rack, false, loaded_radius_m[1], &mut out.right).is_some() {
            n += 1;
        }
        let (left, right) = (&out.left, &out.right);
        let half_track = 0.5 * track_width_m;
        let r_mean = 0.5 * (loaded_radius_m[0] + loaded_radius_m[1]);
        let slope_l = (left.fvic[1] + loaded_radius_m[0]) / js::max(0.25, left.fvic[0]);
        let slope_r = (right.fvic[1] + loaded_radius_m[1]) / js::max(0.25, right.fvic[0]);
        let denom = js::max(0.1, slope_l + slope_r);
        out.roll_centre_lat_offset_m = js::max(-0.18, js::min(0.18, half_track * ((slope_r - slope_l) / denom)));
        out.roll_centre_height_m = js::max(-0.02, js::min(r_mean * 0.65, (2.0 * half_track * slope_l * slope_r) / denom));
        out.anti_pitch_fraction = 0.5 * (left.contact_forward_per_bump + right.contact_forward_per_bump);
        n
    }
}

/// The wheels of a solid axle, from the arms that stand in for it (`VehiclePhysics::set_v4_solid_rear_axle`): square to
/// the axle, so to the road, however the body leans, and upright when both rise together. An arm to the axle's roll
/// centre holds its own wheel only, and leans it in as it rises. The two ends' fore-aft travel turns the axle: with its
/// links rising to the front the outer end goes back, and it steers out of the turn. `z`: the ends' compressions (m).
pub fn join_solid_axle(z: [f64; 2], track_width_m: f64, out: &mut AxleKinematicsState) {
    let (l, r) = (&mut out.left, &mut out.right);
    let camber = 0.5 * (l.upright_camber_rad - r.upright_camber_rad);
    let forward = 0.5 * (l.hub_forward_per_bump + r.hub_forward_per_bump);
    let steer = -forward * (z[0] - z[1]) / js::max(0.5, track_width_m);
    for (k, side) in [(l, 1.0), (r, -1.0)] {
        k.dynamic_camber_delta_rad = side * camber;
        k.upright_camber_rad = side * camber;
        k.bump_steer_toe_in_rad = -side * steer;
        k.road_steer_rad = steer;
        k.wheel_steer_rad = steer;
    }
}

/// What a solid axle's ends do (left, right: a compression or its rate) at its springs, `spring_base` of the way out from
/// the middle; and what the springs' forces there come to at its ends, by the same shares.
#[must_use]
pub fn solid_axle_at(spring_base: f64, ends: [f64; 2]) -> [f64; 2] {
    let (both, tilt) = (0.5 * (ends[0] + ends[1]), 0.5 * spring_base * (ends[0] - ends[1]));
    [both + tilt, both - tilt]
}

/// An axle's heave inertance (kg) from its base and the setup's `pct`.
#[must_use]
pub fn heave_inertance_kg(base_kg: f64, pct: f64) -> f64 {
    let pct = js::finite_or(pct, 0.0);
    if base_kg > 0.0 {
        base_kg * js::max(0.0, js::min(2.0, 1.0 + pct / 100.0))
    } else if pct > 0.0 {
        HEAVE_INERTER_REF_KG * js::min(1.0, pct / 100.0)
    } else {
        0.0
    }
}

/// The damper knees' scale for the setup's `pct`.
#[must_use]
pub fn damper_knee_scale(pct: f64) -> f64 {
    js::max(0.5, js::min(2.0, 1.0 + js::finite_or(pct, 0.0) / 100.0))
}

/// A corner's 4-way damper at the wheel: `base` at the shaft, knees `knee` / `rebound_knee` (m/s at the shaft)
/// scaled by `knee_scale`, through a rocker of motion ratio `mr` (force × mr at shaft speed × mr).
#[must_use]
pub fn corner_damper(base: &DamperSettingsUnits, knee: f64, rebound_knee: f64, mr: f64, knee_scale: f64) -> Damper4Way {
    let m = js::max(0.05, mr);
    let m2 = m * m;
    Damper4Way {
        bump_slow: m2 * base.slow_bump,
        bump_fast: m2 * base.fast_bump,
        bump_knee_ms: js::max(1e-4, knee * knee_scale / m),
        rebound_slow: m2 * base.slow_rebound,
        rebound_fast: m2 * base.fast_rebound,
        rebound_knee_ms: js::max(1e-4, rebound_knee * knee_scale / m),
    }
}

/// The default torsional stiffness (N·m/°) of a V4 car whose data gives none.
#[must_use]
pub const fn default_torsion_nm_per_deg(has_heave_spring: bool) -> f64 {
    if has_heave_spring { MONOCOQUE_TORSION_NM_PER_DEG } else { SPACEFRAME_TORSION_NM_PER_DEG }
}

/// One sub-step of an axle's two hubs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HubAxleStep {
    /// Each hub's mass (kg), the belt's taken out.
    pub hub_kg: [f64; 2],
    /// Each corner's compression (m) and its rate (m/s).
    pub compression: [f64; 2],
    pub compression_vel: [f64; 2],
    /// The explicit forces on each hub along its stroke (N, + up).
    pub force_n: [f64; 2],
    /// The corners' dampers and bump rubbers (their damping; elastic force is in `force_n`).
    pub damper: [Damper4Way; 2],
    pub packer: [Packer; 2],
    /// The heave inerter (kg).
    pub inertance_kg: f64,
}

/// Steps an axle's hubs over `h`: the compression rates at its end, against the hardpoints' velocities at its start.
#[must_use]
pub fn step_hub_axle(s: &HubAxleStep, h: f64) -> [f64; 2] {
    let corner = |i: usize| CornerParams { unsprung_kg: s.hub_kg[i], spring_k: 0.0, tyre_k: 0.0, damper: s.damper[i], packer: s.packer[i] };
    let axle = HeaveAxle { corners: [corner(0), corner(1)], inertance_kg: js::max(0.0, s.inertance_kg) };
    let mut st = AxleState { x: s.compression, v: s.compression_vel };
    axle.step(&mut st, &AxleInputs { road_m: [0.0; 2], force_n: s.force_n }, h);
    st.v
}

/// The V4 suspension's setup.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct V4SuspensionSetup {
    /// Heave inerter, front and rear (%, −100…100).
    pub heave_inerter_pct: [f64; 2],
    /// Corner damper knees, front and rear (%, −50…100).
    pub damper_knee_pct: [f64; 2],
}

/// The V4 suspension's state from one sub-step to the next.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct V4SuspensionDynamics {
    /// Each hardpoint's vertical velocity at the last sub-step's start (m/s); valid once a sub-step has run.
    pub hardpoint_vel_y_prev: [f64; 4],
    pub hardpoint_vel_valid: bool,
    /// Each hardpoint's vertical acceleration the inerter passed on last sub-step (m/s²).
    pub hardpoint_acc_y: [f64; 4],
    /// Each axle's inertance (kg) and the inerter's force on each of its hubs (N, + pushes the hubs up).
    pub inertance_kg: [f64; 2],
    pub inerter_force_n: [f64; 2],
}

/// An axle V4's wishbones cannot model (a strut) on the V3 table, its wheel centre `ride_m` above where it is drawn at
/// static ride.
#[derive(Clone, Debug)]
pub struct TableAxleV4 {
    hp: DoubleWishboneHardpoints,
    ride_m: f64,
}

impl TableAxleV4 {
    /// `hp` with its rack ratio measured at static ride.
    #[must_use]
    pub fn new(hp: &DoubleWishboneHardpoints, ride_m: f64) -> Self {
        let mut hp = hp.clone();
        if ride_m != 0.0 {
            let mut s = CornerKinematicsState::default();
            hp.rack_travel_per_steer_rad = 1.0;
            hp.tie_rod_leverage_scale = Some(1.0);
            solve_corner_kinematics_3d(&hp, ride_m, 0.0, true, 0.33, &mut s);
            let (toe, lev) = (s.wheel_steer_rad, s.tie_rod_leverage_norm);
            let nudge_m = 0.001;
            solve_corner_kinematics_3d(&hp, ride_m, nudge_m, true, 0.33, &mut s);
            let nudged = s.wheel_steer_rad - toe;
            hp.rack_travel_per_steer_rad = if nudged.abs() > 1e-6 { nudge_m / nudged } else { 0.0 };
            hp.tie_rod_leverage_scale = if lev > 0.0 { Some(1.0 / lev) } else { None };
        }
        Self { hp, ride_m }
    }

    /// [`WishboneAxleV4::solve_axle`] on the V3 table.
    pub fn solve_axle(&self, z: [f64; 2], nominal_steer_rad: f64, track_width_m: f64, loaded_radius_m: [f64; 2], out: &mut AxleKinematicsState) {
        solve_axle_kinematics_3d(&self.hp, z[0] + self.ride_m, z[1] + self.ride_m, nominal_steer_rad, track_width_m, loaded_radius_m[0], loaded_radius_m[1], out);
        let mr = |z: f64| js::max(MR_NORM_RANGE[0], js::min(MR_NORM_RANGE[1], 1.0 + self.hp.rocker_progressivity_per_m * js::finite_or(z, 0.0)));
        if self.ride_m != 0.0 {
            // The springs' progression counts from static ride, not from where the links are drawn
            out.left.motion_ratio_norm = mr(z[0]);
            out.right.motion_ratio_norm = mr(z[1]);
        }
    }
}

/// One axle's linkage on V4.
#[derive(Clone, Debug)]
#[allow(clippy::large_enum_variant, reason = "two a car, built once")]
pub enum AxleV4 {
    /// On the closed-form wishbones.
    Wishbone(WishboneAxleV4),
    /// On the V3 table.
    Table(TableAxleV4),
}

impl AxleV4 {
    /// The axle for a V3 hardpoint set whose wheel centre stands `ride_m` above where it is drawn at static ride.
    #[must_use]
    pub fn new(hp: &DoubleWishboneHardpoints, steered: bool, ride_m: f64) -> Self {
        WishboneAxleV4::new(hp, steered, ride_m).map_or_else(|| Self::Table(TableAxleV4::new(hp, ride_m)), Self::Wishbone)
    }

    /// The axle's wishbones; `None` for one on the V3 table.
    #[must_use]
    pub const fn wishbone(&self) -> Option<&WishboneAxleV4> {
        match self {
            Self::Wishbone(a) => Some(a),
            Self::Table(_) => None,
        }
    }

    /// Both corners at compressions `z` (m) and the driver's road-wheel angle `nominal_steer_rad` (+ left).
    pub fn solve_axle(&self, z: [f64; 2], nominal_steer_rad: f64, track_width_m: f64, loaded_radius_m: [f64; 2], out: &mut AxleKinematicsState) {
        match self {
            Self::Wishbone(a) => {
                a.solve_axle(z, nominal_steer_rad, track_width_m, loaded_radius_m, out);
            }
            Self::Table(a) => a.solve_axle(z, nominal_steer_rad, track_width_m, loaded_radius_m, out),
        }
    }
}

/// The V4 suspension's built geometry.
#[derive(Clone, Debug)]
pub struct V4SuspensionParams {
    /// Front and rear.
    pub axles: [AxleV4; 2],
    /// Each axle's base heave inertance (kg).
    pub heave_inerter_base_kg: [f64; 2],
}

/// The V4 suspension on a car.
#[derive(Clone, Debug, Default)]
pub struct V4SuspensionState {
    /// Built on the first V4 sub-step, rebuilt after a change of hardpoints.
    pub params: Option<V4SuspensionParams>,
    pub setup: V4SuspensionSetup,
    pub dynamics: V4SuspensionDynamics,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Actuation;
    use crate::suspension_kinematics::{DoubleWishboneOptions, KinematicsGeometry, build_double_wishbone_hardpoints};

    /// Static ride 25 mm above the drawn position, or below it: at compression `z` the axle has the pose it has at
    /// `z + d` when drawn at ride height, the springs' progression stays `z`'s, and the wheel turns as the rack is told to.
    #[test]
    fn an_axle_drawn_off_its_ride_height_runs_the_links_from_there() {
        let gt3 = DoubleWishboneOptions { geometry: KinematicsGeometry::Gt3, ..DoubleWishboneOptions::default() };
        let strut = DoubleWishboneOptions { is_strut: true, ..DoubleWishboneOptions::default() };
        for opts in [gt3, strut] {
            let hp = build_double_wishbone_hardpoints(None, true, Some(Actuation::PushRod), &opts);
            let solve = |ax: &AxleV4, z: f64, steer: f64| {
                let mut o = AxleKinematicsState::default();
                ax.solve_axle([z, z], steer, 1.6, [0.33; 2], &mut o);
                o.left
            };
            let drawn = AxleV4::new(&hp, true, 0.0);
            assert_eq!(drawn.wishbone().is_none(), hp.is_strut);
            for d in [0.025, -0.025] {
                let ax = AxleV4::new(&hp, true, d);
                for z in [-0.05, -0.01, 0.0, 0.02, 0.06] {
                    let (a, b) = (solve(&ax, z, 0.0), solve(&drawn, z + d, 0.0));
                    let pose = |s: &CornerKinematicsState| [s.upright_camber_rad, s.wheel_steer_rad, s.contact_inboard_per_bump, s.contact_forward_per_bump, s.kpi_rad, s.caster_rad];
                    for (x, y) in pose(&a).into_iter().zip(pose(&b)) {
                        assert!((x - y).abs() < 1e-12, "strut {}, d {d}, z {z}: {a:?} against {b:?}", hp.is_strut);
                    }
                    assert!((a.motion_ratio_norm - solve(&drawn, z, 0.0).motion_ratio_norm).abs() < 1e-12, "strut {}, d {d}, z {z}", hp.is_strut);
                }
                let (straight, turned) = (solve(&ax, 0.0, 0.0), solve(&ax, 0.0, 0.002));
                assert!((turned.wheel_steer_rad - straight.wheel_steer_rad - 0.002).abs() < 2e-5, "strut {}, d {d}: turns {}", hp.is_strut, turned.wheel_steer_rad - straight.wheel_steer_rad);
                assert!((straight.tie_rod_leverage_norm - 1.0).abs() < 1e-12, "strut {}, d {d}: {}", hp.is_strut, straight.tie_rod_leverage_norm);
            }
        }
    }

    #[test]
    fn rise_table_is_exact_at_its_knots_and_closes_between() {
        let opts = DoubleWishboneOptions { geometry: KinematicsGeometry::Gt3, ..DoubleWishboneOptions::default() };
        let hp = build_double_wishbone_hardpoints(None, true, Some(Actuation::PushRod), &opts);
        let ax = WishboneAxleV4::new(&hp, true, 0.0).expect("closes");
        let mut out = CornerKinematicsState::default();
        for k in -40..=40 {
            let z = f64::from(k) * 0.001;
            let pose = ax.solve_corner(z, 0.0, true, 0.33, &mut out).expect("closes");
            assert!((pose.wheel_center.y - z).abs() < 2e-6, "z {z}: {}", pose.wheel_center.y);
            let worst = ax.wishbone().residuals(&pose, 0.0).iter().fold(0.0f64, |m, r| m.max(r.abs()));
            assert!(worst < 1e-12, "{worst}");
        }
        // Straight and static: no steer, no leverage change, no jacking from the steer
        let p = ax.solve_corner(0.0, 0.0, true, 0.33, &mut out).unwrap();
        assert!(p.toe_in_rad.abs() < 1e-12 && out.upright_camber_rad.abs() < 1e-12);
        assert!((out.motion_ratio_norm - 1.0).abs() < 1e-12 && (out.tie_rod_leverage_norm - 1.0).abs() < 1e-12);
    }

    #[test]
    fn setup_scales() {
        assert!((heave_inertance_kg(30.0, 50.0) - 45.0).abs() < 1e-12);
        assert_eq!(heave_inertance_kg(30.0, -100.0), 0.0);
        assert_eq!(heave_inertance_kg(0.0, -50.0), 0.0);
        assert_eq!(heave_inertance_kg(0.0, 0.0), 0.0);
        assert!((heave_inertance_kg(0.0, 50.0) - 10.0).abs() < 1e-12);
        assert!((damper_knee_scale(-80.0) - 0.5).abs() < 1e-12 && (damper_knee_scale(100.0) - 2.0).abs() < 1e-12);
    }
}
