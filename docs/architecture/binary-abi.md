# SimTransport binary ABI (v1)

This is the shared memory layout between the sim and the game page. The sim runs as Rust compiled to WASM in a
worker, as a native sidecar, or as the TypeScript worker. Rust's `crates/lc-sim/src/abi.rs` (branch `feat/v4-rust`)
is the authority. `src/lib/sim/transport/abi.ts` is its TypeScript mirror, and `src/lib/sim/transport/abi-test.ts`
checks the mirror.

## Ground rules

- **Byte order:** little-endian for every scalar. Typed arrays and `DataView(…, true)` read it natively on every
  platform the game targets.
- **Layout:** every struct is `#[repr(C)]` with explicit padding fields only. Rust asserts at compile time that
  the fields tile `0..size` with no gaps, and `defineStruct` in `abi.ts` makes the same check when the module loads.
- **Alignment:** every SAB section starts on a 64-byte boundary (a cache line). `SimSharedHeader`, `InputCommand`,
  `CarPoseFrame`, `HudFrame` and `TrackSectorFluxBuffer` are `align(64)`. `RadarEntry` and `TrackSectorEntry` are
  `align(4)`.
- **Scalars:** `u8 i8 u16 u32 u64 f32 f64`. `u64` (`HudFrame.state_hash_lo`) goes through `getU64`/`setU64` as a
  `bigint`. The Number path of `get`/`set` is exact only below 2^53.
- **Orientation:** quaternions are `[x, y, z, w]` (`CarPoseFrame.quat`).
- **Per-corner arrays:** order is FL, FR, RL, RR. Tyre strip arrays are `[corner][inner, mid, outer]`, flattened to
  12 values with index `corner * 3 + strip`.

## Layout fingerprint

`layoutFingerprintText()` (TS) and `layout_fingerprint_text()` (Rust) print the same canonical text. Each line ends
in `\n`, and the lines come in this order:

```text
lc-sim-abi v1
const <NAME>=<decimal>                 19 integer constants, in abi.rs order
const FIXED_DT_S=f64:3f60624dd2f1a9fc  bits of 0.002, 16 lowercase hex digits
struct <Name> size=<n> align=<n>
field <Name>.<field> off=<n> size=<n> kind=<scalar|struct> count=<flattened elements>
end
```

Structs are listed with dependencies first: `SimSharedHeader`, `InputCommand`, `CarPoseFrame`, `RadarEntry`,
`HudFrame`, `TrackSectorEntry`, `TrackSectorFluxBuffer`, then `SimSharedBuffer`. Nested arrays flatten, so
`[[f32;3];4]` is `kind=f32 count=12` and `[[CarPoseFrame;20];3]` is `kind=CarPoseFrame count=60`.

The SHA-256 of the text (15,367 bytes) is pinned on both sides:

    7b72a6e351866c478a19e8eaff1e65b1ed5eeca63a186667140f8f130e9a7e16

Any layout change means updating both sides and re-pinning the digest. Taking reserved bytes for a new field keeps
`ABI_VERSION`; moving, resizing or removing a field bumps it. The flag bits and the
WebSocket frame header below are outside the fingerprint, because they move no struct offsets.

## Constants

| Name | Value | |
|---|---:|---|
| `ABI_MAGIC` | `0x4C435634` | `"LCV4"` as a big-endian u32 (stored LE: bytes `34 56 43 4C`) |
| `ABI_VERSION` | 1 | |
| `MAX_GRID_CARS` | 20 | |
| `TRACK_FLUX_SECTORS` | 64 | |
| `FIXED_DT_S` | 0.002 | 500 Hz outer step |
| `PLAYER_SUBSTEPS` | 4 | 2 kHz player car |
| `WEB_AI_SUBSTEPS` | 2 | 1 kHz AI on Web WASM |
| `HUD_RADAR_ENTRIES` | 20 | |
| `SAB_CMD_SLOTS` / `SAB_POSE_SLOTS` / `SAB_HUD_SLOTS` / `SAB_FLUX_SLOTS` | 2 / 3 / 3 / 3 | |
| `FFB_RING_LEN` | 256 | f32 samples |

## The shared buffer: 23,808 B

| Offset | Size | Section | |
|---:|---:|---|---|
| 0 | 64 | `SimSharedHeader` | sequence and index words, written with `Atomics` |
| 64 | 256 | `InputCommand[2]` | double buffer, page → sim |
| 320 | 11,520 | `CarPoseFrame[3][20]` | triple buffer `[slot][car]`, slot stride 3,840 |
| 11,840 | 4,608 | `HudFrame[3]` | triple buffer |
| 16,448 | 6,336 | `TrackSectorFluxBuffer[3]` | triple buffer |
| 22,784 | 1,024 | `ffb_ring: f32[256]` | SPSC ring, sim → FFB writer |

Every section offset is a multiple of 64.

## Structs

### SimSharedHeader — 64 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `abi_magic` | u32 |
| 4 | 4 | `abi_version` | u32 |
| 8 | 4 | `pose_front_idx` | u32 |
| 12 | 4 | `pose_seq` | u32 |
| 16 | 4 | `hud_front_idx` | u32 |
| 20 | 4 | `hud_seq` | u32 |
| 24 | 4 | `flux_front_idx` | u32 |
| 28 | 4 | `flux_seq` | u32 |
| 32 | 4 | `cmd_write_seq` | u32 |
| 36 | 4 | `cmd_read_seq` | u32 |
| 40 | 4 | `ffb_write_idx` | u32 |
| 44 | 4 | `ffb_read_idx` | u32 |
| 48 | 4 | `wake_word` | u32 |
| 52 | 12 | `_pad` | u32[3] |

### InputCommand — 128 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `seq` | u32 |
| 4 | 4 | `flags` | u32 |
| 8 | 8 | `wall_ms` | f64 |
| 16 | 8 | `frame_dt_s` | f64 |
| 24 | 4 | `throttle` | f32 |
| 28 | 4 | `brake` | f32 |
| 32 | 4 | `steer` | f32 |
| 36 | 4 | `clutch` | f32 |
| 40 | 4 | `handbrake` | f32 |
| 44 | 4 | `steer_left` | f32 |
| 48 | 4 | `steer_right` | f32 |
| 52 | 4 | `pad_steer` | f32 |
| 56 | 4 | `kb_steer` | f32 |
| 60 | 4 | `rim_deg` | f32 |
| 64 | 4 | `ffb_dt_s` | f32 |
| 68 | 4 | `folded_frames` | u32 |
| 72 | 4 | `rc_flags` | u32 |
| 76 | 4 | `car_id` | u32 |
| 80 | 48 | `_pad` | u8[48] |

### CarPoseFrame — 192 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 24 | `pos` | f64[3] |
| 24 | 32 | `quat` | f64[4] |
| 56 | 12 | `vel` | f32[3] |
| 68 | 4 | `yaw_rate` | f32 |
| 72 | 4 | `steer_angle` | f32 |
| 76 | 4 | `speed_kmh` | f32 |
| 80 | 4 | `track_s` | f32 |
| 84 | 4 | `rpm` | f32 |
| 88 | 4 | `throttle` | f32 |
| 92 | 4 | `brake` | f32 |
| 96 | 16 | `wheel_spin_rad` | f32[4] |
| 112 | 16 | `wheel_hub_y` | f32[4] |
| 128 | 16 | `wheel_slip_norm` | f32[4] |
| 144 | 16 | `wheel_water_flux` | f32[4] |
| 160 | 16 | `brake_disc_temp_c` | f32[4] |
| 176 | 2 | `car_index` | u16 |
| 178 | 1 | `gear` | i8 |
| 179 | 1 | `active_aero_mode` | u8 |
| 180 | 4 | `surface_codes` | u8[4] |
| 184 | 4 | `flags` | u32 |
| 188 | 4 | `diffuser_vel_ms` | f32 |

### RadarEntry — 16 B, align 4

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `rel_x_m` | f32 |
| 4 | 4 | `rel_z_m` | f32 |
| 8 | 4 | `rel_yaw_rad` | f32 |
| 12 | 4 | `flags_and_pos` | u32 |

### HudFrame — 1536 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `abi_magic` | u32 |
| 4 | 4 | `abi_version` | u32 |
| 8 | 4 | `tick_seq` | u32 |
| 12 | 4 | `epoch` | u32 |
| 16 | 8 | `sim_time_s` | f64 |
| 24 | 8 | `wall_ms` | f64 |
| 32 | 8 | `current_lap_ms` | f64 |
| 40 | 8 | `last_lap_ms` | f64 |
| 48 | 8 | `best_lap_ms` | f64 |
| 56 | 8 | `delta_best_s` | f64 |
| 64 | 4 | `speed_kmh` | f32 |
| 68 | 4 | `rpm` | f32 |
| 72 | 4 | `redline_rpm` | f32 |
| 76 | 4 | `shift_rpm` | f32 |
| 80 | 4 | `throttle` | f32 |
| 84 | 4 | `brake` | f32 |
| 88 | 4 | `clutch` | f32 |
| 92 | 4 | `steer_norm` | f32 |
| 96 | 4 | `lat_g` | f32 |
| 100 | 4 | `lon_g` | f32 |
| 104 | 4 | `vert_g` | f32 |
| 108 | 4 | `yaw_rate_rad_s` | f32 |
| 112 | 4 | `pitch_rad` | f32 |
| 116 | 4 | `roll_rad` | f32 |
| 120 | 4 | `ride_height_front_m` | f32 |
| 124 | 4 | `ride_height_rear_m` | f32 |
| 128 | 4 | `rack_torque_nm` | f32 |
| 132 | 4 | `ffb_norm` | f32 |
| 136 | 4 | `fuel_kg` | f32 |
| 140 | 4 | `fuel_capacity_kg` | f32 |
| 144 | 4 | `ers_energy_j` | f32 |
| 148 | 4 | `ers_capacity_j` | f32 |
| 152 | 4 | `ers_deploy_kw` | f32 |
| 156 | 4 | `ers_harvest_kw` | f32 |
| 160 | 4 | `wake_df_deficit` | f32 |
| 164 | 4 | `wake_cooling_deficit` | f32 |
| 168 | 4 | `track_s_m` | f32 |
| 172 | 4 | `lateral_offset_m` | f32 |
| 176 | 1 | `gear` | i8 |
| 177 | 1 | `active_aero_mode` | u8 |
| 178 | 1 | `ers_mode` | u8 |
| 179 | 1 | `overtake_state` | u8 |
| 180 | 2 | `lap_count` | u16 |
| 182 | 1 | `race_pos` | u8 |
| 183 | 1 | `race_total` | u8 |
| 184 | 4 | `flag_bits` | u32 |
| 188 | 4 | `sector_times_ms_valid` | u32 |
| 192 | 12 | `sector_times_ms` | f32[3] |
| 204 | 12 | `best_sector_times_ms` | f32[3] |
| 216 | 4 | `gap_ahead_s` | f32 |
| 220 | 4 | `gap_behind_s` | f32 |
| 224 | 4 | `gap_leader_s` | f32 |
| 228 | 4 | `penalty_s` | f32 |
| 232 | 4 | `water_depth_mm` | f32 |
| 236 | 4 | `ambient_temp_c` | f32 |
| 240 | 4 | `track_temp_c` | f32 |
| 244 | 4 | `chassis_twist_rad` | f32 |
| 248 | 4 | `drs_or_aero_queue` | u32 |
| 252 | 4 | `_pad_sec` | u32 |
| 256 | 48 | `tyre_surface_temp_c` | f32[12] |
| 304 | 48 | `tyre_bulk_temp_c` | f32[12] |
| 352 | 16 | `tyre_carcass_temp_c` | f32[4] |
| 368 | 16 | `tyre_gas_temp_c` | f32[4] |
| 384 | 16 | `tyre_pressure_kpa` | f32[4] |
| 400 | 16 | `rim_temp_c` | f32[4] |
| 416 | 16 | `brake_disc_temp_c` | f32[4] |
| 432 | 16 | `brake_pad_temp_c` | f32[4] |
| 448 | 16 | `tyre_wear` | f32[4] |
| 464 | 16 | `tyre_graining` | f32[4] |
| 480 | 16 | `tyre_blistering` | f32[4] |
| 496 | 16 | `flat_spot_amp_mm` | f32[4] |
| 512 | 16 | `pneumatic_trail_m` | f32[4] |
| 528 | 16 | `slip_ratio` | f32[4] |
| 544 | 16 | `slip_angle_rad` | f32[4] |
| 560 | 16 | `normal_load_n` | f32[4] |
| 576 | 16 | `hydroplane_lift_frac` | f32[4] |
| 592 | 16 | `wheel_rpm` | f32[4] |
| 608 | 16 | `lock_share` | f32[4] |
| 624 | 16 | `marble_pickup` | f32[4] |
| 640 | 16 | `susp_travel_m` | f32[4] |
| 656 | 4 | `guide_grip` | f32 |
| 660 | 44 | `_pad_corners` | u8[44] |
| 704 | 320 | `radar` | RadarEntry[20] |
| 1024 | 4 | `sim_step_us` | f32 |
| 1028 | 4 | `physics_version` | u32 |
| 1032 | 4 | `backend_mode` | u32 |
| 1036 | 4 | `active_car_count` | u32 |
| 1040 | 8 | `state_hash_lo` | u64 |
| 1048 | 4 | `road_pitch_rad` | f32 |
| 1052 | 4 | `road_roll_rad` | f32 |
| 1056 | 48 | `tyre_grip_carcass_temp_c` | f32[12] |
| 1104 | 16 | `damage_body` | f32[4] |
| 1120 | 16 | `damage_suspension` | f32[4] |
| 1136 | 4 | `damage_overall` | f32 |
| 1140 | 4 | `damage_flags` | u32 |
| 1144 | 8 | `downforce_n` | f32[2] |
| 1152 | 4 | `drag_n` | f32 |
| 1156 | 4 | `coolant_temp_c` | f32 |
| 1160 | 4 | `power_derate` | f32 |
| 1164 | 4 | `brake_bias_front` | f32 |
| 1168 | 4 | `lost_recoveries` | u32 |
| 1172 | 4 | `wall_contact_s` | f32 |
| 1176 | 4 | `track_limit_flags` | u32 |
| 1180 | 16 | `wheel_off_edge_m` | f32[4] |
| 1196 | 4 | `total_power_kw` | f32 |
| 1200 | 4 | `ers_deploy_left_j` | f32 (−1: the lap has no cap) |
| 1204 | 4 | `ers_recharge_left_j` | f32 |
| 1208 | 4 | `ers_recharge_limit_j` | f32 (0: no limit) |
| 1212 | 16 | `brake_core_temp_c` | f32[4] |
| 1228 | 16 | `brake_pad_mu` | f32[4] |
| 1244 | 48 | `tyre_band_wear` | f32[12] ([corner][inner, mid, outer]) |
| 1292 | 16 | `wheel_kerb_hit` | f32[4] (0..1, FL/FR/RL/RR) |
| 1308 | 8 | `kerb_hit_hz` | f32[2] (Hz, [left, right]) |
| 1316 | 220 | `_reserved` | u8[220] |

### TrackSectorEntry — 32 B, align 4

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `rubber` | f32 |
| 4 | 4 | `marbles` | f32 |
| 8 | 4 | `water_depth_mm` | f32 |
| 12 | 4 | `drying_ribbon` | f32 |
| 16 | 4 | `temp_delta_c` | f32 |
| 20 | 4 | `spray_flux` | f32 |
| 24 | 4 | `dirty_gravel` | f32 |
| 28 | 4 | `_pad` | f32 |

### TrackSectorFluxBuffer — 2112 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 4 | `seq` | u32 |
| 4 | 4 | `sector_count` | u32 |
| 8 | 4 | `track_length_m` | f32 |
| 12 | 4 | `rain_intensity` | f32 |
| 16 | 4 | `ambient_temp_c` | f32 |
| 20 | 4 | `base_track_temp_c` | f32 |
| 24 | 8 | `wind_xz_ms` | f32[2] |
| 32 | 32 | `_pad` | u8[32] |
| 64 | 2048 | `sectors` | TrackSectorEntry[64] |

### SimSharedBuffer — 23808 B, align 64

| Offset | Size | Field | Type |
|---:|---:|---|---|
| 0 | 64 | `header` | SimSharedHeader |
| 64 | 256 | `cmd` | InputCommand[2] |
| 320 | 11520 | `poses` | CarPoseFrame[60] |
| 11840 | 4608 | `hud` | HudFrame[3] |
| 16448 | 6336 | `flux` | TrackSectorFluxBuffer[3] |
| 22784 | 1024 | `ffb_ring` | f32[256] |

## Protocols

All header words are `u32`. On a `SharedArrayBuffer` they go through `Atomics.load`, `Atomics.store` and
`Atomics.add`, and the wake word goes through `Atomics.wait` and `Atomics.notify` on an `Int32Array` view of the
same words. On a plain `ArrayBuffer` (tests, sidecar frames) the same code uses ordinary reads. Sequences and ring
indices run freely and wrap at 2^32, so every difference is taken `>>> 0`.

### Triple buffers (poses, HUD, flux)

There is one writer, the sim, and any number of readers.

| Section | Front word | Sequence word | Slot stride |
|---|---|---|---:|
| poses | `pose_front_idx` | `pose_seq` | 3,840 (20 × 192) |
| HUD | `hud_front_idx` | `hud_seq` | 1,536 |
| flux | `flux_front_idx` | `flux_seq` | 2,112 |

- **Writer:**
  1. Fill the back slot `(front + 1) % 3`.
  2. Publish: `store(front, slot)`, then `add(seq, 1)`, then wake.

  A slot is reused two publishes after it was the front.
- **Reader:**
  1. Acquire: load `seq`, then `front`, then `seq` again, and settle on a consistent pair.
  2. Read the slot.
  3. The read is good if `(seq_now - seq_taken) >>> 0 < 2`. Otherwise take the front again.

  A reader at 60 Hz against a 500 Hz writer copies the bytes it needs first, then checks.
- `seq == 0` means nothing has been published yet.

### Input commands (double buffer)

The page writes and the sim reads.

- **Page:**
  1. Fill slot `cmd_write_seq % 2`.
  2. `add(cmd_write_seq, 1)`, then wake.
- **Sim:**
  1. `pending = (cmd_write_seq - cmd_read_seq) >>> 0`.
  2. Take the newest slot, `(cmd_write_seq - 1) % 2`, and store `cmd_read_seq = cmd_write_seq`.

  The sim folds frames it missed. `InputCommand.folded_frames` counts render frames folded into one command.

### FFB ring (SPSC)

The sim pushes and the FFB writer drains. `ffb_write_idx` and `ffb_read_idx` count samples, and the slot is
`idx % 256`.

- **Full:** `(w - r) >>> 0 == 256`. A push is refused; the producer never moves `r`.
- **Empty:** `w == r`.
- **Push:** write the sample, then `store(w + 1)`.
- **Drain:** read `n = min(out, w - r)` samples oldest first, then `store(r + n)`.

### Wake word

Each publish and each committed command does `add(wake_word, 1)` and then `notify`. A worker waiting for work calls
`Atomics.wait(wake_word, last_seen, timeout)`. The main thread never waits.

## Flag bits (TS proposal; Rust does not define them yet)

| Word | Bits |
|---|---|
| `InputCommand.flags` | 0 `SHIFT_UP`, 1 `SHIFT_DOWN`, 2 `NEUTRAL`, 3 `SELECT_REVERSE`, 4 `SELECT_FIRST`, 5 `TOGGLE_AERO`, 6 `OVERTAKE`, 7 `MANUAL_OVERRIDE`, 8 `STEER_RIM`, 9 `CLUTCH_BOUND`, 10 `HANDBRAKE_BOUND`, 11 `PIT_LIMITER` |
| `CarPoseFrame.flags` | 0 `VALID`, 1 `PLAYER`, 2 `ON_TRACK`, 3 `WALL_CONTACT`, 4 `IN_PIT`, 5 `RETIRED`, 6 `BRAKE_LIGHT`, 7 `HEADLIGHTS`, 8 `RAIN_LIGHT`, 9 `ERS_HARVEST_LIGHT` |
| `HudFrame.flag_bits` | 0 `GREEN`, 1 `YELLOW`, 2 `DOUBLE_YELLOW`, 3 `SAFETY_CAR`, 4 `VSC`, 5 `RED`, 6 `BLUE`, 7 `CHEQUERED`, 8 `PIT_LIMITER`, 9 `TC_ACTIVE`, 10 `ABS_ACTIVE`, 11 `LAP_INVALID`, 12 `WALL_CONTACT`, 13 `ENGINE_STALLED`, 14 `HAS_BATTERY`, 15 `ERS_BOOST`, 16 `OVERTAKE_AUTO`, 17 `MOTOR_PUSH` |
| `HudFrame.drs_or_aero_queue` | 0 `ZONE`, 1 `AVAILABLE`, 2 `OPEN`, 3 `QUEUED`, 4 `STRAIGHT_AHEAD` |
| `RadarEntry.flags_and_pos` | bits 0–7 race position; 8 `VALID`, 9 `LAPPED`, 10 `LAPPING`, 11 `SAME_LAP_AHEAD`, 12 `BLUE_FLAGGED` |
| `active_aero_mode` | 0 `Z_MODE`, 1 `X_MODE` |
| `HudFrame.backend_mode` | 0 TS worker, 1 WASM single-thread, 2 WASM multi-thread, 3 native sidecar |

`HudFrame.sector_times_ms_valid` uses bit `i` for sector `i`.

## Sidecar WebSocket framing

Every binary message is a 16-byte header followed by the payload. The payload is raw struct images exactly as they
sit in the SAB, so a frame's payload can be copied straight into a slot.

| Offset | Size | Field |
|---:|---:|---|
| 0 | 4 | magic `ABI_MAGIC` (u32 LE) |
| 4 | 2 | `ABI_VERSION` (u16) |
| 6 | 1 | kind |
| 7 | 1 | frame version (`WS_FRAME_VERSION` = 1) |
| 8 | 4 | seq (u32) |
| 12 | 4 | payload length (u32, bytes) |

| Kind | Payload |
|---:|---|
| 1 `INPUT` | one `InputCommand` (128 B) |
| 2 `POSES` | 1–20 `CarPoseFrame` (192 B each) |
| 3 `HUD` | one `HudFrame` (1,536 B) |
| 4 `FLUX` | one `TrackSectorFluxBuffer` (2,112 B) |
| 5 `FFB` | 1–256 f32 samples |

`decodeWsFrame` refuses a frame in any of these cases:

- wrong magic, ABI version or frame version;
- an unknown kind;
- a payload that isn't a whole number of elements, or exceeds the kind's maximum;
- a message length different from header + payload.

## Verification

    npx tsx src/lib/sim/transport/abi-test.ts   # fingerprint, ~27.8k field and protocol checks, import guard
    npm run typecheck
