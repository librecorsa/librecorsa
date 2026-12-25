//! A car's box for car-to-car contact (`contact-box.ts`): the rectangle round the outline its barrier probes follow,
//! centred across the car, carrying how far its centre sits ahead of the centre of gravity.
//!
//! The type and its builders live in `lc_sim::body_outline` (the outline is the car's own); this module is the AI
//! crate's door to them, plus the box of a car as it stands (`contact_box_of_vehicle`, the `F12026CarSim`
//! constructor's `contactBoxOfBody(v.wallProbePoints, plan)`).

use lc_sim::body_outline::{self, OutlinePoint};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::VehiclePhysics;

pub use lc_sim::body_outline::ContactBox;

/// `DEFAULT_CONTACT_BOX`: 5 × 1.95 m (an F1 car's size), centred on the CG.
pub const DEFAULT_CONTACT_BOX: ContactBox =
    ContactBox { half_length_m: 2.5, half_width_m: 0.975, centre_ahead_m: 0.0, reach_m: f64::from_bits(0x4005_7799_6338_9FF9) };

/// `contactBoxOfOutline`: the box round an outline's points (x left, z forward, from the CG).
#[must_use]
pub fn contact_box_of_outline(points: &[OutlinePoint]) -> ContactBox {
    body_outline::contact_box_of_outline(points)
}

/// `contactBoxOfConfig` (`f12026-car/body-outline.ts`): the box of a car on `cfg` wearing `plan` (its own body's
/// when `None`) on its soft slot's tyres; the default box when the config has no such compound.
#[must_use]
pub fn contact_box_of_config(cfg: &CarPhysicsConfig, plan: Option<&[[f64; 2]]>) -> ContactBox {
    body_outline::contact_box_of_config(cfg, plan).unwrap_or(DEFAULT_CONTACT_BOX)
}

/// The box `F12026CarSim` gives its car: round the vehicle's own wall-probe outline when the car has a body plan,
/// else the default box (`contactBoxOfBody(v.wallProbePoints, profile.bodyPlan ?? config.chassis.bodyPlan)`).
#[must_use]
pub fn contact_box_of_vehicle(v: &VehiclePhysics) -> ContactBox {
    if !v.config.chassis.body_plan.as_ref().is_some_and(|p| !p.is_empty()) {
        return DEFAULT_CONTACT_BOX;
    }
    let mut half_width = 0.0;
    let mut front = f64::NEG_INFINITY;
    let mut rear = f64::INFINITY;
    if v.wall_probe_points.is_empty() {
        return DEFAULT_CONTACT_BOX;
    }
    for p in &v.wall_probe_points {
        half_width = crate::js::max(half_width, p.x.abs());
        front = crate::js::max(front, p.z);
        rear = crate::js::min(rear, p.z);
    }
    let (hl, ca) = (0.5 * (front - rear), 0.5 * (front + rear));
    ContactBox { half_length_m: hl, half_width_m: half_width, centre_ahead_m: ca, reach_m: crate::js::hypot(hl + ca.abs(), half_width) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_box_matches_the_builder() {
        assert_eq!(DEFAULT_CONTACT_BOX, body_outline::default_contact_box());
        assert_eq!(contact_box_of_outline(&[]), DEFAULT_CONTACT_BOX);
    }
}
