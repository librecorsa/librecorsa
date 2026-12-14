//! Replay of `tests/oracle/gen_collider.mts` records (`q`, `m`, `n`) against the
//! Rust collider and walls: shared by `collider_ts.rs` and `istanbul_park.rs`.

#![allow(dead_code)]

use lc_track::collider::TrackColliderQuery;
use lc_track::ground::{GroundHit, GroundQuery};
use lc_track::surfaces::SurfaceKind;
use lc_track::walls::TrackWallQuery;

pub fn hex_f64(h: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(h, 16).unwrap_or_else(|_| panic!("bad hex {h}")))
}

pub fn b64(s: &str) -> Vec<u8> {
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => u32::from(c - b'A'),
            b'a'..=b'z' => u32::from(c - b'a') + 26,
            b'0'..=b'9' => u32::from(c - b'0') + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("bad base64 {c}"),
        }
    };
    let s = s.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    for chunk in s.chunks(4) {
        let mut acc = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            acc |= val(c) << (18 - 6 * i);
        }
        let bytes = acc.to_be_bytes();
        out.extend_from_slice(&bytes[1..chunk.len()]);
    }
    out
}

/// Comparison tally: values compared, bit-exact, worst absolute difference.
#[derive(Default, Debug)]
pub struct Tally {
    pub points: usize,
    pub hits: usize,
    pub values: usize,
    pub exact: usize,
    pub worst: f64,
    pub many_groups: usize,
    pub near_queries: usize,
    pub near_ids: usize,
}

/// Heights and normals within this of the TS (m, and unit-normal components).
/// The card allows 1e-6; anything over 1e-12 would be a different triangle or branch.
pub const TOL: f64 = 1e-12;

impl Tally {
    fn val(&mut self, what: &str, ts: f64, rs: f64) {
        self.values += 1;
        if ts.to_bits() == rs.to_bits() {
            self.exact += 1;
            return;
        }
        let d = (ts - rs).abs();
        assert!(d <= TOL, "{what}: TS {ts:e}, Rust {rs:e} (|d| {d:e})");
        self.worst = self.worst.max(d);
    }
}

/// Parses `h nx ny nz surface layer` from `f`, checks `hit` against them.
fn check_full(t: &mut Tally, ctx: &str, f: &[&str], hit: &GroundHit, g: &TrackColliderQuery) {
    t.val(&format!("{ctx} height"), hex_f64(f[0]), hit.height);
    t.val(&format!("{ctx} nx"), hex_f64(f[1]), hit.nx);
    t.val(&format!("{ctx} ny"), hex_f64(f[2]), hit.ny);
    t.val(&format!("{ctx} nz"), hex_f64(f[3]), hit.nz);
    let surface = SurfaceKind::from_u8(f[4].parse().unwrap()).unwrap();
    assert_eq!(hit.surface, surface, "{ctx} surface");
    // The TS hit names its layer: the first of that name. The Rust index must name the same node
    let ts_layer: u16 = f[5].parse().unwrap();
    assert_eq!(g.layer_name(hit.layer_idx), g.layer_name(ts_layer), "{ctx} layer {} vs TS {ts_layer}", hit.layer_idx);
    let unique = g.layers().iter().filter(|l| Some(l.name.as_str()) == g.layer_name(ts_layer)).count() == 1;
    if unique {
        assert_eq!(hit.layer_idx, ts_layer, "{ctx} layer index");
    }
    let layer = &g.layers()[usize::from(hit.layer_idx)];
    assert_eq!((hit.grip, hit.props, hit.surface, hit.source), (layer.grip, layer.props, layer.surface, lc_track::collider::SOURCE_TRACK_COLLIDER), "{ctx} tags");
}

/// `q x z probe <ok fields> | <base ok> <base fields | = | ->`.
pub fn replay_point(t: &mut Tally, g: &TrackColliderQuery, line: &str) {
    let (left, right) = line.split_once(" | ").expect("q line");
    let f: Vec<&str> = left.split(' ').collect();
    let (x, z, probe) = (hex_f64(f[1]), hex_f64(f[2]), hex_f64(f[3]));
    let ctx = format!("query({x}, {z}, {probe})");
    let mut hit = GroundHit::default();
    let ok = g.query(x, z, probe, &mut hit);
    t.points += 1;
    assert_eq!(ok, f[4] == "1", "{ctx}: hit");
    if ok {
        t.hits += 1;
        check_full(t, &ctx, &f[5..], &hit, g);
    } else {
        assert_eq!(hit, GroundHit::default(), "{ctx}: a miss leaves out alone");
    }
    let r: Vec<&str> = right.split(' ').collect();
    let mut base = GroundHit::default();
    let ok_b = g.query_base(x, z, probe, &mut base).expect("a collider has query_base");
    assert_eq!(ok_b, r[0] == "1", "{ctx}: base hit");
    if !ok {
        assert_eq!(r.len(), 1);
        return;
    }
    let fields: Vec<&str> = if r[1] == "=" { f[5..].to_vec() } else { r[1..].to_vec() };
    check_full(t, &format!("{ctx} base"), &fields, &base, g);
}

/// `m n full probe xs.. zs.. mask <fields per found point>`.
pub fn replay_many(t: &mut Tally, g: &TrackColliderQuery, line: &str) {
    let f: Vec<&str> = line.split(' ').collect();
    let n: usize = f[1].parse().unwrap();
    let full: usize = f[2].parse().unwrap();
    let probe = hex_f64(f[3]);
    let xs: Vec<f64> = f[4..4 + n].iter().map(|h| hex_f64(h)).collect();
    let zs: Vec<f64> = f[4 + n..4 + 2 * n].iter().map(|h| hex_f64(h)).collect();
    let mask: u16 = f[4 + 2 * n].parse().unwrap();
    let mut outs = vec![GroundHit::default(); n];
    let got = g.query_many(&xs, &zs, probe, &mut outs, full).expect("a collider has query_many");
    let ctx = format!("query_many({xs:?}, {zs:?}, {probe}, full {full})");
    assert_eq!(got, mask, "{ctx}: mask");
    t.many_groups += 1;
    let mut at = 5 + 2 * n;
    for i in 0..n {
        let mut single = GroundHit::default();
        let ok = g.query(xs[i], zs[i], probe, &mut single);
        assert_eq!(ok, mask & (1 << i) != 0, "{ctx}: point {i} as a single query");
        if mask & (1 << i) == 0 {
            assert_eq!(outs[i], GroundHit::default(), "{ctx}: point {i} untouched");
            continue;
        }
        if i < full {
            check_full(t, &format!("{ctx} point {i}"), &f[at..at + 6], &outs[i], g);
            assert_eq!(outs[i], single, "{ctx}: point {i} as query answers it");
            at += 6;
        } else {
            t.val(&format!("{ctx} point {i} height"), hex_f64(f[at]), outs[i].height);
            assert_eq!(outs[i].height.to_bits(), single.height.to_bits(), "{ctx}: point {i} height as query");
            at += 1;
        }
    }
    assert_eq!(at, f.len(), "{ctx}: fields left over");
}

/// `n x z r cap count ids..`.
pub fn replay_near(t: &mut Tally, w: &TrackWallQuery, line: &str) {
    let f: Vec<&str> = line.split(' ').collect();
    let (x, z, r) = (hex_f64(f[1]), hex_f64(f[2]), hex_f64(f[3]));
    let cap: usize = f[4].parse().unwrap();
    let count: usize = f[5].parse().unwrap();
    let want: Vec<i32> = f[6..].iter().map(|s| s.parse().unwrap()).collect();
    let mut out = vec![-7i32; cap];
    let n = w.near(x, z, r, &mut out);
    assert_eq!((n, &out[..n]), (count, &want[..]), "near({x}, {z}, {r}, cap {cap})");
    assert!(out[n..].iter().all(|&v| v == -7), "near wrote past its count");
    t.near_queries += 1;
    t.near_ids += n;
}
