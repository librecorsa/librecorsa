//! 3D suspension kinematics in the wheel-reference hardpoint frame
//! `[x_inboard, y_up, z_fwd]`, origin at the static wheel centre (the frame of
//! `src/lib/sim/suspension-kinematics.ts`).
//!
//! **Double wishbone, zero iterations.**
//! 1. The lower ball joint (LBJ) turns with the lower wishbone about its chassis hinge
//!    axis (`car_bottom_front → car_bottom_rear`): Rodrigues rotation by the arm angle.
//! 2. The upper ball joint (UBJ) is the closed-form intersection of three spheres:
//!    the two upper-arm links from `car_top_front`/`car_top_rear`, and the upright
//!    (kingpin) length from the LBJ.
//! 3. The tie-rod outer joint (TRO) is the intersection of the tie-rod sphere from
//!    `car_steer + rack_shift·x̂` with the steering arm's distances to the LBJ and UBJ.
//!
//! Each intersection has two mirror solutions; the side is fixed once from the static
//! geometry, so the solver can never jump to the mirror branch. The upright pose
//! follows from the three joints; camber, toe (Ackermann and bump steer come out of
//! the geometry), kingpin inclination, caster, scrub, trail, spring motion ratio and
//! the rack's virtual-work sensitivities come from closed forms and analytic
//! constraint derivatives (3×3 Cramer solves), with no finite differences.
//!
//! **Five-link.** No closed form exists, so the upright pose (6 DOF) is solved from
//! the five link lengths plus the wheel-centre height by exactly
//! [`MultiLink::ITERATIONS`] Newton steps with the analytic Jacobian, warm-started from
//! the previous substep's pose.

use lc_math::{det64, rodrigues_rotate_sc, sphere3_intersect, Quat, Sphere3Pair, Vec3};

/// Double-wishbone hardpoints, `[x_inboard, y_up, z_fwd]` from the static wheel
/// centre, metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WishboneHardpoints {
    /// Upper wishbone front chassis pivot.
    pub car_top_front: Vec3,
    /// Upper wishbone rear chassis pivot.
    pub car_top_rear: Vec3,
    /// Lower wishbone front chassis pivot.
    pub car_bottom_front: Vec3,
    /// Lower wishbone rear chassis pivot.
    pub car_bottom_rear: Vec3,
    /// Upper ball joint.
    pub tyre_top: Vec3,
    /// Lower ball joint.
    pub tyre_bottom: Vec3,
    /// Tie-rod (or toe-link) inner joint at zero rack shift.
    pub car_steer: Vec3,
    /// Tie-rod outer joint on the steering arm.
    pub tyre_steer: Vec3,
    /// Spring/pushrod lower mount, rigid with the lower wishbone.
    pub spring_lower: Vec3,
    /// Spring/pushrod upper mount on the chassis (direct acting).
    pub spring_upper: Vec3,
    /// Static camber, rad (negative = top inboard).
    pub static_camber_rad: f64,
    /// Static toe, rad (+ = toe-in).
    pub static_toe_in_rad: f64,
}

/// Number of distance constraints a double-wishbone pose satisfies.
pub const WISHBONE_CONSTRAINTS: usize = 8;

/// Names of the eight constraints, in [`DoubleWishbone::residuals`] order.
pub const WISHBONE_CONSTRAINT_NAMES: [&str; WISHBONE_CONSTRAINTS] = [
    "lower arm front",
    "lower arm rear",
    "upper arm front",
    "upper arm rear",
    "upright (kingpin)",
    "tie rod",
    "steering arm to LBJ",
    "steering arm to UBJ",
];

/// Solved corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CornerPose {
    /// Lower ball joint.
    pub lbj: Vec3,
    /// Upper ball joint.
    pub ubj: Vec3,
    /// Tie-rod outer joint.
    pub tro: Vec3,
    /// Wheel centre.
    pub wheel_center: Vec3,
    /// Unit spin axis, pointing inboard.
    pub axle: Vec3,
    /// Contact patch centre (wheel centre + loaded radius down the wheel plane).
    pub contact: Vec3,
    /// Camber, rad (negative = top inboard).
    pub camber_rad: f64,
    /// Toe, rad (+ = toe-in).
    pub toe_in_rad: f64,
    /// Kingpin inclination, rad (+ = top inboard).
    pub kpi_rad: f64,
    /// Caster, rad (+ = top rearward).
    pub caster_rad: f64,
    /// Scrub radius at the ground along the wheel's spin axis, m (+ = kingpin ground point inboard of the contact).
    pub scrub_m: f64,
    /// Mechanical trail at the ground along the wheel's heading, m (+ = kingpin ground point ahead of the contact).
    pub trail_m: f64,
    /// Spring/pushrod length, m.
    pub spring_length_m: f64,
    /// Spring compression per unit wheel-centre rise (motion ratio).
    pub motion_ratio: f64,
    /// Toe change per metre of rack travel, rad/m.
    pub toe_per_rack: f64,
    /// Velocity per metre of rack travel of the upright-fixed point at the contact
    /// patch (the virtual displacement a tyre force there works through).
    pub contact_per_rack: Vec3,
    /// Upright rotation per metre of rack travel, rad/m (vector).
    pub rotation_per_rack: Vec3,
}

impl CornerPose {
    /// Generalised force on the rack (N, along +x̂) from a tyre force `force` (N) at the
    /// contact patch and a moment `moment` (N·m) on the upright, by virtual work:
    /// `F·∂contact/∂rack + M·∂ω/∂rack`. The steering must supply the opposite.
    #[must_use]
    pub fn rack_load_n(&self, force: Vec3, moment: Vec3) -> f64 {
        force.dot(self.contact_per_rack) + moment.dot(self.rotation_per_rack)
    }
}

/// `(p − c1)·((c2 − c1) × (c3 − c1)) ≥ 0`: which of the two mirror solutions `p` is.
fn on_pos_side(p: Vec3, c1: Vec3, c2: Vec3, c3: Vec3) -> bool {
    (p - c1).dot((c2 - c1).cross(c3 - c1)) >= 0.0
}

fn pick(pair: Sphere3Pair, pos: bool) -> Vec3 {
    if pos { pair.pos } else { pair.neg }
}

/// Orthonormal upright frame from the three joints: `e1` along the kingpin,
/// `e2` towards the steering arm, `e3 = e1 × e2`.
fn upright_frame(lbj: Vec3, ubj: Vec3, tro: Vec3) -> Option<[Vec3; 3]> {
    let e1 = (ubj - lbj).try_normalize()?;
    let b = tro - lbj;
    let e2 = (b - e1 * e1.dot(b)).try_normalize()?;
    Some([e1, e2, e1.cross(e2)])
}

fn to_local(f: &[Vec3; 3], v: Vec3) -> Vec3 {
    Vec3::new(f[0].dot(v), f[1].dot(v), f[2].dot(v))
}

fn to_world(f: &[Vec3; 3], l: Vec3) -> Vec3 {
    f[0] * l.x + f[1] * l.y + f[2] * l.z
}

/// Solves `rows · x = rhs` for a 3×3 system by Cramer's rule.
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

/// Angular velocity of a rigid body from two edge vectors `a`, `b` (from one point)
/// and their rates `va`, `vb`.
fn omega_from_edges(a: Vec3, va: Vec3, b: Vec3, vb: Vec3) -> Vec3 {
    let w_perp = a.cross(va) / a.length_sq();
    let axb = a.cross(b);
    let lambda = (vb - w_perp.cross(b)).dot(axb) / axb.length_sq();
    w_perp + a * lambda
}

/// A double-wishbone corner with its constant lengths and branch choices.
#[derive(Clone, Copy, Debug)]
pub struct DoubleWishbone {
    hp: WishboneHardpoints,
    lca_axis: Vec3,
    lengths: [f64; WISHBONE_CONSTRAINTS],
    ubj_pos_side: bool,
    tro_pos_side: bool,
    wheel_center_local: Vec3,
    axle_local: Vec3,
    /// `y(θ) − y0 = a (cos θ − 1) + b sin θ` for the LBJ.
    lbj_rise_a: f64,
    lbj_rise_b: f64,
}

impl DoubleWishbone {
    /// Precomputes link lengths, branch sides and the upright-local wheel axes.
    /// `None` if the static geometry is degenerate.
    #[must_use]
    pub fn new(hp: WishboneHardpoints) -> Option<Self> {
        let lca_axis = (hp.car_bottom_rear - hp.car_bottom_front).try_normalize()?;
        let (lbj, ubj, tro) = (hp.tyre_bottom, hp.tyre_top, hp.tyre_steer);
        let lengths = [
            lbj.distance(hp.car_bottom_front),
            lbj.distance(hp.car_bottom_rear),
            ubj.distance(hp.car_top_front),
            ubj.distance(hp.car_top_rear),
            ubj.distance(lbj),
            tro.distance(hp.car_steer),
            tro.distance(lbj),
            tro.distance(ubj),
        ];
        let frame = upright_frame(lbj, ubj, tro)?;
        let (sg, cg) = det64::sin_cos(hp.static_camber_rad);
        let (st, ct) = det64::sin_cos(hp.static_toe_in_rad);
        let axle0 = Vec3::new(cg * ct, sg, -(cg * st));
        let v = lbj - hp.car_bottom_front;
        let kv = lca_axis.dot(v);
        Some(Self {
            hp,
            lca_axis,
            lengths,
            ubj_pos_side: on_pos_side(ubj, hp.car_top_front, hp.car_top_rear, lbj),
            tro_pos_side: on_pos_side(tro, hp.car_steer, lbj, ubj),
            wheel_center_local: to_local(&frame, Vec3::ZERO - lbj),
            axle_local: to_local(&frame, axle0),
            lbj_rise_a: v.y - lca_axis.y * kv,
            lbj_rise_b: lca_axis.cross(v).y,
        })
    }

    /// The hardpoints.
    #[must_use]
    pub const fn hardpoints(&self) -> &WishboneHardpoints {
        &self.hp
    }

    /// Lower-arm angle (rad) that raises the LBJ by `rise_m`, the root nearest zero of
    /// `a (cos θ − 1) + b sin θ = rise`. `None` beyond the arm's reach.
    #[must_use]
    pub fn lca_angle_for_lbj_rise(&self, rise_m: f64) -> Option<f64> {
        let (a, b) = (self.lbj_rise_a, self.lbj_rise_b);
        let r = det64::hypot(a, b);
        let c = (a + rise_m) / r;
        if !(-1.0..=1.0).contains(&c) {
            return None;
        }
        let phi = det64::atan2(b, a);
        let d = det64::acos(c);
        let wrap = |t: f64| {
            let tau = 2.0 * core::f64::consts::PI;
            if t > core::f64::consts::PI {
                t - tau
            } else if t < -core::f64::consts::PI {
                t + tau
            } else {
                t
            }
        };
        let (t1, t2) = (wrap(phi - d), wrap(phi + d));
        Some(if t1.abs() <= t2.abs() { t1 } else { t2 })
    }

    /// Solves the corner at lower-arm angle `theta` (rad) and rack shift `rack_m`
    /// (m, along +x̂ = inboard) for a tyre of loaded radius `loaded_radius_m`.
    /// `None` if the linkage cannot close there.
    #[must_use]
    pub fn solve(&self, theta: f64, rack_m: f64, loaded_radius_m: f64) -> Option<CornerPose> {
        let hp = &self.hp;
        let k = self.lca_axis;
        let (s, c) = det64::sin_cos(theta);
        // Stage 1: LBJ about the lower-arm hinge.
        let lbj = hp.car_bottom_front + rodrigues_rotate_sc(hp.tyre_bottom - hp.car_bottom_front, k, s, c);
        let spring_lower = hp.car_bottom_front + rodrigues_rotate_sc(hp.spring_lower - hp.car_bottom_front, k, s, c);
        // Stage 2: UBJ.
        let l = &self.lengths;
        let ubj = pick(
            sphere3_intersect(hp.car_top_front, l[2], hp.car_top_rear, l[3], lbj, l[4])?,
            self.ubj_pos_side,
        );
        // Stage 3: tie-rod outer joint.
        let steer_in = hp.car_steer + Vec3::X * rack_m;
        let tro = pick(sphere3_intersect(steer_in, l[5], lbj, l[6], ubj, l[7])?, self.tro_pos_side);

        // Upright pose.
        let frame = upright_frame(lbj, ubj, tro)?;
        let wheel_center = lbj + to_world(&frame, self.wheel_center_local);
        let axle = to_world(&frame, self.axle_local);
        let down = (Vec3::new(0.0, -1.0, 0.0) + axle * axle.y).try_normalize()?;
        let contact = wheel_center + down * loaded_radius_m;

        let camber_rad = det64::atan2(axle.y, det64::hypot(axle.x, axle.z));
        let toe_in_rad = det64::atan2(-axle.z, axle.x);
        let kp = ubj - lbj;
        let kpi_rad = det64::atan2(kp.x, kp.y);
        let caster_rad = det64::atan2(-kp.z, kp.y);
        let s_ground = (contact.y - lbj.y) / kp.y;
        let kp_ground = lbj + kp * s_ground;
        // Scrub and trail in the steered wheel's own ground axes (along its spin axis and its heading), not the
        // chassis': at lock, the chassis axes turn some of the scrub into trail
        let inboard = Vec3::new(axle.x, 0.0, axle.z).try_normalize()?;
        let heading = Vec3::new(-inboard.z, 0.0, inboard.x);
        let offset = kp_ground - contact;
        let scrub_m = offset.dot(inboard);
        let trail_m = offset.dot(heading);

        // Velocity kinematics per unit lower-arm angle.
        let d_lbj = k.cross(lbj - hp.car_bottom_front);
        let d_ubj = solve3(
            [ubj - hp.car_top_front, ubj - hp.car_top_rear, ubj - lbj],
            [0.0, 0.0, (ubj - lbj).dot(d_lbj)],
        )?;
        let d_tro = solve3(
            [tro - steer_in, tro - lbj, tro - ubj],
            [0.0, (tro - lbj).dot(d_lbj), (tro - ubj).dot(d_ubj)],
        )?;
        let w_bump = omega_from_edges(kp, d_ubj - d_lbj, tro - lbj, d_tro - d_lbj);
        let d_wc = d_lbj + w_bump.cross(wheel_center - lbj);
        let spring = spring_lower - hp.spring_upper;
        let spring_length_m = spring.length();
        let d_spring_len = (spring / spring_length_m).dot(k.cross(spring_lower - hp.car_bottom_front));
        let motion_ratio = -d_spring_len / d_wc.y;

        // Rack sensitivities (arm angle fixed: only the tie-rod joint moves).
        let d_tro_rack = solve3([tro - steer_in, tro - lbj, tro - ubj], [(tro - steer_in).x, 0.0, 0.0])?;
        let b = tro - lbj;
        let axb = kp.cross(b);
        let rotation_per_rack = kp * (d_tro_rack.dot(axb) / axb.length_sq());
        let contact_per_rack = rotation_per_rack.cross(contact - lbj);
        let d_axle = rotation_per_rack.cross(axle);
        let toe_per_rack = (axle.z * d_axle.x - axle.x * d_axle.z) / (axle.x * axle.x + axle.z * axle.z);

        Some(CornerPose {
            lbj,
            ubj,
            tro,
            wheel_center,
            axle,
            contact,
            camber_rad,
            toe_in_rad,
            kpi_rad,
            caster_rad,
            scrub_m,
            trail_m,
            spring_length_m,
            motion_ratio,
            toe_per_rack,
            contact_per_rack,
            rotation_per_rack,
        })
    }

    /// Signed length errors (m) of the eight constraints at `pose` for `rack_m`.
    #[must_use]
    pub fn residuals(&self, pose: &CornerPose, rack_m: f64) -> [f64; WISHBONE_CONSTRAINTS] {
        let hp = &self.hp;
        let l = &self.lengths;
        let steer_in = hp.car_steer + Vec3::X * rack_m;
        [
            pose.lbj.distance(hp.car_bottom_front) - l[0],
            pose.lbj.distance(hp.car_bottom_rear) - l[1],
            pose.ubj.distance(hp.car_top_front) - l[2],
            pose.ubj.distance(hp.car_top_rear) - l[3],
            pose.ubj.distance(pose.lbj) - l[4],
            pose.tro.distance(steer_in) - l[5],
            pose.tro.distance(pose.lbj) - l[6],
            pose.tro.distance(pose.ubj) - l[7],
        ]
    }
}

/// Five-link hardpoints: chassis end and upright end of each link, the upright ends
/// at the static pose, `[x_inboard, y_up, z_fwd]` from the static wheel centre.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MultiLinkHardpoints {
    /// Chassis ends.
    pub chassis: [Vec3; 5],
    /// Upright ends at the static pose.
    pub upright: [Vec3; 5],
}

/// Upright pose: wheel-centre position and orientation relative to static.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MultiLinkPose {
    /// Wheel centre.
    pub wheel_center: Vec3,
    /// Rotation from the static upright.
    pub rotation: Quat,
}

impl MultiLinkPose {
    /// The static pose.
    pub const STATIC: Self = Self { wheel_center: Vec3::ZERO, rotation: Quat::IDENTITY };
}

/// Five-link suspension solved by a fixed-count Newton iteration.
#[derive(Clone, Copy, Debug)]
pub struct MultiLink {
    chassis: [Vec3; 5],
    upright_local: [Vec3; 5],
    len: [f64; 5],
}

/// Gaussian elimination with partial pivoting for `a·x = b`, 6×6, fixed order.
fn solve6(mut a: [[f64; 6]; 6], mut b: [f64; 6]) -> Option<[f64; 6]> {
    for col in 0..6 {
        let mut piv = col;
        let mut best = a[col][col].abs();
        for (r, row) in a.iter().enumerate().skip(col + 1) {
            if row[col].abs() > best {
                best = row[col].abs();
                piv = r;
            }
        }
        if best == 0.0 || !best.is_finite() {
            return None;
        }
        a.swap(col, piv);
        b.swap(col, piv);
        let (top, rest) = a.split_at_mut(col + 1);
        let prow = &top[col];
        for (i, row) in rest.iter_mut().enumerate() {
            let f = row[col] / prow[col];
            for (x, p) in row.iter_mut().zip(prow.iter()).skip(col) {
                *x -= f * p;
            }
            b[col + 1 + i] -= f * b[col];
        }
    }
    let mut x = [0.0; 6];
    for r in (0..6).rev() {
        let mut s = b[r];
        for (c, xc) in x.iter().enumerate().skip(r + 1) {
            s -= a[r][c] * xc;
        }
        x[r] = s / a[r][r];
    }
    Some(x)
}

impl MultiLink {
    /// Newton iterations per solve.
    pub const ITERATIONS: usize = 3;

    /// Records the static link lengths.
    #[must_use]
    pub fn new(hp: MultiLinkHardpoints) -> Self {
        let mut len = [0.0; 5];
        for (l, (c, u)) in len.iter_mut().zip(hp.chassis.iter().zip(hp.upright.iter())) {
            *l = c.distance(*u);
        }
        Self { chassis: hp.chassis, upright_local: hp.upright, len }
    }

    /// Moves `pose` to the wheel-centre height `wheel_center_y` (m) with exactly
    /// [`Self::ITERATIONS`] Newton steps from its current value (the warm start).
    ///
    /// Verified on the sample geometry: every link residual stays below 1e-12 m for
    /// height changes up to 20 mm per call (5.9e-13 m there; 2.4e-15 m at 10 mm). A
    /// 2 kHz substep moves the wheel 0.5 mm at 1 m/s, so a substep is far inside that.
    pub fn solve(&self, pose: &mut MultiLinkPose, wheel_center_y: f64) {
        for _ in 0..Self::ITERATIONS {
            let rot = pose.rotation.to_mat3();
            let mut jac = [[0.0; 6]; 6];
            let mut rhs = [0.0; 6];
            for i in 0..5 {
                let r = rot.mul_vec(self.upright_local[i]);
                let d = pose.wheel_center + r - self.chassis[i];
                rhs[i] = -(d.length_sq() - self.len[i] * self.len[i]);
                let t = r.cross(d);
                jac[i] = [2.0 * d.x, 2.0 * d.y, 2.0 * d.z, 2.0 * t.x, 2.0 * t.y, 2.0 * t.z];
            }
            rhs[5] = -(pose.wheel_center.y - wheel_center_y);
            jac[5] = [0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
            let Some(dx) = solve6(jac, rhs) else { return };
            pose.wheel_center += Vec3::new(dx[0], dx[1], dx[2]);
            let dq = Quat::new(0.5 * dx[3], 0.5 * dx[4], 0.5 * dx[5], 1.0);
            pose.rotation = (dq * pose.rotation).normalize();
        }
    }

    /// Link length errors (m) and the wheel-centre height error (m).
    #[must_use]
    pub fn residuals(&self, pose: &MultiLinkPose, wheel_center_y: f64) -> [f64; 6] {
        let rot = pose.rotation.to_mat3();
        let mut out = [0.0; 6];
        for i in 0..5 {
            let p = pose.wheel_center + rot.mul_vec(self.upright_local[i]);
            out[i] = p.distance(self.chassis[i]) - self.len[i];
        }
        out[5] = pose.wheel_center.y - wheel_center_y;
        out
    }

    /// World positions of the upright ends at `pose`.
    #[must_use]
    pub fn upright_points(&self, pose: &MultiLinkPose) -> [Vec3; 5] {
        let rot = pose.rotation.to_mat3();
        self.upright_local.map(|u| pose.wheel_center + rot.mul_vec(u))
    }
}

/// Test and benchmark geometry.
pub mod samples {
    use super::{MultiLinkHardpoints, WishboneHardpoints};
    use lc_math::Vec3;

    const fn v(x: f64, y: f64, z: f64) -> Vec3 {
        Vec3::new(x, y, z)
    }

    /// GT3 front double wishbone (the repository's GT3 front hardpoints with their
    /// tie rod) and a synthesised direct-acting spring line on the lower arm.
    pub const GT3_FRONT: WishboneHardpoints = WishboneHardpoints {
        car_top_front: v(0.440, 0.098, 0.197),
        car_top_rear: v(0.440, 0.072, -0.145),
        car_bottom_front: v(0.487, -0.122, 0.215),
        car_bottom_rear: v(0.487, -0.155, -0.155),
        tyre_top: v(0.128, 0.135, -0.025),
        tyre_bottom: v(0.098, -0.128, 0.017),
        car_steer: v(0.447, -0.120, 0.160),
        tyre_steer: v(0.110, -0.112, 0.140),
        spring_lower: v(0.180, -0.112, 0.020),
        spring_upper: v(0.420, 0.260, 0.020),
        static_camber_rad: -0.061,
        static_toe_in_rad: -0.0017,
    };

    /// F1-style front double wishbone (pull-rod era geometry from the repository's
    /// open-wheel hardpoints and default tie-rod points), synthesised spring line.
    pub const F1_FRONT: WishboneHardpoints = WishboneHardpoints {
        car_top_front: v(0.68522, 0.223332, -0.0138),
        car_top_rear: v(0.64544, 0.157367, -0.3252),
        car_bottom_front: v(0.6874, 0.021199, 0.0715),
        car_bottom_rear: v(0.64544, -0.017681, -0.3252),
        tyre_top: v(0.12506, 0.17361, -0.0138),
        tyre_bottom: v(0.0725, -0.025136, 0.0185),
        car_steer: v(0.666, 0.014, -0.082),
        tyre_steer: v(0.096, -0.009, -0.074),
        spring_lower: v(0.150, -0.020, 0.010),
        spring_upper: v(0.600, 0.300, -0.050),
        static_camber_rad: -0.0611,
        static_toe_in_rad: -0.0009,
    };

    /// GT3 rear double wishbone with its toe link as the "tie rod".
    pub const GT3_REAR: WishboneHardpoints = WishboneHardpoints {
        car_top_front: v(0.440, 0.092, 0.251),
        car_top_rear: v(0.440, 0.092, -0.123),
        car_bottom_front: v(0.520, -0.125, 0.160),
        car_bottom_rear: v(0.520, -0.112, -0.221),
        tyre_top: v(0.128, 0.148, 0.052),
        tyre_bottom: v(0.110, -0.112, -0.055),
        car_steer: v(0.505, -0.109, -0.250),
        tyre_steer: v(0.110, -0.100, -0.165),
        spring_lower: v(0.200, -0.105, -0.050),
        spring_upper: v(0.430, 0.250, -0.050),
        static_camber_rad: -0.035,
        static_toe_in_rad: 0.0026,
    };

    /// Synthesised GT3-scale five-link rear: the GT3 rear arms split into separate
    /// links with their own upright ends, plus the toe link.
    pub const FIVE_LINK_REAR: MultiLinkHardpoints = MultiLinkHardpoints {
        chassis: [
            v(0.440, 0.092, 0.251),
            v(0.440, 0.092, -0.123),
            v(0.520, -0.125, 0.160),
            v(0.520, -0.112, -0.221),
            v(0.505, -0.109, -0.250),
        ],
        upright: [
            v(0.128, 0.148, 0.080),
            v(0.128, 0.148, 0.000),
            v(0.110, -0.112, 0.020),
            v(0.110, -0.112, -0.100),
            v(0.110, -0.100, -0.165),
        ],
    };
}

#[cfg(test)]
mod tests {
    use super::samples::*;
    use super::*;

    const LOADED_RADIUS: f64 = 0.33;

    fn sweep(name: &str, hp: WishboneHardpoints, rack_range_m: f64) {
        let dw = DoubleWishbone::new(hp).expect("geometry");
        // Static pose reproduces the hardpoints.
        let p0 = dw.solve(0.0, 0.0, LOADED_RADIUS).expect("static");
        assert!((p0.lbj - hp.tyre_bottom).length() < 1e-15);
        assert!((p0.ubj - hp.tyre_top).length() < 1e-14, "{name}: static UBJ moved");
        assert!((p0.tro - hp.tyre_steer).length() < 1e-14, "{name}: static TRO moved");
        assert!(p0.wheel_center.length() < 1e-14);
        assert!((p0.camber_rad - hp.static_camber_rad).abs() < 1e-13);
        assert!((p0.toe_in_rad - hp.static_toe_in_rad).abs() < 1e-13);

        let mut max_res = [0.0f64; WISHBONE_CONSTRAINTS];
        let mut points = 0u32;
        let (mut camber_lo, mut camber_hi) = (f64::MAX, f64::MIN);
        for i in -30..=30 {
            let rise = f64::from(i) * 0.002; // LBJ −60 … +60 mm
            let theta = dw.lca_angle_for_lbj_rise(rise).expect("in reach");
            let lbj_y = hp.car_bottom_front.y
                + rodrigues_rotate_sc(
                    hp.tyre_bottom - hp.car_bottom_front,
                    dw.lca_axis,
                    det64::sin(theta),
                    det64::cos(theta),
                )
                .y;
            assert!((lbj_y - (hp.tyre_bottom.y + rise)).abs() < 1e-14, "{name}: arm angle mapping");
            for j in -20..=20 {
                let rack = f64::from(j) * rack_range_m / 20.0;
                let pose = dw.solve(theta, rack, LOADED_RADIUS).expect("closes");
                for (m, r) in max_res.iter_mut().zip(dw.residuals(&pose, rack)) {
                    assert!(r.is_finite());
                    *m = m.max(r.abs());
                }
                assert!((pose.axle.length() - 1.0).abs() < 1e-15);
                assert!(pose.motion_ratio.is_finite() && pose.motion_ratio > 0.0, "{name}: motion ratio");
                camber_lo = camber_lo.min(pose.camber_rad);
                camber_hi = camber_hi.max(pose.camber_rad);
                points += 1;
            }
        }
        let worst = max_res.iter().copied().fold(0.0, f64::max);
        let lo = dw.solve(dw.lca_angle_for_lbj_rise(-0.03).unwrap(), 0.0, LOADED_RADIUS).unwrap();
        let hi = dw.solve(dw.lca_angle_for_lbj_rise(0.03).unwrap(), 0.0, LOADED_RADIUS).unwrap();
        let left = dw.solve(0.0, rack_range_m, LOADED_RADIUS).unwrap();
        let right = dw.solve(0.0, -rack_range_m, LOADED_RADIUS).unwrap();
        println!(
            "{name}: {points} poses, max residual {worst:.2e} m (per link: {}); static KPI {:.2}° caster {:.2}° \
             scrub {:.1} mm trail {:.1} mm MR {:.3}; camber {:.2}°..{:.2}°; bump steer ±30 mm {:+.3}°/{:+.3}°; \
             toe at ±rack {:+.2}°/{:+.2}°",
            max_res.iter().map(|r| format!("{r:.1e}")).collect::<Vec<_>>().join(" "),
            p0.kpi_rad.to_degrees(),
            p0.caster_rad.to_degrees(),
            p0.scrub_m * 1e3,
            p0.trail_m * 1e3,
            p0.motion_ratio,
            camber_lo.to_degrees(),
            camber_hi.to_degrees(),
            (lo.toe_in_rad - p0.toe_in_rad).to_degrees(),
            (hi.toe_in_rad - p0.toe_in_rad).to_degrees(),
            left.toe_in_rad.to_degrees(),
            right.toe_in_rad.to_degrees(),
        );
        assert!(worst < 1e-12, "{name}: residual {worst:e}");
    }

    #[test]
    fn double_wishbone_residuals_gt3_front() {
        // ±60 mm of rack ≈ ±30° of road-wheel angle (the linkage closes to +86/−191 mm).
        sweep("GT3 front", GT3_FRONT, 0.060);
    }

    #[test]
    fn double_wishbone_residuals_f1_front() {
        // ±50 mm ≈ ±30° (closes to +64.5/−105 mm).
        sweep("F1 front", F1_FRONT, 0.050);
    }

    #[test]
    fn double_wishbone_residuals_gt3_rear_toe_link() {
        // Toe-link adjustment of ±4 mm (±2° of toe).
        sweep("GT3 rear", GT3_REAR, 0.004);
    }

    #[test]
    fn rack_sensitivity_matches_geometry() {
        // ∂toe/∂rack from the analytic constraint derivatives against a central
        // difference of the solved pose.
        let dw = DoubleWishbone::new(GT3_FRONT).unwrap();
        let theta = dw.lca_angle_for_lbj_rise(0.015).unwrap();
        let h = 1e-6;
        let p = dw.solve(theta, 0.004, LOADED_RADIUS).unwrap();
        let a = dw.solve(theta, 0.004 + h, LOADED_RADIUS).unwrap();
        let b = dw.solve(theta, 0.004 - h, LOADED_RADIUS).unwrap();
        let fd_toe = (a.toe_in_rad - b.toe_in_rad) / (2.0 * h);
        assert!((p.toe_per_rack - fd_toe).abs() < 1e-6 * fd_toe.abs(), "{} vs {fd_toe}", p.toe_per_rack);
        // The rotation rate moves points fixed to the upright: check it on two of
        // them (the wheel centre and the spin axis). The geometric contact point is
        // not one, since it stays at the bottom of the tyre as the wheel turns.
        let w = p.rotation_per_rack;
        let fd_wc = (a.wheel_center - b.wheel_center) / (2.0 * h);
        let fd_axle = (a.axle - b.axle) / (2.0 * h);
        assert!((w.cross(p.wheel_center - p.lbj) - fd_wc).length() < 1e-6 * fd_wc.length());
        assert!((w.cross(p.axle) - fd_axle).length() < 1e-6 * fd_axle.length());
        // A pure lateral tyre force at the contact loads the rack through the trail.
        let load = p.rack_load_n(Vec3::new(1000.0, 0.0, 0.0), Vec3::ZERO);
        println!("GT3 front: toe/rack {:.3} rad/m, rack load from 1 kN lateral {load:.1} N", p.toe_per_rack);
        // Motion ratio against a central difference in arm angle.
        let ta = dw.solve(theta + h, 0.0, LOADED_RADIUS).unwrap();
        let tb = dw.solve(theta - h, 0.0, LOADED_RADIUS).unwrap();
        let p0 = dw.solve(theta, 0.0, LOADED_RADIUS).unwrap();
        let fd_mr = -(ta.spring_length_m - tb.spring_length_m) / (ta.wheel_center.y - tb.wheel_center.y);
        assert!((p0.motion_ratio - fd_mr).abs() < 1e-6, "{} vs {fd_mr}", p0.motion_ratio);
    }

    #[test]
    fn five_link_three_newton_iterations() {
        let ml = MultiLink::new(FIVE_LINK_REAR);
        // Static pose is a solution.
        let r0 = ml.residuals(&MultiLinkPose::STATIC, 0.0);
        assert!(r0.iter().all(|r| r.abs() < 1e-15));
        // 2 kHz substeps at 1, 2, 5 and 10 m/s of wheel travel speed:
        // 0 → +70 mm → −70 mm → 0.
        for step_m in [0.0005, 0.001, 0.0025, 0.005] {
            let mut pose = MultiLinkPose::STATIC;
            let mut y = 0.0f64;
            let mut target = 0.07;
            let mut max_res = 0.0f64;
            let mut calls = 0u32;
            for leg in 0..3 {
                loop {
                    let dy = (target - y).clamp(-step_m, step_m);
                    if dy == 0.0 {
                        break;
                    }
                    y += dy;
                    ml.solve(&mut pose, y);
                    calls += 1;
                    for r in ml.residuals(&pose, y) {
                        assert!(r.is_finite());
                        max_res = max_res.max(r.abs());
                    }
                }
                target = if leg == 0 { -0.07 } else { 0.0 };
            }
            let q = pose.rotation;
            println!(
                "five-link: {calls} solves at {:.1} mm/substep ({:.0} m/s), 3 Newton iterations each, \
                 max residual {max_res:.2e} m; back at static: rotation w = {:.15}",
                step_m * 1e3,
                step_m / 0.0005,
                q.w
            );
            assert!(max_res < 1e-12, "five-link residual {max_res:e} at step {step_m}");
            assert!(pose.wheel_center.length() < 1e-12 && (q.w - 1.0).abs() < 1e-12, "returned to a different branch");
        }
    }
}
