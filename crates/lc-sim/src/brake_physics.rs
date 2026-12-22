//! The brake system (`src/lib/sim/brake-physics.ts`): a 2-node (surface +
//! core) disc thermal network per corner with vane convection and T⁴ radiation,
//! the pad's double-sigmoid friction against disc temperature (or a car's own
//! curve), pad glazing, disc wear and dynamic brake migration.

use lc_math::det64;

pub use crate::config::DiscMaterial as BrakeCompoundKind;
use crate::js;

/// Carbon-carbon discs (F1's and a prototype's): the lighter, radiating thermal model.
#[must_use]
pub const fn is_carbon_brake(compound: BrakeCompoundKind) -> bool {
    !matches!(compound, BrakeCompoundKind::EnduranceSteel)
}

/// New disc thickness by material (mm).
#[must_use]
pub const fn default_disc_thickness_mm(compound: BrakeCompoundKind, front: bool) -> f64 {
    match compound {
        BrakeCompoundKind::EnduranceSteel if front => 38.0,
        _ => 32.0,
    }
}

/// Disc wear per MJ of braking energy at a moderate temperature (mm/MJ).
const fn disc_wear_mm_per_mj(compound: BrakeCompoundKind) -> f64 {
    match compound {
        BrakeCompoundKind::CarbonCeramic => 0.008,
        BrakeCompoundKind::EnduranceCarbon => 0.0011,
        BrakeCompoundKind::EnduranceSteel => 0.0016,
    }
}

/// A car's own pad friction against disc temperature: (°C, share of full torque), temperature ascending.
pub type BrakePadMuCurve<'a> = &'a [[f64; 2]];

/// `curve` at `temp_c`: linear between its points, held past its ends. A curve of one point is that share at every
/// temperature, one that is not a number included: the world puts such a car back, and a panic here would stop it for
/// every car. The TS reads past the end of a curve that is not ascending and throws; this panics there.
fn pad_curve_at(curve: &[[f64; 2]], temp_c: f64) -> f64 {
    let n = curve.len();
    if temp_c <= curve[0][0] {
        return curve[0][1];
    }
    if n == 1 || temp_c >= curve[n - 1][0] {
        return curve[n - 1][1];
    }
    let mut i = 1;
    while curve[i][0] < temp_c {
        i += 1;
    }
    let [x0, y0] = curve[i - 1];
    let [x1, y1] = curve[i];
    y0 + ((y1 - y0) * (temp_c - x0)) / (x1 - x0)
}

/// One corner's disc (`BrakeDiscState`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BrakeDiscState {
    /// Friction face temperature (°C).
    pub surface_temp_c: f64,
    /// Vane / bell core temperature (°C).
    pub core_temp_c: f64,
    /// Pad glazing from severe overheating (0 fresh … 1 heavily glazed).
    pub pad_glazing_factor: f64,
    /// Current pad friction multiplier.
    pub mu_factor: f64,
    /// Disc thickness now (mm).
    pub disc_thickness_mm: f64,
    /// Disc thickness new (mm).
    pub initial_thickness_mm: f64,
}

const STEFAN_BOLTZMANN: f64 = 5.670374419e-8;
const KELVIN: f64 = 273.15;

/// A disc at `initial_temp_c` (TS defaults: 350 °C, carbon-ceramic, no pad curve, the material's front thickness).
#[must_use]
pub fn create_brake_disc_state(
    initial_temp_c: f64,
    compound: BrakeCompoundKind,
    pad_curve: Option<BrakePadMuCurve<'_>>,
    thickness_mm: f64,
) -> BrakeDiscState {
    BrakeDiscState {
        surface_temp_c: initial_temp_c,
        core_temp_c: initial_temp_c,
        pad_glazing_factor: 0.0,
        mu_factor: evaluate_brake_pad_mu_factor(initial_temp_c, compound, 0.0, pad_curve),
        disc_thickness_mm: thickness_mm,
        initial_thickness_mm: thickness_mm,
    }
}

/// Resets a disc to `temp_c`, fresh pads and `thickness_mm` (TS default: its new thickness).
pub fn reset_brake_disc_state(
    state: &mut BrakeDiscState,
    temp_c: f64,
    compound: BrakeCompoundKind,
    pad_curve: Option<BrakePadMuCurve<'_>>,
    thickness_mm: f64,
) {
    state.surface_temp_c = temp_c;
    state.core_temp_c = temp_c;
    state.pad_glazing_factor = 0.0;
    state.disc_thickness_mm = thickness_mm;
    state.initial_thickness_mm = thickness_mm;
    state.mu_factor = evaluate_brake_pad_mu_factor(temp_c, compound, 0.0, pad_curve);
}

fn sigmoid(x: f64) -> f64 {
    if x >= 12.0 {
        return 1.0;
    }
    if x <= -12.0 {
        return 0.0;
    }
    1.0 / (1.0 + det64::exp(-x))
}

/// The pad/disc friction multiplier at `surface_temp_c`: 1 inside the material's window, less cold or faded,
/// less again when glazed; with `pad_curve` (non-empty), that curve times the glazing loss.
#[must_use]
pub fn evaluate_brake_pad_mu_factor(
    surface_temp_c: f64,
    compound: BrakeCompoundKind,
    pad_glazing_factor: f64,
    pad_curve: Option<BrakePadMuCurve<'_>>,
) -> f64 {
    let glaze_penalty = 1.0 - 0.15 * js::max(0.0, js::min(1.0, pad_glazing_factor));
    if let Some(c) = pad_curve.filter(|c| !c.is_empty()) {
        return pad_curve_at(c, surface_temp_c) * glaze_penalty;
    }
    match compound {
        BrakeCompoundKind::CarbonCeramic => {
            let cold_ramp = 0.78 + 0.22 * sigmoid((surface_temp_c - 90.0) / 22.0);
            let hot_fade = 1.0 - 0.40 * sigmoid((surface_temp_c - 1030.0) / 42.0);
            let raw = js::min(1.0, cold_ramp * hot_fade * 1.004);
            js::max(0.55, raw * glaze_penalty)
        }
        BrakeCompoundKind::EnduranceCarbon => {
            let cold_ramp = 0.4 + 0.6 * sigmoid((surface_temp_c - 155.0) / 52.0);
            let hot_fade = 1.0 - 0.45 * sigmoid((surface_temp_c - 980.0) / 38.0);
            let raw = js::min(1.0, cold_ramp * hot_fade * 1.006);
            js::max(0.4, raw * glaze_penalty)
        }
        BrakeCompoundKind::EnduranceSteel => {
            let cold_ramp = 0.78 + 0.22 * sigmoid((surface_temp_c - 48.0) / 14.0);
            let hot_fade = 1.0 - 0.42 * sigmoid((surface_temp_c - 790.0) / 36.0);
            let raw = js::min(1.0, cold_ramp * hot_fade * 1.003);
            js::max(0.55, raw * glaze_penalty)
        }
    }
}

/// Steps one corner's disc over `dt`: friction heat in, conduction between the nodes, duct convection (scaled by
/// `cooling_scale` and wet spray), radiation, wear, glazing and the pad friction (TS defaults: carbon-ceramic,
/// cooling 1, dry, no pad curve).
#[allow(clippy::too_many_arguments)]
pub fn step_brake_disc_thermal(
    state: &mut BrakeDiscState,
    friction_torque_nm: f64,
    wheel_omega_rad_s: f64,
    car_speed_ms: f64,
    ambient_c: f64,
    dt: f64,
    compound: BrakeCompoundKind,
    cooling_scale: f64,
    wetness: f64,
    pad_curve: Option<BrakePadMuCurve<'_>>,
) {
    let carbon = is_carbon_brake(compound);
    let mass_share = js::max(0.65, state.disc_thickness_mm / js::max(1e-6, state.initial_thickness_mm));
    let c_surface = (if carbon { 1150.0 } else { 2100.0 }) * mass_share;
    let c_core = (if carbon { 1450.0 } else { 3600.0 }) * mass_share;
    let g_surf_core = if carbon { 160.0 } else { 220.0 };

    let brake_power_w = js::max(0.0, friction_torque_nm) * wheel_omega_rad_s.abs();
    let v = car_speed_ms.abs();
    let wet_spray = 1.0 + 0.38 * js::min(1.0, js::max(0.0, wetness));

    let h_surf = (if carbon { 6.0 + 0.55 * v } else { 10.0 + 1.35 * v }) * cooling_scale * wet_spray;
    let h_core = (if carbon { 8.0 + 0.7 * v } else { 14.0 + 1.65 * v }) * cooling_scale * wet_spray;

    let emissivity = if carbon { 0.88 } else { 0.78 };
    let disc_area_m2 = if carbon { 0.135 } else { 0.165 };
    let t_surf_k = js::max(250.0, state.surface_temp_c + KELVIN);
    let t_amb_k = js::max(250.0, ambient_c + KELVIN);
    let q_rad_w = emissivity
        * STEFAN_BOLTZMANN
        * disc_area_m2
        * (t_surf_k * t_surf_k * t_surf_k * t_surf_k - t_amb_k * t_amb_k * t_amb_k * t_amb_k);

    let q_cond_w = g_surf_core * (state.surface_temp_c - state.core_temp_c);
    let q_conv_surf_w = h_surf * (state.surface_temp_c - ambient_c);
    let q_conv_core_w = h_core * (state.core_temp_c - ambient_c);

    let d_surf = ((0.62 * brake_power_w - q_cond_w - q_conv_surf_w - q_rad_w) / c_surface) * dt;
    let d_core = ((0.38 * brake_power_w + q_cond_w - q_conv_core_w) / c_core) * dt;

    let max_temp = if carbon { 1280.0 } else { 1020.0 };
    state.surface_temp_c = js::max(ambient_c, js::min(max_temp, state.surface_temp_c + d_surf));
    state.core_temp_c = js::max(ambient_c, js::min(max_temp, state.core_temp_c + d_core));

    disc_wear_and_glaze(state, compound, brake_power_w, dt);

    state.mu_factor = evaluate_brake_pad_mu_factor(state.surface_temp_c, compound, state.pad_glazing_factor, pad_curve);
}

/// A disc's wear at its face temperature and its pads' glazing past the material's threshold, over `dt` at
/// `brake_power_w` of friction (V3's, shared with V4's iron disc).
pub(crate) fn disc_wear_and_glaze(state: &mut BrakeDiscState, compound: BrakeCompoundKind, brake_power_w: f64, dt: f64) {
    if brake_power_w > 0.0 {
        let wear_per_mj = disc_wear_mm_per_mj(compound) * (1.0 + 1.8 * sigmoid((state.surface_temp_c - 720.0) / 90.0));
        state.disc_thickness_mm = js::max(0.0, state.disc_thickness_mm - wear_per_mj * brake_power_w * dt * 1e-6);
    }

    let glaze_threshold_c = if is_carbon_brake(compound) { 980.0 } else { 750.0 };
    if state.surface_temp_c > glaze_threshold_c && brake_power_w > 15_000.0 {
        let excess = (state.surface_temp_c - glaze_threshold_c) / 200.0;
        state.pad_glazing_factor = js::min(1.0, state.pad_glazing_factor + excess * 0.025 * dt);
    }
}

/// Front brake share with brake-by-wire migration at `brake_pedal`: the set bias at a light pedal, moving forward
/// to `base + migration_range` at full pedal, past `ramp_start` of the travel and shaped by `exponent`; clamped to
/// [0.35, 0.75] (TS defaults: range 0.06, ramp 0, exponent 1).
#[must_use]
pub fn compute_dynamic_brake_migration(base_front_bias: f64, brake_pedal: f64, migration_range: f64, ramp_start: f64, exponent: f64) -> f64 {
    let pedal = js::max(0.0, js::min(1.0, brake_pedal));
    let lin = if ramp_start > 0.0 { js::max(0.0, (pedal - ramp_start) / js::max(1e-6, 1.0 - ramp_start)) } else { pedal };
    let p = if exponent == 1.0 { lin } else { js::pow(lin, exponent) };
    js::max(0.35, js::min(0.75, base_front_bias + migration_range * p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pad_curve_holds_its_ends_and_survives_a_temperature_that_is_not_a_number() {
        let mu = |c: &[[f64; 2]], t: f64| evaluate_brake_pad_mu_factor(t, BrakeCompoundKind::EnduranceSteel, 0.0, Some(c));
        let one = [[0.0, 1.0]];
        for t in [-50.0, 0.0, 400.0, f64::INFINITY, f64::NAN] {
            assert_eq!(mu(&one, t), 1.0, "one point at {t}");
        }
        let two = [[0.0, 0.5], [100.0, 1.0]];
        assert_eq!([mu(&two, -1.0), mu(&two, 50.0), mu(&two, 101.0)], [0.5, 0.75, 1.0]);
        assert!(mu(&two, f64::NAN).is_nan(), "as the TS");
    }
}
