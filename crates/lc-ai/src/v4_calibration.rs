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
//! car is given (for the RSR and the Aston that already holds the class balance's ×1.13 and ×1.12, along and across).
//! The lateral scale goes on every dry compound's `Dy0` and `dyCurve` and on `ffbReferenceNm`, so the wheel weighs the
//! same share of the grip; the longitudinal one on `Dx0` and `dxCurve`; both front and rear override. Intermediates and
//! wets keep theirs:
//!
//! | Car | Lateral | Longitudinal | Brake torque (Nm) | Config's |
//! |---|---|---|---|---|
//! | ferrari-488-gte | ×1.33 | ×1.00 | 5200 | 3800 |
//! | porsche-911-rsr | ×1.21 | ×0.95 | 5200 | 3900 |
//! | aston-vantage-gte | ×1.16 | ×0.94 | 5800 | 3750 |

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

/// A car's V4 friction scales over its config's dry compounds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GripScale {
    /// Across: `Dy0`, `dyCurve` and the FFB reference.
    pub lateral: f64,
    /// Along: `Dx0` and `dxCurve`, braking and traction.
    pub longitudinal: f64,
}

/// Car `car_id`'s tyre friction scales on V4, over its config's dry compounds. The real class gap asks for about 8 % more
/// cornering and braking than V4's AMG; braking comes from the longitudinal scale at low speed and the brake torque
/// above, so the longitudinal scale stays near the config's.
#[must_use]
pub fn grip_scale(car_id: &str) -> Option<GripScale> {
    let (lateral, longitudinal) = match car_id {
        // Real dry IMSA sessions 2019–21: GTLM laps 3.6–4.1 % under GTD, 1.8–2.6 % of it from corners: V4's AMG × 1.04–1.10
        // across. Along, its own: the 120→10 km/h stop is then 6 % shorter than the AMG's, inside the +8 ± 3 % edge
        "ferrari-488-gte" => (1.33, 1.00),
        // The same class gap and targets (×1.37 across over the TS config with the class balance's ×1.13); along, ×0.95 puts
        // the 120→10 km/h stop 7 % under the AMG's, where the balance's ×1.13 made it 12 %
        "porsche-911-rsr" => (1.21, 0.95),
        // The class gap borrowed from the GTLM field (the Vantage never raced GTLM in IMSA); ×1.30 across with the
        // balance's ×1.12. Along, ×0.94: the 120→10 km/h stop 7 % under the AMG's, and out of a 1 g corner it pulls 5 %
        // harder than the AMG, where ×0.96 made it 12 %
        "aston-vantage-gte" => (1.16, 0.94),
        _ => return None,
    };
    Some(GripScale { lateral, longitudinal })
}

/// Car `car_id`'s brake torque on V4 (`brakes.maxTorqueNm`), in place of its config's.
#[must_use]
pub fn brake_torque_nm(car_id: &str) -> Option<f64> {
    match car_id {
        // GTLM's braking edge over GTD (+8 ± 3 %): 5200 Nm makes the 280 and 200 km/h stops 8 % shorter than V4's AMG.
        // Its downforce could use more above 250 km/h, which would overshoot the edge there
        "ferrari-488-gte" => Some(5200.0),
        // The same edge: 280 and 200 km/h stops 8 % shorter than the AMG's (at 3900 Nm it was torque-limited from 280 down)
        "porsche-911-rsr" => Some(5200.0),
        // The same edge for the Vantage: its 280, 200 and 120 km/h stops all 7–8 % shorter than the AMG's (at 5400 Nm the top
        // of the 280 km/h stop was still torque-limited, 4 % over the AMG there)
        "aston-vantage-gte" => Some(5800.0),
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

fn scale_model(m: &mut TyresModelData, k: GripScale) {
    m.dy0 *= k.lateral;
    m.dx0 *= k.longitudinal;
    scale_points(&mut m.dy_curve, k.lateral);
    scale_points(&mut m.dx_curve, k.longitudinal);
}

fn scale_partial(m: &mut TyresModelDataPartial, k: GripScale) {
    if let Some(d) = m.dy0.as_mut() {
        *d *= k.lateral;
    }
    if let Some(d) = m.dx0.as_mut() {
        *d *= k.longitudinal;
    }
    scale_points(&mut m.dy_curve, k.lateral);
    scale_points(&mut m.dx_curve, k.longitudinal);
}

/// Car `car_id`'s V4 grip scales and brake torque on `config`: every dry compound's friction across and along (front,
/// and the rear override's own), and the FFB reference with the lateral. A car not listed is left as it is.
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
        config.chassis.ffb_reference_nm = Some(config.chassis.ffb_reference_nm.unwrap_or(FFB_REFERENCE_NM) * k.lateral);
    }
    if let Some(nm) = brake_torque_nm(car_id) {
        config.brakes.max_torque_nm = nm;
    }
}
