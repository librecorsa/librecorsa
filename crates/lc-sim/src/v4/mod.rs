//! Physics V4: the tyre built from its parts rather than fitted curves.
//!
//! - [`PhysicsModel`]: which physics a car runs. V3 is the TypeScript sim's, bit for bit (the locked oracles); V4
//!   swaps the tyre for the parts below. V3 stays the default until every V4 subsystem is wired and calibrated.
//! - The contact patch: `lc_track::enveloping`, a 3 × 5 grid of ground samples folded into one effective road plane.
//! - [`belt`]: the tread band as a rigid ring on the sidewall's six springs, its stiffness from the live inflation
//!   pressure, with the spinning ring's gyroscopic roll–yaw coupling.
//! - [`brush_v4`]: a three-strip parabolic brush with its pneumatic trail emerging from the adhesion zone, camber
//!   thrust as a smooth slip bias, and the contact's slip lag relaxed exactly.
//! - [`flat_spot_v4`]: the tread's radius loss in 64 bins round the circumference, scrubbed by a lock and read
//!   through the patch.
//! - [`thermal_v4`]: the corner's heat (three surface and three bulk tread nodes, carcass, gas, rim, disc, pad),
//!   the gas's ideal-gas pressure and any puncture's leak, curing, graining and blistering.
//! - [`wet_v4`]: hydroplaning strip by strip, from each strip's pressure, the tread's clearing and the film's depth.

pub mod belt;
pub mod brush_v4;
pub mod flat_spot_v4;
pub mod thermal_v4;
pub mod wet_v4;

/// Which physics a car runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum PhysicsModel {
    /// The TypeScript sim's physics, bit for bit.
    #[default]
    V3,
    /// The V4 tyre: enveloping patch, rigid-ring belt and three-strip brush.
    V4,
}

/// The V4 tyre's own state on a car, kept apart from the per-wheel V3 state, for the four corners (FL, FR, RL, RR).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct V4TyreState {
    /// The contact patch's slip, lagged over its relaxation length.
    pub slip_lag: crate::kernels::relaxation::ContactSlipLag,
    /// Each tyre's belt against its rim.
    pub belts: [belt::RigidRingBelt; 4],
    /// The road's height under each tread strip off the patch's plane (m): right, centre, left, from the last probe.
    pub strip_dz: [[f64; 3]; 4],
    /// Share of each patch's samples on a kerb, from the last probe.
    pub kerb_fraction: [f64; 4],
    /// Each hub's vertical acceleration last sub-step (m/s²): the belt's frame accelerates with it.
    pub hub_acc: [f64; 4],
}
