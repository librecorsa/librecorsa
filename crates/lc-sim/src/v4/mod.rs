//! Physics V4: the tyre built from its parts rather than fitted curves.
//!
//! - [`PhysicsModel`]: which physics a car runs. V3 is the TypeScript sim's, bit for bit (the locked oracles); V4
//!   is the default and swaps the tyre for the parts below.
//! - The contact patch: `lc_track::enveloping`, a 3 × 5 grid of ground samples folded into one effective road plane.
//! - [`belt`]: the tread band as a rigid ring on the sidewall's six springs, its stiffness from the live inflation
//!   pressure, with the spinning ring's gyroscopic roll–yaw coupling.
//! - [`brush_v4`]: a three-strip parabolic brush with its pneumatic trail emerging from the adhesion zone, camber
//!   thrust as a smooth slip bias, and the contact's slip lag relaxed exactly.
//! - [`slide_v4`]: what the rubber still grips with once its whole patch slides, by kind of tyre and road.
//! - [`flat_spot_v4`]: the tread's radius loss in 64 bins round the circumference, scrubbed by a lock and read
//!   through the patch.
//! - [`thermal_v4`]: the corner's heat (three surface and three bulk tread nodes, carcass, gas, rim, disc, pad),
//!   the gas's ideal-gas pressure and any puncture's leak, curing, graining and blistering.
//! - [`wet_v4`]: hydroplaning strip by strip, from each strip's pressure, the tread's clearing and the film's depth.
//! - [`mass_v4`]: the sprung mass, the hubs and the fuel each where it is, about the point the body turns on.
//! - [`suspension_v4`]: the closed-form double-wishbone solve, the axle's hubs with their heave inerter, implicit
//!   dampers and packers, and the setup that scales them.
//! - [`aero_v4`]: the 4D aero map over both ride heights, yaw and roll, with the floor's stall and the wing clicks.
//! - [`aero_yaw`]: the side force of a car sliding past the map's 15° of yaw.
//! - [`brake_by_wire_v4`]: the torque that slows the engine with the car, made up by a brake-by-wire car's rear discs.
//! - [`driveline_v4`]: the engine's stiff shaft, the clutch, the Salisbury differential and compliant half-shafts,
//!   every spring Crank-Nicolson, solved together each sub-step.
//! - [`coverage`]: which of these parts a car runs, and which it falls back to V3 for.
//! - [`wake_v4`]: each car's trail of 40 wind-borne wake parcels, and the tow, dirty air and lost cooling a follower meets.

pub mod aero_v4;
pub mod aero_yaw;
pub mod belt;
pub mod brake_by_wire_v4;
pub mod brake_disc_v4;
pub mod brush_v4;
pub mod coverage;
pub mod driveline_v4;
pub mod flat_spot_v4;
pub mod mass_v4;
pub mod slide_v4;
pub mod suspension_v4;
pub mod thermal_v4;
pub mod wake_v4;
pub mod wet_v4;

/// Which physics a car runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum PhysicsModel {
    /// The TypeScript sim's physics, bit for bit.
    V3,
    /// The V4 tyre: enveloping patch, rigid-ring belt and three-strip brush. The default.
    #[default]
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
    /// The road each wheel of an AI-lite car still reads through its whole patch since the last edge under it (m).
    pub edge_left_m: [f64; 4],
    /// Each hub's vertical acceleration last sub-step (m/s²): the belt's frame accelerates with it.
    pub hub_acc: [f64; 4],
    /// Each strip's sliding work since the corner's last heat step (J), and the time it covers (s).
    pub strip_energy_j: [[f64; 3]; 4],
    pub strip_time_s: [f64; 4],
    /// Each belt's tie to its tyre's relaxation length, kept with the inputs it was worked out from.
    pub belt_ties: [belt::BeltTieMemo; 4],
    /// Each belt's spin inertia (kg m²), out of its wheel's: the rim spins the rest.
    pub belt_spin_inertia: [f64; 4],
    /// The wheels' spin about the body's left and forward axes at the last sub-step's end (kg m²/s); none on a car just
    /// placed.
    pub wheel_spin: Option<[f64; 2]>,
    /// A wheel under the ground that carries it: it stands on ground held down to it (its `contact_y`) until that has
    /// come up to the real one (`VehiclePhysics::raise_sunk_ground`).
    pub sunk: [bool; 4],
    /// Each corner's contact-patch aligning moment last sub-step (N m), before the belt: what V4's steering
    /// compliance reads so rack-only trail shaping leaves chassis compliance untouched.
    pub patch_mz: [f64; 4],
}

/// The V4 tyre's lasting state: what a tyre carries through a placement and across a stint (heat beyond the V3
/// nodes, curing, gas, flat spots), for the four corners (FL, FR, RL, RR). The tread, carcass, gas and rim
/// temperatures live on the V3 wheel state and are read from it each heat step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct V4HeatState {
    pub corners: [thermal_v4::ThermalV4Corner; 4],
    pub flat: [flat_spot_v4::FlatSpotV4; 4],
}

impl Default for V4HeatState {
    fn default() -> Self {
        Self { corners: [thermal_v4::ThermalV4Corner::at(20.0, 20.0, 0.0); 4], flat: [flat_spot_v4::FlatSpotV4::default(); 4] }
    }
}
