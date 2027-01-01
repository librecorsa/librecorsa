//! The drivetrain of `VehiclePhysics.ts`: the gear helpers, the hybrid's delivery controls and energy bookkeeping,
//! and `solveDrivetrain` (engine, clutch, differentials, motors and brakes as velocity constraints).

use lc_math::det64;

use core::f64::consts::PI;

use lc_track::SurfaceKind;

use super::SUBSTEPS;
use super::helpers::*;
use super::state::{DiffPhase, VehicleInputs, VehiclePhysics, mode_index};
use crate::brake_hydraulics::step_wheel_hydraulic_pressure;
use crate::brake_physics::compute_dynamic_brake_migration;
use crate::config::{DeliveryCombine, DeliveryInput, DeliveryStage, ErsRegulations, ErsRunUp};
use crate::ers_2026::{
    DEPLOY_THROTTLE_START, EnergySession, ErsCurveSet, ErsStepInput, F1_2026_ERS, F1EnergyCircuit, LOW_GRIP_MIN_CUT_W, ers_value_s_per_mj,
    in_stretch,
};
use crate::js;
use crate::lut::Lut;
use crate::stall_controller::{StallStepInput, clutch_pedal_engagement, stall_speed_rpm};
use crate::v4::PhysicsModel;
use crate::v4::brake_by_wire_v4::{SpinInput, abs_hold, rear_disc_nm};
use crate::v4::driveline_v4::{DrivelineV4Input, DrivelineV4Params, open_throttle_drag_nm, solve as solve_driveline_v4_rows};
use super::config_ext::{turbo_boost_asked, turbo_steady_boost};

/// The longest an automatic's clutch waits for the engine to meet a lower gear (s) [est]: a turbo engine off its boost
/// needs about 0.4 s for 3,000 rpm. Past it the clutch comes home over its ramp, whatever the engine does.
const REV_MATCH_MAX_S: f64 = 0.5;
/// How near the gear's speed the engine is when a down-shift's clutch goes home at once.
const REV_MATCH_NEAR: f64 = 0.02;
/// Automatic clutch bite during a burnout, as a fraction of redline [est].
const BURNOUT_BITE: f64 = 0.85;

impl VehiclePhysics {
    // -----------------------------------------------------------------------------------------------------------------
    // Gears

    /// `totalRatio`: engine to driven-wheel ratio in the current gear (0 in neutral, negative in reverse).
    #[must_use]
    pub fn total_ratio(&self) -> f64 {
        let gb = &self.config.gearbox;
        if self.gear > 0 {
            return gb.ratios[(self.gear - 1) as usize] * gb.final_drive;
        }
        if self.gear < 0 {
            return -gb.reverse * gb.final_drive;
        }
        0.0
    }

    /// `roadRpm`: the engine rpm the road speed implies in `gear` (the driven wheels' rolling radius, no
    /// wheelspin). `speed_ms` defaults to the forward speed (needs `update_basis`).
    #[must_use]
    pub fn road_rpm(&self, gear: i32, speed_ms: Option<f64>) -> f64 {
        let speed_ms = speed_ms.unwrap_or_else(|| self.velocity.dot(self.ez).abs());
        let gb = &self.config.gearbox;
        if gear < 1 {
            return 0.0;
        }
        let [dl, dr] = self.driven_wheels;
        let mean = 0.5 * (self.wheels[dl].rolling_radius + self.wheels[dr].rolling_radius);
        // `|| 0.35`: a zero or NaN mean takes the default
        let r = js::max(MIN_ROLLING_RADIUS_M, if mean == 0.0 || mean.is_nan() { 0.35 } else { mean });
        (speed_ms / r) * gb.ratios[(gear - 1) as usize] * gb.final_drive * RADS2RPM
    }

    /// `drivenOmega`: the driven wheels' mean spin (rad/s).
    #[must_use]
    pub fn driven_omega(&self) -> f64 {
        let [dl, dr] = self.driven_wheels;
        0.5 * (self.wheels[dl].omega + self.wheels[dr].omega)
    }

    /// V4: the car shifts up through a gap between its gears with the pedal down, its control unit cutting the spark. Not
    /// a seamless box, which has no gap, nor a car whose driver lifts, whose shut throttle drags already.
    #[must_use]
    pub fn v4_dog_box(&self) -> bool {
        let gb = &self.config.gearbox;
        self.model == PhysicsModel::V4 && gb.upshift_neutral_s.is_some() && gb.upshift_cut_lift != Some(true)
    }

    /// The share of the drive a dog box's control unit gives on an up-shift: none until the cut is over and the gear is
    /// in, then all of it over [`Self::v4_upshift_ramp_s`]. 1 in every other car, out of neutral and after a down-shift.
    fn v4_upshift_share(&self) -> f64 {
        if !self.v4_dog_box() || self.gear < 2 || self.since_downshift_s < self.since_upshift_s {
            return 1.0;
        }
        let gb = &self.config.gearbox;
        let from_s = js::max(gb.upshift_cut_s.unwrap_or(0.0), gb.upshift_neutral_s.unwrap_or(0.0));
        clamp((self.since_upshift_s - from_s) / js::max(1e-6, self.v4_upshift_ramp_s), 0.0, 1.0)
    }

    /// `gearForSpeed`: the lowest gear that keeps the road rpm under the upshift point.
    #[must_use]
    pub fn gear_for_speed(&self, speed_ms: f64) -> i32 {
        let n = self.config.gearbox.ratios.len() as i32;
        for g in 1..=n {
            if self.road_rpm(g, Some(speed_ms)) < self.config.gearbox.gears.upshift_rpm {
                return g;
            }
        }
        n
    }

    /// `getMgukGearClipFraction`: the MGU-K's torque ceiling in this gear.
    #[must_use]
    pub fn get_mguk_gear_clip_fraction(&self) -> f64 {
        self.luts.deploy_vs_gear.evaluate(js::max(1.0, f64::from(self.gear)))
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Delivery controls

    /// `deliveryInput`: what a delivery stage reads now.
    #[must_use]
    pub fn delivery_input(&self, input: DeliveryInput, inp: &VehicleInputs, speed_kmh: f64, rpm: f64) -> f64 {
        let w = &self.wheels;
        let awd = self.config.awd.is_some();
        let [dl, dr] = self.driven_wheels;
        match input {
            DeliveryInput::Throttle => clamp(inp.throttle, 0.0, 1.0),
            DeliveryInput::Brake => clamp(inp.brake, 0.0, 1.0),
            DeliveryInput::Gear => f64::from(self.gear),
            DeliveryInput::SpeedKmh => speed_kmh,
            DeliveryInput::Rpm => rpm,
            DeliveryInput::SlipRatioMax => {
                if awd {
                    js::max(js::max(w[0].slip_ratio, w[1].slip_ratio), js::max(w[2].slip_ratio, w[3].slip_ratio))
                } else {
                    js::max(w[dl].slip_ratio, w[dr].slip_ratio)
                }
            }
            DeliveryInput::SlipRatioAvg => {
                if awd {
                    0.25 * (w[0].slip_ratio + w[1].slip_ratio + w[2].slip_ratio + w[3].slip_ratio)
                } else {
                    0.5 * (w[dl].slip_ratio + w[dr].slip_ratio)
                }
            }
            DeliveryInput::LatG => self.telemetry.lat_g.abs(),
            DeliveryInput::Steer => inp.steer,
            DeliveryInput::Oversteer => {
                (0.5 * (w[2].slip_angle_rad.abs() + w[3].slip_angle_rad.abs() - w[0].slip_angle_rad.abs() - w[1].slip_angle_rad.abs())) * RAD2DEG
            }
            DeliveryInput::FrontSlipAngleMax => js::max(w[0].slip_angle_rad.abs(), w[1].slip_angle_rad.abs()) * RAD2DEG,
            DeliveryInput::FrontSlipAngleAvg => 0.5 * (w[0].slip_angle_rad + w[1].slip_angle_rad) * RAD2DEG,
            DeliveryInput::RearSlipAngleMax => js::max(w[2].slip_angle_rad.abs(), w[3].slip_angle_rad.abs()) * RAD2DEG,
            DeliveryInput::RearSlipAngleAvg => 0.5 * (w[2].slip_angle_rad + w[3].slip_angle_rad) * RAD2DEG,
            DeliveryInput::RearSpeedRatio => {
                let front = w[0].omega + w[1].omega;
                if front != 0.0 { (w[2].omega + w[3].omega) / front } else { 0.0 }
            }
            DeliveryInput::None => 0.0,
        }
    }

    /// `deliveryShare`: a delivery control's share of its motor's table now (0..1). `filter` is the control's
    /// filter state (`crank_delivery_filter` / `axle_delivery_filter`), passed apart from `self` for the borrow.
    #[allow(clippy::too_many_arguments)]
    pub fn delivery_share(
        &self,
        control: &[DeliveryStage],
        luts: &[Lut],
        filter: &mut [f64],
        inp: &VehicleInputs,
        speed_kmh: f64,
        rpm: f64,
        h: f64,
    ) -> f64 {
        let mut v = 0.0;
        for (i, st) in control.iter().enumerate() {
            let mut x = luts[i].evaluate(self.delivery_input(st.input, inp, speed_kmh, rpm));
            if let Some(fs) = st.filter_s
                && fs > 0.0
                && i < filter.len()
            {
                let prev = filter[i];
                if (x - prev).abs() >= DELIVERY_FILTER_SNAP {
                    x = prev + (x - prev) * (1.0 - det64::exp(-h / fs));
                }
                filter[i] = x;
            }
            v = clamp(if st.combine == DeliveryCombine::Mult { v * x } else { v + x }, st.min, st.max);
        }
        clamp(v, 0.0, 1.0)
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Energy bookkeeping

    /// `ersRechargeLimitJ`: the recharge this lap may have (J).
    #[must_use]
    pub fn ers_recharge_limit_j(&self) -> f64 {
        let base = match (&self.ers_circuit, &self.ers2026) {
            // No limit behind the safety car in Low Grip (C5.2.10)
            (_, Some(_)) if self.ers_low_grip && self.ers_safety_car => return f64::INFINITY,
            (Some(c), Some(_)) => match c.recharge_out_lap_j {
                Some(out) if self.ers_out_lap && self.ers_session != EnergySession::Race => out,
                _ => c.recharge(self.ers_session),
            },
            _ => self.config.ers.harvest_per_lap_j,
        };
        base + self.extra_recharge_j
    }

    /// `lapRechargeLimitJ` (the HUD's name for [`Self::ers_recharge_limit_j`]).
    #[must_use]
    pub fn lap_recharge_limit_j(&self) -> f64 {
        self.ers_recharge_limit_j()
    }

    /// `ersBigCutW`: the bigger cut a power-limited period may start with here (W), in a sector the circuit names.
    #[must_use]
    pub fn ers_big_cut_w(&self, c: &F1EnergyCircuit, lap_s: f64) -> f64 {
        let mut step = 0.0;
        for w in &c.big_cut {
            if (!w.time_trial_only || self.ers_session == EnergySession::TimeTrial) && in_stretch(lap_s, &w.stretch) {
                step = js::max(step, w.max_w);
            }
        }
        step
    }

    /// `ersResetSector`: whether a cut may be reset here.
    #[must_use]
    pub fn ers_reset_sector(&self, c: &F1EnergyCircuit, lap_s: f64) -> bool {
        if self.ers_low_grip && self.ers_session == EnergySession::Race {
            return false;
        }
        let mut last: Option<&crate::ers_2026::ResetStretch> = None;
        for w in &c.reset {
            if w.time_trial_only && self.ers_session != EnergySession::TimeTrial {
                continue;
            }
            if !self.ers_low_grip && in_stretch(lap_s, &w.stretch) {
                return true;
            }
            if last.is_none_or(|l| w.stretch.from_m > l.stretch.from_m) {
                last = Some(w);
            }
        }
        self.ers_low_grip && last.is_some_and(|l| in_stretch(lap_s, &l.stretch))
    }

    /// `ersBrakeAheadM`: the distance to the next braking zone (m; +∞ when none is known). `at` is the TS
    /// `ersBrakeAheadAt` callback (lap distance to distance ahead), passed per call.
    #[must_use]
    pub fn ers_brake_ahead_m(&self, at: Option<&dyn Fn(f64) -> f64>) -> f64 {
        match at {
            Some(at) if self.track_progress.is_finite() && self.lap_length_m > 0.0 => at(self.track_progress * self.lap_length_m),
            _ => f64::INFINITY,
        }
    }

    /// `superclipRoomJ`: what the lap's recharge limit leaves for non-braking harvest (J).
    #[must_use]
    pub fn superclip_room_j(&self) -> f64 {
        let limit = self.ers_recharge_limit_j();
        let p = if self.track_progress.is_finite() { clamp(self.track_progress, 0.0, 1.0) } else { 0.5 };
        let reserve = if self.last_lap_brake_known {
            let x = p * ERS_LAP_BINS as f64;
            let b = js::min((ERS_LAP_BINS - 1) as f64, x.floor());
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let bi = b as usize;
            let mut r = self.last_lap_brake_harvest_j[bi] * (1.0 - (x - b));
            for &e in &self.last_lap_brake_harvest_j[bi + 1..] {
                r += e;
            }
            r
        } else {
            0.78 * limit * (1.0 - p)
        };
        js::max(0.0, limit - self.lap_harvest_j - reserve)
    }

    // -----------------------------------------------------------------------------------------------------------------
    // The drivetrain solve

    /// `solveDrivetrain`: engine, clutch, ramp LSD and brakes as velocity constraints (sequential impulses,
    /// accumulated and clamped to each element's torque capacity), the motors and the energy store.
    /// `brake_ahead` is the TS `ersBrakeAheadAt` callback, passed per call.
    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    pub fn solve_drivetrain(&mut self, h: f64, inp: &VehicleInputs, tyre_torque: &[f64; 4], rim_damping: &[f64; 4], brake_ahead: Option<&dyn Fn(f64) -> f64>) {
        let omega_at_start = self.engine_omega;
        let ratio = self.total_ratio();
        let rpm = self.rpm();
        let omega_e = js::max(50.0, self.engine_omega);
        let manual_clutch = !self.auto_clutch && !self.auto_shift;
        let idle_rpm = self.config.engine.idle_rpm;
        let stall_rpm = stall_speed_rpm(idle_rpm);
        let idle_omega = idle_rpm * RPM2RADS;
        let stall_omega = stall_rpm * RPM2RADS;
        let axle_omega = self.driven_omega();
        let wheel_side_rpm = (axle_omega * ratio).abs() * RADS2RPM;
        let wheel_side_forward_rpm = axle_omega * ratio * RADS2RPM;

        // Switching Auto clutch (or Auto gearbox) back on recovers a stalled engine immediately
        if !manual_clutch {
            self.engine_omega = self.stall.recover_if_auto(self.engine_omega, idle_omega);
        }

        // ---- Electric running on the pit lane (`ERSData.pitLaneElectric`)
        if let Some(pit_ev) = self.config.ers.pit_lane_electric.clone() {
            let on_pit = self.wheels.iter().filter(|w| w.ground.surface == SurfaceKind::Pitlane).count();
            let kmh_now = self.velocity.length() * 3.6;
            if on_pit < 2 {
                self.pit_ev_fired = false;
            }
            let max_charge = js::max(1.0, self.config.ers.ers_max_charge);
            if self.electric_only {
                let accel = (kmh_now - self.pit_ev_prev_kmh).abs() / 3.6 / js::max(1e-6, h);
                self.pit_ev_steady_s = if kmh_now >= pit_ev.cruise_kmh && accel < 0.6 { self.pit_ev_steady_s + h } else { 0.0 };
                let soc = self.ers_energy_j / max_charge;
                if self.pit_ev_steady_s >= pit_ev.cruise_s || kmh_now > pit_ev.max_kmh || soc <= pit_ev.min_soc {
                    self.pit_ev_fired = true;
                }
            }
            self.pit_ev_prev_kmh = kmh_now;
            let soc = self.ers_energy_j / max_charge;
            let was_electric = self.electric_only;
            // It begins only from a crawl (out of the box), never on a car arriving down the pit lane at speed
            self.electric_only = (was_electric || kmh_now < pit_ev.cruise_kmh)
                && on_pit >= 2
                && self.gear >= 0
                && !manual_clutch
                && !self.stall.stalled()
                && !self.pit_ev_fired
                && soc > pit_ev.min_soc
                && kmh_now <= pit_ev.max_kmh;
            if !self.electric_only {
                self.pit_ev_steady_s = 0.0;
            }
            // The engine fires: turned over by the wheels at speed, by its starter below its idle
            if was_electric && !self.electric_only && self.engine_omega < idle_omega {
                self.engine_omega = idle_omega;
            }
        } else {
            // An electric car (`ElectricDriveData.electricOnly`) has no engine to fire
            self.electric_only = self.config.electric_drive.as_ref().is_some_and(|ed| ed.electric_only == Some(true));
        }

        // An auto clutch never leaves its engine stopped
        if !manual_clutch && !self.electric_only && self.engine_omega < stall_omega {
            self.engine_omega = idle_omega;
        }

        // ---- clutch engagement
        let mut engage = 0.0;
        {
            let cl = &self.config.clutch;
            let gb = &self.config.gearbox;
            if self.gear != 0 {
                if manual_clutch {
                    // Full manual clutch: pedal through free play and a progressive bite zone to torque capacity
                    engage = clutch_pedal_engagement(inp.clutch.unwrap_or(0.0));
                    if cl.anti_stall == Some(true) && wheel_side_forward_rpm < idle_rpm {
                        let pedal = clamp(inp.throttle / 0.05, 0.0, 1.0);
                        let turning = smoothstep(wheel_side_forward_rpm, 0.7 * idle_rpm, idle_rpm);
                        let revs = smoothstep(rpm, stall_rpm, 0.5 * (stall_rpm + idle_rpm));
                        engage *= js::max(turning, js::min(pedal, revs));
                    }
                } else {
                    // Launch: in first gear the pedal moves the bite window up to end at the launch rpm
                    let mut bite_rpm = cl.bite_rpm;
                    if let Some(launch_rpm) = cl.launch_rpm
                        && self.gear.abs() == 1
                    {
                        let launch = clamp((inp.throttle - 0.2) / 0.6, 0.0, 1.0);
                        bite_rpm += launch * js::max(0.0, launch_rpm - cl.lock_rpm);
                    }
                    let lock_rpm = bite_rpm + (cl.lock_rpm - cl.bite_rpm);
                    let t = clamp((self.auto_clutch_rpm(rpm) - bite_rpm) / (lock_rpm - bite_rpm), 0.0, 1.0);
                    engage = if wheel_side_forward_rpm >= lock_rpm { 1.0 } else { t * t * (3.0 - 2.0 * t) };
                    // Anti-stall: off the pedal, with the wheels slower than idle, the auto-clutch lets go
                    if wheel_side_forward_rpm < idle_rpm {
                        let pedal = clamp(inp.throttle / 0.05, 0.0, 1.0);
                        let turning = smoothstep(wheel_side_forward_rpm, 0.7 * idle_rpm, idle_rpm);
                        engage *= js::max(pedal, turning);
                    }
                    // With the front brakes held, let the engine build revs before the automatic clutch bites.
                    if inp.burnout && wheel_side_forward_rpm < idle_rpm && self.clutch_engagement < 1.0 {
                        engage = if rpm >= BURNOUT_BITE * gb.gears.redline_rpm { 1.0 } else { 0.0 };
                    }
                    if let Some(c) = inp.clutch {
                        engage = js::min(engage, clamp(1.0 - c, 0.0, 1.0));
                    }
                }
                // A dog box between gears: the engine is free of the wheels
                if gb.upshift_neutral_s.is_some_and(|n| self.since_upshift_s < n) {
                    engage = 0.0;
                } else if self.electric_only {
                    // Running electric the motor turns with the gearbox
                    engage = 1.0;
                }
                // The control unit's clutch on an up-shift: let out over its release
                let v4_clutch_s = self.v4_upshift_clutch_s.filter(|_| self.model == PhysicsModel::V4);
                if let Some([release_s, home_s]) = v4_clutch_s.or(gb.upshift_clutch.as_ref().map(|uc| [uc.release_s, uc.home_s]))
                    && !self.electric_only
                    && self.since_upshift_s < home_s
                {
                    engage = js::min(engage, clamp((self.since_upshift_s - release_s) / js::max(1e-6, home_s - release_s), 0.0, 1.0));
                }
            }
        }

        // ---- manual-clutch stall & starter / bump-start recovery
        if manual_clutch {
            self.engine_omega = self.stall.step(&StallStepInput {
                dt: h,
                in_gear: self.gear != 0,
                engage,
                clutch_pedal: inp.clutch.unwrap_or(0.0),
                throttle: inp.throttle,
                engine_omega: self.engine_omega,
                wheel_side_forward_omega: axle_omega * ratio,
                idle_omega,
                stall_omega,
            });
        }
        let stalled = self.stall.stalled();

        // ---- ICE (with live Engine Torque Map 1..5)
        let redline_rpm = self.config.gearbox.gears.redline_rpm;
        let limiter_band_rpm = REV_LIMITER_BAND * redline_rpm;
        let limiter_share = clamp((redline_rpm - rpm) / limiter_band_rpm, 0.0, 1.0);
        let limiter_overrun = clamp((rpm - redline_rpm) / limiter_band_rpm, 0.0, 1.0);
        if limiter_share < 1.0 {
            self.limiter_timer = self.config.engine.limiter_cut_s;
        }
        let map_idx = clamp(js::round(self.engine_map), 1.0, 5.0);
        let engine_map_torque_scale = if map_idx.is_nan() {
            1.0
        } else {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let k = map_idx as usize - 1;
            ENGINE_MAP_TORQUE_SCALE[k]
        };
        let wet_pedal_blend = js::max(
            if self.config.engine.wet_pedal_map == Some(true) { self.wetness } else { 0.0 },
            if map_idx >= 4.0 { (map_idx - 3.0) * 0.35 } else { 0.0 },
        );
        let low_gear_wet_exp = if self.gear >= 1 && self.gear <= 4 { f64::from(5 - self.gear) * 0.065 * wet_pedal_blend } else { 0.0 };
        let base_exp = (if map_idx >= 3.0 { 1.0 + (map_idx - 2.0) * 0.12 } else { 1.0 }) + low_gear_wet_exp;
        let raw_throttle = if base_exp > 1.0 { js::pow(inp.throttle, base_exp) } else { inp.throttle };
        let mut plate = self.luts.throttle.evaluate(raw_throttle);
        // The blip of a down-shift opens the throttle on the free engine
        let dn = self.config.gearbox.downshift.clone();
        // An automatic's clutch waits for the engine to meet the gear, however late that is
        let wait_s = if self.v4_drive.rev_match { REV_MATCH_MAX_S } else { 0.0 };
        let downshifting =
            dn.as_ref().is_some_and(|dn| self.since_downshift_s < dn.clutch_home_s + wait_s && self.since_downshift_s < self.since_upshift_s);
        self.v4_drive.rev_match &= downshifting;
        if let Some(dn) = &dn
            && downshifting
            && let Some(blip) = &dn.blip
            && self.since_downshift_s < js::max(dn.neutral_s, dn.clutch_release_s) + wait_s
            && !stalled
        {
            let wanted = js::min((axle_omega * ratio).abs() * RADS2RPM, redline_rpm);
            let eng = &self.config.engine;
            let empties_s = eng.torque_response_s.as_ref().map_or(0.0, |r| r.fall) + 60.0 / js::max(rpm, idle_rpm);
            let still_gains = ((self.ice_plate * self.luts.power.evaluate(rpm) * 1000.0) / omega_e / eng.inertia) * empties_s * RADS2RPM;
            // What it still gains leaves the engine's friction out, so a blip that shuts by it can stop short of the
            // gear. An automatic with its clutch ready to bite keeps the throttle open until the engine is there
            let from = js::max(dn.neutral_s, dn.clutch_release_s);
            let short = self.v4_drive.rev_match && self.since_downshift_s >= from && rpm < (1.0 - REV_MATCH_NEAR) * wanted;
            if rpm + still_gains < wanted || short {
                let level = if self.v4_drive.rev_match { 1.0 } else { blip.level };
                plate = js::max(plate, level * js::min(1.0, self.since_downshift_s / js::max(1e-6, blip.rise_s)));
            }
        }
        // Air path: the plate the cylinders see trails the pedal's, plus one crank revolution
        if let Some(resp) = self.config.engine.torque_response_s.clone() {
            let tau = (if plate > self.ice_plate { resp.rise } else { resp.fall }) + 60.0 / js::max(rpm, idle_rpm);
            self.ice_plate += (plate - self.ice_plate) * js::min(1.0, h / tau);
        } else {
            self.ice_plate = plate;
        }
        if stalled {
            self.ice_plate = 0.0;
            plate = 0.0;
        } else {
            let idle_scale = if manual_clutch { smoothstep(rpm, stall_rpm, idle_rpm * 0.75) } else { 1.0 };
            let idle_floor = clamp((idle_rpm + 200.0 - rpm) / 800.0, 0.0, 0.15) * idle_scale;
            plate = js::max(self.ice_plate, idle_floor);
        }
        // A managed up-shift takes the drive away while it lasts
        let gb_upshift_cut_s = self.config.gearbox.upshift_cut_s;
        let shift_cut = gb_upshift_cut_s.is_some_and(|c| self.since_upshift_s < c);
        if shift_cut && self.config.gearbox.upshift_cut_lift == Some(true) {
            plate = 0.0;
        }
        // The traction control's cut: the engine's spark first on a hybrid under a shaft power limit
        let total_cut = if shift_cut { 1.0 } else { clamp(1.0 - inp.ignition_cut.unwrap_or(1.0), 0.0, 1.0) };
        let spark_first = self.config.ers.ers_max_deploy > 0.0 && self.config.engine.output_power_cap.is_some();
        let mut spark_share = 1.0 - total_cut;
        let mut motor_share = 1.0 - total_cut;
        if spark_first && !shift_cut && total_cut > 0.0 {
            let ice_nm = js::max(0.0, self.last_ice_drive_nm);
            let motor_nm = js::max(0.0, self.last_motor_drive_nm);
            let f = if ice_nm + motor_nm > 1.0 { js::min(SPARK_FIRST_MAX_MOTOR_SHARE, motor_nm / (ice_nm + motor_nm)) } else { 0.0 };
            spark_share = js::max(0.0, 1.0 - total_cut / (1.0 - f));
            motor_share = if total_cut <= 1.0 - f { 1.0 } else { js::max(0.0, (1.0 - total_cut) / js::max(1e-6, f)) };
        }
        // A motor whose torque demand may not vary fast (`ERSData.mguDemandFilter`)
        if let Some(mgu_filter) = self.config.ers.mgu_demand_filter.clone() {
            let slow = inp.throttle > 0.1
                && inp.brake < 0.02
                && !shift_cut
                && self.shift_timer <= 0.0
                && self.velocity.length() * 3.6 < mgu_filter.below_kmh
                && self.last_ice_drive_nm + self.last_motor_drive_nm > 0.0;
            self.mgu_share_filtered = if slow {
                self.mgu_share_filtered + (motor_share - self.mgu_share_filtered) * (1.0 - det64::exp(-2.0 * PI * mgu_filter.max_hz * h))
            } else {
                motor_share
            };
            motor_share = self.mgu_share_filtered;
        }
        // V4: after an up-shift a dog box's drive comes back over a ramp, the engine's and the motor's together
        let back = self.v4_upshift_share();
        spark_share = js::min(spark_share, back);
        motor_share = js::min(motor_share, back);
        // Turbo lag
        let mut boost_share = 1.0;
        let mut lag_share = 0.0;
        if let Some(turbo) = self.config.engine.turbo.as_ref()
            && self.turbocharged
        {
            let wg_scale = clamp(self.turbo_wastegate_scale, 0.4, 1.0);
            let wg_cap = turbo.max_boost * wg_scale;
            let extra = self.config.engine.extra_turbos.as_deref().unwrap_or(&[]);
            if !extra.is_empty() {
                if turbo.throttle_in_boost_law == Some(true) {
                    let mut full_boost = turbo_steady_boost(turbo, rpm);
                    let asked0 = js::min(wg_cap, turbo_boost_asked(turbo, rpm, plate));
                    let mut asked_boost = asked0;
                    let mut live_boost = js::min(self.turbo_boost, asked0);
                    for (i, et) in extra.iter().enumerate() {
                        full_boost += turbo_steady_boost(et, rpm);
                        let asked_i = js::min(et.max_boost * wg_scale, turbo_boost_asked(et, rpm, plate));
                        asked_boost += asked_i;
                        live_boost += js::min(self.extra_turbo_boosts[i], asked_i);
                    }
                    let full = 1.0 + full_boost;
                    boost_share = (1.0 + live_boost) / full;
                    lag_share = js::max(0.0, asked_boost - live_boost) / full;
                } else {
                    let mut full_steady = turbo_steady_boost(turbo, rpm);
                    let target0 = js::min(wg_cap, full_steady * plate);
                    let mut target_boost = target0;
                    let mut live_boost = js::min(self.turbo_boost, target0);
                    for (i, et) in extra.iter().enumerate() {
                        let steady_i = turbo_steady_boost(et, rpm);
                        full_steady += steady_i;
                        let target_i = js::min(et.max_boost * wg_scale, steady_i * plate);
                        target_boost += target_i;
                        live_boost += js::min(self.extra_turbo_boosts[i], target_i);
                    }
                    boost_share = js::min(1.0, (1.0 + live_boost) / (1.0 + full_steady * plate));
                    lag_share = js::max(0.0, target_boost - live_boost) / (1.0 + full_steady * plate);
                }
            } else if turbo.throttle_in_boost_law == Some(true) {
                let full = 1.0 + turbo_steady_boost(turbo, rpm);
                let asked = js::min(wg_cap, turbo_boost_asked(turbo, rpm, plate));
                boost_share = (1.0 + js::min(self.turbo_boost, asked)) / full;
                lag_share = js::max(0.0, asked - self.turbo_boost) / full;
            } else {
                let full_steady = turbo_steady_boost(turbo, rpm);
                let target = js::min(wg_cap, full_steady * plate);
                boost_share = js::min(1.0, (1.0 + js::min(self.turbo_boost, target)) / (1.0 + full_steady * plate));
                lag_share = js::max(0.0, target - self.turbo_boost) / (1.0 + full_steady * plate);
            }
        }
        // Thin air costs the engine a share of what it costs the wings
        let air_share = match self.config.engine.air_density_sensitivity {
            Some(s) if s != 0.0 && !s.is_nan() => 1.0 + s * (self.air_density / self.config.aero.air_density - 1.0),
            _ => 1.0,
        };
        // Ram air
        let mut ram_share = 1.0;
        if let Some(g) = self.config.engine.ram_air_gain_per_kpa
            && g != 0.0
            && !g.is_nan()
        {
            let mut air = self.velocity;
            air.sub(self.wind_world);
            let v_air = js::max(0.0, air.dot(self.ez));
            ram_share = 1.0 + g * ((0.5 * self.air_density * v_air * v_air) / 1000.0);
        }
        // Combustion torque at the full spark, and what the traction cut leaves of it
        let lug_scale = if stalled {
            0.0
        } else if manual_clutch && rpm < stall_rpm {
            clamp(rpm / stall_rpm, 0.0, 1.0)
        } else {
            1.0
        };
        let gear_torque_scale = match &self.luts.torque_by_gear {
            Some(l) if self.gear > 0 => l.evaluate(f64::from(self.gear)),
            _ => 1.0,
        };
        let t_combustion_max = (limiter_share
            * lug_scale
            * gear_torque_scale
            * self.luts.power.evaluate(rpm)
            * engine_map_torque_scale
            * air_share
            * ram_share
            * self.coolant_derate()
            * 1000.0)
            / omega_e;
        let t_combustion_full = plate * t_combustion_max;
        let t_combustion = t_combustion_full * spark_share;
        let coast_spin_scale = if stalled { clamp(self.engine_omega / 30.0, 0.0, 1.0) } else { 1.0 };
        let mode = self.config.performance_modes.get(self.performance_mode);
        let coast_nm = self.luts.coast.evaluate(rpm);
        let t_coast =
            js::max(1.0 - plate, limiter_overrun) * coast_nm * mode.coast_torque_scale * self.engine_braking_scale * coast_spin_scale;
        // V4's dog boxes: the open plate's cylinders that don't fire (a shift's or the traction control's cut, the
        // limiter's) drag too, past what the overrun over the limiter already takes. The power curve holds the firing
        // ones' drag. No mode or dial changes it: those work on a shut throttle
        let unfired_nm = if self.v4_dog_box() {
            let overrun_nm = (js::max(1.0 - plate, limiter_overrun) - (1.0 - plate)) * coast_nm;
            js::max(0.0, plate * open_throttle_drag_nm(coast_nm, self.v4_engine_size_l) - overrun_nm) * coast_spin_scale
        } else {
            0.0
        };
        let mut t_ice = t_combustion * boost_share - t_coast - unfired_nm * (1.0 - limiter_share * spark_share);
        // The same at the full spark, for the next step's spark-first split
        let mut t_ice_uncut = t_combustion_full * boost_share - t_coast - unfired_nm * (1.0 - limiter_share);
        // Crank torque the lag costs, which the MGU-K may fill below
        let mut turbo_deficit = t_combustion * lag_share;
        let shift_torque_fraction = self.config.gearbox.shift_torque_fraction;
        if self.shift_timer > 0.0 && t_ice > 0.0 && !downshifting {
            t_ice *= shift_torque_fraction;
            turbo_deficit *= shift_torque_fraction;
        }
        if self.shift_timer > 0.0 && t_ice_uncut > 0.0 && !downshifting {
            t_ice_uncut *= shift_torque_fraction;
        }
        if t_ice > 0.0 {
            t_ice *= self.power_mult();
        }
        if t_ice_uncut > 0.0 {
            t_ice_uncut *= self.power_mult();
        }
        // The engine off: no combustion, and declutched it drags nothing either
        if self.electric_only {
            t_ice = 0.0;
            t_ice_uncut = 0.0;
            turbo_deficit = 0.0;
        }

        // A down-shift: free between gears, then the clutch comes home over its ramp
        if let Some(dn) = &dn
            && self.gear != 0
            && downshifting
        {
            let from = js::max(dn.neutral_s, dn.clutch_release_s);
            if self.since_downshift_s >= from && (rpm - wheel_side_rpm).abs() < REV_MATCH_NEAR * js::max(rpm, wheel_side_rpm) {
                self.since_downshift_s = js::max(self.since_downshift_s, dn.clutch_home_s);
                self.v4_drive.rev_match = false;
            } else {
                let late = self.since_downshift_s - from - wait_s;
                let home = if late < 0.0 { 0.0 } else { late / js::max(1e-6, dn.clutch_home_s - from) };
                engage = js::min(engage, home);
            }
        }
        self.clutch_engagement = engage;
        self.clutch_slip_norm = if self.gear != 0 && engage > 0.02 && engage < 0.99 {
            clamp((self.engine_omega - axle_omega * ratio).abs() / js::max(50.0, idle_rpm * RPM2RADS), 0.0, 1.0)
        } else {
            0.0
        };
        let mut clutch_cap = self.config.clutch.max_torque_nm * engage;
        // V4: a control unit that slips the clutch on an up-shift, until the engine turns with the new gear
        if self.v4_drive.upshift_slips
            && let Some(nm) = self.v4_upshift_clutch_nm
        {
            let between = self.config.gearbox.upshift_neutral_s.is_some_and(|n| self.since_upshift_s < n);
            if !between && rpm <= (1.0 + REV_MATCH_NEAR) * wheel_side_rpm {
                self.v4_drive.upshift_slips = false;
            } else {
                clutch_cap = js::min(clutch_cap, nm);
            }
        }

        // ---- MGU-K (crank torque, + deploy / − harvest) & MGU-H
        let ers_max_charge = self.config.ers.ers_max_charge;
        let soc = self.ers_energy_j / ers_max_charge;
        let speed_kmh = self.velocity.length() * 3.6;
        let top_gear = usize::try_from(self.gear).is_ok_and(|g| g == self.config.gearbox.ratios.len());
        let f12025 = self.config.ers.regulations == Some(ErsRegulations::Rules2025);
        let lockout_kmh = self.config.ers.standing_start_lockout_kmh.unwrap_or(0.0);
        if lockout_kmh > 0.0 {
            if speed_kmh >= lockout_kmh {
                self.standing_start_lockout = false;
            } else if speed_kmh < 1.5 && inp.brake > 0.2 {
                self.standing_start_lockout = true;
            }
        }
        let mut p_k = 0.0;
        // The ECU may deploy now: the MGU-K then also fills the torque the turbo lag costs
        let mut deploy_allowed = false;
        // A lift's harvest in every gear (W)
        let mut lift_w = 0.0;
        // The 2026 rules' control ran this step
        let mut ers_stepped = false;
        // What the brake pedal asks the MGU-K to recover, before the lap's recharge limit (W)
        let mut brake_want_w = 0.0;
        let every_gear = self.config.ers.lift_harvest_every_gear.clone();
        let coupled = engage > 0.9 && self.gear > 0 && !stalled;
        // MGU-H electrical power harvested from the exhaust (W)
        let mut p_mgu_h = 0.0;
        if let (Some(mgu_h), Some(l)) = (self.config.ers.mgu_h.as_ref(), self.luts.mgu_h_harvest.as_ref())
            && coupled
            && !shift_cut
            && self.limiter_timer <= 0.0
            && plate > 0.15
        {
            p_mgu_h = mgu_h.max_harvest_w * l.evaluate(rpm) * clamp((plate - 0.15) / 0.85, 0.0, 1.0);
        }
        self.mgu_h_power_w = p_mgu_h;
        let has_ed = self.config.electric_drive.is_some();
        let mi = mode_index(self.performance_mode);
        let gear_f = f64::from(self.gear);
        if coupled && !has_ed {
            let ers = &self.config.ers;
            if every_gear.is_some() && inp.throttle < ers.lift_throttle {
                lift_w = ers.top_gear_lift_harvest_w * mode.lift_harvest_scale * (1.0 - inp.throttle / ers.lift_throttle);
            }
            let dials = self.config.hybrid_dials.as_ref();
            if inp.brake > 0.05 {
                let harvest_cap_w =
                    if let Some(r) = self.regen_kw { js::min(ers.max_harvest_w, r * 1000.0) } else { ers.max_harvest_w * mode.brake_harvest_scale };
                p_k = -harvest_cap_w * js::min(1.0, inp.brake * 3.0);
                brake_want_w = -p_k;
            } else if self.electric_only {
                // Electric running: the motor's whole output on the throttle while the store lasts
                if inp.throttle > 0.02 && self.ers_energy_j > 0.0 {
                    deploy_allowed = true;
                    p_k = ers.ers_max_deploy * inp.throttle;
                }
            } else if let (Some(dials), Some(mdk)) = (dials, self.motor_deploy_kw) {
                // The deploy dial
                if inp.throttle > 0.05 && speed_kmh >= dials.min_deploy_speed_kmh && self.ers_energy_j > 0.0 && mdk > 0.0 {
                    deploy_allowed = true;
                    p_k = js::min(ers.ers_max_deploy, mdk * 1000.0) * self.luts.deploy_vs_gear.evaluate(gear_f) * inp.throttle;
                }
            } else if lift_w > 0.0 {
                p_k = -lift_w;
            } else if every_gear.is_none() && top_gear && inp.throttle < ers.lift_throttle {
                p_k = -ers.top_gear_lift_harvest_w * mode.lift_harvest_scale;
            } else if top_gear && inp.throttle > 0.95 && mode.top_gear_clip_harvest_w > 0.0 {
                p_k = -mode.top_gear_clip_harvest_w;
            } else if inp.throttle > 0.05
                && inp.throttle < 0.9
                && mode.part_throttle_harvest_w > 0.0
                && !(self.ers2026.is_some() && self.ers_boost && !self.ers_low_grip)
            {
                p_k = -mode.part_throttle_harvest_w;
            } else if self.ers2026.is_some()
                && ers.run_up == Some(ErsRunUp::Idle)
                && self.ers_run_up_from_m.is_some_and(|from| self.track_progress.is_finite() && self.track_progress * self.lap_length_m >= from)
            {
                // A hot lap's run-up: nothing deployed or superclipped, the control released
            } else if self.ers2026.is_some() && inp.throttle > 0.05 {
                // The 2026 F1 rules (ers_2026.rs)
                let em = self.luts.management[mi].as_ref();
                let soc_n = clamp(soc, 0.0, 1.0);
                let circuit = self.ers_circuit.as_ref();
                let lap_s = if self.track_progress.is_finite() && self.lap_length_m > 0.0 { self.track_progress * self.lap_length_m } else { -1.0 };
                let big_cut_w = match circuit {
                    Some(c) if lap_s >= 0.0 => self.ers_big_cut_w(c, lap_s),
                    _ => 0.0,
                };
                let boost_deploy_frac = if self.ers_boost && !self.ers_low_grip { 1.0 } else { mode.deploy_fraction };
                let race = self.ers_session == EnergySession::Race;
                // In a Low Grip race the specified sectors impose a cut of at least 250 kW (C5.12.4)
                let min_cut_w = if race && self.ers_low_grip && big_cut_w > 0.0 { LOW_GRIP_MIN_CUT_W } else { 0.0 };
                let input = ErsStepInput {
                    h,
                    speed_kmh,
                    throttle: inp.throttle,
                    shifting: shift_cut || self.shift_timer > 0.0,
                    soc,
                    overtake: self.ers_overtake,
                    overtake_share: self.ers_overtake_share,
                    boost: self.ers_boost,
                    boost_capped: race,
                    boost_hold_only: self.ers_low_grip,
                    curves: circuit.map_or(ErsCurveSet::Base, |c| c.curves),
                    alt1_sector: circuit.is_some_and(|c| race && lap_s >= 0.0 && c.alt1.iter().any(|w| in_stretch(lap_s, w))),
                    cut_step_w: js::max(F1_2026_ERS.limit_step_w, big_cut_w),
                    cut_rate_wps: circuit.map_or(F1_2026_ERS.limit_rate_wps, |c| c.cut_rate_wps),
                    reset_sector: circuit.is_some_and(|c| lap_s >= 0.0 && self.ers_reset_sector(c, lap_s)),
                    share: boost_deploy_frac * self.luts.deploy_vs_speed[mi].evaluate(speed_kmh) * self.luts.deploy_vs_gear.evaluate(gear_f),
                    fill_share: boost_deploy_frac * self.luts.deploy_vs_gear.evaluate(gear_f),
                    value_s_per_mj: ers_value_s_per_mj(speed_kmh / 3.6, self.ers_brake_ahead_m(brake_ahead), self.total_mass_kg),
                    deploy_above_s_per_mj: em.map_or(f64::NAN, |m| m.deploy_above.evaluate(soc_n)),
                    superclip_below_s_per_mj: em.map_or(0.0, |m| m.superclip_below.evaluate(soc_n)),
                    superclip_room_j: self.superclip_room_j(),
                    slow_below_kmh: match circuit {
                        Some(c) if lap_s >= 0.0 => c.speed_threshold_kmh(lap_s),
                        _ => F1_2026_ERS.limit_free_below_kmh,
                    },
                    min_cut_w,
                    demand_ramps_through_shift: self.model == PhysicsModel::V4,
                };
                let (deploy_eff, harvest_eff) = (ers.deploy_efficiency, ers.harvest_efficiency);
                let e26 = self.ers2026.as_mut().expect("ers2026");
                let dc = e26.step(&input);
                ers_stepped = true;
                // The motor may fill the turbo's lag wherever the management deploys
                deploy_allowed = e26.fill_ceiling_w > 0.0;
                if dc > 0.0 {
                    p_k = dc * deploy_eff;
                } else if dc < 0.0 {
                    p_k = dc / harvest_eff;
                }
            } else if f12025 && inp.throttle > 0.05 && !self.standing_start_lockout && mode.deploy_fraction > 0.0 {
                let es_can_deploy = soc > mode.soc_floor && self.lap_deploy_j < ers.deploy_per_lap_j;
                let want_k = ers.ers_max_deploy
                    * mode.deploy_fraction
                    * self.luts.deploy_vs_speed[mi].evaluate(speed_kmh)
                    * self.luts.deploy_vs_gear.evaluate(gear_f)
                    * inp.throttle;
                if es_can_deploy {
                    deploy_allowed = true;
                    p_k = want_k;
                } else if p_mgu_h > 0.0 {
                    // Direct MGU-H → MGU-K stays unrestricted
                    deploy_allowed = true;
                    p_k = js::min(want_k, p_mgu_h * ers.deploy_efficiency);
                }
            } else if !f12025
                && inp.throttle > 0.05
                && !self.standing_start_lockout
                && soc > mode.soc_floor
                && self.lap_deploy_j < ers.deploy_per_lap_j
            {
                deploy_allowed = mode.deploy_fraction > 0.0;
                p_k = ers.ers_max_deploy
                    * mode.deploy_fraction
                    * self.luts.deploy_vs_speed[mi].evaluate(speed_kmh)
                    * self.luts.deploy_vs_gear.evaluate(gear_f)
                    * inp.throttle;
            }
            if p_k < 0.0 && self.wetness > 0.0 {
                let wet_clip =
                    js::max(0.35, (1.0 - 0.32 * self.wetness) * (1.0 - 0.18 * js::min(1.5, self.telemetry.lat_g.abs()) * self.wetness));
                p_k *= wet_clip;
                lift_w *= wet_clip;
            }
            if p_k < 0.0 && (soc >= 1.0 || self.lap_harvest_j >= self.ers_recharge_limit_j()) {
                p_k = 0.0;
                lift_w = 0.0;
            }
        }
        if !ers_stepped && let Some(e26) = self.ers2026.as_mut() {
            e26.release();
        }

        // ---- brake bias (brake-by-wire + live-tunable dynamic brake migration)
        let by_wire = self.config.brakes.brake_by_wire != Some(false);
        let mig_amount = self.live_brake_migration_amount;
        let (mig_ramp_start, mig_exponent) = self.config.brakes.migration.as_ref().map_or((0.0, 1.0), |m| (m.ramp_start, m.exponent.unwrap_or(1.0)));
        let base_bias = self.brake_bias();
        self.dynamic_brake_bias =
            if by_wire || mig_amount > 0.0 { compute_dynamic_brake_migration(base_bias, inp.brake, mig_amount, mig_ramp_start, mig_exponent) } else { base_bias };
        let bias = self.dynamic_brake_bias;
        let gb_efficiency = self.config.gearbox.efficiency;
        let br_max_torque_nm = self.config.brakes.max_torque_nm;

        // V4: an ABS lets go of the axle, the motor's braking with the discs'
        let harvest_hold = match inp.brake_wheel_scale {
            Some(s) if self.model == PhysicsModel::V4 && by_wire && inp.brake > 0.05 => {
                let [dl, dr] = self.driven_wheels;
                abs_hold(inp.brake, [s[dl], s[dr]], [self.wheels[dl].brake_pressure, self.wheels[dr].brake_pressure])
            }
            _ => 1.0,
        };
        let mut t_k = 0.0;
        // Under the 2026 rules the motor's torque is sized on the engine speed this step ends at
        let k_omega = if self.ers2026.is_some() { omega_e + js::max(0.0, self.ers_omega_step) } else { omega_e };
        if p_k > 0.0 {
            t_k = js::min(p_k / k_omega, self.luts.mguk_deploy.evaluate(rpm)) * motor_share;
        } else if p_k < 0.0 {
            let mut cap = self.luts.mguk_harvest.evaluate(rpm);
            // On the pedal the brake-by-wire never lets the drivetrain brake the rear axle past its share of the demand
            if inp.brake > 0.05 && by_wire && ratio != 0.0 {
                let rear_demand = 2.0 * inp.brake * br_max_torque_nm * (1.0 - bias) * harvest_hold;
                cap = js::min(cap, js::max(0.0, rear_demand / (ratio.abs() * gb_efficiency) - js::max(0.0, -t_ice)));
            }
            t_k = -js::min(-p_k / omega_e, cap);
            // A lift's harvest under its ceiling at the axle
            if let Some(eg) = &every_gear
                && lift_w > 0.0
                && ratio != 0.0
            {
                let lift = js::min(js::min(lift_w / omega_e, self.luts.mguk_harvest.evaluate(rpm)), eg.max_axle_torque_nm / ratio.abs()) * harvest_hold;
                t_k = if inp.brake > 0.05 { js::min(t_k, -lift) } else { -lift };
            }
        }
        // A hybrid's or an electric car's own drive (`ElectricDriveData`), the motor at the gearbox
        let mut ed_held = 0.0;
        let mut has_ed_axle = false;
        let mut has_acct = false;
        let mut ac_recovery = 0.0;
        let mut ac_drain = 0.0;
        let mut ac_axle_share = 0.0;
        let mut ed_deploy_nm = 0.0;
        let mut ed_gen_nm = 0.0;
        if let Some(ed) = self.config.electric_drive.as_ref() {
            let ed_mode = ed.modes.get(self.electric_drive_mode).or_else(|| ed.modes.first());
            has_ed_axle = ed_mode.is_some_and(|m| m.axle.is_some());
            let acct = ed.accounting.as_ref();
            has_acct = acct.is_some();
            ac_recovery = acct.map_or(0.0, |a| clamp(a.recovery.unwrap_or(AC_RECOVERY), 0.0, 1.0));
            let ed_soc = self.ers_energy_j / ers_max_charge;
            let engine_charge_w = ed_mode.and_then(|m| m.engine_charge_w).unwrap_or(0.0);
            let hold_charge = ed_mode.and_then(|m| m.hold_charge).unwrap_or(ED_HOLD_CHARGE);
            // A mode that holds the charge eases its motors off below its hold charge
            let hold = if engine_charge_w > 0.0 { hold_charge } else { 0.0 };
            let sustain = if hold > 0.0 { clamp((ed_soc - (hold - ED_HOLD_BAND)) / ED_HOLD_BAND, 0.0, 1.0) } else { 1.0 };
            let in_ration = ed.deploy_per_lap_j.is_none_or(|r| self.lap_deploy_j < r);
            ed_held = clamp(ed_soc / E_AXLE_FADE_CHARGE, 0.0, 1.0) * sustain * (if in_ration { 1.0 } else { 0.0 });
            let luts = self.delivery_luts.get(self.electric_drive_mode).or_else(|| self.delivery_luts.first()).expect("delivery luts");
            let coupled_ed = engage > 0.9 && self.gear != 0 && !stalled;
            // The engine may charge: at part throttle, off the brakes, the battery short of full
            let can_charge = ed_mode.is_some()
                && engine_charge_w > 0.0
                && !self.electric_only
                && ed_soc < 1.0
                && inp.throttle > 0.05
                && inp.throttle < 0.95
                && inp.brake <= 0.05
                && omega_e > 1.0;
            let charge_first = can_charge && ed_soc < hold_charge;
            if let (Some(acct), Some(ed_mode)) = (acct, ed_mode) {
                // Both motors' delivery controls every step, their filters running whatever the car does
                let button = acct.button_override == Some(true) && self.electric_drive_button;
                let mut crank_f = self.crank_delivery_filter;
                let mut axle_f = self.axle_delivery_filter;
                let u_crank = ed_mode.crank.as_ref().map_or(0.0, |c| self.delivery_share(c, &luts.crank, &mut crank_f, inp, speed_kmh, rpm, h));
                let u_axle = ed_mode.axle.as_ref().map_or(0.0, |c| self.delivery_share(c, &luts.axle, &mut axle_f, inp, speed_kmh, rpm, h));
                let mut u = if button { 1.0 } else { u_crank };
                let mut u_f = if button { 1.0 } else { u_axle };
                if ed_soc <= 0.0 || !in_ration || self.electric_drive_pit_limited || charge_first {
                    u = 0.0;
                    u_f = 0.0;
                }
                if self.gear <= 0 || limiter_overrun >= 1.0 || !coupled_ed {
                    u = 0.0;
                }
                if self.gear <= 0 || self.luts.e_axle.is_none() {
                    u_f = 0.0;
                }
                u *= sustain;
                u_f *= sustain;
                // Each drains the battery by its share over its discharge time
                let axle_part = match acct.axle_discharge_s {
                    Some(d) if d != 0.0 && !d.is_nan() => u_f / d,
                    _ => 0.0,
                };
                let need = (u / js::max(1e-6, acct.crank_discharge_s) + axle_part) * h;
                if need > ed_soc && need > 0.0 {
                    let k = js::max(0.0, ed_soc) / need;
                    u *= k;
                    u_f *= k;
                }
                ac_drain = js::min(need, js::max(0.0, ed_soc));
                ac_axle_share = u_f;
                ed_deploy_nm = u * js::max(0.0, self.luts.mguk_deploy.evaluate(rpm)) * motor_share;
                t_k = ed_deploy_nm;
                // Its coast drag, short of a full battery in gear
                if ed_soc < 1.0 && self.gear != 0 && rpm > idle_rpm {
                    t_k -= (1.0 - plate) * js::max(0.0, self.luts.mguk_harvest.evaluate(rpm)) * engage * ac_recovery;
                }
                if can_charge && u <= 0.0 {
                    let room = js::max(0.0, (1.0 - plate) * t_combustion_max * boost_share);
                    let gen_nm = js::min(js::min(engine_charge_w / omega_e, js::max(0.0, self.luts.mguk_deploy.evaluate(rpm))), room);
                    if gen_nm > 0.0 {
                        t_ice += gen_nm;
                        t_ice_uncut += gen_nm;
                        t_k -= gen_nm;
                        ed_gen_nm = gen_nm;
                    }
                }
                self.crank_delivery_filter = crank_f;
                self.axle_delivery_filter = axle_f;
            } else if let Some(ed_mode) = ed_mode
                && coupled_ed
            {
                let mut crank_f = self.crank_delivery_filter;
                let share = match &ed_mode.crank {
                    Some(c) if inp.throttle > 0.0 => self.delivery_share(c, &luts.crank, &mut crank_f, inp, speed_kmh, rpm, h),
                    _ => 0.0,
                };
                self.crank_delivery_filter = crank_f;
                if share > 0.0 && !charge_first {
                    t_k = share * js::max(0.0, self.luts.mguk_deploy.evaluate(rpm)) * ed_held * motor_share;
                    ed_deploy_nm = t_k;
                } else if inp.throttle <= 0.05 && inp.brake <= 0.05 && ed_soc < 1.0 {
                    t_k = -js::max(0.0, self.luts.mguk_harvest.evaluate(rpm));
                } else if can_charge {
                    // The engine's torque short of its full at this rpm is what it can make up
                    let room = js::max(0.0, (1.0 - plate) * t_combustion_max * boost_share);
                    let gen_nm = js::min(js::min(engine_charge_w / omega_e, js::max(0.0, self.luts.mguk_deploy.evaluate(rpm))), room);
                    if gen_nm > 0.0 {
                        t_ice += gen_nm;
                        t_ice_uncut += gen_nm;
                        t_k = -gen_nm;
                    }
                }
            }
        }
        // 2026 ICE-to-MGU-K torque arbitration (C5.2.5 / C5.2.10 i): the ICE runs above the driver's demand and the
        // MGU-K absorbs the exact surplus; the net crank torque is unchanged
        self.ice_arb_plate = self.ice_plate;
        if self.ers2026.is_some()
            && !has_ed
            && coupled
            && !shift_cut
            && self.shift_timer <= 0.0
            && !downshifting
            && self.limiter_timer <= 0.0
            && spark_share >= 0.99
            && !(self.ers_boost && !self.ers_low_grip)
            && soc < 0.99
            && self.lap_harvest_j < self.ers_recharge_limit_j()
            && rpm > idle_rpm + 800.0
        {
            let ers = &self.config.ers;
            let mut arb_weight = 0.0;
            let soc_need = 1.0 - smoothstep(soc, 0.7, 0.92);
            if inp.brake > 0.05 {
                arb_weight = 0.85 * soc_need * smoothstep(rpm, idle_rpm + 800.0, 7500.0);
            } else if inp.throttle > 0.05 && inp.throttle < DEPLOY_THROTTLE_START && p_k >= 0.0 && !(top_gear && inp.throttle < ers.lift_throttle) {
                arb_weight = 0.9 * soc_need * smoothstep(inp.throttle, 0.05, 0.15) * (1.0 - smoothstep(inp.throttle, 0.45, DEPLOY_THROTTLE_START));
            } else if inp.throttle > 0.05 && inp.throttle < 0.9 && mode.part_throttle_harvest_w > 0.0 && p_k < 0.0 {
                arb_weight = smoothstep(inp.throttle, 0.05, 0.15) * (1.0 - smoothstep(inp.throttle, 0.75, 0.9));
            }
            if arb_weight > 0.0 {
                let wet_scale = if self.wetness > 0.0 {
                    js::max(0.35, (1.0 - 0.32 * self.wetness) * (1.0 - 0.18 * js::min(1.5, self.telemetry.lat_g.abs()) * self.wetness))
                } else {
                    1.0
                };
                let mguk_max_nm = self.luts.mguk_harvest.evaluate(rpm) * wet_scale;
                let mguk_headroom_nm = js::max(0.0, mguk_max_nm - js::max(0.0, -t_k));
                // Only from the lap's recharge budget left after reserving the braking zones to come
                let arb_budget_j = if self.track_progress.is_finite() && self.lap_length_m > 0.0 {
                    self.superclip_room_j()
                } else {
                    js::max(0.0, self.ers_recharge_limit_j() - self.lap_harvest_j)
                };
                let e_room_j = js::min(ers.ers_max_charge - self.ers_energy_j, arb_budget_j);
                let room_max_nm = e_room_j / js::max(1e-6, ers.harvest_efficiency * h * omega_e);
                let room_headroom_nm = js::max(0.0, room_max_nm - js::max(0.0, -t_k));
                let mut arb_live_boost = self.turbo_boost;
                let turbo = self.config.engine.turbo.as_ref();
                let mut arb_steady_boost = turbo.map_or(0.0, |t| turbo_steady_boost(t, rpm));
                if let Some(extra) = self.config.engine.extra_turbos.as_ref() {
                    for (i, et) in extra.iter().enumerate() {
                        arb_live_boost += self.extra_turbo_boosts[i];
                        arb_steady_boost += turbo_steady_boost(et, rpm);
                    }
                }
                let arb_boost_share =
                    if turbo.is_some() && self.turbocharged { js::min(1.0, (1.0 + arb_live_boost) / (1.0 + arb_steady_boost)) } else { 1.0 };
                let t_ice_cap_nm = t_combustion_max * spark_share * arb_boost_share * self.power_mult();
                let ice_headroom_nm = js::max(0.0, t_ice_cap_nm - t_ice);
                let t_arb = js::min(js::min(mguk_headroom_nm, room_headroom_nm), ice_headroom_nm) * arb_weight;
                if t_arb > 0.0 {
                    t_ice += t_arb;
                    t_ice_uncut += t_arb;
                    t_k -= t_arb;
                    if t_combustion_max > 1.0 {
                        self.ice_arb_plate = clamp(plate + t_arb / t_combustion_max, self.ice_plate, 1.0);
                    }
                }
            }
        }
        // Torque fill: the MGU-K makes up the torque the turbo's lag costs
        if deploy_allowed && turbo_deficit > 0.0 {
            let ers = &self.config.ers;
            let deploy_cap_w = self.motor_deploy_kw.map_or(ers.ers_max_deploy, |k| js::min(ers.ers_max_deploy, k * 1000.0));
            let fill_w = match self.ers2026.as_ref() {
                Some(e) => e.fill_ceiling_w * ers.deploy_efficiency,
                None => deploy_cap_w * self.luts.deploy_vs_gear.evaluate(gear_f),
            };
            let fill_cap = js::min(self.luts.mguk_deploy.evaluate(rpm), fill_w / k_omega);
            t_k = js::max(t_k, js::min(fill_cap * motor_share, t_k + turbo_deficit));
        }
        // The limiter takes the motor's drive away with the engine's; so does damage that puts the car out
        if t_k > 0.0 {
            t_k *= limiter_share * self.power_mult();
        }
        // A regulated limit on the power at the driven shafts (`EngineData.outputPowerCap`)
        let mut t_k_uncut = if motor_share > 0.05 { js::max(0.0, t_k) / motor_share } else { self.last_motor_drive_nm };
        if let Some(power_cap) = self.luts.power_cap.as_ref() {
            let speed_share = self.luts.power_cap_vs_speed.as_ref().map_or(1.0, |l| l.evaluate(speed_kmh));
            let d_omega_pos = js::max(0.0, self.power_cap_omega_step);
            let rpm_ahead = (omega_e + d_omega_pos * SUBSTEPS as f64) * RADS2RPM;
            let cap_w = js::min(power_cap.evaluate(rpm), power_cap.evaluate(rpm_ahead)) * speed_share * 1000.0;
            let cap_nm = cap_w / ((omega_e + d_omega_pos) * gb_efficiency);
            let soc_target = self.config.hybrid_dials.as_ref().and_then(|d| d.soc_target).unwrap_or(0.5);
            let motor_gives_way = self.motor_deploy_kw.is_some() && soc < soc_target;
            (t_ice, t_k) = under_shaft_limit(t_ice, t_k, cap_nm, motor_gives_way);
            (t_ice_uncut, t_k_uncut) = under_shaft_limit(t_ice_uncut, t_k_uncut, cap_nm, false);
        }
        self.mguk_torque = t_k;
        self.last_ice_drive_nm = t_ice_uncut;
        self.last_motor_drive_nm = t_k_uncut;
        self.step_ice_power_sum_w += js::max(0.0, t_ice * omega_e);
        self.step_shaft_power_sum_w += js::max(0.0, (t_ice + t_k) * omega_e * gb_efficiency * engage);
        self.step_power_samples += 1;

        // ---- brakes (physical brake pad μ(T))
        let crank_brake = js::max(0.0, -(t_ice + t_k));
        let acct = self.config.electric_drive.as_ref().and_then(|ed| ed.accounting.as_ref());
        let rear_correction = acct.and_then(|a| a.brake_rear_correction_nm);
        let correction_set = rear_correction.is_some_and(|c| c != 0.0 && !c.is_nan());
        // The solver hands a braking crank's torque on whole (`t_driveline` below): V4 takes all of it off the discs
        let brake_eff = if self.model == PhysicsModel::V4 { 1.0 } else { gb_efficiency };
        let drive_brake = if (inp.brake > 0.05 || lift_w > 0.0) && by_wire && !correction_set {
            (crank_brake * engage * ratio.abs() * brake_eff) / 2.0
        } else {
            0.0
        };
        let [dl, dr] = self.driven_wheels;
        // V4: a brake-by-wire's rear discs also make up the torque that slows the engine with the car
        let mut engine_spin_nm = 0.0;
        if self.model == PhysicsModel::V4 && by_wire && !correction_set {
            let shifting = self.shift_timer > 0.0 || shift_cut || downshifting;
            let spin = self.v4_drive.engine_spin.step(
                h,
                &SpinInput {
                    decel_ms2: -self.telemetry.lon_g * G,
                    forward_ms: self.velocity.dot(self.ez),
                    clutch: if self.gear > 0 && !shifting && !stalled { engage } else { 0.0 },
                    ratio,
                    engine_inertia: self.config.engine.inertia,
                    radius_m: 0.5 * (self.wheels[dl].rolling_radius + self.wheels[dr].rolling_radius),
                },
            );
            if inp.brake > 0.05 {
                engine_spin_nm = 0.5 * spin;
            }
        }
        let mut braking_w = 0.0;
        let mut brakes_nm = 0.0;
        // Such a battery's rear brake correction: each rear brake gives back this much, in the forward gears
        let rear_give_nm = if acct.is_some() && self.gear > 0 { rear_correction.unwrap_or(0.0) * ac_recovery * ratio.abs() } else { 0.0 };
        let handbrake_torque_nm = self.config.brakes.handbrake_torque_nm.unwrap_or(0.0);
        let tyres = &self.tyre_by_compound[self.tyre_index].1;
        for i in 0..4 {
            let w = &mut self.wheels[i];
            let wheel_scale = inp.brake_wheel_scale.map_or(1.0, |s| s[i]);
            let abs_modulating = wheel_scale < 0.999 && inp.brake > 0.01;
            // A line lock holds only the front circuit, without asking the motor for regenerative braking.
            let pressure = if inp.burnout && w.is_front { 1.0 } else { inp.brake * wheel_scale };
            w.brake_pressure = step_wheel_hydraulic_pressure(w.brake_pressure, pressure, abs_modulating, &self.brake_hydraulics, h);
            let mut demand = w.brake_pressure * br_max_torque_nm * (if w.is_front { bias } else { 1.0 - bias });
            if rear_give_nm > 0.0 && !w.is_front {
                demand = js::max(0.0, demand - rear_give_nm);
            }
            // Pad μ(T) of the disc
            let friction = (if i == dl || i == dr {
                if engine_spin_nm > 0.0 {
                    // Let go with the wheel's own pressure when an ABS cuts it
                    rear_disc_nm(demand, drive_brake, engine_spin_nm * js::min(1.0, w.brake_pressure / inp.brake))
                } else {
                    js::max(0.0, demand - drive_brake)
                }
            } else {
                demand
            }) * w.brake_disc.mu_factor;
            w.brake_friction_torque_nm = friction;
            braking_w += friction * w.omega.abs();
            brakes_nm += friction;
            let compound = &tyres[if w.is_front { 0 } else { 1 }].data;
            let tyre = &compound.model_data;
            let roll_v = w.vx;
            // Rolling resistance: its speed term, more of it on a soft tyre, and the scrub of a tyre at its limit
            let pd = &compound.pressure_data;
            let soft_drag = 1.0 + pd.pressure_rolling_gain.unwrap_or(0.0) * (pd.optimal_psi / js::max(1.0, w.pressure_psi) - 1.0);
            let scrub = tyre.rolling_resistance_slip_gain.unwrap_or(0.0)
                * js::min(w.combined_slip, tyre.rolling_resistance_slip_max.unwrap_or(SCRUB_MAX_SLIP))
                * js::min(1.0, w.omega.abs() / SCRUB_FULL_SPIN_RADS);
            let rolling_resistance =
                (tyre.rolling_resistance + tyre.rolling_resistance_speed_sq.unwrap_or(0.0) * roll_v * roll_v) * soft_drag * (1.0 + scrub * soft_drag);
            let handbrake = match inp.handbrake {
                Some(hb) if !w.is_front && hb != 0.0 && !hb.is_nan() => hb * handbrake_torque_nm,
                _ => 0.0,
            };
            w.brake_torque_nm = friction + handbrake + w.fz * rolling_resistance * w.rolling_radius;
        }
        // Brake-operated diff lock: the faster driven wheel is held back
        if let Some(brake_lock) = self.config.differential.brake_lock.as_ref() {
            let map = if t_ice + t_k > 0.0 { &brake_lock.power } else { &brake_lock.coast };
            for &[pl, pr] in &self.driven_pairs {
                let l = self.wheels[pl].omega.abs();
                let r = self.wheels[pr].omega.abs();
                let spin = js::max(l, r) / js::max(1.0, js::min(l, r)) - 1.0;
                let share = clamp((spin - map.dead_zone) / js::max(1e-6, map.full_spin - map.dead_zone), 0.0, 1.0);
                self.wheels[if l > r { pl } else { pr }].brake_torque_nm += share * map.torque_nm;
            }
        }

        // ---- predicted velocities from the free torques
        let ie = self.config.engine.inertia;
        let mut iw = [0.0; 4];
        let mut w_w = [0.0; 4];
        for i in 0..4 {
            // V4: the rim, the belt spinning its part of the wheel on its own wind-up spring, with the belt's damping on
            // the rim's spin over the step (`rim_damping`, from its wind-up and the patch's grip) taken implicitly
            iw[i] = self.axles[if self.wheels[i].is_front { 0 } else { 1 }].wheel_inertia - self.v4.belt_spin_inertia[i] + h * rim_damping[i];
            w_w[i] = self.wheels[i].omega + (tyre_torque[i] / iw[i]) * h;
        }
        // The electric axle (`EAxleData`): its table at the axle's wheel speed, by the throttle in the forward gears,
        // eased off from 12 % to 25 % wheelspin; with a battery (`EAxleBattery`), as much as it holds
        let mut e_axle_nm = 0.0;
        if let Some(e_axle_lut) = self.luts.e_axle.as_ref() {
            let [el, er] = self.e_axle_wheels;
            let wh = &self.wheels;
            // Its torque vectoring: the left wheel's share is 0.5 + b × (its share of the two wheels' load − 0.5)
            let mut left = 0.5;
            let load_l = wh[el].fz;
            let load_r = wh[er].fz;
            let vectoring = self.e_axle_vectoring > 0.0;
            let grounded = !vectoring || load_l + load_r > 0.0;
            if vectoring && grounded {
                left = clamp(0.5 + self.e_axle_vectoring * (load_l / (load_l + load_r) - 0.5), 0.0, 1.0);
            }
            self.e_axle_left_share = left;
            let omega = (0.5 * (wh[el].omega + wh[er].omega)).abs();
            let table = js::max(0.0, e_axle_lut.evaluate((omega * 30.0) / PI));
            let bat = self.config.e_axle.as_ref().and_then(|e| e.battery.as_ref());
            let spin = js::max(wh[el].slip_ratio, wh[er].slip_ratio);
            let spin_ease = clamp((0.25 - spin) / 0.13, 0.0, 1.0);
            if has_acct {
                // Its share as the battery's accounting let it have
                if ac_axle_share > 0.0 && grounded {
                    e_axle_nm = table * ac_axle_share * spin_ease * self.power_mult();
                    w_w[el] += (left * e_axle_nm * h) / iw[el];
                    w_w[er] += ((1.0 - left) * e_axle_nm * h) / iw[er];
                }
            } else if has_ed {
                // Its mode's share of its table (`ElectricDriveMode.axle`), from the battery the motors share
                if has_ed_axle && self.gear > 0 && inp.throttle > 0.0 && ed_held > 0.0 && grounded {
                    let ed = self.config.electric_drive.as_ref().expect("electric drive");
                    let ed_mode = ed.modes.get(self.electric_drive_mode).or_else(|| ed.modes.first()).expect("mode");
                    let luts = self.delivery_luts.get(self.electric_drive_mode).or_else(|| self.delivery_luts.first()).expect("delivery luts");
                    let mut axle_f = self.axle_delivery_filter;
                    let share = self.delivery_share(ed_mode.axle.as_deref().unwrap_or(&[]), &luts.axle, &mut axle_f, inp, speed_kmh, rpm, h);
                    self.axle_delivery_filter = axle_f;
                    e_axle_nm = table * share * spin_ease * ed_held * self.power_mult();
                    w_w[el] += (left * e_axle_nm * h) / iw[el];
                    w_w[er] += ((1.0 - left) * e_axle_nm * h) / iw[er];
                }
            } else if self.gear > 0 && inp.throttle > 0.0 && grounded {
                let held = if bat.is_some() { clamp(self.e_axle_charge / E_AXLE_FADE_CHARGE, 0.0, 1.0) } else { 1.0 };
                e_axle_nm = table * clamp(inp.throttle, 0.0, 1.0) * spin_ease * held * self.power_mult();
                w_w[el] += (left * e_axle_nm * h) / iw[el];
                w_w[er] += ((1.0 - left) * e_axle_nm * h) / iw[er];
            }
            if let Some(bat) = bat
                && self.e_axle_battery_j > 0.0
                && !has_ed
            {
                let engine_w = bat.engine_charge_w.unwrap_or(0.0);
                let regen_w = js::min(js::min(braking_w, E_AXLE_REGEN_MAX_G * G * self.total_mass_kg * self.speed_ms()), table * omega + engine_w);
                let from_engine_w =
                    if inp.brake > E_AXLE_ENGINE_CHARGE_BRAKE || stalled { 0.0 } else { engine_w * (1.0 - clamp(inp.throttle, 0.0, 1.0)) };
                let net_w = E_AXLE_CHARGE_EFFICIENCY * (regen_w + from_engine_w) - e_axle_nm * omega;
                self.e_axle_charge = clamp(self.e_axle_charge + (net_w * h) / self.e_axle_battery_j, 0.0, 1.0);
            }
        }
        self.e_axle_torque_nm = e_axle_nm;
        // Driveline loss: the gearbox and final drive pass `efficiency` of the crank's drive once the clutch carries it
        let t_crank = t_ice + t_k;
        let t_driveline = if t_crank > 0.0 { t_crank * (1.0 - (1.0 - gb_efficiency) * engage) } else { t_crank };
        let mut w_e = self.engine_omega + (t_driveline / ie) * h;

        // ---- sequential impulses & 3-phase electronic differential (Entry / Mid / Exit-HiSpd)
        let mut acc_b = [0.0; 4];
        let mut acc_c = 0.0;
        let mut acc_d = 0.0;
        let half = 0.5 * ratio;
        let mut m_c = if ratio != 0.0 { 1.0 / (1.0 / ie + (half * half) / iw[dl] + (half * half) / iw[dr]) } else { 0.0 };
        let mut m_d = 1.0 / (1.0 / iw[dl] + 1.0 / iw[dr]);
        // Compliant halfshafts make the clutch and diff rows soft constraints (an implicit spring-damper on each row's
        // own coordinate); rigid shafts: gamma = bias = 0
        let shaft = self.config.differential.halfshaft.clone();
        let mut gamma_c = 0.0;
        let mut bias_c = 0.0;
        let mut gamma_d = 0.0;
        let mut bias_d = 0.0;
        if let Some(shaft) = &shaft {
            let k = shaft.stiffness_nm_per_rad;
            let c_s = shaft.damping_nms_per_rad;
            if ratio != 0.0 {
                let k_c = (2.0 * k) / (ratio * ratio);
                let den_c = (2.0 * c_s) / (ratio * ratio) + h * k_c;
                gamma_c = 1.0 / (h * den_c);
                bias_c = (k_c * ratio * self.shaft_twist_mean_rad) / den_c;
                m_c = 1.0 / (1.0 / m_c + gamma_c);
            }
            let den_d = 0.5 * c_s + h * 0.5 * k;
            gamma_d = 1.0 / (h * den_d);
            bias_d = (0.5 * k * -2.0 * self.shaft_twist_half_diff_rad) / den_d;
            m_d = 1.0 / (1.0 / m_d + gamma_d);
        }
        let diff_cfg = &self.config.differential;
        let diff = &diff_cfg.settings;
        let hi_spd_kmh = diff_cfg.hi_spd_switch_kmh.unwrap_or(250.0);
        // Phase weights, blended as an ECU blends its diff maps
        let turned_in = smoothstep(inp.steer.abs() * self.max_steer_rad * RAD2DEG, DIFF_TURNED_IN_DEG[0], DIFF_TURNED_IN_DEG[1]);
        let brake_w = smoothstep(inp.brake, DIFF_BRAKE_PHASE[0], DIFF_BRAKE_PHASE[1]);
        let power_w = smoothstep(inp.throttle, DIFF_POWER_PHASE[0], DIFF_POWER_PHASE[1]);
        let mut entry_w = brake_w * (1.0 - turned_in * (1.0 - brake_w));
        let mut exit_w = power_w * (1.0 - turned_in * (1.0 - power_w)) * (1.0 - brake_w);
        let mut power_coeff;
        let mut coast_coeff = lerp(diff.coast, diff_cfg.coast_braking.unwrap_or(diff.coast), entry_w);
        if diff_cfg.three_phase == Some(true) {
            // Past the high-speed switch (and at a standstill launch) the exit map holds
            let hi_spd_w = if speed_kmh < 1.0 { 1.0 } else { smoothstep(speed_kmh, hi_spd_kmh - DIFF_HISPD_BLEND_KMH, hi_spd_kmh + DIFF_HISPD_BLEND_KMH) };
            entry_w *= 1.0 - hi_spd_w;
            exit_w = js::max(exit_w, hi_spd_w);
            let mid = diff_dial_level(self.diff_mid_level);
            power_coeff = lerp(mid, diff_dial_level(self.diff_exit_level), exit_w);
            coast_coeff = lerp(mid, diff_dial_level(self.diff_entry_level), entry_w);
        } else {
            // A plain ramp diff: turning a dial scales its lock about the car's own position
            power_coeff = clamp((diff.power * ramp_diff_dial(self.diff_exit_level)) / ramp_diff_dial(self.diff_exit_default), 0.0, 1.0);
            coast_coeff = clamp((coast_coeff * ramp_diff_dial(self.diff_entry_level)) / ramp_diff_dial(self.diff_entry_default), 0.0, 1.0);
        }
        // V4: the locking the data gives, in the solve's measure
        let [ramp_share, preload_share] = if self.model == PhysicsModel::V4 { self.v4_diff_share } else { [1.0; 2] };
        power_coeff *= ramp_share;
        coast_coeff *= ramp_share;
        self.diff_active_phase = if entry_w > 0.5 {
            DiffPhase::Entry
        } else if exit_w > 0.5 {
            DiffPhase::Exit
        } else {
            DiffPhase::Mid
        };
        let lock_power = power_coeff * diff.friction_faces * cot(diff.power_ramp_deg);
        let lock_coast = coast_coeff * diff.friction_faces * cot(diff.coast_ramp_deg);
        // V4: the engine's shaft, clutch, Salisbury differential and half-shafts in one implicit solve (two-wheel
        // drive without an electric axle; others keep the V3 rows)
        let v4_line = self.model == PhysicsModel::V4 && self.config.awd.is_none() && self.luts.e_axle.is_none() && dl != dr;
        if v4_line {
            self.solve_driveline_v4(h, ratio, clutch_cap, t_driveline, tyre_torque, &w_w, &iw, [power_coeff, coast_coeff]);
        } else {
            let diff_preload = diff.preload * preload_share;
            let mut lock_torque = diff_preload;
            // Four-wheel drive (`AwdData`): the centre coupling's row (a damper, implicit, clamped) and the coupled
            // axle's differential
            let awd = self.config.awd.as_ref();
            let awd_coupled = awd.zip(self.coupled_wheels);
            let mut acc_x = 0.0;
            let mut acc_s = 0.0;
            let mut m_x = 0.0;
            let mut gamma_x = 0.0;
            let mut x_lo = 0.0;
            let mut x_hi = 0.0;
            let mut m_s = 0.0;
            let mut lock_power_s = 0.0;
            let mut lock_coast_s = 0.0;
            let mut lock_s = 0.0;
            let mut sl = 0;
            let mut sr = 0;
            if let Some((awd, [csl, csr])) = awd_coupled {
                sl = csl;
                sr = csr;
                let ramp = js::max(1e-6, awd.centre.ramp_nm_per_rad_s);
                gamma_x = 1.0 / (h * ramp);
                m_x = 1.0 / (0.25 * (1.0 / iw[sl] + 1.0 / iw[sr] + 1.0 / iw[dl] + 1.0 / iw[dr]) + gamma_x);
                // Engaged with the driver's foot on the throttle, let go as the brake pedal goes down
                let gate = clamp(inp.throttle / AWD_THROTTLE_ENGAGE, 0.0, 1.0) * clamp(1.0 - inp.brake / AWD_BRAKE_RELEASE, 0.0, 1.0);
                // A coupling whose most torque changes with the gear has it in each forward gear
                let by_gear = if awd.centre.max_torque_by_gear.is_some() && self.gear > 0 { self.luts.awd_centre_by_gear.as_ref() } else { None };
                let cap = by_gear.map_or(awd.centre.max_torque_nm, |l| l.evaluate(gear_f)) * gate * h;
                // Off the throttle a coupling with an overrun torque stays partly closed the other way
                let cap_overrun = awd.centre.overrun_torque_nm.unwrap_or(0.0) * (1.0 - clamp(inp.throttle / AWD_THROTTLE_ENGAGE, 0.0, 1.0)) * h;
                if ratio < 0.0 {
                    x_lo = -cap;
                    x_hi = cap_overrun;
                } else {
                    x_hi = cap;
                    x_lo = -cap_overrun;
                }
                m_s = 1.0 / (1.0 / iw[sl] + 1.0 / iw[sr]);
                let sd = &awd.secondary_diff;
                lock_power_s = sd.power * sd.friction_faces * cot(sd.power_ramp_deg);
                lock_coast_s = sd.coast * sd.friction_faces * cot(sd.coast_ramp_deg);
                lock_s = sd.preload;
            }
            let secondary_preload = awd.map_or(0.0, |a| a.secondary_diff.preload);
            for _ in 0..SOLVER_ITERATIONS {
                for i in 0..4 {
                    let max = self.wheels[i].brake_torque_nm * h;
                    let prev = acc_b[i];
                    acc_b[i] = clamp(prev - w_w[i] * iw[i], -max, max);
                    w_w[i] += (acc_b[i] - prev) / iw[i];
                }
                if clutch_cap > 0.0 && ratio != 0.0 {
                    let c = w_e - half * (w_w[dl] + w_w[dr]);
                    let max = clutch_cap * h;
                    let prev = acc_c;
                    acc_c = clamp(prev - (c + bias_c + gamma_c * prev) * m_c, -max, max);
                    let d = acc_c - prev;
                    w_e += d / ie;
                    w_w[dl] -= (half * d) / iw[dl];
                    w_w[dr] -= (half * d) / iw[dr];
                }
                if awd_coupled.is_some() {
                    let c = 0.5 * (w_w[sl] + w_w[sr]) - 0.5 * (w_w[dl] + w_w[dr]);
                    let prev = acc_x;
                    acc_x = clamp(prev - (c + gamma_x * prev) * m_x, x_lo, x_hi);
                    let d = 0.5 * (acc_x - prev);
                    w_w[sl] += d / iw[sl];
                    w_w[sr] += d / iw[sr];
                    w_w[dl] -= d / iw[dl];
                    w_w[dr] -= d / iw[dr];
                }
                // Torque into the diff (Nm): + when the engine drives the wheels forward
                let mut t_in = (-acc_c / h) * ratio;
                if awd.is_some() {
                    t_in -= acc_x / h;
                }
                lock_torque = diff_preload + t_in.abs() * (if t_in >= 0.0 { lock_power } else { lock_coast });
                {
                    let c = w_w[dl] - w_w[dr];
                    let max = lock_torque * h;
                    let prev = acc_d;
                    acc_d = clamp(prev - (c + bias_d + gamma_d * prev) * m_d, -max, max);
                    let d = acc_d - prev;
                    w_w[dl] += d / iw[dl];
                    w_w[dr] -= d / iw[dr];
                }
                // The coupled axle's differential, locking on the torque the coupling hands it
                if awd_coupled.is_some() {
                    let t_in_s = (if ratio < 0.0 { -acc_x } else { acc_x }) / h;
                    lock_s = secondary_preload + t_in_s.abs() * (if t_in_s >= 0.0 { lock_power_s } else { lock_coast_s });
                    let c = w_w[sl] - w_w[sr];
                    let max = lock_s * h;
                    let prev = acc_s;
                    acc_s = clamp(prev - c * m_s, -max, max);
                    let d = acc_s - prev;
                    w_w[sl] += d / iw[sl];
                    w_w[sr] -= d / iw[sr];
                }
            }
            self.lsd_lock_torque = lock_torque;
            if awd.is_some() {
                self.centre_coupling_torque_nm = acc_x / h;
                self.coupled_lock_torque_nm = lock_s;
            }
            if let Some(shaft) = shaft {
                // The twists follow the torque the rows delivered (c·θ̇ + k·θ = T, implicit)
                let k = shaft.stiffness_nm_per_rad;
                let den = shaft.damping_nms_per_rad + h * k;
                let t_mean = if clutch_cap > 0.0 && ratio != 0.0 { -(acc_c / h) * half } else { 0.0 };
                self.shaft_twist_mean_rad += (h * (t_mean - k * self.shaft_twist_mean_rad)) / den;
                self.shaft_twist_half_diff_rad += (h * (acc_d / h - k * self.shaft_twist_half_diff_rad)) / den;
            }
            self.engine_omega = js::max(0.0, w_e);
            for i in 0..4 {
                self.wheels[i].drive_torque_nm = if i == dl || i == dr { -(acc_c / h) * half } else { 0.0 };
                self.wheels[i].omega = w_w[i];
            }
            // The coupling's torque leaves the driven axle for the coupled one, half to each of its wheels
            if awd_coupled.is_some() {
                let t_x = (0.5 * acc_x) / h;
                self.wheels[dl].drive_torque_nm -= t_x;
                self.wheels[dr].drive_torque_nm -= t_x;
                self.wheels[sl].drive_torque_nm = t_x;
                self.wheels[sr].drive_torque_nm = t_x;
            }
            if e_axle_nm > 0.0 {
                let [el, er] = self.e_axle_wheels;
                self.wheels[el].drive_torque_nm += self.e_axle_left_share * e_axle_nm;
                self.wheels[er].drive_torque_nm += (1.0 - self.e_axle_left_share) * e_axle_nm;
            }

        }
        // ---- energy store
        let acct = self.config.electric_drive.as_ref().and_then(|ed| ed.accounting.as_ref());
        let ers = &self.config.ers;
        let mut p_mech = t_k * self.engine_omega;
        if let Some(acct) = acct {
            // A battery kept as a share of full (`ElectricDriveAccounting`): short of full and in gear it fills by the
            // work of half the four brakes and of the engine's overrun at the crank, by a turbo's boost, and by the
            // engine's charging; the motors' delivery drew it down above
            let [el, er] = self.e_axle_wheels;
            let wh = &self.wheels;
            let axle_omega_ea = (0.5 * (wh[el].omega + wh[er].omega)).abs();
            let full = ers.ers_max_charge;
            let mut charge = self.ers_energy_j / full;
            let mut gain_per_s = 0.0;
            let driven_omega = (0.5 * (wh[dl].omega + wh[dr].omega)).abs();
            if acct.brake_charge_only == Some(true) {
                // A KERS's: its brakes alone, in any gear, the driven wheels turning
                if charge < 1.0 && driven_omega >= 3.0 {
                    gain_per_s += 0.5 * brakes_nm * driven_omega * acct.charge_per_j * ac_recovery;
                }
            } else if charge < 1.0 && self.gear != 0 && ratio != 0.0 {
                let overrun_nm = js::max(0.0, -(t_ice + ed_deploy_nm));
                gain_per_s += (0.5 * brakes_nm * driven_omega + overrun_nm * ratio.abs() * driven_omega) * acct.charge_per_j * ac_recovery;
            }
            if let (Some(heat), Some(turbo)) = (acct.heat_charge_per_s, self.config.engine.turbo.as_ref())
                && charge < 1.0
                && heat != 0.0
                && !heat.is_nan()
                && turbo.max_boost > 0.0
                && !(acct.button_override == Some(true) && self.electric_drive_button)
            {
                let mut live_b = self.turbo_boost;
                let mut max_b = turbo.max_boost;
                if let Some(extra) = self.config.engine.extra_turbos.as_ref() {
                    for (i, et) in extra.iter().enumerate() {
                        live_b += self.extra_turbo_boosts[i];
                        max_b += et.max_boost;
                    }
                }
                gain_per_s += heat * clamp(live_b / max_b, 0.0, 1.0);
            }
            // The engine's charging through the motor at the gearbox
            let engine_in_w = E_AXLE_CHARGE_EFFICIENCY * ed_gen_nm * self.engine_omega.abs();
            let before = charge;
            charge = clamp(charge + js::max(0.0, gain_per_s) * h + (engine_in_w * h) / full, 0.0, 1.0);
            charge = js::max(0.0, charge - ac_drain);
            self.ers_energy_j = charge * full;
            self.lap_deploy_j += (js::max(0.0, ed_deploy_nm) * self.engine_omega.abs() + js::max(0.0, e_axle_nm) * axle_omega_ea) * h;
            self.lap_harvest_j += js::max(0.0, charge - before + ac_drain) * full;
        } else if let Some(ed) = self.config.electric_drive.as_ref() {
            // The battery the motors share: the power they deliver out; in, 90 % of their charging
            let [el, er] = self.e_axle_wheels;
            let axle_omega_ea = (0.5 * (self.wheels[el].omega + self.wheels[er].omega)).abs();
            let axle_cap_w = self.luts.e_axle.as_ref().map_or(0.0, |l| js::max(0.0, l.evaluate((axle_omega_ea * 30.0) / PI)) * axle_omega_ea);
            let crank_omega = self.engine_omega.abs();
            let crank_cap_w = if self.gear != 0 { js::max(0.0, self.luts.mguk_deploy.evaluate((crank_omega * 30.0) / PI)) * crank_omega } else { 0.0 };
            let regen_w = js::min(
                js::min(braking_w, ed.regen_max_g.unwrap_or(E_AXLE_REGEN_MAX_G) * G * self.total_mass_kg * self.speed_ms()),
                axle_cap_w + crank_cap_w,
            );
            let crank_w = self.mguk_torque * self.engine_omega;
            let out_w = js::max(0.0, crank_w) + js::max(0.0, e_axle_nm) * axle_omega_ea;
            let in_w = E_AXLE_CHARGE_EFFICIENCY * (regen_w + js::max(0.0, -crank_w));
            self.ers_energy_j = clamp(self.ers_energy_j + (in_w - out_w) * h, 0.0, ers.ers_max_charge);
            self.lap_deploy_j += out_w * h;
            self.lap_harvest_j += in_w * h;
        } else if p_mech > 0.0 {
            if f12025 && p_mgu_h > 0.0 {
                // 2025 Art. 5.3.2: direct MGU-H → MGU-K power bypasses the store and its per-lap cap
                let p_direct_mech = js::min(p_mech, p_mgu_h * ers.deploy_efficiency);
                let mut p_es_mech = js::max(0.0, p_mech - p_direct_mech);
                let room = js::max(0.0, js::min(ers.deploy_per_lap_j - self.lap_deploy_j, self.ers_energy_j));
                let want_es = (p_es_mech / ers.deploy_efficiency) * h;
                if want_es > room {
                    p_es_mech = (room * ers.deploy_efficiency) / h;
                    let total_mech = p_direct_mech + p_es_mech;
                    let scale = if p_mech > 0.0 { total_mech / p_mech } else { 0.0 };
                    p_mech = total_mech;
                    self.mguk_torque *= scale;
                    self.last_motor_drive_nm *= scale;
                }
                let e_direct = (p_direct_mech / ers.deploy_efficiency) * h;
                let e_es = (p_es_mech / ers.deploy_efficiency) * h;
                self.ers_energy_j = js::max(0.0, self.ers_energy_j - e_es);
                self.lap_deploy_j += e_es;
                self.lap_direct_deploy_j += e_direct;
                self.lap_mgu_h_harvest_j += e_direct;
                let p_surplus = js::max(0.0, p_mgu_h - p_direct_mech / ers.deploy_efficiency);
                if p_surplus > 0.0 {
                    let e_surplus = p_surplus * h;
                    self.ers_energy_j = js::min(ers.ers_max_charge, self.ers_energy_j + e_surplus);
                    self.lap_mgu_h_harvest_j += e_surplus;
                }
            } else {
                // Never overrun the per-lap allowance or the store inside a sub-step (2026: no deploy limit a lap)
                let room = if self.ers2026.is_some() { self.ers_energy_j } else { js::min(ers.deploy_per_lap_j - self.lap_deploy_j, self.ers_energy_j) };
                let want = (p_mech / ers.deploy_efficiency) * h;
                if want > room {
                    let scale = js::max(0.0, room) / want;
                    p_mech *= scale;
                    self.mguk_torque *= scale;
                    self.last_motor_drive_nm *= scale;
                }
                let e = (p_mech / ers.deploy_efficiency) * h;
                self.ers_energy_j = js::max(0.0, self.ers_energy_j - e);
                self.lap_deploy_j += e;
            }
        } else if p_mech < 0.0 {
            let mut e = -p_mech * ers.harvest_efficiency * h;
            if self.ers2026.is_some() || f12025 {
                // The lap's MGU-K → ES recharge limit is never overrun inside a sub-step
                let room = js::max(0.0, self.ers_recharge_limit_j() - self.lap_harvest_j);
                if e > room {
                    let scale = room / e;
                    p_mech *= scale;
                    self.mguk_torque *= scale;
                    e = room;
                }
            }
            self.ers_energy_j = js::min(ers.ers_max_charge, self.ers_energy_j + e);
            // Counted on the store's side of the MGU-K, as deploy is
            self.lap_harvest_j += e;
            if f12025 && p_mgu_h > 0.0 {
                let e_h = p_mgu_h * h;
                self.ers_energy_j = js::min(ers.ers_max_charge, self.ers_energy_j + e_h);
                self.lap_mgu_h_harvest_j += e_h;
            }
        } else if f12025 && p_mgu_h > 0.0 {
            // MGU-H → ES recovery when the MGU-K is idle
            let e_h = p_mgu_h * h;
            self.ers_energy_j = js::min(ers.ers_max_charge, self.ers_energy_j + e_h);
            self.lap_mgu_h_harvest_j += e_h;
        }
        if self.luts.power_cap.is_some() {
            self.power_cap_omega_step = self.engine_omega - omega_at_start;
        }
        if self.ers2026.is_some() {
            let deploy_eff = self.config.ers.deploy_efficiency;
            let harvest_eff = self.config.ers.harvest_efficiency;
            // Keep the pre-shift deployment across the brief up-shift cut
            if !shift_cut && let Some(e26) = self.ers2026.as_mut() {
                e26.last_dc_w = if p_mech > 0.0 { p_mech / deploy_eff } else { 0.0 };
            }
            self.ers_omega_step = self.engine_omega - omega_at_start;
            // What the braking zones could have recovered here, the recharge limit aside
            if brake_want_w > 0.0 && self.track_progress.is_finite() {
                let w = js::min(brake_want_w, self.luts.mguk_harvest.evaluate(self.rpm()) * js::max(0.0, self.engine_omega));
                let bin = js::min((ERS_LAP_BINS - 1) as f64, js::max(0.0, (self.track_progress * ERS_LAP_BINS as f64).floor()));
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let bin = bin as usize;
                self.lap_brake_harvest_j[bin] += w * harvest_eff * h;
            }
        }
    }

    /// The engine speed the auto clutch's bite window reads (rpm). V4's driveline splits the engine's inertia from the
    /// gearbox's across a torsion spring (147-295 Hz), and the clutch's torque swings the two against each other: the
    /// engine's own speed then carries that mode, ±100-200 rpm on a launch, wider than a 100 rpm window, so the
    /// engagement flipped between open and shut at the mode's rate and drove it (the LMDh's launch chattered and lost
    /// half a second to 100 km/h). The two inertias' common speed has no torsion in it; it is the speed of the V3
    /// engine, one inertia. V3, and a V4 car before its driveline's first solve, read the engine's speed.
    fn auto_clutch_rpm(&self, rpm: f64) -> f64 {
        let st = &self.v4_drive.state;
        match self.v4_drive.params {
            Some(p) if self.model == PhysicsModel::V4 && st.valid => {
                // The gearbox moves with an engine speed set from outside since the last solve, as the solve moves it
                let omega_gb = st.omega_gb + (self.engine_omega - st.omega_eng_end);
                let (ie, ig) = (p.torsion.i_eng, p.torsion.i_gb);
                ((ie * self.engine_omega + ig * omega_gb) / (ie + ig)) * RADS2RPM
            }
            _ => rpm,
        }
    }

    /// V4: the row solve of [`Self::solve_drivetrain`] for a two-wheel-drive car without an electric axle: the
    /// engine's shaft to the gearbox input, the clutch at `clutch_cap`, the Salisbury differential on the V3 lock
    /// coefficients `coeff` (power, coast) with the setup's ramp turns, and the half-shafts, from the wheels'
    /// free speeds `w_w` (after their tyres) and the engine's net torque `t_eng`.
    #[allow(clippy::too_many_arguments)]
    fn solve_driveline_v4(&mut self, h: f64, ratio: f64, clutch_cap: f64, t_eng: f64, tyre_torque: &[f64; 4], w_w: &[f64; 4], iw: &[f64; 4], coeff: [f64; 2]) {
        let [dl, dr] = self.driven_wheels;
        let whole = |i: usize| self.axles[if self.wheels[i].is_front { 0 } else { 1 }].wheel_inertia;
        // Bound the flange share by physical rim inertia (excluding step rim damping) so both driven wheels keep a
        // positive remainder with `wheel_inertia[d] + i_flange == iw[d]` and normal wheels stay unchanged.
        let max_flange = 0.5 * js::min(whole(dl) - self.v4.belt_spin_inertia[dl], whole(dr) - self.v4.belt_spin_inertia[dr]);
        let mut params = if let Some(p) = self.v4_drive.params {
            p
        } else {
            let shaft = self.config.differential.halfshaft.as_ref().map(|s| (s.stiffness_nm_per_rad, s.damping_nms_per_rad));
            // On the whole wheel's inertia (the config's), not the step's
            let mut p = DrivelineV4Params::for_car(self.config.engine.inertia, self.total_mass_kg, 0.5 * (whole(dl) + whole(dr)), shaft);
            if max_flange > 0.0 {
                p.i_flange = js::min(p.i_flange, max_flange);
            }
            self.v4_drive.params = Some(p);
            p
        };
        if max_flange > 0.0 {
            params.i_flange = js::min(params.i_flange, max_flange);
        }
        let ds = &self.config.differential.settings;
        let delta = self.v4_drive.ramp_delta_deg;
        let preload = ds.preload * self.v4_diff_share[1];
        let diff = self.v4_drive.diff_cache.get(&params, [preload, coeff[0], coeff[1], ds.friction_faces, ds.power_ramp_deg + delta[0], ds.coast_ramp_deg + delta[1]]);
        let mut wheel_inertia = *iw;
        let mut wheel_free = *w_w;
        let mut wheel_omega = [0.0; 4];
        let mut brake_nm = [0.0; 4];
        for i in 0..4 {
            wheel_omega[i] = self.wheels[i].omega;
            brake_nm[i] = self.wheels[i].brake_torque_nm;
        }
        // The driven wheels turn without their flanges
        for d in [dl, dr] {
            wheel_inertia[d] = iw[d] - params.i_flange;
            wheel_free[d] = wheel_omega[d] + (tyre_torque[d] / wheel_inertia[d]) * h;
        }
        let inp = DrivelineV4Input {
            h,
            omega_eng: self.engine_omega,
            t_eng,
            ratio,
            clutch_cap_nm: clutch_cap,
            driven: [dl, dr],
            wheel_omega,
            wheel_free,
            wheel_inertia,
            brake_nm,
            t_active_clamp: 0.0,
        };
        let out = solve_driveline_v4_rows(&params, &mut self.v4_drive.state, &inp, &diff);
        self.engine_omega = out.omega_eng;
        for i in 0..4 {
            self.wheels[i].omega = out.wheel_omega[i];
            self.wheels[i].drive_torque_nm = 0.0;
        }
        self.wheels[dl].drive_torque_nm = out.drive_torque_nm[0];
        self.wheels[dr].drive_torque_nm = out.drive_torque_nm[1];
        let st = &self.v4_drive.state;
        self.lsd_lock_torque = st.capacity_nm;
        self.shaft_twist_mean_rad = 0.5 * (st.twist_half[0] + st.twist_half[1]);
        self.shaft_twist_half_diff_rad = 0.5 * (st.twist_half[0] - st.twist_half[1]);
    }
}
