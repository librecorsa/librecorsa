//! Contact-patch slip relaxation for the four corners.
//!
//! The tyre's transient slip lags the steady-state (kinematic) slip with a
//! relaxation length `sigma_c`. Integrating the first-order lag exactly,
//! `s_next = s_ss + (s_prev − s_ss) · exp(−v_reg · dt / sigma_c)`, is unconditionally
//! stable and never overshoots at any speed or step, unlike explicit Euler, which
//! goes unstable once `v_reg · dt > 2 sigma_c`.

use lc_math::relaxation_factor;

/// Relaxation lengths for one corner, metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RelaxationLengths {
    /// Longitudinal relaxation length.
    pub sigma_long_m: f64,
    /// Lateral relaxation length.
    pub sigma_lat_m: f64,
}

/// Lagged slip of the four corners (FL, FR, RL, RR).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ContactSlipLag {
    /// Transient longitudinal slip ratio.
    pub slip_long: [f64; 4],
    /// Transient lateral slip (tangent of slip angle).
    pub slip_lat: [f64; 4],
}

/// Per-corner inputs for one substep.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SlipTargets {
    /// Steady-state longitudinal slip.
    pub slip_long_ss: [f64; 4],
    /// Steady-state lateral slip.
    pub slip_lat_ss: [f64; 4],
    /// Regularised rolling speed `v_reg ≥ 0`, m/s.
    pub v_reg_ms: [f64; 4],
}

impl ContactSlipLag {
    /// Advances every corner by `dt` seconds.
    #[inline]
    pub fn step(&mut self, targets: &SlipTargets, lengths: &[RelaxationLengths; 4], dt: f64) {
        for c in 0..4 {
            let v = targets.v_reg_ms[c];
            let f_long = relaxation_factor(v, dt, lengths[c].sigma_long_m);
            let f_lat = relaxation_factor(v, dt, lengths[c].sigma_lat_m);
            self.slip_long[c] = relax(self.slip_long[c], targets.slip_long_ss[c], f_long);
            self.slip_lat[c] = relax(self.slip_lat[c], targets.slip_lat_ss[c], f_lat);
        }
    }
}

/// `ss + (prev − ss) · factor`, the exact relaxation update for a known factor.
#[inline]
#[must_use]
pub fn relax(prev: f64, steady: f64, factor: f64) -> f64 {
    steady + (prev - steady) * factor
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernels::SUBSTEP_DT_S;

    const LEN: RelaxationLengths = RelaxationLengths { sigma_long_m: 0.15, sigma_lat_m: 0.15 };

    #[test]
    fn decay_factor_at_360_kmh() {
        assert_eq!(SUBSTEP_DT_S, 0.0005);
        let f = relaxation_factor(100.0, SUBSTEP_DT_S, 0.15);
        println!("relaxation factor v=100 m/s sigma=0.15 m dt=0.0005 s: {f:.17} (bits {:016x})", f.to_bits());
        assert_eq!(f.to_bits(), 0x3fe6_edd3_122f_2ea5, "{f}");
        assert!((f - 0.716_531_310_573_789_2).abs() < 1e-15, "{f}");
        assert!((f - 0.716_531_31).abs() < 5e-9);
    }

    #[test]
    fn monotone_no_overshoot_any_speed() {
        // From either side of the target, across 0..1000 m/s, the lag approaches the
        // target monotonically and never crosses it.
        for &v in &[0.0, 0.5, 10.0, 100.0, 300.0, 1000.0] {
            for &(start, target) in &[(1.0, 0.1), (-0.3, 0.2), (0.0, -0.05)] {
                let mut lag = ContactSlipLag { slip_long: [start; 4], slip_lat: [start; 4] };
                let t = SlipTargets { slip_long_ss: [target; 4], slip_lat_ss: [target; 4], v_reg_ms: [v; 4] };
                let mut prev_gap = (start - target).abs();
                for _ in 0..20_000 {
                    lag.step(&t, &[LEN; 4], SUBSTEP_DT_S);
                    for c in 0..4 {
                        for s in [lag.slip_long[c], lag.slip_lat[c]] {
                            let gap = s - target;
                            assert!(gap.is_finite());
                            // Same side as the start (or exactly on target): no overshoot.
                            assert!(gap * (start - target) >= 0.0, "overshoot v={v}");
                            assert!(gap.abs() <= prev_gap, "not monotone v={v}");
                        }
                    }
                    prev_gap = (lag.slip_long[0] - target).abs();
                }
            }
        }
    }

    #[test]
    fn bit_exact_determinism() {
        let run = || {
            let mut lag = ContactSlipLag::default();
            let mut bits = 0u64;
            for i in 0..10_000u32 {
                let ph = f64::from(i) * 0.013;
                let t = SlipTargets {
                    slip_long_ss: [0.08 * lc_math::det64::sin(ph); 4],
                    slip_lat_ss: [0.05 * lc_math::det64::cos(ph * 0.7); 4],
                    v_reg_ms: [100.0, 99.5, 101.0, 100.2],
                };
                lag.step(&t, &[LEN; 4], SUBSTEP_DT_S);
                for c in 0..4 {
                    bits = bits.rotate_left(7) ^ lag.slip_long[c].to_bits() ^ lag.slip_lat[c].to_bits().rotate_left(29);
                }
            }
            bits
        };
        let a = run();
        println!("relaxation determinism fold: {a:016x}");
        // Pinned on aarch64-apple-darwin; must match on every target.
        assert_eq!(a, 0x441c_1d6c_cc46_d616);
    }
}
