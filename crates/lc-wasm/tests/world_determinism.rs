//! The world scenarios the WASM bundles must reproduce bit for bit, stepped through the shared-buffer image 25 fixed
//! steps at a time, as the worker steps them:
//!
//! - `tests/fixtures/world_scenario.json`, on V3 (`WasmSimWorld::new_v3()`): three cars, two real LCS4 setups (one
//!   loaded before its car is spawned, one after), 0.35 mm of standing water and contact, 250 steps.
//! - `tests/fixtures/world_scenario_v4.json`, on the default V4 (`WasmSimWorld::new()`): four cars, LCS4 setups that
//!   move every V4 slider, the live track evolution, 1.2 mm of water, shifts, braking and a weave, 300 steps.
//!
//! Each native run prints and locks three digests: the world's `state_sha256_hex()`, the SHA-256 of the final
//! 23,808-byte image, and the SHA-256 of every call's image in turn. `scripts/verify-wasm-determinism.mjs` runs the
//! same fixtures on `lc-sim-st` and `lc-sim-mt` and must reach the same three.

use lc_ai::SimWorld;
use lc_sim::abi::{
    self, CarPoseFrame, HudFrame, InputCommand, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES, TrackSectorFluxBuffer, pose_flag,
};
use lc_sim::setup_wire::{ChassisSetup, decode_chassis_setup_wire, encode_chassis_setup_wire_array};
use serde_json::Value;
use sha2::{Digest, Sha256};

fn fixture() -> Value {
    load_fixture("world_scenario.json")
}

fn load_fixture(name: &str) -> Value {
    let text = std::fs::read_to_string(format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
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

/// The V3 scenario, applying only the setups of the cars in `setups` (to show each one changes the result).
fn run(f: &Value, setups: &[usize]) -> Run {
    run_on(SimWorld::on_flat_ground_v3(), f, setups)
}

/// A scenario on `world`, applying only the setups of the cars in `setups`.
fn run_on(mut world: SimWorld, f: &Value, setups: &[usize]) -> Run {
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
            "evolution" => world.init_track_evolution(num(&op["length_m"]), num(&op["base_c"])),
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

#[test]
#[allow(clippy::too_many_lines)]
fn world_scenario_v4_hashes() {
    let f = load_fixture("world_scenario_v4.json");
    assert_eq!(lc_sim::PhysicsModel::default(), lc_sim::PhysicsModel::V4);
    let r = run_on(SimWorld::on_flat_ground(), &f, &[0, 1]);
    let state = r.world.state_sha256_hex();
    let sab = hex(&Sha256::digest(&r.image));
    let chain = hex(&r.chain);
    println!("world scenario v4: state_sha256={state}");
    println!("world scenario v4: sab_sha256={sab}");
    println!("world scenario v4: sab_chain_sha256={chain}");
    println!("world scenario v4: ticks {:?}, {} contact incidents", r.ticks, r.world.incident_count());
    assert!(r.world.cars().iter().all(|c| c.vehicle.model == lc_sim::PhysicsModel::V4));
    assert_eq!(r.ticks, (1..=12).map(|k| k * 25).collect::<Vec<u32>>());

    let hud = HudFrame::read_le(&r.image[abi::sab_hud_offset(0)..]);
    assert_eq!((hud.abi_magic, hud.tick_seq, hud.active_car_count), (abi::ABI_MAGIC, 300, 4));
    println!(
        "hud: twist {:.3e} rad, pads {:?} °C, trail {:?} m, lift {:?}, lock {:?}, marbles {:?}, graining {:?}, flat {:?} mm, wake df {:.4} cooling {:.4}, track_s {:.2} m",
        hud.chassis_twist_rad,
        hud.brake_pad_temp_c,
        hud.pneumatic_trail_m,
        hud.hydroplane_lift_frac,
        hud.lock_share,
        hud.marble_pickup,
        hud.tyre_graining,
        hud.flat_spot_amp_mm,
        hud.wake_df_deficit,
        hud.wake_cooling_deficit,
        hud.track_s_m
    );

    // The live track flux: 64 sectors, rubber laid, the asphalt warmed where the cars slid, spray in the wet
    let flux = TrackSectorFluxBuffer::read_le(&r.image[abi::sab_flux_offset(0)..]);
    assert_eq!((flux.seq, flux.sector_count), (300, 64));
    assert!((flux.track_length_m - 1500.0).abs() < 1e-3 && (flux.base_track_temp_c - 30.0).abs() < 1e-3);
    let all = || flux.sectors.iter();
    assert!(all().all(|e| [e.rubber, e.marbles, e.water_depth_mm, e.drying_ribbon, e.temp_delta_c, e.spray_flux].iter().all(|x| x.is_finite())));
    let spray: f32 = all().map(|e| e.spray_flux).sum();
    let warmest = all().map(|e| e.temp_delta_c).fold(f32::NEG_INFINITY, f32::max);
    let rubber_max = all().map(|e| e.rubber).fold(0.0, f32::max);
    println!("flux: rubber max {rubber_max:.6}, warmest {warmest:+.6} °C, spray {spray:.4} L/s, water {:.3} mm", flux.sectors[0].water_depth_mm);
    assert!(spray > 0.0 && warmest > 0.0 && rubber_max > 0.65 /* the natural level */);
    let water = f["ops"].as_array().unwrap().iter().find(|o| o["op"] == "water").map_or(0.0, |o| num(&o["mm"]));
    assert!(all().all(|e| (f64::from(e.water_depth_mm) - water).abs() < 1e-6));

    // The player's V4 HUD and every car's V4 pose
    let finite = |a: &[f32]| a.iter().all(|x| x.is_finite());
    assert!(hud.chassis_twist_rad.is_finite() && hud.chassis_twist_rad != 0.0);
    assert!(finite(&hud.brake_pad_temp_c) && hud.brake_pad_temp_c.iter().all(|&t| t > 0.0));
    assert!(finite(&hud.pneumatic_trail_m) && hud.pneumatic_trail_m.iter().any(|&t| t > 0.0));
    assert!(finite(&hud.hydroplane_lift_frac) && hud.hydroplane_lift_frac.iter().any(|&t| t > 0.0));
    assert!(finite(&hud.lock_share) && finite(&hud.marble_pickup) && finite(&hud.tyre_graining) && finite(&hud.flat_spot_amp_mm));
    assert!(hud.wake_df_deficit.is_finite() && hud.wake_cooling_deficit.is_finite());
    assert!(hud.track_s_m > 0.0);
    for place in 0..4 {
        let p = CarPoseFrame::read_le(&r.image[abi::sab_pose_offset(0, place)..]);
        println!("pose {place}: track_s {:.2} m, water flux {:?} L/s, diffuser {:.3} m/s", p.track_s, p.wheel_water_flux, p.diffuser_vel_ms);
        assert!(p.flags & pose_flag::VALID != 0 && p.track_s > 0.0);
        assert!(finite(&p.wheel_water_flux) && p.wheel_water_flux.iter().all(|&x| x > 0.0), "car {place}: {:?}", p.wheel_water_flux);
        assert!(p.diffuser_vel_ms.is_finite() && p.diffuser_vel_ms > 10.0);
    }

    // Each setup reaches its car
    let bare = run_on(SimWorld::on_flat_ground(), &f, &[]).world.state_sha256_hex();
    assert_ne!(run_on(SimWorld::on_flat_ground(), &f, &[0]).world.state_sha256_hex(), bare, "car 0's V4 setup changed nothing");
    assert_ne!(run_on(SimWorld::on_flat_ground(), &f, &[1]).world.state_sha256_hex(), bare, "car 1's V4 setup changed nothing");

    let expect = &f["expect"];
    assert_eq!(state, expect["state_sha256"].as_str().unwrap());
    assert_eq!(sab, expect["sab_sha256"].as_str().unwrap());
    assert_eq!(chain, expect["sab_chain_sha256"].as_str().unwrap());
}

/// The digest left out of the HUD frames, as the browser's worker leaves it out: the same race, the same image but for
/// those 8 bytes, which read 0.
#[test]
fn the_hud_digest_off_changes_only_its_own_bytes() {
    let worlds: [(&str, fn() -> SimWorld); 2] = [("world_scenario.json", SimWorld::on_flat_ground_v3), ("world_scenario_v4.json", SimWorld::on_flat_ground)];
    for (name, new_world) in worlds {
        let f = load_fixture(name);
        // One world at a time, each run boxed: a debug build has no room for several on a test thread's 2 MB stack
        let run = |hash_in_hud| {
            let mut world = new_world();
            world.hash_in_hud = hash_in_hud;
            Box::new(run_on(world, &f, &[0, 1, 2]))
        };
        let (with, mut without) = (run(true), run(false));
        assert_eq!(without.world.state_sha256_hex(), with.world.state_sha256_hex(), "{name}: the state");
        assert_eq!(without.ticks, with.ticks, "{name}");

        let at = abi::sab_hud_offset(0);
        let digest = HudFrame::read_le(&with.image[at..]).state_hash_lo;
        assert_eq!(digest.to_le_bytes()[..], with.world.state_sha256()[..8], "{name}: on, the start of the digest");
        let mut hud = HudFrame::read_le(&without.image[at..]);
        assert_eq!(hud.state_hash_lo, 0, "{name}: off");
        hud.state_hash_lo = digest;
        hud.write_le(&mut without.image[at..]);
        assert!(without.image == with.image, "{name}: another byte moved");
    }
}
