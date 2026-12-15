//! V4's own values for a few cars, measured against real race stints, where the car's shared data (which the TS
//! physics also reads) would be wrong for V4. They apply to a car spawned on V4 only; on V3 every car keeps the
//! values the TS sim has.
//!
//! A car is known by its id: a built-in car's `model_id`, a registered car's envelope `carId`
//! ([`crate::SimWorld::register_car_config_json`]). A car without an id, or with one not listed here, gets nothing.
//!
//! **Curing** ([`cure_laws`]), over the default law (rate 2.7e8 /s, onset 85 °C, aged loss 0.05), on the compound the
//! stints ran; every other compound keeps the default:
//!
//! | Car | Compound | Rate (/s) | Onset (°C) | Aged loss |
//! |---|---|---|---|---|
//! | lc26 | F1 hard | 1.9e8 | 105 | 0.03 |
//! | lc25 | F1 hard, F1 medium | 1.9e8 | 105 | 0.03 |
//! | amg-gt3 | GT3 medium | default | default | 0.04 |
//! | lc-lmdh | prototype medium | default | default | 0.015 |
//!
//! **Fuel** ([`fuel_flow`]), in place of the profile's flow (real burn a lap: the LC26 ≈ 0.97 kg at Spielberg, GT3s
//! 2.4–2.6 kg and LMP2s 2.1–2.35 kg on IMSA stints):
//!
//! | Car | Flow | Profile's |
//! |---|---|---|
//! | lc26 | 0.0163 kg/s × throttle | none (0.0278 default) |
//! | amg-gt3 | 0.028 kg/s × throttle | 0.036 |
//! | oreca-07 | 0.005 l/s per 1000 rpm × throttle | 0.002 |

use lc_sim::config::PhysicsTyreCompound;
use lc_sim::v4::thermal_v4::CureParams;

use crate::fuel::FuelFlow;

/// The F1 hard compound's curing (lc25 and lc26 hard stints): slower, later and with less aged loss than the default.
fn f1_hard() -> CureParams {
    CureParams { pre_exp_per_s: 1.9e8, onset_c: 105.0, aged_loss: 0.03, ..CureParams::default() }
}

/// The compounds of car `car_id` that cure by their own law on V4.
#[must_use]
pub fn cure_laws(car_id: &str) -> Vec<(PhysicsTyreCompound, CureParams)> {
    match car_id {
        "lc26" => vec![(PhysicsTyreCompound::F1Hard, f1_hard())],
        // The medium's own fit is not identified (a stint in traffic); the hard's law matches it
        "lc25" => vec![(PhysicsTyreCompound::F1Hard, f1_hard()), (PhysicsTyreCompound::F1Medium, f1_hard())],
        "amg-gt3" => vec![(PhysicsTyreCompound::Gt3Medium, CureParams { aged_loss: 0.04, ..CureParams::default() })],
        "lc-lmdh" => vec![(PhysicsTyreCompound::ProtoMedium, CureParams { aged_loss: 0.015, ..CureParams::default() })],
        _ => Vec::new(),
    }
}

/// Car `car_id`'s fuel flow on V4, where it differs from its profile's.
#[must_use]
pub fn fuel_flow(car_id: &str) -> Option<FuelFlow> {
    match car_id {
        "lc26" => Some(FuelFlow::Constant(0.0163)),
        "amg-gt3" => Some(FuelFlow::Constant(0.028)),
        "oreca-07" => Some(FuelFlow::PerRpm(0.005)),
        _ => None,
    }
}
