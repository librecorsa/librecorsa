//! Driveline kernels: the stiff engine ↔ gearbox torsional mode and the
//! clutch-pack (Salisbury) limited-slip differential.
//!
//! **Torsional coupling.** Engine + MGU-K flywheel `I_eng` and clutch / gearbox
//! input `I_gb` joined by a shaft of stiffness `k` and damping `c`. The mode sits at
//! `sqrt(k (1/I_eng + 1/I_gb)) / 2π`, well above 100 Hz, so explicit integration at
//! 2 kHz is unstable. The 2×2 implicit trapezoidal (Crank-Nicolson) step
//!
//! `(M + ½dt C + ¼dt² K) ω_{n+1} = (M − ½dt C − ¼dt² K) ω_n − dt K θ_n + dt T`,
//! `θ_{n+1} = θ_n + ½dt (ω_n + ω_{n+1})`,
//!
//! is A-stable, conserves `½ωᵀMω + ½kθ²` exactly when `c = 0` and dissipates exactly
//! `dt · ω̄ᵀCω̄` per step otherwise. The state is the shaft *twist* `θ = θ_eng − θ_gb`,
//! not the two absolute angles, so its precision does not decay as the shafts spin.
//!
//! **Salisbury differential.** Lock capacity
//! `T_lock = T_preload + μ · n_faces · r_eff · (|T_in| · cot(ramp) / r_ramp) + T_active`,
//! where `|T_in| · cot(ramp) / r_ramp` is the axial force the ramps make from the
//! input torque (power or coast ramp by the sign of `T_in`). The clutch acts as an
//! impulse clamped to `T_lock · dt`: if the impulse that would equalise the two
//! output speeds is within that, the sides lock to their common momentum-weighted
//! speed (`Δω = 0` exactly); otherwise the clutch transmits its full capacity and
//! `Δω` shrinks without crossing zero. No chatter, at any stiffness.

use lc_math::det64;

/// Torsional coupling parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TorsionalParams {
    /// Engine + MGU-K flywheel inertia, kg·m².
    pub i_eng: f64,
    /// Clutch / gearbox input inertia, kg·m².
    pub i_gb: f64,
    /// Shaft stiffness, N·m/rad.
    pub k_nm_per_rad: f64,
    /// Shaft damping, N·m·s/rad.
    pub c_nms_per_rad: f64,
}

impl TorsionalParams {
    /// Undamped natural frequency of the twist mode, Hz.
    #[must_use]
    pub fn natural_frequency_hz(&self) -> f64 {
        let w = det64::sqrt(self.k_nm_per_rad * (1.0 / self.i_eng + 1.0 / self.i_gb));
        w / (2.0 * core::f64::consts::PI)
    }

    /// Stiffness that puts the undamped twist mode at `f_hz`.
    #[must_use]
    pub fn stiffness_for_frequency(i_eng: f64, i_gb: f64, f_hz: f64) -> f64 {
        let w = 2.0 * core::f64::consts::PI * f_hz;
        w * w / (1.0 / i_eng + 1.0 / i_gb)
    }
}

/// Torsional state.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TorsionalState {
    /// Engine speed, rad/s.
    pub omega_eng: f64,
    /// Gearbox input speed, rad/s.
    pub omega_gb: f64,
    /// Shaft twist `θ_eng − θ_gb`, rad.
    pub twist_rad: f64,
}

/// Crank-Nicolson stepper with the 2×2 system matrix inverted once for its `dt`.
#[derive(Clone, Copy, Debug)]
pub struct TorsionalStepper {
    p: TorsionalParams,
    dt: f64,
    /// `½dt c + ¼dt² k`: the coupling term of the system matrix.
    s: f64,
    /// Inverse of `[[I_e + s, −s], [−s, I_g + s]]`.
    inv: [[f64; 2]; 2],
}

impl TorsionalStepper {
    /// Builds the stepper; `det = I_e·I_g + s·(I_e + I_g)` has no cancellation.
    #[must_use]
    pub fn new(p: TorsionalParams, dt: f64) -> Self {
        let s = 0.5 * dt * p.c_nms_per_rad + 0.25 * dt * dt * p.k_nm_per_rad;
        let det = p.i_eng * p.i_gb + s * (p.i_eng + p.i_gb);
        let inv = [[(p.i_gb + s) / det, s / det], [s / det, (p.i_eng + s) / det]];
        Self { p, dt, s, inv }
    }

    /// The parameters.
    #[must_use]
    pub const fn params(&self) -> &TorsionalParams {
        &self.p
    }

    /// One step with engine torque `t_eng` and gearbox-side torque `t_gb` (N·m).
    #[inline]
    pub fn step(&self, st: &mut TorsionalState, t_eng: f64, t_gb: f64) {
        let dt = self.dt;
        let rel = st.omega_eng - st.omega_gb;
        let spring = dt * self.p.k_nm_per_rad * st.twist_rad;
        let r_e = self.p.i_eng * st.omega_eng - self.s * rel - spring + dt * t_eng;
        let r_g = self.p.i_gb * st.omega_gb + self.s * rel + spring + dt * t_gb;
        let w_e = self.inv[0][0] * r_e + self.inv[0][1] * r_g;
        let w_g = self.inv[1][0] * r_e + self.inv[1][1] * r_g;
        st.twist_rad += 0.5 * dt * ((st.omega_eng + w_e) - (st.omega_gb + w_g));
        st.omega_eng = w_e;
        st.omega_gb = w_g;
    }

    /// `½ I_e ω_e² + ½ I_g ω_g² + ½ k θ²`, joules.
    #[must_use]
    pub fn energy(&self, st: &TorsionalState) -> f64 {
        0.5 * self.p.i_eng * st.omega_eng * st.omega_eng
            + 0.5 * self.p.i_gb * st.omega_gb * st.omega_gb
            + 0.5 * self.p.k_nm_per_rad * st.twist_rad * st.twist_rad
    }

    /// Energy of the twist mode alone (the common rotation removed), joules.
    #[must_use]
    pub fn mode_energy(&self, st: &TorsionalState) -> f64 {
        let (ie, ig) = (self.p.i_eng, self.p.i_gb);
        let rel = st.omega_eng - st.omega_gb;
        0.5 * (ie * ig / (ie + ig)) * rel * rel + 0.5 * self.p.k_nm_per_rad * st.twist_rad * st.twist_rad
    }
}

/// Salisbury / clutch-pack differential parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SalisburyParams {
    /// Spring preload torque, N·m.
    pub preload_nm: f64,
    /// Effective friction coefficient of the plates.
    pub mu_eff: f64,
    /// Friction faces.
    pub n_faces: f64,
    /// Mean friction radius of the plates, m.
    pub r_eff_m: f64,
    /// Pitch radius of the ramps, m.
    pub r_ramp_m: f64,
    /// Power (drive) ramp angle, degrees; smaller locks harder.
    pub ramp_power_deg: f64,
    /// Coast ramp angle, degrees; 90° gives no coast lock.
    pub ramp_coast_deg: f64,
    /// Left output inertia (half shaft + wheel), kg·m².
    pub i_left: f64,
    /// Right output inertia, kg·m².
    pub i_right: f64,
}

/// Clutch state over the last step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffMode {
    /// No lock capacity: the sides turn freely against each other.
    Open,
    /// The clutch slipped at full capacity.
    Slipping,
    /// The capacity covered the impulse: both sides share one speed.
    Locked,
}

/// Output speeds, rad/s.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DiffState {
    /// Left output speed.
    pub omega_left: f64,
    /// Right output speed.
    pub omega_right: f64,
}

impl DiffState {
    /// `ω_left − ω_right`.
    #[must_use]
    pub fn delta_omega(&self) -> f64 {
        self.omega_left - self.omega_right
    }
}

/// Torques for one differential step, N·m.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DiffInputs {
    /// Carrier input torque (split equally, + = drive).
    pub t_in: f64,
    /// External torque on the left output (tyre, brake).
    pub t_ext_left: f64,
    /// External torque on the right output.
    pub t_ext_right: f64,
    /// Extra clamp from an active actuator, N·m (≥ 0).
    pub t_active_clamp: f64,
}

/// What the clutch did in one step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DiffStep {
    /// Clutch mode.
    pub mode: DiffMode,
    /// Lock capacity used for the step, N·m.
    pub capacity_nm: f64,
    /// Torque the clutch moved from left to right, N·m.
    pub transfer_nm: f64,
}

/// Salisbury differential with its ramp gains precomputed.
#[derive(Clone, Copy, Debug)]
pub struct SalisburyDiff {
    p: SalisburyParams,
    /// `μ · n · r_eff · cot(power ramp) / r_ramp` (N·m per N·m of input).
    gain_power: f64,
    /// Same for the coast ramp.
    gain_coast: f64,
    /// `I_L · I_R / (I_L + I_R)`.
    i_rel: f64,
}

fn cot_deg(deg: f64) -> f64 {
    let (s, c) = det64::sin_cos(deg * (core::f64::consts::PI / 180.0));
    if s > 0.0 { c / s } else { 0.0 }
}

impl SalisburyDiff {
    /// Precomputes the ramp gains (`cot` of each ramp angle).
    #[must_use]
    pub fn new(p: SalisburyParams) -> Self {
        let base = p.mu_eff * p.n_faces * p.r_eff_m / p.r_ramp_m;
        let gain_power = (base * cot_deg(p.ramp_power_deg)).max(0.0);
        let gain_coast = (base * cot_deg(p.ramp_coast_deg)).max(0.0);
        let i_rel = p.i_left * p.i_right / (p.i_left + p.i_right);
        Self { p, gain_power, gain_coast, i_rel }
    }

    /// Lock capacity for input torque `t_in` and an active clamp, N·m.
    #[must_use]
    pub fn lock_capacity(&self, t_in: f64, t_active_clamp: f64) -> f64 {
        let gain = if t_in >= 0.0 { self.gain_power } else { self.gain_coast };
        let cap = self.p.preload_nm + gain * t_in.abs() + t_active_clamp.max(0.0);
        cap.max(0.0)
    }

    /// One step of `dt` seconds.
    pub fn step(&self, st: &mut DiffState, inp: &DiffInputs, dt: f64) -> DiffStep {
        let half = 0.5 * inp.t_in;
        let w_l = st.omega_left + dt * (half + inp.t_ext_left) / self.p.i_left;
        let w_r = st.omega_right + dt * (half + inp.t_ext_right) / self.p.i_right;
        let cap = self.lock_capacity(inp.t_in, inp.t_active_clamp);
        if cap <= 0.0 {
            *st = DiffState { omega_left: w_l, omega_right: w_r };
            return DiffStep { mode: DiffMode::Open, capacity_nm: 0.0, transfer_nm: 0.0 };
        }
        // Impulse from left to right that would equalise the speeds.
        let j_lock = (w_l - w_r) * self.i_rel;
        let j_max = cap * dt;
        if j_lock.abs() <= j_max {
            let w = (self.p.i_left * w_l + self.p.i_right * w_r) / (self.p.i_left + self.p.i_right);
            *st = DiffState { omega_left: w, omega_right: w };
            DiffStep { mode: DiffMode::Locked, capacity_nm: cap, transfer_nm: j_lock / dt }
        } else {
            let j = if j_lock > 0.0 { j_max } else { -j_max };
            *st = DiffState { omega_left: w_l - j / self.p.i_left, omega_right: w_r + j / self.p.i_right };
            DiffStep { mode: DiffMode::Slipping, capacity_nm: cap, transfer_nm: j / dt }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernels::SUBSTEP_DT_S;

    const DT: f64 = SUBSTEP_DT_S;
    const I_ENG: f64 = 0.08;
    const I_GB: f64 = 0.035;
    const MODE_HZ: f64 = 294.7;

    fn params(c: f64) -> TorsionalParams {
        TorsionalParams {
            i_eng: I_ENG,
            i_gb: I_GB,
            k_nm_per_rad: TorsionalParams::stiffness_for_frequency(I_ENG, I_GB, MODE_HZ),
            c_nms_per_rad: c,
        }
    }

    #[test]
    fn undamped_294hz_conserves_energy_100k_steps() {
        let p = params(0.0);
        assert!((p.natural_frequency_hz() - MODE_HZ).abs() < 1e-9);
        println!("torsional: I_eng={I_ENG} I_gb={I_GB} k={:.3} N·m/rad f={:.4} Hz", p.k_nm_per_rad, p.natural_frequency_hz());
        let stp = TorsionalStepper::new(p, DT);
        // Pure mode, and the same mode on top of 800 rad/s of common rotation.
        for (spin, label) in [(0.0, "pure mode"), (800.0, "mode + 800 rad/s spin")] {
            let mut st = TorsionalState { omega_eng: spin + 12.0, omega_gb: spin - 12.0 * I_ENG / I_GB, twist_rad: 0.004 };
            let e0 = stp.energy(&st);
            let m0 = stp.mode_energy(&st);
            let mut max_drift = 0.0f64;
            let mut max_mode_drift = 0.0f64;
            let mut crossings = 0u32;
            let mut prev = st.twist_rad;
            for _ in 0..100_000 {
                stp.step(&mut st, 0.0, 0.0);
                assert!(st.omega_eng.is_finite() && st.omega_gb.is_finite() && st.twist_rad.is_finite());
                max_drift = max_drift.max((stp.energy(&st) - e0).abs() / e0);
                max_mode_drift = max_mode_drift.max((stp.mode_energy(&st) - m0).abs() / m0);
                if prev < 0.0 && st.twist_rad >= 0.0 {
                    crossings += 1;
                }
                prev = st.twist_rad;
            }
            // Crank-Nicolson keeps the frequency warped to (2/dt)·atan(ω dt / 2).
            let w = 2.0 * core::f64::consts::PI * MODE_HZ;
            let f_discrete = (2.0 / DT) * det64::atan(w * DT / 2.0) / (2.0 * core::f64::consts::PI);
            let f_measured = f64::from(crossings) / (100_000.0 * DT);
            println!(
                "  {label}: max |ΔE|/E = {max_drift:.3e}, mode-energy drift {max_mode_drift:.3e}, \
                 discrete f = {f_discrete:.3} Hz (measured {f_measured:.2} Hz)"
            );
            assert!(max_drift < 1e-10, "{label}: drift {max_drift:e}");
            assert!(max_mode_drift < 1e-10, "{label}: mode drift {max_mode_drift:e}");
            assert!((f_measured - f_discrete).abs() < 0.05, "{f_measured} vs {f_discrete}");
        }
    }

    #[test]
    fn damped_mode_decays_monotonically() {
        let stp = TorsionalStepper::new(params(2.0), DT);
        // Pure mode (no common rotation): every step must lower the energy.
        let mut st = TorsionalState { omega_eng: 12.0, omega_gb: -12.0 * I_ENG / I_GB, twist_rad: 0.01 };
        let mut e = stp.energy(&st);
        let e0 = e;
        for _ in 0..100_000 {
            stp.step(&mut st, 0.0, 0.0);
            let e1 = stp.energy(&st);
            assert!(e1.is_finite());
            assert!(e1 <= e * (1.0 + 4.0 * f64::EPSILON), "energy rose {e} -> {e1}");
            e = e1;
        }
        println!("damped torsional, pure mode: {e0:.4e} J -> {e:.4e} J, strictly non-increasing over 100k steps");
        // What is left is the common rotation from rounding the initial momentum
        // (~1e-14 rad/s), which no internal damping can remove.
        assert!(e < e0 * 1e-24);

        // Same mode on 500 rad/s shafts. Once the mode is tiny its energy is set by
        // the rounding of the absolute speeds: one ulp δ of ~1000 rad/s moves the
        // relative speed by δ and the mode energy by up to sqrt(2·I_red·e)·δ, so a
        // step may rise by at most a few of those and no more.
        let i_red = I_ENG * I_GB / (I_ENG + I_GB);
        let ulp = 1000.0 * f64::EPSILON;
        let mut st = TorsionalState { omega_eng: 500.0, omega_gb: 480.0, twist_rad: 0.01 };
        let mut e = stp.mode_energy(&st);
        let e0 = e;
        let mut rises = 0u32;
        for _ in 0..100_000 {
            stp.step(&mut st, 0.0, 0.0);
            let e1 = stp.mode_energy(&st);
            assert!(e1.is_finite());
            let slack = 4.0 * ulp * lc_math::det64::sqrt(2.0 * i_red * e) + 4.0 * f64::EPSILON * e;
            assert!(e1 <= e + slack, "energy rose beyond rounding: {e} -> {e1}");
            if e1 > e {
                rises += 1;
            }
            e = e1;
        }
        println!("damped torsional, 500 rad/s: {e0:.4e} J -> {e:.4e} J, {rises} rounding-level rises");
        assert!(e < e0 * 1e-24);
    }

    fn gt_diff() -> SalisburyDiff {
        SalisburyDiff::new(SalisburyParams {
            preload_nm: 0.0,
            mu_eff: 0.12,
            n_faces: 12.0,
            r_eff_m: 0.045,
            r_ramp_m: 0.05,
            ramp_power_deg: 45.0,
            ramp_coast_deg: 60.0,
            i_left: 1.2,
            i_right: 1.2,
        })
    }

    #[test]
    fn salisbury_open_to_slipping_to_locked_without_chatter() {
        let d = gt_diff();
        let mut st = DiffState { omega_left: 120.0, omega_right: 100.0 };
        let mut modes = Vec::new();
        let mut prev_dw = st.delta_omega();
        let mut sign_flips = 0u32;
        let mut last_sign = 1.0f64;
        let steps = 6_000u32; // 3 s
        for n in 0..steps {
            let t = f64::from(n) * DT;
            let inp = if t < 0.5 {
                // Open: no input, no preload.
                DiffInputs { t_in: 0.0, t_ext_left: -20.0, t_ext_right: -20.0, t_active_clamp: 0.0 }
            } else if t < 2.0 {
                // Input torque ramps up; the ramps turn it into clutch clamp and the
                // spinning left side is pulled down to the right side's speed.
                DiffInputs { t_in: 1600.0 * (t - 0.5), t_ext_left: -250.0, t_ext_right: -250.0, t_active_clamp: 0.0 }
            } else {
                // Coast with a strong right-hand imbalance: break away the other way.
                DiffInputs { t_in: -300.0, t_ext_left: -400.0, t_ext_right: 200.0, t_active_clamp: 0.0 }
            };
            let r = d.step(&mut st, &inp, DT);
            if modes.last() != Some(&r.mode) {
                modes.push(r.mode);
            }
            let dw = st.delta_omega();
            assert!(dw.is_finite());
            if t < 0.5 {
                assert_eq!(r.mode, DiffMode::Open);
                assert_eq!(dw, 20.0);
            } else if t < 2.0 {
                assert!(dw >= 0.0, "crossed zero while locking: {dw}");
                assert!(dw <= prev_dw, "Δω grew while locking");
                if r.mode == DiffMode::Locked {
                    assert_eq!(dw, 0.0);
                }
            } else {
                assert!(dw <= prev_dw, "Δω not monotone after breakaway");
            }
            let s = if dw > 0.0 { 1.0 } else if dw < 0.0 { -1.0 } else { last_sign };
            if s != last_sign {
                sign_flips += 1;
                last_sign = s;
            }
            prev_dw = dw;
        }
        println!("salisbury modes: {modes:?}, strict sign changes of Δω: {sign_flips}, final Δω {:.3} rad/s", prev_dw);
        assert_eq!(modes, vec![DiffMode::Open, DiffMode::Slipping, DiffMode::Locked, DiffMode::Slipping]);
        assert_eq!(sign_flips, 1);
        assert!(prev_dw < 0.0);
    }

    #[test]
    fn active_clamp_spools() {
        let d = gt_diff();
        let mut st = DiffState { omega_left: 90.0, omega_right: 100.0 };
        let r = d.step(&mut st, &DiffInputs { t_in: 0.0, t_ext_left: 0.0, t_ext_right: 0.0, t_active_clamp: 1e6 }, DT);
        assert_eq!(r.mode, DiffMode::Locked);
        assert_eq!(st.delta_omega(), 0.0);
        assert_eq!(st.omega_left, 95.0);
    }
}
