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
//!
//! **Grip and brakes** ([`grip_scale`], [`brake_torque_nm`], applied by [`apply_grip_and_brakes`]), over the config the
//! car is given (for the RSR and the Aston that already holds the class balance's ×1.13 and ×1.12). The scale goes on
//! every dry compound's `Dy0`, `Dx0`, `dyCurve` and `dxCurve`, front and rear override, and on `ffbReferenceNm`, so the
//! wheel weighs the same share of the grip; intermediates and wets keep theirs:
//!
//! | Car | Grip | Brake torque (Nm) | Config's |
//! |---|---|---|---|
//! | ferrari-488-gte | ×1.33 | 4800 | 3800 |
//! | porsche-911-rsr | ×1.21 | 4800 | 3900 |
//! | aston-vantage-gte | ×1.16 | 4700 | 3750 |

use lc_sim::config::{CarPhysicsConfig, LutPoints, PhysicsTyreCompound, TyresModelData, TyresModelDataPartial};
use lc_sim::vehicle::FFB_REFERENCE_NM;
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

/// Car `car_id`'s tyre friction scale on V4, over its config's dry compounds.
#[must_use]
pub fn grip_scale(car_id: &str) -> Option<f64> {
    match car_id {
        // Real dry IMSA sessions 2019–21: GTLM laps 3.6–4.1 % under GTD, 1.8–2.6 % of it from corners; this is V4's AMG × 1.08
        "ferrari-488-gte" => Some(1.33),
        // The same class gap and target as the 488 (×1.37 over the TS config with the class balance's ×1.13)
        "porsche-911-rsr" => Some(1.21),
        // The class gap borrowed from the GTLM field (the Vantage never raced GTLM in IMSA); ×1.30 with the balance's ×1.12
        "aston-vantage-gte" => Some(1.16),
        _ => None,
    }
}

/// Car `car_id`'s brake torque on V4 (`brakes.maxTorqueNm`), in place of its config's.
#[must_use]
pub fn brake_torque_nm(car_id: &str) -> Option<f64> {
    match car_id {
        // At 3800 Nm the 488 could not use its tyres; 4800 decelerates 1.04–1.11× V4's AMG at 170–210 km/h, GTLM's braking edge
        "ferrari-488-gte" => Some(4800.0),
        // The same braking target as the 488; at 3900 Nm the RSR was torque-limited from 280 km/h down
        "porsche-911-rsr" => Some(4800.0),
        // The same target for the lighter Vantage: 4700 Nm decelerates 1.06–1.13× V4's AMG at 170–210 km/h
        "aston-vantage-gte" => Some(4700.0),
        _ => None,
    }
}

/// An intermediate or a wet, which the grip scale leaves alone.
fn is_wet_weather(c: PhysicsTyreCompound) -> bool {
    use PhysicsTyreCompound as C;
    matches!(c, C::F1Intermediate | C::F1Wet | C::Gt3Intermediate | C::Gt3Wet | C::ProtoIntermediate | C::ProtoWet)
}

fn scale_points(points: &mut Option<LutPoints>, k: f64) {
    for p in points.iter_mut().flatten() {
        p[1] *= k;
    }
}

fn scale_model(m: &mut TyresModelData, k: f64) {
    m.dy0 *= k;
    m.dx0 *= k;
    scale_points(&mut m.dy_curve, k);
    scale_points(&mut m.dx_curve, k);
}

fn scale_partial(m: &mut TyresModelDataPartial, k: f64) {
    for d in [&mut m.dy0, &mut m.dx0].into_iter().flatten() {
        *d *= k;
    }
    scale_points(&mut m.dy_curve, k);
    scale_points(&mut m.dx_curve, k);
}

/// Car `car_id`'s V4 grip scale and brake torque on `config`, as the class balance scales grip: every dry compound's
/// friction (front, and the rear override's own), and the FFB reference with it. A car not listed is left as it is.
pub fn apply_grip_and_brakes(car_id: &str, config: &mut CarPhysicsConfig) {
    if let Some(k) = grip_scale(car_id) {
        for (compound, data) in &mut config.tyre_compounds {
            if is_wet_weather(*compound) {
                continue;
            }
            scale_model(&mut data.model_data, k);
            if let Some(m) = data.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
                scale_partial(m, k);
            }
        }
        config.chassis.ffb_reference_nm = Some(config.chassis.ffb_reference_nm.unwrap_or(FFB_REFERENCE_NM) * k);
    }
    if let Some(nm) = brake_torque_nm(car_id) {
        config.brakes.max_torque_nm = nm;
    }
}
