//! The HUD's lap fields, vertical g, ERS mode and Overtake state from the world (`lc_ai::lap_clock`): an AI-driven
//! LC26 lapping a stadium oval on flat ground (two 500 m straights, 60 m half circles, 1377 m a lap).

use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_ers_mode, hud_overtake_state};
use lc_sim::config::builtin::VEHICLE_CODE_LC26;
use lc_sim::vehicle::VehicleInputs;

const STRAIGHT_M: f64 = 500.0;
const RADIUS_M: f64 = 60.0;

fn lap_m() -> f64 {
    2.0 * STRAIGHT_M + std::f64::consts::TAU * RADIUS_M
}

fn centre(s: f64) -> (f64, f64) {
    let half = std::f64::consts::PI * RADIUS_M;
    let h = STRAIGHT_M / 2.0;
    if s < STRAIGHT_M {
        (RADIUS_M, -h + s)
    } else if s < STRAIGHT_M + half {
        let a = (s - STRAIGHT_M) / RADIUS_M;
        (RADIUS_M * det64::cos(a), h + RADIUS_M * det64::sin(a))
    } else if s < 2.0 * STRAIGHT_M + half {
        (-RADIUS_M, h - (s - STRAIGHT_M - half))
    } else {
        let a = (s - 2.0 * STRAIGHT_M - half) / RADIUS_M;
        (-RADIUS_M * det64::cos(a), -h - RADIUS_M * det64::sin(a))
    }
}

fn oval() -> AiTrack {
    let n = 1377;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let (x, z) = centre(lap_m() * f64::from(i) / f64::from(n));
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap_m()).unwrap()
}

fn lapping(model: PhysicsModel, start_m: f64) -> SimWorld {
    let track = oval();
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.load_ai_track(track.clone());
    // The circuit, as the page loads it before a race: the lap's energy resets at the line
    let circuit = format!(r#"{{"lapLengthM": {}, "drsZones": [], "straightZones": [], "brakeAheadM": [], "ersCircuit": null}}"#, lap_m());
    w.load_circuit_json(&circuit).unwrap();
    w.set_overtaking_rules(0, "straight-mode-2026").unwrap();
    w.set_race_session_json(0, r#"{"session": "practice"}"#).unwrap();
    let (x, _, z) = track.world_pos(start_m, 0.0);
    w.spawn_car(0, VEHICLE_CODE_LC26, x, 0.0, z, track.heading_rad(start_m), 40.0).unwrap();
    let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model("lc26").unwrap(), 0.9)));
    w.enable_ai_driver(0, plan, AiDriverConfig::default()).unwrap();
    w
}

#[test]
fn the_hud_times_laps_from_the_first_crossing() {
    {
        let model = PhysicsModel::V4;
        let mut w = lapping(model, 1300.0);
        let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        InputCommand::zeroed().write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        // Before the line: no lap yet
        w.step_sab_image(&mut sab, 1).unwrap();
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!((h.lap_count, h.current_lap_ms, h.last_lap_ms, h.best_lap_ms), (0, 0.0, 0.0, 0.0), "{model:?}");
        let mut laps = Vec::new();
        for _ in 0..(58.0 / 0.002) as usize {
            w.step_500hz(&inputs);
            let c = w.cars()[0].lap;
            if c.laps as usize > laps.len() {
                laps.push(c.last_s);
            }
        }
        assert!(w.lap_energy_without_circuit().is_none(), "a lap ran with no circuit loaded");
        let c = w.cars()[0].lap;
        // Two flying laps of the oval at an AI's pace (about 26.5 s), the same to a tenth
        assert_eq!(laps.len(), 2, "{model:?}: {laps:?}");
        assert!(laps.iter().all(|l| (20.0..35.0).contains(l)) && (laps[0] - laps[1]).abs() < 0.1, "{model:?}: {laps:?}");
        let best = laps.iter().copied().fold(f64::INFINITY, f64::min);
        assert_eq!(c.best_s, best);
        w.step_sab_image(&mut sab, 1).unwrap();
        let c = w.cars()[0].lap;
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!(u32::from(h.lap_count), c.laps);
        assert_eq!((h.last_lap_ms, h.best_lap_ms), (c.last_s * 1000.0, c.best_s * 1000.0));
        assert!(h.current_lap_ms > 0.0 && h.current_lap_ms < 40_000.0, "{}", h.current_lap_ms);
        // Steady on flat ground the body's vertical acceleration is near nothing; the ERS mode is the car's
        assert!(h.vert_g.abs() < 0.5, "{}", h.vert_g);
        assert_ne!(h.ers_mode, hud_ers_mode::NONE);
        // Practice: Overtake is open all lap (B7.2.3 b)
        assert!(matches!(h.overtake_state, hud_overtake_state::AVAILABLE | hud_overtake_state::IN_USE), "{}", h.overtake_state);
    }
    // V3 runs no 2026 rules
    let mut w = lapping(PhysicsModel::V3, 1300.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    InputCommand::zeroed().write_le(&mut sab[abi::sab_cmd_offset(0)..]);
    w.step_sab_image(&mut sab, 1).unwrap();
    assert_eq!(HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]).overtake_state, hud_overtake_state::NONE);
}
