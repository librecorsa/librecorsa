//! The LCTG / LCTW decoders, `TrackColliderQuery` and `TrackWallQuery` against
//! the TypeScript ones, on a small collider the TS built from meshes
//! (`tests/oracle/collider_synth.txt`, from `gen_collider.mts synth`): its
//! blobs decode, answer every recorded query as `fromBuffers(decode…)` did, and
//! every malformed blob is refused for the reason the TS refused it.

mod common;

use common::{Tally, b64, check_layers, replay_many, replay_near, replay_point};
use lc_track::codec::{TrackCodecError, decode_lctg, decode_lctw};
use lc_track::collider::TrackColliderQuery;
use lc_track::ground::{GROUND_QUERY_MANY_MAX, GroundHit, GroundQuery};
use lc_track::walls::TrackWallQuery;

fn synth() -> String {
    std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/collider_synth.txt")).unwrap()
}

/// The blob of a `<tag> <base64>` record.
fn blob(text: &str, tag: &str) -> Vec<u8> {
    let prefix = format!("{tag} ");
    b64(text.lines().find_map(|l| l.strip_prefix(&prefix)).unwrap_or_else(|| panic!("no {tag}")))
}

fn unfitted(g: &[u8]) -> Vec<u8> {
    let mut b = g.to_vec();
    b[32..36].copy_from_slice(&0u32.to_le_bytes());
    b
}

#[test]
fn synthetic_collider_answers_as_the_ts() {
    let text = synth();
    let g_bytes = blob(&text, "lctg");
    let fitted = TrackColliderQuery::from_lctg_bytes(&g_bytes).unwrap();
    let unfit = TrackColliderQuery::from_lctg_bytes(&unfitted(&g_bytes)).unwrap();
    let walls = TrackWallQuery::from_lctw_bytes(&blob(&text, "lctw")).unwrap();
    assert!(fitted.fitted() && !unfit.fitted());
    let layers = check_layers(&fitted, &text);
    println!("{layers} layers decoded as the TS decoded them (names, surfaces, flags, every float to the bit)");
    let splits = fitted.cell_splits().0.iter().filter(|&&s| s >= 0).count();
    println!("synthetic: {fitted:?}, {splits} split cell(s), {walls:?}");
    assert!(splits >= 1, "a dense cell is split");
    let flags: Vec<(bool, bool)> = fitted.layers().iter().map(|l| (l.override_ground, l.fallback_ground)).collect();
    assert!(flags.iter().any(|f| f.0) && flags.iter().any(|f| f.1), "override and fallback layers present");

    let mut ground = &fitted;
    let mut tallies = [Tally::default(), Tally::default(), Tally::default()];
    let mut which = 0;
    for line in text.lines() {
        match line.split(' ').next().unwrap() {
            "ground" => {
                (ground, which) = if line == "ground fitted" { (&fitted, 0) } else { (&unfit, 1) };
            }
            "walls" => which = 2,
            "q" => replay_point(&mut tallies[which], ground, line),
            "m" => replay_many(&mut tallies[which], ground, line),
            "n" => replay_near(&mut tallies[which], &walls, line),
            _ => {}
        }
    }
    for (label, t) in ["fitted", "unfitted", "walls"].iter().zip(&tallies) {
        println!(
            "{label}: {} points ({} on the ground), {} query_many groups, {} values: {} bit-exact, worst |d| {:e}; {} near queries, {} ids",
            t.points, t.hits, t.many_groups, t.values, t.exact, t.worst, t.near_queries, t.near_ids
        );
    }
    assert!(tallies[0].points > 500 && tallies[0].hits > 400 && tallies[0].many_groups >= 45);
    assert!(tallies[1].points > 150 && tallies[1].many_groups >= 12);
    assert!(tallies[2].near_queries >= 150 && tallies[2].near_ids > 500);
}

/// The TS refusal reason a Rust error stands for (the generator's `category`).
fn category(e: &TrackCodecError) -> &'static str {
    use TrackCodecError as E;
    match e {
        E::TruncatedHeader { .. } => "header",
        E::BadMagic(_) => "magic",
        E::UnsupportedVersion(_) => "version",
        E::UnknownHeaderFlags(_) => "hflags",
        E::ReservedNotZero => "reserved",
        E::OriginNotFinite => "origin",
        E::TooManyLayers(_) => "layercount",
        E::TruncatedLayerTable { .. } => "layertable",
        E::BadSurfaceCode { .. } => "surface",
        E::UnknownLayerFlags { .. } => "lflags",
        E::LayerPaddingNotZero { .. } => "lpad",
        E::LayerFloatNotFinite { .. } => "lfloat",
        E::SectionPastEnd { .. } | E::SizeOverflow => "past",
        E::PaddingNotZero { .. } => "pad",
        E::TrailingBytes(_) => "trailing",
        E::NameOutOfRange { .. } => "name",
        E::NameNotUtf8 { .. } => "utf8",
        E::TriangleLayerOutOfRange { .. } => "trilayer",
        E::TriangleUvOutOfRange { .. } => "uv",
        E::GridTooSmall { .. } => "gridsmall",
        E::CellStartNotZero(_) => "cs0",
        E::CellStartEnd { .. } => "csend",
        E::CellStartPastEnd { .. } => "cspast",
        E::CellStartDecreases { .. } => "csdec",
        E::CellEntryOutOfRange { .. } => "entry",
        E::SplitCount { .. } => "splitcount",
        E::SplitOutOfOrder { .. } => "splitorder",
        E::UnsplitWithK { .. } => "unsplitk",
        E::CellStartCount { .. } => "cscount",
        // Only arrays handed over on their own have it (collider_parts.rs), never a blob
        E::PartLength { .. } => "partlength",
    }
}

fn hex_bytes(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn malformed_blobs_refused_as_the_ts_refuses_them() {
    let text = synth();
    let g = blob(&text, "lctg");
    let w = blob(&text, "lctw");
    let ew = blob(&text, "lctw_empty");
    let pw = blob(&text, "lctw_pad");
    let (mut refused, mut accepted) = (0, 0);
    for line in text.lines().filter(|l| l.starts_with("r ")) {
        let f: Vec<&str> = line.split(' ').collect();
        let (kind, name, verdict, op) = (f[1], f[2], f[3], f[4]);
        let base = match (kind, name) {
            ("w", "ground_blob") => &g,
            ("w", n) if n.starts_with("empty") => &ew,
            ("w", n) if n.starts_with("pad") => &pw,
            ("w", _) => &w,
            _ => &g,
        };
        let mut b = base.clone();
        match op {
            "set" => {
                let at: usize = f[5].parse().unwrap();
                let bytes = hex_bytes(f[6]);
                b[at..at + bytes.len()].copy_from_slice(&bytes);
            }
            "trunc" => b.truncate(f[5].parse().unwrap()),
            "append" => b.resize(b.len() + f[5].parse::<usize>().unwrap(), 0),
            _ => panic!("op {op}"),
        }
        let got = if kind == "g" { decode_lctg(&b).map(Some) } else { decode_lctw(&b).map(|_| None) };
        match got {
            Ok(q) => {
                assert_eq!(verdict, "ok", "{kind} {name}: TS refused ({verdict}), Rust accepted");
                accepted += 1;
                if let (Some(q), Some(names)) = (q, f.get(7)) {
                    let want: Vec<String> = names.split(',').map(|h| if h == "-" { String::new() } else { String::from_utf8(hex_bytes(h)).unwrap() }).collect();
                    let have: Vec<String> = q.layers().iter().map(|l| l.name.clone()).collect();
                    assert_eq!(have, want, "{kind} {name}: layer names");
                }
            }
            Err(e) => {
                assert_eq!(category(&e), verdict, "{kind} {name}: Rust refused with {e} ({e:?})");
                refused += 1;
            }
        }
    }
    println!("malformed corpus: {refused} refused for the TS's reason, {accepted} accepted as the TS accepted them");
    assert!(refused >= 75 && accepted >= 9);
}

#[test]
fn every_prefix_of_a_blob_is_refused_without_a_panic() {
    let text = synth();
    for (tag, wall) in [("lctg", false), ("lctw", true), ("lctw_empty", true), ("lctw_pad", true)] {
        let b = blob(&text, tag);
        let lens: Vec<usize> = (0..b.len().min(256)).chain((256..b.len()).step_by(61)).chain(b.len().saturating_sub(64)..b.len()).collect();
        for len in lens {
            let ok = if wall { decode_lctw(&b[..len]).is_ok() } else { decode_lctg(&b[..len]).is_ok() };
            assert!(!ok, "{tag} prefix of {len} of {} bytes accepted", b.len());
        }
        assert!(if wall { decode_lctw(&b).is_ok() } else { decode_lctg(&b).is_ok() });
    }
}

#[test]
fn query_many_takes_sixteen_points_and_answers_each_as_query() {
    let text = synth();
    let g = TrackColliderQuery::from_lctg_bytes(&blob(&text, "lctg")).unwrap();
    assert_eq!(GROUND_QUERY_MANY_MAX, 16);
    let mut groups = 0;
    for gi in 0..200u32 {
        let (x, z) = (0.9 + f64::from(gi * 37 % 580) * 0.1, 0.3 + f64::from(gi * 23 % 390) * 0.1);
        let n = 9 + (gi as usize % 8);
        // A 3 x 5 patch (and a 16th point) over whatever cells it straddles
        let xs: Vec<f64> = (0..n).map(|i| x + (i % 5) as f64 * 0.11 - 0.22).collect();
        let zs: Vec<f64> = (0..n).map(|i| z + (i / 5) as f64 * 0.09 - 0.09).collect();
        let full = [n, 1, 5, 0][gi as usize % 4];
        let mut outs = vec![GroundHit::default(); n];
        let mask = g.query_many(&xs, &zs, 100.0, &mut outs, full).unwrap();
        for i in 0..n {
            let mut one = GroundHit::default();
            let ok = g.query(xs[i], zs[i], 100.0, &mut one);
            assert_eq!(mask & (1 << i) != 0, ok, "group {gi} point {i}");
            if ok && i < full {
                assert_eq!(outs[i], one, "group {gi} point {i}");
            } else if ok {
                assert_eq!(outs[i].height.to_bits(), one.height.to_bits(), "group {gi} point {i} height");
            }
        }
        // More points than it takes: the first sixteen answered, the rest left alone
        let xs17: Vec<f64> = (0..17).map(|i| x + f64::from(i) * 0.01).collect();
        let mut outs17 = vec![GroundHit::default(); 17];
        let m17 = g.query_many(&xs17, &[z; 17], 100.0, &mut outs17, 17).unwrap();
        assert_eq!(outs17[16], GroundHit::default());
        assert_eq!(m17 & 0x8000 != 0, g.query(xs17[15], z, 100.0, &mut GroundHit::default()));
        groups += 1;
    }
    println!("{groups} groups of 9 to 16 points and 17-point calls: every point as query answers it");
}

#[test]
fn empty_walls_find_nothing() {
    let w = TrackWallQuery::from_lctw_bytes(&blob(&synth(), "lctw_empty")).unwrap();
    assert_eq!((w.segment_count(), w.grid()), (0, (0.0, 0.0, 1, 1)));
    assert_eq!(w.near(0.5, 0.5, 100.0, &mut [0; 8]), 0);
}

#[test]
fn errors_print() {
    let e = decode_lctg(&[0; 10]).unwrap_err();
    assert_eq!(e.to_string(), "truncated header (10 of 64 bytes)");
    let mut b = blob(&synth(), "lctw");
    b[0] = b'X';
    assert_eq!(decode_lctw(&b).unwrap_err().to_string(), "bad magic 0x57544358");
}
