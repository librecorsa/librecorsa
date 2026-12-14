//! Aerodynamics in the road's frame, ported from
//! `f12026-car/aero-road-frame.ts`: floor clearance above an axle's road
//! plane, roll relative to the road, the strut-length factor on a graded or
//! banked road, the side force and weathercock moment from sideslip and yaw
//! rate, and the wing elements' convective lag. Each reduces bit for bit to
//! its flat-ground form when the road normal is (0, 1, 0).

use alloc::vec;
use alloc::vec::Vec;

use lc_math::det64;

use crate::config::{AeroData, ChassisData, WingName};
use crate::js;

/// A vector (x, y, z).
pub type Vec3 = [f64; 3];

/// A wheel's contact with the road (`WheelRoadContact`): whether it is on
/// it, its hardpoint in the world, and the road's unit normal under it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WheelRoadContact {
    pub grounded: bool,
    pub hardpoint_world: Vec3,
    pub ground_normal: Vec3,
}

/// `AeroSideForceParams`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AeroSideForceParams {
    /// d(Cy·A)/dβ at small sideslip (m²/rad).
    pub slope_area: f64,
    /// The side force's centre of pressure ahead of the CG (m, − behind it).
    pub pos_z: f64,
    /// … and above it (m).
    pub pos_y: f64,
}

/// `WingAeroLagState`: the lagged coefficients of the wing-element path.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WingAeroLagState {
    pub initialized: bool,
    pub wing_cl_a: Vec<f64>,
    pub body_front_cl_a: f64,
    pub body_rear_cl_a: f64,
    pub drag_cd_a: f64,
    pub drag_moment_cd_a_y: f64,
}

/// The TS's `clamp`: `v < lo ? lo : v > hi ? hi : v` (NaN stays NaN).
fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

fn flat(n: Vec3) -> bool {
    n[0] == 0.0 && n[2] == 0.0 && n[1] == 1.0
}

/// `axleRoadClearance`: the pickup's clearance (m) along the axle's road
/// normal above the road plane between its tyres (ground heights `g_l`,
/// `g_r`), and that normal.
#[must_use]
pub fn axle_road_clearance(pickup: Vec3, w_l: &WheelRoadContact, w_r: &WheelRoadContact, g_l: f64, g_r: f64) -> (f64, Vec3) {
    let n = if w_l.grounded && w_r.grounded {
        let (gl, gr) = (w_l.ground_normal, w_r.ground_normal);
        let (nx, ny, nz) = (gl[0] + gr[0], gl[1] + gr[1], gl[2] + gr[2]);
        let len = js::hypot3(nx, ny, nz);
        if len > 1e-6 { [nx / len, ny / len, nz / len] } else { [0.0, 1.0, 0.0] }
    } else if w_l.grounded {
        w_l.ground_normal
    } else if w_r.grounded {
        w_r.ground_normal
    } else {
        [0.0, 1.0, 0.0]
    };
    let gy = 0.5 * (g_l + g_r);
    // Flat road: bit-identical to `pickup.y - 0.5 * (gL + gR)`
    if flat(n) {
        return (pickup[1] - gy, n);
    }
    let gx = 0.5 * (w_l.hardpoint_world[0] + w_r.hardpoint_world[0]);
    let gz = 0.5 * (w_l.hardpoint_world[2] + w_r.hardpoint_world[2]);
    ((pickup[0] - gx) * n[0] + (pickup[1] - gy) * n[1] + (pickup[2] - gz) * n[2], n)
}

/// `roadRelativeRollRad`: the body's roll (rad) against the mean of the front
/// and rear road normals.
#[must_use]
pub fn road_relative_roll_rad(ex: Vec3, n_front: Vec3, n_rear: Vec3) -> f64 {
    let nx = n_front[0] + n_rear[0];
    let ny = n_front[1] + n_rear[1];
    let nz = n_front[2] + n_rear[2];
    if nx == 0.0 && nz == 0.0 {
        return det64::asin(clamp(ex[1], -1.0, 1.0));
    }
    let len = js::hypot3(nx, ny, nz);
    if len > 1e-6 {
        let (nx, ny, nz) = (nx / len, ny / len, nz / len);
        det64::asin(clamp(ex[0] * nx + ex[1] * ny + ex[2] * nz, -1.0, 1.0))
    } else {
        det64::asin(clamp(ex[1], -1.0, 1.0))
    }
}

/// `roadNormalStrutScale`: world-Y hardpoint-to-hub separation to strut
/// length along the body's `ey`: `g.ny / max(0.3, ey · g)`, `1 / up_y` on a
/// flat road or in the air.
#[must_use]
pub fn road_normal_strut_scale(grounded: bool, g: Vec3, ey: Vec3, up_y: f64) -> f64 {
    if !grounded || flat(g) {
        return 1.0 / up_y;
    }
    let ey_dot_g = js::max(0.3, ey[0] * g[0] + ey[1] * g[1] + ey[2] * g[2]);
    g[1] / ey_dot_g
}

/// `resolveAeroSideForceParams`: the config's side-force slope area and
/// centre of pressure, or defaults scaled from the wheelbase, drag area and
/// wing / floor layout.
#[must_use]
pub fn resolve_aero_side_force_params(aero: &AeroData, chassis: &ChassisData) -> AeroSideForceParams {
    let l = chassis.wheelbase;
    let has_rear_wing = aero.wings.iter().any(|w| w.name == WingName::RearWing);
    let has_floor = aero.rh_map.is_some() || aero.wings.iter().any(|w| w.name == WingName::VenturiFloor);
    let drag_ref = match &aero.rh_map {
        Some(m) => m.cd_a,
        None if aero.drag > 0.0 => aero.drag,
        None => 0.85,
    };
    let default_slope_area = clamp(0.75 * l + 0.45 * drag_ref, 1.8, 3.6);
    let default_pos_z = if has_rear_wing && has_floor {
        -0.15 * l
    } else if has_rear_wing {
        -0.11 * l
    } else {
        -0.06 * l
    };
    AeroSideForceParams {
        slope_area: aero.side_force_slope_area.map_or(default_slope_area, |a| js::max(0.0, a)),
        pos_z: aero.side_force_pos_z.unwrap_or(default_pos_z),
        pos_y: aero.drag_centre_y.map_or(0.0, |y| js::min(0.25, js::max(-0.1, y * 0.5))),
    }
}

/// `evaluateAeroSideForce`: the side force along the body's `ex` (N) from
/// the air velocity `air` and body rate `omega`, and its world vector.
#[allow(clippy::too_many_arguments, reason = "the TS's signature")]
#[must_use]
pub fn evaluate_aero_side_force(
    air: Vec3,
    omega: Vec3,
    ex: Vec3,
    ey: Vec3,
    ez: Vec3,
    air_density: f64,
    params: &AeroSideForceParams,
) -> (f64, Vec3) {
    if params.slope_area <= 0.0 {
        return (0.0, [0.0; 3]);
    }
    let v_f = air[0] * ez[0] + air[1] * ez[1] + air[2] * ez[2];
    let v_side_body = air[0] * ex[0] + air[1] * ex[1] + air[2] * ex[2];
    let r_yaw = omega[0] * ey[0] + omega[1] * ey[1] + omega[2] * ey[2];
    let v_side_local = v_side_body + r_yaw * params.pos_z;
    let v_plane_sq = v_f * v_f + v_side_local * v_side_local;
    if v_plane_sq < 1.0 {
        return (0.0, [0.0; 3]);
    }
    let v_plane = v_plane_sq.sqrt();
    let sin_beta = v_side_local / v_plane;
    let q = 0.5 * air_density * v_plane_sq;
    let side_n = -q * params.slope_area * sin_beta;
    (side_n, [ex[0] * side_n, ex[1] * side_n, ex[2] * side_n])
}

/// `createWingAeroLagState`.
#[must_use]
pub fn create_wing_aero_lag_state(wing_count: usize) -> WingAeroLagState {
    WingAeroLagState { wing_cl_a: vec![0.0; wing_count], ..WingAeroLagState::default() }
}

/// `resetWingAeroLagState`.
pub fn reset_wing_aero_lag_state(state: &mut WingAeroLagState) {
    state.initialized = false;
    state.wing_cl_a.fill(0.0);
    state.body_front_cl_a = 0.0;
    state.body_rear_cl_a = 0.0;
    state.drag_cd_a = 0.0;
    state.drag_moment_cd_a_y = 0.0;
}

/// The attached-flow share of the unsteady response (Wagner).
pub const WING_AERO_ATTACHED_SHARE: f64 = 0.22;

/// `convectiveAeroLagAlpha`: `1 − exp(−h / τ)`, τ = min(0.035, 0.2 ·
/// wheelbase / max(20, airspeed)).
#[must_use]
pub fn convective_aero_lag_alpha(h: f64, wheelbase_m: f64, airspeed_ms: f64) -> f64 {
    if h.is_nan() || h <= 0.0 {
        return 0.0;
    }
    let tau = js::min(0.035, (0.20 * wheelbase_m) / js::max(20.0, airspeed_ms));
    if tau > 1e-6 { 1.0 - det64::exp(-h / tau) } else { 1.0 }
}

/// `wagnerAeroBlend`: `target` where the lagged value has caught up, else
/// the attached share of it plus the rest of `lagged`.
#[must_use]
pub fn wagner_aero_blend(target: f64, lagged: f64) -> f64 {
    #[allow(clippy::float_cmp, reason = "the TS's ===")]
    let same = target == lagged;
    if same { target } else { WING_AERO_ATTACHED_SHARE * target + (1.0 - WING_AERO_ATTACHED_SHARE) * lagged }
}
