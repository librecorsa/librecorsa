//! Online: the other players' cars as kinematic bodies against car 0 ([`SimWorld::set_remote_cars`]).
//!
//! - A body moves on from its packet by its velocity and turns by its yaw rate (+ right on the wire).
//! - An absurd entry is no body: tag, finiteness and every bound.
//! - A body that overlaps car 0 pushes car 0 away, never moves itself, logs one incident per episode as `32 + slot`,
//!   and a new tag in the slot is a new peer with a new episode.
//! - What one remote hands car 0 is held to TS's per-frame caps per 1/60 s.
//! - A body is gone 0.25 s after its data was taken.
//! - The latched feeds, recorded, replay a run bit for bit.

use lc_ai::SimWorld;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::{MAX_REMOTE_CARS, PitState, REMOTE_ENTRY_F32, REMOTE_FEED_F32, REMOTE_INCIDENT_BASE, RemoteBody, SnapshotRing};
use lc_math::det64;
use lc_sim::abi::{self, FieldFrame, SAB_TOTAL_BYTES};
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use serde_json::{Value, json};

struct Entry {
    tag: f32,
    pos: [f32; 3],
    fwd: [f32; 2],
    vel: [f32; 3],
    yaw_rate_right: f32,
    age_s: f32,
}

impl Entry {
    fn at(tag: f32, pos: [f32; 3]) -> Self {
        Self { tag, pos, fwd: [0.0, 1.0], vel: [0.0; 3], yaw_rate_right: 0.0, age_s: 0.0 }
    }

    fn f32s(&self) -> [f32; REMOTE_ENTRY_F32] {
        let (p, f, v) = (self.pos, self.fwd, self.vel);
        [self.tag, p[0], p[1], p[2], f[0], f[1], v[0], v[1], v[2], self.yaw_rate_right, 2.3, 1.0, 0.0, 1300.0, 2000.0, self.age_s]
    }
}

fn feed(entries: &[(usize, &Entry)]) -> Vec<f32> {
    let mut f = vec![0.0; REMOTE_FEED_F32];
    for (k, e) in entries {
        f[k * REMOTE_ENTRY_F32..(k + 1) * REMOTE_ENTRY_F32].copy_from_slice(&e.f32s());
    }
    f
}

/// Car 0, an AMG GT3, standing at the origin facing +Z (its left is +X); its centre's height.
fn world() -> (SimWorld, f32) {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w.start_race(1, 1);
    #[allow(clippy::cast_possible_truncation)]
    let y = w.cars()[0].vehicle.position.y as f32;
    (w, y)
}

fn bodies(w: &SimWorld) -> [Option<RemoteBody>; MAX_REMOTE_CARS] {
    *w.remote_cars().unwrap().bodies()
}

#[test]
fn a_body_moves_on_by_its_velocity_and_turns_right_with_a_positive_yaw_rate() {
    let b = RemoteBody { tag: 1, pos: [10.0, 0.5, 20.0], fwd: [0.0, 1.0], vel: [3.0, 0.0, 40.0], yaw_rate_right: 1.0, ..RemoteBody::default() };
    let (p, f) = b.at(0.1);
    assert!((p[0] - 10.3).abs() < 1e-12 && (p[2] - 24.0).abs() < 1e-12 && (p[1] - 0.5).abs() < 1e-12);
    // Facing +Z, its left is +X: turning right swings the nose to −X by 0.1 rad
    assert!((f[0] + det64::sin(0.1)).abs() < 1e-12, "{f:?}");
    assert!((f[1] - det64::cos(0.1)).abs() < 1e-12, "{f:?}");
    let (_, f) = RemoteBody { yaw_rate_right: -1.0, ..b }.at(0.1);
    assert!(f[0] > 0.0);
}

#[test]
fn an_absurd_entry_is_no_body() {
    let (mut w, y) = world();
    let ok = Entry::at(7.0, [3.0, y, 0.0]);
    let bad: Vec<Entry> = vec![
        Entry { tag: 0.0, ..Entry::at(0.0, [3.0, y, 0.0]) },
        Entry::at(1.5, [3.0, y, 0.0]),
        Entry::at(16_777_216.0, [3.0, y, 0.0]),
        Entry::at(-3.0, [3.0, y, 0.0]),
        Entry { pos: [f32::NAN, y, 0.0], ..Entry::at(1.0, [0.0; 3]) },
        Entry { vel: [0.0, 0.0, 151.0], ..Entry::at(1.0, [3.0, y, 0.0]) },
        Entry { yaw_rate_right: 11.0, ..Entry::at(1.0, [3.0, y, 0.0]) },
        Entry { fwd: [0.0, 0.5], ..Entry::at(1.0, [3.0, y, 0.0]) },
        Entry { age_s: -0.001, ..Entry::at(1.0, [3.0, y, 0.0]) },
        Entry { age_s: 0.3, ..Entry::at(1.0, [3.0, y, 0.0]) },
        Entry::at(1.0, [200_000.0, y, 0.0]),
    ];
    for (i, e) in bad.iter().enumerate() {
        w.set_remote_cars(&feed(&[(0, &ok), (5, e)])).unwrap();
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        w.step_sab_image(&mut sab, 1).unwrap();
        let b = bodies(&w);
        assert!(b[0].is_some(), "entry {i}: the sane one stays");
        assert!(b[5].is_none(), "entry {i} is no body");
    }
    // A box or a mass out of range
    for (at, x) in [(10, 9.0), (11, 0.1), (12, 3.0), (13, 10.0), (14, 1.0e6)] {
        let mut f = feed(&[(2, &ok)]);
        f[2 * REMOTE_ENTRY_F32 + at] = x;
        w.set_remote_cars(&f).unwrap();
        w.step_sab_image(&mut vec![0u8; SAB_TOTAL_BYTES], 1).unwrap();
        assert!(bodies(&w)[2].is_none(), "field {at} = {x}");
    }
    // A forward near unit length is made unit
    let e = Entry { fwd: [0.0, 1.05], ..ok };
    w.set_remote_cars(&feed(&[(0, &e)])).unwrap();
    w.step_sab_image(&mut vec![0u8; SAB_TOTAL_BYTES], 1).unwrap();
    assert!((bodies(&w)[0].unwrap().fwd[1] - 1.0).abs() < 1e-15);
    assert!(w.set_remote_cars(&[0.0; 10]).is_err());
}

#[test]
fn a_body_pushes_car_0_away_and_logs_one_incident_per_episode() {
    let (mut w, y) = world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.step_sab_image(&mut sab, 50).unwrap();
    let x0 = w.cars()[0].vehicle.position.x;
    // A car on car 0's left, 0.2 m into it, closing at 3 m/s
    let e = Entry { vel: [-3.0, 0.0, 0.0], ..Entry::at(42.0, [1.8, y, 0.0]) };
    w.set_remote_cars(&feed(&[(4, &e)])).unwrap();
    let n0 = w.incident_count();
    w.step_sab_image(&mut sab, 1).unwrap();
    let car = &w.cars()[0].vehicle;
    assert!(car.velocity.x < -0.5, "pushed to its right: {}", car.velocity.x);
    assert!(car.position.x < x0, "{} vs {x0}", car.position.x);
    // The body is never moved
    assert_eq!(bodies(&w)[4].unwrap().pos[0], f64::from(1.8f32));
    let last = w.incidents().last().copied().unwrap();
    assert_eq!(w.incident_count(), n0 + 1);
    assert_eq!((last.a, last.b), (0, REMOTE_INCIDENT_BASE + 4));
    // Held there by fresh packets: still one episode
    for _ in 0..20 {
        w.set_remote_cars(&feed(&[(4, &Entry { pos: [1.8 + (w.cars()[0].vehicle.position.x - x0) as f32, y, 0.0], ..e })])).unwrap();
        w.step_sab_image(&mut sab, 8).unwrap();
    }
    assert_eq!(w.incident_count(), n0 + 1);
    // Another peer in that slot, closing faster than car 0 now moves away, is a new episode
    let x = w.cars()[0].vehicle.position.x as f32;
    w.set_remote_cars(&feed(&[(4, &Entry { tag: 43.0, pos: [x + 1.8, y, 0.0], vel: [-9.0, 0.0, 0.0], ..e })])).unwrap();
    w.step_sab_image(&mut sab, 1).unwrap();
    assert_eq!(w.incident_count(), n0 + 2);
}

#[test]
fn what_one_remote_hands_car_0_is_held_to_the_per_frame_caps() {
    let (mut w, y) = world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.step_sab_image(&mut sab, 50).unwrap();
    let v0 = w.cars()[0].vehicle.velocity.x;
    // A heavy car ramming car 0's side at 40 m/s, kept there
    let e = Entry { vel: [-40.0, 0.0, 0.0], ..Entry::at(9.0, [1.7, y, 0.0]) };
    let mut f = feed(&[(0, &e)]);
    f[13] = 3000.0;
    w.set_remote_cars(&f).unwrap();
    // One frame (8 steps): the full bucket (6 m/s) and 8 steps' refill of it at 6 m/s per 1/60 s
    w.step_sab_image(&mut sab, 8).unwrap();
    let dv = (w.cars()[0].vehicle.velocity.x - v0).abs();
    let cap = 6.0 + 6.0 * 60.0 * 0.002 * 8.0;
    assert!(dv > 5.0, "{dv}");
    assert!(dv <= cap + 0.2, "{dv} > {cap}");
}

#[test]
fn a_body_is_gone_a_quarter_second_after_its_data_was_taken() {
    let (mut w, y) = world();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.step_sab_image(&mut sab, 50).unwrap();
    let e = Entry { age_s: 0.2, ..Entry::at(5.0, [1.6, y, 0.0]) };
    w.set_remote_cars(&feed(&[(0, &e)])).unwrap();
    let mut touching = Vec::new();
    for _ in 0..40 {
        let c0 = w.cars()[0].contact_steps;
        w.step_sab_image(&mut sab, 1).unwrap();
        touching.push(w.cars()[0].contact_steps > c0);
    }
    assert!(touching[..24].iter().all(|&t| t), "{touching:?}");
    assert!(touching[26..].iter().all(|&t| !t), "{touching:?}");
}

#[test]
fn recorded_feeds_replay_a_run_bit_for_bit() {
    let (mut a, y) = world();
    let mut b = a.clone();
    a.record_remote_cars(true);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut hashes = Vec::new();
    for i in 0..30u8 {
        let x = 1.5 + 0.05 * f32::from(i % 7);
        let e = Entry { vel: [-2.0, 0.0, 1.0], yaw_rate_right: 0.3, age_s: 0.01 * f32::from(i % 4), ..Entry::at(1.0 + f32::from(i / 10), [x, y, 0.4]) };
        a.set_remote_cars(&feed(&[(i as usize % 3, &e)])).unwrap();
        a.step_sab_image(&mut sab, 8).unwrap();
        hashes.push(a.state_sha256_hex());
    }
    let log = a.record_remote_cars(false).unwrap();
    assert_eq!(log.len(), 30);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut replay = Vec::new();
    for (step, bodies) in &log {
        while b.steps() < *step {
            b.step_sab_image(&mut sab, 1).unwrap();
        }
        b.apply_remote_cars(bodies);
        b.step_sab_image(&mut sab, 8).unwrap();
        replay.push(b.state_sha256_hex());
    }
    assert_eq!(hashes, replay);
    assert!(a.incident_count() > 0);
}

fn stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (460.0, 80.0, 480);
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

fn stadium_pit_lane_json() -> String {
    let smooth = |t: f64| {
        let u = t.clamp(0.0, 1.0);
        u * u * (3.0 - 2.0 * u)
    };
    let mut pts: Vec<(f64, f64)> = Vec::new();
    for i in 0..=200 {
        let z = 20.0 + f64::from(i) * 2.0;
        let x = if z < 70.0 {
            -14.0 * smooth((z - 20.0) / 50.0)
        } else if z <= 350.0 {
            -14.0
        } else {
            -14.0 * (1.0 - smooth((z - 350.0) / 70.0))
        };
        pts.push((x, z));
    }
    let mut cum = vec![0.0_f64; pts.len()];
    for i in 1..pts.len() {
        let dx = pts[i].0 - pts[i - 1].0;
        let dz = pts[i].1 - pts[i - 1].1;
        cum[i] = cum[i - 1] + (dx * dx + dz * dz).sqrt();
    }
    let m_at_z = |z_target: f64| -> f64 {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let idx = (((z_target - 20.0) / 2.0).round() as usize).min(pts.len() - 1);
        cum[idx]
    };
    let path: Vec<Value> = pts.iter().zip(&cum).map(|(&(x, z), &m)| json!({"m": m, "x": x, "y": 0.0, "z": z})).collect();
    let box_a_m = m_at_z(170.0);
    json!({
        "entryS": 20.0,
        "exitS": 390.0,
        "leaveM": 0.0,
        "rejoinM": m_at_z(390.0),
        "limitKmh": 60.0,
        "limitStartM": m_at_z(80.0),
        "limitEndM": m_at_z(340.0),
        "path": path,
        "boxes": [
            {"x": -17.0, "y": 0.0, "z": 170.0, "yawRad": 0.0, "laneM": box_a_m, "offsetM": 3.0},
        ],
    })
    .to_string()
}

#[test]
fn field_ai_perceives_and_avoids_stopped_remote_car_ahead() {
    let mut base = SimWorld::on_flat_ground();
    base.load_ai_track(stadium());
    base.spawn_car(0, VEHICLE_CODE_AMG_GT3, 160.0, 0.0, 200.0, core::f64::consts::PI, 0.0).unwrap();
    base.retire_car(0).unwrap();
    base.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 40.0, 0.0, 35.0).unwrap();
    base.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    base.start_race(1, 1);
    #[allow(clippy::cast_possible_truncation)]
    let y = base.cars()[1].vehicle.position.y as f32;

    let mut with_remote = base.clone();
    let blocker = Entry::at(11.0, [0.0, y, 160.0]);
    let mut sab_base = vec![0u8; SAB_TOTAL_BYTES];
    let mut sab_rem = vec![0u8; SAB_TOTAL_BYTES];

    let mut max_abs_x_base = 0.0_f64;
    let mut max_abs_x_rem = 0.0_f64;
    let mut saw_traffic_cap = false;
    let mut passed_blocker = false;

    for _ in 0..750 {
        with_remote.set_remote_cars(&feed(&[(2, &blocker)])).unwrap();
        base.step_sab_image(&mut sab_base, 8).unwrap();
        with_remote.step_sab_image(&mut sab_rem, 8).unwrap();
        assert_eq!(with_remote.car_projections().len(), with_remote.cars().len(), "car_projections exposes only grid slots");
        let c_base = &base.cars()[1];
        let c_rem = &with_remote.cars()[1];
        if c_base.vehicle.position.z <= 180.0 {
            max_abs_x_base = max_abs_x_base.max(c_base.vehicle.position.x.abs());
        }
        max_abs_x_rem = max_abs_x_rem.max(c_rem.vehicle.position.x.abs());
        if c_rem.driver.as_ref().is_some_and(|d| d.traffic_cap_ms.is_finite()) {
            saw_traffic_cap = true;
        }
        if c_rem.vehicle.position.z > 180.0 {
            passed_blocker = true;
            break;
        }
    }

    let c_rem = &with_remote.cars()[1];
    assert!(
        passed_blocker,
        "field AI car never reached past the stopped remote car: pos=({:.2}, {:.2}), speed={:.2}, max_x={max_abs_x_rem:.2}, saw_cap={saw_traffic_cap}, incidents={}",
        c_rem.vehicle.position.x,
        c_rem.vehicle.position.z,
        c_rem.vehicle.speed_ms(),
        with_remote.incident_count(),
    );
    assert_eq!(with_remote.incident_count(), 0, "field AI should pass stopped remote car cleanly without colliding");
    assert!(max_abs_x_base < 0.6, "baseline car stayed near centerline: {max_abs_x_base:.2}");
    assert!(
        max_abs_x_rem > 1.8 || saw_traffic_cap,
        "field AI should steer around or slow for the stopped remote car: max_x={max_abs_x_rem:.2}, saw_cap={saw_traffic_cap}"
    );
}

#[test]
fn field_ai_collides_with_remote_car_respects_budget_and_snapshot_restore() {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, -30.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w.start_race(1, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.step_sab_image(&mut sab, 50).unwrap();

    #[allow(clippy::cast_possible_truncation)]
    let y1 = w.cars()[1].vehicle.position.y as f32;
    let x0_before = w.cars()[0].vehicle.position.x;
    let x1_before = w.cars()[1].vehicle.position.x;

    // Remote car in slot k = 6 overlaps field car (slot 1) on its left, closing at 3 m/s
    let k = 6usize;
    let e = Entry { vel: [-3.0, 0.0, 0.0], ..Entry::at(77.0, [1.8, y1, 0.0]) };
    w.set_remote_cars(&feed(&[(k, &e)])).unwrap();
    w.step_sab_image(&mut sab, 1).unwrap();

    assert!(w.cars()[1].vehicle.velocity.x < -0.5, "slot 1 pushed right: {}", w.cars()[1].vehicle.velocity.x);
    assert!(w.cars()[1].vehicle.position.x < x1_before, "slot 1 displaced");
    assert!((w.cars()[0].vehicle.position.x - x0_before).abs() < 1e-3, "car 0 untouched");

    // Incident recorded in ring and in FieldFrame as (car_a = 1, car_b = 32 + k, kind = 0)
    assert_eq!(w.incident_count(), 1);
    let last = w.incidents().last().copied().unwrap();
    assert_eq!((last.a, last.b), (1, REMOTE_INCIDENT_BASE + 6));
    let field = FieldFrame::read_le(&sab[abi::sab_field_offset(0)..]);
    assert_eq!(field.incident_total, 1);
    let inc = field.incidents[0];
    assert_eq!((inc.car_a, inc.car_b, inc.kind), (1, REMOTE_INCIDENT_BASE + 6, 0));
    assert!(inc.impact_ms > 0.5);

    // Snapshot save/restore preserves expanded per-slot RemoteCars contact state bit-identically
    let mut ring = SnapshotRing::new(4);
    ring.save(0, &w).unwrap();
    let snap_hash = w.state_sha256_hex();
    let mut sab_a = vec![0u8; SAB_TOTAL_BYTES];
    for step_idx in 0..4u8 {
        #[allow(clippy::cast_possible_truncation)]
        let x = w.cars()[1].vehicle.position.x as f32 + 1.8;
        let fresh = Entry { pos: [x, y1, 0.0], vel: [-3.0 - f32::from(step_idx) * 0.2, 0.0, 0.0], ..e };
        w.set_remote_cars(&feed(&[(k, &fresh)])).unwrap();
        w.step_sab_image(&mut sab_a, 8).unwrap();
    }
    let after_a = w.state_sha256_hex();
    assert_eq!(w.incident_count(), 1, "still one episode for slot 1");

    ring.restore(0, &mut w).unwrap();
    assert_eq!(w.state_sha256_hex(), snap_hash);
    let mut sab_b = vec![0u8; SAB_TOTAL_BYTES];
    for step_idx in 0..4u8 {
        #[allow(clippy::cast_possible_truncation)]
        let x = w.cars()[1].vehicle.position.x as f32 + 1.8;
        let fresh = Entry { pos: [x, y1, 0.0], vel: [-3.0 - f32::from(step_idx) * 0.2, 0.0, 0.0], ..e };
        w.set_remote_cars(&feed(&[(k, &fresh)])).unwrap();
        w.step_sab_image(&mut sab_b, 8).unwrap();
    }
    assert_eq!(w.state_sha256_hex(), after_a, "snapshot restore replays slot-1 remote contact bit-identically");

    // Per-slot budget cap on slot 1 does not leak into car 0's budget
    let mut bw = SimWorld::on_flat_ground();
    bw.spawn_car(0, VEHICLE_CODE_AMG_GT3, -30.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    bw.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    bw.start_race(1, 1);
    bw.step_sab_image(&mut sab, 50).unwrap();
    #[allow(clippy::cast_possible_truncation)]
    let by = bw.cars()[1].vehicle.position.y as f32;
    let v1_0 = bw.cars()[1].vehicle.velocity.x;
    let ram = Entry { vel: [-40.0, 0.0, 0.0], ..Entry::at(99.0, [1.7, by, 0.0]) };
    let mut f = feed(&[(0, &ram)]);
    f[13] = 3000.0;
    bw.set_remote_cars(&f).unwrap();
    bw.step_sab_image(&mut sab, 8).unwrap();
    let dv1 = (bw.cars()[1].vehicle.velocity.x - v1_0).abs();
    let cap = 6.0 + 6.0 * 60.0 * 0.002 * 8.0;
    assert!(dv1 > 5.0, "{dv1}");
    assert!(dv1 <= cap + 0.2, "{dv1} > {cap}");
}

#[test]
fn pit_lane_cars_skip_remote_contacts() {
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(stadium());
    w.load_pit_lane_json(&stadium_pit_lane_json()).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 160.0, 0.0, 200.0, core::f64::consts::PI, 0.0).unwrap();
    w.retire_car(0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 10.0, 0.0, 20.0).unwrap();
    w.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    w.start_race(1, 1);
    w.ai_pit_request(1, 0, r#"{"compound":"medium","serviceS":2.5,"repair":false,"fuelKg":0.0}"#).unwrap();

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut tested_in_lane = false;
    let mut tested_in_box = false;

    for _ in 0..4000 {
        w.step_sab_image(&mut sab, 5).unwrap();
        let pit_state = w.cars()[1].pit.state;
        if pit_state == PitState::InLane && !tested_in_lane {
            let p = w.cars()[1].vehicle.position;
            #[allow(clippy::cast_possible_truncation)]
            let e = Entry { vel: [-5.0, 0.0, 0.0], ..Entry::at(51.0, [p.x as f32 + 0.5, p.y as f32, p.z as f32]) };
            w.set_remote_cars(&feed(&[(1, &e)])).unwrap();
            w.step_sab_image(&mut sab, 10).unwrap();
            assert_eq!(w.cars()[1].pit.state, PitState::InLane);
            assert!(!w.cars()[1].contact, "InLane car must skip remote contacts");
            assert_eq!(w.cars()[1].contact_steps, 0);
            assert_eq!(w.incident_count(), 0);
            // Clear feed so it doesn't interfere after exit
            w.set_remote_cars(&feed(&[])).unwrap();
            tested_in_lane = true;
        }
        if pit_state == PitState::InBox && !tested_in_box {
            let p = w.cars()[1].vehicle.position;
            #[allow(clippy::cast_possible_truncation)]
            let e = Entry { vel: [-5.0, 0.0, 0.0], ..Entry::at(52.0, [p.x as f32 + 0.5, p.y as f32, p.z as f32]) };
            w.set_remote_cars(&feed(&[(1, &e)])).unwrap();
            w.step_sab_image(&mut sab, 10).unwrap();
            assert_eq!(w.cars()[1].pit.state, PitState::InBox);
            assert!(!w.cars()[1].contact, "InBox car must skip remote contacts");
            assert_eq!(w.cars()[1].contact_steps, 0);
            assert_eq!(w.incident_count(), 0);
            tested_in_box = true;
            break;
        }
    }

    assert!(tested_in_lane, "car 1 never reached PitState::InLane");
    assert!(tested_in_box, "car 1 never reached PitState::InBox");
}
