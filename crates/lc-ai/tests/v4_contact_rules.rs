//! A room's race on its host ([`SimWorld::set_contact_rules`]): the pairs that pass through each other, the cars that
//! stand aside.
//!
//! - Two grid cars, or a grid car and a remote body, touch unless either says they pass through each other.
//! - A car standing aside is not stepped, touched, seen or felt in the wheel, and goes on as it was once back.
//! - No rules, or rules that say nothing, are the world as it was, bit for bit; they stand through a race's start.
//! - Bad numbers are refused and change nothing.

use lc_ai::SimWorld;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::{CONTACT_RULES_LEN, MAX_GRID_CARS, REMOTE_ENTRY_F32, REMOTE_FEED_F32, SnapshotRing};
use lc_math::det64;
use lc_sim::abi::{self, CarPoseFrame, InputCommand, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES};
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

/// The rules with `aside` (places) and the pairs `cars` (place, place) and `remotes` (place, slot) passing through.
fn rules(aside: &[usize], cars: &[(usize, usize)], remotes: &[(usize, usize)]) -> [f64; CONTACT_RULES_LEN] {
    let mut m = [0u32; CONTACT_RULES_LEN];
    for &i in aside {
        m[0] |= 1 << i;
    }
    for &(a, b) in cars {
        m[1 + a] |= 1 << b;
    }
    for &(a, k) in remotes {
        m[1 + MAX_GRID_CARS + a] |= 1 << k;
    }
    m.map(f64::from)
}

/// Car 0 at the origin and car 1 on its left, 0.2 m into it, both facing +Z at 20 m/s.
fn side_by_side() -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 1.8, 0.0, 0.0, 0.0, 20.0).unwrap();
    w.start_race(1, 1);
    w
}

fn run(w: &mut SimWorld, steps: u32) -> Vec<u8> {
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    w.step_sab_image(&mut sab, steps).unwrap();
    sab
}

/// A remote body in slot `k`, standing at (x, z), 0.2 m into whoever is 1.8 m to its right.
fn remote(w: &SimWorld, k: usize, x: f32, z: f32, speed: f32) -> Vec<f32> {
    let mut f = vec![0.0; REMOTE_FEED_F32];
    #[allow(clippy::cast_possible_truncation)]
    let y = w.cars()[0].vehicle.position.y as f32;
    f[k * REMOTE_ENTRY_F32..(k + 1) * REMOTE_ENTRY_F32].copy_from_slice(&[9.0, x, y, z, 0.0, 1.0, 0.0, 0.0, speed, 0.0, 2.3, 1.0, 0.0, 1300.0, 2000.0, 0.0]);
    f
}

#[test]
fn a_pair_of_grid_cars_touches_unless_either_passes_through_the_other() {
    let mut solid = side_by_side();
    run(&mut solid, 20);
    assert!(solid.cars()[0].contact_steps > 0 && solid.cars()[1].contact_steps > 0);
    for pair in [(0, 1), (1, 0)] {
        let mut w = side_by_side();
        w.set_contact_rules(&rules(&[], &[pair], &[])).unwrap();
        run(&mut w, 20);
        assert_eq!((w.cars()[0].contact_steps, w.cars()[1].contact_steps, w.incident_count()), (0, 0, 0), "{pair:?}");
        // Solid again from the next step
        w.set_contact_rules(&[]).unwrap();
        run(&mut w, 1);
        assert!(w.cars()[0].contact, "{pair:?}");
    }
    // Another pair's rule is not theirs
    let mut w = side_by_side();
    w.set_contact_rules(&rules(&[], &[(0, 2), (1, 3)], &[(0, 1), (1, 0)])).unwrap();
    run(&mut w, 20);
    assert!(w.cars()[0].contact_steps > 0);
}

#[test]
fn a_remote_car_passes_through_the_places_that_say_so_only() {
    let hit = |r: &[f64]| {
        let mut w = SimWorld::on_flat_ground();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 3.6, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.start_race(1, 1);
        w.set_contact_rules(r).unwrap();
        // Between the two, 0.2 m into both
        let f = remote(&w, 4, 1.8, 0.0, 0.0);
        w.set_remote_cars(&f).unwrap();
        run(&mut w, 1);
        (w.cars()[0].contact, w.cars()[1].contact)
    };
    assert_eq!(hit(&[]), (true, true));
    assert_eq!(hit(&rules(&[], &[], &[(0, 4)])), (false, true));
    assert_eq!(hit(&rules(&[], &[], &[(1, 4)])), (true, false));
    assert_eq!(hit(&rules(&[], &[], &[(0, 4), (1, 4)])), (false, false));
    assert_eq!(hit(&rules(&[], &[], &[(0, 3)])), (true, true));
    assert_eq!(hit(&rules(&[1], &[], &[])), (true, false));
}

#[test]
fn a_car_standing_aside_waits_out_of_reach_and_goes_on_as_it_was() {
    let mut w = side_by_side();
    // On its line at speed first, on its own
    w.set_contact_rules(&rules(&[], &[(0, 1)], &[])).unwrap();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut cmd = InputCommand::zeroed();
    cmd.throttle = 0.4;
    cmd.steer = 0.05;
    cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
    w.step_sab_image(&mut sab, 200).unwrap();
    let felt = |sab: &[u8]| sab[SAB_FFB_RING_OFFSET..SAB_FFB_RING_OFFSET + 200].iter().any(|&b| b != 0);
    assert!(felt(&sab));
    let was = w.cars()[0].vehicle.clone();
    let odometer = w.cars()[0].odometer_m;
    let other_z = w.cars()[1].vehicle.position.z;

    w.set_contact_rules(&rules(&[0], &[], &[])).unwrap();
    // A body dropped on it, and the other car running on through it
    #[allow(clippy::cast_possible_truncation)]
    let f = remote(&w, 0, was.position.x as f32 + 1.8, was.position.z as f32, 0.0);
    w.set_remote_cars(&f).unwrap();
    w.step_sab_image(&mut sab, 50).unwrap();
    let c = &w.cars()[0];
    assert_eq!((c.vehicle.position, c.vehicle.velocity, c.vehicle.quaternion), (was.position, was.velocity, was.quaternion));
    assert_eq!((c.contact_steps, c.odometer_m.to_bits()), (0, odometer.to_bits()));
    assert!(w.cars()[1].vehicle.position.z > other_z + 1.0, "the others go on");
    // Its pose stands still, whatever speed it has to go on with
    let pose = CarPoseFrame::read_le(&sab[abi::sab_pose_offset(0, 0)..]);
    assert_eq!((pose.vel, pose.yaw_rate.to_bits()), ([0.0; 3], 0));
    // No force in a wheel nobody drives
    assert!(!felt(&sab));

    // Back: from where it was, at the speed it had
    w.set_contact_rules(&rules(&[], &[(0, 1)], &[(0, 0)])).unwrap();
    w.step_sab_image(&mut sab, 1).unwrap();
    let v = &w.cars()[0].vehicle;
    assert!((v.position.z - was.position.z - was.velocity.z * 0.002).abs() < 1e-3, "{} from {}", v.position.z, was.position.z);
    assert!((v.speed_ms() - was.speed_ms()).abs() < 0.1);
}

/// Two straights of 400 m along Z, joined by half circles of 80 m.
fn stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (400.0, 80.0, 420);
    let length = 2.0 * ls + 2.0 * PI * rs;
    let arc = PI * rs;
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = f64::from(i) * length / f64::from(m);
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

#[test]
fn nobody_sees_a_car_standing_aside() {
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(stadium());
    // A quick car 20 m behind another
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 160.0, 0.0, 30.0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 180.0, 0.0, 30.0).unwrap();
    w.start_race(1, 1);
    run(&mut w, 1);
    assert!(!w.cars()[1].clear_behind, "a quick car behind it");
    let seen = w.car_projections()[0];
    assert!(seen.lateral_m.is_finite() && seen.speed_ms > 20.0);
    w.set_contact_rules(&rules(&[0], &[], &[])).unwrap();
    run(&mut w, 1);
    assert!(w.cars()[1].clear_behind);
    let unseen = w.car_projections()[0];
    assert!(unseen.lateral_m.is_infinite() && unseen.speed_ms == 0.0);
}

#[test]
fn no_rules_change_nothing_and_a_start_keeps_them() {
    let after = |f: &dyn Fn(&mut SimWorld)| {
        let mut w = side_by_side();
        f(&mut w);
        run(&mut w, 100);
        w.state_sha256_hex()
    };
    let plain = after(&|_| {});
    assert_eq!(plain, after(&|w| w.set_contact_rules(&rules(&[], &[], &[])).unwrap()));
    assert_eq!(plain, after(&|w| {
        w.set_contact_rules(&rules(&[1], &[(0, 1)], &[])).unwrap();
        w.set_contact_rules(&[]).unwrap();
    }));
    assert_ne!(plain, after(&|w| w.set_contact_rules(&rules(&[], &[(0, 1)], &[])).unwrap()));
    let mut w = side_by_side();
    w.set_contact_rules(&rules(&[1], &[], &[])).unwrap();
    w.start_race(1, 2);
    assert!(w.contact_rules().is_some_and(|r| r.aside(1)));
}

#[test]
fn rules_go_with_a_snapshot_and_bad_ones_are_refused() {
    let mut w = side_by_side();
    let r = rules(&[2], &[(0, 1), (5, 19)], &[(3, 18)]);
    w.set_contact_rules(&r).unwrap();
    let mut ring = SnapshotRing::new(1);
    ring.save(0, &w).unwrap();
    let kept = *w.contact_rules().unwrap();
    assert!(kept.aside(2) && kept.apart(1, 0) && kept.apart(19, 5) && kept.apart_from_remote(3, 18) && !kept.apart(0, 3));
    let mut bad = [r, r, r, r];
    bad[0][0] = f64::from(1u32 << MAX_GRID_CARS);
    bad[1][1] = -1.0;
    bad[2][3] = 0.5;
    bad[3][CONTACT_RULES_LEN - 1] = f64::NAN;
    for b in &bad {
        assert!(w.set_contact_rules(b).is_err());
    }
    assert!(w.set_contact_rules(&r[1..]).is_err());
    assert_eq!(w.contact_rules(), Some(&kept));
    w.set_contact_rules(&[]).unwrap();
    ring.restore(0, &mut w).unwrap();
    assert_eq!(w.contact_rules(), Some(&kept));
}
