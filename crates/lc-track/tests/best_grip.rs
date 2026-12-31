//! `best_grip` is worked out on its own (a constant table), from the curves `sample_into` gives a road's grip with. These
//! hold the two together: a change to one of them alone fails here.

use lc_track::evolution::{RUBBERED_GRIP, TrackEvolution, TrackEvolutionSample, best_grip};

/// `best_grip`'s own steps.
const WET_STEPS: u32 = 128;
const RUBBER_STEPS: u32 = 200;

/// The highest grip `sample_into` gives at each wetness, over roads from bare to fully rubbered.
fn highest(wetness: &[f64], rubber_steps: u32) -> Vec<f64> {
    let mut e = TrackEvolution::new(5000.0, 30.0);
    let mut out = TrackEvolutionSample::default();
    let mut top = vec![0.0f64; wetness.len()];
    for r in 0..=rubber_steps {
        e.reset(f64::from(r) / f64::from(rubber_steps));
        for (most, &w) in top.iter_mut().zip(wetness) {
            e.sample_into(1000.0, 0.0, 0.0, w, 1.0, &mut out);
            *most = most.max(out.grip_multiplier);
        }
    }
    top
}

#[test]
fn the_best_road_at_each_step_of_wetness_is_the_top_of_the_grip_curve() {
    let wetness: Vec<f64> = (0..=WET_STEPS).map(|i| f64::from(i) / f64::from(WET_STEPS)).collect();
    for (&w, top) in wetness.iter().zip(highest(&wetness, RUBBER_STEPS)) {
        // The lanes hold their rubber as f32, the table has it as f64
        assert!((best_grip(w) - top).abs() < 1e-8, "wetness {w}: best_grip {} but the curve's top is {top}", best_grip(w));
    }
    assert!(best_grip(0.0) == RUBBERED_GRIP);
}

/// A straight line between two steps is furthest off where the best road stops being the fully rubbered one (wetness 0.32).
#[test]
fn between_two_steps_the_best_road_is_within_a_fiftieth_of_a_percent_of_the_curve() {
    let wetness: Vec<f64> = (0..WET_STEPS).flat_map(|i| [0.25, 0.5, 0.75].map(|x| (f64::from(i) + x) / f64::from(WET_STEPS))).collect();
    let far = wetness.iter().zip(highest(&wetness, 5 * RUBBER_STEPS)).map(|(&w, top)| (best_grip(w) - top).abs()).fold(0.0, f64::max);
    println!("furthest {far:.2e}");
    assert!(far < 2e-4, "{far}");
}
