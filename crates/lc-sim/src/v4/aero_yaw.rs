//! V4: the air on a car that slides past 15° of yaw, where the aero data ends.
//!
//! No car of ours has side-force data past 15°, so the *shape* comes from a wind tunnel and the *size* stays the car's
//! own: the whole sideways force, drag included, is the car's own at 15° times [`TOTAL_SIDE`]. The drag already acts
//! along the wind, so the side force is what the table leaves after the drag's sideways part, and never points into
//! the wind. It acts at the car's own point at 15° and moves in a straight line to the middle of the wheelbase at 90°.
//! A car going backwards mirrors one going forwards. Up to 15° nothing here runs.

use lc_math::det64;

use super::aero_v4::YAW_MAX_RAD;

/// sin 15°.
pub const SIN_EDGE: f64 = 0.258_819_045_102_520_74;
const RAD2DEG: f64 = 180.0 / core::f64::consts::PI;

/// The whole sideways force on a car (side force and the sideways part of its drag) over its value at 15° of yaw, by
/// yaw (°). `[analogy]` for every car: R. H. Heald, *Air forces and yawing moments for three automobile models*,
/// NBS Journal of Research 13, RP749 (1934), figures 2 and 4, model A (a 1933 sedan, 1:15), read off the scan to about
/// 3 %. Models B and C end at 2.6 and 3.1.
pub const TOTAL_SIDE: [[f64; 2]; 8] =
    [[15.0, 1.0], [20.0, 1.32], [30.0, 2.02], [40.0, 2.53], [50.0, 2.74], [60.0, 2.85], [75.0, 2.93], [90.0, 2.93]];

fn total_side(yaw_deg: f64) -> f64 {
    for w in TOTAL_SIDE.windows(2) {
        if yaw_deg <= w[1][0] {
            return w[0][1] + (w[1][1] - w[0][1]) * (yaw_deg - w[0][0]) / (w[1][0] - w[0][0]);
        }
    }
    TOTAL_SIDE[TOTAL_SIDE.len() - 1][1]
}

/// The air's yaw (rad, ±90°, + from the car's +x side) from its speed along the car and across it. Under 1 m/s along
/// the car it is 0, unless the car is past 15° and the air passes it at over 1 m/s.
#[must_use]
pub fn air_yaw_rad(v_f: f64, v_side: f64) -> f64 {
    let along = v_f.abs() > 1.0;
    if !along && v_f * v_f + v_side * v_side <= 1.0 {
        return 0.0;
    }
    let yaw = det64::atan2(v_side, v_f.abs());
    if along || past_edge(yaw) { yaw } else { 0.0 }
}

/// Whether this yaw is past the car's own data.
#[must_use]
pub fn past_edge(yaw_rad: f64) -> bool {
    yaw_rad.abs() > YAW_MAX_RAD
}

/// The side force past 15° (N, its size, away from the wind) and where it acts ahead of the centre of gravity (m).
/// `edge_side_n` and `edge_drag_n` are the car's own side force and drag at 15° in the present air speed, `drag_n` the
/// drag acting now, both drags' parts in the car's plane; `edge_z` is the car's own point and `mid_z` the middle of
/// the wheelbase.
#[must_use]
pub fn side_past_edge(yaw_rad: f64, edge_side_n: f64, edge_drag_n: f64, drag_n: f64, edge_z: f64, mid_z: f64) -> (f64, f64) {
    let yaw = yaw_rad.abs();
    let deg = yaw * RAD2DEG;
    let total = total_side(deg) * (edge_side_n + edge_drag_n * SIN_EDGE);
    let side = total - drag_n * det64::sin(yaw);
    let to_mid = (yaw - YAW_MAX_RAD) / (core::f64::consts::FRAC_PI_2 - YAW_MAX_RAD);
    (if side > 0.0 { side } else { 0.0 }, edge_z + (mid_z - edge_z) * to_mid)
}
