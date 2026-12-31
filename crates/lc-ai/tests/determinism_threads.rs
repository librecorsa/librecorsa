//! The grid steps to the same bits on any number of threads, and without touching the heap, under V3 and V4.
//!
//! Twenty cars (AMG GT3s and LC26s, the first on four 2 kHz substeps, the rest AI-lite on two) start nose to tail and
//! side by side on flat ground at different speeds, weaving into each other: fixed steps with contact, knocks and
//! damage. The same race runs on Rayon pools of 1, 2, 4 and 8 threads, and once more with every car at 2 kHz; each
//! pool's final `state_sha256_hex()` must be the same. A counting allocator sees no allocation over the steady-state
//! steps (after a warm-up race that wakes and parks every pool thread once).
//!
//! The V4 race also lays rubber and heats the asphalt on a 1.2 km track evolution, and its cars trade wakes. Every
//! digest is locked, so the build without `parallel` (`--no-default-features`, every phase serial) must land on the
//! same bits as the pools.
//!
//! The allocator is this test binary's own; the library stays `#![forbid(unsafe_code)]`. One test per binary, and it
//! counts only on the threads that step (the test's own and the pools'), so the harness's own allocations (its note
//! when a test runs past 60 s) don't count.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::damage::DamageLevel;
use lc_ai::{CarSlot, Ground, MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

thread_local! {
    /// This thread steps the race, so its allocations count.
    static STEPPING: Cell<bool> = const { Cell::new(false) };
}

fn count() {
    if STEPPING.try_with(Cell::get).unwrap_or(false) {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
    }
}

// SAFETY: forwards every call to the system allocator unchanged; only counts.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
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

const STEPS: u64 = 500;
/// V4 steps cost far more in a debug build; 300 still bring contact and damage.
const STEPS_V4: u64 = 300;

/// The V4 physics revision the V4 digests below were locked at.
const V4_REVISION: u32 = 10;
/// The locked digests: (model, every car at 2 kHz, `state_sha256_hex()`).
const EXPECT: [(PhysicsModel, bool, &str); 4] = [
    (PhysicsModel::V3, false, "d30d2fe66c486ad55b357c64a1ff3bf27987abe0692e3e5268062cf1eea42843"),
    (PhysicsModel::V3, true, "07ea88bd4726614398e1c594bf900230ad8b4818d5876af3da64f645bc4b1a94"),
    (PhysicsModel::V4, false, "0fd946fc1ff5861977d1964bfc3e510aeb7d1052d9fb23fcd44498ceb5b00fee"),
    (PhysicsModel::V4, true, "43048cd8d97f21a92dde8651ab0f5a194b3d337bd086f1ac932953dabfaf39c1"),
];
const CODES: [&str; MAX_GRID_CARS] =
    ["YOU", "A01", "A02", "A03", "A04", "A05", "A06", "A07", "A08", "A09", "A10", "A11", "A12", "A13", "A14", "A15", "A16", "A17", "A18", "A19"];

/// The grid: two columns 2.2 m apart, rows 5.6 m apart, every third car a GT3; the rear rows faster, so they close.
fn world(model: PhysicsModel, full_2khz: bool) -> SimWorld {
    let ground = FlatGroundQuery::new(0.0);
    let mut w = SimWorld::new(Ground::Flat(ground), None).with_physics_model(model);
    w.all_full_2khz = full_2khz;
    let flat = FlatGroundQuery::new(0.0);
    for (k, code) in CODES.iter().enumerate() {
        let config = if k % 3 == 1 { CarPhysicsConfig::amg_gt3() } else { CarPhysicsConfig::lc26_tuned() };
        let mut options = VehiclePhysicsOptions::new(config);
        options.air_density = Some(1.2);
        options.model = model;
        let mut v = VehiclePhysics::new(options);
        #[allow(clippy::cast_precision_loss)]
        let (row, col) = ((k / 2) as f64, (k % 2) as f64);
        let x = (col - 0.5) * 2.2;
        let z = 120.0 - row * 5.6;
        let speed = 40.0 + row * 1.6 + col * 0.7;
        v.reset(x, z, 0.0, speed, false, &flat, None);
        w.add_car(CarSlot::new(v, code, k > 0, DamageLevel::Full)).unwrap();
    }
    if model == PhysicsModel::V4 {
        w.init_track_evolution(1200.0, 30.0);
    }
    w.start_race(7, 1);
    w
}

/// Full throttle for the back rows, a lift and a brake stab for the front; every car weaves towards its neighbour.
fn inputs(step: u64, out: &mut [VehicleInputs; MAX_GRID_CARS]) {
    for (k, inp) in out.iter_mut().enumerate() {
        #[allow(clippy::cast_precision_loss)]
        let (kf, t) = (k as f64, step as f64 * 0.002);
        let phase = (t * 1.7 + kf * 0.37) % 2.0;
        let tri = if phase < 1.0 { phase } else { 2.0 - phase };
        let toward = if k % 2 == 0 { -1.0 } else { 1.0 };
        inp.throttle = if k < 6 { 0.3 } else { 1.0 };
        inp.brake = if k < 4 && (120..160).contains(&step) { 0.6 } else { 0.0 };
        inp.steer = toward * (0.02 + 0.06 * tri);
    }
}

/// The race on a pool of `threads` threads: its digest, its contact incidents, its damaged cars and the allocations
/// over all its steps.
///
/// A throwaway race on the same pool goes first, with a pause in it so every worker falls asleep once and wakes: the
/// standard library boxes each worker's sleep mutex on first use (64 bytes on macOS), a once-per-thread cost of the
/// pool, not of a step. After that the counted race must not allocate at all.
fn race(model: PhysicsModel, threads: usize, full_2khz: bool) -> (String, u64, u32, usize) {
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    STEPPING.set(true);
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).start_handler(|_| STEPPING.set(true)).build().unwrap();
    let mut warm = world(model, full_2khz);
    let mut w = world(model, full_2khz);
    let steps = if model == PhysicsModel::V4 { STEPS_V4 } else { STEPS };
    let allocs = pool.install(|| {
        for s in 0..60 {
            inputs(s, &mut inp);
            warm.step_500hz(&inp);
            if s % 20 == 10 {
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
        }
        let before = ALLOCS.load(Ordering::SeqCst);
        for s in 0..steps {
            inputs(s, &mut inp);
            w.step_500hz(&inp);
        }
        ALLOCS.load(Ordering::SeqCst) - before
    });
    let damaged = w.cars().iter().filter(|c| !c.damage.pristine()).count();
    #[allow(clippy::cast_possible_truncation)]
    (w.state_sha256_hex(), w.incident_count(), damaged as u32, allocs)
}

fn expected(model: PhysicsModel, full_2khz: bool) -> &'static str {
    EXPECT.iter().find(|e| e.0 == model && e.1 == full_2khz).map(|e| e.2).unwrap()
}

/// Every pool size lands on the locked digest, with contact and damage and without allocating.
fn check(model: PhysicsModel, full_2khz: bool) -> String {
    let label = format!("{model:?} {}", if full_2khz { "2 kHz " } else { "hybrid" });
    let mut first: Option<String> = None;
    for threads in [1, 2, 4, 8] {
        let (digest, contacts, damaged, allocs) = race(model, threads, full_2khz);
        println!("{label} {threads} thread(s): {digest}  {contacts} contact incidents, {damaged} cars damaged, {allocs} allocations");
        assert!(contacts > 0 && damaged > 0, "{label}: the race must have contact ({contacts}) and damage ({damaged}) to prove anything");
        assert_eq!(allocs, 0, "{label}: steady-state steps allocated on {threads} thread(s)");
        match &first {
            None => first = Some(digest),
            Some(d) => assert_eq!(&digest, d, "{label}: {threads} threads changed the result"),
        }
    }
    let digest = first.unwrap();
    if model == PhysicsModel::V4 {
        assert_eq!(
            lc_sim::V4_PHYSICS_REVISION,
            V4_REVISION,
            "V4_PHYSICS_REVISION moved: re-lock the V4 digests here at the new revision"
        );
        assert_eq!(
            digest,
            expected(model, full_2khz),
            "{label}: V4's driving changed: bump lc_sim::V4_PHYSICS_REVISION, then re-lock the V4 digests and V4_REVISION here"
        );
    }
    assert_eq!(digest, expected(model, full_2khz), "{label}: the digest moved (or this build's `parallel` changed it)");
    digest
}

#[test]
fn same_bits_on_1_2_4_8_threads_without_allocating() {
    for model in [PhysicsModel::V3, PhysicsModel::V4] {
        let hybrid = check(model, false);
        let full = check(model, true);
        assert_ne!(hybrid, full, "{model:?}: the full-2 kHz grid runs other substeps, so other bits");
    }
}
