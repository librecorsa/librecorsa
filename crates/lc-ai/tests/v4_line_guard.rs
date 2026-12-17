//! A V4 AI driver run wide of its line slows until the turn back fits its grip. A lone AMG GT3 on its V4 table
//! (`lc_ai::ggv_tables_v4`) at the page's plan grip share (1.04) laps a 100 m ring at pace 0.97, 1.0 and 1.05, the page's
//! range. At 1.05 the plan asks it for 1.05² × 1.04 ≈ 1.15 of the grip it has, all the way round. It must stay within
//! 2 m of its line (this test's own bound) and on the road (7 m either side), and keep a lap time that falls with the
//! pace up to 1.0.

use lc_ai::SimWorld;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

const RADIUS_M: f64 = 100.0;

fn ring() -> AiTrack {
    let n = 800;
    let lap = 2.0 * core::f64::consts::PI * RADIUS_M;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let a = 2.0 * core::f64::consts::PI * f64::from(i) / f64::from(n);
            CenterlineSample { x: RADIUS_M * det64::cos(a), y: 0.0, z: RADIUS_M * det64::sin(a), width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap).unwrap()
}

/// The farthest the car got from its line (m) over its second lap, and that lap's time (s).
fn lap(pace: f64) -> (f64, f64) {
    let track = ring();
    let lap_m = track.length_m;
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    // Its line: the ring's centre
    let s_n: Vec<f64> = (0..track.n).flat_map(|i| [f64::from(u32::try_from(i).unwrap()) * track.ds, 0.0]).collect();
    w.load_ai_line(1, &s_n).unwrap();
    let (x, _, z) = track.world_pos(0.0, 0.0);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0.0, z, track.heading_rad(0.0), 25.0).unwrap();
    w.enable_ai_driver_on_line(0, 1, &format!(r#"{{"skill": {pace}, "gripScale": 1.04}}"#)).unwrap();
    w.start_race(1, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let (mut dist, mut prev_s, mut worst) = (0.0f64, 0.0f64, 0.0f64);
    let mut lap2_start = None;
    for step in 0..40_000u32 {
        w.step_sab_image(&mut sab, 1).unwrap();
        let v = &w.cars()[0].vehicle;
        let p = track.project(v.position.x, v.position.z, Some(prev_s));
        let mut ds = p.s - prev_s;
        if ds < -0.5 * lap_m {
            ds += lap_m;
        }
        dist += ds;
        prev_s = p.s;
        if dist >= lap_m && lap2_start.is_none() {
            lap2_start = Some(step);
        }
        if lap2_start.is_some() {
            worst = worst.max(p.lateral_m.abs());
        }
        if dist >= 2.0 * lap_m {
            return (worst, f64::from(step - lap2_start.unwrap()) * 0.002);
        }
    }
    panic!("pace {pace}: no second lap in 80 s ({dist:.0} m)");
}

#[test]
fn a_v4_driver_wide_of_its_line_slows_until_the_turn_back_fits() {
    let mut times = Vec::new();
    for pace in [0.97, 1.0, 1.05] {
        let (worst, t) = lap(pace);
        println!("pace {pace}: lap {t:.2} s, at most {worst:.2} m off its line");
        assert!(worst < 2.0, "pace {pace}: {worst:.2} m off its line");
        times.push(t);
    }
    assert!(times[1] < times[0], "pace 1.0 laps faster than 0.97: {times:?}");
}
