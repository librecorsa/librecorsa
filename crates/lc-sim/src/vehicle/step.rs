//! The fixed-step driver of `VehiclePhysics.ts`: `step` (a render frame's fixed 500 Hz steps), `outerStep` (one fixed
//! step: the flaps, the shifts, the sub-steps, the turbo, the heat and the outputs) and `updateOutputs` (the
//! telemetry).
//!
//! What the TS holds from outside (the ground, the barriers, the lap-progress lookup, the detection call, race
//! control's flap bar, the braking-point lookup) arrives per call in a [`VehicleEnv`].

use lc_track::GroundQuery;

use super::contact::WallQuery;
use super::helpers::*;
use super::state::{VehicleInputs, VehiclePhysics};
use super::{FIXED_DT, SUBSTEPS};
use super::config_ext::{turbo_boost_asked, turbo_steady_boost};
use crate::js;
use crate::v4::PhysicsModel;

/// What a step reads from outside the car: `VehiclePhysicsOptions`'s `ground`, `walls`, `locateProgress`,
/// `drsEligibleAtDetection`, `flapsBarred` and `ersBrakeAheadAt`. A DRS zone is named by its index in the car's
/// zones.
#[derive(Clone, Copy)]
pub struct VehicleEnv<'a> {
    pub ground: &'a dyn GroundQuery,
    pub walls: Option<&'a dyn WallQuery>,
    /// The lap fraction [0, 1) at a world (x, z).
    pub locate_progress: Option<&'a dyn Fn(f64, f64) -> f64>,
    /// Whether the car is eligible at a zone's detection point.
    pub drs_eligible_at_detection: Option<&'a dyn Fn(usize) -> bool>,
    /// Race control holds the flaps shut (a yellow flag).
    pub flaps_barred: Option<&'a dyn Fn() -> bool>,
    /// The distance (m) to the next braking point at a lap distance.
    pub ers_brake_ahead_at: Option<&'a dyn Fn(f64) -> f64>,
}

impl<'a> VehicleEnv<'a> {
    /// The ground alone: no barriers, no lap.
    #[must_use]
    pub fn ground(ground: &'a dyn GroundQuery) -> Self {
        Self { ground, walls: None, locate_progress: None, drs_eligible_at_detection: None, flaps_barred: None, ers_brake_ahead_at: None }
    }
}

impl VehiclePhysics {
    /// `step`: advances by a render frame (any dt) in fixed 500 Hz steps.
    pub fn step(&mut self, dt_seconds: f64, inputs: &VehicleInputs, env: &VehicleEnv<'_>) {
        let inp = Self::sanitize_inputs(inputs);
        self.handle_edges(&inp);
        let safe_dt = if dt_seconds.is_finite() && dt_seconds > 0.0 { dt_seconds } else { 0.0 };
        self.time_accumulator = js::min(self.time_accumulator + safe_dt, 0.1);
        // The steering input arrives once per call: spread its change over the fixed steps this call runs
        let mut fixed_steps = 0u32;
        let mut a = self.time_accumulator;
        while a >= FIXED_DT {
            fixed_steps += 1;
            a -= FIXED_DT;
        }
        if fixed_steps > 0 {
            let cmd_steer_rad = -inp.steer * self.max_steer_rad;
            self.cmd_steer_rate_rad_s = if self.last_cmd_steer_rad.is_finite() {
                (cmd_steer_rad - self.last_cmd_steer_rad) / (f64::from(fixed_steps) * FIXED_DT)
            } else {
                0.0
            };
            self.last_cmd_steer_rad = cmd_steer_rad;
        }
        let mut steps = 0u32;
        while self.time_accumulator >= FIXED_DT {
            self.time_accumulator -= FIXED_DT;
            self.outer_step(&inp, env);
            steps += 1;
        }
        self.last_step_time_s = f64::from(steps) * FIXED_DT;
    }

    /// `outerStep`: one fixed step.
    pub fn outer_step(&mut self, inp: &VehicleInputs, env: &VehicleEnv<'_>) {
        let dt = FIXED_DT;
        self.last_inputs = *inp;
        self.wall_contact_step = false;
        self.wall_impact_step = 0.0;
        self.update_drs(inp, dt, env);
        if self.pending_shift != 0 && self.shift_timer <= 0.0 && self.pattern_lock_s <= 0.0 {
            let dir = self.pending_shift;
            self.pending_shift = 0;
            self.paddle_shift(dir, inp);
        }
        // Wheelspin alone should not take the car out of first during a burnout.
        if !inp.burnout {
            self.auto_shift_for(inp.throttle, inp.brake);
        }
        self.prev_velocity = self.velocity;
        let substeps = self.active_substeps();
        let h = dt / substeps as f64;
        let tick = self.ai_step_tick;
        self.ai_step_tick = self.ai_step_tick.wrapping_add(1);
        // V4 reads the road at every sub-step: a V3 AI car looks once in 4 ms, 16 cm of road at 144 km/h, and on V4's
        // stiffer belt a wheel that is over a kerb's edge before its car looks takes up to 1.8 times the player's load
        let probe_every_substep = !self.ai_lite_physics || self.model == PhysicsModel::V4;
        // V3's AI cars probe the collider once every 2nd outer step when all 4 wheels are grounded, and every outer step
        // if any wheel is airborne so landings are never delayed
        let any_airborne = self.wheels.iter().any(|w| !w.grounded);
        let probe_ground_this_step = !self.ai_lite_physics || (tick & 1) == 0 || any_airborne;
        for k in 0..substeps {
            self.probe_elapsed_s += h;
            let do_probe = probe_every_substep || (probe_ground_this_step && k == 0);
            let probe_dt = if do_probe { self.probe_elapsed_s } else { h };
            self.substep(h, inp, do_probe, probe_dt, k == 0, env.ground, env.walls, env.ers_brake_ahead_at);
            if do_probe {
                self.probe_elapsed_s = 0.0;
            }
        }
        // The plank's outline against the road, for the floor sparks alone (the AI's lighter cars throw none)
        if self.config.aero.plank_outline.is_some() && !self.ai_lite_physics {
            self.probe_plank_outline(dt, env.ground);
        }
        let samples = f64::from(self.step_power_samples);
        self.ice_mechanical_power_w = if self.step_power_samples > 0 { self.step_ice_power_sum_w / samples } else { 0.0 };
        self.driveshaft_power_w = if self.step_power_samples > 0 { self.step_shaft_power_sum_w / samples } else { 0.0 };
        self.step_ice_power_sum_w = 0.0;
        self.step_shaft_power_sum_w = 0.0;
        self.step_power_samples = 0;
        if self.coolant_model {
            self.step_coolant(dt);
        }
        self.step_engine_health(dt);
        self.shift_timer = js::max(0.0, self.shift_timer - dt);
        self.pattern_lock_s = js::max(0.0, self.pattern_lock_s - dt);
        self.manual_shift.tick(dt);
        self.since_upshift_s += dt;
        self.since_downshift_s += dt;
        self.limiter_timer = js::max(0.0, self.limiter_timer - dt);
        self.step_turbo(dt);
        if !self.ai_lite_physics {
            self.update_thermal(dt);
        } else if (tick & 3) == 0 {
            self.update_thermal(dt * 4.0);
        }
        self.update_outputs(dt);
        if !self.ai_lite_physics {
            // Keep the newest samples: a long frame drops its oldest, not its latest, torque
            if self.ffb_subframe_len >= FFB_SUBFRAME_MAX {
                self.ffb_subframe_samples.copy_within(1.., 0);
                self.ffb_subframe_len -= 1;
            }
            // The mean of the step's substeps, not its last
            let v = if self.ffb_step_samples > 0 {
                self.ffb_step_sum / f64::from(self.ffb_step_samples)
            } else {
                self.telemetry.ffb_torque_norm
            };
            self.ffb_subframe_samples[self.ffb_subframe_len] = -v;
            self.ffb_subframe_len += 1;
        }
        self.ffb_step_sum = 0.0;
        self.ffb_step_samples = 0;
    }

    /// `outerStep`'s turbo: spools toward the boost the cylinders' air asks for, faster the more exhaust there is; runs
    /// down slowly. With an MGU-H, electric assist holds boost on lift and spools the rotor almost at once whenever the
    /// mode deploys.
    fn step_turbo(&mut self, dt: f64) {
        let Some(turbo) = self.config.engine.turbo.as_ref() else {
            self.turbo_boost_bar = 1.0;
            return;
        };
        if !self.turbocharged {
            self.turbo_boost_bar = 1.0;
            return;
        }
        let rpm = self.rpm();
        let idle_rpm = self.config.engine.idle_rpm;
        let mode = self.config.performance_modes.get(self.performance_mode);
        let wg_scale = clamp(self.turbo_wastegate_scale, 0.4, 1.0);
        let plate = js::max(self.ice_plate, self.ice_arb_plate);
        // No exhaust while the engine is off: the rotor runs down; the wastegate caps the boost
        let wg_cap = turbo.max_boost * wg_scale;
        let base_target = if self.electric_only { 0.0 } else { js::min(wg_cap, turbo_boost_asked(turbo, rpm, plate)) };
        if let Some(mgu_h) = self.config.ers.mgu_h.as_ref()
            && self.config.electric_drive.is_none()
            && self.ers_energy_j > 0.0
            && mode.deploy_fraction > 0.0
        {
            let rpm_ready = smoothstep(rpm, idle_rpm + 500.0, 7500.0);
            let lift_floor = turbo_steady_boost(turbo, rpm) * mgu_h.lift_floor_boost_fraction * rpm_ready;
            let target = js::max(base_target, lift_floor);
            let tau = if target > self.turbo_boost { mgu_h.spool_up_s } else { turbo.spool_down_s };
            let deficit = js::max(0.0, target - self.turbo_boost);
            self.turbo_boost += (target - self.turbo_boost) * js::min(1.0, dt / js::max(1e-6, tau));
            if deficit > 1e-4 && turbo.max_boost > 0.0 {
                let motor_w = clamp(deficit / turbo.max_boost, 0.0, 1.0) * mgu_h.motor_max_w;
                let e_motor = js::min(self.ers_energy_j, motor_w * dt);
                self.ers_energy_j -= e_motor;
                if self.mgu_h_power_w <= 0.0 {
                    self.mgu_h_power_w = -motor_w;
                }
            }
        } else {
            // Anti-lag holds the rotor at its floor while the throttle is shut in gear
            let target = match turbo.anti_lag.as_ref() {
                Some(al) if !self.electric_only && self.gear > 0 && rpm > al.min_rpm && plate < al.below_plate => {
                    js::max(base_target, al.boost)
                }
                _ => base_target,
            };
            let tau = if target > self.turbo_boost {
                (turbo.spool_up_s * turbo.spool_ref_rpm) / js::max(rpm, idle_rpm)
            } else {
                turbo.spool_down_s
            };
            self.turbo_boost += (target - self.turbo_boost) * js::min(1.0, dt / js::max(1e-6, tau));
        }
        if !self.turbo_boost.is_finite() {
            self.turbo_boost = 0.0;
        }
        let mut bar = 1.0 + if turbo.max_boost > 0.0 { (turbo.display_max_boost_bar * self.turbo_boost) / turbo.max_boost } else { 0.0 };
        if let Some(extra) = self.config.engine.extra_turbos.as_ref() {
            for (i, et) in extra.iter().enumerate() {
                let et_wg_cap = et.max_boost * wg_scale;
                let et_base = if self.electric_only { 0.0 } else { js::min(et_wg_cap, turbo_boost_asked(et, rpm, plate)) };
                let et_target = match et.anti_lag.as_ref() {
                    Some(al) if !self.electric_only && self.gear > 0 && rpm > al.min_rpm && plate < al.below_plate => js::max(et_base, al.boost),
                    _ => et_base,
                };
                let cur = self.extra_turbo_boosts[i];
                let et_tau = if et_target > cur { (et.spool_up_s * et.spool_ref_rpm) / js::max(rpm, idle_rpm) } else { et.spool_down_s };
                let next = cur + (et_target - cur) * js::min(1.0, dt / js::max(1e-6, et_tau));
                self.extra_turbo_boosts[i] = if next.is_finite() { next } else { 0.0 };
                if et.max_boost > 0.0 {
                    bar += (et.display_max_boost_bar * self.extra_turbo_boosts[i]) / et.max_boost;
                }
            }
        }
        self.turbo_boost_bar = bar;
    }

    /// `updateOutputs`: the telemetry from the state (`dt` 0: no accelerations).
    pub fn update_outputs(&mut self, dt: f64) {
        self.update_basis();
        let mut mp = self.position;
        mp.add_scaled_vector(self.ey, -self.config.chassis.cg_height);
        self.model_position = mp;
        let rpm = self.rpm();
        let brake_bias = self.brake_bias();
        let inp = self.last_inputs;
        let t = &mut self.telemetry;
        t.speed_kmh = self.velocity.length() * 3.6;
        t.rpm = rpm;
        t.gear = self.gear;
        t.throttle = inp.throttle;
        t.brake = inp.brake;
        t.steer = inp.steer;
        t.clutch_engagement = self.clutch_engagement;
        t.clutch_slip = self.clutch_slip_norm;
        t.engine_stalled = self.stall.stalled();
        t.electric_only = self.electric_only;
        if dt > 0.0 {
            let mut v = self.velocity;
            v.sub(self.prev_velocity);
            v.divide_scalar(dt);
            t.lon_g = v.dot(self.ez) / G;
            t.lat_g = v.dot(self.ex) / G;
            t.vert_g = v.dot(self.ey) / G;
        }
        for (i, w) in self.wheels.iter().enumerate() {
            t.wheel_speed[i] = w.omega;
            t.wheel_sr[i] = w.slip_ratio;
            t.slip_angle[i] = w.slip_angle_rad * RAD2DEG;
            t.bumpstop_up_travel[i] = w.bump_stop_travel;
            t.tyre_load_n[i] = w.fz;
            t.circle_fraction[i] = w.circle_fraction;
            // The surface last touched; no grip while the wheel is in the air
            t.surface[i] = w.ground.surface;
            t.surface_grip[i] = if w.grounded { w.ground.grip } else { 0.0 };
            t.camber_deg[i] = w.camber_left_rad * RAD2DEG * if w.is_left { 1.0 } else { -1.0 };
            t.tyre_surface_temp_c[i] = w.surface_temp_c;
            t.tyre_core_temp_c[i] = w.core_temp_c;
            t.tyre_pressure_psi[i] = w.pressure_psi;
        }
        t.aero_height_front = self.ride_front;
        t.aero_height_rear = self.ride_rear;
        t.aero_height = 0.5 * (self.ride_front + self.ride_rear);
        t.aero_balance = if self.aero_down_n > 1.0 { (100.0 * self.aero_front_n) / self.aero_down_n } else { 0.0 };
        t.downforce_n = self.aero_down_n;
        t.drag_n = self.aero_drag_n;
        let ers = &self.config.ers;
        t.ers_charge = self.ers_energy_j / ers.ers_max_charge;
        t.ers_current_charge = self.ers_energy_j;
        t.ers_max_charge = ers.ers_max_charge;
        t.ers_max_deploy = ers.ers_max_deploy;
        t.mguk_power = self.mguk_torque * self.engine_omega;
        t.ers_charging = t.mguk_power < 0.0;
        t.lap_deploy_j = self.lap_deploy_j;
        t.lap_harvest_j = self.lap_harvest_j;
        t.performance_mode = self.performance_mode;
        t.drs = self.drs_blend;
        t.drs_open = self.drs_open;
        t.wall_contact = self.wall_contact_step;
        t.wall_impact_ms = self.wall_impact_step;
        t.lsd_locking_torque = self.lsd_lock_torque;
        t.brake_bias = brake_bias;
        t.compound = self.compound;
    }

    /// Every tyre's temperatures at `temp_c`: surface, core, each band's surface, core and carcass, and every
    /// circumferential sector (the oracle exporter's `flatCar` tyre state).
    pub fn set_uniform_tyre_temps(&mut self, temp_c: f64) {
        #[allow(clippy::cast_possible_truncation)]
        let t32 = temp_c as f32;
        for w in &mut self.wheels {
            w.surface_temp_c = temp_c;
            w.core_temp_c = temp_c;
            for b in 0..3 {
                w.band_temps_c[b] = temp_c;
                w.band_core_temps_c[b] = temp_c;
                w.band_carcass_temps_c[b] = temp_c;
            }
            w.circumferential_temps_c.fill(t32);
        }
    }
}

const _: () = assert!(SUBSTEPS == 4);
