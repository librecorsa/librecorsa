//! Per-wheel brake hydraulics (`src/lib/sim/f12026-car/brake-hydraulics.ts`):
//! first-order caliper pressure lag, the 3-phase (dump / hold / build) ABS
//! modulator, its solenoid pulse, and the brush tyre's longitudinal peak slip
//! that ABS and traction control aim at.

#![allow(
    clippy::neg_cmp_op_on_partial_ord,
    reason = "the TS's `!(x > 0)` is also true for NaN, which `x <= 0` is not; kept as the TS writes it"
)]

use core::f64::consts::PI;

use lc_math::det64;

use crate::config::BrakesData;
use crate::js;
use crate::vehicle::state::WheelState;

fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

/// A 3-phase ABS modulator's valve state (`AbsValvePhase`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[repr(u8)]
pub enum AbsValvePhase {
    /// Inlet valve pulsed: pressure re-applied (`ABS_VALVE_BUILD = 0`).
    #[default]
    Build = 0,
    /// Both valves closed (`ABS_VALVE_HOLD = 1`).
    Hold = 1,
    /// Outlet valve open: pressure vented (`ABS_VALVE_DUMP = 2`).
    Dump = 2,
}

/// One brake circuit's first-order time constants (s) (`BrakeHydraulicParams`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BrakeHydraulicParams {
    /// Pedal → caliper pressure build lag.
    pub build_lag_s: f64,
    /// Pedal → caliper pressure release lag.
    pub release_lag_s: f64,
    /// ABS outlet solenoid dump lag.
    pub abs_dump_lag_s: f64,
    /// ABS inlet solenoid re-apply lag.
    pub abs_build_lag_s: f64,
}

/// Electro-hydraulic brake-by-wire (F1, LMDh).
pub const BBW_HYDRAULIC_PARAMS: BrakeHydraulicParams =
    BrakeHydraulicParams { build_lag_s: 0.012, release_lag_s: 0.012, abs_dump_lag_s: 0.006, abs_build_lag_s: 0.01 };
/// Braided-line race hydraulics (GT3, prototype, touring, classic).
pub const RACE_HYDRAULIC_PARAMS: BrakeHydraulicParams =
    BrakeHydraulicParams { build_lag_s: 0.015, release_lag_s: 0.014, abs_dump_lag_s: 0.007, abs_build_lag_s: 0.012 };
/// Road-car rubber-hose hydraulics.
pub const ROAD_HYDRAULIC_PARAMS: BrakeHydraulicParams =
    BrakeHydraulicParams { build_lag_s: 0.018, release_lag_s: 0.016, abs_dump_lag_s: 0.008, abs_build_lag_s: 0.014 };

/// Torque (Nm) separating road brake hardware from motorsport calipers.
const RACE_CALIPER_TORQUE_NM: f64 = 2400.0;

/// The class's hydraulic time constants from the car's brakes: brake-by-wire unless it is `false`.
#[must_use]
pub fn resolve_brake_hydraulic_params(brakes: &BrakesData) -> BrakeHydraulicParams {
    if brakes.brake_by_wire != Some(false) {
        return BBW_HYDRAULIC_PARAMS;
    }
    if brakes.max_torque_nm < RACE_CALIPER_TORQUE_NM {
        return ROAD_HYDRAULIC_PARAMS;
    }
    RACE_HYDRAULIC_PARAMS
}

/// One wheel's normalised caliper pressure (0..1) after `h` toward `target_p`, by exact exponential integration.
#[must_use]
pub fn step_wheel_hydraulic_pressure(current_p: f64, target_p: f64, abs_modulating: bool, params: &BrakeHydraulicParams, h: f64) -> f64 {
    let tgt = clamp(target_p, 0.0, 1.0);
    if !(h > 0.0) {
        return clamp(current_p, 0.0, 1.0);
    }
    let rising = tgt >= current_p;
    let tau = match (abs_modulating, rising) {
        (true, true) => params.abs_build_lag_s,
        (true, false) => params.abs_dump_lag_s,
        (false, true) => params.build_lag_s,
        (false, false) => params.release_lag_s,
    };
    let alpha = if tau > 1e-6 { 1.0 - det64::exp(-h / tau) } else { 1.0 };
    let next = current_p + (tgt - current_p) * alpha;
    if tgt <= 0.0 && next < 1e-4 {
        return 0.0;
    }
    clamp(next, 0.0, 1.0)
}

const MIN_PEAK_X: f64 = 0.02;
const MIN_DRIVE_DENOM: f64 = 0.25;

/// Braking slip-ratio magnitude (−κ) at the brush tyre's peak longitudinal force.
#[must_use]
pub fn brush_peak_brake_slip_ratio(tan_peak: f64, long_stiffness_mult: f64) -> f64 {
    let peak_x = js::max(MIN_PEAK_X, tan_peak / js::max(0.1, long_stiffness_mult));
    peak_x / (1.0 + peak_x)
}

/// Traction slip ratio (+κ) at the brush tyre's peak longitudinal force.
#[must_use]
pub fn brush_peak_drive_slip_ratio(tan_peak: f64, long_stiffness_mult: f64) -> f64 {
    let peak_x = js::max(MIN_PEAK_X, tan_peak / js::max(0.1, long_stiffness_mult));
    peak_x / js::max(MIN_DRIVE_DENOM, 1.0 - peak_x)
}

/// V4: the braking slip an ABS reads on a wheel (0 rolling free .. 1 stopped): the tyre's own on the road. Off the road
/// a tyre has none, and an ABS going by that gave a lifted inside rear its full line pressure back; the disc stopped it
/// in the air and it came down locked. There it goes by how fast the wheel turns, as a real one's sensor does.
#[must_use]
pub fn abs_wheel_slip(w: &WheelState) -> f64 {
    let of_tyre = -w.slip_ratio;
    if w.fz > 0.0 || w.vx <= 1.0 { of_tyre } else { js::max(of_tyre, js::min(1.0, 1.0 - w.omega * w.rolling_radius / w.vx)) }
}

/// Slip-target safety multiplier for low grip: 1 at `grip_state ≥ 0.92`, down to 0.76.
#[must_use]
pub fn low_grip_slip_scale(grip_state: f64) -> f64 {
    let g = clamp(js::finite_or(grip_state, 1.0), 0.05, 1.0);
    if g >= 0.92 {
        return 1.0;
    }
    let u = clamp((0.92 - g) / 0.77, 0.0, 1.0);
    1.0 - 0.24 * u
}

/// Inputs of [`compute_abs_wheel_target`] (`AbsTargetInput`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AbsTargetInput {
    /// Live braking peak slip magnitude of this wheel.
    pub peak_brake_slip: f64,
    /// Warm dry braking peak slip magnitude of its compound.
    pub nominal_peak_brake_slip: f64,
    /// Live tyre grip multiplier.
    pub grip_state: f64,
    /// Rear trail-braking guard (0..1, 1 on fronts).
    pub rear_lat_guard: f64,
    /// Endurance ABS map peak share, or `None` for table-based ABS.
    pub map_share: Option<f64>,
    /// The dial's dry slip-ratio threshold (table-based ABS).
    pub table_target: f64,
}

/// The effective ABS braking-slip target of one wheel from its tyre's live longitudinal peak.
#[must_use]
pub fn compute_abs_wheel_target(inp: &AbsTargetInput) -> f64 {
    let peak = js::max(0.02, inp.peak_brake_slip);
    let nom = js::max(0.02, inp.nominal_peak_brake_slip);
    let lg = low_grip_slip_scale(inp.grip_state);
    let base = if let Some(share) = inp.map_share {
        peak * share * lg
    } else {
        let dry_over_peak = inp.table_target / nom;
        if dry_over_peak > 1.05 && inp.grip_state < 0.9 {
            let wet_blend = clamp((0.9 - inp.grip_state) / 0.35, 0.0, 1.0);
            let eff_over_peak = 1.05 + (dry_over_peak - 1.05) * (1.0 - 0.65 * wet_blend);
            peak * eff_over_peak * lg
        } else if peak < nom {
            let scaled = (inp.table_target * peak) / (peak + (1.0 - peak / nom) * inp.table_target);
            scaled * lg
        } else {
            inp.table_target * (peak / nom) * lg
        }
    };
    js::max(0.015, base * inp.rear_lat_guard)
}

const ABS_HOLD_EXCESS_DECEL_RADS2: f64 = 18.0;
const ABS_RECOVER_EXCESS_ACCEL_RADS2: f64 = 24.0;
const ABS_HOLD_BAND_MIN: f64 = 0.008;
const ABS_HOLD_BAND_SHARE: f64 = 0.14;

/// Inputs of [`step_abs_channel_valve`] (`AbsChannelStepInput`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AbsChannelStepInput {
    /// Current ABS pressure share (0..1).
    pub current_cut: f64,
    /// Braking slip magnitude.
    pub slip_lock: f64,
    /// Signed wheel angular acceleration (rad/s²).
    pub wheel_accel_rad_s2: f64,
    /// Vehicle deceleration as wheel angular deceleration (rad/s²).
    pub car_decel_rad_s2: f64,
    /// Rolling radius (m).
    pub rolling_radius_m: f64,
    /// Road speed (m/s).
    pub speed_ms: f64,
    /// Target braking slip.
    pub eff_target: f64,
    /// Live tyre grip multiplier.
    pub grip_state: f64,
    /// ABS modulation rate (Hz).
    pub abs_rate_hz: f64,
    /// Dump rate share.
    pub abs_apply_share: f64,
    /// Build rate share.
    pub abs_release_share: f64,
    /// Endurance map reapply scale (1 without a map).
    pub reapply_scale: f64,
    /// Proportional pressure cut per unit slip over target.
    pub abs_gain: f64,
    /// Minimum ABS pressure share.
    pub abs_floor: f64,
    /// Deceleration anticipation horizon (s).
    pub abs_anticipation_s: f64,
    /// Controller step (s).
    pub h: f64,
    /// Hold deadband share below the target (`None`: 0.14).
    pub hold_band_share: Option<f64>,
    /// Share of the target below which the wheel's deceleration is ignored: it neither anticipates a lock nor holds
    /// the pressure, so a wheel well short of its peak is never held off by its own speed changes (`None`: no gate).
    pub decel_gate_share: Option<f64>,
}

/// Output of [`step_abs_channel_valve`] (`AbsChannelStepOut`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AbsChannelStepOut {
    /// New pressure share.
    pub cut: f64,
    /// Valve phase taken.
    pub phase: AbsValvePhase,
}

/// Advances one wheel channel of the dump / hold / build ABS modulator. Writes `out`.
pub fn step_abs_channel_valve(inp: &AbsChannelStepInput, out: &mut AbsChannelStepOut) {
    let below_gate = inp.decel_gate_share.is_some_and(|g| inp.slip_lock < g * inp.eff_target);
    let wheel_decel = js::max(0.0, -inp.wheel_accel_rad_s2);
    let decel_anticipation =
        if below_gate { 0.0 } else { ((wheel_decel * inp.rolling_radius_m) / js::max(8.0, inp.speed_ms)) * inp.abs_anticipation_s };
    let lock = inp.slip_lock + decel_anticipation;
    let excess_accel = inp.wheel_accel_rad_s2 + inp.car_decel_rad_s2;
    let excess_accel = if below_gate { js::max(0.0, excess_accel) } else { excess_accel };
    let hold_share = inp.hold_band_share.unwrap_or(ABS_HOLD_BAND_SHARE);
    let hold_band = js::max(ABS_HOLD_BAND_MIN, hold_share * inp.eff_target);
    let eff_floor = if inp.abs_floor < 0.5 { inp.abs_floor * clamp(inp.grip_state * 1.5, 0.12, 1.0) } else { inp.abs_floor };
    let spinning_up = excess_accel > ABS_RECOVER_EXCESS_ACCEL_RADS2;

    if lock > inp.eff_target && !spinning_up {
        let want = js::max(eff_floor, 1.0 - (lock - inp.eff_target) * inp.abs_gain);
        if want < inp.current_cut {
            let dump_alpha = 1.0 - det64::exp(-inp.abs_rate_hz * inp.abs_apply_share * inp.h);
            out.cut = clamp(inp.current_cut + (want - inp.current_cut) * dump_alpha, eff_floor, 1.0);
            out.phase = AbsValvePhase::Dump;
        } else {
            out.cut = inp.current_cut;
            out.phase = AbsValvePhase::Hold;
        }
        return;
    }

    if !spinning_up
        && inp.current_cut < 0.999
        && (inp.slip_lock > inp.eff_target - hold_band || excess_accel < -ABS_HOLD_EXCESS_DECEL_RADS2)
    {
        out.cut = inp.current_cut;
        out.phase = AbsValvePhase::Hold;
        return;
    }

    let recovery_scale = if spinning_up && inp.slip_lock > inp.eff_target * 0.85 { 0.6 } else { 1.0 };
    let build_rate = inp.abs_rate_hz * inp.abs_release_share * inp.reapply_scale * recovery_scale;
    let build_alpha = 1.0 - det64::exp(-build_rate * inp.h);
    let next = inp.current_cut + (1.0 - inp.current_cut) * build_alpha;
    out.cut = if next > 0.9995 { 1.0 } else { clamp(next, 0.0, 1.0) };
    out.phase = AbsValvePhase::Build;
}

/// Solenoid vent-pulse multiplier (≤ 1) at `phase01` of the pulse period: a half-sine dip of `depth` over `[0, duty)`.
#[must_use]
pub fn abs_solenoid_pulse_factor(phase01: f64, duty: f64, depth: f64) -> f64 {
    if !(depth > 0.0) || !(duty > 0.0) || phase01 < 0.0 || phase01 >= duty {
        return 1.0;
    }
    let u = phase01 / duty;
    clamp(1.0 - depth * det64::sin(PI * u), 0.15, 1.0)
}

/// Output of [`compute_tc_dynamic_peak`] (`TcDynamicPeakOut`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct TcDynamicPeakOut {
    /// Multiplier on the dial's dry TC slip target.
    pub target_scale: f64,
    /// Driven axle's live drive peak slip ratio.
    pub peak_drive_slip: f64,
    /// Driven axle's live lateral peak slip angle (rad).
    pub peak_slip_angle_rad: f64,
}

/// The driven axle's live longitudinal and lateral peak slip reference for traction control. Writes `out`.
#[allow(clippy::too_many_arguments)]
pub fn compute_tc_dynamic_peak(
    tc_base_target: f64,
    live_drive_l: f64,
    live_drive_r: f64,
    nom_drive_l: f64,
    nom_drive_r: f64,
    grip_l: f64,
    grip_r: f64,
    peak_sa_l: f64,
    peak_sa_r: f64,
    fallback_sa_rad: f64,
    out: &mut TcDynamicPeakOut,
) {
    let nom = js::max(0.03, 0.5 * (nom_drive_l + nom_drive_r));
    let live_min = js::min(live_drive_l, live_drive_r);
    let live_mean = 0.5 * (live_drive_l + live_drive_r);
    let live = js::max(0.025, 0.65 * live_min + 0.35 * live_mean);
    let min_grip = js::min(grip_l, grip_r);
    let lg = low_grip_slip_scale(min_grip);
    let peak_ratio = clamp(live / nom, 0.3, 1.15);
    let headroom_scale = js::min(1.0, (0.85 * live) / js::max(0.03, tc_base_target));
    out.target_scale = js::max(peak_ratio, headroom_scale) * lg;
    out.peak_drive_slip = live;
    let sa = if peak_sa_l > 0.0 && peak_sa_r > 0.0 { js::min(peak_sa_l, peak_sa_r) } else { fallback_sa_rad };
    out.peak_slip_angle_rad = js::max(0.05, sa);
}
