//! V4's tyres drive on the road's rubber and marbles as each finds them (`TrackEvolution::sample_wheels_into`): a wheel
//! in the marbles has less grip than one on the line and picks them up, a wheel in the water less than one out of it, and
//! the line the rubber lies along is the car's own, its driver's or, for a car a player drives, the one it was given.
//! A dry line with all its rubber down leaves a tyre the whole of its grip and a wet one with half of it, any other road
//! less, and an even road (a time trial's, a solo drive's) the whole of it everywhere.
use lc_ai::SimWorld;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::SnapshotRing;
use lc_math::det64;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;
use lc_track::evolution::{RUBBERED_GRIP, TRACK_EVOLUTION_LANES, TRACK_EVOLUTION_SECTORS};

/// The right-hand wheels among LF, RF, LR, RR.
const RIGHT: [usize; 2] = [1, 3];
const LEFT: [usize; 2] = [0, 2];

/// What a road at its natural rubber leaves a tyre of its grip, on its line and with no marbles.
const NATURAL: f64 = 1.0 / RUBBERED_GRIP;

/// A flat circle 14 m wide, turning left.
fn circle(radius_m: f64) -> AiTrack {
    let n = 800;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let a = 2.0 * core::f64::consts::PI * f64::from(i) / f64::from(n);
            CenterlineSample { x: radius_m - radius_m * det64::cos(a), y: 0.0, z: radius_m * det64::sin(a), width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, 2.0 * core::f64::consts::PI * radius_m).unwrap()
}

/// An AMG GT3 `lateral_m` right of the middle of the road, marbles in the outermost lane to the right of its line all the
/// way round, driven straight on for `steps`.
fn beside_marbles(w: &mut SimWorld, lateral_m: f64, steps: u32) {
    let track = w.ai_track().unwrap().clone();
    let e = w.track_evolution_mut().unwrap();
    e.time_scale = 0.0;
    for s in 0..TRACK_EVOLUTION_SECTORS {
        e.lane_marbles[(s + 1) * TRACK_EVOLUTION_LANES - 1] = 1.0;
    }
    let (x, y, z) = track.world_pos(100.0, lateral_m);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(100.0), 40.0).unwrap();
    let inputs = [VehicleInputs { throttle: 0.2, ..VehicleInputs::default() }; lc_ai::MAX_GRID_CARS];
    for _ in 0..steps {
        w.step_500hz(&inputs);
    }
}

fn world(radius_m: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(circle(radius_m));
    w
}

#[test]
fn two_wheels_in_the_marbles_have_less_grip_than_two_on_the_line() {
    let mut w = world(2000.0);
    beside_marbles(&mut w, 4.0, 100);
    let v = &w.cars()[0].vehicle;
    let (r, l) = (RIGHT.map(|i| v.wheel_evo_grip[i] / NATURAL), LEFT.map(|i| v.wheel_evo_grip[i] / NATURAL));
    println!("4 m right of the line, against on it: left wheels {l:.3?}, right {r:.3?}, marbles {:.2?}, dirt {:.3?}", v.wheel_marble_level, v.wheels.each_ref().map(|w| w.dirty_level));
    // Marbles 1.0 five metres out, none 2.5 m out: the right-hand wheels are in most of them, the left-hand in some
    assert!(r.iter().all(|&g| g < 0.95) && l.iter().all(|&g| g > 0.955 && g < 0.99), "left {l:?}, right {r:?}");
    assert!(RIGHT.iter().zip(LEFT).all(|(&i, j)| v.wheels[i].dirty_level > 1.5 * v.wheels[j].dirty_level && v.wheels[i].dirty_level > 0.0), "the tyres pick them up");
}

#[test]
fn a_line_with_all_its_rubber_down_leaves_a_tyre_the_whole_of_its_grip() {
    // The cars' grip is fitted on such a line: less rubber leaves less, and no road more
    let grip = |rubber: Option<f32>| {
        let mut w = world(2000.0);
        if let Some(r) = rubber {
            w.track_evolution_mut().unwrap().lane_rubber.fill(r);
        }
        beside_marbles(&mut w, 0.0, 100);
        let v = &w.cars()[0].vehicle;
        assert_eq!(v.wheel_marble_level, [0.0; 4]);
        v.wheel_evo_grip
    };
    let (natural, green, full) = (grip(None), grip(Some(0.08)), grip(Some(1.0)));
    println!("natural rubber {natural:.4?}, green {green:.4?}, all of it down {full:.4?}");
    assert!(full.iter().all(|&g| g <= 1.0 && g > 1.0 - 1e-9), "{full:?}");
    assert!(natural.iter().all(|g| (g - NATURAL).abs() < 1e-6) && (0.975..0.98).contains(&NATURAL), "{natural:?}");
    assert!(green.iter().all(|g| (0.94..0.945).contains(g)), "{green:?}");
}

#[test]
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
fn the_whole_of_a_wet_tyres_grip_is_on_the_road_that_is_best_in_the_wet() {
    let grip = |water_mm: f64, rubber: f32| {
        let mut w = world(2000.0);
        w.track_evolution_mut().unwrap().lane_rubber.fill(rubber);
        w.set_water_mm(water_mm);
        beside_marbles(&mut w, 0.0, 100);
        w.cars()[0].vehicle.wheel_evo_grip.iter().sum::<f64>() / 4.0
    };
    for (water_mm, best) in [(0.0, 1.0), (0.3, 0.5), (1.0, 0.5), (3.0, 0.5)] {
        let at: Vec<f64> = (0..=20).map(|i| grip(water_mm, i as f32 / 20.0)).collect();
        let most = at.iter().copied().fold(0.0, f64::max);
        println!("{water_mm} mm: green {:.4}, half {:.4}, natural {:.4}, full {:.4}, most {most:.4}", at[2], at[10], at[13], at[20]);
        assert!(at[(best * 20.0) as usize] == most && most <= 1.0 && most > 0.9995, "{water_mm} mm: {at:.4?}");
    }
    assert!(grip(1.0, 0.65) > 0.985 && grip(1.0, 1.0) < 0.93, "rubber is slippery under water");
}

#[test]
fn an_even_road_leaves_a_tyre_the_whole_of_its_grip_everywhere_on_it() {
    // A time trial's and a solo drive's, the second green and wet with marbles on it: on the line, on the rubber's edge and
    // out among the marbles. The same road not given as even leaves less
    let lane = |lateral_m: f64, held: bool, even: bool| {
        let mut w = world(2000.0);
        w.set_track_surface_json(&format!(r#"{{"preset": "green", "timeScale": 1, "even": {even}}}"#)).unwrap();
        w.reset_track_evolution().unwrap();
        w.hold_full_grip(held);
        if !held {
            w.track_evolution_mut().unwrap().lane_marbles.fill(0.5);
            w.set_water_mm(1.0);
        }
        let track = w.ai_track().unwrap().clone();
        let (x, y, z) = track.world_pos(100.0, lateral_m);
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(100.0), 40.0).unwrap();
        let mut least = [1.0_f64; 4];
        for _ in 0..200 {
            w.step_500hz(&[VehicleInputs { throttle: 0.5, ..VehicleInputs::default() }; lc_ai::MAX_GRID_CARS]);
            let v = &w.cars()[0].vehicle;
            assert_eq!(v.wheel_marble_level == [0.0; 4], held || even, "{:?}", v.wheel_marble_level);
            for (l, g) in least.iter_mut().zip(v.wheel_evo_grip) {
                assert!(g <= 1.0);
                *l = l.min(g);
            }
        }
        least
    };
    for lateral_m in [0.0, 2.5, -4.0, 5.5] {
        for (held, even) in [(true, false), (true, true), (false, true)] {
            assert_eq!(lane(lateral_m, held, even), [1.0; 4], "{lateral_m} m from the line, held {held}, even {even}");
        }
        assert!(lane(lateral_m, false, false).iter().all(|&g| g < 0.96), "{lateral_m} m from the line");
    }
}

#[test]
fn an_even_road_drives_the_same_with_and_without_the_cars_place_on_the_lap() {
    // The laps on the boards were driven with no AI track (a car with no flaps) and the road's warmth read by the car's
    // odometer: with its place on the lap and its line it goes the same way to the bit, sliding tyres warming the road,
    // over more than a lap of a short circle
    let run = |placed: bool, held: bool| {
        let track = circle(60.0);
        let len = track.length_m;
        let (x, y, z) = track.world_pos(20.0, 0.0);
        let yaw = track.heading_rad(20.0);
        let mut w = SimWorld::on_flat_ground();
        w.init_track_evolution(len, 32.0);
        if placed {
            w.load_ai_track(track);
            w.load_ai_line(2, &[0.0, 3.0, len * 0.5, -2.0]).unwrap();
            w.set_road_line(0, 2).unwrap();
        }
        w.set_track_surface_json(r#"{"preset": "natural", "timeScale": 1, "even": true}"#).unwrap();
        w.hold_full_grip(held);
        w.reset_track_evolution().unwrap();
        w.set_sky(700.0, 0.1, 0.5, 24.0).unwrap();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 22.0).unwrap();
        let mut seen = Vec::new();
        for step in 0..15_000 {
            let steer = -0.35 - 0.25 * det64::sin(f64::from(step) * 0.002);
            w.step_500hz(&[VehicleInputs { throttle: 0.55, steer, ..VehicleInputs::default() }; lc_ai::MAX_GRID_CARS]);
            let v = &w.cars()[0].vehicle;
            let tyres = v.wheels.each_ref().map(|q| [q.fx, q.fy, q.fz, q.omega, q.surface_temp_c].map(f64::to_bits));
            seen.push(([v.position.x, v.position.z, v.velocity.x, v.velocity.z, v.angular_velocity.y, v.track_temp_c].map(f64::to_bits), tyres));
        }
        assert!(w.cars()[0].odometer_m > 1.2 * len, "{} m driven", w.cars()[0].odometer_m);
        let warmed = f64::from_bits(seen.iter().map(|s| s.0[5]).max().unwrap());
        (seen, warmed)
    };
    for held in [false, true] {
        let ((alone, warmest), (placed, _)) = (run(false, held), run(true, held));
        println!("held {held}: the road up to {warmest:.2} °C under the car");
        assert_eq!(alone.iter().zip(&placed).position(|(a, b)| a != b), None, "held {held}: the first step apart");
    }
}

#[test]
fn a_players_car_has_the_rubber_where_its_line_is() {
    // The line 4 m right of the middle of the road, the car on it: no marbles under it, and with the line forgotten
    // (or not given) it is back among them
    let mut w = world(2000.0);
    w.load_ai_line(2, &[0.0, 4.0, 6000.0, 4.0]).unwrap();
    assert!(w.set_road_line(0, 99).is_err() && w.set_road_line(lc_ai::MAX_GRID_CARS, 2).is_err());
    w.set_road_line(0, 2).unwrap();
    beside_marbles(&mut w, 4.0, 100);
    let on = w.cars()[0].vehicle.wheel_evo_grip;
    assert!(on.iter().all(|g| (g - NATURAL).abs() < 1e-6), "on its line: {on:?}");
    w.set_road_line(0, 0).unwrap();
    w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
    let off = w.cars()[0].vehicle.wheel_evo_grip;
    assert!(off.iter().all(|&g| g < 0.99 * NATURAL), "4 m off the middle of the road: {off:?}");
}

#[test]
fn a_wheel_in_a_puddle_loses_the_rubber_the_dry_ones_have() {
    let mut w = world(2000.0);
    w.track_evolution_mut().unwrap().lane_rubber.fill(1.0);
    beside_marbles(&mut w, 0.0, 20);
    let dry = w.cars()[0].vehicle.wheel_evo_grip;
    // Sent FR, FL, RR, RL: 1 mm under the right-hand wheels
    w.set_weather_json(0, r#"{"waterMm":0.5,"wetness":0.4,"ambientC":20,"wheelWaterMm":[1.0,0.0,1.0,0.0]}"#).unwrap();
    w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
    let wet = w.cars()[0].vehicle.wheel_evo_grip;
    println!("rubbered line dry {dry:.4?}, 1 mm under the right-hand wheels {wet:.4?}");
    assert!(dry.iter().all(|&g| g > 0.999), "{dry:?}");
    assert!(RIGHT.iter().all(|&i| wet[i] < 0.93), "polished rubber under water is slippery: {wet:?}");
    assert!(LEFT.iter().all(|&i| (wet[i] - dry[i]).abs() < 1e-3), "{wet:?}");
}

#[test]
fn rubber_goes_down_under_the_wheels_of_a_car_that_rolls() {
    // Two metres right of the line: the right-hand wheels' lane and the left-hand ones' get rubber, the far side none
    let laid = |speed: f64, water_mm: f64| {
        let mut w = world(2000.0);
        w.set_water_mm(water_mm);
        let track = w.ai_track().unwrap().clone();
        let (x, y, z) = track.world_pos(100.0, 2.0);
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(100.0), speed).unwrap();
        let before = w.track_evolution().unwrap().lane_rubber;
        for _ in 0..500 {
            w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
        }
        let after = &w.track_evolution().unwrap().lane_rubber;
        let mut lanes = [0.0; TRACK_EVOLUTION_LANES];
        for (i, (a, b)) in after.iter().zip(&before).enumerate() {
            lanes[i % TRACK_EVOLUTION_LANES] += f64::from(a - b);
        }
        lanes
    };
    let (rolls, stands, wet) = (laid(40.0, 0.0), laid(0.0, 0.0), laid(40.0, 1.0));
    let show = |lanes: &[f64; TRACK_EVOLUTION_LANES]| lanes.map(|l| (l * 1e6).round());
    println!("rubber laid by lane (1e-6): rolling {:?}, on 1 mm of water {:?}, standing {:?}", show(&rolls), show(&wet), show(&stands));
    assert!(rolls[3] > rolls[2] && rolls[2] > 0.0 && rolls[0].abs() < 1e-9 && rolls[1].abs() < 1e-9, "{rolls:?}");
    assert!(stands.iter().all(|&l| l.abs() < 1e-9), "a car standing on the grid lays none: {stands:?}");
    assert!(wet[3] > 0.0 && wet[3] < 0.1 * rolls[3], "a film of water keeps most of it off the road: {wet:?}");
}

/// An AMG GT3 with its own driver on `w`'s road at `speed_ms`.
fn driven(w: &mut SimWorld, speed_ms: f64) {
    let track = w.ai_track().unwrap().clone();
    let (x, y, z) = track.world_pos(100.0, 0.0);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(100.0), speed_ms).unwrap();
    w.enable_ai_driver_on_line(0, 0, "{}").unwrap();
}

#[test]
fn a_driver_takes_a_corner_at_the_speed_its_road_allows() {
    // Round and round a 90 m corner, on a road at its natural rubber, a green one and a time trial's: the speed goes with
    // the square root of the grip, near enough (its downforce adds a little)
    let speed = |preset: &str, held: bool| {
        let mut w = world(90.0);
        w.set_track_surface_json(&format!(r#"{{"preset":"{preset}","timeScale":0}}"#)).unwrap();
        w.reset_track_evolution().unwrap();
        w.hold_full_grip(held);
        driven(&mut w, 25.0);
        let mut sum = 0.0;
        for step in 0..5000 {
            w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
            if step >= 3000 {
                sum += w.cars()[0].vehicle.speed_ms() / 2000.0;
            }
        }
        let car = &w.cars()[0];
        assert!(car.road.lateral_m.abs() < 5.0, "on the road: {}", car.road.lateral_m);
        (sum, car.driver.as_ref().unwrap().road_grip.unwrap())
    };
    let (natural, green, full) = (speed("natural", false), speed("green", false), speed("natural", true));
    println!("90 m corner, m/s and road grip: natural {natural:.3?}, green {green:.3?}, full grip {full:.3?}");
    assert!((natural.1 - NATURAL).abs() < 1e-3 && green.1 < 0.95 && full.1 == 1.0);
    assert!(green.0 < 0.985 * natural.0 && green.0 > 0.95 * natural.0, "a green road is slower");
    assert!(full.0 > 1.003 * natural.0 && full.0 < 1.03 * natural.0, "a rubbered one faster");
}

#[test]
fn a_driver_reads_the_marbles_before_it_is_on_them() {
    let mut w = world(600.0);
    let e = w.track_evolution_mut().unwrap();
    e.time_scale = 0.0;
    // All over the road from 160 m on, the car 60 m short of them at 60 m/s: too fast to stop before they start
    let from = (160.0 / e.track_length_m() * f64::from(u32::try_from(TRACK_EVOLUTION_SECTORS).unwrap())).ceil();
    for (i, m) in e.lane_marbles.iter_mut().enumerate() {
        if f64::from(u32::try_from(i / TRACK_EVOLUTION_LANES).unwrap()) >= from {
            *m = 1.0;
        }
    }
    driven(&mut w, 60.0);
    for _ in 0..5 {
        w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
    }
    let car = &w.cars()[0];
    let ahead = car.driver.as_ref().unwrap().road_grip.unwrap();
    println!("marbles 60 m ahead: the road's grip {ahead:.3}, under the wheels {:.3?}", car.vehicle.wheel_evo_grip);
    assert!(car.vehicle.wheel_evo_grip.iter().all(|g| (g - NATURAL).abs() < 1e-6), "none under it yet");
    assert!(ahead < 0.97 * NATURAL, "{ahead}");
}

#[test]
fn a_driver_reads_the_wet_road_its_tyres_are_on() {
    // A line with all its rubber down under a millimetre of water, given as the road's depth alone and in the car's weather
    let grip = |weather: Option<&str>| {
        let mut w = world(600.0);
        w.track_evolution_mut().unwrap().lane_rubber.fill(1.0);
        w.set_water_mm(1.0);
        driven(&mut w, 40.0);
        if let Some(json) = weather {
            w.set_weather_json(0, json).unwrap();
        }
        for _ in 0..5 {
            w.step_500hz(&[VehicleInputs::default(); lc_ai::MAX_GRID_CARS]);
        }
        let car = &w.cars()[0];
        (car.driver.as_ref().unwrap().road_grip.unwrap(), car.vehicle.wheel_evo_grip)
    };
    for weather in [None, Some(r#"{"waterMm": 1, "wetness": 0.918, "ambientC": 20}"#)] {
        let (read, under) = grip(weather);
        println!("1 mm on a rubbered line ({weather:?}): read {read:.3}, under the wheels {under:.3?}");
        assert!(read < 0.93 && under.iter().all(|g| (g - read).abs() < 0.01), "{weather:?}: read {read}, under the wheels {under:?}");
    }
}

#[test]
#[allow(clippy::cast_precision_loss)]
fn a_driver_reads_the_road_every_tenth_step_and_at_once_where_it_is_put_back() {
    // Marbles growing along the lap, so that every reading differs: two cars 100 m apart, each on its own step
    let mut w = world(600.0);
    let e = w.track_evolution_mut().unwrap();
    e.time_scale = 0.0;
    for (i, m) in e.lane_marbles.iter_mut().enumerate() {
        *m = (i / TRACK_EVOLUTION_LANES) as f32 / TRACK_EVOLUTION_SECTORS as f32;
    }
    let track = w.ai_track().unwrap().clone();
    for (i, s) in [(0, 200.0), (1, 100.0)] {
        let (x, y, z) = track.world_pos(s, 0.0);
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(s), 50.0).unwrap();
        w.enable_ai_driver_on_line(i, 0, "{}").unwrap();
    }
    let inputs = [VehicleInputs::default(); lc_ai::MAX_GRID_CARS];
    let read = |w: &SimWorld| [0, 1].map(|i| w.cars()[i].driver.as_ref().unwrap().road_grip);
    assert_eq!(read(&w), [None; 2]);
    w.step_500hz(&inputs);
    let mut last = read(&w);
    assert!(last.iter().all(Option::is_some), "read on the first step: {last:?}");
    let mut on: [Vec<u64>; 2] = [Vec::new(), Vec::new()];
    for _ in 0..40 {
        let step = w.steps();
        w.step_500hz(&inputs);
        let now = read(&w);
        for i in 0..2 {
            if now[i] != last[i] {
                on[i].push(step);
            }
        }
        last = now;
    }
    assert_eq!(on, [vec![10, 20, 30, 40], vec![9, 19, 29, 39]]);

    // Four steps past a reading: saved, driven on, put back and driven again, to the bit
    for _ in 0..4 {
        w.step_500hz(&inputs);
    }
    let mut ring = SnapshotRing::new(1);
    ring.save(0, &w).unwrap();
    let run = |w: &mut SimWorld| {
        let grips: Vec<_> = (0..200)
            .map(|_| {
                w.step_500hz(&inputs);
                read(w).map(|g| g.map(f64::to_bits))
            })
            .collect();
        (grips, w.state_sha256_hex())
    };
    let first = run(&mut w);
    ring.restore(0, &mut w).unwrap();
    assert_eq!(run(&mut w), first);

    // Put back most of a lap on, where the marbles are, between two readings: read on its next step
    assert!(w.steps() % 10 != 0);
    let before = read(&w)[0].unwrap();
    let s = 0.8 * track.length_m;
    let (x, y, z) = track.world_pos(s, 0.0);
    w.place_car(0, x, y, z, track.heading_rad(s), 50.0).unwrap();
    assert_eq!(read(&w)[0], None);
    w.step_500hz(&inputs);
    let after = read(&w)[0].unwrap();
    assert!(after < before - 0.03, "{before} then {after}");
}
