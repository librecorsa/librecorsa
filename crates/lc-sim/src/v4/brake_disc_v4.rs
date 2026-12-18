//! V4's cast-iron brake disc: the two-node disc of `brake_physics` (friction faces + core), with a heat capacity
//! from the disc's own size and grey iron's measured specific heat, and convection from Limpert's correlations for
//! disc brake rotors in place of the V3 constants (which were the same for every iron disc, whatever its size).
//! Carbon discs keep the V3 model (`step_brake_disc_thermal`); V3 and the TS physics never come here.
//!
//! Per disc, each step:
//! - heat in: γ = 0.9 of the friction power, the rest to the pads (Grieve, Barton, Crolla, Buckingham, "Design of a
//!   lightweight automotive brake disc", Proc. IMechE D, 1998); 62 % of it to the faces and 38 % to the core as in V3;
//! - heat capacity: mass × c_p(T), c_p of grey-iron brake rotors measured at 0.65 J/(g·K) at 25 °C and 0.82 at
//!   500 °C (Jogineedi, Singireddy, Kancharla, Salvi, Jain, Filip, "Impact of Microstructure and Surface Treatment
//!   on Thermal Properties of Gray Cast Iron Brake Rotors", SAE 2021-01-5106), linear between, held outside;
//! - faces: h = 0.70 (k/D) Re^0.55 below Re = 2.4·10⁵, 0.04 (k/D) Re^0.8 above, Re on the air speed past the disc
//!   and its diameter (Limpert, "Brake Design and Safety", 2nd ed., 1999);
//! - vanes: h = 1.86 (Re·Pr)^(1/3) (d_h/l)^(1/3) k/d_h below Re = 10⁴, 0.023 [1 + (d_h/l)^0.67] Re^0.8 Pr^0.33 k/d_h
//!   above, Re on the mean air speed through the vanes and their hydraulic diameter (Limpert, 1999);
//! - the air through the vanes: the rotor's own pumping and the duct's, as two pressure heads in series,
//!   v = √(v_pump² + v_duct²). The duct's is the car's air speed × the disc's duct share × the garage's duct
//!   setting: a duct share of 1 is a lossless ram duct, the most a passive forward-facing duct can deliver, so a real
//!   duct gives less and its disc runs hotter than this. `BrakeDiscSize.duct` (`BrakesData.discGeometry`) is the one
//!   place a duct's loss goes; the legacy `ductShare` / `rearDuctShare` stay V3's;
//! - radiation off the faces and rim, ε = 0.78 as in V3;
//! - air properties (kinematic viscosity, conductivity, Prandtl number) at the film temperature, from the
//!   Engineering ToolBox tables for air at 1 atm.

use lc_math::det64;

use crate::brake_physics::{BrakeCompoundKind, BrakeDiscState, BrakePadMuCurve, evaluate_brake_pad_mu_factor};
use crate::config::BrakeDiscSize;
use crate::js;

const KELVIN: f64 = 273.15;
const STEFAN_BOLTZMANN: f64 = 5.670_374_419e-8;

/// Share of the friction heat the disc takes; the pads take the rest (Grieve et al., 1998).
const DISC_HEAT_SHARE: f64 = 0.9;
/// Grey cast iron's density (kg/m³).
const IRON_DENSITY: f64 = 7200.0;
/// The friction ring's inside diameter against its outside one: 15 cm in a 25 cm vented rotor (Hafifi, "Modelling
/// and analysis of disc brake performance", Universiti Teknologi PETRONAS, 2008).
const RING_INNER_RATIO: f64 = 0.6;
/// A vented disc's mass by similarity (diameter² × thickness) to a sourced one: AP Racing's 355 × 32 mm vented disc
/// at 7.07 kg.
const REF_VENTED_MASS_KG: f64 = 7.07;
const REF_VENTED_DIAMETER_M: f64 = 0.355;
const REF_VENTED_THICKNESS_M: f64 = 0.032;
/// Vented disc vanes: count, the share of the channel layer the vanes fill, and each cheek's share of the
/// thickness [est].
const VANE_COUNT: f64 = 36.0;
const VANE_FILL: f64 = 0.25;
const CHEEK_SHARE: f64 = 0.25;
/// Limpert's still-air pumping of a vented rotor: inlet speed (m/s) = this × rpm × √(D² − d²) [est: read from a
/// thesis's copy of Limpert, 1999; the form is a centrifugal fan's radial outflow, (ω/2)·√(D² − d²) = 0.0524 n
/// √(D² − d²), at 30 % efficiency].
const PUMP_COEFF: f64 = 0.0158;
/// V3's face-to-core conduction (W/K), taken as the default front disc's and scaled with ring area over thickness.
const G_SURF_CORE_DEFAULT: f64 = 220.0;
/// Emissivity of the oxidised iron faces, as in V3.
const EMISSIVITY: f64 = 0.78;

/// The disc a car without `BrakesData.discGeometry` gets: a GT3's, 390 × 36 mm front and 355 × 32 mm rear, vented
/// and ducted.
pub const DEFAULT_FRONT: BrakeDiscSize = BrakeDiscSize { diameter_mm: 390.0, thickness_mm: 36.0, vented: true, duct: None };
pub const DEFAULT_REAR: BrakeDiscSize = BrakeDiscSize { diameter_mm: 355.0, thickness_mm: 32.0, vented: true, duct: None };

/// Air at 1 atm against temperature (°C): kinematic viscosity (10⁻⁶ m²/s) and thermal conductivity (10⁻³ W/(m·K)).
const AIR_NU_K: [[f64; 3]; 14] = [
    [0.0, 13.28, 24.36],
    [25.0, 15.52, 26.24],
    [50.0, 17.88, 28.08],
    [100.0, 22.97, 31.62],
    [150.0, 28.51, 35.00],
    [200.0, 34.47, 38.25],
    [300.0, 47.54, 44.41],
    [412.0, 63.82, 50.92],
    [500.0, 77.72, 55.79],
    [600.0, 94.62, 61.14],
    [700.0, 112.6, 66.32],
    [800.0, 131.7, 71.35],
    [900.0, 151.7, 76.26],
    [1000.0, 172.7, 81.08],
];
/// Air's Prandtl number at 1 atm against temperature (°C), held past the ends.
const AIR_PR: [[f64; 2]; 10] = [
    [0.0, 0.711],
    [25.0, 0.707],
    [50.0, 0.705],
    [100.0, 0.701],
    [150.0, 0.699],
    [200.0, 0.698],
    [250.0, 0.699],
    [300.0, 0.702],
    [327.0, 0.703],
    [427.0, 0.703],
];

/// (ν m²/s, k W/(m·K), Pr) at `t_c`, linear between the table's points and held past its ends.
fn air(t_c: f64) -> (f64, f64, f64) {
    let t = js::max(AIR_NU_K[0][0], js::min(AIR_NU_K[AIR_NU_K.len() - 1][0], t_c));
    let mut nu_k = (AIR_NU_K[0][1], AIR_NU_K[0][2]);
    for w in AIR_NU_K.windows(2) {
        if t <= w[1][0] {
            let f = (t - w[0][0]) / (w[1][0] - w[0][0]);
            nu_k = (w[0][1] + f * (w[1][1] - w[0][1]), w[0][2] + f * (w[1][2] - w[0][2]));
            break;
        }
    }
    let tp = js::max(AIR_PR[0][0], js::min(AIR_PR[AIR_PR.len() - 1][0], t_c));
    let mut pr = AIR_PR[0][1];
    for w in AIR_PR.windows(2) {
        if tp <= w[1][0] {
            pr = w[0][1] + (tp - w[0][0]) / (w[1][0] - w[0][0]) * (w[1][1] - w[0][1]);
            break;
        }
    }
    (nu_k.0 * 1e-6, nu_k.1 * 1e-3, pr)
}

/// Grey iron's specific heat (J/(kg·K)) at `t_c`: 650 at 25 °C to 820 at 500 °C, held outside.
fn iron_cp(t_c: f64) -> f64 {
    let t = js::max(25.0, js::min(500.0, t_c));
    650.0 + (820.0 - 650.0) * (t - 25.0) / 475.0
}

/// One axle's iron disc as the heat model reads it, worked out once from its size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IronDisc {
    pub diameter_m: f64,
    pub ring_inner_m: f64,
    pub vented: bool,
    /// The duct's air against a lossless ram duct's (0 = no duct).
    pub duct: f64,
    pub mass_kg: f64,
    /// Faces (both) and outer rim (m²): convection to the face node and radiation.
    pub face_area_m2: f64,
    /// Vane channel walls (m²): convection from the core node. 0 for a solid disc.
    pub vane_area_m2: f64,
    pub vane_hydraulic_diameter_m: f64,
    pub vane_length_m: f64,
    /// Face-to-core conduction (W/K).
    pub g_surf_core_wk: f64,
}

impl IronDisc {
    #[must_use]
    pub fn new(s: &BrakeDiscSize) -> Self {
        let d = s.diameter_mm * 1e-3;
        let t = s.thickness_mm * 1e-3;
        let di = RING_INNER_RATIO * d;
        let ring = core::f64::consts::FRAC_PI_4 * (d * d - di * di);
        let derived_mass = if s.vented {
            REF_VENTED_MASS_KG * (d / REF_VENTED_DIAMETER_M) * (d / REF_VENTED_DIAMETER_M) * (t / REF_VENTED_THICKNESS_M)
        } else {
            IRON_DENSITY * ring * t
        };
        let mass_kg = derived_mass;
        let face_area_m2 = 2.0 * ring + core::f64::consts::PI * d * t;
        let vane_length_m = 0.5 * (d - di);
        let (vane_area_m2, vane_hydraulic_diameter_m) = if s.vented {
            let hc = t * (1.0 - 2.0 * CHEEK_SHARE);
            let w = core::f64::consts::PI * 0.5 * (d + di) / VANE_COUNT * (1.0 - VANE_FILL);
            (2.0 * ring * (1.0 - VANE_FILL) + 2.0 * VANE_COUNT * hc * vane_length_m, 4.0 * w * hc / (2.0 * (w + hc)))
        } else {
            (0.0, 0.0)
        };
        let dd = DEFAULT_FRONT.diameter_mm * 1e-3;
        let ring_default = core::f64::consts::FRAC_PI_4 * dd * dd * (1.0 - RING_INNER_RATIO * RING_INNER_RATIO);
        let g_surf_core_wk = G_SURF_CORE_DEFAULT * (ring / ring_default) * (DEFAULT_FRONT.thickness_mm * 1e-3 / t);
        Self {
            diameter_m: d,
            ring_inner_m: di,
            vented: s.vented,
            duct: js::max(0.0, s.duct.unwrap_or(1.0)),
            mass_kg,
            face_area_m2,
            vane_area_m2,
            vane_hydraulic_diameter_m,
            vane_length_m,
            g_surf_core_wk,
        }
    }

    /// Limpert's face coefficient (W/(m²·K)) for air at `v` m/s past the disc, film at `film_c`.
    #[must_use]
    pub fn face_h(&self, v: f64, film_c: f64) -> f64 {
        let (nu, k, _) = air(film_c);
        let re = js::max(0.0, v) * self.diameter_m / nu;
        let nu_d = if re < 2.4e5 { 0.70 * js::pow(re, 0.55) } else { 0.04 * js::pow(re, 0.8) };
        nu_d * k / self.diameter_m
    }

    /// The air's inlet speed into the vanes (m/s): the rotor's pumping at `omega` rad/s and the duct's
    /// `v_duct`, heads in series.
    #[must_use]
    pub fn vane_inlet_speed(&self, omega: f64, v_duct: f64) -> f64 {
        let rpm = omega.abs() * 60.0 / (2.0 * core::f64::consts::PI);
        let v_pump = PUMP_COEFF * rpm * det64::sqrt(self.diameter_m * self.diameter_m - self.ring_inner_m * self.ring_inner_m);
        det64::sqrt(v_pump * v_pump + v_duct * v_duct)
    }

    /// Limpert's vane coefficient (W/(m²·K)) at an inlet speed `v_in`, film at `film_c`.
    #[must_use]
    pub fn vane_h(&self, v_in: f64, film_c: f64) -> f64 {
        let (nu, k, pr) = air(film_c);
        let dh = self.vane_hydraulic_diameter_m;
        // The outlet's flow area is the inlet's × D/d, so its speed × d/D
        let v_mean = 0.5 * v_in * (1.0 + self.ring_inner_m / self.diameter_m);
        let re = js::max(0.0, v_mean) * dh / nu;
        let ratio = dh / self.vane_length_m;
        if re < 1e4 {
            1.86 * js::pow(re * pr, 1.0 / 3.0) * js::pow(ratio, 1.0 / 3.0) * k / dh
        } else {
            0.023 * (1.0 + js::pow(ratio, 0.67)) * js::pow(re, 0.8) * js::pow(pr, 0.33) * k / dh
        }
    }
}

/// Steps one corner's iron disc over `dt`: as `brake_physics::step_brake_disc_thermal` (wear, glazing, pad
/// friction), with this module's heat capacity and convection. `garage_duct` is the garage's duct setting for this
/// axle; the car's own duct is the disc's `duct`. V4's iron discs read no `ductShare` or `rearDuctShare` (V3's, set
/// against V3's disc model).
#[allow(clippy::too_many_arguments)]
pub fn step_iron_disc_v4(
    state: &mut BrakeDiscState,
    disc: &IronDisc,
    friction_torque_nm: f64,
    wheel_omega_rad_s: f64,
    air_speed_ms: f64,
    ambient_c: f64,
    dt: f64,
    garage_duct: f64,
    wetness: f64,
    pad_curve: Option<BrakePadMuCurve<'_>>,
) {
    let compound = BrakeCompoundKind::EnduranceSteel;
    let mass_share = js::max(0.65, state.disc_thickness_mm / js::max(1e-6, state.initial_thickness_mm));
    let c_total = disc.mass_kg * iron_cp(0.5 * (state.surface_temp_c + state.core_temp_c)) * mass_share;
    // V3's split of the disc's capacity between its faces and core
    let c_surface = c_total * (2100.0 / 5700.0);
    let c_core = c_total * (3600.0 / 5700.0);

    let brake_power_w = js::max(0.0, friction_torque_nm) * wheel_omega_rad_s.abs();
    let disc_power_w = DISC_HEAT_SHARE * brake_power_w;
    let v = air_speed_ms.abs();
    let wet_spray = 1.0 + 0.38 * js::min(1.0, js::max(0.0, wetness));
    let v_duct = disc.duct * js::max(0.0, garage_duct) * v;

    let film_surf = 0.5 * (state.surface_temp_c + ambient_c);
    let film_core = 0.5 * (state.core_temp_c + ambient_c);
    // A solid disc's duct blows on its faces; a vented one's feeds its vanes
    let v_face = if disc.vented { v } else { det64::sqrt(v * v + v_duct * v_duct) };
    let g_face = disc.face_h(v_face, film_surf) * disc.face_area_m2 * wet_spray;
    let g_vane = if disc.vented {
        disc.vane_h(disc.vane_inlet_speed(wheel_omega_rad_s, v_duct), film_core) * disc.vane_area_m2 * wet_spray
    } else {
        0.0
    };

    let t_surf_k = js::max(250.0, state.surface_temp_c + KELVIN);
    let t_amb_k = js::max(250.0, ambient_c + KELVIN);
    let q_rad_w = EMISSIVITY
        * STEFAN_BOLTZMANN
        * disc.face_area_m2
        * (t_surf_k * t_surf_k * t_surf_k * t_surf_k - t_amb_k * t_amb_k * t_amb_k * t_amb_k);

    let q_cond_w = disc.g_surf_core_wk * (state.surface_temp_c - state.core_temp_c);
    let q_conv_surf_w = g_face * (state.surface_temp_c - ambient_c);
    let q_conv_core_w = g_vane * (state.core_temp_c - ambient_c);

    let d_surf = ((0.62 * disc_power_w - q_cond_w - q_conv_surf_w - q_rad_w) / c_surface) * dt;
    let d_core = ((0.38 * disc_power_w + q_cond_w - q_conv_core_w) / c_core) * dt;

    state.surface_temp_c = js::max(ambient_c, js::min(1020.0, state.surface_temp_c + d_surf));
    state.core_temp_c = js::max(ambient_c, js::min(1020.0, state.core_temp_c + d_core));

    crate::brake_physics::disc_wear_and_glaze(state, compound, brake_power_w, dt);
    state.mu_factor = evaluate_brake_pad_mu_factor(state.surface_temp_c, compound, state.pad_glazing_factor, pad_curve);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_discs_from_their_size() {
        let f = IronDisc::new(&DEFAULT_FRONT);
        // 7.07 kg × (390/355)² × 36/32
        assert!((f.mass_kg - 9.599).abs() < 0.01, "{}", f.mass_kg);
        assert!((f.g_surf_core_wk - 220.0).abs() < 1e-9);
        let r = IronDisc::new(&DEFAULT_REAR);
        assert!((r.mass_kg - 7.07).abs() < 1e-9);
    }

    #[test]
    fn a_solid_disc_weighs_its_ring() {
        let s = IronDisc::new(&BrakeDiscSize { diameter_mm: 226.0, thickness_mm: 10.0, vented: false, duct: Some(0.0) });
        // 7200 × π/4 × (0.226² − 0.1356²) × 0.010
        assert!((s.mass_kg - 1.848).abs() < 0.01, "{}", s.mass_kg);
        assert_eq!(s.vane_area_m2, 0.0);
    }

    #[test]
    fn limpert_faces_at_two_speeds() {
        let f = IronDisc::new(&DEFAULT_FRONT);
        // 20 m/s at a 250 °C film: Re = 20 × 0.39 / 40.9e-6 ≈ 1.9e5 (laminar form); 50 m/s: ≈ 4.8e5 (turbulent)
        let (nu, k, _) = air(250.0);
        let re20 = 20.0 * 0.39 / nu;
        assert!(re20 < 2.4e5);
        let h20 = f.face_h(20.0, 250.0);
        assert!((h20 - 0.70 * js::pow(re20, 0.55) * k / 0.39).abs() < 1e-9);
        let re50 = 50.0 * 0.39 / nu;
        assert!((f.face_h(50.0, 250.0) - 0.04 * js::pow(re50, 0.8) * k / 0.39).abs() < 1e-9);
    }

    #[test]
    fn the_duct_and_the_pumping_add_as_heads() {
        let f = IronDisc::new(&DEFAULT_FRONT);
        let pump = f.vane_inlet_speed(150.0, 0.0);
        let both = f.vane_inlet_speed(150.0, 40.0);
        assert!((both * both - (pump * pump + 1600.0)).abs() < 1e-6);
    }

    #[test]
    fn the_air_table_between_and_past_its_points() {
        let close = |a: f64, b: f64| (a - b).abs() <= 1e-12 * b.abs().max(1.0);
        let (nu, k, pr) = air(25.0);
        assert!(close(nu, 15.52e-6) && close(k, 26.24e-3) && close(pr, 0.707), "{nu} {k} {pr}");
        assert!(close(air(75.0).0, 20.425e-6));
        assert!(close(air(2000.0).0, 172.7e-6));
        assert!(close(air(1000.0).2, 0.703));
    }
}
