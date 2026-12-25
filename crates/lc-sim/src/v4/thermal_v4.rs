//! The V4 corner's heat at 500 Hz: the tread's three surface and three bulk
//! nodes over one carcass, the cavity gas, the rim, the brake disc and its pad.
//!
//! ```text
//!   strip friction ─┬─► t_surf[0..3] ◄─► neighbours        ─► air (Nusselt ∝ Re^0.8), road
//!   hysteresis ─────┼─► t_bulk[0..3] ◄─► neighbours
//!                   └─► t_carcass ─────────────────────────► air, spray
//!                           │
//!                         t_gas ── ideal gas ─► gauge psi ─► belt stiffness
//!                           │
//!                         t_rim ◄── σ ε A (T_disc⁴ − T_rim⁴) + convection ── t_disc ◄─► t_pad
//! ```
//!
//! Node-to-node links are exchanged pairwise by backward Euler, so every link
//! is stable at any step and conserves `ΣC·T` exactly up to rounding; links to
//! a fixed reservoir (air, road, the disc) are backward Euler as well. The
//! heat sources (the brush strips' sliding power, rolling hysteresis, the pad's
//! share of the brake power, the disc's radiation) go in explicitly.
//!
//! On top of the temperatures the corner carries the compound's state:
//!
//! - curing `ξ` (Arrhenius in the bulk temperature, above an onset): a green
//!   tyre is a little under its grip, the plateau runs over `ξ ≈ 0.30–0.65`,
//!   and grip falls as `ξ → 1`;
//! - graining, carried here and grown by the vehicle by V3's (the TS) law: a core under its grip window grains as
//!   the tread slides, and the grain wears off as it works;
//! - blistering (bulk above its onset; irreversible, with a sharp grip cliff);
//! - the cavity's gas mass against its cold fill, leaking through a puncture as
//!   `dm/dt = −leak · sqrt(p_gauge / p_opt) · m`.
//!
//! The capacities and conductances are the V3 tyre's own (`TyreLayers`,
//! `RimGas`), split into true per-band shares, so the two models start from the
//! same calibration.

use lc_math::det64;

use crate::brake_physics::BrakeCompoundKind;
use crate::js;
use crate::tyre_pressure::{ATMOSPHERIC_PRESSURE_PSI, tyre_gauge_pressure_of_gas};
use crate::vehicle::helpers::{
    BAND_CARCASS_CONDUCTANCE, BAND_TREAD_CONDUCTANCE, ROAD_CONDUCTANCE, TyreRuntime, rolling_heat_loss, smoothstep,
};

/// Stefan–Boltzmann constant (W/m²K⁴).
pub const STEFAN_BOLTZMANN: f64 = 5.670_374_419e-8;
/// 0 °C in kelvin.
pub const KELVIN: f64 = 273.15;
/// Molar gas constant (J/mol K).
pub const GAS_CONSTANT_J_MOLK: f64 = 8.314_462_618;
/// The speed the V3 tread's linear air-cooling slope is quoted at; the V4's
/// Nusselt–Reynolds `v^0.8` law matches it here (m/s).
pub const AIR_COOLING_REF_MS: f64 = 30.0;
/// Reynolds exponent of a turbulent boundary layer's Nusselt number.
pub const NUSSELT_RE_EXPONENT: f64 = 0.8;

/// Arrhenius curing of the tread compound.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CureParams {
    /// Pre-exponential factor (1/s).
    pub pre_exp_per_s: f64,
    /// Activation energy (J/mol).
    pub activation_j_mol: f64,
    /// Bulk temperature where curing starts (°C), centre of a smooth onset.
    pub onset_c: f64,
    /// Half-width of the onset (K).
    pub onset_width_c: f64,
    /// Grip a green tyre (`ξ = 0`) lacks against the plateau.
    pub green_loss: f64,
    /// Grip a fully cured tyre (`ξ = 1`) has lost.
    pub aged_loss: f64,
    /// The plateau's span in `ξ`.
    pub plateau: [f64; 2],
}

impl Default for CureParams {
    /// Every compound's unless the car gives its own ([`crate::vehicle::VehiclePhysics::set_v4_cure`]). A racing
    /// compound: ≈ 10 min at a 100 °C bulk to `ξ ≈ 0.63`, 2.6 min at 120 °C, little below 80 °C [est].
    fn default() -> Self {
        Self {
            pre_exp_per_s: 2.7e8,
            activation_j_mol: 80_000.0,
            onset_c: 85.0,
            onset_width_c: 10.0,
            green_loss: 0.015,
            aged_loss: 0.05,
            plateau: [0.30, 0.65],
        }
    }
}

/// `dξ/dt` at bulk temperature `t_bulk_c`.
#[must_use]
pub fn cure_rate(xi: f64, t_bulk_c: f64, p: &CureParams) -> f64 {
    let gate = smoothstep(t_bulk_c, p.onset_c - p.onset_width_c, p.onset_c + p.onset_width_c);
    if gate <= 0.0 {
        return 0.0;
    }
    let t_k = js::max(200.0, t_bulk_c + KELVIN);
    gate * p.pre_exp_per_s * det64::exp(-p.activation_j_mol / (GAS_CONSTANT_J_MOLK * t_k)) * js::max(0.0, 1.0 - xi)
}

/// Grip multiplier of a tread cured to `xi`: `1 − green` new, 1 on the plateau, `1 − aged` fully cured.
#[must_use]
pub fn cure_grip(xi: f64, p: &CureParams) -> f64 {
    1.0 - p.green_loss * (1.0 - smoothstep(xi, 0.0, p.plateau[0])) - p.aged_loss * smoothstep(xi, p.plateau[1], 1.0)
}

/// Blistering of the tread (its graining is V3's law, run by the vehicle on these temperatures).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TreadConditionParams {
    /// Temperature of the hottest bulk band above which the tread blisters (°C).
    pub blister_onset_c: f64,
    /// Blister growth per kelvin over the onset (1/(K·s)).
    pub blister_rate: f64,
    /// Blister level over which the grip falls off its cliff.
    pub blister_cliff: [f64; 2],
    /// Grip lost over the cliff.
    pub blister_cliff_loss: f64,
}

/// Grip multiplier of a blistered tread: flat, then a sharp cliff.
#[must_use]
pub fn blister_cliff_grip(blister: f64, p: &TreadConditionParams) -> f64 {
    1.0 - p.blister_cliff_loss * smoothstep(blister, p.blister_cliff[0], p.blister_cliff[1])
}

/// What the hottest of the three bands may run over the single core temperature V3's blister threshold is set
/// for (K): half the 20 °C inside-to-outside spread a racing slick's maker allows on a hot tyre, the band at the
/// edge of a within-spec spread around a core at that threshold.
pub const BLISTER_BAND_SPREAD_K: f64 = 10.0;
/// The blister cliff's span in blister level.
pub const BLISTER_CLIFF: [f64; 2] = [0.35, 0.55];
/// Grip lost over the blister cliff.
pub const BLISTER_CLIFF_LOSS: f64 = 0.2;
/// Grip a fully grained tread loses.
pub const GRAIN_GRIP_LOSS: f64 = 0.06;

/// The V4 tread's condition grip: curing by the compound's `cure`, the blister cliff and graining (replacing the V3
/// tread's blister and grain factors).
#[must_use]
pub fn tread_condition_grip(xi_cure: f64, grain: f64, blister: f64, cure: &CureParams) -> f64 {
    let cliff = 1.0 - BLISTER_CLIFF_LOSS * smoothstep(blister, BLISTER_CLIFF[0], BLISTER_CLIFF[1]);
    cure_grip(xi_cure, cure) * cliff * (1.0 - GRAIN_GRIP_LOSS * js::min(1.0, js::max(0.0, grain)))
}

/// The brake pad's own node.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PadParams {
    /// Heat capacity of the pad and its backing plate (J/K).
    pub capacity_jk: f64,
    /// Share of the brake power that goes into the pad (the disc's balance keeps all of it).
    pub heat_share: f64,
    /// Pad-disc contact conductance (W/K): released, clamped.
    pub contact_wk: [f64; 2],
    /// Pad-to-caliper-and-air conductance (W/K) at rest, and per m/s of car speed.
    pub air_wk: [f64; 2],
}

impl PadParams {
    /// A carbon or a steel-brake pad [est].
    #[must_use]
    pub const fn for_compound(compound: BrakeCompoundKind) -> Self {
        match compound {
            BrakeCompoundKind::EnduranceSteel => Self { capacity_jk: 500.0, heat_share: 0.12, contact_wk: [0.5, 5.0], air_wk: [3.0, 0.15] },
            _ => Self { capacity_jk: 450.0, heat_share: 0.08, contact_wk: [0.5, 4.0], air_wk: [3.0, 0.15] },
        }
    }
}

/// One tyre's heat network, from its runtime data (capacities and conductances in true per-node units).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ThermalV4Params {
    /// Surface and bulk capacity of one band; the carcass's whole (J/K).
    pub c_surf: f64,
    pub c_bulk: f64,
    pub c_carcass: f64,
    /// Surface↔bulk and bulk↔carcass conductance of one band (W/K).
    pub g_surf_bulk: f64,
    pub g_bulk_carcass: f64,
    /// Between neighbouring bands, through the tread and through the bulk (W/K).
    pub g_band_surf: f64,
    pub g_band_bulk: f64,
    pub g_carcass_gas: f64,
    pub g_rim_gas: f64,
    pub c_gas: f64,
    pub c_rim: f64,
    pub disc_rim_emissivity: f64,
    pub disc_rim_area_m2: f64,
    /// Disc core to rim convection (W/K) at rest, per m/s of car speed.
    pub disc_rim_conv_wk: [f64; 2],
    pub rim_air_wk: [f64; 2],
    /// One band's air cooling: constant, the slope at [`AIR_COOLING_REF_MS`], and a quadratic term (W/K).
    pub surf_air: [f64; 3],
    pub carcass_air_wk: [f64; 2],
    /// Road contact conductance of the whole patch (W/K).
    pub road_wk: f64,
    /// Share of the sliding power that heats the tread (the rest heats the road).
    pub tread_heat_share: f64,
    pub fric_to_bulk: f64,
    pub roll_to_bulk: f64,
    /// Rolling hysteresis (W per N per m/s), the bulk's and the surface's.
    pub hysteresis: f64,
    pub surface_hysteresis: f64,
    pub roll_ref_c: f64,
    pub pressure_rolling_gain: f64,
    pub cold_psi: f64,
    pub cold_ref_c: f64,
    pub stretch_per_psi: f64,
    pub optimal_psi: f64,
    pub cure: CureParams,
    pub tread: TreadConditionParams,
    pub pad: PadParams,
}

impl ThermalV4Params {
    /// From an axle's tyre at `cold_psi`. The V3 tyre runs each band as the whole tread's capacity fed three times
    /// its share; here each band is a third of it fed its own share, the same heat per kelvin.
    #[must_use]
    pub fn from_runtime(rt: &TyreRuntime, cold_psi: f64, compound: BrakeCompoundKind) -> Self {
        let th = &rt.data.thermal_data;
        let size = rt.thermal_size;
        let l = rt.layers;
        let rg = rt.rim_gas;
        let sc = th.surface_cooling.as_slice();
        let quad = if sc.len() > 2 { sc[2] } else { 0.0 };
        let [peak_lo, peak_hi] = rt.peak_window_c;
        Self {
            c_surf: l.c_surf * size / 3.0,
            c_bulk: l.c_sub * size / 3.0,
            c_carcass: l.c_core * size,
            g_surf_bulk: l.g12 * size / 3.0,
            g_bulk_carcass: l.g23 * size / 3.0,
            g_band_surf: BAND_TREAD_CONDUCTANCE,
            g_band_bulk: BAND_CARCASS_CONDUCTANCE,
            g_carcass_gas: rg.carcass_to_gas_conductance_wk * size,
            g_rim_gas: rg.rim_to_gas_conductance_wk,
            c_gas: rg.gas_heat_capacity_jk,
            c_rim: rg.rim_heat_capacity_jk,
            disc_rim_emissivity: rg.disc_to_rim_emissivity,
            disc_rim_area_m2: rg.rim_brake_overlap_area_m2,
            disc_rim_conv_wk: rg.disc_to_rim_convection_wk,
            rim_air_wk: rg.rim_to_ambient_convection_wk,
            surf_air: [sc[0] * size / 3.0, sc[1] * AIR_COOLING_REF_MS * size / 3.0, quad * size / 3.0],
            carcass_air_wk: [th.core_cooling[0] * size, th.core_cooling[1] * size],
            road_wk: th.road_conductance.unwrap_or(ROAD_CONDUCTANCE) * size,
            tread_heat_share: th.slip_heat_share,
            fric_to_bulk: l.fric_to_sub,
            roll_to_bulk: l.roll_to_sub,
            hysteresis: th.hysteresis,
            surface_hysteresis: th.surface_hysteresis.unwrap_or(0.0),
            roll_ref_c: 0.5 * (peak_lo + peak_hi),
            pressure_rolling_gain: if th.pressure_heat.is_some() { rt.data.pressure_data.pressure_rolling_gain.unwrap_or(0.0) } else { 0.0 },
            cold_psi,
            cold_ref_c: rt.data.pressure_data.cold_ref_c,
            stretch_per_psi: rg.carcass_volume_stretch_per_psi,
            optimal_psi: rt.data.pressure_data.optimal_psi,
            cure: rt.v4_cure,
            tread: TreadConditionParams {
                blister_onset_c: rt.grain.blister_above + BLISTER_BAND_SPREAD_K,
                blister_rate: 0.0035,
                blister_cliff: BLISTER_CLIFF,
                blister_cliff_loss: BLISTER_CLIFF_LOSS,
            },
            pad: PadParams::for_compound(compound),
        }
    }
}

/// What the corner sees over one step.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ThermalV4Input {
    /// Each strip's sliding power (W), averaged over the step: right, centre, left as the tyre's bands run.
    pub strip_power_w: [f64; 3],
    /// Each band's share of the load.
    pub shares: [f64; 3],
    pub fz: f64,
    /// The tread's rolling speed over the road (m/s).
    pub wheel_speed_ms: f64,
    pub car_speed_ms: f64,
    pub ambient_c: f64,
    pub track_temp_c: f64,
    /// The wet compound's heat-generation scale (1 dry).
    pub heat_scale: f64,
    /// Water's extra cooling (W/K): of the road contact, of the carcass, of the rim.
    pub road_extra_wk: f64,
    pub carcass_extra_wk: f64,
    pub rim_extra_wk: f64,
    /// The disc's surface and core after this step's disc update (°C), and the brake's power (W).
    pub disc_surface_c: f64,
    pub disc_core_c: f64,
    pub brake_power_w: f64,
}

/// One corner's V4 heat and compound state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ThermalV4Corner {
    pub t_surf: [f64; 3],
    pub t_bulk: [f64; 3],
    pub t_carcass: f64,
    pub t_gas: f64,
    pub t_rim: f64,
    pub t_disc: f64,
    pub t_pad: f64,
    /// Compound curing, 0 new … 1 fully cured.
    pub xi_cure: f64,
    pub grain: f64,
    pub blister: f64,
    /// The cavity's gas mass against its cold fill.
    pub gas_mass_ratio: f64,
    /// A puncture's leak coefficient (1/s); 0 sealed.
    pub leak_per_s: f64,
    pub pressure_psi: f64,
    /// The pad-disc interface temperature (°C): telemetry. The pad's friction follows the disc's surface, as in V3.
    pub pad_interface_c: f64,
    /// How much hotter the tread runs under the patch of a wheel that hardly turns (K, [`held_patch_heat`]).
    pub held_patch_k: f64,
}

impl ThermalV4Corner {
    /// A sealed, uncured tyre with every node at `tyre_c` and the brake at `disc_c`.
    #[must_use]
    pub const fn at(tyre_c: f64, disc_c: f64, cold_psi: f64) -> Self {
        Self {
            t_surf: [tyre_c; 3],
            t_bulk: [tyre_c; 3],
            t_carcass: tyre_c,
            t_gas: tyre_c,
            t_rim: tyre_c,
            t_disc: disc_c,
            t_pad: disc_c,
            xi_cure: 0.0,
            grain: 0.0,
            blister: 0.0,
            gas_mass_ratio: 1.0,
            leak_per_s: 0.0,
            pressure_psi: cold_psi,
            pad_interface_c: disc_c,
            held_patch_k: 0.0,
        }
    }

    /// Opens a leak of `leak_per_s` (a slow puncture ≈ 0.02, a blow-out ≈ 2).
    pub fn puncture(&mut self, leak_per_s: f64) {
        if leak_per_s.is_finite() && leak_per_s > 0.0 {
            self.leak_per_s = js::max(self.leak_per_s, leak_per_s);
        }
    }

    /// Total heat in the tyre's nodes against 0 °C (J): `Σ C·T`.
    #[must_use]
    pub fn tyre_heat_j(&self, p: &ThermalV4Params) -> f64 {
        let mut h = p.c_carcass * self.t_carcass + p.c_gas * self.t_gas + p.c_rim * self.t_rim;
        for b in 0..3 {
            h += p.c_surf * self.t_surf[b] + p.c_bulk * self.t_bulk[b];
        }
        h
    }

    /// The cavity's gas mass at which the gauge reads zero at the gas's temperature: a fully deflated tyre.
    #[must_use]
    pub fn deflated_gas_ratio(&self, p: &ThermalV4Params) -> f64 {
        let full = tyre_gauge_pressure_of_gas(p.cold_psi, p.cold_ref_c, self.t_gas, p.stretch_per_psi) + ATMOSPHERIC_PRESSURE_PSI;
        ATMOSPHERIC_PRESSURE_PSI / js::max(1.0, full)
    }
}

/// What asphalt and tread rubber take up as they are heated, √(k ρ c) (W·√s/(m²·K)): 1.2 W/(m·K), 2 350 kg/m³ and
/// 900 J/(kg·K); 0.26, 1 150 and 1 900.
const ASPHALT_EFFUSIVITY: f64 = 1_590.0;
const TREAD_EFFUSIVITY: f64 = 750.0;
/// The share of the road's surface the tread stands on, its stones' tops [est]. With it a locked wheel keeps what was
/// measured of its peak from 32 to 100 km/h: R. F. Lambourn and A. Wesley, TRL report PPR496 (2010), a racing
/// motorcycle tyre 0.63-0.72 falling to 0.54-0.56 on dry roads, a car tyre 0.74-0.82 to 0.58-0.65 dry and 0.64-0.67 to
/// 0.49-0.52 wet.
const ROAD_TOUCHED: f64 = 0.5;
/// How the heat of a passing tread falls short of a standing one's, `1 / (1 + PASSING √(rim speed / sliding speed))`:
/// Carslaw and Jaeger's body heated through a conductance (the road's, `3/4 √(π v / l) √(k ρ c)`), averaged over its
/// time in the patch.
const PASSING: f64 = 0.90 * TREAD_EFFUSIVITY / (ASPHALT_EFFUSIVITY * ROAD_TOUCHED);
/// That share at the slip ratio the sliding law's figures were measured at, 0.29 (a rim 2.5 times as fast).
const PASSING_MEASURED: f64 = 1.0 / (1.0 + 1.57 * PASSING);
/// The patch reaches its heat in some tens of milliseconds (s).
const HELD_PATCH_TAU_S: f64 = 0.02;

/// How much hotter the tread runs under a patch that slides without turning than the sliding law has it (K).
///
/// Where a wheel turns, each stretch of tread is in the patch for a few milliseconds and has the rest of the turn to
/// cool. A locked wheel's stays there and gets as hot as the road can be rubbed: J. C. Jaeger's band source (1942),
/// `4/3 q √(l / (π v)) / √(k ρ c)` on average, `q` the heat per area and `l` the patch's length. `power_w` is the
/// patch's sliding power, `slide_ms` and `rim_ms` its sliding speed and the rim's, `fz` its load on `psi` of air and
/// `width_m` of tread.
#[must_use]
pub fn held_patch_heat(power_w: f64, slide_ms: f64, rim_ms: f64, fz: f64, psi: f64, width_m: f64) -> f64 {
    if !(power_w > 0.0 && slide_ms > 0.5 && fz > 100.0) {
        return 0.0;
    }
    let more = 1.0 / (1.0 + PASSING * det64::sqrt(rim_ms.abs() / slide_ms)) - PASSING_MEASURED;
    if more <= 0.0 {
        return 0.0;
    }
    // The patch carries its load on the tyre's air
    let pressure = 6_894.757 * js::max(5.0, psi);
    let length = fz / (pressure * width_m);
    let flux = power_w * pressure / fz;
    more * (4.0 / 3.0) * flux * det64::sqrt(length / (core::f64::consts::PI * slide_ms)) / (ASPHALT_EFFUSIVITY * ROAD_TOUCHED)
}

impl ThermalV4Corner {
    /// Brings the held patch towards `to` ([`held_patch_heat`]) over `dt`.
    pub fn step_held_patch(&mut self, to: f64, dt: f64) {
        let next = self.held_patch_k + (to - self.held_patch_k) * dt / (dt + HELD_PATCH_TAU_S);
        // Rolling again it is gone, not a trace of it
        self.held_patch_k = if next > 1e-6 { js::min(next, 400.0) } else { 0.0 };
    }
}

/// Heat `q` (W) from `a` to `b` over `dt`, backward Euler on the pair: no overshoot, `C_a ΔT_a + C_b ΔT_b = 0`.
#[inline]
fn exchange(ta: &mut f64, ca: f64, tb: &mut f64, cb: f64, g: f64, dt: f64) -> f64 {
    if g <= 0.0 {
        return 0.0;
    }
    let q = g * (*ta - *tb) / (1.0 + g * dt * (1.0 / ca + 1.0 / cb));
    *ta -= q * dt / ca;
    *tb += q * dt / cb;
    q
}

/// Heat `q` (W) from `t` into a reservoir at `t_res` over `dt`, backward Euler.
#[inline]
fn to_reservoir(t: &mut f64, c: f64, t_res: f64, g: f64, dt: f64) -> f64 {
    if g <= 0.0 {
        return 0.0;
    }
    let next = (c / dt * *t + g * t_res) / (c / dt + g);
    let q = (*t - next) * c / dt;
    *t = next;
    q
}

/// One band's air-cooling conductance at `v`: the V3 slope at the reference speed, scaled by `Re^0.8`.
#[must_use]
pub fn band_air_conductance(p: &ThermalV4Params, v: f64) -> f64 {
    let ratio = js::min(1e3, js::max(1e-3, v.abs() / AIR_COOLING_REF_MS));
    p.surf_air[0] + p.surf_air[1] * det64::powf(ratio, NUSSELT_RE_EXPONENT) + p.surf_air[2] * v * v
}

/// Advances `c` by `dt` under `inp`. Returns the gauge pressure (psi).
#[allow(clippy::too_many_lines)]
pub fn step_thermal_v4(c: &mut ThermalV4Corner, p: &ThermalV4Params, inp: &ThermalV4Input, dt: f64) -> f64 {
    if dt.is_nan() || dt <= 0.0 || !dt.is_finite() {
        return c.pressure_psi;
    }
    let v = inp.wheel_speed_ms.abs();
    let fz = js::max(0.0, inp.fz);
    let heat = inp.heat_scale;
    let sh = inp.shares;

    // ---- heat in: sliding friction per strip, rolling hysteresis per band
    let roll_factor = if p.pressure_rolling_gain != 0.0 {
        js::max(0.0, 1.0 + p.pressure_rolling_gain * (p.optimal_psi / js::max(1.0, c.pressure_psi) - 1.0))
    } else {
        1.0
    };
    let hyst = p.hysteresis * fz * v * heat * roll_factor;
    let surf_hyst = p.surface_hysteresis * fz * v * heat * roll_factor;
    let mut carcass_in = 0.0;
    for b in 0..3 {
        let q_f = p.tread_heat_share * js::max(0.0, inp.strip_power_w[b]) * heat;
        let t_loss = p.roll_to_bulk * c.t_bulk[b] + (1.0 - p.roll_to_bulk) * c.t_carcass;
        let roll_b = hyst * sh[b] * rolling_heat_loss(t_loss, p.roll_ref_c);
        c.t_surf[b] += ((1.0 - p.fric_to_bulk) * q_f + surf_hyst * sh[b]) * dt / p.c_surf;
        c.t_bulk[b] += (p.fric_to_bulk * q_f + p.roll_to_bulk * roll_b) * dt / p.c_bulk;
        carcass_in += (1.0 - p.roll_to_bulk) * roll_b;
    }
    c.t_carcass += carcass_in * dt / p.c_carcass;

    // ---- conduction inside the tyre
    for b in 0..3 {
        let (ts, tb) = (&mut c.t_surf[b], &mut c.t_bulk[b]);
        exchange(ts, p.c_surf, tb, p.c_bulk, p.g_surf_bulk, dt);
    }
    for b in 0..3 {
        exchange(&mut c.t_bulk[b], p.c_bulk, &mut c.t_carcass, p.c_carcass, p.g_bulk_carcass, dt);
    }
    for (bands, cap, g) in [(&mut c.t_surf, p.c_surf, p.g_band_surf), (&mut c.t_bulk, p.c_bulk, p.g_band_bulk)] {
        let [mut a0, mut a1, mut a2] = *bands;
        exchange(&mut a0, cap, &mut a1, cap, g, dt);
        exchange(&mut a1, cap, &mut a2, cap, g, dt);
        *bands = [a0, a1, a2];
    }
    exchange(&mut c.t_carcass, p.c_carcass, &mut c.t_gas, p.c_gas, p.g_carcass_gas, dt);
    exchange(&mut c.t_gas, p.c_gas, &mut c.t_rim, p.c_rim, p.g_rim_gas, dt);

    // ---- out to the air, the road and the water
    let g_air = band_air_conductance(p, v);
    for b in 0..3 {
        to_reservoir(&mut c.t_surf[b], p.c_surf, inp.ambient_c, g_air, dt);
        if fz > 0.0 {
            to_reservoir(&mut c.t_surf[b], p.c_surf, inp.track_temp_c, (p.road_wk + inp.road_extra_wk) * sh[b], dt);
        }
    }
    let g_carcass_air = p.carcass_air_wk[0] + p.carcass_air_wk[1] * v + inp.carcass_extra_wk;
    to_reservoir(&mut c.t_carcass, p.c_carcass, inp.ambient_c, g_carcass_air, dt);

    // ---- the brake: the disc radiates and convects into the rim; the pad takes its share and touches the disc
    c.t_disc = inp.disc_surface_c;
    let t_disc_k = inp.disc_surface_c + KELVIN;
    let t_rim_k = c.t_rim + KELVIN;
    let q_rad = STEFAN_BOLTZMANN
        * p.disc_rim_emissivity
        * p.disc_rim_area_m2
        * (t_disc_k * t_disc_k * t_disc_k * t_disc_k - t_rim_k * t_rim_k * t_rim_k * t_rim_k);
    c.t_rim += q_rad * dt / p.c_rim;
    let speed = inp.car_speed_ms.abs();
    to_reservoir(&mut c.t_rim, p.c_rim, inp.disc_core_c, p.disc_rim_conv_wk[0] + p.disc_rim_conv_wk[1] * speed, dt);
    to_reservoir(&mut c.t_rim, p.c_rim, inp.ambient_c, p.rim_air_wk[0] + p.rim_air_wk[1] * speed + inp.rim_extra_wk, dt);
    let brake_w = js::max(0.0, inp.brake_power_w);
    c.t_pad += p.pad.heat_share * brake_w * dt / p.pad.capacity_jk;
    let g_contact = if brake_w > 1.0 { p.pad.contact_wk[1] } else { p.pad.contact_wk[0] };
    to_reservoir(&mut c.t_pad, p.pad.capacity_jk, inp.disc_surface_c, g_contact, dt);
    to_reservoir(&mut c.t_pad, p.pad.capacity_jk, inp.ambient_c, p.pad.air_wk[0] + p.pad.air_wk[1] * speed, dt);
    c.pad_interface_c = 0.5 * (c.t_disc + c.t_pad);

    // ---- the gas: ideal gas at the cavity's mass, leaking through any puncture
    let full_psi = tyre_gauge_pressure_of_gas(p.cold_psi, p.cold_ref_c, c.t_gas, p.stretch_per_psi);
    let mut psi = (full_psi + ATMOSPHERIC_PRESSURE_PSI) * c.gas_mass_ratio - ATMOSPHERIC_PRESSURE_PSI;
    if c.leak_per_s > 0.0 {
        let drive = det64::sqrt(js::max(0.0, psi) / js::max(1.0, p.optimal_psi));
        c.gas_mass_ratio = js::min(1.0, js::max(0.0, c.gas_mass_ratio / (1.0 + c.leak_per_s * drive * dt)));
        psi = (full_psi + ATMOSPHERIC_PRESSURE_PSI) * c.gas_mass_ratio - ATMOSPHERIC_PRESSURE_PSI;
    }
    c.pressure_psi = js::max(0.0, psi);

    // ---- the compound: curing and blistering (graining is the vehicle's, by V3's law)
    let mut bulk_mean = 0.0;
    let mut bulk_max = c.t_bulk[0];
    for b in 0..3 {
        bulk_mean += sh[b] * c.t_bulk[b];
        bulk_max = js::max(bulk_max, c.t_bulk[b]);
    }
    let xi_rate = cure_rate(c.xi_cure, bulk_mean, &p.cure);
    // Exact for the linear-in-(1 − ξ) rate held over the step
    if xi_rate > 0.0 {
        let k = xi_rate / js::max(1e-12, 1.0 - c.xi_cure);
        c.xi_cure = 1.0 - (1.0 - c.xi_cure) * det64::exp(-k * dt);
    }
    let tr = &p.tread;
    if bulk_max > tr.blister_onset_c {
        c.blister = js::min(1.0, c.blister + tr.blister_rate * (bulk_max - tr.blister_onset_c) * dt);
    }
    c.pressure_psi
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> ThermalV4Params {
        ThermalV4Params {
            c_surf: 900.0,
            c_bulk: 1800.0,
            c_carcass: 9000.0,
            g_surf_bulk: 30.0,
            g_bulk_carcass: 12.0,
            g_band_surf: BAND_TREAD_CONDUCTANCE,
            g_band_bulk: BAND_CARCASS_CONDUCTANCE,
            g_carcass_gas: 22.0,
            g_rim_gas: 16.5,
            c_gas: 52.0,
            c_rim: 4600.0,
            disc_rim_emissivity: 0.58,
            disc_rim_area_m2: 0.07,
            disc_rim_conv_wk: [2.8, 0.08],
            rim_air_wk: [6.5, 0.52],
            surf_air: [2.0, 8.0, 0.0],
            carcass_air_wk: [4.0, 0.3],
            road_wk: 30.0,
            tread_heat_share: 0.6,
            fric_to_bulk: 0.22,
            roll_to_bulk: 0.6,
            hysteresis: 0.002,
            surface_hysteresis: 0.0,
            roll_ref_c: 95.0,
            pressure_rolling_gain: 0.0,
            cold_psi: 20.0,
            cold_ref_c: 20.0,
            stretch_per_psi: 0.0018,
            optimal_psi: 26.0,
            cure: CureParams::default(),
            tread: TreadConditionParams {
                blister_onset_c: 125.0,
                blister_rate: 0.0035,
                blister_cliff: [0.35, 0.55],
                blister_cliff_loss: 0.2,
            },
            pad: PadParams::for_compound(BrakeCompoundKind::CarbonCeramic),
        }
    }

    #[test]
    fn internal_conduction_conserves_heat() {
        let p = ThermalV4Params {
            surf_air: [0.0; 3],
            carcass_air_wk: [0.0; 2],
            road_wk: 0.0,
            disc_rim_emissivity: 0.0,
            disc_rim_conv_wk: [0.0; 2],
            rim_air_wk: [0.0; 2],
            ..params()
        };
        let mut c = ThermalV4Corner::at(40.0, 40.0, 20.0);
        c.t_surf = [130.0, 90.0, 60.0];
        c.t_gas = 20.0;
        let inp = ThermalV4Input { shares: [1.0 / 3.0; 3], ambient_c: 20.0, track_temp_c: 30.0, heat_scale: 1.0, disc_surface_c: 40.0, disc_core_c: 40.0, ..Default::default() };
        let h0 = c.tyre_heat_j(&p);
        for _ in 0..400_000 {
            let _ = step_thermal_v4(&mut c, &p, &inp, 0.008);
        }
        let h1 = c.tyre_heat_j(&p);
        assert!(((h1 - h0) / h0).abs() < 1e-11, "{h0} {h1}");
        assert!((c.t_surf[0] - c.t_gas).abs() < 1.0, "{c:?}");
    }

    #[test]
    fn a_locked_wheels_patch_runs_hotter_than_a_turning_ones() {
        // A GT3 front, 5 kN on 26 psi, sliding at `v` with its rim at `rim` and `mu`
        let heat = |mu: f64, v: f64, rim: f64| held_patch_heat(mu * 5000.0 * v, v, rim, 5000.0, 26.0, 0.30);
        // Nothing at the slip the sliding law was measured at or under it, nor at a crawl
        assert_eq!((heat(1.2, 8.0, 25.0), heat(1.2, 0.3, 0.0)), (0.0, 0.0));
        // Then the more the slower the wheel turns and the faster it slides
        let (half, locked) = (heat(1.2, 25.0, 25.0), heat(1.2, 25.0, 0.0));
        assert!(half > 0.0 && locked > 3.0 * half && locked > heat(1.2, 9.0, 0.0), "{half} {locked}");
        // It comes and goes within a tenth of a second or two
        let mut c = ThermalV4Corner::at(90.0, 200.0, 26.0);
        (0..50).for_each(|_| c.step_held_patch(100.0, 0.002));
        assert!(c.held_patch_k > 98.0);
        (0..100).for_each(|_| c.step_held_patch(0.0, 0.002));
        assert!(c.held_patch_k < 0.01);
        (0..200).for_each(|_| c.step_held_patch(0.0, 0.002));
        assert_eq!(c.held_patch_k, 0.0);
    }

    #[test]
    fn a_locked_slick_keeps_what_was_measured() {
        // The share of its peak (μ 1.6) a warm GT3 front keeps locked at `kmh`: the sliding law's by the patch's heat
        let share = |kmh: f64| {
            let v = kmh / 3.6;
            let slid = crate::v4::slide_v4::SLICK.share(v, 1e3);
            let mut s = slid;
            for _ in 0..50 {
                let held = held_patch_heat(1.6 * s * 5000.0 * v, v, 0.0, 5000.0, 26.0, 0.30);
                s = slid * crate::tyre_flash_thermal::evaluate_dry_overheat_grip(&[92.0; 3], &[held; 3], &[88.0; 3], &[1.0 / 3.0; 3], 100.0, 0.95);
            }
            s
        };
        let got = [share(32.0), share(64.0), share(100.0)];
        for (x, [lo, hi]) in got.into_iter().zip([[0.63, 0.72], [0.56, 0.68], [0.53, 0.60]]) {
            assert!(x >= lo && x <= hi, "{got:?}");
        }
    }

    #[test]
    fn curing_is_arrhenius_with_an_onset() {
        let p = CureParams::default();
        assert_eq!(cure_rate(0.0, 60.0, &p), 0.0);
        let r100 = cure_rate(0.0, 100.0, &p);
        let r120 = cure_rate(0.0, 120.0, &p);
        let ea_r = p.activation_j_mol / GAS_CONSTANT_J_MOLK;
        let expect = det64::exp(ea_r * (1.0 / (100.0 + KELVIN) - 1.0 / (120.0 + KELVIN)));
        assert!((r120 / r100 / expect - 1.0).abs() < 1e-12);
        assert!(cure_grip(0.0, &p) < 1.0 && cure_grip(0.5, &p) == 1.0 && cure_grip(1.0, &p) < 0.96);
    }

    #[test]
    fn a_puncture_settles_at_zero_gauge() {
        let p = params();
        let mut c = ThermalV4Corner::at(20.0, 20.0, 20.0);
        c.puncture(2.0);
        let inp = ThermalV4Input { shares: [1.0 / 3.0; 3], ambient_c: 20.0, track_temp_c: 20.0, heat_scale: 1.0, disc_surface_c: 20.0, disc_core_c: 20.0, ..Default::default() };
        for _ in 0..5000 {
            let _ = step_thermal_v4(&mut c, &p, &inp, 0.002);
        }
        assert!(c.pressure_psi < 1.0, "{c:?}");
        assert!((c.gas_mass_ratio - c.deflated_gas_ratio(&p)).abs() < 0.03, "{c:?}");
    }
}
