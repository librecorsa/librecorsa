//! Istanbul Park's real colliders (65,320 ground triangles, 2,166 wall segments)
//! against the TypeScript ones: the LCTG / LCTW blobs `gen_collider.mts istanbul`
//! encoded with `track-codec.ts`, decoded here, must answer every recorded
//! `query`, `query_base`, `query_many` and `near` as the TS
//! `fromBuffers(decode…(bytes))` did (`tests/oracle/istanbul_park.txt`).
//!
//! The 8.8 MB of blobs stay out of git: the generator writes them to
//! `target/lc-track-oracle/` (or `$LC_TRACK_ORACLE_DIR`), and the vectors hold
//! each blob's length and SHA-256. A clone without them skips this test with a
//! note, unless `LC_TRACK_REQUIRE_ISTANBUL=1`, which makes a missing or stale blob
//! a failure.

mod common;

use common::{Tally, check_layers, replay_many, replay_near, replay_point};
use lc_track::collider::TrackColliderQuery;
use lc_track::walls::TrackWallQuery;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

fn blob_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

/// The blob named in a `blob <kind> <len> <sha256>` record (`<kind> <len> <sha256>` here), if it is there and is the one the vectors came from.
fn load(dir: &std::path::Path, record: &str) -> Result<Vec<u8>, String> {
    let f: Vec<&str> = record.split(' ').collect();
    let path = dir.join(format!("istanbul_park.{}", f[0]));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len().to_string() != f[1] || digest != f[2] {
        return Err(format!("{} is not the blob the vectors came from ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

#[test]
fn istanbul_park_answers_as_the_ts() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/oracle/istanbul_park.txt")).unwrap();
    let dir = blob_dir();
    let records: Vec<&str> = text.lines().filter_map(|l| l.strip_prefix("blob ")).collect();
    let blobs: Result<Vec<Vec<u8>>, String> = records.iter().map(|r| load(&dir, r)).collect();
    let blobs = match blobs {
        Ok(b) => b,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park blobs required: {why}");
            println!("SKIP  Istanbul Park blobs not here ({why}): run tests/oracle/gen_collider.mts istanbul to write them");
            return;
        }
    };
    let ground = TrackColliderQuery::from_lctg_bytes(&blobs[0]).unwrap();
    let walls = TrackWallQuery::from_lctw_bytes(&blobs[1]).unwrap();
    assert_eq!((ground.triangle_count(), walls.segment_count()), (65_320, 2_166));
    let splits = ground.cell_splits().0.iter().filter(|&&s| s >= 0).count();
    println!("Istanbul Park: {ground:?}, {splits} split cells; {walls:?}");
    let layers = check_layers(&ground, &text);
    println!("Istanbul Park: {layers} layers decoded as the TS decoded them");

    let mut t = Tally::default();
    for line in text.lines() {
        match line.split(' ').next().unwrap() {
            "q" => replay_point(&mut t, &ground, line),
            "m" => replay_many(&mut t, &ground, line),
            "n" => replay_near(&mut t, &walls, line),
            _ => {}
        }
    }
    println!(
        "Istanbul Park: {} points ({} on the ground), {} query_many groups; {} values, {} bit-exact, worst |d| {:e}; {} near queries, {} segment ids, all in the TS order",
        t.points, t.hits, t.many_groups, t.values, t.exact, t.worst, t.near_queries, t.near_ids
    );
    assert!(t.points >= 200 && t.hits >= 200 && t.many_groups >= 150 && t.near_queries >= 200 && t.near_ids > 300, "{t:?}");
}
