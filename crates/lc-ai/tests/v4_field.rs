//! The field calls the page drives a race with: lines, drivers from JSON, `place_car`, `retire_car`, holds, the
//! `FieldCommand` region's caps and bias, and the `FieldFrame` readout.
//!
//! - Every grid place, spawned, driven, placed and retired over and over through the worker image: nothing out of
//!   range, the readout's bits and flags right, and the same calls giving the same world.
//! - On a 6 % slope (a synthetic collider built here, no circuit files), PARKED and GRID hold a car still where an
//!   undriven car rolls away.
//! - A cap of 0 brings a driven car to rest on its line; lifting it, the car pulls away again. A cap holds its speed.
//! - A `FieldCommand` is latched only whole and new; the recorded stream replayed headless gives the same digest.
//! - A standing start from GRID: the car launches on release, from the step the page chose.
//! - A driven car that runs dry coasts to a stop and retires, out of the others' way; fuelled before it stops, it drives
//!   on (V4).
//! - A car taken from a kept settle, or settled ahead on any number of threads, is the one its spawn settles.
//! - Two converted cars under one code, one after the other at the same spot: each its own physics.
//! - Cars withdrawn from a race that is over leave the next drive as retired ones do.
//! - On the page's racecraft, a car let back to its line from wide keeps out of a car overlapping it there (V4).
//! - Where the road is too tight for a car's lock its driver is lent the lock its way round needs, never the player's (V4).

// Grid places index the readout and the test's own tables alike
#![allow(clippy::needless_range_loop)]

use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::{FieldTargets, SpawnPlace};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::abi::{self, FieldCommand, FieldFrame, SAB_TOTAL_BYTES, car_status_flag as flag};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::setup_wire::{ChassisSetup, encode_chassis_setup_wire_array};

/// A 300 m straight, 80 m radius stadium, 14 m wide.
fn stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (300.0, 80.0, 360);
    let length = 2.0 * ls + 2.0 * PI * rs;
    let arc = PI * rs;
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < ls {
                (0.0, u)
            } else if u < ls + arc {
                let a = (u - ls) / rs;
                (rs - rs * det64::cos(a), ls + rs * det64::sin(a))
            } else if u < 2.0 * ls + arc {
                (2.0 * rs, ls - (u - ls - arc))
            } else {
                let a = (u - 2.0 * ls - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

/// The grid place's slot on the straight: two columns, 8 m rows back from z = 280 (the rows wrap round the far
/// straight's end onto the near one for a big field).
fn grid_spot(i: usize) -> (f64, f64) {
    #[allow(clippy::cast_precision_loss)]
    let (row, col) = ((i / 2) as f64, (i % 2) as f64);
    ((col - 0.5) * 4.0, 280.0 - row * 8.0)
}

const CODES: [u32; 2] = [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26];

/// The stadium with its AI track and line 1 (1 m right of the centre) loaded.
fn stadium_world() -> SimWorld {
    let track = stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    #[allow(clippy::cast_precision_loss)]
    let line: Vec<f64> = (0..111).flat_map(|k| [k as f64 * 10.0, 1.0]).collect();
    let n = w.load_ai_line(1, &line).unwrap();
    assert_eq!(n as usize, track.n);
    w
}

/// `n` places spawned on the grid at `speed`, every one driven on line 1.
fn field(n: usize, speed: f64) -> SimWorld {
    let mut w = stadium_world();
    for i in 0..n {
        let (x, z) = grid_spot(i);
        w.spawn_car(i, CODES[i % 2], x, 0.0, z, 0.0, speed).unwrap();
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":0.95,"aggression":0.4}"#).unwrap();
    }
    w
}

fn frame(sab: &[u8]) -> FieldFrame {
    FieldFrame::read_le(&sab[abi::sab_field_offset(0)..])
}

fn car(w: &SimWorld, i: usize) -> &lc_ai::CarSlot {
    w.cars().iter().find(|s| usize::from(s.car_index) == i).unwrap()
}

fn speed(w: &SimWorld, i: usize) -> f64 {
    car(w, i).vehicle.speed_ms()
}

fn pos(w: &SimWorld, i: usize) -> [f64; 3] {
    let p = car(w, i).vehicle.position;
    [p.x, p.y, p.z]
}

/// `seconds` of 0.1 s batches through the worker image.
fn run(w: &mut SimWorld, sab: &mut [u8], seconds: f64) {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let batches = (seconds * 10.0 + 0.5) as usize;
    for _ in 0..batches {
        w.step_sab_image(sab, 50).unwrap();
    }
}

fn all_finite(w: &SimWorld) -> bool {
    w.cars().iter().all(|s| {
        let p = s.vehicle.position;
        p.x.is_finite() && p.y.is_finite() && p.z.is_finite() && s.vehicle.speed_ms().is_finite()
    })
}

/// Spawn, drive, place, retire every place, three rounds; the world's digest after it.
fn churn() -> String {
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut w = stadium_world();
    let all = (1u32 << MAX_GRID_CARS) - 1;
    for round in 0..3 {
        for i in 0..MAX_GRID_CARS {
            let (x, z) = grid_spot(i);
            w.spawn_car(i, CODES[(i + round) % 2], x, 0.0, z, 0.0, 20.0).unwrap();
            w.set_field_car(i, true).unwrap();
            w.enable_ai_driver_on_line(i, if i % 3 == 0 { 0 } else { 1 }, r#"{"skill":0.9,"lookS":0.3}"#).unwrap();
        }
        run(&mut w, &mut sab, 1.0);
        let f = frame(&sab);
        assert_eq!((f.cars_live, f.ai_driven), (all, all), "round {round}: every place live and driven");
        for i in 0..MAX_GRID_CARS {
            assert_eq!(f.cars[i].flags & (flag::AI_DRIVEN | flag::RETIRED | flag::HELD), flag::AI_DRIVEN, "car {i}");
        }
        // Every car put back on the grid, the other column, standing
        for i in 0..MAX_GRID_CARS {
            let (x, z) = grid_spot(i ^ 1);
            w.place_car(i, x, 0.0, z, 0.0, 0.0).unwrap();
        }
        run(&mut w, &mut sab, 2.0);
        // Odd places retire; even ones park, then go
        for i in 0..MAX_GRID_CARS {
            if i % 2 == 1 {
                w.retire_car(i).unwrap();
            } else {
                w.set_car_hold(i, 2, 0).unwrap();
            }
        }
        // Braked to rest from the 2 s run first
        run(&mut w, &mut sab, 3.0);
        let parked: Vec<[f64; 3]> = (0..MAX_GRID_CARS).map(|i| pos(&w, i)).collect();
        run(&mut w, &mut sab, 1.0);
        let f = frame(&sab);
        for i in 0..MAX_GRID_CARS {
            let e = &f.cars[i];
            let moved = det64::sqrt((0..3).map(|k| (pos(&w, i)[k] - parked[i][k]) * (pos(&w, i)[k] - parked[i][k])).sum());
            assert!(moved < 0.05, "round {round} car {i}: moved {moved} m while parked or retired");
            if i % 2 == 1 {
                assert_ne!(e.flags & flag::RETIRED, 0, "car {i} retired");
                assert_eq!(e.flags & flag::HELD, 0);
            } else {
                assert_eq!(e.flags & (flag::HELD | flag::RETIRED), flag::HELD, "car {i} held, not retired");
                assert_eq!(e.flags & flag::STUCK, 0, "a held car is not stuck");
            }
        }
        for i in (0..MAX_GRID_CARS).step_by(2) {
            w.set_car_hold(i, 0, 0).unwrap();
        }
        // A queue of ten leaving at once: the back of it waits for the front
        run(&mut w, &mut sab, 4.0);
        if round == 0 {
            eprintln!("away: {:?}", (0..MAX_GRID_CARS).step_by(2).map(|i| (speed(&w, i) * 10.0).round() / 10.0).collect::<Vec<_>>());
        }
        for i in (0..MAX_GRID_CARS).step_by(2) {
            assert!(speed(&w, i) > 3.0, "round {round} car {i}: away from the park at {} m/s", speed(&w, i));
        }
        // Car 0 back to its own inputs, then driven again next round
        w.disable_ai_driver(0).unwrap();
        run(&mut w, &mut sab, 0.2);
        assert_eq!(frame(&sab).ai_driven & 1, 0);
        assert!(all_finite(&w), "round {round}");
    }
    w.state_sha256_hex()
}

#[test]
fn every_place_spawns_drives_places_and_retires_over_and_over() {
    let a = churn();
    assert_eq!(a, churn(), "the same calls give the same world");
}

#[test]
fn bad_field_calls_are_refused_and_change_nothing() {
    let mut w = field(2, 0.0);
    let before = w.state_sha256_hex();
    assert!(w.load_ai_line(0, &[0.0, 1.0, 10.0, 1.0]).is_err(), "line 0 is built in");
    assert!(w.load_ai_line(16, &[0.0, 1.0, 10.0, 1.0]).is_err());
    assert!(w.load_ai_line(2, &[0.0, f64::NAN, 10.0, 1.0]).is_err());
    assert!(w.load_ai_line(2, &[0.0, 1.0, 10.0]).is_err(), "odd length");
    assert!(w.enable_ai_driver_on_line(1, 7, "{}").is_err(), "no line 7");
    assert!(w.enable_ai_driver_on_line(5, 1, "{}").is_err(), "no car 5");
    assert!(w.enable_ai_driver_on_line(MAX_GRID_CARS, 1, "{}").is_err());
    assert!(w.enable_ai_driver_on_line(1, 1, "{nope").is_err());
    assert!(w.set_ai_driver_json(1, r#"{"skill":"x"}"#).is_err());
    assert!(w.place_car(1, f64::NAN, 0.0, 0.0, 0.0, 0.0).is_err());
    assert!(w.place_car(5, 0.0, 0.0, 0.0, 0.0, 0.0).is_err());
    assert!(w.retire_car(MAX_GRID_CARS).is_err());
    assert!(w.set_car_hold(1, 3, 0).is_err());
    assert!(w.set_car_hold(5, 1, 0).is_err());
    assert_eq!(w.state_sha256_hex(), before);
}

/// LCTG v1 of one road plane, `x` in ±50 m, `z` in ±100 m, falling `slope` per metre towards +z.
fn sloped_lctg(slope: f64) -> Vec<u8> {
    const CELL: f64 = 4.0;
    let (x0, x1, z0, z1) = (-50.0f64, 50.0f64, -100.0f64, 100.0f64);
    let y = |z: f64| -slope * z;
    let corner = |x: f64, z: f64| [x, y(z), z];
    let tris = [
        [corner(x0, z0), corner(x0, z1), corner(x1, z0)],
        [corner(x1, z0), corner(x0, z1), corner(x1, z1)],
    ];
    // Normals up
    let normal = |t: &[[f64; 3]; 3]| {
        let (a, b) = ([t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]]);
        let n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        let l = det64::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        let s = if n[1] < 0.0 { -1.0 } else { 1.0 };
        [s * n[0] / l, s * n[1] / l, s * n[2] / l]
    };
    let (min_x, min_z) = (x0 - 8.0, z0 - 8.0);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (nx, nz) = (((x1 - min_x) / CELL) as u32 + 3, ((z1 - min_z) / CELL) as u32 + 3);
    let cells = (nx * nz) as usize;
    let mut out = Vec::new();
    let u32le = |o: &mut Vec<u8>, v: u32| o.extend_from_slice(&v.to_le_bytes());
    let pad = |o: &mut Vec<u8>| o.resize(o.len().div_ceil(8) * 8, 0);
    u32le(&mut out, 0x4754_434c);
    u32le(&mut out, 1);
    out.extend_from_slice(&min_x.to_le_bytes());
    out.extend_from_slice(&min_z.to_le_bytes());
    for v in [nx, nz, 0, 1, 2, 0, cells as u32 + 1, 2 * cells as u32, cells as u32, 0] {
        u32le(&mut out, v);
    }
    // The layer: road, a valid road collider; grip, friction, wet friction 1, no bumps, maxRise ∞
    let mut layer = [0u8; 64];
    layer[0] = 0;
    layer[1] = 0x21;
    for (k, v) in [1.0f32, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, f32::INFINITY, 0.0].iter().enumerate() {
        layer[4 + 4 * k..8 + 4 * k].copy_from_slice(&v.to_le_bytes());
    }
    layer[48..52].copy_from_slice(&4u32.to_le_bytes());
    out.extend_from_slice(&layer);
    let f32le = |o: &mut Vec<u8>, v: f64| {
        #[allow(clippy::cast_possible_truncation)]
        o.extend_from_slice(&(v as f32).to_le_bytes());
    };
    for t in &tris {
        for p in t {
            for &c in p {
                f32le(&mut out, c);
            }
        }
    }
    pad(&mut out);
    out.extend_from_slice(&[0, 0]);
    pad(&mut out);
    for _ in 0..2 {
        out.extend_from_slice(&(-1i32).to_le_bytes());
    }
    pad(&mut out);
    pad(&mut out); // no UVs
    for t in &tris {
        for c in normal(t) {
            f32le(&mut out, c);
        }
    }
    pad(&mut out);
    for t in &tris {
        let n = normal(t);
        for _ in 0..3 {
            for c in n {
                f32le(&mut out, c);
            }
        }
    }
    pad(&mut out);
    for k in 0..=cells as u32 {
        u32le(&mut out, 2 * k);
    }
    pad(&mut out);
    for _ in 0..cells {
        u32le(&mut out, 0);
        u32le(&mut out, 1);
    }
    pad(&mut out);
    for _ in 0..cells {
        out.extend_from_slice(&(-1i32).to_le_bytes());
    }
    pad(&mut out);
    out.extend(std::iter::repeat_n(0u8, cells));
    pad(&mut out);
    out.extend_from_slice(b"road");
    pad(&mut out);
    out
}

#[test]
fn parked_and_grid_hold_a_car_still_on_a_slope() {
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&sloped_lctg(0.06)).unwrap();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // Car 1 parked, car 2 on the grid hold, car 3 undriven and free, car 4 driven and parked: all facing downhill
    for (i, x) in [(1, -12.0), (2, -4.0), (3, 4.0), (4, 12.0)] {
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, x, 3.0, 0.0, 0.0, 0.0).unwrap();
    }
    w.set_car_hold(1, 2, 0).unwrap();
    w.set_car_hold(2, 1, 0).unwrap();
    w.set_car_hold(4, 2, 0).unwrap();
    // Settled on the springs first
    run(&mut w, &mut sab, 1.0);
    let from: Vec<[f64; 3]> = (1..=4).map(|i| pos(&w, i)).collect();
    run(&mut w, &mut sab, 5.0);
    let moved = |w: &SimWorld, i: usize| pos(w, i)[2] - from[i - 1][2];
    for i in [1, 2] {
        assert!(moved(&w, i).abs() < 0.02, "car {i} held but moved {} m", moved(&w, i));
        assert!(speed(&w, i) < 0.01);
    }
    assert!(moved(&w, 3) > 1.0, "the free car rolls downhill ({} m)", moved(&w, 3));
    let rpm = car(&w, 2).vehicle.rpm();
    let launch = car(&w, 2).vehicle.config.clutch.launch_rpm.unwrap_or(0.0);
    eprintln!("GRID hold on 6 %: {rpm:.0} rpm (launch {launch:.0}), gear {}", car(&w, 2).vehicle.gear);
    assert_eq!(car(&w, 2).vehicle.gear, 1);
    assert_eq!(car(&w, 1).vehicle.gear, 0);
    let f = frame(&sab);
    // The page tells held, no driver and retired apart
    assert_eq!(f.cars[1].flags & (flag::HELD | flag::AI_DRIVEN | flag::RETIRED), flag::HELD);
    assert_eq!(f.cars[3].flags & (flag::HELD | flag::AI_DRIVEN | flag::RETIRED), 0);
    assert_eq!(f.cars_live, 0b11110);
}

#[test]
fn a_cap_of_zero_stops_a_driven_car_on_its_line_and_lifting_it_lets_it_go() {
    let mut w = field(3, 30.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    t.cap_ms[1] = 0.0;
    t.cap_ms[2] = 20.0;
    w.apply_field_command(&t);
    run(&mut w, &mut sab, 12.0);
    let f = frame(&sab);
    eprintln!("cap 0: {:.3} m/s; cap 20: {:.2} m/s; free: {:.1} m/s", speed(&w, 1), speed(&w, 2), speed(&w, 0));
    assert!(speed(&w, 1) < 0.3, "cap 0 brings it to rest");
    assert!(speed(&w, 2) < 21.0 && speed(&w, 2) > 17.0, "cap 20 m/s holds about it");
    assert!(speed(&w, 0) > 25.0);
    assert_ne!(f.cars[1].flags & flag::PACE_CAPPED, 0);
    // Tread: each tyre's most worn band, in 255ths
    for k in 0..4 {
        let b = car(&w, 0).vehicle.wheels[k].band_wear;
        let worst = b[0].max(b[1]).max(b[2]);
        assert!(worst > 0.0, "12 s of running wore tyre {k}");
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let want = (worst * 255.0 + 0.5) as u8;
        assert_eq!(f.cars[0].tyre_wear[k], want, "tyre {k}");
    }
    assert_eq!(f.cars[0].flags & flag::PACE_CAPPED, 0);
    assert_eq!(f.cars[1].flags & flag::STUCK, 0, "a car told to stop is not stuck");
    let road = car(&w, 1).road;
    assert!(road.lateral_m.abs() < 7.0, "stopped on the road ({} m)", road.lateral_m);
    // Lifted (NaN), it pulls away from rest
    t.cap_ms[1] = f32::NAN;
    w.apply_field_command(&t);
    run(&mut w, &mut sab, 8.0);
    assert!(speed(&w, 1) > 15.0, "away again at {} m/s", speed(&w, 1));
    assert!(all_finite(&w));
}

#[test]
fn a_line_bias_moves_the_car_across_and_stays_on_the_road() {
    let mut w = field(1, 25.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    run(&mut w, &mut sab, 3.0);
    let n0 = car(&w, 0).road.lateral_m;
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    t.line_bias_m[0] = -3.0;
    w.apply_field_command(&t);
    run(&mut w, &mut sab, 5.0);
    let n1 = car(&w, 0).road.lateral_m;
    eprintln!("bias −3 m: lateral {n0:.2} → {n1:.2} m");
    assert!((n1 - n0) < -2.0, "moved left");
    // Past the road's edge it stays on the road
    t.line_bias_m[0] = 1e9;
    w.apply_field_command(&t);
    run(&mut w, &mut sab, 6.0);
    let n2 = car(&w, 0).road.lateral_m;
    assert!(n2 < 7.0 && n2 > 3.0, "held to the road's edge, at {n2:.2} m");
}

fn write_command(sab: &mut [u8], seq: u32, seq_end: u32, cap0: f32) {
    let mut c = FieldCommand::zeroed();
    c.seq = seq;
    c.seq_end = seq_end;
    c.cap_ms = [f32::NAN; MAX_GRID_CARS];
    c.line_bias_m = [f32::NAN; MAX_GRID_CARS];
    c.cap_ms[0] = cap0;
    c.line_bias_m[1] = 1.5;
    c.write_le(&mut sab[abi::SAB_FIELD_CMD_OFFSET..]);
}

#[test]
fn the_field_command_is_latched_whole_and_new_and_its_record_replays_bit_for_bit() {
    let mut w = field(2, 30.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.record_field_commands(true);
    run(&mut w, &mut sab, 1.0);
    assert!(car(&w, 0).field.cap_ms.is_infinite(), "seq 0 is no command");
    write_command(&mut sab, 1, 1, 15.0);
    run(&mut w, &mut sab, 1.0);
    assert!((car(&w, 0).field.cap_ms - 15.0).abs() < 1e-9);
    assert!((car(&w, 1).field.bias_m - 1.5).abs() < 1e-9);
    // Torn: seq moved on, seq_end not yet: no new command
    write_command(&mut sab, 2, 1, 5.0);
    run(&mut w, &mut sab, 1.0);
    assert!((car(&w, 0).field.cap_ms - 15.0).abs() < 1e-9, "a torn copy is no command");
    // Whole
    write_command(&mut sab, 2, 2, 5.0);
    w.step_sab_image(&mut sab, 50).unwrap();
    assert!((car(&w, 0).field.cap_ms - 5.0).abs() < 1e-9);
    // The same seq again: not re-latched, even after the world changed it
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    t.cap_ms[0] = 9.0;
    w.apply_field_command(&t);
    w.step_sab_image(&mut sab, 50).unwrap();
    assert!((car(&w, 0).field.cap_ms - 9.0).abs() < 1e-9);
    run(&mut w, &mut sab, 2.0);
    let log = w.record_field_commands(false);
    assert_eq!(log.iter().map(|(s, _)| *s).collect::<Vec<_>>(), vec![500, 1500]);

    // Replayed headless: the same targets at the same steps, plus the test's own call, through an image with no command
    let mut r = field(2, 30.0);
    let mut blank = vec![0u8; SAB_TOTAL_BYTES];
    let mut calls: Vec<(u64, FieldTargets)> = log;
    calls.push((1550, t));
    calls.sort_by_key(|(s, _)| *s);
    let mut next = 0;
    // The recording's batches: 1 s, 1 s, 1 s, one, one, 2 s
    for _ in 0..52 {
        while next < calls.len() && calls[next].0 == r.steps() {
            r.apply_field_command(&calls[next].1);
            next += 1;
        }
        r.step_sab_image(&mut blank, 50).unwrap();
    }
    assert_eq!((next, r.steps()), (calls.len(), w.steps()));
    assert_eq!(r.state_sha256_hex(), w.state_sha256_hex());
}

#[test]
fn a_grid_hold_launches_on_its_release_step() {
    let mut w = stadium_world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    for i in 0..2 {
        let (x, z) = grid_spot(i + 6);
        w.spawn_car(i, CODES[i], x, 0.0, z, 0.0, 0.0).unwrap();
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":1.0}"#).unwrap();
        w.set_car_hold(i, 1, 0).unwrap();
    }
    run(&mut w, &mut sab, 2.0);
    for i in 0..2 {
        assert!(speed(&w, i) < 0.01, "held still");
    }
    // Lights out at step 1000: car 0 reacts in 0.2 s (100 steps), car 1 in 0.3 s
    let lights = w.steps();
    w.set_car_hold(0, 0, 100).unwrap();
    w.set_car_hold(1, 0, 150).unwrap();
    let mut away = [None; 2];
    let mut at100 = [None; 2];
    for _ in 0..(10 * 500) {
        w.step_sab_image(&mut sab, 1).unwrap();
        let t = w.steps() - lights;
        for i in 0..2 {
            let v = speed(&w, i);
            if away[i].is_none() && v > 0.05 {
                away[i] = Some(t);
            }
            if at100[i].is_none() && v >= 100.0 / 3.6 {
                #[allow(clippy::cast_precision_loss)]
                let s = t as f64 * 0.002;
                at100[i] = Some(s);
            }
        }
    }
    eprintln!("standing start: moving at steps {away:?}, 100 km/h at {at100:?} s after lights out");
    assert!(away[0].unwrap() > 100 && away[0].unwrap() < 140, "car 0 moves after its release");
    assert!(away[1].unwrap() > 150 && away[1].unwrap() < 190, "car 1 moves after its release");
    assert!(at100.iter().all(Option::is_some), "both reach 100 km/h in 10 s");
}

#[test]
fn a_car_the_page_commands_drives_the_pages_racecraft_alone() {
    // Car 1 at 40 m/s 25 m behind car 0 at 20 m/s, in the same lane on the straight
    let mut w = stadium_world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.spawn_car(0, CODES[0], 1.0, 0.0, 120.0, 0.0, 20.0).unwrap();
    w.spawn_car(1, CODES[0], 1.0, 0.0, 95.0, 0.0, 40.0).unwrap();
    for i in 0..2 {
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":1.0,"aggression":0.0}"#).unwrap();
    }
    let mut own = w.clone();
    own.step_sab_image(&mut sab, 5).unwrap();
    let d = car(&own, 1).driver.as_ref().unwrap();
    assert!(d.own_traffic && d.traffic_cap_ms.is_finite(), "on its own racecraft it follows the slower car");
    // Commanded (no cap, a bias): the page's racecraft is its traffic logic, and the bias is taken as sent
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    t.line_bias_m[1] = -2.5;
    w.apply_field_command(&t);
    w.step_sab_image(&mut sab, 5).unwrap();
    let c = car(&w, 1);
    let d = c.driver.as_ref().unwrap();
    assert!(!d.own_traffic && d.traffic_cap_ms.is_infinite(), "no traffic cap of its own");
    assert!((c.field.bias_now_m + 2.5).abs() < 1e-12 && (d.line_bias_m + 2.5).abs() < 1e-12, "the bias as sent");
    let flags = |sab: &[u8], i: usize| FieldFrame::read_le(&sab[abi::sab_field_offset(0)..]).cars[i].flags;
    assert_ne!(flags(&sab, 1) & flag::PAGE_RACECRAFT, 0, "shown in the frame");
    assert_eq!(flags(&sab, 0) & flag::PAGE_RACECRAFT, flag::PAGE_RACECRAFT, "every driven car the command reached");
    // The page hands it back: its own racecraft again, the page's cap and bias still on it
    w.set_page_racecraft(1, false).unwrap();
    w.step_sab_image(&mut sab, 5).unwrap();
    assert!(car(&w, 1).driver.as_ref().unwrap().own_traffic);
    assert_eq!(flags(&sab, 1) & flag::PAGE_RACECRAFT, 0);
    w.set_page_racecraft(1, true).unwrap();
    // Its driver gone and back: on its own racecraft until the page says otherwise
    w.disable_ai_driver(1).unwrap();
    w.enable_ai_driver_on_line(1, 1, r#"{"skill":1.0,"aggression":0.0}"#).unwrap();
    w.step_sab_image(&mut sab, 5).unwrap();
    assert!(car(&w, 1).driver.as_ref().unwrap().own_traffic && !car(&w, 1).field.page_driven);
    assert_eq!(flags(&sab, 1) & flag::PAGE_RACECRAFT, 0);
    assert!(w.set_page_racecraft(5, true).is_err(), "no car there");
}

/// Three driven cars in one lane on the straight, all burning fuel: place 1 leads with an empty tank at `lead_ms`, 0 and
/// 2 come up behind it at 40 m/s.
fn behind_a_dry_car(lead_ms: f64) -> SimWorld {
    let mut w = stadium_world();
    for (i, z, v, kg) in [(1, 200.0, lead_ms, 0.0), (0, 130.0, 40.0, 40.0), (2, 100.0, 40.0, 40.0)] {
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, -1.0, 0.0, z, 0.0, v).unwrap();
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":0.95,"aggression":0.4}"#).unwrap();
        w.set_fuel_use(i, true).unwrap();
        w.cars_mut().iter_mut().find(|s| usize::from(s.car_index) == i).unwrap().vehicle.set_fuel_mass(kg);
    }
    w
}

#[test]
fn a_car_that_runs_dry_retires_once_and_the_others_get_past() {
    let mut w = behind_a_dry_car(8.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let length = 2.0 * 300.0 + 2.0 * core::f64::consts::PI * 80.0;
    let mut out = Vec::new();
    // How far each car has come along the lap (m) since the first 0.1 s
    run(&mut w, &mut sab, 0.1);
    let mut last = [0, 1, 2].map(|i| car(&w, i).road.s_m);
    let mut come = [0.0; 3];
    for tenth in 1..900 {
        let was_out = car(&w, 1).retired;
        run(&mut w, &mut sab, 0.1);
        for i in 0..3 {
            let s = car(&w, i).road.s_m;
            come[i] += (s - last[i] + 1.5 * length).rem_euclid(length) - 0.5 * length;
            last[i] = s;
        }
        if car(&w, 1).retired && !was_out {
            out.push((f64::from(tenth) * 0.1, come[1], pos(&w, 1)));
        }
    }
    let [(at_s, stop_m, place)] = out[..] else { panic!("retired {} times", out.len()) };
    eprintln!("out after {at_s:.0} s and {stop_m:.0} m; the cars came {come:.0?} m; {} contacts", w.incident_count());
    let c = car(&w, 1);
    assert!(at_s > 20.0 && stop_m > 100.0, "it coasts to its stop first");
    assert_eq!((c.retired, c.field.withdrawn, c.marshal_recoveries, c.recoveries), (true, true, 0, 0));
    // It stays where it stopped, out of every contact, and the page is told
    assert_eq!((pos(&w, 1), speed(&w, 1)), (place, 0.0));
    assert_ne!(frame(&sab).cars[1].flags & flag::RETIRED, 0);
    // The others pass it on the move, and again where it stands, lap after lap
    for i in [0, 2] {
        let o = car(&w, i);
        assert!(!o.retired && o.marshal_recoveries == 0, "car {i} races on");
        assert!(come[i] > stop_m + 100.0 + length && speed(&w, i) > 15.0, "car {i}: {:.0} m, {:.1} m/s", come[i], speed(&w, i));
    }
    assert_eq!(w.incident_count(), 0, "nobody touched it");
}

#[test]
fn a_dry_car_fuelled_before_it_stops_drives_on() {
    type Fuelling = fn(&mut SimWorld);
    let ways: [(&str, Fuelling); 2] = [
        ("set_car_fuel", |w| w.set_car_fuel(1, 10.0, true).unwrap()),
        ("pit_service_json", |w| w.pit_service_json(1, r#"{"newSet":false,"repair":false,"fuelKg":10}"#).unwrap()),
    ];
    for (what, fuel) in ways {
        let mut w = behind_a_dry_car(4.0);
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut tenths = 0;
        while speed(&w, 1) > 2.0 {
            run(&mut w, &mut sab, 0.1);
            tenths += 1;
            assert!(tenths < 600, "{what}: {} m/s on an empty tank", speed(&w, 1));
        }
        assert!(!car(&w, 1).retired, "{what}: still rolling");
        fuel(&mut w);
        run(&mut w, &mut sab, 15.0);
        let c = car(&w, 1);
        assert!(!c.retired && c.marshal_recoveries == 0 && c.vehicle.speed_ms() > 20.0, "{what}: {} m/s", c.vehicle.speed_ms());
    }
}

#[test]
fn a_car_let_back_to_its_line_from_wide_keeps_out_of_one_overlapping_it_on_the_inside() {
    // RISE, lap 1, lap m 505: a car held 4.6 m outside its line, let back to it (bias 0) as a faster car drew alongside
    // on that line, steered straight across it (impact 3.2-3.5 m/s). Here: car 0 ahead at 38 m/s held 4 m right of
    // its line by the page's bias, car 1 on the line 9 m behind at 42 m/s; car 0 is let back once car 1 overlaps it
    let mut w = stadium_world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, -5.0, 0.0, 60.0, 0.0, 38.0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, -1.0, 0.0, 51.0, 0.0, 42.0).unwrap();
    for i in 0..2 {
        w.set_field_car(i, true).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":1.0,"aggression":0.5}"#).unwrap();
    }
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    (t.cap_ms[0], t.cap_ms[1], t.line_bias_m[0], t.line_bias_m[1]) = (38.0, 42.0, 4.0, 0.0);
    w.apply_field_command(&t);
    w.step_sab_image(&mut sab, 5).unwrap();
    let lat = |w: &SimWorld, i: usize| car(w, i).road.lateral_m;
    let along = |w: &SimWorld| car(w, 0).road.s_m - car(w, 1).road.s_m;
    while along(&w) > 4.6 {
        w.step_sab_image(&mut sab, 5).unwrap();
        assert!(w.steps() < 2000, "car 1 never drew up to car 0");
    }
    eprintln!("let back at {:.2} m along: lateral {:.2} (car 0), {:.2} (car 1)", along(&w), lat(&w, 0), lat(&w, 1));
    assert!(lat(&w, 0) - lat(&w, 1) > 3.0, "car 0 wide of car 1 when it is let back");
    t.line_bias_m[0] = 0.0;
    w.apply_field_command(&t);
    let contacts = w.incident_count();
    let mut closest = f64::INFINITY;
    for _ in 0..300 {
        w.step_sab_image(&mut sab, 5).unwrap();
        if along(&w).abs() < 4.6 {
            closest = closest.min((lat(&w, 0) - lat(&w, 1)).abs());
        }
    }
    eprintln!("overlapping, closest across {closest:.2} m; car 0 at {:.2} m, car 1 at {:.2} m", lat(&w, 0), lat(&w, 1));
    assert_eq!(w.incident_count(), contacts, "the cars touched");
    assert!(closest > 2.2, "car 0 came within {closest:.2} m across of the car overlapping it");
}

#[test]
fn private_flying_lap_leaves_the_race_untouched() {
    let mut w = stadium_world();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 80.0, 0.0, 20.0).unwrap();
    w.enable_ai_driver_on_line(0, 1, "{}").unwrap();
    let inputs = core::array::from_fn(|_| lc_sim::vehicle::VehicleInputs::default());
    w.step_500hz(&inputs);
    let mut control = w.clone();
    let before = w.state_sha256_hex();
    let dry_omitted = r#"{"fuelKg":30}"#;
    let dry_explicit = r#"{"fuelKg":30,"waterMm":0}"#;
    let result = w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, dry_explicit).unwrap();
    println!("private AMG flying lap {result}");
    let lap: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&result).unwrap();
    let dry_lap_s = lap["lapS"].as_f64().unwrap();
    let dry_fuel = lap["fuelKgPerLap"].as_f64().unwrap();
    assert!(dry_lap_s > 10.0);
    assert!((0.0..30.0).contains(&dry_fuel) && dry_fuel > 0.0);
    assert_eq!(w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, dry_omitted).unwrap(), result);

    for bad in [
        "not json",
        "[]",
        "{}",
        r#"{"fuelKg":0}"#,
        r#"{"fuelKg":-1}"#,
        r#"{"fuelKg":null}"#,
        r#"{"fuelKg":"30"}"#,
        r#"{"fuelKg":1e999}"#,
        r#"{"fuelKg":30,"extra":1}"#,
        r#"{"fuelKg":1,"waterMm":-0.1}"#,
        r#"{"fuelKg":1,"waterMm":1e999}"#,
        r#"{"fuelKg":0.000001}"#,
    ] {
        assert!(w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, bad).is_err(), "{bad} should fail");
    }
    assert!(w.measure_lap(VEHICLE_CODE_AMG_GT3, 2, dry_explicit).is_err());
    assert!(w.measure_lap(u32::MAX, 1, dry_explicit).is_err());
    assert_eq!(w.state_sha256_hex(), before);

    // Wet live world: omitted waterMm still measures dry and leaves live water_mm and digest untouched.
    let mut wet_live = w.clone();
    wet_live.set_water_mm(2.0);
    let wet_world_before = wet_live.state_sha256_hex();
    assert_eq!(wet_live.measure_lap(VEHICLE_CODE_AMG_GT3, 1, dry_omitted).unwrap(), result);
    assert_eq!(wet_live.water_mm(), 2.0);
    assert_eq!(wet_live.state_sha256_hex(), wet_world_before);

    // V3 world and trackless V4 world both refuse measure_lap.
    let mut v3 = stadium_world().with_physics_model(lc_sim::PhysicsModel::V3);
    v3.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 80.0, 0.0, 20.0).unwrap();
    assert!(v3.measure_lap(VEHICLE_CODE_AMG_GT3, 1, dry_omitted).is_err());
    let no_track = SimWorld::on_flat_ground();
    assert!(no_track.measure_lap(VEHICLE_CODE_AMG_GT3, 0, dry_omitted).is_err());

    w.step_500hz(&inputs);
    control.step_500hz(&inputs);
    assert_eq!(w.state_sha256_hex(), control.state_sha256_hex());
}

#[test]
fn private_flying_lap_honors_explicit_water_and_centre_line() {
    let w = stadium_world();
    let dry: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, r#"{"fuelKg":30,"waterMm":0}"#).unwrap()).unwrap();
    let damp: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, r#"{"fuelKg":30,"waterMm":0.2}"#).unwrap()).unwrap();
    assert!(damp["lapS"].as_f64().unwrap() > dry["lapS"].as_f64().unwrap(), "damp {damp} should be slower than dry {dry}");
    assert!(damp["fuelKgPerLap"].as_f64().unwrap() > 0.0);
    let centre: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.measure_lap(VEHICLE_CODE_AMG_GT3, 0, r#"{"fuelKg":30}"#).unwrap()).unwrap();
    assert!(centre["lapS"].as_f64().unwrap() > 10.0 && centre["fuelKgPerLap"].as_f64().unwrap() > 0.0);
}

#[test]
fn private_flying_lap_clones_registered_car_and_fuel_flow() {
    let mut w = stadium_world();
    let base: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, r#"{"fuelKg":30}"#).unwrap()).unwrap();
    let reg_code = 9001;
    let amg_json = lc_sim::config::builtin::builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let envelope = format!(
        r#"{{"config":{amg_json},"garage":{{"fuel_default_kg":20,"fuel_min_kg":5,"fuel_max_kg":60}},"fuel":{{"fuelFlowKgS":0.06}},"carId":"custom-gt3"}}"#
    );
    w.register_car_config_json(reg_code, &envelope).unwrap();
    let reg: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(&w.measure_lap(reg_code, 1, r#"{"fuelKg":30}"#).unwrap()).unwrap();
    assert!(reg["lapS"].as_f64().unwrap() > 10.0);
    assert!(
        reg["fuelKgPerLap"].as_f64().unwrap() > base["fuelKgPerLap"].as_f64().unwrap() * 1.5,
        "registered fuelFlowKgS should lift fuel burn: reg={reg}, base={base}"
    );
}

/// Every car of the world to its last bit (a number's `Debug` form reads back as the same number).
fn whole(w: &SimWorld) -> String {
    format!("{:?}", w.cars())
}

/// Six places on the grid from the back of the slope: x, z, heading and speed.
fn six_places(speed_ms: f64) -> Vec<SpawnPlace> {
    (0..6)
        .map(|i| {
            #[allow(clippy::cast_precision_loss)]
            let (row, col) = ((i / 2) as f64, (i % 2) as f64);
            SpawnPlace { car_idx: i, vehicle_code: CODES[i % 2], x: (col - 0.5) * 4.0, z: 20.0 - row * 8.0, yaw_rad: 0.01 * row, speed_ms }
        })
        .collect()
}

fn spawn_all(w: &mut SimWorld, places: &[SpawnPlace]) {
    for p in places {
        w.spawn_car(p.car_idx, p.vehicle_code, p.x, 3.0, p.z, p.yaw_rad, p.speed_ms).unwrap();
    }
}

/// A 6 % slope in 24 °C with a breeze.
fn slope_world() -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&sloped_lctg(0.06)).unwrap();
    w.set_air_density(1.17);
    for i in 0..6 {
        w.set_weather_json(i, r#"{"waterMm": 0, "wetness": 0, "ambientC": 24, "windVxMs": 1.5, "windVzMs": -0.5, "trackTempC": 31}"#).unwrap();
    }
    w
}

#[test]
fn a_car_settled_before_or_ahead_is_the_one_its_spawn_settles() {
    for speed_ms in [0.0, 30.0] {
        let places = six_places(speed_ms);
        let mut plain = slope_world();
        spawn_all(&mut plain, &places);
        assert_eq!(plain.settled_cars(), 6, "each car's settle is kept");
        let first = whole(&plain);
        // The grid again after a drive: the first start's cars, to the last bit
        let mut again = plain.clone();
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        run(&mut again, &mut sab, 1.0);
        assert_ne!(whole(&again), first);
        spawn_all(&mut again, &places);
        assert_eq!(again.settled_cars(), 6, "taken from the kept ones, none settled again");
        assert_eq!(whole(&again), first, "at {speed_ms} m/s: a start again is the first start");
        run(&mut plain, &mut sab, 1.0);
        let driven = whole(&plain);
        for threads in [1, 2, 4] {
            rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(|| {
                let mut w = slope_world();
                let (mut asked, mut left) = (0, places.len());
                while left > 0 {
                    left = w.settle_ahead(&places);
                    asked += 1;
                    assert!(asked <= places.len(), "it comes to an end");
                }
                assert!(w.cars().is_empty(), "no car in the world yet");
                let pool = cfg!(feature = "parallel") && threads > 1;
                assert_eq!(w.settled_cars(), if pool { 6 } else { 0 }, "{threads} threads");
                assert_eq!(asked, if pool { places.len().div_ceil(threads) } else { 1 }, "{threads} threads: one car a thread at a time");
                spawn_all(&mut w, &places);
                assert_eq!(w.settled_cars(), 6);
                assert_eq!(whole(&w), first, "at {speed_ms} m/s on {threads} threads");
                run(&mut w, &mut vec![0u8; SAB_TOTAL_BYTES], 1.0);
                assert_eq!(whole(&w), driven, "at {speed_ms} m/s on {threads} threads, a second on");
            });
        }
    }
}

#[test]
fn a_car_told_something_else_is_settled_anew() {
    type Tell = fn(&mut SimWorld);
    let tells: [(&str, Tell); 15] = [
        ("air", |w| w.set_air_density(1.1)),
        ("wind", |w| w.set_wind(3.0, 1.0)),
        ("water", |w| w.set_water_mm(1.5)),
        ("weather", |w| w.set_weather_json(1, r#"{"waterMm": 0, "wetness": 0, "ambientC": 8}"#).unwrap()),
        ("compound", |w| w.set_tyres_json(1, r#"{"compound": "hard"}"#).unwrap()),
        ("cold tyres", |w| w.set_tyres_json(1, r#"{"coldGarageStart": true}"#).unwrap()),
        ("camber", |w| w.set_tyres_json(1, r#"{"camberDeg": {"front": -1.0, "rear": -1.0}}"#).unwrap()),
        ("setup", |w| {
            let stiffer = ChassisSetup { spring_front_pct: 9.0, ..ChassisSetup::default() };
            w.load_setup_lcs4(1, &encode_chassis_setup_wire_array(&stiffer)).unwrap();
        }),
        ("aero", |w| w.set_aero_json(1, r#"{"packageDeg": [2, 1]}"#).unwrap()),
        ("realism", |w| w.set_sim_realism_json(r#""casual""#).unwrap()),
        ("rules", |w| w.set_overtaking_rules(1, "drs-rear").unwrap()),
        ("circuit", |w| w.load_circuit_json(r#"{"lapLengthM": 4000, "pitLimitKmh": 60}"#).unwrap()),
        ("physics", |w| w.set_physics_model(PhysicsModel::V3)),
        ("ground", |w| w.load_track_lctg(&sloped_lctg(0.03)).unwrap()),
        ("the same ground loaded again", |w| w.load_track_lctg(&sloped_lctg(0.06)).unwrap()),
    ];
    let p = SpawnPlace { car_idx: 1, vehicle_code: VEHICLE_CODE_LC26, x: 1.0, z: 5.0, yaw_rad: 0.02, speed_ms: 0.0 };
    let ground = || {
        let mut w = SimWorld::on_flat_ground();
        w.load_track_lctg(&sloped_lctg(0.06)).unwrap();
        w
    };
    for (what, tell) in tells {
        let mut kept = ground();
        spawn_all(&mut kept, &[p]);
        tell(&mut kept);
        spawn_all(&mut kept, &[p]);
        let mut fresh = ground();
        tell(&mut fresh);
        spawn_all(&mut fresh, &[p]);
        assert_eq!(whole(&kept), whole(&fresh), "told of its {what} between two spawns");
    }
    // A place a hair off, another car, another heading, another speed
    let mut w = ground();
    spawn_all(&mut w, &[p]);
    let others = [
        SpawnPlace { x: 1.0 + 1e-12, ..p },
        SpawnPlace { z: 5.5, ..p },
        SpawnPlace { yaw_rad: 0.0, ..p },
        SpawnPlace { speed_ms: 20.0, ..p },
        SpawnPlace { vehicle_code: VEHICLE_CODE_AMG_GT3, ..p },
    ];
    for (k, o) in others.iter().enumerate() {
        spawn_all(&mut w, &[*o]);
        assert_eq!(w.settled_cars(), k + 2, "{o:?} is settled itself");
    }
    // The same car at another grid place is the same car
    spawn_all(&mut w, &[SpawnPlace { car_idx: 4, ..p }]);
    assert_eq!(w.settled_cars(), others.len() + 1);
}

/// The page gives each converted car a code of its own; a code registered again is still the car it was given last.
#[test]
fn a_code_registered_again_spawns_the_car_it_is_now() {
    const MOD: u32 = 1000;
    let amg: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(lc_sim::config::builtin::builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let car = |mass_kg: f64, fuel_kg: f64, flow: f64, tyres: &str| {
        let mut config = amg.clone();
        config["chassis"]["totalMassKg"] = mass_kg.into();
        format!(r#"{{"config":{config},"garage":{{"fuel_default_kg":{fuel_kg}}},"fuel":{{"fuelFlowKgS":{flow}}},"tyreConstruction":"{tyres}"}}"#)
    };
    let first = car(1365.0, 40.0, 0.03, "radialSlick");
    let ground = || {
        let mut w = SimWorld::on_flat_ground();
        w.load_track_lctg(&sloped_lctg(0.06)).unwrap();
        w
    };
    let p = SpawnPlace { car_idx: 0, vehicle_code: MOD, x: 1.0, z: 5.0, yaw_rad: 0.02, speed_ms: 0.0 };
    let alone = |json: &str| {
        let mut w = ground();
        w.register_car_config_json(MOD, json).unwrap();
        spawn_all(&mut w, &[p]);
        w
    };
    let a = whole(&alone(&first));
    // The next car: another altogether, or another in one thing only
    for (what, json) in [
        ("weight", car(1100.0, 40.0, 0.03, "radialSlick")),
        ("fuel load", car(1365.0, 55.0, 0.03, "radialSlick")),
        ("fuel flow", car(1365.0, 40.0, 0.05, "radialSlick")),
        ("tyres' build", car(1365.0, 40.0, 0.03, "treaded")),
    ] {
        let mut fresh = alone(&json);
        let b = whole(&fresh);
        assert_ne!(a, b, "another {what} is another car");
        // Spawned where the first car's settle is kept
        let mut w = alone(&first);
        assert_eq!(whole(&w), a);
        w.register_car_config_json(MOD, &json).unwrap();
        spawn_all(&mut w, &[p]);
        assert_eq!(whole(&w), b, "another {what}: the first car's settle was taken");
        let (mut sab, mut sab_fresh) = (vec![0u8; SAB_TOTAL_BYTES], vec![0u8; SAB_TOTAL_BYTES]);
        run(&mut w, &mut sab, 1.0);
        run(&mut fresh, &mut sab_fresh, 1.0);
        assert_eq!(whole(&w), whole(&fresh), "another {what}, a second on");
        // Settled ahead as the first car, then registered as the next
        rayon::ThreadPoolBuilder::new().num_threads(2).build().unwrap().install(|| {
            let mut ahead = ground();
            ahead.register_car_config_json(MOD, &first).unwrap();
            assert_eq!(ahead.settle_ahead(&[p]), 0);
            ahead.register_car_config_json(MOD, &json).unwrap();
            spawn_all(&mut ahead, &[p]);
            assert_eq!(whole(&ahead), b, "another {what}, the first settled ahead");
        });
        // ... and the first one again is the first one
        w.register_car_config_json(MOD, &first).unwrap();
        let kept = w.settled_cars();
        spawn_all(&mut w, &[p]);
        assert_eq!((whole(&w), w.settled_cars()), (a.clone(), kept), "the first car after another {what}, from its kept settle");
    }
}

#[test]
fn places_from_the_page_are_read_whole_or_refused() {
    let p = SpawnPlace { car_idx: 3, vehicle_code: 1, x: 1.5, z: -2.0, yaw_rad: 0.1, speed_ms: 0.0 };
    assert_eq!(SpawnPlace::list(&[3.0, 1.0, 1.5, -2.0, 0.1, 0.0]), Ok(vec![p]));
    assert_eq!(SpawnPlace::list(&[]), Ok(vec![]));
    for bad in [&[3.0, 1.0, 1.5][..], &[3.5, 1.0, 0.0, 0.0, 0.0, 0.0], &[-1.0, 1.0, 0.0, 0.0, 0.0, 0.0], &[1.0, f64::NAN, 0.0, 0.0, 0.0, 0.0], &[1.0, 5e9, 0.0, 0.0, 0.0, 0.0]] {
        assert!(SpawnPlace::list(bad).is_err(), "{bad:?}");
    }
    // Places no spawn would take are passed over, and the spawn says why
    let mut w = slope_world();
    let refused = [SpawnPlace { car_idx: MAX_GRID_CARS, ..p }, SpawnPlace { vehicle_code: 77, ..p }, SpawnPlace { x: f64::INFINITY, ..p }];
    rayon::ThreadPoolBuilder::new().num_threads(2).build().unwrap().install(|| assert_eq!(w.settle_ahead(&refused), 0));
    assert_eq!(w.settled_cars(), 0);
    assert!(w.spawn_car(3, 77, 0.0, 0.0, 0.0, 0.0, 0.0).is_err());
}

/// The race over, its cars taken out without seating them: the player's next drive is the same to the last bit, and so
/// is the next race's car at a place one left. With the road's rubber counted the drive agrees to a nanometre too: a car
/// that has left gives its wake trail no pose of its own, so the cars still driving meet the same air either way, and
/// leave the same road (retiring seats a car a hair from where withdrawing leaves it).
#[test]
fn a_withdrawn_car_leaves_the_next_drive_as_a_retired_one_does() {
    let after = |raced: &(SimWorld, Vec<u8>), out: fn(&mut SimWorld, usize)| {
        let (mut w, mut sab) = raced.clone();
        for i in 1..6 {
            out(&mut w, i);
        }
        // (as long as the wake of their last metres stays on the road)
        run(&mut w, &mut sab, 2.5);
        let f = frame(&sab);
        // Behind them on the straight, through where they stand
        let (x, z) = grid_spot(12);
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0.0, z, 0.0, 0.0).unwrap();
        w.enable_ai_driver_on_line(0, 1, r#"{"skill":0.95}"#).unwrap();
        run(&mut w, &mut sab, 12.0);
        assert!(speed(&w, 0) > 20.0, "the player drives on");
        let player = (format!("{:?}", car(&w, 0)), pos(&w, 0), speed(&w, 0));
        let (x, z) = grid_spot(2);
        w.spawn_car(3, VEHICLE_CODE_LC26, x, 0.0, z, 0.0, 0.0).unwrap();
        (player, format!("{:?}", car(&w, 3)), (f.cars.map(|c| c.flags), f.cars_live, f.ai_driven))
    };
    for rubber in [false, true] {
        let mut raced = (field(6, 45.0), vec![0u8; SAB_TOTAL_BYTES]);
        assert!(raced.0.track_evolution.is_some());
        if !rubber {
            raced.0.track_evolution = None;
        }
        run(&mut raced.0, &mut raced.1, 2.0);
        let retired = after(&raced, |w, i| w.retire_car(i).unwrap());
        let withdrawn = after(&raced, |w, i| w.withdraw_car(i).unwrap());
        if rubber {
            let off = withdrawn.0.1.iter().zip(retired.0.1).map(|(a, b)| (a - b).abs()).fold((withdrawn.0.2 - retired.0.2).abs(), f64::max);
            println!("with the rubber counted the drives part by {off:e}");
            assert!(off < 1e-9, "the player's car is {off:e} m or m/s off");
        } else {
            assert!(withdrawn.0.0 == retired.0.0, "the player's car");
            assert!(withdrawn.1 == retired.1, "the next race's car at the place");
        }
        assert_eq!(withdrawn.2, retired.2, "the field's readout");
    }

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut w = field(6, 45.0);
    run(&mut w, &mut sab, 2.0);
    w.withdraw_car(2).unwrap();
    let there = pos(&w, 2);
    assert!(speed(&w, 2) == 0.0);
    // Taken out already: `retire_car` leaves it as it is
    let before = whole(&w);
    w.retire_car(2).unwrap();
    w.withdraw_car(2).unwrap();
    assert_eq!(whole(&w), before);
    run(&mut w, &mut sab, 1.0);
    assert_eq!(pos(&w, 2), there, "it stands where it was");
    assert!(w.withdraw_car(9).is_err(), "no car there");
}

/// Two 300 m straights and two hairpins of 9 m, `width` wide.
fn hairpins(width: f64) -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (300.0, 9.0, 700);
    let length = 2.0 * (ls + PI * rs);
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = f64::from(i) * length / f64::from(m);
            let (x, z) = if u < ls {
                (0.0, u)
            } else if u < ls + PI * rs {
                let a = (u - ls) / rs;
                (rs - rs * det64::cos(a), ls + rs * det64::sin(a))
            } else if u < 2.0 * ls + PI * rs {
                (2.0 * rs, ls - (u - ls - PI * rs))
            } else {
                let a = (u - 2.0 * ls - PI * rs) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

#[test]
fn an_ais_car_is_lent_the_lock_a_hairpin_needs_and_the_players_never() {
    // An AMG GT3 whose wheels turn 9 degrees
    let config = include_str!("../../lc-sim/data/amg_gt3.json");
    let mut json: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(config).unwrap();
    json["chassis"]["maxRoadWheelDeg"] = 9.0.into();
    let code = 900;
    let world = |width: f64, model: PhysicsModel| {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.register_car_config_json(code, &json.to_string()).unwrap();
        w.load_ai_track(hairpins(width));
        for i in 0..2 {
            w.spawn_car(i, code, 0.0, 0.0, 40.0 * i as f64, 0.0, 0.0).unwrap();
        }
        w
    };
    let lock = |w: &SimWorld, i: usize| w.cars()[i].vehicle.max_steer_rad;
    let own = 9.0f64.to_radians();
    let mut w = world(8.0, PhysicsModel::V4);
    for i in 0..2 {
        w.enable_ai_driver_on_line(i, 0, "{}").unwrap();
    }
    // The player's car keeps its own, driven by the AI too; the other has what the widest way round takes at 85 %
    assert_eq!(lock(&w, 0).to_bits(), own.to_bits());
    let (car, plan) = (&w.cars()[1].vehicle, &w.cars()[1].driver.as_ref().unwrap().plan);
    let need = plan.kappa.iter().fold(0.0f64, |m, k| m.max(k.abs())) * car.config.chassis.wheelbase;
    assert!((0.85 * det64::tan(car.max_steer_rad) / need - 1.0).abs() < 1e-9 && car.max_steer_rad > 1.5 * own, "{} rad, needs {need}", car.max_steer_rad);
    let lent = lock(&w, 1);
    // A tool's car at place 0, made one of the field's, is lent the same and runs the field's physics; then not
    let mut tool = w.clone();
    tool.set_field_car(0, true).unwrap();
    tool.enable_ai_driver_on_line(0, 0, "{}").unwrap();
    assert!(tool.cars()[0].ai_lite);
    assert_eq!(lock(&tool, 0).to_bits(), lent.to_bits());
    tool.set_field_car(0, false).unwrap();
    assert!(!tool.cars()[0].ai_lite && tool.cars()[1].ai_lite);
    assert_eq!(lock(&tool, 0).to_bits(), own.to_bits());
    // Put somewhere else, set up anew or on another plan, it still has it
    w.place_car(1, 0.0, 0.0, 100.0, 0.0, 0.0).unwrap();
    assert_eq!(lock(&w, 1).to_bits(), lent.to_bits());
    w.load_setup_lcs4(1, &encode_chassis_setup_wire_array(&ChassisSetup::default())).unwrap();
    assert_eq!(lock(&w, 1).to_bits(), lent.to_bits());
    w.enable_ai_driver_on_line(1, 0, r#"{"gripScale": 0.9}"#).unwrap();
    assert!((lock(&w, 1) / lent - 1.0).abs() < 0.02, "{} rad after {lent}", lock(&w, 1));
    // Handed back, or spawned anew, it has its own
    w.disable_ai_driver(1).unwrap();
    assert_eq!(lock(&w, 1).to_bits(), own.to_bits());
    w.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    w.spawn_car(1, code, 0.0, 0.0, 40.0, 0.0, 0.0).unwrap();
    assert_eq!(lock(&w, 1).to_bits(), own.to_bits());
    // A road wide enough for the car as it is, and V3: its own
    for mut w in [world(60.0, PhysicsModel::V4), world(8.0, PhysicsModel::V3)] {
        w.enable_ai_driver_on_line(1, 0, "{}").unwrap();
        assert_eq!(lock(&w, 1).to_bits(), own.to_bits());
    }
}
