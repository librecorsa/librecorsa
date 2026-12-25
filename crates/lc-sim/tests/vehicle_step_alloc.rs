//! The car stepper touches no heap: a counting global allocator sees zero allocations over a thousand 500 Hz steps
//! of four sub-steps each, for the AMG GT3 and the LC26, with inputs that walk the throttle, brake, steer, water and
//! flap button.
//!
//! Setup may allocate: the configs, the cars, their settle. The allocator is this test binary's own; the library stays
//! `#![forbid(unsafe_code)]`. One test per binary, so nothing else allocates while it counts.

use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

// SAFETY: forwards every call to the system allocator unchanged; only counts.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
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

const DT: f64 = 0.002;
const STEPS: usize = 1000;

fn car(config: CarPhysicsConfig, v0: f64, ground: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

/// Step `i` of the drive: a throttle pull, a stop, a steer weave, rising water, the flap button pressed twice.
#[allow(clippy::cast_precision_loss)]
fn inputs(i: usize) -> (VehicleInputs, f64) {
    let t = i as f64 / STEPS as f64;
    let (throttle, brake) = if t < 0.4 { (1.0, 0.0) } else if t < 0.6 { (0.0, 0.8) } else { (0.6, 0.0) };
    let steer = if t < 0.6 { 0.0 } else { 0.15 * (t - 0.6) * if i % 200 < 100 { 1.0 } else { -1.0 } };
    let water_mm = if t > 0.8 { 2.0 * (t - 0.8) } else { 0.0 };
    let drs = i == 150 || i == 450;
    (VehicleInputs { throttle, brake, steer, drs: Some(drs), ..Default::default() }, water_mm)
}

#[test]
fn stepping_allocates_nothing() {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut cars = [car(CarPhysicsConfig::amg_gt3(), 0.0, &ground), car(CarPhysicsConfig::lc26_tuned(), 250.0 / 3.6, &ground)];
    for c in &mut cars {
        // One step first, as a running car has had
        c.step(DT, &VehicleInputs::default(), &env);
    }
    let before = ALLOCS.load(Ordering::SeqCst);
    for i in 0..STEPS {
        let (inp, water_mm) = inputs(i);
        for c in &mut cars {
            c.water_mm = water_mm;
            c.step(DT, black_box(&inp), &env);
        }
    }
    let allocs = ALLOCS.load(Ordering::SeqCst) - before;
    for c in &cars {
        black_box(c.position);
        assert!(c.position.z.is_finite(), "the car stays finite");
    }
    println!("allocations over {STEPS} steps x {} cars x 4 sub-steps: {allocs}", cars.len());
    assert_eq!(allocs, 0, "the step allocated");
}
