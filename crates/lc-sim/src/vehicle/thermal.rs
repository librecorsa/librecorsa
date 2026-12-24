//! `VehiclePhysics`'s heat: the tyres' three-layer, three-band temperatures,
//! wear, flat spots, grain and blisters, the brake discs, the rim and the
//! tyre's gas (`updateThermal`), and the engine coolant (`stepCoolant`,
//! `coolantDerate`). The TS's `Float32Array`s round to `f32` on every store,
//! as here.

use core::f64::consts::PI;

use lc_track::SurfaceKind;

use super::helpers::*;
use super::state::{VehiclePhysics, WheelState};
use crate::brake_physics::step_brake_disc_thermal;
use crate::config::SurfaceCooling;
use crate::js;
use crate::tyre_aux::{DirtSurface, advance_tread_dirt, wear_grip_multiplier};
use crate::tyre_flash_thermal::step_band_flash_temps;
use crate::tyre_pressure::tyre_gauge_pressure_of_gas;
use crate::v4::PhysicsModel;
use crate::v4::thermal_v4::{ThermalV4Input, ThermalV4Params, held_patch_heat, step_thermal_v4};
use crate::wet_tyres::{
    SLICK_TRAITS, rim_wet_environment_cooling_wk, wet_external_gas_cooling_wk, wet_heat_scale, wet_road_cooling_wk, wet_wear_scale,
};

/// A `Float32Array` element store.
#[allow(clippy::cast_possible_truncation)]
fn f32_of(x: f64) -> f32 {
    x as f32
}

/// The tread-dirt surface of a ground surface.
const fn dirt_surface(s: SurfaceKind) -> DirtSurface {
    match s {
        SurfaceKind::Grass => DirtSurface::Grass,
        SurfaceKind::Gravel => DirtSurface::Gravel,
        SurfaceKind::Runoff => DirtSurface::Runoff,
        _ => DirtSurface::Clean,
    }
}

/// The tread's wear over `dt` (each band by its load share and its temperature against the grip window) and, in a
/// race, its heat history over the window's top. Returns the tread's mean wear this step.
fn advance_wear(w: &mut WheelState, rt: &TyreRuntime, slip_power: f64, wear_scale: f64, wet_scale: f64, in_race: bool, dt: f64) -> f64 {
    let td = &rt.data;
    let v = w.vx.abs();
    let shares = w.band_load_shares;
    let wear_rate = if rt.wear_curve.is_some() {
        let load = match &td.wear {
            Some(wd) if wd.load_scaled == Some(true) => w.fz / wd.load_ref_n.unwrap_or(rt.fz0),
            _ => 1.0,
        };
        ((js::hypot(w.slip_vel_x, w.vy) * load) / (1000.0 * rt.wear_out_km)) * (if w.fz > 0.0 { 1.0 } else { 0.0 })
    } else {
        slip_power * 1.4e-8 + w.fz * v * 2.5e-10
    };
    let wear_scaled = wear_rate * dt * wear_scale * wet_scale;
    let wear_ref_c = 0.5 * (rt.peak_window_c[0] + rt.peak_window_c[1]);
    let grip_surf_share = if rt.brush.is_some() { GRIP_TEMP_SURFACE_SHARE } else { 1.0 };
    let mut wear_delta = 0.0;
    for b in 0..3 {
        let t_star_c = w.band_carcass_temps_c[b] + grip_surf_share * (w.band_temps_c[b] + w.band_flash_c[b] - w.band_carcass_temps_c[b]);
        let d = wear_scaled * 3.0 * shares[b] * wear_temperature_factor(t_star_c, wear_ref_c);
        let bw = js::min(1.0, w.band_wear[b] + d);
        w.band_wear[b] = bw;
        w.band_wear_grip[b] = match &rt.wear_curve {
            Some(c) => c.evaluate(bw * rt.wear_out_km),
            None => wear_grip_multiplier(bw),
        };
        wear_delta += d / 3.0;
    }
    w.wear = (w.band_wear[0] + w.band_wear[1] + w.band_wear[2]) / 3.0;
    if in_race && wear_scale > 0.0 {
        let top_c = rt.peak_window_c[1];
        for b in 0..3 {
            let grip_temp_c = w.band_carcass_temps_c[b] + grip_surf_share * (w.band_temps_c[b] - w.band_carcass_temps_c[b]);
            if grip_temp_c > top_c {
                let h_ks = w.band_heat_history_ks[b] + (grip_temp_c - top_c) * dt;
                w.band_heat_history_ks[b] = h_ks;
                w.band_heat_grip[b] = heat_history_grip(h_ks, rt.heat_history_loss);
            }
        }
    }
    wear_delta
}

/// `updateThermal`'s graining of a brush tyre with tread data (`tread`), V3's and V4's: a tread whose core is under
/// its grip window grains with its slip and its work, and wears the grain off as it works. `v` is the wheel's
/// rolling speed (m/s), `core` its core temperature (°C); called only while `v > 2` and the tyre is loaded.
fn advance_brush_grain(w: &mut WheelState, peak_window_c: [f64; 2], tread: &crate::config::TreadData, v: f64, core: f64, wear_scale: f64, dt: f64) {
    let work = w.ground.grip * v * wear_scale * dt;
    let slip = js::min(2.0, w.combined_slip);
    let peak_from = peak_window_c[0];
    if core < peak_from {
        w.grain_level += js::pow(slip, tread.grain_gamma) * work * tread.grain_gain * (peak_from - core) * TREAD_CONDITION_RATE;
    }
    let wear_off = if tread.wear_off_with_slip == Some(true) { js::pow(slip, tread.grain_gamma) * work } else { work };
    w.grain_level = clamp(w.grain_level - wear_off * tread.grain_gain * GRAIN_WEAR_OFF_RATE, 0.0, 1.0);
}

impl VehiclePhysics {
    /// `updateThermal`: one step `dt` of every corner's tyre, brake, rim and gas heat and the tyres' wear.
    #[allow(clippy::too_many_lines)]
    pub fn update_thermal(&mut self, dt: f64) {
        let car_speed_ms = self.velocity.length();
        for i in 0..4 {
            if self.model == PhysicsModel::V4 && self.tyre_by_compound[self.tyre_index].1[if self.wheels[i].is_front { 0 } else { 1 }].brush.is_some() {
                self.update_thermal_v4_corner(i, dt, car_speed_ms);
                continue;
            }
            let w_wetness = self.wheel_wetness(i);
            let ai = if self.wheels[i].is_front { 0 } else { 1 };
            let rt = &self.tyre_by_compound[self.tyre_index].1[ai];
            let w = &mut self.wheels[i];
            let td = &rt.data;
            let th = &td.thermal_data;
            let v = w.vx.abs();
            let traits = td.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
            let heat_scale = wet_heat_scale(traits, w_wetness);
            let road_g = th.road_conductance.unwrap_or(ROAD_CONDUCTANCE) + wet_road_cooling_wk(w_wetness, v);
            let ext_wet_cool = wet_external_gas_cooling_wk(w_wetness, v);
            let slip_power = ((w.fx * w.slip_vel_x).abs() + (w.fy * w.vy).abs()) * heat_scale;
            let slide_heat_power = if th.slip_heat_at_peak == Some(true) {
                (if w.fz > 0.0 { w.mu_y * w.fz * js::hypot(w.slip_vel_x, w.vy) } else { 0.0 }) * heat_scale
            } else {
                slip_power
            };
            let hyst = th.hysteresis * w.fz * v * heat_scale;
            let shares = w.band_load_shares;
            let size = rt.thermal_size;
            let l = rt.layers;
            let rg = rt.rim_gas;
            let surface_cap = l.c_surf * size;
            let sub_cap = l.c_sub * size;
            let core_cap = l.c_core * size;
            let mut slip_heat = slide_heat_power;
            let mut roll_heat = hyst;
            let mut surface_roll_heat = th.surface_hysteresis.map_or(0.0, |sh| sh * w.fz * v * heat_scale);
            if let Some(ph) = &th.pressure_heat {
                let pd = &td.pressure_data;
                let p_rel = w.pressure_psi / pd.optimal_psi - 1.0;
                slip_heat = slide_heat_power * js::max(0.0, 1.0 - ph.slip_gain * p_rel);
                let roll_factor =
                    js::max(0.0, 1.0 + pd.pressure_rolling_gain.unwrap_or(0.0) * (pd.optimal_psi / js::max(1.0, w.pressure_psi) - 1.0));
                roll_heat = hyst * roll_factor;
                surface_roll_heat *= roll_factor;
            }
            let g12 = l.g12 * size;
            let g23 = l.g23 * size;
            let g_gas = rg.carcass_to_gas_conductance_wk * size;
            let fric_in = th.slip_heat_share * slip_heat;
            let roll_ref_c = 0.5 * (rt.peak_window_c[0] + rt.peak_window_c[1]);
            let sc = th.surface_cooling.as_slice();
            for b in 0..3 {
                let share = shares[b] * 3.0;
                let t_s = w.band_temps_c[b];
                let t_b = w.band_carcass_temps_c[b];
                let t_c = w.band_core_temps_c[b];
                let b_roll_heat = roll_heat * rolling_heat_loss(l.roll_to_sub * t_b + (1.0 - l.roll_to_sub) * t_c, roll_ref_c);
                let q12 = g12 * (t_s - t_b);
                let q23 = g23 * (t_b - t_c);
                let quad = match th.surface_cooling {
                    SurfaceCooling::Three(c) => c[2] * v * v,
                    SurfaceCooling::Two(_) => 0.0,
                };
                let b_surf_cool = (sc[0] + sc[1] * v + quad) * size * (t_s - self.ambient_c);
                let b_road_cool = if w.fz > 0.0 { road_g * size * share * (t_s - self.track_temp_c) } else { 0.0 };
                let b_core_cool = (th.core_cooling[0] + th.core_cooling[1] * v + ext_wet_cool) * size * (t_c - self.ambient_c);
                let b_gas = g_gas * (t_c - w.gas_temp_c);
                w.band_temps_c[b] =
                    t_s + (((1.0 - l.fric_to_sub) * fric_in * share + surface_roll_heat * share - q12 - b_surf_cool - b_road_cool) / surface_cap) * dt;
                w.band_carcass_temps_c[b] =
                    t_b + ((l.fric_to_sub * fric_in * share + l.roll_to_sub * b_roll_heat * share + q12 - q23) / sub_cap) * dt;
                w.band_core_temps_c[b] = t_c + (((1.0 - l.roll_to_sub) * b_roll_heat * share + q23 - b_core_cool - b_gas) / core_cap) * dt;
            }
            let k_surf = ((3.0 * BAND_TREAD_CONDUCTANCE) / surface_cap) * dt;
            let k_sub = ((3.0 * BAND_CARCASS_CONDUCTANCE) / sub_cap) * dt;
            let k_core = ((3.0 * BAND_CARCASS_CONDUCTANCE) / core_cap) * dt;
            for (bands, k) in [(&mut w.band_temps_c, k_surf), (&mut w.band_carcass_temps_c, k_sub), (&mut w.band_core_temps_c, k_core)] {
                let d01 = k * (bands[0] - bands[1]);
                let d12 = k * (bands[1] - bands[2]);
                bands[0] -= d01;
                bands[1] += d01 - d12;
                bands[2] += d12;
            }
            w.surface_temp_c = shares[0] * w.band_temps_c[0] + shares[1] * w.band_temps_c[1] + shares[2] * w.band_temps_c[2];
            w.flash_temp_c = step_band_flash_temps(&mut w.band_flash_c, &shares, fric_in, w.combined_slip, v, w_wetness, size, dt);
            let liner_mean_c = (w.band_core_temps_c[0] + w.band_core_temps_c[1] + w.band_core_temps_c[2]) / 3.0;
            w.core_temp_c = (sub_cap * (w.band_carcass_temps_c[0] + w.band_carcass_temps_c[1] + w.band_carcass_temps_c[2]) / 3.0
                + core_cap * liner_mean_c)
                / (sub_cap + core_cap);

            let wear_delta = advance_wear(w, rt, slip_power, self.realism.tyre_wear_scale, wet_wear_scale(traits, w_wetness), self.in_race, dt);

            // Flat spots: a locked wheel scrubs the sector under it
            let num_sec = w.circumferential_wear.len();
            let n = num_sec as f64;
            let rim_speed = (w.omega * w.rolling_radius).abs();
            let sec = (((w.rotation_rad / (2.0 * PI)) * n).floor() % n + n) % n;
            if v > 4.0 && rim_speed < 0.35 * v {
                let lock_frac = (0.35 * v - rim_speed) / (0.35 * v);
                let loc_wear = match td.flat_spot_softness {
                    None => wear_delta * (1.0 + 11.0 * lock_frac),
                    Some(soft) => wear_delta * (1.0 + 11.0 * lock_frac) * soft,
                };
                // A non-finite sector writes nowhere, as a typed array's NaN index does
                if sec.is_finite() {
                    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                    let s = sec as usize;
                    let prev = (s + num_sec - 1) % num_sec;
                    let next = (s + 1) % num_sec;
                    let cw = &mut w.circumferential_wear;
                    cw[s] = f32_of(js::min(1.0, f64::from(cw[s]) + loc_wear * 0.6));
                    cw[prev] = f32_of(js::min(1.0, f64::from(cw[prev]) + loc_wear * 0.2));
                    cw[next] = f32_of(js::min(1.0, f64::from(cw[next]) + loc_wear * 0.2));
                }
            } else {
                let k = js::min(1.0, dt * 3.5);
                for s in 0..num_sec {
                    let cw = f64::from(w.circumferential_wear[s]);
                    w.circumferential_wear[s] = f32_of(js::min(1.0, cw + wear_delta));
                    let ct = f64::from(w.circumferential_temps_c[s]);
                    w.circumferential_temps_c[s] = f32_of(ct + (w.surface_temp_c - ct) * k);
                }
            }
            let mut min_sec_w = f64::from(w.circumferential_wear[0]);
            let mut max_sec_w = min_sec_w;
            for &cw in &w.circumferential_wear[1..] {
                let sw = f64::from(cw);
                if sw < min_sec_w {
                    min_sec_w = sw;
                }
                if sw > max_sec_w {
                    max_sec_w = sw;
                }
            }
            w.flat_spot_severity = js::min(1.0, js::max(0.0, (max_sec_w - min_sec_w) * 18.0));

            // Grain and blisters
            let grain = rt.grain;
            let core = w.core_temp_c;
            if rt.brush.is_some() {
                if let Some(tread) = &th.tread {
                    if v > 2.0 && w.fz > 0.0 {
                        advance_brush_grain(w, rt.peak_window_c, tread, v, core, self.realism.tyre_wear_scale, dt);
                        let work = w.ground.grip * v * self.realism.tyre_wear_scale * dt;
                        let slip = js::min(2.0, w.combined_slip);
                        let peak_to = rt.peak_window_c[1];
                        if core > peak_to {
                            w.blister_level = js::min(
                                1.0,
                                w.blister_level
                                    + js::pow(slip, tread.blister_gamma) * work * tread.blister_gain * (core - peak_to) * TREAD_CONDITION_RATE,
                            );
                        }
                    }
                }
            } else {
                let surf_core_delta = w.surface_temp_c - w.core_temp_c;
                if core < grain.grain_below && surf_core_delta > 10.0 && slip_power > 6000.0 {
                    w.grain_level = js::min(1.0, w.grain_level + (slip_power / 100_000.0) * ((grain.grain_below - core) / 30.0) * 0.25 * dt);
                } else if core >= grain.heal_from && core <= grain.heal_to && w.fz > 500.0 && slip_power < 25000.0 {
                    w.grain_level = js::max(0.0, w.grain_level - 0.035 * dt);
                }
                if core > grain.blister_above {
                    w.blister_level = js::min(1.0, w.blister_level + (core - grain.blister_above) * 0.0035 * dt);
                }
            }
            w.dirty_level = advance_tread_dirt(w.dirty_level, dirt_surface(w.ground.surface), v, dt, self.wheel_marble_level[i]);

            // Brake disc, rim and the tyre's gas
            let spray_boost = self.aero_wake.spray_intensity;
            let duct = self.brake_duct_share
                * if w.is_front { self.brake_duct_scale.front } else { self.brake_duct_scale.rear * self.brake_rear_duct_share };
            step_brake_disc_thermal(
                &mut w.brake_disc,
                w.brake_friction_torque_nm,
                w.omega.abs(),
                car_speed_ms,
                self.ambient_c,
                dt,
                self.brake_compound,
                duct,
                js::min(1.0, w_wetness + 0.5 * spray_boost),
                self.config.brakes.pad_mu_curve.as_deref(),
            );
            let disc = &w.brake_disc;
            let t_disc_k = disc.surface_temp_c + KELVIN;
            let t_rim_k = w.rim_temp_c + KELVIN;
            let q_disc_rim = STEFAN_BOLTZMANN
                * rg.disc_to_rim_emissivity
                * rg.rim_brake_overlap_area_m2
                * (t_disc_k * t_disc_k * t_disc_k * t_disc_k - t_rim_k * t_rim_k * t_rim_k * t_rim_k)
                + (rg.disc_to_rim_convection_wk[0] + rg.disc_to_rim_convection_wk[1] * car_speed_ms) * (disc.core_temp_c - w.rim_temp_c);
            let rim_amb_g = rg.rim_to_ambient_convection_wk[0]
                + rg.rim_to_ambient_convection_wk[1] * car_speed_ms
                + RIM_WET_SPRAY_SCALE * rim_wet_environment_cooling_wk(w_wetness, v);
            let rim_gas_g = rg.rim_to_gas_conductance_wk;
            w.rim_temp_c +=
                ((q_disc_rim - rim_amb_g * (w.rim_temp_c - self.ambient_c) - rim_gas_g * (w.rim_temp_c - w.gas_temp_c)) / rg.rim_heat_capacity_jk) * dt;
            let k = dt / rg.gas_heat_capacity_jk;
            w.gas_temp_c = (w.gas_temp_c + k * (g_gas * liner_mean_c + rim_gas_g * w.rim_temp_c)) / (1.0 + k * (g_gas + rim_gas_g));
            w.pressure_psi =
                tyre_gauge_pressure_of_gas(w.cold_pressure_psi, td.pressure_data.cold_ref_c, w.gas_temp_c, rg.carcass_volume_stretch_per_psi);
        }
    }

    /// V4: one corner's heat step. The tread, carcass, gas and rim temperatures are read from the wheel state, run
    /// through the V4 network (`thermal_v4`) on the brush strips' averaged sliding power and written back; the pad,
    /// curing and gas mass stay with the V4 state. Wear, dirt, the disc and the brake's friction run as in V3.
    #[allow(clippy::too_many_lines)]
    fn update_thermal_v4_corner(&mut self, i: usize, dt: f64, car_speed_ms: f64) {
        let w_wetness = self.wheel_wetness(i);
        let ai = if self.wheels[i].is_front { 0 } else { 1 };
        let rt = &self.tyre_by_compound[self.tyre_index].1[ai];
        let w = &mut self.wheels[i];
        let td = &rt.data;
        let th = &td.thermal_data;
        let v = w.vx.abs();
        let traits = td.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
        let heat_scale = wet_heat_scale(traits, w_wetness);
        let size = rt.thermal_size;
        let shares = w.band_load_shares;

        // The brush strips' sliding power, averaged over the sub-steps since the last heat step
        let span = self.v4.strip_time_s[i];
        let mut strip_power_w = [0.0f64; 3];
        if span > 0.0 {
            for s in 0..3 {
                strip_power_w[s] = self.v4.strip_energy_j[i][s] / span;
            }
        }
        let rubbing_w = strip_power_w[0] + strip_power_w[1] + strip_power_w[2];
        let tread_width_m = if w.is_front { td.front.width } else { td.rear.width };
        // The compound's sliding-heat settings, as V3 reads them: heat at the peak force rather than the force the
        // tyre makes (`slipHeatAtPeak`), and less of it the further over its optimum the tyre's pressure is
        // (`pressureHeat.slipGain`, more under it)
        let mut slide_scale = 1.0;
        if th.slip_heat_at_peak == Some(true) && w.fz > 0.0 {
            let made = (w.fx * w.slip_vel_x).abs() + (w.fy * w.vy).abs();
            let at_peak = w.mu_y * w.fz * js::hypot(w.slip_vel_x, w.vy);
            if made > 1e-9 {
                slide_scale = at_peak / made;
            }
        }
        if let Some(ph) = &th.pressure_heat {
            let p_rel = w.pressure_psi / td.pressure_data.optimal_psi - 1.0;
            slide_scale *= js::max(0.0, 1.0 - ph.slip_gain * p_rel);
        }
        for p in &mut strip_power_w {
            *p *= slide_scale;
        }
        self.v4.strip_energy_j[i] = [0.0; 3];
        self.v4.strip_time_s[i] = 0.0;

        // The disc first (its friction heat, cooling and glazing), as in V3
        let spray_boost = self.aero_wake.spray_intensity;
        let duct =
            self.brake_duct_share * if w.is_front { self.brake_duct_scale.front } else { self.brake_duct_scale.rear * self.brake_rear_duct_share };
        let pad_curve = self.config.brakes.pad_mu_curve.as_deref();
        // The air reaching the brake (its duct, the disc's and the rim's convection) as the wake ahead leaves it
        let brake_air_ms = car_speed_ms * self.v4_wake.cooling_airflow_multiplier;
        let disc_wetness = js::min(1.0, w_wetness + 0.5 * spray_boost);
        if self.brake_compound == crate::brake_physics::BrakeCompoundKind::EnduranceSteel {
            // V4's iron disc: its own size's heat capacity and Limpert's convection (`v4::brake_disc_v4`)
            // The car's own ducts are the disc data's; only the garage's duct setting applies on top
            let disc = &self.v4_iron_discs[usize::from(!w.is_front)];
            let garage_duct = if w.is_front { self.brake_duct_scale.front } else { self.brake_duct_scale.rear };
            crate::v4::brake_disc_v4::step_iron_disc_v4(
                &mut w.brake_disc,
                disc,
                w.brake_friction_torque_nm,
                w.omega.abs(),
                brake_air_ms,
                self.ambient_c,
                dt,
                garage_duct,
                disc_wetness,
                pad_curve,
            );
        } else {
            step_brake_disc_thermal(
                &mut w.brake_disc,
                w.brake_friction_torque_nm,
                w.omega.abs(),
                brake_air_ms,
                self.ambient_c,
                dt,
                self.brake_compound,
                duct,
                disc_wetness,
                pad_curve,
            );
        }

        let p = ThermalV4Params::from_runtime(rt, w.cold_pressure_psi, self.brake_compound);
        let c = &mut self.v4_heat.corners[i];
        let rim_ms = w.omega * w.rolling_radius;
        let held = held_patch_heat(rubbing_w * heat_scale, js::hypot(w.slip_vel_x, w.vy), rim_ms, w.fz, w.pressure_psi, tread_width_m);
        c.step_held_patch(held, dt);
        // The wheel state is the store for the nodes V3 shares (a blanket, a setup or a pit stop may have set them)
        c.t_surf = w.band_temps_c;
        c.t_bulk = w.band_carcass_temps_c;
        c.t_carcass = (w.band_core_temps_c[0] + w.band_core_temps_c[1] + w.band_core_temps_c[2]) / 3.0;
        c.t_gas = w.gas_temp_c;
        c.t_rim = w.rim_temp_c;
        c.grain = w.grain_level;
        c.blister = w.blister_level;
        let inp = ThermalV4Input {
            strip_power_w,
            shares,
            fz: w.fz,
            wheel_speed_ms: v,
            car_speed_ms: brake_air_ms,
            ambient_c: self.ambient_c,
            track_temp_c: self.track_temp_c,
            heat_scale,
            road_extra_wk: wet_road_cooling_wk(w_wetness, v) * size,
            carcass_extra_wk: wet_external_gas_cooling_wk(w_wetness, v) * size,
            rim_extra_wk: RIM_WET_SPRAY_SCALE * rim_wet_environment_cooling_wk(w_wetness, v),
            disc_surface_c: w.brake_disc.surface_temp_c,
            disc_core_c: w.brake_disc.core_temp_c,
            brake_power_w: w.brake_friction_torque_nm.abs() * w.omega.abs(),
        };
        w.pressure_psi = step_thermal_v4(c, &p, &inp, dt);
        w.band_temps_c = c.t_surf;
        w.band_carcass_temps_c = c.t_bulk;
        w.band_core_temps_c = [c.t_carcass; 3];
        w.gas_temp_c = c.t_gas;
        w.rim_temp_c = c.t_rim;
        w.blister_level = c.blister;
        w.surface_temp_c = shares[0] * w.band_temps_c[0] + shares[1] * w.band_temps_c[1] + shares[2] * w.band_temps_c[2];
        let l = rt.layers;
        let (sub_cap, core_cap) = (l.c_sub * size, l.c_core * size);
        w.core_temp_c = (sub_cap * (c.t_bulk[0] + c.t_bulk[1] + c.t_bulk[2]) / 3.0 + core_cap * c.t_carcass) / (sub_cap + core_cap);
        // Graining by V3's (the TS) law on the V4 temperatures: a cold core under its window grains as the tread
        // slides and works it off as it runs
        if let Some(tread) = &th.tread
            && v > 2.0
            && w.fz > 0.0
        {
            advance_brush_grain(w, rt.peak_window_c, tread, v, w.core_temp_c, self.realism.tyre_wear_scale, dt);
        }
        c.grain = w.grain_level;
        // The pad's friction is the disc step's, by the disc's surface temperature, as in V3: the pad curves are
        // written against that temperature, so the V4 pad node (its own heat) does not set it

        let fric_in = th.slip_heat_share * (strip_power_w[0] + strip_power_w[1] + strip_power_w[2]) * heat_scale;
        w.flash_temp_c = step_band_flash_temps(&mut w.band_flash_c, &shares, fric_in, w.combined_slip, v, w_wetness, size, dt);
        let slip_power = ((w.fx * w.slip_vel_x).abs() + (w.fy * w.vy).abs()) * heat_scale;
        let _ = advance_wear(w, rt, slip_power, self.realism.tyre_wear_scale, wet_wear_scale(traits, w_wetness), self.in_race, dt);

        // Flat spots live in the V4's 64 bins (scrubbed in the sub-step); the 16 sectors keep only their temperatures
        w.flat_spot_severity = self.v4_heat.flat[i].severity();
        let k = js::min(1.0, dt * 3.5);
        for s in 0..w.circumferential_temps_c.len() {
            let ct = f64::from(w.circumferential_temps_c[s]);
            w.circumferential_temps_c[s] = f32_of(ct + (w.surface_temp_c - ct) * k);
        }
        w.dirty_level = advance_tread_dirt(w.dirty_level, dirt_surface(w.ground.surface), v, dt, self.wheel_marble_level[i]);
    }

    /// `stepCoolant`: the engine coolant over `dt` (needs `update_basis` for the forward axis).
    pub fn step_coolant(&mut self, dt: f64) {
        let peak_w = self.peak_engine_power_w;
        let mut v = js::max(0.0, self.velocity.dot(self.ez));
        // V4: the radiator breathes the air the wake ahead leaves it
        if self.model == PhysicsModel::V4 {
            v *= self.v4_wake.cooling_airflow_multiplier;
        }
        let mut open = js::max(0.2, 1.0 + COOLANT_RADIATOR_STEP * self.cooling_steps.radiator);
        // V4, with the engine's health on: the share of the radiator damage blocks
        if self.model == PhysicsModel::V4 && self.engine_wear {
            open *= 1.0 - js::min(1.0, js::max(0.0, self.radiator_block));
        }
        // V4: the radiator is sized for the power the engine delivers (its output cap, where it has one), at a rise of
        // `COOLANT_V4_DESIGN_RISE_K` over the air at full power and speed; V3 keeps the TS sizing
        let (peak_w, rise_k) = if self.model == PhysicsModel::V4 {
            let cap_w = self.config.engine.output_power_cap.as_ref().map_or(f64::INFINITY, |c| c.curve.iter().fold(0.0, |m, p| js::max(m, p[1])) * 1000.0);
            (js::min(peak_w, cap_w), COOLANT_V4_DESIGN_RISE_K)
        } else {
            (peak_w, 80.0)
        };
        let g_ref = (COOLANT_HEAT_SHARE * peak_w) / (rise_k * 1.45);
        let g = g_ref * open * (0.25 + 0.75 * js::min(1.6, v / 50.0));
        let heat = COOLANT_HEAT_SHARE * self.ice_mechanical_power_w
            + 0.04 * peak_w * (self.rpm() / js::max(1.0, self.config.gearbox.gears.redline_rpm));
        let cap = COOLANT_CAPACITY_S * g_ref;
        self.coolant_temp_c += ((heat - g * (self.coolant_temp_c - self.ambient_c)) / cap) * dt;
    }

    /// `coolantDerate`: the engine's power share left as the coolant runs hot.
    #[must_use]
    pub fn coolant_derate(&self) -> f64 {
        if !self.coolant_model || self.coolant_temp_c <= COOLANT_DERATE_FROM_C {
            return 1.0;
        }
        js::max(0.82, 1.0 - 0.015 * (self.coolant_temp_c - COOLANT_DERATE_FROM_C))
    }
}
