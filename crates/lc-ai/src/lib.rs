//! Race AI and the multi-car world, driven through the deterministic kernel.
//!
//! - [`contact_box`]: a car's box for car-to-car contact (`contact-box.ts`).
//! - [`obb`]: the oriented-box impulse between two cars and the field's caps on it (`track-evolution.ts`,
//!   `ai-opponents.ts`).
//! - [`damage`]: what an impact breaks and what that costs on the road (`car-damage.ts`).
//! - [`control`]: an AI driver's reaction to a knock, a spin, a stop and the rejoin (`ai-car-control.ts`).
//! - [`spline`]: the track as the AI reads it, on a 2 m grid, and the circuit's air (`ai-track.ts`).
//! - [`planner`]: a car's measured limits, the speeds it plans along its line and the plan it drives (`ggv.ts`,
//!   `speed-plan.ts`, `drive-plan.ts`).
//! - [`beside`]: the speeds a car can carry off its line, beside another car.
//! - [`lock_line`]: a line held to what a car's full lock can turn.
//! - [`wet_plan`]: what water on the road leaves of those limits.
//! - [`ggv_tables`]: every car's measured g-g-v table, by model id (`GGV_TABLES` of `ggv.ts`).
//! - [`driver`]: the autonomous driver tracking its plan through traffic (`F12026CarSim.autopilot`).
//! - [`world`]: up to 20 cars stepped at 500 Hz, in parallel, with contact resolved in canonical slot order, and the
//!   transport's side of it (tracks, cars, setups, water, the shared-buffer image) for the WASM worker and the sidecar.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

pub mod beside;
pub mod contact_box;
pub mod circuit;
pub mod control;
pub mod damage;
pub mod driver;
pub mod driver_aids;
pub mod energy_rules;
pub mod fuel;
pub mod ggv_tables;
pub mod ggv_tables_v4;
pub mod js;
pub mod lap_clock;
pub mod lock_line;
pub mod obb;
pub mod pit_limiter;
pub mod planner;
pub mod session;
pub mod spline;
pub mod v4_calibration;
pub mod v4_underside;
pub mod wet_plan;
pub mod world;

pub use world::{CarSlot, Ground, MAX_GRID_CARS, MAX_STEPS_PER_CALL, RoadFrame, SimWorld, WorldError};

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-ai");
    }
}
