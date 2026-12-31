//! V4 driveline: the engine's stiff shaft to the gearbox input, the clutch, the Salisbury differential and two
//! compliant half-shafts to the driven wheels, solved together each sub-step.
//!
//! Bodies: the engine with its MGU-K and flywheel (`I_eng`), the clutch and gearbox input (`I_gb`), the
//! differential's two output flanges (`I_flange` each) and the four wheels. Joints:
//!
//! - the engine ↔ gearbox shaft, a spring-damper whose undamped mode sits at 147–295 Hz by the car's class
//!   ([`torsion_frequency_hz`]);
//! - the clutch, gearbox input ↔ flanges through the gear's ratio, a friction row clamped to its capacity;
//! - the Salisbury differential between the flanges, a friction row clamped to the kernel's lock capacity
//!   ([`SalisburyDiff::lock_capacity`]: preload plus the power or coast ramp's share of the input torque); when its
//!   capacity covers the impulse the flanges share one speed exactly (`Δω = 0`, no chatter);
//! - each half-shaft, flange ↔ wheel, a spring-damper (the car's own stiffness and damping, else a 30 Hz
//!   wind-up mode);
//! - the brakes, wheel ↔ ground, friction rows clamped to their torque.
//!
//! Every spring is integrated by the trapezoidal rule (Crank-Nicolson): its impulse over the step is
//! `P = h k θ_n + s (u_n + u_{n+1})`, `s = ½ h c + ¼ h² k`, a linear relation between the impulse and the end
//! relative speed `u_{n+1}`, solved as a soft row together with the friction rows by projected Gauss-Seidel;
//! `θ_{n+1} = θ_n + ½ h (u_n + u_{n+1})`. It is the kernel's 2×2 step ([`TorsionalStepper`]) written row by row;
//! with the clutch open the engine and gearbox input are stepped by the kernel itself. A-stable at any stiffness,
//! so stable at 2 kHz and 1 kHz alike.

use lc_math::det64;

use crate::js;
use crate::kernels::driveline::{DiffMode, SalisburyDiff, SalisburyParams, TorsionalParams, TorsionalState, TorsionalStepper};

/// The pressure a shut throttle's pumping costs an engine over its cycle (Pa) [est]: about one bar, the most an intake
/// near vacuum can take.
pub const PUMPING_PA: f64 = 1.0e5;
/// The pumping's share of the closed-throttle drag of an engine whose size isn't known [est]: the median of the 25 cars
/// whose size is, each at its limiter (0.09 to 0.61).
pub const PUMPING_SHARE: f64 = 0.22;

/// How long a dog box's control unit takes to give the engine's whole torque back once an up-shift's cut is over (s)
/// [est]. No source gives a figure for any of the cars. Race control units take "10 to 100ms"
/// (https://support.haltech.com/portal/en/kb/articles/torque-reduction-elite), 50 to 100 ms by a tuner's account
/// (https://www.hpacademy.com/forum/webinar-questions/show/gear-shift-with-ignition-cut/).
pub const UPSHIFT_RAMP_S: f64 = 0.08;

/// What an engine drags with its throttle open and its spark off (N·m at the crank): its closed-throttle drag less the
/// pumping past a shut throttle, one [`PUMPING_PA`] over its swept volume (L) each two turns.
#[must_use]
pub fn open_throttle_drag_nm(closed_nm: f64, size_l: Option<f64>) -> f64 {
    let pumping_nm = size_l.map_or(PUMPING_SHARE * closed_nm, |l| PUMPING_PA * 1e-3 * l / (4.0 * core::f64::consts::PI));
    js::max(0.0, closed_nm - pumping_nm)
}

/// Gauss-Seidel sweeps a sub-step.
pub const V4_DRIVELINE_ITERATIONS: usize = 16;
/// The gearbox input's share of the engine's inertia (clutch, input shaft, primary gears).
pub const GEARBOX_INERTIA_SHARE: f64 = 0.25;
/// The shaft's damping ratio.
pub const TORSION_DAMPING_RATIO: f64 = 0.06;
/// A flange's inertia as a share of its wheel's, and its bounds (kg·m²).
pub const FLANGE_INERTIA_SHARE: f64 = 0.03;
pub const FLANGE_INERTIA_MIN: f64 = 0.01;
pub const FLANGE_INERTIA_MAX: f64 = 0.08;
/// A half-shaft with no data: its wind-up against a held flange (Hz) and its damping ratio.
pub const HALFSHAFT_DEFAULT_HZ: f64 = 30.0;
pub const HALFSHAFT_DAMPING_RATIO: f64 = 0.1;
/// Ramp angles are kept within these (°).
pub const RAMP_MIN_DEG: f64 = 10.0;
pub const RAMP_MAX_DEG: f64 = 89.0;

const TWO_PI: f64 = 2.0 * core::f64::consts::PI;
const DEG2RAD: f64 = core::f64::consts::PI / 180.0;

/// The shaft's mode for a car of `total_mass_kg`: 295 Hz for a 750 kg single-seater's light input shaft, down to
/// 147 Hz for a heavy GT's.
#[must_use]
pub fn torsion_frequency_hz(total_mass_kg: f64) -> f64 {
    js::min(295.0, js::max(147.0, 295.0 - 0.25 * (js::finite_or(total_mass_kg, 750.0) - 750.0)))
}

/// The driveline's constants.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrivelineV4Params {
    pub torsion: TorsionalParams,
    pub i_flange: f64,
    pub k_half: f64,
    pub c_half: f64,
}

impl DrivelineV4Params {
    /// From the engine's inertia (engine and gearbox input together, as the V3 car keeps it), the car's mass, the
    /// driven wheels' inertia and the half-shafts' data if it has some.
    #[must_use]
    pub fn for_car(engine_inertia: f64, total_mass_kg: f64, driven_wheel_inertia: f64, halfshaft: Option<(f64, f64)>) -> Self {
        let i_eng = engine_inertia * (1.0 - GEARBOX_INERTIA_SHARE);
        let i_gb = engine_inertia * GEARBOX_INERTIA_SHARE;
        let f = torsion_frequency_hz(total_mass_kg);
        let k = TorsionalParams::stiffness_for_frequency(i_eng, i_gb, f);
        let i_red = i_eng * i_gb / (i_eng + i_gb);
        let c = 2.0 * TORSION_DAMPING_RATIO * det64::sqrt(k * i_red);
        let i_flange = js::min(FLANGE_INERTIA_MAX, js::max(FLANGE_INERTIA_MIN, FLANGE_INERTIA_SHARE * driven_wheel_inertia));
        let (k_half, c_half) = halfshaft.unwrap_or_else(|| {
            let w = TWO_PI * HALFSHAFT_DEFAULT_HZ;
            let k = w * w * driven_wheel_inertia;
            (k, 2.0 * HALFSHAFT_DAMPING_RATIO * det64::sqrt(k * driven_wheel_inertia))
        });
        Self { torsion: TorsionalParams { i_eng, i_gb, k_nm_per_rad: k, c_nms_per_rad: c }, i_flange, k_half, c_half }
    }

    /// The Salisbury differential for the step. The V3 diff locks `coeff · faces · cot(ramp)` per N·m of input; the
    /// kernel locks `μ · n · r_eff / r_ramp · cot(ramp)`, so with `μ r_eff / r_ramp = 1` and `n = faces` each lock
    /// coefficient is folded into its ramp, `cot(ramp_eff) = coeff · cot(ramp)`. The ramps are the car's turned by
    /// the setup's deltas, within [`RAMP_MIN_DEG`]..[`RAMP_MAX_DEG`].
    #[must_use]
    pub fn salisbury(&self, preload_nm: f64, power: f64, coast: f64, faces: f64, ramp_power_deg: f64, ramp_coast_deg: f64) -> SalisburyDiff {
        SalisburyDiff::new(SalisburyParams {
            preload_nm,
            mu_eff: 1.0,
            n_faces: faces,
            r_eff_m: 1.0,
            r_ramp_m: 1.0,
            ramp_power_deg: effective_ramp_deg(power, ramp_power_deg),
            ramp_coast_deg: effective_ramp_deg(coast, ramp_coast_deg),
            i_left: self.i_flange,
            i_right: self.i_flange,
        })
    }
}

/// The ramp angle (°) whose cotangent is `coeff · cot(ramp_deg)`, `ramp_deg` kept within the ramp bounds; 90° (no
/// lock) for a zero coefficient.
#[must_use]
pub fn effective_ramp_deg(coeff: f64, ramp_deg: f64) -> f64 {
    let r = js::min(RAMP_MAX_DEG, js::max(RAMP_MIN_DEG, js::finite_or(ramp_deg, 45.0))) * DEG2RAD;
    let (sin, cos) = det64::sin_cos(r);
    let cot = js::max(0.0, js::finite_or(coeff, 0.0)) * cos / sin;
    det64::atan2(1.0, cot) / DEG2RAD
}

/// The driveline's state between sub-steps.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrivelineV4State {
    pub omega_gb: f64,
    pub omega_flange: [f64; 2],
    /// Engine ↔ gearbox twist, and each half-shaft's (flange − wheel), rad.
    pub twist_eg: f64,
    pub twist_half: [f64; 2],
    /// The engine and driven wheels' speeds this solve left: a speed found different next time was set from
    /// outside (a stall recovery, a reset), and the bodies behind it move with it.
    pub omega_eng_end: f64,
    pub omega_wheel_end: [f64; 2],
    pub valid: bool,
    /// Telemetry of the last solve.
    pub mode: DiffMode,
    pub capacity_nm: f64,
    pub diff_transfer_nm: f64,
    pub clutch_torque_nm: f64,
    pub shaft_torque_nm: f64,
    pub half_torque_nm: [f64; 2],
}

impl Default for DrivelineV4State {
    fn default() -> Self {
        Self {
            omega_gb: 0.0,
            omega_flange: [0.0; 2],
            twist_eg: 0.0,
            twist_half: [0.0; 2],
            omega_eng_end: 0.0,
            omega_wheel_end: [0.0; 2],
            valid: false,
            mode: DiffMode::Open,
            capacity_nm: 0.0,
            diff_transfer_nm: 0.0,
            clutch_torque_nm: 0.0,
            shaft_torque_nm: 0.0,
            half_torque_nm: [0.0; 2],
        }
    }
}

/// One sub-step's inputs.
#[derive(Clone, Copy, Debug)]
pub struct DrivelineV4Input {
    pub h: f64,
    /// Engine speed at the start of the step (rad/s) and its net torque (combustion, motor, coast, driveline loss).
    pub omega_eng: f64,
    pub t_eng: f64,
    /// Overall ratio (gearbox × final drive; 0 in neutral) and the clutch's torque capacity now.
    pub ratio: f64,
    pub clutch_cap_nm: f64,
    /// The driven wheels (left, right).
    pub driven: [usize; 2],
    /// Wheel speeds at the start of the step, and their speeds after the tyres' torque alone.
    pub wheel_omega: [f64; 4],
    pub wheel_free: [f64; 4],
    /// Wheel inertias (the driven wheels' less their flange).
    pub wheel_inertia: [f64; 4],
    /// Brake torque on each wheel (N·m, a friction capacity).
    pub brake_nm: [f64; 4],
    /// An active differential's extra clamp (N·m).
    pub t_active_clamp: f64,
}

/// What a sub-step leaves.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrivelineV4Output {
    pub omega_eng: f64,
    pub wheel_omega: [f64; 4],
    /// Torque each driven wheel's half-shaft put in (N·m), left and right.
    pub drive_torque_nm: [f64; 2],
}

/// One soft Crank-Nicolson spring row between bodies `p` (−) and `q` (+): `b` is `h k θ_n + s u_n`, `s` its
/// `½ h c + ¼ h² k`, `acc` the impulse it has given this step. Returns the change of impulse.
#[inline]
fn soft_row(wp: &mut f64, wq: &mut f64, ip: f64, iq: f64, b: f64, s: f64, acc: &mut f64) -> f64 {
    let u = *wp - *wq;
    let d = (b + s * u - *acc) / (1.0 + s * (1.0 / ip + 1.0 / iq));
    *acc += d;
    *wp -= d / ip;
    *wq += d / iq;
    d
}

/// The CN impulse terms of a spring (`b`, `s`).
#[inline]
fn spring_terms(h: f64, k: f64, c: f64, twist: f64, u_n: f64) -> (f64, f64) {
    let s = 0.5 * h * c + 0.25 * h * h * k;
    (h * k * twist + s * u_n, s)
}

/// One step of the engine and gearbox input alone, row by row (what [`solve`] does with the clutch closed), for
/// checking against the kernel.
#[must_use]
pub fn cn_pair_step(p: &TorsionalParams, st: &TorsionalState, t_eng: f64, t_gb: f64, h: f64) -> TorsionalState {
    let u_n = st.omega_eng - st.omega_gb;
    let (b, s) = spring_terms(h, p.k_nm_per_rad, p.c_nms_per_rad, st.twist_rad, u_n);
    let mut we = st.omega_eng + h * t_eng / p.i_eng;
    let mut wg = st.omega_gb + h * t_gb / p.i_gb;
    let mut acc = 0.0;
    let _ = soft_row(&mut we, &mut wg, p.i_eng, p.i_gb, b, s, &mut acc);
    TorsionalState { omega_eng: we, omega_gb: wg, twist_rad: st.twist_rad + 0.5 * h * (u_n + (we - wg)) }
}

/// One sub-step of the driveline.
#[allow(clippy::too_many_lines)]
pub fn solve(p: &DrivelineV4Params, st: &mut DrivelineV4State, inp: &DrivelineV4Input, diff: &SalisburyDiff) -> DrivelineV4Output {
    let h = inp.h;
    let [dl, dr] = inp.driven;
    let tp = &p.torsion;
    let (i_e, i_g, i_f) = (tp.i_eng, tp.i_gb, p.i_flange);
    let iw = inp.wheel_inertia;
    // Speeds set from outside since the last solve carry the bodies behind them along
    if st.valid {
        let je = inp.omega_eng - st.omega_eng_end;
        st.omega_gb += je;
        st.omega_flange[0] += inp.wheel_omega[dl] - st.omega_wheel_end[0];
        st.omega_flange[1] += inp.wheel_omega[dr] - st.omega_wheel_end[1];
    } else {
        *st = DrivelineV4State {
            omega_gb: inp.omega_eng,
            omega_flange: [inp.wheel_omega[dl], inp.wheel_omega[dr]],
            valid: true,
            ..DrivelineV4State::default()
        };
    }
    let clutch_on = inp.clutch_cap_nm > 0.0 && inp.ratio != 0.0;
    let half = 0.5 * inp.ratio;

    // Start-of-step relative speeds and the springs' CN terms
    let u_eg_n = inp.omega_eng - st.omega_gb;
    let (b_eg, s_eg) = spring_terms(h, tp.k_nm_per_rad, tp.c_nms_per_rad, st.twist_eg, u_eg_n);
    let u_h_n = [st.omega_flange[0] - inp.wheel_omega[dl], st.omega_flange[1] - inp.wheel_omega[dr]];
    let (b_h0, s_h) = spring_terms(h, p.k_half, p.c_half, st.twist_half[0], u_h_n[0]);
    let (b_h1, _) = spring_terms(h, p.k_half, p.c_half, st.twist_half[1], u_h_n[1]);
    let b_h = [b_h0, b_h1];

    // Free velocities
    let mut we;
    let mut wg;
    let mut eg_done = false;
    if clutch_on {
        we = inp.omega_eng + h * inp.t_eng / i_e;
        wg = st.omega_gb;
    } else {
        // Declutched: the kernel steps the pair
        let mut ts = TorsionalState { omega_eng: inp.omega_eng, omega_gb: st.omega_gb, twist_rad: st.twist_eg };
        TorsionalStepper::new(*tp, h).step(&mut ts, inp.t_eng, 0.0);
        we = ts.omega_eng;
        wg = ts.omega_gb;
        st.twist_eg = ts.twist_rad;
        eg_done = true;
    }
    let mut wf = st.omega_flange;
    let mut ww = inp.wheel_free;

    let mut acc_b = [0.0f64; 4];
    let mut acc_eg = 0.0;
    let mut acc_c = 0.0;
    let mut acc_h = [0.0f64; 2];
    let mut acc_d = 0.0;
    let m_c = if clutch_on { 1.0 / (1.0 / i_g + 2.0 * half * half / i_f) } else { 0.0 };
    let c_max = inp.clutch_cap_nm * h;
    let i_rel = 0.5 * i_f;
    let mut mode = DiffMode::Open;
    let mut cap = 0.0;
    for _ in 0..V4_DRIVELINE_ITERATIONS {
        for i in 0..4 {
            let max = inp.brake_nm[i] * h;
            let prev = acc_b[i];
            acc_b[i] = js::min(max, js::max(-max, prev - ww[i] * iw[i]));
            ww[i] += (acc_b[i] - prev) / iw[i];
        }
        if clutch_on {
            let _ = soft_row(&mut we, &mut wg, i_e, i_g, b_eg, s_eg, &mut acc_eg);
            let c = wg - half * (wf[0] + wf[1]);
            let prev = acc_c;
            acc_c = js::min(c_max, js::max(-c_max, prev - c * m_c));
            let d = acc_c - prev;
            wg += d / i_g;
            wf[0] -= half * d / i_f;
            wf[1] -= half * d / i_f;
        }
        for (k, &w) in [dl, dr].iter().enumerate() {
            let (mut f, mut wh) = (wf[k], ww[w]);
            let _ = soft_row(&mut f, &mut wh, i_f, iw[w], b_h[k], s_h, &mut acc_h[k]);
            wf[k] = f;
            ww[w] = wh;
        }
        // The differential last, so its lock holds exactly at the end of the sweep
        let t_in = (-acc_c / h) * inp.ratio;
        cap = diff.lock_capacity(t_in, inp.t_active_clamp);
        if cap > 0.0 {
            let total = acc_d + (wf[0] - wf[1]) * i_rel;
            let j_max = cap * h;
            if total.abs() <= j_max {
                let w = 0.5 * (wf[0] + wf[1]);
                wf = [w, w];
                acc_d = total;
                mode = DiffMode::Locked;
            } else {
                let next = if total > 0.0 { j_max } else { -j_max };
                let d = next - acc_d;
                wf[0] -= d / i_f;
                wf[1] += d / i_f;
                acc_d = next;
                mode = DiffMode::Slipping;
            }
        } else {
            mode = DiffMode::Open;
        }
    }

    if !eg_done {
        st.twist_eg += 0.5 * h * (u_eg_n + (we - wg));
    }
    for k in 0..2 {
        let w = if k == 0 { dl } else { dr };
        st.twist_half[k] += 0.5 * h * (u_h_n[k] + (wf[k] - ww[w]));
    }
    let omega_eng = js::max(0.0, we);
    st.omega_gb = wg;
    st.omega_flange = wf;
    st.omega_eng_end = omega_eng;
    st.omega_wheel_end = [ww[dl], ww[dr]];
    st.mode = mode;
    st.capacity_nm = cap;
    st.diff_transfer_nm = acc_d / h;
    st.clutch_torque_nm = -acc_c / h;
    st.shaft_torque_nm = if eg_done { tp.k_nm_per_rad * st.twist_eg } else { acc_eg / h };
    st.half_torque_nm = [acc_h[0] / h, acc_h[1] / h];
    DrivelineV4Output { omega_eng, wheel_omega: ww, drive_torque_nm: st.half_torque_nm }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_row_form_is_the_kernels_step() {
        let p = DrivelineV4Params::for_car(0.09, 768.0, 1.55, None).torsion;
        assert!((p.natural_frequency_hz() - torsion_frequency_hz(768.0)).abs() < 1e-9);
        for h in [0.0005, 0.001] {
            let stp = TorsionalStepper::new(p, h);
            let mut a = TorsionalState { omega_eng: 900.0, omega_gb: 880.0, twist_rad: 0.01 };
            let mut b = a;
            for n in 0..20_000u32 {
                let t = if n % 400 < 200 { 300.0 } else { -150.0 };
                stp.step(&mut a, t, -40.0);
                b = cn_pair_step(&p, &b, t, -40.0, h);
            }
            let rel = (a.omega_eng - b.omega_eng).abs() + (a.omega_gb - b.omega_gb).abs() + (a.twist_rad - b.twist_rad).abs();
            assert!(rel < 1e-8, "h {h}: {a:?} {b:?}");
        }
    }

    #[test]
    fn folded_ramps_keep_the_v3_lock_law() {
        let p = DrivelineV4Params::for_car(0.148, 1365.0, 1.8, Some((11500.0, 31.0)));
        let d = p.salisbury(60.0, 0.3, 0.58, 1.0, 45.0, 45.0);
        assert!((d.lock_capacity(400.0, 0.0) - (60.0 + 0.3 * 400.0)).abs() < 1e-9);
        assert!((d.lock_capacity(-400.0, 0.0) - (60.0 + 0.58 * 400.0)).abs() < 1e-9);
        // A steeper power ramp locks less
        assert!(p.salisbury(60.0, 0.3, 0.58, 1.0, 55.0, 45.0).lock_capacity(400.0, 0.0) < d.lock_capacity(400.0, 0.0));
    }
}
