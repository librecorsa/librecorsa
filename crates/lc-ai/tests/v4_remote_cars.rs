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
use lc_ai::world::{MAX_REMOTE_CARS, REMOTE_ENTRY_F32, REMOTE_FEED_F32, REMOTE_INCIDENT_BASE, RemoteBody};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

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
