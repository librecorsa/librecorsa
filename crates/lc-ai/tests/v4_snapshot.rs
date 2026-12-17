//! Flashback: a [`SnapshotRing`] of whole worlds the page saves into and restores from by slot.
//!
//! - A restored world steps on bit for bit as the original did from the saved step, with every car driven, a hold,
//!   a retirement, a field command and contact in it; a slot restores any number of times.
//! - The bytes one 20-car snapshot takes on the heap (this binary's allocator counts them), and so what the page's
//!   140-slot tiered ring costs.
//! - Empty and out-of-range slots are refused and change nothing.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::{FieldTargets, SnapshotRing};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};

struct Counting;

static BYTES: AtomicUsize = AtomicUsize::new(0);

/// One test at a time: they share the byte count.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn serial() -> std::sync::MutexGuard<'static, ()> {
    ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

// SAFETY: forwards every call to the system allocator unchanged; only counts bytes asked for.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        BYTES.fetch_add(layout.size(), Ordering::SeqCst);
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        BYTES.fetch_add(layout.size(), Ordering::SeqCst);
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        BYTES.fetch_add(new_size.saturating_sub(layout.size()), Ordering::SeqCst);
        // SAFETY: as above.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: as above.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

/// A stadium of `straight` m straights and 80 m radius ends, 14 m wide, sampled every 2 m.
fn stadium(straight: f64) -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let rs = 80.0;
    let length = 2.0 * straight + 2.0 * PI * rs;
    let arc = PI * rs;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let m = (length / 2.0) as usize;
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < straight {
                (0.0, u)
            } else if u < straight + arc {
                let a = (u - straight) / rs;
                (rs - rs * det64::cos(a), straight + rs * det64::sin(a))
            } else if u < 2.0 * straight + arc {
                (2.0 * rs, straight - (u - straight - arc))
            } else {
                let a = (u - 2.0 * straight - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

/// 20 cars on the grid at 30 m/s, every one driven on line 1, with a field command, a hold and a retirement to come.
fn race(straight: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    let track = stadium(straight);
    let len = track.length_m;
    w.load_ai_track(track);
    w.init_track_evolution(len, 30.0);
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let line: Vec<f64> = (0..(len / 10.0) as usize).flat_map(|k| [k as f64 * 10.0, 0.8]).collect();
    w.load_ai_line(1, &line).unwrap();
    for i in 0..MAX_GRID_CARS {
        #[allow(clippy::cast_precision_loss)]
        let (row, col) = ((i / 2) as f64, (i % 2) as f64);
        let code = if i % 2 == 0 { VEHICLE_CODE_AMG_GT3 } else { VEHICLE_CODE_LC26 };
        w.spawn_car(i, code, (col - 0.5) * 4.0, 0.0, straight - 20.0 - row * 8.0, 0.0, 30.0).unwrap();
        w.enable_ai_driver_on_line(i, 1, r#"{"skill":0.97,"aggression":0.6}"#).unwrap();
    }
    w.start_race(3, 1);
    w
}

fn run(w: &mut SimWorld, sab: &mut [u8], batches: usize) -> Vec<String> {
    (0..batches)
        .map(|_| {
            w.step_sab_image(sab, 50).unwrap();
            w.state_sha256_hex()
        })
        .collect()
}

#[test]
fn a_restored_world_steps_on_bit_for_bit_and_a_slot_restores_again() {
    let _one = serial();
    let mut w = race(300.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    run(&mut w, &mut sab, 20);
    let mut t = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    t.cap_ms[3] = 25.0;
    t.line_bias_m[5] = -2.0;
    w.apply_field_command(&t);
    w.set_car_hold(7, 2, 0).unwrap();
    w.retire_car(9).unwrap();
    run(&mut w, &mut sab, 4);
    w.set_car_hold(7, 0, 120).unwrap();

    let mut ring = SnapshotRing::new(140);
    assert_eq!(ring.capacity(), 140);
    let saved = ring.save(37, &w).unwrap();
    assert_eq!(saved, w.steps());
    let digest = w.state_sha256_hex();
    let ahead = run(&mut w, &mut sab, 30);
    assert!(w.incident_count() > 0 || w.cars().iter().any(|c| c.contact_steps > 0), "a race with contact in it");
    for round in 0..2 {
        assert_eq!(ring.restore(37, &mut w).unwrap(), saved);
        assert_eq!(w.state_sha256_hex(), digest, "round {round}: the saved world");
        let again = run(&mut w, &mut sab, 30);
        assert_eq!(again, ahead, "round {round}: the same steps from the restore");
    }
}

#[test]
fn bad_slots_are_refused_and_change_nothing() {
    let _one = serial();
    let mut w = race(300.0);
    let mut ring = SnapshotRing::new(4);
    assert!(ring.restore(0, &mut w).is_err(), "empty");
    assert!(ring.restore(4, &mut w).is_err());
    assert!(ring.save(4, &w).is_err());
    let before = w.state_sha256_hex();
    ring.save(1, &w).unwrap();
    assert!(ring.restore(2, &mut w).is_err());
    assert_eq!(w.state_sha256_hex(), before);
    assert_eq!(ring.used(), 1);
}

#[test]
fn one_snapshot_of_twenty_cars_and_the_tiered_ring() {
    let _one = serial();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // A 1.1 km stadium and a 5.8 km one (Daytona's and Sebring's length): the AI track is shared, not copied
    for straight in [300.0, 2650.0] {
        let mut w = race(straight);
        run(&mut w, &mut sab, 10);
        let mut ring = SnapshotRing::new(140);
        let b0 = BYTES.load(Ordering::SeqCst);
        ring.save(0, &w).unwrap();
        let one = BYTES.load(Ordering::SeqCst) - b0;
        run(&mut w, &mut sab, 2);
        let b1 = BYTES.load(Ordering::SeqCst);
        for k in 1..140 {
            ring.save(k, &w).unwrap();
        }
        let rest = BYTES.load(Ordering::SeqCst) - b1;
        let lap_km = w.ai_track().unwrap().length_m / 1000.0;
        #[allow(clippy::cast_precision_loss)]
        let (kb, ring_mb) = (one as f64 / 1024.0, (one + rest) as f64 / (1024.0 * 1024.0));
        eprintln!("{lap_km:.1} km lap: one 20-car snapshot {kb:.0} KiB on the heap; 140 slots {ring_mb:.1} MiB");
        // 17 Dec: 763 KiB at either length: the world itself about 59 KiB and each car about 34 KiB of state. The
        // config, the tyre, wing, bump and aero tables and the AI track are shared. The bound is this model's own.
        assert!(one < 1 << 20, "one snapshot under 1 MiB: {kb:.0} KiB");
    }
}

#[test]
fn a_smaller_ring_frees_its_old_slots_and_clear_frees_them_all() {
    let _one = serial();
    let w = race(300.0);
    let mut ring = SnapshotRing::new(140);
    for k in [0, 59, 60, 139] {
        ring.save(k, &w).unwrap();
    }
    assert_eq!(ring.used(), 4);
    // A weak device: 100 slots, the old points 30 s apart
    ring.set_capacity(100).unwrap();
    assert_eq!((ring.capacity(), ring.used()), (100, 3));
    assert_eq!(ring.step_of(60), Some(w.steps()));
    assert!(ring.save(100, &w).is_err());
    ring.set_capacity(120).unwrap();
    assert_eq!((ring.capacity(), ring.used(), ring.step_of(110)), (120, 3, None));
    assert!(ring.set_capacity(lc_ai::world::MAX_SNAPSHOT_SLOTS + 1).is_err());
    assert_eq!(ring.capacity(), 120);
    ring.clear();
    assert_eq!((ring.capacity(), ring.used()), (120, 0));
}

#[test]
fn a_racing_car_keeps_sharing_its_config_and_tables_with_its_snapshots() {
    use lc_sim::shared::Shared;
    let _one = serial();
    let mut w = race(300.0);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    run(&mut w, &mut sab, 4);
    let snap = w.clone();
    // 5 s of racing, contact in it: no step writes the config, the tyre tables or the wings
    run(&mut w, &mut sab, 50);
    for (i, (a, b)) in w.cars().iter().zip(snap.cars()).enumerate() {
        assert!(Shared::ptr_eq(&a.vehicle.config, &b.vehicle.config), "car {i}: the config was copied");
        assert!(Shared::ptr_eq(&a.vehicle.tyre_by_compound, &b.vehicle.tyre_by_compound), "car {i}: the tyre tables were copied");
        assert!(Shared::ptr_eq(&a.vehicle.wings, &b.vehicle.wings), "car {i}: the wings were copied");
    }
}
