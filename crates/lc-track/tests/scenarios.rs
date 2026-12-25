//! Named acceptance scenarios, each pinned to the value the TypeScript module
//! gave (`tests/oracle/scenarios.txt`, from `gen_vectors.mts`) and checked for
//! the behaviour it stands for.

use std::collections::BTreeMap;

use lc_track::contact_patch::query_contact_patch;
use lc_track::evolution::{SectorFlux64, SurfaceGripPreset, TrackEvolution, wetness_from_water};
use lc_track::ground::{GroundHit, GroundQuery};
use lc_track::patch_load::{compute_contact_band_load_shares, compute_overturning_moment_nm};
use lc_track::surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind};

fn ts() -> BTreeMap<String, Vec<f64>> {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/scenarios.txt")).unwrap();
    text.lines()
        .map(|l| {
            let mut it = l.split(' ');
            let tag = it.next().unwrap().to_owned();
            (tag, it.map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap())).collect())
        })
        .collect()
}

/// Every value within 1e-12 relative (1e-18 absolute at zero) of the TS one.
fn assert_ts(ts: &BTreeMap<String, Vec<f64>>, tag: &str, got: &[f64]) {
    let want = &ts[tag];
    assert_eq!(want.len(), got.len(), "{tag}");
    for (k, (&e, &a)) in want.iter().zip(got).enumerate() {
        let d = (a - e).abs();
        assert!(d <= 1e-12 * e.abs() || d <= 1e-18, "{tag}[{k}]: TS {e:e}, Rust {a:e}");
    }
    println!("scenario {tag}: {got:?}");
}

/// The analytic ground of ts_vectors.rs, reduced to what these scenarios touch.
struct Analytic;

impl GroundQuery for Analytic {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        if x >= 40.0 || (4.7..4.92).contains(&x) || (5.08..5.3).contains(&x) {
            return false;
        }
        let mut h = 0.03 * x + 0.01 * z;
        let gx = 0.03;
        let mut gz = 0.01;
        let mut kerb = false;
        if (10.0..30.0).contains(&x) {
            h += 0.025;
            kerb = true;
        }
        if (20.0..20.06).contains(&x) {
            h -= 0.02;
        }
        assert!(!(25.0..25.1).contains(&x), "the groove is not used here");
        if (1.0..1.5).contains(&z) {
            h += 0.04 * (z - 1.0);
            gz += 0.04;
            kerb = true;
        } else if z >= 1.5 {
            h += 0.02;
            kerb = true;
        }
        if h > probe_y {
            return false;
        }
        let inv = 1.0 / lc_math::det64::sqrt(1.0 + gx * gx + gz * gz);
        let kind = if kerb { SurfaceKind::Kerb } else { SurfaceKind::Road };
        *out = GroundHit {
            height: h,
            nx: -gx * inv,
            ny: inv,
            nz: -gz * inv,
            surface: kind,
            grip: DEFAULT_SURFACE_TABLE[kind].friction,
            props: DEFAULT_SURFACE_TABLE[kind],
            source: "analytic",
            layer_idx: lc_track::ground::LAYER_NONE,
        };
        true
    }
}

/// A level plane at 0.2 m that is not `smooth`, so the five-sample path runs.
struct Plane;

impl GroundQuery for Plane {
    fn query(&self, _x: f64, _z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        if 0.2 > probe_y {
            return false;
        }
        *out = GroundHit { height: 0.2, ..GroundHit::default() };
        true
    }
}

/// (x, z, fx, fz, ok, height, nx, ny, nz, centre height of a single query)
fn patch_at<G: GroundQuery>(g: &G, x: f64, z: f64) -> [f64; 10] {
    let mut h = GroundHit::default();
    let ok = query_contact_patch(g, x, z, 10.0, 1.0, 0.0, 0.1, 0.15, 0.33, 0.35, &mut h);
    let mut c = GroundHit::default();
    assert!(g.query(x, z, 10.0, &mut c));
    [x, z, 1.0, 0.0, f64::from(u8::from(ok)), h.height, h.nx, h.ny, h.nz, c.height]
}

#[test]
fn contact_patch_scenarios() {
    let ts = ts();
    // Flat plane: the patch reads the plane exactly
    let flat = patch_at(&Plane, 3.0, 4.0);
    assert_eq!(&flat[4..10], &[1.0, 0.2, -0.0, 1.0, -0.0, 0.2]);
    assert_ts(&ts, "sc_flat", &flat);
    // Kerb step climb: the leading arc meets the 25 mm step before the centre is over it
    let climb = patch_at(&Analytic, 9.95, 0.0);
    assert!(climb[5] > climb[9] + 0.005, "lifted onto the step early: {climb:?}");
    assert_ts(&ts, "sc_kerb_climb", &climb);
    // Kerb step drop: the trailing edge still holds the tyre up past the drop
    let drop = patch_at(&Analytic, 30.05, 0.0);
    assert!(drop[5] > drop[9] + 0.005, "held up past the drop: {drop:?}");
    assert_ts(&ts, "sc_kerb_drop", &drop);
    // Slot on a grade: bridged at the grade's height, not pulled 20 mm into the slot
    let slot = patch_at(&Analytic, 20.03, 0.0);
    assert!(slot[5] > slot[9] + 0.015, "slot bridged: {slot:?}");
    assert_ts(&ts, "sc_slot_on_grade", &slot);
    // Camber edge: centre on the road, the right tread edge on the kerb's cambered rise: lifted, normal tilted across
    let camber = patch_at(&Analytic, 3.0, 0.95);
    assert!(camber[5] > camber[9] && camber[8] < -0.0101, "lifted and tilted by the edge: {camber:?}");
    assert_ts(&ts, "sc_camber_edge", &camber);
}

#[test]
fn overturning_moment_scenario() {
    let ts = ts();
    let mut sh = [0.0; 3];
    compute_contact_band_load_shares(&mut sh, 0.035, 23.5, 22.0, 0.9, 0.003, 6.5, 0.9);
    let right = compute_overturning_moment_nm(6200.0, 7800.0, 0.305, 1.0, &sh, 250_000.0, 0.12);
    let left = compute_overturning_moment_nm(6200.0, -7800.0, 0.305, -1.0, &sh, 250_000.0, 0.12);
    assert!((sh[0] + sh[1] + sh[2] - 1.0).abs() < 1e-15);
    assert!(right > 0.0 && left < 0.0 && (right + left).abs() < 1e-9, "mirror-symmetric: {right} {left}");
    assert_ts(&ts, "sc_mx", &[sh[0], sh[1], sh[2], right, left]);
}

fn drive(st: &mut TrackEvolution, n: i64) {
    for k in 0..n {
        #[allow(clippy::cast_precision_loss)]
        let (kf, lat, rl, p) = (k as f64, ((k % 11) - 5) as f64 * 0.83, ((k % 3) - 1) as f64 * 0.4, (k % 37) as f64 * 900.0);
        let s = (kf * 3.7) % 5200.5;
        st.deposit_car_pass(s, lat, rl, p, 1.0 / 60.0);
        for w in 0..4u32 {
            st.deposit_wheel_pass(s + if w < 2 { 1.6 } else { -1.6 }, lat + if w % 2 == 0 { 0.8 } else { -0.8 }, rl, p * 0.3 + f64::from(w * 500), 1.0 / 60.0);
        }
    }
}

#[test]
fn evolution_scenarios() {
    let ts = ts();
    // Dry rubber buildup and off-line marbles
    let mut st = TrackEvolution::new(5200.5, 38.0);
    let before = st.mean_racing_line_rubber();
    drive(&mut st, 6000);
    let on = st.sample(1000.0, 0.0, 0.0, 0.0, 1.0);
    let off = st.sample(1000.0, 4.9, 0.0, 0.0, 1.0);
    assert!(st.mean_racing_line_rubber() > before && on.rubber_level > before);
    assert_ts(&ts, "sc_rubber", &[before, st.mean_racing_line_rubber(), on.rubber_level, on.grip_multiplier]);
    assert!(off.marble_level > on.marble_level && off.grip_multiplier < on.grip_multiplier);
    assert_ts(&ts, "sc_marbles", &[on.marble_level, off.marble_level, off.grip_multiplier]);

    // 64-sector flux: sectors 0 and 37 against the same fold of the TS state
    let mut flux = [SectorFlux64::default(); 64];
    st.downsample_flux_64(0.6, &mut flux);
    let mut got = Vec::new();
    for g in [0, 37] {
        let f = flux[g];
        assert_eq!((f.standing_water_mm, f.ripple_energy, f.wetness_line), (0.6, 0.0, f.wetness_offline));
        #[allow(clippy::cast_possible_truncation)]
        let w = wetness_from_water(f64::from(0.6f32)) as f32;
        assert_eq!(f.wetness_offline, w);
        got.extend([f.rubber_line, f.marbles_offline, f.track_temp_c, f.wetness_line].map(f64::from));
    }
    assert_ts(&ts, "sc_flux", &got);

    // Wet groove inversion: the rubbered line grips better dry and worse wet than the tarmac off it
    let mut st = TrackEvolution::new(5200.5, 38.0);
    st.reset_preset(SurfaceGripPreset::Heavy);
    let dry_on = st.sample(500.0, 0.0, 0.0, 0.0, 1.0).grip_multiplier;
    let dry_off = st.sample(500.0, 5.0, 0.0, 0.0, 1.0).grip_multiplier;
    let wet_on = st.sample(500.0, 0.0, 0.0, 0.7, 1.0);
    let wet_off = st.sample(500.0, 5.0, 0.0, 0.7, 1.0);
    assert!(dry_on > dry_off && wet_on.grip_multiplier < wet_off.grip_multiplier, "inverted when wet");
    assert_ts(&ts, "sc_wet_groove", &[dry_on, dry_off, wet_on.grip_multiplier, wet_off.grip_multiplier, wet_on.groove_wet_penalty, wet_off.groove_wet_penalty]);

    // Rain washout: the line is rinsed toward a green track
    let m0 = st.mean_racing_line_rubber();
    for _ in 0..5 {
        st.weather_wash(1.0, 600.0);
    }
    let m1 = st.mean_racing_line_rubber();
    assert!(m1 < m0 && m1 > 0.35);
    assert_ts(&ts, "sc_wash", &[m0, m1, f64::from(st.lane_rubber[2]), f64::from(st.lane_rubber[0])]);
}
