//! V4's AI drivers plan on the water under their cars (`lc_ai::wet_plan`): on the tyres for the water a lone AMG GT3 laps
//! a 1.3 km stadium on the road, slower than on a dry one and at the pace its tyres' grip on the water gives; the field's
//! caps read the same limits; cars alike share one plan; and on a dry road the driver has the plan it was given, the same
//! one, not a copy. As it rains the plans are made a little a step: to the same step and bit on any number of threads and
//! after a flashback, and what else happens meanwhile leaves nobody on a plan that is not whole.
use std::sync::Arc;

use lc_ai::SimWorld;
use lc_ai::ggv_tables_v4::ggv_table_v4;
use lc_ai::planner::DrivePlan;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::wet_plan::WetShare;
use lc_ai::world::SnapshotRing;
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};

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
        w.set_field_car(i, true).unwrap();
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

/// Turning in on rain tyres it asks for no more than its rears can follow: before it did, an AMG GT3 here was 15° sideways
/// into the second bend, and at Istanbul it spun every lap.
#[test]
fn on_rain_tyres_its_rears_follow_it_into_a_bend() {
    let (mut w, _) = grid(1, 0.5, Some("wet"));
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let (mut most, mut at) = (0.0f64, 0.0);
    while w.cars()[0].lap.laps < 2 {
        w.step_sab_image(&mut sab, 1).unwrap();
        let c = &w.cars()[0];
        let v = &c.vehicle;
        let slide = det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez)).abs().to_degrees();
        if slide > most {
            (most, at) = (slide, c.road.s_m);
        }
        assert!(slide < 8.0, "{slide:.1}° sideways at {:.0} m, {:.0} km/h", c.road.s_m, 3.6 * v.speed_ms());
    }
    println!("0.5 mm on the wet: {most:.1}° at most, at {at:.0} m; lap {:.2} s", w.cars()[0].lap.last_s);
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

/// Cars raced on road tyres have a tread on their dry tyres: on a dry road that is no rain tyre, and the driver keeps the
/// plan it was given; in the rain it plans on that tread; and dry again, it is back on the plan it was given.
///
/// The fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`); without it the test
/// skips, unless `LC_SIM_REQUIRE_FLEET` is set, which fails it instead.
#[test]
fn a_road_tyres_tread_is_no_rain_tyre() {
    const CODE: u32 = 90;
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return;
    }
    for id in ["liana", "vw-scirocco-gtx"] {
        let json = std::fs::read_to_string(dir.join(format!("{id}.json"))).unwrap_or_else(|e| panic!("{id}: {e}"));
        let track = stadium();
        let mut w = SimWorld::on_flat_ground();
        w.load_ai_track(track.clone());
        w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
        let (x, y, z) = track.world_pos(20.0, 0.0);
        w.spawn_car(0, CODE, x, y, z, track.heading_rad(20.0), 20.0).unwrap();
        w.set_field_car(0, true).unwrap();
        w.enable_ai_driver_on_line(0, 0, r#"{"skill": 1.0}"#).unwrap();
        w.start_race(1, 1);
        let tread = w.cars()[0].vehicle.tyre(0).data.wet_traits.as_ref().and_then(|t| t.tread_depth_mm);
        assert!(tread > Some(0.0), "{id}: a tread of {tread:?} mm");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let given = Arc::clone(plan_of(&w, 0));
        for _ in 0..2500 {
            w.step_sab_image(&mut sab, 1).unwrap();
        }
        assert!(Arc::ptr_eq(plan_of(&w, 0), &given) && given.limits.wet.is_none(), "{id}: on {:?} on a dry road", plan_of(&w, 0).limits.wet);
        w.set_water_mm(0.3);
        for _ in 0..5000 {
            w.step_sab_image(&mut sab, 1).unwrap();
        }
        let wet = Arc::clone(plan_of(&w, 0));
        assert!(wet.limits.wet.is_some() && wet.v.iter().zip(&given.v).all(|(a, b)| a <= b), "{id} in the rain");
        assert!(wet.v.iter().zip(&given.v).any(|(a, b)| *a < 0.95 * b), "{id} doesn't slow for the rain");
        w.set_water_mm(0.0);
        for _ in 0..60_000 {
            w.step_sab_image(&mut sab, 1).unwrap();
        }
        assert!(Arc::ptr_eq(plan_of(&w, 0), &given), "{id}: still on {:?} after two dry minutes", plan_of(&w, 0).limits.wet);
    }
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

/// Three AMG GT3s and three LC26s in turn, 40 m apart on a dry road at speed.
fn two_classes() -> (SimWorld, AiTrack) {
    let track = stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    #[allow(clippy::cast_precision_loss)]
    let wide: Vec<f64> = (0..10).flat_map(|k| [k as f64 * 130.0, 1.5]).collect();
    w.load_ai_line(1, &wide).unwrap();
    for i in 0..6 {
        #[allow(clippy::cast_precision_loss)]
        let (x, y, z) = track.world_pos(20.0 + 40.0 * i as f64, 0.0);
        let code = if i % 2 == 0 { VEHICLE_CODE_AMG_GT3 } else { VEHICLE_CODE_LC26 };
        w.spawn_car(i, code, x, y, z, track.heading_rad(20.0), 30.0).unwrap();
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 0, r#"{"skill": 0.95}"#).unwrap();
    }
    w.start_race(1, 1);
    (w, track)
}

/// Steps `w` on from `from` to `to` as it rains harder and harder, 0.5 mm in 40 s: every plan driven is whole.
fn rain(w: &mut SimWorld, track: &AiTrack, from: u32, to: u32) {
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    for step in from..to {
        w.set_water_mm(f64::from(step) * 0.002 * 0.5 / 40.0);
        w.step_sab_image(&mut sab, 1).unwrap();
        if step % 1000 == 0 {
            for c in w.cars() {
                let plan = &c.driver.as_ref().unwrap().plan;
                assert_eq!(**plan, DrivePlan::new(track, &plan.n, plan.limits), "step {step}, car {}", c.car_index);
            }
        }
    }
}

#[test]
fn rain_is_planned_for_at_the_same_step_on_any_threads_and_after_a_flashback() {
    let race = |threads: usize| {
        rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
            let (mut w, track) = two_classes();
            // Into the middle of a plan, which a flashback comes back to
            let mut at = 5000;
            rain(&mut w, &track, 0, at);
            while !w.makes_wet_plan() {
                rain(&mut w, &track, at, at + 1);
                at += 1;
            }
            rain(&mut w, &track, at, at + 40);
            assert!(w.makes_wet_plan(), "a plan of {} points was made in 40 steps", track.n);
            let mut ring = SnapshotRing::new(1);
            ring.save(0, &w).unwrap();
            rain(&mut w, &track, at + 40, 20_000);
            let (first, plans) = (w.state_sha256_hex(), (0..6).map(|i| Arc::clone(plan_of(&w, i))).collect::<Vec<_>>());
            ring.restore(0, &mut w).unwrap();
            assert!(w.makes_wet_plan());
            rain(&mut w, &track, at + 40, 20_000);
            assert_eq!(w.state_sha256_hex(), first, "another race after a flashback");
            assert!((0..6).all(|i| **plan_of(&w, i) == *plans[i] && plans[i].limits.wet.is_some()));
            first
        })
    };
    assert_eq!(race(1), race(8));
}

#[test]
fn what_happens_while_a_plan_is_made_leaves_every_driver_a_whole_one() {
    let (mut w, track) = two_classes();
    let mut at = 0;
    while !w.makes_wet_plan() {
        rain(&mut w, &track, at, at + 1);
        at += 1;
    }
    // Everyone is on a dry plan still. The car that asked retires, another gets a new driver on another line, a third is
    // put back on the road, and it rains on
    w.retire_car(0).unwrap();
    w.enable_ai_driver_on_line(1, 1, r#"{"skill": 0.95}"#).unwrap();
    let (x, y, z) = track.world_pos(300.0, 0.0);
    w.place_car(2, x, y, z, track.heading_rad(300.0), 20.0).unwrap();
    rain(&mut w, &track, at, 20_000);
    let wet = |i: usize| plan_of(&w, i).limits.wet.is_some();
    assert!((1..6).all(wet), "not on a wet plan after 40 s of rain: {:?}", (1..6).map(wet).collect::<Vec<_>>());
    // Those alike share theirs; the one on the other line has its own
    assert!(Arc::ptr_eq(plan_of(&w, 2), plan_of(&w, 4)) && Arc::ptr_eq(plan_of(&w, 3), plan_of(&w, 5)));
    assert!(plan_of(&w, 1).n != plan_of(&w, 3).n && plan_of(&w, 0).limits.wet.is_none());
}
