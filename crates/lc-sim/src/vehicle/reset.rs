//! `VehiclePhysics.reset` and `roadAttitude`: a car placed on the road at rest or rolling, its springs settled.

use lc_math::det64;
use lc_track::{GroundHit, GroundQuery};

use super::FIXED_DT;
use super::contact::WallQuery;
use super::helpers::*;
use super::math3d::EulerOrder;
use super::state::{VehicleInputs, VehiclePhysics};
use super::substep::or_js;
use crate::aero_road_frame::{reset_wing_aero_lag_state, road_normal_strut_scale};
use crate::js;
use crate::vehicle::config_ext::turbo_steady_boost;

/// Pinned settle sub-steps per sub-step of a step (`300 * substeps`).
const SETTLE_PINNED_STEPS: usize = 300;
/// Braked settle sub-steps per sub-step of a step at a standing start (`600 * substeps`).
const SETTLE_BRAKED_STEPS: usize = 600;

impl VehiclePhysics {
    /// `reset`: the car placed at (x, z) heading `yaw_rad`, at rest or rolling at `speed_ms`, seated on the road's grade
    /// and camber with its springs settled. `keep_tyres` keeps the tyres' state when it is one a tyre can have.
    #[allow(clippy::too_many_arguments, clippy::too_many_lines)]
    pub fn reset(
        &mut self,
        x: f64,
        z: f64,
        yaw_rad: f64,
        speed_ms: f64,
        keep_tyres: bool,
        ground: &dyn GroundQuery,
        walls: Option<&dyn WallQuery>,
    ) {
        let cg_height = self.config.chassis.cg_height;
        let probe_y = 1e4;
        let mut hit = GroundHit::default();
        let ground_y = if ground.query(x, z, probe_y, &mut hit) { hit.height } else { 0.0 };
        let pitch = det64::asin(self.static_pitch_sin());
        // Seated on the road's grade and camber, not level: level on a 10 % hill, one axle starts deep in its bump
        // rubber and the other past its droop stop, and that spring torque pitches the car over before it is released
        let (grade_rad, bank_rad) = self.road_attitude(x, z, yaw_rad, ground_y, &mut hit, ground);
        self.quaternion.set_from_euler(pitch - grade_rad, yaw_rad, bank_rad, EulerOrder::Yxz);
        self.position.set(x, ground_y + cg_height + self.ride_height_offset_m, z);
        self.clear_dynamic_state();
        self.velocity.set(0.0, 0.0, 0.0);
        self.angular_velocity.set(0.0, 0.0, 0.0);
        self.prev_velocity.set(0.0, 0.0, 0.0);
        self.time_accumulator = 0.0;
        self.gear = 1;
        self.shift_timer = 0.0;
        self.pending_shift = 0;
        self.pattern_lock_s = 0.0;
        self.manual_shift.clear();
        self.since_upshift_s = f64::INFINITY;
        self.since_downshift_s = f64::INFINITY;
        self.limiter_timer = 0.0;
        if let Some(ers) = self.ers2026.as_mut() {
            ers.reset();
        }
        // A placement starts a part lap: its braking is no lap's record
        self.lap_from_line = false;
        self.standing_start_lockout = speed_ms <= 0.1 && self.config.ers.standing_start_lockout_kmh.unwrap_or(0.0) > 0.0;
        self.mgu_h_power_w = 0.0;
        self.engine_omega = self.config.engine.idle_rpm * RPM2RADS;
        self.turbo_boost_bar = 1.0;
        self.turbo_boost = 0.0;
        self.extra_turbo_boosts.fill(0.0);
        self.electric_only = false;
        self.pit_ev_fired = false;
        // A placement is not the driver's: no over-rev harm while the car settles into its gear
        self.engine_grace_s = super::engine_health::PLACEMENT_GRACE_S;
        self.pit_ev_steady_s = 0.0;
        self.pit_ev_prev_kmh = speed_ms * 3.6;
        self.drs_open = false;
        self.drs_blend = 0.0;
        self.drs_requested = false;
        self.drs_queue = None;
        self.drs_armed_zones.fill(false);
        self.last_drs_zone = None;
        self.track_progress = f64::NAN;
        self.ers_run_up_fill_armed = false;
        self.wall_contact_now = false;
        self.map_aero_front_n = 0.0;
        self.map_aero_rear_n = 0.0;
        self.map_aero_drag_n = 0.0;
        reset_wing_aero_lag_state(&mut self.wing_aero_lag);
        self.wall_prev_cg = self.position;
        self.wall_prev_quat = self.quaternion;
        // Tyres kept through a placement are only worth keeping while their state is one a tyre can have
        if !keep_tyres || !self.tyre_state_sane() {
            self.set_tyre_blanket_state();
        }

        // Hubs at their static height over the local ground
        self.update_basis();
        for i in 0..4 {
            let mut p = self.wheels[i].hardpoint;
            p.apply_quaternion(self.quaternion).add(self.position);
            let gy = if ground.query(p.x, p.z, p.y + GROUND_PROBE_UP_M, &mut self.wheels[i].ground) {
                self.wheels[i].ground.height
            } else {
                ground_y
            };
            let is_front = self.wheels[i].is_front;
            let r0 = {
                let tyre = self.tyre(if is_front { 0 } else { 1 });
                if is_front { tyre.data.front.radius } else { tyre.data.rear.radius }
            };
            let fz0 = self.static_corner_load(is_front);
            let rate = self.tyre_vertical_rate(&self.wheels[i]);
            let w = &mut self.wheels[i];
            let ny = js::max(0.3, w.ground.ny);
            w.hub_y = gy + (r0 - fz0 / rate) / ny;
            w.hub_vy = 0.0;
            w.contact_y = gy;
            w.slip_ratio = 0.0;
            w.tan_slip_angle = 0.0;
            w.omega = 0.0;
            w.compliance_rad = 0.0;
            w.camber_compliance_rad = 0.0;
            w.rear_toe_compliance_rad = 0.0;
            w.twist_rad = 0.0;
            w.twist_steer_rad = f64::NAN;
        }
        // Lift the body so the hardpoints sit at their static distance above the hubs
        let ey = self.ey;
        let reset_up_y = js::max(0.3, ey.y);
        let mut dy = 0.0;
        for w in &self.wheels {
            let mut p = w.hardpoint;
            p.apply_quaternion(self.quaternion).add(self.position);
            let g = [w.ground.nx, w.ground.ny, w.ground.nz];
            let strut_scale = road_normal_strut_scale(true, g, [ey.x, ey.y, ey.z], reset_up_y);
            dy += w.hub_y + w.static_hub_dist / strut_scale - p.y;
        }
        self.position.y += dy / 4.0;

        // Settle: hold the car in place horizontally while the springs find equilibrium (on a rolling road at
        // `speed_ms`, so the aero load is already on the springs), then let it sit on its brakes so the tyre carcasses
        // wind up against any slope. Always at full resolution, so AI opponents share the player car's static
        // equilibrium.
        let saved_ai_lite = self.ai_lite_physics;
        self.ai_lite_physics = false;
        self.probe_elapsed_s = 0.0;
        let substeps = Self::SUBSTEPS;
        let h = FIXED_DT / substeps as f64;
        let rolling = speed_ms > 0.0;
        let hold = VehicleInputs { throttle: 0.0, brake: if rolling { 0.0 } else { 1.0 }, steer: 0.0, ..Default::default() };
        if rolling {
            self.gear = self.gear_for_speed(speed_ms);
        }
        self.pinned_for_settle = true;
        for k in 0..SETTLE_PINNED_STEPS * substeps {
            self.update_basis();
            self.velocity.x = speed_ms * self.ez.x;
            self.velocity.z = speed_ms * self.ez.z;
            // Free-rolling at the road speed under each tyre: held at speed / r, the tyres would drive (or brake) the
            // pinned car through the whole settle, and on a grade that thrust pitches it up
            for w in &mut self.wheels {
                let v = if k == 0 { speed_ms } else { js::max(0.0, w.vx) };
                w.omega = v / js::max(MIN_ROLLING_RADIUS_M, or_js(w.rolling_radius, 0.35));
            }
            if rolling {
                self.engine_omega = self.driven_omega() * self.total_ratio();
            }
            self.substep(h, &hold, true, h, true, ground, walls, None);
            self.position.x = x;
            self.position.z = z;
            self.angular_velocity.y = 0.0;
        }
        self.pinned_for_settle = false;
        if !rolling {
            for _ in 0..SETTLE_BRAKED_STEPS * substeps {
                self.substep(h, &hold, true, h, true, ground, walls, None);
            }
        }
        self.ai_lite_physics = saved_ai_lite;
        if rolling {
            // Released along the road's slope, not level: level off a 7 % downhill at 250 km/h, the car would fly
            // off the road for half a second
            self.update_basis();
            let hx = self.ez.x;
            let hz = self.ez.z;
            let hl = or_js(js::hypot(hx, hz), 1.0);
            let wh = &self.wheels;
            let slope = (0.5 * (wh[0].contact_y + wh[1].contact_y) - 0.5 * (wh[2].contact_y + wh[3].contact_y)) / self.wheelbase_m;
            let n = js::hypot(1.0, slope);
            self.velocity.set((speed_ms * hx) / hl / n, (speed_ms * slope) / n, (speed_ms * hz) / hl / n);
            self.angular_velocity.set(0.0, 0.0, 0.0);
            let vy = self.velocity.y;
            for w in &mut self.wheels {
                w.omega = speed_ms / js::max(MIN_ROLLING_RADIUS_M, or_js(w.rolling_radius, 0.35));
                w.hub_vy = vy;
                w.slip_ratio = 0.0;
                w.tan_slip_angle = 0.0;
            }
            // A rolling start is a car already driving: its turbo spooled for the road rpm, capped by the wastegate
            // setting
            let rpm = self.rpm();
            let wg_scale = clamp(self.turbo_wastegate_scale, 0.4, 1.0);
            self.turbo_boost = match &self.config.engine.turbo {
                Some(turbo) => js::min(turbo.max_boost * wg_scale, turbo_steady_boost(turbo, rpm)),
                None => 0.0,
            };
            if let Some(extra) = &self.config.engine.extra_turbos {
                for (i, et) in extra.iter().enumerate() {
                    self.extra_turbo_boosts[i] = js::min(et.max_boost * wg_scale, turbo_steady_boost(et, rpm));
                }
            }
        } else {
            self.velocity.set(0.0, 0.0, 0.0);
            self.angular_velocity.set(0.0, 0.0, 0.0);
        }
        self.prev_velocity = self.velocity;
        self.rear_kin_key.fill(f64::NAN);
        self.ffb_subframe_len = 0;
        self.ffb_step_sum = 0.0;
        self.ffb_step_samples = 0;
        self.last_cmd_steer_rad = f64::NAN;
        self.cmd_steer_rate_rad_s = 0.0;
        self.update_outputs(0.0);
    }

    /// `roadAttitude`: grade along the heading (rad, + = uphill) and camber across it (rad, + = left side higher) of
    /// the ground under the four tyres of a car placed at (x, z) heading `yaw_rad`. A corner with no ground under it
    /// reads as `ground_y`; a cliff edge or a wall face under one corner is clamped to a believable road.
    pub fn road_attitude(
        &self,
        x: f64,
        z: f64,
        yaw_rad: f64,
        ground_y: f64,
        hit: &mut GroundHit,
        ground: &dyn GroundQuery,
    ) -> (f64, f64) {
        let fx = det64::sin(yaw_rad);
        let fz = det64::cos(yaw_rad);
        let a = self.cg_to_front_m;
        let b = self.cg_to_rear_m;
        let tf = 0.5 * self.config.chassis.track_width_front;
        let tr = 0.5 * self.config.chassis.track_width_rear;
        // Body +left = up × forward = (fz, 0, −fx)
        let mut at = |along: f64, left: f64| {
            let px = x + fx * along + fz * left;
            let pz = z + fz * along - fx * left;
            if ground.query(px, pz, ground_y + ROAD_ATTITUDE_PROBE_UP_M, hit) { hit.height } else { ground_y }
        };
        let fl = at(a, tf);
        let fr = at(a, -tf);
        let rl = at(-b, tr);
        let rr = at(-b, -tr);
        let grade_rad = det64::atan2(0.5 * (fl + fr) - 0.5 * (rl + rr), a + b);
        let bank_rad = det64::atan2(0.5 * (fl + rl) - 0.5 * (fr + rr), tf + tr);
        let lim = ROAD_ATTITUDE_MAX_RAD;
        (clamp(grade_rad, -lim, lim), clamp(bank_rad, -lim, lim))
    }
}
