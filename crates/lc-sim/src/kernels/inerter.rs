//! Axle heave inerter, 4-way dampers and packers for the two corners of an axle.
//!
//! **Inerter.** A heave inerter of inertance `b` driven by the axle's heave
//! displacement `(x_L + x_R)/2` stores `½ b ((v_L + v_R)/2)²`. That is assembled into
//! the axle's effective mass matrix
//! `M = [[m_L + b/4, b/4], [b/4, m_R + b/4]]`
//! (symmetric positive definite, `det = m_L·m_R + (b/4)(m_L + m_R)`), so the inerter
//! force is never formed from a lagged acceleration. In heave the effective mass
//! per corner is `m + b/2`; in roll/warp the inerter does nothing.
//!
//! **Step (SE + Imp).** Springs and packer stiffness are explicit (symplectic Euler);
//! dampers and packer damping are implicit and linear:
//! `(M + dt·C_lin) v_{n+1} = M v_n + dt·F_ext`, `x_{n+1} = x_n + dt·v_{n+1}`.
//! `C_lin` uses the damper's *secant* slope `F_d(v_n)/v_n`, so each damper force is
//! `−c·v_{n+1}` with `c > 0`: the damping part of a step can only remove energy and
//! can never reverse a velocity on its own.
//!
//! Coordinates: `x` is corner compression (m, + = bump), `v` its rate; the body is
//! the reference.

/// Digressive 4-way damper: separate slow/fast slopes for bump and rebound, split at
/// knee speeds. Force is a continuous piecewise-linear function of the shaft speed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Damper4Way {
    /// Bump slope below the knee, N·s/m.
    pub bump_slow: f64,
    /// Bump slope above the knee, N·s/m.
    pub bump_fast: f64,
    /// Bump knee speed, m/s.
    pub bump_knee_ms: f64,
    /// Rebound slope below the knee, N·s/m.
    pub rebound_slow: f64,
    /// Rebound slope above the knee, N·s/m.
    pub rebound_fast: f64,
    /// Rebound knee speed, m/s.
    pub rebound_knee_ms: f64,
}

impl Damper4Way {
    /// Damper force at compression speed `v` (same sign as `v`), N.
    #[must_use]
    pub fn force(&self, v: f64) -> f64 {
        if v >= 0.0 {
            if v <= self.bump_knee_ms {
                self.bump_slow * v
            } else {
                self.bump_slow * self.bump_knee_ms + self.bump_fast * (v - self.bump_knee_ms)
            }
        } else {
            let s = -v;
            if s <= self.rebound_knee_ms {
                -(self.rebound_slow * s)
            } else {
                -(self.rebound_slow * self.rebound_knee_ms + self.rebound_fast * (s - self.rebound_knee_ms))
            }
        }
    }

    /// Secant slope `force(v)/v` (bump slow slope at `v = 0`), N·s/m.
    #[must_use]
    pub fn secant(&self, v: f64) -> f64 {
        if v == 0.0 { self.bump_slow } else { self.force(v) / v }
    }
}

/// Packer (bump stop): stiffness and damping once compression passes `gap_m`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Packer {
    /// Compression at first contact, m.
    pub gap_m: f64,
    /// Stiffness, N/m.
    pub k: f64,
    /// Damping while engaged, N·s/m.
    pub c: f64,
}

/// One corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CornerParams {
    /// Unsprung mass, kg.
    pub unsprung_kg: f64,
    /// Spring wheel rate, N/m.
    pub spring_k: f64,
    /// Tyre vertical stiffness, N/m.
    pub tyre_k: f64,
    /// Damper (wheel-rate referred).
    pub damper: Damper4Way,
    /// Packer (wheel-rate referred).
    pub packer: Packer,
}

/// Corner compressions and rates.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleState {
    /// Compression, m (+ = bump).
    pub x: [f64; 2],
    /// Compression rate, m/s.
    pub v: [f64; 2],
}

/// Per-step inputs.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleInputs {
    /// Road height under each tyre relative to the body reference, m.
    pub road_m: [f64; 2],
    /// Extra vertical force on each corner, N (+ = bump).
    pub force_n: [f64; 2],
}

/// Two corners joined by a heave inerter.
#[derive(Clone, Copy, Debug)]
pub struct HeaveAxle {
    /// Left and right corners.
    pub corners: [CornerParams; 2],
    /// Heave inertance `b`, kg.
    pub inertance_kg: f64,
}

/// Solves the SPD 2×2 system `[[a, o], [o, d]] x = r` in closed form.
#[inline]
#[must_use]
pub fn solve_sym2(a: f64, o: f64, d: f64, r: [f64; 2]) -> [f64; 2] {
    let det = a * d - o * o;
    [(d * r[0] - o * r[1]) / det, (a * r[1] - o * r[0]) / det]
}

impl HeaveAxle {
    /// The effective mass matrix `[[m_L + b/4, b/4], [b/4, m_R + b/4]]`.
    #[must_use]
    pub fn mass_matrix(&self) -> [[f64; 2]; 2] {
        let q = 0.25 * self.inertance_kg;
        [[self.corners[0].unsprung_kg + q, q], [q, self.corners[1].unsprung_kg + q]]
    }

    /// `det M = m_L·m_R + (b/4)(m_L + m_R)`.
    #[must_use]
    pub fn mass_det(&self) -> f64 {
        let (ml, mr) = (self.corners[0].unsprung_kg, self.corners[1].unsprung_kg);
        ml * mr + 0.25 * self.inertance_kg * (ml + mr)
    }

    /// Heave and roll natural frequencies (Hz) with springs + tyres only, from the
    /// closed-form eigenvalues of `M⁻¹K` (equal corners: heave `m + b/2`, roll `m`).
    #[must_use]
    pub fn natural_frequencies_hz(&self) -> (f64, f64) {
        let m = self.mass_matrix();
        let det = self.mass_det();
        let k = [self.corners[0].spring_k + self.corners[0].tyre_k, self.corners[1].spring_k + self.corners[1].tyre_k];
        // A = M⁻¹ K with M⁻¹ = [[m11, −q], [−q, m00]] / det.
        let a00 = m[1][1] * k[0] / det;
        let a01 = -m[0][1] * k[1] / det;
        let a10 = -m[1][0] * k[0] / det;
        let a11 = m[0][0] * k[1] / det;
        let tr = a00 + a11;
        let dt = a00 * a11 - a01 * a10;
        let disc = lc_math::det64::sqrt((0.25 * tr * tr - dt).max(0.0));
        let (lo, hi) = (0.5 * tr - disc, 0.5 * tr + disc);
        let to_hz = |l: f64| lc_math::det64::sqrt(l) / (2.0 * core::f64::consts::PI);
        (to_hz(lo), to_hz(hi))
    }

    /// One SE + Imp step of `dt` seconds.
    pub fn step(&self, st: &mut AxleState, inp: &AxleInputs, dt: f64) {
        let mut f = [0.0; 2];
        let mut c = [0.0; 2];
        for i in 0..2 {
            let p = &self.corners[i];
            let (x, v) = (st.x[i], st.v[i]);
            let pen = x - p.packer.gap_m;
            let (k_pack, c_pack) = if pen > 0.0 { (p.packer.k * pen, p.packer.c) } else { (0.0, 0.0) };
            f[i] = p.tyre_k * (inp.road_m[i] - x) - p.spring_k * x - k_pack + inp.force_n[i];
            c[i] = p.damper.secant(v) + c_pack;
        }
        let m = self.mass_matrix();
        let rhs = [
            m[0][0] * st.v[0] + m[0][1] * st.v[1] + dt * f[0],
            m[1][0] * st.v[0] + m[1][1] * st.v[1] + dt * f[1],
        ];
        let v1 = solve_sym2(m[0][0] + dt * c[0], m[0][1], m[1][1] + dt * c[1], rhs);
        st.v = v1;
        st.x = [st.x[0] + dt * v1[0], st.x[1] + dt * v1[1]];
    }

    /// `½vᵀMv` plus tyre, spring and packer potential, joules.
    #[must_use]
    pub fn energy(&self, st: &AxleState, road_m: [f64; 2]) -> f64 {
        let m = self.mass_matrix();
        let v = st.v;
        let mut e = 0.5 * (m[0][0] * v[0] * v[0] + 2.0 * m[0][1] * v[0] * v[1] + m[1][1] * v[1] * v[1]);
        for i in 0..2 {
            let p = &self.corners[i];
            let x = st.x[i];
            let dt = x - road_m[i];
            let pen = (x - p.packer.gap_m).max(0.0);
            e += 0.5 * (p.tyre_k * dt * dt + p.spring_k * x * x + p.packer.k * pen * pen);
        }
        e
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernels::SUBSTEP_DT_S;

    const DT: f64 = SUBSTEP_DT_S;

    fn damper() -> Damper4Way {
        Damper4Way {
            bump_slow: 6_000.0,
            bump_fast: 2_500.0,
            bump_knee_ms: 0.05,
            rebound_slow: 9_000.0,
            rebound_fast: 3_500.0,
            rebound_knee_ms: 0.05,
        }
    }

    fn corner(spring_k: f64, tyre_k: f64, packer: Packer, damper: Damper4Way) -> CornerParams {
        CornerParams { unsprung_kg: 22.0, spring_k, tyre_k, damper, packer }
    }

    const PACKER: Packer = Packer { gap_m: 0.02, k: 5.0e5, c: 1.5e4 };

    #[test]
    fn heave_inerter_with_stiff_packer_stable_100k_steps() {
        let c = corner(2.0e5, 3.0e5, PACKER, damper());
        let axle = HeaveAxle { corners: [c, c], inertance_kg: 45.0 };
        // Kerb strike: both corners deep in the packer, moving in opposite senses.
        let mut st = AxleState { x: [0.035, 0.03], v: [2.5, -1.0] };
        let road = [0.0; 2];
        let e0 = axle.energy(&st, road);
        let mut e_prev = e0;
        let mut max_x = 0.0f64;
        for _ in 0..100_000 {
            axle.step(&mut st, &AxleInputs::default(), DT);
            let e = axle.energy(&st, road);
            assert!(st.x.iter().chain(st.v.iter()).all(|z| z.is_finite()));
            assert!(e <= e_prev * (1.0 + 4.0 * f64::EPSILON) + 1e-300, "energy rose {e_prev} -> {e}");
            max_x = max_x.max(st.x[0].abs()).max(st.x[1].abs());
            e_prev = e;
        }
        println!("heave inerter b=45 kg, packer k=5e5 c=1.5e4: E {e0:.4} J -> {e_prev:.3e} J, max |x| = {max_x:.4} m");
        assert!(max_x < 0.06);
        assert!(e_prev < e0 * 1e-12);

        // Forced: 40 mm road sine at the heave resonance for 50 s, deep into the
        // packers every cycle; must stay bounded.
        let (f_heave, _) = axle.natural_frequencies_hz();
        let mut st = AxleState::default();
        let mut max_x = 0.0f64;
        let mut packer_steps = 0u32;
        for n in 0..100_000u32 {
            let ph = 2.0 * core::f64::consts::PI * f_heave * f64::from(n) * DT;
            let r = 0.04 * lc_math::det64::sin(ph);
            axle.step(&mut st, &AxleInputs { road_m: [r, r], force_n: [0.0; 2] }, DT);
            assert!(st.x.iter().chain(st.v.iter()).all(|z| z.is_finite()));
            max_x = max_x.max(st.x[0].abs()).max(st.x[1].abs());
            if st.x[0] > PACKER.gap_m {
                packer_steps += 1;
            }
        }
        println!("  forced at {f_heave:.2} Hz, 40 mm road: max |x| = {max_x:.4} m, packer engaged {packer_steps} substeps");
        assert!(packer_steps > 1_000, "packer never worked");
        assert!(max_x < 0.06);
    }

    #[test]
    fn closed_form_heave_frequency() {
        // Spring + tyre chosen so the corner alone rings at 37.2 Hz.
        let w0 = 2.0 * core::f64::consts::PI * 37.2;
        let k = 22.0 * w0 * w0;
        let c = corner(0.0, k, Packer { gap_m: 1.0, k: 0.0, c: 0.0 }, damper());
        let freqs = |b: f64| HeaveAxle { corners: [c, c], inertance_kg: b }.natural_frequencies_hz();
        let (h0, r0) = freqs(0.0);
        let (h40, r40) = freqs(40.0);
        // The b/4 matrix gives a heave effective mass of m + b/2.
        let expect = 37.2 * lc_math::det64::sqrt(22.0 / (22.0 + 20.0));
        // The b that the card's 22.1 Hz implies for this matrix: m + b/2 = m (37.2/22.1)².
        let b_for_22_1 = 2.0 * 22.0 * ((37.2 / 22.1) * (37.2 / 22.1) - 1.0);
        let (h_alt, _) = freqs(b_for_22_1);
        println!(
            "heave/roll Hz: b=0 {h0:.3}/{r0:.3}, b=40 {h40:.3}/{r40:.3} (m + b/2 predicts {expect:.3}); \
             22.1 Hz needs b = {b_for_22_1:.2} kg -> {h_alt:.3} Hz"
        );
        assert!((h0 - 37.2).abs() < 1e-9 && (r0 - 37.2).abs() < 1e-9);
        assert!((h40 - expect).abs() < 1e-9);
        assert!((r40 - 37.2).abs() < 1e-9, "roll mode must not see the heave inerter");
        assert!((h_alt - 22.1).abs() < 1e-9);
        let axle = HeaveAxle { corners: [c, c], inertance_kg: 40.0 };
        assert!((axle.mass_det() - (22.0 * 22.0 + 10.0 * 44.0)).abs() < 1e-9);

        // Time domain: the integrator's heave mode rings at the same frequency
        // (symplectic Euler warps it to (2/dt)·asin(ω dt/2)).
        let undamped = Damper4Way { bump_slow: 0.0, bump_fast: 0.0, rebound_slow: 0.0, rebound_fast: 0.0, ..damper() };
        let c0 = CornerParams { damper: undamped, ..c };
        let axle = HeaveAxle { corners: [c0, c0], inertance_kg: 40.0 };
        let mut st = AxleState { x: [0.001, 0.001], v: [0.0; 2] };
        let mut crossings = 0u32;
        let mut prev = st.x[0];
        let n = 40_000u32;
        for _ in 0..n {
            axle.step(&mut st, &AxleInputs::default(), DT);
            if prev < 0.0 && st.x[0] >= 0.0 {
                crossings += 1;
            }
            prev = st.x[0];
        }
        let f_meas = f64::from(crossings) / (f64::from(n) * DT);
        let w = 2.0 * core::f64::consts::PI * h40;
        let f_se = (2.0 / DT) * lc_math::det64::asin(w * DT / 2.0) / (2.0 * core::f64::consts::PI);
        println!("  time-domain heave: measured {f_meas:.3} Hz, SE-warped prediction {f_se:.3} Hz");
        assert!((f_meas - f_se).abs() < 0.1);
    }

    #[test]
    fn pure_damper_and_packer_release_is_monotone() {
        // No stiffness anywhere: energy is kinetic and every step must lower it.
        let packer = Packer { gap_m: 0.0, k: 0.0, c: 1.5e4 };
        let c = corner(0.0, 0.0, packer, damper());
        let axle = HeaveAxle { corners: [c, c], inertance_kg: 45.0 };
        for v0 in [[3.0, -2.0], [0.04, 0.03], [-1.5, -1.5], [5.0, 0.0]] {
            let mut st = AxleState { x: [0.01, 0.01], v: v0 };
            let mut e = axle.energy(&st, [0.0; 2]);
            let e0 = e;
            for _ in 0..20_000 {
                axle.step(&mut st, &AxleInputs::default(), DT);
                let e1 = axle.energy(&st, [0.0; 2]);
                assert!(e1.is_finite());
                assert!(e1 <= e * (1.0 + 4.0 * f64::EPSILON), "energy rose {e} -> {e1}");
                e = e1;
            }
            assert!(e < e0 * 1e-12);
        }
    }

    #[test]
    fn digressive_force_continuous() {
        let d = damper();
        let eps = 1e-12;
        for knee in [d.bump_knee_ms, -d.rebound_knee_ms] {
            assert!((d.force(knee + eps) - d.force(knee - eps)).abs() < 1e-6);
        }
        assert!(d.secant(0.2) < d.bump_slow && d.secant(0.2) > d.bump_fast);
    }
}
