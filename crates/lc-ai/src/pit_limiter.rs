//! The pit limiter (`applySpeedLimiter`, `race-start.ts`): while the driver holds it on, the car's road speed is held
//! at the lane's limit. The throttle tapers to nothing over the last 1.5 m/s below the limit, the ignition is cut at
//! the limit, and a little brake comes on over it (downhill), never less than the driver's own. Every car, from a road
//! car to an F1 car, holds at or just under the limit.
//!
//! The limit is the circuit's ([`crate::circuit::CircuitRules::pit_limit_kmh`], 80 km/h when the circuit does not
//! say). The switch is the command's `input_flag::PIT_LIMITER`.

use lc_sim::vehicle::VehicleInputs;

use crate::js;

/// The speed under the limit (m/s) where the throttle starts to taper.
const TAPER_MS: f64 = 1.5;
/// The limiter's brake per m/s over the limit.
const BRAKE_PER_MS: f64 = 0.35;
/// The most brake the limiter puts on by itself.
const BRAKE_MAX: f64 = 0.5;

/// `vin` with the limiter on at `speed_ms` against `limit_ms`; unchanged for a limit that is not finite and > 0.
#[must_use]
pub fn speed_limited(vin: &VehicleInputs, speed_ms: f64, limit_ms: f64) -> VehicleInputs {
    if !limit_ms.is_finite() || limit_ms <= 0.0 {
        return *vin;
    }
    let v = if speed_ms.is_finite() { speed_ms } else { 0.0 };
    let cap = js::max(0.0, js::min(1.0, (limit_ms - v) / TAPER_MS));
    let over = v - limit_ms;
    let cut = if over >= 0.0 { 0.0 } else { 1.0 };
    let brake = if over > 0.0 { js::min(BRAKE_MAX, over * BRAKE_PER_MS) } else { 0.0 };
    VehicleInputs {
        throttle: js::min(vin.throttle, cap),
        brake: js::max(vin.brake, brake),
        // Any cut already asked for (a dry tank, the traction control's) stands where it is deeper
        ignition_cut: Some(vin.ignition_cut.map_or(cut, |c| js::min(c, cut))),
        ..*vin
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pedals(throttle: f64, brake: f64) -> VehicleInputs {
        VehicleInputs { throttle, brake, ..VehicleInputs::default() }
    }

    #[test]
    fn the_ts_limiters_figures() {
        let limit = 80.0 / 3.6;
        // Well under: the driver's own
        let o = speed_limited(&pedals(1.0, 0.0), limit - 5.0, limit);
        assert_eq!((o.throttle, o.brake, o.ignition_cut), (1.0, 0.0, Some(1.0)));
        // Tapering
        let o = speed_limited(&pedals(1.0, 0.0), limit - 0.75, limit);
        assert!((o.throttle - 0.5).abs() < 1e-12 && o.ignition_cut == Some(1.0));
        // At the limit: cut, no throttle, no brake
        let o = speed_limited(&pedals(1.0, 0.0), limit, limit);
        assert_eq!((o.throttle, o.brake, o.ignition_cut), (0.0, 0.0, Some(0.0)));
        // Over: a little brake, capped at half
        let o = speed_limited(&pedals(1.0, 0.0), limit + 1.0, limit);
        assert!((o.brake - 0.35).abs() < 1e-12);
        assert_eq!(speed_limited(&pedals(1.0, 0.0), limit + 10.0, limit).brake, 0.5);
        // The driver's brake is never less
        assert_eq!(speed_limited(&pedals(0.0, 0.9), limit + 1.0, limit).brake, 0.9);
        // A deeper cut already asked for stands
        let tc = VehicleInputs { ignition_cut: Some(0.3), ..pedals(1.0, 0.0) };
        assert_eq!(speed_limited(&tc, limit - 5.0, limit).ignition_cut, Some(0.3));
        // No limit: unchanged
        assert_eq!(speed_limited(&tc, 100.0, f64::NAN), tc);
        assert_eq!(speed_limited(&tc, 100.0, 0.0), tc);
    }
}
