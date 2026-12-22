//! V4's AI drivers plan on the water under their cars (`lc_ai::wet_plan`): on the tyres for the water a lone AMG GT3 laps
//! a 1.3 km stadium on the road, slower than on a dry one and at the pace its tyres' grip on the water gives; the field's
//! caps read the same limits; cars alike share one plan; and on a dry road the driver has the plan it was given, the same
//! one, not a copy.
use std::sync::Arc;

use lc_ai::SimWorld;
use lc_ai::ggv_tables_v4::ggv_table_v4;
use lc_ai::planner::DrivePlan;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::wet_plan::WetShare;
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

const STRAIGHT_M: f64 = 400.0;
const RADIUS_M: f64 = 80.0;
const WIDTH_M: f64 = 12.0;
/// The farthest its centre may be from its line, the middle of the road (m): its outer wheels on the road's edge.
const ON_ROAD_M: f64 = 0.5 * WIDTH_M - 1.0;

/// Two straights and two half circles, flat.
fn stadium() -> AiTrack {
    let half = core::f64::consts::PI * RADIUS_M;
    let len = 2.0 * (STRAIGHT_M + half);
    let n = 1300;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let s = len * f64::from(i) / f64::from(n);
            let (x, z) = if s < STRAIGHT_M {
                (0.0, s)
            } else if s < STRAIGHT_M + half {
                let a = (s - STRAIGHT_M) / RADIUS_M;
                (RADIUS_M - RADIUS_M * det64::cos(a), STRAIGHT_M + RADIUS_M * det64::sin(a))
            } else if s < 2.0 * STRAIGHT_M + half {
                (2.0 * RADIUS_M, STRAIGHT_M - (s - STRAIGHT_M - half))
            } else {
                let a = (s - 2.0 * STRAIGHT_M - half) / RADIUS_M;
                (RADIUS_M + RADIUS_M * det64::cos(a), -RADIUS_M * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: WIDTH_M, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, len).unwrap()
}

/// `cars` AMG GT3s on `compound` (none: the slicks it starts on) and `water_mm` of water, 60 m apart, each with a driver.
fn grid(cars: usize, water_mm: f64, compound: Option<&str>) -> (SimWorld, AiTrack) {
    let track = stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    w.set_water_mm(water_mm);
    for i in 0..cars {
        if let Some(c) = compound {
            w.set_tyres_json(i, &format!(r#"{{"compound": "{c}"}}"#)).unwrap();
        }
        #[allow(clippy::cast_precision_loss)]
        let s = 20.0 + 60.0 * i as f64;
        let (x, y, z) = track.world_pos(s, 0.0);
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(s), 20.0).unwrap();
        w.enable_ai_driver_on_line(i, 0, r#"{"skill": 1.0}"#).unwrap();
    }
    w.start_race(1, 1);
    (w, track)
}

fn plan_of(w: &SimWorld, car: usize) -> &Arc<DrivePlan> {
    &w.cars()[car].driver.as_ref().unwrap().plan
}

/// The first car's flying lap (s) and the farthest it is from the middle of the road (m) from the start on.
fn lap(water_mm: f64, compound: Option<&str>) -> (f64, f64) {
    let (mut w, _) = grid(1, water_mm, compound);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut worst = 0.0f64;
    for _ in 0..120_000 {
        w.step_sab_image(&mut sab, 1).unwrap();
        let c = &w.cars()[0];
        worst = worst.max(c.road.lateral_m.abs());
        if c.lap.laps >= 2 {
            return (c.lap.last_s, worst);
        }
    }
    panic!("{water_mm} mm on {compound:?}: no flying lap in 240 s");
}

#[test]
fn a_wet_road_is_lapped_on_the_road_at_the_pace_its_tyres_have_on_it() {
    let (dry, off) = lap(0.0, None);
    println!("dry: {dry:.2} s, {off:.2} m from the middle");
    let mut last = dry;
    for (mm, tyre) in [(0.3, "intermediate"), (0.5, "intermediate"), (1.0, "intermediate"), (2.4, "wet")] {
        let (t, off) = lap(mm, Some(tyre));
        println!("{mm} mm on the {tyre}: {t:.2} s, {off:.2} m from the middle");
        assert!(off < ON_ROAD_M, "{mm} mm on the {tyre}: {off:.2} m from the middle of the road");
        // More water, a slower lap; none a crawl (the grip it has left at 2.4 mm is about half, its speeds' root 0.7)
        assert!(t > last && t < 1.6 * dry, "{mm} mm on the {tyre}: {t:.2} s after {last:.2} s, {dry:.2} s dry");
        last = t;
    }
}

#[test]
fn on_a_dry_road_the_driver_keeps_the_plan_it_was_given() {
    let (mut w, _) = grid(1, 0.0, None);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let given = Arc::clone(plan_of(&w, 0));
    for _ in 0..2500 {
        w.step_sab_image(&mut sab, 1).unwrap();
    }
    assert!(Arc::ptr_eq(plan_of(&w, 0), &given) && given.limits.wet.is_none());
    // Rain: another plan, on the same line, slower wherever it turns; and dry again, the plan it was given itself
    w.set_water_mm(0.2);
    for _ in 0..5000 {
        w.step_sab_image(&mut sab, 1).unwrap();
    }
    let wet = Arc::clone(plan_of(&w, 0));
    assert!(wet.limits.wet.is_some() && wet.n == given.n && wet.kappa == given.kappa);
    assert!(wet.v.iter().zip(&given.v).all(|(a, b)| a <= b) && wet.v.iter().zip(&given.v).any(|(a, b)| *a < 0.95 * b));
    // Put back on the road, it drives the same wet plan, not one made on it
    let c = &w.cars()[0].vehicle;
    let (x, y, z) = (c.position.x, c.position.y, c.position.z);
    w.place_car(0, x, y, z, 0.0, 10.0).unwrap();
    assert!(Arc::ptr_eq(plan_of(&w, 0), &wet));
    w.set_water_mm(0.0);
    for _ in 0..60_000 {
        w.step_sab_image(&mut sab, 1).unwrap();
    }
    assert!(Arc::ptr_eq(plan_of(&w, 0), &given), "still on {:?} after two dry minutes", plan_of(&w, 0).limits.wet);
}

#[test]
fn cars_alike_share_one_wet_plan_and_the_page_reads_it() {
    let (w, _) = grid(3, 0.5, Some("intermediate"));
    assert!(plan_of(&w, 0).limits.wet.is_some());
    assert!(Arc::ptr_eq(plan_of(&w, 0), plan_of(&w, 1)) && Arc::ptr_eq(plan_of(&w, 1), plan_of(&w, 2)));
    let (dry, _) = grid(1, 0.0, None);
    let ((g, wet_rows), (h, dry_rows)) = (w.ai_plan_limits(0).unwrap(), dry.ai_plan_limits(0).unwrap());
    assert_eq!(g, h);
    for (a, b) in wet_rows.iter().zip(&dry_rows) {
        assert!(a[0] == b[0] && a[1] < 0.9 * b[1] && a[2] < 0.9 * b[2] && a[3] <= b[3].max(0.0), "{a:?} {b:?}");
    }
}

#[test]
fn the_right_tyre_keeps_the_most_of_its_grip() {
    let table = ggv_table_v4("amg-gt3").unwrap();
    let share = |mm: f64, tyre: Option<&str>| {
        let (w, _) = grid(1, mm, tyre);
        WetShare::of(&w.cars()[0].vehicle, table, mm, 0.0)
    };
    // Standing water: a slick planes, a wet clears it; both lose more the faster they go
    let (slick, wet) = (share(2.4, None), share(2.4, Some("wet")));
    for v in [20.0, 40.0, 60.0] {
        assert!(wet.lateral(v) > 1.5 * slick.lateral(v) && wet.braking(v) > 1.5 * slick.braking(v), "{v}: {wet:?} {slick:?}");
    }
    assert!(wet.lateral(80.0) < 0.7 * wet.lateral(20.0));
    // A damp road is a slick's, a wet one the intermediate's
    assert!(share(0.05, None).lateral(40.0) > share(0.05, Some("intermediate")).lateral(40.0));
    assert!(share(0.5, None).lateral(40.0) < share(0.5, Some("intermediate")).lateral(40.0));
    // What the car itself has left on 2.4 mm on wets, measured as its dry table is (steady cornering, whole stops; share
    // of the dry table at 15, 35, 55 m/s): 0.58, 0.58, 0.50 and 0.51, 0.52, 0.54
    for (v, lat, brake) in [(15.0, 0.58, 0.51), (35.0, 0.58, 0.52), (55.0, 0.50, 0.54)] {
        assert!((wet.lateral(v) - lat).abs() < 0.07 && (wet.braking(v) - brake).abs() < 0.07, "{v}: {:.2} {:.2}", wet.lateral(v), wet.braking(v));
    }
}

#[test]
fn a_measured_lap_on_water_is_driven_on_the_tyre_it_names() {
    let (w, _) = grid(1, 0.0, None);
    let lap = |json: &str| -> f64 {
        let r = w.measure_lap(VEHICLE_CODE_AMG_GT3, 0, json).unwrap();
        lc_sim::serde_json::from_str::<lc_sim::serde_json::Value>(&r).unwrap()["lapS"].as_f64().unwrap()
    };
    let (dry, wet) = (lap(r#"{"fuelKg": 60}"#), lap(r#"{"fuelKg": 60, "waterMm": 2.4, "compound": "wet"}"#));
    println!("measured: {dry:.2} s dry, {wet:.2} s on wets");
    assert!(wet > 1.1 * dry && wet < 1.6 * dry, "{wet} {dry}");
    assert!(w.measure_lap(VEHICLE_CODE_AMG_GT3, 0, r#"{"fuelKg": 60, "compound": "none"}"#).is_err());
}
