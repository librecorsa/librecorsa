//! The aero and plank of `VehiclePhysics.ts`: the wake as this car feels it, the cooling openings, the wing-element
//! and ride-height-map aero paths, the side force, and the plank's skid contact and its log.
//!
//! The TS module temps (`_carWake`, `_coolAero`, `_air`, `_p`, `_f`, `_nFront`, `_nRear`, the plank scratch) are locals
//! here. The ground is passed per call.

use lc_math::det64;
use lc_track::{GroundHit, GroundQuery, SurfaceKind};

use super::helpers::*;
use super::math3d::Vec3;
use super::state::{DrsFlaps, VehiclePhysics, WheelState};
use crate::aero_road_frame::{
    WheelRoadContact, axle_road_clearance, convective_aero_lag_alpha, evaluate_aero_side_force, road_relative_roll_rad, wagner_aero_blend,
};
use crate::aero_wake::{AeroWakeState, DEFAULT_AERO_WAKE, evaluate_roll_aero_factor};
use crate::config::{HeightRef, WingName};
use crate::js;
use crate::plank_contact::{PLANK_FAR_M, PLANK_OUTLINE_MAX, PlankContactTelemetry, new_plank_outline};
use crate::road_texture::road_texture_height_m;
use crate::v4::PhysicsModel;
use crate::v4::aero_v4::YAW_MAX_RAD;
use crate::v4::aero_yaw::{SIN_EDGE, air_yaw_rad, past_edge, side_past_edge};

/// `openFlaps`: the flaps the driver's DRS opens now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenFlaps {
    /// Both.
    FrontRear,
    /// The rear alone (DRS).
    Rear,
    /// The front alone (2026 Low Grip Conditions).
    Front,
}

/// `_coolAero`: the areas the cooling openings add away from their baseline (m²).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CoolingAero {
    pub cd_a: f64,
    pub cl_a_front: f64,
    pub cl_a_rear: f64,
}

fn road_contact(w: &WheelState) -> WheelRoadContact {
    WheelRoadContact { grounded: w.grounded, hardpoint_world: w.hardpoint_world.to_array(), ground_normal: [w.ground.nx, w.ground.ny, w.ground.nz] }
}

fn vec3(a: [f64; 3]) -> Vec3 {
    Vec3::new(a[0], a[1], a[2])
}

impl VehiclePhysics {
    /// `openFlaps`.
    #[must_use]
    pub fn open_flaps(&self) -> OpenFlaps {
        match self.drs_flaps {
            DrsFlaps::FrontRear if self.flaps_low_grip == Some(true) => OpenFlaps::Front,
            DrsFlaps::FrontRear => OpenFlaps::FrontRear,
            DrsFlaps::Rear => OpenFlaps::Rear,
        }
    }

    /// A body-frame point in the world (`_p.set(x, y, z).applyQuaternion(q).add(position)`).
    fn body_point(&self, x: f64, y: f64, z: f64) -> Vec3 {
        let mut p = Vec3::new(x, y, z).rotated(self.quaternion);
        p.add(self.position);
        p
    }

    /// The clearance of the pickup at body (0, `y`, `z`) over the road between wheels `l` and `r`, and that road's
    /// normal (`axleRoadClearance`).
    fn axle_clearance(&self, y: f64, z: f64, l: usize, r: usize) -> (f64, [f64; 3]) {
        let p = self.body_point(0.0, y, z);
        let (wl, wr) = (&self.wheels[l], &self.wheels[r]);
        axle_road_clearance(p.to_array(), &road_contact(wl), &road_contact(wr), self.ground_y_under(wl), self.ground_y_under(wr))
    }

    /// The body's pitch and roll (rad) against the road under it, the slope and the banking taken out: the road's normal
    /// is the mean of the front and rear axles' (as the floor's clearance reads it), a wheel in the air leaving its
    /// axle the other's, all four the world's up. Each has the sign of the world-frame angle (`HudFrame::pitch_rad`,
    /// nose down positive, and `roll_rad`, left side up positive), so on flat ground they are the body's own pitch and
    /// roll.
    #[must_use]
    pub fn road_relative_pitch_roll_rad(&self) -> (f64, f64) {
        let (_, n_front) = self.axle_clearance(self.floor_offset_y, self.cg_to_front_m, 0, 1);
        let (_, n_rear) = self.axle_clearance(self.floor_offset_y, -self.cg_to_rear_m, 2, 3);
        let n = [n_front[0] + n_rear[0], n_front[1] + n_rear[1], n_front[2] + n_rear[2]];
        let len = js::hypot3(n[0], n[1], n[2]);
        let n = if len > 1e-6 { [n[0] / len, n[1] / len, n[2] / len] } else { [0.0, 1.0, 0.0] };
        let ez = self.ez;
        let pitch = det64::asin(clamp(-(ez.x * n[0] + ez.y * n[1] + ez.z * n[2]), -1.0, 1.0));
        (pitch, road_relative_roll_rad(self.ex.to_array(), n_front, n_rear))
    }

    /// `carWake`: the wake's multipliers as this car feels them. Only the drag and the two downforce multipliers
    /// are read; the rest are clean air's.
    #[must_use]
    pub fn car_wake(&self) -> AeroWakeState {
        let wake = self.aero_wake;
        let ws = self.config.aero.wake_sensitivity.as_ref();
        let tow = self.wake_tow_drag_mult;
        let mut out = DEFAULT_AERO_WAKE;
        if tow == 1.0 {
            let Some(ws) = ws else { return wake };
            out.drag_multiplier = 1.0 - ws.damage_drag_mult * (1.0 - wake.drag_multiplier);
        } else {
            let damage = self.damage_drag_mult;
            out.drag_multiplier = self.tow_drag_multiplier() * ws.map_or(damage, |ws| 1.0 - ws.damage_drag_mult * (1.0 - damage));
        }
        out.front_downforce_multiplier =
            ws.map_or(wake.front_downforce_multiplier, |ws| 1.0 - ws.front_lift_wake_mult * (1.0 - wake.front_downforce_multiplier));
        out.rear_downforce_multiplier =
            ws.map_or(wake.rear_downforce_multiplier, |ws| 1.0 - ws.diffuser_draft_lift_mult * (1.0 - wake.rear_downforce_multiplier));
        out
    }

    /// `coolingAero`: drag and downforce areas the cooling openings add away from their baseline (m²): the brake ducts
    /// at their own axle, the radiator 65 / 35 front / rear.
    #[must_use]
    pub fn cooling_aero(&self) -> CoolingAero {
        let Some(c) = self.config.aero.cooling.as_ref() else { return CoolingAero::default() };
        let (f, r, rad) = (self.cooling_steps.brake_duct_front, self.cooling_steps.brake_duct_rear, self.cooling_steps.radiator);
        CoolingAero {
            cd_a: f * c.brake_duct_front_cd_a_per_step + r * c.brake_duct_rear_cd_a_per_step + rad * c.radiator_cd_a_per_step,
            cl_a_front: f * c.brake_duct_front_cl_a_per_step + 0.65 * rad * c.radiator_cl_a_per_step,
            cl_a_rear: r * c.brake_duct_rear_cl_a_per_step + 0.35 * rad * c.radiator_cl_a_per_step,
        }
    }

    /// `applyAeroSideForce`: the aerodynamic side force and weathercock yaw moment at the side centre of pressure.
    pub fn apply_aero_side_force(&mut self, air: Vec3) {
        let (side_n, f) = evaluate_aero_side_force(
            air.to_array(),
            self.angular_velocity.to_array(),
            self.ex.to_array(),
            self.ey.to_array(),
            self.ez.to_array(),
            self.air_density,
            &self.aero_side_params,
        );
        if side_n == 0.0 {
            return;
        }
        let p = self.body_point(0.0, self.aero_side_params.pos_y, self.aero_side_params.pos_z);
        self.add_force_at(vec3(f), p);
    }

    /// A side force (N, + along the body's x) at the side centre of pressure's height, `z` ahead of the centre of gravity.
    fn add_side_force(&mut self, side_n: f64, z: f64) {
        let mut f = self.ex;
        f.multiply_scalar(side_n);
        let p = self.body_point(0.0, self.aero_side_params.pos_y, z);
        self.add_force_at(f, p);
    }

    /// V4: the side force of a car past 15° of yaw ([`side_past_edge`]) and its yaw moment, put on the car.
    fn add_side_past_edge(&mut self, yaw: f64, edge_side_n: f64, edge_drag_n: f64, drag_n: f64) -> (f64, f64) {
        let mid_z = 0.5 * (self.cg_to_front_m - self.cg_to_rear_m);
        let (n, z) = side_past_edge(yaw, edge_side_n, edge_drag_n, drag_n, self.aero_side_params.pos_z, mid_z);
        let side_n = if yaw > 0.0 { -n } else { n };
        self.add_side_force(side_n, z);
        (side_n, side_n * z)
    }

    /// The air over the car (`_air`): its velocity less the wind.
    fn air_velocity(&self) -> Vec3 {
        let mut air = self.velocity;
        air.sub(self.wind_world);
        air
    }

    /// `applyAero`: front wing, venturi floor and rear wing on the current ride heights, with wake, roll, yaw and
    /// convective lag.
    #[allow(clippy::too_many_lines)]
    pub fn apply_aero(&mut self, h: f64) {
        let a = self.cg_to_front_m;
        let b = self.cg_to_rear_m;
        let l = self.wheelbase_m;

        // Floor clearances at the axles perpendicular to the local road plane
        let (ride_front, n_front) = self.axle_clearance(self.floor_offset_y, a, 0, 1);
        let (ride_rear, n_rear) = self.axle_clearance(self.floor_offset_y, -b, 2, 3);
        self.ride_front = ride_front;
        self.ride_rear = ride_rear;
        let h_mean = 0.5 * (ride_front + ride_rear);
        let rake_deg = det64::atan2(ride_rear - ride_front, l) * RAD2DEG;
        let pitch_delta = rake_deg - self.static_rake_deg;
        let wake = self.car_wake();

        let air = self.air_velocity();
        let v_f = air.dot(self.ez);
        let q = 0.5 * self.air_density * v_f * v_f;
        let speed = air.length();
        let alpha = convective_aero_lag_alpha(h, l, speed);
        // Lift square to the flow (`liftNormalToAir`): the body's up axis less its part along the air's direction
        let mut lift_up = self.ey;
        if self.config.aero.lift_normal_to_air == Some(true) && speed > 1.0 {
            lift_up.add_scaled_vector(air, -self.ey.dot(air) / (speed * speed));
            let len = lift_up.length();
            if len > 1e-6 {
                lift_up.multiply_scalar(1.0 / len);
            } else {
                lift_up = self.ey;
            }
        }
        let floor_roll_mult = evaluate_roll_aero_factor(road_relative_roll_rad(self.ex.to_array(), n_front, n_rear));
        // Air slip angle in the body frame, as the map-aero path reads it
        let yaw_deg = if v_f.abs() > 1.0 { det64::atan2(air.dot(self.ex), v_f.abs()).abs() * RAD2DEG } else { 0.0 };
        self.aero_yaw_deg = yaw_deg;
        let mut down = 0.0;
        let mut front = 0.0;
        let cool = self.cooling_aero();
        let mut drag = (self.config.aero.drag + cool.cd_a) * wake.drag_multiplier;
        // With the elements' own drag heights: Σ drag area × height, the bodywork's at `dragCentreY`
        let per_element = self.drag_at_elements;
        let body_y = self.config.aero.drag_centre_y.unwrap_or(0.0);
        let mut drag_moment = if per_element { drag * body_y } else { 0.0 };

        let blend = if self.wing_aero_lag.initialized { alpha } else { 1.0 };
        let flaps = self.open_flaps();
        for i in 0..self.wings.len() {
            let (f, p) = {
                let wing = &self.wings[i];
                let s = &wing.spec;
                let rh = match s.height_ref {
                    HeightRef::Front => ride_front,
                    HeightRef::Rear => ride_rear,
                    HeightRef::Mean => h_mean,
                };
                let aoa = if s.name == WingName::VenturiFloor { rake_deg } else { s.angle_deg + pitch_delta };
                let mut cl = wing.aoa_cl.evaluate(aoa) * wing.gh_cl.evaluate(rh);
                let mut cd = wing.aoa_cd.evaluate(aoa) * wing.gh_cd.evaluate(rh);
                if s.name == WingName::VenturiFloor {
                    cl *= floor_roll_mult;
                }
                if let Some(y) = &wing.yaw_cl {
                    cl *= y.evaluate(yaw_deg);
                }
                if let Some(y) = &wing.yaw_cd {
                    cd *= y.evaluate(yaw_deg);
                }
                if let Some(drs) = &s.drs
                    && !(flaps == OpenFlaps::Rear && s.name == WingName::FrontWing)
                    && !(flaps == OpenFlaps::Front && s.name == WingName::RearWing)
                {
                    cl *= 1.0 + (drs.cl_mult - 1.0) * self.drs_blend;
                    cd *= 1.0 + (drs.cd_mult - 1.0) * self.drs_blend;
                }
                let wake_cl_mult = match s.name {
                    WingName::FrontWing => wake.front_downforce_multiplier,
                    WingName::RearWing => wake.rear_downforce_multiplier,
                    WingName::VenturiFloor => 0.5 * (wake.front_downforce_multiplier + wake.rear_downforce_multiplier),
                };
                let cl_a_target = cl * s.area * wake_cl_mult;
                let prev = self.wing_aero_lag.wing_cl_a[i];
                let lag_cl_a = prev + (cl_a_target - prev) * blend;
                self.wing_aero_lag.wing_cl_a[i] = lag_cl_a;
                let cl_a = wagner_aero_blend(cl_a_target, lag_cl_a);
                let fd = q * cl_a;
                let drag_area = cd * s.area * wake.drag_multiplier;
                drag += drag_area;
                if per_element {
                    drag_moment += drag_area * s.drag_y.unwrap_or(body_y);
                }
                down += fd;
                front += fd * ((s.position_z + b) / l);
                let mut f = lift_up;
                f.multiply_scalar(-fd);
                (f, self.body_point(0.0, self.floor_offset_y, s.position_z))
            };
            self.add_force_at(f, p);
        }
        // Bodywork lift at the axles, with what the cooling openings add or spill
        let body_front_target = self.config.aero.front_lift + cool.cl_a_front;
        let body_rear_target = self.config.aero.rear_lift + cool.cl_a_rear;
        let lag = &mut self.wing_aero_lag;
        lag.body_front_cl_a += (body_front_target - lag.body_front_cl_a) * blend;
        lag.body_rear_cl_a += (body_rear_target - lag.body_rear_cl_a) * blend;
        let body_front_cl_a = wagner_aero_blend(body_front_target, lag.body_front_cl_a);
        let body_rear_cl_a = wagner_aero_blend(body_rear_target, lag.body_rear_cl_a);
        for axle in 0..2 {
            let fd = q * (if axle == 0 { body_front_cl_a } else { body_rear_cl_a });
            let z = if axle == 0 { a } else { -b };
            down += fd;
            if axle == 0 {
                front += fd;
            }
            let mut f = lift_up;
            f.multiply_scalar(-fd);
            let p = self.body_point(0.0, self.floor_offset_y, z);
            self.add_force_at(f, p);
        }

        let drag_moment_target = if per_element { drag_moment } else { drag * body_y };
        let lag = &mut self.wing_aero_lag;
        lag.drag_cd_a += (drag - lag.drag_cd_a) * blend;
        lag.drag_moment_cd_a_y += (drag_moment_target - lag.drag_moment_cd_a_y) * blend;
        lag.initialized = true;
        let drag_cd_a = wagner_aero_blend(drag, lag.drag_cd_a);
        let drag_moment_cd_a_y = wagner_aero_blend(drag_moment_target, lag.drag_moment_cd_a_y);
        let drag_n = 0.5 * self.air_density * speed * speed * drag_cd_a;
        if speed > 1e-3 {
            if per_element && drag_cd_a > 1e-6 {
                self.add_drag_at_centre(air, drag_n / speed, Some(drag_moment_cd_a_y / drag_cd_a));
            } else {
                self.add_drag_at_centre(air, drag_n / speed, None);
            }
        }
        self.apply_aero_side_force(air);

        self.aero_down_n = down;
        self.aero_front_n = front;
        self.aero_drag_n = drag_n;
    }

    /// V4: the side force past 15° of yaw of a car with a ride-height map, its yaw rate's part of the sideways speed
    /// counted as [`evaluate_aero_side_force`] counts it. False, and nothing applied, up to 15°.
    fn apply_map_side_past_edge(&mut self, air: Vec3, edge_drag_share: f64) -> bool {
        let v_f = air.dot(self.ez);
        let v_side = air.dot(self.ex);
        let v_side_local = v_side + self.angular_velocity.dot(self.ey) * self.aero_side_params.pos_z;
        let v_plane_sq = v_f * v_f + v_side_local * v_side_local;
        let yaw = air_yaw_rad(v_f, v_side_local);
        if v_plane_sq < 1.0 || !past_edge(yaw) {
            return false;
        }
        let edge_side_n = 0.5 * self.air_density * v_plane_sq * self.aero_side_params.slope_area * SIN_EDGE;
        // A car spinning on the spot has no air speed, only its centre of pressure's
        let speed = air.length();
        let drag_in_plane_n = if speed > 1e-3 { self.map_aero_drag_n * ((v_f * v_f + v_side * v_side).sqrt() / speed) } else { 0.0 };
        self.add_side_past_edge(yaw, edge_side_n, drag_in_plane_n * edge_drag_share, drag_in_plane_n);
        true
    }

    /// `applyMapAero`: the 2D ride-height map aero (`AeroData.rhMap`): CL·A / CD·A × the ride-height tables × roll
    /// and yaw, the front share from the balance table, plus the wings' angle offsets and the active-aero flaps; each
    /// force lags by its own delay and acts at the axles. Nothing without a map. On V4 the side force past 15° of yaw
    /// is [`crate::v4::aero_yaw`]'s, as every other V4 car's.
    pub fn apply_map_aero(&mut self, h: f64) {
        let Some(map) = self.config.aero.rh_map.as_ref() else { return };
        let a = self.cg_to_front_m;
        let b = self.cg_to_rear_m;
        let l = self.wheelbase_m;
        let (ride_front, n_front) = self.axle_clearance(map.front_pickup_y, a, 0, 1);
        let (ride_rear, n_rear) = self.axle_clearance(map.rear_pickup_y, -b, 2, 3);
        let rake_deg = det64::atan2(ride_rear - ride_front, l) * RAD2DEG;
        let pitch_delta = rake_deg - self.static_rake_deg;
        let wake = self.car_wake();
        let cool = self.cooling_aero();

        let air = self.air_velocity();
        let v_f = air.dot(self.ez);
        let q = 0.5 * self.air_density * v_f * v_f;
        let roll_deg = road_relative_roll_rad(self.ex.to_array(), n_front, n_rear) * RAD2DEG;
        let v4 = self.model == PhysicsModel::V4;
        // Signed here (the map's yaw tables span ±); the wing path reads the magnitude
        let yaw_deg = if v4 {
            air_yaw_rad(v_f, air.dot(self.ex)) * RAD2DEG
        } else if v_f.abs() > 1.0 {
            det64::atan2(air.dot(self.ex), v_f.abs()) * RAD2DEG
        } else {
            0.0
        };
        let ml = self.map_luts.as_ref().expect("map luts");
        let rh = eval_rh_map(map, ride_front, ride_rear);
        let cl_mult = rh.cl * ml.roll_cl.evaluate(roll_deg) * ml.yaw_cl.evaluate(yaw_deg);
        let cd_mult = rh.cd * ml.roll_cd.evaluate(roll_deg) * ml.yaw_cd.evaluate(yaw_deg);
        let balance = clamp(rh.balance + ml.roll_balance.evaluate(roll_deg) + ml.yaw_balance.evaluate(yaw_deg), 0.0, 1.0);
        let act = &map.active_aero;
        let open = self.drs_blend;
        // One flap alone: the other's downforce change goes, and the drag reduction is the open one's share of it
        let flaps = self.open_flaps();
        let d_cl_a_front = if flaps == OpenFlaps::Rear { 0.0 } else { act.d_cl_a_front };
        let d_cl_a_rear = if flaps == OpenFlaps::Front { 0.0 } else { act.d_cl_a_rear };
        let d_flaps = act.d_cl_a_front.abs() + act.d_cl_a_rear.abs();
        let d_cd_a =
            if flaps != OpenFlaps::FrontRear && d_flaps > 0.0 { (act.d_cd_a * (d_cl_a_front.abs() + d_cl_a_rear.abs())) / d_flaps } else { act.d_cd_a };
        let cl_a = map.cl_a * cl_mult;
        let mut front = q * (cl_a * balance + d_cl_a_front * open + cool.cl_a_front);
        let mut rear = q * (cl_a * (1.0 - balance) + d_cl_a_rear * open + cool.cl_a_rear);
        let mut cd_a = map.cd_a * cd_mult + d_cd_a * open + cool.cd_a;
        // The wings' angle-of-attack offsets (body pitch included), split to the axles by their position
        for wing in self.wings.iter() {
            let s = &wing.spec;
            let aoa = s.angle_deg + pitch_delta;
            let fd = q * wing.aoa_cl.evaluate(aoa) * s.area;
            let share = clamp((s.position_z + b) / l, 0.0, 1.0);
            front += fd * share;
            rear += fd * (1.0 - share);
            cd_a += wing.aoa_cd.evaluate(aoa) * s.area;
        }
        // V4: the share of this drag the car has at 15° of yaw, where its yaw table goes on past that
        let edge = YAW_MAX_RAD * RAD2DEG;
        let edge_drag_share = if v4 && yaw_deg.abs() > edge && cd_a > 1e-6 {
            let more = ml.yaw_cd.evaluate(yaw_deg) - ml.yaw_cd.evaluate(clamp(yaw_deg, -edge, edge));
            1.0 - map.cd_a * rh.cd * ml.roll_cd.evaluate(roll_deg) * more / cd_a
        } else {
            1.0
        };
        front *= wake.front_downforce_multiplier;
        rear *= wake.rear_downforce_multiplier;
        let speed = air.length();
        let drag = 0.5 * self.air_density * speed * speed * cd_a * wake.drag_multiplier;
        let (front_lag, rear_lag, drag_lag) = (aero_lag(h, map.front_delay_s), aero_lag(h, map.rear_delay_s), aero_lag(h, map.drag_delay_s));
        self.ride_front = ride_front;
        self.ride_rear = ride_rear;
        self.aero_yaw_deg = yaw_deg.abs();
        self.map_aero_front_n += (front - self.map_aero_front_n) * front_lag;
        self.map_aero_rear_n += (rear - self.map_aero_rear_n) * rear_lag;
        self.map_aero_drag_n += (drag - self.map_aero_drag_n) * drag_lag;

        for axle in 0..2 {
            let mut f = self.ey;
            f.multiply_scalar(-(if axle == 0 { self.map_aero_front_n } else { self.map_aero_rear_n }));
            let p = self.body_point(0.0, self.floor_offset_y, if axle == 0 { a } else { -b });
            self.add_force_at(f, p);
        }
        if speed > 1e-3 {
            self.add_drag_at_centre(air, self.map_aero_drag_n / speed, None);
        }
        if !(v4 && self.apply_map_side_past_edge(air, edge_drag_share)) {
            self.apply_aero_side_force(air);
        }
        self.aero_down_n = self.map_aero_front_n + self.map_aero_rear_n;
        self.aero_front_n = self.map_aero_front_n;
        self.aero_drag_n = self.map_aero_drag_n;
    }

    /// V4: the 4D aero map read at the two ride heights, the air's yaw and the road-relative roll; the flaps' open
    /// deltas by the flap blend, the bodywork lift, the cooling openings, the wake and damage multipliers on top. The
    /// downforce acts at the axles along the lift direction, the drag at its centre, the side force at its centre of
    /// pressure; downforce and drag lag the air as the V3 aero's do. Past the map's 15° of yaw the side force is
    /// [`crate::v4::aero_yaw`]'s.
    pub fn apply_aero_v4(&mut self, h: f64) {
        // Built with the car under V4; here only for a car switched to V4 afterwards
        if self.v4_aero.map.is_none() {
            let mut m = crate::v4::aero_v4::AeroMap4D::from_config(&self.config);
            m.set_trim_deg(self.v4_aero.trim_deg());
            self.v4_aero.map = Some(alloc::sync::Arc::new(m));
        }
        let (front_target, rear_target) = (self.config.aero.front_target_height, self.config.aero.rear_target_height);
        let a = self.cg_to_front_m;
        let b = self.cg_to_rear_m;
        let l = self.wheelbase_m;
        let (ride_front, n_front) = self.axle_clearance(self.floor_offset_y, a, 0, 1);
        let (ride_rear, n_rear) = self.axle_clearance(self.floor_offset_y, -b, 2, 3);
        let roll = road_relative_roll_rad(self.ex.to_array(), n_front, n_rear);
        let air = self.air_velocity();
        let v_f = air.dot(self.ez);
        let v_side = air.dot(self.ex);
        let speed = air.length();
        let yaw = air_yaw_rad(v_f, v_side);
        let s = {
            let map = self.v4_aero.map.as_mut().expect("V4 aero map");
            if map.retargets(front_target, rear_target) {
                alloc::sync::Arc::make_mut(map).retarget(front_target, rear_target);
            }
            map.sample(ride_front, ride_rear, yaw, roll)
        };
        let wake = self.car_wake();
        let cool = self.cooling_aero();
        let open = self.drs_blend;
        let flaps = self.open_flaps();
        let front_open = if flaps == OpenFlaps::Rear { 0.0 } else { open };
        let rear_open = if flaps == OpenFlaps::Front { 0.0 } else { open };
        let cl_f = (s.cl_a_front + front_open * s.front_flap[0] + rear_open * s.rear_flap[0] + cool.cl_a_front) * wake.front_downforce_multiplier;
        let cl_r = (s.cl_a_rear + front_open * s.front_flap[1] + rear_open * s.rear_flap[1] + cool.cl_a_rear) * wake.rear_downforce_multiplier;
        let cd_extra = front_open * s.front_flap[2] + rear_open * s.rear_flap[2] + cool.cd_a;
        let body_y = self.config.aero.drag_centre_y.unwrap_or(0.0);
        let cd = (s.cd_a + cd_extra) * wake.drag_multiplier;
        let cd_y = (s.cd_a_y + cd_extra * body_y) * wake.drag_multiplier;

        // The convective lag, as the V3 aero's
        let alpha = convective_aero_lag_alpha(h, l, speed);
        let st = &mut self.v4_aero;
        let blend = if st.lag_started { alpha } else { 1.0 };
        let targets = [cl_f, cl_r, cd, cd_y];
        let mut now = [0.0; 4];
        for k in 0..4 {
            st.lag[k] += (targets[k] - st.lag[k]) * blend;
            now[k] = wagner_aero_blend(targets[k], st.lag[k]);
        }
        st.lag_started = true;
        st.diffuser_vel_ms = if st.rh_rear_valid && h > 0.0 { (ride_rear - st.rh_rear_prev) / h } else { 0.0 };
        st.rh_rear_prev = ride_rear;
        st.rh_rear_valid = true;
        st.floor_stall_fraction = s.floor_stall_fraction;

        // Lift square to the flow where the car asks for it
        let mut lift_up = self.ey;
        if self.config.aero.lift_normal_to_air == Some(true) && speed > 1.0 {
            lift_up.add_scaled_vector(air, -self.ey.dot(air) / (speed * speed));
            let len = lift_up.length();
            if len > 1e-6 {
                lift_up.multiply_scalar(1.0 / len);
            } else {
                lift_up = self.ey;
            }
        }
        let q = 0.5 * self.air_density * v_f * v_f;
        let (front_n, rear_n) = (q * now[0], q * now[1]);
        for (fd, z) in [(front_n, a), (rear_n, -b)] {
            let mut f = lift_up;
            f.multiply_scalar(-fd);
            let p = self.body_point(0.0, self.floor_offset_y, z);
            self.add_force_at(f, p);
        }
        let drag_n = 0.5 * self.air_density * speed * speed * now[2];
        if speed > 1e-3 {
            let centre = if now[2] > 1e-6 { Some(now[3] / now[2]) } else { None };
            self.add_drag_at_centre(air, drag_n / speed, centre);
        }
        // The side force (+ along the body's x) and its yaw moment, at the centre of pressure they put it at
        let v_plane_sq = v_f * v_f + v_side * v_side;
        let q_plane = 0.5 * self.air_density * v_plane_sq;
        let (mut side_n, mut yaw_moment_nm) = (0.0, 0.0);
        if past_edge(yaw) {
            // The map holds its 15° drag, so that is the drag acting now
            let drag_in_plane_n = drag_n * (v_plane_sq.sqrt() / speed);
            (side_n, yaw_moment_nm) = self.add_side_past_edge(yaw, q_plane * s.cy_a_side.abs(), drag_in_plane_n, drag_in_plane_n);
        } else if v_f.abs() > 1.0 {
            side_n = q_plane * s.cy_a_side;
            yaw_moment_nm = q_plane * s.cm_yaw_a;
            if side_n != 0.0 {
                self.add_side_force(side_n, s.cm_yaw_a / s.cy_a_side);
            }
        }
        self.v4_aero.side_n = side_n;
        self.v4_aero.yaw_moment_nm = yaw_moment_nm;
        self.ride_front = ride_front;
        self.ride_rear = ride_rear;
        self.aero_yaw_deg = yaw.abs() * RAD2DEG;
        self.aero_down_n = front_n + rear_n;
        self.aero_front_n = front_n;
        self.aero_drag_n = drag_n;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Plank

    /// The ground under a plank point from the AI-lite cache (`plankGroundRef`, 7 numbers a point): the plane under
    /// it from the step's first sub-step. None where that found no ground.
    fn plank_ref_hit(&self, r: usize, x: f64, z: f64) -> Option<GroundHit> {
        let rf = &self.plank_ground_ref;
        if rf[r] == 0.0 {
            return None;
        }
        let ny = js::max(0.2, rf[r + 5]);
        Some(GroundHit {
            height: rf[r + 3] - (rf[r + 4] * (x - rf[r + 1]) + rf[r + 6] * (z - rf[r + 2])) / ny,
            nx: rf[r + 4],
            ny: rf[r + 5],
            nz: rf[r + 6],
            ..GroundHit::default()
        })
    }

    fn store_plank_ref(&mut self, r: usize, found: bool, x: f64, z: f64, hit: &GroundHit) {
        let rf = &mut self.plank_ground_ref;
        rf[r] = if found { 1.0 } else { 0.0 };
        rf[r + 1] = x;
        rf[r + 2] = z;
        rf[r + 3] = hit.height;
        rf[r + 4] = hit.nx;
        rf[r + 5] = hit.ny;
        rf[r + 6] = hit.nz;
    }

    /// `applyPlankContact`: skid-block contact at the front and rear of the plank (floor reference plane), or the
    /// wearing skid block where the car has one (`AeroData.plankPhysics`).
    pub fn apply_plank_contact(&mut self, h: f64, first_of_step: bool, ground: &dyn GroundQuery) {
        self.plank_log.span_s += h;
        if self.config.aero.plank_physics.is_some() {
            self.apply_wearing_plank(h, first_of_step, ground);
            return;
        }
        let pl = self.config.aero.plank.clone();
        let y = pl.as_ref().map_or(self.floor_offset_y, |p| p.y);
        let lite = self.ai_lite_physics && AI_LITE_LEVERS.plank_probe_once_per_step;
        let mut hit = GroundHit::default();
        for axle in 0..2 {
            let z = match &pl {
                Some(p) => {
                    if axle == 0 {
                        p.front_z
                    } else {
                        p.rear_z
                    }
                }
                None => {
                    if axle == 0 {
                        self.cg_to_front_m
                    } else {
                        -self.cg_to_rear_m
                    }
                }
            };
            let p = self.body_point(0.0, y, z);
            let r = axle * 7;
            if lite && !first_of_step {
                // An AI-lite car's later sub-step: the plane under this end from the step's first sub-step
                let Some(h_ref) = self.plank_ref_hit(r, p.x, p.z) else { continue };
                hit.height = h_ref.height;
                hit.nx = h_ref.nx;
                hit.ny = h_ref.ny;
                hit.nz = h_ref.nz;
            } else {
                // The ground under the plank itself, probed from just above it
                let found = ground.query(p.x, p.z, p.y + PLANK_PROBE_UP_M, &mut hit);
                if lite {
                    self.store_plank_ref(r, found, p.x, p.z, &hit);
                }
                if !found {
                    continue;
                }
            }
            let pen = hit.height - p.y;
            self.log_plank_clearance(axle, -pen);
            if pen <= 0.0 {
                continue;
            }
            let n = Vec3::new(hit.nx, hit.ny, hit.nz);
            let mut rr = Vec3::ZERO;
            rr.sub_vectors(p, self.position);
            let mut v = Vec3::ZERO;
            v.cross_vectors(self.angular_velocity, rr).add(self.velocity);
            let vn = v.dot(n);
            let fn_ = js::max(0.0, PLANK_RATE * pen * n.y - PLANK_DAMP * vn);
            let mut f = n;
            f.multiply_scalar(fn_);
            v.add_scaled_vector(n, -vn);
            let vt = v.length();
            if vt > 1e-3 {
                f.add_scaled_vector(v, (-PLANK_FRICTION * fn_ * js::min(1.0, vt / 0.5)) / vt);
            }
            self.add_force_at(f, p);
            let work = if vt > 1e-3 { PLANK_FRICTION * fn_ * js::min(1.0, vt / 0.5) * vt * h } else { 0.0 };
            self.log_plank_contact(axle, fn_, work, h);
        }
    }

    /// `probePlankOutline`: the plank's outline (`AeroData.plankOutline`) against the road at the step's end, each
    /// point's clearance over the road and its texture. Read-only but for its log; nothing without an outline.
    pub fn probe_plank_outline(&mut self, dt: f64, ground: &dyn GroundQuery) {
        let Some(o) = self.config.aero.plank_outline.as_ref() else { return };
        let n = o.points.len().min(PLANK_OUTLINE_MAX);
        let mut hit = GroundHit::default();
        for k in 0..n {
            let pt = &o.points[k];
            let mut p = Vec3::new(pt.x, o.y, pt.z).rotated(self.quaternion);
            p.add(self.position);
            if !ground.query(p.x, p.z, p.y + PLANK_PROBE_UP_M, &mut hit) {
                continue;
            }
            if hit.height > p.y + PLANK_PROBE_UP_M {
                continue;
            }
            let profile = if hit.surface == SurfaceKind::Pitlane { None } else { self.road_profile };
            let texture_m = if ground.micro_texture() {
                road_texture_height_m(p.x, p.z, PLANK_OUTLINE_TEXTURE_HALF_LENGTH_M, None, profile, 1.0)
            } else {
                0.0
            };
            let clear_m = p.y - (hit.height + texture_m);
            let log = &mut self.outline_log;
            if clear_m < log.min_clear_m[k] {
                log.min_clear_m[k] = clear_m;
            }
            if clear_m <= 0.0 {
                log.contact_s[k] += dt;
            }
        }
    }

    /// `logPlankClearance`: how near point `k` came to the road this sub-step (m).
    pub fn log_plank_clearance(&mut self, k: usize, clearance_m: f64) {
        let log = &mut self.plank_log.min_clear_m;
        if clearance_m < log[k] {
            log[k] = clearance_m;
        }
    }

    /// `logPlankContact`: point `k` pressed into the road with `fn_` (N) for `h` (s), sliding `work_j` (J) off.
    pub fn log_plank_contact(&mut self, k: usize, fn_: f64, work_j: f64, h: f64) {
        if fn_.is_nan() || fn_ <= 0.0 {
            return;
        }
        let log = &mut self.plank_log;
        if fn_ > log.peak_n[k] {
            log.peak_n[k] = fn_;
        }
        log.work_j[k] += work_j;
        log.contact_s[k] += h;
    }

    /// `takePlankContact`: adds the plank's contact since the last call into `into` and starts the next window, its
    /// points in the rig frame `rig_up_m` above the body frame.
    pub fn take_plank_contact(&mut self, into: &mut PlankContactTelemetry, rig_up_m: f64) {
        let pl = self.config.aero.plank.as_ref();
        let y = pl.map_or(self.floor_offset_y, |p| p.y) + rig_up_m;
        let front_z = pl.map_or(self.cg_to_front_m, |p| p.front_z);
        let rear_z = pl.map_or(-self.cg_to_rear_m, |p| p.rear_z);
        // The skid block's corners (front-left, front-right, rear-left, rear-right), else the plank's ends
        let corners = self.config.aero.plank_physics.is_some();
        let n = if corners { 4 } else { 2 };
        for k in 0..n {
            into.points[3 * k] = if corners {
                if k % 2 == 0 { PLANK_HALF_WIDTH_M } else { -PLANK_HALF_WIDTH_M }
            } else {
                0.0
            };
            into.points[3 * k + 1] = if corners { y + 0.001 * self.plank_wear_mm[k] } else { y };
            into.points[3 * k + 2] = if if corners { k < 2 } else { k == 0 } { front_z } else { rear_z };
        }
        into.count = n as f64;
        into.half_width_m = PLANK_HALF_WIDTH_M;
        let log = &mut self.plank_log;
        for k in 0..4 {
            into.peak_n[k] = js::max(into.peak_n[k], log.peak_n[k]);
            into.work_j[k] += log.work_j[k];
            into.contact_s[k] += log.contact_s[k];
            into.min_clearance_m[k] = js::min(into.min_clearance_m[k], log.min_clear_m[k]);
            log.peak_n[k] = 0.0;
            log.work_j[k] = 0.0;
            log.contact_s[k] = 0.0;
            log.min_clear_m[k] = PLANK_FAR_M;
        }
        into.span_s += log.span_s;
        log.span_s = 0.0;
        let Some(o) = self.config.aero.plank_outline.as_ref() else { return };
        let out = into.outline.get_or_insert_with(new_plank_outline);
        let ol = &mut self.outline_log;
        let m = o.points.len().min(PLANK_OUTLINE_MAX);
        out.count = m as f64;
        for (k, pt) in o.points.iter().take(m).enumerate() {
            out.points[3 * k] = pt.x;
            out.points[3 * k + 1] = o.y + rig_up_m;
            out.points[3 * k + 2] = pt.z;
            out.skid[k] = if pt.skid { 1.0 } else { 0.0 };
        }
        for k in 0..PLANK_OUTLINE_MAX {
            out.min_clearance_m[k] = js::min(out.min_clearance_m[k], ol.min_clear_m[k]);
            out.contact_s[k] += ol.contact_s[k];
            ol.min_clear_m[k] = PLANK_FAR_M;
            ol.contact_s[k] = 0.0;
        }
    }

    /// `applyWearingPlank`: a skid block at the four corners of the plank (`ExponentialPlankData`), stiffening
    /// exponentially as it is pressed in, its sliding work wearing it down.
    pub fn apply_wearing_plank(&mut self, h: f64, first_of_step: bool, ground: &dyn GroundQuery) {
        let Some(pp) = self.config.aero.plank_physics.clone() else { return };
        let pl = self.config.aero.plank.as_ref();
        let y = pl.map_or(self.floor_offset_y, |p| p.y);
        let half_w = PLANK_HALF_WIDTH_M;
        let front_z = pl.map_or(self.cg_to_front_m, |p| p.front_z);
        let rear_z = pl.map_or(-self.cg_to_rear_m, |p| p.rear_z);

        let mut xs = [0.0; 4];
        let mut ys = [0.0; 4];
        let mut zs = [0.0; 4];
        let mut max_py = f64::NEG_INFINITY;
        for k in 0..4 {
            let z = if k < 2 { front_z } else { rear_z };
            let worn_m = 0.001 * self.plank_wear_mm[k];
            let p = self.body_point(if k % 2 == 0 { half_w } else { -half_w }, y + worn_m, z);
            xs[k] = p.x;
            ys[k] = p.y;
            zs[k] = p.z;
            if p.y > max_py {
                max_py = p.y;
            }
        }

        let lite = self.ai_lite_physics && AI_LITE_LEVERS.plank_probe_once_per_step;
        let mut hits = [GroundHit::default(); 4];
        let mut found_mask: u16 = 0;
        if lite && !first_of_step {
            for k in 0..4 {
                if let Some(hit) = self.plank_ref_hit(k * 7, xs[k], zs[k]) {
                    found_mask |= 1 << k;
                    let t = &mut hits[k];
                    t.height = hit.height;
                    t.nx = hit.nx;
                    t.ny = hit.ny;
                    t.nz = hit.nz;
                }
            }
        } else {
            if let Some(mask) = ground.query_many(&xs, &zs, max_py + PLANK_PROBE_UP_M, &mut hits, 4) {
                found_mask = mask;
            } else {
                for k in 0..4 {
                    if ground.query(xs[k], zs[k], ys[k] + PLANK_PROBE_UP_M, &mut hits[k]) {
                        found_mask |= 1 << k;
                    }
                }
            }
            if lite {
                for k in 0..4 {
                    let found = (found_mask >> k) & 1 != 0;
                    if found {
                        self.store_plank_ref(k * 7, true, xs[k], zs[k], &hits[k]);
                    } else {
                        self.plank_ground_ref[k * 7] = 0.0;
                    }
                }
            }
        }

        let pos = self.position;
        for k in 0..4 {
            if (found_mask >> k) & 1 == 0 {
                continue;
            }
            let hit = hits[k];
            let py = ys[k];
            if hit.height > py + PLANK_PROBE_UP_M {
                continue;
            }
            let pen = hit.height - py;
            self.log_plank_clearance(k, -pen);
            if pen <= 0.0 {
                continue;
            }
            let p = Vec3::new(xs[k], py, zs[k]);
            let n = Vec3::new(hit.nx, hit.ny, hit.nz);
            let mut rr = Vec3::ZERO;
            rr.sub_vectors(p, pos);
            let mut v = Vec3::ZERO;
            v.cross_vectors(self.angular_velocity, rr).add(self.velocity);
            let vn = v.dot(n);
            // A quarter of the block's stiffness at each corner
            let elastic =
                0.25 * (pp.k_linear_nm * pen + (pp.k_exp_nm / pp.beta_per_m) * (det64::exp(pp.beta_per_m * js::min(pen, PLANK_EXP_CAP_M)) - 1.0));
            let fn_ = js::max(0.0, elastic * n.y - 0.25 * pp.damp_ns_per_m * vn);
            let mut f = n;
            f.multiply_scalar(fn_);
            v.add_scaled_vector(n, -vn);
            let vt = v.length();
            if vt > 1e-3 {
                f.add_scaled_vector(v, (-pp.friction_mu * fn_ * js::min(1.0, vt / 0.5)) / vt);
                // Wear by the sliding work (mm per MJ), at most down to nothing left of the block
                self.plank_wear_mm[k] =
                    js::min(pp.initial_wear_margin_mm, self.plank_wear_mm[k] + pp.wear_mm_per_mj * pp.friction_mu * fn_ * vt * h * 1e-6);
            }
            self.add_force_at(f, p);
            let work = if vt > 1e-3 { pp.friction_mu * fn_ * js::min(1.0, vt / 0.5) * vt * h } else { 0.0 };
            self.log_plank_contact(k, fn_, work, h);
        }
    }
}
