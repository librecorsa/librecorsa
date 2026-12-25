//! V4 lap-1 race clock, sector split timing, and latched per-wheel tread-edge track limits.
//!
//! Covers:
//! - Behind-the-line standing grid (RISE-like `s = L - 40 m`) vs forward-of-line standing grid
//!   (Istanbul-like `s = 60 m`) vs solo practice out-lap + mid-session `start_race_clock()`.
//! - Sector splits via `load_circuit_json` (`sectorStartsM`) and via `set_sector_gates`,
//!   verifying interpolated S1/S2/S3 times, `best_sector_times_ms`, `sector_times_ms_valid`,
//!   and strict rejection of invalid gate ranges.
//! - Per-wheel tread-edge track limits: inboard tread (`0.42 * width`) still on kerb/road keeps
//!   a wheel ON track even when its centre is past the edge; full tread past the edge trips that
//!   wheel's flag + positive `wheel_off_edge_m`; brief 1-step (2 ms) 4-wheels-off excursions
//!   inside a multi-step batch are latched in both `HudFrame` and `FieldFrame` and cleared after
//!   publishing; pit lane does not trigger `ALL_FOUR_OFF`; snapshot save/restore determinism.

use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::SnapshotRing;
use lc_ai::SimWorld;
use lc_math::det64;
use lc_sim::abi::{
    self, CarPoseFrame, FieldFrame, HudFrame, InputCommand, SAB_TOTAL_BYTES, car_status_flag, hud_track_limit_flag,
    pose_flag,
};
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_track::surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind};

/// Stadium oval: two `straight` m straights and 80 m radius half-circles, `width` m wide.
fn stadium(straight: f64, width: f64, kerb_l: bool, kerb_r: bool) -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let rs = 80.0;
    let length = 2.0 * straight + 2.0 * PI * rs;
    let arc = PI * rs;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let m = (length / 2.0) as usize;
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < straight {
                (0.0, u)
            } else if u < straight + arc {
                let a = (u - straight) / rs;
                (rs - rs * det64::cos(a), straight + rs * det64::sin(a))
            } else if u < 2.0 * straight + arc {
                (2.0 * rs, straight - (u - straight - arc))
            } else {
                let a = (u - 2.0 * straight - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width, bank_rad: 0.0, kerb_l, kerb_r }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

/// Multi-strip flat LCTG v1 collider spanning `x in [-30, 30]`, `z in [-80, 380]` at `y = 0`:
/// - `[-30.0, -12.0]`: Pitlane (`valid_track = false`)
/// - `[-12.0,  -7.0]`: Grass (`valid_track = false`)
/// - `[ -7.0,   7.0]`: Road (`valid_track = true`)
/// - `[  7.0,   8.35]`: Kerb (`valid_track = true`)
/// - `[  8.35, 30.0]`: Grass (`valid_track = false`)
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn multi_surface_lctg() -> Vec<u8> {
    use lc_track::codec::layer_flag as lf;

    const CELL: f64 = 4.0;
    const Z0: f64 = -80.0;
    const Z1: f64 = 380.0;

    // (x_lo, x_hi, SurfaceKind, layer_name)
    let strips: [(f64, f64, SurfaceKind, &str); 5] = [
        (-30.0, -12.0, SurfaceKind::Pitlane, "pitlane"),
        (-12.0, -7.0, SurfaceKind::Grass, "grass_r"),
        (-7.0, 7.0, SurfaceKind::Road, "road"),
        (7.0, 8.35, SurfaceKind::Kerb, "kerb_l"),
        (8.35, 30.0, SurfaceKind::Grass, "grass_l"),
    ];

    let mut tris: Vec<([[f64; 3]; 3], u8)> = Vec::new();
    for (li, &(x0, x1, _, _)) in strips.iter().enumerate() {
        let p00 = [x0, 0.0, Z0];
        let p01 = [x0, 0.0, Z1];
        let p10 = [x1, 0.0, Z0];
        let p11 = [x1, 0.0, Z1];
        tris.push(([p00, p01, p10], li as u8));
        tris.push(([p10, p01, p11], li as u8));
    }

    let min_x = -36.0f64;
    let min_z = Z0 - 8.0;
    let nx = ((36.0 - min_x) / CELL) as u32 + 2;
    let nz = ((Z1 + 8.0 - min_z) / CELL) as u32 + 2;
    let cells = (nx * nz) as usize;
    let n_layers = strips.len() as u32;
    let n_tris = tris.len() as u32;

    // Build cell entries (every cell lists only triangles overlapping its x range, or all 10 triangles).
    let mut cell_starts: Vec<u32> = Vec::with_capacity(cells + 1);
    let mut cell_entries: Vec<u32> = Vec::new();
    for cz in 0..nz {
        let _ = cz;
        for cx in 0..nx {
            cell_starts.push(cell_entries.len() as u32);
            let cell_x0 = min_x + f64::from(cx) * CELL;
            let cell_x1 = cell_x0 + CELL;
            for (ti, &(t, _)) in tris.iter().enumerate() {
                let tri_x0 = t[0][0].min(t[1][0]).min(t[2][0]);
                let tri_x1 = t[0][0].max(t[1][0]).max(t[2][0]);
                if tri_x1 >= cell_x0 && tri_x0 <= cell_x1 {
                    cell_entries.push(ti as u32);
                }
            }
        }
    }
    cell_starts.push(cell_entries.len() as u32);

    let mut names = Vec::new();
    let mut name_spans = Vec::new();
    for &(_, _, _, name) in &strips {
        let off = names.len() as u32;
        names.extend_from_slice(name.as_bytes());
        name_spans.push((off, name.len() as u32));
    }

    let mut out = Vec::new();
    let u32le = |o: &mut Vec<u8>, v: u32| o.extend_from_slice(&v.to_le_bytes());
    let f32le = |o: &mut Vec<u8>, v: f64| o.extend_from_slice(&(v as f32).to_le_bytes());
    let pad = |o: &mut Vec<u8>| o.resize(o.len().div_ceil(8) * 8, 0);

    // Header (64 B)
    u32le(&mut out, 0x4754_434c);
    u32le(&mut out, 1);
    out.extend_from_slice(&min_x.to_le_bytes());
    out.extend_from_slice(&min_z.to_le_bytes());
    for v in [
        nx,
        nz,
        0,
        n_layers,
        n_tris,
        0,
        cell_starts.len() as u32,
        cell_entries.len() as u32,
        cells as u32,
        0,
    ] {
        u32le(&mut out, v);
    }

    // Layer records (64 B each)
    for (li, &(_, _, kind, _)) in strips.iter().enumerate() {
        let p = DEFAULT_SURFACE_TABLE[kind];
        let mut layer = [0u8; 64];
        layer[0] = kind as u8;
        let mut flags = lf::TAGGED | lf::DRIVABLE;
        if kind == SurfaceKind::Road {
            flags |= lf::IS_ROAD_COLLIDER;
        }
        if p.valid_track {
            flags |= lf::VALID_TRACK;
        }
        layer[1] = flags;
        let floats: [f32; 10] = [
            p.friction as f32,
            p.friction as f32,
            p.wet_friction as f32,
            p.rolling_resistance as f32,
            p.bump_height_m as f32,
            p.bump_length_m as f32,
            p.bump_rise as f32,
            p.vibration as f32,
            p.max_rise_m as f32,
            0.0,
        ];
        for (k, v) in floats.iter().enumerate() {
            layer[4 + 4 * k..8 + 4 * k].copy_from_slice(&v.to_le_bytes());
        }
        layer[44..48].copy_from_slice(&name_spans[li].0.to_le_bytes());
        layer[48..52].copy_from_slice(&name_spans[li].1.to_le_bytes());
        out.extend_from_slice(&layer);
    }

    // Triangle vertices
    for &(t, _) in &tris {
        for p in t {
            for c in p {
                f32le(&mut out, c);
            }
        }
    }
    pad(&mut out);

    // Triangle layer indices
    for &(_, li) in &tris {
        out.push(li);
    }
    pad(&mut out);

    // Triangle UV indices (none)
    for _ in 0..tris.len() {
        out.extend_from_slice(&(-1i32).to_le_bytes());
    }
    pad(&mut out);

    // UVs (empty)
    pad(&mut out);

    // Face normals (all +Y)
    for _ in 0..tris.len() {
        for c in [0.0, 1.0, 0.0] {
            f32le(&mut out, c);
        }
    }
    pad(&mut out);

    // Vertex normals (all +Y)
    for _ in 0..tris.len() {
        for _ in 0..3 {
            for c in [0.0, 1.0, 0.0] {
                f32le(&mut out, c);
            }
        }
    }
    pad(&mut out);

    // Cell starts
    for s in cell_starts {
        u32le(&mut out, s);
    }
    pad(&mut out);

    // Cell entries
    for e in cell_entries {
        u32le(&mut out, e);
    }
    pad(&mut out);

    // Cell split indices (none = -1)
    for _ in 0..cells {
        out.extend_from_slice(&(-1i32).to_le_bytes());
    }
    pad(&mut out);

    // Cell split counts (all 0)
    out.extend(std::iter::repeat_n(0u8, cells));
    pad(&mut out);

    // Layer names
    out.extend_from_slice(&names);
    pad(&mut out);
    out
}

fn hud(sab: &[u8]) -> HudFrame {
    HudFrame::read_le(&sab[abi::sab_hud_offset(0)..])
}

fn field(sab: &[u8]) -> FieldFrame {
    FieldFrame::read_le(&sab[abi::sab_field_offset(0)..])
}

fn pose(sab: &[u8], place: usize) -> CarPoseFrame {
    CarPoseFrame::read_le(&sab[abi::sab_pose_offset(0, place)..])
}

#[test]
fn behind_line_standing_grid_times_lap_one_from_race_start_and_mid_session_clock_preserves_damage() {
    let track = stadium(300.0, 14.0, false, false);
    let len = track.length_m;
    let start_s = len - 40.0; // RISE-like behind-the-line grid slot (progress > 0.5)
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);

    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 0.0).unwrap();
    w.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();
    w.set_car_hold(0, 1, 0).unwrap();
    w.start_race(7, 1);

    assert!(w.cars()[0].lap.is_race_clock());
    assert!(w.cars()[0].lap.awaiting_grid_line(), "behind-the-line grid must latch awaiting_grid_line");

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // Hold on the grid for 1.0 s (500 steps)
    for _ in 0..10 {
        w.step_sab_image(&mut sab, 50).unwrap();
    }
    assert_eq!(w.steps(), 500);

    // Put a little front damage on car 0 to verify `start_race_clock` does NOT wipe damage
    w.cars_mut()[0].damage.front = 0.25;
    // Lights out at t = 1.0 s: start shared race clock and release grid hold
    w.start_race_clock();
    w.set_car_hold(0, 0, 0).unwrap();
    assert_eq!(w.cars()[0].damage.front, 0.25, "start_race_clock must not reset damage");
    assert!(w.cars()[0].lap.awaiting_grid_line(), "still behind the line at lights out");

    let mut saw_initial_line_crossing = false;
    let mut completed_at_s = 0.0;
    for _ in 0..800 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let h = hud(&sab);
        let c = &w.cars()[0];
        if !saw_initial_line_crossing && !c.lap.awaiting_grid_line() {
            saw_initial_line_crossing = true;
            assert_eq!(h.lap_count, 0, "initial line crossing from behind grid must not complete lap 1");
            // Clock must remain anchored to lights-out (t = 1.0 s), not reset to ~0 at the line!
            assert!(
                (h.current_lap_ms - (h.sim_time_s - 1.0) * 1000.0).abs() < 1e-3,
                "current_lap_ms {} vs expected {}",
                h.current_lap_ms,
                (h.sim_time_s - 1.0) * 1000.0
            );
            assert!(h.current_lap_ms > 500.0, "launch time from lights-out must be included: {}", h.current_lap_ms);
        }
        if h.lap_count == 1 {
            completed_at_s = h.sim_time_s;
            let ff = field(&sab);
            assert_eq!(ff.cars[0].laps, 1);
            assert!((h.last_lap_ms - h.best_lap_ms).abs() < 1e-6);
            // Total lap 1 time spans from lights-out (1.0 s) to crossing (~completed_at_s)
            assert!(
                h.last_lap_ms > (completed_at_s - 1.0 - 0.06) * 1000.0 && h.last_lap_ms <= (completed_at_s - 1.0) * 1000.0 + 1e-3,
                "lap 1 time {} ms vs lights-out span {} ms",
                h.last_lap_ms,
                (completed_at_s - 1.0) * 1000.0
            );
            assert!((f64::from(ff.cars[0].last_lap_s) - h.last_lap_ms / 1000.0).abs() < 1e-3);
            break;
        }
    }
    assert!(saw_initial_line_crossing, "car never crossed s = 0 after launch");
    assert!(completed_at_s > 10.0, "car never completed lap 1");
}

#[test]
fn forward_line_standing_grid_completes_lap_one_on_first_crossing() {
    let track = stadium(300.0, 14.0, false, false);
    let start_s = 60.0; // Istanbul-like ahead-of-line grid slot (progress <= 0.5)
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);

    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 0.0).unwrap();
    w.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();
    w.start_race(7, 1);

    assert!(w.cars()[0].lap.is_race_clock());
    assert!(!w.cars()[0].lap.awaiting_grid_line(), "ahead-of-line grid must NOT latch awaiting_grid_line");

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut completed = false;
    for _ in 0..800 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let h = hud(&sab);
        if h.lap_count == 1 {
            completed = true;
            assert!(
                h.last_lap_ms > (h.sim_time_s - 0.06) * 1000.0 && h.last_lap_ms <= h.sim_time_s * 1000.0 + 1e-3,
                "first crossing must complete lap 1 timed from race start: {} ms at t={} s",
                h.last_lap_ms,
                h.sim_time_s
            );
            break;
        }
    }
    assert!(completed, "ahead-of-line car never completed lap 1 on first crossing");
}

#[test]
fn solo_practice_preserves_out_lap_timing_without_start_race() {
    let track = stadium(300.0, 14.0, false, false);
    let len = track.length_m;
    let start_s = len - 40.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);

    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 20.0).unwrap();
    w.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // First batch before crossing s = 0: out-lap has current_lap_ms == 0
    w.step_sab_image(&mut sab, 25).unwrap();
    let h0 = hud(&sab);
    assert_eq!(h0.lap_count, 0);
    assert_eq!(h0.current_lap_ms, 0.0, "solo out-lap must stay at 0 before first crossing");

    let mut started_at_s = None;
    let mut lap1_ms = 0.0;
    for _ in 0..800 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let h = hud(&sab);
        if started_at_s.is_none() && h.current_lap_ms > 0.0 {
            assert_eq!(h.lap_count, 0, "first crossing starts lap 1 without completing a lap");
            started_at_s = Some(h.sim_time_s - h.current_lap_ms / 1000.0);
            // Started near crossing (> 0.5 s), NOT at t = 0
            assert!(started_at_s.unwrap() > 0.5, "timed lap started at {:?} s", started_at_s);
        }
        if h.lap_count == 1 {
            lap1_ms = h.last_lap_ms;
            break;
        }
    }
    assert!(started_at_s.is_some() && lap1_ms > 15_000.0);
}

#[test]
fn sector_splits_via_circuit_json_and_set_sector_gates_and_invalid_rejection() {
    let track = stadium(300.0, 14.0, false, false);
    let len = track.length_m;
    let s2 = 360.0;
    let s3 = 740.0;
    let start_s = len - 35.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);

    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    w.load_circuit_json(&format!(r#"{{"lapLengthM": {len}, "sectorStartsM": [{s2}, {s3}]}}"#))
        .unwrap();
    assert_eq!(w.sector_gates(), Some([s2, s3]));

    // Invalid sector gate arguments must error and change nothing
    let digest_before = w.state_sha256_hex();
    for (bad_s2, bad_s3) in [
        (0.0, 500.0),
        (-10.0, 500.0),
        (500.0, 500.0),
        (600.0, 500.0),
        (300.0, len),
        (300.0, len + 10.0),
        (f64::NAN, 500.0),
        (300.0, f64::INFINITY),
    ] {
        assert!(w.set_sector_gates(bad_s2, bad_s3).is_err(), "accepted invalid ({bad_s2}, {bad_s3})");
    }
    assert_eq!(w.sector_gates(), Some([s2, s3]));
    assert_eq!(w.state_sha256_hex(), digest_before);

    w.spawn_car(0, VEHICLE_CODE_LC26, x, y, z, yaw, 0.0).unwrap();
    w.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();
    w.start_race(7, 1);

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let (mut saw_s1, mut saw_s2, mut lap1_s1) = (false, false, 0.0f32);
    let mut lap1_sectors = [0.0f32; 3];
    let mut lap2_done = false;

    for _ in 0..1600 {
        w.step_sab_image(&mut sab, 25).unwrap();
        let h = hud(&sab);
        if h.sector_times_ms_valid == 0b001 && !saw_s1 {
            saw_s1 = true;
            assert!(h.sector_times_ms[0] > 0.0 && h.sector_times_ms[1] == 0.0 && h.sector_times_ms[2] == 0.0);
        }
        if h.sector_times_ms_valid == 0b011 && !saw_s2 {
            saw_s2 = true;
            assert!(h.sector_times_ms[0] > 0.0 && h.sector_times_ms[1] > 0.0 && h.sector_times_ms[2] == 0.0);
        }
        if h.lap_count == 1 && lap1_s1 == 0.0 {
            assert_eq!(h.sector_times_ms_valid, 0b111);
            lap1_sectors = h.sector_times_ms;
            lap1_s1 = lap1_sectors[0];
            assert!(lap1_sectors.iter().all(|&ms| ms > 0.0));
            let sum = f64::from(lap1_sectors[0]) + f64::from(lap1_sectors[1]) + f64::from(lap1_sectors[2]);
            assert!((sum - h.last_lap_ms).abs() < 0.5, "S1+S2+S3 ({sum}) vs lap 1 ({})", h.last_lap_ms);
            assert_eq!(h.best_sector_times_ms, lap1_sectors);
        }
        if h.lap_count == 2 {
            lap2_done = true;
            assert_eq!(h.sector_times_ms_valid, 0b111);
            // Lap 2 flying S1 must be quicker than standing-start lap 1 S1, updating best_sector_times_ms[0]
            assert!(h.sector_times_ms[0] < lap1_s1, "flying S1 {} should beat standing S1 {lap1_s1}", h.sector_times_ms[0]);
            assert!((h.best_sector_times_ms[0] - h.sector_times_ms[0]).abs() < 1e-3);
            for i in 0..3 {
                assert!(h.best_sector_times_ms[i] <= lap1_sectors[i] + 1e-3);
                assert!(h.best_sector_times_ms[i] <= h.sector_times_ms[i] + 1e-3);
            }
            break;
        }
    }
    assert!(saw_s1 && saw_s2 && lap2_done, "did not complete 2 full sector-timed laps");

    // Also verify `set_sector_gates` standalone without `load_circuit_json`
    let mut w2 = SimWorld::on_flat_ground();
    w2.load_ai_track(track);
    w2.set_sector_gates(400.0, 800.0).unwrap();
    w2.spawn_car(0, VEHICLE_CODE_LC26, x, y, z, yaw, 25.0).unwrap();
    w2.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();
    w2.start_race(7, 1);
    let mut got_all = false;
    for _ in 0..900 {
        w2.step_sab_image(&mut sab, 25).unwrap();
        let h = hud(&sab);
        if h.lap_count >= 1 && h.sector_times_ms_valid == 0b111 {
            got_all = true;
            let sum = f64::from(h.sector_times_ms[0]) + f64::from(h.sector_times_ms[1]) + f64::from(h.sector_times_ms[2]);
            assert!((sum - h.last_lap_ms).abs() < 0.5);
            break;
        }
    }
    assert!(got_all, "set_sector_gates standalone did not populate HudFrame sector splits");
}

#[test]
fn tread_edge_grace_full_tread_off_track_latching_and_pit_lane_exclusion() {
    let track = stadium(300.0, 14.0, true, false);
    let lctg = multi_surface_lctg();

    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&lctg).unwrap();
    w.load_ai_track(track);
    // Spawn car 0 at centre of straight (x = 0, z = 40, heading +z)
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 40.0, 0.0, 0.0).unwrap();

    // Measure actual front/rear left wheel x offsets and tyre widths
    let v0 = &w.cars()[0].vehicle;
    let fl_offset_x = v0.wheels[0].hardpoint_world.x - v0.position.x;
    let rl_offset_x = v0.wheels[2].hardpoint_world.x - v0.position.x;
    let left_offset_x = fl_offset_x.max(rl_offset_x);
    let front_half_tread = lc_sim::vehicle::TREAD_HALF_WIDTH_SHARE * v0.tyre(0).data.front.width;
    let rear_half_tread = lc_sim::vehicle::TREAD_HALF_WIDTH_SHARE * v0.tyre(1).data.rear.width;
    let min_half_tread = front_half_tread.min(rear_half_tread);
    assert!(left_offset_x > 0.5 && min_half_tread > 0.08);

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    InputCommand::zeroed().write_le(&mut sab[abi::sab_cmd_offset(0)..]);

    // 1. Fully on road: zero track-limit flags
    w.step_sab_image(&mut sab, 5).unwrap();
    let h = hud(&sab);
    let ff = field(&sab);
    assert_eq!(h.track_limit_flags, 0);
    assert_eq!(h.wheel_off_edge_m, [0.0; 4]);
    assert_eq!(
        ff.cars[0].flags
            & (car_status_flag::WHEEL_OFF_FL
                | car_status_flag::WHEEL_OFF_FR
                | car_status_flag::WHEEL_OFF_RL
                | car_status_flag::WHEEL_OFF_RR
                | car_status_flag::ALL_FOUR_OFF),
        0
    );

    // 2. Tread-edge grace: place left wheel centres 4 cm PAST the kerb outer edge (8.35 m -> 8.39 m) so their
    //    centres sit on Grass, while their inboard tread (8.39 - half_tread <= 8.31 m) is STILL on Kerb.
    let kerb_edge_x = 8.35;
    let car_x_grace = (kerb_edge_x + 0.04) - left_offset_x;
    w.place_car(0, car_x_grace, 0.0, 40.0, 0.0, 0.0).unwrap();
    w.step_sab_image(&mut sab, 2).unwrap();
    assert_eq!(w.cars()[0].vehicle.wheels[0].ground.surface, SurfaceKind::Grass, "FL centre is on Grass");
    let h = hud(&sab);
    assert_eq!(h.track_limit_flags, 0, "inboard tread still on kerb must stay ON track");
    assert_eq!(h.wheel_off_edge_m, [0.0; 4]);

    // 3. Full tread past kerb edge on left side only (wheel centres at 8.65 m -> inboard tread > 8.35 m):
    //    FL & RL trip OFF track with positive wheel_off_edge_m; FR & RR stay ON track; ALL_FOUR_OFF stays 0.
    let car_x_left_off = (kerb_edge_x + 0.30) - left_offset_x;
    w.place_car(0, car_x_left_off, 0.0, 40.0, 0.0, 0.0).unwrap();
    w.step_sab_image(&mut sab, 2).unwrap();
    let h = hud(&sab);
    let ff = field(&sab);
    let want_hud = hud_track_limit_flag::WHEEL_OFF_FL | hud_track_limit_flag::WHEEL_OFF_RL;
    assert_eq!(h.track_limit_flags, want_hud, "only FL and RL off-track: {:b}", h.track_limit_flags);
    assert!(h.wheel_off_edge_m[0] > 0.05 && h.wheel_off_edge_m[2] > 0.05, "{:?}", h.wheel_off_edge_m);
    assert_eq!((h.wheel_off_edge_m[1], h.wheel_off_edge_m[3]), (0.0, 0.0));
    assert_ne!(ff.cars[0].flags & car_status_flag::WHEEL_OFF_FL, 0);
    assert_ne!(ff.cars[0].flags & car_status_flag::WHEEL_OFF_RL, 0);
    assert_eq!(ff.cars[0].flags & (car_status_flag::WHEEL_OFF_FR | car_status_flag::WHEEL_OFF_RR | car_status_flag::ALL_FOUR_OFF), 0);

    // 4. Brief 1-step (2 ms) 4-wheels-off excursion latching across a multi-step batch (both car 0 and AI car 1):
    //    Compute exact car X at yaw = -0.5 rad so the innermost wheel starts ~3 cm past the kerb edge + half-tread
    //    (all 4 wheels off on step 1, then immediately re-entering the kerb on steps 2..25 at 20 m/s inward).
    let max_half_tread = front_half_tread.max(rear_half_tread);
    w.place_car(0, 10.0, 0.0, 40.0, -0.5, 20.0).unwrap();
    let min_wx_at_10 = w.cars()[0].vehicle.wheels.iter().map(|wh| wh.hardpoint_world.x).fold(f64::INFINITY, f64::min);
    let car_x_brief_off = 10.0 + ((kerb_edge_x + max_half_tread + 0.03) - min_wx_at_10);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, car_x_brief_off, 0.0, 70.0, -0.5, 20.0).unwrap();
    w.place_car(0, car_x_brief_off, 0.0, 40.0, -0.5, 20.0).unwrap();
    w.step_sab_image(&mut sab, 25).unwrap();
    // By step 25 (~0.5 m inward), the inner wheels have returned to Kerb/Road, yet the earlier 4-wheels-off step
    // MUST remain latched in both HudFrame and FieldFrame!
    assert!(
        w.cars()[0].vehicle.wheels.iter().any(|wh| wh.ground.props.valid_track),
        "car 0 should have re-entered valid track before batch end"
    );
    let h = hud(&sab);
    let ff = field(&sab);
    let all_hud = hud_track_limit_flag::WHEEL_OFF_FL
        | hud_track_limit_flag::WHEEL_OFF_FR
        | hud_track_limit_flag::WHEEL_OFF_RL
        | hud_track_limit_flag::WHEEL_OFF_RR
        | hud_track_limit_flag::ALL_FOUR_OFF;
    assert_eq!(h.track_limit_flags, all_hud, "brief 4-wheels-off must latch across batch");
    assert!(h.wheel_off_edge_m.iter().all(|&m| m > 0.0), "latched max distances: {:?}", h.wheel_off_edge_m);
    for slot_idx in [0usize, 1usize] {
        assert_ne!(ff.cars[slot_idx].flags & car_status_flag::ALL_FOUR_OFF, 0, "car {slot_idx} ALL_FOUR_OFF latched");
    }

    // Next batch back fully on Road: latch MUST have been cleared after publishing!
    w.place_car(0, 0.0, 0.0, 40.0, 0.0, 0.0).unwrap();
    w.place_car(1, 0.0, 0.0, 70.0, 0.0, 0.0).unwrap();
    w.step_sab_image(&mut sab, 5).unwrap();
    let h_clean = hud(&sab);
    let ff_clean = field(&sab);
    assert_eq!(h_clean.track_limit_flags, 0);
    assert_eq!(h_clean.wheel_off_edge_m, [0.0; 4]);
    assert_eq!(ff_clean.cars[0].flags & car_status_flag::ALL_FOUR_OFF, 0);
    assert_eq!(ff_clean.cars[1].flags & car_status_flag::ALL_FOUR_OFF, 0);

    // 5. Pit lane does NOT trigger ALL_FOUR_OFF even when all 4 wheels are on Pitlane!
    w.place_car(0, -16.0, 0.0, 40.0, 0.0, 0.0).unwrap();
    w.step_sab_image(&mut sab, 5).unwrap();
    let p_pit = pose(&sab, 0);
    let h_pit = hud(&sab);
    let ff_pit = field(&sab);
    assert_ne!(p_pit.flags & pose_flag::IN_PIT, 0, "car must be reported IN_PIT");
    assert_eq!(h_pit.track_limit_flags & hud_track_limit_flag::ALL_FOUR_OFF, 0, "pit lane must not trigger HUD ALL_FOUR_OFF");
    assert_eq!(ff_pit.cars[0].flags & car_status_flag::ALL_FOUR_OFF, 0, "pit lane must not trigger FieldFrame ALL_FOUR_OFF");
}

#[test]
fn snapshot_save_restore_is_bit_exact_across_race_clock_sectors_and_track_limits() {
    let track = stadium(300.0, 14.0, true, false);
    let len = track.length_m;
    let start_s = len - 35.0;
    let (x, y, z) = track.world_pos(start_s, 0.0);
    let yaw = track.heading_rad(start_s);

    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track);
    w.load_circuit_json(&format!(r#"{{"lapLengthM": {len}, "sectorStartsM": [360.0, 740.0]}}"#))
        .unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, x, y, z, yaw, 0.0).unwrap();
    w.enable_ai_driver_on_line(0, 0, r#"{"skill":0.98,"aggression":0.5}"#).unwrap();
    w.start_race(7, 1);

    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    // Run until past S2 (sector 1 complete)
    for _ in 0..400 {
        w.step_sab_image(&mut sab, 25).unwrap();
        if hud(&sab).sector_times_ms_valid == 0b001 {
            break;
        }
    }
    assert_eq!(hud(&sab).sector_times_ms_valid, 0b001);

    let mut ring = SnapshotRing::new(8);
    let saved_step = ring.save(0, &w).unwrap();
    let saved_hash = w.state_sha256_hex();

    // Advance across S3 and lap completion
    for _ in 0..500 {
        w.step_sab_image(&mut sab, 25).unwrap();
    }
    let ref_hash = w.state_sha256_hex();
    let ref_hud = hud(&sab);
    assert!(ref_hud.lap_count >= 1 && ref_hud.sector_times_ms_valid == 0b111);

    // Restore and replay the exact same steps
    assert_eq!(ring.restore(0, &mut w).unwrap(), saved_step);
    assert_eq!(w.state_sha256_hex(), saved_hash);
    for _ in 0..500 {
        w.step_sab_image(&mut sab, 25).unwrap();
    }
    let replay_hud = hud(&sab);
    assert_eq!(w.state_sha256_hex(), ref_hash);
    assert_eq!(replay_hud.lap_count, ref_hud.lap_count);
    assert_eq!(replay_hud.last_lap_ms.to_bits(), ref_hud.last_lap_ms.to_bits());
    assert_eq!(replay_hud.sector_times_ms_valid, ref_hud.sector_times_ms_valid);
    assert_eq!(replay_hud.sector_times_ms.map(f32::to_bits), ref_hud.sector_times_ms.map(f32::to_bits));
    assert_eq!(replay_hud.best_sector_times_ms.map(f32::to_bits), ref_hud.best_sector_times_ms.map(f32::to_bits));
    assert_eq!(replay_hud.track_limit_flags, ref_hud.track_limit_flags);
}
