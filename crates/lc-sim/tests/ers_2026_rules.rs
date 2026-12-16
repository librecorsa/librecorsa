//! The 2026 energy rules a circuit's Power Unit Information sheet or race control switches on:
//!
//! - a sector's higher speed threshold (C5.12.7)
//! - the 250 kW least first cut in a Low Grip race's specified sectors (C5.12.4)
//! - no recharge limit behind the safety car in Low Grip (C5.2.10)
//! - the out-lap's recharge outside a race (C5.2.10, the sheet's "out laps other than in Race")
//! - the lap ending at the pit entry (C5.2.2)
//! - a gearshift leaving the driver maximum power demand on its ramp (C5.12.6; C5.12.7's exception is the ERS-K's
//!   power, V4)

use lc_sim::config::CarPhysicsConfig;
use lc_sim::ers_2026::{
    EnergyCircuitSource, EnergySession, Ers2026Control, ErsCurveSet, ErsStepInput, F1_2026_ERS, F1EnergyCircuit, LOW_GRIP_MIN_CUT_W, LapStretch,
    ThresholdStretch,
};
use lc_sim::vehicle::{VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// Flat out at `kmh` with the management cutting (the value below its bar), on the base curve.
fn cutting(kmh: f64) -> ErsStepInput {
    ErsStepInput {
        h: 0.002,
        speed_kmh: kmh,
        throttle: 1.0,
        soc: 0.5,
        overtake_share: 1.0,
        curves: ErsCurveSet::Base,
        cut_step_w: F1_2026_ERS.limit_step_w,
        cut_rate_wps: F1_2026_ERS.limit_rate_wps,
        share: 1.0,
        fill_share: 1.0,
        value_s_per_mj: 0.5,
        deploy_above_s_per_mj: 1.0,
        superclip_below_s_per_mj: 0.0,
        slow_below_kmh: F1_2026_ERS.limit_free_below_kmh,
        ..ErsStepInput::default()
    }
}

/// The ceiling after one lifted step, then one flat-out step on `i`.
fn first_step(i: &ErsStepInput) -> f64 {
    let mut e = Ers2026Control::default();
    e.step(&ErsStepInput { throttle: 0.0, ..*i });
    e.last_dc_w = 0.0;
    e.step(i);
    e.deploy_ceiling_w
}

#[test]
fn a_higher_speed_threshold_lets_the_power_fall_at_any_rate() {
    // 230 km/h: above 210, a period starts with the 150 kW cut, held
    let at = cutting(230.0);
    assert_eq!(first_step(&at), 200_000.0);
    // In a 240 km/h sector the car is below its threshold: no rate limit, straight to the management's 0
    assert_eq!(first_step(&ErsStepInput { slow_below_kmh: 240.0, ..at }), 0.0);
}

#[test]
fn a_low_grip_race_sector_cuts_at_least_250_kw() {
    let at = cutting(250.0);
    assert_eq!(first_step(&at), 200_000.0, "the 150 kW first cut");
    let low_grip = ErsStepInput { min_cut_w: LOW_GRIP_MIN_CUT_W, ..at };
    assert_eq!(first_step(&low_grip), 100_000.0, "at least 250 kW");
    // A sector allowing more cuts more
    assert_eq!(first_step(&ErsStepInput { cut_step_w: 350_000.0, ..low_grip }), 0.0);
}

fn circuit() -> F1EnergyCircuit {
    F1EnergyCircuit {
        source: EnergyCircuitSource::Fia2026,
        recharge_race_j: 8.0e6,
        recharge_practice_j: 8.5e6,
        recharge_time_trial_j: 6.0e6,
        overtake_extra_j: 0.5e6,
        curves: ErsCurveSet::Base,
        alt1: Vec::new(),
        big_cut: Vec::new(),
        reset: Vec::new(),
        cut_rate_wps: 50_000.0,
        detection_m: None,
        activation_m: None,
        overtake_zones: Vec::new(),
        threshold: vec![ThresholdStretch { stretch: LapStretch { from_m: 450.0, to_m: 620.0 }, kmh: 240.0 }, ThresholdStretch {
            stretch: LapStretch { from_m: 2550.0, to_m: 3100.0 },
            kmh: 310.0,
        }],
        recharge_out_lap_j: Some(9.0e6),
        detection_gap_s: None,
    }
}

#[test]
fn the_sheets_thresholds_hold_on_their_sectors_only() {
    let c = circuit();
    let at = |s: f64| c.speed_threshold_kmh(s);
    assert_eq!([at(100.0), at(450.0), at(620.0), at(621.0), at(2800.0), at(3200.0)], [210.0, 240.0, 240.0, 210.0, 310.0, 210.0]);
}

fn lc26() -> VehiclePhysics {
    let mut c = VehiclePhysics::new(VehiclePhysicsOptions::new(CarPhysicsConfig::lc26_tuned()));
    c.reset(0.0, 0.0, 0.0, 0.0, false, &FlatGroundQuery::new(0.0), None);
    c.ers_circuit = Some(circuit());
    c
}

#[test]
fn the_recharge_limit_follows_the_lap_and_race_control() {
    let mut c = lc26();
    assert!(c.ers2026.is_some());
    let limit = |c: &VehiclePhysics| c.ers_recharge_limit_j();
    c.ers_session = EnergySession::TimeTrial;
    assert_eq!(limit(&c), 6.0e6);
    // The out-lap: its own figure, outside a race only
    c.ers_out_lap = true;
    assert_eq!(limit(&c), 9.0e6);
    c.ers_session = EnergySession::Race;
    assert_eq!(limit(&c), 8.0e6);
    c.ers_out_lap = false;
    // Behind the safety car: a limit still, unless in Low Grip
    c.ers_safety_car = true;
    assert_eq!(limit(&c), 8.0e6);
    c.ers_low_grip = true;
    assert_eq!(limit(&c), f64::INFINITY);
    c.ers_safety_car = false;
    assert_eq!(limit(&c), 8.0e6);
    // A circuit without the out-lap figure: the session's
    c.ers_circuit.as_mut().unwrap().recharge_out_lap_j = None;
    (c.ers_out_lap, c.ers_session) = (true, EnergySession::Practice);
    assert_eq!(limit(&c), 8.5e6);
}

#[test]
fn the_lap_ends_at_the_pit_entry() {
    let mut c = lc26();
    (c.lap_harvest_j, c.lap_deploy_j) = (3.0e6, 2.0e6);
    c.end_lap_at_pit_entry();
    assert_eq!((c.lap_harvest_j, c.lap_deploy_j), (0.0, 0.0));
}

/// Flat out at 280 km/h with the management cutting from 300 kW: the demand ramps down at 100 kW/s. A gearshift in the
/// middle drops it to the target at once on V3's reading; on V4's it stays on the ramp (C5.12.6 has no gearshift
/// exception) and carries on down from where it was after the shift.
#[test]
fn a_gearshift_leaves_the_demand_on_its_ramp() {
    let trace = |ramps: bool| -> Vec<f64> {
        let mut e = Ers2026Control::default();
        let free = ErsStepInput { value_s_per_mj: 9.0, ..cutting(280.0) };
        // Deploying freely, then the management cuts
        for _ in 0..1000 {
            e.last_dc_w = e.step(&free);
        }
        let mut out = Vec::new();
        for k in 0..1000 {
            let shifting = (300..330).contains(&k);
            let i = ErsStepInput { shifting, demand_ramps_through_shift: ramps, ..cutting(280.0) };
            e.last_dc_w = e.step(&i);
            out.push(e.deploy_ceiling_w);
        }
        out
    };
    let (v3, v4) = (trace(false), trace(true));
    // Before the shift both ramp down together, no faster than 100 kW/s after the first cut and its 1 s hold
    assert_eq!(v3[..300], v4[..300]);
    assert_eq!(v3[300], 0.0, "V3: the shift drops the demand to the target");
    for k in 300..1000 {
        if k > 0 && v4[k - 1] > 100_000.0 {
            assert!(v4[k - 1] - v4[k] <= 100_000.0 * 0.002 + 1e-6, "step {k}: {} -> {}", v4[k - 1], v4[k]);
        }
    }
    assert!(v4[329] > 100_000.0, "V4: still on the ramp at the shift's end ({:.0} W)", v4[329]);
}
