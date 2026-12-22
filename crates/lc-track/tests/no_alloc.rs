//! `query`, `query_base`, `query_many` and `near` touch no heap: a counting
//! global allocator sees zero allocations across thousands of them, on the
//! synthetic collider and, when its blobs are here, Istanbul Park.
//!
//! The allocator is this test binary's own; the library stays
//! `#![deny(unsafe_code)]`. One test per binary, so nothing else allocates while
//! it counts.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_track::collider::TrackColliderQuery;
use lc_track::ground::{GroundHit, GroundQuery};
use lc_track::walls::TrackWallQuery;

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

fn b64_blob(text: &str, tag: &str) -> Vec<u8> {
    let prefix = format!("{tag} ");
    let s = text.lines().find_map(|l| l.strip_prefix(&prefix)).unwrap().trim_end_matches('=').as_bytes();
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => u32::from(c - b'A'),
            b'a'..=b'z' => u32::from(c - b'a') + 26,
            b'0'..=b'9' => u32::from(c - b'0') + 52,
            b'+' => 62,
            _ => 63,
        }
    };
    let mut out = Vec::new();
    for chunk in s.chunks(4) {
        let acc = chunk.iter().enumerate().fold(0u32, |a, (i, &c)| a | val(c) << (18 - 6 * i));
        out.extend_from_slice(&acc.to_be_bytes()[1..chunk.len()]);
    }
    out
}

/// Runs every query kind over the ground's and walls' extent; returns (queries, hits) and the allocations they made.
#[allow(clippy::cast_precision_loss)]
fn hammer(g: &TrackColliderQuery, w: &TrackWallQuery, n: usize) -> (usize, usize, usize) {
    let (min_x, min_z, nx, nz) = g.grid();
    let (w_x, w_z, w_nx, w_nz) = w.grid();
    let mut hit = GroundHit::default();
    let mut outs = [GroundHit::default(); 16];
    let mut ids = [0i32; 64];
    let mut hits = 0;
    let mut sink = 0.0;
    let before = ALLOCS.load(Ordering::Relaxed);
    for i in 0..n {
        let fx = ((i * 7919) % 10_007) as f64 / 10_007.0;
        let fz = ((i * 104_729) % 10_009) as f64 / 10_009.0;
        let x = min_x + fx * 4.0 * f64::from(nx);
        let z = min_z + fz * 4.0 * f64::from(nz);
        if g.query(x, z, 1e4, &mut hit) {
            hits += 1;
            sink += hit.height;
        }
        if g.query_base(x, z, 1e4, &mut hit) == Some(true) {
            sink += hit.ny;
        }
        let xs: [f64; 16] = core::array::from_fn(|k| x + (k % 5) as f64 * 0.1 - 0.2);
        let zs: [f64; 16] = core::array::from_fn(|k| z + (k / 5) as f64 * 0.1 - 0.1);
        let mask = g.query_many(&xs, &zs, 1e4, &mut outs, 1 + i % 16).unwrap();
        sink += f64::from(mask);
        let wx = w_x + fx * 4.0 * f64::from(w_nx);
        let wz = w_z + fz * 4.0 * f64::from(w_nz);
        sink += w.near(wx, wz, [2.0, 8.0, 30.0][i % 3], &mut ids) as f64;
    }
    let allocs = ALLOCS.load(Ordering::Relaxed) - before;
    assert!(sink.is_finite());
    (n * 4, hits, allocs)
}

#[test]
fn queries_allocate_nothing() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/collider_synth.txt")).unwrap();
    let g = TrackColliderQuery::from_lctg_bytes(&b64_blob(&text, "lctg")).unwrap();
    let w = TrackWallQuery::from_lctw_bytes(&b64_blob(&text, "lctw")).unwrap();
    let (queries, hits, allocs) = hammer(&g, &w, 20_000);
    println!("synthetic: {queries} queries ({hits} ground hits): {allocs} allocations");
    assert_eq!(allocs, 0);

    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), Into::into);
    match (std::fs::read(dir.join("istanbul_park.lctg")), std::fs::read(dir.join("istanbul_park.lctw"))) {
        (Ok(gb), Ok(wb)) => {
            let g = TrackColliderQuery::from_lctg_bytes(&gb).unwrap();
            let w = TrackWallQuery::from_lctw_bytes(&wb).unwrap();
            let (queries, hits, allocs) = hammer(&g, &w, 20_000);
            println!("Istanbul Park: {queries} queries ({hits} ground hits): {allocs} allocations");
            assert_eq!(allocs, 0);
        }
        _ => println!("SKIP  Istanbul Park blobs not here: synthetic collider only"),
    }
}
