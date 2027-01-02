//! The driver's controls of `VehiclePhysics.ts`: input sanitising and edges, the paddles, the motorcycle drum, neutral
//! and the direct gear buttons, the shift request itself, the auto box and its kickdown, and the flaps (DRS / 2026
//! Straight Mode) with their detection, zones and kept presses.

use super::helpers::*;
use super::state::{DrsQueue, FlapStretchCache, VehicleEvent, VehicleInputs, VehiclePhysics};
use super::step::VehicleEnv;
use crate::js;
use crate::auto_gearbox::{AutoShiftInput, auto_shift};
use crate::config::GearPattern;
use crate::v4::PhysicsModel;
use crate::straight_mode_zones::{
    FLAP_PRESS_MAX_WAIT_S, FLAP_PRESS_REACH_M, LOW_GRIP_ZONE_DELAY_M, LapWindow, STRAIGHT_NOTICE_M, in_delayed_lap_window,
    in_lap_window, lap_window_for, merge_lap_windows,
};
use crate::wet_tyres::is_rear_flap_allowed_in_wet;

/// `Number.isFinite(v) ? v : 0`.
#[inline]
fn fin(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

/// `((x % 1) + 1) % 1`: a lap fraction folded into [0, 1).
#[inline]
fn frac(x: f64) -> f64 {
    ((x % 1.0) + 1.0) % 1.0
}

impl VehiclePhysics {
    /// `sanitizeInputs`: every control finite and in range; the buttons as booleans.
    #[must_use]
    pub fn sanitize_inputs(i: &VehicleInputs) -> VehicleInputs {
        let c = |v: f64, lo: f64, hi: f64| clamp(fin(v), lo, hi);
        VehicleInputs {
            throttle: c(i.throttle, 0.0, 1.0),
            brake: c(i.brake, 0.0, 1.0),
            ignition_cut: i.ignition_cut.map(|v| c(v, 0.0, 1.0)),
            steer: c(i.steer, -1.0, 1.0),
            brake_wheel_scale: i
                .brake_wheel_scale
                .map(|s| [c(s[0], 0.0, 1.0), c(s[1], 0.0, 1.0), c(s[2], 0.0, 1.0), c(s[3], 0.0, 1.0)]),
            clutch: i.clutch.map(|v| c(v, 0.0, 1.0)),
            handbrake: i.handbrake.map(|v| c(v, 0.0, 1.0)),
            burnout: i.burnout,
            shift_up: Some(i.shift_up == Some(true)),
            shift_down: Some(i.shift_down == Some(true)),
            neutral: Some(i.neutral == Some(true)),
            select_gear: match i.select_gear {
                Some(g) if g == -1 || g == 1 => Some(g),
                _ => None,
            },
            drs: Some(i.drs == Some(true)),
        }
    }

    /// `handleEdges`: the paddles, neutral, the gear buttons and the flap button on their presses.
    pub fn handle_edges(&mut self, inp: &VehicleInputs) {
        let up = inp.shift_up == Some(true);
        let down = inp.shift_down == Some(true);
        let neutral = inp.neutral == Some(true);
        let drs = inp.drs == Some(true);
        if up && !self.prev_inputs.shift_up {
            self.paddle_shift(1, inp);
        }
        if down && !self.prev_inputs.shift_down {
            self.paddle_shift(-1, inp);
        }
        // After the paddles: both pressed at once end in neutral, whatever they did first
        if neutral && !self.prev_inputs.neutral {
            self.select_neutral();
        }
        if let Some(g) = inp.select_gear
            && g != self.prev_inputs.select_gear
        {
            self.select_gear(g);
        }
        // The flap button: opens the flaps (or keeps the press for the zone ahead), shuts them when open, and a second
        // press takes back a kept one
        if drs && !self.prev_inputs.drs {
            if self.drs_open || self.drs_queue.is_some() {
                self.drs_requested = false;
                self.drs_queue = None;
            } else {
                self.drs_requested = true;
            }
        }
        self.prev_inputs.shift_up = up;
        self.prev_inputs.shift_down = down;
        self.prev_inputs.neutral = neutral;
        self.prev_inputs.select_gear = inp.select_gear.unwrap_or(0);
        self.prev_inputs.drs = drs;
    }

    /// `paddleShift`: shifts now, or once the shift under way is done (one press is kept).
    pub fn paddle_shift(&mut self, dir: i8, inp: &VehicleInputs) {
        if self.shift_timer > 0.0 || self.pattern_lock_s > 0.0 {
            self.pending_shift = dir;
            return;
        }
        // A motorcycle's drum by hand; with the auto box on, the paddles nudge it through the gears as on every car
        if self.config.gearbox.pattern == Some(GearPattern::Motorcycle) && !self.auto_shift {
            self.motorcycle_shift(dir, inp);
            return;
        }
        if self.request_shift(self.gear + i32::from(dir), false) {
            let gear = self.gear;
            self.manual_shift.shifted(dir, gear);
        }
    }

    /// `motorcycleShift`: a press on a motorcycle's drum; neutral sits between first and second.
    pub fn motorcycle_shift(&mut self, dir: i8, inp: &VehicleInputs) {
        let from = self.gear;
        let walking = self.velocity.length() < MOTO_WALKING_MS;
        let clutch_pulled = inp.clutch.unwrap_or(0.0) > MOTO_CLUTCH_PULLED;
        let target = if from == 0 {
            if dir > 0 {
                2
            } else if walking && inp.brake > MOTO_REVERSE_BRAKE {
                -1
            } else {
                1
            }
        } else if from < 0 {
            if dir > 0 { 0 } else { from }
        } else if from == 1 {
            if dir > 0 {
                if clutch_pulled || walking { 0 } else { 2 }
            } else {
                1
            }
        } else if from == 2 && dir < 0 {
            if clutch_pulled || walking { 0 } else { 1 }
        } else {
            from + i32::from(dir)
        };
        if target == from {
            return;
        }
        if self.request_shift(target, true) && from.max(self.gear) <= 2 {
            self.pattern_lock_s = MOTO_LOCKOUT_S;
        }
    }

    /// `selectNeutral`: the gear out at any speed; a shift waiting is dropped.
    pub fn select_neutral(&mut self) {
        self.pending_shift = 0;
        self.manual_shift.clear();
        if self.gear == 0 {
            return;
        }
        self.gear = 0;
        self.shift_timer = self.config.gearbox.shift_time_s;
        self.emit(VehicleEvent::Gear { gear: 0 });
    }

    /// `selectGear`: straight into reverse or first, past neutral; a shift waiting is dropped.
    pub fn select_gear(&mut self, gear: i8) {
        self.pending_shift = 0;
        self.manual_shift.clear();
        self.request_shift(i32::from(gear), false);
    }

    /// [`Self::request_shift`] by the automatic box. V4: down a gear, it does what a paddle box's control unit or a
    /// driver on heel and toe does: the throttle opens as far as it takes and the clutch stays out until the engine
    /// meets the new gear. A shift by hand has only the blip its car's data gives it, and may lock the driven wheels.
    pub fn auto_request_shift(&mut self, target: i32) -> bool {
        let shifted = self.request_shift(target, false);
        self.v4_drive.rev_match |= shifted && self.model == PhysicsModel::V4 && self.since_downshift_s == 0.0;
        shifted
    }

    /// `requestShift`: the shift to `target` if the box takes it (`drum`: a motorcycle drum's step, as it is).
    pub fn request_shift(&mut self, target: i32, drum: bool) -> bool {
        let mut target = target;
        // Out of neutral on the move, either paddle (or the auto box) puts in the gear that fits the road speed
        if self.gear == 0 {
            self.update_basis();
        }
        let forward_ms = if self.gear == 0 { self.velocity.dot(self.ez) } else { 0.0 };
        let from_neutral_moving = forward_ms > STANDSTILL_MS;
        if from_neutral_moving && !drum {
            target = self.gear_for_speed(forward_ms);
        }
        let n = self.config.gearbox.ratios.len() as i32;
        let g = target.clamp(-1, n);
        if g == self.gear {
            return false;
        }
        // R, N, 1, 2…: first comes out to neutral only near a standstill
        if g == 0 && self.gear > 0 && !drum && self.velocity.length() > STANDSTILL_MS {
            return false;
        }
        // Over-rev protection on downshifts, and on a drum's gear out of neutral on the move
        if g > 0 && (g < self.gear || (drum && from_neutral_moving)) {
            self.update_basis();
            let margin = self.config.gearbox.downshift.as_ref().and_then(|d| d.over_rev_rpm).unwrap_or(-200.0);
            let road = self.road_rpm(g, None);
            // V4: the clutch brings the engine to the driven wheels' speed in the new gear, not the road's. A wheel
            // spinning free (in the air, or in wheelspin) turns faster than the road, and its gear would over-rev
            let meets = if self.model == PhysicsModel::V4 {
                let gb = &self.config.gearbox;
                js::max(road, self.driven_omega().abs() * gb.ratios[(g - 1) as usize] * gb.final_drive * RADS2RPM)
            } else {
                road
            };
            if meets > self.config.gearbox.gears.redline_rpm + margin {
                return false;
            }
        }
        // Reverse only near standstill
        if g < 0 && self.velocity.length() > STANDSTILL_MS {
            return false;
        }
        let down = g > 0 && g < self.gear;
        self.v4_drive.rev_match = false;
        self.v4_drive.upshift_slips = self.model == PhysicsModel::V4 && self.gear > 0 && g > self.gear && self.v4_upshift_clutch_nm.is_some();
        if g > self.gear {
            self.since_upshift_s = 0.0;
        }
        if down {
            self.since_downshift_s = 0.0;
        }
        let gb = &self.config.gearbox;
        // A managed up-shift: the engine meets the new gear at the speed the driven wheels turn at
        if gb.upshift_cut_s.is_some_and(|s| s != 0.0 && !s.is_nan())
            && gb.upshift_neutral_s.is_none()
            && self.gear > 0
            && g > self.gear
            && self.clutch_engagement > 0.5
        {
            self.engine_omega *= gb.ratios[(g - 1) as usize] / gb.ratios[(self.gear - 1) as usize];
        }
        let redline = gb.gears.redline_rpm;
        let has_downshift = gb.downshift.is_some();
        self.gear = g;
        self.power_cap_omega_step = 0.0;
        let gb = &self.config.gearbox;
        self.shift_timer = if down { gb.downshift_time_s.unwrap_or(gb.shift_time_s) } else { gb.shift_time_s };
        if from_neutral_moving && !self.stall.stalled() {
            self.engine_omega = js::max(self.engine_omega, js::min(self.road_rpm(g, None), redline) * RPM2RADS);
        }
        // The ECU blips the engine up to the new gear's road speed on a downshift
        if down && !has_downshift && self.clutch_engagement > 0.5 && !self.stall.stalled() {
            let t = js::min(self.road_rpm(g, None), redline) * RPM2RADS;
            self.engine_omega = js::max(self.engine_omega, t);
        }
        self.emit(VehicleEvent::Gear { gear: g });
        true
    }

    /// `autoShiftFor`: the auto box's shift for this step, if any.
    pub fn auto_shift_for(&mut self, throttle: f64, brake: f64) {
        if !self.auto_shift || self.shift_timer > 0.0 || self.v4_drive.rev_match {
            return;
        }
        if self.gear == 0 && throttle > 0.1 {
            self.request_shift(1, false);
            return;
        }
        if self.gear < 1 {
            return;
        }
        self.update_basis();
        let road = self.road_rpm(self.gear, None);
        let top_gear = self.config.gearbox.ratios.len() as i32;
        let sched = &self.auto_shift_schedule;
        // Wheelspin may lift the engine at most 30 % over road speed for shift purposes; road speed while the clutch
        // slips. A box that shifts through wheelspin goes by the engine itself, once the gear above would not lug
        let by_spin = sched.upshift_while_spinning
            && self.gear < top_gear
            && self.road_rpm(self.gear + 1, None) >= sched.lug_rpm + sched.downshift_margin_rpm;
        // V4: the clutch is closed for the box once the engine turns with the driven side in this gear (within 5 %: a
        // ratio step is 8 % or more, and a clutch under full torque runs up to about 2 % over its driven side), not as
        // soon as it is home. A quick box's shift ends with the engine still at the gear before's speed, which the
        // clutch then pulls down over a few hundredths of a second; read as this gear's speed, it would ask for the
        // next gear at once
        let closed = self.clutch_engagement >= 0.99
            && (self.model != PhysicsModel::V4 || {
                let rpm = self.rpm();
                let driven_rpm = (self.driven_omega() * self.total_ratio()).abs() * RADS2RPM;
                (rpm - driven_rpm).abs() < 0.05 * js::max(rpm, driven_rpm)
            });
        let engine_rpm = if closed {
            js::min(self.rpm(), if by_spin { f64::INFINITY } else { road * 1.3 })
        } else {
            road
        };
        // Tyre slip can push the engine over the shift point while the next gear would still ask for a
        // downshift once its hold expires. On ordinary V4 shifts, cap the reading at road rpm until
        // either the next gear clears its downshift point or this gear reaches the downshift margin.
        let engine_rpm = if self.model == PhysicsModel::V4
            && !by_spin
            && self.gear < top_gear
            && road < sched.upshift_rpm - sched.downshift_margin_rpm
            && self.road_rpm(self.gear + 1, None) < sched.downshift_rpm
        {
            js::min(engine_rpm, road)
        } else {
            engine_rpm
        };
        let lower = self.road_rpm(self.gear - 1, None);
        // Every driven wheel: a four-wheel-drive car's coupled axle too
        let mut grounded = false;
        let mut spin = f64::NEG_INFINITY;
        for &i in &self.all_driven_wheels {
            grounded = grounded || self.wheels[i].fz > 1.0;
            spin = js::max(spin, self.wheels[i].slip_ratio);
        }
        let a = &mut self.auto_shift_in;
        a.gear = self.gear;
        a.top_gear = top_gear;
        a.engine_rpm = engine_rpm;
        a.road_rpm = road;
        // Downshifts go by road speed: locked wheels must not drag the box down through the gears
        a.lower_gear_rpm = lower;
        a.throttle = throttle;
        a.brake = brake;
        a.since_upshift_s = self.since_upshift_s;
        a.since_downshift_s = self.since_downshift_s;
        a.driven_grounded = grounded;
        a.driven_spinning = spin > 0.14;
        let shift = auto_shift(&self.auto_shift_in, &self.auto_shift_schedule, &mut self.manual_shift);
        if shift == 0 {
            let a = self.auto_shift_in;
            if self.ai_kickdown && self.kickdown_wanted(&a) && self.auto_downshift_suits(false) {
                self.auto_request_shift(self.gear - 1);
            }
            return;
        }
        if shift < 0 && !self.auto_downshift_suits(true) {
            return;
        }
        let through_spin = shift > 0 && self.auto_shift_in.driven_spinning && road < self.auto_shift_schedule.upshift_rpm;
        // A shift taken through wheelspin is held like the driver's own: the gear below would only spin again
        if self.auto_request_shift(self.gear + i32::from(shift)) && through_spin {
            let gear = self.gear;
            self.manual_shift.shifted(1, gear);
        }
    }

    /// Whether the automatic box takes the gear below now. V4: not into first until second is under
    /// [`V4_AUTO_FIRST_GEAR_BELOW`] of the redline, and with `by_landing` not until the gear below lands at
    /// [`V4_AUTO_DOWNSHIFT_LAND`] of it or less. The box's own downshifts ask by landing whatever the pedals, so a gear
    /// held back under braking is not dropped in mid-corner by them. The driver's lift downshift asks by landing on the
    /// brake, in a corner or a slide, and after either or a braking into a corner until the throttle is open again
    /// (lc-ai's `drive_downshift`); on a straight lift it does not, and takes the gear for a fast sweeper ahead. The AI
    /// kickdown goes for drive and never asks by landing.
    /// A lugging engine takes the gear whatever; the paddles never ask. Always on V3. Reads the road speed of the last
    /// [`Self::update_basis`].
    #[must_use]
    pub fn auto_downshift_suits(&self, by_landing: bool) -> bool {
        if self.model != PhysicsModel::V4 || self.gear < 2 {
            return true;
        }
        let here = self.road_rpm(self.gear, None);
        if here < self.auto_shift_schedule.lug_rpm {
            return true;
        }
        let redline = self.config.gearbox.gears.redline_rpm;
        if self.gear == 2 && here >= V4_AUTO_FIRST_GEAR_BELOW * redline {
            return false;
        }
        let land = V4_AUTO_DOWNSHIFT_LAND * redline;
        let cap = self.auto_shift_schedule.brake_downshift.map_or(land, |b| js::min(b.rpm, land));
        !by_landing || self.road_rpm(self.gear - 1, None) <= cap
    }

    /// `kickdownWanted`: an AI driver's kickdown into the gear below where it gives clearly more power.
    #[must_use]
    pub fn kickdown_wanted(&self, a: &AutoShiftInput) -> bool {
        if a.gear < 2 || a.throttle < AI_KICKDOWN_THROTTLE || a.brake > 0.05 {
            return false;
        }
        if !a.clutch_closed || !a.driven_grounded || a.driven_spinning {
            return false;
        }
        if a.since_upshift_s < AI_KICKDOWN_AFTER_UPSHIFT_S || a.since_downshift_s < AI_KICKDOWN_AFTER_DOWNSHIFT_S {
            return false;
        }
        if a.lower_gear_rpm > AI_KICKDOWN_RPM_SHARE * self.auto_shift_schedule.upshift_rpm {
            return false;
        }
        let power_in = |gear: i32, rpm: f64| {
            self.luts.power.evaluate(rpm) * self.luts.torque_by_gear.as_ref().map_or(1.0, |l| l.evaluate(f64::from(gear)))
        };
        power_in(a.gear - 1, a.lower_gear_rpm) >= AI_KICKDOWN_POWER_GAIN * power_in(a.gear, a.road_rpm)
    }

    /// `flapStretchInfo`: where the flaps may open, as one list of stretches (the circuit's zones, and for a car whose
    /// zones need no detection its straights too, joined where they meet), and where the car is told of each. Built on
    /// first use and again when the detection gating changes.
    pub fn flap_stretch_info(&mut self) -> &FlapStretchCache {
        let gated = self.drs_gated_by_detection;
        if self.flap_stretch_cache.as_ref().is_none_or(|c| c.gated != gated) {
            let mut src: alloc::vec::Vec<LapWindow> = self.drs_zones.iter().map(|z| LapWindow { start: z.start, end: z.end }).collect();
            if !gated {
                src.extend_from_slice(&self.straight_zones);
            }
            let list = merge_lap_windows(&src);
            let lead = if self.lap_length_m > 0.0 { STRAIGHT_NOTICE_M / self.lap_length_m } else { 0.0 };
            let notice_at = (0..list.len())
                .map(|i| {
                    let w = list[i];
                    let at = frac(w.start - lead);
                    let before = (0..list.len()).find(|&j| j != i && in_lap_window(at, list[j].start, list[j].end));
                    before.map_or(at, |j| list[j].end)
                })
                .collect();
            self.flap_stretch_cache = Some(FlapStretchCache { gated, list, notice_at });
        }
        self.flap_stretch_cache.as_ref().unwrap_or_else(|| unreachable!())
    }

    /// `updateDrs`: the zones the car is in and armed for, the kept press, and the flaps' state and blend.
    pub fn update_drs(&mut self, inp: &VehicleInputs, dt: f64, env: &VehicleEnv<'_>) {
        let mut in_zone = true;
        let mut armed = true;
        let mut p = f64::NAN;
        if let Some(locate) = env.locate_progress
            && self.position.x.is_finite()
            && self.position.z.is_finite()
        {
            p = locate(self.position.x, self.position.z);
            let prev = self.track_progress;
            if prev.is_finite() && p.is_finite() {
                let wrapped = prev > 0.9 && p < 0.1;
                // A hot lap's run-up that ends with the store full: the out-lap's charge at this lap wrap
                if self.ers2026.is_some() && self.config.ers.run_up == Some(crate::config::ErsRunUp::Fill) {
                    if let Some(from) = self.ers_run_up_from_m
                        && p * self.lap_length_m >= from
                    {
                        self.ers_run_up_fill_armed = true;
                    }
                    if wrapped && self.ers_run_up_fill_armed {
                        self.ers_energy_j = self.config.ers.ers_max_charge;
                        self.ers_run_up_fill_armed = false;
                    }
                }
                if wrapped {
                    self.ers_out_lap = false;
                    self.reset_lap_energy(true);
                }
                // Detection points crossed going forward this step (a jump of more than 5 % of a lap is a teleport)
                let mut d = p - prev;
                if d > 0.5 {
                    d -= 1.0;
                } else if d < -0.5 {
                    d += 1.0;
                }
                // A car without DRS is never judged at the detection points
                if d > 0.0 && d < 0.05 && self.drs_fitted {
                    for zi in 0..self.drs_zones.len() {
                        let ahead = frac(self.drs_zones[zi].detection - prev);
                        if ahead > 0.0 && ahead <= d {
                            let eligible = env.drs_eligible_at_detection.is_none_or(|f| f(zi));
                            self.drs_armed_zones[zi] = eligible;
                            self.emit(VehicleEvent::DrsDetection { zone: zi, eligible });
                        }
                    }
                    // 2026 Straight Mode has no detection: the car is told of each stretch before it starts
                    if !self.drs_gated_by_detection && self.lap_length_m > 0.0 {
                        let mut ahead_notice = false;
                        for &at in &self.flap_stretch_info().notice_at {
                            let ahead = frac(at - prev);
                            if ahead > 0.0 && ahead <= d {
                                ahead_notice = true;
                                break;
                            }
                        }
                        if ahead_notice {
                            self.emit(VehicleEvent::StraightModeAhead);
                        }
                    }
                }
            }
            self.track_progress = p;
            // Low Grip Conditions: each stretch from `LOW_GRIP_ZONE_DELAY_M` later
            let delay = if self.flaps_low_grip == Some(true) && self.lap_length_m > 0.0 {
                LOW_GRIP_ZONE_DELAY_M / self.lap_length_m
            } else {
                0.0
            };
            let zone = if p.is_finite() {
                self.drs_zones.iter().position(|z| in_delayed_lap_window(p, z.start, z.end, delay))
            } else {
                None
            };
            // Leaving the zone spends only that zone's eligibility
            if let Some(last) = self.last_drs_zone
                && zone != Some(last)
            {
                self.drs_armed_zones[last] = false;
            }
            self.last_drs_zone = zone;
            // A straight outside the zones: open to a car whose zones need no detection, and never to one that does
            let straight = zone.is_none()
                && !self.drs_gated_by_detection
                && p.is_finite()
                && self.straight_zones.iter().any(|z| in_delayed_lap_window(p, z.start, z.end, delay));
            in_zone = zone.is_some() || straight;
            armed = straight || zone.is_some_and(|z| !self.drs_gated_by_detection || self.drs_armed_zones[z]);
        }
        if !self.drs_fitted {
            in_zone = false;
            armed = false;
        }
        // Too wet, or race control's yellow flag: the flaps stay shut
        let dry_enough =
            (self.flaps_low_grip.is_some() || is_rear_flap_allowed_in_wet(self.wetness)) && !env.flaps_barred.is_some_and(|f| f());
        self.telemetry.drs_zone = in_zone;
        self.telemetry.drs_available = in_zone && armed && dry_enough;
        // Closes on the brake, a lift, or when track wetness exceeds the rear flap threshold
        let braking = inp.brake > 0.05;
        let lifted = braking || inp.throttle < self.config.aero.drs_close_throttle;
        let can_open = in_zone && armed && dry_enough && !lifted;
        if self.drs_requested && !self.drs_open && !can_open {
            self.drs_requested = false;
            let target = if self.drs_fitted && self.lap_length_m > 0.0 {
                let lap_m = self.lap_length_m;
                lap_window_for(p, &self.flap_stretch_info().list, lap_m, FLAP_PRESS_REACH_M)
            } else {
                None
            };
            if let Some((window, _)) = target
                && !self.flap_barred(window, p, dry_enough)
            {
                self.drs_queue = Some(DrsQueue { window, reached: false, waited_s: 0.0 });
            }
        }
        if let Some(mut q) = self.drs_queue {
            q.waited_s += dt;
            let on_it = in_lap_window(p, q.window.start, q.window.end);
            q.reached = q.reached || on_it;
            self.drs_queue = Some(q);
            // Lapses past the stretch, on the brake on it, when the car never gets there, or once the flaps can't open
            // there on this pass
            if q.waited_s > FLAP_PRESS_MAX_WAIT_S || (q.reached && !on_it) || (on_it && braking) || self.flap_barred(q.window, p, dry_enough) {
                self.drs_queue = None;
            } else if on_it && can_open {
                self.drs_requested = true;
                self.drs_queue = None;
            }
        }
        self.telemetry.drs_queued = self.drs_queue.is_some();
        let open = self.drs_requested && can_open;
        if !open {
            self.drs_requested = false;
        }
        if open != self.drs_open {
            self.drs_open = open;
            self.emit(VehicleEvent::ChangedDrsOpen { open });
        }
        let rate = dt / js::max(1e-3, self.config.aero.drs_transition_s);
        self.drs_blend = clamp(self.drs_blend + if open { rate } else { -rate }, 0.0, 1.0);
    }

    /// `updateDrs`'s `barred`: a stretch where the flaps can't open on this pass whatever the driver does (too wet, or
    /// a DRS zone whose detection point the car passed without earning it). A zone is the stretch's when its middle is
    /// on it.
    fn flap_barred(&self, w: LapWindow, p: f64, dry_enough: bool) -> bool {
        !dry_enough
            || (self.drs_gated_by_detection
                && self.drs_zones.iter().enumerate().any(|(zi, z)| {
                    !self.drs_armed_zones[zi]
                        && in_lap_window(p, z.detection, z.end)
                        && in_lap_window((z.start + frac(z.end - z.start) / 2.0) % 1.0, w.start, w.end)
                }))
    }
}

