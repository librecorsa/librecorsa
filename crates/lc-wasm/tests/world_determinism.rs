//! The world scenario the WASM bundles must reproduce bit for bit (`tests/fixtures/world_scenario.json`): three cars,
//! two real LCS4 setups (one loaded before its car is spawned, one after), 0.35 mm of standing water and contact,
//! stepped through the shared-buffer image 25 fixed steps at a time for 250 steps, as the worker steps it.
//!
//! The native run prints and locks three digests: the world's `state_sha256_hex()`, the SHA-256 of the final
//! 23,808-byte image, and the SHA-256 of every call's image in turn. `scripts/verify-wasm-determinism.mjs` runs the
//! same fixture on `lc-sim-st` and `lc-sim-mt` and must reach the same three.

use lc_ai::SimWorld;
use lc_sim::abi::{
    self, CarPoseFrame, HudFrame, InputCommand, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES, TrackSectorFluxBuffer, pose_flag,
};
use lc_sim::setup_wire::{ChassisSetup, decode_chassis_setup_wire, encode_chassis_setup_wire_array};
use serde_json::Value;
use sha2::{Digest, Sha256};

fn fixture() -> Value {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/world_scenario.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap()
}

fn index(v: &Value) -> usize {
    usize::try_from(v.as_u64().unwrap()).unwrap()
}

/// The scenario's command for call `k`, as the page writes one: `seq`, flags, the frame time and the pedals.
#[allow(clippy::cast_possible_truncation)]
fn command(c: &Value, k: usize, steps: u32) -> InputCommand {
    let mut cmd = InputCommand::zeroed();
    cmd.seq = u32::try_from(k + 1).unwrap();
    cmd.flags = u32::try_from(c["flags"].as_u64().unwrap()).unwrap();
    cmd.frame_dt_s = f64::from(steps) * abi::FIXED_DT_S;
    cmd.throttle = num(&c["throttle"]) as f32;
    cmd.brake = num(&c["brake"]) as f32;
    cmd.steer = num(&c["steer"]) as f32;
    cmd.folded_frames = 1;
    cmd
}

struct Run {
    world: SimWorld,
    image: Vec<u8>,
    chain: [u8; 32],
    ticks: Vec<u32>,
}

/// The scenario, applying only the setups of the cars in `setups` (to show each one changes the result).
fn run(f: &Value, setups: &[usize]) -> Run {
    let mut world = SimWorld::on_flat_ground_v3();
    for op in f["ops"].as_array().unwrap() {
        match op["op"].as_str().unwrap() {
            "setup" if setups.contains(&index(&op["car"])) => world.load_setup_lcs4(index(&op["car"]), &unhex(op["lcs4"].as_str().unwrap())).unwrap(),
            "setup" => {}
            "spawn" => world
                .spawn_car(
                    index(&op["car"]),
                    u32::try_from(op["vehicle"].as_u64().unwrap()).unwrap(),
                    num(&op["x"]),
                    num(&op["y"]),
                    num(&op["z"]),
                    num(&op["yaw"]),
                    num(&op["speed"]),
                )
                .unwrap(),
            "water" => world.set_water_mm(num(&op["mm"])),
            other => panic!("unknown op {other}"),
        }
    }
    let steps = u32::try_from(f["steps_per_call"].as_u64().unwrap()).unwrap();
    let mut image = vec![0u8; SAB_TOTAL_BYTES];
    let mut chain = Sha256::new();
    let mut ticks = Vec::new();
    for (k, c) in f["commands"].as_array().unwrap().iter().enumerate() {
        command(c, k, steps).write_le(&mut image[abi::sab_cmd_offset(0)..]);
        abi::write_header_ffb_write_idx(&mut image, 0);
        ticks.push(world.step_sab_image(&mut image, steps).unwrap());
        chain.update(&image);
    }
    Run { world, image, chain: chain.finalize().into(), ticks }
}

#[test]
fn scenario_setups_are_real_wires() {
    let f = fixture();
    for op in f["ops"].as_array().unwrap().iter().filter(|o| o["op"] == "setup") {
        let bytes = unhex(op["lcs4"].as_str().unwrap());
        assert_eq!(bytes.len(), 260);
        let s = decode_chassis_setup_wire(&bytes).unwrap();
        assert_ne!(s, ChassisSetup::default());
        assert_eq!(encode_chassis_setup_wire_array(&s)[..], bytes[..], "the wire is the one the encoder writes");
    }
}

#[test]
fn world_scenario_hashes() {
    let f = fixture();
    let r = run(&f, &[0, 2]);
    let state = r.world.state_sha256_hex();
    let sab = hex(&Sha256::digest(&r.image));
    let chain = hex(&r.chain);
    println!("world scenario: state_sha256={state}");
    println!("world scenario: sab_sha256={sab}");
    println!("world scenario: sab_chain_sha256={chain}");
    println!("world scenario: ticks {:?}, {} contact incidents", r.ticks, r.world.incident_count());

    // It ran, and it wrote what the worker reads
    assert_eq!(r.ticks, (1..=10).map(|k| k * 25).collect::<Vec<u32>>());
    assert!(r.world.incident_count() > 0, "the scenario must have contact");
    for place in 0..20 {
        let p = CarPoseFrame::read_le(&r.image[abi::sab_pose_offset(0, place)..]);
        if place < 3 {
            assert!(p.flags & pose_flag::VALID != 0 && p.speed_kmh > 10.0 && p.pos[2] > 0.0, "car {place}: {p:?}");
            assert_eq!(p.flags & pose_flag::PLAYER != 0, place == 0);
            assert_eq!(usize::from(p.car_index), place);
        } else {
            assert_eq!(p.flags, 0, "grid place {place} has no car");
        }
    }
    let hud = HudFrame::read_le(&r.image[abi::sab_hud_offset(0)..]);
    assert_eq!((hud.abi_magic, hud.tick_seq, hud.active_car_count), (abi::ABI_MAGIC, 250, 3));
    assert!(hud.speed_kmh > 10.0 && hud.rpm > 0.0 && hud.fuel_kg > 0.0, "{hud:?}");
    assert!((hud.water_depth_mm - 0.35).abs() < 1e-6);
    let n = abi::read_header_ffb_write_idx(&r.image) as usize;
    assert_eq!(n, 25);
    let ffb: Vec<f32> = (0..n)
        .map(|k| {
            let at = SAB_FFB_RING_OFFSET + k * 4;
            f32::from_le_bytes([r.image[at], r.image[at + 1], r.image[at + 2], r.image[at + 3]])
        })
        .collect();
    assert!(ffb.iter().any(|&x| x != 0.0) && ffb.iter().all(|x| x.is_finite()), "{ffb:?}");
    let flux = TrackSectorFluxBuffer::read_le(&r.image[abi::sab_flux_offset(0)..]);
    assert_eq!((flux.seq, flux.sector_count), (250, 0), "no track evolution on flat ground");

    // Each setup reaches its car: the one kept for the spawn (car 0) and the one applied live (car 2)
    let bare = run(&f, &[]).world.state_sha256_hex();
    let only_spawned = run(&f, &[0]).world.state_sha256_hex();
    let only_live = run(&f, &[2]).world.state_sha256_hex();
    assert_ne!(only_spawned, bare, "the setup kept for car 0's spawn changed nothing");
    assert_ne!(only_live, bare, "the setup applied live to car 2 changed nothing");
    assert_ne!(only_spawned, state, "car 2's live setup changed nothing");
    assert_ne!(only_live, state, "car 0's setup changed nothing");

    // The locked digests the WASM bundles must reproduce
    let expect = &f["expect"];
    assert_eq!(state, expect["state_sha256"].as_str().unwrap());
    assert_eq!(sab, expect["sab_sha256"].as_str().unwrap());
    assert_eq!(chain, expect["sab_chain_sha256"].as_str().unwrap());
}

#[test]
fn refusals_leave_the_world_alone() {
    let mut w = SimWorld::on_flat_ground();
    let mut short = vec![0u8; SAB_TOTAL_BYTES - 1];
    assert!(w.step_sab_image(&mut short, 1).is_err());
    let mut image = vec![0u8; SAB_TOTAL_BYTES];
    assert!(w.step_sab_image(&mut image, 0).is_err());
    assert!(w.step_sab_image(&mut image, 1001).is_err());
    assert!(w.spawn_car(20, 0, 0.0, 0.0, 0.0, 0.0, 0.0).is_err());
    assert!(w.spawn_car(0, 7, 0.0, 0.0, 0.0, 0.0, 0.0).is_err());
    assert!(w.spawn_car(0, 0, f64::NAN, 0.0, 0.0, 0.0, 0.0).is_err());
    assert!(w.load_setup_lcs4(0, &[0u8; 260]).is_err());
    assert!(w.load_track_lctg(b"nope").is_err());
    assert!(w.load_walls_lctw(b"nope").is_err());
    assert!(w.register_car_config_json(9, "{}").is_err());
    assert_eq!(w.steps(), 0);
    assert!(w.cars().is_empty());
    // A registered car under a new code spawns like a built-in one
    w.register_car_config_json(9, lc_sim::config::AMG_GT3_JSON).unwrap();
    w.spawn_car(4, 9, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap();
    assert_eq!((w.cars().len(), w.cars()[0].car_index), (1, 4));
    assert_eq!(w.step_sab_image(&mut image, 3).unwrap(), 3);
}
