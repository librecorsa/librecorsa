//! The 2026 Formula 1 rules on the car's electrical energy and the energy
//! management a control unit runs inside them, ported from
//! `f12026-car/ers-2026.ts`, with the runtime types of
//! `f1-energy-circuits.ts` it is driven by (the circuit builders stay in TS).
//!
//! The rules (FIA 2026 F1 Regulations, Section C5.2 / C5.12, Section B7.2):
//! the ERS-K's 350 kW DC and its speed curves, the 4 MJ store window, the
//! per-lap recharge, the standing-start lockout, and the power-limited
//! periods' 150 kW initial cut held 1 s then ramped at 100 (or 50) kW/s. The
//! management weighs each joule by the lap time it buys where the car is
//! (`ers_value_s_per_mj`), deploys above a bar the charge sets, cuts below
//! it, and superclips where a joule is worth least.

use crate::js;

pub use crate::config::EnergyManagementData;

/// A session's kind for the recharge allowance (`EnergySession`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EnergySession {
    Race,
    Practice,
    TimeTrial,
}

/// The event's ERS-K speed curves (`ErsCurveSet`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum ErsCurveSet {
    /// The base pair (C5.2.8 i, ii).
    #[default]
    Base,
    /// Monaco's lower "Rev 1" pair.
    Rev1,
}

/// A stretch of the lap (m from the line), wrapping past it when `from_m` > `to_m` (`LapStretch`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LapStretch {
    pub from_m: f64,
    pub to_m: f64,
}

/// `F1EnergyCircuit.source`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EnergyCircuitSource {
    Fia2026,
    Derived,
}

/// A stretch where a power-limited period may start with a cut of up to `max_w`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BigCutStretch {
    pub stretch: LapStretch,
    pub max_w: f64,
    pub time_trial_only: bool,
}

/// A stretch where a cut may be reset.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ResetStretch {
    pub stretch: LapStretch,
    pub time_trial_only: bool,
}

/// A stretch with a higher speed threshold than 210 km/h below which the ERS-K's power may fall at any rate
/// (C5.12.7, the PU sheet's "sectors with a higher speed threshold", B7.2.1 b xiii).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ThresholdStretch {
    pub stretch: LapStretch,
    pub kmh: f64,
}

/// `F1EnergyCircuit`: a circuit's energy figures (built by the TS's `f1EnergyCircuit`).
#[derive(Clone, Debug, PartialEq)]
pub struct F1EnergyCircuit {
    pub source: EnergyCircuitSource,
    /// Recharge allowed a lap (J): race, practice, time trial.
    pub recharge_race_j: f64,
    pub recharge_practice_j: f64,
    pub recharge_time_trial_j: f64,
    pub overtake_extra_j: f64,
    pub curves: ErsCurveSet,
    pub alt1: alloc::vec::Vec<LapStretch>,
    pub big_cut: alloc::vec::Vec<BigCutStretch>,
    pub reset: alloc::vec::Vec<ResetStretch>,
    pub cut_rate_wps: f64,
    pub detection_m: Option<f64>,
    pub activation_m: Option<f64>,
    pub overtake_zones: alloc::vec::Vec<LapStretch>,
    /// The higher speed thresholds (C5.12.7); none: 210 km/h everywhere.
    pub threshold: alloc::vec::Vec<ThresholdStretch>,
    /// Recharge allowed on an out-lap outside a race (J; the PU sheet's "out laps other than in Race"); `None`: the
    /// session's own figure.
    pub recharge_out_lap_j: Option<f64>,
    /// The Detection Gap (s, B7.2.1 b vii); `None`: 1 s.
    pub detection_gap_s: Option<f64>,
}

impl F1EnergyCircuit {
    /// `recharge[session]` (J).
    #[must_use]
    pub fn recharge(&self, session: EnergySession) -> f64 {
        match session {
            EnergySession::Race => self.recharge_race_j,
            EnergySession::Practice => self.recharge_practice_j,
            EnergySession::TimeTrial => self.recharge_time_trial_j,
        }
    }

    /// The speed (km/h) below which the ERS-K's power may fall at any rate at lap distance `lap_s` (C5.12.7): the
    /// highest threshold of the stretches it is in, else 210 km/h.
    #[must_use]
    pub fn speed_threshold_kmh(&self, lap_s: f64) -> f64 {
        let mut kmh = F1_2026_ERS.limit_free_below_kmh;
        for w in &self.threshold {
            if in_stretch(lap_s, &w.stretch) {
                kmh = js::max(kmh, w.kmh);
            }
        }
        kmh
    }
}

/// `inStretch`: whether lap distance `s` is inside `w` (wrapping).
#[must_use]
pub fn in_stretch(s: f64, w: &LapStretch) -> bool {
    if w.from_m <= w.to_m { s >= w.from_m && s <= w.to_m } else { s >= w.from_m || s <= w.to_m }
}

/// The rules' numbers (Section C; `F1_2026_ERS`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct F12026ErsRules {
    pub max_dc_w: f64,
    pub max_torque_nm: f64,
    pub store_j: f64,
    pub recharge_per_lap_j: f64,
    pub overtake_recharge_j: f64,
    pub mech_per_dc: f64,
    pub standing_start_kmh: f64,
    pub limit_step_w: f64,
    pub limit_hold_s: f64,
    pub limit_rate_wps: f64,
    pub limit_free_below_w: f64,
    pub limit_free_below_kmh: f64,
}

/// `F1_2026_ERS`.
pub const F1_2026_ERS: F12026ErsRules = F12026ErsRules {
    max_dc_w: 350_000.0,
    max_torque_nm: 500.0,
    store_j: 4_000_000.0,
    recharge_per_lap_j: 8_500_000.0,
    overtake_recharge_j: 500_000.0,
    mech_per_dc: 0.97,
    standing_start_kmh: 50.0,
    limit_step_w: 150_000.0,
    limit_hold_s: 1.0,
    limit_rate_wps: 100_000.0,
    limit_free_below_w: 100_000.0,
    limit_free_below_kmh: 210.0,
};

/// Harvest at full throttle, superclipping (DC W).
pub const SUPERCLIP_DC_W: f64 = 350_000.0;
/// Slew rate into superclipping (DC W/s).
pub const SUPERCLIP_RAMP_WPS: f64 = 540_000.0;
/// Slew rate when Boost recovers power (DC W/s).
pub const BOOST_RAMP_WPS: f64 = 2_000_000.0;
/// Throttle above which normal deployment blends in.
pub const DEPLOY_THROTTLE_START: f64 = 0.6;
/// Energy kept at the bottom of the store (J).
pub const CUT_ENERGY_MARGIN_J: f64 = 20_000.0;
const SUPERCLIP_ENTRY_KMH: f64 = 245.0;
/// A race Boost's floor (DC W).
pub const BOOST_RACE_FLOOR_W: f64 = 150_000.0;
/// The least cut a power-limited period starts with in a Low Grip race's specified sectors (C5.12.4).
pub const LOW_GRIP_MIN_CUT_W: f64 = 250_000.0;
const PENDING_THROTTLE: f64 = 0.98;
const PENDING_S: f64 = 1.0;
const FLAT_OUT: f64 = 0.95;

/// `cutEnergyJ`: the energy a power-limited cut from `from_w` down to 100 kW
/// at `rate_wps` takes, plus the margin (J). The TS's default rate is
/// `F1_2026_ERS.limit_rate_wps`.
#[must_use]
pub fn cut_energy_j(from_w: f64, rate_wps: f64) -> f64 {
    let r = F1_2026_ERS;
    if from_w <= r.limit_free_below_w {
        return CUT_ENERGY_MARGIN_J;
    }
    CUT_ENERGY_MARGIN_J + (0.5 * (from_w + r.limit_free_below_w) * (from_w - r.limit_free_below_w)) / rate_wps
}

/// `maxSafeDeployW`: the inverse of `cut_energy_j` (W), at most 350 kW.
#[must_use]
pub fn max_safe_deploy_w(energy_j: f64, rate_wps: f64) -> f64 {
    if energy_j <= CUT_ENERGY_MARGIN_J {
        return 0.0;
    }
    let r = F1_2026_ERS;
    let p0 = r.limit_free_below_w;
    js::min(r.max_dc_w, (p0 * p0 + 2.0 * rate_wps * (energy_j - CUT_ENERGY_MARGIN_J)).sqrt())
}

/// `ersKDeployLimitW`: C5.2.8's DC power that may propel the car at
/// `speed_kmh` (W). The TS's defaults are `ErsCurveSet::Base` and no Alt 1.
#[must_use]
pub fn ers_k_deploy_limit_w(speed_kmh: f64, overtake: bool, curves: ErsCurveSet, alt1: bool) -> f64 {
    let v = js::max(0.0, speed_kmh);
    let kw = if curves == ErsCurveSet::Rev1 {
        if overtake {
            if v >= 310.0 {
                0.0
            } else if v >= 300.0 {
                4650.0 - 15.0 * v
            } else {
                750.0 - 2.0 * v
            }
        } else if v >= 300.0 {
            0.0
        } else {
            1050.0 - 3.5 * v
        }
    } else if overtake {
        if v >= 355.0 { 0.0 } else { 7100.0 - 20.0 * v }
    } else if alt1 {
        if v >= 345.0 {
            0.0
        } else if v >= 340.0 {
            6900.0 - 20.0 * v
        } else if v >= 310.0 {
            1800.0 - 5.0 * v
        } else {
            250.0
        }
    } else if v >= 345.0 {
        0.0
    } else if v >= 340.0 {
        6900.0 - 20.0 * v
    } else {
        1800.0 - 5.0 * v
    };
    js::max(0.0, js::min(F1_2026_ERS.max_dc_w, kw * 1000.0))
}

/// `ersValueSPerMJ`: the lap time a megajoule buys at `speed_ms` with the
/// next braking zone `to_brake_m` away (s/MJ); ∞ with none known.
#[must_use]
pub fn ers_value_s_per_mj(speed_ms: f64, to_brake_m: f64, mass_kg: f64) -> f64 {
    if !to_brake_m.is_finite() {
        return f64::INFINITY;
    }
    let v = js::max(5.0, speed_ms);
    (1e6 * js::max(0.0, to_brake_m)) / (mass_kg * v * v * v)
}

/// What the control unit sees in a step (`ErsStepInput`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ErsStepInput {
    pub h: f64,
    pub speed_kmh: f64,
    pub throttle: f64,
    pub shifting: bool,
    pub soc: f64,
    pub overtake: bool,
    pub overtake_share: f64,
    pub curves: ErsCurveSet,
    pub alt1_sector: bool,
    pub cut_step_w: f64,
    pub cut_rate_wps: f64,
    pub reset_sector: bool,
    pub boost: bool,
    pub boost_capped: bool,
    pub boost_hold_only: bool,
    pub share: f64,
    pub fill_share: f64,
    pub value_s_per_mj: f64,
    /// NaN for a mode without management.
    pub deploy_above_s_per_mj: f64,
    pub superclip_below_s_per_mj: f64,
    pub superclip_room_j: f64,
    /// The speed below which the power may fall at any rate (C5.12.7): `F1_2026_ERS.limit_free_below_kmh` (210),
    /// or a sector's higher threshold.
    pub slow_below_kmh: f64,
    /// The least cut a power-limited period starts with (W, C5.12.4: 250 kW in a Low Grip race's specified
    /// sectors); 0: none.
    pub min_cut_w: f64,
    /// A gearshift leaves the driver maximum power demand on its C5.12.6 ramp (V4). C5.12.6 limits how fast the
    /// demand may fall with no exception for a gearshift; C5.12.7's gearshift exception lets the ERS-K's own power
    /// dip during the shift, not the demand. Off (V3, the TS's reading): a shift drops the demand to the target at once.
    pub demand_ramps_through_shift: bool,
}

/// The control's own state (private fields of the TS class).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ers2026State {
    pub level_w: f64,
    pub in_period: bool,
    pub limited: bool,
    pub hold_s: f64,
    pub prev_flat_out: bool,
    pub superclipping: bool,
    pub superclip_w: f64,
    pub superclip_inhibited: bool,
    pub standing_start: bool,
    pub boost_held: bool,
    pub boost_from_w: f64,
    pub flat_s: f64,
}

/// `Ers2026Control`: the DC power one car's ERS-K asks of the store each step.
/// `last_dc_w` is the caller's to set: the power the store gave last step.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ers2026Control {
    s: Ers2026State,
    pub last_dc_w: f64,
    pub deploy_ceiling_w: f64,
    pub fill_ceiling_w: f64,
}

impl Ers2026Control {
    /// The control's state, read-only.
    #[must_use]
    pub fn state(&self) -> &Ers2026State {
        &self.s
    }

    /// `armStandingStart`: no deployment until 50 km/h.
    pub fn arm_standing_start(&mut self) {
        self.s.standing_start = true;
    }

    #[must_use]
    pub fn is_standing_start(&self) -> bool {
        self.s.standing_start
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// `release`: a step the control did not run; any power-limited period ends.
    pub fn release(&mut self) {
        let s = &mut self.s;
        s.in_period = false;
        s.limited = false;
        s.superclipping = false;
        s.superclip_inhibited = false;
        s.prev_flat_out = false;
        s.hold_s = 0.0;
        s.superclip_w = 0.0;
        self.deploy_ceiling_w = 0.0;
        self.fill_ceiling_w = 0.0;
        s.boost_from_w = 0.0;
        s.flat_s = 0.0;
    }

    #[must_use]
    pub fn boosting(&self) -> bool {
        self.s.boost_held
    }

    #[must_use]
    pub fn clipping(&self) -> bool {
        self.s.limited
    }

    /// `step`: the DC power asked for this step (W, + deploy, − harvest).
    #[allow(clippy::too_many_lines, reason = "one control step, as the TS's")]
    pub fn step(&mut self, i: &ErsStepInput) -> f64 {
        let r = F1_2026_ERS;
        let st = &mut self.s;
        if st.standing_start && i.speed_kmh >= r.standing_start_kmh {
            st.standing_start = false;
        }
        let share = js::max(0.0, i.share);
        let flat_out = i.throttle >= FLAT_OUT;
        let was_flat_out = st.prev_flat_out;
        st.prev_flat_out = flat_out;
        st.flat_s = if i.throttle >= PENDING_THROTTLE { st.flat_s + i.h } else { 0.0 };
        let alt1 = i.alt1_sector && st.flat_s >= PENDING_S;
        let mut cap_w = ers_k_deploy_limit_w(i.speed_kmh, i.overtake, i.curves, alt1);
        if i.overtake && i.overtake_share < 1.0 {
            let normal_w = ers_k_deploy_limit_w(i.speed_kmh, false, i.curves, alt1);
            cap_w = normal_w + js::max(0.0, i.overtake_share) * (cap_w - normal_w);
        }
        let full_w = r.max_dc_w * share;
        let managed = !i.deploy_above_s_per_mj.is_nan();
        // `!(value > deployAbove)`: NaN cuts
        let managed_cut = managed && (i.value_s_per_mj.is_nan() || i.value_s_per_mj <= i.deploy_above_s_per_mj);
        if i.boost && !st.boost_held {
            st.boost_from_w = js::max(0.0, self.last_dc_w);
        } else if i.boost && !managed_cut && !st.limited {
            st.boost_from_w = js::max(st.boost_from_w, js::max(0.0, self.last_dc_w));
        }
        st.boost_held = i.boost;
        let boost_raises = st.boost_held && !i.boost_hold_only;
        let boost_holds = st.boost_held && i.boost_hold_only;

        let slow = i.speed_kmh < i.slow_below_kmh;
        let lifted_or_slow = !flat_out || slow;
        if !flat_out {
            st.superclip_inhibited = false;
        }

        let energy_j = i.soc * r.store_j;
        let safe_w = if st.standing_start { 0.0 } else { max_safe_deploy_w(energy_j, i.cut_rate_wps) };

        let mut want_w = full_w;
        if managed_cut && !boost_raises {
            want_w = 0.0;
        } else if boost_raises && managed_cut && i.boost_capped {
            want_w = js::min(full_w, js::max(st.boost_from_w, BOOST_RACE_FLOOR_W));
        }
        want_w = js::min(want_w, safe_w);
        let allowed = want_w > 0.0;

        if lifted_or_slow || i.reset_sector {
            if slow && flat_out && st.superclipping {
                st.superclip_inhibited = true;
            }
            if i.reset_sector {
                st.superclip_inhibited = false;
            }
            st.in_period = false;
            st.limited = false;
            st.superclipping = false;
            st.hold_s = 0.0;
            st.superclip_w = 0.0;
            st.level_w = want_w;
        } else if boost_raises && want_w >= st.level_w - 1.0 {
            st.superclip_inhibited = false;
            st.limited = false;
            st.superclipping = false;
            st.hold_s = 0.0;
            st.superclip_w = 0.0;
            st.in_period = true;
            st.level_w = if want_w > st.level_w { js::min(want_w, st.level_w + BOOST_RAMP_WPS * i.h) } else { want_w };
        } else if i.shifting && !i.demand_ramps_through_shift {
            st.in_period = true;
            if want_w < st.level_w && !(boost_holds && st.level_w <= safe_w + 1.0) {
                st.level_w = want_w;
                st.limited = true;
                st.hold_s = 0.0;
            }
            st.superclipping = false;
            st.superclip_w = 0.0;
        } else if !st.in_period {
            st.in_period = true;
            let big_cut = i.cut_step_w > r.limit_step_w;
            if !was_flat_out && want_w < js::min(cap_w * share, safe_w) - 1.0 {
                let start_w = js::min(cap_w * share, safe_w);
                st.level_w = js::max(want_w, start_w - i.cut_step_w);
                if i.min_cut_w > 0.0 {
                    st.level_w = js::max(0.0, js::min(st.level_w, start_w - i.min_cut_w));
                }
                st.limited = true;
                st.hold_s = if big_cut { 0.0 } else { r.limit_hold_s };
                if st.hold_s <= 0.0 && st.level_w < r.limit_free_below_w {
                    st.level_w = want_w;
                }
            } else if want_w < st.level_w - 1.0 && !(boost_holds && st.level_w <= safe_w + 1.0) {
                let from = js::min(st.level_w, js::max(0.0, self.last_dc_w));
                st.level_w = js::max(want_w, from - i.cut_rate_wps * i.h);
                if st.level_w < r.limit_free_below_w {
                    st.level_w = want_w;
                }
                st.limited = true;
                st.hold_s = 0.0;
            } else {
                st.level_w = want_w;
            }
        } else if boost_holds && st.level_w <= safe_w + 1.0 && want_w < st.level_w {
            // A Low Grip Boost holds the deployment ceiling fixed
        } else if want_w < st.level_w - 1.0 {
            let big_cut = i.cut_step_w > r.limit_step_w;
            if !st.limited && big_cut {
                let from = js::min(st.level_w, js::max(0.0, self.last_dc_w));
                st.level_w = js::max(want_w, from - i.cut_step_w);
                if st.level_w < r.limit_free_below_w {
                    st.level_w = want_w;
                }
                st.limited = true;
                st.hold_s = 0.0;
            } else if st.hold_s > 0.0 && st.level_w <= safe_w + 1.0 {
                st.hold_s = js::max(0.0, st.hold_s - i.h);
            } else {
                st.hold_s = 0.0;
                let from = if st.limited { st.level_w } else { js::min(st.level_w, js::max(0.0, self.last_dc_w)) };
                st.level_w = js::max(want_w, from - i.cut_rate_wps * i.h);
                if st.level_w < r.limit_free_below_w {
                    st.level_w = want_w;
                }
                st.limited = true;
            }
        } else if !st.limited {
            st.level_w = want_w;
        }

        self.deploy_ceiling_w = js::min(st.level_w, cap_w * share);
        let fill_cap_w = js::min(cap_w * js::max(0.0, i.fill_share), safe_w);
        let capped_fill = safe_w < cap_w || (boost_raises && managed_cut && i.boost_capped);
        let deploy_pedal = if boost_raises {
            js::min(1.0, i.throttle)
        } else {
            js::max(0.0, js::min(1.0, (i.throttle - DEPLOY_THROTTLE_START) / (1.0 - DEPLOY_THROTTLE_START)))
        };
        let pedal_on = boost_raises || i.throttle > DEPLOY_THROTTLE_START;
        self.fill_ceiling_w = if allowed && !st.limited && pedal_on {
            if capped_fill { js::min(fill_cap_w, st.level_w) } else { fill_cap_w }
        } else {
            self.deploy_ceiling_w * if pedal_on { 1.0 } else { 0.0 }
        };
        let deploy_w = self.deploy_ceiling_w * deploy_pedal;
        if deploy_w > 0.0 {
            st.superclipping = false;
            st.superclip_w = 0.0;
            return deploy_w;
        }

        if !lifted_or_slow && !i.shifting && managed && !boost_raises && st.level_w <= 0.0 && !st.superclip_inhibited {
            let min_entry_kmh = if i.superclip_below_s_per_mj >= 1e6 { r.limit_free_below_kmh } else { SUPERCLIP_ENTRY_KMH };
            if !st.superclipping && !boost_holds && i.speed_kmh >= min_entry_kmh && i.value_s_per_mj < i.superclip_below_s_per_mj {
                st.superclipping = true;
                st.limited = true;
            }
            if st.superclipping && i.superclip_room_j > 0.0 && i.soc < 1.0 {
                if !boost_holds {
                    st.superclip_w = js::min(SUPERCLIP_DC_W, st.superclip_w + SUPERCLIP_RAMP_WPS * i.h);
                }
                if st.superclip_w > 0.0 {
                    return -js::min(st.superclip_w, i.superclip_room_j / js::max(i.h, 1e-6));
                }
            }
        }
        st.superclipping = false;
        st.superclip_w = 0.0;
        0.0
    }
}
