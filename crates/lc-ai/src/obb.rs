//! Car-to-car contact: the oriented-box (SAT) impulse of `resolveCarToCarObbCollision` (`track-evolution.ts`), and
//! the field's side of it from `ai-opponents.ts`: a car's box in the world (`fillObb`), the per-frame caps on what
//! the impulse may hand a car (`fieldContactDvCap`, `fieldContactYawCap`, `applyObbDeltas`), and a world point in
//! a car's frame (`worldToCarLocal`, `car-damage.ts`).
//!
//! World axes are three.js's: Y up, (X, Z) the ground plane; a car's forward is its model +Z, its left model +X.

use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehiclePhysics;
use lc_sim::vehicle::math3d::{Quat, Vec3};

use crate::contact_box::ContactBox;
use crate::js;

/// Largest position correction per car per call (m).
pub const OBB_MAX_SEPARATION_M: f64 = 0.25;
/// `resolveCarToCarObbCollision`'s default restitution and friction.
pub const OBB_RESTITUTION: f64 = 0.22;
pub const OBB_FRICTION: f64 = 0.28;

/// A car's contact mass and yaw inertia when it has none of its own (`CONTACT_MASS_KG`, `CONTACT_YAW_INERTIA_KGM2`).
pub const CONTACT_MASS_KG: f64 = 778.0;
pub const CONTACT_YAW_INERTIA_KGM2: f64 = 1120.0;
/// Per-frame caps of `applyObbDeltas` (m, m/s, rad/s).
pub const CONTACT_MAX_POS_M: f64 = 0.25;
pub const CONTACT_MAX_DV_MS: f64 = 6.0;
pub const CONTACT_MAX_DYAW_RADS: f64 = 0.25;

/// `RigidBodyCollisionCar`: a car's box in the world (X, Z) with its motion.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RigidBodyCollisionCar {
    /// Centre of mass (the model origin under it, as the field reads `worldPosition`).
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Unit forward in (X, Z).
    pub fwd_x: f64,
    pub fwd_z: f64,
    /// World velocity (m/s).
    pub vx: f64,
    pub vz: f64,
    /// Yaw rate (rad/s, + counter-clockwise from above).
    pub yaw_rate_rad_s: f64,
    pub mass_kg: f64,
    pub yaw_inertia_kg_m2: f64,
    pub half_length_m: f64,
    pub half_width_m: f64,
    /// How far the box's centre is ahead of (x, z) along the forward vector (m).
    pub centre_ahead_m: f64,
}

/// `ObbCollisionResolution`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ObbCollisionResolution {
    pub collided: bool,
    pub penetration_m: f64,
    /// Unit normal from A to B in (X, Z).
    pub nx: f64,
    pub nz: f64,
    /// Normal closing speed at the contact point (m/s).
    pub impact_speed_ms: f64,
    pub contact_x: f64,
    pub contact_z: f64,
    pub pos_delta_a: [f64; 2],
    pub pos_delta_b: [f64; 2],
    pub vel_delta_a: [f64; 2],
    pub vel_delta_b: [f64; 2],
    pub yaw_delta_a: f64,
    pub yaw_delta_b: f64,
}

/// `NO_COLLISION`.
pub const NO_COLLISION: ObbCollisionResolution = ObbCollisionResolution {
    collided: false,
    penetration_m: 0.0,
    nx: 0.0,
    nz: 0.0,
    impact_speed_ms: 0.0,
    contact_x: 0.0,
    contact_z: 0.0,
    pos_delta_a: [0.0; 2],
    pos_delta_b: [0.0; 2],
    vel_delta_a: [0.0; 2],
    vel_delta_b: [0.0; 2],
    yaw_delta_a: 0.0,
    yaw_delta_b: 0.0,
};

/// `resolveCarToCarObbCollision`: SAT over the four box axes, then an impulse at the contact point with the
/// off-centre lever arms (r × J), restitution and Coulomb friction; positions pushed apart by at most
/// `OBB_MAX_SEPARATION_M` each.
#[must_use]
#[allow(clippy::many_single_char_names, clippy::similar_names, clippy::too_many_lines)]
pub fn resolve_car_to_car_obb_collision(a: &RigidBodyCollisionCar, b: &RigidBodyCollisionCar, restitution: f64, friction: f64) -> ObbCollisionResolution {
    // Quick vertical & bounding-sphere rejection (a NaN is no contact)
    if (a.y - b.y).abs().partial_cmp(&1.4).is_none_or(|o| o == core::cmp::Ordering::Greater) {
        return NO_COLLISION;
    }
    let a_x = a.x + a.fwd_x * a.centre_ahead_m;
    let a_z = a.z + a.fwd_z * a.centre_ahead_m;
    let dx = b.x + b.fwd_x * b.centre_ahead_m - a_x;
    let dz = b.z + b.fwd_z * b.centre_ahead_m - a_z;
    let max_rad = js::hypot(a.half_length_m, a.half_width_m) + js::hypot(b.half_length_m, b.half_width_m);
    if (dx * dx + dz * dz).partial_cmp(&(max_rad * max_rad)).is_none_or(|o| o == core::cmp::Ordering::Greater) {
        return NO_COLLISION;
    }

    // Forward = (fwdX, fwdZ), Left = (fwdZ, -fwdX)
    let (a_fx, a_fz, a_lx, a_lz) = (a.fwd_x, a.fwd_z, a.fwd_z, -a.fwd_x);
    let (b_fx, b_fz, b_lx, b_lz) = (b.fwd_x, b.fwd_z, b.fwd_z, -b.fwd_x);

    let mut min_overlap = f64::INFINITY;
    let mut best_nx = 0.0;
    let mut best_nz = 0.0;
    for i in 0..4 {
        let (mut ux, mut uz) = match i {
            0 => (a_fx, a_fz),
            1 => (a_lx, a_lz),
            2 => (b_fx, b_fz),
            _ => (b_lx, b_lz),
        };
        let len = js::hypot(ux, uz);
        if len < 1e-6 {
            continue;
        }
        ux /= len;
        uz /= len;
        let proj_a = a.half_length_m * (ux * a_fx + uz * a_fz).abs() + a.half_width_m * (ux * a_lx + uz * a_lz).abs();
        let proj_b = b.half_length_m * (ux * b_fx + uz * b_fz).abs() + b.half_width_m * (ux * b_lx + uz * b_lz).abs();
        let center_dist = dx * ux + dz * uz;
        let overlap = proj_a + proj_b - center_dist.abs();
        if overlap <= 0.0 {
            return NO_COLLISION;
        }
        if overlap < min_overlap {
            min_overlap = overlap;
            let sign = if center_dist >= 0.0 { 1.0 } else { -1.0 };
            best_nx = ux * sign;
            best_nz = uz * sign;
        }
    }

    // Contact point midway across the normal overlap and the tangent overlap
    let contact_dist_a =
        a.half_length_m * (best_nx * a_fx + best_nz * a_fz).abs() + a.half_width_m * (best_nx * a_lx + best_nz * a_lz).abs() - 0.5 * min_overlap;
    let perp_x = -best_nz;
    let perp_z = best_nx;
    let ext_at = a.half_length_m * (perp_x * a_fx + perp_z * a_fz).abs() + a.half_width_m * (perp_x * a_lx + perp_z * a_lz).abs();
    let ext_bt = b.half_length_m * (perp_x * b_fx + perp_z * b_fz).abs() + b.half_width_m * (perp_x * b_lx + perp_z * b_lz).abs();
    let dt_center = dx * perp_x + dz * perp_z;
    let t_min = js::max(-ext_at, dt_center - ext_bt);
    let t_max = js::min(ext_at, dt_center + ext_bt);
    let contact_tangent_a = 0.5 * (t_min + t_max);

    let cx = a_x + best_nx * contact_dist_a + perp_x * contact_tangent_a;
    let cz = a_z + best_nz * contact_dist_a + perp_z * contact_tangent_a;

    let r_ax = cx - a.x;
    let r_az = cz - a.z;
    let r_bx = cx - b.x;
    let r_bz = cz - b.z;

    // ω × r with ω = (0, yawRate, 0): (yawRate r_z, 0, −yawRate r_x)
    let vp_ax = a.vx + a.yaw_rate_rad_s * r_az;
    let vp_az = a.vz - a.yaw_rate_rad_s * r_ax;
    let vp_bx = b.vx + b.yaw_rate_rad_s * r_bz;
    let vp_bz = b.vz - b.yaw_rate_rad_s * r_bx;

    let rvx = vp_bx - vp_ax;
    let rvz = vp_bz - vp_az;
    let vn = rvx * best_nx + rvz * best_nz;

    let sep = js::min(OBB_MAX_SEPARATION_M, 0.5 * min_overlap + 0.012);
    let pos_delta_a = [-best_nx * sep, -best_nz * sep];
    let pos_delta_b = [best_nx * sep, best_nz * sep];

    if vn >= 0.0 {
        // Already separating: the position push only
        return ObbCollisionResolution {
            collided: true,
            penetration_m: min_overlap,
            nx: best_nx,
            nz: best_nz,
            impact_speed_ms: 0.0,
            contact_x: cx,
            contact_z: cz,
            pos_delta_a,
            pos_delta_b,
            vel_delta_a: [0.0; 2],
            vel_delta_b: [0.0; 2],
            yaw_delta_a: 0.0,
            yaw_delta_b: 0.0,
        };
    }

    // (r × n)_y = r_z n_x − r_x n_z
    let rn_a = r_az * best_nx - r_ax * best_nz;
    let rn_b = r_bz * best_nx - r_bx * best_nz;
    let inv_mass_a = 1.0 / js::max(100.0, a.mass_kg);
    let inv_mass_b = 1.0 / js::max(100.0, b.mass_kg);
    let inv_ia = 1.0 / js::max(100.0, a.yaw_inertia_kg_m2);
    let inv_ib = 1.0 / js::max(100.0, b.yaw_inertia_kg_m2);

    let inv_eff_mass_n = inv_mass_a + inv_mass_b + rn_a * rn_a * inv_ia + rn_b * rn_b * inv_ib;
    let jn = (-(1.0 + restitution) * vn) / inv_eff_mass_n;

    // Tangential friction impulse
    let mut tx = rvx - vn * best_nx;
    let mut tz = rvz - vn * best_nz;
    let vt = js::hypot(tx, tz);
    let mut jt = 0.0;
    if vt > 1e-4 {
        tx /= vt;
        tz /= vt;
        let rt_a = r_az * tx - r_ax * tz;
        let rt_b = r_bz * tx - r_bx * tz;
        let inv_eff_mass_t = inv_mass_a + inv_mass_b + rt_a * rt_a * inv_ia + rt_b * rt_b * inv_ib;
        jt = js::max(-friction * jn, js::min(friction * jn, -vt / inv_eff_mass_t));
    }

    let jx = jn * best_nx + jt * tx;
    let jz = jn * best_nz + jt * tz;

    // (r × J)_y = r_z J_x − r_x J_z
    let torque_ya = -(r_az * jx - r_ax * jz);
    let torque_yb = r_bz * jx - r_bx * jz;

    ObbCollisionResolution {
        collided: true,
        penetration_m: min_overlap,
        nx: best_nx,
        nz: best_nz,
        impact_speed_ms: -vn,
        contact_x: cx,
        contact_z: cz,
        pos_delta_a,
        pos_delta_b,
        vel_delta_a: [-jx * inv_mass_a, -jz * inv_mass_a],
        vel_delta_b: [jx * inv_mass_b, jz * inv_mass_b],
        yaw_delta_a: torque_ya * inv_ia,
        yaw_delta_b: torque_yb * inv_ib,
    }
}

/// `fieldContactYawCap`: a graze keeps the 0.25 rad/s cap, a real hit gets the yaw its off-centre impulse gives (up
/// to 2.5 rad/s per frame).
#[must_use]
pub fn field_contact_yaw_cap(impact_ms: f64) -> f64 {
    js::clamp(0.25 + 0.09 * impact_ms, CONTACT_MAX_DYAW_RADS, 2.5)
}

/// V4: the most a hit between two cars may change a car's yaw rate in one step (rad/s). A sanity limit, not a model:
/// the pair's impulse gives both cars their turn, and cutting one side of it makes angular momentum out of nothing. A
/// 10 m/s corner hit gives about 1.2 rad/s, a T-bone behind the rear axle about 2.4; no real one reaches this.
pub const V4_CONTACT_MAX_DYAW_RADS: f64 = 10.0;

/// `fieldContactDvCap`: the impulse's own speed change (at most (1 + e) × the closing speed) is never cut.
#[must_use]
pub fn field_contact_dv_cap(impact_ms: f64) -> f64 {
    js::max(CONTACT_MAX_DV_MS, 2.0 + 1.3 * impact_ms)
}

/// The rigid-body state `fillObb` reads off a car (`F12026CarSim`'s `worldPosition`, `worldQuaternion`, `vxMs`,
/// `vyMs`, `yawRateRadS`, `contactMassKg`, `contactYawInertiaKgM2`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ObbCarState {
    /// The model origin: the CG less `cgHeight` along the body's up axis.
    pub world_x: f64,
    pub world_y: f64,
    pub world_z: f64,
    pub qx: f64,
    pub qy: f64,
    pub qz: f64,
    pub qw: f64,
    /// Body velocity (m/s): forward, + left.
    pub vx_ms: f64,
    pub vy_ms: f64,
    /// Yaw rate (rad/s, + turning right).
    pub yaw_rate_rad_s: f64,
    pub mass_kg: f64,
    pub yaw_inertia_kg_m2: f64,
}

impl ObbCarState {
    /// A vehicle's state as `F12026CarSim.syncPose` and its getters give it.
    #[must_use]
    pub fn of(v: &VehiclePhysics) -> Self {
        let ch = &v.config.chassis;
        // V4 has the yaw inertia of the car as it is, its hubs and fuel at their places; V3 the config's, by the mass
        let (yaw_inertia_kg_m2, chassis_mass_kg) = match v.model {
            PhysicsModel::V4 => (v.inertia_body.y, v.total_mass_kg),
            PhysicsModel::V3 => (ch.inertia.yaw, ch.total_mass_kg),
        };
        Self::from_rigid_body(
            v.position,
            v.quaternion,
            v.velocity,
            v.angular_velocity,
            RigidBodyMass { cg_height_m: ch.cg_height, total_mass_kg: v.total_mass_kg, yaw_inertia_kg_m2, chassis_mass_kg },
        )
    }

    /// From the rigid body: the model origin `cgHeight` below the CG along the body's up axis, the body-frame speeds
    /// (`velocity · forward`, `velocity · left`), the yaw rate (+ right) and the contact mass and yaw inertia (the
    /// config's inertia scaled by the mass the car has now).
    #[must_use]
    pub fn from_rigid_body(position: Vec3, q: Quat, velocity: Vec3, angular_velocity: Vec3, m: RigidBodyMass) -> Self {
        let up = Vec3::new(0.0, 1.0, 0.0).rotated(q);
        let fwd = Vec3::new(0.0, 0.0, 1.0).rotated(q);
        let left = Vec3::new(1.0, 0.0, 0.0).rotated(q);
        let cg = m.cg_height_m;
        Self {
            world_x: position.x + up.x * -cg,
            world_y: position.y + up.y * -cg,
            world_z: position.z + up.z * -cg,
            qx: q.x,
            qy: q.y,
            qz: q.z,
            qw: q.w,
            vx_ms: velocity.dot(fwd),
            vy_ms: velocity.dot(left),
            yaw_rate_rad_s: -angular_velocity.dot(up),
            mass_kg: m.total_mass_kg,
            yaw_inertia_kg_m2: (m.yaw_inertia_kg_m2 * m.total_mass_kg) / m.chassis_mass_kg,
        }
    }
}

/// The masses [`ObbCarState::from_rigid_body`] reads: the CG height (m), the car's mass now (kg), and the config's
/// yaw inertia (kg·m²) at its config mass (kg).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RigidBodyMass {
    pub cg_height_m: f64,
    pub total_mass_kg: f64,
    pub yaw_inertia_kg_m2: f64,
    pub chassis_mass_kg: f64,
}

/// `fillObb`: the car's contact box in the world (X, Z), heading from its quaternion's forward axis.
pub fn fill_obb(s: &ObbCarState, b: &ContactBox, out: &mut RigidBodyCollisionCar) {
    // Model +Z rotated by q, projected on the ground
    let mut fx = 2.0 * (s.qx * s.qz + s.qw * s.qy);
    let mut fz = 1.0 - 2.0 * (s.qx * s.qx + s.qy * s.qy);
    let h = js::hypot(fx, fz);
    // `|| 1`: a zero or NaN length divides by 1
    let fl = if h == 0.0 || h.is_nan() { 1.0 } else { h };
    fx /= fl;
    fz /= fl;
    out.x = s.world_x;
    out.y = s.world_y;
    out.z = s.world_z;
    out.fwd_x = fx;
    out.fwd_z = fz;
    // Body velocity (vx forward, vy + left) to world
    out.vx = s.vx_ms * fx + s.vy_ms * fz;
    out.vz = s.vx_ms * fz - s.vy_ms * fx;
    // + counter-clockwise; the car's + is turning right
    out.yaw_rate_rad_s = -s.yaw_rate_rad_s;
    out.half_length_m = b.half_length_m;
    out.half_width_m = b.half_width_m;
    out.centre_ahead_m = b.centre_ahead_m;
    out.mass_kg = s.mass_kg;
    out.yaw_inertia_kg_m2 = s.yaw_inertia_kg_m2;
}

/// What `applyObbDeltas` hands the car after its caps (`_applied` holds the velocity and yaw parts).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ObbDeltas {
    pub dx: f64,
    pub dz: f64,
    pub dvx: f64,
    pub dvz: f64,
    pub dyaw: f64,
}

/// `applyObbDeltas`'s caps: the push at most `CONTACT_MAX_POS_M`, the speed change at most `max_dv`, the yaw kick
/// clamped to ±`max_yaw`.
#[must_use]
pub fn clamp_obb_deltas(pos: [f64; 2], vel: [f64; 2], yaw: f64, max_dv: f64, max_yaw: f64) -> ObbDeltas {
    let pl = js::hypot(pos[0], pos[1]);
    let ps = if pl > CONTACT_MAX_POS_M { CONTACT_MAX_POS_M / pl } else { 1.0 };
    let vl = js::hypot(vel[0], vel[1]);
    let vs = if vl > max_dv { max_dv / vl } else { 1.0 };
    let y = js::clamp(yaw, -max_yaw, max_yaw);
    ObbDeltas { dx: pos[0] * ps, dz: pos[1] * ps, dvx: vel[0] * vs, dvz: vel[1] * vs, dyaw: y }
}

/// `applyObbDeltas`: the capped deltas onto the car (`F12026CarSim.applyRigidBodyCollision`); what was applied.
pub fn apply_obb_deltas(v: &mut VehiclePhysics, pos: [f64; 2], vel: [f64; 2], yaw: f64, max_dv: f64, max_yaw: f64) -> ObbDeltas {
    let d = clamp_obb_deltas(pos, vel, yaw, max_dv, max_yaw);
    v.apply_rigid_body_collision(d.dx, d.dz, d.dvx, d.dvz, d.dyaw);
    d
}

/// `worldToCarLocal`: a world (X, Z) point in the frame of a car at (cx, cz) heading (fwdX, fwdZ): (+ left, + forward).
#[must_use]
pub fn world_to_car_local(px: f64, pz: f64, cx: f64, cz: f64, fwd_x: f64, fwd_z: f64) -> (f64, f64) {
    let dx = px - cx;
    let dz = pz - cz;
    (dx * fwd_z - dz * fwd_x, dx * fwd_x + dz * fwd_z)
}
