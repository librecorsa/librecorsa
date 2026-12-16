//! The road's surface from the session (`SimWorld::set_track_surface_json`, `hold_full_grip`, `reset_track_evolution`):
//! the preset's rubber at a restart, the rate at once, time trials held at full grip, and a restart that clears the
//! marbles and the road's heat. Each JSON is checked whole.

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::vehicle::VehicleInputs;
use lc_track::TrackEvolution;
use lc_track::evolution::{BASELINE_RUBBER, SurfaceGripPreset};

const LAP_M: f64 = 4000.0;
const BASE_C: f64 = 30.0;

fn line_rubber(e: &TrackEvolution) -> f64 {
    e.mean_racing_line_rubber()
}

/// Rubber, marbles and heat laid by hand, and the asphalt warmed by the sun, as a session would leave them.
fn used_road(w: &mut SimWorld) {
    w.set_sky(900.0, 0.0, 0.4, BASE_C).unwrap();
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..500 {
        w.step_500hz(&inputs);
    }
    for s in 0..40 {
        // A car sliding along the line and off it: rubber down, marbles out
        let e = w.track_evolution_mut().unwrap();
        e.deposit_car_pass(f64::from(s) * 100.0, 0.0, 0.0, 20_000.0, 0.5);
        e.deposit_car_pass(f64::from(s) * 100.0, 5.0, 0.0, 30_000.0, 0.5);
    }
}

#[test]
fn a_restart_puts_the_presets_road_back() {
    for preset in ["green", "natural", "saturated"] {
        let mut w = SimWorld::on_flat_ground();
        w.init_track_evolution(LAP_M, BASE_C);
        w.set_track_surface_json(&format!(r#"{{"preset": "{preset}", "timeScale": 1}}"#)).unwrap();
        let e = w.track_evolution().unwrap();
        assert!((line_rubber(e) - BASELINE_RUBBER).abs() < 1e-12, "{preset}: the preset waits for the next restart");
        used_road(&mut w);
        let e = w.track_evolution().unwrap();
        assert!(e.off_line_marbles.iter().any(|&m| m > 0.0), "{preset}: marbles laid");
        assert!(e.asphalt().unwrap().cells[0].skin_c > BASE_C, "{preset}: the sun warmed the road");
        w.reset_track_evolution().unwrap();
        let e = w.track_evolution().unwrap();
        let want = match preset {
            "green" => SurfaceGripPreset::Green,
            "natural" => SurfaceGripPreset::Natural,
            _ => SurfaceGripPreset::Saturated,
        }
        .rubber();
        assert!(e.racing_line_rubber.iter().all(|&r| r == want), "{preset}: even at {want}");
        assert!(e.off_line_marbles.iter().all(|&m| m == 0.0) && e.lane_marbles.iter().all(|&m| m == 0.0), "{preset}: no marbles");
        assert!(e.sector_temp_delta_c.iter().all(|&t| t == 0.0));
        assert!(e.asphalt().unwrap().cells.iter().all(|c| c.skin_c == BASE_C && c.sub_c == BASE_C), "{preset}: the asphalt at its base");
    }
}

#[test]
fn the_rate_applies_at_once_and_a_new_evolution_takes_the_session() {
    let mut w = SimWorld::on_flat_ground();
    w.set_track_surface_json(r#"{"preset": "green", "timeScale": 0}"#).unwrap();
    // A new evolution starts at the session's preset and rate
    w.init_track_evolution(LAP_M, BASE_C);
    let e = w.track_evolution().unwrap();
    assert_eq!(e.time_scale, 0.0);
    assert!(e.racing_line_rubber.iter().all(|&r| r == SurfaceGripPreset::Green.rubber()));
    // Frozen: nothing laid
    let before = w.track_evolution().unwrap().clone();
    w.track_evolution_mut().unwrap().deposit_car_pass(100.0, 0.0, 0.0, 30_000.0, 0.5);
    assert_eq!(w.track_evolution().unwrap().lane_rubber, before.lane_rubber);
    // The rate changes at once, the rubber does not
    w.set_track_surface_json(r#"{"preset": "heavy", "timeScale": 8}"#).unwrap();
    let e = w.track_evolution().unwrap();
    assert_eq!(e.time_scale, 8.0);
    assert!(e.racing_line_rubber.iter().all(|&r| r == SurfaceGripPreset::Green.rubber()));
}

#[test]
fn a_time_trial_holds_full_grip() {
    let mut w = SimWorld::on_flat_ground();
    w.hold_full_grip(true);
    w.init_track_evolution(LAP_M, BASE_C);
    let e = w.track_evolution().unwrap();
    assert!(e.full_grip() && e.racing_line_rubber.iter().all(|&r| r == 1.0), "held from the start");
    used_road(&mut w);
    let e = w.track_evolution().unwrap();
    assert!(e.racing_line_rubber.iter().all(|&r| r == 1.0) && e.off_line_marbles.iter().all(|&m| m == 0.0), "held: nothing changes");
    w.set_track_surface_json(r#"{"preset": "green", "timeScale": 1}"#).unwrap();
    w.reset_track_evolution().unwrap();
    assert!(w.track_evolution().unwrap().racing_line_rubber.iter().all(|&r| r == 1.0), "a restart while held is full grip");
    // Let go: it evolves again, from full grip until the next restart
    w.hold_full_grip(false);
    assert!(!w.track_evolution().unwrap().full_grip());
    w.reset_track_evolution().unwrap();
    assert!(w.track_evolution().unwrap().racing_line_rubber.iter().all(|&r| r == SurfaceGripPreset::Green.rubber()));
}

#[test]
fn each_json_is_checked_and_a_restart_needs_a_road() {
    let mut w = SimWorld::on_flat_ground();
    assert!(w.reset_track_evolution().is_err(), "no evolution running");
    for bad in [
        r#"{"preset": "natural"}"#,
        r#"{"timeScale": 1}"#,
        r#"{"preset": "wet", "timeScale": 1}"#,
        r#"{"preset": "natural", "timeScale": -1}"#,
        r#"{"preset": "natural", "timeScale": "fast"}"#,
        r#"{"preset": "natural", "timeScale": 1, "marbles": 0}"#,
        "null",
    ] {
        assert!(w.set_track_surface_json(bad).is_err(), "{bad}");
    }
    w.init_track_evolution(LAP_M, BASE_C);
    let hash = w.state_sha256_hex();
    let _ = w.set_track_surface_json(r#"{"preset": "wet", "timeScale": 9}"#);
    assert_eq!(w.track_evolution().unwrap().time_scale, 1.0, "a refusal changes nothing");
    assert_eq!(w.state_sha256_hex(), hash);
}
