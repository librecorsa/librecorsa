//! A collider made from a blob's head and its arrays (`from_parts`) is the one its whole blob decodes to, bit for bit,
//! and arrays that do not fit the head are refused.

use lc_track::codec::{ColliderParts, TrackCodecError};
use lc_track::collider::TrackColliderQuery;
use lc_track::ground::{GroundHit, GroundQuery};

mod common;

fn blob() -> Vec<u8> {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/collider_synth.txt")).unwrap();
    common::b64(text.lines().find_map(|l| l.strip_prefix("lctg ")).unwrap())
}

fn u32_at(b: &[u8], at: usize) -> usize {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap()) as usize
}

/// The blob cut into its head and its arrays, as `encodeTrackColliderHead` and the page's own arrays are.
fn cut(b: &[u8]) -> (Vec<u8>, ColliderParts) {
    let (tris, uv, starts, cell_tris, splits) = (u32_at(b, 40), u32_at(b, 44), u32_at(b, 48), u32_at(b, 52), u32_at(b, 56));
    let start = 64 + 64 * u32_at(b, 36);
    let mut at = start;
    let mut next = |bytes: usize| {
        let s = &b[at..at + bytes];
        at = (at + bytes).div_ceil(8) * 8;
        s
    };
    let f = |s: &[u8]| s.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let u = |s: &[u8]| s.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let i = |s: &[u8]| s.chunks_exact(4).map(|c| i32::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let parts = ColliderParts {
        tris: f(next(tris * 36)),
        tri_layer: next(tris).to_vec(),
        tri_uv_at: i(next(tris * 4)),
        tri_uv: f(next(uv * 4)),
        tri_normal: f(next(tris * 12)),
        tri_vert_normal: f(next(tris * 36)),
        cell_start: u(next(starts * 4)),
        cell_tris: u(next(cell_tris * 4)),
        cell_split: i(next(splits * 4)),
        cell_split_k: next(splits).to_vec(),
    };
    let mut head = b[..start].to_vec();
    head.extend_from_slice(&b[at..]);
    (head, parts)
}

/// Every number of a hit, as bits.
fn bits(h: &GroundHit) -> String {
    format!("{h:?}")
}

#[test]
fn parts_make_the_collider_the_blob_does() {
    let b = blob();
    let whole = TrackColliderQuery::from_lctg_bytes(&b).unwrap();
    let (head, parts) = cut(&b);
    let made = TrackColliderQuery::from_parts(&head, parts).unwrap();
    assert_eq!(whole.triangle_count(), made.triangle_count());
    assert_eq!(whole.grid(), made.grid());
    assert_eq!(whole.cell_splits(), made.cell_splits());
    assert_eq!(whole.fitted(), made.fitted());
    assert_eq!(format!("{:?}", whole.layers()), format!("{:?}", made.layers()));
    for t in 0..whole.triangle_count() {
        assert_eq!(whole.tri_normal(t).map(f32::to_bits), made.tri_normal(t).map(f32::to_bits));
    }
    let (x0, z0, nx, nz) = whole.grid();
    let (mut asked, mut on) = (0, 0);
    for ix in 0..f64::from(nx) as i32 * 8 {
        for iz in 0..f64::from(nz) as i32 * 8 {
            let (x, z) = (x0 + f64::from(ix) * 0.5 + 0.13, z0 + f64::from(iz) * 0.5 + 0.07);
            let (mut p, mut q) = (GroundHit::default(), GroundHit::default());
            let hit = whole.query(x, z, 50.0, &mut p);
            assert_eq!(hit, made.query(x, z, 50.0, &mut q));
            assert_eq!(bits(&p), bits(&q), "at {x}, {z}");
            asked += 1;
            on += i32::from(hit);
        }
    }
    println!("{asked} points, {on} on the ground, all alike");
    assert!(on > 100, "{on} points on the ground");
}

#[test]
fn arrays_that_do_not_fit_are_refused() {
    let b = blob();
    let refused = |change: fn(&mut ColliderParts)| {
        let (head, mut parts) = cut(&b);
        change(&mut parts);
        TrackColliderQuery::from_parts(&head, parts).unwrap_err()
    };
    let part = |e: TrackCodecError| match e {
        TrackCodecError::PartLength { part, .. } => part,
        e => panic!("{e:?}"),
    };
    assert_eq!(part(refused(|p| p.tris.truncate(p.tris.len() - 1))), "tris");
    assert_eq!(part(refused(|p| p.tri_layer.push(0))), "triLayer");
    assert_eq!(part(refused(|p| p.tri_uv_at.truncate(p.tri_uv_at.len() - 1))), "triUVAt");
    assert_eq!(part(refused(|p| p.tri_uv.push(0.0))), "triUV");
    assert_eq!(part(refused(|p| p.tri_normal.truncate(p.tri_normal.len() - 1))), "triNormal");
    assert_eq!(part(refused(|p| p.tri_vert_normal.clear())), "triVertNormal");
    assert_eq!(part(refused(|p| p.cell_start.truncate(p.cell_start.len() - 1))), "cellStart");
    assert_eq!(part(refused(|p| p.cell_tris.push(0))), "cellTris");
    assert_eq!(part(refused(|p| p.cell_split.push(-1))), "cellSplit");
    assert_eq!(part(refused(|p| p.cell_split_k.truncate(p.cell_split_k.len() - 1))), "cellSplitK");
    // Right lengths, wrong contents: the blob's own checks
    assert!(matches!(refused(|p| p.tri_layer[0] = 254), TrackCodecError::TriangleLayerOutOfRange { tri: 0, layer: 254 }));
    assert!(matches!(refused(|p| p.cell_tris[0] = u32::MAX), TrackCodecError::CellEntryOutOfRange { at: 0, .. }));
    // A whole blob is no head
    let (_, parts) = cut(&b);
    assert!(matches!(TrackColliderQuery::from_parts(&b, parts), Err(TrackCodecError::TrailingBytes(_) | TrackCodecError::PaddingNotZero { .. } | TrackCodecError::NameNotUtf8 { .. })));
}
