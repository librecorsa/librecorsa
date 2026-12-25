//! The sky over a V4 road (`SimWorld::set_sky`): the sun heats the asphalt's skin, an overcast sky at the road's own
//! temperature leaves it as it was, and each value is checked. Also the road's settled skin under the page's golden
//! hour (210 W/m², the sun 14° up), against published pavement data.

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::vehicle::VehicleInputs;
use lc_track::asphalt_thermal::{AsphaltEnv, AsphaltParams, AsphaltThermalGrid};

const BASE_C: f64 = 27.0;

fn road(sky: Option<(f64, f64, f64, f64)>, seconds: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.init_track_evolution(4000.0, BASE_C);
    if let Some((solar, cloud, humidity, air)) = sky {
        w.set_sky(solar, cloud, humidity, air).unwrap();
    }
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..(seconds / 0.002) as usize {
        w.step_500hz(&inputs);
    }
    w
}

fn mean_skin(w: &SimWorld) -> f64 {
    let a = w.track_evolution().unwrap().asphalt().unwrap();
    a.mean_skin(0..a.cells.len())
}

#[test]
fn the_sun_heats_the_road_and_an_overcast_sky_leaves_it() {
    let none = road(None, 60.0);
    // An overcast, sunless sky at the road's own temperature and the default humidity is the sky before any was set
    let grey = road(Some((0.0, 1.0, 0.6, BASE_C)), 60.0);
    assert_eq!(none.state_sha256_hex(), grey.state_sha256_hex());
    let sun = road(Some((900.0, 0.0, 0.4, BASE_C)), 60.0);
    let night = road(Some((0.0, 0.0, 0.2, BASE_C)), 60.0);
    let (n, s, c) = (mean_skin(&none), mean_skin(&sun), mean_skin(&night));
    println!("skin after a minute: no sky {n:.3}, noon sun {s:.3}, clear night {c:.3} °C");
    assert!(s > n + 2.0, "the sun heats the skin: {s} against {n}");
    assert!(c < n - 0.2, "a clear, dry night sky cools it: {c} against {n}");
}

#[test]
fn each_value_is_checked() {
    let mut w = SimWorld::on_flat_ground();
    w.set_sky(500.0, 0.5, 0.5, 20.0).unwrap();
    for (solar, cloud, humidity, air) in [
        (-1.0, 0.5, 0.5, 20.0),
        (2000.0, 0.5, 0.5, 20.0),
        (f64::NAN, 0.5, 0.5, 20.0),
        (500.0, 1.5, 0.5, 20.0),
        (500.0, 0.5, -0.1, 20.0),
        (500.0, 0.5, 0.5, 90.0),
        (500.0, 0.5, 0.5, f64::INFINITY),
    ] {
        assert!(w.set_sky(solar, cloud, humidity, air).is_err(), "{solar} {cloud} {humidity} {air}");
    }
}

/// The skin V4's asphalt settles at under a steady sky (three days of 60 s steps), its deep ground at `deep_c`.
fn settled(solar: f64, cloud: f64, humidity: f64, air: f64, wind: f64, deep_c: f64) -> f64 {
    let mut g = AsphaltThermalGrid::<1>::new(AsphaltParams::default(), air);
    let env = AsphaltEnv { air_temp_c: air, solar_w_m2: solar, cloud_cover: cloud, wind_ms: wind, relative_humidity: humidity, water_mm: 0.0, deep_temp_c: deep_c };
    for _ in 0..(72 * 60) {
        g.step(60.0, 100.0, &env);
    }
    g.cells[0].skin_c
}

#[test]
fn the_golden_hour_road() {
    // The page's default golden hour: 210 W/m² on level ground, a clear sky, the air at 27 °C, where the page's road
    // holds 41 °C. In steady state that sun alone keeps the skin only some 6-10 K over the air; the page's 41 °C is the
    // day's stored heat, which V4 has when the deep ground (the evolution's base) is the road's warmth
    for (wind, deep) in [(0.0, 27.0), (2.0, 27.0), (0.0, 41.0), (2.0, 41.0)] {
        let t = settled(210.0, 0.0, 0.5, 27.0, wind, deep);
        println!("210 W/m², clear, air 27 °C, wind {wind} m/s, deep ground {deep} °C: skin settles at {t:.1} °C ({:+.1} K over the air)", t - 27.0);
    }
    let noon = settled(900.0, 0.0, 0.5, 27.0, 2.0, 27.0);
    println!("900 W/m², clear, air 27 °C, wind 2 m/s: skin settles at {noon:.1} °C ({:+.1} K over the air)", noon - 27.0);
    // A road seeded at the page's 41 °C (the day's heat in skin and subsurface) under the golden hour: the subsurface
    // holds it through a session, drifting down slowly
    for wind in [0.0, 2.0] {
        let mut g = AsphaltThermalGrid::<1>::new(AsphaltParams::default(), 41.0);
        let env = AsphaltEnv { air_temp_c: 27.0, solar_w_m2: 210.0, cloud_cover: 0.0, wind_ms: wind, relative_humidity: 0.5, water_mm: 0.0, deep_temp_c: 41.0 };
        let mut at = Vec::new();
        for minute in 1..=120 {
            g.step(60.0, 100.0, &env);
            if minute % 30 == 0 {
                at.push(format!("{minute} min {:.1} °C", g.cells[0].skin_c));
            }
        }
        println!("seeded at 41 °C, 210 W/m², air 27 °C, wind {wind} m/s: {}", at.join(", "));
        assert!(g.cells[0].skin_c > 33.0 && g.cells[0].skin_c < 41.0);
    }
    // More sun, more heat; a warmer ground under the skin, a warmer skin; wind cools it
    assert!(noon > settled(210.0, 0.0, 0.5, 27.0, 2.0, 27.0) + 15.0);
    assert!(settled(210.0, 0.0, 0.5, 27.0, 2.0, 41.0) > settled(210.0, 0.0, 0.5, 27.0, 2.0, 27.0));
    assert!(settled(210.0, 0.0, 0.5, 27.0, 0.0, 27.0) > settled(210.0, 0.0, 0.5, 27.0, 2.0, 27.0));
    // Under the golden hour's sun alone, the skin stays under the page's 41 °C
    assert!(settled(210.0, 0.0, 0.5, 27.0, 0.0, 27.0) < 41.0);
}
