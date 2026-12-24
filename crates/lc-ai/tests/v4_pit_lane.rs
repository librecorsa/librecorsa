//! V4 M4 pit lane and AI pit-stop state machine tests (`load_pit_lane_json`, `ai_pit_request`, `ai_pit_cancel`):
//!
//! - Full physical pit stop end-to-end (`0 → 1 → 2 → 3 → 4 → 0`) for AMG GT3 and LC26 on a stadium circuit with
//!   positive and negative pit-box lateral offsets: speed limit enforced in `[limitStartM, limitEndM]`, accurate box
//!   stop, full stationary service duration, atomic single-shot tyre/damage/fuel service (with tank cap), `IN_PIT`
//!   pose flag, `STUCK` suppression during long service, and clean track rejoin + lap completion.
//! - Pit-exit traffic hold (`FieldCommand.cap_ms = 0`) in `Leaving` (`4`) and clean pull-away on release.
//! - Car-to-car contacts skipped in `InLane` (`2`) and `InBox` (`3`).
//! - `ai_pit_cancel` cancels `Requested` (`1 → 0`), is a safe `Ok(())` no-op in `0 | 2 | 3 | 4`, and rejects invalid
//!   slots; replacing a `Requested` order updates it cleanly.
//! - Missed pit entry (`past > 60 m` after arming) resets `1 → 0`; early-lap requests do not cancel prematurely.
//! - On a wet road a car slows for the lane's bends and keeps to its line; one that stands against something in the lane
//!   is put back on the line and finishes its stop.
//! - Strict validation of `load_pit_lane_json` and `ai_pit_request` (including empty `boxes: []` fallback and V3
//!   refusal) plus lifecycle resets (`start_race`, `place_car`, `retire_car`, `disable_ai_driver`, `spawn_car`).
//! - `SnapshotRing` save/restore mid-stop (`InLane`, `InBox`, `Leaving`) produces bit-identical `state_sha256_hex()`.
//! - Real RISE Motordrome 3D collider + pit wall + real 22-box pit lane end-to-end stop (when oracle files are present).

use std::path::{Path, PathBuf};

use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at};
use lc_ai::world::{PitState, SnapshotRing};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::abi::{self, CarPoseFrame, FieldCommand, FieldFrame, SAB_TOTAL_BYTES, car_status_flag, pose_flag};
use lc_sim::config::CompoundSlot;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// A 460 m straight, 80 m radius stadium, 14 m wide (lap ≈ 1422.7 m).
/// Straight 1 runs along `x = 0, z = 0..460` heading `+z` (`yaw = 0`, right = `-x`? Wait: right of `(0, 1)` is `(-1, 0)`!).
fn stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (460.0, 80.0, 480);
    let length = 2.0 * ls + 2.0 * PI * rs;
    let arc = PI * rs;
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < ls {
                (0.0, u)
            } else if u < ls + arc {
                let a = (u - ls) / rs;
                (rs - rs * det64::cos(a), ls + rs * det64::sin(a))
            } else if u < 2.0 * ls + arc {
                (2.0 * rs, ls - (u - ls - arc))
            } else {
                let a = (u - 2.0 * ls - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

/// Parallel pit lane alongside the main straight (`x = 0, z = 0..460`, tangent `(0, 1)`, right = `(-1, 0)`):
/// leaves at `entryS = 20 m` to the right (`x = -14 m`), runs straight `z = 70..350`, and rejoins at `z = 420 m`.
fn stadium_pit_lane_json(box_offset_a: f64, box_offset_b: f64) -> String {
    let smooth = |t: f64| {
        let u = t.clamp(0.0, 1.0);
        u * u * (3.0 - 2.0 * u)
    };
    let mut pts: Vec<(f64, f64)> = Vec::new();
    // 200 samples from z = 20 to z = 420 (2 m spacing)
    for i in 0..=200 {
        let z = 20.0 + f64::from(i) * 2.0;
        let x = if z < 70.0 {
            -14.0 * smooth((z - 20.0) / 50.0)
        } else if z <= 350.0 {
            -14.0
        } else {
            -14.0 * (1.0 - smooth((z - 350.0) / 70.0))
        };
        pts.push((x, z));
    }
    let mut cum = vec![0.0_f64; pts.len()];
    for i in 1..pts.len() {
        let dx = pts[i].0 - pts[i - 1].0;
        let dz = pts[i].1 - pts[i - 1].1;
        cum[i] = cum[i - 1] + (dx * dx + dz * dz).sqrt();
    }
    let m_at_z = |z_target: f64| -> f64 {
        let idx = (((z_target - 20.0) / 2.0).round() as usize).min(pts.len() - 1);
        cum[idx]
    };
    let path: Vec<Value> = pts.iter().zip(&cum).map(|(&(x, z), &m)| json!({"m": m, "x": x, "y": 0.0, "z": z})).collect();
    let limit_start_m = m_at_z(80.0);
    let limit_end_m = m_at_z(340.0);
    let rejoin_m = m_at_z(390.0);
    let box_a_m = m_at_z(170.0);
    let box_b_m = m_at_z(240.0);
    let boxes = vec![
        json!({"x": -14.0 - box_offset_a, "y": 0.0, "z": 170.0, "yawRad": 0.0, "laneM": box_a_m, "offsetM": box_offset_a}),
        json!({"x": -14.0 - box_offset_b, "y": 0.0, "z": 240.0, "yawRad": 0.0, "laneM": box_b_m, "offsetM": box_offset_b}),
    ];
    json!({
        "entryS": 20.0,
        "exitS": 390.0,
        "leaveM": 0.0,
        "rejoinM": rejoin_m,
        "limitKmh": 60.0,
        "limitStartM": limit_start_m,
        "limitEndM": limit_end_m,
        "path": path,
        "boxes": boxes,
    })
    .to_string()
}

fn read_field(sab: &[u8]) -> FieldFrame {
    FieldFrame::read_le(&sab[abi::sab_field_offset(0)..])
}

fn read_pose(sab: &[u8], slot: usize) -> CarPoseFrame {
    CarPoseFrame::read_le(&sab[abi::sab_pose_offset(0, slot)..])
}

fn write_field_cmd(sab: &mut [u8], seq: u32, caps: &[(usize, f32)], biases: &[(usize, f32)]) {
    let mut c = FieldCommand::zeroed();
    c.seq = seq;
    c.seq_end = seq;
    c.cap_ms = [f32::NAN; MAX_GRID_CARS];
    c.line_bias_m = [f32::NAN; MAX_GRID_CARS];
    for &(slot, v) in caps {
        c.cap_ms[slot] = v;
    }
    for &(slot, v) in biases {
        c.line_bias_m[slot] = v;
    }
    c.write_le(&mut sab[abi::SAB_FIELD_CMD_OFFSET..]);
}

fn car(w: &SimWorld, idx: usize) -> &lc_ai::CarSlot {
    w.cars().iter().find(|s| usize::from(s.car_index) == idx).unwrap()
}

fn car_mut(w: &mut SimWorld, idx: usize) -> &mut lc_ai::CarSlot {
    w.cars_mut().iter_mut().find(|s| usize::from(s.car_index) == idx).unwrap()
}

fn setup_stadium_world(code: u32, start_s: f64, start_speed: f64) -> SimWorld {
    let track = stadium();
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track);
    w.load_pit_lane_json(&stadium_pit_lane_json(4.5, -4.5)).unwrap();
    w.set_tyres_json(1, r#"{"compound": "soft"}"#).unwrap();
    w.set_damage_level(1, "full").unwrap();
    w.spawn_car(1, code, x, y, z, yaw, start_speed).unwrap();
    w.set_car_fuel(1, 20.0, true).unwrap();
    w.enable_ai_driver_on_line(1, 0, r#"{"skill": 0.96, "aggression": 0.4}"#).unwrap();
    w
}

#[test]
fn full_physical_pit_stop_end_to_end() {
    for &(code, box_idx, service_s, fuel_add) in &[
        (VEHICLE_CODE_AMG_GT3, 0usize, 3.2_f64, 25.0_f64),
        (VEHICLE_CODE_LC26, 1usize, 5.5_f64, 15.0_f64), // > 5 s to prove STUCK is suppressed in InBox!
    ] {
        let track = stadium();
        let start_s = track.length_m - 300.0;
        let mut w = setup_stadium_world(code, start_s, 30.0);

        // Pre-wear tyres and damage the car so we can verify atomic pit service
        {
            let slot = car_mut(&mut w, 1);
            for wh in &mut slot.vehicle.wheels {
                wh.wear = 0.55;
                wh.band_wear = [0.5, 0.55, 0.6];
                wh.grain_level = 0.25;
                wh.flat_spot_severity = 0.3;
            }
            for flat in &mut slot.vehicle.v4_heat.flat {
                flat.drop_m[4] = 3e-4;
                flat.max_drop_m = 3e-4;
            }
            slot.damage.front = 0.35;
            slot.damage.left = 0.25;
        }

        let order = json!({
            "compound": "medium",
            "serviceS": service_s,
            "repair": true,
            "fuelKg": fuel_add,
        })
        .to_string();
        w.ai_pit_request(1, box_idx, &order).unwrap();
        assert_eq!(car(&w, 1).pit.state, PitState::Requested);

        let lane = w.pit_lane().unwrap().clone();
        let (box_m, box_off) = lane.box_target(box_idx);
        let limit_ms = lane.hard_limit_ms();

        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut transitions: Vec<u8> = vec![1];
        let mut max_zone_speed_ms = 0.0_f64;
        let mut box_entry_lane_m = f64::NAN;
        let mut box_entry_offset_m = f64::NAN;
        let mut in_box_steps = 0u64;
        let mut min_in_box_speed = f64::INFINITY;
        let mut pre_service_fuel = f64::NAN;
        let mut post_service_fuel = f64::NAN;
        let mut service_applied_count = 0u32;

        // Run up to 60 s (1200 batches × 25 steps = 30,000 steps)
        for _ in 0..1200 {
            w.step_sab_image(&mut sab, 25).unwrap();
            let ff = read_field(&sab);
            let pf = read_pose(&sab, 1);
            let st = ff.cars[1].pit_state;
            let slot = car(&w, 1);
            assert_eq!(st, slot.pit.state as u8);
            assert_eq!(slot.recoveries, 0, "code={code}: car recovered during pit stop");

            let prev = *transitions.last().unwrap();
            if st != prev {
                transitions.push(st);
                if st == 3 {
                    box_entry_lane_m = slot.pit.lane_m;
                    box_entry_offset_m = slot.pit.offset_m;
                    pre_service_fuel = slot.vehicle.fuel_mass_kg();
                } else if st == 4 {
                    post_service_fuel = slot.vehicle.fuel_mass_kg();
                    if slot.damage.pristine() && slot.vehicle.wheels[0].wear < 0.01 {
                        service_applied_count += 1;
                    }
                }
            }

            // Check IN_PIT pose flag and STUCK suppression
            let in_pit_flag = (pf.flags & pose_flag::IN_PIT) != 0;
            if matches!(st, 2..=4) {
                assert!(in_pit_flag, "code={code}: IN_PIT flag must be set in pit_state={st}");
                assert_eq!(ff.cars[1].flags & car_status_flag::STUCK, 0, "code={code}: STUCK must be suppressed in pit_state={st}");
            } else {
                assert!(!in_pit_flag, "code={code}: IN_PIT flag must be clear on flat ground in pit_state={st}");
            }

            // Check speed limit compliance in the speed-limit zone
            if (st == 2 || st == 4) && slot.pit.lane_m >= lane.limit_start_m + 1.5 && slot.pit.lane_m <= lane.limit_end_m - 1.5 {
                max_zone_speed_ms = max_zone_speed_ms.max(slot.vehicle.speed_ms());
            }

            if st == 3 {
                in_box_steps += 25;
                min_in_box_speed = min_in_box_speed.min(slot.vehicle.speed_ms());
            }

            // Once back to racing (0), run 2 more seconds to ensure clean rejoin and no double service
            if transitions.as_slice() == [1, 2, 3, 4, 0] {
                let fuel_after_rejoin = slot.vehicle.fuel_mass_kg();
                assert!(
                    fuel_after_rejoin <= post_service_fuel + 1e-6,
                    "code={code}: fuel must not increase again after service ({fuel_after_rejoin} vs {post_service_fuel})"
                );
                break;
            }
        }

        assert_eq!(transitions, vec![1, 2, 3, 4, 0], "code={code}: full pit stop state machine did not complete");
        assert!(
            max_zone_speed_ms <= limit_ms + 0.35,
            "code={code}: speed in limit zone {max_zone_speed_ms:.2} m/s exceeded limit {limit_ms:.2} m/s"
        );
        assert!(
            (box_entry_lane_m - box_m).abs() <= 0.75,
            "code={code}: stopped at laneM={box_entry_lane_m:.2}, expected {box_m:.2}"
        );
        assert!(
            (box_entry_offset_m - box_off).abs() <= 0.85,
            "code={code}: stopped at offsetM={box_entry_offset_m:.2}, expected {box_off:.2}"
        );
        let in_box_s = in_box_steps as f64 * 0.002;
        assert!(
            in_box_s >= service_s - 0.1 && in_box_s <= service_s + 0.2,
            "code={code}: waited {in_box_s:.3} s in box, expected ~{service_s:.3} s"
        );
        assert!(min_in_box_speed < 0.1, "code={code}: car did not stop in box (min speed {min_in_box_speed:.3} m/s)");
        assert_eq!(service_applied_count, 1, "code={code}: pit service must apply once");

        let slot = car(&w, 1);
        let expected_compound = slot.vehicle.config.compound_for_slot(CompoundSlot::Medium);
        assert_eq!(slot.vehicle.compound, expected_compound, "code={code}: medium compound not fitted");
        assert!(slot.damage.pristine(), "code={code}: damage not repaired");
        assert!(slot.vehicle.wheels.iter().all(|wh| wh.wear < 0.02), "code={code}: tyres not fresh");
        assert!(slot.vehicle.v4_heat.flat.iter().all(|f| f.max_drop_m == 0.0), "code={code}: flat spots not cleared");
        assert!(!slot.pit_limiter, "code={code}: pit limiter must be off after rejoin");

        let fuel_delta = post_service_fuel - pre_service_fuel;
        assert!(
            (fuel_delta - fuel_add).abs() <= 0.25,
            "code={code}: expected +{fuel_add} kg fuel, got +{fuel_delta:.3} kg (pre={pre_service_fuel:.3}, post={post_service_fuel:.3})"
        );
        let ff = read_field(&sab);
        assert_eq!(ff.cars[1].tyre_compound, CompoundSlot::Medium as u8);

        // Drive 30 more seconds to confirm it accelerates back up to race pace and completes a lap cleanly
        let laps_before = car(&w, 1).lap.laps;
        for _ in 0..600 {
            w.step_sab_image(&mut sab, 25).unwrap();
        }
        assert!(car(&w, 1).vehicle.speed_ms() > 25.0, "code={code}: failed to accelerate back to race pace");
        assert_eq!(car(&w, 1).recoveries, 0, "code={code}: recovered after pit rejoin");
        assert!(car(&w, 1).lap.laps > laps_before, "code={code}: failed to complete a lap after pit rejoin");
    }
}

/// The farthest (m) an AMG GT3 on `compound` and `water_mm` of water is from its place across the pit lane, and from
/// pointing along it (rad), between the first 10 m and its box and again until it is handed back.
fn worst_in_lane(water_mm: f64, compound: &str) -> [f64; 2] {
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, stadium().length_m - 700.0, 40.0);
    w.set_water_mm(water_mm);
    let tyre = car(&w, 1).vehicle.config.compound_for_slot(serde_json::from_value(json!(compound)).unwrap());
    car_mut(&mut w, 1).vehicle.fit_new_tyre_set(tyre);
    w.ai_pit_request(1, 0, &json!({"compound": compound, "serviceS": 1.0, "repair": false, "fuelKg": 0.0}).to_string()).unwrap();
    let lane = w.pit_lane().unwrap().clone();
    let (mut sab, mut worst, mut been) = (vec![0u8; SAB_TOTAL_BYTES], [0.0f64; 2], false);
    for _ in 0..60 * 500 {
        w.step_sab_image(&mut sab, 1).unwrap();
        let c = car(&w, 1);
        if matches!(c.pit.state, PitState::InLane | PitState::Leaving) && c.pit.lane_m > c.pit.start_lane_m + 10.0 {
            let (_, _, _, tx, tz) = lane.point_at(c.pit.lane_m);
            let along = c.vehicle.ez.x * tx + c.vehicle.ez.z * tz;
            worst[0] = worst[0].max((c.pit.offset_m - lane.offset_at(&c.pit, c.pit.lane_m)).abs());
            worst[1] = worst[1].max(det64::acos(along.clamp(-1.0, 1.0)));
        }
        been |= c.pit.state == PitState::InBox;
        if been && c.pit.state == PitState::None {
            return worst;
        }
    }
    panic!("on {water_mm} mm of water its stop never ended: {:?}", car(&w, 1).pit);
}

#[test]
fn a_wet_pit_lane_is_driven_at_the_speed_its_bends_allow() {
    for (water_mm, compound) in [(0.0, "medium"), (0.5, "medium"), (0.8, "intermediate"), (2.35, "wet")] {
        let [off, turned] = worst_in_lane(water_mm, compound);
        let most = if water_mm > 0.0 { 0.5 } else { 1.0 };
        assert!(off < most && turned < 0.5, "on {water_mm} mm of water ({compound}) it ran {off:.2} m off the lane's line, turned {turned:.2} rad");
    }
}

/// The stadium's pit lane with its limit over at `z = 250` and, 95 m on, a bend out and back as tight as a real exit
/// road's (radius about 13 m at its ends), rejoining at `z = 420`.
fn bent_exit_lane_json() -> String {
    let smooth = |t: f64| {
        let u = t.clamp(0.0, 1.0);
        u * u * (3.0 - 2.0 * u)
    };
    let pts: Vec<(f64, f64)> = (0..=210)
        .map(|i| {
            let z = 20.0 + f64::from(i) * 2.0;
            let x = if z < 70.0 {
                -14.0 * smooth((z - 20.0) / 50.0)
            } else if z <= 345.0 {
                -14.0
            } else if z <= 375.0 {
                -14.0 - 8.0 * smooth((z - 345.0) / 30.0)
            } else {
                -22.0 * (1.0 - smooth((z - 375.0) / 45.0))
            };
            (x, z)
        })
        .collect();
    let mut cum = vec![0.0_f64; pts.len()];
    for i in 1..pts.len() {
        let (dx, dz) = (pts[i].0 - pts[i - 1].0, pts[i].1 - pts[i - 1].1);
        cum[i] = cum[i - 1] + (dx * dx + dz * dz).sqrt();
    }
    let m_at_z = |z: f64| cum[(((z - 20.0) / 2.0).round() as usize).min(pts.len() - 1)];
    let path: Vec<Value> = pts.iter().zip(&cum).map(|(&(x, z), &m)| json!({"m": m, "x": x, "y": 0.0, "z": z})).collect();
    json!({
        "entryS": 20.0, "exitS": 420.0, "leaveM": 0.0, "rejoinM": m_at_z(420.0), "limitKmh": 60.0,
        "limitStartM": m_at_z(80.0), "limitEndM": m_at_z(250.0), "path": path,
        "boxes": [{"x": -18.5, "y": 0.0, "z": 150.0, "yawRad": 0.0, "laneM": m_at_z(150.0), "offsetM": 4.5}],
    })
    .to_string()
}

#[test]
fn a_dry_pit_lane_that_bends_past_the_limit_is_driven_at_the_speed_its_bends_allow() {
    for code in [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26] {
        let mut w = setup_stadium_world(code, stadium().length_m - 300.0, 30.0);
        w.load_pit_lane_json(&bent_exit_lane_json()).unwrap();
        w.ai_pit_request(1, 0, r#"{"compound":"medium","serviceS":1.0,"repair":false,"fuelKg":0.0}"#).unwrap();
        let lane = w.pit_lane().unwrap().clone();
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let (mut off_lane, mut off_road, mut out, mut after) = (0.0_f64, 0.0_f64, false, 0u32);
        for _ in 0..60 * 500 {
            w.step_sab_image(&mut sab, 1).unwrap();
            let c = car(&w, 1);
            assert!(!c.retired, "code={code}: retired");
            match c.pit.state {
                PitState::Leaving => {
                    out = true;
                    if c.pit.lane_m > lane.limit_end_m {
                        off_lane = off_lane.max(c.pit.offset_m.abs());
                    }
                }
                // Back with its racing driver: still on the road (14 m wide) as it gets going
                PitState::None if out => {
                    off_road = off_road.max(c.road.lateral_m.abs());
                    after += 1;
                    if after == 2 * 500 {
                        break;
                    }
                }
                _ => {}
            }
        }
        assert_eq!(after, 2 * 500, "code={code}: the stop did not finish");
        assert!(off_lane <= 2.0, "code={code}: {off_lane:.1} m off the lane past its limit");
        assert!(off_road <= 6.0, "code={code}: {off_road:.1} m from the middle of the road after the lane");
    }
}

#[test]
fn a_car_stuck_in_the_pit_lane_is_put_back_and_finishes_its_stop() {
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, stadium().length_m - 300.0, 30.0);
    w.ai_pit_request(1, 0, &json!({"compound": "medium", "serviceS": 2.0, "repair": false, "fuelKg": 0.0}).to_string()).unwrap();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    while car(&w, 1).pit.state != PitState::InLane || car(&w, 1).pit.lane_m < 40.0 {
        w.step_sab_image(&mut sab, 1).unwrap();
        assert!(w.steps() < 30 * 500);
    }
    // Something holds it where it is
    for step in 0..9 * 500 {
        let slot = car_mut(&mut w, 1);
        (slot.vehicle.velocity.x, slot.vehicle.velocity.z) = (0.0, 0.0);
        w.step_sab_image(&mut sab, 1).unwrap();
        assert!(step > 7 * 500 || car(&w, 1).marshal_recoveries == 0, "put back after {step} steps");
    }
    assert_eq!((car(&w, 1).marshal_recoveries, car(&w, 1).pit.state), (1, PitState::InLane));
    let mut seen = vec![PitState::InLane];
    for _ in 0..60 * 500 {
        w.step_sab_image(&mut sab, 1).unwrap();
        let state = car(&w, 1).pit.state;
        if seen.last() != Some(&state) {
            seen.push(state);
        }
    }
    assert_eq!(seen, [PitState::InLane, PitState::InBox, PitState::Leaving, PitState::None]);
    let c = car(&w, 1);
    assert_eq!((c.marshal_recoveries, c.vehicle.compound), (1, c.vehicle.config.compound_for_slot(CompoundSlot::Medium)));
}

#[test]
fn pit_exit_traffic_hold_and_release() {
    let track = stadium();
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 200.0, 30.0);
    w.ai_pit_request(1, 0, r#"{"compound":"hard","serviceS":1.0,"repair":false,"fuelKg":0.0}"#).unwrap();

    let lane = w.pit_lane().unwrap().clone();
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut cmd_seq = 1u32;

    // Drive until Leaving (`4`) near limit_end_m - 12 m
    let mut reached_hold_point = false;
    for _ in 0..800 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let s = car(&w, 1);
        if s.pit.state == PitState::Leaving && s.pit.lane_m >= lane.limit_end_m - 15.0 {
            reached_hold_point = true;
            break;
        }
    }
    assert!(reached_hold_point, "car did not reach pit exit hold zone");

    // Apply FieldCommand cap_ms = 0.0 (traffic hold) for 3 seconds (60 batches × 25 steps)
    write_field_cmd(&mut sab, cmd_seq, &[(1, 0.0)], &[]);
    cmd_seq += 1;
    for _ in 0..60 {
        w.step_sab_image(&mut sab, 25).unwrap();
    }
    let held_speed = car(&w, 1).vehicle.speed_ms();
    let held_m = car(&w, 1).pit.lane_m;
    assert_eq!(car(&w, 1).pit.state, PitState::Leaving, "car should remain in Leaving while held");
    assert!(held_speed < 0.15, "car should be stopped under cap_ms=0 pit-exit hold, got {held_speed:.3} m/s");
    assert_eq!(read_field(&sab).cars[1].flags & car_status_flag::STUCK, 0, "STUCK must stay suppressed during pit-exit hold");

    // Hold another 1 second and verify it stays stationary
    for _ in 0..20 {
        w.step_sab_image(&mut sab, 25).unwrap();
    }
    assert!((car(&w, 1).pit.lane_m - held_m).abs() < 0.1, "car crept during pit-exit hold");

    // Lift cap_ms -> car pulls away and rejoins track (`4 -> 0`)
    write_field_cmd(&mut sab, cmd_seq, &[(1, f32::NAN)], &[]);
    let mut rejoined = false;
    for _ in 0..400 {
        w.step_sab_image(&mut sab, 25).unwrap();
        if car(&w, 1).pit.state == PitState::None {
            rejoined = true;
            break;
        }
    }
    assert!(rejoined, "car did not pull away and rejoin after pit-exit hold lifted");
    assert!(car(&w, 1).vehicle.speed_ms() > 15.0, "car did not accelerate after hold release");
}

#[test]
fn pit_lane_and_box_skip_car_to_car_contacts() {
    let track = stadium();
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 120.0, 28.0);
    // Spawn a stationary blocker car at slot 2 right on the pit lane fast path and later move it onto the pit box
    w.spawn_car(2, VEHICLE_CODE_AMG_GT3, -14.0, 0.0, 120.0, 0.0, 0.0).unwrap();
    w.set_car_hold(2, 2, 0).unwrap();

    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":1.5,"repair":false,"fuelKg":0.0}"#).unwrap();

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut passed_in_lane_blocker = false;
    let mut tested_in_box_overlap = false;

    for _ in 0..800 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let s1 = car(&w, 1);
        if s1.pit.state == PitState::InLane && s1.vehicle.position.z > 130.0 {
            passed_in_lane_blocker = true;
        }
        if s1.pit.state == PitState::InBox && !tested_in_box_overlap {
            // Place car 2 directly on top of car 1 inside the pit box
            let p = s1.vehicle.position;
            w.place_car(2, p.x, p.y, p.z, 0.0, 0.0).unwrap();
            w.set_car_hold(2, 2, 0).unwrap();
            for _ in 0..20 {
                w.step_sab_image(&mut sab, 25).unwrap();
            }
            tested_in_box_overlap = true;
            // Move car 2 out of the way before Leaving so Leaving can exit cleanly
            w.place_car(2, 200.0, 0.0, 200.0, 0.0, 0.0).unwrap();
            w.set_car_hold(2, 2, 0).unwrap();
            break;
        }
    }

    assert!(passed_in_lane_blocker, "car 1 did not drive cleanly through pit-lane blocker in InLane");
    assert!(tested_in_box_overlap, "car 1 did not reach InBox for overlap check");
    assert_eq!(w.incident_count(), 0, "contacts must be skipped in InLane and InBox");
    assert_eq!(car(&w, 1).contact_steps, 0, "contact_steps must stay 0 in InLane and InBox");
    assert!(car(&w, 1).damage.pristine(), "pitting car must take no contact damage");
}

#[test]
fn ai_pit_cancel_and_replace_request() {
    let track = stadium();
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 220.0, 30.0);

    // Cancel in None -> Ok no-op
    w.ai_pit_cancel(1).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);
    // Cancel on empty or out-of-range slot -> Err
    assert!(w.ai_pit_cancel(5).is_err());
    assert!(w.ai_pit_cancel(MAX_GRID_CARS).is_err());

    // Request -> Cancel -> back to None
    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":3.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::Requested);
    w.ai_pit_cancel(1).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);
    assert!(car(&w, 1).pit.order.is_none());

    // Request box 0 soft, then replace while Requested with box 1 hard + fuel
    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    w.ai_pit_request(1, 1, r#"{"compound":"hard","serviceS":1.0,"repair":true,"fuelKg":12.0}"#).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::Requested);
    assert_eq!(car(&w, 1).pit.box_idx, 1);
    assert_eq!(car(&w, 1).pit.order.unwrap().compound, CompoundSlot::Hard);

    // Step into InLane -> ai_pit_cancel returns Ok(()) without corrupting stop; new ai_pit_request returns Err
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut saw_in_lane = false;
    for _ in 0..400 {
        w.step_sab_image(&mut sab, 25).unwrap();
        if car(&w, 1).pit.state == PitState::InLane {
            saw_in_lane = true;
            w.ai_pit_cancel(1).unwrap();
            assert_eq!(car(&w, 1).pit.state, PitState::InLane, "cancel in InLane must leave stop intact");
            assert!(
                w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err(),
                "ai_pit_request while InLane must fail"
            );
            assert_eq!(car(&w, 1).pit.box_idx, 1, "failed request must not overwrite active box");
            break;
        }
    }
    assert!(saw_in_lane, "car did not enter InLane");
}

#[test]
fn missed_pit_entry_resets_only_after_arming() {
    let track = stadium();
    // Request early on the lap (`s = 120 m`, already 100 m past `entryS = 20 m`, NOT armed yet): must stay Requested!
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, 120.0, 30.0);
    w.ai_pit_request(1, 0, r#"{"compound":"medium","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..500 {
        w.step_500hz(&inputs);
    }
    assert_eq!(car(&w, 1).pit.state, PitState::Requested, "unarmed early-lap request must not cancel prematurely");

    // Now test missing pit entry AFTER arming: build a pit lane whose entry point is 45 m off the road (> MAX_ENTRY_OFFSET_M)
    // so the car arms on approach, drives past `entryS = 20 m` without being able to take over, and resets at `past > 60 m`!
    let far_lane = json!({
        "entryS": 20.0,
        "exitS": 390.0,
        "leaveM": 0.0,
        "rejoinM": 300.0,
        "limitKmh": 60.0,
        "limitStartM": 40.0,
        "limitEndM": 260.0,
        "path": [
            {"m": 0.0, "x": -60.0, "y": 0.0, "z": 20.0},
            {"m": 320.0, "x": -60.0, "y": 0.0, "z": 340.0}
        ],
        "boxes": []
    })
    .to_string();
    let mut w2 = SimWorld::on_flat_ground();
    w2.load_ai_track(track.clone());
    w2.load_pit_lane_json(&far_lane).unwrap();
    let start_s = track.length_m - 120.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    w2.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(start_s), 30.0).unwrap();
    w2.enable_ai_driver_on_line(1, 0, r#"{"skill": 0.95}"#).unwrap();
    w2.ai_pit_request(1, 0, r#"{"compound":"medium","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();

    let mut saw_armed = false;
    let mut reset_s = f64::NAN;
    for _ in 0..5000 {
        w2.step_500hz(&inputs);
        let c = car(&w2, 1);
        if c.pit.armed {
            saw_armed = true;
        }
        if c.pit.state == PitState::None {
            reset_s = c.road.s_m;
            break;
        }
    }
    assert!(saw_armed, "car should arm on approach to entryS");
    assert_eq!(car(&w2, 1).pit.state, PitState::None, "missed entry after arming must reset pit_state to 0");
    let past = (reset_s - 20.0).rem_euclid(track.length_m);
    assert!((60.0..100.0).contains(&past), "expected reset just past 60 m after entryS, got past={past:.1} m");
}

#[test]
fn strict_validation_empty_boxes_tank_cap_and_lifecycle_resets() {
    let track = stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    let (x, y, z) = track.world_pos(50.0, 0.0);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(50.0), 20.0).unwrap();
    w.enable_ai_driver_on_line(1, 0, "{}").unwrap();

    // No pit lane loaded yet -> ai_pit_request must fail
    assert!(w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":3.0,"repair":false,"fuelKg":0.0}"#).is_err());
    assert_eq!(car(&w, 1).pit.state, PitState::None);

    // Load a valid pit lane first, then verify invalid loads leave it untouched
    let valid_empty_boxes = json!({
        "entryS": 20.0,
        "exitS": 390.0,
        "leaveM": 0.0,
        "rejoinM": 360.0,
        "limitKmh": 60.0,
        "limitStartM": 50.0,
        "limitEndM": 310.0,
        "path": [
            {"m": 0.0, "x": -14.0, "y": 0.0, "z": 20.0},
            {"m": 380.0, "x": -14.0, "y": 0.0, "z": 400.0}
        ],
        "boxes": []
    })
    .to_string();
    w.load_pit_lane_json(&valid_empty_boxes).unwrap();
    let saved_lane = w.pit_lane().unwrap().clone();

    for bad_lane in [
        "not json",
        "{}",
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":10,"x":0,"y":0,"z":10}],"boxes":[],"extra":1}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":0,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":10,"x":0,"y":0,"z":10}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":401,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":10,"x":0,"y":0,"z":10}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":15,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":20,"x":0,"y":0,"z":20}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":60,"limitStartM":9,"limitEndM":1,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":20,"x":0,"y":0,"z":20}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":-1,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0},{"m":20,"x":0,"y":0,"z":20}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":0,"x":0,"y":0,"z":0}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":5,"x":0,"y":0,"z":0},{"m":5,"x":0,"y":0,"z":10}],"boxes":[]}"#,
        r#"{"entryS":0,"exitS":1,"leaveM":0,"rejoinM":10,"limitKmh":60,"limitStartM":1,"limitEndM":9,"path":[{"m":5,"x":0,"y":0,"z":0},{"m":3,"x":0,"y":0,"z":10}],"boxes":[]}"#,
    ] {
        assert!(w.load_pit_lane_json(bad_lane).is_err(), "expected error for {bad_lane}");
        assert_eq!(w.pit_lane().unwrap(), &saved_lane, "bad load mutated existing pit lane");
    }

    // Empty boxes: box_idx 0 ok (uses midpoint 180.0, offset 0.0), box_idx 1 rejected
    assert_eq!(w.pit_lane().unwrap().box_target(0), (180.0, 0.0));
    assert!(w.ai_pit_request(1, 1, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err());
    w.ai_pit_request(1, 0, r#"{"compound":"supersoft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    assert_eq!(car(&w, 1).pit.order.unwrap().compound, CompoundSlot::Supersoft);

    // Invalid request payloads must fail and leave existing Requested state intact
    for bad_req in [
        "bad",
        r#"{"compound":"ultrasoft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#,
        r#"{"compound":"soft","serviceS":-0.1,"repair":false,"fuelKg":0.0}"#,
        r#"{"compound":"soft","serviceS":2.0,"repair":"yes","fuelKg":0.0}"#,
        r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":-1.0}"#,
        r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0,"unknown":true}"#,
        r#"{"serviceS":2.0,"repair":false,"fuelKg":0.0}"#,
    ] {
        assert!(w.ai_pit_request(1, 0, bad_req).is_err(), "expected error for {bad_req}");
        assert_eq!(car(&w, 1).pit.order.unwrap().compound, CompoundSlot::Supersoft);
    }

    // Unspawned slot and car without AI driver rejected
    assert!(w.ai_pit_request(2, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err());
    w.spawn_car(2, VEHICLE_CODE_AMG_GT3, x, y, z + 10.0, 0.0, 0.0).unwrap();
    assert!(w.ai_pit_request(2, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err());

    // V3 world rejected
    let mut v3 = SimWorld::on_flat_ground_v3();
    v3.load_ai_track(track.clone());
    v3.load_pit_lane_json(&valid_empty_boxes).unwrap();
    v3.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, 0.0, 20.0).unwrap();
    v3.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    assert!(v3.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err());

    // Lifecycle resets: start_race, place_car, disable_ai_driver, retire_car, spawn_car
    w.start_race(7, 1);
    assert_eq!(car(&w, 1).pit.state, PitState::None);

    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    w.place_car(1, x, y, z, 0.0, 15.0).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);

    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    w.disable_ai_driver(1).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);

    w.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    w.retire_car(1).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);
    assert!(w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).is_err());

    // spawn_car replacing a slot with an active pit request resets pit_state to 0
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, 0.0, 20.0).unwrap();
    w.enable_ai_driver_on_line(1, 0, "{}").unwrap();
    w.ai_pit_request(1, 0, r#"{"compound":"soft","serviceS":2.0,"repair":false,"fuelKg":0.0}"#).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::Requested);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, 0.0, 20.0).unwrap();
    assert_eq!(car(&w, 1).pit.state, PitState::None);

    // Tank-cap clamping on huge fuelKg order during real stop (AMG GT3 built-in fuel_max_kg = 74.0 kg)
    let mut wt = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 120.0, 25.0);
    wt.ai_pit_request(1, 0, r#"{"compound":"hard","serviceS":0.5,"repair":false,"fuelKg":500.0}"#).unwrap();
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut left_box = false;
    for _ in 0..15_000 {
        wt.step_500hz(&inputs);
        if car(&wt, 1).pit.state == PitState::Leaving {
            left_box = true;
            break;
        }
    }
    assert!(left_box, "tank-cap test car did not finish box service");
    let fuel = car(&wt, 1).vehicle.fuel_mass_kg();
    assert!((fuel - 74.0).abs() <= 0.15, "expected fuel clamped to AMG GT3 74.0 kg tank, got {fuel:.3}");
}

#[test]
fn page_racecraft_and_empty_boxes_pit_stops() {
    let track = stadium();
    // 1. Page racecraft mode (mirroring v4-ai-field.ts: FieldCommand supplies bias on approach + zone cap in lane)
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 260.0, 32.0);
    w.set_page_racecraft(1, true).unwrap();
    w.ai_pit_request(1, 0, r#"{"compound":"intermediate","serviceS":2.0,"repair":false,"fuelKg":5.0}"#).unwrap();

    let lane = w.pit_lane().unwrap().clone();
    let limit_target = lane.target_limit_ms() as f32;
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut transitions = vec![1u8];
    for seq in 1u32..=1200 {
        let st = car(&w, 1).pit.state;
        let cap = if matches!(st, PitState::InLane | PitState::Leaving)
            && car(&w, 1).pit.lane_m >= lane.limit_start_m - 60.0
            && car(&w, 1).pit.lane_m <= lane.limit_end_m
        {
            limit_target
        } else {
            f32::NAN
        };
        let bias = if st == PitState::Requested { 4.5 } else { 0.0 };
        write_field_cmd(&mut sab, seq, &[(1, cap)], &[(1, bias)]);
        w.step_sab_image(&mut sab, 25).unwrap();
        let now = read_field(&sab).cars[1].pit_state;
        if now != *transitions.last().unwrap() {
            transitions.push(now);
        }
        if transitions.as_slice() == [1, 2, 3, 4, 0] {
            break;
        }
    }
    assert_eq!(transitions, vec![1, 2, 3, 4, 0], "page_racecraft pit stop did not complete");
    assert_eq!(car(&w, 1).recoveries, 0);
    assert_eq!(read_field(&sab).cars[1].tyre_compound, CompoundSlot::Intermediate as u8);

    // 2. Empty boxes array: box_idx == 0 stops at midpoint of [limitStartM, limitEndM], offsetM == 0.0
    let mut empty_val: Value = serde_json::from_str(&stadium_pit_lane_json(0.0, 0.0)).unwrap();
    empty_val["boxes"] = json!([]);
    let mut we = SimWorld::on_flat_ground();
    we.load_ai_track(track.clone());
    we.load_pit_lane_json(&empty_val.to_string()).unwrap();
    let start_s = track.length_m - 150.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    we.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(start_s), 28.0).unwrap();
    we.enable_ai_driver_on_line(1, 0, r#"{"skill":0.95}"#).unwrap();
    we.ai_pit_request(1, 0, r#"{"compound":"wet","serviceS":1.0,"repair":false,"fuelKg":0.0}"#).unwrap();

    let mid_m = (we.pit_lane().unwrap().limit_start_m + we.pit_lane().unwrap().limit_end_m) * 0.5;
    let mut box_m = f64::NAN;
    let mut box_off = f64::NAN;
    let mut done = false;
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..25_000 {
        we.step_500hz(&inputs);
        let c = car(&we, 1);
        if c.pit.state == PitState::InBox && box_m.is_nan() {
            box_m = c.pit.lane_m;
            box_off = c.pit.offset_m;
        }
        if !box_m.is_nan() && c.pit.state == PitState::None {
            done = true;
            break;
        }
    }
    assert!(done, "empty-boxes pit stop did not complete");
    assert!((box_m - mid_m).abs() <= 0.75, "expected empty-boxes stop near midpoint {mid_m:.2}, got {box_m:.2}");
    assert!(box_off.abs() <= 0.5, "expected empty-boxes offset near 0, got {box_off:.2}");
}

#[test]
fn snapshot_save_and_restore_mid_stop_bit_exact() {
    let track = stadium();
    let mut w = setup_stadium_world(VEHICLE_CODE_AMG_GT3, track.length_m - 150.0, 28.0);
    w.ai_pit_request(1, 0, r#"{"compound":"medium","serviceS":2.0,"repair":true,"fuelKg":15.0}"#).unwrap();

    let mut ring = SnapshotRing::new(4);
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];

    let mut saved_in_lane = false;
    let mut saved_in_box = false;
    let mut saved_leaving = false;
    let mut step_in_lane = 0u64;
    let mut step_in_box = 0u64;
    let mut step_leaving = 0u64;

    for _ in 0..25_000 {
        w.step_500hz(&inputs);
        let st = car(&w, 1).pit.state;
        if st == PitState::InLane && !saved_in_lane && car(&w, 1).pit.lane_m > 40.0 {
            step_in_lane = ring.save(0, &w).unwrap();
            saved_in_lane = true;
        } else if st == PitState::InBox && !saved_in_box && car(&w, 1).pit.service_left_s < 1.2 {
            step_in_box = ring.save(1, &w).unwrap();
            saved_in_box = true;
        } else if st == PitState::Leaving && !saved_leaving && car(&w, 1).pit.lane_m > 220.0 {
            step_leaving = ring.save(2, &w).unwrap();
            saved_leaving = true;
        } else if saved_leaving && st == PitState::None {
            break;
        }
    }
    assert!(saved_in_lane && saved_in_box && saved_leaving, "did not capture all three mid-stop snapshots");
    let end_step = w.steps();
    let ref_hash = w.state_sha256_hex();

    // Restore each snapshot and replay exact remaining steps -> must match bit-for-bit!
    for (slot, from_step, label) in [(0, step_in_lane, "InLane"), (1, step_in_box, "InBox"), (2, step_leaving, "Leaving")] {
        let restored = ring.restore(slot, &mut w).unwrap();
        assert_eq!(restored, from_step);
        for _ in from_step..end_step {
            w.step_500hz(&inputs);
        }
        assert_eq!(w.state_sha256_hex(), ref_hash, "snapshot restore from {label} diverged");
    }
}

/// Optional real-circuit test on RISE Motordrome's 3D collider, pit walls, and 22 real pit boxes (offset -5.0 m).
#[test]
fn rise_real_pit_lane_stop() {
    const FILES: [(&str, usize, &str); 3] = [
        ("lctg", 29_323_016, "f936789f189b6b7b0ab0e163a77e6a23f0e511fc725824bca87f9da09de9e047"),
        ("lctw", 763_392, "2b3b6f5d86665bbb14ac583650959df34a168f46648546eb5a831cfce8701a62"),
        ("track_data.json", 492_583, "6897e83de4d298125903d0a941c4e6eb8c7dbb9489bbb01cf2251bb1051bae5a"),
    ];
    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from);
    let load = |d: &Path, (kind, len, sha): (&str, usize, &str)| -> Result<Vec<u8>, String> {
        let path = d.join(format!("rwanda_official.{kind}"));
        let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        if bytes.len() != len || digest != sha {
            return Err(format!("{} digest mismatch", path.display()));
        }
        Ok(bytes)
    };
    let loaded: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir, *f)).collect();
    let Ok([lctg, lctw, td_bytes]) = loaded.map(|v| -> [Vec<u8>; 3] { v.try_into().unwrap() }) else {
        assert!(std::env::var("LC_TRACK_REQUIRE_RISE").as_deref() != Ok("1"), "RISE files required");
        return;
    };

    let td_text = std::str::from_utf8(&td_bytes).unwrap();
    let td: Value = serde_json::from_str(td_text).unwrap();
    let pl = &td["pitLane"];
    let cl = pl["centerline"].as_array().unwrap();
    let mut cum = vec![0.0_f64; cl.len()];
    for i in 1..cl.len() {
        let dx = cl[i][0].as_f64().unwrap() - cl[i - 1][0].as_f64().unwrap();
        let dz = cl[i][2].as_f64().unwrap() - cl[i - 1][2].as_f64().unwrap();
        cum[i] = cum[i - 1] + (dx * dx + dz * dz).sqrt();
    }
    let path: Vec<Value> = cl
        .iter()
        .zip(&cum)
        .map(|(p, &m)| json!({"m": m, "x": p[0], "y": p[1], "z": p[2]}))
        .collect();
    let mut boxes = Vec::new();
    for b in pl["boxes"].as_array().unwrap() {
        let (bx, by, bz, yaw) = (b[0].as_f64().unwrap(), b[1].as_f64().unwrap(), b[2].as_f64().unwrap(), b[3].as_f64().unwrap());
        let mut best_d2 = f64::INFINITY;
        let mut best_m = 0.0;
        let mut best_off = 0.0;
        for i in 0..cl.len() - 1 {
            let (ax, az) = (cl[i][0].as_f64().unwrap(), cl[i][2].as_f64().unwrap());
            let (cx_b, cz_b) = (cl[i + 1][0].as_f64().unwrap(), cl[i + 1][2].as_f64().unwrap());
            let (abx, abz) = (cx_b - ax, cz_b - az);
            let l2 = abx * abx + abz * abz;
            if l2 < 1e-9 {
                continue;
            }
            let u = (((bx - ax) * abx + (bz - az) * abz) / l2).clamp(0.0, 1.0);
            let (px, pz) = (ax + abx * u, az + abz * u);
            let (dx, dz) = (bx - px, bz - pz);
            let d2 = dx * dx + dz * dz;
            if d2 < best_d2 {
                best_d2 = d2;
                let l = l2.sqrt();
                best_m = cum[i] + u * l;
                best_off = (dx * -abz + dz * abx) / l;
            }
        }
        boxes.push(json!({"x": bx, "y": by, "z": bz, "yawRad": yaw, "laneM": best_m, "offsetM": best_off}));
    }
    let pit_json = json!({
        "entryS": pl["entryS"],
        "exitS": pl["exitS"],
        "leaveM": pl["leaveM"],
        "rejoinM": pl["rejoinM"],
        "limitKmh": pl["limitKmh"],
        "limitStartM": pl["limitStartM"],
        "limitEndM": pl["limitEndM"],
        "path": path,
        "boxes": boxes,
    })
    .to_string();

    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&lctg).unwrap();
    w.load_walls_lctw(&lctw).unwrap();
    w.set_air_density(circuit_air_density_at(1450.0, 27.0));
    w.load_ai_track_json(td_text).unwrap();
    w.load_pit_lane_json(&pit_json).unwrap();

    let track = w.ai_track().unwrap().clone();
    let start_s = 5350.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    w.set_tyres_json(1, r#"{"compound":"soft"}"#).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, track.heading_rad(start_s), 28.0).unwrap();
    w.set_car_fuel(1, 30.0, true).unwrap();
    w.enable_ai_driver_on_line(1, 0, r#"{"skill":0.95,"gripScale":1.04}"#).unwrap();
    w.ai_pit_request(1, 10, r#"{"compound":"hard","serviceS":2.5,"repair":false,"fuelKg":10.0}"#).unwrap();

    let lane = w.pit_lane().unwrap().clone();
    let (box_m, box_off) = lane.box_target(10);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut transitions = vec![1u8];
    let mut pre_fuel = f64::NAN;
    let mut post_fuel = f64::NAN;
    let mut box_entry_m = f64::NAN;
    let mut box_entry_off = f64::NAN;
    let mut max_zone_v = 0.0_f64;
    for _ in 0..1600 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let st = read_field(&sab).cars[1].pit_state;
        let c = car(&w, 1);
        if (st == 2 || st == 4) && c.pit.lane_m >= lane.limit_start_m + 1.5 && c.pit.lane_m <= lane.limit_end_m - 1.5 {
            max_zone_v = max_zone_v.max(c.vehicle.speed_ms());
        }
        if st != *transitions.last().unwrap() {
            transitions.push(st);
            if st == 3 {
                pre_fuel = c.vehicle.fuel_mass_kg();
                box_entry_m = c.pit.lane_m;
                box_entry_off = c.pit.offset_m;
            } else if st == 4 {
                post_fuel = c.vehicle.fuel_mass_kg();
            }
        }
        if transitions.as_slice() == [1, 2, 3, 4, 0] {
            break;
        }
    }
    assert_eq!(transitions, vec![1, 2, 3, 4, 0], "RISE real pit stop did not complete");
    assert_eq!(car(&w, 1).recoveries, 0, "RISE pit stop had recovery");
    assert_eq!(car(&w, 1).wall_contact_s, 0.0, "RISE pit stop hit a pit wall ({:.2} s)", car(&w, 1).wall_contact_s);
    assert!(
        max_zone_v <= lane.hard_limit_ms() + 0.35,
        "RISE speed in limit zone {max_zone_v:.2} m/s exceeded limit {:.2} m/s",
        lane.hard_limit_ms()
    );
    assert!((box_entry_m - box_m).abs() <= 0.75, "RISE box stop laneM={box_entry_m:.2}, expected {box_m:.2}");
    assert!((box_entry_off - box_off).abs() <= 0.85, "RISE box stop offsetM={box_entry_off:.2}, expected {box_off:.2}");
    let expected_hard = car(&w, 1).vehicle.config.compound_for_slot(CompoundSlot::Hard);
    assert_eq!(car(&w, 1).vehicle.compound, expected_hard);
    assert!(((post_fuel - pre_fuel) - 10.0).abs() <= 0.25, "RISE refuel delta unexpected: {}", post_fuel - pre_fuel);
}
