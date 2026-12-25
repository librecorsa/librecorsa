//! Two-layer asphalt temperature for the V4 road: a thin skin (the top few
//! millimetres the tyre touches) over a thick subsurface, per lap sector.
//!
//! Each layer is one thermal node with a heat capacity per square metre. The
//! skin exchanges heat with the sky, the air, standing water and the tyres; the
//! subsurface links the skin to the deep ground:
//!
//! ```text
//!  solar (1 − albedo)·S ──┐   long-wave εσ(T_sky⁴ − T⁴)   convection h(T_air − T)
//!  tyre friction q_f ─────┤   evaporation −q_e (wet only)
//!                        [skin]  C_skin = ρ c_p d_skin
//!                          │ G_skin_sub
//!                        [sub]   C_sub = ρ c_p d_sub
//!                          │ G_deep
//!                        deep ground (held at its own temperature)
//! ```
//!
//! The radiation and evaporation terms are linearised about the skin's current
//! temperature and the pair is advanced by backward Euler as one 2 × 2 linear
//! solve, so any step length is stable (a 50 ms world tick or a 60 s skip both
//! work). With the boundary terms switched off the solve conserves `ΣC·T`
//! exactly up to rounding.
//!
//! Everything is a fixed array: no allocation, `no_std`, transcendentals from
//! `lc_math::det64`.

use crate::num::{clamp, max};
use lc_math::det64::{exp, powf};

/// Stefan–Boltzmann constant (W/m²K⁴).
pub const STEFAN_BOLTZMANN: f64 = 5.670_374_419e-8;
/// 0 °C in kelvin.
pub const KELVIN: f64 = 273.15;

/// Material and boundary constants of the road (per square metre of surface).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AsphaltParams {
    /// Skin thickness (m), the layer the tyre heats and the sun soaks first.
    pub skin_depth_m: f64,
    /// Subsurface thickness (m).
    pub sub_depth_m: f64,
    /// Asphalt density (kg/m³).
    pub density_kg_m3: f64,
    /// Asphalt specific heat (J/kgK).
    pub specific_heat_j_kgk: f64,
    /// Asphalt conductivity (W/mK).
    pub conductivity_w_mk: f64,
    /// Long-wave emissivity of the surface.
    pub emissivity: f64,
    /// Short-wave reflectance (fresh black asphalt ≈ 0.05, worn grey ≈ 0.15).
    pub albedo: f64,
    /// Still-air convection (W/m²K).
    pub convection_base_w_m2k: f64,
    /// Added convection per m/s of wind (W/m²K per m/s).
    pub convection_wind_w_m2k_per_ms: f64,
    /// Conductance from the subsurface to the deep ground (W/m²K).
    pub deep_conductance_w_m2k: f64,
    /// Width of the heated strip along the line (m): the tyres' friction heat in a
    /// sector spreads over its length times this.
    pub friction_strip_width_m: f64,
    /// Share of the tyres' sliding power that goes into the road (the rest stays in the tread).
    pub friction_road_share: f64,
}

impl Default for AsphaltParams {
    fn default() -> Self {
        // Road share from the thermal effusivities sqrt(k ρ c): asphalt ≈ 1 590, tread ≈ 720
        let road_eff = 1590.0;
        let tread_eff = 720.0;
        Self {
            skin_depth_m: 0.005,
            sub_depth_m: 0.15,
            density_kg_m3: 2300.0,
            specific_heat_j_kgk: 920.0,
            conductivity_w_mk: 1.2,
            emissivity: 0.93,
            albedo: 0.08,
            convection_base_w_m2k: 5.7,
            convection_wind_w_m2k_per_ms: 3.8,
            deep_conductance_w_m2k: 3.0,
            friction_strip_width_m: 2.0,
            friction_road_share: road_eff / (road_eff + tread_eff),
        }
    }
}

impl AsphaltParams {
    /// Skin heat capacity (J/m²K).
    #[must_use]
    pub fn skin_capacity(&self) -> f64 {
        self.density_kg_m3 * self.specific_heat_j_kgk * self.skin_depth_m
    }

    /// Subsurface heat capacity (J/m²K).
    #[must_use]
    pub fn sub_capacity(&self) -> f64 {
        self.density_kg_m3 * self.specific_heat_j_kgk * self.sub_depth_m
    }

    /// Skin-to-subsurface conductance (W/m²K), centre to centre.
    #[must_use]
    pub fn skin_sub_conductance(&self) -> f64 {
        self.conductivity_w_mk / (0.5 * (self.skin_depth_m + self.sub_depth_m))
    }
}

/// The weather over the road. Uniform along the lap.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AsphaltEnv {
    pub air_temp_c: f64,
    /// Global horizontal irradiance (W/m²): 0 at night, ~1 000 at a clear noon.
    pub solar_w_m2: f64,
    /// Cloud cover 0..1: blends the sky's radiant temperature from clear toward the air's.
    pub cloud_cover: f64,
    pub wind_ms: f64,
    /// Relative humidity 0..1 of the air.
    pub relative_humidity: f64,
    /// Standing water on the road (mm); a film of 0.1 mm or more wets the whole skin.
    pub water_mm: f64,
    /// Deep ground temperature (°C), the subsurface's floor.
    pub deep_temp_c: f64,
}

impl AsphaltEnv {
    /// A still, dry, overcast day at `air_temp_c` with the ground at the same temperature.
    #[must_use]
    pub const fn neutral(air_temp_c: f64) -> Self {
        Self { air_temp_c, solar_w_m2: 0.0, cloud_cover: 1.0, wind_ms: 0.0, relative_humidity: 0.6, water_mm: 0.0, deep_temp_c: air_temp_c }
    }
}

/// One cell's two node temperatures (°C).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AsphaltCell {
    pub skin_c: f64,
    pub sub_c: f64,
}

/// The heat flows into the skin over the last step (W/m², positive warms it).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AsphaltFluxes {
    pub solar: f64,
    pub sky: f64,
    pub convection: f64,
    pub evaporation: f64,
    pub friction: f64,
    pub to_sub: f64,
}

/// Saturation vapour pressure over water (kPa), Tetens.
#[must_use]
pub fn saturation_vapour_kpa(t_c: f64) -> f64 {
    let t = clamp(t_c, -40.0, 90.0);
    0.6108 * exp(17.27 * t / (t + 237.3))
}

/// The sky's radiant temperature (K): Swinbank's clear sky, blended toward the air under cloud.
#[must_use]
pub fn sky_temp_k(air_temp_c: f64, cloud_cover: f64) -> f64 {
    let t_air_k = max(200.0, air_temp_c + KELVIN);
    let clear = 0.0552 * powf(t_air_k, 1.5);
    let c = clamp(cloud_cover, 0.0, 1.0);
    clear + (t_air_k - clear) * c
}

/// Evaporative cooling coefficient (W/m² per kPa of vapour deficit) from the
/// Lewis relation: `h · 0.622 L_v / (c_p P) ≈ 16.5 h` K/kPa.
const LEWIS_K_PER_KPA: f64 = 16.5;
/// Water depth that wets the whole skin (mm).
const FULL_WET_FILM_MM: f64 = 0.1;

/// The part of a step that depends on the road's material, the weather and `dt` alone: the same for
/// every cell, so a grid works it out once per step.
struct StepTerms {
    h_conv: f64,
    /// The sky's radiant temperature to the fourth power (K⁴).
    t_sky_k4: f64,
    eps_sigma: f64,
    /// Evaporation coefficient (W/m² per kPa): 0 on a dry road.
    k_e: f64,
    /// Vapour pressure of the air (kPa).
    e_air: f64,
    q_solar: f64,
    /// `h_conv · T_air` (W/m²).
    q_air: f64,
    air_temp_c: f64,
    g_sb: f64,
    /// `C_s / dt` and `C_b / dt` (W/m²K).
    c_s_dt: f64,
    c_b_dt: f64,
    a22: f64,
    /// `G_d · T_deep` (W/m²).
    q_deep: f64,
}

impl StepTerms {
    fn new(p: &AsphaltParams, env: &AsphaltEnv, dt: f64) -> Self {
        let g_sb = p.skin_sub_conductance();
        let h_conv = p.convection_base_w_m2k + p.convection_wind_w_m2k_per_ms * max(0.0, env.wind_ms);
        let t_sky_k = sky_temp_k(env.air_temp_c, env.cloud_cover);
        // Evaporation: the wet share of the skin loses latent heat to the vapour deficit; dry skin none
        let wet = clamp(max(0.0, env.water_mm) / FULL_WET_FILM_MM, 0.0, 1.0);
        let rh = clamp(env.relative_humidity, 0.0, 1.0);
        let g_d = max(0.0, p.deep_conductance_w_m2k);
        let c_b_dt = p.sub_capacity() / dt;
        Self {
            h_conv,
            t_sky_k4: t_sky_k * t_sky_k * t_sky_k * t_sky_k,
            eps_sigma: p.emissivity * STEFAN_BOLTZMANN,
            k_e: wet * LEWIS_K_PER_KPA * h_conv,
            e_air: rh * saturation_vapour_kpa(env.air_temp_c),
            q_solar: (1.0 - clamp(p.albedo, 0.0, 1.0)) * max(0.0, env.solar_w_m2),
            q_air: h_conv * env.air_temp_c,
            air_temp_c: env.air_temp_c,
            g_sb,
            c_s_dt: p.skin_capacity() / dt,
            c_b_dt,
            a22: c_b_dt + g_sb + g_d,
            q_deep: g_d * env.deep_temp_c,
        }
    }

    /// Advances one cell. The order of every sum and product is part of the pinned digests.
    #[inline]
    fn advance(&self, cell: &mut AsphaltCell, friction_w_m2: f64) -> AsphaltFluxes {
        let t_s = cell.skin_c;
        let t_b = cell.sub_c;
        let t_s_k = max(150.0, t_s + KELVIN);
        let q_sky = self.eps_sigma * (self.t_sky_k4 - t_s_k * t_s_k * t_s_k * t_s_k);
        let h_rad = 4.0 * self.eps_sigma * t_s_k * t_s_k * t_s_k;

        let (q_evap, h_evap) = if self.k_e == 0.0 && self.e_air.is_finite() {
            // A dry road: a zero coefficient times a finite deficit is that zero, whatever the skin's temperature
            (-self.k_e, self.k_e)
        } else {
            let e_s = saturation_vapour_kpa(t_s);
            let deficit = e_s - self.e_air;
            // d(e_s)/dT from Tetens, for the linearisation (only while evaporating)
            let tc = clamp(t_s, -40.0, 90.0);
            let de_dt = if deficit > 0.0 { e_s * 17.27 * 237.3 / ((tc + 237.3) * (tc + 237.3)) } else { 0.0 };
            (-self.k_e * max(0.0, deficit), self.k_e * de_dt)
        };

        let q_fric = max(0.0, friction_w_m2);
        let q_conv = self.h_conv * (self.air_temp_c - t_s);

        // Backward Euler on [skin, sub], the skin's sky and evaporation terms linearised about t_s:
        //  (C_s/dt + h_lin + G) T_s' −  G T_b'                 = C_s/dt T_s + rhs_s
        //  −G T_s'                  + (C_b/dt + G + G_d) T_b'  = C_b/dt T_b + G_d T_deep
        let h_lin = self.h_conv + h_rad + h_evap;
        let rhs_s = self.q_solar + q_fric + self.q_air + (q_sky + h_rad * t_s) + (q_evap + h_evap * t_s);
        let a11 = self.c_s_dt + h_lin + self.g_sb;
        let a12 = -self.g_sb;
        let b1 = self.c_s_dt * t_s + rhs_s;
        let b2 = self.c_b_dt * t_b + self.q_deep;
        let det = a11 * self.a22 - a12 * a12;
        let new_s = (b1 * self.a22 - a12 * b2) / det;
        let new_b = (a11 * b2 - a12 * b1) / det;
        if new_s.is_finite() && new_b.is_finite() {
            cell.skin_c = new_s;
            cell.sub_c = new_b;
        }
        AsphaltFluxes { solar: self.q_solar, sky: q_sky, convection: q_conv, evaporation: q_evap, friction: q_fric, to_sub: self.g_sb * (t_s - t_b) }
    }
}

/// Advances one cell by `dt` seconds under `env`, with `friction_w_m2` of tyre
/// heat landing on the skin. Returns the skin's heat flows at the start of the step.
#[must_use]
pub fn step_cell(cell: &mut AsphaltCell, p: &AsphaltParams, env: &AsphaltEnv, friction_w_m2: f64, dt: f64) -> AsphaltFluxes {
    StepTerms::new(p, env, dt).advance(cell, friction_w_m2)
}

/// The skin and subsurface of every sector of a lap, plus the tyre heat waiting to land.
#[derive(Clone, Debug, PartialEq)]
pub struct AsphaltThermalGrid<const N: usize> {
    pub params: AsphaltParams,
    pub cells: [AsphaltCell; N],
    /// Tyre friction energy laid into each sector since the last step (J), before the road share.
    pub pending_friction_j: [f64; N],
}

impl<const N: usize> AsphaltThermalGrid<N> {
    /// Every sector at `temp_c` through both layers.
    #[must_use]
    pub fn new(params: AsphaltParams, temp_c: f64) -> Self {
        Self { params, cells: [AsphaltCell { skin_c: temp_c, sub_c: temp_c }; N], pending_friction_j: [0.0; N] }
    }

    /// Lays `energy_j` of tyre sliding work into sector `i`.
    pub fn add_friction(&mut self, i: usize, energy_j: f64) {
        if i < N && energy_j.is_finite() && energy_j > 0.0 {
            self.pending_friction_j[i] += energy_j;
        }
    }

    /// Advances every sector by `dt` under `env`; sector `i` is `sector_len_m` long.
    /// Spends the pending friction energy.
    pub fn step(&mut self, dt: f64, sector_len_m: f64, env: &AsphaltEnv) {
        if dt.is_nan() || dt <= 0.0 || !dt.is_finite() {
            return;
        }
        let area = max(1e-3, sector_len_m * self.params.friction_strip_width_m);
        let share = clamp(self.params.friction_road_share, 0.0, 1.0);
        let terms = StepTerms::new(&self.params, env, dt);
        for (cell, pending) in self.cells.iter_mut().zip(&mut self.pending_friction_j) {
            let q_f = *pending * share / (area * dt);
            let _ = terms.advance(cell, q_f);
            *pending = 0.0;
        }
    }

    /// Mean skin temperature over sectors `range`.
    #[must_use]
    pub fn mean_skin(&self, range: core::ops::Range<usize>) -> f64 {
        let n = range.len();
        if n == 0 {
            return 0.0;
        }
        let mut sum = 0.0;
        for i in range {
            sum += self.cells[i].skin_c;
        }
        sum / n as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sunny() -> AsphaltEnv {
        AsphaltEnv { air_temp_c: 25.0, solar_w_m2: 900.0, cloud_cover: 0.0, wind_ms: 2.0, relative_humidity: 0.5, water_mm: 0.0, deep_temp_c: 22.0 }
    }

    #[test]
    fn adiabatic_pair_conserves_heat() {
        let p = AsphaltParams { emissivity: 0.0, convection_base_w_m2k: 0.0, convection_wind_w_m2k_per_ms: 0.0, deep_conductance_w_m2k: 0.0, ..AsphaltParams::default() };
        let env = AsphaltEnv::neutral(20.0);
        let mut c = AsphaltCell { skin_c: 60.0, sub_c: 20.0 };
        let h0 = p.skin_capacity() * c.skin_c + p.sub_capacity() * c.sub_c;
        for _ in 0..2000 {
            let _ = step_cell(&mut c, &p, &env, 0.0, 60.0);
        }
        let h1 = p.skin_capacity() * c.skin_c + p.sub_capacity() * c.sub_c;
        assert!(((h1 - h0) / h0).abs() < 1e-12, "{h0} {h1}");
        assert!((c.skin_c - c.sub_c).abs() < 0.05, "{c:?}");
    }

    #[test]
    fn sun_heats_the_skin_first_and_settles_hot() {
        let p = AsphaltParams::default();
        let env = sunny();
        let mut c = AsphaltCell { skin_c: 25.0, sub_c: 25.0 };
        for _ in 0..600 {
            let _ = step_cell(&mut c, &p, &env, 0.0, 1.0);
        }
        assert!(c.skin_c > c.sub_c + 3.0, "{c:?}");
        for _ in 0..(48 * 3600 / 10) {
            let _ = step_cell(&mut c, &p, &env, 0.0, 10.0);
        }
        assert!(c.skin_c > 45.0 && c.skin_c < 65.0, "{c:?}");
    }

    #[test]
    fn water_cools_and_stays_stable_with_long_steps() {
        let p = AsphaltParams::default();
        let dry = sunny();
        let wet = AsphaltEnv { water_mm: 1.0, ..dry };
        let mut a = AsphaltCell { skin_c: 50.0, sub_c: 45.0 };
        let mut b = a;
        for _ in 0..60 {
            let _ = step_cell(&mut a, &p, &dry, 0.0, 60.0);
            let _ = step_cell(&mut b, &p, &wet, 0.0, 60.0);
        }
        assert!(b.skin_c < a.skin_c - 8.0, "dry {a:?} wet {b:?}");
        assert!(b.skin_c.is_finite() && b.skin_c > 0.0);
    }

    /// One cell's step written out whole, nothing shared between cells: what the grid has to match bit for bit.
    fn reference_step(cell: &mut AsphaltCell, p: &AsphaltParams, env: &AsphaltEnv, friction_w_m2: f64, dt: f64) -> AsphaltFluxes {
        let c_s = p.skin_capacity();
        let c_b = p.sub_capacity();
        let g_sb = p.skin_sub_conductance();
        let t_s = cell.skin_c;
        let t_b = cell.sub_c;

        let h_conv = p.convection_base_w_m2k + p.convection_wind_w_m2k_per_ms * max(0.0, env.wind_ms);
        let t_s_k = max(150.0, t_s + KELVIN);
        let t_sky_k = sky_temp_k(env.air_temp_c, env.cloud_cover);
        let eps_sigma = p.emissivity * STEFAN_BOLTZMANN;
        let q_sky = eps_sigma * (t_sky_k * t_sky_k * t_sky_k * t_sky_k - t_s_k * t_s_k * t_s_k * t_s_k);
        let h_rad = 4.0 * eps_sigma * t_s_k * t_s_k * t_s_k;

        // Evaporation: the wet share of the skin loses latent heat to the vapour deficit; dry skin none
        let wet = clamp(max(0.0, env.water_mm) / FULL_WET_FILM_MM, 0.0, 1.0);
        let rh = clamp(env.relative_humidity, 0.0, 1.0);
        let e_s = saturation_vapour_kpa(t_s);
        let deficit = e_s - rh * saturation_vapour_kpa(env.air_temp_c);
        let k_e = wet * LEWIS_K_PER_KPA * h_conv;
        let q_evap = -k_e * max(0.0, deficit);
        // d(e_s)/dT from Tetens, for the linearisation (only while evaporating)
        let tc = clamp(t_s, -40.0, 90.0);
        let de_dt = if deficit > 0.0 { e_s * 17.27 * 237.3 / ((tc + 237.3) * (tc + 237.3)) } else { 0.0 };
        let h_evap = k_e * de_dt;

        let q_solar = (1.0 - clamp(p.albedo, 0.0, 1.0)) * max(0.0, env.solar_w_m2);
        let q_fric = max(0.0, friction_w_m2);
        let q_conv = h_conv * (env.air_temp_c - t_s);

        // Backward Euler on [skin, sub], the skin's sky and evaporation terms linearised about t_s:
        //  (C_s/dt + h_lin + G) T_s' −  G T_b'                 = C_s/dt T_s + rhs_s
        //  −G T_s'                  + (C_b/dt + G + G_d) T_b'  = C_b/dt T_b + G_d T_deep
        let h_lin = h_conv + h_rad + h_evap;
        let rhs_s = q_solar + q_fric + h_conv * env.air_temp_c + (q_sky + h_rad * t_s) + (q_evap + h_evap * t_s);
        let g_d = max(0.0, p.deep_conductance_w_m2k);
        let a11 = c_s / dt + h_lin + g_sb;
        let a12 = -g_sb;
        let a22 = c_b / dt + g_sb + g_d;
        let b1 = c_s / dt * t_s + rhs_s;
        let b2 = c_b / dt * t_b + g_d * env.deep_temp_c;
        let det = a11 * a22 - a12 * a12;
        let new_s = (b1 * a22 - a12 * b2) / det;
        let new_b = (a11 * b2 - a12 * b1) / det;
        if new_s.is_finite() && new_b.is_finite() {
            cell.skin_c = new_s;
            cell.sub_c = new_b;
        }
        AsphaltFluxes { solar: q_solar, sky: q_sky, convection: q_conv, evaporation: q_evap, friction: q_fric, to_sub: g_sb * (t_s - t_b) }
    }

    fn cell_bits(c: &AsphaltCell) -> [u64; 2] {
        [c.skin_c.to_bits(), c.sub_c.to_bits()]
    }

    fn flux_bits(f: &AsphaltFluxes) -> [u64; 6] {
        [f.solar, f.sky, f.convection, f.evaporation, f.friction, f.to_sub].map(f64::to_bits)
    }

    /// Every weather, water depth, step length and tyre heat below, over cells from −30 to 120 °C.
    #[test]
    fn shared_terms_keep_every_bit() {
        let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
        let mut rand = |lo: f64, hi: f64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            lo + (hi - lo) * ((seed >> 11) as f64 / (1_u64 << 53) as f64)
        };
        for k in 0..400_u32 {
            let mut env = AsphaltEnv {
                air_temp_c: rand(-30.0, 55.0),
                solar_w_m2: if k % 3 == 0 { 0.0 } else { rand(0.0, 1100.0) },
                cloud_cover: rand(0.0, 1.0),
                wind_ms: if k % 5 == 0 { 0.0 } else { rand(0.0, 30.0) },
                relative_humidity: rand(0.0, 1.0),
                water_mm: match k % 4 {
                    0 => 0.0,
                    1 => rand(0.0, 0.05),
                    2 => rand(0.1, 5.0),
                    _ => -0.0,
                },
                deep_temp_c: rand(-20.0, 45.0),
            };
            // A broken reading must leave the road as the reference leaves it
            match k {
                390 | 392 => env.relative_humidity = f64::NAN,
                391 => env.air_temp_c = f64::NAN,
                393 => env.water_mm = f64::NAN,
                394 | 396 => env.wind_ms = f64::INFINITY,
                _ => {}
            }
            let p = if k % 7 == 0 { AsphaltParams { convection_base_w_m2k: 0.0, emissivity: 0.0, ..AsphaltParams::default() } } else { AsphaltParams::default() };
            let dt = if k % 2 == 0 { 0.002 } else { rand(1e-4, 60.0) };
            let mut grid = AsphaltThermalGrid::<32>::new(p, env.deep_temp_c);
            for c in &mut grid.cells {
                *c = AsphaltCell { skin_c: rand(-30.0, 120.0), sub_c: rand(-30.0, 80.0) };
            }
            grid.cells[0] = AsphaltCell { skin_c: 0.0, sub_c: -0.0 };
            let mut cells = grid.cells;
            let sector_m = 16.85;
            for n in 0..40_usize {
                let (hot, joules) = (n * 5 % 32, rand(0.0, 5000.0));
                grid.add_friction(hot, joules);
                for (i, c) in cells.iter_mut().enumerate() {
                    let laid = if i == hot && joules > 0.0 { joules } else { 0.0 };
                    let q_f = laid * p.friction_road_share / (sector_m * p.friction_strip_width_m * dt);
                    let mut one = *c;
                    let shared = step_cell(&mut one, &p, &env, q_f, dt);
                    let whole = reference_step(c, &p, &env, q_f, dt);
                    assert_eq!(cell_bits(&one), cell_bits(c), "case {k} step {n} cell {i}: {env:?}");
                    if k < 390 {
                        assert_eq!(flux_bits(&shared), flux_bits(&whole), "case {k} step {n} cell {i}: {env:?}");
                    }
                }
                grid.step(dt, sector_m, &env);
                for (i, (g, c)) in grid.cells.iter().zip(&cells).enumerate() {
                    assert_eq!(cell_bits(g), cell_bits(c), "case {k} step {n} sector {i}: {env:?}");
                }
                assert_eq!(grid.pending_friction_j, [0.0; 32]);
            }
        }
    }
}
