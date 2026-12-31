//! A V4 AI driver run wide of its line slows until the turn back fits its grip. A lone AMG GT3 on its V4 table
//! (`lc_ai::ggv_tables_v4`) at the page's plan grip share (1.04) laps a 100 m ring, asked for a share of the table's
//! lateral grip all the way round (pace² × 1.04). Under the table (0.88, 0.92, 0.96 of it) each lap is faster than the
//! one below. Over it (pace 1.0 and 1.05, 1.04 and 1.15 of it) the plan asks past the car's steady limit, and on a
//! skidpad over-driving heats the fronts and is slower: those laps may only be [`OVER_LIMIT_SLOWER_MAX`] slower than
//! the best under it. Every lap stays within [`OFF_LINE_MAX_M`] of its line, with its throttle steady (no limit cycle).
use lc_ai::SimWorld;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};

const RADIUS_M: f64 = 100.0;
/// The page's plan grip share.
const PLAN_GRIP: f64 = 1.04;
/// Shares of the table's lateral grip it is asked for under the table, rising.
const UNDER_LIMIT: [f64; 3] = [0.88, 0.92, 0.96];
/// Paces past the table's grip (1.04 and 1.15 of it).
const OVER_LIMIT_PACES: [f64; 2] = [1.0, 1.05];
/// How much slower than the best lap under the table a lap over it may be (this test's own bound).
const OVER_LIMIT_SLOWER_MAX: f64 = 0.005;
/// The farthest from its line it may run (m, this test's own bound).
const OFF_LINE_MAX_M: f64 = 1.0;
/// Its throttle's standard deviation over the lap (this test's own bound). Over the table the guard's old 4 Hz cycle
/// (0.37 to 0.77) read 0.27 and 0.37, and 0.10-0.13 with its cap held but the tyres' grip unread; now 0.06.
const THROTTLE_SD_MAX: f64 = 0.08;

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

/// The farthest the car got from its line (m) over its second lap, that lap's time (s) and its throttle's standard
/// deviation over it.
fn lap(pace: f64) -> (f64, f64, f64) {
    let track = ring();
    let lap_m = track.length_m;
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    // Its line: the ring's centre
    let s_n: Vec<f64> = (0..track.n).flat_map(|i| [f64::from(u32::try_from(i).unwrap()) * track.ds, 0.0]).collect();
    w.load_ai_line(1, &s_n).unwrap();
    let (x, _, z) = track.world_pos(0.0, 0.0);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0.0, z, track.heading_rad(0.0), 25.0).unwrap();
    w.set_field_car(0, true).unwrap();
    w.enable_ai_driver_on_line(0, 1, &format!(r#"{{"skill": {pace}, "gripScale": {PLAN_GRIP}}}"#)).unwrap();
    w.start_race(1, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let (mut dist, mut prev_s, mut worst) = (0.0f64, 0.0f64, 0.0f64);
    let mut lap2_start = None;
    let (mut thr_n, mut thr_sum, mut thr_sq) = (0.0f64, 0.0f64, 0.0f64);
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
            let thr = v.last_inputs.throttle;
            (thr_n, thr_sum, thr_sq) = (thr_n + 1.0, thr_sum + thr, thr_sq + thr * thr);
        }
        if dist >= 2.0 * lap_m {
            let mean = thr_sum / thr_n;
            let sd = (thr_sq / thr_n - mean * mean).max(0.0).sqrt();
            return (worst, f64::from(step - lap2_start.unwrap()) * 0.002, sd);
        }
    }
    panic!("pace {pace}: no second lap in 80 s ({dist:.0} m)");
}

#[test]
fn a_v4_driver_wide_of_its_line_slows_until_the_turn_back_fits() {
    let checked = |pace: f64, share: f64| {
        let (worst, t, sd) = lap(pace);
        println!("pace {pace:.4} ({share:.3} of the table): lap {t:.3} s, at most {worst:.2} m off its line, throttle sd {sd:.3}");
        assert!(worst < OFF_LINE_MAX_M, "pace {pace:.4}: {worst:.2} m off its line");
        assert!(sd < THROTTLE_SD_MAX, "pace {pace:.4}: throttle sd {sd:.3}");
        t
    };
    // Under the table: pace = √(share / plan grip)
    let under: Vec<f64> = UNDER_LIMIT.iter().map(|&f| checked((f / PLAN_GRIP).sqrt(), f)).collect();
    for i in 1..under.len() {
        assert!(under[i] < under[i - 1], "{} of the table laps faster than {}: {under:?}", UNDER_LIMIT[i], UNDER_LIMIT[i - 1]);
    }
    let best = under.iter().copied().fold(f64::INFINITY, f64::min);
    for pace in OVER_LIMIT_PACES {
        let t = checked(pace, pace * pace * PLAN_GRIP);
        assert!(t <= best * (1.0 + OVER_LIMIT_SLOWER_MAX), "pace {pace}: lap {t:.3} s against {best:.3} s under the table");
    }
}

/// The two single-seaters whose rears let go first are planned on 0.93 of the grip share asked for, on V4 only; every
/// other car on all of it. A car is known by its id, so the AMG's config stands in for each.
#[test]
fn a_car_that_slides_at_its_limit_is_planned_under_it_on_v4_only() {
    for (id, model, share) in [
        ("mclaren-mp4-13", PhysicsModel::V4, 0.93),
        ("fr35-2014", PhysicsModel::V4, 0.93),
        ("f1-2007", PhysicsModel::V4, 1.0),
        ("amg-gt3", PhysicsModel::V4, 1.0),
        ("mclaren-mp4-13", PhysicsModel::V3, 1.0),
    ] {
        let track = ring();
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.load_ai_track(track.clone());
        let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
        w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
        let (x, _, z) = track.world_pos(0.0, 0.0);
        w.spawn_car(0, 70, x, 0.0, z, track.heading_rad(0.0), 25.0).unwrap();
        w.set_field_car(0, true).unwrap();
        w.enable_ai_driver_on_line(0, 0, r#"{"gripScale": 0.95}"#).unwrap();
        assert_eq!(w.ai_plan_limits(0).unwrap().0, 0.95 * share, "{id} on {model:?}");
    }
}
