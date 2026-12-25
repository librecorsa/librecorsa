//! V4: the engine's health. Abuse now costs power, and in the end the engine.
//!
//! - **Over-rev.** Past the car's own allowance over the redline (its downshift data's `over_rev_rpm`, at least
//!   [`OVERREV_MIN_HEADROOM`] of the redline, so a car held on its limiter takes no harm), the valvetrain floats. That happens when the road drives the engine past the limiter: a gear too low
//!   downhill, or wheels landing spinning. The dose is the time integral of the excess as a share of the redline.
//!   A bent valve costs [`OVERREV_POWER_LOSS`] of the power once the dose reaches [`OVERREV_BENT_DOSE`], and the
//!   engine fails at [`OVERREV_FAIL_DOSE`].
//!   Not in the [`PLACEMENT_GRACE_S`] after a placement, whose gear is the placement's, not the driver's.
//! - **Boiling.** Past [`COOLANT_BOIL_C`] the coolant boils and the head is no longer cooled. The dose is the time
//!   integral of the excess (K·s), and the engine fails at [`OVERHEAT_FAIL_DOSE_KS`]. Under it the coolant derate
//!   (`coolant_derate`) is all a hot engine costs. Only cars with a coolant model can boil.
//! - **A blocked radiator** ([`VehiclePhysics::radiator_block`], from front damage) cools less (`step_coolant`).
//!
//! All of it only where [`VehiclePhysics::engine_wear`] is on: its own switch, off by default and independent of the
//! damage setting (`lc-ai`'s `SimWorld::set_engine_wear`). Off, the model is inert: no dose, no power lost, no
//! failure, and the radiator cools as if unblocked.
//!
//! A failed engine gives no power. Neither dose heals: a repair of the bodywork leaves the engine as it is, and only a
//! new car (a spawn) has a new engine. There is no oil model. V3 keeps the TS's engine, which never wears.
//!
//! The levels are this model's own, not published figures. No single published over-rev or boiling limit holds across
//! engines: the valvetrain and the cooling system set each one.

use super::state::VehiclePhysics;
use crate::PhysicsModel;
use crate::js;

/// °C: where the coolant boils, a 50/50 glycol mix under a 15 psi (1 bar) cap (about 265 °F). Water at a racing
/// cap's higher pressure boils near the same point.
pub const COOLANT_BOIL_C: f64 = 129.0;
/// K·s over [`COOLANT_BOIL_C`] at which the engine fails: a minute at 10 K over, two at 5 K.
pub const OVERHEAT_FAIL_DOSE_KS: f64 = 600.0;
/// Over-rev dose (the excess as a share of the redline, over time, s) at which a valve bends: 10 % over for 0.1 s.
pub const OVERREV_BENT_DOSE: f64 = 0.01;
/// Over-rev dose at which the engine fails: 10 % over for half a second, 25 % over for 0.2 s.
pub const OVERREV_FAIL_DOSE: f64 = 0.05;
/// The power share a bent valve costs.
pub const OVERREV_POWER_LOSS: f64 = 0.08;
/// The least headroom over the redline before the valvetrain floats, as a share of the redline: over the limiter's own
/// band (0.3 %), for a car whose data gives no allowance.
pub const OVERREV_MIN_HEADROOM: f64 = 0.02;
/// After a placement (a spawn, a rolling start, a recovery), the time (s) in which an over-rev does no harm. A rolling
/// placement picks its gear on the unloaded tyres, and on a few cars (the BMW M1 Procar, the Liana, the Scirocco) that
/// gear runs the engine just past its redline at speed until the box or the driver takes the next gear up.
pub const PLACEMENT_GRACE_S: f64 = 1.0;
/// The share of the radiator's flow front damage can block, with the front fully gone.
pub const RADIATOR_BLOCK_MAX: f64 = 0.8;

/// Why an engine failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EngineFailure {
    OverRev,
    Overheat,
}

/// The engine's health (V4).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct EngineHealth {
    /// The over-rev dose (s, the excess as a share of the redline).
    pub overrev_dose: f64,
    /// The boiling dose (K·s over [`COOLANT_BOIL_C`]).
    pub overheat_dose_ks: f64,
    /// The power share lost to bent valves.
    pub power_loss: f64,
    pub failed: Option<EngineFailure>,
}

impl EngineHealth {
    /// The engine's power share left: 0 when it failed.
    #[must_use]
    pub fn power_share(&self) -> f64 {
        if self.failed.is_some() { 0.0 } else { 1.0 - self.power_loss }
    }

    /// Health 0 (failed) .. 1 (as new), for a readout: the worse of the two doses against its failure point.
    #[must_use]
    pub fn health(&self) -> f64 {
        if self.failed.is_some() {
            return 0.0;
        }
        let used = js::max(self.overrev_dose / OVERREV_FAIL_DOSE, self.overheat_dose_ks / OVERHEAT_FAIL_DOSE_KS);
        js::max(0.0, 1.0 - used)
    }
}

impl VehiclePhysics {
    /// The engine's power share after damage and its health: every drive torque is scaled by it.
    #[must_use]
    pub fn power_mult(&self) -> f64 {
        self.damage_power_mult * self.engine_health.power_share()
    }

    /// The rpm past which the valvetrain floats: the redline and the car's own over-rev allowance, at least
    /// [`OVERREV_MIN_HEADROOM`] of the redline.
    #[must_use]
    pub fn overrev_limit_rpm(&self) -> f64 {
        let redline = self.config.gearbox.gears.redline_rpm;
        let allowance = self.config.gearbox.downshift.as_ref().and_then(|d| d.over_rev_rpm).unwrap_or(0.0);
        redline + js::max(allowance, OVERREV_MIN_HEADROOM * redline)
    }

    /// One fixed step of the engine's health over `dt` (V4; after the coolant).
    pub fn step_engine_health(&mut self, dt: f64) {
        if self.model != PhysicsModel::V4 || !self.engine_wear || self.engine_health.failed.is_some() {
            return;
        }
        let redline = self.config.gearbox.gears.redline_rpm;
        let rpm = self.rpm();
        let limit = self.overrev_limit_rpm();
        let placed = self.engine_grace_s > 0.0;
        self.engine_grace_s = js::max(0.0, self.engine_grace_s - dt);
        let h = &mut self.engine_health;
        if redline > 0.0 && rpm > limit && !placed {
            h.overrev_dose += (rpm - limit) / redline * dt;
            if h.overrev_dose >= OVERREV_BENT_DOSE {
                h.power_loss = OVERREV_POWER_LOSS;
            }
            if h.overrev_dose >= OVERREV_FAIL_DOSE {
                h.failed = Some(EngineFailure::OverRev);
            }
        }
        if self.coolant_model && self.coolant_temp_c > COOLANT_BOIL_C {
            h.overheat_dose_ks += (self.coolant_temp_c - COOLANT_BOIL_C) * dt;
            if h.overheat_dose_ks >= OVERHEAT_FAIL_DOSE_KS {
                h.failed = Some(EngineFailure::Overheat);
            }
        }
    }
}
