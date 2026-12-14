//! Causal-stage diff of two `.lcv3` traces.
//!
//! Every channel belongs to one [`Stage`], ordered the way an error propagates
//! through a fixed step: inputs, then tyre slip, corner forces, suspension, body
//! kinematics, rack and drivetrain, and finally bookkeeping. The first
//! divergence is searched in the order frame → stage → car → channel (file
//! order within the stage), so when several channels break in the same frame
//! the report names the earliest cause, not the lowest channel index.
//!
//! An element diverges when `|a - e| > abs_tol` **and** `rel > rel_tol`, with
//! `rel = |a - e| / max(|a|, |e|)` (0 when `a == e`): symmetric, bounded by 2
//! and defined when the expected value is 0.

use std::fmt;

use crate::lcv3::Lcv3Trace;

/// Causal stage of a channel, in propagation order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Stage {
    Inputs,
    Slip,
    CornerForce,
    Suspension,
    BodyKinematics,
    RackAndDrivetrain,
    Meta,
}

impl Stage {
    /// Every stage, in propagation order.
    pub const ALL: [Self; 7] =
        [Self::Inputs, Self::Slip, Self::CornerForce, Self::Suspension, Self::BodyKinematics, Self::RackAndDrivetrain, Self::Meta];
}

impl fmt::Display for Stage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(self, f)
    }
}

/// Every `.lcv3` channel (`LCV3_CHANNELS` in trace-format.ts) and its stage.
/// Explicit rather than matched by prefix: `lf_mz_nm` / `lf_mz_rack_nm`,
/// `in_steer` / `lf_gyro_steer_nm` and `speed_ms` / `lf_compression_vel_ms`
/// would collide.
pub const CHANNEL_STAGES: [(&str, Stage); 84] = {
    use Stage::{BodyKinematics as B, CornerForce as F, Inputs as I, Meta as M, RackAndDrivetrain as R, Slip as S, Suspension as U};
    [
        ("seg", M),
        ("t_s", M),
        ("in_throttle", I),
        ("in_brake", I),
        ("in_steer", I),
        ("in_water_mm", I),
        ("in_drs_press", I),
        ("pos_x", B),
        ("pos_y", B),
        ("pos_z", B),
        ("quat_x", B),
        ("quat_y", B),
        ("quat_z", B),
        ("quat_w", B),
        ("vel_x", B),
        ("vel_y", B),
        ("vel_z", B),
        ("angvel_x", B),
        ("angvel_y", B),
        ("angvel_z", B),
        ("accel_x", B),
        ("accel_y", B),
        ("accel_z", B),
        ("lon_g", B),
        ("lat_g", B),
        ("speed_ms", B),
        ("lf_slip_ratio", S),
        ("lf_slip_angle_rad", S),
        ("lf_fx_n", F),
        ("lf_fy_n", F),
        ("lf_fz_n", F),
        ("lf_mz_nm", F),
        ("lf_compression_m", U),
        ("lf_compression_vel_ms", U),
        ("lf_susp_force_n", U),
        ("lf_omega_rads", S),
        ("lf_grip_state", S),
        ("rf_slip_ratio", S),
        ("rf_slip_angle_rad", S),
        ("rf_fx_n", F),
        ("rf_fy_n", F),
        ("rf_fz_n", F),
        ("rf_mz_nm", F),
        ("rf_compression_m", U),
        ("rf_compression_vel_ms", U),
        ("rf_susp_force_n", U),
        ("rf_omega_rads", S),
        ("rf_grip_state", S),
        ("lr_slip_ratio", S),
        ("lr_slip_angle_rad", S),
        ("lr_fx_n", F),
        ("lr_fy_n", F),
        ("lr_fz_n", F),
        ("lr_mz_nm", F),
        ("lr_compression_m", U),
        ("lr_compression_vel_ms", U),
        ("lr_susp_force_n", U),
        ("lr_omega_rads", S),
        ("lr_grip_state", S),
        ("rr_slip_ratio", S),
        ("rr_slip_angle_rad", S),
        ("rr_fx_n", F),
        ("rr_fy_n", F),
        ("rr_fz_n", F),
        ("rr_mz_nm", F),
        ("rr_compression_m", U),
        ("rr_compression_vel_ms", U),
        ("rr_susp_force_n", U),
        ("rr_omega_rads", S),
        ("rr_grip_state", S),
        ("ffb_torque_norm", R),
        ("lf_mz_rack_nm", R),
        ("rf_mz_rack_nm", R),
        ("lf_mz_twist_rack_nm", R),
        ("rf_mz_twist_rack_nm", R),
        ("lf_gyro_steer_nm", R),
        ("rf_gyro_steer_nm", R),
        ("gear", R),
        ("rpm", R),
        ("drs_open", R),
        ("downforce_n", R),
        ("drag_n", R),
        ("substeps", M),
        ("lod_tier", M),
    ]
};

/// The stage of a channel name, if it is an `.lcv3` channel.
#[must_use]
pub fn stage_of(channel: &str) -> Option<Stage> {
    CHANNEL_STAGES.iter().find(|(n, _)| *n == channel).map(|&(_, s)| s)
}

/// Pass band: an element passes when within either bound.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tolerance {
    pub abs: f64,
    pub rel: f64,
}

impl Default for Tolerance {
    /// The CLI defaults: `--abs-tol 1e-6 --rel-tol 1e-5`.
    fn default() -> Self {
        Self { abs: 1e-6, rel: 1e-5 }
    }
}

/// Error of one channel over every frame and car.
#[derive(Clone, Debug, PartialEq)]
pub struct ChannelDiff {
    pub channel: String,
    pub stage: Stage,
    pub max_abs_err: f64,
    pub max_rel_err: f64,
    /// Elements outside the tolerance.
    pub failures: u64,
}

/// The first element outside the tolerance, in causal order.
#[derive(Clone, Debug, PartialEq)]
pub struct Divergence {
    pub frame: usize,
    pub car: usize,
    pub stage: Stage,
    pub channel: String,
    pub expected: f64,
    pub actual: f64,
    pub abs_err: f64,
    pub rel_err: f64,
}

/// A whole diff.
#[derive(Clone, Debug, PartialEq)]
pub struct DiffReport {
    pub tolerance: Tolerance,
    pub frames: usize,
    pub cars: usize,
    /// One entry per channel, in stage order then file order.
    pub channels: Vec<ChannelDiff>,
    pub first_divergence: Option<Divergence>,
}

impl DiffReport {
    /// No element outside the tolerance.
    #[must_use]
    pub fn passed(&self) -> bool {
        self.first_divergence.is_none()
    }
}

/// Why two traces cannot be compared.
#[derive(Clone, Debug, PartialEq)]
pub enum DiffError {
    /// Tolerances must be finite and non-negative.
    BadTolerance(Tolerance),
    /// A channel the stage table does not know.
    UnknownChannel(String),
    /// The channel lists differ (name or order).
    ChannelMismatch { expected: Vec<String>, actual: Vec<String> },
    /// Frame or car counts differ.
    ShapeMismatch { expected: (usize, usize), actual: (usize, usize) },
    /// A trace's `data` length or channel count disagrees with its header
    /// (possible for a trace built or edited in memory).
    Malformed { which: &'static str, data_len: usize, want: usize },
    /// A NaN or infinite value (possible for a trace built or edited in memory).
    NonFinite { which: &'static str, frame: usize, car: usize, channel: String, value: f64 },
}

impl fmt::Display for DiffError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadTolerance(t) => write!(f, "diff: bad tolerance abs={} rel={}", t.abs, t.rel),
            Self::UnknownChannel(c) => write!(f, "diff: channel {c} has no causal stage"),
            Self::ChannelMismatch { expected, actual } => {
                write!(f, "diff: channel lists differ ({} expected, {} actual)", expected.len(), actual.len())
            }
            Self::ShapeMismatch { expected, actual } => write!(
                f,
                "diff: expected {} frames x {} cars, actual {} frames x {} cars",
                expected.0, expected.1, actual.0, actual.1
            ),
            Self::Malformed { which, data_len, want } => {
                write!(f, "diff: {which} trace holds {data_len} values, its header says {want}")
            }
            Self::NonFinite { which, frame, car, channel, value } => {
                write!(f, "diff: {which} trace has non-finite {channel} = {value} at frame {frame} car {car}")
            }
        }
    }
}

impl std::error::Error for DiffError {}

/// (absolute, symmetric relative) error of one element.
fn errors(e: f64, a: f64) -> (f64, f64) {
    if a == e {
        return (0.0, 0.0);
    }
    let abs = (a - e).abs();
    (abs, abs / a.abs().max(e.abs()))
}

/// `data` matches the header's shape and every value is finite: `from_bytes`
/// guarantees both, but `header` and `data` are public.
fn check_data(which: &'static str, t: &Lcv3Trace) -> Result<(), DiffError> {
    let h = &t.header;
    let nch = h.channels.len();
    let want = h.frame_count.checked_mul(h.car_count).and_then(|x| x.checked_mul(nch)).unwrap_or(usize::MAX);
    if h.channel_count != nch || t.data.len() != want {
        return Err(DiffError::Malformed { which, data_len: t.data.len(), want });
    }
    if let Some(i) = t.data.iter().position(|v| !v.is_finite()) {
        let fc = i / nch;
        return Err(DiffError::NonFinite {
            which,
            frame: fc / h.car_count,
            car: fc % h.car_count,
            channel: h.channels[i % nch].clone(),
            value: t.data[i],
        });
    }
    Ok(())
}

/// Compares `actual` against `expected` channel by channel.
///
/// # Errors
/// When the traces' channel lists or shapes differ, a trace's data disagrees
/// with its header or holds a non-finite value, a channel has no stage, or the
/// tolerance is not finite and non-negative.
pub fn diff_traces(expected: &Lcv3Trace, actual: &Lcv3Trace, tol: Tolerance) -> Result<DiffReport, DiffError> {
    if !(tol.abs.is_finite() && tol.rel.is_finite() && tol.abs >= 0.0 && tol.rel >= 0.0) {
        return Err(DiffError::BadTolerance(tol));
    }
    let (eh, ah) = (&expected.header, &actual.header);
    if eh.channels != ah.channels {
        return Err(DiffError::ChannelMismatch { expected: eh.channels.clone(), actual: ah.channels.clone() });
    }
    if (eh.frame_count, eh.car_count) != (ah.frame_count, ah.car_count) {
        return Err(DiffError::ShapeMismatch {
            expected: (eh.frame_count, eh.car_count),
            actual: (ah.frame_count, ah.car_count),
        });
    }
    for (which, t) in [("expected", expected), ("actual", actual)] {
        check_data(which, t)?;
    }
    let stages = eh
        .channels
        .iter()
        .map(|c| stage_of(c).ok_or_else(|| DiffError::UnknownChannel(c.clone())))
        .collect::<Result<Vec<_>, _>>()?;
    // Channel indices in causal order: by stage, then file order (stable sort).
    let mut order: Vec<usize> = (0..stages.len()).collect();
    order.sort_by_key(|&i| stages[i]);

    let (frames, cars, nch) = (eh.frame_count, eh.car_count, eh.channel_count);
    let diverges = |abs: f64, rel: f64| abs > tol.abs && rel > tol.rel;

    let mut stats = vec![(0.0f64, 0.0f64, 0u64); nch];
    for (i, (&e, &a)) in expected.data.iter().zip(&actual.data).enumerate() {
        let (abs, rel) = errors(e, a);
        let s = &mut stats[i % nch];
        s.0 = s.0.max(abs);
        s.1 = s.1.max(rel);
        s.2 += u64::from(diverges(abs, rel));
    }

    let mut first = None;
    'search: for frame in 0..frames {
        for group in order.chunk_by(|&x, &y| stages[x] == stages[y]) {
            for car in 0..cars {
                for &ch in group {
                    let k = expected.index(frame, car, ch);
                    let (e, a) = (expected.data[k], actual.data[k]);
                    let (abs, rel) = errors(e, a);
                    if diverges(abs, rel) {
                        first = Some(Divergence {
                            frame,
                            car,
                            stage: stages[ch],
                            channel: eh.channels[ch].clone(),
                            expected: e,
                            actual: a,
                            abs_err: abs,
                            rel_err: rel,
                        });
                        break 'search;
                    }
                }
            }
        }
    }

    let channels = order
        .iter()
        .map(|&ch| ChannelDiff {
            channel: eh.channels[ch].clone(),
            stage: stages[ch],
            max_abs_err: stats[ch].0,
            max_rel_err: stats[ch].1,
            failures: stats[ch].2,
        })
        .collect();
    Ok(DiffReport { tolerance: tol, frames, cars, channels, first_divergence: first })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_table_is_complete_and_unique() {
        let mut names: Vec<&str> = CHANNEL_STAGES.iter().map(|&(n, _)| n).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), 84);
        let count = |s: Stage| CHANNEL_STAGES.iter().filter(|&&(_, x)| x == s).count();
        let counts: Vec<usize> = Stage::ALL.iter().map(|&s| count(s)).collect();
        assert_eq!(counts, [5, 16, 16, 12, 19, 12, 4]);
        assert_eq!(stage_of("lf_mz_nm"), Some(Stage::CornerForce));
        assert_eq!(stage_of("lf_mz_rack_nm"), Some(Stage::RackAndDrivetrain));
        assert_eq!(stage_of("in_steer"), Some(Stage::Inputs));
        assert_eq!(stage_of("lf_gyro_steer_nm"), Some(Stage::RackAndDrivetrain));
        assert_eq!(stage_of("speed_ms"), Some(Stage::BodyKinematics));
        assert_eq!(stage_of("lf_compression_vel_ms"), Some(Stage::Suspension));
        assert_eq!(stage_of("nope"), None);
    }

    #[test]
    fn relative_error_is_defined_at_zero() {
        assert_eq!(errors(0.0, 0.0), (0.0, 0.0));
        assert_eq!(errors(0.0, -0.0), (0.0, 0.0));
        assert_eq!(errors(0.0, 1e-3), (1e-3, 1.0));
        assert_eq!(errors(1.0, -1.0), (2.0, 2.0));
    }
}
