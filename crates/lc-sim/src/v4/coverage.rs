//! Which V4 parts a car actually runs.
//!
//! A car on V4 falls back to the V3 part wherever its data cannot feed the V4 one, and says nothing when it does.
//! [`VehiclePhysics::v4_coverage`] reads each fallback from the same condition the step dispatches on:
//!
//! | Part | Runs when | Otherwise |
//! |---|---|---|
//! | `tyre` (front, rear) | the axle's tyre has brush data | the V3 tyre |
//! | `aero_map_4d` | the car has no ride-height map of its own | the car's own map |
//! | `wishbone` (front, rear) | the axle's hardpoints are a double wishbone that closes over its travel | the V3 table |
//! | `driveline_cn` | two driven wheels, no four-wheel drive, no electric axle | the V3 driveline |
//! | `heave_inerter` (front, rear) | the axle has a working heave spring and the car's rules allow an inerter | no inerter on that axle |
//!
//! On V3 every part is off.

use super::suspension_v4::WishboneAxleV4;
use crate::PhysicsModel;
use crate::vehicle::VehiclePhysics;

/// The V4 parts a car runs (see the module's table).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V4Coverage {
    /// The car runs V4 at all.
    pub v4: bool,
    /// Front, rear: the V4 brush tyre.
    pub tyre: [bool; 2],
    /// The 4D aero map.
    pub aero_map_4d: bool,
    /// Front, rear: the closed-form double wishbone.
    pub wishbone: [bool; 2],
    /// The implicit (Crank-Nicolson) engine-to-wheels driveline.
    pub driveline_cn: bool,
    /// Front, rear: a heave inerter.
    pub heave_inerter: [bool; 2],
}

impl V4Coverage {
    /// Every part runs.
    #[must_use]
    pub const fn full(&self) -> bool {
        self.v4
            && self.tyre[0]
            && self.tyre[1]
            && self.aero_map_4d
            && self.wishbone[0]
            && self.wishbone[1]
            && self.driveline_cn
            && self.heave_inerter[0]
            && self.heave_inerter[1]
    }
}

impl VehiclePhysics {
    /// Which V4 parts this car runs, with the tyre it has on now.
    #[must_use]
    pub fn v4_coverage(&self) -> V4Coverage {
        if self.model != PhysicsModel::V4 {
            return V4Coverage::default();
        }
        let tyres = &self.tyre_by_compound[self.tyre_index].1;
        let [dl, dr] = self.driven_wheels;
        let heave = |ai: usize| {
            let a = &self.axles[ai];
            a.heave_active && a.spec.heave.rate > 0.0 && !self.v4_inerters_banned
        };
        V4Coverage {
            v4: true,
            tyre: [tyres[0].brush.is_some(), tyres[1].brush.is_some()],
            aero_map_4d: self.config.aero.rh_map.is_none(),
            wishbone: [WishboneAxleV4::new(&self.front_susp_hardpoints, true, self.v4_ride_offset_m[0]).is_some(), WishboneAxleV4::new(&self.rear_susp_hardpoints, false, self.v4_ride_offset_m[1]).is_some()],
            driveline_cn: self.config.awd.is_none() && self.luts.e_axle.is_none() && dl != dr,
            heave_inerter: [heave(0), heave(1)],
        }
    }
}
