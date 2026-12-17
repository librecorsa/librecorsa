//! The 3D double-wishbone (or MacPherson strut) and tie-rod kinematics of one
//! wheel corner and of an axle, ported from `suspension-kinematics.ts` and
//! `strut-kinematics.ts`.
//!
//! The ball joints, kingpin, upright pose and its velocities per unit of bump
//! are solved once per hardpoint set into a 129-knot bump table over
//! ±160 mm (`build_double_wishbone_hardpoints` builds it with the hardpoints);
//! a corner solve interpolates it and closes the tie rod in closed form for the
//! rack's position, so it allocates nothing.
//!
//! Frame: x inboard, y up, z forward, from the wheel centre (m).

use alloc::sync::Arc;
use alloc::vec;
use alloc::vec::Vec;

use lc_math::det64;

use crate::config::Actuation;
use crate::js;

/// A point `[x_inboard, y_up, z_fwd]` (m).
pub type Vec3 = [f64; 3];

/// Default geometry when a car gives no hardpoints (`DoubleWishboneOptions.geometry`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum KinematicsGeometry {
    /// The LC26's double wishbones.
    #[default]
    F1,
    /// The Mercedes-AMG GT3's double wishbones.
    Gt3,
}

/// `DoubleWishboneOptions`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DoubleWishboneOptions {
    pub geometry: KinematicsGeometry,
    /// The car's static mechanical caster trail (m); default 0.012 (F1) / 0.025 (GT3).
    pub static_caster_trail_m: Option<f64>,
    /// Rocker leverage growth per m of bump; default 1.35 pull rod / 1.15 push rod.
    pub rocker_progressivity_per_m: Option<f64>,
    /// A MacPherson strut corner (`SuspensionType_Strut`).
    pub is_strut: bool,
}

/// LC26 front double wishbones (`LC26_CHASSIS.front.hardpoints`).
pub const F1_FRONT_HARDPOINTS: [Vec3; 6] = [
    [0.68522, 0.223332, -0.0138],
    [0.64544, 0.157367, -0.3252],
    [0.6874, 0.021199, 0.0715],
    [0.64544, -0.017681, -0.3252],
    [0.12506, 0.17361, -0.0138],
    [0.0725, -0.025136, 0.0185],
];
/// LC26 rear double wishbones (`LC26_CHASSIS.rear.hardpoints`).
pub const F1_REAR_HARDPOINTS: [Vec3; 6] = [
    [0.66332, 0.103062, 0.342009],
    [0.738479, 0.182562, 0.079167],
    [0.69821, 0.025027, 0.052143],
    [0.74228, -0.01693, -0.212241],
    [0.119245, 0.196534, 0.06647],
    [0.09259, 0.0129, 0.052143],
];
/// Mercedes-AMG GT3 front double wishbone and tie rod.
pub const GT3_FRONT_HARDPOINTS: [Vec3; 8] = [
    [0.440, 0.098, 0.197],
    [0.440, 0.072, -0.145],
    [0.487, -0.122, 0.215],
    [0.487, -0.155, -0.155],
    [0.128, 0.135, -0.025],
    [0.098, -0.128, 0.017],
    [0.447, -0.120, 0.160],
    [0.110, -0.112, 0.140],
];
/// Mercedes-AMG GT3 rear double wishbone and toe link.
pub const GT3_REAR_HARDPOINTS: [Vec3; 8] = [
    [0.440, 0.092, 0.251],
    [0.440, 0.092, -0.123],
    [0.520, -0.125, 0.160],
    [0.520, -0.112, -0.221],
    [0.128, 0.148, 0.052],
    [0.110, -0.112, -0.055],
    [0.505, -0.109, -0.250],
    [0.110, -0.100, -0.165],
];

const LUT_MIN_Z: f64 = -0.16;
const LUT_MAX_Z: f64 = 0.16;
const LUT_INTERVALS: usize = 128;
const LUT_SAMPLES: usize = LUT_INTERVALS + 1;
#[allow(clippy::cast_precision_loss, reason = "128 is exact")]
const LUT_INV_DZ: f64 = LUT_INTERVALS as f64 / (LUT_MAX_Z - LUT_MIN_Z);
const LUT_STRIDE: usize = 39;
const MAX_ARM_ANGLE_RAD: f64 = 0.95;
const TWO_PI: f64 = 2.0 * core::f64::consts::PI;

/// The bump table of one hardpoint set (`WishboneBumpLut`).
#[derive(Clone, Debug, PartialEq)]
pub struct BumpLut {
    data: Vec<f64>,
    kpi0: f64,
    svic_pitch_slope: f64,
    u_car_x: f64,
    u_car_y: f64,
    l_car_x: f64,
    l_car_y: f64,
    inv_dy0_dz0: f64,
    arm_sq: f64,
    tie_rod_len_sq: f64,
}

impl BumpLut {
    /// The 129 knots of 39 values each, as the TS lays them out.
    #[must_use]
    pub fn data(&self) -> &[f64] {
        &self.data
    }
}

/// `DoubleWishboneHardpoints`, with its bump table. Build it with
/// [`build_double_wishbone_hardpoints`]: the table is solved from the points
/// there, so changing a point afterwards leaves it stale.
#[derive(Clone, Debug, PartialEq)]
pub struct DoubleWishboneHardpoints {
    pub car_top_front: Vec3,
    pub car_top_rear: Vec3,
    pub car_bottom_front: Vec3,
    pub car_bottom_rear: Vec3,
    pub tyre_top: Vec3,
    pub tyre_bottom: Vec3,
    pub car_steer: Vec3,
    pub tyre_steer: Vec3,
    pub tie_rod_length_m: f64,
    pub rack_travel_per_steer_rad: f64,
    pub tie_rod_leverage_scale: Option<f64>,
    pub actuation: Actuation,
    pub rocker_progressivity_per_m: f64,
    pub static_caster_trail_m: f64,
    pub is_strut: bool,
    /// Shared: a car's clone (a flashback snapshot) does not copy its 40 kB; it is only ever replaced whole.
    lut: Arc<BumpLut>,
}

impl DoubleWishboneHardpoints {
    #[must_use]
    pub fn lut(&self) -> &BumpLut {
        &self.lut
    }
}

/// `CornerKinematicsState` (see the TS for each field).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CornerKinematicsState {
    pub tyre_top: Vec3,
    pub tyre_bottom: Vec3,
    pub dynamic_camber_delta_rad: f64,
    pub upright_camber_rad: f64,
    pub bump_steer_toe_in_rad: f64,
    pub road_steer_rad: f64,
    pub wheel_steer_rad: f64,
    pub kpi_rad: f64,
    pub caster_rad: f64,
    pub caster_trail_m: f64,
    pub scrub_radius_m: f64,
    pub kingpin_scrub_m: f64,
    pub kingpin_trail_m: f64,
    pub motion_ratio_norm: f64,
    pub tie_rod_leverage_norm: f64,
    pub contact_inboard_per_bump: f64,
    pub contact_forward_per_bump: f64,
    pub hub_inboard_per_bump: f64,
    pub hub_forward_per_bump: f64,
    pub steer_hub_drop_m: f64,
    pub fvic: [f64; 2],
    pub svic_pitch_slope: f64,
}

/// `createCornerKinematicsState`.
impl Default for CornerKinematicsState {
    fn default() -> Self {
        Self {
            tyre_top: [0.0; 3],
            tyre_bottom: [0.0; 3],
            dynamic_camber_delta_rad: 0.0,
            upright_camber_rad: 0.0,
            bump_steer_toe_in_rad: 0.0,
            road_steer_rad: 0.0,
            wheel_steer_rad: 0.0,
            kpi_rad: 0.0,
            caster_rad: 0.0,
            caster_trail_m: 0.0,
            scrub_radius_m: 0.0,
            kingpin_scrub_m: 0.0,
            kingpin_trail_m: 0.0,
            motion_ratio_norm: 1.0,
            tie_rod_leverage_norm: 1.0,
            contact_inboard_per_bump: 0.0,
            contact_forward_per_bump: 0.0,
            hub_inboard_per_bump: 0.0,
            hub_forward_per_bump: 0.0,
            steer_hub_drop_m: 0.0,
            fvic: [1.6, 0.05],
            svic_pitch_slope: 0.0,
        }
    }
}

/// `createCornerKinematicsState`.
#[must_use]
pub fn create_corner_kinematics_state() -> CornerKinematicsState {
    CornerKinematicsState::default()
}

/// `AxleKinematicsState`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleKinematicsState {
    pub left: CornerKinematicsState,
    pub right: CornerKinematicsState,
    pub roll_centre_height_m: f64,
    pub roll_centre_lat_offset_m: f64,
    pub anti_pitch_fraction: f64,
}

/// `createAxleKinematicsState`.
#[must_use]
pub fn create_axle_kinematics_state() -> AxleKinematicsState {
    AxleKinematicsState::default()
}

/// `Math.hypot(…) || 1`
fn hypot3_or_one(x: f64, y: f64, z: f64) -> f64 {
    let h = js::hypot3(x, y, z);
    if h == 0.0 || h.is_nan() { 1.0 } else { h }
}

/// `Math.sign(x || 1)`
fn sign_or_one(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() || x > 0.0 { 1.0 } else { -1.0 }
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/// `buildDoubleWishboneHardpoints`: the hardpoints (`raw` when it has six or
/// more points, else the geometry's defaults), the tie rod, the rack ratio
/// and leverage scale measured on them, and the bump table.
#[must_use]
pub fn build_double_wishbone_hardpoints(
    raw: Option<&[Vec3]>,
    is_front: bool,
    actuation: Option<Actuation>,
    options: &DoubleWishboneOptions,
) -> DoubleWishboneHardpoints {
    let actuation = actuation.unwrap_or(if is_front { Actuation::PullRod } else { Actuation::PushRod });
    let gt3 = options.geometry == KinematicsGeometry::Gt3;
    let hp: &[Vec3] = match raw {
        Some(r) if r.len() >= 6 => r,
        _ => match (gt3, is_front) {
            (true, true) => &GT3_FRONT_HARDPOINTS,
            (true, false) => &GT3_REAR_HARDPOINTS,
            (false, true) => &F1_FRONT_HARDPOINTS,
            (false, false) => &F1_REAR_HARDPOINTS,
        },
    };
    let car_steer = if hp.len() >= 8 {
        hp[6]
    } else if is_front {
        [0.666, 0.014, -0.082]
    } else {
        [0.718, 0.008, -0.075]
    };
    let tyre_steer = if hp.len() >= 8 {
        hp[7]
    } else if is_front {
        [0.096, -0.009, -0.074]
    } else {
        [0.104, 0.014, -0.072]
    };
    let mut out = DoubleWishboneHardpoints {
        car_top_front: hp[0],
        car_top_rear: hp[1],
        car_bottom_front: hp[2],
        car_bottom_rear: hp[3],
        tyre_top: hp[4],
        tyre_bottom: hp[5],
        car_steer,
        tyre_steer,
        tie_rod_length_m: js::hypot3(tyre_steer[0] - car_steer[0], tyre_steer[1] - car_steer[1], tyre_steer[2] - car_steer[2]),
        rack_travel_per_steer_rad: 1.0,
        tie_rod_leverage_scale: None,
        actuation,
        rocker_progressivity_per_m: options
            .rocker_progressivity_per_m
            .unwrap_or(if actuation == Actuation::PullRod { 1.35 } else { 1.15 }),
        static_caster_trail_m: options.static_caster_trail_m.unwrap_or(if gt3 { 0.025 } else { 0.012 }),
        is_strut: options.is_strut,
        lut: Arc::new(BumpLut {
            data: Vec::new(),
            kpi0: 0.0,
            svic_pitch_slope: 0.0,
            u_car_x: 0.0,
            u_car_y: 0.0,
            l_car_x: 0.0,
            l_car_y: 0.0,
            inv_dy0_dz0: 0.0,
            arm_sq: 0.0,
            tie_rod_len_sq: 0.0,
        }),
    };
    // The table depends on the points, the tie rod's length and the strut flag only
    out.lut = Arc::new(if out.is_strut { build_strut_bump_lut(&out) } else { build_wishbone_bump_lut(&out) });
    // Rack ratio: with 1 m per "radian", a 1 mm nudge of the rack reads straight off the left wheel's solved angle
    let nudge_m = 0.001;
    let mut s = CornerKinematicsState::default();
    solve_corner_kinematics_3d(&out, 0.0, nudge_m, true, 0.33, &mut s);
    let nudged = s.wheel_steer_rad;
    out.rack_travel_per_steer_rad = if nudged.abs() > 1e-6 { nudge_m / nudged } else { 0.0 };
    out.tie_rod_leverage_scale = Some(1.0);
    solve_corner_kinematics_3d(&out, 0.0, 0.0, true, 0.33, &mut s);
    let lev = s.tie_rod_leverage_norm;
    out.tie_rod_leverage_scale = if lev > 0.0 { Some(1.0 / lev) } else { None };
    out
}

/// Rodrigues: `v` about unit axis `k` by `angle`, and d(out)/d(angle).
#[allow(clippy::too_many_arguments, reason = "the TS's signature")]
fn rotate_around_axis(vx: f64, vy: f64, vz: f64, kx: f64, ky: f64, kz: f64, angle: f64) -> (Vec3, Vec3) {
    let c = det64::cos(angle);
    let s = det64::sin(angle);
    let dot = kx * vx + ky * vy + kz * vz;
    let cx = ky * vz - kz * vy;
    let cy = kz * vx - kx * vz;
    let cz = kx * vy - ky * vx;
    let out = [
        vx * c + cx * s + kx * dot * (1.0 - c),
        vy * c + cy * s + ky * dot * (1.0 - c),
        vz * c + cz * s + kz * dot * (1.0 - c),
    ];
    let d = [-vx * s + cx * c + kx * dot * s, -vy * s + cy * c + ky * dot * s, -vz * s + cz * c + kz * dot * s];
    (out, d)
}

/// Rodrigues by the angle whose cosine and sine are `c`, `s`.
#[allow(clippy::too_many_arguments, reason = "the TS's signature")]
fn rotate_cos_sin(vx: f64, vy: f64, vz: f64, kx: f64, ky: f64, kz: f64, c: f64, s: f64) -> Vec3 {
    let dot = kx * vx + ky * vy + kz * vz;
    [
        vx * c + (ky * vz - kz * vy) * s + kx * dot * (1.0 - c),
        vy * c + (kz * vx - kx * vz) * s + ky * dot * (1.0 - c),
        vz * c + (kx * vy - ky * vx) * s + kz * dot * (1.0 - c),
    ]
}

/// An angle in [−2π, 2π] wrapped to (−π, π].
fn fast_wrap_angle(a: f64) -> f64 {
    if a > core::f64::consts::PI {
        a - TWO_PI
    } else if a <= -core::f64::consts::PI {
        a + TWO_PI
    } else {
        a
    }
}

/// The tie rod's turn `psi` about the kingpin that puts it at its length
/// (the two roots' nearer to straight ahead; 0 when there is none).
fn tie_rod_psi(bc: Vec3, k1: Vec3, arm_a: Vec3, tie_rod_len_sq: f64, arm_sq: f64) -> f64 {
    let (bc_x, bc_y, bc_z) = (bc[0], bc[1], bc[2]);
    let (k1x, k1y, k1z) = (k1[0], k1[1], k1[2]);
    let k_arm = k1x * arm_a[0] + k1y * arm_a[1] + k1z * arm_a[2];
    let k_bc = k1x * bc_x + k1y * bc_y + k1z * bc_z;
    let p_cos = bc_x * arm_a[0] + bc_y * arm_a[1] + bc_z * arm_a[2] - k_bc * k_arm;
    let q_sin = bc_x * (k1y * arm_a[2] - k1z * arm_a[1]) + bc_y * (k1z * arm_a[0] - k1x * arm_a[2]) + bc_z * (k1x * arm_a[1] - k1y * arm_a[0]);
    let rhs = 0.5 * (tie_rod_len_sq - (bc_x * bc_x + bc_y * bc_y + bc_z * bc_z) - arm_sq) - k_bc * k_arm;
    let pq = js::hypot(p_cos, q_sin);
    if pq > 1e-9 {
        // V8's atan2 to the bit: at a knot where the closure sits at zero, an ulp off moves the static toe off exactly 0
        let phase = js::atan2(q_sin, p_cos);
        let spread = det64::acos(js::max(-1.0, js::min(1.0, rhs / pq)));
        let psi_a = fast_wrap_angle(phase + spread);
        let psi_b = fast_wrap_angle(phase - spread);
        if psi_a.abs() < psi_b.abs() { psi_a } else { psi_b }
    } else {
        0.0
    }
}

/// What both bump-table builders share after the ball joints: the upright's
/// alignment, the zero-steer tie-rod closure and the velocities per unit bump,
/// written to one knot.
struct Knot<'a> {
    hp: &'a DoubleWishboneHardpoints,
    k0: Vec3,
    arm0: Vec3,
    arm_sq: f64,
    tie_rod_len_sq: f64,
}

impl Knot<'_> {
    /// `top`, `bot`: the ball joints; `k`: top − bot (`k_sq` its squared
    /// length as the builder takes it); `v_b`, `om0`: the lower ball joint's
    /// velocity and the upright's angular velocity per unit bump.
    #[allow(clippy::too_many_arguments, reason = "the knot's inputs")]
    fn write(&self, o: &mut [f64], top: Vec3, bot: Vec3, kpi_rad: f64, caster_rad: f64, k1: Vec3, v_b: Vec3, om0: Vec3) {
        let hp = self.hp;
        let [k0x, k0y, k0z] = self.k0;
        let [k1x, k1y, k1z] = k1;
        // Upright alignment k0 -> k1
        let mut al_x = k0y * k1z - k0z * k1y;
        let mut al_y = k0z * k1x - k0x * k1z;
        let mut al_z = k0x * k1y - k0y * k1x;
        let al_sin = js::hypot3(al_x, al_y, al_z);
        let al_cos = k0x * k1x + k0y * k1y + k0z * k1z;
        if al_sin > 1e-12 {
            al_x /= al_sin;
            al_y /= al_sin;
            al_z /= al_sin;
        } else {
            al_x = 1.0;
            al_y = 0.0;
            al_z = 0.0;
        }
        let arm_a = rotate_cos_sin(self.arm0[0], self.arm0[1], self.arm0[2], al_x, al_y, al_z, al_cos, al_sin);
        let axis_a = rotate_cos_sin(1.0, 0.0, 0.0, al_x, al_y, al_z, al_cos, al_sin);
        let hub_a = rotate_cos_sin(-hp.tyre_bottom[0], -hp.tyre_bottom[1], -hp.tyre_bottom[2], al_x, al_y, al_z, al_cos, al_sin);

        // Zero-steer (rackM = 0) tie-rod closure
        let cs0 = hp.car_steer;
        let psi0 = tie_rod_psi(sub(bot, cs0), k1, arm_a, self.tie_rod_len_sq, self.arm_sq);
        let psi_cos0 = det64::cos(psi0);
        let psi_sin0 = det64::sin(psi0);
        let arm_s = rotate_cos_sin(arm_a[0], arm_a[1], arm_a[2], k1x, k1y, k1z, psi_cos0, psi_sin0);
        let spin = rotate_cos_sin(axis_a[0], axis_a[1], axis_a[2], k1x, k1y, k1z, psi_cos0, psi_sin0);
        let hub = rotate_cos_sin(hub_a[0], hub_a[1], hub_a[2], k1x, k1y, k1z, psi_cos0, psi_sin0);

        let [bot_x, bot_y, bot_z] = bot;
        let w_x0 = bot_x + hub[0];
        let w_y0 = bot_y + hub[1];
        let w_z0 = bot_z + hub[2];
        let [a_x0, a_y0, a_z0] = spin;
        let upright_camber0 = det64::asin(js::max(-1.0, js::min(1.0, a_y0)));
        let toe_in0 = det64::atan2(-a_z0, a_x0);
        let inv_g_len0 = 1.0 / js::max(1e-9, 1.0 - a_y0 * a_y0).sqrt();
        let g_unit_x0 = a_y0 * a_x0 * inv_g_len0;
        let g_unit_y0 = (a_y0 * a_y0 - 1.0) * inv_g_len0;
        let g_unit_z0 = a_y0 * a_z0 * inv_g_len0;

        let [rs_x, rs_y, rs_z] = arm_s;
        let [v_bx, v_by, v_bz] = v_b;
        let [om0x, om0y, om0z] = om0;
        let tc_x = bot_x + rs_x - cs0[0];
        let tc_y = bot_y + rs_y - cs0[1];
        let tc_z = bot_z + rs_z - cs0[2];
        let vs_x = v_bx + om0y * rs_z - om0z * rs_y;
        let vs_y = v_by + om0z * rs_x - om0x * rs_z;
        let vs_z = v_bz + om0x * rs_y - om0y * rs_x;
        let turn_den = tc_x * (k1y * rs_z - k1z * rs_y) + tc_y * (k1z * rs_x - k1x * rs_z) + tc_z * (k1x * rs_y - k1y * rs_x);
        let turn_rate0 = if turn_den.abs() > 1e-9 { -(tc_x * vs_x + tc_y * vs_y + tc_z * vs_z) / turn_den } else { 0.0 };
        let abs_dpsi_drack0 = if turn_den.abs() > 1e-9 { (tc_x / turn_den).abs() } else { 0.0 };
        let om_x0 = om0x + turn_rate0 * k1x;
        let om_y0 = om0y + turn_rate0 * k1y;
        let om_z0 = om0z + turn_rate0 * k1z;
        let v_wx0 = v_bx + om_y0 * hub[2] - om_z0 * hub[1];
        let v_wy0 = v_by + om_z0 * hub[0] - om_x0 * hub[2];
        let v_wz0 = v_bz + om_x0 * hub[1] - om_y0 * hub[0];
        let per_hub0 = 1.0 / (if v_wy0.abs() > 0.2 { v_wy0 } else { 1.0 });

        o.copy_from_slice(&[
            top[0],
            top[1],
            top[2],
            bot_x,
            bot_y,
            bot_z,
            kpi_rad,
            caster_rad,
            k1x,
            k1y,
            k1z,
            arm_a[0],
            arm_a[1],
            arm_a[2],
            axis_a[0],
            axis_a[1],
            axis_a[2],
            hub_a[0],
            hub_a[1],
            hub_a[2],
            v_bx,
            v_by,
            v_bz,
            om0x,
            om0y,
            om0z,
            upright_camber0,
            toe_in0,
            w_x0,
            w_y0,
            w_z0,
            g_unit_x0,
            g_unit_y0,
            g_unit_z0,
            v_wx0 * per_hub0,
            v_wz0 * per_hub0,
            (om_y0 * g_unit_z0 - om_z0 * g_unit_y0) * per_hub0,
            (om_x0 * g_unit_y0 - om_y0 * g_unit_x0) * per_hub0,
            abs_dpsi_drack0,
        ]);
    }
}

/// The knot's bump (m).
#[allow(clippy::cast_precision_loss, reason = "i <= 128")]
fn knot_z(i: usize) -> f64 {
    LUT_MIN_Z + (i as f64 / LUT_INTERVALS as f64) * (LUT_MAX_Z - LUT_MIN_Z)
}

/// The lower ball joint at bump `z`: the arm's angle by Newton on its height,
/// then the joint and d(joint)/d(angle).
#[allow(clippy::too_many_arguments, reason = "the arm's description")]
fn lower_joint(r_l0: Vec3, kl: Vec3, lift_sign: f64, arm_len: f64, z: f64, sin_cap: f64, ang_cap: f64, iters: usize) -> (Vec3, Vec3) {
    let mut theta = lift_sign * det64::asin(js::max(-sin_cap, js::min(sin_cap, z / arm_len)));
    for _ in 0..iters {
        let (rot, d) = rotate_around_axis(r_l0[0], r_l0[1], r_l0[2], kl[0], kl[1], kl[2], theta);
        let err_y = rot[1] - r_l0[1] - z;
        if d[1].abs() < 1e-4 {
            break;
        }
        theta = js::max(-ang_cap, js::min(ang_cap, theta - err_y / d[1]));
    }
    rotate_around_axis(r_l0[0], r_l0[1], r_l0[2], kl[0], kl[1], kl[2], theta)
}

/// The lower ball joint's velocity per unit bump from its d/d(angle).
fn bump_velocity(d_rot_l: Vec3) -> Vec3 {
    let d_by = if d_rot_l[1].abs() > 1e-6 { d_rot_l[1] } else { 1e-6 };
    [d_rot_l[0] / d_by, d_rot_l[1] / d_by, d_rot_l[2] / d_by]
}

/// A hinge axis from `front` to `rear`, unit.
fn hinge_axis(front: Vec3, rear: Vec3) -> (Vec3, Vec3) {
    let ax = sub(rear, front);
    let len = hypot3_or_one(ax[0], ax[1], ax[2]);
    (ax, [ax[0] / len, ax[1] / len, ax[2] / len])
}

/// `buildWishboneBumpLut`.
#[allow(clippy::similar_names, reason = "the TS's names")]
fn build_wishbone_bump_lut(hp: &DoubleWishboneHardpoints) -> BumpLut {
    let (l_ax, kl) = hinge_axis(hp.car_bottom_front, hp.car_bottom_rear);
    let r_l0 = sub(hp.tyre_bottom, hp.car_bottom_front);
    let lift_l = kl[2] * r_l0[0] - kl[0] * r_l0[2];
    let arm_len_l = js::max(0.2, lift_l.abs());
    let lift_l_sign = sign_or_one(lift_l);

    let (u_ax, ku) = hinge_axis(hp.car_top_front, hp.car_top_rear);
    let r_u0 = sub(hp.tyre_top, hp.car_top_front);
    let lift_u = ku[2] * r_u0[0] - ku[0] * r_u0[2];
    let arm_len_u = js::max(0.18, lift_u.abs());
    let lift_u_sign = sign_or_one(lift_u);

    let [up_dx0, up_dy0, up_dz0] = sub(hp.tyre_top, hp.tyre_bottom);
    let upright_len_sq = up_dx0 * up_dx0 + up_dy0 * up_dy0 + up_dz0 * up_dz0;
    let k0_len = {
        let l = upright_len_sq.sqrt();
        if l == 0.0 || l.is_nan() { 1.0 } else { l }
    };
    let k0 = [up_dx0 / k0_len, up_dy0 / k0_len, up_dz0 / k0_len];
    let kpi0 = det64::atan2(up_dx0, up_dy0);

    let arm0 = sub(hp.tyre_steer, hp.tyre_bottom);
    let arm_sq = arm0[0] * arm0[0] + arm0[1] * arm0[1] + arm0[2] * arm0[2];
    let tie_rod_len_sq = hp.tie_rod_length_m * hp.tie_rod_length_m;

    let u_car_x = 0.5 * (hp.car_top_front[0] + hp.car_top_rear[0]);
    let u_car_y = 0.5 * (hp.car_top_front[1] + hp.car_top_rear[1]);
    let l_car_x = 0.5 * (hp.car_bottom_front[0] + hp.car_bottom_rear[0]);
    let l_car_y = 0.5 * (hp.car_bottom_front[1] + hp.car_bottom_rear[1]);

    let sv_slope_u = u_ax[1] / js::max(0.1, u_ax[2].abs());
    let sv_slope_l = l_ax[1] / js::max(0.1, l_ax[2].abs());
    let svic_pitch_slope = 0.5 * (sv_slope_u.abs() + sv_slope_l.abs());
    let inv_dy0_dz0 = up_dz0 / js::max(0.05, up_dy0);

    let knot = Knot { hp, k0, arm0, arm_sq, tie_rod_len_sq };
    let mut data = vec![0.0; LUT_SAMPLES * LUT_STRIDE];
    for (i, o) in data.chunks_exact_mut(LUT_STRIDE).enumerate() {
        let z = knot_z(i);
        // 1. Lower ball joint (the legacy iteration counts and caps inside ±80 mm)
        let wide = z.abs() > 0.08;
        let sin_cap = if wide { 0.85 } else { 0.45 };
        let ang_cap = if wide { MAX_ARM_ANGLE_RAD } else { 0.5 };
        let lower_iters = if wide { 5 } else { 3 };
        let upper_iters = if wide { 5 } else { 4 };
        let (rot_l, d_rot_l) = lower_joint(r_l0, kl, lift_l_sign, arm_len_l, z, sin_cap, ang_cap, lower_iters);
        let bot = [hp.car_bottom_front[0] + rot_l[0], hp.car_bottom_front[1] + rot_l[1], hp.car_bottom_front[2] + rot_l[2]];

        // 2. Upper ball joint keeping the upright's length
        let mut theta_u = lift_u_sign * det64::asin(js::max(-sin_cap, js::min(sin_cap, z / arm_len_u)));
        for _ in 0..upper_iters {
            let (rot_u, d) = rotate_around_axis(r_u0[0], r_u0[1], r_u0[2], ku[0], ku[1], ku[2], theta_u);
            let tx = hp.car_top_front[0] + rot_u[0] - bot[0];
            let ty = hp.car_top_front[1] + rot_u[1] - bot[1];
            let tz = hp.car_top_front[2] + rot_u[2] - bot[2];
            let err = tx * tx + ty * ty + tz * tz - upright_len_sq;
            let deriv = 2.0 * (tx * d[0] + ty * d[1] + tz * d[2]);
            if deriv.abs() < 1e-6 {
                break;
            }
            theta_u = js::max(-ang_cap, js::min(ang_cap, theta_u - err / deriv));
        }
        let (rot_u, d_rot_u) = rotate_around_axis(r_u0[0], r_u0[1], r_u0[2], ku[0], ku[1], ku[2], theta_u);
        let top = [hp.car_top_front[0] + rot_u[0], hp.car_top_front[1] + rot_u[1], hp.car_top_front[2] + rot_u[2]];

        // 3. The kingpin
        let [kx, ky, kz] = sub(top, bot);
        let kpi_rad = det64::atan2(kx, js::max(0.05, ky));
        let caster_rad = det64::atan2(-kz, js::max(0.05, ky));
        let k_sq = kx * kx + ky * ky + kz * kz;
        let k_len = {
            let l = k_sq.sqrt();
            if l == 0.0 || l.is_nan() { 1.0 } else { l }
        };
        let k1 = [kx / k_len, ky / k_len, kz / k_len];

        // 5. Hinge velocities and the upright's angular velocity across the kingpin per unit bump
        let v_b = bump_velocity(d_rot_l);
        let d_ue = kx * d_rot_u[0] + ky * d_rot_u[1] + kz * d_rot_u[2];
        let theta_u_rate = if d_ue.abs() > 1e-9 { (kx * v_b[0] + ky * v_b[1] + kz * v_b[2]) / d_ue } else { 0.0 };
        let dv_x = d_rot_u[0] * theta_u_rate - v_b[0];
        let dv_y = d_rot_u[1] * theta_u_rate - v_b[1];
        let dv_z = d_rot_u[2] * theta_u_rate - v_b[2];
        let om0 = [(ky * dv_z - kz * dv_y) / k_sq, (kz * dv_x - kx * dv_z) / k_sq, (kx * dv_y - ky * dv_x) / k_sq];

        knot.write(o, top, bot, kpi_rad, caster_rad, k1, v_b, om0);
    }
    BumpLut { data, kpi0, svic_pitch_slope, u_car_x, u_car_y, l_car_x, l_car_y, inv_dy0_dz0, arm_sq, tie_rod_len_sq }
}

/// `buildStrutBumpLut`: the upper mount fixed at `tyre_top`, the strut
/// telescoping along mount − lower ball joint.
#[allow(clippy::similar_names, reason = "the TS's names")]
fn build_strut_bump_lut(hp: &DoubleWishboneHardpoints) -> BumpLut {
    let (l_ax, kl) = hinge_axis(hp.car_bottom_front, hp.car_bottom_rear);
    let r_l0 = sub(hp.tyre_bottom, hp.car_bottom_front);
    let lift_l = kl[2] * r_l0[0] - kl[0] * r_l0[2];
    let arm_len_l = js::max(0.2, lift_l.abs());
    let lift_l_sign = sign_or_one(lift_l);

    let top = hp.tyre_top;
    let [st_dx0, st_dy0, st_dz0] = sub(top, hp.tyre_bottom);
    let k0_len = hypot3_or_one(st_dx0, st_dy0, st_dz0);
    let k0 = [st_dx0 / k0_len, st_dy0 / k0_len, st_dz0 / k0_len];
    let kpi0 = det64::atan2(st_dx0, js::max(0.05, st_dy0));

    let arm0 = sub(hp.tyre_steer, hp.tyre_bottom);
    let arm_sq = arm0[0] * arm0[0] + arm0[1] * arm0[1] + arm0[2] * arm0[2];
    let tie_rod_len_sq = hp.tie_rod_length_m * hp.tie_rod_length_m;

    let l_car_x = 0.5 * (hp.car_bottom_front[0] + hp.car_bottom_rear[0]);
    let l_car_y = 0.5 * (hp.car_bottom_front[1] + hp.car_bottom_rear[1]);
    let u_car_x = top[0] + st_dy0 / k0_len;
    let u_car_y = top[1] - st_dx0 / k0_len;

    let sv_slope_l = l_ax[1] / js::max(0.1, l_ax[2].abs());
    let sv_slope_strut = st_dz0.abs() / js::max(0.1, st_dy0);
    let svic_pitch_slope = 0.5 * (sv_slope_l.abs() + sv_slope_strut);
    let inv_dy0_dz0 = st_dz0 / js::max(0.05, st_dy0);

    let knot = Knot { hp, k0, arm0, arm_sq, tie_rod_len_sq };
    let mut data = vec![0.0; LUT_SAMPLES * LUT_STRIDE];
    for (i, o) in data.chunks_exact_mut(LUT_STRIDE).enumerate() {
        let z = knot_z(i);
        let (rot_l, d_rot_l) = lower_joint(r_l0, kl, lift_l_sign, arm_len_l, z, 0.85, MAX_ARM_ANGLE_RAD, 5);
        let bot = [hp.car_bottom_front[0] + rot_l[0], hp.car_bottom_front[1] + rot_l[1], hp.car_bottom_front[2] + rot_l[2]];

        let [kx, ky, kz] = sub(top, bot);
        let kpi_rad = det64::atan2(kx, js::max(0.05, ky));
        let caster_rad = det64::atan2(-kz, js::max(0.05, ky));
        let k_sq = js::max(1e-4, kx * kx + ky * ky + kz * kz);
        let k_len = k_sq.sqrt();
        let k1 = [kx / k_len, ky / k_len, kz / k_len];

        let v_b = bump_velocity(d_rot_l);
        let [v_bx, v_by, v_bz] = v_b;
        let om0 = [(v_by * kz - v_bz * ky) / k_sq, (v_bz * kx - v_bx * kz) / k_sq, (v_bx * ky - v_by * kx) / k_sq];

        knot.write(o, top, bot, kpi_rad, caster_rad, k1, v_b, om0);
    }
    BumpLut { data, kpi0, svic_pitch_slope, u_car_x, u_car_y, l_car_x, l_car_y, inv_dy0_dz0, arm_sq, tie_rod_len_sq }
}

/// `solveCornerKinematics3D`: one corner at bump `z_bump_m` (+ compression),
/// commanded road-wheel angle `nominal_steer_rad` (+ left) and loaded radius.
#[allow(clippy::too_many_lines, clippy::similar_names, reason = "one solve, the TS's names")]
pub fn solve_corner_kinematics_3d(
    hp: &DoubleWishboneHardpoints,
    z_bump_m: f64,
    nominal_steer_rad: f64,
    is_left: bool,
    loaded_radius_m: f64,
    out: &mut CornerKinematicsState,
) {
    let z = js::max(LUT_MIN_Z, js::min(LUT_MAX_Z, js::finite_or(z_bump_m, 0.0)));
    let radius = js::max(0.1, js::finite_or(loaded_radius_m, 0.33));

    let lut = &hp.lut;
    let pos = (z - LUT_MIN_Z) * LUT_INV_DZ;
    // `pos | 0`: pos is in [0, 128]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "0 <= pos <= 128")]
    let mut idx = pos as usize;
    if idx >= LUT_INTERVALS {
        idx = LUT_INTERVALS - 1;
    }
    #[allow(clippy::cast_precision_loss, reason = "idx <= 127")]
    let t = pos - idx as f64;
    let d0 = &lut.data[idx * LUT_STRIDE..(idx + 1) * LUT_STRIDE];
    let d1 = &lut.data[(idx + 1) * LUT_STRIDE..(idx + 2) * LUT_STRIDE];
    let at = |k: usize| d0[k] + (d1[k] - d0[k]) * t;

    // 1-2. The ball joints and kingpin angles
    let top_x = at(0);
    let top_y = at(1);
    let top_z = at(2);
    let bot_x = at(3);
    let bot_y = at(4);
    let bot_z = at(5);
    let kpi_rad = at(6);
    let caster_rad = at(7);

    // 3. The kingpin at the ground
    let kx = top_x - bot_x;
    let ky = top_y - bot_y;
    let kz = top_z - bot_z;
    let inv_ky = 1.0 / js::max(0.05, ky);
    let s_ground_num = -hp.tyre_bottom[1] - radius;
    let s_ground = s_ground_num * inv_ky;
    let kp_ground_x = bot_x + s_ground * kx;
    let scrub_radius_m = js::max(0.008, js::min(0.042, 0.022 + kp_ground_x * 0.35));
    let trail_delta = s_ground * kz - s_ground_num * lut.inv_dy0_dz0;
    let caster_trail_m = js::max(0.002, hp.static_caster_trail_m + js::max(-0.015, js::min(0.015, trail_delta)));

    // 4. Bump steer and Ackermann
    let arc_diff_x = (top_x - hp.tyre_top[0]) - (bot_x - hp.tyre_bottom[0]);
    let bump_steer_toe_in_rad = js::max(-0.006, js::min(0.006, arc_diff_x * 0.12 - z * z * 0.18));
    let bump_steer_left_rad = if is_left { -bump_steer_toe_in_rad } else { bump_steer_toe_in_rad };
    let road_steer_rad = if nominal_steer_rad == 0.0 {
        bump_steer_left_rad
    } else {
        let ackermann_coeff = 0.14;
        let sin_nom = det64::sin(nominal_steer_rad);
        let signed_ackermann = if is_left {
            nominal_steer_rad * (1.0 + ackermann_coeff * sin_nom)
        } else {
            nominal_steer_rad * (1.0 - ackermann_coeff * sin_nom)
        };
        signed_ackermann + bump_steer_left_rad
    };

    // 5. Camber from the wishbones and from caster / KPI under steer
    let wishbone_camber_inward_rad = -(kpi_rad - lut.kpi0);
    let sin_road = det64::sin(road_steer_rad);
    let cos_road = det64::cos(road_steer_rad);
    let caster_camber_sign = if is_left { sin_road } else { -sin_road };
    let steer_camber_inward_rad = caster_rad * caster_camber_sign * 0.35 + kpi_rad * (1.0 - cos_road) * 0.5;
    let dynamic_camber_delta_rad = wishbone_camber_inward_rad + steer_camber_inward_rad;

    // 6. Front-view instant centre
    let slope_u = if hp.is_strut { -kx * inv_ky } else { (lut.u_car_y - top_y) / js::max(0.1, lut.u_car_x - top_x) };
    let slope_l = (lut.l_car_y - bot_y) / js::max(0.1, lut.l_car_x - bot_x);
    let (mut ic_u, mut ic_v) = (1.6, 0.05);
    if (slope_u - slope_l).abs() > 1e-4 {
        ic_u = (bot_y - slope_l * bot_x - top_y + slope_u * top_x) / (slope_u - slope_l);
        ic_v = top_y + slope_u * (ic_u - top_x);
    }

    // 8. Rocker motion ratio
    let motion_ratio_norm = js::max(0.85, js::min(1.28, 1.0 + hp.rocker_progressivity_per_m * z));

    // 9-10. The upright's pose and velocities per unit bump; the unsteered kingpin ground offsets
    let w_x0 = at(28);
    let w_y0 = at(29);
    let w_z0 = at(30);
    let g_unit_x0 = at(31);
    let g_unit_y0 = at(32);
    let g_unit_z0 = at(33);
    let cp_x0 = w_x0 + radius * g_unit_x0;
    let cp_y0 = w_y0 + radius * g_unit_y0;
    let cp_z0 = w_z0 + radius * g_unit_z0;
    let s_kp0 = (cp_y0 - bot_y) * inv_ky;
    let kingpin_scrub_m = bot_x + s_kp0 * kx - cp_x0;
    let kingpin_trail_m = bot_z + s_kp0 * kz - cp_z0;

    let lev_scale = hp.tie_rod_leverage_scale.unwrap_or(hp.rack_travel_per_steer_rad);
    let unit_scale = hp.tie_rod_leverage_scale == Some(1.0);
    let lev_norm = |raw: f64| if unit_scale { raw } else { js::min(1.65, js::max(0.55, raw)) };

    let upright_camber_rad;
    let wheel_steer_rad;
    let tie_rod_leverage_norm;
    let contact_inboard_per_bump;
    let contact_forward_per_bump;
    let hub_inboard_per_bump;
    let hub_forward_per_bump;
    let mut steer_hub_drop_m = 0.0;

    if nominal_steer_rad == 0.0 {
        // Straight ahead: the zero-steer tie-rod closure is in the table
        upright_camber_rad = at(26);
        let toe_in0 = at(27);
        wheel_steer_rad = if is_left { -toe_in0 } else { toe_in0 };
        hub_inboard_per_bump = at(34);
        hub_forward_per_bump = at(35);
        let cp_inboard_per_r0 = at(36);
        let cp_forward_per_r0 = at(37);
        contact_inboard_per_bump = hub_inboard_per_bump + radius * cp_inboard_per_r0;
        contact_forward_per_bump = hub_forward_per_bump + radius * cp_forward_per_r0;
        let abs_dpsi_drack0 = at(38);
        let raw = abs_dpsi_drack0 * lev_scale;
        tie_rod_leverage_norm = if abs_dpsi_drack0 > 0.0 && lev_scale > 0.0 { lev_norm(raw) } else { 1.0 };
    } else {
        // Steered: the aligned basis and bump velocities from the table, the tie rod's turn in closed form
        let k1 = [at(8), at(9), at(10)];
        let [k1x, k1y, k1z] = k1;
        let arm_a = [at(11), at(12), at(13)];
        let axis_a = [at(14), at(15), at(16)];
        let hub_a = [at(17), at(18), at(19)];
        let v_bx = at(20);
        let v_by = at(21);
        let v_bz = at(22);
        let mut om_x = at(23);
        let mut om_y = at(24);
        let mut om_z = at(25);

        let rack_m = nominal_steer_rad * hp.rack_travel_per_steer_rad;
        let cs_x = hp.car_steer[0] + if is_left { -rack_m } else { rack_m };
        let cs_y = hp.car_steer[1];
        let cs_z = hp.car_steer[2];

        let psi = tie_rod_psi([bot_x - cs_x, bot_y - cs_y, bot_z - cs_z], k1, arm_a, lut.tie_rod_len_sq, lut.arm_sq);
        let psi_cos = det64::cos(psi);
        let psi_sin = det64::sin(psi);
        let arm_s = rotate_cos_sin(arm_a[0], arm_a[1], arm_a[2], k1x, k1y, k1z, psi_cos, psi_sin);
        let spin = rotate_cos_sin(axis_a[0], axis_a[1], axis_a[2], k1x, k1y, k1z, psi_cos, psi_sin);
        let hub = rotate_cos_sin(hub_a[0], hub_a[1], hub_a[2], k1x, k1y, k1z, psi_cos, psi_sin);

        let w_y = bot_y + hub[1];
        // The straight wheel's centre at this travel against the turned one's
        steer_hub_drop_m = w_y0 - w_y;
        let [a_x, a_y, a_z] = spin;
        upright_camber_rad = det64::asin(js::max(-1.0, js::min(1.0, a_y)));
        let toe_in_rad = det64::atan2(-a_z, a_x);
        wheel_steer_rad = if is_left { -toe_in_rad } else { toe_in_rad };

        let inv_g_len = 1.0 / js::max(1e-9, 1.0 - a_y * a_y).sqrt();
        let rc_x = radius * a_y * a_x * inv_g_len;
        let rc_y = radius * (a_y * a_y - 1.0) * inv_g_len;
        let rc_z = radius * a_y * a_z * inv_g_len;

        let [rs_x, rs_y, rs_z] = arm_s;
        let tc_x = bot_x + rs_x - cs_x;
        let tc_y = bot_y + rs_y - cs_y;
        let tc_z = bot_z + rs_z - cs_z;
        let vs_x = v_bx + om_y * rs_z - om_z * rs_y;
        let vs_y = v_by + om_z * rs_x - om_x * rs_z;
        let vs_z = v_bz + om_x * rs_y - om_y * rs_x;
        let turn_den = tc_x * (k1y * rs_z - k1z * rs_y) + tc_y * (k1z * rs_x - k1x * rs_z) + tc_z * (k1x * rs_y - k1y * rs_x);
        let turn_rate = if turn_den.abs() > 1e-9 { -(tc_x * vs_x + tc_y * vs_y + tc_z * vs_z) / turn_den } else { 0.0 };
        let dpsi_drack = if turn_den.abs() > 1e-9 { (tc_x * if is_left { -1.0 } else { 1.0 }) / turn_den } else { 0.0 };
        let raw = (dpsi_drack * lev_scale).abs();
        tie_rod_leverage_norm = if dpsi_drack != 0.0 && lev_scale > 0.0 { lev_norm(raw) } else { 1.0 };

        om_x += turn_rate * k1x;
        om_y += turn_rate * k1y;
        om_z += turn_rate * k1z;
        let v_wx = v_bx + om_y * hub[2] - om_z * hub[1];
        let v_wy = v_by + om_z * hub[0] - om_x * hub[2];
        let v_wz = v_bz + om_x * hub[1] - om_y * hub[0];
        let v_cx = v_wx + om_y * rc_z - om_z * rc_y;
        let v_cz = v_wz + om_x * rc_y - om_y * rc_x;
        let per_hub = 1.0 / (if v_wy.abs() > 0.2 { v_wy } else { 1.0 });
        contact_inboard_per_bump = v_cx * per_hub;
        contact_forward_per_bump = v_cz * per_hub;
        hub_inboard_per_bump = v_wx * per_hub;
        hub_forward_per_bump = v_wz * per_hub;
    }

    out.tyre_top = [top_x, top_y, top_z];
    out.tyre_bottom = [bot_x, bot_y, bot_z];
    out.dynamic_camber_delta_rad = dynamic_camber_delta_rad;
    out.upright_camber_rad = upright_camber_rad;
    out.bump_steer_toe_in_rad = bump_steer_toe_in_rad;
    out.road_steer_rad = road_steer_rad;
    out.wheel_steer_rad = wheel_steer_rad;
    out.kpi_rad = kpi_rad;
    out.caster_rad = caster_rad;
    out.caster_trail_m = caster_trail_m;
    out.scrub_radius_m = scrub_radius_m;
    out.kingpin_scrub_m = kingpin_scrub_m;
    out.kingpin_trail_m = kingpin_trail_m;
    out.motion_ratio_norm = motion_ratio_norm;
    out.tie_rod_leverage_norm = tie_rod_leverage_norm;
    out.contact_inboard_per_bump = contact_inboard_per_bump;
    out.contact_forward_per_bump = contact_forward_per_bump;
    out.hub_inboard_per_bump = hub_inboard_per_bump;
    out.hub_forward_per_bump = hub_forward_per_bump;
    out.steer_hub_drop_m = steer_hub_drop_m;
    out.fvic = [ic_u, ic_v];
    out.svic_pitch_slope = lut.svic_pitch_slope;
}

/// `solveAxleKinematics3D`: both corners, the roll centre's height and
/// lateral offset, and the anti-dive / anti-squat slope.
#[allow(clippy::too_many_arguments, reason = "the TS's signature")]
pub fn solve_axle_kinematics_3d(
    hp: &DoubleWishboneHardpoints,
    z_bump_left_m: f64,
    z_bump_right_m: f64,
    nominal_steer_rad: f64,
    track_width_m: f64,
    loaded_radius_left_m: f64,
    loaded_radius_right_m: f64,
    out: &mut AxleKinematicsState,
) {
    solve_corner_kinematics_3d(hp, z_bump_left_m, nominal_steer_rad, true, loaded_radius_left_m, &mut out.left);
    solve_corner_kinematics_3d(hp, z_bump_right_m, nominal_steer_rad, false, loaded_radius_right_m, &mut out.right);
    let (left, right) = (&out.left, &out.right);

    let half_track = 0.5 * track_width_m;
    let r_mean = 0.5 * (loaded_radius_left_m + loaded_radius_right_m);
    let slope_l = (left.fvic[1] + loaded_radius_left_m) / js::max(0.25, left.fvic[0]);
    let slope_r = (right.fvic[1] + loaded_radius_right_m) / js::max(0.25, right.fvic[0]);
    let denom = js::max(0.1, slope_l + slope_r);
    let raw_lat_offset = half_track * ((slope_r - slope_l) / denom);
    let raw_height = (2.0 * half_track * slope_l * slope_r) / denom;
    let anti = 0.5 * (left.contact_forward_per_bump + right.contact_forward_per_bump);
    out.roll_centre_lat_offset_m = js::max(-0.18, js::min(0.18, raw_lat_offset));
    out.roll_centre_height_m = js::max(-0.02, js::min(r_mean * 0.65, raw_height));
    out.anti_pitch_fraction = anti;
}
