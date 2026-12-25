//! Replays the inputs of `tests/oracle/gen_vectors.mts` through the Rust port, in
//! the same order, and compares every value with what the TypeScript modules
//! produced (`tests/oracle/vectors.txt`). Pass: within 1e-12 relative, or 1e-18
//! absolute for values at zero.

use lc_track::contact_patch::query_contact_patch;
use lc_track::evolution::{
    SectorFlux64, SurfaceGripPreset, TrackEvolution, TrackEvolutionSample, project_wheels_to_track_s_lat, wet_groove_grip_effect,
    wetness_from_water,
};
use lc_track::ground::{GroundHit, GroundQuery};
use lc_track::num::max;
use lc_track::patch_load::{compute_contact_band_load_shares, compute_overturning_moment_nm};
use lc_track::surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind, SurfaceProps, kerb_profile_m, surface_drag_n, surface_ripple_m};

const REL_TOL: f64 = 1e-12;
const ABS_FLOOR: f64 = 1e-18;

struct Expected {
    recs: Vec<(String, Vec<f64>)>,
}

fn load_expected() -> Expected {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/vectors.txt");
    let text = std::fs::read_to_string(path).expect("vectors.txt");
    let recs = text
        .lines()
        .map(|l| {
            let mut it = l.split(' ');
            let tag = it.next().unwrap().to_owned();
            let vals = it.map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap())).collect();
            (tag, vals)
        })
        .collect();
    Expected { recs }
}

/// Collects the Rust side's records and compares them with the TS ones as they come.
struct Checker<'a> {
    exp: &'a Expected,
    next: usize,
    values: usize,
    bit_exact: usize,
    worst_rel: f64,
    worst_at: String,
    failures: Vec<String>,
    /// Tags with values that are close but not bit-exact, and how many.
    inexact: std::collections::BTreeMap<String, usize>,
}

impl<'a> Checker<'a> {
    fn new(exp: &'a Expected) -> Self {
        Self { exp, next: 0, values: 0, bit_exact: 0, worst_rel: 0.0, worst_at: String::new(), failures: Vec::new(), inexact: std::collections::BTreeMap::new() }
    }

    fn rec(&mut self, tag: &str, got: &[f64]) {
        let i = self.next;
        self.next += 1;
        let (etag, want) = &self.exp.recs[i];
        assert_eq!(etag, tag, "record {i}: TS has {etag}, Rust produced {tag}");
        assert_eq!(want.len(), got.len(), "record {i} ({tag}): value count");
        for (k, (&e, &a)) in want.iter().zip(got).enumerate() {
            self.values += 1;
            if e.to_bits() == a.to_bits() || (e.is_nan() && a.is_nan()) {
                self.bit_exact += 1;
                continue;
            }
            *self.inexact.entry(tag.to_owned()).or_default() += 1;
            let d = (a - e).abs();
            let rel = if e == 0.0 { d } else { d / e.abs() };
            if rel > self.worst_rel {
                self.worst_rel = rel;
                self.worst_at = format!("record {i} ({tag}) value {k}: TS {e:e} Rust {a:e}");
            }
            if !(d <= REL_TOL * e.abs() || d <= ABS_FLOOR) && self.failures.len() < 20 {
                self.failures.push(format!("record {i} ({tag}) value {k}: TS {e:e} ({:016x}) Rust {a:e} ({:016x})", e.to_bits(), a.to_bits()));
            }
        }
    }

    /// The TS values of the next record, for inputs the TS computed (headings).
    fn peek(&self) -> &[f64] {
        &self.exp.recs[self.next].1
    }
}

/// The analytic ground of gen_vectors.mts: a grade, a kerb step up at x = 10 and down at 30, a slot at 20, a cambered
/// kerb edge from z = 1, a ramped groove at 25, holes either side of x = 5 and no ground from x = 40.
struct Analytic {
    many: bool,
}

fn analytic_height(x: f64, z: f64) -> Option<(f64, f64, f64, bool)> {
    if x >= 40.0 {
        return None;
    }
    if (4.7..4.92).contains(&x) || (5.08..5.3).contains(&x) {
        return None;
    }
    let mut h = 0.03 * x + 0.01 * z;
    let mut gx = 0.03;
    let mut gz = 0.01;
    let mut kerb = false;
    if (10.0..30.0).contains(&x) {
        h += 0.025;
        kerb = true;
    }
    if (20.0..20.06).contains(&x) {
        h -= 0.02;
    }
    if (25.0..25.05).contains(&x) {
        h -= 0.3 * (x - 25.0);
        gx -= 0.3;
    } else if (25.05..25.1).contains(&x) {
        h -= 0.3 * (25.1 - x);
        gx += 0.3;
    }
    if (1.0..1.5).contains(&z) {
        h += 0.04 * (z - 1.0);
        gz += 0.04;
        kerb = true;
    } else if z >= 1.5 {
        h += 0.02;
        kerb = true;
    }
    Some((h, gx, gz, kerb))
}

impl GroundQuery for Analytic {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let Some((h, gx, gz, kerb)) = analytic_height(x, z) else { return false };
        if h > probe_y {
            return false;
        }
        let inv = 1.0 / lc_math::det64::sqrt(1.0 + gx * gx + gz * gz);
        let kind = if kerb { SurfaceKind::Kerb } else { SurfaceKind::Road };
        out.height = h;
        out.nx = -gx * inv;
        out.ny = inv;
        out.nz = -gz * inv;
        out.surface = kind;
        out.grip = DEFAULT_SURFACE_TABLE[kind].friction;
        out.props = DEFAULT_SURFACE_TABLE[kind];
        out.source = "analytic";
        out.layer_idx = lc_track::ground::LAYER_NONE;
        true
    }

    /// The batched path: the same answers, to check `query_contact_patch` reads a mask as it reads single queries.
    fn query_many(&self, xs: &[f64], zs: &[f64], probe_y: f64, outs: &mut [GroundHit], _full: usize) -> Option<u16> {
        if !self.many {
            return None;
        }
        let mut mask = 0u16;
        for i in 0..xs.len() {
            if self.query(xs[i], zs[i], probe_y, &mut outs[i]) {
                mask |= 1 << i;
            }
        }
        Some(mask)
    }
}

fn surfaces(c: &mut Checker<'_>) {
    for rr in [0.0, 0.002, 0.04, 0.5, -1.0] {
        for fz in [0.0, 3000.0, 9000.0] {
            for v in [0.0, 0.5, 5.0, 19.9, 20.0, 21.0, 22.0, 30.0, 36.0, 50.0, 80.0] {
                c.rec("drag", &[rr, fz, v, surface_drag_n(rr, fz, v)]);
            }
        }
    }
    for i in -20..=180 {
        let x = f64::from(i) * 0.01;
        c.rec("kerb", &[x, kerb_profile_m(x)]);
    }
    let kerb = DEFAULT_SURFACE_TABLE[SurfaceKind::Kerb];
    let mut sets: Vec<SurfaceProps> = SurfaceKind::ALL.iter().map(|&k| DEFAULT_SURFACE_TABLE[k]).collect();
    sets.push(SurfaceProps { bump_height_m: 0.016, bump_length_m: 0.8, bump_rise: 0.3, ..kerb });
    sets.push(SurfaceProps { bump_height_m: 0.016, bump_length_m: 0.8, bump_rise: 1.4, ..kerb });
    for p in &sets {
        for i in (-40..=260).step_by(2) {
            let along = f64::from(i) * 0.0173;
            for fade in [1.0, 0.37] {
                c.rec("ripple", &[surface_ripple_m(p, along, fade)]);
            }
        }
    }
}

fn contact_patch(c: &mut Checker<'_>) {
    let mut headings = Vec::new();
    for _ in 0..5 {
        let h = c.peek().to_vec();
        c.rec("heading", &h);
        headings.push((h[0], h[1]));
    }
    let sets = [[0.1, 0.15, 0.33, 0.35], [0.4, 0.2, 0.33, 0.35], [0.12, 0.15, 0.33, 0.02]];
    let mut xs = Vec::new();
    for i in 0..=31 {
        xs.push(-0.5 + f64::from(i) * 1.3);
    }
    for edge in [5.0, 10.0, 20.0, 25.0, 30.0, 40.0] {
        for i in 0..=20 {
            xs.push(edge - 0.45 + f64::from(i) * 0.045);
        }
    }
    let single = Analytic { many: false };
    let batched = Analytic { many: true };
    for (p, &[hl, hw, r, ms]) in sets.iter().enumerate() {
        let hs: &[usize] = if p == 0 { &[0, 1, 2, 3, 4] } else { &[0, 3] };
        let zs: &[f64] = if p == 0 { &[0.0, 0.9, 1.1, 1.4, 1.6] } else { &[0.0, 1.1, 1.6] };
        for &h in hs {
            for &x in &xs {
                for &z in zs {
                    for probe_y in [10.0, 0.3] {
                        if probe_y != 10.0 && (p != 0 || h != 0) {
                            continue;
                        }
                        let (fx, fz) = headings[h];
                        let mut hit = GroundHit::default();
                        let ok = query_contact_patch(&single, x, z, probe_y, fx, fz, hl, hw, r, ms, &mut hit);
                        let mut hit_b = GroundHit::default();
                        let ok_b = query_contact_patch(&batched, x, z, probe_y, fx, fz, hl, hw, r, ms, &mut hit_b);
                        assert_eq!((ok, hit), (ok_b, hit_b), "query_many path differs at x={x} z={z}");
                        c.rec("patch", &[f64::from(u8::from(ok)), hit.height, hit.nx, hit.ny, hit.nz, f64::from(hit.surface as u8)]);
                    }
                }
            }
        }
    }
}

fn patch_load(c: &mut Checker<'_>) {
    let mut shares = [0.0; 3];
    for cam in [-0.06, -0.01, 0.0, 0.02, 0.05] {
        for psi in [19.0, 22.0, 26.0] {
            for growth in [0.0, 0.004, 0.03] {
                for shift in [6.5, 3.0, 0.0] {
                    for fyr in [-1.4, 0.0, 0.8, 2.5] {
                        compute_contact_band_load_shares(&mut shares, cam, psi, 22.0, 0.9, growth, shift, fyr);
                        c.rec("bands", &[cam, psi, 22.0, 0.9, growth, shift, fyr, shares[0], shares[1], shares[2]]);
                    }
                }
            }
        }
    }
    for fz in [0.0, 1500.0, 6000.0] {
        for fy in [-9000.0, -1200.0, 0.0, 4000.0, 15000.0] {
            for width in [0.25, 0.305] {
                for sign in [-1.0, 1.0] {
                    for (cfa, sig) in [(0.0, 0.2), (90000.0, 0.0), (90000.0, 0.25), (250_000.0, 0.12)] {
                        compute_contact_band_load_shares(&mut shares, 0.03 * sign, 23.0, 22.0, 0.9, 0.002, 6.5, fy / max(fz, 1.0));
                        let mx = compute_overturning_moment_nm(fz, fy, width, sign, &shares, cfa, sig);
                        c.rec("mx", &[fz, fy, width, sign, shares[0], shares[1], shares[2], cfa, sig, mx]);
                    }
                }
            }
        }
    }
}

fn wet_helpers(c: &mut Checker<'_>) {
    for mm in [-1.0, 0.0, 0.05, 0.4, 1.15, 3.0] {
        c.rec("wfw", &[mm, wetness_from_water(mm)]);
    }
    for r in [0.0, 0.3, 0.65, 1.0] {
        for w in [0.0, 0.18, 0.3, 0.65, 1.0] {
            for ow in [0.0, 0.5, 1.0] {
                for sev in [0.5, 1.0, 1.5] {
                    c.rec("groove", &[r, w, ow, sev, wet_groove_grip_effect(r, w, ow, sev)]);
                }
            }
        }
    }
}

const L: f64 = 5200.5;

fn dump(c: &mut Checker<'_>, st: &TrackEvolution, tag: &str) {
    c.rec(&format!("{tag}_rl"), &st.racing_line_rubber);
    c.rec(&format!("{tag}_om"), &st.off_line_marbles);
    c.rec(&format!("{tag}_td"), &st.sector_temp_delta_c);
    c.rec(&format!("{tag}_lr"), &st.lane_rubber.map(f64::from));
    c.rec(&format!("{tag}_lm"), &st.lane_marbles.map(f64::from));
    c.rec(&format!("{tag}_mean"), &[st.mean_racing_line_rubber()]);
}

fn samples(c: &mut Checker<'_>, st: &TrackEvolution, s_out: &mut TrackEvolutionSample, tag: &str) {
    for j in 0..40 {
        let s = f64::from(j) * 131.3 - 100.0;
        for lat in [-7.0, -3.3, 0.0, 0.6, 4.9] {
            for (w, sev) in [(0.0, 1.0), (0.3, 1.0), (0.7, 0.5), (1.0, 1.0)] {
                st.sample_into(s, lat, 0.4, w, sev, s_out);
                let o = *s_out;
                c.rec(tag, &[o.grip_multiplier, o.marble_level, o.rubber_level, o.track_temp_c, o.track_surface_temp_c, o.groove_wet_penalty]);
            }
        }
    }
}

fn flux(c: &mut Checker<'_>, st: &TrackEvolution, tag: &str, water: f32) {
    let mut out = [SectorFlux64::default(); 64];
    st.downsample_flux_64(water, &mut out);
    for f in out {
        let v = [f.rubber_line, f.wetness_line, f.wetness_offline, f.marbles_offline, f.track_temp_c, f.standing_water_mm, f.ripple_energy];
        c.rec(tag, &v.map(f64::from));
    }
}

fn drive(st: &mut TrackEvolution, n: i64, k0: i64) {
    for i in 0..n {
        let k = k0 + i;
        #[allow(clippy::cast_precision_loss)]
        let kf = k as f64;
        let s = (kf * 3.7) % L;
        #[allow(clippy::cast_precision_loss)]
        let lat = ((k % 11) - 5) as f64 * 0.83;
        #[allow(clippy::cast_precision_loss)]
        let rl = ((k % 3) - 1) as f64 * 0.4;
        #[allow(clippy::cast_precision_loss)]
        let p = (k % 37) as f64 * 900.0;
        let dt = 1.0 / 60.0;
        st.deposit_car_pass(s, lat, rl, p, dt);
        for w in 0..4u32 {
            let ws = s + if w < 2 { 1.6 } else { -1.6 };
            let wl = lat + if w % 2 == 0 { 0.8 } else { -0.8 };
            st.deposit_wheel_pass(ws, wl, rl, p * 0.3 + f64::from(w * 500), dt);
        }
    }
}

fn evolution(c: &mut Checker<'_>) {
    let mut st = TrackEvolution::new(L, 38.0);
    let mut sample = TrackEvolutionSample::default();
    dump(c, &st, "evo0");
    drive(&mut st, 6000, 0);
    st.deposit_car_pass(f64::NAN, 0.0, 0.0, 5000.0, 1.0 / 60.0);
    st.deposit_car_pass(100.0, 0.0, 0.0, 5000.0, 0.0);
    dump(c, &st, "evo1");
    samples(c, &st, &mut sample, "samp1");
    flux(c, &st, "flux1", 0.0);
    for _ in 0..20 {
        st.weather_wash(0.8, 30.0);
    }
    st.weather_wash(0.0, 30.0);
    st.weather_wash(f64::NAN, 30.0);
    drive(&mut st, 500, 6000);
    dump(c, &st, "evo2");
    samples(c, &st, &mut sample, "samp2");
    flux(c, &st, "flux2", 1.3);
    st.reset_preset(SurfaceGripPreset::Green);
    st.time_scale = 2.0;
    drive(&mut st, 1000, 7000);
    dump(c, &st, "evo3");
    st.hold_full_grip(true);
    drive(&mut st, 50, 8000);
    st.weather_wash(1.0, 60.0);
    dump(c, &st, "evo4");
    st.hold_full_grip(false);
    st.time_scale = 0.5;
    drive(&mut st, 300, 9000);
    dump(c, &st, "evo5");
    st.sample_into(f64::NAN, 0.0, 0.0, 0.0, 1.0, &mut sample);
    let o = sample;
    c.rec("samp_nan", &[o.grip_multiplier, o.marble_level, o.rubber_level, o.track_temp_c, o.track_surface_temp_c, o.groove_wet_penalty]);

    let wheel_sets: [[Option<(f64, f64)>; 4]; 2] = [
        [Some((101.6, 50.9)), Some((101.4, 49.3)), Some((98.3, 51.0)), Some((98.2, 49.2))],
        [None, Some((101.4, 49.3)), Some((f64::NAN, 3.0)), Some((300.0, 300.0))],
    ];
    for (ws, car_s, wb, ht) in [(0usize, 3.1, 3.6, 0.8), (1, 5199.9, 0.0, 0.1), (0, 2600.0, 2.7, 0.9)] {
        let (mut out_s, mut out_lat) = ([0.0; 4], [0.0; 4]);
        project_wheels_to_track_s_lat(car_s, 0.7, L, (100.0, 50.0), (0.96, 0.28), (-0.28, 0.96), &wheel_sets[ws], wb, ht, &mut out_s, &mut out_lat);
        #[allow(clippy::cast_precision_loss)]
        let wsf = ws as f64;
        let mut r = vec![wsf, car_s, wb, ht];
        r.extend(out_s);
        r.extend(out_lat);
        c.rec("proj", &r);
        for water in [[0.0, 0.0, 0.0, 0.0], [0.2, 0.0, 1.4, 0.05]] {
            let mut o = TrackEvolutionSample::default();
            st.sample_wheels_into(&out_s, &out_lat, 0.4, &water, 0.25, 1.0, &mut o);
            let mut r = water.to_vec();
            r.extend(o.wheel_grip_multiplier);
            r.extend(o.wheel_marble_level);
            c.rec("wheels", &r);
        }
    }
}

#[test]
fn rust_port_matches_ts_vectors() {
    let exp = load_expected();
    let mut c = Checker::new(&exp);
    surfaces(&mut c);
    contact_patch(&mut c);
    patch_load(&mut c);
    wet_helpers(&mut c);
    evolution(&mut c);
    assert_eq!(c.next, exp.recs.len(), "records consumed");
    println!(
        "ts_vectors: records={} values={} bit_exact={} ({:.4} %) worst_rel={:.3e} at {}",
        c.next,
        c.values,
        c.bit_exact,
        100.0 * c.bit_exact as f64 / c.values as f64,
        c.worst_rel,
        if c.worst_at.is_empty() { "-" } else { &c.worst_at }
    );
    println!("ts_vectors: inexact by tag {:?}", c.inexact);
    assert!(c.failures.is_empty(), "values outside 1e-12:\n{}", c.failures.join("\n"));
}
