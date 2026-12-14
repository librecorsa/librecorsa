//! Race AI and the multi-car world, driven through the deterministic kernel.
//!
//! - [`contact_box`]: a car's box for car-to-car contact (`contact-box.ts`).
//! - [`obb`]: the oriented-box impulse between two cars and the field's caps on it (`track-evolution.ts`,
//!   `ai-opponents.ts`).
//! - [`damage`]: what an impact breaks and what that costs on the road (`car-damage.ts`).
//! - [`control`]: an AI driver's reaction to a knock, a spin, a stop and the rejoin (`ai-car-control.ts`).

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

pub mod contact_box;
pub mod control;
pub mod damage;
pub mod js;
pub mod obb;

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-ai");
    }
}
