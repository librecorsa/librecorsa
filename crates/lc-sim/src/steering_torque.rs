//! A front tyre's torque about its kingpin and the rack torque the driver
//! holds, ported from `f12026-car/steering-torque.ts`: the brush model's
//! patch length, trail, spin-friction arm and twist stiffness, the patch's
//! twist, the moment of the road's loads about the kingpin axis, and
//! hydraulic power steering's share of the rack.
//!
//! The TS reads its linear-trail A/B switch from a module global
//! (`setLinearRackTrail`); here [`rack_trail_share`] takes it as an argument.

use lc_math::det64;

use crate::config::PowerSteeringData;
use crate::js;
use crate::suspension_kinematics::CornerKinematicsState;

/// A vector in world or body axes (x, y, z).
pub type Vec3 = [f64; 3];

/// Tread half-width as a share of the section width.
pub const PATCH_HALF_WIDTH_SHARE: f64 = 0.42;
/// Floor on the patch half-length (m).
const MIN_PATCH_HALF_LENGTH_M: f64 = 0.005;
/// Viscous time constant of the twisted tyre (s).
pub const PATCH_TWIST_DAMPING_S: f64 = 0.03;

/// `contactHalfLengthM`: the chord √(2Rδ − δ²) of a tyre of radius `radius_m`
/// pressed `deflection_m` into the road (m).
#[must_use]
pub fn contact_half_length_m(radius_m: f64, deflection_m: f64) -> f64 {
    let d = js::min(js::max(0.0, deflection_m), radius_m);
    (2.0 * radius_m * d - d * d).sqrt()
}

/// `brushTrailShare`: the brush's pneumatic trail over a/3 at normalised slip `u`.
#[must_use]
pub fn brush_trail_share(u: f64) -> f64 {
    if u <= 0.0 {
        return 1.0;
    }
    if u >= 1.0 {
        return 0.0;
    }
    let free = 1.0 - u;
    (free * free * free) / (free + (u * u) / 3.0)
}

/// `rackTrailShare`: the trail the rack feels at normalised slip `u`; the
/// linear fall alone with `linear_rack_trail` (the TS's `?ffbtrail=linear`).
#[must_use]
pub fn rack_trail_share(u: f64, linear_rack_trail: bool) -> f64 {
    let linear = js::max(0.0, 1.0 - u);
    if linear_rack_trail {
        return linear;
    }
    linear * linear + u * brush_trail_share(u)
}

/// `spinFrictionArmM`: mean distance (m) of a uniformly loaded 2a × 2b
/// rectangle from its centre.
#[must_use]
pub fn spin_friction_arm_m(a: f64, b: f64) -> f64 {
    let aa = js::max(MIN_PATCH_HALF_LENGTH_M, a);
    let bb = js::max(MIN_PATCH_HALF_LENGTH_M, b);
    let d = (aa * aa + bb * bb).sqrt();
    (2.0 * aa * bb * d + aa * aa * aa * det64::ln((bb + d) / aa) + bb * bb * bb * det64::ln((aa + d) / bb)) / (6.0 * aa * bb)
}

/// `patchTwistStiffness` (Nm/rad): the tread brush in series with the carcass.
#[must_use]
pub fn patch_twist_stiffness(cfa: f64, cfk: f64, sigma_y: f64, sigma_x: f64, a: f64, b: f64) -> f64 {
    let aa = js::max(MIN_PATCH_HALF_LENGTH_M, a);
    let tread = (cfa * (aa * aa + b * b)) / (3.0 * aa);
    let carcass = ((cfa * aa * aa) / js::max(1e-3, sigma_y) + (cfk * b * b) / js::max(1e-3, sigma_x)) / 3.0;
    if tread > 0.0 && carcass > 0.0 { (tread * carcass) / (tread + carcass) } else { 0.0 }
}

/// `stepPatchTwist`: the twist (rad) after the wheel's yaw `d_psi_rad` over
/// the ground and `roll_dist_m` of rolling, held within ±`max_twist_rad`.
#[must_use]
pub fn step_patch_twist(twist_rad: f64, d_psi_rad: f64, roll_dist_m: f64, a: f64, max_twist_rad: f64) -> f64 {
    let t = (twist_rad + d_psi_rad) / (1.0 + roll_dist_m / js::max(MIN_PATCH_HALF_LENGTH_M, a));
    if t > max_twist_rad {
        max_twist_rad
    } else if t < -max_twist_rad {
        -max_twist_rad
    } else {
        t
    }
}

/// The kingpin geometry `kingpinMomentNm` reads (`Pick<CornerKinematicsState, …>`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct KingpinGeometry {
    pub kpi_rad: f64,
    pub caster_rad: f64,
    pub caster_trail_m: f64,
    pub scrub_radius_m: f64,
}

impl From<&CornerKinematicsState> for KingpinGeometry {
    fn from(k: &CornerKinematicsState) -> Self {
        Self { kpi_rad: k.kpi_rad, caster_rad: k.caster_rad, caster_trail_m: k.caster_trail_m, scrub_radius_m: k.scrub_radius_m }
    }
}

/// The tyre's road loads at the contact point (N, Nm): Fx along the wheel's
/// forward axis, Fy along its left axis, Fz along the contact normal, Mz
/// about the normal, Mx about the forward axis.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TyreLoads {
    pub fx: f64,
    pub fy: f64,
    pub fz: f64,
    pub mz: f64,
    pub mx: f64,
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// `kingpinMomentNm`: moment (Nm, + turns the wheel left) of a front tyre's
/// road loads about its kingpin axis. Body axes `ex` (left), `ey` (up), `ez`
/// (forward); contact normal `n` and the wheel's forward / left axes `fw`,
/// `lw` (world); `inboard_sign` −1 for a left wheel, +1 for a right one.
#[allow(clippy::too_many_arguments, clippy::similar_names, reason = "the TS's signature and names")]
#[must_use]
pub fn kingpin_moment_nm(
    ex: Vec3,
    ey: Vec3,
    ez: Vec3,
    n: Vec3,
    fw: Vec3,
    lw: Vec3,
    inboard_sign: f64,
    steer_rad: f64,
    loaded_radius_m: f64,
    kin: &KingpinGeometry,
    loads: &TyreLoads,
) -> f64 {
    let TyreLoads { fx, fy, fz, mz, mx } = *loads;
    // Road loads in body axes
    let (nx, ny, nz) = (dot(n, ex), dot(n, ey), dot(n, ez));
    let (fwx, fwy, fwz) = (dot(fw, ex), dot(fw, ey), dot(fw, ez));
    let (lwx, lwy, lwz) = (dot(lw, ex), dot(lw, ey), dot(lw, ez));
    let f_x = fx * fwx + fy * lwx + fz * nx;
    let f_y = fx * fwy + fy * lwy + fz * ny;
    let f_z = fx * fwz + fy * lwz + fz * nz;

    // Kingpin axis: top leaning inboard by the KPI and rearward by the caster
    let mut kx = inboard_sign * det64::tan(kin.kpi_rad);
    let mut ky = 1.0;
    let mut kz = -det64::tan(kin.caster_rad);
    let kl = (kx * kx + ky * ky + kz * kz).sqrt();
    kx /= kl;
    ky /= kl;
    kz /= kl;

    // The unsteered wheel centre and spin axis from the kingpin's ground point, swung by the steer (Rodrigues)
    let r = loaded_radius_m;
    let c0x = -inboard_sign * kin.scrub_radius_m;
    let c0y = r;
    let c0z = -kin.caster_trail_m;
    let co = det64::cos(steer_rad);
    let si = det64::sin(steer_rad);
    let kc = kx * c0x + ky * c0y + kz * c0z;
    let cx = c0x * co + (ky * c0z - kz * c0y) * si + kx * kc * (1.0 - co);
    let cy = c0y * co + (kz * c0x - kx * c0z) * si + ky * kc * (1.0 - co);
    let cz = c0z * co + (kx * c0y - ky * c0x) * si + kz * kc * (1.0 - co);
    let ks = kx;
    let sx = co + kx * ks * (1.0 - co);
    let sy = kz * si + ky * ks * (1.0 - co);
    let sz = -ky * si + kz * ks * (1.0 - co);

    // The wheel's lowest point toward the road
    let ns = nx * sx + ny * sy + nz * sz;
    let mut gx = -nx + ns * sx;
    let mut gy = -ny + ns * sy;
    let mut gz = -nz + ns * sz;
    let gl = {
        let l = (gx * gx + gy * gy + gz * gz).sqrt();
        if l == 0.0 || l.is_nan() { 1.0 } else { l }
    };
    gx /= gl;
    gy /= gl;
    gz /= gl;
    let px = cx + r * gx;
    let py = cy + r * gy;
    let pz = cz + r * gz;

    // ((P − A) × F) · k, plus Mz and Mx projected onto the axis
    let m_fx = py * f_z - pz * f_y;
    let m_fy = pz * f_x - px * f_z;
    let m_fz = px * f_y - py * f_x;
    m_fx * kx + m_fy * ky + m_fz * kz + mz * (nx * kx + ny * ky + nz * kz) + mx * (fwx * kx + fwy * ky + fwz * kz)
}

/// `boostRatio`: the boost valve's assist ratio at column torque `driver_nm`.
fn boost_ratio(ps: &PowerSteeringData, driver_nm: f64) -> f64 {
    let u = (driver_nm - ps.deadband_nm) / js::max(1e-6, ps.ramp_nm);
    if u <= 0.0 {
        return 0.0;
    }
    if u >= 1.0 { ps.max_ratio } else { ps.max_ratio * u * u * (3.0 - 2.0 * u) }
}

/// JS `Math.sign` of a non-zero number (NaN stays NaN).
fn sign(x: f64) -> f64 {
    if x.is_nan() {
        x
    } else if x > 0.0 {
        1.0
    } else {
        -1.0
    }
}

/// `driverRackTorqueNm`: the driver's share of the rack torque with hydraulic
/// power steering at road speed `speed_ms` (the rack torque itself without).
#[must_use]
pub fn driver_rack_torque_nm(rack_kingpin_nm: f64, speed_ms: f64, ps: Option<&PowerSteeringData>) -> f64 {
    let Some(ps) = ps else { return rack_kingpin_nm };
    if ps.max_ratio <= 0.0 || rack_kingpin_nm == 0.0 {
        return rack_kingpin_nm;
    }
    let mut fade = 1.0;
    if let Some([v0, v1]) = ps.speed_fade_ms {
        let u = js::min(1.0, js::max(0.0, (speed_ms.abs() - v0) / js::max(1e-6, v1 - v0)));
        fade = 1.0 - u * u * (3.0 - 2.0 * u);
        if fade <= 0.0 {
            return rack_kingpin_nm;
        }
    }
    let column = rack_kingpin_nm.abs() / ps.steering_ratio;
    if column <= ps.deadband_nm {
        return rack_kingpin_nm;
    }
    let mut lo = ps.deadband_nm;
    let mut hi = column;
    for _ in 0..24 {
        let mid = 0.5 * (lo + hi);
        if mid * (1.0 + fade * boost_ratio(ps, mid)) > column {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    sign(rack_kingpin_nm) * 0.5 * (lo + hi) * ps.steering_ratio
}
